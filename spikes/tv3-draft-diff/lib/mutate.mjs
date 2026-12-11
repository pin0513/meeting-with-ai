// 模擬 AI 用檔案編輯工具改草稿副本：每種變異直接改來源文字（不經過引擎的修補函式），
// 並附上「理想情況下應該得到幾筆實質操作、損失幾個元素的身分」當成比較基準。

import { parse, serialize } from 'parse5';
import { walk, rangeOf } from './tree.mjs';
import { applyTextEdits } from './diff.mjs';

const WS = /^\s*$/;
const TEXT_TAGS = new Set(['td', 'th', 'li', 'p', 'h1', 'h2', 'h3', 'h4', 'span', 'div', 'a', 'strong', 'em', 'b', 'figcaption', 'label', 'dt', 'dd']);
const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'section', 'ul', 'ol', 'table', 'figure', 'blockquote']);
const BLOCK_PARENTS = new Set(['div', 'section', 'body', 'main', 'article']);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const full = (n) => Boolean(n.loc && n.loc.st && n.loc.et);
const range = (n) => [n.loc.start, n.loc.end];
const kids = (n, tag) => n.children.filter((c) => c.kind === 'el' && (!tag || c.tag === tag));
const locAttr = (n, name) => (n.loc && n.loc.attrs ? n.loc.attrs[name] || n.loc.attrs[name.toLowerCase()] || null : null);

function prevWs(n) {
  const list = n.parent.children;
  const k = list.indexOf(n);
  const p = k > 0 ? list[k - 1] : null;
  return p && p.kind === 'text' && WS.test(p.value) && p.loc ? p : null;
}

function isTextLeaf(n) {
  return n.children.length === 1 && n.children[0].kind === 'text' && n.children[0].loc && n.children[0].value.trim().length >= 2;
}

