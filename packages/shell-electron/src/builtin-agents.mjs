// app 內建的 agent 指令（docs/14 E7）：agents/*.yaml 的 command.argv 第一個元素是 mwai-demo-agent 時，
// 換成 app 自己帶的模擬 AI 腳本，用目前的執行檔（Electron 加 ELECTRON_RUN_AS_NODE，或 Node）跑。設定檔不必知道 app 裝在哪裡。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnAgentProcess } from '../../engine/src/index.mjs';
import { acpEntry, claudeBin } from './ai-setup.mjs';

export const DEMO_AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demo-agent/demo-acp-agent.mjs');

// setup-token（docs/17）：設定精靈存的 token，啟動 Claude 時經環境變數帶進去；沒有存就沿用使用者環境（開發者自己的登入）
let tokenProvider = () => null;
export const setTokenProvider = (fn) => { tokenProvider = fn; };
const asNode = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
const withToken = (env) => { const t = tokenProvider(); return t ? { ...env, CLAUDE_CODE_OAUTH_TOKEN: t } : env; };

// verify 底下（MWAI_VERIFY=1）不准執行內建的 Claude：測試一律換成假的 agent（docs/17；同 loadClaudeSdk）
const noRealClaude = () => { if (process.env.MWAI_VERIFY === '1') throw new Error('verify 底下不執行真實的 Claude（MWAI_VERIFY=1）：測試要把 agents/*.yaml 的指令換成假的'); };

export function resolveCommand(o) {
  if (o.command === 'mwai-demo-agent') return { ...o, command: process.execPath, args: [DEMO_AGENT, ...(o.args || [])], env: { ...(o.env || {}), ...asNode } };
  // 裝進 app 的 ACP 套件，用目前的執行檔（Electron 的 Node）跑：使用者不必裝 Node（docs/17）
  if (o.command === 'mwai-claude-acp') {
    noRealClaude();
    const entry = acpEntry();
    if (!entry) throw new Error('找不到內建的 Claude ACP 套件：app 安裝不完整');
    return { ...o, command: process.execPath, args: [entry, ...(o.args || [])], env: withToken({ ...(o.env || {}), ...asNode }) };
  }
  // 內建的 Claude 執行檔（認證檢查用）
  if (o.command === 'mwai-claude') {
    noRealClaude();
    const bin = claudeBin();
    if (!bin) throw new Error('找不到內建的 Claude 執行檔：app 安裝不完整');
    return { ...o, command: bin, env: withToken({ ...(o.env || {}) }) };
  }
  return o;
}

export const spawnBuiltinAware = (o, opts) => spawnAgentProcess(resolveCommand(o), opts);
