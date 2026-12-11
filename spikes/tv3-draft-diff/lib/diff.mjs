// 技術驗證 3 的核心：比對「草稿副本的起點」與「AI 改過的草稿副本」，產生兩樣東西：
//   ops    一組操作（改文字、改屬性、新增、移除、搬移），以起點的節點編號為對象，帶修改前後的值
//   edits  對起點來源文字的局部修補（只動有差異的位置）
// 兩者各自獨立核對：ops 套到起點的樹上、edits 套到起點的文字上再重新解析，都必須得到草稿副本的樹。

import { buildModel, finish, cloneModel, normalize, fragmentToModel, rangeOf, walk } from './tree.mjs';

const LCS_CELLS = 4_000_000;
const NW_CELLS = 250_000;
const MOVE_CELLS = 40_000;
const PAIR_MIN = 0.35;
const NEAR_MOVE_MIN = 0.6;
const WS = /^\s*$/;

// ───────────────────────── 相似度 ─────────────────────────

function textOf(n, limit) {
  let out = '';
  const visit = (x) => {
    if (out.length >= limit) return;
    if (x.kind === 'text') out += x.value;
    else if (x.children) for (const c of x.children) visit(c);
  };
  visit(n);
  return out.replace(/\s+/g, ' ').trim().slice(0, limit);
}

function feats(n) {
  if (n._f) return n._f;
  const f = new Set();
  if (n.kind === 'el') {
    for (const [k, v] of n.attrs) f.add(`a${k}=${v.slice(0, 80)}`);
    const seen = {};
    for (const c of n.children.slice(0, 200)) {
      f.add(`h${c.hash}`);
      if (c.kind === 'el') { seen[c.tag] = (seen[c.tag] || 0) + 1; f.add(`c${c.tag}#${seen[c.tag]}`); }
    }
  }
  const t = textOf(n, 400);
  for (let i = 0; i + 3 <= t.length; i += 1) f.add(`g${t.slice(i, i + 3)}`);
  if (t.length > 0 && t.length < 3) f.add(`g${t}`);
  n._f = f;
  return f;
}

function sim(x, y) {
  const fx = feats(x);
  const fy = feats(y);
  if (fx.size === 0 && fy.size === 0) return 1;
  const [s, l] = fx.size <= fy.size ? [fx, fy] : [fy, fx];
  let both = 0;
  for (const k of s) if (l.has(k)) both += 1;
  let d = (2 * both) / (fx.size + fy.size);
  if (x.kind === 'el') {
    const ix = x.attrs.get('id');
    const iy = y.attrs.get('id');
    if (ix !== undefined && ix === iy) return 1;
    if (ix !== undefined && iy !== undefined) d *= 0.5;
  }
  return d;
}

/** 兩個節點能不能視為同一個（配對後往下比對）；回傳 0 表示不能。 */
function pairScore(x, y, onlyOne) {
  if (x.kind !== y.kind) return 0;
  if (x.kind === 'text') return 1 + sim(x, y);
  if (x.kind !== 'el') return 0;
  if (x.tag !== y.tag || x.ns !== y.ns) return 0;
  const s = sim(x, y);
  if (s >= PAIR_MIN || (x.elCount === 1 && y.elCount === 1) || (onlyOne && onlyOne(x.tag))) return 1 + s;
  return 0;
}

// ───────────────────────── 對齊子節點 ─────────────────────────

