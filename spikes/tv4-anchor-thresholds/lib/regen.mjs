// 模擬「來源投影片重新產生之後」的樣子。每個步驟吃帶 data-gt 的來源文字，吐出改過的來源文字；
// 元素的 data-gt 跟著原始內容走，新增與複製出來的內容不帶 data-gt。

import { parse, serialize } from '../../tv3-draft-diff/node_modules/parse5/dist/index.js';
import { buildModel, walk } from '../../tv3-draft-diff/lib/tree.mjs';
import { applyTextEdits } from '../../tv3-draft-diff/lib/diff.mjs';
import { prepare, MUT, mulberry32 } from '../../tv3-draft-diff/lib/mutate.mjs';
import { findSlides, positionalSlideIds } from './anchor.mjs';
import { strip } from './gt.mjs';

const WS = /^\s*$/;
const VOCAB = '營運報告客戶專案進度風險成本時程品質目標團隊系統資料流程指標成長需求功能測試部署上線回饋改善決策預算人力效率穩定安全整合分析設計開發維護服務產品市場策略季度月份週期比例數量金額完成延遲新增移除調整確認評估規劃執行檢討';
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const full = (n) => Boolean(n.loc && n.loc.st && n.loc.et);
const int = (rng, n) => Math.floor(rng() * n);

function randomText(rng, len) {
  let s = '';
  for (let i = 0; i < len; i += 1) s += VOCAB[int(rng, VOCAB.length)];
  return s;
}

/** 改一段文字。三種改法：改數字、改掉其中一段、整段重寫。回傳 [新文字, 改法]。 */
export function mutateText(rng, old) {
  const chars = Array.from(old);
  const r = rng();
  if (/\d/.test(old) && r < 0.5) {
    const out = old.replace(/\d+/g, (d) => { let x = d; for (let k = 0; k < 5 && x === d; k += 1) x = Array.from(d, (ch, i) => String((Number(ch) + 1 + int(rng, 8)) % 10 || (i === 0 ? 1 : 0))).join(''); return x; });
    if (out !== old) return [out, 'number'];
  }
  if (r < 0.75 && chars.length >= 6) {
    const span = Math.max(2, Math.round(chars.length * 0.3));
    const at = int(rng, chars.length - span + 1);
    return [chars.slice(0, at).join('') + randomText(rng, span) + chars.slice(at + span).join(''), 'partial'];
  }
  return [randomText(rng, Math.max(2, Math.min(40, chars.length))), 'rewrite'];
}

function textNodeEdit(src, t, text) {
  const raw = src.slice(t.loc.start, t.loc.end);
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.slice(lead.length).match(/\s*$/)[0];
  return { start: t.loc.start, end: t.loc.end, text: lead + escape(text) + trail };
}

function bodyTextNodes(root, inside = false) {
  const out = [];
  const visit = (n, ok) => {
    if (n.kind === 'text') { if (ok && n.loc && n.value.trim().length >= 2) out.push(n); return; }
    if (n.kind === 'el') {
      if (['script', 'style', 'textarea', 'title', 'svg', 'noscript', 'select', 'pre'].includes(n.tag)) return;
      if (n.tag === 'body') ok = true;
    }
    if (n.children) for (const c of n.children) visit(c, ok);
  };
  visit(root, inside);
  return out;
}

const leadWs = (n) => {
  const list = n.parent.children;
  const p = list[list.indexOf(n) - 1];
  return p && p.kind === 'text' && WS.test(p.value) && p.loc ? p : null;
};
const slidesOf = (root) => findSlides(root).slides.filter((s) => full(s.el));

// ───────────────────────── 各個步驟 ─────────────────────────

/** 改掉一定比例的文字。 */
export function textChange(src, rng, rate) {
  const root = buildModel(src);
  const edits = [];
  for (const t of bodyTextNodes(root)) if (rng() < rate) edits.push(textNodeEdit(src, t, mutateText(rng, t.value.trim())[0]));
  return edits.length ? applyTextEdits(src, edits) : src;
}

