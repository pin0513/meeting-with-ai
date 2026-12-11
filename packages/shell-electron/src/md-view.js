// Markdown 與 HTML 檢視器（docs/14 E15）：AI 的回答、備忘錄、逐字稿裡的 markdown 畫成排版，不直接印出 ** # - ``` 這些符號。
// 安全：全部用 DOM API（createElement、textContent）組，不用 innerHTML；HTML 只放進 sandbox 的 iframe（不執行 script、不能導頁），
// 並可切到原始碼。側欄、助手窗、筆記總覽共用這一支（各自的 html 用 <script src="md-view.js"> 載入）。
(function () {
  const h = (tag, cls, kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    for (const k of [].concat(kids ?? [])) if (k !== null && k !== undefined && k !== '') n.append(k);
    return n;
  };

  // 行內：`code`、**粗體**、*斜體*、[文字](網址)；keys 是要標成粗體的關鍵句（逐字稿）
  function inline(text, keys = []) {
    const frag = document.createDocumentFragment();
    const re = /`([^`]+)`|\*\*([^*]+?)\*\*|(?<![*\w])\*([^*\s][^*]*?)\*(?![*\w])|\[([^\]]+)\]\(([^)\s]+)\)/g;
    let last = 0;
    const plain = (s) => {
      if (!keys.length) { frag.append(s); return; }
      let rest = s;
      while (rest) {
        let at = -1; let key = null;
        for (const k of keys) { const i = k ? rest.indexOf(k) : -1; if (i >= 0 && (at < 0 || i < at)) { at = i; key = k; } }
        if (at < 0) { frag.append(rest); break; }
        if (at > 0) frag.append(rest.slice(0, at));
        frag.append(h('b', null, key));
        rest = rest.slice(at + key.length);
      }
    };
    for (const m of String(text).matchAll(re)) {
      if (m.index > last) plain(text.slice(last, m.index));
      if (m[1] !== undefined) frag.append(h('code', null, m[1]));
      else if (m[2] !== undefined) frag.append(h('b', null, inline(m[2])));
      else if (m[3] !== undefined) frag.append(h('i', null, inline(m[3])));
      else { const a = h('span', 'md-link', inline(m[4])); a.title = m[5]; frag.append(a, h('span', 'md-url', ` (${m[5]})`)); }
      last = m.index + m[0].length;
    }
    if (last < text.length) plain(text.slice(last));
    return frag;
  }

  // HTML 檢視器：預設看畫面（sandbox iframe），可切到原始碼
  function htmlView(src) {
    const box = h('div', 'md-html');
    const bar = h('div', 'md-html-bar');
    const bView = h('button', 'on', '畫面');
    const bSrc = h('button', null, '原始碼');
    bView.type = 'button'; bSrc.type = 'button';
    bView.dataset.view = 'render'; bSrc.dataset.view = 'source';
    bar.append(h('span', 'md-html-tag', 'HTML'), bView, bSrc);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', ''); // 不執行 script、不能送表單、不能導頁
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = 'HTML 檢視';
    frame.srcdoc = /<html|<body|<!doctype/i.test(src) ? src : `<!doctype html><meta charset="utf-8"><style>body{font:15px/1.5 -apple-system,"PingFang TC",sans-serif;margin:10px;color:#17202b;background:#fff}</style>${src}`;
    const pre = h('pre', 'md-code', h('code', null, src));
    pre.hidden = true;
    bView.onclick = () => { frame.hidden = false; pre.hidden = true; bView.classList.add('on'); bSrc.classList.remove('on'); };
    bSrc.onclick = () => { frame.hidden = true; pre.hidden = false; bSrc.classList.add('on'); bView.classList.remove('on'); };
    box.append(bar, frame, pre);
    return box;
  }

  const looksHtml = (s) => /^\s*(<!doctype html|<html[\s>]|<(section|div|body|table|article|main|h[1-6])[\s>])/i.test(s) && /<\/[a-z][a-z0-9-]*>\s*$/i.test(s);

  // 區塊：標題、清單（可巢狀）、引言、表格、分隔線、程式碼區塊（html 走 HTML 檢視器）、段落（換行保留）
  function render(text, opts = {}) {
    const root = h('div', 'md');
    const src = String(text ?? '');
    if (looksHtml(src)) { root.append(htmlView(src.trim())); return root; }
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    let para = [];
    const flush = () => {
      if (!para.length) return;
      const p = h('p');
      para.forEach((l, k) => { if (k) p.append(document.createElement('br')); p.append(inline(l, opts.keys)); });
      root.append(p);
      para = [];
    };
    const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*(```|~~~)\s*([\w-]*)\s*$/);
      if (fence) {
        flush();
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) { body.push(lines[i]); i += 1; }
        i += 1;
        const code = body.join('\n');
        const lang = fence[2].toLowerCase();
        root.append(lang === 'html' || lang === 'htm' || (!lang && looksHtml(code)) ? htmlView(code) : h('pre', 'md-code', h('code', null, code)));
        continue;
      }
      if (!line.trim()) { flush(); i += 1; continue; }
      const hd = line.match(/^(#{1,6})\s+(.*)$/);
      if (hd) { flush(); root.append(h(`h${Math.min(6, hd[1].length + 2)}`, 'md-h', inline(hd[2]))); i += 1; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); root.append(document.createElement('hr')); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        flush();
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
        root.append(h('blockquote', null, [...render(q.join('\n'), opts).childNodes]));
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
        flush();
        const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const table = h('table', 'md-table');
        table.append(h('thead', null, h('tr', null, cells(line).map((c) => h('th', null, inline(c))))));
        const tb = h('tbody');
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { tb.append(h('tr', null, cells(lines[i]).map((c) => h('td', null, inline(c))))); i += 1; }
        table.append(tb);
        root.append(table);
        continue;
      }
      if (LIST.test(line)) {
        flush();
        // 依縮排建巢狀清單
        const stack = [];
        while (i < lines.length && (LIST.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && stack.length))) {
          const m = lines[i].match(LIST);
          if (!m) { stack.at(-1).li.append(document.createElement('br'), inline(lines[i].trim(), opts.keys)); i += 1; continue; }
          const indent = m[1].replace(/\t/g, '  ').length;
          const ordered = /\d/.test(m[2]);
          while (stack.length && indent < stack.at(-1).indent) stack.pop();
          if (!stack.length || indent > stack.at(-1).indent) {
            const list = h(ordered ? 'ol' : 'ul', 'md-list');
            if (ordered && Number.parseInt(m[2], 10) !== 1) list.start = Number.parseInt(m[2], 10);
            if (stack.length) stack.at(-1).li.append(list); else root.append(list);
            stack.push({ indent, list, li: null });
          }
          const li = h('li', null, inline(m[3], opts.keys));
          stack.at(-1).list.append(li);
          stack.at(-1).li = li;
          i += 1;
        }
        continue;
      }
      para.push(line);
      i += 1;
    }
    flush();
    return root;
  }

  window.mdView = { render, inline, htmlView };
})();
