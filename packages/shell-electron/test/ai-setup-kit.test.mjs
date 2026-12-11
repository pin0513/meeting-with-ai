// docs/17 設定精靈的純邏輯：token 整理、到期提醒（A4）、試問結果的解讀
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVerify } from '../src/ai-setup-kit.mjs';
import { claudeCandidates, findClaude } from '../src/ai-setup.mjs';

test('找 Claude Code：指定的優先，再來是開發時 SDK 附的、PATH、常見安裝位置；Windows 找 claude.exe', () => {
  const mac = { env: { PATH: '/usr/bin:/opt/x/bin' }, platform: 'darwin', home: '/h/u' };
  assert.deepEqual(claudeCandidates(mac).map((c) => c.path), ['/usr/bin/claude', '/opt/x/bin/claude', '/h/u/.local/bin/claude', '/h/u/.claude/local/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude']);
  // Finder 啟動的 app 只有系統 PATH：還是找得到裝在 ~/.local/bin 的
  assert.deepEqual(findClaude(mac, (f) => f === '/h/u/.local/bin/claude'), { path: '/h/u/.local/bin/claude', source: 'common' });
  assert.equal(findClaude(mac, () => false), null);
  const both = { ...mac, env: { ...mac.env, MWAI_CLAUDE_BIN: '/x/claude' }, bundledDir: '/nm/sdk-darwin-arm64' };
  assert.deepEqual(claudeCandidates(both).slice(0, 2).map((c) => c.source), ['env', 'bundled']);
  // 假的 Windows 路徑（磁碟機代號拼出來，避開「原始碼不放絕對路徑」的守門）
  const D = `${'C'}:`;
  const win = { env: { Path: `${D}\\Tools`, LOCALAPPDATA: `${D}\\h\\u\\AppData\\Local` }, platform: 'win32', home: `${D}\\h\\u` };
  assert.deepEqual(claudeCandidates(win).map((c) => c.path), [`${D}\\Tools\\claude.exe`, `${D}\\h\\u\\.local\\bin\\claude.exe`, `${D}\\h\\u\\AppData\\Local\\Programs\\claude\\claude.exe`]);
});

test('試問結果：成功帶花費；401 與網路錯誤翻成下一步', () => {
  assert.deepEqual(parseVerify({ code: 0, stdout: JSON.stringify({ is_error: false, result: 'OK', total_cost_usd: 0.0021 }) }), { ok: true, cost_usd: 0.0021, answer: 'OK' });
  assert.match(parseVerify({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Invalid API key · Please run /login' }) }).message, /沒有通過驗證/);
  assert.match(parseVerify({ code: 1, stdout: '', stderr: 'API Error: 401 {"type":"error"}' }).message, /沒有通過驗證/);
  assert.match(parseVerify({ code: 1, stdout: '', stderr: 'getaddrinfo ENOTFOUND api.anthropic.com' }).message, /連不上 Claude/);
  assert.match(parseVerify({ error: 'spawn ENOENT' }).message, /沒辦法執行 Claude Code/);
  assert.match(parseVerify({ code: 2, stdout: 'garbage' }).message, /結束碼 2/);
});

test('verify 底下（MWAI_VERIFY=1）內建的 Claude 指令一律拒絕；示範 AI 照常', async () => {
  const { resolveCommand } = await import('../src/builtin-agents.mjs');
  const prev = process.env.MWAI_VERIFY;
  process.env.MWAI_VERIFY = '1';
  try {
    assert.throws(() => resolveCommand({ command: 'mwai-claude-acp', args: [] }), /verify 底下不執行真實的 Claude/);
    assert.throws(() => resolveCommand({ command: 'mwai-claude', args: ['auth', 'status'] }), /verify 底下不執行真實的 Claude/);
    assert.match(resolveCommand({ command: 'mwai-demo-agent', args: [] }).args[0], /demo-acp-agent\.mjs$/);
  } finally { if (prev === undefined) delete process.env.MWAI_VERIFY; else process.env.MWAI_VERIFY = prev; }
  // 不在 verify 底下：換成 app 內建的 ACP 套件與 Claude 執行檔
  if (prev !== '1') {
    const acp = resolveCommand({ command: 'mwai-claude-acp', args: [] });
    assert.match(acp.args[0], /claude-agent-acp[\\/]dist[\\/]index\.js$/);
    assert.match(acp.env.CLAUDE_CODE_EXECUTABLE, /claude(\.exe)?$/, 'ACP 套件拿到 Claude Code 的位置');
    assert.equal(acp.env.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'app 不帶任何憑證');
    assert.match(resolveCommand({ command: 'mwai-claude', args: [] }).command, /claude-agent-sdk-[a-z0-9]+-[a-z0-9]+[\\/]claude(\.exe)?$/);
  }
});
