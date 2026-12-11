// 開始畫面（docs/14）：沒有指定簡報時，選「開啟簡報檔」「最近的專案」或「建立示範專案」。
// 這個檔只放不碰視窗的邏輯（第 1 層測試直接呼叫）：列專案、檢查 AI 認證、示範簡報的提示詞、解析 AI 回的內容、產生 HTML 與逐字稿。
// 示範簡報的設計：AI 只回內容（JSON），HTML 與逐字稿由 app 依固定範本產生——
//   版面一定是 app 播得動的結構，agent 也不需要寫檔權限（docs/13 A1 不變）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { agentsOf, copyStats, workCopiesFor } from './workspace.mjs';

export const RECENT_LIMIT = 50; // 最近的專案最多列 50 份（docs/14 E17）

export const DEMO_PAGES = { min: 1, max: 10, default: 3 };
export const DEMO_TOPIC = '用 3 頁介紹「先算清楚再動手」：為什麼要先結算、怎麼做、明天可以先試哪一步';

// 最近的專案：app 底下 workspaces/*/workspace.json（每份簡報一個，docs/13 A3），新的在前
// drift：null＝同步；'sot'＝來源檔在工作副本之後變了；'both'＝來源檔變了、工作副本也有修改（雙向偏離）
function driftOf(w) {
  const mp = w.mapping;
  if (!mp?.source_sha256 || !fs.existsSync(w.deck_path)) return null;
  if (w.sot?.import_dir) { // PDF 來源：比原檔跟對照檔記的版本（修改時間不同才算 hash）
    const sm = (() => { try { return JSON.parse(fs.readFileSync(path.join(w.sot.import_dir, 'sot-map.json'), 'utf8')); } catch { return null; } })();
    if (sm && fs.existsSync(w.sot.path) && fs.statSync(w.sot.path).mtimeMs !== sm.source.mtime_ms && crypto.createHash('sha256').update(fs.readFileSync(w.sot.path)).digest('hex') !== sm.source.sha256) return mp?.work_revisions ? 'both' : 'sot';
  }
  let changed = mp.drift === 'sot' || mp.drift === 'both';
  if (!changed) {
    const mt = fs.statSync(w.deck_path).mtimeMs;
    if (mt !== mp.source_mtime_ms) changed = crypto.createHash('sha256').update(fs.readFileSync(w.deck_path)).digest('hex') !== mp.source_sha256;
  }
  return changed ? (mp.work_revisions ? 'both' : 'sot') : null;
}
// 沒存標題時用檔名；檔名是 index（示範專案、網站式簡報）才用資料夾名稱
export function deckTitle(file) {
  const base = path.basename(file, path.extname(file));
  return base.toLowerCase() === 'index' ? path.basename(path.dirname(file)) : base;
}
// 同一份來源檔的各份工作副本（E18）：最近用過的在前；給開始畫面選要接回哪一份
export function copiesOf(wsDir) {
  // 建立時間取自會議目錄名稱（YYYYMMDD-HHMM-…）：最後使用時間可能好幾份都一樣（例如搬進工作目錄時一起被改過）
  const createdOf = (id) => { const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(id); return m ? `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}` : null; };
  return workCopiesFor(null, null, wsDir).map((c) => ({ id: c.id, label: c.label, created: createdOf(c.id), at: c.at, agent: agentsOf(c.dir)?.[0]?.definition ?? null, ...copyStats(c.dir) }));
}
export function listProjects(root, limit = RECENT_LIMIT) {
  const dir = path.join(root, 'workspaces');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name, 'workspace.json');
    if (!fs.existsSync(f)) continue;
    try {
      const w = JSON.parse(fs.readFileSync(f, 'utf8'));
      // 工作目錄裡的路徑存成相對路徑（docs/18 R4）：解析成絕對路徑再用
      const abs = (p) => (p && !path.isAbsolute(p) ? path.join(dir, name, p) : p);
      w.deck_path = abs(w.deck_path);
      if (w.sot?.import_dir) w.sot.import_dir = abs(w.sot.import_dir);
      w.meetings = (w.meetings ?? []).map(abs);
      const src = w.binding?.original ?? w.sot?.path ?? w.deck_path; // PDF 來源：開的是原檔（開啟時再檢查要不要重新轉換）；用備份時仍開原檔路徑（不見就再改用備份）
      // SOT 狀態（docs/18）：原檔不在 → 開啟時會改用備份（或找回搬家的原檔）
      const sotState = fs.existsSync(src) ? 'original' : 'backup';
      out.push({ id: name, sot_state: sotState, deckPath: src, kind: w.sot?.kind ?? 'html', title: w.title ?? deckTitle(src), updated: w.updated ?? w.created ?? null, copies: (w.meetings ?? []).filter((d) => fs.existsSync(path.join(d, 'events.ndjson'))).length, drift: driftOf(w), exists: fs.existsSync(src), meetings: (w.meetings ?? []).length, dir: path.join(dir, name) });
    } catch { /* 壞掉的 workspace.json 不列 */ }
  }
  return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated))).slice(0, limit)
    .map((p) => (p.copies > 1 ? { ...p, workCopies: copiesOf(p.dir) } : p));
}

