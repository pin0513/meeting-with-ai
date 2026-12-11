// 命令列：每一個傳入的腳本都要被執行（曾經漏掉第一個參數），失敗時結束碼是 1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = path.join(ROOT, 'packages/scenario-runner/bin/mwai-scenario.mjs');
const S15 = 'specs/scenarios/S15-portable-meeting-dir.scenario.yaml';
const S16 = 'specs/scenarios/S16-configurable-by-files.scenario.yaml';
const BROKEN = 'packages/scenario-runner/test/broken/S15-wrong-note-count.scenario.yaml';
const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: ROOT, encoding: 'utf8' });

for (const [name, args] of [['沒有 --mode', [S15, S16]], ['--mode 在前', ['--mode', 'test', S15, S16]], ['--mode 在後', [S15, S16, '--mode', 'test']]]) {
  test(`命令列（${name}）：兩份腳本都執行`, () => {
    const r = run(...args);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /s15-portable-meeting-dir/);
    assert.match(r.stdout, /s16-configurable-by-files/);
    assert.match(r.stdout, /全部通過（2 份）/);
  });
}

test('命令列：有一份失敗時結束碼是 1', () => {
  const r = run(S15, BROKEN);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /1\/2 份腳本沒有通過/);
});
