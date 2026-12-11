// Electron 外殼的冒煙測試（第 1 層：會執行、做錯就失敗）。
// 真的啟動 Electron、載入樣本簡報，以真的鍵盤與滑鼠事件翻兩頁、切換說話者、點選「逾期 12 件」、寫一則筆記，然後結束。
// 驗：記錄檔的事實序列與內容、筆記檔、落地檔等於重建結果（I5）、投影片頁面真的翻到第 3 頁、被標記元素與側欄的實際外框不相交。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectLog, loadSchemas, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';
import { applyFact, initialState, renderNoteFile } from '../../core/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

function electronBin() {
  try { return require('electron'); } catch { return null; }
}

const PLANS = [
  { plan: 'stage', deck: 'stage-hash-12p.html', text: '逾期 12 件', note: /上週延到這週/, slide: 3, hosts: 0 },
  { plan: 'long', deck: 'long-scroll-shadow.html', text: 'p95 480 ms', note: /量測區間/, section: ['服務月報', '二、回應時間'], hosts: 1 },
];

for (const P of PLANS) test(`Electron 冒煙測試（${P.deck}）：啟動、載入、翻頁、標記、筆記、結束，記錄檔內容符合預期`, { timeout: 90000 }, () => {
  const bin = electronBin();
  assert.ok(bin && fs.existsSync(bin), '找不到 Electron 執行檔；請先在 repo 內執行 npm install');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-')));
  try {
    const deck = path.join(tmp, 'deck', P.deck);
    fs.mkdirSync(path.dirname(deck), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks', P.deck), deck);
    fs.mkdirSync(path.join(tmp, 'deck', 'assets'));
    fs.writeFileSync(path.join(tmp, 'deck', 'assets', 'probe.txt'), '附屬檔讀得到');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), '簡報目錄以外的檔案');
    const before = fs.readFileSync(deck);
    const out = path.join(tmp, 'smoke.json');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', P.plan, '--home', path.join(tmp, 'home'), '--people', '小芳', '--hidden', deck], { env, encoding: 'utf8', timeout: 80000 });
    // M3C：spawnSync 逾時會送 SIGTERM，Electron 照常結束（結束碼 0），原本被誤報成「找不到 smoke.json」
    assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
    assert.equal(run.status, 0, `Electron 結束碼 ${run.status}\n${run.stdout}\n${run.stderr}`);
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(r.ok, true, r.error);

    // 投影片頁面真的翻過去（live DOM，不是靜態檔）
    assert.equal(r.steps.find((s) => s.step === 'loaded').active_stage, 1);
    const nav = r.steps.find((s) => s.step === 'navigate');
    assert.equal(nav.active_stage, 3);
    assert.equal(nav.engine_current, 3);
    // 實際像素：被標記的元素完整在投影片區域內，而且不與側欄相交
    const g = r.geometry;
    assert.equal(g.element_intersects_panel, false);
    assert.ok(g.element.w > 0 && g.element.h > 0);
    assert.ok(g.element.x + g.element.w <= g.deck.x + g.deck.w, '元素超出投影片區域');

    // 附屬檔：相對路徑讀得到；簡報目錄以外讀不到
    assert.deepEqual(r.assets.probe, { status: 200, text: '附屬檔讀得到' });
    assert.equal(r.assets.escape.status, 403, `簡報目錄以外的檔案應被拒絕（403）：${JSON.stringify(r.assets.escape)}`);

    // 記錄檔：雜湊鏈完整、事實序列與內容
    const dir = r.meeting_dir;
    const text = fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8');
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(text, { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    assert.equal(log.tail, null);
    const types = log.facts.map((f) => f.type);
    assert.deepEqual(types, [
      'log.opened', 'engine.started', 'meeting.created', 'deck.loaded',
      'meeting.phase.changed', 'deck.outline.built', 'meeting.phase.changed', 'meeting.phase.changed',
      'deck.navigated', 'deck.navigated', 'mark.created', 'note.created',
    ]);
    const f = (t) => log.facts.filter((x) => x.type === t);
    assert.equal(f('engine.started')[0].data.shell, 'electron');
    assert.deepEqual(f('deck.navigated').map((x) => [x.data.from, x.data.to, x.actor.via]), [[1, 2, 'ui'], [2, 3, 'ui']]);
    const mark = f('mark.created')[0];
    assert.equal(mark.data.anchor.target.text.exact, P.text);
    if (P.slide) assert.equal(mark.subject.slide.index, P.slide);
    if (P.section) assert.deepEqual(mark.data.anchor.scope.section_path, P.section);
    assert.equal(mark.data.anchor.host_chain.length, P.hosts, 'shadow host 的層數');
    assert.equal(mark.actor.on_behalf_of, 'p1');
    const note = f('note.created')[0];
    assert.equal(note.subject.anchor, mark.subject.anchor);
    assert.match(note.data.body, P.note);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);

    // 落地檔等於重建結果（I5）、來源檔沒被改（I1）、鎖已釋放
    const state = log.facts.reduce(applyFact, initialState());
    assert.equal(fs.readFileSync(path.join(dir, 'notes', 'n_0001.md'), 'utf8'), renderNoteFile(state.notes.n_0001));
    assert.ok(fs.readFileSync(deck).equals(before), '來源檔被改了');
    assert.deepEqual(fs.readdirSync(path.join(dir, 'run')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
