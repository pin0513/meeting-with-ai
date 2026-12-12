// Mac app 的更新（2026-12-12 Paul：「開著 app 的時候也要能支援更新：本地發佈後的檔案更新、抓 GitHub 新版的自動更新」）。
// 兩個來源都先放進「更新區」（<家目錄>/MeetingWithAI/updates/MeetingWithAI.app ＋ staged.json），開著的 app 看到就提示重新啟動；
// 套用由一支背景 shell 做：等 app 結束 → 換掉安裝位置的 .app →（要的話）重新打開。app 結束時有新版也會換上。
//   本地發佈：tools/install-mac-app.mjs（app 開著時放進更新區，沒開就直接換）
//   GitHub：checkGithub() 抓 Releases latest，版本比目前新才下載 zip、核對 .sha256、解開後放進更新區
// 不用 electron-updater：它在 macOS 靠 Squirrel.Mac，app 要簽章（docs/20 Q3：第一版不簽）。
// 這支不 import electron，單元測試直接跑（test/updater.test.mjs）。
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const APP_NAME = 'MeetingWithAI.app';
export const STAMP = 'Contents/Resources/mwai-build.json';
export const EXE = 'Contents/MacOS/MeetingWithAI';
export const updateDir = (home) => path.join(home, 'MeetingWithAI', 'updates');

// x.y.z 比大小（前面的 v 去掉；非數字段當 0）
export function cmpVersion(a, b) {
  const p = (v) => String(v ?? '').replace(/^v/, '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return Math.sign(d); }
  return 0;
}

// 執行檔路徑 → 所在的 .app（不是從 .app 跑的，例如開發時的 node_modules/electron，就回 null：不做更新）
export function bundleOf(execPath) {
  const m = String(execPath).match(/^(.*?\.app)\/Contents\/MacOS\/[^/]+$/);
  return m && !m[1].includes('/node_modules/') ? m[1] : null;
}

export function readStamp(app) {
  try { return JSON.parse(fs.readFileSync(path.join(app, STAMP), 'utf8')); } catch { return null; }
}

// 更新區裡有沒有準備好的新版。staged.json 最後才寫，有它才算放好（放到一半被中斷的不算）
export function staged(dir) {
  const app = path.join(dir, APP_NAME);
  let info;
  try { info = JSON.parse(fs.readFileSync(path.join(dir, 'staged.json'), 'utf8')); } catch { return null; }
  if (!fs.existsSync(path.join(app, EXE))) return null;
  return { app, info };
}

// 放好的版本要不要換：GitHub 來的看版本號；本地發佈的版本號常常一樣，看 commit 或打包時間不同
export function isNewer(info, running) {
  if (!info) return false;
  const v = cmpVersion(info.version, running?.version);
  if (v !== 0) return v > 0;
  if (info.source === 'github') return false;
  return (info.commit ?? null) !== (running?.commit ?? null) || (info.built_at ?? null) !== (running?.built_at ?? null);
}

// 把一份 .app 放進更新區：先複製到暫存名，再改名，最後寫 staged.json
export function stageApp(srcApp, dir, info) {
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'staged.json'), { force: true });
  const tmp = path.join(dir, `.${APP_NAME}.tmp`);
  const dst = path.join(dir, APP_NAME);
  fs.rmSync(tmp, { recursive: true, force: true });
  execFileSync('ditto', [srcApp, tmp]);
  // GitHub 的 zip 沒有 mwai-build.json：補上，裝上去之後 post-commit 的 --if-installed 認得出這是裝過的 app
  if (!fs.existsSync(path.join(tmp, STAMP))) fs.writeFileSync(path.join(tmp, STAMP), JSON.stringify({ version: info.version, commit: info.commit ?? null, source: info.source, built_at: info.built_at ?? null }, null, 2) + '\n');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.renameSync(tmp, dst);
  fs.writeFileSync(path.join(dir, 'staged.json'), JSON.stringify(info, null, 2) + '\n');
  return { app: dst, info };
}

