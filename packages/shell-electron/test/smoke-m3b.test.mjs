// Electron 外殼的冒煙測試（M3B，第 1 層：會執行、做錯就失敗）。
// 重現真簡報試用時找到的問題，用合成樣本 fixtures/decks/fit-click-nav-6p.html（簡報自己縮放、點畫面翻頁、頁碼由 script 填入）。
// 以步驟檔（--smoke-plan steps）用真的鍵盤與滑鼠事件操作。
//
// 問題 1（真簡報試用發現）：簡報自己的 script 處理滑鼠點擊並翻頁，引擎不知道 →
//   畫面在第 4 頁、側欄與引擎還在第 3 頁；這時寫的筆記記到第 3 頁；第 3 頁的圖釘殘留在第 4 頁的畫面上。
// 驗：點一下之後引擎的目前頁、page-agent 的目前頁、畫面上看得到的頁三者一致；筆記記在畫面上那一頁；圖釘只畫目前頁的；
//     之後再按鍵翻頁仍一致；記錄檔有 deck.navigated（via ui）而且雜湊鏈與 schema 完整。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectLog, loadSchemas, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

function runSteps(steps, { deckName = 'fit-click-nav-6p.html', files = {} } = {}) {
  const bin = (() => { try { return require('electron'); } catch { return null; } })();
  assert.ok(bin && fs.existsSync(bin), '找不到 Electron 執行檔；請先在 repo 內執行 npm install');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m3b-')));
  const deck = path.join(tmp, 'deck', deckName);
  fs.mkdirSync(path.dirname(deck), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'fixtures/decks', deckName), deck);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, name), text);
  const stepsFile = path.join(tmp, 'steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps).replaceAll('$TMP', tmp));
  const out = path.join(tmp, 'smoke.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', stepsFile, '--home', path.join(tmp, 'home'), '--hidden', deck], { env, encoding: 'utf8', timeout: 110000 });
  // M3C：spawnSync 逾時會送 SIGTERM，Electron 照常結束（結束碼 0），原本被誤報成「找不到 smoke.json」
  assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
  assert.equal(run.status, 0, `Electron 結束碼 ${run.status}\n${run.stdout}\n${run.stderr}`);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(r.ok, true, r.error);
  return { r, tmp, deck };
}

