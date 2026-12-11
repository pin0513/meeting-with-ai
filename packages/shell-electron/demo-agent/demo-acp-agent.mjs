#!/usr/bin/env node
// 模擬 AI（示範模式，docs/14 E7）：真的 ACP agent 行程，不連網、不呼叫模型、不花錢。
// 「知道這個 app 的 SDK」：session 開好時經 MCP 的 tools/list 讀到 app 開給它的工具清單（名稱、說明、參數），
// 每一輪先用 meeting_snapshot、deck_slide 讀目前這一頁，再依提問挑一條路：
//   翻頁（deck_goto，要主持人同意）、微調元素（rev_propose：改顏色、放大、加粗、改字）、聽眾會問什麼、一句話摘要、
//   app 怎麼操作（從開場知識的操作說明裡找）、其他就講這一頁的重點。
// 清單上沒有的工具不呼叫，回答裡照實說（例：這個角色沒有開修改權限）。
// 也負責示範專案的內容（提示詞裡有 MWAI-GEN 頁數：N）：照主題用固定句型產生 N 頁，不需要 AI。
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sessions = new Map(); // id → { mcp, tools: Map, knowledge: '', cwd }
let cancelled = null;
let cost = 0; // 模擬：永遠 0 USD
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPEED = Number(process.env.MWAI_DEMO_AGENT_DELAY_MS ?? 25); // 模擬逐字出現的間隔；測試設 0

