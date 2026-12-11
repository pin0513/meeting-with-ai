// 技術驗證 1 的純邏輯：靜態解析、加上識別屬性、比對兩棵樹、把修改只寫回那一處。
// 不依賴 Electron，可以單獨用 node 測試。

import { parse, serialize } from 'parse5';

export const SID = 'data-mwai-sid';

export const clip = (v) => (v.length > 200 ? `${v.length}:${v.slice(0, 40)}…${v.slice(-40)}` : v);
const norm = (s) => s.replace(/\s+/g, ' ').trim();

function attrMap(node) {
  const out = {};
  for (const a of node.attrs || []) if (!(a.name in out)) out[a.name] = clip(a.value);
  return out;
}

function directText(node) {
  let text = '';
  for (const c of node.childNodes || []) if (c.nodeName === '#text') text += ` ${c.value}`;
  return norm(text);
}

const elementChildren = (parent) => (parent.childNodes || []).filter((n) => typeof n.tagName === 'string');

function shadowTemplateOf(node) {
  // 瀏覽器只會把第一個帶 shadowrootmode 的 <template> 子元素變成 shadow root，
  // 而且那個 <template> 不會留在 DOM 裡。
  for (const c of elementChildren(node)) {
    if (c.tagName === 'template') {
      const mode = (c.attrs || []).find((a) => a.name === 'shadowrootmode');
      if (mode && (mode.value === 'open' || mode.value === 'closed')) return c;
    }
  }
  return null;
}

/** 解析來源 HTML，回傳依文件順序排列的元素清單；清單索引就是識別編號。 */
export function parseStatic(src) {
  const doc = parse(src, { sourceCodeLocationInfo: true });
  const nodes = [];
  const html = elementChildren(doc).find((n) => n.tagName === 'html');
  if (!html) return { nodes, doc };

  function visit(node, parentSid, path, shadowDepth) {
    const sid = nodes.length;
    const loc = node.sourceCodeLocation || null;
    const text = directText(node);
    // tc：直接文字節點不加分隔地串接。移除兩段文字之間的元素後，瀏覽器會把兩段文字併成一個節點，
    // 用這個量才不會把「併節點」誤判成文字被改動。
    const concat = norm((node.childNodes || []).filter((c) => c.nodeName === '#text').map((c) => c.value).join(''));
    nodes.push({
      tc: concat.slice(0, 200),
      tcl: concat.length,
      sid,
      node,
      tag: node.tagName,
      attrs: attrMap(node),
      parentSid,
      path,
      t: text.slice(0, 80),
      tl: text.length,
      hasStartTag: Boolean(loc && loc.startTag),
      shadowDepth,
    });
    const shadowTpl = shadowTemplateOf(node);
    const counts = {};
    for (const c of elementChildren(node)) {
      if (c === shadowTpl) continue;
      counts[c.tagName] = (counts[c.tagName] || 0) + 1;
      visit(c, sid, `${path} > ${c.tagName}:nth-of-type(${counts[c.tagName]})`, shadowDepth);
    }
    // 一般的 <template> 內容是惰性的，頁面上選不到，這裡不往下走。
    if (shadowTpl && shadowTpl.content) {
      const counts2 = {};
      for (const c of elementChildren(shadowTpl.content)) {
        counts2[c.tagName] = (counts2[c.tagName] || 0) + 1;
        visit(c, sid, `${path}::shadow > ${c.tagName}:nth-of-type(${counts2[c.tagName]})`, shadowDepth + 1);
      }
    }
  }
  visit(html, -1, 'html', 0);
  return { nodes, doc };
}

/** 在每個有起始標籤的元素上加識別屬性。只用在載入檢視的那一份，不寫回檔案。 */
export function instrument(src, nodes) {
  const inserts = [];
  for (const n of nodes) {
    if (!n.hasStartTag) continue;
    const start = n.node.sourceCodeLocation.startTag.startOffset;
    if (src[start] !== '<') continue;
    inserts.push({ at: start + 1 + n.tag.length, text: ` ${SID}="${n.sid}"` });
  }
  inserts.sort((a, b) => a.at - b.at);
  const parts = [];
  let pos = 0;
  for (const ins of inserts) {
    parts.push(src.slice(pos, ins.at), ins.text);
    pos = ins.at;
  }
  parts.push(src.slice(pos));
  return parts.join('');
}

/** 完整重新序列化後是否與來源逐位元組相同。用來判斷能不能靠「整份重寫」寫回。 */
export function roundTripIdentical(src) {
  try {
    return serialize(parse(src)) === src;
  } catch {
    return false;
  }
}