/** 插入一頁：版型抄自某一頁，文字全部換新。 */
export function insertSlide(src, rng, info) {
  const root = buildModel(src);
  const slides = slidesOf(root);
  if (slides.length < 2) return null;
  const from = slides[int(rng, slides.length)].el;
  const edits = bodyTextNodes(from, true).map((t) => { const e = textNodeEdit(src, t, randomText(rng, Math.max(2, Math.min(40, Array.from(t.value.trim()).length)))); return { start: e.start - from.loc.start, end: e.end - from.loc.start, text: e.text }; });
  let copy = applyTextEdits(src.slice(from.loc.start, from.loc.end), edits);
  // 新的一頁不該沿用舊的 id。頁本身的 id 只有在依位置編號時留著（之後會重新編號）。
  copy = strip(copy).replace(/(<[^<>]*?)\sid="[^"]*"/g, (m, head, off) => (off === 0 && info && info.posIds ? m : head));
  const after = slides[int(rng, slides.length)].el;
  const ws = leadWs(after);
  return applyTextEdits(src, [{ start: after.loc.end, end: after.loc.end, text: (ws ? src.slice(ws.loc.start, ws.loc.end) : '\n') + copy }]);
}

/** 把某一頁原封不動複製一份，放在原本那頁的前面（刻意刁難的案例）。 */
export function duplicateSlide(src, rng) {
  const root = buildModel(src);
  const slides = slidesOf(root);
  if (slides.length < 2) return null;
  const el = slides[int(rng, slides.length)].el;
  const ws = leadWs(el);
  return applyTextEdits(src, [{ start: el.loc.start, end: el.loc.start, text: strip(src.slice(el.loc.start, el.loc.end)) + (ws ? src.slice(ws.loc.start, ws.loc.end) : '\n') }]);
}

export function removeSlide(src, rng) {
  const root = buildModel(src);
  const slides = slidesOf(root);
  if (slides.length < 3) return null;
  const el = slides[int(rng, slides.length)].el;
  const ws = leadWs(el);
  return applyTextEdits(src, [{ start: ws ? ws.loc.start : el.loc.start, end: el.loc.end, text: '' }]);
}

export function moveSlide(src, rng) {
  const root = buildModel(src);
  const slides = slidesOf(root);
  if (slides.length < 3) return null;
  const i = int(rng, slides.length);
  let j = int(rng, slides.length - 1);
  if (j >= i) j += 1;
  const el = slides[i].el;
  const to = slides[j].el;
  if (el.parent !== to.parent) return null;
  const ws = leadWs(el);
  const from = ws ? ws.loc.start : el.loc.start;
  const moved = src.slice(from, el.loc.end);
  const toWs = leadWs(to);
  const at = j < i ? (toWs ? toWs.loc.start : to.loc.start) : to.loc.end;
  return applyTextEdits(src, [{ start: from, end: el.loc.end, text: '' }, { start: at, end: at, text: moved }]);
}

/** 每一頁的內容外面多包一層。 */
export function wrapSlides(src) {
  const root = buildModel(src);
  const slides = slidesOf(root);
  if (!slides.length) return null;
  const edits = [];
  for (const s of slides) edits.push({ start: s.el.loc.st[1], end: s.el.loc.st[1], text: '<div class="regen-inner">' }, { start: s.el.loc.et[0], end: s.el.loc.et[0], text: '</div>' });
  return applyTextEdits(src, edits);
}

/** 沿用技術驗證 3 的改法，在一份裡做 n 次。複製出來的內容去掉 data-gt。 */
function tv3Steps(src, rng, kinds, n) {
  const root = buildModel(src);
  const C = prepare(src, root, Math.floor(rng() * 2 ** 31));
  const edits = [];
  for (let k = 0; k < n; k += 1) {
    const kind = kinds[int(rng, kinds.length)];
    let m = null;
    try { m = MUT[kind](C, `${kind[0]}${k}`); } catch { m = null; }
    if (!m || !m.edits) continue;
    for (const e of m.edits) edits.push(kind === 'duplicate' ? { ...e, text: strip(e.text) } : e);
  }
  if (!edits.length) return src;
  const out = applyTextEdits(src, edits);
  return out === null ? src : out;
}

export const itemChanges = (src, rng, n) => tv3Steps(src, rng, ['insert-sibling', 'insert-sibling', 'remove-item', 'move-item', 'duplicate', 'move-block', 'remove-block'], n);
export const wrapBlocks = (src, rng, n) => tv3Steps(src, rng, ['wrap-block', 'unwrap'], n);

