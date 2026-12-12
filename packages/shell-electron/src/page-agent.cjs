// page-agent：注入投影片頁面的 preload（sandbox、contextIsolation）。只在隔離的 world 裡操作 DOM，不把任何 API 暴露給頁面。
// 職責：
//   1. 攔截翻頁按鍵交給引擎（引擎是目前頁的唯一真相），再依辨識規則的 nav 設定把頁面翻過去。
//   2. 選取模式：滑鼠移過的元素加外框，點一下送出「元素文字＋同一頁裡第幾個命中」，由引擎在工作副本上算定位點。
//   3. 圖釘：在被標記的元素上畫圓點；可一鍵全部隱藏。
//   4. 回報元素外框（冒煙測試量不相交用）。
//   5. 簡報自己翻頁時（點擊等），跟上畫面並回報 main（M3B）。
//   6. M5：放大鏡（整頁跟著滑鼠放大）、示範解說的字幕列與框出元素。
// 文字比對的算法與 packages/core/src/anchor.mjs 的 findAllByText 相同（最內層、含 open shadow root），兩邊要一起改。
const { ipcRenderer } = require('electron');

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
let profile = null; // { slide_selector, sections, nav, slide_count }
let current = 1;
let selectMode = false;
let pins = []; // [{ id, slide, text }]
let pinsHidden = false;
let overlay = null;
let hoverEl = null;

function composedText(el) {
  if (el.nodeType === Node.TEXT_NODE) return el.textContent;
  if (el.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = el.tagName.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'template') return '';
  const kids = el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes;
  let out = '';
  for (const k of kids) out += composedText(k);
  return out;
}

function elementKids(el) {
  const root = el.shadowRoot || el;
  return [...root.children].filter((c) => c.tagName.toLowerCase() !== 'template');
}

function findAllByText(rootEl, text, range) {
  const want = norm(text);
  const hits = [];
  const visit = (el) => {
    for (const c of elementKids(el)) {
      if (range && !range(c)) continue;
      if (!norm(composedText(c)).includes(want)) continue;
      const before = hits.length;
      visit(c);
      if (hits.length === before) hits.push(c);
    }
  };
  visit(rootEl);
  return hits;
}