/** 只改動目標元素起始標籤裡的 style 屬性，其餘位元組不動。 */
export function patchStyle(src, staticNode, prop, value) {
  const loc = staticNode.node.sourceCodeLocation;
  const decl = `${prop}: ${value}`;
  const styleLoc = loc.attrs && loc.attrs.style;
  if (styleLoc) {
    const raw = src.slice(styleLoc.startOffset, styleLoc.endOffset);
    const m = raw.match(/^([^\s=]+\s*=\s*)(["']?)([\s\S]*)\2$/);
    if (!m) return src.slice(0, styleLoc.startOffset) + `style="${decl}"` + src.slice(styleLoc.endOffset);
    const cur = m[3];
    const sep = cur.trim() === '' ? '' : cur.trim().endsWith(';') ? ' ' : '; ';
    const quote = m[2] || '"';
    return src.slice(0, styleLoc.startOffset) + m[1] + quote + cur + sep + decl + quote + src.slice(styleLoc.endOffset);
  }
  const at = loc.startTag.startOffset + 1 + staticNode.tag.length;
  return src.slice(0, at) + ` style="${decl}"` + src.slice(at);
}

/** 修補後重新解析：除了目標元素的 style，其餘元素與屬性都必須與原本相同。 */
export function verifyPatch(beforeNodes, patchedSrc, targetSids) {
  const after = parseStatic(patchedSrc).nodes;
  if (after.length !== beforeNodes.length) return { ok: false, reason: `元素數由 ${beforeNodes.length} 變成 ${after.length}` };
  const targets = new Set(targetSids);
  for (let i = 0; i < after.length; i += 1) {
    const a = beforeNodes[i];
    const b = after[i];
    if (a.tag !== b.tag || a.path !== b.path) return { ok: false, reason: `第 ${i} 個元素的標籤或路徑變了` };
    const names = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)]);
    for (const name of names) {
      if (a.attrs[name] === b.attrs[name]) continue;
      if (targets.has(i) && name === 'style') continue;
      return { ok: false, reason: `第 ${i} 個元素的屬性 ${name} 被動到` };
    }
    if (a.t !== b.t || a.tl !== b.tl) return { ok: false, reason: `第 ${i} 個元素的文字被動到` };
  }
  return { ok: true, nodes: after };
}