// AI 認證：agents/<id>.yaml 的 auth_check。run(argv, timeoutMs) → { code, stdout, error }
// 回 { ok, state: 'ok'|'not_logged_in'|'no_check'|'error', message }。沒有設定 auth_check 的 agent 目前不支援示範（只先支援 Claude）。
export async function checkAuth(def, run) {
  if (!def) return { ok: false, state: 'error', message: '找不到 AI 接法的設定' };
  if (def.simulated) return { ok: true, state: 'ok', message: `${def.display}：不需要登入、不連網、不花錢` };
  const c = def.auth_check;
  if (!c) return { ok: false, state: 'no_check', message: `${def.display} 還不支援（目前只支援 Claude）` };
  const r = await run(c.argv, c.timeout_ms);
  if (r.error) return { ok: false, state: 'error', message: `執行 ${c.argv.join(' ')} 失敗：${r.error}。${c.hint}` };
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 不是 JSON */ }
  if (j && j[c.json_field] === true) return { ok: true, state: 'ok', message: `${def.display}：已登入${j.authMethod ? `（${j.authMethod}）` : ''}` };
  return { ok: false, state: 'not_logged_in', message: c.hint };
}

// 給 AI 的提示詞：只要內容，用 JSON 回；頁數固定
export function buildGenPrompt({ topic, pages }) {
  return [
    `請幫我做一份 ${pages} 頁的簡報內容。主題：${topic}`,
    '',
    `只回一個 json 程式碼框，不要其他文字。格式：`,
    '```json',
    '{ "title": "簡報標題", "pages": [ { "title": "這一頁的標題（一句結論）", "bullets": ["重點一", "重點二"], "say": "這一頁要講的話（兩到四句）" } ] }',
    '```',
    '',
    `規則：pages 剛好 ${pages} 個；第一頁是封面（bullets 放副標）；每頁 bullets 2 到 4 個、每個 30 字以內；用繁體中文（台灣用語）；不要編造數字與出處。`,
    `（MWAI-GEN 頁數：${pages}）`,
  ].join('\n');
}