test('M3B 問題 1：簡報自己處理點擊翻頁時，引擎、page-agent、畫面三者的頁碼一致；筆記與圖釘跟著畫面上那一頁', { timeout: 120000 }, () => {
  const { r, tmp } = runSteps([
    { key: 'Right', times: 2 },
    { mark: { slide: 3, text: '上半季完成五項，下半季還有三項。' } },
    { note: '第 3 頁的標記筆記' },
    { click_ratio: { x: 0.75, y: 0.5 } },
    { note: '點一下之後在目前這一頁寫的筆記' },
    { key: 'Left', times: 1 },
    { click_ratio: { x: 0.25, y: 0.5 } },
  ]);
  try {
    assert.equal(r.profile, 'generic');
    assert.equal(r.slide_count, 6);
    const steps = r.steps;
    const clicks = steps.filter((s) => s.step === 'click');
    // 點右半邊：畫面翻到第 4 頁，引擎與 page-agent 跟上
    assert.deepEqual([clicks[0].visible, clicks[0].engine_current, clicks[0].agent_current], [4, 4, 4], `點右半邊之後三者應都是第 4 頁：${JSON.stringify(steps)}`);
    // 第 3 頁的圖釘不能畫在第 4 頁的畫面上
    assert.deepEqual(clicks[0].pins_drawn, [], `第 4 頁不應有圖釘：${JSON.stringify(clicks[0].pins_drawn)}`);
    // 再按 ←：回到第 3 頁，圖釘回來
    const left = steps.filter((s) => s.step === 'key').at(-1);
    assert.deepEqual([left.visible, left.engine_current, left.agent_current], [3, 3, 3], JSON.stringify(steps));
    assert.deepEqual(left.pins_drawn, ['a_0001']);
    // 點左半邊：回到第 2 頁
    assert.deepEqual([clicks[1].visible, clicks[1].engine_current, clicks[1].agent_current], [2, 2, 2], JSON.stringify(steps));

    // 記錄檔：第二則筆記記在第 4 頁；點擊翻頁寫成 deck.navigated（via ui）
    const dir = r.meeting_dir;
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);
    const notes = log.facts.filter((f) => f.type === 'note.created');
    assert.equal(notes.length, 2);
    assert.equal(notes[1].data.slide?.index ?? notes[1].subject.slide?.index, 4, `第二則筆記應記在第 4 頁：${JSON.stringify(notes[1])}`);
    const navs = log.facts.filter((f) => f.type === 'deck.navigated').map((f) => [f.data.from, f.data.to, f.actor.via]);
    assert.deepEqual(navs, [[1, 2, 'ui'], [2, 3, 'ui'], [3, 4, 'ui'], [4, 3, 'ui'], [3, 2, 'ui']]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// H11、H14 升成第 1 層：對版後的待安置匣在視窗裡「重新指定」與「採用新來源的值」。
// 真簡報對版實驗裡被移除的表格列會進待安置，使用者要在視窗裡重新指定；這裡用合成樣本走一次。
test('M3B 待安置匣：重新指定後圖釘出現在新元素上；衝突的修訂採用新來源的值後頁面顯示新來源的顏色', { timeout: 120000 }, () => {
  const R2 = fs.readFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.r2.html'), 'utf8')
    .replace(' <p>風險：測試環境不穩定</p>\n', '')
    .replace('<p class="lead">上半季完成五項，下半季還有三項。</p>', '<p class="lead" style="color: #1f6feb">上半季完成五項，下半季還有三項。</p>');
  assert.ok(!R2.includes('風險：測試環境不穩定') && R2.includes('#1f6feb'));
  const { r, tmp } = runSteps([
    { key: 'Right', times: 2 },
    { mark: { slide: 3, text: '上半季完成五項，下半季還有三項。' } },
    { style: 'red' },
    { mark: { slide: 3, text: '風險：測試環境不穩定' } },
    { copy_deck: '$TMP/v2.html' },
    { reload_preview: true },
    { reload_confirm: true },
    { reattach: { anchor: 'a_0002', slide: 3, text: '第二版新增：本週補上兩台測試機。' } },
    { pending_accept: 'r_0001' },
    { computed: { text: '上半季完成五項，下半季還有三項。', prop: 'color' } },
  ], { files: { 'v2.html': R2 } });
  try {
    const step = (name) => r.steps.find((x) => x.step === name);
    const pv = step('reload_preview').report;
    assert.deepEqual(pv.counts, { marks: { total: 2, rebound: 1, ambiguous: 0, orphaned: 1 }, revisions: { total: 1, rebased: 0, absorbed: 0, conflicted: 1, orphaned: 0 } }, JSON.stringify(pv));
    assert.deepEqual(step('reload_confirm').pending.map((x) => [x.kind, x.id]), [['mark', 'a_0002'], ['revision', 'r_0001']]);
    const ra = step('reattach');
    assert.equal(ra.status, 'bound');
    assert.equal(ra.anchor_text, '第二版新增：本週補上兩台測試機。');
    assert.ok(ra.pins_drawn.includes('a_0002'), `重新指定後圖釘要畫在新元素上：${JSON.stringify(ra.pins_drawn)}`);
    assert.deepEqual(ra.pending.map((x) => x.id), ['r_0001']);
    const pa = step('pending_accept');
    assert.equal(pa.state, 'rejected');
    assert.deepEqual(pa.pending, []);
    assert.equal(step('computed').value, 'rgb(31, 111, 235)');
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(r.meeting_dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);
    const types = log.facts.map((f) => f.type);
    assert.deepEqual(types.slice(types.indexOf('deck.reloaded')), ['deck.reloaded', 'anchor.rebound', 'anchor.orphaned', 'rev.conflicted', 'mark.reattached', 'rev.rejected']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// M3C：筆記寫完保留選取（Paul 2026-12-07 決定）。原本 note.create 之後清掉選取，接著按「標成紅色」會得到「先選取一個元素」。
// 驗：標記 → 寫筆記 → 標成紅色，成功產生一筆修訂、沒有錯誤訊息、頁面上那一格是紅色；筆記掛在那個標記上。
// 也驗翻到別頁之後選取就不再算數：在第 4 頁寫的筆記記在第 4 頁，不掛到第 3 頁的標記（同一份樣本，見上面問題 1）。
test('M3C 筆記寫完保留選取：接著標成紅色成功；翻頁之後選取清掉', { timeout: 120000 }, () => {
  const { r, tmp } = runSteps([
    { key: 'Right', times: 2 },
    { mark: { slide: 3, text: '上半季完成五項，下半季還有三項。' } },
    { note: '先寫筆記' },
    { style: 'red' },
    { computed: { text: '上半季完成五項，下半季還有三項。', prop: 'color' } },
    { click_ratio: { x: 0.75, y: 0.5 } },
    { note: '翻到第 4 頁之後寫的筆記' },
  ]);
  try {
    const step = (name) => r.steps.find((x) => x.step === name);
    const note = step('note');
    assert.equal(note.selection_id, 'a_0001', `筆記寫完應保留選取：${JSON.stringify(note)}`);
    const st = step('style');
    assert.equal(st.message, null, `筆記之後標成紅色不應有錯誤訊息：${JSON.stringify(st)}`);
    assert.equal(st.revisions, 1);
    assert.equal(step('computed').value, 'rgb(192, 57, 43)');
    const notes2 = r.steps.filter((x) => x.step === 'note');
    assert.equal(notes2[1].selection_id, null, `翻頁之後選取應清掉：${JSON.stringify(notes2[1])}`);
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(r.meeting_dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    const created = log.facts.filter((f) => f.type === 'note.created');
    assert.equal(created.length, 2);
    assert.equal(created[0].data.anchor ?? created[0].subject.anchor, 'a_0001', JSON.stringify(created[0]));
    assert.equal(created[1].data.anchor ?? created[1].subject.anchor ?? null, null, JSON.stringify(created[1]));
    assert.equal(created[1].data.slide?.index ?? created[1].subject.slide?.index, 4, JSON.stringify(created[1]));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
