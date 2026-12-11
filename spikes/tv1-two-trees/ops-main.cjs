// 技術驗證 1 的第二部分：樣式以外的寫回。
//
//   npx electron ops-main.cjs --corpus out/corpus.txt --out out/ops-results.ndjson [--limit N] [--pick 3,17]
//
// 每份投影片：挑目標 → 每個操作各自修補來源並重新解析核對 → 在頁面上即時套用 →
// 把全部操作一起修補後重新載入 → 比對兩邊。對外連線全部封鎖，語料只讀不寫。

const { app, BrowserWindow, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const CORPUS = path.resolve(arg('corpus', 'out/corpus.txt'));
const OUT = path.resolve(arg('out', 'out/ops-results.ndjson'));
const LIMIT = Number(arg('limit', '0'));
const SETTLE_MS = Number(arg('settle', '600'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'mwai', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
if (app.dock) app.dock.hide();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 逾時`)), ms))]);
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };

// ───────────────────────── 在頁面內執行的函式 ─────────────────────────

function pageExtract() {
  const clip = (v) => (v.length > 200 ? `${v.length}:${v.slice(0, 40)}…${v.slice(-40)}` : v);
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const out = [];
  function walk(el, parentIdx, p, shadowDepth) {
    const idx = out.length;
    const attrs = {};
    for (const a of el.attributes) if (a.name !== 'data-mwai-sid') attrs[a.name] = clip(a.value);
    let text = '';
    for (const n of el.childNodes) if (n.nodeType === 3) text += ` ${n.nodeValue}`;
    text = norm(text);
    const sidAttr = el.getAttribute('data-mwai-sid');
    out.push({ sid: sidAttr === null ? null : Number(sidAttr), tag: el.localName, p: parentIdx, path: p, a: attrs, t: text.slice(0, 80), tl: text.length, sh: shadowDepth });
    const counts = {};
    for (const c of el.children) {
      counts[c.localName] = (counts[c.localName] || 0) + 1;
      walk(c, idx, `${p} > ${c.localName}:nth-of-type(${counts[c.localName]})`, shadowDepth);
    }
    if (el.shadowRoot) {
      const counts2 = {};
      for (const c of el.shadowRoot.children) {
        counts2[c.localName] = (counts2[c.localName] || 0) + 1;
        walk(c, idx, `${p}::shadow > ${c.localName}:nth-of-type(${counts2[c.localName]})`, shadowDepth + 1);
      }
    }
  }
  walk(document.documentElement, -1, 'html', 0);
  return out;
}

function pageApply(ops) {
  const find = (sid) => {
    const want = String(sid);
    const stack = [document];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children || []) {
        if (c.getAttribute('data-mwai-sid') === want) return c;
        stack.push(c);
        if (c.shadowRoot) stack.push(c.shadowRoot);
      }
    }
    return null;
  };
  const res = {};
  for (const op of ops) {
    try {
      const el = find(op.sid);
      if (!el) { res[op.id] = '找不到元素'; continue; }
      let note = 'ok';
      switch (op.kind) {
        case 'text-single':
        case 'text-mixed':
        case 'text-shadow': {
          const tn = [...el.childNodes].filter((n) => n.nodeType === 3)[op.textIndex];
          if (!tn) { note = '找不到文字節點'; break; }
          if (tn.nodeValue !== op.beforeValue) note = '頁面上的文字與來源不同';
          tn.nodeValue = op.afterValue;
          break;
        }
        case 'attr-add':
        case 'attr-change': el.setAttribute(op.name, op.value); break;
        case 'attr-remove': el.removeAttribute(op.name); break;
        case 'class-add':
        case 'class-runtime': el.classList.add(op.token); break;
        case 'class-remove': el.classList.remove(op.token); break;
        case 'style-runtime': el.style.setProperty('outline-color', 'rgb(1, 2, 3)'); break;
        case 'insert-sibling': el.insertAdjacentHTML('afterend', op.html); break;
        case 'insert-inline': el.insertAdjacentHTML('beforeend', op.html); break;
        case 'remove': el.remove(); break;
        case 'move': { const first = find(op.firstSid); el.parentNode.insertBefore(el, first); break; }
        default: note = '未知的操作';
      }
      res[op.id] = note;
    } catch (e) {
      res[op.id] = `例外：${e.message}`;
    }
  }
  return res;
}

function pageCheck(ops) {
  const all = [];
  (function walk(root) {
    for (const c of root.children || []) {
      all.push(c);
      walk(c);
      if (c.shadowRoot) walk(c.shadowRoot);
    }
  })(document);
  const bySid = new Map();
  let noSid = 0;
  const noSidTags = {};
  for (const el of all) {
    const s = el.getAttribute('data-mwai-sid');
    if (s === null) { noSid += 1; const k = `${el.localName}.${String(el.className).split(' ')[0]}`; noSidTags[k] = (noSidTags[k] || 0) + 1; continue; }
    if (!bySid.has(s)) bySid.set(s, []);
    bySid.get(s).push(el);
  }
  const one = (sid) => { const l = bySid.get(String(sid)); return l && l.length === 1 ? l[0] : null; };
  const sidOf = (el) => (el ? el.getAttribute('data-mwai-sid') : null);
  // 只看標籤與屬性內容，不看屬性的排列順序
  const shallow = (el) => `${el.localName} ${[...el.attributes].map((a) => `${a.name}=${JSON.stringify(a.value)}`).sort().join(' ')}`;
  const kids = (el) => (el ? [...el.children].map((c) => sidOf(c) || `<${c.localName}.${c.className}>`).join(',') : '');
  const out = {};
  for (const op of ops) {
    let ok = false;
    let snap = '';
    try {
      const el = one(op.sid);
      switch (op.kind) {
        case 'text-single':
        case 'text-mixed':
        case 'text-shadow': {
          const tn = el && [...el.childNodes].filter((n) => n.nodeType === 3)[op.textIndex];
          ok = Boolean(tn) && tn.nodeValue === op.afterValue;
          snap = el ? `${shallow(el)}|${tn ? tn.nodeValue : ''}` : '';
          break;
        }
        case 'attr-add':
        case 'attr-change': ok = Boolean(el) && el.getAttribute(op.name) === op.value; snap = el ? shallow(el) : ''; break;
        case 'attr-remove': ok = Boolean(el) && !el.hasAttribute(op.name); snap = el ? shallow(el) : ''; break;
        case 'class-add':
        case 'class-runtime': ok = Boolean(el) && el.classList.contains(op.token); snap = el ? [...el.classList].sort().join(' ') : ''; break;
        case 'class-remove': ok = Boolean(el) && !el.classList.contains(op.token); snap = el ? [...el.classList].sort().join(' ') : ''; break;
        case 'style-runtime': ok = Boolean(el) && el.style.getPropertyValue('outline-color') !== ''; snap = el ? [...el.style].sort().join(' ') : ''; break;
        case 'insert-sibling': {
          const news = all.filter((e) => e.classList.contains(op.cls));
          const nw = news[0];
          ok = news.length === 1 && sidOf(nw.previousElementSibling) === String(op.sid) && nw.localName === op.tag && nw.textContent === op.text;
          snap = nw ? nw.outerHTML : '';
          break;
        }
        case 'insert-inline': {
          const news = all.filter((e) => e.classList.contains(op.cls));
          const nw = news[0];
          ok = news.length === 1 && Boolean(el) && nw.parentElement === el && el.lastElementChild === nw && nw.textContent === op.text;
          snap = nw ? nw.outerHTML : '';
          break;
        }
        case 'remove': ok = !bySid.has(String(op.sid)); snap = kids(one(op.parentSid)); break;
        case 'move': ok = Boolean(el) && el.parentElement.firstElementChild === el; snap = el ? kids(el.parentElement) : ''; break;
        default: break;
      }
    } catch (e) {
      snap = `ERR ${e.message}`;
    }
    out[op.id] = { ok, snap };
  }
  let badSids = 0;
  for (const l of bySid.values()) if (l.length !== 1) badSids += 1;
  return { out, sidCount: bySid.size, badSids, noSid, noSidTags };
}

// ───────────────────────── 主流程 ─────────────────────────

async function run() {
  const lib = await import(path.join(__dirname, 'lib', 'analysis.mjs'));
  const ops = await import(path.join(__dirname, 'lib', 'ops.mjs'));

  const served = new Map();
  protocol.handle('mwai', async (req) => {
    const u = new URL(req.url);
    const parts = u.pathname.split('/').filter(Boolean);
    const entry = served.get(`${parts[0]}/${parts[1]}`);
    if (!entry) return new Response('not found', { status: 404 });
    const rest = parts.slice(2).map(decodeURIComponent).join('/');
    if (rest === 'index.html') return new Response(entry.html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const target = path.resolve(entry.dir, rest);
    if (!target.startsWith(entry.dir + path.sep)) return new Response('forbidden', { status: 403 });
    try {
      return new Response(fs.readFileSync(target), { headers: { 'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream' } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !/^(mwai|data|blob|devtools|about|chrome):/.test(details.url) }));
  session.defaultSession.on('will-download', (e) => e.preventDefault());
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('mwai://')) e.preventDefault(); });
  wc.on('will-prevent-unload', (e) => e.preventDefault());

  async function load(n, variant, html, dir) {
    served.clear();
    served.set(`${n}/${variant}`, { html, dir });
    await session.defaultSession.clearStorageData();
    await withTimeout(wc.loadURL(`mwai://deck/${n}/${variant}/index.html`), 20000, '載入');
    await sleep(SETTLE_MS);
  }
  const call = (fn, input) => wc.executeJavaScript(`(${fn.toString()})(${JSON.stringify(input)})`);

  const seen = new Set();
  const files = [];
  for (const line of fs.readFileSync(CORPUS, 'utf8').split('\n')) {
    const [kind, file] = line.includes('\t') ? line.split('\t') : ['slides', line];
    if (!file || !fs.existsSync(file)) continue;
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha1').update(buf).digest('hex');
    if (seen.has(sha)) continue;
    seen.add(sha);
    files.push({ kind, file, sha, bytes: buf.length, n: files.length + 1 });
  }
  const pick = new Set(String(arg('pick', '')).split(',').filter(Boolean).map(Number));
  const todo = pick.size ? files.filter((f) => pick.has(f.n)) : LIMIT > 0 ? files.slice(0, LIMIT) : files;
  console.log(`語料：${files.length} 份（去重後），本次執行 ${todo.length} 份`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, '');

  let done = 0;
  for (const item of todo) {
    done += 1;
    const n = item.n;
    const rec = { n, kind: item.kind, file: item.file, bytes: item.bytes, ok: false, ops: {} };
    const t0 = Date.now();
    try {
      const src = fs.readFileSync(item.file, 'utf8');
      const dir = path.dirname(item.file);
      rec.crlf = src.includes('\r\n');
      const stat = lib.parseStatic(src);

      await load(n, 'inst', lib.instrument(src, stat.nodes), dir);
      const live = await wc.executeJavaScript(`(${pageExtract.toString()})()`);
      const planned = ops.planOps(src, stat.nodes, live);

      // 從文件一開始就監看到的「被 script 寫過」的元素，與「比對兩棵樹」找到的差異對照
      const observed = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: 'globalThis.__mwaiObserved ? globalThis.__mwaiObserved() : null' }]);
      if (observed) {
        const obsText = new Set(observed.text);
        const liveBy = new Map(live.filter((r) => r.sid !== null).map((r) => [r.sid, r]));
        const diffText = new Set(stat.nodes.filter((x) => x.hasStartTag && liveBy.has(x.sid) && x.tag !== 'script' && x.tag !== 'style' && (liveBy.get(x.sid).t !== x.t || liveBy.get(x.sid).tl !== x.tl)).map((x) => x.sid));
        rec.observe = {
          text: obsText.size,
          diffText: diffText.size,
          observedOnly: [...obsText].filter((x) => !diffText.has(x)).length,
          diffOnly: [...diffText].filter((x) => !obsText.has(x)).length,
          attrEls: observed.attrs.length,
        };
        rec.observedTextSids = observed.text;
      }

      // 每個操作各自修補、重新解析、與預期的樹核對
      const passing = [];
      for (const op of planned) {
        const info = { tag: op.tag };
        if (op.kind.startsWith('text') && rec.observedTextSids) info.observed = rec.observedTextSids.includes(op.sid);
        try {
          const patched = ops.applyEdits(src, ops.editsFor(src, stat.nodes, op));
          const v = ops.verifyAgainst(ops.expectedTree(stat.nodes, [op]), patched);
          info.static = v.ok;
          if (!v.ok) info.staticReason = v.reason;
          if (v.ok && op.kind.startsWith('text')) info.exact = ops.textExact(v.after, v.keys, op);
          if (v.ok && op.kind.startsWith('attr')) info.exact = ops.attrExact(v.after, v.keys, op);
          info.bytes = Buffer.byteLength(patched) - Buffer.byteLength(src);
          if (v.ok && info.exact !== false) passing.push(op);
        } catch (e) {
          info.static = false;
          info.staticReason = `例外：${String(e.message).slice(0, 120)}`;
        }
        rec.ops[op.id] = info;
      }

      if (passing.length) {
        // 在頁面上即時套用
        const applied = await call(pageApply, passing);
        const a = await call(pageCheck, passing);
        for (const op of passing) {
          rec.ops[op.id].applyNote = applied[op.id];
          rec.ops[op.id].live = a.out[op.id].ok;
        }

        // 全部操作一起修補，重新解析核對，再重新載入
        const patched = ops.applyEdits(src, passing.flatMap((op) => ops.editsFor(src, stat.nodes, op)));
        const v = ops.verifyAgainst(ops.expectedTree(stat.nodes, passing), patched);
        rec.combinedStatic = v.ok;
        if (!v.ok) rec.combinedReason = v.reason;
        if (v.ok) {
          await load(n, 'patched', ops.instrumentWithKeys(patched, v.after, v.keys, 'data-mwai-sid'), dir);
          const b = await call(pageCheck, passing);
          for (const op of passing) {
            rec.ops[op.id].reload = b.out[op.id].ok;
            rec.ops[op.id].same = a.out[op.id].snap === b.out[op.id].snap;
            if (!rec.ops[op.id].same) rec.ops[op.id].diff = [a.out[op.id].snap.slice(0, 160), b.out[op.id].snap.slice(0, 160)];
          }
          rec.sidCountSame = a.sidCount === b.sidCount;
          rec.badSids = [a.badSids, b.badSids];
          rec.noSid = [a.noSid, b.noSid];
          if (a.noSid !== b.noSid) rec.noSidTags = [a.noSidTags, b.noSidTags];
        }
      }
      delete rec.observedTextSids;
      rec.ok = true;
    } catch (e) {
      rec.error = String(e && e.message ? e.message : e).slice(0, 300);
    }
    rec.ms = Date.now() - t0;
    fs.appendFileSync(OUT, `${JSON.stringify(rec)}\n`);
    if (done % 10 === 0 || done === todo.length) console.log(`  ${done}/${todo.length} 完成`);
  }
  win.destroy();
  app.exit(0);
}

app.whenReady().then(run).catch((e) => { console.error(e); app.exit(1); });
