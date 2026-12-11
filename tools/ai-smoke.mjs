#!/usr/bin/env node
// 真實模型的小型人工冒煙（M4）。不在 verify 裡跑：要網路與本機 Claude 登入（或 API key），而且會花錢。
//
//   MWAI_CLAUDE_SDK_DIR=spikes/tv2-agent-sdk node tools/ai-smoke.mjs [--out ai-smoke.json] [--budget 0.15] [--max-turns 4] [--keep]
//
// 做的事（只用這裡產生的合成簡報，兩頁，內容明顯是虛構的）：
//   1. 對第 2 頁的一段文字發問（回答者，claude-haiku-5-5）→ 回答必須經 answer_submit 送出，出處由引擎核對
//   2. 按「how to better」（修改者，claude-sonnet-5-5）→ 只成為提案，工作副本不變
// 輸出：完整結果寫進 --out 指定的檔案（預設 ai-smoke.json，在目前目錄）；終端機只印摘要（模型、結束原因、token、費用、檢查）。
// 不印出、不寫入任何憑證。會議目錄建在暫存目錄，結束後刪除（--keep 保留）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Engine, createAdapterFactory, createClock, createExtensionHost, createIds, createNodeFs, loadSchemas, DEFAULT_SPECS_DIR,
} from '../packages/engine/src/index.mjs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const limits = { maxBudgetUsd: Number(opt('--budget', '0.15')), maxTurns: Number(opt('--max-turns', '4')) };
const keep = argv.includes('--keep');
const outFile = path.resolve(opt('--out', 'ai-smoke.json'));
const TURN_LIMIT_MS = 120000;

