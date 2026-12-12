// 簡報助手的單頁分析（main 行程呼叫；量測腳本在縮圖用的離屏視窗裡執行，量的是排版後的實際結果）。
//   思維導圖：依頁面的 DOM 結構整理成樹（標題 → 區塊 → 項目），不經過 AI。
//   樣式與技術資訊：字體與字級、字數、留白度（截圖像素）、文字面積比例（DOM 外框）、與前後頁的樣式一致性、結構可控性、原始碼。
// 每個數字都附算法說明（methods），畫面照實顯示，不給沒有算法的分數。

// 在頁面裡執行（離屏視窗的 main world）。回傳這一頁的量測；不改 DOM。
export const measureScript = (selector, index) => `(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
  const slide = els[${index} - 1];
  if (!slide) return null;
  const S = slide.getBoundingClientRect();
  const skip = (el) => el.matches('aside, .notes, [data-notes], script, style, template, mwai-overlay');
  const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
  const leaves = [];
  let maxDepth = 0, count = 0, inlineStyles = 0, absolute = 0, imgs = 0, svgs = 0;
  const walk = (el, depth) => {
    for (const c of el.children) {
      if (skip(c)) continue;
      count++; maxDepth = Math.max(maxDepth, depth);
      if (c.hasAttribute('style')) inlineStyles++;
      const cs = getComputedStyle(c);
      if (cs.position === 'absolute' || cs.position === 'fixed') absolute++;
      if (c.tagName === 'IMG') imgs++;
      if (c.tagName.toLowerCase() === 'svg') { svgs++; continue; }
      const own = [...c.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
      const r = c.getBoundingClientRect();
      if (norm(own) && r.width > 0 && r.height > 0) leaves.push({ tag: c.tagName.toLowerCase(), text: norm(own), font: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), size: Math.round(parseFloat(cs.fontSize) * 10) / 10, weight: cs.fontWeight, color: cs.color, x: r.left - S.left, y: r.top - S.top, w: r.width, h: r.height });
      walk(c, depth + 1);
    }
  };
  walk(slide, 1);
  const k = S.width / slide.offsetWidth || 1; // 投影片被 transform 縮放的倍率；字級換回 CSS 像素
  // 標題：h1／h2；設計工具匯出的簡報用 role="heading"（aria-level 1、2 優先）
  const title = slide.querySelector('h1, h2') || slide.querySelector('[role="heading"][aria-level="1"], [role="heading"][aria-level="2"]') || slide.querySelector('[role="heading"]');
  const tr = title && title.getBoundingClientRect();
  // 思維導圖：收掉只有一個子元素的包裝層；區塊的標題（第一個標題或粗體子元素）當節點文字、不再列成子節點；
  // 不列：只有符號的元素（箭頭）、頁碼（11 / 68）、絕對定位的頁尾與標籤；最多 3 層、每層 8 個
  const meaningful = (t) => t.length >= 2 && /[\\p{L}\\p{N}]/u.test(t) && !/^\\d+\\s*\\/\\s*\\d+$/.test(t);
  const headOf = (el) => el.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > b, :scope > strong, :scope > .tag');
  // 絕對定位的小元素（頁尾、標籤）不列；鋪滿大半頁的絕對定位外框（設計工具匯出的簡報整頁包一層）照常往下找
  const smallFloat = (c) => { if (!['absolute', 'fixed'].includes(getComputedStyle(c).position)) return false; const r = c.getBoundingClientRect(); return r.width * r.height < 0.4 * S.width * S.height; };
  const kids = (el) => [...el.children].filter((c) => !skip(c) && c !== title && !(title && c.contains(title) && norm(c.textContent) === norm(title.textContent)) && meaningful(norm(c.textContent)) && !smallFloat(c));
  const tree = (el, depth) => {
    let cur = el;
    while (kids(cur).length === 1 && kids(kids(cur)[0]).length) cur = kids(cur)[0];
    const head = headOf(cur) || (kids(cur).length > 1 && !kids(kids(cur)[0]).length ? kids(cur)[0] : null); // 沒有標題元素：第一個子項當區塊名
    const ch = depth >= 3 ? [] : kids(cur).filter((c) => c !== head);
    return { text: norm((head || cur).textContent).slice(0, 40), children: ch.length ? ch.slice(0, 8).map((c) => tree(c, depth + 1)) : [] };
  };
  // 根的子節點：先收掉只包一層的外框（設計工具匯出的簡報：頁 → 外框 → 內容）
  let top = slide;
  while (kids(top).length === 1 && kids(kids(top)[0]).length) top = kids(top)[0];
  const mind = { text: norm(title ? title.textContent : '').slice(0, 50) || '第 ${index} 頁', children: kids(top).slice(0, 8).map((c) => tree(c, 1)) };
  return {
    rect: { w: S.width, h: S.height }, scale: k,
    chars: norm([...leaves].map((l) => l.text).join('')).replace(/ /g, '').length,
    leaves: leaves.map((l) => ({ ...l, size: Math.round((l.size) * 10) / 10 })),
    text_area: leaves.reduce((a, l) => a + l.w * l.h, 0) / (S.width * S.height),
    title: tr ? { text: norm(title.textContent).slice(0, 60), size: parseFloat(getComputedStyle(title).fontSize), x: (tr.left - S.left) / S.width, y: (tr.top - S.top) / S.height } : null,
    padding: (() => { const cs = getComputedStyle(slide); return [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => parseFloat(v)); })(),
    structure: { elements: count, max_depth: maxDepth, inline_styles: inlineStyles, absolute, images: imgs, svgs },
    mind,
  };
})()`;

