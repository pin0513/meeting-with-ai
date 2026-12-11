// 技術驗證 1 的第二部分：樣式以外的寫回（改文字、改屬性、改 class、增刪與搬移元素）。
// 每種操作都有三個對應的部分：挑目標、算出來源文字的局部修補、算出「原樹套用操作之後」應該長什麼樣。

import { parseStatic, clip } from './analysis.mjs';

const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const elementChildren = (n) => (n.childNodes || []).filter((c) => typeof c.tagName === 'string');
const textChildren = (n) => (n.childNodes || []).filter((c) => c.nodeName === '#text');
const rawAttr = (n, name) => { const a = (n.node.attrs || []).find((x) => x.name === name); return a ? a.value : undefined; };
const tokensOf = (v) => (v || '').split(/\s+/).filter(Boolean);

export const NEW_TEXT = '改寫 <A&B> "測試" \'ok\'';
export const NEW_ATTR = 'MWAI "測試" & <x> \'y\'';
const TOKEN = 'mwai-test';
const STYLE_DECL = 'outline-color: rgb(1, 2, 3)';

function subtreeEnds(nodes) {
  const end = nodes.map((_, i) => i);
  for (let i = nodes.length - 1; i > 0; i -= 1) {
    const p = nodes[i].parentSid;
    if (p >= 0 && end[i] > end[p]) end[p] = end[i];
  }
  return end;
}

