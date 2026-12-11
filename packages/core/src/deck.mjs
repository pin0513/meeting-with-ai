// 投影片辨識與切頁。所有 selector 都來自 deck profile 定義檔，這裡沒有寫死任何格式。
import { sha256 } from './hash.mjs';
import { attr, normalizeText, textContent } from './html.mjs';
import { querySelector, querySelectorAll } from './selector.mjs';

function conditionHolds(doc, c) {
  const n = querySelectorAll(doc, c.selector).length;
  const min = c.min ?? 1;
  return n >= min && (c.max === undefined || n <= c.max);
}

export function profileMatches(doc, profile) {
  const d = profile.detect || {};
  if (d.all && !d.all.every((c) => conditionHolds(doc, c))) return false;
  if (d.any && !d.any.some((c) => conditionHolds(doc, c))) return false;
  if (d.none && d.none.some((c) => conditionHolds(doc, c))) return false;
  return true;
}

// 依 priority 由大到小，取第一個成立的規則；同分時依 id 排序，讓結果可重現。
export function detectProfile(doc, profiles) {
  const sorted = [...profiles].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id));
  return sorted.find((p) => profileMatches(doc, p)) ?? null;
}

// 長文件切節（profile.sections）：sections.root 底下依 heading_selectors 分節。
// 每一節從自己的標題開始，到下一個標題之前為止（以原始字串位置判斷）。標題路徑依標題層級（h1 > h2 > …）。
export function sectionsRootOf(doc, profile) {
  return profile.sections ? querySelector(doc, profile.sections.root) ?? doc : null;
}

function sectionsOf(doc, profile) {
  const root = sectionsRootOf(doc, profile);
  const heads = querySelectorAll(root, profile.sections.heading_selectors.join(', '));
  if (!heads.length) return null;
  const stack = []; // [{ level, title }]
  return heads.map((h, i) => {
    const level = /^h([1-6])$/.exec(h.tag) ? Number(h.tag[1]) : 7;
    const title = normalizeText(textContent(h)) || `#${i + 1}`;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, title });
    const sectionPath = stack.map((x) => x.title);
    return {
      index: i + 1,
      key: sha256(sectionPath.join('\n')).slice(0, 8),
      title,
      dom_id: attr(h, 'id'),
      el: root,
      kind: 'section',
      section_path: sectionPath,
      heading: h,
      start: h.start,
      end: heads[i + 1] ? heads[i + 1].start : root.end,
    };
  });
}

// 元素落在哪一節：標題位置在元素之前的最後一節
export function sectionAt(slides, el) {
  let hit = null;
  for (const s of slides) if (s.kind === 'section' && s.start <= el.start) hit = s;
  return hit;
}

// 切頁。slide_selector 為 null 或沒有命中時，整份文件當成一頁；有 sections 時依標題分節。
export function slidesOf(doc, profile) {
  if (profile.sections) {
    const secs = sectionsOf(doc, profile);
    if (secs) return secs;
  }
  const els = profile.slide_selector ? querySelectorAll(doc, profile.slide_selector) : [];
  const roots = els.length ? els : [doc];
  return roots.map((el, i) => {
    let title = null;
    for (const s of profile.title_selectors || []) {
      const t = querySelector(el, s);
      if (t) { title = normalizeText(textContent(t)) || null; break; }
    }
    const domId = el.type === 'element' ? attr(el, 'id') : null;
    return {
      index: i + 1,
      // 穩定鍵：標題的雜湊；沒有標題時用頁碼。HTML 重新產生後，標題不變的頁仍對得上。
      key: sha256(title ?? `#${i + 1}`).slice(0, 8),
      title,
      dom_id: domId,
      el,
    };
  });
}
