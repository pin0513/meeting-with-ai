#!/usr/bin/env node
// 把目前的程式打成 Mac app 裝進 /Applications（寫不進去就裝到 ~/Applications），從 Spotlight、Launchpad 叫得起來。
//   npm run app:install              打包 → app 沒開就直接換上；開著就放進更新區，app 跳通知請你重新啟動（結束 app 時也會換上）→ 用新的那份跑一次冒煙
//   node tools/install-mac-app.mjs --if-installed
//                                    給 .githooks/post-commit 用：只有這台機器用 app:install 裝過時才更新（看 app 裡的 mwai-build.json），
//                                    其他人 clone 下來不會被裝東西。2026-12-12 Paul：「一有新版，你一併要更新我的 app」
// 只支援 Apple Silicon 的 macOS（和 dist:mac 一樣打 arm64）。不簽章：本機打的 app 沒有隔離屬性，Gatekeeper 不擋。
// 同時有兩次 commit 觸發時，後來的那次只留記號，正在跑的那次做完會再打一次最新的。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateDir, stageApp, clearStaged } from '../packages/shell-electron/src/updater.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = 'MeetingWithAI.app';
const STAMP = 'Contents/Resources/mwai-build.json';
const LOCK = path.join(ROOT, 'dist', '.app-install.lock');
const AGAIN = path.join(ROOT, 'dist', '.app-install.again');
const ifInstalled = process.argv.includes('--if-installed');
const say = (m) => console.log(`[app:install ${new Date().toISOString().slice(11, 19)}] ${m}`);

if (process.platform !== 'darwin' || process.arch !== 'arm64') { say('只支援 Apple Silicon 的 macOS，略過'); process.exit(ifInstalled ? 0 : 2); }

const writable = (d) => { try { fs.accessSync(d, fs.constants.W_OK); return true; } catch { return false; } };
const candidates = ['/Applications', path.join(os.homedir(), 'Applications')];
const installedAt = () => candidates.map((d) => path.join(d, APP)).find((p) => fs.existsSync(path.join(p, STAMP)));
const target = () => installedAt() ?? path.join(writable(candidates[0]) ? candidates[0] : candidates[1], APP);

if (ifInstalled && !installedAt()) process.exit(0); // 沒用 app:install 裝過：什麼都不做

// 同一時間只跑一個；後到的留記號給正在跑的那個
fs.mkdirSync(path.dirname(LOCK), { recursive: true });
try { fs.mkdirSync(LOCK); } catch {
  const pid = Number(fs.readFileSync(path.join(LOCK, 'pid'), 'utf8').trim() || 0);
  let alive = false; try { process.kill(pid, 0); alive = true; } catch { /* 前一次被中斷，鎖是殘留的 */ }
  if (alive) { fs.writeFileSync(AGAIN, ''); say(`另一次安裝（pid ${pid}）正在跑，它做完會再裝一次最新的`); process.exit(0); }
  fs.rmSync(LOCK, { recursive: true, force: true }); fs.mkdirSync(LOCK);
}
fs.writeFileSync(path.join(LOCK, 'pid'), String(process.pid));
const unlock = () => fs.rmSync(LOCK, { recursive: true, force: true });

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const running = (app) => spawnSync('pgrep', ['-f', path.join(app, 'Contents/MacOS/')]).status === 0;

