// 筆記總覽：每頁一張卡（縮圖＋這頁的筆記），卡上可展開逐字稿；點縮圖回到投影片並翻到那一頁。內容一律用 textContent。
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) n.append(k);
  return n;
};
const send = (action, data) => window.mwai.send(action, data);
const thumbs = new Map(); // 頁 → data URL
const expanded = new Set();
let st = null;
let zoom = Number(localStorage.getItem('mwai.overviewZoom')) || 1;
const setZoom = (z) => { zoom = Math.min(2.2, Math.max(0.5, Math.round(z * 10) / 10)); localStorage.setItem('mwai.overviewZoom', String(zoom)); document.documentElement.style.setProperty('--zoom', String(zoom)); $('zoom-label').textContent = `${Math.round(zoom * 100)}%`; };
setZoom(zoom);
$('btn-zoom-in').onclick = () => setZoom(zoom + 0.1);
$('btn-zoom-out').onclick = () => setZoom(zoom - 0.1);
$('btn-close').onclick = () => send('overview.toggle');
$('only-notes').onchange = () => render();
$('canvas').addEventListener('wheel', (e) => { if (e.metaKey || e.ctrlKey) { e.preventDefault(); setZoom(zoom + (e.deltaY < 0 ? 0.1 : -0.1)); } }, { passive: false });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('radial').hidden) hideRadial(); else if (!$('detail').hidden) $('detail').hidden = true; else send('overview.toggle'); return; }
  if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); setZoom(zoom + 0.1); }
  if ((e.metaKey || e.ctrlKey) && e.key === '-') { e.preventDefault(); setZoom(zoom - 0.1); }
});

function paragraph(p) {
  // 段落裡的 markdown 畫成排版，關鍵句標粗體（E15）
  const n = el('p');
  n.append(window.mdView.inline(p.text, (p.keys || []).filter(Boolean)));
  return n;
}

function thumbEl(pg) {
  const b = el('button', { class: 'thumb', title: `第 ${pg.index} 頁：點一下開選單`, 'data-act': 'thumb', onclick: (e) => showRadial(e, pg) });
  const src = thumbs.get(pg.index);
  if (src) b.append(el('img', { src, alt: `第 ${pg.index} 頁縮圖` })); else b.append(el('span', { class: 'wait', text: '縮圖產生中…' }));
  b.append(el('span', { class: 'no', text: String(pg.index) }));
  if (pg.notes.length) b.append(el('span', { class: 'count', text: `${pg.notes.length} 則筆記` }));
  return b;
}

function render() {
  if (!st) return;
  const only = $('only-notes').checked;
  const pages = only ? st.pages.filter((p) => p.notes.length) : st.pages;
  const withNotes = st.pages.filter((p) => p.notes.length).length;
  $('summary').textContent = `${st.pages.length} 頁，${withNotes} 頁有筆記，共 ${st.pages.reduce((a, p) => a + p.notes.length, 0)} 則；縮圖 ${thumbs.size} / ${st.pages.length}`;
  const board = $('board');
  board.textContent = '';
  if (!pages.length) board.append(el('div', { class: 'empty', text: '還沒有筆記。回到投影片，在側欄寫筆記，或按 ⌘E 標記元素後再寫。' }));
  for (const pg of pages) {
    const card = el('section', { class: `card${pg.index === st.current ? ' current' : ''}${expanded.has(pg.index) ? ' expanded' : ''}`, 'data-page': String(pg.index) });
    card.append(thumbEl(pg));
    const body = el('div', { class: 'body' });
    body.append(el('div', { class: 'title', text: `第 ${pg.index} 頁　${pg.title || ''}` }));
    if (pg.notes.length) {
      body.append(el('ol', { class: 'notes' }, pg.notes.map((n) => el('li', { 'data-note': n.id }, [
        n.anchor_text ? el('span', { class: 'meta', text: `標在「${n.anchor_text}」` }) : '',
        n.body,
        el('span', { class: 'meta', text: `${n.author}${n.on_behalf_of ? `（代 ${n.on_behalf_of}）` : ''}｜${n.status_label}｜v${n.version}` }),
      ]))));
    } else body.append(el('div', { class: 'empty', text: '這頁沒有筆記' }));
    const hasScript = Boolean(pg.transcript || pg.memo);
    const tb = el('button', { 'data-act': 'transcript', text: expanded.has(pg.index) ? '收起逐字稿' : '逐字稿', title: hasScript ? '' : '這頁沒有逐字稿', onclick: () => { if (expanded.has(pg.index)) expanded.delete(pg.index); else expanded.add(pg.index); render(); } });
    tb.disabled = !hasScript;
    body.append(el('div', { class: 'acts' }, [tb, el('button', { 'data-act': 'open', text: '到這一頁', onclick: () => send('overview.open', { to: pg.index }) })]));
    if (expanded.has(pg.index)) {
      const t = el('div', { class: 'transcript' });
      if (pg.transcript) { if (pg.transcript.points?.length) t.append(el('ol', {}, pg.transcript.points.map((x) => el('li', { text: x })))); pg.transcript.paragraphs.forEach((p) => t.append(paragraph(p))); }
      if (pg.memo) t.append(el('div', { class: 'memo', text: `備忘錄：${pg.memo}` }));
      body.append(t);
    }
    card.append(body);
    board.append(card);
  }
}