// 投影片：slide_selector 命中的元素；長文件：sections.root 底下的標題
function slideEls() {
  if (!profile?.slide_selector) return [];
  return [...document.querySelectorAll(profile.slide_selector)];
}
function sectionHeads() {
  if (!profile?.sections) return [];
  const root = document.querySelector(profile.sections.root) || document.body;
  return [...root.querySelectorAll(profile.sections.heading_selectors.join(', '))];
}
// 某一頁的根與範圍：投影片是該頁元素；長文件是 root，範圍是這一節標題到下一節標題之間
function scopeOf(index) {
  if (profile?.sections) {
    const heads = sectionHeads();
    const root = document.querySelector(profile.sections.root) || document.body;
    const h = heads[index - 1];
    const next = heads[index];
    if (!h) return { root, range: null };
    const range = (el) => {
      const afterStart = h === el || (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || el.contains(h);
      const beforeEnd = !next || (next.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) || el.contains(next);
      return Boolean(afterStart && beforeEnd);
    };
    return { root, range };
  }
  const els = slideEls();
  return { root: els[index - 1] || document.body, range: null };
}

function sectionIndexOf(el) {
  const heads = sectionHeads();
  let idx = 1;
  heads.forEach((h, i) => { if (h === el || (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) idx = i + 1; });
  return idx;
}

// ───────────── 翻頁 ─────────────

let synthetic = false;
function goto(index) {
  current = index;
  inflight = { index, at: Date.now() };
  const nav = profile?.nav || {};
  const els = slideEls();
  if (nav.kind === 'hash') {
    const n = index - 1 + (nav.index_base ?? 1);
    location.hash = (nav.pattern || '#{n}').replace('{n}', String(n)).replace(/^#/, '');
  } else if (nav.kind === 'class-toggle' && els.length) {
    const cls = nav.active_class || ['active'];
    els.forEach((el, i) => { for (const c of cls) el.classList.remove(c); if (i === index - 1) el.classList.add(cls[0]); });
    els[index - 1]?.scrollIntoView({ block: 'start' });
  } else if (nav.kind === 'display-toggle' && els.length) {
    els.forEach((el, i) => { el.style.display = i === index - 1 ? '' : (nav.hidden_value || 'none'); });
  } else if (nav.kind === 'scroll-into-view') {
    sectionHeads()[index - 1]?.scrollIntoView({ block: nav.block || 'start', behavior: nav.behavior === 'smooth' ? 'smooth' : 'instant' });
  } else if (nav.kind === 'keyboard') {
    // 交給投影片自己的 script：送出對應的按鍵（標記為合成，攔截時放行）
    const key = (dir) => { synthetic = true; document.dispatchEvent(new KeyboardEvent('keydown', { key: dir, bubbles: true })); synthetic = false; };
    const delta = index - (goto.last || 1);
    for (let i = 0; i < Math.abs(delta); i++) key(delta > 0 ? nav.next_key || 'ArrowRight' : nav.prev_key || 'ArrowLeft');
  } else if (els[index - 1]) {
    els[index - 1].scrollIntoView({ block: 'start' });
  }
  goto.last = index;
  // 簡報同步照做（class-toggle、display-toggle、keyboard 的同步處理）時，畫面已在目標頁：直接算落地
  if (profile?.slide_selector && visibleSlideIndex() === index) inflight = null;
  setTimeout(drawPins, 30);
}

// 簡報自己翻頁（例如它的 script 處理滑鼠點擊）：引擎不知道，畫面與引擎的目前頁就會不一致。
// 監看投影片元素的 class、style、hidden；畫面上「只剩一頁看得到」而且不是目前頁時，
// 改認那一頁，回報給 main 寫成 deck.navigate（引擎仍是目前頁的唯一真相，只是跟上畫面）。
// 同時看得到兩頁以上（轉場中、捲動式）時不判斷，等下一次變化。
// 在 MutationObserver 的回呼裡同步判斷，不用 setTimeout 或 requestAnimationFrame：
// 隱藏或在背景的視窗會節流計時器（M3B 實測在高負載下延後到量測之後），變更回呼不受影響。
function visibleSlideIndex() {
  const els = slideEls();
  const vis = [];
  els.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) vis.push(i + 1);
  });
  return vis.length === 1 ? vis[0] : null;
}
// 自己發出的翻頁（goto）還沒落地時不判斷：否則連按兩下時，會把「還停在上一頁的畫面」當成簡報自己翻回去。
// 落地＝畫面上看得到的就是 goto 的目標；簡報不照做（例如已在最後一頁）時，SETTLE_MS 之後的下一次變化恢復判斷。
const SETTLE_MS = 1000;
let inflight = null; // { index, at }
function checkSelfNavigation() {
  if (!profile?.slide_selector || profile.slide_count <= 1) return;
  const idx = visibleSlideIndex();
  if (inflight) {
    if (idx === inflight.index || Date.now() - inflight.at > SETTLE_MS) inflight = null;
    else return;
  }
  if (!idx || idx === current) return;
  current = idx;
  goto.last = idx;
  hidePickMenu(); // 換頁了，選單對不上元素
  ipcRenderer.send('agent:observed', { index: idx });
  drawPins();
}
let observer = null;
function observeSlides() {
  observer?.disconnect();
  if (!profile?.slide_selector) return;
  observer = new MutationObserver(checkSelfNavigation);
  for (const el of slideEls()) {
    observer.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    // 外層容器（例如 stage-hash 的 .stage）切換時，投影片元素本身的屬性不變
    if (el.parentElement) observer.observe(el.parentElement, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }
}

const NAV_KEYS = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };
window.addEventListener('keydown', (e) => {
  if (synthetic || !profile) return;
  if (e.key === 'Escape' && selectMode) { setSelectMode(false); ipcRenderer.send('agent:select-mode', false); e.preventDefault(); return; }
  // 只有一頁（辨識不出分頁）時不攔截，讓投影片自己處理
  if (profile.slide_count <= 1) return;
  if (NAV_KEYS[e.key] !== undefined || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    e.stopImmediatePropagation();
    ipcRenderer.send('agent:key', e.key === 'Home' ? { to: 1 } : e.key === 'End' ? { to: profile.slide_count } : { by: NAV_KEYS[e.key] });
  }
}, true);

