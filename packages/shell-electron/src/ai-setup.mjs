// AI 助手設定精靈（docs/17）：內建的 Claude 執行檔與 ACP 套件、setup-token 的保存（系統鑰匙圈加密）、試問、開終端機。
// 不變式 A1：token 只在加密檔與 ACP 程序的環境變數裡；不寫進工作目錄、記錄檔、匯出、開場知識。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expiryInfo, maskToken, parseVerify } from './ai-setup-kit.mjs';

const require = createRequire(import.meta.url);
const pkgDir = (name) => { try { return path.dirname(require.resolve(`${name}/package.json`)); } catch { return null; } };

// Agent SDK 依平台附的原生 Claude 執行檔（optional dependencies）
export function claudeBin() {
  const dir = pkgDir(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`);
  if (!dir) return null;
  const f = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude');
  return fs.existsSync(f) ? f : null;
}
export function acpEntry() {
  const dir = pkgDir('@agentclientprotocol/claude-agent-acp');
  const f = dir && path.join(dir, 'dist', 'index.js');
  return f && fs.existsSync(f) ? f : null;
}

// token 存在 app 資料目錄的 secrets/：內容用 Electron safeStorage（macOS 鑰匙圈、Windows DPAPI）加密；不能加密就不存
const files = (home) => { const d = path.join(home, 'MeetingWithAI', 'secrets'); return { dir: d, bin: path.join(d, 'claude-setup-token.bin'), meta: path.join(d, 'claude-setup-token.json') }; };
export function tokenMeta(home) {
  const f = files(home);
  if (!fs.existsSync(f.bin) || !fs.existsSync(f.meta)) return null;
  try { const m = JSON.parse(fs.readFileSync(f.meta, 'utf8')); return { ...m, expiry: expiryInfo(m.set_at) }; } catch { return null; }
}
export function saveToken(home, token, safeStorage) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('這台電腦的系統鑰匙圈不能用，token 不存（不會用明文存）');
  const f = files(home);
  fs.mkdirSync(f.dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(f.bin, safeStorage.encryptString(token), { mode: 0o600 });
  fs.writeFileSync(f.meta, `${JSON.stringify({ set_at: new Date().toISOString(), mask: maskToken(token), kind: 'setup-token' }, null, 2)}\n`, { mode: 0o600 });
}
export function loadToken(home, safeStorage) {
  const f = files(home);
  try { return fs.existsSync(f.bin) && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(fs.readFileSync(f.bin)) : null; } catch { return null; }
}
export function removeToken(home) { const f = files(home); for (const x of [f.bin, f.meta]) fs.rmSync(x, { force: true }); }

// 試問：用這個 token 跑內建的 claude -p 一句話。測試設 MWAI_SETUP_FAKE（不連網、不花錢）：token 含 BAD 就回 401，其餘算通過
export function verifyToken(token, { timeoutMs = 90000 } = {}) {
  const fake = process.env.MWAI_SETUP_FAKE;
  if (fake) return Promise.resolve(!token.includes('BAD') ? { ok: true, cost_usd: 0, answer: 'OK（測試）' } : parseVerify({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Invalid API key · 401 Unauthorized' }) }));
  if (process.env.MWAI_VERIFY === '1') return Promise.resolve({ ok: false, message: 'verify 底下不執行真實的 Claude（MWAI_VERIFY=1）' });
  const bin = claudeBin();
  if (!bin) return Promise.resolve({ ok: false, message: '找不到內建的 Claude 執行檔：app 安裝不完整，請重新安裝' });
  const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token };
  delete env.ANTHROPIC_API_KEY; // 試的是這個 token：API key 的優先順序比較高，要拿掉
  delete env.ANTHROPIC_AUTH_TOKEN;
  return new Promise((resolve) => {
    execFile(bin, ['-p', 'Reply with exactly: OK', '--output-format', 'json', '--max-turns', '1'], { env, cwd: os.tmpdir(), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve(parseVerify({ code: err?.code ?? 0, stdout, stderr, error: err && !stdout ? (err.killed ? '逾時' : err.message) : null }));
    });
  });
}

// 開一個終端機視窗執行內建的 claude setup-token；同時回傳指令文字，讓使用者也可以自己貼
export function setupTokenCommand() {
  const bin = claudeBin();
  if (!bin) return null;
  return process.platform === 'win32' ? `& "${bin}" setup-token` : `'${bin.replace(/'/g, "'\\''")}' setup-token`;
}
export function openSetupTerminal() {
  const cmd = setupTokenCommand();
  if (!cmd) return { ok: false, message: '找不到內建的 Claude 執行檔', cmd: null };
  if (process.env.MWAI_SETUP_FAKE) return { ok: true, cmd, fake: true };
  try {
    if (process.platform === 'darwin') spawn('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(cmd)}`, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', cmd], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    else spawn('x-terminal-emulator', ['-e', 'sh', '-c', `${cmd}; exec sh`], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, cmd };
  } catch (e) { return { ok: false, message: `開不了終端機：${e.message}。請自己開終端機貼上下面的指令`, cmd }; }
}

// 網路：連得到 api.anthropic.com 就算通（任何 HTTP 回應都算）；用 Electron 的 net，會走系統代理
export function checkNetwork(net, { timeoutMs = 8000 } = {}) {
  if (process.env.MWAI_SETUP_FAKE) return Promise.resolve({ ok: true });
  return new Promise((resolve) => {
    let done = false;
    const end = (r) => { if (!done) { done = true; resolve(r); } };
    const req = net.request({ method: 'HEAD', url: 'https://api.anthropic.com/' });
    req.on('response', () => end({ ok: true }));
    req.on('error', (e) => end({ ok: false, message: `連不上 api.anthropic.com：${e.message}。公司網路請確認代理伺服器設定` }));
    setTimeout(() => { try { req.abort(); } catch { /* 已結束 */ } end({ ok: false, message: '連 api.anthropic.com 逾時：請確認網路或代理伺服器' }); }, timeoutMs);
    req.end();
  });
}
