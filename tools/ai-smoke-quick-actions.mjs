#!/usr/bin/env node
// 四個快捷按鈕的真實模型冒煙（M4 之後）。不在 verify 裡跑：要網路與本機 Claude 登入，而且會花錢。
//
//   MWAI_CLAUDE_SDK_DIR=spikes/tv2-agent-sdk node tools/ai-smoke-quick-actions.mjs \
//     [--actions docs/history/PROPOSAL-quick-actions.draft.yaml] [--out ai-smoke-quick-actions.json] [--budget 0.07] [--total 0.30] [--max-turns 4]
//     [--only <按鈕 id>] [--custom <自訂訊息>]   只按一個按鈕、換掉它的自訂訊息
//
// 做的事：把 --actions 指定的檔當成全域層的 quick-actions.yaml（覆寫內建預設），在合成簡報上依序按
// ?、!、why、how to better 各一次。每按完一個就加總 SDK 回報的費用，超過 --total 就停，不按下一個。
// 每個 session 的上限是 --budget（SDK 的 maxBudgetUsd）；三個角色各一個 session，所以最壞是 3 倍。
// 翻頁在接上 AI 之前做，避免翻頁觸發一輪會議記錄（多花錢，也會混進結果）。
// 不印出、不寫入任何憑證。會議目錄建在暫存目錄，結束後刪除。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Engine, createAdapterFactory, createClock, createExtensionHost, createIds, createNodeFs, loadSchemas, DEFAULT_SPECS_DIR,
} from '../packages/engine/src/index.mjs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const limits = { maxBudgetUsd: Number(opt('--budget', '0.07')), maxTurns: Number(opt('--max-turns', '4')) };
const totalCap = Number(opt('--total', '0.30'));
const actionsFile = path.resolve(opt('--actions', 'docs/history/PROPOSAL-quick-actions.draft.yaml'));
const outFile = path.resolve(opt('--out', 'ai-smoke-quick-actions.json'));
const TURN_LIMIT_MS = 120000;

