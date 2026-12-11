// 定位點：依 docs/05-anchor-format.md 建立與解析。這份實作只給量測用，不是 app 程式碼。
// 文件沒有寫清楚的地方，這裡做成可切換的選項（見 CONFIG 的說明），讓量測能比較各種解讀。

import { createHash } from 'node:crypto';

const md5 = (s) => createHash('md5').update(s).digest('base64url');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const NO_TEXT = new Set(['script', 'style']);
const HEADINGS = new Set(['h1', 'h2', 'h3']);
const TEXT_CAP = 200;
const CTX_CHARS = 32;
const NA = NaN;

// ───────────────────────── 文字相似度 ─────────────────────────

function grams(s) {
  const out = new Set();
  if (s.length < 2) { if (s) out.add(s); return out; }
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

function dice(a, A, b, B) {
  if (a === b) return 1;
  if (!A.size || !B.size) return 0;
  const [S, L] = A.size <= B.size ? [A, B] : [B, A];
  let hit = 0;
  for (const g of S) if (L.has(g)) hit += 1;
  return (2 * hit) / (A.size + B.size);
}

const T = (s) => ({ s, g: grams(s) });
const simT = (x, y) => dice(x.s, x.g, y.s, y.g);

// ───────────────────────── 切頁 ─────────────────────────

const classes = (n) => (n.attrs.get('class') || '').split(/\s+/).filter(Boolean);

function rawText(n) {
  if (n.kind === 'text') return n.value;
  if (!n.children || NO_TEXT.has(n.tag)) return '';
  return n.children.map(rawText).join(' ');
}

/** 找出每一頁。規則：帶 class「slide」且不在另一個 slide 裡的元素；找不到兩個以上時，改找並列的 section。 */
export function findSlides(root) {
  let found = [];
  const walk = (n, inside) => {
    if (n.kind === 'el' && !inside && classes(n).includes('slide')) { found.push(n); inside = true; }
    if (n.children) for (const c of n.children) walk(c, inside);
  };
  walk(root, false);
  let how = 'class';
  if (found.length < 2) {
    found = [];
    how = 'section';
    const walk2 = (n) => {
      if (n.kind === 'el' && n.tag === 'section' && n.parent && n.parent.children.filter((c) => c.kind === 'el' && c.tag === 'section').length >= 2) { found.push(n); return; }
      if (n.children) for (const c of n.children) walk2(c);
    };
    walk2(root);
    if (found.length < 2) return { how: 'none', slides: [] };
  }
  const slides = found.map((el, i) => {
    let title = '';
    const find = (n) => {
      if (title) return;
      if (n.kind === 'el' && HEADINGS.has(n.tag)) { title = norm(rawText(n)); if (title) return; }
      if (n.children) for (const c of n.children) find(c);
    };
    find(el);
    return { el, index: i + 1, title, key: md5(title.toLowerCase()), domId: el.attrs.get('id') || null, T: T(title.slice(0, TEXT_CAP)) };
  });
  return { how, slides };
}

/** 依位置編號的頁 id（例如 s1、s2、s3）：八成以上的頁有同一個前綴加連續數字。 */
export function positionalSlideIds(slides) {
  if (slides.length < 3) return null;
  const m = slides.map((s) => (s.domId ? s.domId.match(/^(.*?)(\d+)$/) : null));
  const ok = m.filter(Boolean);
  if (ok.length < Math.max(3, Math.ceil(slides.length * 0.8))) return null;
  const prefix = ok[0][1];
  if (!ok.every((x) => x[1] === prefix)) return null;
  for (let i = 1; i < m.length; i += 1) if (m[i] && m[i - 1] && Number(m[i][2]) !== Number(m[i - 1][2]) + 1) return null;
  return { prefix, start: Number(ok[0][2]) - m.indexOf(ok[0]), width: ok[0][2].length, padded: ok.some((x) => x[2].length > 1 && x[2][0] === '0') };
}

// ───────────────────────── 文件索引 ─────────────────────────

export function indexDoc(root) {
  const ctx = { root, body: null, els: [], byTag: new Map(), byId: new Map(), byGt: new Map(), scopeTags: new Map() };
  const { how, slides } = findSlides(root);
  ctx.slideHow = how;
  ctx.slides = slides;
  ctx.posIds = positionalSlideIds(slides);
  const slideOf = new Map(slides.map((s) => [s.el, s]));
  const parts = [];
  let pos = 0;
  const push = (s) => { parts.push(s); pos += s.length; };
  const visit = (n, st) => {
    if (n.kind === 'text') { if (st.inBody && !st.noText) push(n.value); return; }
    if (n.kind !== 'el') { if (n.children) for (const c of n.children) visit(c, st); return; }
    const isBody = n.tag === 'body' && !ctx.body;
    if (isBody) ctx.body = n;
    const inBody = st.inBody || isBody;
    const slide = slideOf.get(n) || st.slide;
    const isScopeRoot = isBody || slideOf.has(n);
    if (inBody) {
      n.t0 = pos;
      n.slide = slide || null;
      n.scopeRoot = isScopeRoot ? n : st.scopeRoot;
      n.path = isScopeRoot ? [] : [...st.path, `${n.tag}:${st.nth}`];
      n.pathKey = n.path.join('>');
      n.anc = isScopeRoot ? [] : st.anc;
      n.ci = st.ci;
      ctx.els.push(n);
      if (!ctx.byTag.has(n.tag)) ctx.byTag.set(n.tag, []);
      ctx.byTag.get(n.tag).push(n);
      const id = n.attrs.get('id');
      if (id) { if (!ctx.byId.has(id)) ctx.byId.set(id, []); ctx.byId.get(id).push(n); }
      if (n.gt) { if (!ctx.byGt.has(n.gt)) ctx.byGt.set(n.gt, []); ctx.byGt.get(n.gt).push(n); }
      if (!isScopeRoot && n.scopeRoot) {
        if (!ctx.scopeTags.has(n.scopeRoot)) ctx.scopeTags.set(n.scopeRoot, new Map());
        const m = ctx.scopeTags.get(n.scopeRoot);
        if (!m.has(n.tag)) m.set(n.tag, []);
        m.get(n.tag).push(n);
      }
    }
    const counts = new Map();
    let ci = 0;
    const base = inBody ? { path: n.path, anc: isScopeRoot ? [] : [...n.anc, n.tag] } : { path: [], anc: [] };
    for (const c of n.children) {
      if (c.kind === 'el') {
        const k = (counts.get(c.tag) || 0) + 1;
        counts.set(c.tag, k);
        visit(c, { inBody, noText: st.noText || NO_TEXT.has(n.tag), slide, scopeRoot: inBody ? n.scopeRoot : null, path: base.path, anc: base.anc, nth: k, ci });
        ci += 1;
      } else visit(c, { inBody, noText: st.noText || NO_TEXT.has(n.tag) });
    }
    if (inBody) { push(' '); n.t1 = pos; }
  };
  visit(root, { inBody: false, noText: false, slide: null, scopeRoot: null, path: [], anc: [], nth: 1, ci: 0 });
  ctx.text = parts.join('');
  return ctx;
}

export function textOf(ctx, el) {
  if (el._tx) return el._tx;
  const full = norm(ctx.text.slice(el.t0, el.t1));
  const cap = full.slice(0, TEXT_CAP);
  el._tx = { full: full.length <= TEXT_CAP ? full : md5(full), s: cap, g: grams(cap), empty: full.length === 0 };
  return el._tx;
}

function contextOf(ctx, el) {
  if (el._cx) return el._cx;
  const root = el.scopeRoot || ctx.body;
  const pre = norm(ctx.text.slice(Math.max(root.t0, el.t0 - CTX_CHARS * 3), el.t0)).slice(-CTX_CHARS);
  const suf = norm(ctx.text.slice(el.t1, Math.min(root.t1, el.t1 + CTX_CHARS * 3))).slice(0, CTX_CHARS);
  el._cx = { pre: T(pre), suf: T(suf) };
  return el._cx;
}

function roleOf(ctx, el) {
  if (el._role !== undefined) return el._role;
  let role = null;
  if (el.tag === 'td' || el.tag === 'th') {
    const tr = el.parent;
    if (tr && tr.tag === 'tr') {
      const cells = tr.children.filter((c) => c.kind === 'el' && (c.tag === 'td' || c.tag === 'th'));
      const col = cells.indexOf(el);
      let table = tr.parent;
      while (table && table.tag !== 'table') table = table.parent;
      let firstRow = null;
      const findRow = (n) => { if (firstRow) return; if (n.kind === 'el' && n.tag === 'tr') { firstRow = n; return; } if (n.children) for (const c of n.children) { if (c.kind === 'el' && c.tag === 'table') continue; findRow(c); } };
      if (table) findRow(table);
      const head = firstRow ? firstRow.children.filter((c) => c.kind === 'el' && (c.tag === 'td' || c.tag === 'th')) : [];
      const rowH = cells[0] && cells[0] !== el ? textOf(ctx, cells[0]).s : null;
      const colH = head[col] && head[col] !== el ? textOf(ctx, head[col]).s : null;
      role = { row: rowH === null ? null : T(rowH), col: colH === null ? null : T(colH) };
    }
  }
  el._role = role;
  return role;
}

const dataSig = (el) => [...el.attrs].filter(([k]) => k.startsWith('data-')).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\u0001');

// ───────────────────────── 建立定位點 ─────────────────────────

export function createAnchor(ctx, el) {
  const sl = el.slide;
  const tx = textOf(ctx, el);
  const cx = contextOf(ctx, el);
  return {
    gt: el.gt,
    tag: el.tag,
    scope: sl ? { kind: 'slide', index: sl.index, key: sl.key, T: sl.T, domId: sl.domId, positional: Boolean(ctx.posIds) } : { kind: 'document' },
    isScopeRoot: el.scopeRoot === el,
    stable: { id: el.attrs.get('id') || null, data: dataSig(el) },
    path: el.path,
    pathKey: el.pathKey,
    anc: el.anc,
    ci: el.ci,
    classes: classes(el),
    text: tx,
    pre: cx.pre,
    suf: cx.suf,
    role: roleOf(ctx, el),
  };
}

// ───────────────────────── 各訊號的分數 ─────────────────────────

function seqSim(p, q, soft) {
  if (!p.length && !q.length) return 1;
  if (!p.length || !q.length) return 0;
  const n = p.length;
  const m = q.length;
  let prev = new Float64Array(m + 1);
  let cur = new Float64Array(m + 1);
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      let w = 0;
      if (p[i - 1] === q[j - 1]) w = 1;
      else if (soft && p[i - 1].split(':')[0] === q[j - 1].split(':')[0]) w = 0.5;
      cur[j] = Math.max(prev[j], cur[j - 1], w > 0 ? prev[j - 1] + w : 0);
    }
    [prev, cur] = [cur, prev];
    cur.fill(0);
  }
  return prev[m] / Math.max(n, m);
}