window.mwai.onOverview((s) => {
  st = s; if (s.resetThumbs) thumbs.clear(); render(); document.body.dataset.overviewSeq = String(s.seq ?? 0);
  // 簡報助手：捲到目前頁的卡片，以它的縮圖中心為圓心叫出環狀選單
  if (s.radialFor) {
    const pg = s.pages.find((p) => p.index === s.radialFor);
    const t = document.querySelector(`.card[data-page="${s.radialFor}"] .thumb`);
    if (pg && t) { t.scrollIntoView({ block: 'center' }); const r = t.getBoundingClientRect(); showRadial({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }, pg); }
  }
});
window.mwai.onThumb((t) => {
  thumbs.set(t.index, t.src);
  const card = document.querySelector(`.card[data-page="${t.index}"] .thumb`);
  if (card) { card.querySelector('.wait')?.remove(); if (!card.querySelector('img')) card.prepend(el('img', { src: t.src, alt: `第 ${t.index} 頁縮圖` })); }
  if (st) $('summary').textContent = $('summary').textContent.replace(/縮圖 \d+ \//, `縮圖 ${thumbs.size} /`);
  document.body.dataset.thumbs = String(thumbs.size);
});

// ───────────── 點縮圖：環狀選單 ─────────────
// 四個選項繞著點擊處排成一圈：回到簡報頁、本頁思維導圖、檢視逐字稿、樣式與技術資訊（含原始碼）
const RADIAL = [
  { act: 'open', label: '回到簡報頁', angle: -90 },
  { act: 'mindmap', label: '本頁思維導圖', angle: 0 },
  { act: 'transcript', label: '檢視逐字稿', angle: 90 },
  { act: 'tech', label: '樣式與技術資訊', angle: 180 },
];
let radialPage = null;
function hideRadial() { $('radial').hidden = true; radialPage = null; }
function showRadial(e, pg) {
  radialPage = pg;
  const r = $('radial');
  r.textContent = '';
  const cx = Math.min(innerWidth - 130, Math.max(130, e.clientX));
  const cy = Math.min(innerHeight - 110, Math.max(110, e.clientY));
  r.append(el('div', { class: 'hub', style: `left:${cx}px;top:${cy}px`, text: String(pg.index) }));
  for (const o of RADIAL) {
    const a = (o.angle * Math.PI) / 180;
    r.append(el('button', { class: 'spoke', 'data-act': o.act, style: `left:${cx + Math.cos(a) * 96}px;top:${cy + Math.sin(a) * 76}px`, text: o.label, onclick: (ev) => { ev.stopPropagation(); choose(o.act, pg); } }));
  }
  r.hidden = false;
}
document.addEventListener('mousedown', (e) => { if (!$('radial').hidden && !e.target.closest('.spoke')) hideRadial(); }, true);

const analyses = new Map(); // 頁 → 分析結果
function choose(act, pg) {
  hideRadial();
  if (act === 'open') { send('overview.open', { to: pg.index }); return; }
  showDetail(act, pg);
  if ((act === 'mindmap' || act === 'tech') && !analyses.has(pg.index)) send('overview.analyze', { page: pg.index });
}
let detailView = null; // { act, page }
function showDetail(act, pg) {
  detailView = { act, page: pg.index };
  const d = $('detail');
  d.hidden = false;
  d.dataset.act = act;
  d.dataset.page = String(pg.index);
  const body = $('detail-body');
  body.textContent = '';
  $('detail-title').textContent = `第 ${pg.index} 頁　${pg.title || ''}　｜${{ mindmap: '本頁思維導圖', transcript: '逐字稿與備忘錄', tech: '樣式與技術資訊' }[act]}`;
  if (act === 'transcript') {
    if (!pg.transcript && !pg.memo) body.append(el('div', { class: 'empty', text: '這頁沒有逐字稿，也沒有備忘錄。回到投影片，在逐字稿模式（⌘⇧3）可以產生。' }));
    if (pg.transcript) { if (pg.transcript.points?.length) body.append(el('ol', {}, pg.transcript.points.map((x) => el('li', { text: x })))); pg.transcript.paragraphs.forEach((p) => body.append(paragraph(p))); }
    if (pg.memo) { const m = el('div', { class: 'memo' }); m.append(el('b', { text: '備忘錄' }), window.mdView.render(pg.memo)); body.append(m); }
    return;
  }
  const a = analyses.get(pg.index);
  if (!a) { body.append(el('div', { class: 'empty', text: '分析中…（在背景載入這一頁與前後頁量測）' })); return; }
  if (a.error) { body.append(el('div', { class: 'empty', text: `沒有完成：${a.error}` })); return; }
  if (act === 'mindmap') body.append(mindSvg(a.mind));
  else body.append(techView(a));
}
window.mwai.onAnalysis((a) => {
  analyses.set(a.page, a);
  if (detailView && detailView.page === a.page && detailView.act !== 'transcript') showDetail(detailView.act, st.pages.find((p) => p.index === a.page));
  document.body.dataset.analyzed = String(a.page);
});
$('detail-close').onclick = () => { $('detail').hidden = true; detailView = null; };

// 思維導圖：由左到右的樹（根是標題），SVG 用 textContent 放文字
function mindSvg(root) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 270; const H = 40;
  let row = 0;
  const place = (n, depth) => {
    n.depth = depth;
    if (!n.children?.length) { n.y = row++; return; }
    n.children.forEach((c) => place(c, depth + 1));
    n.y = (n.children[0].y + n.children.at(-1).y) / 2;
  };
  place(root, 0);
  const maxDepth = (n) => Math.max(n.depth, ...(n.children || []).map(maxDepth));
  const svg = document.createElementNS(NS, 'svg');
  const width = (maxDepth(root) + 1) * W + 20;
  const height = Math.max(1, row) * H + 20;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('class', 'mind');
  const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); if (text) e.textContent = text; svg.append(e); return e; };
  const pos = (n) => ({ x: 10 + n.depth * W, y: 10 + n.y * H });
  let nodes = 0;
  const draw = (n) => {
    const p = pos(n);
    for (const c of n.children || []) { const q = pos(c); mk('path', { d: `M${p.x + W - 30},${p.y + 15} C${p.x + W - 10},${p.y + 15} ${q.x - 20},${q.y + 15} ${q.x},${q.y + 15}`, class: 'edge' }); draw(c); }
    mk('rect', { x: p.x, y: p.y, width: W - 30, height: 30, rx: 8, class: n.depth === 0 ? 'node root' : 'node' });
    mk('text', { x: p.x + 10, y: p.y + 20, class: 'label' }, n.text.length > 14 ? `${n.text.slice(0, 14)}…` : n.text).append(Object.assign(document.createElementNS(NS, 'title'), { textContent: n.text }));
    nodes++;
  };
  draw(root);
  svg.dataset.nodes = String(nodes);
  return svg;
}