export function clearStaged(dir) {
  fs.rmSync(path.join(dir, 'staged.json'), { force: true });
  fs.rmSync(path.join(dir, APP_NAME), { recursive: true, force: true });
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// 套用新版的 shell：等 pid 結束（最多 60 秒）→ 複製成 dest.new → 換掉 dest → 清掉更新區 →（relaunch）重新打開。
// 失敗時不動原本的 app，紀錄寫進 log
export function applyScript({ dir, dest, pid, relaunch = false, openCmd = 'open' }) {
  const src = path.join(dir, APP_NAME);
  return [
    'i=0',
    `while kill -0 ${Number(pid)} 2>/dev/null; do i=$((i+1)); [ $i -gt 600 ] && { echo "app 60 秒內沒有結束，這次不換"; exit 1; }; sleep 0.1; done`,
    `rm -rf ${q(`${dest}.new`)}`,
    `ditto ${q(src)} ${q(`${dest}.new`)} || { echo "複製新版失敗"; exit 1; }`,
    `rm -rf ${q(dest)} && mv ${q(`${dest}.new`)} ${q(dest)} || { echo "換上新版失敗"; exit 1; }`,
    `rm -f ${q(path.join(dir, 'staged.json'))}; rm -rf ${q(src)}`,
    `echo "已換上新版：${dest.replace(/"/g, '')}"`,
    relaunch ? `${openCmd} ${q(dest)}` : ':',
  ].join('\n');
}

export function spawnApply(opts) {
  const out = opts.log ? fs.openSync(opts.log, 'a') : 'ignore';
  const child = spawn('/bin/sh', ['-c', applyScript(opts)], { detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return child.pid;
}

// GitHub Releases latest：版本比 current 新、有這個平台的 zip 與它的 .sha256 → 下載、核對、解開、放進更新區。
// 回傳 { status: 'latest' | 'staged' | 'already-staged', version }；網路或核對失敗一律丟錯（不當成「已是最新」）
export async function checkGithub({ repo, current, dir, arch = 'arm64', fetchImpl = fetch, api = 'https://api.github.com' }) {
  const res = await fetchImpl(`${api}/repos/${repo}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'MeetingWithAI-updater' } });
  if (!res.ok) throw new Error(`查 GitHub 新版失敗：HTTP ${res.status}`);
  const rel = await res.json();
  const version = String(rel.tag_name ?? '').replace(/^v/, '');
  if (!version || cmpVersion(version, current) <= 0) return { status: 'latest', version };
  const have = staged(dir);
  if (have && have.info.source === 'github' && cmpVersion(have.info.version, version) === 0) return { status: 'already-staged', version };
  const zipName = `MeetingWithAI-${version}-${arch}-mac.zip`;
  const zip = (rel.assets ?? []).find((a) => a.name === zipName);
  const sum = (rel.assets ?? []).find((a) => a.name === `${zipName}.sha256`);
  if (!zip) throw new Error(`v${version} 沒有 ${zipName}`);
  if (!sum) throw new Error(`v${version} 沒有 ${zipName}.sha256，不下載沒辦法核對的檔`);
  const get = async (url) => { const r = await fetchImpl(url, { headers: { accept: 'application/octet-stream', 'user-agent': 'MeetingWithAI-updater' } }); if (!r.ok) throw new Error(`下載 ${url} 失敗：HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const want = (await get(sum.browser_download_url)).toString('utf8').trim().split(/\s+/)[0].toLowerCase();
  const buf = await get(zip.browser_download_url);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error(`${zipName} 的 SHA-256 對不上（下載 ${got.slice(0, 12)}…，應為 ${want.slice(0, 12)}…）`);
  fs.mkdirSync(dir, { recursive: true });
  const work = path.join(dir, '.download');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work);
  try {
    const zipPath = path.join(work, zipName);
    fs.writeFileSync(zipPath, buf);
    execFileSync('ditto', ['-x', '-k', zipPath, path.join(work, 'x')]);
    const app = path.join(work, 'x', APP_NAME);
    if (!fs.existsSync(path.join(app, EXE))) throw new Error(`${zipName} 裡沒有 ${APP_NAME}/${EXE}`);
    stageApp(app, dir, { version, source: 'github', commit: rel.tag_name, built_at: rel.published_at ?? null, url: rel.html_url ?? null });
    return { status: 'staged', version };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

// 切回 app 時要不要跳「有新版」（2026-12-12 Paul：「切回 app，若有小版更新，就提示用戶」）：
// 有準備好的新版、不在台上（純播放、全螢幕時不打斷）、這一版按過「稍後」的話隔 snoozeMs 才再問
export function shouldPrompt({ ready, quiet = false, snoozed = null, now = Date.now(), snoozeMs = 3600 * 1000 }) {
  if (!ready || quiet) return false;
  const key = JSON.stringify([ready.version, ready.commit, ready.built_at]);
  return !(snoozed && snoozed.key === key && now - snoozed.at < snoozeMs);
}
export const promptKey = (info) => JSON.stringify([info.version, info.commit, info.built_at]);
// 切回 app 時多久查一次 GitHub（GitHub 未登入的 API 每小時 60 次）
export const RECHECK_ON_ACTIVATE_MS = 10 * 60 * 1000;
