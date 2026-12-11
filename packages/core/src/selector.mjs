// 精簡的 CSS selector：足以執行預設辨識規則與定位點的 css_path。
// 支援：型別、*、#id、.class、[attr]、[attr=v]、[attr^=v]、[attr$=v]、[attr*=v]、[attr~=v]、
//       :nth-child(n)、:nth-of-type(n)、後代（空白）、子層（>）、選擇器清單（逗號）。
// 不支援的語法丟出錯誤，不默默當成不相符。
import { attr, classes, elementChildren, walkElements } from './html.mjs';

function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function parseCompound(s) {
  const c = { tag: null, id: null, classes: [], attrs: [], pseudos: [] };
  const re = /^(\*|[a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:([\^$*~]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]|:(nth-child|nth-of-type)\((\d+)\)/y;
  let pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m || m.index !== pos) throw new Error(`不支援的 selector 語法：「${s}」第 ${pos} 個字元`);
    if (m[1]) c.tag = m[1] === '*' ? null : m[1].toLowerCase();
    else if (m[2]) c.id = m[2];
    else if (m[3]) c.classes.push(m[3]);
    else if (m[4]) c.attrs.push({ name: m[4].toLowerCase(), op: m[5] || null, value: m[6] ?? m[7] ?? m[8] ?? null });
    else if (m[9]) c.pseudos.push({ kind: m[9], n: Number(m[10]) });
    pos = re.lastIndex;
  }
  return c;
}

export function parseSelector(sel) {
  return splitTop(sel, ',').map((part) => {
    // 依組合子切開：「a > b c」→ [{c:a}, {comb:'>', c:b}, {comb:' ', c:c}]
    const tokens = part.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    const seq = [];
    let comb = null;
    for (const t of tokens) {
      if (t === '>') { comb = '>'; continue; }
      seq.push({ comb: seq.length ? comb || ' ' : null, c: parseCompound(t) });
      comb = null;
    }
    return seq;
  });
}

function matchCompound(el, c) {
  if (el.type !== 'element') return false;
  if (c.tag && el.tag !== c.tag) return false;
  if (c.id && attr(el, 'id') !== c.id) return false;
  if (c.classes.length) {
    const cls = classes(el);
    if (!c.classes.every((x) => cls.includes(x))) return false;
  }
  for (const a of c.attrs) {
    const v = attr(el, a.name);
    if (v === null) return false;
    if (!a.op) continue;
    if (a.op === '=' && v !== a.value) return false;
    if (a.op === '^=' && !v.startsWith(a.value)) return false;
    if (a.op === '$=' && !v.endsWith(a.value)) return false;
    if (a.op === '*=' && !v.includes(a.value)) return false;
    if (a.op === '~=' && !v.split(/\s+/).includes(a.value)) return false;
  }
  for (const p of c.pseudos) {
    const sibs = el.parent ? elementChildren(el.parent) : [el];
    const pool = p.kind === 'nth-of-type' ? sibs.filter((x) => x.tag === el.tag) : sibs;
    if (pool.indexOf(el) + 1 !== p.n) return false;
  }
  return true;
}

// 由右往左比對；scope 有值時，祖先的比對不越過 scope（css_path 相對於 scope）。
function matchSeq(el, seq, idx, scope) {
  if (!matchCompound(el, seq[idx].c)) return false;
  if (idx === 0) return true;
  const comb = seq[idx].comb;
  let p = el.parent;
  if (comb === '>') return p && p !== scope && p.type === 'element' ? matchSeq(p, seq, idx - 1, scope) : scopeMatches(p, seq, idx - 1, scope);
  while (p && p.type === 'element' && p !== scope) {
    if (matchSeq(p, seq, idx - 1, scope)) return true;
    p = p.parent;
  }
  return false;
}
// 「> 」直接接在 scope 底下：只有 seq 用完時才算相符（css_path 第一段是 scope 的子元素）
const scopeMatches = () => false;

export function querySelectorAll(root, selector, { scope = null } = {}) {
  const seqs = parseSelector(selector);
  const out = [];
  for (const el of walkElements(root)) {
    if (seqs.some((seq) => matchSeq(el, seq, seq.length - 1, scope))) out.push(el);
  }
  return out;
}

export const querySelector = (root, selector, opts) => querySelectorAll(root, selector, opts)[0] ?? null;
