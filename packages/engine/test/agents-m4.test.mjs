// M4：三種 AI 接法經同一條事件週期（docs/07）。不連網、不需要登入：
//   claude-managed 用假的 Claude Agent SDK（只模擬 query 的訊息形狀），驗證對應、隔離、模型、取消、工具把關；
//   mcp-bridge 實際起 bridge 子行程，經 Unix domain socket 接到這個行程裡的引擎；
//   AI 的修改先成為提案，工作副本不變；人接受才套用，可以還原。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { z } from 'zod';
import { notesWithFiles, pathTo } from '../../core/src/index.mjs';
import { loadClaudeSdk, startAgentSocket } from '../src/index.mjs';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const BRIDGE = path.join(ROOT, 'packages', 'mcp-bridge', 'bin', 'mwai-mcp-bridge.mjs');
const OP = { kind: 'human', id: 'paul', display: 'Paul', via: 'script' };

function setup({ definition, roles, policy, loadSdk }) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-m4-')));
  const configDir = path.join(tmp, 'config');
  fs.cpSync(path.join(ROOT, 'fixtures', 'config', 'default'), configDir, { recursive: true });
  if (policy) {
    const p = path.join(configDir, 'app.yaml');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^ai_revision_policy: \w+$/m, `ai_revision_policy: ${policy}`));
  }
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(homeDir);
  const deck = path.join(tmp, 'deck.html');
  fs.copyFileSync(path.join(ROOT, 'fixtures', 'decks', 'stage-hash-12p.html'), deck);
  const shell = createHeadlessShell({ configDir, homeDir, clock: { mode: 'virtual', start: '2026-01-05T10:00:00+08:00' }, seed: 4, cassettePath: null, adapterOptions: { loadSdk } });
  const e = shell.startEngine();
  const must = (r) => { assert.ok(!r.rejected, r.rejected?.message); return r; };
  must(e.dispatch({ type: 'meeting.create', actor: OP, data: { title: 'M4 測試', slug: 'm4', participants: [{ id: 'paul', display: 'Paul' }], operator: 'paul', agents: [{ id: 'ai', definition, roles }], deck: { source: { kind: 'file', path: deck } } } }));
  must(e.dispatch({ type: 'deck.load', actor: OP, data: { source: { kind: 'file', path: deck } } }));
  for (const to of pathTo('setup', 'live')) must(e.dispatch({ type: 'meeting.phase.advance', actor: OP, data: { to } }));
  return { e, tmp, must, cleanup: () => { try { e.stop(); } catch { /* 已停止 */ } fs.rmSync(tmp, { recursive: true, force: true }); } };
}

const waitFor = (e, pred, ms = 3000) => new Promise((resolve, reject) => {
  const hit = e.log.facts.find(pred);
  if (hit) { resolve(hit); return; }
  const timer = setTimeout(() => { off(); reject(new Error('等不到事實')); }, ms);
  const off = e.on((f) => { if (pred(f)) { clearTimeout(timer); off(); resolve(f); } });
});

// ───────────── 假的 Claude Agent SDK ─────────────
// script(訊息文字, options) 回傳這一輪的步驟：{ delta } | { tool, args } | { hang: true }
function fakeSdk(script) {
  const calls = { options: [], interrupts: 0, messages: [] };
  const tool = (name, description, shape, handler) => ({ name, description, shape, handler });
  const createSdkMcpServer = ({ name, tools }) => ({ name, tools });
  const query = ({ prompt, options }) => {
    calls.options.push(options);
    const server = options.mcpServers.mwai;
    let release = null;
    const gen = (async function* run() {
      yield { type: 'system', subtype: 'init', model: options.model, session_id: `fake-${calls.options.length}` };
      for await (const msg of prompt) {
        const text = msg.message.content;
        calls.messages.push({ model: options.model, text });
        let interrupted = false;
        for (const st of script(text, options)) {
          if (st.delta) yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: st.delta } } };
          if (st.tool) {
            const decision = await options.hooks.PreToolUse[0].hooks[0]({ tool_name: `mcp__mwai__${st.tool}` });
            assert.deepEqual(decision, {});
            await server.tools.find((t) => t.name === st.tool).handler(typeof st.args === 'function' ? st.args() : st.args);
          }
          if (st.hang) { await new Promise((r) => { release = r; }); interrupted = true; break; }
        }
        yield { type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', usage: { input_tokens: 120, output_tokens: 30 }, total_cost_usd: 0.001 * calls.messages.length };
      }
    }());
    gen.interrupt = async () => { calls.interrupts += 1; release?.(); };
    gen.close = () => {};
    return gen;
  };
  return { loadSdk: async () => ({ query, tool, createSdkMcpServer, z }), calls };
}

