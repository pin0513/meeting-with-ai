// 修訂操作套用到工作副本。只替換目標元素的那一段位元組（開始標籤的屬性，或元素的內文），其他位元組不動（docs/06 兩棵樹的規則 5）。
//
// M3 實作的操作：set_style、set_text、set_attr、set_class（不增刪元素，所以元素的位置在修訂前後不變）。
// 其餘五種（replace_html、insert_node、remove_node、move_node、set_css_rule）遇到時丟出 OpNotSupported，不默默略過。
//
// 定位：每個操作先在「來源快照」（baseHtml）用精確解析確認定位點（位置與指紋都對），
// 再到目前的工作副本用同一個位置找元素。這樣同一個元素被改過文字之後，之後的操作仍找得到它。
// 每個操作寫回後重新解析一次，讀回的值必須等於 after，否則整筆退回（docs/06 規則 7）。
import { attr, classes, composedText, normalizeText, parseHtml } from './html.mjs';
import { locateAnchor, resolveAnchor } from './anchor.mjs';
import { slidesOf } from './deck.mjs';

export const SUPPORTED_OPS = Object.freeze(['set_style', 'set_text', 'set_attr', 'set_class']);

export class OpNotSupported extends Error {
  constructor(op) { super(`修訂操作 ${op} 尚未實作（M3 只做 ${SUPPORTED_OPS.join('、')}）`); this.code = 'op_not_supported'; }
}
export class OpTargetMissing extends Error {
  constructor(anchorId) { super(`在工作副本找不到定位點 ${anchorId} 的元素`); this.code = 'target_missing'; }
}
export class OpVerifyFailed extends Error {
  constructor(op, got) { super(`修訂操作 ${op.op} 寫回後重新解析，讀到的值是 ${JSON.stringify(got)}，不是 ${JSON.stringify(op.after)}；整筆退回`); this.code = 'verify_failed'; }
}

export function parseStyle(s) {
  const out = [];
  for (const decl of (s || '').split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    if (prop) out.push([prop, decl.slice(i + 1).trim()]);
  }
  return out;
}
export const serializeStyle = (decls) => decls.map(([p, v]) => `${p}: ${v}`).join('; ');

const escAttr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const escText = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// 設定（或移除）開始標籤裡的一個屬性。value 為 null 表示移除。
function setAttrOnElement(html, el, name, value) {
  const a = el.attrs.find((x) => x.name === name);
  if (a) {
    if (value !== null) return `${html.slice(0, a.start)}${name}="${escAttr(value)}"${html.slice(a.end)}`;
    let from = a.start;
    while (from > el.start && /\s/.test(html[from - 1])) from--;
    return html.slice(0, from) + html.slice(a.end);
  }
  if (value === null) return html;
  const closeAt = html[el.startTagEnd - 2] === '/' ? el.startTagEnd - 2 : el.startTagEnd - 1;
  return `${html.slice(0, closeAt)} ${name}="${escAttr(value)}"${html.slice(closeAt)}`;
}

function styleWith(el, prop, after) {
  const decls = parseStyle(attr(el, 'style')).filter(([p]) => p !== prop);
  if (after !== null) decls.push([prop, after]);
  return decls.length ? serializeStyle(decls) : null;
}

function setTextOnElement(html, el, text) {
  if (el.selfClosing || el.startTagEnd >= el.end) throw new Error(`元素 <${el.tag}> 沒有內文可以改`);
  const contentEnd = el.endTagStart ?? el.end;
  return html.slice(0, el.startTagEnd) + escText(text) + html.slice(contentEnd);
}

// 靜態文件樹上，這個操作關心的值（hot reload 判斷 before／after 與寫回核對共用）
export function readOpValue(el, op) {
  switch (op.op) {
    case 'set_style': {
      const v = parseStyle(attr(el, 'style')).find(([p]) => p === op.prop)?.[1];
      return v === undefined ? null : v;
    }
    case 'set_text': return normalizeText(composedText(el));
    case 'set_attr': return attr(el, op.name);
    case 'set_class': return classes(el);
    default: throw new OpNotSupported(op.op);
  }
}

// 兩個值是否相同（文字比對前先正規化空白；class 比對集合）
export function sameOpValue(op, a, b) {
  if (op.op === 'set_class') {
    const A = [...(a || [])].sort();
    const B = [...(b || [])].sort();
    return A.length === B.length && A.every((x, i) => x === B[i]);
  }
  if (op.op === 'set_text') return normalizeText(String(a ?? '')) === normalizeText(String(b ?? ''));
  // 樣式「沒有這個屬性」：null、undefined、空字串都算同一件事（2026-12-10 真 Claude 送 before ""，工作副本是 null，被當成 stale_base 多試一輪）
  if (op.op === 'set_style') { const n = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().toLowerCase()); return n(a) === n(b); }
  return (a ?? null) === (b ?? null);
}

function applyOne(html, el, op) {
  switch (op.op) {
    case 'set_style': return setAttrOnElement(html, el, 'style', styleWith(el, op.prop, op.after));
    case 'set_text': return setTextOnElement(html, el, op.after);
    case 'set_attr': return setAttrOnElement(html, el, op.name, op.after);
    case 'set_class': return setAttrOnElement(html, el, 'class', op.after.length ? op.after.join(' ') : null);
    default: throw new OpNotSupported(op.op);
  }
}

// 在 doc 裡找定位點的元素：先在 baseDoc 精確解析（確認身分），再到 doc 依位置找。
export function locateForOp(doc, baseDoc, profile, anchor) {
  if (!resolveAnchor(baseDoc, profile, anchor, slidesOf(baseDoc, profile))) return null;
  return locateAnchor(doc, profile, anchor, slidesOf(doc, profile));
}

// anchors：id → 定位點；profile：辨識規則；baseHtml：定位點所依據的來源快照（省略時用 html 本身）
export function applyOps(html, ops, { anchors, profile, baseHtml = html }) {
  const baseDoc = parseHtml(baseHtml);
  let out = html;
  for (const op of ops) {
    if (!SUPPORTED_OPS.includes(op.op)) throw new OpNotSupported(op.op);
    const anchor = anchors[op.target.anchor];
    if (!anchor) throw new OpTargetMissing(op.target.anchor);
    const el = locateForOp(parseHtml(out), baseDoc, profile, anchor);
    if (!el) throw new OpTargetMissing(op.target.anchor);
    out = applyOne(out, el, op);
    const back = locateAnchor(parseHtml(out), profile, anchor);
    const got = back ? readOpValue(back, op) : undefined;
    if (!back || !sameOpValue(op, got, op.after)) throw new OpVerifyFailed(op, got);
  }
  return out;
}

// 反向操作：before 與 after 對調（還原用）
export function invertOp(op) {
  return { ...op, before: op.after, after: op.before };
}

// 操作碰到的「元素 + 屬性」鍵：判斷兩筆修訂是否動到同一個地方
export function opKey(op) {
  const which = op.op === 'set_style' ? `style:${op.prop}` : op.op === 'set_attr' ? `attr:${op.name}` : op.op;
  return `${op.target?.anchor ?? '-'}|${which}`;
}