function lcsByHash(A, B, a0, a1, b0, b1, stats) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 || m === 0) return [];
  if (n * m > LCS_CELLS) {
    stats.lcsTooLarge += 1;
    // 太大時只用「兩邊都只出現一次」的節點當錨點，取最長遞增序列。
    const countA = new Map();
    const countB = new Map();
    for (let i = a0; i < a1; i += 1) countA.set(A[i].hash, (countA.get(A[i].hash) || 0) + 1);
    for (let j = b0; j < b1; j += 1) countB.set(B[j].hash, (countB.get(B[j].hash) || 0) + 1);
    const posB = new Map();
    for (let j = b0; j < b1; j += 1) if (countB.get(B[j].hash) === 1) posB.set(B[j].hash, j);
    const cand = [];
    for (let i = a0; i < a1; i += 1) if (countA.get(A[i].hash) === 1 && posB.has(A[i].hash)) cand.push([i, posB.get(A[i].hash)]);
    const tails = [];
    const prev = new Array(cand.length).fill(-1);
    const tailIdx = [];
    cand.forEach(([, j], k) => {
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < j) lo = mid + 1; else hi = mid; }
      tails[lo] = j;
      tailIdx[lo] = k;
      prev[k] = lo > 0 ? tailIdx[lo - 1] : -1;
    });
    const out = [];
    for (let k = tails.length ? tailIdx[tails.length - 1] : -1; k >= 0; k = prev[k]) out.push(cand[k]);
    return out.reverse();
  }
  const w = m + 1;
  const T = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      T[i * w + j] = A[a0 + i].hash === B[b0 + j].hash ? T[(i + 1) * w + j + 1] + 1 : Math.max(T[(i + 1) * w + j], T[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[a0 + i].hash === B[b0 + j].hash) { out.push([a0 + i, b0 + j]); i += 1; j += 1; } else if (T[(i + 1) * w + j] >= T[i * w + j + 1]) i += 1;
    else j += 1;
  }
  return out;
}

function alignGap(A, B, a0, a1, b0, b1, stats) {
  const p = a1 - a0;
  const q = b1 - b0;
  if (p === 0 || q === 0) return [];
  if (p * q > NW_CELLS) { stats.gapTooLarge += 1; return []; }
  const tagsA = {};
  const tagsB = {};
  for (let i = a0; i < a1; i += 1) if (A[i].kind === 'el') tagsA[A[i].tag] = (tagsA[A[i].tag] || 0) + 1;
  for (let j = b0; j < b1; j += 1) if (B[j].kind === 'el') tagsB[B[j].tag] = (tagsB[B[j].tag] || 0) + 1;
  const onlyOne = (tag) => tagsA[tag] === 1 && tagsB[tag] === 1;
  const w = q + 1;
  const S = new Float64Array((p + 1) * w);
  const P = new Float64Array(p * q);
  for (let i = p - 1; i >= 0; i -= 1) {
    for (let j = q - 1; j >= 0; j -= 1) {
      const s = pairScore(A[a0 + i], B[b0 + j], onlyOne);
      P[i * q + j] = s;
      let best = Math.max(S[(i + 1) * w + j], S[i * w + j + 1]);
      if (s > 0 && S[(i + 1) * w + j + 1] + s > best) best = S[(i + 1) * w + j + 1] + s;
      S[i * w + j] = best;
    }
  }
  const found = [];
  let i = 0;
  let j = 0;
  while (i < p && j < q) {
    const s = P[i * q + j];
    if (s > 0 && S[i * w + j] === S[(i + 1) * w + j + 1] + s) { found.push([a0 + i, b0 + j]); i += 1; j += 1; } else if (S[i * w + j] === S[(i + 1) * w + j]) i += 1;
    else j += 1;
  }
  const out = [];
  const sameShape = (x, y) => x.kind === y.kind && (x.kind === 'text' || (x.kind === 'el' && x.tag === y.tag && x.ns === y.ns));
  const positional = (ia, ib, ja, jb) => {
    if (ib - ia !== jb - ja || ib === ia) return;
    for (let k = 0; k < ib - ia; k += 1) if (!sameShape(A[ia + k], B[ja + k])) return;
    for (let k = 0; k < ib - ia; k += 1) out.push([ia + k, ja + k]);
  };
  let pi = a0;
  let pj = b0;
  for (const [fi, fj] of found) { positional(pi, fi, pj, fj); out.push([fi, fj]); pi = fi + 1; pj = fj + 1; }
  positional(pi, a1, pj, b1);
  return out;
}