test('claude-managed：依角色用定義檔的模型、隔離設定、只開角色的工具；回答串流、出處核對、用量寫進記錄', async () => {
  let eng;
  const sdk = fakeSdk((text) => {
    if (text.includes('逾期是多少')) {
      return [
        { delta: '逾期 12 件，' },
        { tool: 'deck_slide', args: { index: 3 } },
        { tool: 'answer_submit', args: () => ({ base_seq: eng.head, answer: '逾期 12 件。', status: 'found', refs: [{ kind: 'slide', slide: 3, quote: '逾期 12 件' }, { kind: 'slide', slide: 3, quote: '這句投影片上沒有' }] }) },
        { delta: '見第 3 頁。' },
      ];
    }
    return [{ delta: '收到。' }];
  });
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder', 'editor'], loadSdk: sdk.loadSdk });
  eng = e;
  try {
    assert.ok(!e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } }).rejected);
    const deltas = [];
    e.onSignal((s) => { if (s.type === 'ai.turn.delta') deltas.push(s.text); });
    const r = e.dispatch({ type: 'ai.ask', actor: OP, data: { target_role: 'responder', text: '第 3 頁的逾期是多少？' } });
    assert.ok(!r.rejected, r.rejected?.message);
    const done = await waitFor(e, (f) => f.type === 'ai.turn.completed');
    assert.equal(done.data.stop, 'end');
    assert.equal(done.data.answer, '逾期 12 件，見第 3 頁。');
    assert.deepEqual(done.data.usage, { input_tokens: 120, output_tokens: 30 });
    assert.deepEqual(deltas, ['逾期 12 件，', '見第 3 頁。']);
    const o = sdk.calls.options[0];
    assert.equal(o.model, 'claude-haiku-5-5'); // agents/claude-managed.yaml 的 model_by_role.responder
    assert.deepEqual(o.settingSources, []);
    assert.equal(o.strictMcpConfig, true);
    assert.deepEqual(o.tools, []);
    const responderTools = e.config.roles.responder.tools.map((t) => `mcp__mwai__${t}`).sort();
    assert.deepEqual([...o.allowedTools].sort(), responderTools);
    assert.ok(o.systemPrompt.includes('<deck_text untrusted="true">'), '整份投影片文字在門檻內，應放進回答者的開場');
    // mwai 以外的工具一律拒絕（不提供 Bash 與檔案工具）
    const deny = await o.hooks.PreToolUse[0].hooks[0]({ tool_name: 'Bash' });
    assert.equal(deny.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal((await o.canUseTool('Read', {})).behavior, 'deny');
    // 出處：抄對的核對得到，抄錯的標成未核對
    const ans = e.log.facts.find((f) => f.type === 'ai.answered');
    assert.deepEqual(ans.data.refs.map((x) => x.verified), [true, false]);
    assert.equal(ans.actor.via, 'managed');
  } finally { cleanup(); }
});