// ───────────── 選取模式 ─────────────

function ensureOverlay() {
  if (overlay) return overlay;
  const host = document.createElement('mwai-overlay');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = '<style>.box{position:fixed;border:2px solid #e8742a;border-radius:3px;pointer-events:none}.pin{position:fixed;width:14px;height:14px;border-radius:50%;background:#e8742a;border:2px solid #fff;box-shadow:0 0 0 1px #e8742a;pointer-events:none}'
    + '.spot{position:fixed;border:3px solid #f5b400;border-radius:8px;box-shadow:0 0 0 9999px rgba(0,0,0,.28),0 0 18px rgba(245,180,0,.8);pointer-events:none}'
    + '.sub{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:min(1100px,92vw);overflow:auto;background:rgba(16,20,28,.88);color:#fff;font:500 26px/1.55 -apple-system,"PingFang TC","Noto Sans TC",sans-serif;padding:14px 22px;border-radius:12px;pointer-events:none;box-shadow:0 6px 24px rgba(0,0,0,.35)}'
    + '.sub.below{transform:none;bottom:auto;max-width:none;font-size:20px;padding:10px 16px}.sub b{color:#ffd54a;font-weight:700}.sub .meta{display:block;font-size:15px;color:#b8c2d0;margin-bottom:4px}</style>'
    + '<style>.hint{position:fixed;top:14px;left:50%;transform:translateX(-50%);background:rgba(20,22,26,.86);color:#fff;padding:8px 16px;border-radius:999px;font:15px/1.5 -apple-system,"PingFang TC",sans-serif;pointer-events:none;transition:opacity .6s;opacity:0}</style>'
    + '<style>.pmenu{position:fixed;display:flex;flex-direction:column;gap:2px;min-width:180px;max-width:320px;background:#1c1f25;color:#fff;border:1px solid #3a3f48;border-radius:10px;padding:6px;font:14px/1.4 -apple-system,"PingFang TC",sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.35);pointer-events:auto}'
    + '.pmenu .t{padding:4px 8px 6px;color:#b8c2d0;font-size:12px;border-bottom:1px solid rgba(255,255,255,.12);margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.pmenu button{all:unset;padding:6px 10px;border-radius:6px;cursor:pointer}.pmenu button:hover,.pmenu button:focus{background:rgba(255,255,255,.16)}.pmenu button kbd{float:right;opacity:.6;font:12px sans-serif;margin-left:12px}.pmenu[hidden]{display:none}.pmenu button.off{opacity:.35;cursor:not-allowed}.pmenu button.off:hover{background:none}</style>'
    + '<div class="spots"></div><div class="box" hidden></div><div class="pins"></div><div class="sub" hidden></div><div class="hint"></div><div class="pmenu" hidden></div>';
  document.documentElement.appendChild(host);
  overlay = { host, box: root.querySelector('.box'), pins: root.querySelector('.pins'), spots: root.querySelector('.spots'), sub: root.querySelector('.sub'), hint: root.querySelector('.hint'), pmenu: root.querySelector('.pmenu') };
  // 選取後的動作選單：點擊與按鍵不往外傳，免得簡報自己把點擊當成翻頁
  for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'wheel']) overlay.pmenu.addEventListener(t, (e) => e.stopPropagation());
  return overlay;
}

function setSelectMode(on) {
  selectMode = on;
  document.documentElement.style.cursor = on ? 'crosshair' : '';
  if (!on && overlay) overlay.box.hidden = true;
}

function deepTarget(e) {
  const path = e.composedPath();
  return path.find((n) => n.nodeType === Node.ELEMENT_NODE && n.tagName.toLowerCase() !== 'mwai-overlay') || null;
}