function jaccard(a, b) {
  if (!a.length && !b.length) return 1;
  const B = new Set(b);
  let hit = 0;
  for (const x of a) if (B.has(x)) hit += 1;
  return hit / (a.length + b.length - hit);
}

// 訊號向量：[文字, 前文, 後文, css_path, 列標題, 欄標題, 祖先標籤, 子元素位置, class, 所在的頁]
function vector(anchor, ctx, c, memo) {
  const tx = textOf(ctx, c);
  const cx = contextOf(ctx, c);
  let tE = NA;
  if (!anchor.text.empty) tE = anchor.text.full === tx.full ? 1 : Math.min(0.95, simT(anchor.text, tx));
  let css = memo.get(c.pathKey);
  if (css === undefined) { css = anchor.pathKey === c.pathKey ? 1 : seqSim(anchor.path, c.path, true); memo.set(c.pathKey, css); }
  let tR = NA;
  let tC = NA;
  if (anchor.role) {
    const r = roleOf(ctx, c);
    tR = anchor.role.row === null ? NA : r && r.row ? simT(anchor.role.row, r.row) : 0;
    tC = anchor.role.col === null ? NA : r && r.col ? simT(anchor.role.col, r.col) : 0;
  }
  const ancKey = `a|${c.anc.join('>')}`;
  let sA = memo.get(ancKey);
  if (sA === undefined) { sA = seqSim(anchor.anc, c.anc, false); memo.set(ancKey, sA); }
  const d = Math.abs(anchor.ci - c.ci);
  let pg = NA;
  if (anchor.scope.kind === 'slide') pg = !c.slide ? 0 : c.slide.key === anchor.scope.key ? 1 : simT(anchor.scope.T, c.slide.T);
  return [tE, simT(anchor.pre, cx.pre), simT(anchor.suf, cx.suf), css, tR, tC, sA, d === 0 ? 1 : Math.max(0, 1 - d / 5), jaccard(anchor.classes, classes(c)), pg];
}

