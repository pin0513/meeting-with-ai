#!/usr/bin/env node
// 產生 UI 擬稿的本機畫布。只用 Node 內建模組，不需要瀏覽器，也不需要任何外部服務的檔案。
//
//   node design/ui-canvas/build.mjs           產生 index.html、boards/、ui-canvas.single.html
//   node design/ui-canvas/build.mjs --check   不寫檔，只比對產出與現有檔案是否一致；不一致時結束碼 1
//
// 輸入（都在 src/）：
//   canvas.json          畫板的位置、大小、標題、順序，以及畫布上的大標題
//   <名稱>.dc.html        一張畫板或一個共用元件的樣板
//   canvas-page.html     畫布頁面的外框（工具列、平移與縮放）
// 另外讀 fonts/（由 fetch-fonts.mjs 抓進來的字型檔）：boards/ 的畫板用這裡的字型，不連線上的字型服務。
// ui-canvas.single.html 要能單獨傳給別人，放不下字型檔，所以它裡面的畫板仍然連 Google Fonts；沒有網路時改用系統字型。
//
// 樣板語法只有四種，這支程式自己展開：
//   {{ 值 }}                               填入 renderVals() 回傳的值；值可以是 true、false、數字、a.b 這種路徑
//   <sc-if value="{{ 值 }}">…</sc-if>      值為真才輸出
//   <sc-for list="{{ 陣列 }}" as="名稱">…</sc-for>   每個元素輸出一次
//   <dc-import name="元件" 屬性="…">        放進另一個樣板；屬性寫成 "{{ true }}" 時傳布林值，其餘傳字串
// 樣板用到沒有定義的值、引用不存在的元件或畫板，一律當成錯誤中止，不輸出空白。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { usedChars } from './fetch-fonts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'src');
const CHECK = process.argv.includes('--check');
const MSG = 'mwai-canvas';

const fail = (msg) => {
  console.error(`build.mjs：${msg}`);
  process.exit(1);
};
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ───────────────────────── 讀樣板 ─────────────────────────

class DCLogic {
  constructor(props) {
    this.props = props;
  }
}

const TAG = /<(sc-if|sc-for|dc-import)\b([^>]*)>|<\/(sc-if|sc-for|dc-import)>/g;
const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

function parseTemplate(stem, tpl) {
  const root = { kind: 'root', children: [] };
  const stack = [root];
  let last = 0;
  for (const m of tpl.matchAll(TAG)) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.children.push({ kind: 'text', text: tpl.slice(last, m.index) });
    last = m.index + m[0].length;
    if (m[1]) {
      const node = { kind: m[1], attrs: attrsOf(m[2]), children: [] };
      top.children.push(node);
      stack.push(node);
    } else {
      if (top.kind !== m[3]) fail(`${stem}：</${m[3]}> 沒有對應的開頭標籤`);
      stack.pop();
    }
  }
  if (stack.length !== 1) fail(`${stem}：<${stack[stack.length - 1].kind}> 沒有結尾標籤`);
  if (last < tpl.length) root.children.push({ kind: 'text', text: tpl.slice(last) });
  return root;
}

