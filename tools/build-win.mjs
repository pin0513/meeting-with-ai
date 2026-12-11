// Windows x64 免安裝版（zip）：在 macOS 或 Linux 上也能打。
// npm 只會裝「這台電腦」平台的 Claude 執行檔，所以先把 Windows 版（@anthropic-ai/claude-agent-sdk-win32-x64，
// 版本與 claude-agent-sdk 相同）下載解開到 node_modules，再交給 electron-builder；打完檢查壓縮檔裡兩個 exe 都在。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(ROOT, 'node_modules', '@anthropic-ai');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...opts });

const sdkVer = JSON.parse(fs.readFileSync(path.join(NM, 'claude-agent-sdk', 'package.json'), 'utf8')).version;
const winDir = path.join(NM, 'claude-agent-sdk-win32-x64');
const have = fs.existsSync(path.join(winDir, 'package.json')) && JSON.parse(fs.readFileSync(path.join(winDir, 'package.json'), 'utf8')).version;
if (have !== sdkVer) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-win-'));
  console.log(`下載 Windows 版 Claude 執行檔 ${sdkVer}（目前 ${have || '沒有'}）`);
  const tgz = execFileSync(npm, ['pack', `@anthropic-ai/claude-agent-sdk-win32-x64@${sdkVer}`, '--pack-destination', tmp, '--silent'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' }).trim().split('\n').at(-1);
  fs.rmSync(winDir, { recursive: true, force: true });
  fs.mkdirSync(winDir, { recursive: true });
  run('tar', ['-xzf', path.join(tmp, tgz), '-C', winDir, '--strip-components=1']);
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!fs.existsSync(path.join(winDir, 'claude.exe'))) throw new Error(`解開後找不到 ${path.join(winDir, 'claude.exe')}`);

run(npm, ['exec', '--', 'electron-builder', '--win', 'zip', '--x64', '--publish', 'never']);

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const zip = fs.readdirSync(path.join(ROOT, 'dist')).find((f) => f.endsWith('.zip') && f.includes(version) && f.includes('win'));
if (!zip) throw new Error('dist/ 裡沒有 Windows 的 zip');
const list = execFileSync('unzip', ['-l', path.join(ROOT, 'dist', zip)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
for (const need of ['MeetingWithAI.exe', 'claude-agent-sdk-win32-x64/claude.exe', 'shell-electron/main.mjs', 'claude-agent-acp/dist/index.js', 'pdfjs-dist/build/pdf.mjs', 'specs/schemas']) {
  if (!list.includes(need)) throw new Error(`zip 裡缺 ${need}`);
}
if (/claude-agent-sdk-darwin|claude-agent-sdk-linux/.test(list)) throw new Error('zip 裡混進了其他平台的 Claude 執行檔');
console.log(`完成：dist/${zip}（${(fs.statSync(path.join(ROOT, 'dist', zip)).size / 1048576).toFixed(0)} MB）`);
