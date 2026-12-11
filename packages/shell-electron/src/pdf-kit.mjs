// PDF 來源檔（docs/15）：把每一頁轉成「頁面圖片＋看不見的文字層」，組成 app 會播的 HTML 簡報；
// 再用一個對照檔（sot-map.json）逐頁記下來源檔與每一頁的 hash，來源檔變了就逐頁比對。
// 這個檔只放不碰視窗的邏輯（第 1 層測試直接呼叫）；實際渲染在 pdf-import.js（離屏視窗裡跑 pdf.js）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STAGE = { width: 1280, height: 720 };
export const SOT_MAP_SCHEMA = 'mwai.sot-map/1';
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const norm = (s) => String(s).normalize('NFKC').replace(/\s+/g, ' ').trim();

// 匯入結果放在 app 的目錄（不寫進使用者的簡報目錄，A4）：imports/<檔名>-<實際路徑雜湊 8 碼>/
export function importDirFor(root, sotPath) {
  const real = fs.realpathSync(sotPath);
  const base = path.basename(real, path.extname(real)).normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'deck';
  return path.join(root, 'imports', `${base}-${sha256(real).slice(0, 8)}`);
}

// 一頁的標題：字最大的那一行（同樣大取最上面的）；沒有字就 null
export function titleOf(items) {
  const xs = items.filter((it) => norm(it.str));
  if (!xs.length) return null;
  const max = Math.max(...xs.map((it) => it.size));
  return norm(xs.filter((it) => it.size >= max - 0.5).sort((a, b) => a.y - b.y)[0].str);
}
export const textOf = (items) => items.map((it) => norm(it.str)).filter(Boolean).join('\n');
// 內文：去掉只有頁碼的行（「3」「3 / 12」「- 3 -」）。插一頁之後後面的頁碼全變，對齊要看內文，不看頁碼
const PAGE_NO = /^[-–—\s]*\d{1,4}(\s*[/／]\s*\d{1,4})?[-–—\s]*$/;
export const bodyOf = (items) => items.map((it) => norm(it.str)).filter((t) => t && !PAGE_NO.test(t)).join('\n');

// pages：[{ img（相對路徑）, width, height（渲染後的像素）, items: [{ str, x, y, w, size }]（同一個像素座標）}]
// 頁面等比縮放、置中放進 1280×720 的舞台；文字層用同樣的縮放，透明但可選取、可搜尋、可定位。
export function buildPdfDeck({ title, pages }) {
  const slides = pages.map((p, i) => {
    const k = Math.min(STAGE.width / p.width, STAGE.height / p.height);
    const ox = (STAGE.width - p.width * k) / 2;
    const oy = (STAGE.height - p.height * k) / 2;
    const t = titleOf(p.items);
    let titled = false;
    const spans = p.items.filter((it) => norm(it.str)).map((it) => {
      const tag = !titled && t && norm(it.str) === t ? 'h2' : 'span';
      if (tag === 'h2') titled = true;
      const st = `left:${(ox + it.x * k).toFixed(1)}px;top:${(oy + it.y * k).toFixed(1)}px;width:${Math.max(1, it.w * k).toFixed(1)}px;font-size:${(it.size * k).toFixed(1)}px`;
      return `  <${tag} class="t" style="${st}">${esc(it.str)}</${tag}>`;
    });
    const img = `  <img class="pg-img" src="${esc(p.img)}" alt="" style="left:${ox.toFixed(1)}px;top:${oy.toFixed(1)}px;width:${(p.width * k).toFixed(1)}px;height:${(p.height * k).toFixed(1)}px">`;
    return `<section class="slide" data-page="${i + 1}">\n${img}\n${spans.join('\n')}\n</section>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<!-- MeetingWithAI：由 PDF 轉出（每頁圖片＋透明文字層）。這是產生的檔，改了會在下次來源檔更新時被覆蓋；對照檔是同目錄的 sot-map.json。 -->
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#1F2733}
#stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
#deck{width:${STAGE.width}px;height:${STAGE.height}px;position:relative;transform-origin:center center}
.slide{position:absolute;inset:0;background:#fff;display:none;overflow:hidden}
.slide.on{display:block}
.pg-img{position:absolute;user-select:none;pointer-events:none}
.t{position:absolute;color:transparent;white-space:pre;line-height:1;font-family:-apple-system,"PingFang TC","Noto Sans TC",sans-serif;font-weight:normal}
.t::selection{background:rgba(232,116,42,.35)}
</style>
</head>
<body>
<div id="stage"><div id="deck">
${slides}
</div></div>
<script>
(function(){
 const sl=[...document.querySelectorAll('.slide')];let cur=0;
 function go(i){cur=Math.max(0,Math.min(sl.length-1,i));sl.forEach((x,k)=>x.classList.toggle('on',k===cur));history.replaceState(null,'','#'+(cur+1));}
 document.addEventListener('keydown',e=>{if(['ArrowRight','PageDown',' ','ArrowDown'].includes(e.key)){e.preventDefault();go(cur+1)}else if(['ArrowLeft','PageUp','ArrowUp'].includes(e.key)){e.preventDefault();go(cur-1)}else if(e.key==='Home'){go(0)}else if(e.key==='End'){go(sl.length-1)}});
 function fit(){const k=Math.min(innerWidth/${STAGE.width},innerHeight/${STAGE.height});document.getElementById('deck').style.transform='scale('+k+')';}
 addEventListener('resize',fit);fit();
 go((parseInt(location.hash.slice(1))||1)-1);
})();
</script>
</body>
</html>
`;
}

// 對照檔的每一頁：圖片與文字各自的 hash（文字正規化後算，字型渲染的細微差異不影響文字 hash）
export function pageEntry({ index, img, pngBytes, items }) {
  return { index, img, title: titleOf(items), text_sha256: sha256(textOf(items)), body_sha256: sha256(bodyOf(items)), image_sha256: sha256(pngBytes), body: bodyOf(items).slice(0, 4000) };
}

// 新舊兩版逐頁對齊：用內文 hash（不含頁碼）的最長共同子序列對齊，插頁、刪頁不會讓後面整批錯位。
// 對不上的頁：夾在同兩個對齊點之間的新舊頁，按內文相似度（字元 bigram 的 Jaccard）由高到低配對，
// 相似度 ≥ SIMILAR 的算「改動」，配不到的算新增或刪除。
// 內文一樣但畫面不同（頁碼、圖片、配色）另外列 kind: image，摘要裡跟內容改動分開說。
export const SIMILAR = 0.3;
const bigrams = (s) => { const t = String(s ?? '').replace(/\s+/g, ''); const out = new Set(); for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2)); return out; };
export function similarity(p, q) {
  const a = bigrams(p.body ?? p.title); const b = bigrams(q.body ?? q.title);
  if (!a.size && !b.size) return 1;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}
