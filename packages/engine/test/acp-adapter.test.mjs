// acp adapter（docs/13）：真的啟動假 ACP agent 行程、真的經 mcp-bridge 呼叫工具。第 1 層證明不變式 A1、A5、A6 與續接。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAcpAdapter, decidePermission, insideRoots } from '../src/adapters/acp.mjs';
import { spawnAgentProcess, createToolsOpener } from '../src/node/acp-transport.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'fixtures', 'fake-acp-agent.mjs');

function setup(flags = [], extra = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-acp-t-')));
  const logFile = path.join(dir, 'prompts.ndjson');
  const calls = [];
  const def = { id: 'acp-fake', adapter: 'acp', command: { argv: [process.execPath, FAKE, ...flags], env: { FAKE_ACP_LOG: logFile } } };
  const adapter = createAcpAdapter({
    def, spawnAgent: spawnAgentProcess, openTools: createToolsOpener({ runDir: dir }),
    sessionOptions: () => ({ cwd: dir, roots: [dir], knowledge: '# 開場知識\n這是測試簡報。', ...extra }),
  });
  const spec = { role: 'responder', tools: [{ name: 'meeting_snapshot' }], callTool: async (tool, args, ctx) => { calls.push({ tool, turn: ctx.turn }); return { ok: true, result: { phase: 'live', current: 3 } }; } };
  const s = adapter.start(spec);
  const events = [];
  s.onEvent((e) => events.push(e));
  const ask = (turn, prompt) => { s.send({ turn, prompt }); return waitFor(() => events.find((e) => e.turn === turn && (e.type === 'completed' || e.type === 'error'))); };
  const textOf = (turn) => events.filter((e) => e.turn === turn && e.type === 'delta').map((e) => e.text).join('');
  const prompts = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, s, events, ask, textOf, calls, prompts, cleanup: () => { s.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
async function waitFor(fn, ms = 8000) {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('等不到'); await new Promise((r) => setTimeout(r, 20)); }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('權限判斷：只有讀、搜尋、思考而且路徑在允許的目錄內才允許', () => {
  assert.equal(insideRoots('/a/b/c.html', ['/a/b']), true);
  assert.equal(insideRoots('/a/bc/x', ['/a/b']), false, '前綴相同但不是子目錄');
  for (const kind of ['edit', 'delete', 'move', 'execute', 'fetch', 'other']) assert.equal(decidePermission({ kind }, ['/a']).allow, false, kind);
  assert.equal(decidePermission({ kind: 'read', locations: [{ path: '/a/x' }] }, ['/a']).allow, true);
  assert.equal(decidePermission({ kind: 'read', locations: [{ path: '/etc/hosts' }] }, ['/a']).allow, false);
});

test('一輪問答：文字串流、經 mcp-bridge 呼叫引擎工具（帶著這一輪）、費用取差額；開場知識只送第一則', async () => {
  const t = setup();
  try {
    const done = await t.ask('t_1', '這頁講什麼？[tool:meeting_snapshot]');
    assert.equal(done.type, 'completed', JSON.stringify(t.events));
    assert.equal(done.stop, 'end');
    assert.equal(done.cost_usd, 0.01);
    assert.match(t.textOf('t_1'), /收到：這頁講什麼/);
    assert.match(t.textOf('t_1'), /工具 meeting_snapshot：\{"phase":"live","current":3\}/);
    assert.deepEqual(t.calls, [{ tool: 'meeting_snapshot', turn: 't_1' }]);
    const d2 = await t.ask('t_2', '追問');
    assert.equal(d2.cost_usd, 0.01, '累計 0.02，這一輪是差額 0.01');
    const p = t.prompts().filter((x) => x.text);
    assert.deepEqual(p.map((x) => x.has_knowledge), [true, false]);
    assert.deepEqual(p[0].kinds, ['resource', 'text'], '支援內嵌資源時開場知識用 resource');
  } finally { t.cleanup(); }
});

test('A1：改檔、刪除、執行、連網、讀目錄外一律拒絕；讀起始目錄內允許', async () => {
  const t = setup();
  try {
    await t.ask('t_1', '[perm:edit][perm:delete][perm:execute][perm:fetch][perm:read-outside][perm:read]');
    const txt = t.textOf('t_1');
    for (const k of ['edit', 'delete', 'execute', 'fetch', 'read-outside']) assert.match(txt, new RegExp(`權限 ${k}=no`), txt);
    assert.match(txt, /權限 read=ok/);
    assert.equal(t.events.filter((e) => e.type === 'permission' && !e.allow).length, 5);
  } finally { t.cleanup(); }
});

test('取消：session/cancel 後這一輪以 cancelled 結束，session 繼續可用', async () => {
  const t = setup();
  try {
    t.s.send({ turn: 't_1', prompt: '[slow]' });
    await waitFor(() => t.events.find((e) => e.turn === 't_1' && e.type === 'delta'));
    t.s.cancel('t_1');
    const d = await waitFor(() => t.events.find((e) => e.turn === 't_1' && e.type === 'completed'));
    assert.equal(d.stop, 'cancelled');
    assert.equal((await t.ask('t_2', '還在嗎')).stop, 'end');
  } finally { t.cleanup(); }
});

test('A5：agent 行程掛掉，進行中的一輪以錯誤結束、之後的提問也立即回錯誤；A6：stop 會結束行程', async () => {
  const t = setup();
  try {
    await t.ask('t_0', '先問一題');
    const pid = t.s.info().pid;
    const d = await t.ask('t_1', '[crash]');
    assert.equal(d.type, 'error');
    assert.match(d.message, /agent 行程結束了（exit 3）/);
    const d2 = await t.ask('t_2', '再問');
    assert.match(d2.message, /請重新啟動助手/);
    assert.equal(alive(pid), false);
  } finally { t.cleanup(); }
  const t2 = setup();
  await t2.ask('t_1', 'hi');
  const pid2 = t2.s.info().pid;
  t2.cleanup();
  await waitFor(() => !alive(pid2), 4000);
});

test('啟動失敗：initialize 回錯誤，提問以「助手沒有啟動」結束', async () => {
  const t = setup(['--fail-init']);
  try {
    const d = await t.ask('t_1', 'hi');
    assert.equal(d.type, 'error');
    assert.match(d.message, /助手沒有啟動：initialize：假的初始化失敗/);
  } finally { t.cleanup(); }
});

test('續接：agent 支援 session/load 就接回原 session、不再送開場知識；不支援就開新的並附之前的問答', async () => {
  const a = setup(['--load'], { resumeSessionId: 'fake-old-1' });
  try {
    await a.ask('t_1', '接著問');
    assert.equal(a.s.info().loaded, true);
    assert.equal(a.s.info().session_id, 'fake-old-1');
    assert.equal(a.prompts().find((x) => x.text).has_knowledge, false);
  } finally { a.cleanup(); }
  const b = setup(['--no-embed'], { resumeSessionId: 'fake-old-1', historyText: '問：上次的問題\n答：上次的回答' });
  try {
    await b.ask('t_1', '接著問');
    assert.equal(b.s.info().loaded, false);
    const p = b.prompts().find((x) => x.text);
    assert.equal(p.has_knowledge, true);
    assert.deepEqual(p.kinds, ['text', 'text', 'text'], '不支援內嵌資源：開場知識、之前的問答、提問都用文字');
  } finally { b.cleanup(); }
});

test('續接失敗：agent 宣告支援 session/load 但載入失敗（例：起始目錄改了），開新的 session，附開場知識與之前的問答', async () => {
  const a = setup(['--load-fails'], { resumeSessionId: 'fake-old-1', historyText: '問：上次的問題\n答：上次的回答' });
  try {
    await a.ask('t_1', '接著問');
    assert.equal(a.s.info().loaded, false);
    assert.notEqual(a.s.info().session_id, 'fake-old-1');
    const p = a.prompts().find((x) => x.text);
    assert.equal(p.has_knowledge, true);
    assert.deepEqual(p.kinds, ['resource', 'text', 'text'], '開場知識（內嵌資源）、之前的問答、提問');
  } finally { a.cleanup(); }
});

// docs/19：L0 系統提示（append）與只載入 project 層設定；agent 不接受系統提示時退回第一則訊息
test('系統提示：session/new 帶 systemPrompt（append）與 settingSources；第一則訊息不再帶工作規則', async () => {
  const t = setup([], { systemPrompt: '# 工作規則\n1. 先用 app 的工具', settingSources: ['project'] });
  try {
    assert.equal((await t.ask('t_1', '你好')).type, 'completed', JSON.stringify(t.events));
    const all = t.prompts();
    const n = all.find((x) => x.new);
    assert.deepEqual(n.system_prompt, { mode: 'append', content: [{ type: 'text', text: '# 工作規則\n1. 先用 app 的工具' }] });
    assert.deepEqual(n.setting_sources, ['project']);
    const p = all.filter((x) => x.text);
    assert.equal(p[0].has_rules, false, '系統提示已經帶了，第一則不重複');
    assert.equal(p[0].has_knowledge, true);
  } finally { t.cleanup(); }
});

test('系統提示：agent 不接受 systemPrompt → 重試一次不帶，工作規則改放在第一則訊息最前面；續接時 session/load 也帶 settingSources', async () => {
  const t = setup(['--no-system-prompt'], { systemPrompt: '# 工作規則\n1. 先用 app 的工具', settingSources: ['project'] });
  try {
    assert.equal((await t.ask('t_1', '你好')).type, 'completed', JSON.stringify(t.events));
    const all = t.prompts();
    const news = all.filter((x) => x.new);
    assert.equal(news.length, 1, '被拒絕的那次沒有建立 session');
    assert.equal(news[0].system_prompt, null);
    const p = all.filter((x) => x.text);
    assert.deepEqual([p[0].has_rules, p[0].has_knowledge], [true, true]);
  } finally { t.cleanup(); }
  const r = setup(['--load'], { systemPrompt: 'x', settingSources: ['project'], resumeSessionId: 'fake-old-1' });
  try {
    assert.equal((await r.ask('t_1', '接著問')).type, 'completed', JSON.stringify(r.events));
    const load = r.prompts().find((x) => x.load);
    assert.deepEqual(load.setting_sources, ['project']);
  } finally { r.cleanup(); }
});