function styleKeys(text) {
  const out = new Set();
  for (const part of (text || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out.add(part.slice(0, i).trim().toLowerCase());
  }
  return out;
}

/** 依投影片的實際內容挑出每種操作的目標。目標之間的來源範圍互不重疊。 */
export function planOps(src, nodes, live) {
  const liveBySid = new Map();
  const dup = new Set();
  for (const r of live) {
    if (r.sid === null) continue;
    if (liveBySid.has(r.sid)) dup.add(r.sid);
    liveBySid.set(r.sid, r);
  }
  const end = subtreeEnds(nodes);
  const loc = (n) => n.node.sourceCodeLocation;
  const usable = (n) => n.hasStartTag && !dup.has(n.sid) && liveBySid.has(n.sid) && n.path.includes('body:nth-of-type(1)') && loc(n).endOffset > loc(n).startOffset;
  const textSame = (n) => { const r = liveBySid.get(n.sid); return r.t === n.t && r.tl === n.tl; };
  const guards = [];
  const free = (a, b) => guards.every(([c, d]) => b < c || d < a);
  const take = (a, b) => guards.push([a, b]);
  const whole = (n) => [loc(n).startOffset, loc(n).endOffset];
  const startTag = (n) => [loc(n).startTag.startOffset, loc(n).startTag.endOffset];
  const ops = [];
  const add = (op) => { ops.push({ id: `${op.kind}`, ...op }); };
  const plain = (n) => n.shadowDepth === 0;
  const subtreeClean = (n) => {
    for (let i = n.sid; i <= end[n.sid]; i += 1) {
      const m = nodes[i];
      if (m.shadowDepth > 0 || m.attrs.id !== undefined || !m.hasStartTag) return false;
      if (i > n.sid && !usable(m)) return false;
    }
    return true;
  };

  // ── 移除與搬移（範圍最大，先挑）──
  const groups = new Map();
  for (const n of nodes) {
    if (n.tag !== 'li' || !usable(n) || !plain(n)) continue;
    if (!groups.has(n.parentSid)) groups.set(n.parentSid, []);
    groups.get(n.parentSid).push(n);
  }
  const lists = [...groups.values()].filter((g) => g.length >= 3 && g.every(subtreeClean));
  if (lists[0]) {
    const target = lists[0][1];
    take(...whole(target));
    add({ kind: 'remove', sid: target.sid, tag: target.tag, parentSid: target.parentSid });
  } else {
    const leaf = nodes.find((n) => ['p', 'span'].includes(n.tag) && usable(n) && plain(n) && subtreeClean(n) && elementChildren(n.node).length === 0 && n.tl > 0);
    if (leaf) { take(...whole(leaf)); add({ kind: 'remove', sid: leaf.sid, tag: leaf.tag, parentSid: leaf.parentSid }); }
  }
  if (lists[1]) {
    const g = lists[1];
    const moved = g[g.length - 1];
    const first = g[0];
    if (free(...whole(moved)) && free(...whole(first))) {
      take(...whole(moved));
      take(...whole(first));
      add({ kind: 'move', sid: moved.sid, firstSid: first.sid, tag: moved.tag, parentSid: moved.parentSid });
    }
  }

  // ── 目標本身帶有執行期狀態的元素（確認執行期狀態不會被寫回）──
  for (const n of nodes) {
    if (!usable(n)) continue;
    const r = liveBySid.get(n.sid);
    const stat = new Set(tokensOf(rawAttr(n, 'class')));
    const extra = tokensOf(r.a.class).filter((t) => !stat.has(t));
    if (extra.length && free(...startTag(n))) {
      take(...startTag(n));
      add({ kind: 'class-runtime', sid: n.sid, tag: n.tag, token: TOKEN, runtimeTokens: extra });
      break;
    }
  }
  for (const n of nodes) {
    if (!usable(n)) continue;
    const r = liveBySid.get(n.sid);
    const stat = styleKeys(rawAttr(n, 'style'));
    const extra = [...styleKeys(r.a.style)].filter((k) => !stat.has(k));
    if (extra.length && free(...startTag(n))) {
      take(...startTag(n));
      add({ kind: 'style-runtime', sid: n.sid, tag: n.tag, runtimeProps: extra });
      break;
    }
  }

  // ── 屬性與 class ──
  const TEXT_TAGS = ['td', 'th', 'li', 'p', 'h1', 'h2', 'h3', 'h4', 'span', 'div', 'a', 'strong', 'em', 'b'];
  const sameAttrs = (n) => { const r = liveBySid.get(n.sid); return JSON.stringify(Object.entries(n.attrs).sort()) === JSON.stringify(Object.entries(r.a).sort()); };
  const pick = (pred, guardOf) => {
    for (const n of nodes) {
      if (!usable(n) || !pred(n)) continue;
      const g = guardOf(n);
      if (!free(...g)) continue;
      take(...g);
      return n;
    }
    return null;
  };
  let n = pick((x) => TEXT_TAGS.includes(x.tag) && sameAttrs(x) && x.attrs.title === undefined, startTag);
  if (n) add({ kind: 'attr-add', sid: n.sid, tag: n.tag, name: 'title', value: NEW_ATTR });
  const namedAttr = (x) => ['title', 'alt', 'aria-label'].find((k) => x.attrs[k] !== undefined) || Object.keys(x.attrs).find((k) => k.startsWith('data-'));
  n = pick((x) => sameAttrs(x) && namedAttr(x) && loc(x).attrs && loc(x).attrs[namedAttr(x)], startTag);
  if (n) add({ kind: 'attr-change', sid: n.sid, tag: n.tag, name: namedAttr(n), value: NEW_ATTR });
  n = pick((x) => sameAttrs(x) && namedAttr(x) && loc(x).attrs && loc(x).attrs[namedAttr(x)], startTag);
  if (n) add({ kind: 'attr-remove', sid: n.sid, tag: n.tag, name: namedAttr(n) });
  n = pick((x) => TEXT_TAGS.includes(x.tag) && sameAttrs(x), startTag);
  if (n) add({ kind: 'class-add', sid: n.sid, tag: n.tag, token: TOKEN });
  n = pick((x) => sameAttrs(x) && tokensOf(rawAttr(x, 'class')).length >= 2 && elementChildren(x.node).length === 0 && loc(x).attrs && loc(x).attrs.class, startTag);
  if (n) add({ kind: 'class-remove', sid: n.sid, tag: n.tag, token: tokensOf(rawAttr(n, 'class')).pop() });

  // ── 文字 ──
  const textGuard = (x, idx) => { const t = textChildren(x.node)[idx]; return [t.sourceCodeLocation.startOffset, t.sourceCodeLocation.endOffset]; };
  const singleText = (x) => TEXT_TAGS.includes(x.tag) && x.node.childNodes.length === 1 && x.node.childNodes[0].nodeName === '#text' && norm(x.node.childNodes[0].value).length >= 2 && x.node.childNodes[0].sourceCodeLocation && textSame(x);
  const textOp = (kind, x, idx) => {
    const t = textChildren(x.node)[idx];
    const raw = src.slice(t.sourceCodeLocation.startOffset, t.sourceCodeLocation.endOffset);
    const lead = raw.match(/^\s*/)[0];
    const trail = raw.slice(lead.length).match(/\s*$/)[0];
    // 寫回時保留來源原本的換行（lead、trail 取自來源文字）；
    // 但解析器會把 CRLF 正規化成 LF，所以預期的節點值要用正規化後的版本。
    const afterValue = (lead + NEW_TEXT + trail).replace(/\r\n?/g, '\n');
    add({ kind, sid: x.sid, tag: x.tag, textIndex: idx, beforeValue: t.value, afterValue, lead, trail });
  };
  n = pick((x) => plain(x) && singleText(x), (x) => textGuard(x, 0));
  if (n) textOp('text-single', n, 0);
  n = pick((x) => plain(x) && TEXT_TAGS.includes(x.tag) && elementChildren(x.node).length >= 1 && x.node.childNodes[0].nodeName === '#text' && norm(x.node.childNodes[0].value).length >= 2 && x.node.childNodes[0].sourceCodeLocation && textSame(x), (x) => textGuard(x, 0));
  if (n) textOp('text-mixed', n, 0);
  n = pick((x) => x.shadowDepth > 0 && singleText(x), (x) => textGuard(x, 0));
  if (n) textOp('text-shadow', n, 0);

  // ── 新增元素 ──
  n = pick((x) => plain(x) && ['li', 'tr', 'p'].includes(x.tag) && subtreeClean(x), whole);
  if (n) {
    let html;
    let children = [];
    if (n.tag === 'tr') {
      const cells = elementChildren(n.node).filter((c) => c.tagName === 'td' || c.tagName === 'th');
      const count = Math.max(1, cells.length);
      children = Array.from({ length: count }, (_, i) => ({ tag: 'td', text: `新增 ${i + 1}` }));
      html = `<tr class="mwai-new-1">${children.map((c) => `<td>${escText(c.text)}</td>`).join('')}</tr>`;
    } else {
      html = `<${n.tag} class="mwai-new-1">${escText(NEW_TEXT)}</${n.tag}>`;
    }
    add({ kind: 'insert-sibling', sid: n.sid, tag: n.tag, parentSid: n.parentSid, html, cls: 'mwai-new-1', text: children.length ? children.map((c) => c.text).join('') : NEW_TEXT, children });
  }
  n = pick((x) => plain(x) && ['td', 'li', 'p', 'h2', 'h3'].includes(x.tag) && x.tl > 0 && subtreeClean(x), whole);
  if (n) add({ kind: 'insert-inline', sid: n.sid, tag: n.tag, html: `<span class="mwai-new-2">${escText(NEW_TEXT)}</span>`, cls: 'mwai-new-2', text: NEW_TEXT });

  return ops;
}

function rewriteAttr(src, attrLoc, name, fn) {
  const raw = src.slice(attrLoc.startOffset, attrLoc.endOffset);
  const m = raw.match(/^([^\s=]+\s*=\s*)(["']?)([\s\S]*)\2$/);
  if (!m) return { start: attrLoc.startOffset, end: attrLoc.endOffset, text: `${name}="${fn('')}"` };
  const quote = m[2] || '"';
  return { start: attrLoc.startOffset, end: attrLoc.endOffset, text: m[1] + quote + fn(m[3]) + quote };
}

const appendStyle = (cur) => `${cur}${cur.trim() === '' ? '' : cur.trim().endsWith(';') ? ' ' : '; '}${STYLE_DECL}`;

/** 把操作轉成對來源文字的局部修補（一組不重疊的取代）。 */
export function editsFor(src, nodes, op) {
  const n = nodes[op.sid];
  const loc = n.node.sourceCodeLocation;
  const afterName = loc.startTag.startOffset + 1 + n.tag.length;
  const insertAttr = (text) => ({ start: afterName, end: afterName, text });
  switch (op.kind) {
    case 'attr-add':
      return [insertAttr(` ${op.name}="${escAttr(op.value)}"`)];
    case 'attr-change':
      return [{ start: loc.attrs[op.name].startOffset, end: loc.attrs[op.name].endOffset, text: `${op.name}="${escAttr(op.value)}"` }];
    case 'attr-remove': {
      const a = loc.attrs[op.name];
      const start = /\s/.test(src[a.startOffset - 1]) ? a.startOffset - 1 : a.startOffset;
      return [{ start, end: a.endOffset, text: '' }];
    }
    case 'class-add':
    case 'class-runtime':
      return loc.attrs && loc.attrs.class
        ? [rewriteAttr(src, loc.attrs.class, 'class', (cur) => (cur.trim() === '' ? op.token : `${cur} ${op.token}`))]
        : [insertAttr(` class="${op.token}"`)];
    case 'class-remove':
      return [rewriteAttr(src, loc.attrs.class, 'class', (cur) => tokensOf(cur).filter((t) => t !== op.token).join(' '))];
    case 'style-runtime':
      return loc.attrs && loc.attrs.style ? [rewriteAttr(src, loc.attrs.style, 'style', appendStyle)] : [insertAttr(` style="${STYLE_DECL}"`)];
    case 'text-single':
    case 'text-mixed':
    case 'text-shadow': {
      const t = textChildren(n.node)[op.textIndex].sourceCodeLocation;
      return [{ start: t.startOffset, end: t.endOffset, text: op.lead + escText(NEW_TEXT) + op.trail }];
    }
    case 'insert-sibling':
      return [{ start: loc.endOffset, end: loc.endOffset, text: op.html }];
    case 'insert-inline': {
      const at = loc.endTag ? loc.endTag.startOffset : loc.endOffset;
      return [{ start: at, end: at, text: op.html }];
    }
    case 'remove':
      return [{ start: loc.startOffset, end: loc.endOffset, text: '' }];
    case 'move': {
      const first = nodes[op.firstSid].node.sourceCodeLocation;
      return [
        { start: loc.startOffset, end: loc.endOffset, text: '' },
        { start: first.startOffset, end: first.startOffset, text: src.slice(loc.startOffset, loc.endOffset) },
      ];
    }
    default:
      throw new Error(`未知的操作 ${op.kind}`);
  }
}

export function applyEdits(src, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** 原樹套用操作之後，應該得到的元素序列（文件順序）。 */
export function expectedTree(nodes, ops) {
  let list = nodes.map((n) => ({ key: n.sid, tag: n.tag, attrs: { ...n.attrs }, tc: n.tc, tcl: n.tcl, parentKey: n.parentSid }));
  const parentOf = () => new Map(list.map((d) => [d.key, d.parentKey]));
  const idx = (key) => list.findIndex((d) => d.key === key);
  const subtreeEndIdx = (i) => {
    const parents = parentOf();
    const root = list[i].key;
    let j = i;
    while (j + 1 < list.length) {
      let k = list[j + 1].key;
      let inside = false;
      for (let hops = 0; k !== -1 && k !== undefined && hops < 10000; hops += 1) {
        if (k === root) { inside = true; break; }
        k = parents.get(k);
      }
      if (!inside) break;
      j += 1;
    }
    return j;
  };
  const setText = (d, n, op) => {
    const values = textChildren(n.node).map((t, i) => (i === op.textIndex ? op.afterValue : t.value));
    const text = norm(values.join(''));
    d.tc = text.slice(0, 200);
    d.tcl = text.length;
  };
  let newSeq = 0;
  for (const op of ops) {
    const n = nodes[op.sid];
    const d = list[idx(op.sid)];
    switch (op.kind) {
      case 'attr-add':
      case 'attr-change':
        d.attrs[op.name] = clip(op.value);
        break;
      case 'attr-remove':
        delete d.attrs[op.name];
        break;
      case 'class-add':
      case 'class-runtime': {
        const cur = rawAttr(n, 'class');
        d.attrs.class = clip(cur === undefined || cur.trim() === '' ? op.token : `${cur} ${op.token}`);
        break;
      }
      case 'class-remove':
        d.attrs.class = clip(tokensOf(rawAttr(n, 'class')).filter((t) => t !== op.token).join(' '));
        break;
      case 'style-runtime': {
        const cur = rawAttr(n, 'style');
        d.attrs.style = clip(cur === undefined ? STYLE_DECL : appendStyle(cur));
        break;
      }
      case 'text-single':
      case 'text-mixed':
      case 'text-shadow':
        setText(d, n, op);
        break;
      case 'insert-sibling': {
        const at = subtreeEndIdx(idx(op.sid)) + 1;
        const key = `new:${(newSeq += 1)}`;
        const fresh = [{ key, tag: op.tag, attrs: { class: op.cls }, tc: op.children.length ? '' : norm(op.text).slice(0, 200), tcl: op.children.length ? 0 : norm(op.text).length, parentKey: d.parentKey }];
        op.children.forEach((c, i) => fresh.push({ key: `${key}.${i}`, tag: c.tag, attrs: {}, tc: norm(c.text).slice(0, 200), tcl: norm(c.text).length, parentKey: key }));
        list.splice(at, 0, ...fresh);
        break;
      }
      case 'insert-inline': {
        const at = subtreeEndIdx(idx(op.sid)) + 1;
        list.splice(at, 0, { key: `new:${(newSeq += 1)}`, tag: op.newTag || 'span', attrs: { class: op.cls }, tc: norm(op.text).slice(0, 200), tcl: norm(op.text).length, parentKey: op.sid });
        break;
      }
      case 'remove': {
        const i = idx(op.sid);
        list.splice(i, subtreeEndIdx(i) - i + 1);
        break;
      }
      case 'move': {
        const i = idx(op.sid);
        const chunk = list.splice(i, subtreeEndIdx(i) - i + 1);
        list.splice(idx(op.firstSid), 0, ...chunk);
        break;
      }
      default:
        throw new Error(`未知的操作 ${op.kind}`);
    }
  }
  return list;
}

/** 修補後重新解析，與預期的元素序列逐一比對。 */
export function verifyAgainst(expected, patchedSrc) {
  const after = parseStatic(patchedSrc).nodes;
  if (after.length !== expected.length) return { ok: false, reason: `元素數應為 ${expected.length}，實際 ${after.length}`, after };
  const keys = [];
  for (let i = 0; i < after.length; i += 1) {
    const e = expected[i];
    const a = after[i];
    keys.push(e.key);
    if (a.tag !== e.tag) return { ok: false, reason: `第 ${i} 個元素應為 ${e.tag}，實際 ${a.tag}`, after };
    const ea = JSON.stringify(Object.entries(e.attrs).sort());
    const aa = JSON.stringify(Object.entries(a.attrs).sort());
    if (ea !== aa) return { ok: false, reason: `第 ${i} 個元素（${a.tag}）的屬性不符`, after };
    if (a.tc !== e.tc || a.tcl !== e.tcl) return { ok: false, reason: `第 ${i} 個元素（${a.tag}）的文字不符`, after };
    const parentKey = a.parentSid >= 0 ? keys[a.parentSid] : -1;
    if (parentKey !== e.parentKey) return { ok: false, reason: `第 ${i} 個元素（${a.tag}）的父元素不符`, after };
  }
  return { ok: true, after, keys };
}

/** 文字操作另外確認解碼後的文字逐字相同（含 <、&、引號）。 */
export function textExact(after, keys, op) {
  const i = keys.indexOf(op.sid);
  if (i < 0) return false;
  const t = textChildren(after[i].node)[op.textIndex];
  return Boolean(t) && t.value === op.afterValue;
}

/** 屬性操作另外確認解碼後的屬性值逐字相同。 */
export function attrExact(after, keys, op) {
  const i = keys.indexOf(op.sid);
  if (i < 0) return false;
  const a = (after[i].node.attrs || []).find((x) => x.name === op.name);
  return op.kind === 'attr-remove' ? !a : Boolean(a) && a.value === op.value;
}

/** 以「跨修訂不變的編號」加識別屬性：原有元素沿用原編號，新增的元素不加。 */
export function instrumentWithKeys(src, after, keys, attrName) {
  const inserts = [];
  after.forEach((n, i) => {
    if (!n.hasStartTag || typeof keys[i] !== 'number') return;
    const start = n.node.sourceCodeLocation.startTag.startOffset;
    if (src[start] !== '<') return;
    inserts.push({ at: start + 1 + n.tag.length, text: ` ${attrName}="${keys[i]}"` });
  });
  inserts.sort((a, b) => a.at - b.at);
  const parts = [];
  let pos = 0;
  for (const ins of inserts) { parts.push(src.slice(pos, ins.at), ins.text); pos = ins.at; }
  parts.push(src.slice(pos));
  return parts.join('');
}
