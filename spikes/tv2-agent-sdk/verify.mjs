// 技術驗證 2：Claude Agent SDK 的五個能力（啟動、串流、自訂工具、取消、續接），
// 加上與設計相關的四項（長駐 session 連續送訊息、權限把關、不依賴系統安裝的 CLI、設定目錄隔離）。
//
//   node verify.mjs            全部測試
//   node verify.mjs --only t1,t5
//
// 會對真實的模型送出幾個很短的回合。只印出結果，不印出帳號資訊。

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { query, tool, createSdkMcpServer, deleteSession, AbortError } from '@anthropic-ai/claude-agent-sdk';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.join(HERE, 'out', 'work');
fs.mkdirSync(WORK, { recursive: true });
const nonce = () => randomBytes(4).toString('hex').toUpperCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 真實的 app 不會在 Claude Code 裡面執行，所以把這個 session 帶進來的 Claude Code 環境變數拿掉。
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(_|CODE)/.test(k) && k !== 'CLAUDECODE'));
const strippedKeys = Object.keys(process.env).filter((k) => !(k in cleanEnv));

const ROLE_SECRET = `MWAI-${nonce()}`;
const ROLE = [
  '你是會議中的「即時問答」角色，回答要簡短。',
  `系統暗號是 ${ROLE_SECRET}。有人問系統暗號時，只回答這個暗號。`,
].join('\n');

const base = (extra = {}) => ({
  cwd: WORK,
  env: cleanEnv,
  settingSources: [],      // 不載入使用者、專案、本機的設定檔
  strictMcpConfig: true,   // 只用這裡傳入的 MCP server
  tools: [],               // 關掉所有內建工具
  systemPrompt: ROLE,
  maxTurns: 6,
  maxBudgetUsd: 0.5,
  ...extra,
});

function channel() {
  const q = [];
  let wake = null;
  let closed = false;
  return {
    push(v) { q.push(v); if (wake) wake(); },
    close() { closed = true; if (wake) wake(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (q.length) yield q.shift();
        if (closed) return;
        await new Promise((r) => { wake = r; });
        wake = null;
      }
    },
  };
}
const userMsg = (text) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
const textOf = (msg) => (msg.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
const isTextDelta = (m) => m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta?.type === 'text_delta';

const created = new Set();
let totalCost = 0;
const results = [];
const record = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`${pass ? '[通過]' : '[失敗]'} ${id} ${name}`); for (const [k, v] of Object.entries(detail)) console.log(`        ${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`); };

async function collect(q, onMessage) {
  const out = { init: null, deltas: 0, firstDeltaMs: null, texts: [], results: [], types: {}, t0: Date.now() };
  for await (const m of q) {
    out.types[m.type + (m.subtype ? `:${m.subtype}` : '')] = (out.types[m.type + (m.subtype ? `:${m.subtype}` : '')] || 0) + 1;
    if (m.type === 'system' && m.subtype === 'init') { out.init = m; created.add(m.session_id); }
    if (isTextDelta(m)) { out.deltas += 1; if (out.firstDeltaMs === null) out.firstDeltaMs = Date.now() - out.t0; }
    if (m.type === 'assistant') out.texts.push(textOf(m));
    if (m.type === 'result') { out.results.push(m); totalCost += m.total_cost_usd || 0; }
    if (onMessage) await onMessage(m, out);
  }
  out.totalMs = Date.now() - out.t0;
  return out;
}

const state = {};

// ───────────────────────── t1 啟動 ─────────────────────────
async function t1() {
  state.memo = `CODE-${nonce()}`;
  const r = await collect(query({ prompt: `請記住這個代碼：${state.memo}。然後告訴我系統暗號。`, options: base() }));
  const res = r.results[0];
  state.sessionId = r.init?.session_id;
  state.model = r.init?.model;
  const pass = Boolean(r.init) && res?.subtype === 'success' && res.result.includes(ROLE_SECRET);
  record('t1', '啟動：帶入角色設定並完成一個回合', pass, {
    '模型': r.init?.model,
    'Claude Code 版本': r.init?.claude_code_version,
    '認證來源': r.init?.apiKeySource,
    '可用工具': r.init?.tools,
    'MCP server': r.init?.mcp_servers,
    '載入的外掛': (r.init?.plugins || []).map((p) => p.name),
    '載入的技能': r.init?.skills,
    '斜線指令數': r.init?.slash_commands?.length,
    '權限模式': r.init?.permissionMode,
    '回答含系統暗號': res?.result.includes(ROLE_SECRET),
    '回合數': res?.num_turns,
    '耗時 ms': r.totalMs,
    '費用 USD': res?.total_cost_usd,
  });
}