function techView(a) {
  const t = a.tech;
  const box = el('div', { class: 'tech' });
  const row = (k, v, note) => el('tr', {}, [el('th', { text: k }), el('td', { text: v }), el('td', { class: 'muted', text: note || '' })]);
  const pct = (x) => (x === null || x === undefined ? '—' : `${x}%`);
  const cons = (c) => (c ? `${c.score} 分（標題字級 ${c.parts.title_size}、標題位置 ${c.parts.title_position}、字體 ${c.parts.fonts}、字級 ${c.parts.sizes}）` : '沒有這一頁');
  box.append(el('table', {}, [
    row('字數', `${t.chars} 字`, t.methods.chars),
    row('字體', Object.entries(t.fonts).map(([f, n]) => `${f}（${n} 字）`).join('、') || '—', ''),
    row('字級', Object.entries(t.sizes).sort((x, y) => Number(y[0]) - Number(x[0])).map(([px, n]) => `${px}px×${n}字`).join('、'), `最小 ${t.smallest ?? '—'}px（投影片原尺寸 1280 寬時的 CSS 像素）`),
    row('標題', t.title ? `${t.title.text}（${t.title.size}px）` : '沒有 h1／h2', ''),
    row('留白度', pct(t.whitespace), t.methods.whitespace),
    row('文字面積比', pct(t.text_area), t.methods.text_area),
    row('與前一頁一致性', cons(t.consistency.prev), t.methods.consistency),
    row('與後一頁一致性', cons(t.consistency.next), ''),
    row('結構可控性', `${t.controllability.score} 分（扣：行內樣式 ${t.controllability.minus.inline_styles}、絕對定位 ${t.controllability.minus.absolute}、巢狀 ${t.controllability.minus.depth}、元素數 ${t.controllability.minus.elements}）`, t.methods.controllability),
    row('結構', `元素 ${t.structure.elements}、最深 ${t.structure.max_depth} 層、行內樣式 ${t.structure.inline_styles}、絕對定位 ${t.structure.absolute}、圖片 ${t.structure.images}、SVG ${t.structure.svgs}`, ''),
  ]));
  box.append(el('h3', { text: '這一頁的原始碼（工作副本）' }));
  box.append(el('pre', { class: 'source', text: a.source || '（沒有：長文件或網址來源）' }));
  return box;
}