function styleProps(text) {
  const out = {};
  for (const part of (text || '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    if (k) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

const tokens = (text) => new Set((text || '').split(/\s+/).filter(Boolean));
const bump = (obj, key, by = 1) => { obj[key] = (obj[key] || 0) + by; };

/** 比對靜態文件樹與頁面 DOM。live 是頁面內取出的元素清單（依文件順序）。 */
export function compare(staticNodes, live) {
  const bySid = new Map();
  for (let i = 0; i < live.length; i += 1) {
    const r = live[i];
    if (r.sid === null) continue;
    if (!bySid.has(r.sid)) bySid.set(r.sid, []);
    bySid.get(r.sid).push(i);
  }
  const impliedByPath = new Map();
  for (const n of staticNodes) if (!n.hasStartTag) impliedByPath.set(`${n.tag}|${n.path}`, n.sid);

  const out = {
    staticEls: staticNodes.length,
    staticImplied: staticNodes.filter((n) => !n.hasStartTag).length,
    liveEls: live.length,
    removed: 0,
    removedTags: {},
    cloned: 0,
    matched: 0,
    mutatedEls: 0,
    classAdded: {},
    classRemoved: {},
    styleProps: {},
    otherAttrs: {},
    textChanged: 0,
    textChangedTags: {},
    moved: 0,
    pathMismatch: 0,
    created: 0,
    createdVisible: 0,
    createdTags: {},
    createdTextLen: 0,
    totalTextLen: 0,
    shadowMatched: 0,
    shadowStatic: staticNodes.filter((n) => n.shadowDepth > 0).length,
    samples: { mutated: [], text: [], created: [], path: [] },
  };
  const short = (v) => (v === undefined ? undefined : String(v).slice(0, 70));
  const keep = (list, item, max = 8) => { if (list.length < max) list.push(item); };

  for (const n of staticNodes) {
    if (!n.hasStartTag) continue;
    const hits = bySid.get(n.sid) || [];
    if (hits.length === 0) { out.removed += 1; bump(out.removedTags, n.tag); continue; }
    if (hits.length > 1) { out.cloned += 1; continue; }
    const r = live[hits[0]];
    out.matched += 1;
    if (r.sh > 0) out.shadowMatched += 1;

    let mutated = false;
    const names = new Set([...Object.keys(n.attrs), ...Object.keys(r.a)]);
    for (const name of names) {
      const a = n.attrs[name];
      const b = r.a[name];
      if (a === b) continue;
      if (name === 'class') {
        const ta = tokens(a);
        const tb = tokens(b);
        let any = false;
        for (const t of tb) if (!ta.has(t)) { bump(out.classAdded, t); any = true; }
        for (const t of ta) if (!tb.has(t)) { bump(out.classRemoved, t); any = true; }
        if (any) mutated = true;
      } else if (name === 'style') {
        const sa = styleProps(a);
        const sb = styleProps(b);
        const keys = new Set([...Object.keys(sa), ...Object.keys(sb)]);
        for (const k of keys) if (sa[k] !== sb[k]) { bump(out.styleProps, k); mutated = true; }
      } else {
        bump(out.otherAttrs, name);
        mutated = true;
      }
    }
    if (mutated) {
      out.mutatedEls += 1;
      const diff = {};
      for (const name of names) if (n.attrs[name] !== r.a[name]) diff[name] = [short(n.attrs[name]), short(r.a[name])];
      const sig = Object.keys(diff).sort().join(',');
      if (!out.samples.mutated.some((s) => s.sig === sig && s.tag === n.tag)) keep(out.samples.mutated, { tag: n.tag, id: n.attrs.id, cls: short(n.attrs.class), sig, diff });
    }

    if (n.tag !== 'script' && n.tag !== 'style' && (n.t !== r.t || n.tl !== r.tl)) {
      out.textChanged += 1;
      bump(out.textChangedTags, n.tag);
      if (!out.samples.text.some((s) => s.tag === n.tag && s.cls === short(n.attrs.class))) keep(out.samples.text, { tag: n.tag, cls: short(n.attrs.class), before: n.t.slice(0, 40), after: r.t.slice(0, 40) });
    }
    if (n.path !== r.path) keep(out.samples.path, { tag: n.tag, staticPath: n.path.slice(-110), livePath: r.path.slice(-110) }, 4);
    const liveParent = r.p >= 0 ? live[r.p] : null;
    const liveParentSid = liveParent ? liveParent.sid : -1;
    const staticParent = n.parentSid >= 0 ? staticNodes[n.parentSid] : null;
    const expectParentSid = staticParent ? (staticParent.hasStartTag ? staticParent.sid : null) : -1;
    if (liveParentSid !== expectParentSid) out.moved += 1;
    if (n.path !== r.path) out.pathMismatch += 1;
  }

  for (const r of live) {
    if (r.tag !== 'script' && r.tag !== 'style') out.totalTextLen += r.tl;
    if (r.sid !== null) continue;
    if (impliedByPath.has(`${r.tag}|${r.path}`)) continue;
    out.created += 1;
    bump(out.createdTags, r.tag);
    const parent = r.p >= 0 ? live[r.p] : null;
    const parentIsCreated = parent && parent.sid === null;
    if (!parentIsCreated) keep(out.samples.created, { tag: r.tag, cls: short(r.a.class), id: r.a.id, vis: r.vis, parent: parent ? `${parent.tag}.${short(parent.a.class) || ''}#${parent.a.id || ''}` : null, t: r.t.slice(0, 30) }, 10);
    if (r.vis) out.createdVisible += 1;
    if (r.tag !== 'script' && r.tag !== 'style') out.createdTextLen += r.tl;
  }
  return out;
}

/** 執行期的變動是否都落在辨識規則宣告的 volatile 之內。 */
export function volatileCoverage(cmp, profile) {
  const vol = (profile && profile.volatile) || {};
  const classes = new Set(vol.classes || []);
  const props = new Set((vol.style_props || []).map((p) => p.toLowerCase()));
  const uncovered = { classes: {}, styleProps: {}, attrs: {} };
  for (const [k, v] of Object.entries(cmp.classAdded)) if (!classes.has(k)) bump(uncovered.classes, k, v);
  for (const [k, v] of Object.entries(cmp.classRemoved)) if (!classes.has(k)) bump(uncovered.classes, k, v);
  for (const [k, v] of Object.entries(cmp.styleProps)) if (!props.has(k)) bump(uncovered.styleProps, k, v);
  for (const [k, v] of Object.entries(cmp.otherAttrs)) bump(uncovered.attrs, k, v);
  const covered = !Object.keys(uncovered.classes).length && !Object.keys(uncovered.styleProps).length && !Object.keys(uncovered.attrs).length;
  return { covered, uncovered };
}

/** 從比對結果挑測試目標：一個看得到的標題、一個目前看不到的文字元素、一個 shadow DOM 內的元素。 */
export function pickTargets(staticNodes, live) {
  const count = new Map();
  for (const r of live) if (r.sid !== null) count.set(r.sid, (count.get(r.sid) || 0) + 1);
  const unique = live.filter((r) => r.sid !== null && count.get(r.sid) === 1 && staticNodes[r.sid] && staticNodes[r.sid].hasStartTag && r.path.includes('body'));
  const has = (r, tags) => tags.includes(r.tag) && r.tl > 0;
  const targets = [];
  const t1 = unique.find((r) => r.vis && r.sh === 0 && has(r, ['h1', 'h2', 'h3'])) || unique.find((r) => r.vis && r.sh === 0 && has(r, ['p', 'td', 'li', 'span', 'div', 'a', 'strong']));
  if (t1) targets.push({ kind: 'visible', sid: t1.sid, tag: t1.tag });
  const t2 = unique.find((r) => !r.vis && r.sh === 0 && has(r, ['td', 'li', 'p', 'h2', 'h3', 'span']) && (!t1 || r.sid !== t1.sid));
  if (t2) targets.push({ kind: 'hidden', sid: t2.sid, tag: t2.tag });
  const t3 = unique.find((r) => r.sh > 0 && r.vis && r.tl > 0) || unique.find((r) => r.sh > 0 && r.tl > 0);
  if (t3) targets.push({ kind: 'shadow', sid: t3.sid, tag: t3.tag, wasVisible: Boolean(t3.vis) });
  return targets;
}