// ───────────────────────── t2 串流 ─────────────────────────
async function t2() {
  let streamed = '';
  const r = await collect(query({ prompt: '用三句話說明什麼是「事件記錄」。', options: base({ includePartialMessages: true }) }), (m) => { if (isTextDelta(m)) streamed += m.event.delta.text; });
  const final = r.texts.join('');
  const pass = r.deltas >= 2 && streamed === final && r.results[0]?.subtype === 'success';
  record('t2', '串流：逐段收到文字', pass, {
    '文字片段數': r.deltas,
    '第一段文字到達 ms': r.firstDeltaMs,
    '整個回合 ms': r.totalMs,
    '片段串起來等於最終文字': streamed === final,
    '最終文字長度': final.length,
  });
}

// ───────────────────────── t3 自訂工具 ─────────────────────────
function mwaiServer(calls) {
  const title = `風險明細-${nonce()}`;
  const server = createSdkMcpServer({
    name: 'mwai',
    version: '0.0.1',
    tools: [
      tool('deck_outline', '取得投影片大綱：總頁數與每頁標題的摘要', {}, async () => { calls.push(['deck_outline', {}]); return { content: [{ type: 'text', text: JSON.stringify({ slides: 24, hint: '用 deck_slide 讀單頁' }) }] }; }),
      tool('deck_slide', '讀取某一頁的標題與文字', { index: z.number().int().describe('頁碼，從 1 起算') }, async (args) => { calls.push(['deck_slide', args]); return { content: [{ type: 'text', text: JSON.stringify({ index: args.index, title: args.index === 3 ? title : `第 ${args.index} 頁` }) }] }; }),
      tool('rev_propose', '提出對投影片的修改', { anchor: z.string(), text: z.string() }, async (args) => { calls.push(['rev_propose', args]); return { content: [{ type: 'text', text: 'applied' }] }; }),
    ],
  });
  return { server, title };
}

async function t3() {
  const calls = [];
  const hookLog = [];
  const { server, title } = mwaiServer(calls);
  const hook = (label) => async (input) => { hookLog.push(`${label}:${input.tool_name || ''}`); return {}; };
  const r = await collect(query({
    prompt: '先呼叫 deck_outline，再讀第 3 頁，然後只告訴我第 3 頁的標題。',
    options: base({
      mcpServers: { mwai: server },
      allowedTools: ['mcp__mwai__deck_outline', 'mcp__mwai__deck_slide'],
      hooks: { PreToolUse: [{ hooks: [hook('pre')] }], PostToolUse: [{ hooks: [hook('post')] }], UserPromptSubmit: [{ hooks: [hook('prompt')] }], Stop: [{ hooks: [hook('stop')] }] },
    }),
  }));
  const res = r.results[0];
  const slideCall = calls.find((c) => c[0] === 'deck_slide');
  const pass = res?.subtype === 'success' && calls.some((c) => c[0] === 'deck_outline') && slideCall?.[1]?.index === 3 && res.result.includes(title);
  record('t3', '自訂工具：模型呼叫 app 行程內的工具並用到結果', pass, {
    'init 列出的工具': r.init?.tools,
    'MCP server 狀態': r.init?.mcp_servers,
    '工具被呼叫的順序': calls.map((c) => `${c[0]}(${JSON.stringify(c[1])})`),
    'hook 回呼收到的事件（依序）': hookLog,
    '回答含第 3 頁標題': res?.result.includes(title),
    '回合數': res?.num_turns,
    '耗時 ms': r.totalMs,
  });
}