function buildOnce() {
  fs.rmSync(AGAIN, { force: true });
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const stamp = { version, commit: git('rev-parse', '--short', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: git('status', '--porcelain', '--untracked-files=no') !== '', built_at: new Date().toISOString() };
  say(`打包 v${stamp.version}（${stamp.branch} ${stamp.commit}${stamp.dirty ? '，含未提交的改動' : ''}）`);
  // dir：只產生 .app、不壓 zip；用 node_modules 裡同版本的 Electron，不再下載
  const b = spawnSync('npm', ['exec', '--', 'electron-builder', '--mac', 'dir', '--arm64', '--publish', 'never', '-c.electronDist=node_modules/electron/dist'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (b.status !== 0) throw new Error(`electron-builder 失敗：\n${(b.stdout + b.stderr).slice(-3000)}`);
  const built = path.join(ROOT, 'dist', 'mac-arm64', APP);
  for (const need of ['Contents/MacOS/MeetingWithAI', 'Contents/Resources/app/packages/shell-electron/main.mjs', 'Contents/Resources/icon.icns']) {
    if (!fs.existsSync(path.join(built, need))) throw new Error(`打出來的 app 缺 ${need}`);
  }
  // app 目錄最上層只能有白名單裡的（和 build-dist.mjs 同一條：files 寫錯會把 local/、.claude/ 帶進去）
  const extra = fs.readdirSync(path.join(built, 'Contents/Resources/app')).filter((x) => !['package.json', 'LICENSE', 'packages', 'specs', 'node_modules'].includes(x));
  if (extra.length) throw new Error(`app 目錄帶了不該帶的東西：${extra.join('、')}`);
  fs.writeFileSync(path.join(built, STAMP), JSON.stringify(stamp, null, 2) + '\n');
  return { built, stamp };
}

function install(built, stamp) {
  const dest = target();
  const dir = updateDir(os.homedir());
  if (running(dest)) {
    // 開著的 app 每 10 秒看一次更新區：跳通知「重新啟動並更新」，沒按的話結束 app 時換上（src/updater.mjs）
    stageApp(built, dir, { ...stamp, source: 'local' });
    say(`${dest} 正在執行：新版放進更新區（${dir}），app 會跳通知請你重新啟動；不按的話結束 app 時自動換上`);
    return { dest, staged: true };
  }
  const tmp = `${dest}.new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  execFileSync('ditto', [built, tmp]);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  clearStaged(dir); // 更新區裡比較舊的那份用不到了
  spawnSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', dest]); // 讓 Spotlight、Launchpad 馬上認得
  return { dest, staged: false };
}

// 用裝好的 app 本身跑一次冒煙：開一份合成簡報、側欄量得到頁數，確認裝上去的 app 叫得起來
function smoke(dest) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-appinstall-'));
  try {
    const deck = path.join(tmp, 'deck.html');
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/abs-frame-3p.html'), deck);
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([{ eval: { name: 'pages', panel: 'document.title' } }]));
    const out = path.join(tmp, 'out.json');
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(dest, 'Contents/MacOS/MeetingWithAI'), ['--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', deck], { env, encoding: 'utf8', timeout: 90000 });
    const res = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
    if (r.status !== 0 || !res?.ok) throw new Error(`裝好的 app 冒煙失敗（exit ${r.status}）：${res?.error ?? (r.stderr || '').slice(-1500)}`);
    return res.steps.find((s) => s.step === 'eval')?.page ?? null;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

try {
  do {
    const { built, stamp } = buildOnce();
    const { dest, staged: wasStaged } = install(built, stamp);
    const app = wasStaged ? path.join(updateDir(os.homedir()), APP) : dest;
    const page = smoke(app); // 放進更新區的那份也跑：確認換上去之後開得起來
    const got = JSON.parse(fs.readFileSync(path.join(app, STAMP), 'utf8'));
    say(`完成：${wasStaged ? `更新區（等 app 重新啟動換上 ${dest}）` : dest}　v${got.version} ${got.branch} ${got.commit}${got.dirty ? '（含未提交的改動）' : ''}；冒煙開得起來（第 ${page} 頁）`);
    if (got.commit !== stamp.commit || got.built_at !== stamp.built_at) throw new Error('裝上去的版本和剛打的不一樣');
  } while (fs.existsSync(AGAIN));
} catch (e) {
  say(`失敗：${e.message}`);
  process.exitCode = 1;
} finally { unlock(); }
