// 容錯的 HTML 解析器，保留每個元素在原始字串中的位置，讓修改可以只替換那一段位元組（寫回時其他位元組不動）。
// 範圍：無視窗外殼與引擎用來辨識投影片、算定位點、套用行內樣式。不執行 script，不處理 iframe。
// shadow DOM 只認 declarative 寫法（<template shadowrootmode="open|closed">）：這個 template 視為上一層元素的 shadow root，
// 與瀏覽器相同，它不算 light DOM 的子元素，也不算進 textContent；要進 shadow root 請用 shadowRootOf()。

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
// 遇到這些開始標籤時，自動結束同名或指定的未關閉元素（簡化版的 HTML 隱含結束規則）
const AUTO_CLOSE = {
  p: ['p'], li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'],
  option: ['option'], thead: ['tbody', 'tfoot'], tbody: ['thead', 'tbody'], tfoot: ['thead', 'tbody'],
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function makeElement(tag, attrs, start, startTagEnd, parent) {
  return { type: 'element', tag, attrs, start, startTagEnd, end: startTagEnd, children: [], parent };
}

export function parseHtml(src) {
  const doc = { type: 'document', tag: '#document', attrs: [], children: [], parent: null, start: 0, end: src.length, src };
  const stack = [doc];
  const top = () => stack[stack.length - 1];
  let i = 0;
  const pushText = (from, to) => {
    if (to > from) top().children.push({ type: 'text', text: decodeEntities(src.slice(from, to)), start: from, end: to, parent: top() });
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { pushText(i, src.length); break; }
    pushText(i, lt);
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src[lt + 1] === '!' || src[lt + 1] === '?') {
      const e = src.indexOf('>', lt);
      i = e < 0 ? src.length : e + 1;
      continue;
    }
    if (src[lt + 1] === '/') {
      const m = /^<\/\s*([a-zA-Z][\w:-]*)\s*>/.exec(src.slice(lt, lt + 200));
      if (!m) { pushText(lt, lt + 1); i = lt + 1; continue; }
      const tag = m[1].toLowerCase();
      const end = lt + m[0].length;
      const idx = stack.map((n) => n.tag).lastIndexOf(tag);
      if (idx > 0) {
        // 沒有明確結束的內層元素在這裡隱含結束
        while (stack.length > idx + 1) stack.pop().end = lt;
        const n = stack.pop();
        n.endTagStart = lt;
        n.end = end;
      }
      i = end;
      continue;
    }
    const m = /^<([a-zA-Z][\w:-]*)/.exec(src.slice(lt, lt + 100));
    if (!m) { pushText(lt, lt + 1); i = lt + 1; continue; }
    const tag = m[1].toLowerCase();
    // 解析屬性
    let j = lt + m[0].length;
    const attrs = [];
    let selfClosing = false;
    while (j < src.length) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === '>') { j++; break; }
      if (src[j] === '/' && src[j + 1] === '>') { selfClosing = true; j += 2; break; }
      const am = /^[^\s=>/]+/.exec(src.slice(j, j + 200));
      if (!am) { j++; continue; }
      const aStart = j;
      const name = am[0].toLowerCase();
      j += am[0].length;
      let k = j;
      while (k < src.length && /\s/.test(src[k])) k++;
      let value = '';
      let valueStart = -1;
      let valueEnd = -1;
      if (src[k] === '=') {
        k++;
        while (k < src.length && /\s/.test(src[k])) k++;
        const q = src[k];
        if (q === '"' || q === "'") {
          const e = src.indexOf(q, k + 1);
          valueStart = k + 1;
          valueEnd = e < 0 ? src.length : e;
          j = valueEnd + 1;
        } else {
          const vm = /^[^\s>]*/.exec(src.slice(k));
          valueStart = k;
          valueEnd = k + vm[0].length;
          j = valueEnd;
        }
        value = decodeEntities(src.slice(valueStart, valueEnd));
      }
      attrs.push({ name, value, start: aStart, end: j, valueStart, valueEnd });
    }
    for (const t of AUTO_CLOSE[tag] || []) {
      if (top().tag === t) stack.pop().end = lt;
    }
    const el = makeElement(tag, attrs, lt, j, top());
    el.selfClosing = selfClosing;
    top().children.push(el);
    if (VOID.has(tag) || selfClosing) {
      el.end = j;
      i = j;
      continue;
    }
    if (RAW.has(tag)) {
      const re = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = src.slice(j);
      const em = re.exec(rest);
      const close = em ? j + em.index : src.length;
      if (close > j) el.children.push({ type: 'text', text: tag === 'title' || tag === 'textarea' ? decodeEntities(src.slice(j, close)) : src.slice(j, close), start: j, end: close, parent: el, raw: true });
      el.endTagStart = em ? close : undefined;
      el.end = em ? close + em[0].length : src.length;
      i = el.end;
      continue;
    }
    if (tag === 'template') {
      const mode = attrs.find((a) => a.name === 'shadowrootmode')?.value;
      if (mode === 'open' || mode === 'closed') {
        el.shadow = mode;
        if (el.parent.type === 'element' && !el.parent.shadowRoot) el.parent.shadowRoot = el;
      }
    }
    stack.push(el);
    i = j;
  }
  while (stack.length > 1) stack.pop().end = src.length;
  return doc;
}

export const attr = (el, name) => el.attrs?.find((a) => a.name === name)?.value ?? null;
export const classes = (el) => (attr(el, 'class') || '').split(/\s+/).filter(Boolean);
// light DOM 的子元素：不含 declarative shadow root 的 template（與瀏覽器解析後的 DOM 相同）
export const elementChildren = (el) => el.children.filter((c) => c.type === 'element' && !c.shadow);
export const shadowRootOf = (el) => el.shadowRoot ?? null;

export function* walkElements(node) {
  for (const c of node.children || []) {
    if (c.type !== 'element' || c.shadow) continue;
    yield c;
    yield* walkElements(c);
  }
}

// 連 shadow root 一起走訪（composed tree）。每個元素附帶它所在的 shadow host 鏈（由外到內）。
export function* walkComposed(node, hosts = []) {
  for (const c of node.children || []) {
    if (c.type !== 'element') continue;
    if (c.shadow) continue;
    yield { el: c, hosts };
    if (c.shadowRoot) yield* walkComposed(c.shadowRoot, [...hosts, c]);
    yield* walkComposed(c, hosts);
  }
}

// 元素的文字（不含 script、style）
export function textContent(node) {
  if (node.type === 'text') return node.raw && node.parent && (node.parent.tag === 'script' || node.parent.tag === 'style') ? '' : node.text;
  if (node.tag === 'script' || node.tag === 'style' || node.shadow) return '';
  return (node.children || []).map(textContent).join('');
}

// 畫面上看得到的文字：shadow host 的文字改用它的 shadow root（有 slot 的情況不處理）
export function composedText(node) {
  if (node.type === 'text') return textContent(node);
  if (node.tag === 'script' || node.tag === 'style' || node.shadow) return '';
  if (node.shadowRoot) return (node.shadowRoot.children || []).map(composedText).join('');
  return (node.children || []).map(composedText).join('');
}

export const normalizeText = (s) => s.replace(/\s+/g, ' ').trim();
