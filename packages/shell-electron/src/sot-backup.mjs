// SOT 備份（docs/18 第 2 階段）：工作目錄的 sot/ 放使用者原檔的一份備份。
// HTML：主檔＋簡報實際請求過的本機檔（圖片、樣式、字型、script），保留相對於原檔目錄的路徑（P2）；PDF：原檔本身。
// 原檔不見時：先在原本的目錄、上一層、「下載」找同名且內容相同的檔（搬家），找不到才改用備份。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SOT_DIR = 'sot';
const MANIFEST = 'sot.json';
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sotDir = (wsDir) => path.join(wsDir, SOT_DIR);
export const readSotManifest = (wsDir) => { try { return JSON.parse(fs.readFileSync(path.join(sotDir(wsDir), MANIFEST), 'utf8')); } catch { return null; } };
const writeManifest = (wsDir, m) => {
  const f = path.join(sotDir(wsDir), MANIFEST);
  fs.writeFileSync(`${f}.tmp`, `${JSON.stringify(m, null, 2)}\n`);
  fs.renameSync(`${f}.tmp`, f);
};
const inside = (dir, p) => { const r = path.relative(dir, p); return Boolean(r) && !r.startsWith('..') && !path.isAbsolute(r); };
// 內容不同（大小或修改時間不同）才複製；先寫暫存檔再改名，複製到一半不會留下壞檔
function copyIfChanged(from, to) {
  const s = fs.statSync(from);
  if (fs.existsSync(to)) { const t = fs.statSync(to); if (t.size === s.size && Math.abs(t.mtimeMs - s.mtimeMs) < 1) return false; } // 修改時間寫回再讀出會有浮點誤差：1 毫秒內算相同
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, `${to}.tmp`);
  fs.utimesSync(`${to}.tmp`, s.atimeMs / 1000, s.mtimeMs / 1000); // 傳秒數（含小數），不經過只有整數毫秒的 Date
  fs.renameSync(`${to}.tmp`, to);
  return true;
}

// 備份主檔（HTML 或 PDF）。備份本身被當成來源時（用備份的狀態）不動
export function backupMain(wsDir, srcPath) {
  const dir = sotDir(wsDir);
  if (inside(dir, srcPath)) return readSotManifest(wsDir);
  const name = path.basename(srcPath);
  copyIfChanged(srcPath, path.join(dir, name));
  const old = readSotManifest(wsDir);
  // 主檔換了名字（另存成原檔、重新指定）：舊主檔的備份移掉；附屬檔是相對於原檔目錄的路徑，清單保留
  if (old?.main && old.main !== name) fs.rmSync(path.join(dir, old.main), { force: true });
  const m = { main: name, sha256: sha(srcPath), source: srcPath, files: old?.files ?? [], updated: new Date().toISOString() };
  writeManifest(wsDir, m);
  return m;
}

// 記下簡報請求過的本機檔並備份（P2）。只收原檔目錄裡的檔：路徑或實際位置（符號連結）在目錄外的一律不收（S5）
export function backupAsset(wsDir, sourceDir, file) {
  const dir = sotDir(wsDir);
  if (path.resolve(sourceDir) === dir || !inside(sourceDir, file)) return false;
  let real;
  try { real = fs.realpathSync(file); } catch { return false; }
  if (!inside(fs.realpathSync(sourceDir), real) || !fs.statSync(real).isFile()) return false;
  const rel = path.relative(sourceDir, file).split(path.sep).join('/');
  const m = readSotManifest(wsDir);
  if (!m || rel === MANIFEST) return false;
  const copied = copyIfChanged(real, path.join(dir, rel));
  if (!m.files.includes(rel)) { m.files.push(rel); m.files.sort(); writeManifest(wsDir, m); }
  return copied;
}

export const backupPathOf = (wsDir) => { const m = readSotManifest(wsDir); return m ? path.join(sotDir(wsDir), m.main) : null; };

// 原檔不見時找回（docs/18「原檔不見時」第 1、2 步）：
// { how: 'moved', path }：在原本的目錄、上一層、下載找到同名且內容與備份相同的檔；{ how: 'backup', path }：改用備份；null：連備份都沒有
export function recoverSource(wsDir, original, { downloads = path.join(os.homedir(), 'Downloads') } = {}) {
  const m = readSotManifest(wsDir);
  if (!m) return null;
  const name = path.basename(original);
  const dirs = [...new Set([path.dirname(original), path.dirname(path.dirname(original)), downloads])];
  for (const d of dirs) {
    const p = path.join(d, name);
    try { if (fs.statSync(p).isFile() && sha(p) === m.sha256) return { how: 'moved', path: p }; } catch { /* 沒有這個檔 */ }
  }
  const b = path.join(sotDir(wsDir), m.main);
  return fs.existsSync(b) ? { how: 'backup', path: b } : null;
}