const cache = new Map();
function load(stem) {
  if (cache.has(stem)) return cache.get(stem);
  const file = path.join(SRC, `${stem}.dc.html`);
  if (!fs.existsSync(file)) fail(`找不到樣板 src/${stem}.dc.html`);
  const text = fs.readFileSync(file, 'utf8');
  const title = (/<title>([^<]*)<\/title>/.exec(text) || [])[1] || stem;
  const body = /<x-dc>([\s\S]*)<\/x-dc>/.exec(text);
  if (!body) fail(`${stem}：找不到 <x-dc> 區塊`);
  const helmet = /<helmet>([\s\S]*?)<\/helmet>/.exec(body[1]);
  const script = /<script type="text\/x-dc" data-dc-script data-props='([^']*)'>([\s\S]*?)<\/script>/.exec(text);
  if (!script) fail(`${stem}：找不到邏輯區塊`);
  const spec = JSON.parse(script[1]);
  const defaults = Object.fromEntries(Object.entries(spec).filter(([k, v]) => !k.startsWith('$') && v && 'default' in v).map(([k, v]) => [k, v.default]));
  // 邏輯區塊是 src/ 裡自己寫的程式，執行它等同執行這個 repo 的程式；這支程式不讀 src/ 以外的樣板。
  const Component = new Function('DCLogic', `${script[2]}\nreturn Component;`)(DCLogic);
  const links = [];
  let css = '';
  if (helmet) {
    for (const m of helmet[1].matchAll(/<link\b[^>]*>/g)) links.push(m[0]);
    for (const m of helmet[1].matchAll(/<style>([\s\S]*?)<\/style>/g)) css += m[1];
  }
  const tpl = helmet ? body[1].replace(helmet[0], '') : body[1];
  const out = { stem, title, defaults, Component, links, css, tree: parseTemplate(stem, tpl.trim()) };
  cache.set(stem, out);
  return out;
}

// ───────────────────────── 展開樣板 ─────────────────────────

function evalExpr(stem, expr, scope) {
  const e = expr.trim();
  if (e === 'true') return true;
  if (e === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(e)) return Number(e);
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(e)) fail(`${stem}：看不懂的運算式 {{ ${e} }}`);
  let cur = scope;
  for (const key of e.split('.')) {
    if (cur == null || !(key in Object(cur))) fail(`${stem}：樣板用到沒有定義的值 {{ ${e} }}`);
    cur = cur[key];
  }
  return cur;
}
const WHOLE = /^\{\{([^}]*)\}\}$/;
// 填在文字裡的值包一層 <span>，填在屬性裡的值不包。
// 包這一層是為了和原本的畫面一致：字型會依前後文字調整字形（例如數字之間的「×」），元素邊界會讓這個調整不發生。
const fill = (stem, text, scope) =>
  text.replace(/\{\{([^}]*)\}\}/g, (_, e, at) => {
    const v = esc(evalExpr(stem, e, scope));
    const inTag = text.lastIndexOf('<', at) > text.lastIndexOf('>', at);
    return inTag ? v : `<span>${v}</span>`;
  });

function renderNodes(stem, nodes, scope, used) {
  let out = '';
  for (const n of nodes) {
    if (n.kind === 'text') {
      out += fill(stem, n.text, scope);
    } else if (n.kind === 'sc-if') {
      const m = WHOLE.exec(n.attrs.value || '');
      if (!m) fail(`${stem}：<sc-if> 的 value 要寫成 {{ 值 }}`);
      if (evalExpr(stem, m[1], scope)) out += renderNodes(stem, n.children, scope, used);
    } else if (n.kind === 'sc-for') {
      const m = WHOLE.exec(n.attrs.list || '');
      if (!m || !n.attrs.as) fail(`${stem}：<sc-for> 要有 list="{{ 陣列 }}" 與 as="名稱"`);
      const list = evalExpr(stem, m[1], scope);
      if (!Array.isArray(list)) fail(`${stem}：<sc-for> 的 list 不是陣列`);
      for (const item of list) out += renderNodes(stem, n.children, { ...scope, [n.attrs.as]: item }, used);
    } else if (n.kind === 'dc-import') {
      const props = {};
      for (const [k, v] of Object.entries(n.attrs)) {
        if (k === 'name' || k.startsWith('hint-')) continue;
        const m = WHOLE.exec(v);
        props[k] = m ? evalExpr(stem, m[1], scope) : v.replace(/\{\{([^}]*)\}\}/g, (_, e) => String(evalExpr(stem, e, scope)));
      }
      out += renderComponent(n.attrs.name, props, used);
    }
  }
  return out;
}

function renderComponent(stem, props, used) {
  const c = load(stem);
  used.add(stem);
  const vals = new c.Component({ ...c.defaults, ...props }).renderVals();
  return `<div class="mw-part" data-part="${stem}">${renderNodes(stem, c.tree.children, vals, used)}</div>`;
}