// 留白度：截圖裡與背景色（出現最多的顏色，容差 12）相同的像素比例。bitmap 是 BGRA。
export function whitespaceRatio(bitmap, { tolerance = 12, step = 2 } = {}) {
  const counts = new Map();
  const px = [];
  for (let i = 0; i + 3 < bitmap.length; i += 4 * step) {
    const c = [bitmap[i + 2], bitmap[i + 1], bitmap[i]];
    px.push(c);
    const key = c.map((v) => v >> 3).join(',');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!px.length) return null;
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map((v) => (Number(v) << 3) + 4);
  const same = px.filter((c) => Math.abs(c[0] - top[0]) <= tolerance && Math.abs(c[1] - top[1]) <= tolerance && Math.abs(c[2] - top[2]) <= tolerance).length;
  return same / px.length;
}

const jaccard = (a, b) => { const A = new Set(a); const B = new Set(b); const u = new Set([...A, ...B]); if (!u.size) return 1; let n = 0; for (const x of A) if (B.has(x)) n++; return n / u.size; };

// 樣式一致性（與另一頁比）：四項各 0～1，平均成分數。
//   標題字級：差距 / 較大者；標題位置：左上角座標差（佔投影片比例）；字體：集合的 Jaccard；字級集合：Jaccard（四捨五入到整數）。
export function consistency(a, b) {
  if (!a || !b) return null;
  const parts = {
    title_size: a.title && b.title ? 1 - Math.abs(a.title.size - b.title.size) / Math.max(a.title.size, b.title.size) : (a.title || b.title ? 0 : 1),
    title_position: a.title && b.title ? Math.max(0, 1 - (Math.abs(a.title.x - b.title.x) + Math.abs(a.title.y - b.title.y)) * 5) : (a.title || b.title ? 0 : 1),
    fonts: jaccard(a.leaves.map((l) => l.font), b.leaves.map((l) => l.font)),
    sizes: jaccard(a.leaves.map((l) => Math.round(l.size / a.scale)), b.leaves.map((l) => Math.round(l.size / b.scale))),
  };
  const score = Object.values(parts).reduce((x, y) => x + y, 0) / 4;
  return { score: Math.round(score * 100), parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 100)])) };
}

// 結構可控性：100 分起扣；扣分項照實列出（每個行內樣式 −2、每個絕對定位 −3、層數超過 8 每層 −2、元素超過 120 每 10 個 −1）
export function controllability(st) {
  const minus = { inline_styles: st.inline_styles * 2, absolute: st.absolute * 3, depth: Math.max(0, st.max_depth - 8) * 2, elements: Math.max(0, Math.floor((st.elements - 120) / 10)) };
  return { score: Math.max(0, 100 - Object.values(minus).reduce((a, b) => a + b, 0)), minus };
}

// 字體與字級摘要：每個字體、每個字級（CSS 像素，四捨五入）的字數
export function fontSummary(m) {
  const fonts = {};
  const sizes = {};
  for (const l of m.leaves) {
    const n = l.text.replace(/ /g, '').length;
    fonts[l.font] = (fonts[l.font] || 0) + n;
    const px = Math.round(l.size);
    sizes[px] = (sizes[px] || 0) + n;
  }
  return { fonts, sizes, smallest: Object.keys(sizes).map(Number).sort((a, b) => a - b)[0] ?? null };
}

// 原始碼：base64 圖片換成長度說明，避免一頁幾 MB
export const shortenSource = (html) => String(html).replace(/(data:[a-z/+.-]+;base64,)([A-Za-z0-9+/=]{200,})/g, (_m, p, b) => `${p}…（圖片資料 ${Math.round((b.length * 3) / 4 / 1024)} KB 已省略）`);

export const METHODS = {
  chars: '字數：頁面上看得到的文字（不含講者備註），去掉空白後的字元數。',
  whitespace: '留白度：縮圖裡與背景色相同的像素比例（背景色＝出現最多的顏色，RGB 容差 12）。',
  text_area: '文字面積比：所有文字元素外框面積的總和 ÷ 投影片面積（重疊會重複計算，可能超過 100%）。網頁結構看到的文字量，對照留白度看視覺上的滿度。',
  consistency: '樣式一致性：與前一頁、後一頁比較標題字級、標題位置、字體、字級集合，四項平均。',
  controllability: '結構可控性：100 分起扣，行內樣式、絕對定位、過深的巢狀、過多元素都讓改版較難控制。',
};
