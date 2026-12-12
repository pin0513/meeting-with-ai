// Mac app 更新（src/updater.mjs）：版本比較、更新區、GitHub 下載與 SHA-256 核對、套用新版的 shell（第 1 層）。
// GitHub 用本機 HTTP 伺服器代替；.app 用假的（只有執行檔與 mwai-build.json）。需要 ditto，只在 macOS 跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { shouldPrompt, promptKey, cmpVersion, bundleOf, isNewer, stageApp, staged, checkGithub, applyScript, readStamp, APP_NAME, EXE, STAMP } from '../src/updater.mjs';

const mac = process.platform === 'darwin';
const tmpdir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-upd-')));
function fakeApp(dir, stamp) {
  const app = path.join(dir, APP_NAME);
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
  fs.writeFileSync(path.join(app, EXE), '#!/bin/sh\n', { mode: 0o755 });
  if (stamp) fs.writeFileSync(path.join(app, STAMP), JSON.stringify(stamp));
  return app;
}

test('版本比較、從執行檔找 .app、本地與 GitHub 的「比較新」', () => {
  assert.equal(cmpVersion('0.2.0', '0.10.0'), -1);
  assert.equal(cmpVersion('v1.0.0', '1.0'), 0);
  assert.equal(cmpVersion('0.3.0', '0.2.9'), 1);
  assert.equal(bundleOf('/Applications/MeetingWithAI.app/Contents/MacOS/MeetingWithAI'), '/Applications/MeetingWithAI.app');
  assert.equal(bundleOf('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), null, '開發時不更新');
  const run = { version: '0.2.0', commit: 'aaa', built_at: 't1' };
  assert.equal(isNewer({ version: '0.2.0', commit: 'bbb', source: 'local' }, run), true, '本地發佈：commit 不同就換');
  assert.equal(isNewer({ version: '0.2.0', commit: 'aaa', built_at: 't1', source: 'local' }, run), false);
  assert.equal(isNewer({ version: '0.2.0', commit: 'v0.2.0', source: 'github' }, run), false, 'GitHub：同版本不換');
  assert.equal(isNewer({ version: '0.3.0', source: 'github' }, run), true);
  assert.equal(isNewer({ version: '0.1.0', commit: 'zzz', source: 'local' }, run), false, '舊版不換');
});

test('GitHub：比較新且 SHA-256 對得上才放進更新區；對不上、沒有 .sha256、同版本都不放', { skip: !mac }, async () => {
  const tmp = tmpdir();
  try {
    fakeApp(path.join(tmp, 'src'));
    const zipPath = path.join(tmp, 'MeetingWithAI-0.3.0-arm64-mac.zip');
    execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(tmp, 'src', APP_NAME), zipPath]);
    const zip = fs.readFileSync(zipPath);
    let sum = `${crypto.createHash('sha256').update(zip).digest('hex')}  MeetingWithAI-0.3.0-arm64-mac.zip\n`;
    let tag = 'v0.3.0';
    let withSum = true;
    const srv = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${srv.address().port}`;
      if (req.url === '/repos/o/r/releases/latest') {
        const assets = [{ name: 'MeetingWithAI-0.3.0-arm64-mac.zip', browser_download_url: `${base}/zip` }];
        if (withSum) assets.push({ name: 'MeetingWithAI-0.3.0-arm64-mac.zip.sha256', browser_download_url: `${base}/sum` });
        res.end(JSON.stringify({ tag_name: tag, assets, html_url: 'x' }));
      } else if (req.url === '/zip') res.end(zip);
      else if (req.url === '/sum') res.end(sum);
      else { res.statusCode = 404; res.end(); }
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const api = `http://127.0.0.1:${srv.address().port}`;
    const dir = path.join(tmp, 'updates');
    try {
      assert.deepEqual(await checkGithub({ repo: 'o/r', current: '0.3.0', dir, api }), { status: 'latest', version: '0.3.0' });
      assert.equal(staged(dir), null);
      withSum = false;
      await assert.rejects(checkGithub({ repo: 'o/r', current: '0.2.0', dir, api }), /沒有 .*\.sha256/);
      withSum = true;
      const good = sum;
      sum = `${'0'.repeat(64)}  x\n`;
      await assert.rejects(checkGithub({ repo: 'o/r', current: '0.2.0', dir, api }), /SHA-256 對不上/);
      assert.equal(staged(dir), null, '核對失敗不能放進更新區');
      sum = good;
      assert.deepEqual(await checkGithub({ repo: 'o/r', current: '0.2.0', dir, api }), { status: 'staged', version: '0.3.0' });
      const s = staged(dir);
      assert.equal(s.info.source, 'github');
      assert.equal(readStamp(s.app).version, '0.3.0', '補上 mwai-build.json');
      assert.deepEqual(await checkGithub({ repo: 'o/r', current: '0.2.0', dir, api }), { status: 'already-staged', version: '0.3.0' });
      tag = 'v0.2.0';
      assert.equal((await checkGithub({ repo: 'o/r', current: '0.2.0', dir, api })).status, 'latest');
    } finally { srv.close(); }
    await assert.rejects(checkGithub({ repo: 'o/r', current: '0.2.0', dir, api: 'http://127.0.0.1:1' }), 'GitHub 連不上要丟錯，不當成已是最新');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('套用新版：等 app 結束才換、換完清掉更新區並重新打開；app 不結束就不換', { skip: !mac, timeout: 20000 }, async () => {
  const tmp = tmpdir();
  try {
    const dest = fakeApp(path.join(tmp, 'Applications'), { version: '0.2.0', commit: 'old' });
    const dir = path.join(tmp, 'updates');
    stageApp(fakeApp(path.join(tmp, 'build'), { version: '0.2.0', commit: 'new' }), dir, { version: '0.2.0', commit: 'new', source: 'local' });
    const app = spawn('sleep', ['1']); // 代表開著的 app
    const marker = path.join(tmp, 'relaunched');
    const t0 = Date.now();
    const sh = spawn('/bin/sh', ['-c', applyScript({ dir, dest, pid: app.pid, relaunch: true, openCmd: `touch ${marker} #` })]);
    let out = ''; sh.stdout.on('data', (d) => { out += d; });
    assert.equal(readStamp(dest).commit, 'old', 'app 還開著時不動');
    const code = await new Promise((r) => sh.on('exit', r));
    assert.equal(code, 0, out);
    assert.ok(Date.now() - t0 >= 900, '等 app 結束才換');
    assert.equal(readStamp(dest).commit, 'new');
    assert.equal(staged(dir), null, '更新區清掉');
    assert.ok(fs.existsSync(marker), '重新打開');
    // app 一直不結束：逾時就放棄，原本的 app 不動（把等待上限改短來測）
    stageApp(fakeApp(path.join(tmp, 'build2'), { version: '0.2.0', commit: 'newer' }), dir, { version: '0.2.0', commit: 'newer', source: 'local' });
    const stuck = spawn('sleep', ['30']);
    const r = spawn('/bin/sh', ['-c', applyScript({ dir, dest, pid: stuck.pid }).replace('-gt 600', '-gt 5')]);
    assert.equal(await new Promise((x) => r.on('exit', x)), 1);
    stuck.kill();
    assert.equal(readStamp(dest).commit, 'new', '沒換成功時原本的 app 不動');
    assert.ok(staged(dir), '更新區留著，下次再換');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('切回 app 時要不要問：有新版、不在台上、按過稍後的那一版一小時內不再問', () => {
  const ready = { version: '0.2.1', commit: 'v0.2.1', built_at: 't' };
  assert.equal(shouldPrompt({ ready: null }), false);
  assert.equal(shouldPrompt({ ready }), true);
  assert.equal(shouldPrompt({ ready, quiet: true }), false, '純播放、全螢幕不問');
  const snoozed = { key: promptKey(ready), at: 1000 };
  assert.equal(shouldPrompt({ ready, snoozed, now: 1000 + 59 * 60 * 1000 }), false);
  assert.equal(shouldPrompt({ ready, snoozed, now: 1000 + 61 * 60 * 1000 }), true);
  assert.equal(shouldPrompt({ ready: { ...ready, version: '0.2.2' }, snoozed, now: 2000 }), true, '更新的另一版照問');
});
