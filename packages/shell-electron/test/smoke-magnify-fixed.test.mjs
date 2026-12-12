// 放大鏡：整頁放在 position: fixed 容器裡的簡報（設計工具匯出的 stage 模式，<html> 高度是 0），放大後不能變黑（第 1 層）。
// 2026-12-12 Paul 回報「放大鏡會變黑色」：<html> 加 transform 後，fixed 的容器改以 <html> 為定位基準，被壓成 0 高。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
// 量 fixed 容器的大小、畫面正中央是哪個元素、<html> 的 inline 樣式
const PROBE = `(() => { const m = document.querySelector('main').getBoundingClientRect(); const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  return { main_h: Math.round(m.height), main_w: Math.round(m.width), center: at ? (at.closest('.slide') ? 'slide' : at.tagName) : null, min_h: document.documentElement.style.minHeight, tf: document.documentElement.style.transform }; })()`;

test('放大鏡：fixed 容器裡的投影片放大後看得到（容器不被壓成 0 高），關掉後 <html> 恢復原樣', { timeout: 120000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-magfixed-')));
  try {
    const deck = path.join(tmp, 'fixed-stage-3p.html');
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fixed-stage-3p.html'), deck);
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { key: 'Right', times: 1 },
      { eval: { name: 'before', deck: PROBE } },
      { magnify: 'toggle' }, { magnify: 'in' }, { magnify: 'in' }, { magnify: 'in' },
      { eval: { name: 'x35', deck: PROBE } },
      { magnify: 'toggle' },
      { eval: { name: 'off', deck: PROBE } },
    ]));
    const out = path.join(tmp, 'out.json');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', deck], { env, encoding: 'utf8', timeout: 100000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
    const e = Object.fromEntries(res.steps.filter((s) => s.step === 'eval').map((s) => [s.name, s.deck]));
    const all = JSON.stringify(e);
    assert.ok(e.before.main_h > 0 && e.before.center === 'slide', `放大前要看得到投影片：${all}`);
    const mag = res.steps.filter((s) => s.step === 'magnify').at(-2);
    assert.equal(mag.level, 3.5, all);
    assert.equal(e.x35.tf, 'scale(3.5)', all);
    assert.ok(e.x35.main_h >= e.before.main_h, `放大後 fixed 容器不能被壓扁（變黑）：${all}`);
    assert.equal(e.x35.center, 'slide', `放大後畫面正中央要是投影片：${all}`);
    assert.deepEqual([e.off.tf, e.off.min_h], ['', ''], `關掉放大鏡後 <html> 恢復原樣：${all}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