const avg = (xs) => { let s = 0; let n = 0; for (const x of xs) if (!Number.isNaN(x)) { s += x; n += 1; } return n ? s / n : NA; };

/**
 * 設定（一組權重與解讀）：
 *   w         權重 { text, css, table, struct, page }；page 是「候選所在的頁與原本那一頁的標題有多像」，只在不先選定一頁的做法裡使用
 *   mode      訊號不適用時（例如不是表格的格子）怎麼算：
 *             literal 當成 0 分；renorm 把權重分給其餘訊號；agree 當成滿分
 *   blend     文字這一項內部：[原文, 前文, 後文] 的比例
 *   emptyText 元素沒有文字時：na 文字這一項不適用；ctx 改用前後文
 */
export function scoreOf(v, cfg) {
  const [tE, tP, tS, css, tR, tC, sA, sI, sC, pg] = v;
  let text;
  if (Number.isNaN(tE)) text = cfg.emptyText === 'ctx' ? (tP + tS) / 2 : NA;
  else text = cfg.blend[0] * tE + cfg.blend[1] * tP + cfg.blend[2] * tS;
  const g = [text, css, avg([tR, tC]), (sA + sI + sC) / 3, pg];
  const w = [cfg.w.text, cfg.w.css, cfg.w.table, cfg.w.struct, cfg.w.page || 0];
  let sum = 0;
  let wsum = 0;
  for (let i = 0; i < 5; i += 1) {
    if (!w[i]) continue;
    if (Number.isNaN(g[i])) { if (cfg.mode === 'agree') { sum += w[i]; wsum += w[i]; } else if (cfg.mode === 'literal') wsum += w[i]; continue; }
    sum += w[i] * g[i];
    wsum += w[i];
  }
  return wsum > 0 ? sum / wsum : 0;
}

