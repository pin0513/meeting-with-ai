// 標準答案：在每個元素的起始標籤插入 data-gt="N"，之後不論來源文字怎麼被改，都能知道「這個元素原本是誰」。
// 定位點與樹比對看到的是去掉 data-gt 之後的來源，標準答案只用來判對錯，不會漏進被量測的演算法。

import { buildModel, walk } from '../../tv3-draft-diff/lib/tree.mjs';
import { applyTextEdits } from '../../tv3-draft-diff/lib/diff.mjs';

const GT = / data-gt="(\d+)"/g;
export const strip = (src) => src.replace(GT, '');
export const hasGt = (src) => src.includes('data-gt=');

/** 回傳插入 data-gt 之後的來源文字；無法安全插入的元素（例如 <image> 被解析成 img）不編號。 */
export function instrument(src) {
  const root = buildModel(src);
  const edits = [];
  let n = 0;
  walk(root, (x) => {
    if (x.kind !== 'el' || !x.loc || !x.loc.st) return;
    const at = x.loc.st[0] + 1 + x.tag.length;
    if (src.slice(x.loc.st[0] + 1, at).toLowerCase() !== x.tag.toLowerCase()) return;
    if (!/[\s/>]/.test(src[at] || '')) return;
    n += 1;
    edits.push({ start: at, end: at, text: ` data-gt="${n}"` });
  });
  const out = applyTextEdits(src, edits);
  if (out === null || strip(out) !== src) throw new Error('instrument-roundtrip');
  return out;
}

/** 把帶 data-gt 的解析結果（inst）上的編號，抄到形狀相同、不帶 data-gt 的模型（plain）上。 */
export function copyGt(inst, plain) {
  const go = (a, b) => {
    if (a.kind !== b.kind || a.tag !== b.tag) throw new Error('gt-shape');
    if (a.kind === 'el') b.gt = a.attrs.has('data-gt') ? Number(a.attrs.get('data-gt')) : 0;
    if (!a.children) return;
    if (a.children.length !== b.children.length) throw new Error('gt-shape');
    for (let i = 0; i < a.children.length; i += 1) go(a.children[i], b.children[i]);
  };
  go(inst, plain);
  return plain;
}

/** 由帶 data-gt 的來源文字得到：去掉編號的來源文字，以及帶 gt 欄位的模型。 */
export function plainModel(instSrc, prebuilt) {
  const src = strip(instSrc);
  const root = prebuilt || buildModel(src);
  copyGt(buildModel(instSrc), root);
  return { src, root };
}
