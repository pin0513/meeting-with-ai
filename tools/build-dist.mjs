// 免安裝版（zip）：node tools/build-dist.mjs win|mac。在 macOS 上兩個都能打（Windows 版不用 Wine）。
// npm 只會裝「這台電腦」平台的 Claude 執行檔，所以先把目標平台那一份（@anthropic-ai/claude-agent-sdk-<平台>，
// 版本與 claude-agent-sdk 相同）下載解開到 node_modules，再交給 electron-builder；打完檢查壓縮檔裡該有的檔都在、
// 沒混進其他平台的執行檔。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGETS = {
  win: { pkg: 'win32-x64', bin: 'claude.exe', builder: ['--win', 'zip', '--x64'], zipHas: 'win', app: 'MeetingWithAI.exe' },
  mac: { pkg: 'darwin-arm64', bin: 'claude', builder: ['--mac', 'zip', '--arm64'], zipHas: 'arm64-mac', app: 'MeetingWithAI.app/Contents/MacOS/MeetingWithAI' },
};
const which = process.argv[2];
const T = TARGETS[which];
if (!T) { console.error('用法：node tools/build-dist.mjs win|mac'); process.exit(2); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(ROOT, 'node_modules', '@anthropic-ai');
const shell = process.platform === 'win32';
const npm = shell ? 'npm.cmd' : 'npm';
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell });
const ver = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch { return null; } };

const sdkVer = ver(path.join(NM, 'claude-agent-sdk'));
const binDir = path.join(NM, `claude-agent-sdk-${T.pkg}`);
if (ver(binDir) !== sdkVer) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-dist-'));
  console.log(`下載 ${T.pkg} 的 Claude 執行檔 ${sdkVer}（目前 ${ver(binDir) || '沒有'}）`);
  const tgz = execFileSync(npm, ['pack', `@anthropic-ai/claude-agent-sdk-${T.pkg}@${sdkVer}`, '--pack-destination', tmp, '--silent'], { cwd: ROOT, encoding: 'utf8', shell }).trim().split('\n').at(-1);
  fs.rmSync(binDir, { recursive: true, force: true });
  fs.mkdirSync(binDir, { recursive: true });
  run('tar', ['-xzf', path.join(tmp, tgz), '-C', binDir, '--strip-components=1']);
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!fs.existsSync(path.join(binDir, T.bin))) throw new Error(`找不到 ${path.join(binDir, T.bin)}`);

// macOS arm64 在 Apple Silicon 上打：直接用 node_modules 裡同版本的 Electron，不再下載一次
const local = which === 'mac' && process.platform === 'darwin' && process.arch === 'arm64' ? ['-c.electronDist=node_modules/electron/dist'] : [];
run(npm, ['exec', '--', 'electron-builder', ...T.builder, '--publish', 'never', ...local]);

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const zip = fs.readdirSync(path.join(ROOT, 'dist')).find((f) => f === `MeetingWithAI-${version}-${T.zipHas}.zip`);
if (!zip) throw new Error(`dist/ 裡沒有 MeetingWithAI-${version}-${T.zipHas}.zip`);
const list = execFileSync('unzip', ['-l', path.join(ROOT, 'dist', zip)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
for (const need of [T.app, `claude-agent-sdk-${T.pkg}/${T.bin}`, 'shell-electron/main.mjs', 'claude-agent-acp/dist/index.js', 'pdfjs-dist/build/pdf.mjs', 'specs/schemas']) {
  if (!list.includes(need)) throw new Error(`zip 裡缺 ${need}`);
}
// app 目錄最上層只能有這幾樣（electron-builder 的 files 寫錯時會把整個 repo 帶進去，含 local/ 的禁字清單）
const ALLOWED = new Set(['package.json', 'LICENSE', 'packages', 'specs', 'node_modules']);
const extra = [...new Set([...list.matchAll(/(?:resources|Resources)\/app\/([^/\s]+)/g)].map((m) => m[1]))].filter((x) => !ALLOWED.has(x));
if (extra.length) throw new Error(`zip 的 app 目錄帶了不該帶的東西：${extra.join('、')}`);
const other = Object.values(TARGETS).map((x) => x.pkg).filter((p) => p !== T.pkg).concat('linux-');
if (other.some((p) => list.includes(`claude-agent-sdk-${p}`))) throw new Error('zip 裡混進了其他平台的 Claude 執行檔');
console.log(`完成：dist/${zip}（${(fs.statSync(path.join(ROOT, 'dist', zip)).size / 1048576).toFixed(0)} MB）`);
