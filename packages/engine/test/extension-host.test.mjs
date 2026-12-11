// ExtensionHostPort（Node 版）：擴充有時間預算，逾時與例外都回報成故障，主執行緒不會被卡住（I14 的底層保證）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExtensionHost } from '../src/index.mjs';

function withExt(source, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-ext-')));
  fs.mkdirSync(path.join(dir, 'extensions'));
  fs.writeFileSync(path.join(dir, 'extensions', 'x.mjs'), source);
  const host = createExtensionHost();
  try { return fn(host, dir); } finally { host.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const DEF = { id: 'test.x', source: 'extensions/x.mjs' };
const IT = { type: 'deck.navigate', data: { by: 1 } };

test('睡 5000 毫秒的擴充：200 毫秒預算到就回報 timeout，總耗時遠小於 5000 毫秒', () => withExt(
  'export function middleware() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); }',
  (host, dir) => {
    const t0 = Date.now();
    const r = host.call(DEF, dir, IT, {}, 200);
    assert.equal(r.fault, 'timeout');
    // 第二次（換了新的 worker）一樣受預算限制
    assert.equal(host.call(DEF, dir, IT, {}, 200).fault, 'timeout');
    assert.ok(Date.now() - t0 < 1500, `耗時 ${Date.now() - t0} 毫秒`);
  },
));

test('丟例外的擴充回報 exception；放行與拒絕照實回報；路徑不能逃出設定目錄', () => {
  withExt('export function middleware() { throw new Error("壞了"); }', (host, dir) => {
    const r = host.call(DEF, dir, IT, {}, 2000);
    assert.equal(r.fault, 'exception');
    assert.match(r.message, /壞了/);
  });
  withExt('export function middleware(i) { return i.type === "deck.navigate" ? { reject: "不准翻" } : undefined; }', (host, dir) => {
    assert.deepEqual({ ...host.call(DEF, dir, IT, {}, 2000), elapsed_ms: 0 }, { ok: true, reject: '不准翻', elapsed_ms: 0 });
    assert.equal(host.call(DEF, dir, { type: 'rev.undo', data: {} }, {}, 2000).ok, true);
    assert.equal(host.call({ id: 'test.y', source: '../../etc/x.mjs' }, dir, IT, {}, 2000).fault, 'exception');
  });
});
