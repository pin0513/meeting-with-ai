// acp adapter 的行程與連線（Node 專用；adapters/acp.mjs 不碰行程與網路）。
//   spawnAgent：啟動 agent 行程，stdout 一行一則 JSON-RPC；stderr 只留最後幾行（給錯誤訊息用，不寫進記錄）。
//   openTools：開一個只有本人能進的本機 socket（每個 session 一把隨機 token，token 寫在 0600 的檔案，不放進環境變數與指令列），
//              回傳 mcp-bridge 的啟動設定給 session/new 的 mcpServers。協定與 agent-socket.mjs 相同（connect、tool），
//              差別是工具呼叫直接交給這個 session 的 spec.callTool，並帶著「目前這一輪」。
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BRIDGE_BIN = path.resolve(HERE, '../../../mcp-bridge/bin/mwai-mcp-bridge.mjs');

// 啟動閘門：同一個指令同時只讓一個行程在「啟動中」。
// 原因（2026-12-10 真實執行）：兩個 `npx -y <套件>` 在套件還沒裝過時同時啟動，會搶同一個 npx 快取，其中一個 exit 127。
// 前一個印出第一行（已經裝好、開始回應）或結束、或等超過 LAUNCH_GATE_MS，下一個才真的 spawn；在那之前寫入的行先暫存。
export const LAUNCH_GATE_MS = 120000;
const launchGates = new Map(); // 指令字串 → 前一個啟動中的行程「可以放行」的 promise

export function spawnAgentProcess({ command, args, cwd, env }, { gateMs = LAUNCH_GATE_MS } = {}) {
  const key = [command, ...(args || [])].join('\u0000');
  const prev = launchGates.get(key) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const gate = prev.then(() => mine);
  launchGates.set(key, gate);
  const releaseOnce = () => { release(); if (launchGates.get(key) === gate) launchGates.delete(key); };
  const timer = setTimeout(releaseOnce, gateMs);
  timer.unref?.();
  const done = () => { clearTimeout(timer); releaseOnce(); };

  let child = null;
  const pending = [];
  const tail = [];
  let onLine = () => {};
  let onExit = () => {};
  let exited = false;
  let killed = false;
  const finish = (code, signal) => { if (!exited) { exited = true; done(); onExit(code, signal); } };
  prev.then(() => {
    if (killed) { finish(null, 'SIGTERM'); return; }
    child = spawn(command, args, {
      cwd, env: { ...process.env, ...(env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      detached: process.platform !== 'win32', // 自己一個行程群組：結束時連子行程一起收掉（不變式 A6）
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { tail.push(...String(d).split('\n').filter(Boolean)); while (tail.length > 6) tail.shift(); });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (l) => { done(); onLine(l); });
    child.on('error', (e) => { tail.push(e.message); finish(null, null); });
    child.on('exit', (code, signal) => finish(code, signal));
    for (const l of pending.splice(0)) child.stdin.write(`${l}\n`);
  });
  return {
    get pid() { return child?.pid ?? null; },
    write: (line) => { if (!child) pending.push(line); else if (child.stdin.writable) child.stdin.write(`${line}\n`); },
    onLine: (fn) => { onLine = fn; },
    onExit: (fn) => { onExit = fn; },
    stderrTail: () => tail.join(' / ').slice(-400),
    kill: () => {
      killed = true;
      if (exited || !child) return; // 還沒輪到啟動：放行時直接以結束收尾
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { child.kill(); }
      setTimeout(() => { if (!exited) { try { process.kill(process.platform !== 'win32' ? -child.pid : child.pid, 'SIGKILL'); } catch { /* 已結束 */ } } }, 1500).unref();
    },
  };
}

export function createToolsOpener({ runDir = null, nodePath = process.execPath, bridge = BRIDGE_BIN, nodeEnv = {} } = {}) {
  return async function openTools(spec, { currentTurn }) {
    const dir = runDir ? fs.mkdtempSync(path.join(runDir, 'acp-')) : fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-acp-'));
    fs.chmodSync(dir, 0o700);
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\mwai-acp-${crypto.randomBytes(6).toString('hex')}` : path.join(dir, 's.sock');
    const token = crypto.randomBytes(24).toString('hex');
    const tokenFile = path.join(dir, 'token');
    fs.writeFileSync(tokenFile, token, { mode: 0o600 });
    const names = spec.tools.map((t) => t.name);
    const sockets = new Set();
    const server = net.createServer((sock) => {
      sockets.add(sock);
      let ok = false;
      let buf = '';
      const reply = (id, payload) => { if (!sock.destroyed) sock.write(`${JSON.stringify({ id, ...payload })}\n`); };
      sock.setEncoding('utf8');
      sock.on('data', async (chunk) => {
        buf += chunk;
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if (m.method === 'connect') {
            const a = Buffer.from(String(m.params?.token ?? ''));
            const b = Buffer.from(token);
            ok = a.length === b.length && crypto.timingSafeEqual(a, b);
            reply(m.id, ok ? { result: { session: 'acp', tools: names } } : { error: { code: 'unauthorized', message: 'token 不對' } });
          } else if (m.method === 'tool') {
            if (!ok) { reply(m.id, { error: { code: 'unauthorized', message: '先送 connect' } }); continue; }
            if (!names.includes(m.params?.tool)) { reply(m.id, { result: { ok: false, error: { code: 'tool_not_allowed', message: `這個助手沒有開放 ${m.params?.tool}` } } }); continue; }
            try { reply(m.id, { result: await spec.callTool(m.params.tool, m.params.args || {}, { turn: currentTurn() }) }); } catch (e) { reply(m.id, { error: { code: 'internal', message: e.message } }); }
          } else reply(m.id, { error: { code: 'not_found', message: `不認得的方法 ${m.method}` } });
        }
      });
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    if (process.platform !== 'win32') fs.chmodSync(socketPath, 0o600);
    return {
      mcpServer: { name: 'mwai', command: nodePath, args: [bridge, '--socket', socketPath, '--token-file', tokenFile, '--agent', 'acp'], env: Object.entries(nodeEnv).map(([name, value]) => ({ name, value })) },
      close() { for (const s of sockets) s.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); },
    };
  };
}
