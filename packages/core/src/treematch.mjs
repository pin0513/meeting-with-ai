// 樹比對（hot reload 用）：舊來源與新來源的元素一一對應（docs/05「hot reload 時先做樹比對」）。
//
// 做法（M3 的最小版，不是技術驗證 3 的完整演算法）：
//   1. 從文件根往下，同一層的子元素以「標籤 + 畫面上的文字」做最長共同子序列（LCS），相同的直接配對；
//   2. 兩個已配對元素之間的空隙：同一種標籤在兩邊數量相同時依序配對（原地修改），
//      數量不同時，依文字相似度（字元二元組的 Dice 係數）由舊到新貪婪配對，相似度要至少 0.5；
//   3. 配對成功的兩個元素再往下比對子元素；有 shadow root 時 shadow root 的子元素另外比對。
// 沒有配對到的舊元素，代表樹比對認為它已經不在新版裡。
import { composedText, elementChildren, normalizeText } from './html.mjs';

const sig = (el) => `${el.tag}\u0001${normalizeText(composedText(el))}`;

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) || 0) + 1);
  }
  return out;
}

// 文字相似度：字元二元組的 Dice 係數（0 到 1）
export function textSimilarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a);
  const B = bigrams(b);
  let common = 0;
  let total = 0;
  for (const [g, n] of A) { common += Math.min(n, B.get(g) || 0); total += n; }
  for (const n of B.values()) total += n;
  return (2 * common) / total;
}

function lcsPairs(A, B, eq) {
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(A[i], B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (eq(A[i], B[j])) { pairs.push([i, j]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return pairs;
}

const MIN_SIMILARITY = 0.5;

function fillGap(ga, gb) {
  const out = [];
  const count = (list, tag) => list.filter((x) => x.tag === tag).length;
  const tags = new Set(ga.map((x) => x.tag));
  const sameCounts = [...tags].every((t) => count(ga, t) === count(gb, t)) && ga.length === gb.length;
  if (sameCounts) {
    // 原地修改：同一種標籤依序配對
    const used = new Set();
    for (const x of ga) {
      const k = gb.findIndex((y, i) => !used.has(i) && y.tag === x.tag);
      if (k >= 0) { used.add(k); out.push([x, gb[k]]); }
    }
    return out;
  }
  let start = 0;
  for (const x of ga) {
    const tx = normalizeText(composedText(x));
    let best = -1;
    let bestScore = 0;
    for (let k = start; k < gb.length; k++) {
      if (gb[k].tag !== x.tag) continue;
      const s = textSimilarity(tx, normalizeText(composedText(gb[k])));
      if (s > bestScore) { bestScore = s; best = k; }
    }
    if (best >= 0 && bestScore >= MIN_SIMILARITY) { out.push([x, gb[best]]); start = best + 1; }
  }
  return out;
}

// 回傳 Map(舊元素 → 新元素)。oldRoot、newRoot 是 parseHtml 的結果（文件節點）。
export function matchTrees(oldRoot, newRoot) {
  const map = new Map();
  const sigs = new Map();
  const sigOf = (el) => { if (!sigs.has(el)) sigs.set(el, sig(el)); return sigs.get(el); };
  const matchLists = (A, B) => {
    const pairs = lcsPairs(A, B, (x, y) => sigOf(x) === sigOf(y));
    let pi = -1;
    let pj = -1;
    for (const [i, j] of [...pairs, [A.length, B.length]]) {
      const ga = A.slice(pi + 1, i);
      const gb = B.slice(pj + 1, j);
      if (ga.length && gb.length) for (const [x, y] of fillGap(ga, gb)) match(x, y);
      if (i < A.length) match(A[i], B[j]);
      pi = i;
      pj = j;
    }
  };
  function match(a, b) {
    map.set(a, b);
    if (a.shadowRoot && b.shadowRoot) matchLists(elementChildren(a.shadowRoot), elementChildren(b.shadowRoot));
    matchLists(elementChildren(a), elementChildren(b));
  }
  match(oldRoot, newRoot);
  return map;
}