// 第 2 頁有數字、有分母、有截止時間，沒有寫原因，也沒有寫改善方法：why 應該回 not_found，how to better 應該給自己的建議
const DECK = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>合成測試簡報</title>
<style>section{display:none}section.active{display:block}</style></head><body>
<section class="slide active"><h1>示範資料：虛構公司 Q9 週報</h1><p>本簡報內容全部為合成測試資料，與任何真實組織無關。</p></section>
<section class="slide"><h1>示範指標</h1><p>示範結案率 58%</p><p>示範工單 7 件逾期</p><p class="note">註：結案率＝本週結案件數 ÷ 本週新開件數；以每週三中午為統計截止。</p></section>
</body></html>`;

// 每個按鈕的自訂訊息與要看的地方
const PRESSES = [
  { id: 'question', text: '示範結案率 58%', custom: '這個比例怎麼算的？' },
  { id: 'exclaim', text: '示範工單 7 件逾期', custom: '逾期件數下週要追' },
  { id: 'why', text: '示範工單 7 件逾期', custom: '為什麼會逾期？' },
  { id: 'how-to-better', text: '示範結案率 58%', custom: '' },
].filter((p) => !opt('--only') || p.id === opt('--only'))
  .map((p) => (opt('--custom') !== undefined ? { ...p, custom: opt('--custom') } : p));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-ai-smoke-qa-')));
const deckPath = path.join(tmp, 'synthetic-deck.html');
fs.writeFileSync(deckPath, DECK);
const configDir = path.join(tmp, 'MeetingWithAI', 'config');
fs.mkdirSync(configDir, { recursive: true });
fs.copyFileSync(actionsFile, path.join(configDir, 'quick-actions.yaml'));

const sdkLog = [];
const engine = new Engine({
  ports: {
    fs: createNodeFs({ writeRoots: [configDir] }),
    clock: createClock({ mode: 'real', start: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }),
    ids: createIds(crypto.randomInt(1, 2 ** 31)),
    adapters: createAdapterFactory({ cassettePath: null, claudeLimits: limits, claudeLog: (x) => sdkLog.push(x) }),
    net: null,
    extensions: createExtensionHost(),
  },
  paths: { specsDir: DEFAULT_SPECS_DIR, configDir, homeDir: tmp },
  shell: 'headless',
  platform: ['darwin', 'win32', 'linux'].includes(process.platform) ? process.platform : 'linux',
  schemas: loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas')),
});
const actor = { kind: 'human', id: 'host', display: '主持人', via: 'ui' };
const must = (type, data) => {
  const r = engine.dispatch({ type, data, actor });
  if (r.rejected) throw new Error(`${type} 被拒絕：${r.rejected.message}`);
  return r;
};
function waitTurn(turn) {
  return new Promise((resolve) => {
    const done = () => engine.state.turns[turn]?.status === 'completed';
    if (done()) { resolve(); return; }
    const off = engine.on(() => { if (done()) { off?.(); clearTimeout(t); resolve(); } });
    const t = setTimeout(() => { off?.(); try { engine.dispatch({ type: 'ai.cancel', data: { turn }, actor }); } catch { /* 已結束 */ } resolve(); }, TURN_LIMIT_MS);
  });
}
const spent = () => Number(sdkLog.filter((x) => x.type === 'result').reduce((s, x) => s + (x.cost_usd ?? 0), 0).toFixed(4));

const out = { settings: { actions_file: path.relative(process.cwd(), actionsFile), limits, total_cap_usd: totalCap }, config_errors: [], presses: [], stopped_by_budget: false };
try {
  must('meeting.create', { title: '快捷按鈕冒煙', deck: { source: { kind: 'file', path: deckPath } }, participants: [{ id: 'host', display: '主持人' }], operator: 'host', agents: [{ id: 'ai', definition: 'claude-managed', roles: ['responder', 'editor', 'scribe'] }] });
  must('deck.load', { source: { kind: 'file', path: deckPath } });
  for (const to of ['prepare', 'ready', 'live']) must('meeting.phase.advance', { to });
  out.config_errors = engine.cfg?.errors ?? [];
  out.settings.templates_in_effect = Object.fromEntries(engine.config.quick_actions.map((q) => [q.id, q.prompt_template.startsWith('TODO(Paul)') ? 'TODO(Paul)（沒有吃到範本）' : '已有範本']));
  must('deck.navigate', { to: 2 });
  must('agent.attach', { agent: 'ai' });
  for (const p of PRESSES) {
    if (spent() > totalCap) { out.stopped_by_budget = true; break; }
    const before = engine.head;
    const work0 = fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8');
    const anchor = engine.anchorFor({ slide: 2, text: p.text, nth: 0 });
    const mark = must('mark.create', { anchor }).facts.find((f) => f.type === 'mark.created').subject.anchor;
    const facts = must('ai.ask', { quick_action: p.id, custom: p.custom || undefined, anchor: mark }).facts;
    const turn = facts.find((f) => f.type === 'ai.asked').data.turn;
    await waitTurn(turn);
    const t = engine.state.turns[turn];
    const after = engine.log.facts.filter((f) => f.seq > before);
    const done = after.find((f) => f.type === 'ai.turn.completed' && f.data.turn === turn);
    out.presses.push({
      button: p.id,
      role: t.role ?? t.target_role,
      prompt: facts.find((f) => f.type === 'ai.asked').data.prompt,
      stop: t.stop ?? null,
      duration_ms: done?.data.duration_ms ?? null,
      answer: t.answered?.answer ?? t.answer ?? '',
      answered: t.answered ? { status: t.answered.status, refs: t.answered.refs.length } : null,
      tool_calls: after.filter((f) => f.type === 'ai.tool.called').map((f) => `${f.data.tool}${f.data.ok ? '' : `（${f.data.error?.code}）`}`),
      tool_errors: after.filter((f) => f.type === 'ai.tool.called' && !f.data.ok).map((f) => `${f.data.tool}：${f.data.error?.message}`),
      notes_created: after.filter((f) => f.type === 'note.created').map((f) => ({ kind: f.data.kind, actor: f.actor.kind, body: String(f.data.body ?? '').slice(0, 200) })),
      proposals: after.filter((f) => f.type === 'rev.proposed').map((f) => ({ rev: f.subject.rev, summary: f.data.summary, ops: f.data.ops, state: engine.state.revisions[f.subject.rev]?.state })),
      work_copy_unchanged: fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8') === work0,
      turns_started_after_press: after.filter((f) => f.type === 'ai.turn.started').map((f) => `${f.data.role}←${f.data.trigger.type}`),
      spent_usd_so_far: spent(),
    });
  }
  const minutes = path.join(engine.meetingDir, 'minutes.md');
  out.minutes_md = fs.existsSync(minutes) ? fs.readFileSync(minutes, 'utf8') : null;
  out.sdk = { inits: sdkLog.filter((x) => x.type === 'init').map((x) => ({ role: x.role, model: x.model })), results: sdkLog.filter((x) => x.type === 'result').map((x) => ({ role: x.role, subtype: x.subtype, usage: x.usage, cost_usd: x.cost_usd })) };
} catch (e) {
  out.error = e.message;
} finally {
  try { engine.stop(); } catch { /* 已停止 */ }
  fs.rmSync(tmp, { recursive: true, force: true });
}
out.total_cost_usd = spent();
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
const lines = [
  `生效的範本：${JSON.stringify(out.settings.templates_in_effect ?? {})}；設定錯誤 ${out.config_errors.length} 筆`,
  ...(out.sdk?.inits ?? []).map((x) => `SDK 回報的模型：${x.role} → ${x.model}`),
  ...out.presses.map((p) => `[${p.button}]（${p.role}）stop ${p.stop}，${p.duration_ms} 毫秒；${p.answered ? `answer_submit ${p.answered.status}／出處 ${p.answered.refs}` : '沒有 answer_submit'}；工具 ${p.tool_calls.join('、')}；提案 ${p.proposals.map((x) => x.state).join('、') || '0 筆'}；工作副本${p.work_copy_unchanged ? '不變' : '有變'}；累計 ${p.spent_usd_so_far} 美元`),
  `合計 ${out.total_cost_usd} 美元（上限 ${totalCap}）${out.stopped_by_budget ? '，超過上限已停止' : ''}。完整結果：${outFile}`,
  ...(out.error ? [`錯誤：${out.error}`] : []),
];
console.log(lines.join('\n'));
process.exit(out.error ? 1 : 0);