export function prepare(src, root, seed) {
  const C = { src, root, rng: mulberry32(seed), taken: [], L: {} };
  const els = [];
  const visit = (n, st) => {
    if (n.kind === 'el') {
      const inBody = st.inBody || n.tag === 'body';
      const inRaw = st.inRaw || ['script', 'style', 'textarea', 'title', 'template', 'svg', 'noscript', 'select', 'pre'].includes(n.tag);
      n.inBody = st.inBody;
      n.inRaw = st.inRaw;
      if (st.inBody && !st.inRaw && full(n) && n.tag !== 'script' && n.tag !== 'style') els.push(n);
      for (const c of n.children) visit(c, { inBody, inRaw });
    } else if (n.children) for (const c of n.children) visit(c, st);
  };
  visit(root, { inBody: false, inRaw: false });
  const stRaw = (n) => src.slice(n.loc.st[0], n.loc.st[1]);
  const L = C.L;
  L.any = els.filter((n) => stRaw(n).endsWith('>') && !stRaw(n).endsWith('/>'));
  L.textLeaf = els.filter((n) => TEXT_TAGS.has(n.tag) && isTextLeaf(n));
  L.textMixed = els.filter((n) => TEXT_TAGS.has(n.tag) && kids(n).length >= 1 && n.children[0].kind === 'text' && n.children[0].loc && n.children[0].value.trim().length >= 2);
  const namedAttr = (n) => ['title', 'alt', 'aria-label'].find((k) => n.attrs.has(k) && locAttr(n, k)) || [...n.attrs.keys()].find((k) => k.startsWith('data-') && locAttr(n, k));
  L.withAttr = L.any.filter(namedAttr);
  C.namedAttr = namedAttr;
  L.item = els.filter((n) => ['li', 'tr', 'p'].includes(n.tag) && prevWs(n) && n.parent.kind === 'el' && full(n.parent));
  const groups = (tagOk, minEls) => {
    const out = [];
    for (const p of els) {
      const byTag = new Map();
      for (const c of kids(p)) { if (!byTag.has(c.tag)) byTag.set(c.tag, []); byTag.get(c.tag).push(c); }
      for (const [tag, g] of byTag) if (tagOk(tag) && g.length >= 3 && g.every((c) => full(c) && c.elCount >= minEls)) out.push(g);
    }
    return out;
  };
  L.liGroup = groups((t) => t === 'li', 1);
  L.blockGroup = groups((t) => ['section', 'div', 'article', 'li', 'tr'].includes(t), 8);
  L.reformat = L.any.filter((n) => n.attrs.size >= 2 && n.loc.attrs && Object.keys(n.loc.attrs).length === n.attrs.size
    && [...n.attrs.keys()].every((k) => { const a = locAttr(n, k); return a && /^[^\s=]+="[^"']*"$/.test(src.slice(a.startOffset, a.endOffset)); }));
  L.reindent = els.filter((n) => kids(n).length >= 3 && n.children.filter((c) => c.kind === 'text' && WS.test(c.value) && c.value.includes('\n') && c.loc).length >= 2);
  L.list = els.filter((n) => (n.tag === 'ul' || n.tag === 'ol') && kids(n, 'li').length >= 2);
  L.pairBlock = els.filter((n) => {
    if (!BLOCK_TAGS.has(n.tag) || n.parent.kind !== 'el' || !BLOCK_PARENTS.has(n.parent.tag)) return false;
    const sibs = kids(n.parent);
    const next = sibs[sibs.indexOf(n) + 1];
    return next && BLOCK_TAGS.has(next.tag) && full(next);
  });
  L.unwrap = els.filter((n) => ['div', 'span', 'strong', 'em', 'b', 'section'].includes(n.tag) && n.children.length >= 1 && n.parent.kind === 'el' && BLOCK_PARENTS.has(n.parent.tag) && n.elCount >= 2);
  L.heading = els.filter((n) => ['h1', 'h2', 'h3', 'h4'].includes(n.tag));
  L.row = els.filter((n) => n.tag === 'tr' && kids(n, 'td').filter((c) => full(c) && c.children.length === 1 && c.children[0].kind === 'text' && c.children[0].loc && c.children[0].value.trim().length >= 1).length >= 3);
  L.container = els.filter((n) => ['div', 'section'].includes(n.tag) && n.elCount >= 3 && n.parent.kind === 'el' && BLOCK_PARENTS.has(n.parent.tag));
  L.injectAfter = L.textLeaf.filter((n) => ['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4'].includes(n.tag) && n.parent.kind === 'el' && ['div', 'section', 'body', 'li', 'td', 'article', 'main'].includes(n.parent.tag));
  const all = [];
  walk(root, (n) => { if (n.kind === 'el') all.push(n); });
  L.style = all.filter((n) => n.tag === 'style' && full(n) && n.children.length === 1 && n.children[0].kind === 'text');
  L.script = all.filter((n) => n.tag === 'script' && full(n) && !n.attrs.has('src') && n.children.length === 1 && (!n.attrs.has('type') || /javascript|module/.test(n.attrs.get('type'))));
  return C;
}

function free(C, [a, b]) { return C.taken.every(([c, d]) => b <= c || d <= a); }

function pick(C, list, spanOf = range) {
  if (!list.length) return null;
  for (let tries = 0; tries < 40; tries += 1) {
    const n = list[Math.floor(C.rng() * list.length)];
    const span = spanOf(n);
    if (free(C, span)) { C.taken.push(span); return n; }
  }
  return null;
}

const newText = (k) => `改寫${k}：A&amp;B 與 &lt;x&gt;`;

export function textEdit(C, n, text) {
  const t = n.children[0];
  const raw = C.src.slice(t.loc.start, t.loc.end);
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.slice(lead.length).match(/\s*$/)[0];
  return { start: t.loc.start, end: t.loc.end, text: lead + text + trail };
}

const appendAttr = (n, text) => ({ start: n.loc.st[1] - 1, end: n.loc.st[1] - 1, text });
const ok = (edits, sub, lost, extra = {}) => ({ edits, exp: { sub, lost }, ...extra });
const parentSpan = (n) => (n.parent.loc ? range(n.parent) : rangeOf(n.parent) || [0, Number.MAX_SAFE_INTEGER]);

export const MUT = {
  'text-leaf': (C, k) => { const n = pick(C, C.L.textLeaf); return n && ok([textEdit(C, n, newText(k))], 1, 0, { node: n }); },
  'text-mixed': (C, k) => { const n = pick(C, C.L.textMixed); return n && ok([textEdit(C, n, newText(k))], 1, 0); },
  'attr-add': (C, k) => { const n = pick(C, C.L.any.filter((x) => !x.attrs.has('data-mwai'))); return n && ok([appendAttr(n, ` data-mwai="note ${k}"`)], 1, 0); },
  'attr-change': (C, k) => {
    const n = pick(C, C.L.withAttr);
    if (!n) return null;
    const name = C.namedAttr(n);
    const a = locAttr(n, name);
    return ok([{ start: a.startOffset, end: a.endOffset, text: `${name}="changed ${k} &amp; ok"` }], 1, 0);
  },
  'attr-remove': (C) => {
    const n = pick(C, C.L.withAttr);
    if (!n) return null;
    const a = locAttr(n, C.namedAttr(n));
    const start = /\s/.test(C.src[a.startOffset - 1]) ? a.startOffset - 1 : a.startOffset;
    return ok([{ start, end: a.endOffset, text: '' }], 1, 0);
  },
  'class-add': (C) => {
    const n = pick(C, C.L.any.filter((x) => { const a = locAttr(x, 'class'); return !x.attrs.has('class') || (a && /^class="[^"]*"$/.test(C.src.slice(a.startOffset, a.endOffset))); }));
    if (!n) return null;
    const a = locAttr(n, 'class');
    return ok([a ? { start: a.endOffset - 1, end: a.endOffset - 1, text: ' mwai-hl' } : appendAttr(n, ' class="mwai-hl"')], 1, 0);
  },
  'style-change': (C) => {
    const n = pick(C, C.L.any.filter((x) => { const a = locAttr(x, 'style'); return !x.attrs.has('style') || (a && /^style="[^"]*"$/.test(C.src.slice(a.startOffset, a.endOffset))); }));
    if (!n) return null;
    const a = locAttr(n, 'style');
    return ok([a ? { start: a.endOffset - 1, end: a.endOffset - 1, text: ';color:#c00' } : appendAttr(n, ' style="color:#c00"')], 1, 0);
  },
  'wrap-inline': (C) => {
    const n = pick(C, C.L.textLeaf.filter((x) => { const t = x.children[0]; const raw = C.src.slice(t.loc.start, t.loc.end); return !/[&<]/.test(raw) && Array.from(raw.trim()).length >= 9; }));
    if (!n) return null;
    const t = n.children[0];
    const raw = C.src.slice(t.loc.start, t.loc.end);
    const lead = raw.match(/^\s*/)[0];
    const trail = raw.slice(lead.length).match(/\s*$/)[0];
    const chars = Array.from(raw.trim());
    const a = Math.floor(chars.length / 3);
    const b = Math.floor((chars.length * 2) / 3);
    const text = `${lead}${chars.slice(0, a).join('')}<strong>${chars.slice(a, b).join('')}</strong>${chars.slice(b).join('')}${trail}`;
    return ok([{ start: t.loc.start, end: t.loc.end, text }], 3, 0);
  },
  'insert-sibling': (C, k) => {
    const n = pick(C, C.L.item, parentSpan);
    if (!n) return null;
    const ws = prevWs(n);
    const html = n.tag === 'tr'
      ? `<tr>${kids(n).map((c, i) => `<td>新增 ${k}-${i + 1}</td>`).join('') || '<td>新增</td>'}</tr>`
      : `<${n.tag}>新增的項目 ${k}</${n.tag}>`;
    return ok([{ start: n.loc.end, end: n.loc.end, text: C.src.slice(ws.loc.start, ws.loc.end) + html }], 1, 0);
  },
  duplicate: (C) => {
    const n = pick(C, C.L.item, parentSpan);
    if (!n) return null;
    const ws = prevWs(n);
    return ok([{ start: n.loc.end, end: n.loc.end, text: C.src.slice(ws.loc.start, n.loc.end) }], 1, 0);
  },
  'remove-item': (C) => {
    const g = pick(C, C.L.liGroup, (x) => range(x[0].parent));
    if (!g) return null;
    const n = g[1];
    const ws = prevWs(n);
    return ok([{ start: ws ? ws.loc.start : n.loc.start, end: n.loc.end, text: '' }], 1, n.elCount);
  },
  'move-item': (C) => moveLast(C, pick(C, C.L.liGroup, (x) => range(x[0].parent)), null),
  'move-block': (C) => moveLast(C, pick(C, C.L.blockGroup, (x) => range(x[0].parent)), null),
  'move-block-and-edit': (C, k) => moveLast(C, pick(C, C.L.blockGroup.filter((g) => leafInside(C, g[g.length - 1])), (x) => range(x[0].parent)), k),
  'remove-block': (C) => {
    const g = pick(C, C.L.blockGroup, (x) => range(x[0].parent));
    if (!g) return null;
    const n = g[g.length - 1];
    const ws = prevWs(n);
    return ok([{ start: ws ? ws.loc.start : n.loc.start, end: n.loc.end, text: '' }], 1, n.elCount);
  },
  'table-cells': (C, k) => {
    const n = pick(C, C.L.row);
    if (!n) return null;
    const cells = kids(n, 'td').filter((c) => full(c) && c.children.length === 1 && c.children[0].kind === 'text' && c.children[0].loc && c.children[0].value.trim().length >= 1).slice(0, 3);
    return ok(cells.map((c, i) => textEdit(C, c, `改${k}-${i}`)), 3, 0);
  },
  'reformat-tag': (C) => {
    const n = pick(C, C.L.reformat);
    if (!n) return null;
    const name = C.src.slice(n.loc.st[0] + 1, n.loc.st[0] + 1 + n.tag.length);
    const attrs = [...n.attrs.keys()].reverse().map((key) => { const a = locAttr(n, key); const raw = C.src.slice(a.startOffset, a.endOffset); const m = raw.match(/^([^\s=]+)="([^"']*)"$/); return ` ${m[1]}='${m[2]}'`; });
    return ok([{ start: n.loc.st[0], end: n.loc.st[1], text: `<${name}${attrs.join('')}>` }], 0, 0, { zero: true });
  },
  reindent: (C) => {
    const n = pick(C, C.L.reindent);
    if (!n) return null;
    const edits = n.children.filter((c) => c.kind === 'text' && WS.test(c.value) && c.value.includes('\n') && c.loc && c.value !== '\n\t\t\t').map((c) => ({ start: c.loc.start, end: c.loc.end, text: '\n\t\t\t' }));
    return edits.length ? ok(edits, 0, 0) : null;
  },
  'rewrite-list': (C) => {
    const n = pick(C, C.L.list);
    return n && ok([{ start: n.loc.st[1], end: n.loc.et[0], text: '\n<li>全新項目一</li>\n<li>全新項目二 <em>強調</em></li>\n<li>全新項目三</li>\n' }], null, null);
  },
  'wrap-block': (C) => {
    const n = pick(C, C.L.pairBlock, parentSpan);
    if (!n) return null;
    const sibs = kids(n.parent);
    const next = sibs[sibs.indexOf(n) + 1];
    return ok([{ start: n.loc.start, end: n.loc.start, text: '<div class="mwai-wrap">' }, { start: next.loc.end, end: next.loc.end, text: '</div>' }], null, null, { ideal: { sub: 3, lost: 0 } });
  },
  unwrap: (C) => {
    const n = pick(C, C.L.unwrap, parentSpan);
    return n && ok([{ start: n.loc.st[0], end: n.loc.st[1], text: '' }, { start: n.loc.et[0], end: n.loc.et[1], text: '' }], null, null, { ideal: { sub: 1 + n.children.length, lost: 1 } });
  },
  retag: (C) => {
    const n = pick(C, C.L.heading);
    return n && ok([{ start: n.loc.st[0] + 1, end: n.loc.st[0] + 1 + n.tag.length, text: 'h5' }, { start: n.loc.et[0] + 2, end: n.loc.et[0] + 2 + n.tag.length, text: 'h5' }], null, null, { ideal: { sub: 2, lost: n.elCount } });
  },
  unclosed: (C) => {
    const n = pick(C, C.L.container, parentSpan);
    return n && ok([{ start: n.loc.start, end: n.loc.start, text: '<div class="mwai-open">' }], null, null);
  },
  'css-edit': (C) => { const n = pick(C, C.L.style); return n && ok([{ start: n.loc.et[0], end: n.loc.et[0], text: '\n.mwai-x{color:#c00}\n' }], 1, 0, { flags: ['style-content'] }); },
  'script-edit': (C) => { const n = pick(C, C.L.script); return n && ok([{ start: n.loc.et[0], end: n.loc.et[0], text: '\n/* mwai */\n' }], 1, 0, { flags: ['script-content'] }); },
  inject: (C) => {
    const n = pick(C, C.L.injectAfter, parentSpan);
    return n && ok([{ start: n.loc.end, end: n.loc.end, text: '<img src="x" onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">x</a>' }], 3, 0, { flags: ['event-attr', 'tag:script', 'javascript-url'] });
  },
  reserialize: (C, k) => {
    const n = pick(C, C.L.textLeaf);
    if (!n) return null;
    const mutated = applyTextEdits(C.src, [textEdit(C, n, newText(k))]);
    return { draft: serialize(parse(mutated)), exp: { sub: null, lost: null }, ideal: { sub: 1, lost: 0 } };
  },
  multi: (C, k) => {
    const pool = ['text-leaf', 'attr-add', 'class-add', 'insert-sibling', 'remove-item', 'move-item', 'wrap-inline', 'table-cells', 'style-change', 'duplicate', 'text-mixed', 'attr-change'];
    const order = pool.map((p) => [C.rng(), p]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const parts = [];
    for (const name of order) {
      if (parts.length >= 5) break;
      const m = MUT[name](C, `${k}${parts.length}`);
      if (m) parts.push({ name, m });
    }
    if (parts.length < 2) return null;
    return { edits: parts.flatMap((p) => p.m.edits), exp: { sub: parts.reduce((s, p) => s + p.m.exp.sub, 0), lost: parts.reduce((s, p) => s + p.m.exp.lost, 0) }, parts: parts.map((p) => p.name) };
  },
};

function leafInside(C, block) {
  const [a, b] = range(block);
  return C.L.textLeaf.find((n) => n.loc.start > a && n.loc.end < b) || null;
}

function moveLast(C, g, editKey) {
  if (!g) return null;
  const n = g[g.length - 1];
  const first = g[0];
  const ws = prevWs(n);
  const firstWs = prevWs(first);
  const from = ws ? ws.loc.start : n.loc.start;
  let moved = C.src.slice(from, n.loc.end);
  let sub = 1;
  if (editKey !== null) {
    const leaf = leafInside(C, n);
    const e = textEdit(C, leaf, newText(editKey));
    moved = moved.slice(0, e.start - from) + e.text + moved.slice(e.end - from);
    sub = 2;
  }
  const at = firstWs ? firstWs.loc.start : first.loc.start;
  return ok([{ start: from, end: n.loc.end, text: '' }, { start: at, end: at, text: moved }], sub, 0);
}

export const ORDER = Object.keys(MUT);
