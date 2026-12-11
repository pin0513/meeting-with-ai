// M3 完成條件：S05、S07、S09 三份劇情腳本在無視窗外殼實際執行並通過（docs/12 里程碑表）。
// 另有對版的核心判準：簡報更新後定位點掛錯格時，報告必須把它列為待安置或衝突，不能靜默套用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import YAML from 'yaml';
import { runScenario, runScenarioFile } from '../index.mjs';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCN = (name) => path.join(ROOT, 'specs', 'scenarios', name);
const M3 = (name) => path.join(ROOT, 'packages', 'scenario-runner', 'test', 'm3', name);
const BROKEN = (name) => path.join(ROOT, 'packages', 'scenario-runner', 'test', 'broken', name);
const describeFailure = (r) => r.steps.filter((s) => !s.ok).map((s) => `${s.id}: ${s.failures.join('；')}`).join('\n');

for (const name of [
  'S05-live-style-edit-undo.scenario.yaml',
  'S07-ai-propose-accept-restore.scenario.yaml',
  'S09-hot-reload.scenario.yaml',
]) {
  test(`${name} 在無視窗外殼通過`, async () => {
    const r = await runScenarioFile(SCN(name));
    assert.equal(r.ok, true, describeFailure(r));
    assert.ok(r.steps.length > 0);
  });
}

// 對版的核心判準（正向）：新版裡「逾期」那一列被拿掉，同樣的字出現在「新進」那一列。
// 引擎必須把標記與跟著它的修訂交給人（待安置），工作副本裡那個錯的格子不能變紅。
test('掛錯格：定位點不自動綁到別列的同字格子，修訂不靜默套用', async () => {
  const r = await runScenarioFile(M3('wrong-cell.scenario.yaml'));
  assert.equal(r.ok, true, describeFailure(r));
});

// 對版的核心判準（刻意做壞）：同一份劇情，換成「只要分數第一名就綁定」的定位點設定（門檻 0、不看表格座標），
// 執行器必須在 reload 那一步抓到錯綁與靜默套用。這證明上面那個測試真的會擋。
test('做壞的對版設定：門檻歸零時，執行器必須在 reload 失敗並指出錯綁', async () => {
  const r = await runScenarioFile(BROKEN('S09-wrong-cell-silent-apply.scenario.yaml'));
  assert.equal(r.ok, false);
  const failed = r.steps.find((s) => !s.ok);
  assert.equal(failed.id, 'reload', describeFailure(r));
  assert.match(failed.failures.join('\n'), /rebound|rebased|rgb\(192, 57, 43\)|pending/);
});

test('做壞的對版設定：門檻歸零時，預演報告那一步就必須失敗（報告把錯綁列成重新綁定與重新套用）', async () => {
  const doc = YAML.parse(fs.readFileSync(M3('wrong-cell.scenario.yaml'), 'utf8'));
  doc.fixtures.config = 'packages/scenario-runner/test/broken/config-anchors-zero';
  const r = await runScenario(doc);
  assert.equal(r.ok, false);
  const failed = r.steps.find((s) => !s.ok);
  assert.equal(failed.id, 'dry_run', describeFailure(r));
  assert.match(failed.failures.join('\n'), /marks_pending 的徽章：應為 1，實際 0/);
});

// I14 的檢查會擋：把故障擴充標成 guard（設定寫錯），翻頁被擋下時 S05 必須在 turn_page 失敗，並由 I14 指出來。
// 還原（安全類 intent）照樣完成，所以前面的步驟都通過。
test('做壞的擴充設定：guard 擋下翻頁時，S05 在 turn_page 失敗，I14 指出被擴充擋下', async () => {
  const doc = YAML.parse(fs.readFileSync(SCN('S05-live-style-edit-undo.scenario.yaml'), 'utf8'));
  doc.fixtures.config = 'packages/scenario-runner/test/broken/config-guard-navigate';
  delete doc.fixtures.meeting.slide; // 前置步驟的翻頁也會被擋，所以從第 1 頁開始
  const r = await runScenario(doc);
  assert.equal(r.ok, false);
  const failed = r.steps.find((s) => !s.ok);
  assert.equal(failed.id, 'turn_page', describeFailure(r));
  assert.match(failed.failures.join('\n'), /I14：seq \d+ deck\.navigate 被擴充擋下/);
});

// I9 的檢查會擋：模擬一個不看 base 的引擎（AI 的提案拿掉 base_seq 再送），S07 必須在 stale_proposal 失敗，並由 I9 指出來。
test('做壞的引擎：AI 提案的 base 被忽略時，S07 在 stale_proposal 失敗，I9 指出後寫覆蓋', async () => {
  const createShell = (o) => {
    const shell = createHeadlessShell(o);
    const start = shell.startEngine;
    shell.startEngine = (x) => {
      const e = start(x);
      const dispatch = e.dispatch.bind(e);
      e.dispatch = (it) => dispatch(it.type === 'rev.propose' && it.actor.kind === 'agent' ? { ...it, base_seq: undefined } : it);
      return e;
    };
    return shell;
  };
  const r = await runScenarioFile(SCN('S07-ai-propose-accept-restore.scenario.yaml'), { createShell });
  assert.equal(r.ok, false);
  const failed = r.steps.find((s) => !s.ok);
  assert.equal(failed.id, 'stale_proposal', describeFailure(r));
  assert.match(failed.failures.join('\n'), /I9：r_\d+ 的 base 19 之後 a_0001 被改過，提案卻被接受/);
});