// ───────────────────────── 找範圍 ─────────────────────────

/**
 * policy.posIds：trust 照文件把頁的 id 當成穩定；auto 自動認出依位置編號的 id 並忽略。
 * policy.tie：標題相同的頁有好幾個時，index 取頁碼最接近的（照文件）；union 把這幾頁都當成範圍。
 * 回傳 { el, els, how }：el 是選定的那一頁（union 且有多頁時為 null），els 是所有當成範圍的頁。
 */
export function findScope(anchor, ctx, policy) {
  const r = findScope1(anchor, ctx, policy);
  return { ...r, els: r.els || (r.el ? [r.el] : []) };
}

function findScope1(anchor, ctx, policy) {
  if (anchor.scope.kind === 'document') return { el: ctx.body, how: 'document' };
  const sc = anchor.scope;
  const slides = ctx.slides;
  if (!slides.length) return { el: null, how: 'none' };
  const nearest = (list) => list.reduce((best, s) => (Math.abs(s.index - sc.index) < Math.abs(best.index - sc.index) ? s : best), list[0]);
  if (sc.domId && !(policy.posIds === 'auto' && sc.positional)) {
    const hit = slides.filter((s) => s.domId === sc.domId);
    if (hit.length === 1) return { el: hit[0].el, how: 'id' };
  }
  const same = slides.filter((s) => s.key === sc.key);
  if (same.length > 1 && policy.tie === 'union') return { el: null, els: same.map((s) => s.el), how: 'key+union' };
  if (same.length) return { el: nearest(same).el, how: same.length === 1 ? 'key' : 'key+index' };
  let best = 0;
  let cand = [];
  for (const s of slides) {
    const x = simT(sc.T, s.T);
    if (x < 0.8) continue;
    if (x > best + 1e-9) { best = x; cand = [s]; } else if (Math.abs(x - best) <= 1e-9) cand.push(s);
  }
  if (cand.length > 1 && policy.tie === 'union') return { el: null, els: cand.map((s) => s.el), how: 'title-sim+union' };
  if (cand.length) return { el: nearest(cand).el, how: 'title-sim' };
  return { el: null, how: 'none' };
}