document.addEventListener('mousemove', (e) => {
  if (!selectMode) return;
  hoverEl = deepTarget(e);
  const o = ensureOverlay();
  if (!hoverEl) { o.box.hidden = true; return; }
  const r = hoverEl.getBoundingClientRect();
  Object.assign(o.box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  o.box.hidden = false;
}, true);

function pickOf(el) {
  const text = norm(composedText(el));
  if (!text) return null;
  const index = profile?.sections ? sectionIndexOf(el) : current;
  const { root, range } = scopeOf(index);
  const hits = findAllByText(root, text, range);
  // 點到的元素可能不是最內層：取包含它或被它包含的那一個命中
  let nth = hits.indexOf(el);
  if (nth < 0) nth = hits.findIndex((h) => h.contains(el) || el.contains(h));
  if (nth < 0) return null;
  const r = hits[nth].getBoundingClientRect();
  return { slide: index, text, nth, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, structure: structureOf(hits[nth]) };
}

// 元素的文字結構：標籤、往上兩層的位置（標籤與 class），以及元素裡的每一行文字（清單逐項）。帶給筆記與 AI 當脈絡
function structureOf(el) {
  const nameOf = (n) => n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className.trim() ? `.${n.className.trim().split(/\s+/)[0]}` : '');
  const path = [];
  for (let n = el, i = 0; n && n.nodeType === 1 && n !== document.body && i < 3; n = n.parentElement, i++) path.unshift(nameOf(n));
  const items = [...el.querySelectorAll('li')];
  const lines = (items.length ? items.map((x) => norm(composedText(x))) : String(el.innerText || composedText(el)).split('\n').map(norm)).filter(Boolean).slice(0, 8);
  return { tag: el.tagName.toLowerCase(), path: path.join(' › '), lines };
}