test('claude-managed：修改者的提案不會自己套用；人接受才改工作副本，還原後回到原樣（修訂模型，不靜默覆蓋）', async () => {
  let eng;
  const sdk = fakeSdk((text) => (text.includes('加上週次')
    ? [{ tool: 'rev_propose', args: () => ({ base_seq: eng.head, summary: '標題加上週次', ops: [{ op: 'set_text', target: { anchor: { slide: 3, text: '逾期工單' } }, before: '逾期工單', after: '逾期工單（第 1 週）' }] }) }, { delta: '已提出提案。' }]
    : [{ delta: '收到。' }]));
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder', 'editor'], policy: 'propose', loadSdk: sdk.loadSdk });
  eng = e;
  const work = () => fs.readFileSync(path.join(e.meetingDir, 'work', 'deck.html'), 'utf8');
  try {
    e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } });
    const before = work();
    e.dispatch({ type: 'ai.ask', actor: OP, data: { target_role: 'editor', text: '把第 3 頁標題加上週次' } });
    const proposed = await waitFor(e, (f) => f.type === 'rev.proposed');
    await waitFor(e, (f) => f.type === 'ai.turn.completed');
    assert.equal(sdk.calls.options[0].model, 'claude-sonnet-5-5'); // model_by_role.editor
    assert.equal(proposed.actor.kind, 'agent');
    assert.equal(proposed.data.origin, 'tool');
    assert.equal(e.state.revisions[proposed.subject.rev].state, 'proposed');
    assert.equal(work(), before, '提案不能改到工作副本');
    assert.equal(e.verify().ok, true);
    assert.ok(!e.dispatch({ type: 'rev.apply', actor: OP, data: { rev: proposed.subject.rev } }).rejected);
    assert.ok(work().includes('逾期工單（第 1 週）'));
    assert.ok(!e.dispatch({ type: 'rev.undo', actor: OP, data: { rev: proposed.subject.rev } }).rejected);
    assert.equal(work(), before);
    assert.equal(e.verify().ok, true);
  } finally { cleanup(); }
});

test('claude-managed：停止用 interrupt()，只結束這一輪；同一個 session 繼續可用；之後到的 result 不會重複結束', async () => {
  const sdk = fakeSdk((text) => (text.includes('很長') ? [{ delta: '第 1 頁…' }, { hang: true }] : [{ delta: '好的。' }]));
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder'], loadSdk: sdk.loadSdk });
  try {
    e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } });
    const asked = e.dispatch({ type: 'ai.ask', actor: OP, data: { target_role: 'responder', text: '很長的問題' } }).facts[0];
    await new Promise((r) => setTimeout(r, 20));
    const c = e.dispatch({ type: 'ai.cancel', actor: OP, data: { turn: asked.data.turn } });
    assert.ok(!c.rejected, c.rejected?.message);
    assert.deepEqual(c.facts.map((f) => f.type), ['ai.cancelled', 'ai.turn.completed']);
    assert.equal(c.facts[1].data.stop, 'cancelled');
    assert.equal(sdk.calls.interrupts, 1);
    const next = e.dispatch({ type: 'ai.ask', actor: OP, data: { target_role: 'responder', text: '下一題' } }).facts[0];
    const done = await waitFor(e, (f) => f.type === 'ai.turn.completed' && f.data.turn === next.data.turn);
    assert.equal(done.data.stop, 'end');
    assert.equal(sdk.calls.options.length, 1, '同一個角色只開一個長駐的 session');
    assert.equal(e.log.facts.filter((f) => f.type === 'ai.turn.completed' && f.data.turn === asked.data.turn).length, 1);
  } finally { cleanup(); }
});

test('claude-managed：沒有可用的 SDK 時，這一輪以錯誤結束並說明原因，不卡住', async () => {
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder'], loadSdk: async () => { throw new Error('模擬：沒有安裝'); } });
  try {
    e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } });
    e.dispatch({ type: 'ai.ask', actor: OP, data: { target_role: 'responder', text: '你好' } });
    const done = await waitFor(e, (f) => f.type === 'ai.turn.completed');
    assert.equal(done.data.stop, 'error');
    assert.match(done.data.answer, /找不到可用的 Claude Agent SDK/);
  } finally { cleanup(); }
});

