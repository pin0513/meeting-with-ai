// S12 的 100 個隨機點沒有落在「整行寫完、落地檔還沒更新」與「一個位元組都沒寫」這兩個邊界上（機率約 1/500），
// 這裡把兩個邊界與「中段被竄改」各寫成一個固定的案例。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function setup(fsFaults) {
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-rec-')));
  const configDir = path.join(sandbox, 'config');
  fs.cpSync(path.join(ROOT, 'fixtures/config/default'), configDir, { recursive: true });
  const source = path.join(sandbox, 'deck.html');
  fs.copyFileSync(path.join(ROOT, 'fixtures/decks/stage-hash-12p.html'), source);
  const shell = createHeadlessShell({ configDir, homeDir: path.join(sandbox, 'home'), clock: { mode: 'virtual', start: '2026-01-05T10:00:00+08:00' }, seed: 1, fsFaults });
  const e = shell.startEngine();
  const actor = { kind: 'human', id: 'paul', display: 'Paul', via: 'script' };
  e.dispatch({ type: 'meeting.create', actor, data: { title: 'x', slug: 'rec', participants: [{ id: 'paul', display: 'Paul' }], operator: 'paul' } });
  e.dispatch({ type: 'deck.load', actor, data: { source: { kind: 'file', path: source } } });
  e.dispatch({ type: 'note.create', actor, data: { slide: 2, body: '第 0 次。' } });
  return { shell, e, actor, sandbox, dir: e.meetingDir };
}

test('整行寫完才被終止：重開時不截斷，但以記錄檔為準重寫筆記檔', () => {
  const { shell, e, actor, dir } = setup();
  shell.fs.armKill(() => 0.999999); // 切點 = 全部位元組
  assert.throws(() => e.dispatch({ type: 'note.edit', actor, data: { note: 'n_0001', body: '寫完了。' } }), /強制終止/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'notes/n_0001.md'), 'utf8'), /寫完了/, '落地檔還是舊的');
  const e2 = shell.startEngine({ meetingDir: dir });
  const rec = e2.log.facts.filter((f) => f.type === 'engine.recovered').pop();
  assert.equal(rec.data.truncated_bytes, 0);
  assert.deepEqual(rec.data.rebuilt, ['notes/n_0001.md']);
  assert.match(fs.readFileSync(path.join(dir, 'notes/n_0001.md'), 'utf8'), /寫完了/);
  assert.equal(e2.verify().ok, true);
});

test('一個位元組都沒寫就被終止：重開時沒有東西要復原', () => {
  const { shell, e, actor, dir } = setup();
  shell.fs.armKill(() => 0);
  assert.throws(() => e.dispatch({ type: 'note.edit', actor, data: { note: 'n_0001', body: 'x' } }));
  const e2 = shell.startEngine({ meetingDir: dir });
  assert.equal(e2.log.facts.filter((f) => f.type === 'engine.recovered').length, 0);
  assert.equal(e2.state.notes.n_0001.version, 1);
});

test('記錄檔中段被改：開啟時以雜湊鏈斷開拒絕，不默默接受', () => {
  const { e, dir, shell } = setup();
  e.stop();
  const p = path.join(dir, 'events.ndjson');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('第 0 次。', '被改過。'));
  assert.throws(() => shell.startEngine({ meetingDir: dir }), /雜湊鏈在 seq \d+ 斷開/);
});

test('單一寫入者：同一個會議目錄不能同時開兩個引擎', () => {
  const { shell, dir } = setup();
  assert.throws(() => shell.startEngine({ meetingDir: dir }), /另一個引擎/);
});

test('I1：引擎不能寫會議目錄與設定目錄以外的路徑', () => {
  const { e, sandbox } = setup();
  assert.throws(() => e.fs.writeAtomic(path.join(sandbox, 'deck.html'), 'x'), /不允許寫入/);
});

test('離開 setup 前定義檔有錯：以 phase_not_allowed 拒絕並指出檔名', () => {
  const { e, actor, shell } = setup();
  fs.writeFileSync(path.join(shell.engine.paths.configDir, 'anchors.yaml'), 'thresholds: { auto_bind_min_score: 2 }\n');
  e.rescanFiles();
  const r = e.dispatch({ type: 'meeting.phase.advance', actor, data: { to: 'prepare' } });
  assert.equal(r.rejected.reason, 'phase_not_allowed');
  assert.match(r.rejected.message, /anchors\.yaml/);
});
