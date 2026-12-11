// Electron 外殼的冒煙測試（M4，第 1 層：會執行、做錯就失敗）。
// AI 用 mock 卡帶（cassettes/electron-m4.cassette.ndjson），不呼叫真實模型、不連網。
// 以步驟檔（--smoke-plan steps）用真的鍵盤、滑鼠與側欄按鈕操作：
//   對選取的元素發問 → 側欄顯示回答與出處；
//   按「how to better」→ 修改者的提案只列在 AI 區，工作副本不變；預覽視窗看得到改完的樣子；
//   接受 → 投影片上出現新文字；還原 → 回到原樣；
//   一輪還沒結束時按「停止」→ 那一輪以 cancelled 結束，停止鈕變回不能按。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectLog, loadSchemas, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';
import { turnProblems } from '../../core/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

test('M4：AI 區發問、快捷按鈕、提案預覽與接受、還原、停止（mock 卡帶）', { timeout: 120000 }, () => {
  const bin = (() => { try { return require('electron'); } catch { return null; } })();
  assert.ok(bin && fs.existsSync(bin), '找不到 Electron 執行檔；請先在 repo 內執行 npm install');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m4-')));
  const deck = path.join(tmp, 'deck', 'stage-hash-12p.html');
  fs.mkdirSync(path.dirname(deck), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'fixtures/decks/stage-hash-12p.html'), deck);
  const steps = [
    { key: 'Right', times: 2 },
    { mark: { slide: 3, text: '逾期 12 件' } },
    { ai_ask: '這個數字怎麼算出來的？' },
    { ai_quick: 'how-to-better', text: '只改標題' },
    { work_text: '本週摘要（第 1 週）' },
    { ai_proposal: 'preview' },
    { ai_proposal: 'accept' },
    { work_text: '本週摘要（第 1 週）' },
    { undo: true },
    { work_text: '本週摘要（第 1 週）' },
    { ai_ask: '請逐頁說明', until: 'running' },
    { ai_stop: true },
  ];
  const stepsFile = path.join(tmp, 'steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const out = path.join(tmp, 'smoke.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', stepsFile,
    '--home', path.join(tmp, 'home'), '--hidden', '--agent', 'mock', '--cassette', path.join(ROOT, 'cassettes/electron-m4.cassette.ndjson'), deck], { env, encoding: 'utf8', timeout: 110000 });
  assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
  assert.equal(run.status, 0, `Electron 結束碼 ${run.status}\n${run.stdout}\n${run.stderr}`);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(r.ok, true, r.error);
  try {
    const all = JSON.stringify(r.steps);
    const by = (name) => r.steps.filter((s) => s.step === name);
    const [ask, quick, stopped] = by('ai');
    // 對選取的元素發問：問題帶著那個定位點，側欄畫出回答與出處數
    assert.equal(ask.role, 'responder', all);
    assert.equal(ask.stop, 'end');
    assert.ok(ask.anchor, `發問應帶著選取的定位點：${JSON.stringify(ask)}`);
    assert.match(ask.shown, /逾期工單數/);
    assert.match(ask.shown, /出處 2 處/);
    // 修改者的提案：只列在 AI 區，工作副本不變
    assert.equal(quick.role, 'editor');
    assert.equal(quick.proposals.length, 1);
    const [before, afterAccept, afterUndo] = by('work_text');
    assert.equal(before.present, false, '提案還沒接受，投影片上不應出現新文字');
    const [pv] = by('ai_preview');
    assert.match(pv.preview_text, /本週摘要（第 1 週）/, '預覽視窗應看得到改完的樣子');
    assert.equal(pv.work_unchanged, true, '預覽不能改工作副本');
    assert.equal(pv.state, 'proposed');
    assert.equal(by('ai_accept')[0].state, 'applied');
    assert.equal(afterAccept.present, true, '接受之後投影片上應出現新文字');
    assert.equal(afterUndo.present, false, '還原之後應回到原樣');
    // 停止：那一輪以 cancelled 結束
    assert.equal(stopped.stop, null, '開始後還沒結束');
    const [st] = by('ai_stop');
    assert.equal(st.stop, 'cancelled');
    assert.equal(st.stop_disabled, true);
    // 記錄檔：雜湊鏈與 schema 完整；回應輪編號一致、每一輪只結束一次
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(r.meeting_dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);
    assert.deepEqual(turnProblems(log.facts), []);
    // run/ 在結束後是空的（token 已刪除）
    assert.deepEqual(fs.readdirSync(path.join(r.meeting_dir, 'run')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