function startMcp(server) {
  const p = spawn(server.command, server.args || [], { env: { ...process.env, ...Object.fromEntries((server.env || []).map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waits = new Map();
  let id = 1;
  readline.createInterface({ input: p.stdout }).on('line', (l) => { let m; try { m = JSON.parse(l); } catch { return; } waits.get(m.id)?.(m); waits.delete(m.id); });
  const call = (method, params) => new Promise((r) => { const i = id++; waits.set(i, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`); });
  const ready = call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mwai-demo-agent', version: '1' } }).then(() => call('tools/list', {}));
  return { proc: p, call, ready };
}

async function tool(s, name, args = {}) {
  if (!s.tools.has(name)) return { missing: true };
  const r = await s.mcp.call('tools/call', { name, arguments: args });
  if (r.error) return { error: r.error.message ?? JSON.stringify(r.error) };
  const text = r.result?.content?.[0]?.text ?? '';
  if (r.result?.isError) {
    // 工具錯誤是 JSON（{"error":{"code","message","head_seq"}}）：拆出代碼與訊息，給人看的只放訊息
    try { const e = JSON.parse(text).error ?? {}; return { error: e.message ?? text, code: e.code ?? null, head: e.head_seq ?? null }; } catch { return { error: text }; }
  }
  try { return { value: JSON.parse(text) }; } catch { return { value: text }; }
}

async function say(sessionId, text) {
  // 模擬串流：一次送幾個字
  const step = 6;
  for (let i = 0; i < text.length; i += step) {
    if (cancelled === 'now') return;
    out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(i, i + step) } } } });
    if (SPEED) await sleep(SPEED);
  }
}

// ── 示範專案的內容（不用 AI）：照主題用固定句型 ──
function demoContent(topic, n) {
  const t = String(topic).replace(/^用\s*\d+\s*頁介紹/, '').replace(/[「」]/g, '').split(/[：:，,]/)[0].trim() || '示範簡報';
  const body = [
    { title: `為什麼要談「${t}」：問題越晚發現越貴`, bullets: ['做到一半才發現方向錯，要重做的東西最多', '先把預期和證據對在一起，問題提早浮現'], say: `先講為什麼。${t}，是因為問題越晚發現，要重做的東西越多。` },
    { title: '怎麼做：動手前寫下完成定義與上限', bullets: ['寫下怎樣算完成、怎麼驗證', '寫下最多願意花多少時間', '超過上限就停下來重新選'], say: '做法很簡單：動手前寫下完成定義、驗證方法和時間上限。' },
    { title: '明天先試一步：挑一件事先結算', bullets: ['挑一張手上的單', '動手前花十分鐘寫結算', '一週後對預估和實際'], say: '明天只要先挑一件事試試看，一週後回頭對一次預估和實際。' },
  ];
  const pages = [{ title: t, bullets: ['示範專案（模擬 AI 產生，內容是固定句型）'], say: `大家好，今天用 ${n} 頁介紹${t}。` }];
  for (let i = 1; i < n; i++) pages.push(body[i - 1] ?? { title: `補充 ${i - 2}：可以再展開的重點`, bullets: ['這一頁是填充用的示範內容', '可以直接改 index.html，app 會熱重載'], say: `第 ${i + 1} 頁是補充。` });
  return { title: t, pages };
}

// app 怎麼操作：從開場知識（app 的操作說明，docs/13 D5）找含關鍵字的列
function helpAnswer(s, sessionId, q, head) {
  const words = [...new Set([...q.replace(/怎麼|如何|請問|可以|這個|一下|要|開|用/g, ' ').matchAll(/[\u4e00-\u9fff]{2,}/g)].flatMap((m) => [m[0], m[0].slice(0, 2), m[0].slice(-2)]))].filter((w) => w.length >= 2);
  const hits = s.knowledge.split('\n').filter((l) => /^\||^- /.test(l) && words.some((w) => l.includes(w))).slice(0, 4);
  if (hits.length) return say(sessionId, `${head}從這個 app 的操作說明（開場知識）找到：\n${hits.join('\n')}`);
  return say(sessionId, `${head}操作說明裡沒找到「${words.join('、')}」。常用的：⌘⇧O 筆記總覽、⌘⇧H 簡報助手、⌘⇧5 對話模式、⌘⇧E 講解這頁。`);
}

// 問題的關鍵字在哪幾頁：用 deck_search（子字串）逐個關鍵字查，命中越長分數越高
async function locate(s, q) {
  const runs = [...q.replace(/怎麼|如何|什麼|為什麼|請問|可以|這個|這頁|一下|要|嗎|呢|的|是|有|在|我|你|們|會|說|講|做|訂|呀|啊/g, ' ').matchAll(/[\u4e00-\u9fff]{2,}|[A-Za-z0-9]{3,}/g)].map((m) => m[0]);
  const keys = new Set();
  for (const r of runs) { keys.add(r); for (let i = 0; i + 2 <= r.length; i++) keys.add(r.slice(i, i + 2)); }
  const score = new Map();
  const line = new Map();
  for (const k of keys) {
    const r = (await tool(s, 'deck_search', { query: k, limit: 50 })).value;
    for (const h of r?.hits ?? []) { score.set(h.index, (score.get(h.index) ?? 0) + k.length); if (!line.has(h.index) || k.length > line.get(h.index).len) line.set(h.index, { ...h, len: k.length, key: k }); }
  }
  return { keys: [...keys], score, line };
}

// 一頁裡最能回答的那一行：含關鍵字最多（長的權重高）的非標題行；都沒有才用標題
async function bestLine(s, page, keys) {
  const sl = (await tool(s, 'deck_slide', { index: page })).value ?? {};
  const ls = String(sl.content ?? '').split('\n').map((x) => x.trim()).filter((x) => x && x !== sl.title);
  const scored = ls.map((l) => [l, keys.filter((k) => l.includes(k)).reduce((n, k) => n + k.length, 0)]).sort((a, b) => b[1] - a[1]);
  return { title: sl.title ?? '', line: scored[0]?.[1] > 0 ? scored[0][0] : (sl.title ?? ls[0] ?? '') };
}

// ── 每一輪 ──
const NUM = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = (s) => (/^\d+$/.test(s) ? Number(s) : NUM[s] ?? null);

async function answer(sessionId, q, full) {
  const s = sessions.get(sessionId);
  await s.mcp.ready;
  const snap = (await tool(s, 'meeting_snapshot')).value ?? {};
  const cur = snap.deck?.current?.index ?? 1;
  const count = snap.deck?.slide_count ?? 1;
  const seq = snap.seq ?? 0;
  const slide = (await tool(s, 'deck_slide', { index: cur })).value ?? {};
  const lines = String(slide.content ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
  const title = slide.title ?? lines[0] ?? `第 ${cur} 頁`;
  const points = lines.filter((x) => x !== title).slice(0, 4);
  // 選取的元素（app 附在提問後面：「提問掛在第 N 頁的元素上（定位點 a_0001）：「文字」」）
  const anchored = full.match(/定位點 (a_\d+)）：「([^」]+)」/);
  const head = '【模擬 AI】';

  // 1. 翻頁
  // 0. 問 app 怎麼操作（「放大鏡怎麼開」不能被當成「放大」）
  // 只有提到 app 的東西（熱鍵、按鈕、模式、總覽…）才算操作問題；「上限要怎麼訂」是內容問題，交給第 6 步找答案所在頁
  const help = /熱鍵|快捷|在哪|按鈕|放大鏡|總覽|匯出|模式|面板|視窗|側欄|助手|語音|圖釘|縮圖|怎麼開|怎麼用|如何開|如何用|怎麼按/.test(q) && !/改成|換成|加上|修改|調整|微調/.test(q);
  if (help) return helpAnswer(s, sessionId, q, head);
  // 這頁的 HTML 結構：用 app 的 deck_slide（html 格式）讀這一頁，回一段 html 程式碼區塊（app 的 HTML 檢視器會畫出畫面，也能切到原始碼）
  if (/html|原始碼|HTML 結構|html 結構/i.test(q)) {
    const h = (await tool(s, 'deck_slide', { index: cur, format: 'html' })).value ?? {};
    const html = String(h.content ?? '').trim();
    if (!html) return say(sessionId, `${head}第 ${cur} 頁讀不到 HTML（這份簡報可能是長文件或由 script 產生）。`);
    const tags = (html.match(/<([a-z][a-z0-9-]*)/gi) ?? []).map((t) => t.slice(1).toLowerCase());
    const top = [...new Set(tags)].slice(0, 6).map((t) => `\`${t}\``).join('、');
    return say(sessionId, `${head}**第 ${cur} 頁「${title}」的 HTML 結構**（用 app 的 \`deck_slide\` html 格式讀的）：\n\n\`\`\`html\n${html}\n\`\`\`\n\n- 標籤 ${tags.length} 個，用到 ${top}\n- 這是工作副本裡的原文，畫面沒有套用簡報的樣式表`);
  }
  const go = q.match(/(?:翻|跳|到)\s*(?:到)?\s*第\s*([0-9一二兩三四五六七八九十]+)\s*頁/) || (q.match(/下一頁/) && ['', String(cur + 1)]) || (q.match(/上一頁/) && ['', String(cur - 1)]);
  if (go) {
    const to = num(go[1]);
    if (!to || to < 1 || to > count) return say(sessionId, `${head}這份簡報只有 ${count} 頁，沒有第 ${go[1]} 頁。`);
    const r = await tool(s, 'deck_goto', { to, reason: `你問的是第 ${to} 頁的內容` });
    if (r.missing) return say(sessionId, `${head}我沒有翻頁的權限（這個助手設定沒有開 navigate）。請自己按 → 翻到第 ${to} 頁。`);
    return say(sessionId, `${head}我請主持人同意翻到第 ${to} 頁（助手窗會出現「同意翻頁」）。翻過去之後可以再問我那一頁的重點。`);
  }

  // 2. 微調元素
  const style = q.match(/紅|藍|綠|顏色|放大|大一點|縮小|小一點|加粗|粗體/);
  const rename = q.match(/(?:改成|換成|加上)\s*[「"]?([^「」"]{1,40})[」"]?/);
  if (style || rename || /修改|調整|微調|改一下/.test(q)) {
    if (!s.tools.has('rev_propose')) return say(sessionId, `${head}這個角色沒有開修改權限（工具清單裡沒有 rev_propose）。在助手窗選「請 AI 修改投影片」再問一次。`);
    // 問題明講「標題」就改標題；否則有選取的元素就改那個元素
    const useSel = anchored && !/標題/.test(q);
    const targetText = useSel ? anchored[2] : title;
    const target = useSel ? { anchor: anchored[1] } : { anchor: { slide: cur, text: targetText } };
    let op;
    let what;
    if (rename && !style) { // 「改成紅色」是改樣式，不是把文字換成「紅色」
      const after = /加上/.test(rename[0]) ? `${targetText}${rename[1]}` : rename[1];
      op = { op: 'set_text', target, before: targetText, after };
      what = `把「${targetText}」改成「${after}」`;
    } else if (/放大|大一點/.test(q)) { op = { op: 'set_style', target, prop: 'font-size', before: null, after: '120%' }; what = `把「${targetText}」放大到 120%`; }
    else if (/縮小|小一點/.test(q)) { op = { op: 'set_style', target, prop: 'font-size', before: null, after: '85%' }; what = `把「${targetText}」縮小到 85%`; }
    else if (/加粗|粗體/.test(q)) { op = { op: 'set_style', target, prop: 'font-weight', before: null, after: '700' }; what = `把「${targetText}」加粗`; }
    else {
      const color = /藍/.test(q) ? '#1f5fbf' : /綠/.test(q) ? '#0b6e69' : '#c0392b';
      op = { op: 'set_style', target, prop: 'color', before: null, after: color };
      what = `把「${targetText}」改成 ${color} 色`;
    }
    let r = await tool(s, 'rev_propose', { base_seq: seq, summary: `模擬 AI：${what}`, ops: [op] });
    // 不知道目前的值（before 填 null）時，引擎回 stale_base 並說出工作副本上目前的值：照它補上 before 再提一次
    const now = r.code === 'stale_base' && String(r.error).match(/目前是 "([^"]*)"/);
    if (now) r = await tool(s, 'rev_propose', { base_seq: r.head ?? seq, summary: `模擬 AI：${what}`, ops: [{ ...op, before: now[1] }] });
    if (r.error) return say(sessionId, `${head}提案沒有成功：${r.error}`);
    return say(sessionId, `${head}我提了一筆修改：${what}（第 ${cur} 頁）。在助手窗或對話模式按「預覽」看效果，按「套用」投影片會熱重載；不要就按「拒絕」。`);
  }

  // 3. 聽眾會問什麼
  if (/聽眾|會問|問題/.test(q)) {
    const qs = (points.length ? points : [title]).slice(0, 3).map((p, i) => `${i + 1}. 「${p.replace(/[。！？]$/, '')}」的依據是什麼？`);
    return say(sessionId, `${head}第 ${cur} 頁「${title}」，聽眾可能會問：\n${qs.join('\n')}\n（依據：第 ${cur} 頁的文字）`);
  }

  // 4. 一句話摘要
  if (/一句|摘要|總結/.test(q)) return say(sessionId, `${head}一句話：${title}${points[0] ? `——${points[0]}` : ''}。（第 ${cur} 頁）`);

  // 6. 具體的問題：先找答案在哪一頁。在這一頁就用這頁回答；別頁講得比較完整就回答並引導翻頁（要主持人同意）
  if (!/這頁|這一頁|講什麼|重點/.test(q)) {
    const loc = await locate(s, q);
    const here = loc.score.get(cur) ?? 0;
    const best = [...loc.score.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[0] !== cur && best[1] > here) {
      const hit = { ...loc.line.get(best[0]), ...(await bestLine(s, best[0], loc.keys)) };
      const r = await tool(s, 'deck_goto', { to: best[0], reason: `你問的「${hit.key}」在第 ${best[0]} 頁講得比較完整` });
      const tail = r.missing ? `可以自己翻到第 ${best[0]} 頁看。` : `我請主持人同意翻到第 ${best[0]} 頁（按「同意翻頁」就過去，按「不用」就留在這頁）。`;
      return say(sessionId, `${head}建議答案：${hit.line}\n這一頁（第 ${cur} 頁）沒有直接講到「${hit.key}」；第 ${best[0]} 頁「${hit.title}」有完整的說明。${tail}\n（依據：第 ${best[0]} 頁）`);
    }
    if (here > 0) {
      const hit = await bestLine(s, cur, loc.keys);
      return say(sessionId, `${head}建議答案：${hit.line}\n就在這一頁（第 ${cur} 頁「${title}」），不用翻頁。（依據：第 ${cur} 頁）`);
    }
  }

  // 7. 預設：這一頁的重點
  const tools = [...s.tools.keys()];
  return say(sessionId, `${head}第 ${cur} 頁「${title}」的重點：\n${(points.length ? points : ['（這一頁只有標題）']).map((p) => `- ${p}`).join('\n')}\n（依據：第 ${cur} 頁。我能用的 app 工具 ${tools.length} 個，例如 ${tools.slice(0, 4).join('、')}；可以叫我「翻到第 2 頁」「把標題改成紅色」「聽眾會問什麼」。）`);
}

async function prompt({ sessionId, prompt: blocks }) {
  const s = sessions.get(sessionId);
  if (!s) throw new Error(`沒有 session ${sessionId}`);
  for (const b of blocks) if (b.type === 'resource' && b.resource?.text) s.knowledge = b.resource.text; else if (b.type === 'text' && /<knowledge>/.test(b.text)) s.knowledge = b.text;
  const full = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const last = blocks.at(-1)?.type === 'text' ? blocks.at(-1).text : full;
  const gen = full.match(/MWAI-GEN 頁數：(\d+)/);
  cancelled = null;
  if (gen) {
    const topic = (full.match(/主題：(.+)/) || [])[1] ?? '示範簡報';
    await say(sessionId, `\`\`\`json\n${JSON.stringify(demoContent(topic, Number(gen[1])))}\n\`\`\``);
  } else {
    // app 送來的文字：時間軸摘要（上次之後…）、提問、目前頁或選取的元素；只取提問那一段
    const q = last.split('\n\n').map((x) => x.trim()).find((x) => x && !/^(上次之後會議裡發生的事|目前在第|提問掛在第|之前的問答|以下是這場簡報的開場知識)/.test(x)) ?? last;
    try { await answer(sessionId, q, last); } catch (e) { await say(sessionId, `【模擬 AI】出錯了：${e.message}`); }
  }
  out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 0, size: 1000, cost: { amount: cost, currency: 'USD' } } } });
  return { stopReason: cancelled === 'now' ? 'cancelled' : 'end_turn' };
}

const handlers = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { embeddedContext: true } }, agentInfo: { name: 'mwai-demo-agent', title: '模擬 AI（示範模式）', version: '1.0.0' } }),
  'session/new': async ({ cwd, mcpServers }) => {
    const id = `demo-${Date.now().toString(36)}-${sessions.size + 1}`;
    const mcp = startMcp(mcpServers[0]);
    const s = { mcp, tools: new Map(), knowledge: '', cwd };
    sessions.set(id, s);
    mcp.ready.then((r) => { for (const t of r.result?.tools ?? []) s.tools.set(t.name, t); });
    await mcp.ready;
    return { sessionId: id };
  },
  'session/prompt': prompt,
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && !m.method) return;
  if (m.method === 'session/cancel') { cancelled = 'now'; return; }
  const h = handlers[m.method];
  if (!h) { if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } }); return; }
  try { out({ jsonrpc: '2.0', id: m.id, result: await h(m.params || {}) }); } catch (e) { out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: e.message } }); }
});