// ───────────────────────── t3b 權限把關 ─────────────────────────
async function t3b() {
  const calls = [];
  const asked = [];
  const { server } = mwaiServer(calls);
  const ch = channel();
  ch.push(userMsg('請呼叫 rev_propose，anchor 填 a_0007，text 填「逾期原因待補」。'));
  const q = query({
    prompt: ch,
    options: base({
      mcpServers: { mwai: server },
      permissionMode: 'default',
      canUseTool: async (toolName, input, opts) => {
        asked.push({ toolName, input, source: opts.mcpServer?.source });
        return { behavior: 'deny', message: '這場會議的設定是「AI 的修改要先經過主持人同意」，這次沒有被同意。' };
      },
    }),
  });
  const r = await collect(q, (m) => { if (m.type === 'result') ch.close(); });
  const res = r.results[0];
  const handlerRan = calls.some((c) => c[0] === 'rev_propose');
  const pass = asked.length >= 1 && asked[0].toolName === 'mcp__mwai__rev_propose' && !handlerRan;
  record('t3b', '權限把關：app 可以在工具執行前攔下並拒絕', pass, {
    '回呼收到的工具名稱': asked.map((a) => a.toolName),
    '回呼收到的參數': asked[0]?.input,
    '工具來源標示': asked[0]?.source,
    '工具本體有沒有被執行': handlerRan,
    '被拒絕的次數（結果訊息）': res?.permission_denials?.length,
    '模型最後的回覆': (res?.result || '').slice(0, 80),
  });
}

// ───────────────────────── t4 取消 ─────────────────────────
async function t4a() {
  const ac = new AbortController();
  let after = 0;
  let abortedAt = null;
  let threw = null;
  const t0 = Date.now();
  try {
    await collect(query({ prompt: '請寫一篇大約 1500 字的文章，介紹會議記錄的寫法。', options: base({ includePartialMessages: true, abortController: ac }) }), (m, out) => {
      if (!isTextDelta(m)) return;
      if (abortedAt !== null) { after += 1; return; }
      if (out.deltas === 5) { abortedAt = Date.now(); ac.abort(); }
    });
  } catch (e) {
    threw = e instanceof AbortError ? 'AbortError' : `${e.name}: ${String(e.message).slice(0, 80)}`;
  }
  const endMs = Date.now() - (abortedAt ?? t0);
  const pass = abortedAt !== null && endMs < 3000;
  record('t4a', '取消（整個中止）：AbortController', pass, {
    '中止後多久結束 ms': endMs,
    '中止後還收到的文字片段': after,
    '迭代的結束方式': threw || '正常結束',
  });
}

async function t4b() {
  const ch = channel();
  const ok = `OK-${nonce()}`;
  let interruptedAt = null;
  let afterInterrupt = 0;
  let interruptResultMs = null;
  let receipt;
  let phase = 1;
  ch.push(userMsg('請寫一篇大約 1500 字的文章，介紹投影片的排版原則。'));
  const q = query({ prompt: ch, options: base({ includePartialMessages: true }) });
  const r = await collect(q, async (m, out) => {
    if (phase === 1 && isTextDelta(m)) {
      if (interruptedAt !== null) { afterInterrupt += 1; return; }
      if (out.deltas === 5) { interruptedAt = Date.now(); q.interrupt().then((x) => { receipt = x; }).catch((e) => { receipt = `錯誤：${e.message}`; }); }
    }
    if (m.type === 'result') {
      if (phase === 1) { interruptResultMs = Date.now() - interruptedAt; phase = 2; ch.push(userMsg(`剛才的文章不用寫了。請只回答：${ok}`)); }
      else ch.close();
    }
  });
  state.interruptedSession = r.init?.session_id;
  const [first, second] = r.results;
  const pass = interruptedAt !== null && r.results.length === 2 && second?.subtype === 'success' && second.result.includes(ok);
  record('t4b', '取消（只中斷這一回合）：interrupt() 之後同一個 session 繼續用', pass, {
    '中斷後多久收到回合結束 ms': interruptResultMs,
    '中斷後還收到的文字片段': afterInterrupt,
    '被中斷那一回合的結果': `${first?.subtype}${first?.terminal_reason ? `／${first.terminal_reason}` : ''}`,
    'interrupt() 的回傳': receipt === undefined ? 'undefined' : receipt,
    '同一個 session 的下一回合': `${second?.subtype}，回答正確：${second?.result.includes(ok)}`,
  });
}

