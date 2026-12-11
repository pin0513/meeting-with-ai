// Debug 模式的紀錄（src/debug-log.mjs）：遮掉機密、環狀上限、寫檔、訂閱、接 console。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { consoleLevel, createDebugLog, formatArgs, hookConsole, redactText, safeDetail } from '../src/debug-log.mjs';

const KEY = ['sk', 'ant', 'oat01', 'AbCdEfGhIjKlMnOp'].join('-'); // 拆開寫，避免 repo 的 secret 檢查把測試當成真金鑰

test('遮掉金鑰與權杖：字串、Bearer、環境變數寫法、鍵名像機密的值', () => {
  assert.equal(redactText(`token=${KEY}`).includes('AbCdEf'), false);
  assert.equal(redactText('Authorization: Bearer abcdefghijklmnop'), 'Authorization: Bearer ***');
  assert.equal(redactText('CLAUDE_CODE_OAUTH_TOKEN=xyz123 claude'), 'CLAUDE_CODE_OAUTH_TOKEN=*** claude');
  const d = safeDetail({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'abc', HOME: '/h' }, apiKey: 'k', note: `用 ${KEY}` });
  assert.deepEqual(d.env, { CLAUDE_CODE_OAUTH_TOKEN: '***', HOME: '/h' });
  assert.equal(d.apiKey, '***');
  assert.equal(JSON.stringify(d).includes('AbCdEf'), false);
});

test('detail：循環參照、Error、太長都能寫成 JSON', () => {
  const a = { name: 'a' }; a.self = a;
  assert.equal(safeDetail(a).self, '[循環參照]');
  assert.equal(safeDetail({ e: new Error(`壞了 ${KEY}`) }).e.message.includes('AbCdEf'), false);
  const big = safeDetail({ html: 'x'.repeat(50000) });
  assert.equal(big.truncated, true);
  assert.equal(big.head.length, 20000);
});

test('紀錄：環狀上限、寫成 ndjson、訂閱者收到、等級不認得就當 info', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-dbg-')), 'logs', 'd.ndjson');
  let t = 1000;
  const log = createDebugLog({ file, max: 3, now: () => t++ });
  const got = [];
  log.subscribe((e) => got.push(e.seq));
  for (let i = 1; i <= 5; i++) log.add('main', i === 5 ? 'loud' : 'info', `第 ${i} 筆 ${KEY}`);
  assert.deepEqual(log.entries().map((e) => e.seq), [3, 4, 5]);
  assert.deepEqual(got, [1, 2, 3, 4, 5]);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 5, '檔案保留全部，記憶體只留最近 max 筆');
  assert.equal(lines[4].level, 'info');
  assert.equal(fs.readFileSync(file, 'utf8').includes('AbCdEf'), false, '檔案裡不能有金鑰');
});

test('接 console：原本的輸出照常，紀錄多一筆；還原後不再記', () => {
  const log = createDebugLog();
  const printed = [];
  const fake = { log: (...a) => printed.push(a), info() {}, warn() {}, error: (...a) => printed.push(a), debug() {} };
  const undo = hookConsole(log, fake);
  fake.log('開啟', { page: 3 });
  fake.error(new Error('壞了'));
  undo();
  fake.log('還原後');
  assert.equal(printed.length, 3);
  assert.deepEqual(log.entries().map((e) => [e.level, e.message]), [['info', '開啟 {"page":3}'], ['error', 'Error: 壞了']]);
  assert.equal(formatArgs([KEY]).includes('AbCdEf'), false);
});

test('Electron 的 console-message 等級：數字與字串兩種寫法', () => {
  assert.deepEqual([0, 1, 2, 3, 'warning', 'error', 'debug', 'x'].map(consoleLevel), ['debug', 'info', 'warn', 'error', 'warn', 'error', 'debug', 'info']);
});