document.addEventListener('click', (e) => {
  if (!selectMode) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const el = deepTarget(e);
  const pick = el && pickOf(el);
  ipcRenderer.send('agent:pick', pick || { error: '這個元素沒有文字，M2 只能標記有文字的元素' });
  setSelectMode(false);
}, true);
for (const t of ['mousedown', 'mouseup']) document.addEventListener(t, (e) => { if (selectMode) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

// ───────────── 圖釘 ─────────────

function locate(p) {
  const { root, range } = scopeOf(p.slide);
  return findAllByText(root, p.text, range)[p.nth ?? 0] || null;
}

function drawPins() {
  const o = ensureOverlay();
  o.pins.textContent = '';
  if (pinsHidden || magnify.level > 1) return;
  for (const p of pins) {
    const el = locate(p);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue; // 不在目前這一頁
    const dot = document.createElement('div');
    dot.className = 'pin';
    dot.dataset.id = p.id;
    Object.assign(dot.style, { left: `${r.right - 7}px`, top: `${r.top - 7}px` });
    o.pins.appendChild(dot);
  }
}
window.addEventListener('scroll', () => { drawPins(); drawSpots(); }, true);
window.addEventListener('resize', () => { drawPins(); drawSpots(); placeSubtitle(); });

// ───────────── M5：放大鏡 ─────────────
// 整頁跟著滑鼠放大（transform 在 <html> 上，命中測試會跟著換算，選取模式照常可點）。
// 不用 webContents 的縮放：簡報的 fit() 會依視窗大小重新縮放，抵銷掉縮放倍率。
const magnify = { level: 1, x: 0.5, y: 0.5 };
function applyMagnify() {
  const st = document.documentElement.style;
  if (magnify.level <= 1) {
    st.transform = ''; st.transformOrigin = '';
    if (magnify.minHeight !== undefined) { st.minHeight = magnify.minHeight; delete magnify.minHeight; }
    if (overlay) overlay.host.style.transform = ''; drawPins(); drawSpots(); return;
  }
  // <html> 有 transform 時，position: fixed 的元素改以 <html> 為定位基準。整頁內容放在 fixed 容器裡的簡報（<html> 高度是 0，
  // 例：設計工具匯出的 stage 模式 main{position:fixed;inset:0}）會被壓成 0 高、整個畫面變黑（2026-12-12 Paul 回報）。
  // 放大時讓 <html> 至少一個視窗高，關掉放大鏡時還原
  if (magnify.minHeight === undefined) { magnify.minHeight = st.minHeight; st.minHeight = '100vh'; }
  // 放大中心用像素、以目前看得到的畫面為準（加上捲動位置）：捲動過的長頁面也放大滑鼠所在的地方
  st.transformOrigin = `${Math.round(scrollX + magnify.x * innerWidth)}px ${Math.round(scrollY + magnify.y * innerHeight)}px`;
  st.transform = `scale(${magnify.level})`;
  if (overlay) overlay.pins.textContent = '';
  drawSpots();
}
document.addEventListener('mousemove', (e) => {
  if (magnify.level <= 1) return;
  // clientX 是視窗座標（不受 transform 影響）；換成視窗比例當放大中心，滑鼠移到哪裡就放大哪裡
  magnify.x = Math.min(1, Math.max(0, e.clientX / innerWidth));
  magnify.y = Math.min(1, Math.max(0, e.clientY / innerHeight));
  applyMagnify();
}, true);

// ───────────── M5：示範解說（字幕列、框出元素）─────────────
// 候選元素：目前這一頁裡有文字、沒有同文字子元素的元素（最內層），由 main 用逐字稿比對要框哪些。
let candEls = [];
let spotKeys = [];
function candidates() {
  const { root, range } = scopeOf(current);
  const out = [];
  const visit = (el) => {
    for (const c of elementKids(el)) {
      if (range && !range(c)) continue;
      const tag = c.tagName.toLowerCase();
      if (tag === 'aside' || c.classList.contains('notes') || tag === 'mwai-overlay') continue;
      const t = norm(composedText(c));
      if (!t) continue;
      const before = out.length;
      visit(c);
      const r = c.getBoundingClientRect();
      if (out.length === before && t.length >= 2 && r.width > 0 && r.height > 0) out.push(c);
    }
  };
  visit(root);
  candEls = out;
  return out.map((el, i) => ({ key: i, text: norm(composedText(el)).slice(0, 120) }));
}
function drawSpots() {
  if (!overlay) return;
  overlay.spots.textContent = '';
  for (const k of spotKeys) {
    const el = candEls[k];
    if (!el || !el.isConnected) continue;
    const r = spotRect(el);
    if (!r) continue;
    const d = document.createElement('div');
    d.className = 'spot';
    Object.assign(d.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
    overlay.spots.appendChild(d);
  }
}
// 目前這一頁在畫面上的外框（投影片的縮放、置中都已算進去）；長文件或找不到時用整個視窗
function slideRect() {
  const el = profile?.slide_selector ? slideEls()[current - 1] : null;
  const r = el?.getBoundingClientRect();
  return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
}
// 框線限制在這一頁裡面：元素本身超出投影片（例如寬度 100% 的容器）時，框線不畫到投影片外面
function spotRect(el) {
  const r = el.getBoundingClientRect();
  const s = slideRect();
  const left = Math.max(r.left, s.left);
  const top = Math.max(r.top, s.top);
  const right = Math.min(r.right, s.right);
  const bottom = Math.min(r.bottom, s.bottom);
  return right - left > 1 && bottom - top > 1 ? { left, top, width: right - left, height: bottom - top } : null;
}
// 字幕：投影片下方的留白夠（至少 110 點）就放在留白裡、與投影片同寬，不蓋住投影片；不夠才疊在畫面下緣
function placeSubtitle() {
  const o = overlay;
  if (!o || o.sub.hidden) return;
  const s = slideRect();
  const room = innerHeight - s.bottom;
  const below = profile?.slide_selector && room >= 110;
  o.sub.classList.toggle('below', Boolean(below));
  Object.assign(o.sub.style, below
    ? { left: `${s.left}px`, top: `${s.bottom + 8}px`, width: `${s.right - s.left}px`, maxHeight: `${room - 16}px` }
    : { left: '', top: '', width: '', maxHeight: '40vh' });
}
function setSubtitle(sub) {
  const o = ensureOverlay();
  if (!sub) { o.sub.hidden = true; o.sub.textContent = ''; return; }
  o.sub.textContent = '';
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = sub.meta || '';
  o.sub.appendChild(meta);
  // 關鍵句（逐字稿的粗體）以黃字顯示：依 keys 切段
  let rest = sub.text;
  const keys = (sub.keys || []).filter(Boolean);
  while (rest) {
    let at = -1; let key = null;
    for (const k of keys) { const i = rest.indexOf(k); if (i >= 0 && (at < 0 || i < at)) { at = i; key = k; } }
    if (at < 0) { o.sub.appendChild(document.createTextNode(rest)); break; }
    if (at > 0) o.sub.appendChild(document.createTextNode(rest.slice(0, at)));
    const b = document.createElement('b'); b.textContent = key; o.sub.appendChild(b);
    rest = rest.slice(at + key.length);
  }
  o.sub.hidden = false;
  placeSubtitle();
}

// ───────────── 與 main 的訊息 ─────────────

// M3C：先開始監看再翻到目前頁。原本先 goto 再監看，goto 造成的換頁沒被看到，inflight 不會清掉，
// 重新載入後 1 秒內簡報自己翻頁（點畫面）都被忽略，引擎停在舊頁。
ipcRenderer.on('agent:init', (_e, p) => { profile = p; current = p.current || 1; observeSlides(); goto(current); });
ipcRenderer.on('agent:goto', (_e, { index }) => goto(index));
ipcRenderer.on('agent:select-mode', (_e, on) => setSelectMode(on));
ipcRenderer.on('agent:pins', (_e, p) => { pins = p.pins; pinsHidden = p.hidden; drawPins(); });
ipcRenderer.on('agent:viewport', () => { window.dispatchEvent(new Event('resize')); });
// 純播放沒有側欄：進入時在投影片上方提示怎麼回來，幾秒後淡出
let hintTimer = null;
ipcRenderer.on('agent:hint', (_e, { text, ms = 4500 }) => {
  ensureOverlay();
  const h = overlay.hint;
  h.textContent = text || '';
  h.style.opacity = text ? '1' : '0';
  clearTimeout(hintTimer);
  if (text) hintTimer = setTimeout(() => { h.style.opacity = '0'; }, ms);
});
const PICK_ACTS = [['note', '記筆記', 'N'], ['ask', '問 AI', 'A'], ['edit', '請 AI 修改', 'E'], ['style', '改樣式', 'S'], ['cancel', '取消選取', 'Esc']];
function hidePickMenu() { if (overlay) overlay.pmenu.hidden = true; }
function pickAct(act) { hidePickMenu(); ipcRenderer.send('agent:pick-action', act); }
ipcRenderer.on('agent:pick-menu', (_e, m) => {
  const o = ensureOverlay();
  if (!m) { hidePickMenu(); return; }
  o.pmenu.textContent = '';
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = `選取了 <${m.tag}>「${m.label}」，接著要：`;
  o.pmenu.append(t);
  for (const [act, label, key] of PICK_ACTS) {
    const b = document.createElement('button');
    b.dataset.act = act;
    const aiOff = (act === 'ask' || act === 'edit') && m.ai === false;
    const roOff = (act === 'edit' || act === 'style') && m.editable === false; // PDF 來源：改不回原檔（docs/15）
    const off = aiOff || roOff;
    if (off) { b.disabled = true; b.title = (roOff ? m.readOnlyTip : m.aiOffTip) || ''; b.classList.add('off'); }
    b.append(label);
    const k = document.createElement('kbd'); k.textContent = key; b.append(k);
    b.addEventListener('click', () => { if (!off) pickAct(act); });
    o.pmenu.append(b);
  }
  o.pmenu.hidden = false;
  // 放在元素下方；下方放不下就放上方；左右不超出視窗
  const r = m.rect; const mw = o.pmenu.offsetWidth; const mh = o.pmenu.offsetHeight;
  const below = r.y + r.h + 8; const top = below + mh <= innerHeight - 8 ? below : Math.max(8, r.y - mh - 8);
  Object.assign(o.pmenu.style, { left: `${Math.min(Math.max(8, r.x), innerWidth - mw - 8)}px`, top: `${top}px` });
  o.pmenu.querySelector('button').focus();
});
// 選單開著時：字母快捷鍵選項、Esc 取消；點選單以外的地方只關選單（選取保留）
window.addEventListener('keydown', (e) => {
  if (!overlay || overlay.pmenu.hidden) return;
  const k = e.key === 'Escape' ? 'Esc' : e.key.toUpperCase();
  const hit = PICK_ACTS.find((x) => x[2] === k);
  if (!hit || overlay.pmenu.querySelector(`button[data-act="${hit[0]}"]`)?.disabled) return;
  e.preventDefault(); e.stopImmediatePropagation();
  pickAct(hit[0]);
}, true);
// 覆蓋層是 closed shadow root：document 上的 composedPath 看不到裡面的選單，只看得到 host；覆蓋層只有選單接收滑鼠，所以命中 host＝點在選單上
document.addEventListener('mousedown', (e) => { if (overlay && !overlay.pmenu.hidden && !e.composedPath().includes(overlay.host)) hidePickMenu(); }, true);
ipcRenderer.on('agent:magnify', (_e, { level }) => { ensureOverlay(); magnify.level = level; applyMagnify(); });
ipcRenderer.on('agent:candidates', (_e, { reqId }) => { ensureOverlay(); ipcRenderer.send(`agent:candidates:${reqId}`, { slide: current, items: candidates() }); });
ipcRenderer.on('agent:demo', (_e, { keys, subtitle }) => { ensureOverlay(); spotKeys = keys || []; drawSpots(); setSubtitle(subtitle); });
// 冒煙測試用：回報一段文字在第幾頁的外框（視窗內座標）
ipcRenderer.on('agent:rect', (_e, { reqId, slide, text, nth }) => {
  const el = locate({ slide, text, nth });
  const r = el ? el.getBoundingClientRect() : null;
  ipcRenderer.send(`agent:rect:${reqId}`, r && { x: r.left, y: r.top, w: r.width, h: r.height });
});
// 冒煙測試用：page-agent 認為的目前頁，以及畫面上實際畫出的圖釘（overlay 是 closed shadow root，主 world 看不到）
ipcRenderer.on('agent:probe', (_e, { reqId }) => {
  ipcRenderer.send(`agent:probe:${reqId}`, { ready: Boolean(profile), current, select_mode: selectMode, visible: profile?.slide_selector ? visibleSlideIndex() : null, pins_drawn: overlay ? [...overlay.pins.children].map((d) => d.dataset.id) : [], magnify: magnify.level, transform: document.documentElement.style.transform || null, spots: overlay ? overlay.spots.children.length : 0, pick_menu_visible: Boolean(overlay) && getComputedStyle(overlay.pmenu).display !== 'none', pick_menu: overlay && getComputedStyle(overlay.pmenu).display !== 'none' ? [...overlay.pmenu.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect(); return { act: b.dataset.act, text: b.firstChild.textContent, disabled: b.disabled, x: q.left + q.width / 2, y: q.top + q.height / 2 }; }) : null, pick_menu_title: overlay && getComputedStyle(overlay.pmenu).display !== 'none' ? overlay.pmenu.querySelector('.t').textContent : null, spot_texts: spotKeys.map((k) => candEls[k] ? norm(composedText(candEls[k])).slice(0, 60) : null), spot_rects: overlay ? [...overlay.spots.children].map((d) => ({ x: parseFloat(d.style.left), y: parseFloat(d.style.top), w: parseFloat(d.style.width), h: parseFloat(d.style.height) })) : [], slide_rect: profile ? slideRect() : null, subtitle_rect: overlay && !overlay.sub.hidden ? (({ left, top, right, bottom }) => ({ left, top, right, bottom }))(overlay.sub.getBoundingClientRect()) : null, subtitle: overlay && !overlay.sub.hidden ? overlay.sub.textContent : null, hint: overlay && overlay.hint.style.opacity === '1' ? overlay.hint.textContent : null });
});
window.addEventListener('DOMContentLoaded', () => ipcRenderer.send('agent:ready'));