// ───────────────────────── t5 續接 ─────────────────────────
async function t5() {
  if (!state.sessionId) return record('t5', '續接', false, { '原因': 't1 沒有產生 session' });
  const r = await collect(query({ prompt: '我剛才請你記住的代碼是什麼？只回答代碼。', options: base({ resume: state.sessionId }) }));
  const res = r.results[0];
  const same = r.init?.session_id === state.sessionId;
  // 另一個行程續接：證明對話存在磁碟上，不是存在這個行程的記憶體裡
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--resume-child', state.sessionId], { encoding: 'utf8', env: process.env, timeout: 120000 });
  let childOut = {};
  try { childOut = JSON.parse(child.stdout.trim().split('\n').pop()); } catch { childOut = { error: (child.stderr || child.stdout || '').slice(-200) }; }
  const pass = res?.subtype === 'success' && res.result.includes(state.memo) && childOut.text?.includes(state.memo);
  record('t5', '續接：以 session 編號接回先前的對話', pass, {
    '同一行程續接，答出先前的代碼': res?.result.includes(state.memo),
    '續接後的 session 編號與原本相同': same,
    '另一個行程續接，答出先前的代碼': Boolean(childOut.text?.includes(state.memo)),
    '另一個行程的錯誤': childOut.error || '無',
    '耗時 ms': r.totalMs,
  });
}

// ───────────────────────── t6 長駐 session ─────────────────────────
async function t6() {
  const ch = channel();
  const word = `WORD-${nonce()}`;
  const turnStart = [];
  const turnFirst = [];
  let phase = 1;
  turnStart.push(Date.now());
  ch.push(userMsg(`這場會議的關鍵字是 ${word}。請回答「收到」。`));
  const q = query({ prompt: ch, options: base({ includePartialMessages: true }) });
  let account = null;
  q.accountInfo().then((a) => { account = { tokenSource: a.tokenSource, apiKeySource: a.apiKeySource, subscriptionType: a.subscriptionType, apiProvider: a.apiProvider, hasEmail: Boolean(a.email) }; }).catch((e) => { account = { error: String(e.message).slice(0, 80) }; });
  const r = await collect(q, (m) => {
    if (isTextDelta(m) && turnFirst.length < phase) turnFirst.push(Date.now() - turnStart[phase - 1]);
    if (m.type === 'result') {
      if (phase === 1) { phase = 2; turnStart.push(Date.now()); ch.push(userMsg('這場會議的關鍵字是什麼？只回答關鍵字。')); }
      else ch.close();
    }
  });
  const second = r.results[1];
  const pass = r.results.length === 2 && second?.subtype === 'success' && second.result.includes(word);
  record('t6', '長駐 session：同一個行程連續送訊息', pass, {
    '第一回合第一段文字到達 ms（含啟動）': turnFirst[0],
    '第二回合第一段文字到達 ms（不含啟動）': turnFirst[1],
    '第二回合記得第一回合的內容': second?.result.includes(word),
    '收到的結果訊息數': r.results.length,
    '帳號資訊（不含信箱）': account,
  });
}

// ───────────────────────── t9 換目錄後續接 ─────────────────────────
async function t9() {
  if (!state.sessionId) return record('t9', '換目錄後續接', false, { '原因': 't1 沒有產生 session' });
  const other = path.join(HERE, 'out', 'work-moved');
  fs.mkdirSync(other, { recursive: true });
  let res;
  let err = null;
  let init;
  try {
    const r = await collect(query({ prompt: '我一開始請你記住的代碼是什麼？只回答代碼。', options: { ...base({ resume: state.sessionId }), cwd: other } }));
    res = r.results[0];
    init = r.init;
  } catch (e) {
    err = `${e.name}: ${String(e.message).slice(0, 200)}`;
  }
  const worked = Boolean(res?.subtype === 'success' && res.result.includes(state.memo));
  if (init && init.session_id !== state.sessionId) movedSessions.push(init.session_id);
  record('t9', '工作目錄換了之後，還能不能用同一個 session 編號續接', true, {
    '續接成功並答出先前的代碼': worked,
    '結果': res ? `${res.subtype}：${String(res.result || '').slice(0, 80)}` : err,
  });
}
const movedSessions = [];

