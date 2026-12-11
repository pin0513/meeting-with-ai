// docs/17 設定精靈的純邏輯：token 整理、到期提醒（A4）、試問結果的解讀
import test from 'node:test';
import assert from 'node:assert/strict';
import { expiryInfo, expiryText, maskToken, normalizeToken, parseVerify } from '../src/ai-setup-kit.mjs';

test('貼上的 token：去頭尾空白；中間有空白、太短、空白都擋', () => {
  assert.deepEqual(normalizeToken('  test-oat-abcdefghijklmnop\n'), { ok: true, token: 'test-oat-abcdefghijklmnop' });
  assert.match(normalizeToken('').message, /還沒貼上/);
  assert.match(normalizeToken('test-oat-abc defghijklmnop').message, /中間有空白/);
  assert.match(normalizeToken('short').message, /太短/);
  assert.equal(maskToken('test-oat-abcdWXYZ'), '…WXYZ');
});

test('A4：一年期，剩 30 天內提醒，過期要重設', () => {
  const set = '2026-01-10T00:00:00.000Z';
  const far = expiryInfo(set, new Date('2026-06-01T00:00:00Z'));
  assert.equal(far.expires_at, '2027-01-10');
  assert.equal(far.remind, false);
  assert.match(expiryText(far), /有效到 2027-01-10/);
  const near = expiryInfo(set, new Date('2026-12-15T00:00:00Z'));
  assert.equal(near.remind, true);
  assert.equal(near.days_left, 26);
  assert.match(expiryText(near), /剩 26 天/);
  const gone = expiryInfo(set, new Date('2027-01-11T00:00:00Z'));
  assert.equal(gone.expired, true);
  assert.match(expiryText(gone), /已在 2027-01-10 到期/);
  assert.equal(expiryInfo('不是日期'), null);
});

test('試問結果：成功帶花費；401 與網路錯誤翻成下一步', () => {
  assert.deepEqual(parseVerify({ code: 0, stdout: JSON.stringify({ is_error: false, result: 'OK', total_cost_usd: 0.0021 }) }), { ok: true, cost_usd: 0.0021, answer: 'OK' });
  assert.match(parseVerify({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Invalid API key · Please run /login' }) }).message, /沒有通過驗證/);
  assert.match(parseVerify({ code: 1, stdout: '', stderr: 'API Error: 401 {"type":"error"}' }).message, /沒有通過驗證/);
  assert.match(parseVerify({ code: 1, stdout: '', stderr: 'getaddrinfo ENOTFOUND api.anthropic.com' }).message, /連不上 Claude/);
  assert.match(parseVerify({ error: 'spawn ENOENT' }).message, /沒辦法執行內建的 Claude/);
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
    assert.match(resolveCommand({ command: 'mwai-claude', args: [] }).command, /claude-agent-sdk-[a-z0-9]+-[a-z0-9]+[\\/]claude(\.exe)?$/);
  }
});
