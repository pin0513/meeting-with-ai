// 定位點：由頁碼（或節）與文字找到元素，產生符合 specs/schemas/anchor.schema.json 的定位點；精確解析與評分解析。
//
// 範圍（M2）：
//   - scope：slide（投影片）或 section（長文件的節，以標題路徑記錄）。
//   - shadow DOM：只認 declarative shadow root（見 html.mjs）。host_chain 由外到內記錄每一層 shadow host。
//   - css_path：相對於最內層 shadow root；不在 shadow DOM 內時，相對於 scope 的根元素
//     （投影片是該頁元素；長文件是 sections.root，例如 main。節本身不是元素，所以不能當根）。
//   - 評分解析（anchors.yaml 的權重與門檻）：hot reload 重新綁定用。
import { sha256 } from './hash.mjs';
import { attr, classes, composedText, elementChildren, normalizeText } from './html.mjs';
import { sectionAt, sectionsRootOf, slidesOf } from './deck.mjs';
import { textSimilarity } from './treematch.mjs';

const ROLE_BY_TAG = { td: 'table_cell', th: 'table_header', li: 'list_item', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', figure: 'figure' };

function cssPath(el, rootEl) {
  const parts = [];
  for (let n = el; n && n !== rootEl && n.type === 'element' && !n.shadow; n = n.parent) {
    const sibs = n.parent ? elementChildren(n.parent) : [n];
    parts.unshift(`${n.tag}:nth-child(${sibs.indexOf(n) + 1})`);
  }
  return parts.join(' > ');
}

export function resolveCssPath(scopeEl, path) {
  let cur = scopeEl;
  for (const seg of path.split(' > ')) {
    const m = /^([a-z][\w-]*):nth-child\((\d+)\)$/.exec(seg.trim());
    if (!m) return null;
    const next = elementChildren(cur)[Number(m[2]) - 1];
    if (!next || next.tag !== m[1]) return null;
    cur = next;
  }
  return cur;
}

function stableOf(el, stableAttrs) {
  const data = {};
  for (const a of el.attrs) {
    if (a.name.startsWith('data-') && stableAttrs.includes('data-*')) data[a.name] = a.value;
  }
  return { id: stableAttrs.includes('id') ? attr(el, 'id') : null, data };
}

export function fingerprint(tag, text, stable) {
  return sha256(`${tag}\n${normalizeText(text)}\n${JSON.stringify(stable)}`).slice(0, 16);
}

// composed tree 的子元素：有 shadow root 的元素，畫面上顯示的是 shadow root 的內容
function childrenComposed(el, hosts) {
  if (el.shadowRoot) return elementChildren(el.shadowRoot).map((c) => ({ el: c, hosts: [...hosts, el] }));
  return elementChildren(el).map((c) => ({ el: c, hosts }));
}

// 在 rootEl 底下找「文字包含 text 的最內層元素」（含 shadow root）。range 限定原始字串位置（長文件的節）。
export function findAllByText(rootEl, text, { range = null } = {}) {
  const want = normalizeText(text);
  const hits = [];
  const visit = (el, hosts) => {
    for (const c of childrenComposed(el, hosts)) {
      if (range && (c.el.end <= range.start || c.el.start >= range.end)) continue;
      if (!normalizeText(composedText(c.el)).includes(want)) continue;
      const before = hits.length;
      visit(c.el, c.hosts);
      if (hits.length === before) hits.push(c);
    }
  };
  visit(rootEl, []);
  return hits;
}

// 相容 M1 的介面：在一頁裡找第 nth 個
export function findByText(slideEl, text, nth = 0) {
  return findAllByText(slideEl, text)[nth]?.el ?? null;
}

const rangeOf = (slide) => (slide.kind === 'section' ? { start: slide.start, end: slide.end } : null);

// 找出所有命中：有指定頁就只找那一頁，否則找整份（依頁序）
export function locateByText({ slides, slide, text }) {
  const pool = slide ? [slide] : slides;
  if (pool.length && pool[0].kind === 'section') {
    const root = pool[0].el;
    const range = slide ? rangeOf(slide) : null;
    return findAllByText(root, text, { range }).map((h) => ({ ...h, slide: slide ?? sectionAt(slides, h.hosts[0] ?? h.el) }));
  }
  const out = [];
  for (const s of pool) for (const h of findAllByText(s.el, text)) out.push({ ...h, slide: s });
  return out;
}

function tableRole(el) {
  const role = { kind: ROLE_BY_TAG[el.tag], row_header: null, col_header: null };
  if (el.tag !== 'td' && el.tag !== 'th') return role;
  const tr = el.parent;
  if (!tr || tr.tag !== 'tr') return role;
  const cells = elementChildren(tr).filter((c) => c.tag === 'td' || c.tag === 'th');
  const col = cells.indexOf(el);
  // 整列都是 th 的是表頭列（沒有 thead 的表格常見），它的第一格不是列標題（M3B：插欄後會誤判成換列）
  const headerRow = cells.every((c) => c.tag === 'th');
  if (!headerRow && cells[0] && cells[0] !== el && cells[0].tag === 'th') role.row_header = normalizeText(composedText(cells[0])) || null;
  let table = tr.parent;
  while (table && table.tag !== 'table') table = table.parent;
  if (table) {
    const thead = elementChildren(table).find((c) => c.tag === 'thead');
    const headRow = thead ? elementChildren(thead).find((c) => c.tag === 'tr') : null;
    if (headRow && headRow !== tr) {
      const hc = elementChildren(headRow).filter((c) => c.tag === 'td' || c.tag === 'th')[col];
      if (hc) role.col_header = normalizeText(composedText(hc)) || null;
    }
  }
  return role;
}

function scopeOf(slide) {
  if (slide.kind === 'section') return { kind: 'section', section_path: [...slide.section_path] };
  return { kind: 'slide', slide: { index: slide.index, key: slide.key, title: slide.title, dom_id: slide.dom_id } };
}

// 由已找到的元素產生定位點
export function anchorFromElement({ deckRev, slide, el, hosts, stableAttrs, context, id }) {
  const scopeRoot = slide.el;
  const innerRoot = hosts.length ? hosts[hosts.length - 1].shadowRoot : scopeRoot;
  const exact = normalizeText(composedText(el));
  const scopeText = normalizeText(composedText(scopeRoot));
  const at = scopeText.indexOf(exact);
  const prefix = at >= 0 ? scopeText.slice(Math.max(0, at - context.prefix_chars), at) : '';
  const suffix = at >= 0 ? scopeText.slice(at + exact.length, at + exact.length + context.suffix_chars) : '';
  const ancestors = [];
  for (let p = el.parent; p && p !== innerRoot && p.type === 'element' && !p.shadow; p = p.parent) ancestors.unshift(p.tag);
  const hostChain = hosts.map((h, i) => ({
    css: cssPath(h, i === 0 ? scopeRoot : hosts[i - 1].shadowRoot),
    nth: 0,
    mode: h.shadowRoot.shadow,
  }));
  const stable = stableOf(el, stableAttrs);
  const anchor = {
    v: 1,
    ...(id && { id }),
    deck_rev: deckRev,
    scope: scopeOf(slide),
    host_chain: hostChain,
    frame_chain: [],
    target: {
      tag: el.tag,
      stable,
      css_path: cssPath(el, innerRoot),
      struct: { ancestor_tags: ancestors, child_index: elementChildren(el.parent).indexOf(el), classes: classes(el) },
      text: { exact, prefix, suffix },
      fingerprint: fingerprint(el.tag, exact, stable),
    },
  };
  if (ROLE_BY_TAG[el.tag]) anchor.target.role = tableRole(el);
  return anchor;
}

// opts：{ deckRev, slide?, slides?, text, nth, stableAttrs, context }。slide 省略時找整份。
export function buildAnchor({ deckRev, slide, slides, text, nth = 0, stableAttrs, context }) {
  const hit = locateByText({ slides: slides ?? (slide ? [slide] : []), slide, text })[nth];
  if (!hit || !hit.slide) return null;
  return anchorFromElement({ deckRev, slide: hit.slide, el: hit.el, hosts: hit.hosts, stableAttrs, context });
}

// 定位點的根：scope 的根元素，再沿 host_chain 走進 shadow root
function anchorRoot(doc, profile, slides, anchor) {
  let root = null;
  if (anchor.scope.kind === 'section') root = sectionsRootOf(doc, profile);
  else if (anchor.scope.kind === 'slide') root = slides.find((s) => s.index === anchor.scope.slide.index)?.el ?? null;
  else root = doc;
  for (const h of anchor.host_chain || []) {
    if (!root) return null;
    const host = resolveCssPath(root, h.css);
    if (!host?.shadowRoot) return null;
    root = host.shadowRoot;
  }
  return root;
}

// 精確解析：同一條 css_path、指紋相同才算找到；否則回傳 null（交給評分解析）。
export function resolveAnchor(doc, profile, anchor, slides = slidesOf(doc, profile)) {
  const root = anchorRoot(doc, profile, slides, anchor);
  if (!root) return null;
  const el = resolveCssPath(root, anchor.target.css_path);
  if (!el) return null;
  const fp = fingerprint(el.tag, composedText(el), stableOf(el, profile.stable_attrs || []));
  return fp === anchor.target.fingerprint ? el : null;
}

// 依位置找元素，不比對指紋。只在已經用精確解析確認過「同一個定位點在來源快照裡找得到」之後使用：
// 工作副本與來源快照的結構相同（M3 的修訂操作不增刪元素），位置相同就是同一個元素（docs/06 兩棵樹的規則 4 的簡化版）。
export function locateAnchor(doc, profile, anchor, slides = slidesOf(doc, profile)) {
  const root = anchorRoot(doc, profile, slides, anchor);
  if (!root) return null;
  return resolveCssPath(root, anchor.target.css_path);
}

// 相容 M1 的介面
export function resolveAnchorExact(slides, anchor, stableAttrs) {
  const slide = slides.find((s) => s.index === anchor.scope.slide?.index);
  if (!slide) return null;
  const el = resolveCssPath(slide.el, anchor.target.css_path);
  if (!el) return null;
  const fp = fingerprint(el.tag, composedText(el), stableOf(el, stableAttrs));
  return fp === anchor.target.fingerprint ? el : null;
}

// ───────────── 評分解析（hot reload 重新綁定） ─────────────

// 各項訊號是 0 到 1 的漸進值，與技術驗證 4（spikes/tv4-anchor-thresholds/lib/anchor.mjs 的 vector）相同；
// anchors.yaml 的門檻（0.85、0.50）是用這組訊號量出來的。M3 原本全部用「相等得 1、不等得 0」，
// 表格前面插一欄、元素前面插一個區塊時，文字沒變的元素也會掉到門檻以下（M3B 真簡報試用發現）。
//   文字：相同得 1，否則字元二元組 Dice 係數，最多 0.95；前文、後文：Dice 係數
//   css_path：相同得 1，否則逐段的最長共同子序列（同標籤不同位置算半段）除以較長的段數
//   表格座標：列標題、欄標題相同才得分（技術驗證 4 用相似度）
//   結構：祖先標籤序列相似度、子元素位置依距離遞減（差 5 以上為 0）、class 的 Jaccard，三者平均
function seqSim(p, q, soft) {
  if (!p.length && !q.length) return 1;
  if (!p.length || !q.length) return 0;
  let prev = new Float64Array(q.length + 1);
  let cur = new Float64Array(q.length + 1);
  for (let i = 1; i <= p.length; i++) {
    for (let j = 1; j <= q.length; j++) {
      let w = 0;
      if (p[i - 1] === q[j - 1]) w = 1;
      else if (soft && p[i - 1].split(':')[0] === q[j - 1].split(':')[0]) w = 0.5;
      cur[j] = Math.max(prev[j], cur[j - 1], w > 0 ? prev[j - 1] + w : 0);
    }
    [prev, cur] = [cur, prev];
    cur.fill(0);
  }
  return prev[q.length] / Math.max(p.length, q.length);
}
const pathSteps = (css) => (css ? css.split(' > ') : []);
function jaccard(a, b) {
  if (!a.length && !b.length) return 1;
  const B = new Set(b);
  const hit = new Set(a.filter((x) => B.has(x))).size;
  return hit / new Set([...a, ...b]).size;
}

// 一個候選的各項分數（0 到 1）。table_coords 只有原定位點帶表格座標時才計入。
export function scoreCandidate(anchor, cand) {
  const t = anchor.target;
  const c = cand.target;
  const sameHosts = JSON.stringify(cand.host_chain.map((h) => h.css)) === JSON.stringify(anchor.host_chain.map((h) => h.css));
  const dIndex = Math.abs(c.struct.child_index - t.struct.child_index);
  const parts = {
    text: {
      exact: c.text.exact === t.text.exact ? 1 : Math.min(0.95, textSimilarity(c.text.exact, t.text.exact)),
      prefix: textSimilarity(c.text.prefix, t.text.prefix),
      suffix: textSimilarity(c.text.suffix, t.text.suffix),
    },
    css_path: sameHosts && c.css_path === t.css_path ? 1 : (sameHosts ? 1 : 0.5) * seqSim(pathSteps(t.css_path), pathSteps(c.css_path), true),
    struct: (seqSim(t.struct.ancestor_tags, c.struct.ancestor_tags, false) + (dIndex === 0 ? 1 : Math.max(0, 1 - dIndex / 5)) + jaccard(t.struct.classes, c.struct.classes)) / 3,
  };
  const coords = t.role && (t.role.row_header || t.role.col_header);
  if (coords) {
    // 表格座標維持「標題相同才得分」（標題是格子的身分，插欄、插列不會改變它）
    const want = [t.role.row_header, t.role.col_header].filter(Boolean).length;
    const got = (t.role.row_header && c.role?.row_header === t.role.row_header ? 1 : 0) + (t.role.col_header && c.role?.col_header === t.role.col_header ? 1 : 0);
    parts.table_coords = got / want;
  }
  return parts;
}

// 表格座標否決（M3B 附加，比 docs/05 嚴）：舊格子與候選都有列標題（或欄標題）而且不同，就不自動綁定，交給人。
// 原因：前後文改成漸進值之後，「逾期」列的格子綁到「新進」列同字格子的分數是 0.8272（接近 0.85），
// 只剩列標題能分辨；格子換了列就是換了意思，寧可交給人。
// 權重 table_coords 設成 0（不看表格座標）時，這條否決也關掉。
export function coordsConflict(anchor, cand, cfg) {
  if (!(cfg?.weights?.table_coords > 0)) return false;
  const t = anchor.target.role;
  const c = cand.target.role;
  if (!t || !c) return false;
  return Boolean((t.row_header && c.row_header && t.row_header !== c.row_header) || (t.col_header && c.col_header && t.col_header !== c.col_header));
}

export function totalScore(parts, { weights, text_blend: blend }) {
  const text = blend.exact * parts.text.exact + blend.prefix * parts.text.prefix + blend.suffix * parts.text.suffix;
  let sum = weights.text * text + weights.css_path * parts.css_path + weights.struct * parts.struct;
  let w = weights.text + weights.css_path + weights.struct;
  if (parts.table_coords !== undefined) { sum += weights.table_coords * parts.table_coords; w += weights.table_coords; }
  return sum / w;
}

// 在新版文件裡重新綁定。回傳 { status: 'rebound'|'ambiguous'|'orphaned', score, margin, anchor?, method }。
// cfg 是 anchors.yaml（thresholds、weights、text_blend、text_context、when_tree_unmatched）。
//
// treeTarget（M3）：樹比對替舊元素找到的新元素；undefined 表示沒有做樹比對（沒有舊來源可比），只用評分。
//   - 樹比對有對到，而且它就是評分的第一名、分數 ≥ tree_match_min_score → 自動綁定（method: tree）。
//   - 樹比對有對到，但評分的第一名是別的元素或分數不夠 → ambiguous，交給人。
//   - 樹比對沒對到（treeTarget 為 null）→ when_tree_unmatched 是 handoff 時直接 orphaned；是 score 時再單獨用評分試一次。
export function rebindAnchor({ doc, profile, anchor, deckRev, cfg, treeTarget }) {
  const slides = slidesOf(doc, profile);
  const stableAttrs = profile.stable_attrs || [];
  const pool = slides.length && slides[0].kind === 'section' ? [slides[0]] : slides;
  const cands = [];
  for (const s of pool) {
    const visit = (el, hosts) => {
      for (const c of childrenComposed(el, hosts)) {
        if (c.el.tag === anchor.target.tag) {
          const slide = s.kind === 'section' ? sectionAt(slides, c.hosts[0] ?? c.el) : s;
          if (slide) cands.push({ slide, el: c.el, hosts: c.hosts });
        }
        visit(c.el, c.hosts);
      }
    };
    visit(s.el, []);
  }
  const built = cands.map((c) => ({ c, a: anchorFromElement({ deckRev, slide: c.slide, el: c.el, hosts: c.hosts, stableAttrs, context: cfg.text_context, id: anchor.id }) }));
  // docs/05：穩定屬性唯一命中直接得 1.0。M3B 只用 id，而且排除辨識規則列為依位置編號的 id（例 s1、s2）。
  const wantId = anchor.target.stable?.id;
  const positional = (profile.positional_id_patterns || []).some((re) => new RegExp(re).test(wantId || ''));
  const idHits = wantId && !positional ? built.filter((x) => x.a.target.stable?.id === wantId) : [];
  const scored = built.map(({ c, a }) => ({ a, el: c.el, score: idHits.length === 1 && idHits[0].a === a ? 1 : totalScore(scoreCandidate(anchor, a), cfg) }))
    .sort((x, y) => y.score - x.score);
  const best = scored[0];
  if (!best) return { status: 'orphaned', score: 0, margin: 0, method: 'none' };
  const margin = best.score - (scored[1]?.score ?? 0);
  const round = (x) => Math.round(x * 1e4) / 1e4;
  const th = cfg.thresholds;
  // 待安置匣列出前三名候選（anchor.schema.json 的 candidate）
  const candidatesOf = (list) => list.slice(0, 3).map((x) => ({ score: round(x.score), css_path: x.a.target.css_path, text: x.a.target.text.exact.slice(0, 80) }));
  if (treeTarget) {
    const picked = scored.find((x) => x.el === treeTarget);
    if (picked && picked.score >= best.score && picked.score >= th.tree_match_min_score && !coordsConflict(anchor, picked.a, cfg)) {
      const second = scored.find((x) => x !== picked)?.score ?? 0;
      return { status: 'rebound', score: round(picked.score), margin: round(Math.max(0, picked.score - second)), anchor: picked.a, method: 'tree' };
    }
    const list = picked && picked !== best ? [picked, ...scored.filter((x) => x !== picked)] : scored;
    return { status: 'ambiguous', score: round(best.score), margin: round(margin), candidates: candidatesOf(list), method: 'tree_disagree' };
  }
  if (treeTarget === null && (cfg.when_tree_unmatched ?? 'handoff') === 'handoff') {
    return { status: 'orphaned', score: round(best.score), margin: round(margin), method: 'tree_unmatched' };
  }
  if (best.score >= th.auto_bind_min_score && margin >= th.auto_bind_min_margin && !coordsConflict(anchor, best.a, cfg)) return { status: 'rebound', score: round(best.score), margin: round(margin), anchor: best.a, method: 'score' };
  if (best.score >= th.ambiguous_min_score) return { status: 'ambiguous', score: round(best.score), margin: round(margin), candidates: candidatesOf(scored), method: 'score' };
  return { status: 'orphaned', score: round(best.score), margin: round(margin), method: 'score' };
}