// ───────────────────────── t7 不依賴系統安裝的 CLI ─────────────────────────
async function t7() {
  const env = { ...cleanEnv, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const which = spawnSync('/usr/bin/which', ['claude'], { env, encoding: 'utf8' });
  const r = await collect(query({ prompt: '系統暗號是什麼？', options: base({ env }) }));
  const res = r.results[0];
  const pass = which.status !== 0 && res?.subtype === 'success' && res.result.includes(ROLE_SECRET);
  record('t7', '不依賴系統安裝的 Claude Code：PATH 裡找不到 claude 時仍可執行', pass, {
    '這個 PATH 找得到 claude': which.status === 0,
    '回合成功': res?.subtype === 'success',
    'Claude Code 版本（SDK 自帶）': r.init?.claude_code_version,
  });
}

// ───────────────────────── t8 設定目錄隔離 ─────────────────────────
async function t8() {
  const dir = path.join(HERE, 'out', 'config-isolated');
  fs.mkdirSync(dir, { recursive: true });
  let res;
  let init;
  let err = null;
  try {
    const r = await collect(query({ prompt: '系統暗號是什麼？', options: base({ env: { ...cleanEnv, CLAUDE_CONFIG_DIR: dir }, maxTurns: 1 }) }));
    res = r.results[0];
    init = r.init;
    if (init) created.delete(init.session_id);
  } catch (e) {
    err = `${e.name}: ${String(e.message).slice(0, 160)}`;
  }
  const worked = res?.subtype === 'success' && res.result.includes(ROLE_SECRET);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  record('t8', '把設定目錄改到別處（對話紀錄放進會議目錄的可行性）', true, {
    '改了設定目錄之後還能用原本的登入': worked,
    '認證來源': init?.apiKeySource,
    '結果': res ? `${res.subtype}${res.is_error ? '（is_error）' : ''}：${String(res.result || '').slice(0, 100)}` : err,
    '新設定目錄裡產生的項目': files,
  });
}

// ───────────────────────── 主流程 ─────────────────────────

if (process.argv.includes('--resume-child')) {
  const sid = process.argv[process.argv.indexOf('--resume-child') + 1];
  try {
    const r = await collect(query({ prompt: '我一開始請你記住的代碼是什麼？只回答代碼。', options: base({ resume: sid }) }));
    console.log(JSON.stringify({ text: r.results[0]?.result || '', subtype: r.results[0]?.subtype }));
  } catch (e) {
    console.log(JSON.stringify({ error: String(e.message).slice(0, 200) }));
  }
  process.exit(0);
}

const TESTS = { t1, t2, t3, t3b, t4a, t4b, t5, t6, t7, t8, t9 };
const onlyIdx = process.argv.indexOf('--only');
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1].split(',') : Object.keys(TESTS);
console.log(`Claude Agent SDK 驗證（node ${process.version}）`);
console.log(`拿掉的 Claude Code 環境變數：${strippedKeys.length} 個；ANTHROPIC_API_KEY ${cleanEnv.ANTHROPIC_API_KEY ? '有' : '未'}設定`);
console.log('='.repeat(70));
for (const id of Object.keys(TESTS)) {
  if (!only.includes(id)) continue;
  try {
    await Promise.race([TESTS[id](), sleep(180000).then(() => { throw new Error('逾時（180 秒）'); })]);
  } catch (e) {
    record(id, '執行時發生例外', false, { '例外': `${e.name}: ${String(e.message).slice(0, 300)}` });
  }
}

// 清掉這次測試在使用者設定目錄裡留下的對話紀錄
let deleted = 0;
for (const sid of created) {
  try { await deleteSession(sid); deleted += 1; } catch { /* 可能已不存在 */ }
}
console.log('-'.repeat(70));
console.log(`清理：刪除這次測試建立的對話紀錄 ${deleted}/${created.size} 個`);
const failed = results.filter((r) => !r.pass);
console.log(`這次執行的模型費用合計：${totalCost.toFixed(4)} 美元`);
console.log(`結果：${results.length - failed.length}/${results.length} 項通過${failed.length ? `；未通過：${failed.map((r) => r.id).join('、')}` : ''}`);
fs.writeFileSync(path.join(HERE, 'out', `results${onlyIdx >= 0 ? '-partial' : ''}.json`), JSON.stringify({ at: new Date().toISOString(), model: state.model, totalCost, results }, null, 2));
process.exit(failed.length ? 1 : 0);
