// PDF 匯入（docs/15）：來源檔（SOT）→ imports/<名稱>-<雜湊>/ 底下的 deck.html、pages/NNN.png、sot-map.json。
// 來源檔的 hash 跟對照檔記的一樣就直接用上次的結果；不一樣就重新轉換，並逐頁比對新舊版寫進對照檔的 last_change。
// 一次只轉一份（離屏視窗與 IPC 管道共用）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOT_MAP_SCHEMA, STAGE, buildPdfDeck, diffPages, fileSha256, importDirFor, pageEntry, readSotMap } from './pdf-kit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PDFJS_VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, '../../../node_modules/pdfjs-dist/package.json'), 'utf8')).version; } catch { return null; } })();
let queue = Promise.resolve();

const writeAtomic = (f, data) => { const t = `${f}.tmp-${process.pid}`; fs.writeFileSync(t, data); fs.renameSync(t, f); };

function renderPdf({ pdfPath, electron, onProgress }) {
  const { BrowserWindow, ipcMain } = electron;
  return new Promise((resolve, reject) => {
    const pages = [];
    const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { preload: path.join(HERE, 'pdf-import-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: false } });
    const own = (e) => e.sender === win.webContents;
    const off = () => { for (const ch of ['pdf:job', 'pdf:page', 'pdf:done', 'pdf:fail']) ipcMain.removeHandler(ch); if (!win.isDestroyed()) win.destroy(); };
    ipcMain.handle('pdf:job', (e) => (own(e) ? { data: new Uint8Array(fs.readFileSync(pdfPath)), stage: STAGE, density: 1.5 } : null));
    ipcMain.handle('pdf:page', (e, p) => { if (own(e)) { pages.push(p); onProgress?.(p.index, p.count); } });
    ipcMain.handle('pdf:done', (e) => { if (own(e)) { off(); resolve(pages.sort((a, b) => a.index - b.index)); } });
    ipcMain.handle('pdf:fail', (e, message) => { if (own(e)) { off(); reject(new Error(`PDF 轉換失敗：${message}`)); } });
    win.webContents.on('render-process-gone', () => { off(); reject(new Error('PDF 轉換的視窗意外結束')); });
    win.loadFile(path.join(HERE, 'pdf-import.html')).catch((e) => { off(); reject(e); });
  });
}

export function importPdf({ pdfPath, root, dir: fixedDir = null, electron, onProgress }) {
  const job = queue.then(async () => {
    const real = fs.realpathSync(pdfPath);
    const dir = fixedDir ?? importDirFor(root, real); // 工作目錄已經有轉檔就沿用那個資料夾（原檔搬家也不重轉，docs/18）
    const deckPath = path.join(dir, 'deck.html');
    const sha = fileSha256(real);
    const old = readSotMap(dir);
    if (old && old.source?.sha256 === sha && fs.existsSync(deckPath)) return { dir, deckPath, map: old, reused: true };
    const rendered = await renderPdf({ pdfPath: real, electron, onProgress });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    const pages = [];
    const keep = new Set();
    for (const p of rendered) {
      const name = `pages/${String(p.index).padStart(3, '0')}.png`;
      const png = Buffer.from(p.png.split(',')[1], 'base64');
      writeAtomic(path.join(dir, name), png);
      keep.add(path.basename(name));
      pages.push({ ...p, img: name, entry: pageEntry({ index: p.index, img: name, pngBytes: png, items: p.items }) });
    }
    for (const f of fs.readdirSync(path.join(dir, 'pages'))) if (!keep.has(f)) fs.rmSync(path.join(dir, 'pages', f), { force: true });
    const title = path.basename(real, path.extname(real));
    writeAtomic(deckPath, buildPdfDeck({ title, pages }));
    const entries = pages.map((p) => p.entry);
    const map = {
      schema: SOT_MAP_SCHEMA,
      source: { path: real, kind: 'pdf', sha256: sha, mtime_ms: fs.statSync(real).mtimeMs, page_count: entries.length },
      converter: { name: 'pdf.js', version: PDFJS_VERSION, density: 1.5, stage: STAGE },
      generated: { deck: 'deck.html', deck_sha256: fileSha256(deckPath), at: new Date().toISOString() },
      pages: entries,
      last_change: old?.pages ? { from_sha256: old.source.sha256, at: new Date().toISOString(), ...diffPages(old.pages, entries) } : null,
    };
    writeAtomic(path.join(dir, 'sot-map.json'), `${JSON.stringify(map, null, 2)}\n`);
    return { dir, deckPath, map, reused: false };
  });
  queue = job.catch(() => {});
  return job;
}
