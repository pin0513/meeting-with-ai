// M3C：within_ms 量的是「這一步的動作發出到 fact 寫入」（specs/schemas/scenario.schema.json 的定義），
// 不含 fact 寫入之後、同一步裡其他的處理。原本量整個步驟跑完的時間，高負載下事實早就寫入、
// 步驟後段（其他監聽者、落地檔）慢了，就被判超時（S05 release 在 16 個忙碌行程下量到 68 毫秒，上限 50）。
// 兩個方向都驗：寫入之後才慢 → 通過；寫入之前就慢 → 仍然失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { runScenario } from '../index.mjs';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms) { /* 同步占住，模擬高負載下的慢 */ } };

// S05 的前段改用預設設定（沒有故障擴充），翻頁那一步上限 100 毫秒
function doc() {
  const d = YAML.parse(fs.readFileSync(path.join(ROOT, 'specs/scenarios/S05-live-style-edit-undo.scenario.yaml'), 'utf8'));
  d.fixtures.config = 'fixtures/config/default';
  d.steps = d.steps.map((s) => ({ ...s, expect: s.expect.filter((e) => !(e.fact && e.fact.type === 'ext.fault')) }));
  const turn = d.steps.find((s) => s.id === 'turn_page');
  turn.expect = [{ fact: { type: 'deck.navigated', where: { 'data.to': 4 }, within_ms: 100 } }];
  return d;
}
// slowAfter：deck.navigated 寫入之後，再由另一個監聽者占住 CPU；slowBefore：翻頁的 intent 進引擎之前就占住
function shellWith({ slowAfter = 0, slowBefore = 0 }) {
  return (opts) => {
    const shell = createHeadlessShell(opts);
    const start = shell.startEngine.bind(shell);
    shell.startEngine = (o) => {
      const engine = start(o);
      engine.on((f) => { if (f.type === 'deck.navigated' && slowAfter) busy(slowAfter); });
      const dispatch = engine.dispatch.bind(engine);
      engine.dispatch = (it) => { if (it.type === 'deck.navigate' && slowBefore) busy(slowBefore); return dispatch(it); };
      return engine;
    };
    return shell;
  };
}
const turnPage = (r) => r.steps.find((s) => s.id === 'turn_page') ?? assert.fail(`沒有跑到 turn_page：${JSON.stringify(r.steps.filter((s) => !s.ok).map((s) => [s.id, s.failures]))}`);

test('within_ms：fact 寫入之後的處理再慢，也不算進上限', async () => {
  const r = await runScenario(doc(), { createShell: shellWith({ slowAfter: 300 }) });
  assert.ok(turnPage(r).ms >= 300, `這一步整體應被拖慢到 300 毫秒以上：${turnPage(r).ms}`);
  assert.equal(turnPage(r).ok, true, turnPage(r).failures.join('；'));
});

test('within_ms：fact 本身晚寫入時仍然失敗（反向控制組）', async () => {
  const r = await runScenario(doc(), { createShell: shellWith({ slowBefore: 300 }) });
  assert.equal(turnPage(r).ok, false);
  assert.match(turnPage(r).failures.join('；'), /deck\.navigated 在 \d+(\.\d+)? 毫秒後才寫入，超過 100 毫秒/);
});
