#!/usr/bin/env node
// mcp-bridge：外部的 Claude Code、Codex、Gemini 把它當成 MCP server 以標準輸入輸出啟動，它再轉接到引擎的本機連線（docs/07）。
//
//   node packages/mcp-bridge/bin/mwai-mcp-bridge.mjs --socket <run/agent.sock> --token-file <run/agent.token> --agent <meeting.yaml 的 agents[].id>
//
// MCP 的 stdio 傳輸：stdout 一行一則 JSON-RPC 2.0 訊息，只放協定內容；說明與錯誤一律寫到 stderr。
// 支援的方法：initialize、notifications/initialized、ping、tools/list、tools/call。工具清單與輸入定義取自 specs/tools/tool-surface.json，
// 只列這個 AI 的角色可用的工具（由引擎在 connect 時回傳）；呼叫一律由引擎再驗一次。
// token 不印出、不寫進任何記錄。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SURFACE = path.resolve(HERE, '../../../specs/tools/tool-surface.json');
const PROTOCOL = '2025-06-18';

function parseArgs(argv) {
  const o = { socket: null, tokenFile: null, agent: 'ai', surface: DEFAULT_SURFACE };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--socket') o.socket = argv[++i];
    else if (argv[i] === '--token-file') o.tokenFile = argv[++i];
    else if (argv[i] === '--agent') o.agent = argv[++i];
    else if (argv[i] === '--tool-surface') o.surface = argv[++i];
  }
  return o;
}

const args = parseArgs(process.argv.slice(2));
const err = (s) => process.stderr.write(`mwai-mcp-bridge：${s}\n`);
if (!args.socket) { err('缺少 --socket'); process.exit(2); }
const token = args.tokenFile ? fs.readFileSync(args.tokenFile, 'utf8').trim() : (process.env.MWAI_AGENT_TOKEN ?? '');
const surface = JSON.parse(fs.readFileSync(args.surface, 'utf8'));

// ── 引擎那一端 ──
let nextId = 1;
const pending = new Map();
const sock = net.createConnection(args.socket);
let sbuf = '';
sock.setEncoding('utf8');
sock.on('data', (chunk) => {
  sbuf += chunk;
  for (let i = sbuf.indexOf('\n'); i >= 0; i = sbuf.indexOf('\n')) {
    const line = sbuf.slice(0, i);
    sbuf = sbuf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
});
sock.on('error', (e) => { err(`連不上引擎（${e.code ?? e.message}）。會議還開著嗎？`); process.exit(1); });
sock.on('close', () => { err('引擎關閉了連線'); process.exit(0); });
const call = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  pending.set(id, resolve);
  sock.write(`${JSON.stringify({ id, method, params })}\n`);
});

const connected = call('connect', { agent: args.agent, token }).then((r) => {
  if (r.error) { err(`接入被拒絕：${r.error.code}（${r.error.message}）`); process.exit(1); }
  return r.result;
});

// ── CLI 那一端（MCP stdio）──
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  const { id, method, params = {} } = msg;
  const ok = (result) => send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  if (id === undefined) return; // 通知（notifications/initialized 等）不回應
  try {
    if (method === 'initialize') return ok({ protocolVersion: params.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'mwai', version: '0.1.0' } });
    if (method === 'ping') return ok({});
    if (method === 'tools/list') {
      const { tools } = await connected;
      return ok({ tools: surface.tools.filter((t) => tools.includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) });
    }
    if (method === 'tools/call') {
      await connected;
      const r = await call('tool', { tool: params.name, args: params.arguments || {} });
      if (r.error) return ok({ content: [{ type: 'text', text: JSON.stringify({ error: r.error }) }], isError: true });
      const res = r.result;
      return ok({ content: [{ type: 'text', text: JSON.stringify(res.ok ? { ...res.result, head_seq: res.head_seq } : { error: res.error, head_seq: res.head_seq }) }], isError: !res.ok });
    }
    return fail(-32601, `Method not found: ${method}`);
  } catch (e) {
    return fail(-32603, e.message);
  }
});
rl.on('close', () => sock.end());
