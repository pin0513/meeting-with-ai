// 引擎這一側：把投影片的 HTML 解析成每頁的文字，提供大綱、讀單頁、搜尋，以及引用的核對。
// 解析沿用技術驗證 3 的樹模型與技術驗證 4 的切頁。

import { buildModel } from '../../tv3-draft-diff/lib/tree.mjs';
import { findSlides } from '../../tv4-anchor-thresholds/lib/anchor.mjs';

const LINE_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'p', 'li', 'tr', 'figcaption', 'blockquote']);
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const text = (n) => (n.kind === 'text' ? n.value : n.children ? n.children.map(text).join('') : '');

function linesOf(el) {
  const out = [];
  const visit = (n) => {
    if (n.kind !== 'el') return;
    if (n.tag === 'tr') { out.push(n.children.filter((c) => c.kind === 'el').map((c) => squash(text(c))).join(' | ')); return; }
    if (LINE_TAGS.has(n.tag) && !n.children.some((c) => c.kind === 'el' && (LINE_TAGS.has(c.tag) || ['ul', 'ol', 'table', 'div'].includes(c.tag)))) { const t = squash(text(n)); if (t) out.push(t); return; }
    for (const c of n.children) visit(c);
  };
  visit(el);
  return out;
}

/** 比對用的正規化：去掉空白與表格的分隔線，全形半形的常見差異不處理。 */
export const normalize = (s) => String(s).replace(/[\s|｜]+/g, '');
/** 比較寬的正規化：全形半形視為相同，標點與空白全部去掉，只留文字與數字。 */
export const normalizeLoose = (s) => String(s).normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
const grams = (s) => { const g = new Set(); for (let i = 0; i < s.length - 1; i += 1) g.add(s.slice(i, i + 2)); return g; };

export function loadDeck(html) {
  const { slides } = findSlides(buildModel(html));
  const pages = slides.map((s, i) => {
    const lines = linesOf(s.el);
    return { page: i + 1, title: s.title, lines, text: lines.join('\n'), norm: normalize(lines.join('')), loose: normalizeLoose(lines.join('')), lineGrams: lines.map((l) => grams(normalize(l))) };
  });
  return {
    pages,
    outline: () => pages.map((p) => `${p.page}. ${p.title}`).join('\n'),
    slide: (n) => { const p = pages[n - 1]; return p ? `第 ${p.page} 頁\n${p.text}` : `沒有第 ${n} 頁；這份投影片共 ${pages.length} 頁`; },
    fullText: () => pages.map((p) => `【第 ${p.page} 頁】\n${p.text}`).join('\n\n'),
    /** 整份投影片的文字搜尋：以兩個字一組的重疊數計分，回傳最相關的幾頁與命中的那一行。 */
    search: (query, limit = 6) => {
      const qg = grams(normalize(query));
      if (!qg.size) return [];
      const hits = [];
      for (const p of pages) {
        let best = 0;
        let bestLine = '';
        let total = 0;
        const seen = new Set();
        p.lineGrams.forEach((lg, i) => {
          let n = 0;
          for (const g of qg) if (lg.has(g)) { n += 1; seen.add(g); }
          if (n > best) { best = n; bestLine = p.lines[i]; }
        });
        total = seen.size;
        if (total > 0) hits.push({ page: p.page, title: p.title, snippet: bestLine, score: total + best / 100 });
      }
      hits.sort((a, b) => b.score - a.score || a.page - b.page);
      return hits.slice(0, limit).map(({ score, ...h }) => h);
    },
    /** 引用的核對，不計較標點與全形半形。 */
    verifyLoose: (ref) => { const p = pages[ref.page - 1]; const qn = normalizeLoose(ref.quote || ''); return Boolean(p && qn.length >= 4 && p.loose.includes(qn)); },
    /** 引用的核對：原文片段（至少 4 個字）在所指的那一頁裡找得到。標點與全形半形要完全相同。 */
    verify: (ref) => { const p = pages[ref.page - 1]; const qn = normalize(ref.quote || ''); return Boolean(p && qn.length >= 4 && p.norm.includes(qn)); },
  };
}
