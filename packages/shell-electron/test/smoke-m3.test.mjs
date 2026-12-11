// Electron 外殼的對版冒煙測試（第 1 層：會執行、做錯就失敗）。
// 真的啟動 Electron，用真的鍵盤與滑鼠事件標記三個元素、把一個標成紅色；用 r2 版覆蓋來源檔；
// 在側欄按「重新載入簡報並對版」看預演報告、確認載入；打開時間軸預覽；最後還原這次載入。
// 驗：預演報告的筆數（重新綁定 2、待安置 1、重新套用 1）、預演不寫記錄、頁面上的實際狀態、記錄檔的事實與內容、落地檔等於重建結果。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { inspectLog, loadSchemas, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';
import { expectedLanded } from '../../engine/src/landed.mjs';
import { replay } from '../../core/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

test('Electron 對版冒煙測試：標記、改樣式、更新簡報檔、預演報告、確認載入、時間軸預覽、還原這次載入', { timeout: 120000 }, () => {
  const bin = (() => { try { return require('electron'); } catch { return null; } })();
  assert.ok(bin && fs.existsSync(bin), '找不到 Electron 執行檔；請先在 repo 內執行 npm install');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m3-')));
  try {
    const deck = path.join(tmp, 'deck', 'stage-hash-12p.html');
    fs.mkdirSync(path.dirname(deck), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/stage-hash-12p.html'), deck);
    const r2 = path.join(ROOT, 'fixtures/decks/stage-hash-12p.r2.html');
    const out = path.join(tmp, 'smoke.json');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'reload', '--deck-update', r2, '--home', path.join(tmp, 'home'), '--hidden', deck], { env, encoding: 'utf8', timeout: 110000 });
    // M3C：spawnSync 逾時會送 SIGTERM，Electron 照常結束（結束碼 0），原本被誤報成「找不到 smoke.json」
    assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
    assert.equal(run.status, 0, `Electron 結束碼 ${run.status}\n${run.stdout}\n${run.stderr}`);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(r.ok, true, r.error);
    const step = (name) => r.steps.find((s) => s.step === name);

    // 標記與樣式：頁面上的格子真的變紅（計算樣式，不是檔案）
    assert.deepEqual({ ...step('marked'), red_before: step('marked').red_before }, { step: 'marked', marks: 3, revisions: 1, current: 7, red_before: 'rgb(192, 57, 43)' });
    // 來源更新：只通知，不自動載入
    assert.equal(step('source_changed').notice_visible, true);
    // E17：來源檔先變了＝常駐提醒（側欄頂端＋收合工具列的「對版」），workspace.json 也記下偏離；對版確認後才消失、基準換成新版
    const drifts = r.steps.filter((x) => x.step === 'drift');
    const [d1, d2] = drifts;
    assert.ok(['sot', 'both'].includes(d1.drift), JSON.stringify(drifts));
    assert.deepEqual([d1.banner, d1.rail, d1.mapping], [true, true, d1.drift], JSON.stringify(drifts));
    assert.match(d1.text, d1.drift === 'both' ? /雙向偏離/ : /來源檔已更新/);
    assert.deepEqual([d2.banner, d2.rail, d2.mapping_sha], [false, false, true], JSON.stringify(drifts));
    assert.ok(['sync', 'work'].includes(d2.drift));
    assert.equal(step('source_changed').deck_rev, 1);
    assert.equal(step('source_changed').reloaded_facts, 0);
    // 預演報告：畫面上看得到，筆數正確，守恆等式顯示出來，而且不寫任何記錄
    const dry = step('dry_run');
    assert.equal(dry.report_visible, true);
    assert.deepEqual(dry.badges, { marks_rebound: 2, marks_pending: 1, revisions_rebased: 1, revisions_absorbed: 0, revisions_conflicted: 0, revisions_orphaned: 0 });
    assert.match(dry.conservation, /載入前 3 個標記 = 重新綁定 2 \+ 待安置 1/);
    assert.deepEqual(dry.rows.map((x) => [x.mark ?? x.rev, x.status]), [['a_0001', 'rebound'], ['a_0002', 'rebound'], ['a_0003', 'orphaned'], ['r_0001', 'rebased']]);
    assert.equal(dry.reloaded_facts, 0);
    // 確認載入：頁面換成新版（多了「上週」欄），紅色重新套用到同一格；找不到的標記進待安置
    assert.deepEqual(step('reload'), { step: 'reload', deck_rev: 2, has_new_column: true, red_after: 'rgb(192, 57, 43)', pending_badge: 1, pending_rows: ['a_0003'] });
    // 時間軸：預覽開在另一個唯讀視窗，內容是載入前；正在投影的畫面仍是新版
    const tl = step('timeline');
    assert.equal(tl.preview_has_old_text, true);
    assert.equal(tl.main_still_new, true);
    assert.match(tl.preview_url, /__preview__\.html\?seq=\d+$/);
    // 還原這次載入：回到第 1 版，紅色還在
    assert.deepEqual(step('undo_reload'), { step: 'undo_reload', deck_rev: 1, has_new_column: false, red: 'rgb(192, 57, 43)' });

    // 記錄檔：雜湊鏈完整、每筆符合 schema、對版的事實與筆數
    const dir = r.meeting_dir;
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    assert.equal(log.tail, null);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);
    const types = log.facts.map((f) => f.type);
    const tail = types.slice(types.indexOf('deck.source.changed'));
    assert.deepEqual(tail, ['deck.source.changed', 'rev.checkpointed', 'deck.reloaded', 'anchor.rebound', 'anchor.rebound', 'anchor.orphaned', 'rev.rebased', 'rev.restored']);
    const reloaded = log.facts.find((f) => f.type === 'deck.reloaded');
    assert.deepEqual(reloaded.data.marks, { total: 3, rebound: 2, ambiguous: 0, orphaned: 1 });
    assert.deepEqual(reloaded.data.revisions, { total: 1, rebased: 1, absorbed: 0, conflicted: 0, orphaned: 0 });
    assert.equal(reloaded.actor.via, 'ui');
    assert.equal(log.facts.find((f) => f.type === 'rev.restored').data.checkpoint, reloaded.data.checkpoint);
    // 快照與落地檔：r2 快照等於新版；工作副本等於由記錄檔重建的結果（I5）；來源檔是測試自己覆蓋的 r2（app 沒寫它）
    assert.ok(fs.readFileSync(path.join(dir, 'source', 'deck.r2.html')).equals(fs.readFileSync(r2)));
    const state = replay(log.facts);
    const profile = YAML.parse(fs.readFileSync(path.join(DEFAULT_SPECS_DIR, 'config-defaults/deck-profiles/stage-hash.yaml'), 'utf8'));
    const want = expectedLanded({ fs: { readText: (p) => fs.readFileSync(p, 'utf8') }, meetingDir: dir, state, profile }).get('work/deck.html');
    assert.equal(fs.readFileSync(path.join(dir, 'work', 'deck.html'), 'utf8'), want);
    assert.ok(fs.readFileSync(deck).equals(fs.readFileSync(r2)));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'run')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
