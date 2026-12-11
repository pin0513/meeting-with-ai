// docs/18 第 2 階段：SOT 備份（主檔＋實際請求過的本機檔）、原檔不見時找回或改用備份；S5 備份裡沒有原檔目錄外的檔
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupAsset, backupMain, backupPathOf, readSotManifest, recoverSource } from '../src/sot-backup.mjs';

function setup() {
  const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-sot-')));
  const ws = path.join(t, 'ws');
  const src = path.join(t, 'talk', 'deck');
  fs.mkdirSync(path.join(src, 'img'), { recursive: true });
  fs.mkdirSync(ws);
  const deck = path.join(src, 's18.html');
  fs.writeFileSync(deck, '<img src="img/a.png">');
  fs.writeFileSync(path.join(src, 'img', 'a.png'), 'png-a');
  fs.writeFileSync(path.join(src, 'unused.txt'), '沒被引用');
  fs.writeFileSync(path.join(t, 'outside.txt'), 'token=不應該被備份');
  return { t, ws, src, deck, cleanup: () => fs.rmSync(t, { recursive: true, force: true }) };
}
const listSot = (ws) => fs.readdirSync(path.join(ws, 'sot'), { recursive: true }).filter((f) => fs.statSync(path.join(ws, 'sot', f)).isFile()).sort();

test('備份主檔與實際請求過的檔；沒被請求的、原檔目錄外的、指到目錄外的符號連結都不收（S5）', () => {
  const x = setup();
  try {
    const m = backupMain(x.ws, x.deck);
    assert.equal(m.main, 's18.html');
    assert.equal(backupAsset(x.ws, x.src, path.join(x.src, 'img', 'a.png')), true);
    assert.equal(backupAsset(x.ws, x.src, path.join(x.src, 'img', 'a.png')), false, '沒變就不再複製');
    assert.equal(backupAsset(x.ws, x.src, path.join(x.src, '..', '..', 'outside.txt')), false, '原檔目錄外');
    fs.symlinkSync(path.join(x.t, 'outside.txt'), path.join(x.src, 'link.txt'));
    assert.equal(backupAsset(x.ws, x.src, path.join(x.src, 'link.txt')), false, '符號連結指到目錄外');
    assert.deepEqual(listSot(x.ws), ['img/a.png', 's18.html', 'sot.json'].map((p) => p.split('/').join(path.sep)));
    assert.deepEqual(readSotManifest(x.ws).files, ['img/a.png']);
    for (const f of listSot(x.ws)) assert.doesNotMatch(fs.readFileSync(path.join(x.ws, 'sot', f), 'utf8'), /token=/);
    // 原檔改了：備份跟著更新、記錄的檔清單保留（每次載入都補記）
    fs.writeFileSync(x.deck, '<img src="img/a.png"><p>改了</p>');
    const m2 = backupMain(x.ws, x.deck);
    assert.notEqual(m2.sha256, m.sha256);
    assert.deepEqual(m2.files, ['img/a.png']);
    assert.equal(fs.readFileSync(backupPathOf(x.ws), 'utf8'), fs.readFileSync(x.deck, 'utf8'));
    // 用備份的狀態：備份本身當來源時不覆寫自己
    assert.equal(backupMain(x.ws, backupPathOf(x.ws)).sha256, m2.sha256);
  } finally { x.cleanup(); }
});

test('原檔不見：上一層或下載有同名同內容的檔 → 搬家；內容不同不算；都沒有 → 用備份；沒有備份 → null', () => {
  const x = setup();
  try {
    const downloads = path.join(x.t, 'Downloads');
    fs.mkdirSync(downloads);
    assert.equal(recoverSource(x.ws, x.deck, { downloads }), null, '還沒有備份');
    backupMain(x.ws, x.deck);
    const body = fs.readFileSync(x.deck);
    fs.rmSync(x.deck);
    fs.writeFileSync(path.join(downloads, 's18.html'), 'another version');
    assert.deepEqual(recoverSource(x.ws, x.deck, { downloads }), { how: 'backup', path: path.join(x.ws, 'sot', 's18.html') }, '同名但內容不同：不是同一份');
    fs.writeFileSync(path.join(downloads, 's18.html'), body);
    assert.deepEqual(recoverSource(x.ws, x.deck, { downloads }), { how: 'moved', path: path.join(downloads, 's18.html') });
    fs.writeFileSync(path.join(x.t, 'talk', 's18.html'), body);
    assert.deepEqual(recoverSource(x.ws, x.deck, { downloads }), { how: 'moved', path: path.join(x.t, 'talk', 's18.html') }, '先找上一層，再找下載');
  } finally { x.cleanup(); }
});
