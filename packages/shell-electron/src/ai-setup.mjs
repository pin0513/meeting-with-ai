// AI 助手設定精靈（docs/17、docs/20）：找使用者裝的 Claude Code、開終端機用 Anthropic 自己的流程登入、試問、檢查網路。
// app 不收、不存、不轉交任何 Claude 憑證（docs/20：第三方不能儲存或居中處理 claude.ai 的憑證）。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseVerify } from './ai-setup-kit.mjs';

const require = createRequire(import.meta.url);
const pkgDir = (name) => { try { return path.dirname(require.resolve(`${name}/package.json`)); } catch { return null; } };

// Claude 執行檔：app 不附帶，用使用者自己安裝的 Claude Code（docs/20：散布 Claude 執行檔與儲存 claude.ai 憑證都不在第三方可做的範圍）。
// 找的順序：MWAI_CLAUDE_BIN（指定）→ 開發時 node_modules 裡 Agent SDK 附的那一份 → PATH → 常見安裝位置。
// 從 Finder、開始功能表啟動的 app 拿不到終端機的 PATH，所以常見安裝位置要另外找。
export function claudeCandidates({ env = process.env, platform = process.platform, home = os.homedir(), bundledDir = null } = {}) {
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  const sep = platform === 'win32' ? ';' : ':';
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const out = [];
  if (env.MWAI_CLAUDE_BIN) out.push({ path: env.MWAI_CLAUDE_BIN, source: 'env' });
  if (bundledDir) out.push({ path: join(bundledDir, exe), source: 'bundled' });
  for (const d of String(env.PATH ?? env.Path ?? '').split(sep).filter(Boolean)) out.push({ path: join(d, exe), source: 'path' });
  const common = platform === 'win32'
    ? [join(home, '.local', 'bin'), env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'claude')]
    : [join(home, '.local', 'bin'), join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const d of common.filter(Boolean)) out.push({ path: join(d, exe), source: 'common' });
  return out;
}
export function findClaude(opts = {}, exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) {
  return claudeCandidates(opts).find((c) => exists(c.path)) ?? null;
}
export function claudeBin() {
  const bundledDir = pkgDir(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`);
  return findClaude({ bundledDir })?.path ?? null;
}
export const CLAUDE_MISSING = '找不到 Claude Code：請先安裝 Claude Code，再到終端機執行 claude auth login 登入；裝好後按「重新檢查」';
// SDK 的 query 一律帶上找到的執行檔（打包的 app 沒有 SDK 附的那一份）
export function withClaudeExecutable(sdk) {
  return { ...sdk, query: (a) => sdk.query({ ...a, options: { pathToClaudeCodeExecutable: claudeBin() ?? undefined, ...(a?.options || {}) } }) };
}
export function acpEntry() {
  const dir = pkgDir('@agentclientprotocol/claude-agent-acp');
  const f = dir && path.join(dir, 'dist', 'index.js');
  return f && fs.existsSync(f) ? f : null;
}

// 試問：用使用者自己的 Claude Code 登入問一句（app 不經手任何憑證）。測試設 MWAI_SETUP_FAKE（不連網、不花錢）：值是 not_logged_in 就回 401，其餘算通過
export function verifyLogin({ timeoutMs = 90000 } = {}) {
  const fake = process.env.MWAI_SETUP_FAKE;
  if (fake) return Promise.resolve(fake !== 'not_logged_in' ? { ok: true, cost_usd: 0, answer: 'OK（測試）' } : parseVerify({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Invalid API key · 401' }) }));
  if (process.env.MWAI_VERIFY === '1') return Promise.resolve({ ok: false, message: 'verify 底下不執行真實的 Claude（MWAI_VERIFY=1）' });
  const bin = claudeBin();
  if (!bin) return Promise.resolve({ ok: false, message: CLAUDE_MISSING });
  return new Promise((resolve) => {
    execFile(bin, ['-p', 'Reply with exactly: OK', '--output-format', 'json', '--max-turns', '1'], { cwd: os.tmpdir(), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve(parseVerify({ code: err?.code ?? 0, stdout, stderr, error: err && !stdout ? (err.killed ? '逾時' : err.message) : null }));
    });
  });
}

// 開一個終端機視窗執行 claude auth login（登入走 Anthropic 自己的流程）；同時回傳指令文字，讓使用者也可以自己貼
export function loginCommand() {
  const bin = claudeBin();
  if (!bin) return null;
  return process.platform === 'win32' ? `& "${bin}" auth login` : `'${bin.replace(/'/g, "'\\''")}' auth login`;
}
export function openLoginTerminal() {
  const cmd = loginCommand();
  if (!cmd) return { ok: false, message: CLAUDE_MISSING, cmd: null };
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
