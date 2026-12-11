// M3C 守門（第 2 層：不執行就能判定）：冒煙流程不准用固定毫秒等畫面。
// 原因：固定等 150～500 毫秒再讀畫面，高負載下畫面還沒更新就被讀到（verify 偶發 83/84）。改成等明確條件（smokeKit）。
// 允許的只有步驟檔裡使用者自己寫的 { "wait": N }（wait(s.wait)），以及 smokeKit 裡輪詢用的 wait(POLL)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main.mjs');

export function fixedWaits(source) {
  const start = source.indexOf('// ───────────── 冒煙測試共用');
  if (start < 0) return ['找不到冒煙測試區段的開頭（「// ───────────── 冒煙測試共用」）'];
  const out = [];
  source.slice(start).split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/\bwait\(([^)]*)\)/g)) {
      if (['s.wait', 'POLL', 'ms'].includes(m[1].trim())) continue;
      out.push(`main.mjs 冒煙區段第 ${i + 1} 行：${line.trim().slice(0, 100)}`);
    }
    if (/setTimeout\([^,]+,\s*\d+\)/.test(line) && !/fail\(/.test(line)) out.push(`main.mjs 冒煙區段第 ${i + 1} 行（固定毫秒的 setTimeout）：${line.trim().slice(0, 100)}`);
  });
  return out;
}

test('冒煙流程沒有固定毫秒的等待', () => {
  assert.deepEqual(fixedWaits(fs.readFileSync(MAIN, 'utf8')), []);
});
