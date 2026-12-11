// docs/18 第 1 階段：一份簡報一個資料夾。工作目錄用找的認（路徑、再來內容 hash）；舊資料複製搬入、原處保留
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locateWorkspace, migrateWorkspaces, openWorkspace, recordMapping, wasMigrated, workCopiesFor } from '../src/workspace.mjs';

const tmpDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-port-')));
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function fakeMeeting(dir) {
  fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'meeting.yaml'), 'agents: []\n');
  fs.writeFileSync(path.join(dir, 'events.ndjson'), '{"seq":1}\n{"seq":2}\n');
  fs.writeFileSync(path.join(dir, 'run', 'lock'), 'pid');
  fs.writeFileSync(path.join(dir, 'work', 'deck.html'), '<p>work</p>');
}

test('找工作目錄：同一個路徑找得到；原檔搬家（原處不在、內容相同）用 hash 找回；原檔還在的副本另開新的', () => {
  const t = tmpDir();
  try {
    const root = path.join(t, 'app');
    const deck = path.join(t, 'a', 'deck.html');
    fs.mkdirSync(path.dirname(deck));
    fs.writeFileSync(deck, '<section>一</section>');
    const ws = openWorkspace({ root, deckPath: deck });
    recordMapping(ws.file, { source_sha256: sha(deck) });
    assert.equal(locateWorkspace(root, deck).found, 'path');
    // 副本：原檔還在 → 不是搬家
    const copy = path.join(t, 'copy.html');
    fs.copyFileSync(deck, copy);
    const c = locateWorkspace(root, copy);
    assert.equal(c.found, null);
    assert.notEqual(c.dir, ws.dir);
    // 搬家：原處不在、內容相同 → 找回原本的工作目錄
    const moved = path.join(t, 'b', 'deck.html');
    fs.mkdirSync(path.dirname(moved));
    fs.renameSync(deck, moved);
    const m = locateWorkspace(root, moved);
    assert.deepEqual([m.found, m.dir, m.previous], ['hash', ws.dir, deck]);
    // 打開後記下新路徑：之後用路徑就找得到
    openWorkspace({ root, deckPath: moved });
    assert.equal(locateWorkspace(root, moved).found, 'path');
    assert.equal(JSON.parse(fs.readFileSync(ws.file, 'utf8')).deck_path, moved);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('舊資料搬移：會議目錄複製進工作目錄（不含 run/）、原處留說明檔、改存相對路徑；記錄檔一致；再跑一次不重複', () => {
  const t = tmpDir();
  try {
    const root = path.join(t, 'app');
    const deck = path.join(t, 'deck.html');
    fs.writeFileSync(deck, '<section>一</section>');
    const old = path.join(root, 'meetings', '20261201-0900-m');
    fakeMeeting(old);
    const ws = openWorkspace({ root, deckPath: deck });
    // 舊版：meetings 存絕對路徑
    const meta = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
    meta.meetings = [old];
    fs.writeFileSync(ws.file, JSON.stringify(meta));
    const moved = migrateWorkspaces(root);
    const to = path.join(ws.dir, 'meetings', '20261201-0900-m');
    assert.deepEqual(moved.map((x) => [x.from, x.to]), [[old, to]]);
    assert.equal(sha(path.join(to, 'events.ndjson')), sha(path.join(old, 'events.ndjson')));
    assert.equal(fs.existsSync(path.join(to, 'run')), false, '執行期的鎖不搬');
    assert.ok(fs.existsSync(path.join(old, 'events.ndjson')), '原處保留，可以還原');
    assert.match(fs.readFileSync(path.join(old, 'MOVED.md'), 'utf8'), new RegExp(to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const after = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
    assert.deepEqual(after.meetings, ['meetings/20261201-0900-m']);
    assert.equal(wasMigrated(ws.dir, to), true);
    assert.deepEqual(workCopiesFor(root, deck).map((c) => c.dir), [to]);
    assert.deepEqual(migrateWorkspaces(root), [], '冪等');
    // 整個 app 資料夾搬家：相對路徑照樣找得到工作副本
    const root2 = path.join(t, 'elsewhere', 'app');
    fs.mkdirSync(path.dirname(root2), { recursive: true });
    fs.renameSync(root, root2);
    assert.deepEqual(workCopiesFor(root2, deck).map((c) => c.dir), [path.join(root2, 'workspaces', path.basename(ws.dir), 'meetings', '20261201-0900-m')]);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

test('舊資料搬移：PDF 轉檔從 app 層 imports/ 複製進工作目錄，deck_path 與 import_dir 改成相對路徑', () => {
  const t = tmpDir();
  try {
    const root = path.join(t, 'app');
    const pdf = path.join(t, 'a.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4 fake');
    const imp = path.join(root, 'imports', 'a-12345678');
    fs.mkdirSync(path.join(imp, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(imp, 'deck.html'), '<p>pdf</p>');
    fs.writeFileSync(path.join(imp, 'pages', '001.png'), 'png');
    const ws = openWorkspace({ root, deckPath: path.join(imp, 'deck.html'), sourcePath: pdf, sot: { path: pdf, kind: 'pdf', import_dir: imp } });
    // 舊版存的是絕對路徑
    const meta = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
    Object.assign(meta, { deck_path: path.join(imp, 'deck.html') });
    meta.sot.import_dir = imp;
    fs.writeFileSync(ws.file, JSON.stringify(meta));
    assert.equal(migrateWorkspaces(root).length, 1);
    const after = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
    assert.deepEqual([after.deck_path, after.sot.import_dir, after.sot.path], ['imports/a-12345678/deck.html', 'imports/a-12345678', pdf]);
    assert.ok(fs.existsSync(path.join(ws.dir, 'imports', 'a-12345678', 'pages', '001.png')));
    assert.ok(fs.existsSync(imp), '原處保留');
    assert.deepEqual(migrateWorkspaces(root), [], '冪等');
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});
