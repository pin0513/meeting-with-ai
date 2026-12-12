// 免安裝版（zip）：node tools/build-dist.mjs win|mac。在 macOS 上兩個都能打（Windows 版不用 Wine）。
// 不附帶 Claude 執行檔（用使用者自己裝的 Claude Code，docs/20）；打完檢查 zip 裡該有的檔都在、app 目錄最上層只有白名單裡的、
// 沒有任何平台的 Claude 執行檔、沒有只對打包那台有用的原生元件。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGETS = {
  win: { builder: ['--win', 'zip', '--x64'], zipHas: 'win', app: 'MeetingWithAI.exe' },
  mac: { builder: ['--mac', 'zip', '--arm64'], zipHas: 'arm64-mac', app: 'MeetingWithAI.app/Contents/MacOS/MeetingWithAI' },
};
const which = process.argv[2];
const T = TARGETS[which];
if (!T) { console.error('用法：node tools/build-dist.mjs win|mac'); process.exit(2); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';
const npm = shell ? 'npm.cmd' : 'npm';
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell });

// macOS arm64 在 Apple Silicon 上打：直接用 node_modules 裡同版本的 Electron，不再下載一次
const local = which === 'mac' && process.platform === 'darwin' && process.arch === 'arm64' ? ['-c.electronDist=node_modules/electron/dist'] : [];
run(npm, ['exec', '--', 'electron-builder', ...T.builder, '--publish', 'never', ...local]);

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const zip = fs.readdirSync(path.join(ROOT, 'dist')).find((f) => f === `MeetingWithAI-${version}-${T.zipHas}.zip`);
if (!zip) throw new Error(`dist/ 裡沒有 MeetingWithAI-${version}-${T.zipHas}.zip`);
const list = execFileSync('unzip', ['-l', path.join(ROOT, 'dist', zip)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
for (const need of [T.app, 'shell-electron/main.mjs', 'claude-agent-acp/dist/index.js', 'pdfjs-dist/build/pdf.mjs', 'specs/schemas']) {
  if (!list.includes(need)) throw new Error(`zip 裡缺 ${need}`);
}
// app 目錄最上層只能有這幾樣（electron-builder 的 files 寫錯時會把整個 repo 帶進去，含 local/ 的禁字清單）
const ALLOWED = new Set(['package.json', 'LICENSE', 'packages', 'specs', 'node_modules']);
const extra = [...new Set([...list.matchAll(/(?:resources|Resources)\/app\/([^/\s]+)/g)].map((m) => m[1]))].filter((x) => !ALLOWED.has(x));
if (extra.length) throw new Error(`zip 的 app 目錄帶了不該帶的東西：${extra.join('、')}`);
if (/claude-agent-sdk-[a-z0-9]+-[a-z0-9]+\//.test(list)) throw new Error('zip 裡有 Claude 執行檔：app 不附帶（docs/20）');
if (/node_modules\/@napi-rs\//.test(list)) throw new Error('zip 裡有 @napi-rs 原生元件：用不到，而且只對打包那台的平台');
// SHA-256 檔：裝好的 Mac app 從 GitHub 抓新版時核對用（packages/shell-electron/src/updater.mjs；沒有這個檔就不下載），發版時和 zip 一起上傳
const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'dist', zip))).digest('hex');
fs.writeFileSync(path.join(ROOT, 'dist', `${zip}.sha256`), `${sha}  ${zip}\n`);
console.log(`SHA-256：dist/${zip}.sha256（${sha.slice(0, 12)}…）`);
console.log(`完成：dist/${zip}（${(fs.statSync(path.join(ROOT, 'dist', zip)).size / 1048576).toFixed(0)} MB）`);
