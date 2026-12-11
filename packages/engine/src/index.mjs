// packages/engine：引擎行程的程式。不 import 任何外殼（tools/check-boundaries.mjs 的 I6）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSchemas } from './schemas.mjs';
import { pathToFileURL } from 'node:url';
import { loadCassette, createMockAdapter } from './adapters/mock.mjs';
import { createClaudeManagedAdapter } from './adapters/claude-managed.mjs';
import { createAcpAdapter } from './adapters/acp.mjs';
import { spawnAgentProcess, createToolsOpener } from './node/acp-transport.mjs';

export { Engine, Rejection, EngineKilled, EngineNotRunning, ENGINE_VERSION } from './engine.mjs';
export { EventLog, inspectLog, LogCorrupt } from './log.mjs';
export { loadConfig, KINDS } from './config-loader.mjs';
export { loadSchemas } from './schemas.mjs';
export { createNodeFs, createClock, createIds, LockHeld, WriteOutsideRoots } from './node/ports-node.mjs';
export { createExtensionHost } from './node/extension-host.mjs';
export { loadCassette, createMockAdapter, CassetteStale } from './adapters/mock.mjs';
export { createClaudeManagedAdapter, zodShapeOf, composeMessage, channel } from './adapters/claude-managed.mjs';
export { loadToolSurface } from './agents/tool-runtime.mjs';
export { PAGE_INTENTS } from './agents/ai.mjs';
export { startAgentSocket, socketPathFor } from './node/agent-socket.mjs';
export { createAcpAdapter, decidePermission, insideRoots } from './adapters/acp.mjs';
export { spawnAgentProcess, createToolsOpener, BRIDGE_BIN } from './node/acp-transport.mjs';
export { PORTS } from './ports.mjs';

// 開發階段的規格目錄（schema、內建預設定義檔、工具定義）。發佈版會改成隨 app 打包的位置。
export const DEFAULT_SPECS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../specs');

// Claude Agent SDK 的載入：先找 app 自己的 node_modules；找不到時用環境變數 MWAI_CLAUDE_SDK_DIR 指定的目錄
// （例如 spikes/tv2-agent-sdk，它的 node_modules 裝了 SDK 0.3.332 與 zod）。都沒有就失敗，交給 adapter 回報成回合錯誤。
// verify 底下（MWAI_VERIFY=1）一律不載入：ACP 套件裝進 app 之後（docs/17），SDK 就在 node_modules 裡，不能再靠「沒裝」擋住真實模型
export async function loadClaudeSdk({ sdkDir = process.env.MWAI_CLAUDE_SDK_DIR } = {}) {
  if (process.env.MWAI_VERIFY === '1') throw new Error('verify 底下不載入真實的 Claude Agent SDK（MWAI_VERIFY=1）：測試要用 mock 或假的 agent');
  const tryImport = async (spec) => { try { return await import(spec); } catch { return null; } };
  let sdk = await tryImport('@anthropic-ai/claude-agent-sdk');
  let zod = await tryImport('zod');
  if ((!sdk || !zod) && sdkDir) {
    const nm = path.resolve(sdkDir, 'node_modules');
    sdk ??= await tryImport(pathToFileURL(path.join(nm, '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).href);
    zod ??= await tryImport(pathToFileURL(path.join(nm, 'zod', 'index.js')).href);
  }
  if (!sdk || !zod) throw new Error('找不到 @anthropic-ai/claude-agent-sdk 或 zod；請安裝，或以 MWAI_CLAUDE_SDK_DIR 指到裝了它們的目錄');
  return { query: sdk.query, tool: sdk.tool, createSdkMcpServer: sdk.createSdkMcpServer, z: zod.z ?? zod.default ?? zod };
}

// AgentAdapterPort 的工廠（docs/07 的三種接法）。
//   mock            重播卡帶（劇情腳本與自動測試一律用它）
//   claude-managed  Claude Agent SDK；SDK 由 loadSdk 注入（預設 loadClaudeSdk）
//   mcp-bridge      外部 session 經本機連線接入（node/agent-socket.mjs）；app 不啟動它，沒有 session
// acp：{ sessionOptions, spawnAgent, openTools, log }，由外殼補上起始目錄、開場知識、續接（docs/13）
export function createAdapterFactory({ specsDir = DEFAULT_SPECS_DIR, cassettePath, loadSdk = loadClaudeSdk, claudeLimits, claudeLog, acp = {} } = {}) {
  const schemas = loadSchemas(path.join(specsDir, 'schemas'));
  let mock = null; // 一捲卡帶給這次執行的所有 AI 共用
  return (def) => {
    if (def.adapter === 'mock') {
      if (!cassettePath) throw new Error('mock 接法需要卡帶，這次執行沒有提供');
      if (!mock) {
        const cassette = loadCassette({
          text: fs.readFileSync(cassettePath, 'utf8'),
          toolSurfaceText: fs.readFileSync(path.join(specsDir, 'tools', 'tool-surface.json'), 'utf8'),
          validateLine: (o) => schemas.validate('cassette.schema.json', o),
        });
        mock = createMockAdapter(cassette);
      }
      return mock;
    }
    if (def.adapter === 'claude-managed') return createClaudeManagedAdapter({ loadSdk, limits: claudeLimits, log: claudeLog });
    if (def.adapter === 'acp') return createAcpAdapter({ def, spawnAgent: acp.spawnAgent ?? spawnAgentProcess, openTools: acp.openTools ?? createToolsOpener(acp.tools ?? {}), sessionOptions: acp.sessionOptions, log: acp.log });
    if (def.adapter === 'mcp-bridge') return { capabilities: { streaming: false, structured_edits: true, resume: false, prompt_fill: def.provides?.delivery === 'prompt_fill', cancel: false } };
    throw new Error(`不認得的 AI 接法 ${def.adapter}`);
  };
}