const DECK = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>合成測試簡報</title>
<style>section{display:none}section.active{display:block}</style></head><body>
<section class="slide active"><h1>示範資料：虛構公司 Q9 週報</h1><p>本簡報內容全部為合成測試資料，與任何真實組織無關。</p></section>
<section class="slide"><h1>示範指標</h1><p>示範工單 7 件</p><p class="note">註：示範工單以每週三中午為統計截止。</p></section>
</body></html>`;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-ai-smoke-')));
const deckPath = path.join(tmp, 'synthetic-deck.html');
fs.writeFileSync(deckPath, DECK);
const configDir = path.join(tmp, 'MeetingWithAI', 'config');
fs.mkdirSync(configDir, { recursive: true });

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

// 等一輪結束（claude-managed 是非同步的）；逾時就取消那一輪
function waitTurn(turn) {
  return new Promise((resolve) => {
    const done = () => engine.state.turns[turn]?.status === 'completed';
    if (done()) { resolve(); return; }
    const off = engine.on(() => { if (done()) { off?.(); clearTimeout(t); resolve(); } });
    const t = setTimeout(() => { off?.(); try { engine.dispatch({ type: 'ai.cancel', data: { turn }, actor }); } catch { /* 已結束 */ } resolve(); }, TURN_LIMIT_MS);
  });
}

const out = { settings: { responder: null, editor: null, limits, sdk_dir: process.env.MWAI_CLAUDE_SDK_DIR ? '（已設定）' : '（未設定，用 repo 的 node_modules）' }, turns: [], checks: {} };
try {
  must('meeting.create', { title: '合成冒煙', deck: { source: { kind: 'file', path: deckPath } }, participants: [{ id: 'host', display: '主持人' }], operator: 'host', agents: [{ id: 'ai', definition: 'claude-managed', roles: ['responder', 'editor'] }] });
  must('deck.load', { source: { kind: 'file', path: deckPath } });
  for (const to of ['prepare', 'ready', 'live']) must('meeting.phase.advance', { to });
  const def = engine.config.agents['claude-managed'];
  out.settings.responder = def.model_by_role?.responder ?? null;
  out.settings.editor = def.model_by_role?.editor ?? null;
  must('agent.attach', { agent: 'ai' });
  must('deck.navigate', { to: 2 });
  const anchor = engine.anchorFor({ slide: 2, text: '示範工單 7 件', nth: 0 });
  const mark = must('mark.create', { anchor }).facts.find((f) => f.type === 'mark.created').subject.anchor;
  const work0 = fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8');

  // 1. 回答者
  const a1 = must('ai.ask', { target_role: 'responder', text: '這個數字的統計截止時間是什麼？請用一句話回答並附上出處。', anchor: mark }).facts.find((f) => f.type === 'ai.asked').data.turn;
  await waitTurn(a1);
  // 2. 修改者
  const a2 = must('ai.ask', { quick_action: 'how-to-better', custom: '只改第 2 頁標題，最多一筆修改', anchor: mark }).facts.find((f) => f.type === 'ai.asked').data.turn;
  await waitTurn(a2);

  for (const id of [a1, a2]) {
    const t = engine.state.turns[id];
    const done = engine.log.facts.find((f) => f.type === 'ai.turn.completed' && f.data.turn === id);
    out.turns.push({ turn: id, role: t.role ?? t.target_role, stop: t.stop ?? null, duration_ms: done?.data.duration_ms ?? null, usage: done?.data.usage ?? null, answer: (t.answered?.answer ?? t.answer ?? '').slice(0, 200), answered: t.answered ? { status: t.answered.status, refs: t.answered.refs.length } : null });
  }
  const results = sdkLog.filter((x) => x.type === 'result');
  out.sdk = { inits: sdkLog.filter((x) => x.type === 'init').map((x) => ({ role: x.role, model: x.model })), results: results.map((x) => ({ role: x.role, subtype: x.subtype, usage: x.usage, cost_usd: x.cost_usd })) };
  out.total_cost_usd = Number(results.reduce((s, x) => s + (x.cost_usd ?? 0), 0).toFixed(4));
  const proposals = Object.values(engine.state.revisions).filter((r) => r.origin === 'tool');
  out.checks = {
    responder_answered_with_verified_refs: engine.state.turns[a1].answered?.status === 'found' && engine.state.turns[a1].answered.refs.length > 0,
    editor_proposal_count: proposals.length,
    editor_proposal_states: proposals.map((r) => r.state),
    work_copy_unchanged: fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8') === work0,
    rejected_intents: engine.log.facts.filter((f) => f.type === 'intent.rejected').map((f) => `${f.data.intent}：${f.data.reason}`),
    tool_calls: engine.log.facts.filter((f) => f.type === 'ai.tool.called').map((f) => `${f.data.tool}${f.data.ok ? '' : `（${f.data.error?.code}）`}`),
  };
} catch (e) {
  out.error = e.message;
} finally {
  try { engine.stop(); } catch { /* 已停止 */ }
  if (keep) out.meeting_dir = engine.meetingDir; else fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
// 摘要：token 以 SDK 的 result 為準（含快取讀寫），費用是 SDK 回報的 total_cost_usd 差額
const tok = (u) => u && `輸入 ${u.input_tokens} ＋快取寫 ${u.cache_creation_input_tokens ?? 0} ＋快取讀 ${u.cache_read_input_tokens ?? 0}，輸出 ${u.output_tokens}`;
const lines = [
  `設定：回答者 ${out.settings.responder}、修改者 ${out.settings.editor}；每個 session 上限 ${limits.maxTurns} 回合、${limits.maxBudgetUsd} 美元`,
  ...(out.sdk?.inits ?? []).map((x) => `SDK 回報的模型：${x.role} → ${x.model}`),
  ...(out.sdk?.results ?? []).map((x) => `${x.role}：${x.subtype}；${tok(x.usage)}；${x.cost_usd ?? '?'} 美元`),
  ...out.turns.map((t) => `回應輪 ${t.turn}（${t.role}）：stop ${t.stop}，${t.duration_ms} 毫秒；${t.answered ? `answer_submit ${t.answered.status}，出處 ${t.answered.refs} 處` : '沒有 answer_submit'}；「${t.answer.slice(0, 80)}」`),
  `檢查：${JSON.stringify(out.checks)}`,
  `合計 ${out.total_cost_usd ?? '?'} 美元。完整結果：${outFile}`,
  ...(out.error ? [`錯誤：${out.error}`] : []),
];
console.log(lines.join('\n'));
process.exit(out.error ? 1 : 0);
