import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chainSum, canonicalJson, GENESIS_SUM } from '../src/hash.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('雜湊鏈算法重現規格樣本 events.sample.ndjson 的每一個 sum', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'specs/meeting-template/events.sample.ndjson'), 'utf8').split('\n').filter(Boolean);
  let prev = GENESIS_SUM;
  let matched = 0;
  for (const line of lines) {
    const env = JSON.parse(line);
    const { sum, ...rest } = env;
    if (chainSum(prev, rest) === sum) matched += 1;
    prev = sum;
  }
  // 樣本是示意值；記下實際相符的筆數，少於全部時測試會列出
  assert.equal(matched, lines.length, `相符 ${matched}/${lines.length}`);
});

test('改動任何一個欄位，sum 就不同', () => {
  const a = chainSum(GENESIS_SUM, { seq: 1, data: { x: 1 } });
  const b = chainSum(GENESIS_SUM, { seq: 1, data: { x: 2 } });
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]{16}$/);
});

test('canonicalJson 與鍵的順序無關', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
});