// ───────────── mcp-bridge：真的起子行程 ─────────────
function startBridge(args) {
  const child = spawn(process.execPath, [BRIDGE, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = readline.createInterface({ input: child.stdout });
  const waiting = new Map();
  lines.on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`); });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, rpc, exited, stderr: () => stderr };
}

test('mcp-bridge：外部 CLI 以 stdio 啟動 bridge，經本機 socket（0600）接入；工具清單依角色；寫入以 AI 的身分、經 mcp', async () => {
  const { e, cleanup } = setup({ definition: 'claude-external', roles: ['responder'] });
  const sock = startAgentSocket({ engine: e });
  await sock.listening;
  const tokenFile = path.join(e.meetingDir, 'run', 'agent.token');
  try {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(sock.socketPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(sock.socketPath)).mode & 0o777, 0o700);
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    }
    const b = startBridge(['--socket', sock.socketPath, '--token-file', tokenFile, '--agent', 'ai']);
    const init = await b.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'mwai');
    const list = await b.rpc('tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name).sort(), [...e.config.roles.responder.tools].sort());
    const snap = await b.rpc('tools/call', { name: 'meeting_snapshot', arguments: {} });
    const s = JSON.parse(snap.result.content[0].text);
    assert.equal(s.phase, 'live');
    const made = await b.rpc('tools/call', { name: 'note_create', arguments: { base_seq: s.seq, body: '外接 session 的筆記', slide: 3 } });
    assert.equal(made.result.isError, false, made.result.content[0].text);
    const denied = await b.rpc('tools/call', { name: 'rev_propose', arguments: { base_seq: e.head, summary: 'x', ops: [] } });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /permission_denied/);
    const note = e.log.facts.find((f) => f.type === 'note.created');
    assert.deepEqual([note.actor.kind, note.actor.id, note.actor.via], ['agent', 'ai', 'mcp']);
    b.child.stdin.end();
    await b.exited;
    await waitFor(e, (f) => f.type === 'agent.detached');
  } finally { await sock.close(); cleanup(); }
});

test('mcp-bridge：token 錯誤時 bridge 以結束碼 1 離開，記錄裡是 unauthorized，沒有 agent.attached', async () => {
  const { e, tmp, cleanup } = setup({ definition: 'claude-external', roles: ['responder'] });
  const sock = startAgentSocket({ engine: e });
  await sock.listening;
  const bad = path.join(tmp, 'wrong.token');
  fs.writeFileSync(bad, 'not-the-token');
  try {
    const b = startBridge(['--socket', sock.socketPath, '--token-file', bad, '--agent', 'ai']);
    assert.equal(await b.exited, 1);
    assert.match(b.stderr(), /unauthorized/);
    assert.ok(!b.stderr().includes(e.agentToken), 'token 不可以出現在輸出');
    const rej = e.log.facts.find((f) => f.type === 'intent.rejected');
    assert.equal(rej.data.reason, 'unauthorized');
    assert.equal(e.log.facts.some((f) => f.type === 'agent.attached'), false);
    assert.ok(!fs.readFileSync(path.join(e.meetingDir, 'events.ndjson'), 'utf8').includes(e.agentToken), 'token 不可以寫進記錄檔');
  } finally { await sock.close(); cleanup(); }
});

test('定義檔：claude-managed 的 model_by_role 指定回答者 Haiku、修改者 Sonnet（specs 與 fixtures 一致）', () => {
  for (const dir of ['specs/config-defaults', 'fixtures/config/default']) {
    const d = YAML.parse(fs.readFileSync(path.join(ROOT, dir, 'agents', 'claude-managed.yaml'), 'utf8'));
    assert.equal(d.model_by_role.responder, 'claude-haiku-5-5');
    assert.equal(d.model_by_role.editor, 'claude-sonnet-5-5');
  }
});

// M4-REPORT 規格矛盾第 9 條：引擎是同步的，events_read 的 wait_ms 由本機連線那一層等。
// 劇情 S10 走 mcpTool 直接呼叫引擎，不經過 socket，所以「真的等到新事實才回」只有這個測試證明。
// 同一個呼叫再對 maxWaitMs 為 0 的連線（等於沒有等）跑一次：立即回傳、讀不到筆記，證明這個檢查分得出有沒有等。
async function waitedRead(maxWaitMs) {
  const { e, cleanup } = setup({ definition: 'claude-external', roles: ['responder'] });
  const sock = startAgentSocket({ engine: e, maxWaitMs });
  await sock.listening;
  const c = net.createConnection(sock.socketPath);
  const lines = readline.createInterface({ input: c });
  const pending = new Map();
  lines.on('line', (l) => { const m = JSON.parse(l); pending.get(m.id)?.(m); });
  const call = (id, method, params) => new Promise((resolve) => { pending.set(id, resolve); c.write(`${JSON.stringify({ id, method, params })}\n`); });
  try {
    const hello = await call(1, 'connect', { agent: 'ai', token: e.agentToken });
    assert.ok(hello.result, JSON.stringify(hello.error));
    const after = e.head;
    const read = call(2, 'tool', { tool: 'events_read', args: { after_seq: after, types: ['note.*'], wait_ms: 2000 } });
    let answeredBeforeNote = false;
    read.then(() => { answeredBeforeNote = !e.log.facts.some((f) => f.type === 'note.created'); });
    await new Promise((r) => { setTimeout(r, 150); });
    assert.ok(!e.dispatch({ type: 'note.create', actor: OP, data: { slide: 3, body: '等待中寫入的筆記' } }).rejected);
    const res = (await read).result;
    return { ok: res.ok, count: res.result?.facts?.filter((f) => f.type === 'note.created').length ?? 0, answeredBeforeNote };
  } finally { c.destroy(); await sock.close(); cleanup(); }
}

test('mcp-bridge：events_read 帶 wait_ms 時在 socket 那一層等，新筆記寫入後才回傳並讀得到；不等的連線讀不到', async () => {
  const waited = await waitedRead(25000);
  assert.deepEqual(waited, { ok: true, count: 1, answeredBeforeNote: false });
  const broken = await waitedRead(0);
  assert.deepEqual(broken, { ok: true, count: 0, answeredBeforeNote: true });
});

// 真實模型冒煙（2026-12-08，docs/history/ai-smoke/ai-smoke-quick-actions-propose.json）：與會者要求改一個沒有標記的標題，修改者不知道
// 「頁碼加文字」的寫法，兩次 rev_propose 都是 schema_invalid，0 筆提案。mock 卡帶照抄正確寫法，所以劇情抓不到。
test('rev_propose：工具說明附「頁碼加文字」的操作範例；寫錯形狀時錯誤訊息指出正確寫法；照範例對沒標記的元素提案會成立', () => {
  const { e, cleanup } = setup({ definition: 'claude-external', roles: ['editor'] });
  try {
    const surface = JSON.parse(fs.readFileSync(path.join(ROOT, 'specs', 'tools', 'tool-surface.json'), 'utf8'));
    const desc = surface.tools.find((t) => t.name === 'rev_propose').description;
    const m = /範例：(\{.*\})/.exec(desc);
    assert.ok(m, `rev_propose 的說明沒有可照抄的操作範例：${desc}`);
    const example = JSON.parse(m[1]);
    assert.ok(Number.isInteger(example.target?.anchor?.slide) && typeof example.target.anchor.text === 'string', '範例的目標要用頁碼加文字');
    assert.ok(!e.mcpConnect({ session: 's1', agent: 'ai', token: e.agentToken }).rejected);
    const work0 = fs.readFileSync(path.join(e.meetingDir, 'work', 'deck.html'), 'utf8');
    // 冒煙那次的兩種寫法：slide 放在操作最外層；target 寫成 { slide, selector }
    for (const op of [
      { op: 'set_text', slide: 3, target: 'h2.sub', before: '逾期明細', after: '逾期明細（第 1 週）' },
      { op: 'set_text', target: { slide: 3, selector: 'h2.sub' }, before: '逾期明細', after: '逾期明細（第 1 週）' },
    ]) {
      const r = e.mcpTool('s1', 'rev_propose', { base_seq: e.head, summary: '標題加上週次', ops: [op] });
      assert.equal(r.ok, false);
      assert.equal(r.error.code, 'schema_invalid');
      assert.match(r.error.message, /\{"anchor":\{"slide":頁碼,"text":"/, `錯誤訊息沒有指出正確寫法：${r.error.message.slice(0, 200)}`);
    }
    const good = { ...example, target: { anchor: { slide: 3, text: '逾期明細' } }, before: '逾期明細', after: '逾期明細（第 1 週）' };
    const r = e.mcpTool('s1', 'rev_propose', { base_seq: e.head, summary: '標題加上週次', ops: [good] });
    assert.equal(r.ok, true, r.error?.message);
    const revs = Object.values(e.state.revisions).filter((x) => x.origin === 'tool');
    assert.deepEqual(revs.map((x) => x.state), ['proposed']);
    assert.equal(fs.readFileSync(path.join(e.meetingDir, 'work', 'deck.html'), 'utf8'), work0, '提案不可以改到工作副本');
  } finally { cleanup(); }
});

// M5：AI 不能自己翻頁。deck_goto 只留下一筆請求（ai.tool.called 記下頁碼與理由）；主持人同意後由外殼以主持人的身分翻頁。
test('deck_goto：只送出翻頁請求，不寫 deck.navigated；同意或拒絕只處理一次；超出頁數與沒有這個工具的角色被拒絕', () => {
  const sdk = fakeSdk(() => [{ delta: '收到。' }]);
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder', 'editor'], loadSdk: sdk.loadSdk });
  try {
    assert.ok(!e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } }).rejected);
    const signals = [];
    e.onSignal((s) => { if (s.type.startsWith('ai.navigate.')) signals.push(s); });
    const cur = e.state.deck.current.index;
    const r = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'deck_goto', args: { to: 3, reason: '答案在第 3 頁的表格' } });
    assert.equal(r.ok, true, r.error?.message);
    assert.equal(e.state.deck.current.index, cur, 'AI 的請求不可以直接翻頁');
    assert.equal(e.log.facts.some((f) => f.type === 'deck.navigated' && f.actor.kind === 'agent'), false);
    const called = e.log.facts.filter((f) => f.type === 'ai.tool.called' && f.data.tool === 'deck_goto').at(-1);
    assert.deepEqual([called.data.result.to, called.data.result.reason], [3, '答案在第 3 頁的表格']);
    assert.deepEqual(e.pendingNavRequests().map((x) => [x.to, x.status]), [[3, 'pending']]);
    assert.equal(signals[0].type, 'ai.navigate.requested');
    const id = r.result.request;
    assert.equal(e.resolveNavRequest(id, true).status, 'approved');
    assert.equal(e.resolveNavRequest(id, false), null, '同一筆請求只能處理一次');
    assert.deepEqual(e.pendingNavRequests(), []);
    const far = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'deck_goto', args: { to: 999, reason: 'x' } });
    assert.equal(far.error.code, 'not_found');
    const editor = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'editor', tool: 'deck_goto', args: { to: 2, reason: 'x' } });
    assert.equal(editor.error.code, 'permission_denied');
  } finally { cleanup(); }
});

// 查證規則 R3：還沒做的功能不能回空結果。會前資料（S18）沒做，context_* 回 feature_disabled，模型不會把「沒做」讀成「沒有資料」。
test('會前資料工具還沒實作：context_list、context_search、context_read 回 feature_disabled，不回空清單', () => {
  const sdk = fakeSdk(() => [{ delta: '收到。' }]);
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder'], loadSdk: sdk.loadSdk });
  try {
    assert.ok(!e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } }).rejected);
    for (const [tool, args] of [['context_list', {}], ['context_search', { query: '逾期' }], ['context_read', { source: 'c_0001' }]]) {
      const r = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool, args });
      assert.equal(r.ok, false, `${tool} 不應成功：${JSON.stringify(r)}`);
      assert.equal(r.error.code, 'feature_disabled', `${tool}：${JSON.stringify(r.error)}`);
    }
    const called = e.log.facts.filter((f) => f.type === 'ai.tool.called').map((f) => [f.data.tool, f.data.ok]);
    assert.deepEqual(called, [['context_list', false], ['context_search', false], ['context_read', false]]);
  } finally { cleanup(); }
});

// verify 底下不呼叫真實模型：verify 啟動測試時拿掉 MWAI_CLAUDE_SDK_DIR 與 ANTHROPIC_API_KEY 並設 MWAI_VERIFY=1。
// 這時 loadClaudeSdk 一律拒絕（SDK 已隨 ACP 套件裝在 node_modules，docs/17），任何誤用真實模型的測試都會失敗。單獨執行這個檔（沒有 MWAI_VERIFY）時略過。
test('verify 環境：載入不到真實的 Claude Agent SDK', { skip: process.env.MWAI_VERIFY !== '1' && '只在 npm run verify 底下檢查' }, async () => {
  assert.equal(process.env.MWAI_CLAUDE_SDK_DIR, undefined);
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
  await assert.rejects(() => loadClaudeSdk(), /verify 底下不載入真實的 Claude Agent SDK/);
});

// 2026-12-10 真 Claude 實測：deck_slide 的 html 格式回 `this.slideHtml is not a function`，AI 讀不到元素原本的樣式
test('deck_slide format html：回這一頁的原始 HTML（工作副本），內容與 text 格式對得上', () => {
  const sdk = fakeSdk(() => [{ delta: '收到。' }]);
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder', 'editor'], loadSdk: sdk.loadSdk });
  try {
    assert.ok(!e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } }).rejected);
    const html = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'deck_slide', args: { index: 2, format: 'html' } });
    assert.equal(html.ok, true, html.error?.message);
    const text = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'deck_slide', args: { index: 2 } });
    assert.equal(html.result.format, 'html');
    assert.match(html.result.content, /^<[a-z]/i, '是 HTML、從這一頁的元素開始');
    assert.match(html.result.content, />\s*$/);
    const firstLine = text.result.content.split('\n')[0];
    assert.ok(html.result.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').includes(firstLine.slice(0, 6)), `HTML 裡有這一頁的文字：${firstLine}`);
    const other = e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'deck_slide', args: { index: 3, format: 'html' } });
    assert.notEqual(other.result.content, html.result.content, '不同頁回不同的 HTML');
  } finally { cleanup(); }
});

// docs/19 助手記憶：memory_note 寫成 kind 為 memory 的筆記；沒有 app 注入 engine.memory 就不提供；滿了回 limit_reached
test('memory_note：沒注入就 feature_disabled；記下成為 memory 筆記（不產生 notes/ 檔、不算一般筆記）；滿了回 limit_reached', () => {
  const sdk = fakeSdk(() => [{ delta: '收到。' }]);
  const { e, cleanup } = setup({ definition: 'claude-managed', roles: ['responder'], loadSdk: sdk.loadSdk });
  try {
    assert.ok(!e.dispatch({ type: 'agent.attach', actor: OP, data: { agent: 'ai' } }).rejected);
    const call = (body) => e.callAgentTool({ agentId: 'ai', via: 'managed', role: 'responder', tool: 'memory_note', args: { base_seq: e.head, body } });
    const off = call('回答控制在三句內');
    assert.equal(off.ok, false);
    assert.equal(off.error.code, 'feature_disabled');
    let n = 0;
    e.memory = { count: () => n, limit: 2 };
    const ok = call('回答控制在三句內');
    assert.equal(ok.ok, true, JSON.stringify(ok.error));
    const note = e.state.notes[ok.result.note];
    assert.equal(note.kind, 'memory');
    assert.equal(note.body, '回答控制在三句內');
    assert.equal(fs.existsSync(path.join(e.meetingDir, 'notes', `${note.id}.md`)), false, 'memory 筆記不產生 notes/ 下的檔案');
    assert.equal(notesWithFiles(e.state).some((x) => x.id === note.id), false, '不算一般筆記');
    n = 2;
    const full = call('再記一條');
    assert.equal(full.ok, false);
    assert.equal(full.error.code, 'limit_reached');
    assert.match(full.error.message, /2 條（上限）/);
    const tooLong = call('長'.repeat(201));
    assert.equal(tooLong.error.code, 'schema_invalid', '一條最多 200 字');
  } finally { cleanup(); }
});