// ───────────────────────── 產生每張畫板 ─────────────────────────

const canvas = JSON.parse(fs.readFileSync(path.join(SRC, 'canvas.json'), 'utf8'));
const stems = canvas.order.map((f) => f.replace(/\.dc\.html$/, ''));
for (const f of Object.keys(canvas.boards)) if (!canvas.order.includes(f)) fail(`canvas.json：${f} 在 boards 裡，但不在 order 裡`);
for (const f of canvas.order) if (!canvas.boards[f]) fail(`canvas.json：${f} 在 order 裡，但不在 boards 裡`);

// 放進每張畫板的小段程式：畫板在畫布裡時，連到別張畫板的連結與 Esc 交給畫布處理；單獨開啟時照一般連結走。
const BOARD_SCRIPT = `<script>
(function () {
  if (window.parent === window) return;
  var say = function (m) { m.source = '${MSG}'; window.parent.postMessage(m, '*'); };
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[data-board]') : null;
    if (!a) return;
    e.preventDefault();
    say({ type: 'goto', board: a.getAttribute('data-board') });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') say({ type: 'esc' });
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      var t = e.target && e.target.tagName;
      if (t !== 'INPUT' && t !== 'TEXTAREA' && t !== 'SELECT') say({ type: 'step', dir: e.key === 'ArrowLeft' ? -1 : 1 });
    }
  });
})();
</script>`;

// ───────────────────────── 字型 ─────────────────────────

// src/ 用到的字都要在抓字型當時的清單裡；出現新的字就中止，不讓它悄悄改用系統字型。
const FONTS = path.join(HERE, 'fonts');
{
  const coverageFile = path.join(FONTS, 'coverage.json');
  if (!fs.existsSync(coverageFile) || !fs.existsSync(path.join(FONTS, 'fonts.css'))) fail('找不到 fonts/，請執行 node design/ui-canvas/fetch-fonts.mjs');
  const known = new Set(JSON.parse(fs.readFileSync(coverageFile, 'utf8')).chars);
  const missing = usedChars().filter((c) => !known.has(c));
  if (missing.length) fail(`fonts/ 沒有涵蓋這些字：${missing.join(' ')}。請執行 node design/ui-canvas/fetch-fonts.mjs`);
  for (const m of fs.readFileSync(path.join(FONTS, 'fonts.css'), 'utf8').matchAll(/url\((files\/[^)]+)\)/g)) {
    if (!fs.existsSync(path.join(FONTS, m[1]))) fail(`fonts/fonts.css 提到的 ${m[1]} 不存在，請執行 node design/ui-canvas/fetch-fonts.mjs`);
  }
}
const LOCAL_FONTS = '<link rel="stylesheet" href="../fonts/fonts.css">';

