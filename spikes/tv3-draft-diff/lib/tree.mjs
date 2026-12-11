// 技術驗證 3 的樹模型：把 HTML 解析成含文字節點與註解的樹，每個節點帶來源位移與內容雜湊。

import { createHash } from 'node:crypto';
import { parse, parseFragment, defaultTreeAdapter } from 'parse5';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const md5 = (s) => createHash('md5').update(s).digest('base64url');

function conv(n, parent, ctx) {
  const L = n.sourceCodeLocation;
  const loc = L
    ? { start: L.startOffset, end: L.endOffset, st: L.startTag ? [L.startTag.startOffset, L.startTag.endOffset] : null, et: L.endTag ? [L.endTag.startOffset, L.endTag.endOffset] : null, attrs: L.attrs || null }
    : null;
  let m;
  if (n.nodeName === '#text') m = { kind: 'text', value: n.value };
  else if (n.nodeName === '#comment') m = { kind: 'comment', value: n.data };
  else if (n.nodeName === '#documentType') m = { kind: 'doctype', value: `${n.name}|${n.publicId}|${n.systemId}` };
  else {
    m = { kind: 'el', tag: n.tagName, ns: n.namespaceURI === HTML_NS ? '' : n.namespaceURI, attrs: new Map(), children: [] };
    for (const a of n.attrs || []) {
      const key = a.prefix ? `${a.prefix}:${a.name}` : a.name;
      if (!m.attrs.has(key)) m.attrs.set(key, a.value);
    }
  }
  m.id = ctx.seq;
  ctx.seq += 1;
  m.parent = parent;
  m.loc = loc;
  if (m.kind === 'el') {
    const kids = n.tagName === 'template' && n.content ? n.content.childNodes : n.childNodes;
    for (const c of kids) m.children.push(conv(c, m, ctx));
  }
  return m;
}

/** 由下往上計算內容雜湊、元素數、文字長度。 */
export function finish(node) {
  if (node.kind === 'text') { node.hash = md5(`T${node.value}`); node.elCount = 0; node.textLen = node.value.trim().length; return node; }
  if (node.kind === 'comment') { node.hash = md5(`C${node.value}`); node.elCount = 0; node.textLen = 0; return node; }
  if (node.kind === 'doctype') { node.hash = md5(`D${node.value}`); node.elCount = 0; node.textLen = 0; return node; }
  let els = node.kind === 'el' ? 1 : 0;
  let textLen = 0;
  const parts = [];
  for (const c of node.children) { finish(c); els += c.elCount; textLen += c.textLen; parts.push(c.hash); }
  const attrs = node.kind === 'el' ? [...node.attrs].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => `${k}\u0001${v}`).join('\u0002') : '';
  node.hash = md5(`E${node.ns || ''}|${node.tag || '#doc'}|${attrs}|${parts.join(',')}`);
  node.elCount = els;
  node.textLen = textLen;
  return node;
}

export function buildModel(src) {
  const doc = parse(src, { sourceCodeLocationInfo: true });
  const ctx = { seq: 1 };
  const root = { kind: 'doc', id: 0, parent: null, children: [], loc: { start: 0, end: src.length, st: [0, 0], et: null, attrs: null } };
  for (const c of doc.childNodes) root.children.push(conv(c, root, ctx));
  return finish(root);
}

/** 把一段 HTML 以某個父元素為情境解析成節點（用在「把操作套到樹上」的核對）。 */
export function fragmentToModel(parent, html, ctx) {
  if (parent.kind === 'doc') {
    const doc = parse(html);
    return doc.childNodes.filter((c) => c.nodeName === '#comment' || c.nodeName === '#documentType').map((c) => conv(c, parent, ctx));
  }
  const el = defaultTreeAdapter.createElement(parent.tag, parent.ns || HTML_NS, []);
  const frag = parseFragment(el, html);
  return frag.childNodes.map((c) => conv(c, parent, ctx));
}

export function cloneModel(node, parent = null) {
  const m = { ...node, parent, _f: undefined, _r: undefined };
  if (node.attrs) m.attrs = new Map(node.attrs);
  if (node.children) m.children = node.children.map((c) => cloneModel(c, m));
  return m;
}

/** 合併相鄰的文字節點、去掉空的文字節點（解析器的輸出不會有這兩種情況）。 */
export function normalize(node) {
  if (!node.children) return node;
  const out = [];
  for (const c of node.children) {
    if (c.kind === 'text') {
      if (c.value === '') continue;
      const last = out[out.length - 1];
      if (last && last.kind === 'text') { last.value += c.value; continue; }
    }
    out.push(normalize(c));
  }
  node.children = out;
  return node;
}

export function walk(node, fn) {
  fn(node);
  if (node.children) for (const c of node.children) walk(c, fn);
}

/** 節點在來源文字中的範圍；隱含的元素沒有位置，改用子節點的範圍。 */
export function rangeOf(n) {
  if (n._r !== undefined) return n._r;
  let r = null;
  if (n.loc) r = [n.loc.start, n.loc.end];
  else if (n.children) {
    for (const c of n.children) {
      const cr = rangeOf(c);
      if (!cr) continue;
      r = r ? [Math.min(r[0], cr[0]), Math.max(r[1], cr[1])] : [cr[0], cr[1]];
    }
  }
  n._r = r;
  return r;
}

/** 找出兩棵樹第一個不同的地方（除錯用）。 */
export function firstDifference(a, b, path = '') {
  if (a.hash === b.hash) return null;
  const here = `${path}/${a.tag || a.kind}`;
  if (a.kind !== b.kind || a.tag !== b.tag) return `${here}：種類或標籤不同（${b.tag || b.kind}）`;
  if (!a.children) return `${here}：值不同`;
  if (a.kind === 'el') {
    const ka = [...a.attrs].map(([k, v]) => `${k}=${v}`).sort().join('|');
    const kb = [...b.attrs].map(([k, v]) => `${k}=${v}`).sort().join('|');
    if (ka !== kb) return `${here}：屬性不同`;
  }
  if (a.children.length !== b.children.length) return `${here}：子節點數 ${a.children.length} 對 ${b.children.length}`;
  for (let i = 0; i < a.children.length; i += 1) {
    const d = firstDifference(a.children[i], b.children[i], `${here}[${i}]`);
    if (d) return d;
  }
  return `${here}：雜湊不同但找不到差異`;
}
