// 技術驗證 1：以 Electron 載入真實投影片，量測靜態文件樹與頁面 DOM 的差異。
//
//   npx electron main.cjs --corpus out/corpus.txt --out out/results.ndjson [--limit N]
//
// 對外連線全部封鎖；只讀取語料檔，不寫入語料所在的目錄。

const { app, BrowserWindow, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const YAML = require('yaml');

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const CORPUS = path.resolve(arg('corpus', 'out/corpus.txt'));
const OUT = path.resolve(arg('out', 'out/results.ndjson'));
const LIMIT = Number(arg('limit', '0'));
const SETTLE_MS = Number(arg('settle', '600'));
const PROFILE_DIR = path.resolve(__dirname, '..', '..', 'specs', 'config-defaults', 'deck-profiles');
const TARGET_COLOR = 'rgb(179, 38, 30)';

protocol.registerSchemesAsPrivileged([
  { scheme: 'mwai', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
if (app.dock) app.dock.hide();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 逾時`)), ms))]);

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

// ───────────────────────── 在頁面內執行的函式 ─────────────────────────

function pageExtract() {
  const clip = (v) => (v.length > 200 ? `${v.length}:${v.slice(0, 40)}…${v.slice(-40)}` : v);
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const out = [];
  let h = 2166136261;
  const mix = (s) => { for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
  function walk(el, parentIdx, p, shadowDepth) {
    const idx = out.length;
    const attrs = {};
    for (const a of el.attributes) if (a.name !== 'data-mwai-sid') attrs[a.name] = clip(a.value);
    let text = '';
    for (const n of el.childNodes) if (n.nodeType === 3) text += ` ${n.nodeValue}`;
    text = norm(text);
    const r = el.getBoundingClientRect();
    const sidAttr = el.getAttribute('data-mwai-sid');
    mix(`${el.localName},`);
    out.push({ sid: sidAttr === null ? null : Number(sidAttr), tag: el.localName, p: parentIdx, path: p, a: attrs, t: text.slice(0, 80), tl: text.length, vis: r.width > 0 && r.height > 0 ? 1 : 0, sh: shadowDepth });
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
  return { els: out, sig: `${out.length}:${(h >>> 0).toString(16)}`, visibility: document.visibilityState };
}

function pageSignature() {
  let h = 2166136261;
  let n = 0;
  const mix = (s) => { for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
  (function walk(el) {
    n += 1;
    mix(`${el.localName},`);
    for (const c of el.children) walk(c);
    if (el.shadowRoot) for (const c of el.shadowRoot.children) walk(c);
  })(document.documentElement);
  return `${n}:${(h >>> 0).toString(16)}`;
}

function pageDetect(profiles) {
  const count = (sel) => { try { return document.querySelectorAll(sel).length; } catch { return -1; } };
  const pass = (rule) => {
    const n = count(rule.selector);
    if (n < 0) return false;
    if (n < (rule.min === undefined ? 1 : rule.min)) return false;
    if (rule.max !== undefined && n > rule.max) return false;
    return true;
  };
  for (const p of profiles) {
    const d = p.detect || {};
    const all = (d.all || []).every(pass);
    const any = !(d.any && d.any.length) || d.any.some(pass);
    const none = (d.none || []).every((r) => !pass({ selector: r.selector, min: r.min === undefined ? 1 : r.min, max: r.max }));
    if (all && any && none) return p.id;
  }
  return null;
}

const FIND_SID = `function findSid(sid) {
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
}`;

const applyCode = (sids, color) => `(() => { ${FIND_SID}
  return ${JSON.stringify(sids)}.map((sid) => {
    const el = findSid(sid);
    if (!el) return { sid, found: false };
    const before = getComputedStyle(el).color;
    el.style.setProperty('color', ${JSON.stringify(color)});
    const after = getComputedStyle(el).color;
    return { sid, found: true, before, after, applied: after === ${JSON.stringify(color)} };
  });
})()`;

const readBackCode = (sids, color) => `(() => { ${FIND_SID}
  return ${JSON.stringify(sids)}.map((sid) => {
    const el = findSid(sid);
    if (!el) return { sid, found: false };
    return { sid, found: true, computed: getComputedStyle(el).color, applied: getComputedStyle(el).color === ${JSON.stringify(color)}, styleAttr: (el.getAttribute('style') || '').slice(0, 200) };
  });
})()`;

const revealCode = (sid) => `(() => { ${FIND_SID}
  const el = findSid(${sid});
  if (!el) return false;
  let n = el;
  while (n) {
    if (n.nodeType === 1) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none') n.style.setProperty('display', 'block', 'important');
      if (cs.visibility === 'hidden') n.style.setProperty('visibility', 'visible', 'important');
      if (Number(cs.opacity) === 0) n.style.setProperty('opacity', '1', 'important');
    }
    n = n.parentNode;
    if (n && n.nodeType === 11) n = n.host;
    if (n && n.nodeType === 9) n = null;
  }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  return true;
})()`;

// 這段在隔離環境（與 preload 相同的 world）執行，模擬 page-agent 的選取。
const hitTestCode = (sid) => `(() => { ${FIND_SID}
  const el = findSid(${sid});
  if (!el) return { found: false };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return { found: true, visible: false };
  const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 2);
  const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 2);
  let hit = document.elementFromPoint(x, y);
  let hops = 0;
  while (hit && hit.shadowRoot && hops < 10) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
    hops += 1;
  }
  const composedContains = (outer, inner) => {
    let n = inner;
    while (n) {
      if (n === outer) return true;
      n = n.parentNode;
      if (n && n.nodeType === 11) n = n.host;
    }
    return false;
  };
  let relation = 'other';
  if (hit === el) relation = 'same';
  else if (hit && composedContains(el, hit)) relation = 'descendant';
  else if (hit && composedContains(hit, el)) relation = 'ancestor';
  return { found: true, visible: true, relation, hops, hitTag: hit ? hit.localName : null, shadowRootAccessible: true };
})()`;

// ───────────────────────── 主流程 ─────────────────────────

async function run() {
  const lib = await import(path.join(__dirname, 'lib', 'analysis.mjs'));
  const profiles = fs.readdirSync(PROFILE_DIR).filter((f) => f.endsWith('.yaml'))
    .map((f) => YAML.parse(fs.readFileSync(path.join(PROFILE_DIR, f), 'utf8')))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const detectInput = profiles.map((p) => ({ id: p.id, detect: p.detect }));

  const served = new Map();
  const blocked = [];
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
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(mwai|data|blob|devtools|about|chrome):/.test(details.url);
    if (!ok) { try { blocked.push(new URL(details.url).host); } catch { blocked.push('unparsable'); } }
    cb({ cancel: !ok });
  });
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

  // 語料：去重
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
    const rec = { n, kind: item.kind, file: item.file, sha: item.sha, bytes: item.bytes, ok: false };
    const t0 = Date.now();
    try {
      const src = fs.readFileSync(item.file, 'utf8');
      const dir = path.dirname(item.file);
      const stat = lib.parseStatic(src);
      rec.roundTripIdentical = lib.roundTripIdentical(src);
      rec.hasShadowTemplate = /shadowrootmode/i.test(src);

      // 第一次：原樣載入，取結構簽章與被封鎖的對外連線
      blocked.length = 0;
      await load(n, 'raw', src, dir);
      rec.rawSig = await wc.executeJavaScript(`(${pageSignature.toString()})()`);
      const hosts = {};
      for (const h of blocked) hosts[h] = (hosts[h] || 0) + 1;
      rec.blockedHosts = hosts;

      // 第二次：加上識別屬性後載入，比對兩棵樹
      await load(n, 'inst', lib.instrument(src, stat.nodes), dir);
      const live = await wc.executeJavaScript(`(${pageExtract.toString()})()`);
      rec.instSig = live.sig;
      rec.visibility = live.visibility;
      rec.instrumentationNeutral = rec.rawSig === rec.instSig;
      rec.profile = await wc.executeJavaScript(`(${pageDetect.toString()})(${JSON.stringify(detectInput)})`);
      rec.cmp = lib.compare(stat.nodes, live.els);
      rec.volatile = lib.volatileCoverage(rec.cmp, profileById.get(rec.profile));

      // 修改測試：頁面上即時套用，並在隔離環境做選取測試
      const targets = lib.pickTargets(stat.nodes, live.els);
      rec.targets = targets;
      if (targets.length) {
        const sids = targets.map((t) => t.sid);
        rec.liveApply = await wc.executeJavaScript(applyCode(sids, TARGET_COLOR));
        rec.hit = [];
        for (const t of targets) {
          if (t.kind === 'hidden') continue;
          if (t.kind === 'shadow' && !t.wasVisible) await wc.executeJavaScript(revealCode(t.sid));
          const res = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: hitTestCode(t.sid) }]);
          rec.hit.push({ kind: t.kind, sid: t.sid, ...res });
        }

        // 翻三頁之後再比一次：翻頁器會不會重畫內容、讓識別屬性消失或重複
        for (let k = 0; k < 3; k += 1) {
          await wc.executeJavaScript(`(() => {
            const init = { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39, bubbles: true, cancelable: true };
            (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', init));
            (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keyup', init));
          })()`);
          await sleep(250);
        }
        const liveNav = await wc.executeJavaScript(`(${pageExtract.toString()})()`);
        const c2 = lib.compare(stat.nodes, liveNav.els);
        const navKey = (c) => JSON.stringify([c.classAdded, c.textChanged, c.styleProps.display || 0, c.styleProps.transform || 0, c.styleProps.width || 0]);
        rec.afterNav = { matched: c2.matched, removed: c2.removed, cloned: c2.cloned, created: c2.created, moved: c2.moved, pathMismatch: c2.pathMismatch, textChanged: c2.textChanged, changed: navKey(c2) !== navKey(rec.cmp) };

        // 把同樣的修改只寫回來源文字的那一處，重新解析確認沒有動到別的地方
        let patched = src;
        const ordered = [...targets].sort((a, b) => stat.nodes[b.sid].node.sourceCodeLocation.startTag.startOffset - stat.nodes[a.sid].node.sourceCodeLocation.startTag.startOffset);
        for (const t of ordered) patched = lib.patchStyle(patched, stat.nodes[t.sid], 'color', TARGET_COLOR);
        rec.bytesAdded = Buffer.byteLength(patched) - Buffer.byteLength(src);
        const verdict = lib.verifyPatch(stat.nodes, patched, sids);
        rec.patchOnlyTargets = verdict.ok;
        if (!verdict.ok) rec.patchReason = verdict.reason;

        // 第三次：載入修補後的檔案，確認修改還在、結構沒有變
        if (verdict.ok) {
          await load(n, 'patched', lib.instrument(patched, verdict.nodes), dir);
          rec.patchedSig = await wc.executeJavaScript(`(${pageSignature.toString()})()`);
          rec.reloadSigSame = rec.patchedSig === rec.instSig;
          rec.reloadApply = await wc.executeJavaScript(readBackCode(sids, TARGET_COLOR));
        }
      }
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