// online 為真時保留樣板原本連 Google Fonts 的寫法（給單一檔案版用）；否則改用 repo 裡的字型
function boardPage(stem, online) {
  const used = new Set();
  let body = renderComponent(stem, {}, used);
  body = body.replace(/href="([A-Za-z0-9]+)\.dc\.html"/g, (_, target) => {
    if (!stems.includes(target)) fail(`${stem}：連結指向不存在的畫板 ${target}`);
    return `href="${target}.html" data-board="${target}"`;
  });
  const links = [];
  let css = '';
  for (const s of used) {
    const c = load(s);
    for (const l of c.links) if (!links.includes(l)) links.push(l);
    for (const line of c.css.split('\n')) if (line.trim() && !css.split('\n').includes(line.trim())) css += `${line.trim()}\n`;
  }
  const b = canvas.boards[`${stem}.dc.html`];
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${b.w}">
<title>${esc(b.title)}</title>
${online ? links.join('\n') : [LOCAL_FONTS, ...links.filter((l) => !/fonts\.googleapis\.com/.test(l))].join('\n')}
<style>
${css}</style>
</head>
<body>
${body}
${BOARD_SCRIPT}
</body>
</html>
`;
}

const pages = Object.fromEntries(stems.map((s) => [s, boardPage(s, false)]));
const pagesOnline = Object.fromEntries(stems.map((s) => [s, boardPage(s, true)]));

// ───────────────────────── 產生畫布頁面 ─────────────────────────

function framesHtml(single) {
  let out = '';
  // 大標題貼在它下面那一排畫板的上方：top 用那一排的上緣，樣式再把它往上移到畫板標題之上
  for (const [id, n] of Object.entries(canvas.notes || {})) {
    const below = Object.values(canvas.boards).map((b) => b.y).filter((y) => y > n.y);
    const rowTop = below.length ? Math.min(...below) : n.y;
    out += `<h2 class="note" data-note="${esc(id)}" style="left:${n.x}px;top:${rowTop}px">${esc(n.text)}</h2>\n`;
  }
  for (const s of stems) {
    const b = canvas.boards[`${s}.dc.html`];
    const frame = single ? `srcdoc="${esc(pagesOnline[s])}"` : `src="boards/${s}.html"`;
    const open = single ? '' : `<a class="open" href="boards/${s}.html" target="_blank" rel="noopener" aria-label="在新分頁單獨開啟 ${esc(b.title)}">單獨開啟</a>`;
    out += `<section class="frame" data-board="${s}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px">
<div class="frame-head"><button type="button" class="frame-title">${esc(b.title)}</button><span class="frame-size">${b.w} × ${b.h}</span>${open}</div>
<div class="frame-body" style="height:${b.h}px"><iframe title="${esc(b.title)}" ${frame} width="${b.w}" height="${b.h}" tabindex="-1"></iframe></div>
</section>
`;
  }
  return out;
}

function canvasPage(single) {
  const tpl = fs.readFileSync(path.join(SRC, 'canvas-page.html'), 'utf8');
  const data = {
    title: canvas.title,
    msg: MSG,
    boards: stems.map((s) => {
      const b = canvas.boards[`${s}.dc.html`];
      return { id: s, title: b.title, x: b.x, y: b.y, w: b.w, h: b.h };
    }),
  };
  for (const mark of ['<!--TITLE-->', '<!--FRAMES-->', '/*DATA*/null']) if (!tpl.includes(mark)) fail(`src/canvas-page.html 少了 ${mark}`);
  return tpl
    .split('<!--TITLE-->').join(esc(canvas.title))
    .replace('<!--FRAMES-->', () => framesHtml(single))
    .replace('/*DATA*/null', () => JSON.stringify(data).replace(/</g, '\\u003c'));
}

// ───────────────────────── 寫檔或比對 ─────────────────────────

const outputs = new Map();
for (const s of stems) outputs.set(`boards/${s}.html`, pages[s]);
outputs.set('index.html', canvasPage(false));
outputs.set('ui-canvas.single.html', canvasPage(true));

const stale = [];
for (const [rel, text] of outputs) {
  const file = path.join(HERE, rel);
  const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text;
  if (same) continue;
  stale.push(rel);
  if (!CHECK) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
const boardsDir = path.join(HERE, 'boards');
const extra = fs.existsSync(boardsDir) ? fs.readdirSync(boardsDir).filter((f) => !outputs.has(`boards/${f}`)) : [];
for (const f of extra) {
  if (CHECK) stale.push(`boards/${f}（src/ 裡已經沒有這張）`);
  else fs.rmSync(path.join(boardsDir, f));
}

if (CHECK) {
  if (stale.length) {
    console.error(`畫布的產出與 src/ 不一致，共 ${stale.length} 個檔案。請執行 node design/ui-canvas/build.mjs：`);
    for (const f of stale) console.error(`  design/ui-canvas/${f}`);
    process.exit(1);
  }
  console.log(`畫布的產出與 src/ 一致（${stems.length} 張畫板、2 個畫布頁面）`);
} else {
  console.log(`已產生 ${stems.length} 張畫板、index.html、ui-canvas.single.html；這次有變動的檔案 ${stale.length} 個${extra.length ? `，移除 ${extra.length} 個多出來的檔案` : ''}`);
}
