// 重新指定 SOT（docs/18 第 3 階段）：使用者選了新檔 N，判斷「以哪一份為主」。純計算，不做 I/O。
// 情況 1：N 與備份相同（只是搬家）→ 直接綁、不問
// 情況 2：N 不同、工作副本沒有修改 → 綁到 N，接既有的「重新載入並對版」
// 情況 3：N 不同、工作副本有修改 → 問一題（以新檔為主／以備份為主／兩份都留）
// 情況 4：N 看起來是另一份簡報（相似的頁不到三分之一）→ 問一題（當成新專案開／仍然綁到這裡）
import { normalizeText, parseHtml, slidesOf, textContent } from '../../core/src/index.mjs';

export const pageTexts = (html, profile) => slidesOf(parseHtml(html), profile).map((s) => normalizeText(textContent(s.el)));

// 兩頁文字的相似度：字元二元組的 Dice 係數（0～1）。中文沒有空白分詞，用字元二元組比逐字比對耐得住小修改
function bigrams(s) {
  const t = s.replace(/\s+/g, '');
  const m = new Map();
  for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
}
export function dice(a, b) {
  if (a === b) return 1;
  const x = bigrams(a);
  const y = bigrams(b);
  let n = 0;
  let total = 0;
  for (const v of x.values()) total += v;
  for (const v of y.values()) total += v;
  for (const [k, v] of x) n += Math.min(v, y.get(k) ?? 0);
  return total ? (2 * n) / total : 0;
}

// 舊版每一頁在新版裡找最像的一頁（一對一，先配最像的）；相似度到門檻才算「相似的頁」
export function similarPages(oldTexts, newTexts, threshold = 0.5) {
  const pairs = [];
  oldTexts.forEach((a, i) => newTexts.forEach((b, j) => { const s = dice(a, b); if (s >= threshold) pairs.push([s, i, j]); }));
  pairs.sort((p, q) => q[0] - p[0]);
  const usedA = new Set();
  const usedB = new Set();
  let n = 0;
  for (const [, i, j] of pairs) { if (usedA.has(i) || usedB.has(j)) continue; usedA.add(i); usedB.add(j); n += 1; }
  return n;
}

// oldTexts／newTexts 是 null（PDF：新檔還沒轉換，拿不到每頁文字）時不判斷情況 4
export function classifyRepoint({ newSha, backupSha, workEdits, oldTexts = null, newTexts = null }) {
  if (newSha === backupSha) return { case: 1 };
  if (oldTexts && newTexts) {
    const similar = similarPages(oldTexts, newTexts);
    const total = Math.max(oldTexts.length, newTexts.length);
    if (similar * 3 < total) return { case: 4, similar, total };
  }
  return workEdits ? { case: 3, work: workEdits } : { case: 2 };
}

// 要問的那一題：選項是結果、不是技術名詞；第一個是建議（預設）
export function repointQuestion(c, { work = 0, similar = 0, total = 0 } = {}) {
  if (c === 3) return {
    text: `新檔跟備份不一樣，你在工作副本也有 ${work} 筆修改。要以哪一份為主？`,
    options: [
      { id: 'new', label: `以新檔為主，重新套用我的 ${work} 筆修改（建議）`, hint: '綁到新檔，先看預演報告再重新載入；套不上的修改列在待安置' },
      { id: 'backup', label: '以備份為主，新檔不綁', hint: '維持目前的狀態；新檔記在候選，之後可以再選' },
      { id: 'both', label: '兩份都留：新檔另開成一個專案', hint: '新檔有自己的工作目錄與工作副本；這一份不動' },
    ],
  };
  if (c === 4) return {
    text: `這份看起來是另一份簡報（相似的頁 ${similar}/${total}）。要當成新專案開，還是仍然綁到這裡？`,
    options: [
      { id: 'both', label: '當成新專案開（建議）', hint: '新檔有自己的工作目錄；這一份不動' },
      { id: 'new', label: '仍然綁到這裡', hint: '綁到新檔，先看預演報告再重新載入' },
    ],
  };
  return null;
}