// ───────────────────────── 解析 ─────────────────────────

/**
 * 對一個定位點，在新版文件裡算出每個設定的結果。
 *   policy.posIds、policy.tie  見 findScope
 *   policy.scope      none 表示完全不用範圍，一律在整份文件裡找
 *   policy.noScope    找不到範圍時：strict 直接當成找不到；doc 改在整份文件裡找
 *   policy.stable     穩定屬性唯一命中直接得 1.0：all（id 與 data-*）、id、off
 * 回傳 { scope, results: [{ s, m, top, rank }], extra: [score] }
 *   rank：標準答案排第幾（0 表示不在候選裡）；extra：指定元素（樹比對挑的那個）在各設定下的分數
 */
export function evaluate(anchor, ctx, configs, policy, truthSet, extraEl, cache = { memo: new Map(), vec: new Map() }) {
  const scope = policy.scope === 'none' && anchor.scope.kind === 'slide' ? { el: null, els: [], how: 'ignored' } : findScope(anchor, ctx, policy);
  let cands = [];
  if (anchor.isScopeRoot) cands = scope.els;
  else if (scope.els.length) cands = scope.els.flatMap((root) => (ctx.scopeTags.get(root) || new Map()).get(anchor.tag) || []);
  else if (policy.noScope === 'doc' || policy.scope === 'none') cands = (ctx.byTag.get(anchor.tag) || []).filter((c) => c.scopeRoot !== c);
  let stableHit = null;
  if (policy.stable !== 'off' && !anchor.isScopeRoot) {
    if (anchor.stable.id) {
      const hit = (ctx.byId.get(anchor.stable.id) || []).filter((c) => c.tag === anchor.tag);
      if (hit.length === 1) stableHit = hit[0];
    }
    if (!stableHit && policy.stable === 'all' && anchor.stable.data) {
      const hit = cands.filter((c) => dataSig(c) === anchor.stable.data);
      if (hit.length === 1) stableHit = hit[0];
    }
    if (stableHit && !cands.includes(stableHit)) cands = [...cands, stableHit];
  }
  const { memo } = cache;
  const vecOf = (c) => { let v = cache.vec.get(c); if (!v) { v = vector(anchor, ctx, c, memo); cache.vec.set(c, v); } return v; };
  const vecs = cands.map((c) => (anchor.isScopeRoot ? null : vecOf(c)));
  const results = configs.map((cfg) => {
    let top = null;
    let s1 = -1;
    let s2 = -1;
    let truthScore = -1;
    const scores = new Float64Array(cands.length);
    for (let i = 0; i < cands.length; i += 1) {
      const s = anchor.isScopeRoot || cands[i] === stableHit ? 1 : scoreOf(vecs[i], cfg);
      scores[i] = s;
      if (s > s1) { s2 = s1; s1 = s; top = cands[i]; } else if (s > s2) s2 = s;
      if (truthSet.has(cands[i]) && s > truthScore) truthScore = s;
    }
    let rank = 0;
    if (truthScore >= 0) { rank = 1; for (let i = 0; i < cands.length; i += 1) if (scores[i] > truthScore) rank += 1; }
    return { s: Math.max(0, s1), m: s1 < 0 ? 0 : s1 - Math.max(0, s2), top, rank };
  });
  let extra = null;
  if (extraEl) {
    const ok = extraEl.tag === anchor.tag && extraEl.t0 !== undefined;
    const v = ok && !anchor.isScopeRoot ? vecOf(extraEl) : null;
    extra = configs.map((cfg) => (!ok ? 0 : extraEl === stableHit || anchor.isScopeRoot ? 1 : scoreOf(v, cfg)));
  }
  return { scope, results, extra, candidates: cands.length };
}