function align(A, B, stats) {
  const head = [];
  let lo = 0;
  let hiA = A.length;
  let hiB = B.length;
  while (lo < hiA && lo < hiB && A[lo].hash === B[lo].hash) { head.push([lo, lo]); lo += 1; }
  const tail = [];
  while (hiA > lo && hiB > lo && A[hiA - 1].hash === B[hiB - 1].hash) { hiA -= 1; hiB -= 1; tail.push([hiA, hiB]); }
  const mid = lcsByHash(A, B, lo, hiA, lo, hiB, stats);
  const out = [];
  let pi = lo;
  let pj = lo;
  for (const [i, j] of mid) {
    out.push(...alignGap(A, B, pi, i, pj, j, stats));
    out.push([i, j]);
    pi = i + 1;
    pj = j + 1;
  }
  out.push(...alignGap(A, B, pi, hiA, pj, hiB, stats));
  return [...head, ...out, ...tail.reverse()];
}

// ───────────────────────── 主動內容的標記 ─────────────────────────

const ACTIVE_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'base', 'meta', 'form']);
const URL_ATTRS = new Set(['href', 'src', 'srcdoc', 'action', 'formaction', 'xlink:href', 'data', 'poster']);

function attrFlags(name, value) {
  const out = [];
  if (/^on/i.test(name)) out.push('event-attr');
  if (URL_ATTRS.has(name)) {
    if (/^\s*javascript:/i.test(value || '')) out.push('javascript-url');
    else if (/^\s*(https?:)?\/\//i.test(value || '')) out.push('external-url');
    if (name === 'srcdoc') out.push('srcdoc');
  }
  return out;
}

function subtreeFlags(node) {
  const out = new Set();
  walk(node, (n) => {
    if (n.kind !== 'el') return;
    if (ACTIVE_TAGS.has(n.tag)) out.add(`tag:${n.tag}`);
    if (n.tag === 'style') out.add('style-element');
    for (const [k, v] of n.attrs) for (const f of attrFlags(k, v)) out.add(f);
  });
  return [...out];
}

// ───────────────────────── 比對 ─────────────────────────

function locAttr(loc, name) {
  if (!loc || !loc.attrs) return null;
  return loc.attrs[name] || loc.attrs[name.toLowerCase()] || null;
}

const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

function diffAttrs(a, b, S, text) {
  const names = new Set([...a.attrs.keys(), ...b.attrs.keys()]);
  const adds = [];
  for (const name of names) {
    const before = a.attrs.get(name);
    const after = b.attrs.get(name);
    if (before === after) continue;
    const op = { kind: 'set_attr', node: a.id, name, before, after };
    S.touched.add(a);
    const flags = after === undefined ? [] : attrFlags(name, after);
    if (flags.length) op.flags = flags;
    S.ops.push(op);
    if (!text) continue;
    if (!a.loc || !a.loc.st) { S.fail = S.fail || 'attr-on-implied-element'; continue; }
    const la = locAttr(a.loc, name);
    const lb = locAttr(b.loc, name);
    const raw = lb ? S.draftSrc.slice(lb.startOffset, lb.endOffset) : `${name}="${escAttr(after || '')}"`;
    if (before === undefined) adds.push(` ${raw}`);
    else if (!la) S.fail = S.fail || 'attr-noloc';
    else if (after === undefined) {
      const start = /\s/.test(S.baseSrc[la.startOffset - 1]) ? la.startOffset - 1 : la.startOffset;
      S.edits.push({ start, end: la.endOffset, text: '' });
    } else S.edits.push({ start: la.startOffset, end: la.endOffset, text: raw });
  }
  if (adds.length) {
    const at = a.loc.st[0] + 1 + a.tag.length;
    S.edits.push({ start: at, end: at, text: adds.join('') });
  }
}

function diffNode(a, b, S, text) {
  if (a.hash === b.hash) return;
  S.pairs.set(a, b);
  if (a.kind === 'text') {
    const op = { kind: 'set_text', node: a.id, before: a.value, after: b.value };
    const p = a.parent;
    S.touched.add(p || a);
    if (p && p.kind === 'el' && (p.tag === 'script' || p.tag === 'style')) op.flags = [`${p.tag}-content`];
    S.ops.push(op);
    if (text) {
      if (!a.loc || !b.loc) S.fail = S.fail || 'text-noloc';
      else S.edits.push({ start: a.loc.start, end: a.loc.end, text: S.draftSrc.slice(b.loc.start, b.loc.end) });
    }
    return;
  }
  if (a.kind === 'el') diffAttrs(a, b, S, text);
  diffChildren(a, b, S, text);
}

function diffChildren(a, b, S, text) {
  const A = a.children;
  const B = b.children;
  const pairs = align(A, B, S.stats);
  let cursor = a.kind === 'doc' ? 0 : a.loc && a.loc.st ? a.loc.st[1] : null;
  let anchor = null;
  let i = 0;
  let j = 0;
  const cursorNow = () => {
    if (cursor !== null) return cursor;
    for (let k = i; k < A.length; k += 1) { const r = rangeOf(A[k]); if (r) return r[0]; }
    return null;
  };
  const remove = (x) => {
    const op = { kind: 'remove_node', node: x.id, nodeKind: x.kind, tag: x.tag, ws: x.kind === 'text' && WS.test(x.value) };
    S.ops.push(op);
    S.touched.add(a);
    S.removed.push({ node: x, op });
    if (!text) return;
    const r = rangeOf(x);
    if (r) { S.edits.push({ start: r[0], end: r[1], text: '' }); cursor = r[1]; }
  };
  const insert = (y) => {
    const r = rangeOf(y);
    if (!r) { S.fail = S.fail || 'insert-noloc'; return; }
    const html = S.draftSrc.slice(r[0], r[1]);
    S.newSeq += 1;
    const newId = `${S.prefix}${S.newSeq}`;
    const op = { kind: 'insert_node', parent: a.id, after: anchor, newId, html, nodeKind: y.kind, tag: y.tag, ws: y.kind === 'text' && WS.test(y.value) };
    const flags = subtreeFlags(y);
    if (flags.length) op.flags = flags;
    S.ops.push(op);
    S.touched.add(a);
    S.inserted.push({ node: y, op });
    anchor = newId;
    if (!text) return;
    const at = cursorNow();
    if (at === null) { S.fail = S.fail || 'no-cursor'; return; }
    S.edits.push({ start: at, end: at, text: html });
  };
  for (const [pi, pj] of pairs) {
    while (i < pi) { remove(A[i]); i += 1; }
    while (j < pj) { insert(B[j]); j += 1; }
    S.match.set(A[pi], B[pj]);
    diffNode(A[pi], B[pj], S, text);
    anchor = A[pi].id;
    const r = rangeOf(A[pi]);
    if (r) cursor = r[1];
    i = pi + 1;
    j = pj + 1;
  }
  while (i < A.length) { remove(A[i]); i += 1; }
  while (j < B.length) { insert(B[j]); j += 1; }
}

const significant = (n) => n.kind === 'el' && (n.elCount >= 2 || n.textLen >= 4);
const movable = (n) => n.kind === 'el' && (n.elCount >= 2 || n.textLen >= 1);

function detectMoves(S) {
  const link = (r, ins, near) => {
    r.done = true;
    ins.done = true;
    r.op.kind = 'noop';
    const { parent, after, newId } = ins.op;
    for (const k of Object.keys(ins.op)) delete ins.op[k];
    Object.assign(ins.op, { kind: 'move_node', node: r.node.id, parent, after, tag: r.node.tag, exact: !near });
    S.alias.set(newId, r.node.id);
    S.match.set(r.node, ins.node);
    if (near) diffNode(r.node, ins.node, S, false);
  };
  for (let round = 0; round < 20; round += 1) {
    let changed = false;
    const R = S.removed.filter((r) => !r.done && movable(r.node));
    const I = S.inserted.filter((x) => !x.done && movable(x.node));
    if (!R.length || !I.length) break;
    const byHash = new Map();
    for (const r of R) { if (!byHash.has(r.node.hash)) byHash.set(r.node.hash, []); byHash.get(r.node.hash).push(r); }
    for (const ins of I) {
      const list = byHash.get(ins.node.hash);
      if (list && list.length) { link(list.shift(), ins, false); changed = true; }
    }
    const R2 = R.filter((r) => !r.done && significant(r.node));
    const I2 = I.filter((x) => !x.done && significant(x.node));
    if (R2.length && I2.length && R2.length * I2.length <= MOVE_CELLS) {
      const cand = [];
      for (const r of R2) for (const ins of I2) {
        if (r.node.tag !== ins.node.tag || r.node.ns !== ins.node.ns) continue;
        const s = sim(r.node, ins.node);
        if (s >= NEAR_MOVE_MIN) cand.push([s, r, ins]);
      }
      cand.sort((x, y) => y[0] - x[0]);
      for (const [, r, ins] of cand) if (!r.done && !ins.done) { link(r, ins, true); changed = true; }
    } else if (R2.length && I2.length) S.stats.moveTooLarge += 1;
    if (!changed) break;
  }
}

function deepMoves(S) {
  const roots = S.removed.filter((r) => !r.done && r.node.kind === 'el');
  const ins = S.inserted.filter((x) => !x.done && x.node.kind === 'el');
  if (!roots.length || !ins.length) return;
  const avail = new Map();
  const rootEntry = new Map(roots.map((r) => [r.node, r]));
  for (const r of roots) walk(r.node, (n) => { if (movable(n)) { if (!avail.has(n.hash)) avail.set(n.hash, []); avail.get(n.hash).push(n); } });
  const claimed = new Set();
  const partial = new Set();
  const usable = (x) => { if (partial.has(x)) return false; for (let p = x; p; p = p.parent) if (claimed.has(p)) return false; return true; };
  const find = (y) => (movable(y) ? (avail.get(y.hash) || []).find(usable) || null : null);
  const claim = (x) => {
    claimed.add(x);
    for (let p = x.parent; p; p = p.parent) partial.add(p);
    S.deepCount += 1;
    const e = rootEntry.get(x);
    if (e) { e.done = true; e.op.kind = 'noop'; S.deepUndo.push(e); } else S.deepOut += x.elCount;
  };
  const has = (y) => { if (y._hm === undefined) y._hm = y.kind === 'el' && (Boolean(find(y)) || y.children.some(has)); return y._hm; };
  const open = (op, Y) => {
    op.html = S.draftSrc.slice(Y.loc.st[0], Y.loc.st[1]) + (Y.loc.et ? S.draftSrc.slice(Y.loc.et[0], Y.loc.et[1]) : '');
    op.shell = true;
    let anchor = null;
    for (const c of Y.children) {
      const x = c.kind === 'el' ? find(c) : null;
      if (x) {
        claim(x);
        S.deepMatch.push([x, c]);
        S.deepIn += c.elCount;
        S.ops.push({ kind: 'move_node', node: x.id, parent: op.newId, after: anchor, tag: x.tag, exact: true, deep: true });
        anchor = x.id;
        continue;
      }
      const r = rangeOf(c);
      if (!r) { S.deepFail = true; return; }
      S.newSeq += 1;
      const o = { kind: 'insert_node', parent: op.newId, after: anchor, newId: `${S.prefix}${S.newSeq}`, html: S.draftSrc.slice(r[0], r[1]), nodeKind: c.kind, tag: c.tag, ws: c.kind === 'text' && WS.test(c.value) };
      const flags = c.kind === 'el' ? subtreeFlags(c) : [];
      if (flags.length) o.flags = flags;
      S.ops.push(o);
      anchor = o.newId;
      if (c.kind === 'el' && c.loc && c.loc.st && c.children.some(has)) open(o, c);
    }
  };
  for (const e of ins) {
    const Y = e.node;
    const x = find(Y);
    if (x) {
      claim(x);
      S.deepMatch.push([x, Y]);
      e.done = true;
      S.deepUndo.push(e);
      const { parent, after, newId } = e.op;
      for (const k of Object.keys(e.op)) delete e.op[k];
      Object.assign(e.op, { kind: 'move_node', node: x.id, parent, after, tag: x.tag, exact: true, deep: true });
      S.alias.set(newId, x.id);
    } else if (Y.loc && Y.loc.st && Y.children.some(has)) open(e.op, Y);
  }
}

/** 套用局部修補。位置相同時，插入排在取代或刪除之前，插入之間依產生順序。有重疊就回傳 null。 */
export function applyTextEdits(src, edits) {
  const es = edits.map((e, k) => ({ ...e, k })).sort((x, y) => x.start - y.start || (x.end === x.start ? 0 : 1) - (y.end === y.start ? 0 : 1) || x.k - y.k);
  let pos = 0;
  const parts = [];
  for (const e of es) {
    if (e.start < pos) return null;
    parts.push(src.slice(pos, e.start), e.text);
    pos = e.end;
  }
  parts.push(src.slice(pos));
  return parts.join('');
}

/** 把操作套到起點的樹上（不經過文字），回傳套用後的樹。 */
export function applyOpsToTree(base, ops) {
  const root = cloneModel(base);
  const byId = new Map();
  walk(root, (n) => byId.set(n.id, n));
  const ctx = { seq: 10_000_000 };
  const get = (ref) => { const n = byId.get(ref); if (!n) throw new Error(`找不到節點 ${ref}`); return n; };
  const detach = (n) => { const list = n.parent.children; const k = list.indexOf(n); if (k < 0) throw new Error('節點不在父層'); list.splice(k, 1); };
  const place = (parent, after, nodes) => {
    const at = after === null || after === undefined ? 0 : parent.children.indexOf(get(after)) + 1;
    if (after !== null && after !== undefined && at === 0) throw new Error(`錨點 ${after} 不在父層`);
    parent.children.splice(at, 0, ...nodes);
    for (const n of nodes) n.parent = parent;
  };
  for (const op of ops) {
    switch (op.kind) {
      case 'set_text': get(op.node).value = op.after; break;
      case 'set_attr': if (op.after === undefined) get(op.node).attrs.delete(op.name); else get(op.node).attrs.set(op.name, op.after); break;
      case 'insert_node': {
        const parent = get(op.parent);
        const nodes = fragmentToModel(parent, op.html, ctx);
        if (!nodes.length) throw new Error('新增的內容解析後是空的');
        place(parent, op.after, nodes);
        byId.set(op.newId, nodes[nodes.length - 1]);
        break;
      }
      case 'move_node': { const n = get(op.node); detach(n); place(get(op.parent), op.after, [n]); break; }
      case 'remove_node': detach(get(op.node)); break;
      case 'replace_html': {
        const n = get(op.node);
        const nodes = fragmentToModel(n.parent, op.html, ctx);
        const list = n.parent.children;
        list.splice(list.indexOf(n), 1, ...nodes);
        for (const x of nodes) x.parent = n.parent;
        break;
      }
      default: throw new Error(`未知的操作 ${op.kind}`);
    }
  }
  return finish(normalize(root));
}

function lcaOfChanges(S) {
  // 所有有差異的配對裡，找出涵蓋全部差異、起訖標籤都在來源裡的最深元素。
  let top = null;
  for (const a of S.touched) {
    const chain = [];
    for (let n = a; n; n = n.parent) chain.push(n);
    chain.reverse();
    if (!top) top = chain;
    else { let k = 0; while (k < top.length && k < chain.length && top[k] === chain[k]) k += 1; top = top.slice(0, k); }
  }
  return top || [];
}

/**
 * 主函式。base、draft 是兩份來源文字。回傳操作、局部修補與核對結果。
 * level：fine（細的操作通過兩種核對）、subtree（退回成整段替換某個元素）、document（退回成整份替換）。
 */
export function diffDraft(baseSrc, draftSrc, baseModel, prefix = 'n') {
  const base = baseModel || buildModel(baseSrc);
  const t0 = performance.now();
  const draft = buildModel(draftSrc);
  const t1 = performance.now();
  const S = { prefix, baseSrc, draftSrc, ops: [], edits: [], removed: [], inserted: [], pairs: new Map(), match: new Map(), deepMatch: [], alias: new Map(), touched: new Set(), deepOut: 0, deepIn: 0, deepCount: 0, deepUndo: [], newSeq: 0, fail: null, stats: { lcsTooLarge: 0, gapTooLarge: 0, moveTooLarge: 0 } };
  S.match.set(base, draft);
  diffNode(base, draft, S, true);
  detectMoves(S);
  const resolve = (ref) => (S.alias.has(ref) ? S.alias.get(ref) : ref);
  const finalize = () => {
    const live = S.ops.filter((op) => op.kind !== 'noop').map((op) => ({ ...op, parent: op.parent === undefined ? undefined : resolve(op.parent), after: op.after === undefined || op.after === null ? op.after : resolve(op.after) }));
    for (const op of live) { if (op.parent === undefined) delete op.parent; if (op.after === undefined) delete op.after; }
    return [...live.filter((op) => op.kind !== 'remove_node'), ...live.filter((op) => op.kind === 'remove_node')];
  };
  const treeOk = (list) => { try { return applyOpsToTree(base, list).hash === draft.hash ? 'ok' : 'tree-mismatch'; } catch (e) { return `error:${e.message}`; } };
  const plain = finalize();
  deepMoves(S);
  let ops = plain;
  let opsCheck = null;
  const undoDeep = () => { for (const e of S.deepUndo) e.done = false; S.deepOut = 0; S.deepIn = 0; S.deepCount = 0; };
  if (S.deepCount > 0 && !S.deepFail) {
    const deep = finalize();
    opsCheck = treeOk(deep);
    if (opsCheck === 'ok') { ops = deep; for (const [x, y] of S.deepMatch) S.match.set(x, y); }
    else { undoDeep(); opsCheck = null; }
  } else undoDeep();

  const t2 = performance.now();
  // match：起點的節點對到草稿副本的哪個節點（技術驗證 4 用來量測「以樹比對帶身分」）。內容相同的子樹只記根節點。
  const out = { base, draft, ops, edits: S.edits, match: S.match, stats: S.stats, level: 'fine', checks: {}, ms: { parse: t1 - t0, diff: t2 - t1 } };
  out.lostEls = S.removed.filter((r) => !r.done).reduce((s, r) => s + r.node.elCount, 0) - S.deepOut;
  out.newEls = S.inserted.filter((x) => !x.done).reduce((s, x) => s + x.node.elCount, 0) - S.deepIn;
  out.deepMoved = S.deepCount;

  // 核對一：局部修補後重新解析
  let patched = S.fail ? null : applyTextEdits(baseSrc, S.edits);
  let textOk = false;
  if (patched !== null) textOk = buildModel(patched).hash === draft.hash;
  out.checks.text = textOk ? 'ok' : S.fail || (patched === null ? 'overlap' : 'tree-mismatch');
  // 核對二：操作直接套到樹上
  out.checks.ops = opsCheck || treeOk(ops);
  const opsOk = out.checks.ops === 'ok';

  if (textOk && opsOk) { out.patched = patched; return out; }

  // 退回：整段替換涵蓋全部差異的元素，不行就往上一層，最後是整份替換。
  out.fine = { ops, edits: S.edits, patched };
  const chain = lcaOfChanges(S);
  out.chain = chain.map((a) => { const b = S.pairs.get(a); return `${a.tag || a.kind}:${a.loc && a.loc.st ? 's' : '-'}${a.loc && a.loc.et ? 'e' : '-'}/${b && b.loc && b.loc.st ? 's' : '-'}${b && b.loc && b.loc.et ? 'e' : '-'}`; });
  for (let k = chain.length - 1; k >= 0; k -= 1) {
    const a = chain[k];
    const b = S.pairs.get(a);
    if (!b || a.kind !== 'el' || !a.loc || !a.loc.st || !a.loc.et || !b.loc || !b.loc.st || !b.loc.et) continue;
    const html = draftSrc.slice(b.loc.start, b.loc.end);
    const edits = [{ start: a.loc.start, end: a.loc.end, text: html }];
    patched = applyTextEdits(baseSrc, edits);
    if (buildModel(patched).hash !== draft.hash) continue;
    out.level = 'subtree';
    out.fallbackEls = a.elCount;
    out.ops = [{ kind: 'replace_html', node: a.id, tag: a.tag, html, flags: subtreeFlags(b) }];
    out.edits = edits;
    out.patched = patched;
    out.lostEls = a.elCount;
    out.newEls = b.elCount;
    return out;
  }
  out.level = 'document';
  out.ops = [{ kind: 'replace_document' }];
  out.edits = [{ start: 0, end: baseSrc.length, text: draftSrc }];
  out.patched = draftSrc;
  out.lostEls = base.elCount;
  out.newEls = draft.elCount;
  return out;
}

/** 把結果整理成數字：實質的操作、只動空白的操作、標記。 */
export function summarize(res) {
  const sub = { set_text: 0, set_attr: 0, insert_node: 0, remove_node: 0, move_node: 0, replace_html: 0, replace_document: 0 };
  let ws = 0;
  const flags = {};
  for (const op of res.ops) {
    const cosmetic = (op.kind === 'set_text' && WS.test(op.before) && WS.test(op.after)) || ((op.kind === 'insert_node' || op.kind === 'remove_node') && op.ws);
    if (cosmetic) ws += 1;
    else sub[op.kind] += 1;
    for (const f of op.flags || []) flags[f] = (flags[f] || 0) + 1;
  }
  const subTotal = Object.values(sub).reduce((s, v) => s + v, 0);
  const editBytes = res.edits.reduce((s, e) => s + (e.end - e.start) + e.text.length, 0);
  return { level: res.level, sub, subTotal, ws, flags, lostEls: res.lostEls, newEls: res.newEls, edits: res.edits.length, editBytes, checks: res.checks, stats: res.stats, fallbackEls: res.fallbackEls };
}

/** 兩組各自從同一個起點算出來的操作，有沒有動到同一個地方。 */
export function conflicts(base, opsA, opsB) {
  const byId = new Map();
  walk(base, (n) => byId.set(n.id, n));
  const facets = (ops) => {
    const touched = new Map();
    const removed = new Set();
    const slots = new Set();
    for (const op of ops) {
      if (op.kind === 'set_text') touched.set(`${op.node}|text`, op);
      else if (op.kind === 'set_attr') touched.set(`${op.node}|attr:${op.name}`, op);
      else if (op.kind === 'remove_node' || op.kind === 'replace_html') removed.add(op.node);
      else if (op.kind === 'move_node') { touched.set(`${op.node}|place`, op); slots.add(`${op.parent}|${op.after}`); } else if (op.kind === 'insert_node') slots.add(`${op.parent}|${op.after}`);
    }
    return { touched, removed, slots };
  };
  const inside = (id, removed) => { for (let n = byId.get(id); n; n = n.parent) if (removed.has(n.id)) return true; return false; };
  const fa = facets(opsA);
  const fb = facets(opsB);
  const out = [];
  for (const k of fa.touched.keys()) if (fb.touched.has(k)) out.push({ type: 'same-facet', key: k });
  const nodeOf = (k) => Number(k.split('|')[0]);
  for (const k of fa.touched.keys()) if (inside(nodeOf(k), fb.removed)) out.push({ type: 'edit-in-removed', key: k });
  for (const k of fb.touched.keys()) if (inside(nodeOf(k), fa.removed)) out.push({ type: 'edit-in-removed', key: k });
  for (const s of fa.slots) { if (fb.slots.has(s)) out.push({ type: 'same-slot', key: s }); if (inside(Number(s.split('|')[0]), fb.removed)) out.push({ type: 'insert-in-removed', key: s }); }
  for (const s of fb.slots) if (inside(Number(s.split('|')[0]), fa.removed)) out.push({ type: 'insert-in-removed', key: s });
  for (const id of fa.removed) if (fb.removed.has(id)) out.push({ type: 'both-removed', key: String(id) });
  return out;
}
