#!/usr/bin/env node
// 測試用的假 ACP agent（docs/13）。真的照 ACP v1 走 JSON-RPC，也真的啟動 session/new 給的 MCP server（mcp-bridge）呼叫引擎的工具。
// 提問裡的指令：
//   [perm:edit|delete|execute|fetch|read|read-outside]  向 app 要權限，回答裡寫出 app 的決定
//   [perm-read:<絕對路徑>]  要讀指定路徑的權限；[cwd] 回報行程的工作目錄
//   [tool:<名稱>]   經 MCP 呼叫引擎的工具，回答裡寫出結果的前 200 字
//   [slow]          等到 app 送 session/cancel 才結束（stopReason cancelled）
//   [reply:文字]    回答就是這段文字（不加「收到：」）
//   [crash]         行程直接結束（exit 3）
// 參數：--load 宣告支援 session/load；--load-fails 宣告支援但載入一律失敗；--no-embed 不支援內嵌資源；--fail-init initialize 就回錯誤。
// 環境變數 FAKE_ACP_LOG：每則收到的 session/prompt 記一行（測試用來檢查開場知識只送一次）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const argv = process.argv.slice(2);
const LOAD_FAILS = argv.includes('--load-fails');
const LOAD = LOAD_FAILS || argv.includes('--load');
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const logp = process.env.FAKE_ACP_LOG;
const log = (o) => { if (logp) fs.appendFileSync(logp, `${JSON.stringify(o)}\n`); };
let nextId = 1000;
const pending = new Map();
const request = (method, params) => new Promise((resolve) => { const id = nextId++; pending.set(id, resolve); out({ jsonrpc: '2.0', id, method, params }); });
const sessions = new Map(); // id → { mcp, history: [] }
let cancelled = null;
let cost = 0;

function startMcp(server) {
  const p = spawn(server.command, server.args || [], { env: { ...process.env, ...Object.fromEntries((server.env || []).map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waits = new Map();
  let id = 1;
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waits.get(m.id)?.(m); waits.delete(m.id); });
  const call = (method, params) => new Promise((r) => { const i = id++; waits.set(i, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`); });
  const ready = call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-acp', version: '0' } }).then(() => call('tools/list', {}));
  return { proc: p, call, ready };
}

const say = (sessionId, text) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });

async function prompt({ sessionId, prompt }) {
  // 環境變數 FAKE_ACP_DELAY_MS：回答前先等一下（截「回答中」的畫面用）
  if (process.env.FAKE_ACP_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_ACP_DELAY_MS)));
  const s = sessions.get(sessionId);
  const texts = prompt.map((b) => (b.type === 'text' ? b.text : b.type === 'resource' ? b.resource.text : '')).join('\n');
  log({ sessionId, kinds: prompt.map((b) => b.type), has_knowledge: /開場知識|# 開場知識/.test(texts) || prompt.some((b) => b.type === 'resource'), text: prompt.at(-1).text, has_rules: /以下是你的工作規則/.test(texts) });
  const q = prompt.at(-1).text;
  s.history.push(q);
  if (q.includes('[crash]')) process.exit(3);
  const gen = q.match(/MWAI-GEN 頁數：(\d+)/);
  if (gen) {
    // 示範簡報：照提示詞回一個 json 程式碼框（[gen-bad] 回壞掉的內容，測試錯誤處理）
    const n = Number(gen[1]);
    const pages = Array.from({ length: n }, (_, i) => (i === 0
      ? { title: '假的示範簡報', bullets: ['由假的 ACP agent 產生'], say: '大家好，這是測試用的示範簡報。' }
      : { title: `第 ${i + 1} 頁：重點 ${i}`, bullets: [`要點 ${i}-1`, `要點 ${i}-2`], say: `這一頁講重點 ${i}。` }));
    say(sessionId, q.includes('[gen-bad]') ? '這不是 JSON' : `\`\`\`json\n${JSON.stringify({ title: '假的示範簡報', pages })}\n\`\`\``);
  } else if (/\[reply:[^\]]+\]/.test(q)) say(sessionId, [...q.matchAll(/\[reply:([^\]]+)\]/g)].at(-1)[1]); // 照指定的文字回答（docs/21 筆記模式的出處核對）
  else say(sessionId, `收到：${q.split('\n').at(-1).slice(0, 60)}。`);
  for (const m of new Map([...q.matchAll(/\[perm:([a-z-]+)\]/g)].map((x) => [x[1], x])).values()) { // 時間軸摘要裡也有同一句提問：去重
    const kind = m[1] === 'read-outside' ? 'read' : m[1];
    const loc = m[1] === 'read-outside' ? '/etc/hosts' : path.join(process.cwd(), 'index.html');
    const r = await request('session/request_permission', { sessionId, toolCall: { toolCallId: `tc${nextId}`, title: `${m[1]} 測試`, kind, locations: [{ path: loc }] }, options: [{ optionId: 'ok', name: '允許', kind: 'allow_once' }, { optionId: 'no', name: '拒絕', kind: 'reject_once' }] });
    say(sessionId, ` 權限 ${m[1]}=${r.outcome.outcome === 'selected' ? r.outcome.optionId : r.outcome.outcome}。`);
  }
  if (q.includes('[cwd]')) say(sessionId, ` 工作目錄=${process.cwd()}。`);
  for (const m of new Map([...q.matchAll(/\[perm-read:([^\]]+)\]/g)].map((x) => [x[1], x])).values()) {
    const r = await request('session/request_permission', { sessionId, toolCall: { toolCallId: `tc${nextId}`, title: '讀指定路徑', kind: 'read', locations: [{ path: m[1] }] }, options: [{ optionId: 'ok', name: '允許', kind: 'allow_once' }, { optionId: 'no', name: '拒絕', kind: 'reject_once' }] });
    say(sessionId, ` 讀 ${path.basename(m[1])}=${r.outcome.outcome === 'selected' ? r.outcome.optionId : r.outcome.outcome}。`);
  }
  // [remember:文字]：先用 meeting_snapshot 取 head_seq，再呼叫 memory_note（docs/19）
  // 時間軸摘要（#seq 開頭的行）裡引用的舊提問與筆記不算新的指令
  const own = q.split('\n').filter((l) => !/^#\d+ /.test(l)).join('\n');
  for (const m of new Map([...own.matchAll(/\[remember:([^\]]+)\]/g)].map((x) => [x[1], x])).values()) {
    await s.mcp.ready;
    const snap = await s.mcp.call('tools/call', { name: 'meeting_snapshot', arguments: {} });
    const head = JSON.parse(snap.result.content[0].text).head_seq;
    const r = await s.mcp.call('tools/call', { name: 'memory_note', arguments: { base_seq: head, body: m[1] } });
    say(sessionId, ` 記住 ${m[1]}：${r.result ? r.result.content[0].text.slice(0, 120) : `錯誤 ${JSON.stringify(r.error)}`}`);
  }
  for (const m of new Map([...q.matchAll(/\[tool:([a-z_]+)\]/g)].map((x) => [x[1], x])).values()) {
    await s.mcp.ready;
    const r = await s.mcp.call('tools/call', { name: m[1], arguments: {} });
    say(sessionId, ` 工具 ${m[1]}：${r.result ? r.result.content[0].text.slice(0, 200) : `錯誤 ${JSON.stringify(r.error)}`}`);
  }
  cost += 0.01;
  out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 100, size: 1000, cost: { amount: Math.round(cost * 100) / 100, currency: 'USD' } } } });
  if (own.includes('[slow]')) { // 時間軸摘要裡舊筆記的 [slow] 不算
    await new Promise((r) => { cancelled = r; });
    return { stopReason: 'cancelled' };
  }
  return { stopReason: 'end_turn' };
}