// 解析 AI 的回覆：抓第一個 json 程式碼框（沒有框就整段），檢查頁數與欄位
export function parseDeckJson(text, pages) {
  const m = String(text).match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  let d;
  try { d = JSON.parse((m ? m[1] : text).trim()); } catch (e) { throw new Error(`AI 回的內容不是 JSON：${e.message}`); }
  if (!d || !Array.isArray(d.pages) || !d.pages.length) throw new Error('AI 回的內容沒有 pages');
  if (d.pages.length > DEMO_PAGES.max) throw new Error(`AI 回了 ${d.pages.length} 頁，上限 ${DEMO_PAGES.max}`);
  if (pages && d.pages.length !== pages) throw new Error(`要 ${pages} 頁，AI 回了 ${d.pages.length} 頁`);
  const str = (v) => String(v ?? '').trim();
  return {
    title: str(d.title) || str(d.pages[0].title) || '示範簡報',
    pages: d.pages.map((p, i) => {
      const title = str(p.title);
      if (!title) throw new Error(`第 ${i + 1} 頁沒有標題`);
      return { title, bullets: (Array.isArray(p.bullets) ? p.bullets : []).map(str).filter(Boolean).slice(0, 6), say: str(p.say) };
    }),
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// 固定範本：1280×720 舞台、.slide 以 class on 切換、鍵盤翻頁、網址 #頁碼（與 fixtures/decks 的結構相同，app 的 profile 認得）
export function renderDeck(c) {
  const slides = c.pages.map((p, i) => i === 0
    ? `<section class="slide cover">\n <h1>${esc(p.title)}</h1>\n${p.bullets.map((b) => ` <p class="sub">${esc(b)}</p>`).join('\n')}\n <span class="pg"></span>\n</section>`
    : `<section class="slide">\n <h2>${esc(p.title)}</h2>\n <ul>\n${p.bullets.map((b) => `  <li>${esc(b)}</li>`).join('\n')}\n </ul>\n <aside class="notes" style="display:none">${esc(p.say)}</aside>\n <span class="pg"></span>\n</section>`).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.title)}</title>
<!-- MeetingWithAI 示範專案：內容由 AI 產生（JSON），版面由 app 的固定範本產生。可以直接改這個檔，app 會熱重載。 -->
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#1F2733;font-family:-apple-system,"PingFang TC","Noto Sans TC",sans-serif;color:#17202B}
#stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
#deck{width:1280px;height:720px;position:relative;transform-origin:center center}
.slide{position:absolute;inset:0;background:#F7F6F2;padding:64px 80px 56px;display:none;flex-direction:column;overflow:hidden}
.slide.on{display:flex}
.cover{justify-content:center;background:#0B6E69;color:#fff}
h1{font-size:60px;line-height:1.2;margin-bottom:24px}
h2{font-size:42px;line-height:1.3;margin-bottom:28px}
.sub{font-size:26px;opacity:.9;margin-top:8px}
ul{padding-left:1.2em}
li{font-size:28px;line-height:1.6;margin:10px 0}
.pg{position:absolute;right:32px;bottom:20px;font-size:15px;color:#6B7280}
.cover .pg{color:#D8F0EE}
</style>
</head>
<body>
<div id="stage"><div id="deck">
${slides}
</div></div>
<script>
(function(){
 const sl=[...document.querySelectorAll('.slide')];let cur=0;
 sl.forEach((x,i)=>{const p=x.querySelector('.pg');if(p)p.textContent=(i+1)+' / '+sl.length;});
 function go(i){cur=Math.max(0,Math.min(sl.length-1,i));sl.forEach((x,k)=>x.classList.toggle('on',k===cur));history.replaceState(null,'','#'+(cur+1));}
 document.addEventListener('keydown',e=>{if(['ArrowRight','PageDown',' ','ArrowDown'].includes(e.key)){e.preventDefault();go(cur+1)}else if(['ArrowLeft','PageUp','ArrowUp'].includes(e.key)){e.preventDefault();go(cur-1)}else if(e.key==='Home')go(0);else if(e.key==='End')go(sl.length-1);});
 function fit(){const k=Math.min(innerWidth/1280,innerHeight/720);document.getElementById('deck').style.transform='scale('+k+')';}
 addEventListener('resize',fit);fit();
 go((parseInt(location.hash.slice(1))||1)-1);
})();
</script>
</body>
</html>
`;
}

// 逐字稿：app 的格式（## 頁碼｜id｜標題、時長、重點、承接、正文），放在簡報旁邊，app 自己找得到
export function renderTranscript(c) {
  const secs = (s) => Math.max(5, Math.round(String(s).length / 5));
  return [`# 逐字稿：${c.title}`, '', 'ⓘ [通知] 由 MeetingWithAI 示範專案產生；內容是 AI 的草稿，講之前請自己順過一遍。', '',
    ...c.pages.flatMap((p, i) => [
      `## ${i + 1}｜s${i + 1}｜${p.title}`,
      `- 章節：${i === 0 ? '封面' : '正文'}`,
      `- 時長：約 ${secs(p.say || p.title)} 秒`,
      '- 重點：',
      ...(p.bullets.length ? p.bullets : [p.title]).map((b, k) => `  ${k + 1}. ${b}`),
      `- 承接：${i === 0 ? '開場' : `接著看第 ${i + 1} 頁。`}`,
      '',
      p.say || `${p.title}。`,
      '',
    ])].join('\n');
}

// 示範專案放在使用者選的目錄底下的 demo-<時間>/：index.html 與 index.transcript.md，加一份 prompt.md 記下怎麼產生的
export function writeDemoProject(dir, content, { topic, pages, agent, cost_usd = null, now = new Date() }) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
  const proj = path.join(dir, `demo-${stamp}`);
  fs.mkdirSync(proj, { recursive: true });
  const deck = path.join(proj, 'index.html');
  fs.writeFileSync(deck, renderDeck(content));
  fs.writeFileSync(path.join(proj, 'index.transcript.md'), renderTranscript(content));
  fs.writeFileSync(path.join(proj, 'prompt.md'), [`# 這份示範簡報怎麼產生的`, '', `- 時間：${now.toISOString()}`, `- AI：${agent}`, `- 頁數：${pages}`, `- 費用：${cost_usd ?? '（agent 沒有回報）'} USD`, '', '## 主題', '', topic, ''].join('\n'));
  return { dir: proj, deck };
}

// 產生示範簡報的內容：開一個 ACP session（起始目錄＝示範目錄、沒有工具、讀寫權限同 docs/13 A1），問一輪，解析 JSON。
// makeAdapter(def, sessionOptions) → AgentAdapter（main 用 createAcpAdapter；測試用假 agent）
export async function generateDemoContent({ def, makeAdapter, topic, pages, cwd, onText = () => {}, timeoutMs = 240000 }) {
  const adapter = makeAdapter(def, () => ({ cwd, roots: [cwd], knowledge: null, tools: [] }));
  const s = adapter.start({ role: 'generator', tools: [] });
  let text = '';
  try {
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`AI 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回完`)), timeoutMs);
      s.onEvent((ev) => {
        if (ev.turn !== 'gen') return;
        if (ev.type === 'delta') { text += ev.text; onText(text); } else if (ev.type === 'error') { clearTimeout(timer); reject(new Error(ev.message)); } else if (ev.type === 'completed') { clearTimeout(timer); ev.stop === 'end' ? resolve(ev) : reject(new Error(`AI 沒有正常回完（${ev.stop}）`)); }
      });
    });
    s.send({ turn: 'gen', prompt: buildGenPrompt({ topic, pages }), digest: [] });
    const end = await done;
    return { content: parseDeckJson(text, pages), text, cost_usd: end.cost_usd ?? null, info: s.info?.() ?? null };
  } finally { try { s.stop(); } catch { /* 已結束 */ } }
}
