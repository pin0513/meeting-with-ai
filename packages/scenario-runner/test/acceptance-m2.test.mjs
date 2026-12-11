// M2 完成條件：S01、S02、S06、S13 四份劇情腳本在無視窗外殼實際執行並通過（docs/12 里程碑表）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenarioFile } from '../index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCN = (name) => path.join(ROOT, 'specs', 'scenarios', name);
const describeFailure = (r) => r.steps.filter((s) => !s.ok).map((s) => `${s.id}: ${s.failures.join('；')}`).join('\n');

for (const name of [
  'S01-open-and-present.scenario.yaml',
  'S02-mark-and-note.scenario.yaml',
  'S06-note-edit-revert-versions.scenario.yaml',
  'S13-long-doc-and-shadow-dom.scenario.yaml',
]) {
  test(`${name} 在無視窗外殼通過`, async () => {
    const r = await runScenarioFile(SCN(name));
    assert.equal(r.ok, true, describeFailure(r));
    assert.ok(r.steps.length > 0);
  });
}

// 證明執行器會擋：刻意做壞的劇情腳本必須在預期的那一步失敗
const BROKEN = (name) => path.join(ROOT, 'packages', 'scenario-runner', 'test', 'broken', name);
for (const [name, step, pattern] of [
  ['S02-pin-still-visible.scenario.yaml', 'hide_pins', /pin/],
  ['S06-view-writes-file.scenario.yaml', 'view_old_version', /412/],
  ['S13-regen-removes-paragraph.scenario.yaml', 'reload', /rebound|orphaned|deck\.reloaded/],
]) {
  test(`做壞的劇情腳本 ${name}：執行器必須在 ${step} 失敗`, async () => {
    const r = await runScenarioFile(BROKEN(name));
    assert.equal(r.ok, false);
    const failed = r.steps.find((s) => !s.ok);
    assert.equal(failed.id, step, describeFailure(r));
    assert.match(failed.failures.join('\n'), pattern);
  });
}