/** 改掉一定比例元素的 class（加一個、改名、整個換掉）。每一頁自己的 class 不動，否則切頁規則會失效。 */
export function classChurn(src, rng, rate) {
  const root = buildModel(src);
  const slideEls = new Set(findSlides(root).slides.map((s) => s.el));
  const edits = [];
  let inBody = false;
  walk(root, (n) => {
    if (n.kind !== 'el') return;
    if (n.tag === 'body') { inBody = true; return; }
    if (!inBody || slideEls.has(n) || !n.loc || !n.loc.attrs || !n.loc.attrs.class) return;
    const a = n.loc.attrs.class;
    const raw = src.slice(a.startOffset, a.endOffset);
    const m = raw.match(/^class="([^"]*)"$/);
    if (!m || !m[1].trim() || rng() >= rate) return;
    const tokens = m[1].trim().split(/\s+/);
    const r = rng();
    let next;
    if (r < 0.4) next = [...tokens, 'v2'];
    else if (r < 0.8) next = tokens.map((t, i) => (i === 0 ? `${t}-x` : t));
    else next = [`c${int(rng, 900) + 100}`];
    edits.push({ start: a.startOffset, end: a.endOffset, text: `class="${next.join(' ')}"` });
  });
  return edits.length ? applyTextEdits(src, edits) : src;
}

/** 整份重新輸出（屬性寫法、省略的標籤都會變）。 */
export const reserialize = (src) => serialize(parse(src));

/** 移除指定的元素（用來量「目標不見了會不會綁到別的元素」）。巢狀的只移除外層。 */
export function removeTargets(src, gts) {
  const root = buildModel(src);
  const want = new Set(gts.map(String));
  const edits = [];
  const visit = (n) => {
    if (n.kind === 'el' && want.has(n.attrs.get('data-gt')) && n.loc) { edits.push({ start: n.loc.start, end: n.loc.end, text: '' }); return; }
    if (n.children) for (const c of n.children) visit(c);
  };
  visit(root);
  return edits.length ? applyTextEdits(src, edits) : src;
}

/** 頁的 id 如果是依位置編號的（s1、s2…），頁的增刪與調換之後照新的順序重新編號。 */
export function renumberSlideIds(src, pos) {
  if (!pos) return src;
  const root = buildModel(src);
  const slides = slidesOf(root);
  const edits = [];
  slides.forEach((s, i) => {
    const num = String(pos.start + i);
    const id = pos.prefix + (pos.padded ? num.padStart(pos.width, '0') : num);
    const a = s.el.loc.attrs && s.el.loc.attrs.id;
    if (a) { if (src.slice(a.startOffset, a.endOffset) !== `id="${id}"`) edits.push({ start: a.startOffset, end: a.endOffset, text: `id="${id}"` }); } else edits.push({ start: s.el.loc.st[1] - 1, end: s.el.loc.st[1] - 1, text: ` id="${id}"` });
  });
  return edits.length ? applyTextEdits(src, edits) : src;
}

// ───────────────────────── 情境 ─────────────────────────

const chain = (steps) => (src, rng, info) => {
  let cur = src;
  let applied = 0;
  for (const step of steps) {
    const next = step(cur, rng, info);
    if (next === null || next === undefined) continue;
    if (next !== cur) applied += 1;
    cur = next;
  }
  return applied ? renumberSlideIds(cur, info.posIds) : null;
};
const need = (fn) => (src, rng, info) => { const out = fn(src, rng, info); return out === null || out === src ? null : renumberSlideIds(out, info.posIds); };

export const REGIMES = {
  identity: (src) => src,
  reserialize: (src) => reserialize(src),
  'text-10': need((s, r) => textChange(s, r, 0.1)),
  'text-30': need((s, r) => textChange(s, r, 0.3)),
  'insert-slide': need(insertSlide),
  'remove-slide': need(removeSlide),
  'move-slide': need(moveSlide),
  items: need((s, r) => itemChanges(s, r, 8)),
  'wrap-slides': need(wrapSlides),
  'wrap-blocks': need((s, r) => wrapBlocks(s, r, 4)),
  'class-churn': need((s, r) => classChurn(s, r, 0.3)),
  'remove-targets': need((s, r, info) => removeTargets(s, info.removeGts)),
  'regen-light': chain([(s, r) => textChange(s, r, 0.1), insertSlide, (s, r) => itemChanges(s, r, 3), reserialize]),
  'regen-heavy': chain([(s, r) => textChange(s, r, 0.3), insertSlide, removeSlide, moveSlide, (s, r) => itemChanges(s, r, 8), (s, r) => wrapBlocks(s, r, 3), (s, r) => classChurn(s, r, 0.3), reserialize]),
  'duplicate-slide': need(duplicateSlide),
};

export { mulberry32 };
