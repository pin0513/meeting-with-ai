// docs/18 R2：來源檔改到新位置（deck.source.relocate → deck.source.relocated）。只改位置、不重新載入；之後的內容比對照舊。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathTo } from '../../core/src/index.mjs';
import { createHeadlessShell } from '../../shell-headless/src/shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OP = { kind: 'human', id: 'paul', display: 'Paul', via: 'ui' };

function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-reloc-')));
  const configDir = path.join(tmp, 'config');
  fs.cpSync(path.join(ROOT, 'fixtures', 'config', 'default'), configDir, { recursive: true });
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(homeDir);
  const deck = path.join(tmp, 'a', 'deck.html');
  fs.mkdirSync(path.dirname(deck));
  fs.copyFileSync(path.join(ROOT, 'fixtures', 'decks', 'stage-hash-12p.html'), deck);
  const shell = createHeadlessShell({ configDir, homeDir, clock: { mode: 'virtual', start: '2026-01-05T10:00:00+08:00' }, seed: 7, cassettePath: null });
  const e = shell.startEngine();
  const must = (r) => { assert.ok(!r.rejected, r.rejected?.message); return r; };
  must(e.dispatch({ type: 'meeting.create', actor: OP, data: { title: '改綁', slug: 'reloc', participants: [{ id: 'paul', display: 'Paul' }], operator: 'paul', agents: [] } }));
  must(e.dispatch({ type: 'deck.load', actor: OP, data: { source: { kind: 'file', path: deck } } }));
  for (const to of pathTo('setup', 'live')) must(e.dispatch({ type: 'meeting.phase.advance', actor: OP, data: { to } }));
  return { tmp, shell, e, deck, must, cleanup: () => { try { e.stop(); } catch { /* 已停止 */ } fs.rmSync(tmp, { recursive: true, force: true }); } };
}
const relocate = (e, p, reason) => e.dispatch({ type: 'deck.source.relocate', actor: OP, data: { path: p, reason } });

test('原檔搬家：relocated 記下新位置（相對會議目錄）與雜湊；之後改內容照樣記 deck.source.changed；重開會議位置不變', () => {
  const t = setup();
  try {
    const before = t.e.state.deck.source.location;
    const moved = path.join(t.tmp, 'b', 'deck.html');
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(t.deck, moved);
    assert.deepEqual(t.e.rescanFiles().filter((f) => f.type.startsWith('deck.')), [], '原檔不見時引擎不記任何事（R3：由 app 檢查）');
    const r = t.must(relocate(t.e, moved, 'moved'));
    const f = r.facts.find((x) => x.type === 'deck.source.relocated');
    assert.equal(f.data.previous_location, before);
    assert.equal(f.data.location, path.relative(t.e.meetingDir, moved).split(path.sep).join('/'));
    assert.equal(f.data.reason, 'moved');
    assert.match(f.data.sha256, /^[0-9a-f]{64}$/);
    assert.equal(t.e.sourcePath(), moved);
    assert.deepEqual(t.e.rescanFiles().filter((x) => x.type === 'deck.source.changed'), [], '內容相同：不算來源檔改變');
    fs.appendFileSync(moved, '\n<!-- 改了 -->\n');
    assert.equal(t.e.rescanFiles().filter((x) => x.type === 'deck.source.changed').length, 1, '改綁之後照樣偵測內容改變');
    // 重開：重播事件，位置是改綁後的
    const dir = t.e.meetingDir;
    t.e.stop();
    const e2 = t.shell.startEngine({ meetingDir: dir });
    try { assert.equal(e2.sourcePath(), moved); } finally { e2.stop(); }
  } finally { t.cleanup(); }
});

test('拒絕：同一個位置、檔不存在、原因不對；接受的原因只有 moved、backup、repointed、migrated', () => {
  const t = setup();
  try {
    assert.equal(relocate(t.e, t.deck, 'moved').rejected.reason, 'duplicate');
    assert.equal(relocate(t.e, path.join(t.tmp, 'nope.html'), 'moved').rejected.reason, 'not_found');
    const copy = path.join(t.tmp, 'copy.html');
    fs.copyFileSync(t.deck, copy);
    assert.equal(relocate(t.e, copy, 'whatever').rejected.reason, 'schema_invalid');
    assert.equal(relocate(t.e, copy, 'backup').rejected, undefined);
  } finally { t.cleanup(); }
});

test('會議目錄整個搬家：相對路徑指錯 → migrated 改綁回原檔；記錄檔只追加', () => {
  const t = setup();
  try {
    const dir = t.e.meetingDir;
    t.e.stop();
    const moved = path.join(t.tmp, 'ws', 'meetings', path.basename(dir));
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.cpSync(dir, moved, { recursive: true });
    const lines0 = fs.readFileSync(path.join(moved, 'events.ndjson'), 'utf8').trim().split('\n').length;
    const e2 = t.shell.startEngine({ meetingDir: moved });
    try {
      assert.equal(fs.existsSync(e2.sourcePath()), false, '搬家後相對路徑指到不存在的位置');
      assert.equal(relocate(e2, t.deck, 'migrated').rejected, undefined);
      assert.equal(e2.sourcePath(), t.deck);
      const lines = fs.readFileSync(path.join(moved, 'events.ndjson'), 'utf8').trim().split('\n');
      assert.ok(lines.length > lines0);
      assert.equal(lines.slice(0, lines0).join('\n'), fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8').trim().split('\n').slice(0, lines0).join('\n'), '原有的行沒被改寫');
    } finally { e2.stop(); }
  } finally { t.cleanup(); }
});
