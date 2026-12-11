// M4 完成條件：S03、S04、S08、S10 四份劇情腳本以 mock 卡帶在無視窗外殼實際執行並通過（docs/12 里程碑表）。
// 不呼叫真實模型、不連網：卡帶在 cassettes/，adapter 是 mock。
// 後半是做壞的證明：把引擎的某一道關拆掉，對應的劇情必須在對應的那一步失敗。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenarioFile } from '../index.mjs';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCN = (name) => path.join(ROOT, 'specs', 'scenarios', name);
const describeFailure = (r) => r.steps.filter((s) => !s.ok).map((s) => `${s.id}: ${s.failures.join('；')}`).join('\n');

for (const name of [
  'S03-setup-roles-kickoff.scenario.yaml',
  'S04-ask-on-mark.scenario.yaml',
  'S08-minutes-and-quick-actions.scenario.yaml',
  'S10-mcp-external-session.scenario.yaml',
]) {
  test(`${name} 以 mock 卡帶在無視窗外殼通過`, async () => {
    const r = await runScenarioFile(SCN(name));
    assert.equal(r.ok, true, describeFailure(r));
    assert.ok(r.steps.length > 0);
  });
}

// 在引擎啟動後改掉它的某個方法，模擬一個少了某道關的引擎
const brokenShell = (patch) => (o) => {
  const shell = createHeadlessShell(o);
  const start = shell.startEngine;
  shell.startEngine = (x) => { const e = start(x); patch(e); return e; };
  return shell;
};
const firstFailure = (r) => r.steps.find((s) => !s.ok);

test('做壞的引擎：外接 AI 的 token 不比對時，S10 在 wrong_token 失敗', async () => {
  const createShell = brokenShell((e) => {
    const dispatch = e.dispatch.bind(e);
    e.dispatch = (it) => dispatch(it.type === 'agent.attach' && it.data?.token ? { ...it, data: { ...it.data, token: e.agentToken } } : it);
  });
  const r = await runScenarioFile(SCN('S10-mcp-external-session.scenario.yaml'), { createShell });
  assert.equal(r.ok, false);
  assert.equal(firstFailure(r).id, 'wrong_token', describeFailure(r));
});

test('做壞的引擎：頁面白名單被繞過、採用頁面自稱的身分時，S10 在 forged_from_page 失敗', async () => {
  const createShell = brokenShell((e) => {
    e.pageIntent = ({ intent, data = {}, claim_actor }) => e.dispatch({ type: intent, actor: claim_actor ?? e.operatorActor('ui'), data });
  });
  const r = await runScenarioFile(SCN('S10-mcp-external-session.scenario.yaml'), { createShell });
  assert.equal(r.ok, false);
  assert.equal(firstFailure(r).id, 'forged_from_page', describeFailure(r));
});

// M4-REPORT 規格矛盾第 7 條：kickoff 用 roles[0] 的 session。做壞成用最後一個角色，S03 要在 kickoff 失敗。
test('做壞的引擎：kickoff 改用最後一個角色的 session 時，S03 在 kickoff 失敗', async () => {
  const createShell = brokenShell((e) => {
    const startTurn = e.startTurn.bind(e);
    e.startTurn = (o) => startTurn(o.trigger?.type === 'agent.kickoff' ? { ...o, role: e.state.agents[o.agentId].roles.at(-1) } : o);
  });
  const r = await runScenarioFile(SCN('S03-setup-roles-kickoff.scenario.yaml'), { createShell });
  assert.equal(r.ok, false);
  assert.equal(firstFailure(r).id, 'kickoff', describeFailure(r));
});

// M4 實際犯過的錯：ai.asked 與 ai.turn.started 各配一次回應輪編號。當時 S08 照樣通過；現在執行器每一步都檢查回應輪一致性。
test('做壞的引擎：開一輪時不沿用 ai.asked 的編號，S08 在第一次發問就失敗', async () => {
  const createShell = brokenShell((e) => {
    const startTurn = e.startTurn.bind(e);
    e.startTurn = (o) => startTurn({ ...o, turn: null });
  });
  const r = await runScenarioFile(SCN('S08-minutes-and-quick-actions.scenario.yaml'), { createShell });
  assert.equal(r.ok, false);
  const failed = firstFailure(r);
  assert.equal(failed.id, 'press_question', describeFailure(r));
  assert.match(failed.failures.join('\n'), /AI 回應輪（自動）：.*與 ai\.asked/);
});