export function diffPages(oldPages, newPages) {
  const a = oldPages.map((p) => p.body_sha256 ?? p.text_sha256);
  const b = newPages.map((p) => p.body_sha256 ?? p.text_sha256);
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  const out = { same: [], changed: [], added: [], removed: [], moved: [] };
  let pi = 0; let pj = 0;
  const gap = (i1, j1) => {
    const olds = []; const news = [];
    for (let i = pi; i < i1; i++) olds.push(i);
    for (let j = pj; j < j1; j++) news.push(j);
    const cand = [];
    for (const i of olds) for (const j of news) cand.push({ i, j, s: similarity(oldPages[i], newPages[j]) });
    cand.sort((x, y) => y.s - x.s || x.i - y.i || x.j - y.j);
    const usedI = new Set(); const usedJ = new Set();
    for (const c of cand) {
      if (c.s < SIMILAR || usedI.has(c.i) || usedJ.has(c.j)) continue;
      usedI.add(c.i); usedJ.add(c.j);
      out.changed.push({ from: c.i + 1, to: c.j + 1, kind: 'text', similarity: Math.round(c.s * 100) / 100, title: newPages[c.j].title });
    }
    for (const i of olds) if (!usedI.has(i)) out.removed.push({ from: i + 1, title: oldPages[i].title });
    for (const j of news) if (!usedJ.has(j)) out.added.push({ to: j + 1, title: newPages[j].title });
  };
  for (const [i, j] of pairs) {
    gap(i, j);
    if (oldPages[i].image_sha256 !== newPages[j].image_sha256) out.changed.push({ from: i + 1, to: j + 1, kind: 'image', title: newPages[j].title });
    else out.same.push({ from: i + 1, to: j + 1 });
    if (i !== j) out.moved.push({ from: i + 1, to: j + 1 });
    pi = i + 1; pj = j + 1;
  }
  gap(a.length, b.length);
  // 頁序調動：刪掉的頁跟新增的頁內文一模一樣＝同一頁換了位置，不算刪除加新增
  for (const r of [...out.removed]) {
    const k = out.added.findIndex((x) => b[x.to - 1] === a[r.from - 1]);
    if (k < 0) continue;
    const [ad] = out.added.splice(k, 1);
    out.removed.splice(out.removed.indexOf(r), 1);
    out.moved.push({ from: r.from, to: ad.to, reordered: true });
    if (oldPages[r.from - 1].image_sha256 !== newPages[ad.to - 1].image_sha256) out.changed.push({ from: r.from, to: ad.to, kind: 'image', title: newPages[ad.to - 1].title });
  }
  out.changed.sort((x, y) => x.to - y.to);
  return out;
}

// 一句話摘要（開啟時的提醒、AI 對版的提示用）
export function diffSummary(d) {
  const parts = [];
  const text = d.changed.filter((c) => c.kind === 'text');
  const image = d.changed.filter((c) => c.kind === 'image');
  if (text.length) parts.push(`改動 ${text.length} 頁（新版第 ${text.map((c) => c.to).join('、')} 頁）`);
  if (d.added.length) parts.push(`新增 ${d.added.length} 頁（新版第 ${d.added.map((c) => c.to).join('、')} 頁）`);
  if (d.removed.length) parts.push(`刪除 ${d.removed.length} 頁（舊版第 ${d.removed.map((c) => c.from).join('、')} 頁）`);
  if (image.length) parts.push(`${image.length} 頁內文沒變、只有畫面不同（新版第 ${image.map((c) => c.to).join('、')} 頁，可能只是頁碼或圖片）`);
  const reordered = d.moved.filter((m) => m.reordered);
  if (reordered.length) parts.push(`${reordered.length} 頁換了位置（${reordered.map((m) => `舊第 ${m.from} 頁→新第 ${m.to} 頁`).join('、')}）`);
  return parts.length ? parts.join('；') : '每一頁都沒變';
}

export function readSotMap(dir) {
  const f = path.join(dir, 'sot-map.json');
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}
export const fileSha256 = (f) => sha256(fs.readFileSync(f));
