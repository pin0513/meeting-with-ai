// M1 完成條件：S12、S15、S16 三份劇情腳本在無視窗外殼實際執行並通過。
// 同一個檔案也證明執行器會擋：刻意做壞的劇情腳本與刻意做壞的檔案系統替身都必須讓它失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenarioFile } from '../index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCN = (name) => path.join(ROOT, 'specs', 'scenarios', name);
const BROKEN = (name) => path.join(ROOT, 'packages', 'scenario-runner', 'test', 'broken', name);

const describeFailure = (r) =>
  r.steps.filter((s) => !s.ok).map((s) => `${s.id}: ${s.failures.join('；')}`).join('\n');

for (const name of [
  'S12-crash-recovery.scenario.yaml',
  'S15-portable-meeting-dir.scenario.yaml',
  'S16-configurable-by-files.scenario.yaml',
]) {
  test(`${name} 在無視窗外殼通過`, async () => {
    const r = await runScenarioFile(SCN(name));
    assert.equal(r.ok, true, describeFailure(r));
    assert.ok(r.steps.length > 0);
  });
}

test('做壞的劇情腳本：搬移後筆記數期望改成 2，執行器必須在 reopen 失敗', async () => {
  const r = await runScenarioFile(BROKEN('S15-wrong-note-count.scenario.yaml'));
  assert.equal(r.ok, false);
  const failed = r.steps.find((s) => !s.ok);
  assert.equal(failed.id, 'reopen');
  assert.match(failed.failures.join('\n'), /notes\.count/);
});

test('做壞的劇情腳本：期望一個不會出現的事實，執行器必須失敗', async () => {
  const r = await runScenarioFile(BROKEN('S12-expect-missing-fact.scenario.yaml'));
  assert.equal(r.ok, false);
  assert.equal(r.steps.find((s) => !s.ok).id, 'baseline');
});

test('做壞的檔案系統替身：截斷沒有作用時，S12 必須以 I3 失敗', async () => {
  const r = await runScenarioFile(SCN('S12-crash-recovery.scenario.yaml'), { fsFaults: { truncateIsNoop: true } });
  assert.equal(r.ok, false);
  assert.match(describeFailure(r), /I3|記錄檔/);
});
