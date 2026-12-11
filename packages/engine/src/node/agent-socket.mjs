// 外部 AI session 的本機連線（docs/07「mcp-bridge」與「安全」）。
//
// 只開 Unix domain socket（Windows 是 named pipe），不開任何 TCP 連接埠：瀏覽器連不到它（I6 的安全面，docs/11）。
// socket 放在只有本人能進的目錄（0700），socket 檔本身 0600；每個連線先送 connect 並帶本場的 token，才能呼叫工具。
//
// 協定：一行一個 JSON。
//   請求 { id, method: 'connect', params: { agent, token } }        → { id, result: { session, tools } } 或 { id, error }
//   請求 { id, method: 'tool', params: { tool, args } }             → { id, result: { ok, result | error, head_seq } }
//   連線關閉 → 引擎記 agent.detached（reason: user）
// events_read 的 wait_ms（長輪詢）在這一層等：沒有符合的新事實就等到有、或時間到，再交給引擎執行一次。
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const MAX_SUN_PATH = 100; // macOS 的上限是 104 位元組，留一點餘裕

export function socketPathFor(meetingDir, platform = process.platform) {
  const hash = crypto.createHash('sha256').update(meetingDir).digest('hex').slice(0, 12);
  if (platform === 'win32') return `\\\\.\\pipe\\mwai-${hash}`;
  const inMeeting = path.join(meetingDir, 'run', 'agent.sock');
  if (Buffer.byteLength(inMeeting) <= MAX_SUN_PATH) return inMeeting;
  return path.join(os.tmpdir(), `mwai-${hash}`, 'agent.sock');
}

function matchTypes(types, t) {
  return !types || types.some((p) => (p.endsWith('.*') ? t.startsWith(p.slice(0, -1)) : p === t));
}

export function startAgentSocket({ engine, socketPath = socketPathFor(engine.meetingDir), maxWaitMs = 25000 }) {
  if (process.platform !== 'win32') {
    const dir = path.dirname(socketPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    if (fs.existsSync(socketPath)) fs.rmSync(socketPath, { force: true });
  }
  let counter = 0;
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    let session = null;
    let buf = '';
    const reply = (id, payload) => { if (!sock.destroyed) sock.write(`${JSON.stringify({ id, ...payload })}\n`); };
    const handle = async (msg) => {
      const { id, method, params = {} } = msg;
      if (method === 'connect') {
        if (session) return reply(id, { error: { code: 'duplicate', message: '這條連線已經接上' } });
        const name = `ext${++counter}`;
        const r = engine.mcpConnect({ session: name, agent: params.agent, token: params.token ?? null });
        if (r.rejected) return reply(id, { error: { code: r.rejected.reason, message: r.rejected.message } });
        session = name;
        const agent = engine.state.agents[params.agent];
        const tools = [...new Set(agent.roles.flatMap((role) => engine.config.roles?.[role]?.tools || []))];
        return reply(id, { result: { session, agent: params.agent, roles: agent.roles, tools, head_seq: engine.head } });
      }
      if (method === 'tool') {
        if (!session) return reply(id, { error: { code: 'unauthorized', message: '先送 connect' } });
        const args = params.args || {};
        if (params.tool === 'events_read' && Number.isInteger(args.wait_ms) && args.wait_ms > 0 && args.wait_ms <= maxWaitMs && Number.isInteger(args.after_seq)) {
          await waitForFacts(engine, args.after_seq, args.types, args.wait_ms);
        }
        return reply(id, { result: engine.mcpTool(session, params.tool, args) });
      }
      return reply(id, { error: { code: 'not_found', message: `不認得的方法 ${method}` } });
    };
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { reply(null, { error: { code: 'schema_invalid', message: '不是 JSON' } }); continue; }
        handle(msg).catch((e) => reply(msg.id, { error: { code: 'internal', message: e.message } }));
      }
    });
    sock.on('close', () => {
      sockets.delete(sock);
      if (session && engine.running && engine.log) engine.mcpDisconnect(session, 'user');
    });
    sock.on('error', () => {});
  });
  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      if (process.platform !== 'win32') fs.chmodSync(socketPath, 0o600);
      resolve();
    });
  });
  return {
    socketPath,
    listening,
    close: () => new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => { if (process.platform !== 'win32') fs.rmSync(socketPath, { force: true }); resolve(); });
    }),
  };
}

function waitForFacts(engine, afterSeq, types, waitMs) {
  if (engine.log.facts.some((f) => f.seq > afterSeq && matchTypes(types, f.type))) return Promise.resolve();
  return new Promise((resolve) => {
    let off = null;
    const timer = setTimeout(() => { off?.(); resolve(); }, waitMs);
    off = engine.on((f) => { if (f.seq > afterSeq && matchTypes(types, f.type)) { clearTimeout(timer); off(); resolve(); } });
  });
}