const handlers = {
  initialize: () => {
    if (argv.includes('--fail-init')) throw new Error('假的初始化失敗');
    return { protocolVersion: 1, agentCapabilities: { loadSession: LOAD, promptCapabilities: { embeddedContext: !argv.includes('--no-embed') } }, agentInfo: { name: 'fake-acp', version: '0.1.0' } };
  },
  'session/new': ({ cwd, mcpServers, systemPrompt, _meta }) => {
    if (systemPrompt && argv.includes('--no-system-prompt')) throw new Error('Unsupported systemPrompt');
    const id = `fake-${Date.now().toString(36)}-${sessions.size + 1}`;
    sessions.set(id, { mcp: startMcp(mcpServers[0]), history: [], cwd });
    log({ new: id, cwd, system_prompt: systemPrompt ?? null, setting_sources: _meta?.claudeCode?.options?.settingSources ?? null });
    return { sessionId: id };
  },
  'session/load': ({ sessionId, mcpServers, _meta }) => {
    if (!LOAD) throw new Error('不支援 session/load');
    if (LOAD_FAILS) throw new Error(`找不到 session ${sessionId}（例：起始目錄改了，agent 依目錄存的舊 session 找不到）`);
    sessions.set(sessionId, { mcp: startMcp(mcpServers[0]), history: [] });
    log({ load: sessionId, setting_sources: _meta?.claudeCode?.options?.settingSources ?? null });
    return {};
  },
  'session/prompt': prompt,
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
  if (m.method === 'session/cancel') { cancelled?.(); cancelled = null; return; }
  const h = handlers[m.method];
  if (!h) { out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } }); return; }
  try { out({ jsonrpc: '2.0', id: m.id, result: await h(m.params || {}) }); } catch (e) { out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: e.message } }); }
});
