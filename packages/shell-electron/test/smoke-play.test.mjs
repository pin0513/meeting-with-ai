// 純播放（docs/14 E10）：右邊常駐欄在播放時收掉，改成右下角的浮動工具列；⌘⇧2 是開關（再按一次回到進來前的模式）；
// 放大鏡在播放時用工具列或 ⌘⇧M 開關，倍率用工具列的 −／＋。工具列是獨立的 view，放大時不會跟著被放大。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');

test('播放：浮動工具列只在播放時出現；結束播放與 ⌘⇧2 都回到進來前的模式；放大鏡可用工具列或 ⌘⇧M 開關、調倍率', { timeout: 150000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-play-')));
  try {
    const out = path.join(tmp, 'out.json');
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { mode: 'script' },
      { playbar: 'look' },
      { hotkey: 'mode.play' },
      { playbar: 'look' },
      { playbar: 'magnify' },
      { playbar: 'in' },
      { playbar: 'out' },
      { hotkey: 'magnifier.toggle' },
      { playbar: 'look' },
      { hotkey: 'magnifier.toggle' },
      { playbar: 'look' },
      { playbar: 'exit' },
      { mode: 'chat' },
      { hotkey: 'mode.play' },
      { playbar: 'look' },
      { hotkey: 'mode.play' },
      { playbar: 'look' },
    ]));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), '--bot', 'demo',
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'), '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 120000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const pb = res.steps.filter((x) => x.step === 'playbar');
    const all = JSON.stringify(pb, null, 1);
    const [notPlay, inPlay, magOn, magIn, magOut, hkOn, hkOff, exit, chatPlay, chatBack] = pb;
    assert.equal(notPlay.shown, false, '不是播放時沒有工具列');
    assert.equal(inPlay.mode, 'play');
    assert.equal(inPlay.shown, true, '播放時出現工具列');
    const d = inPlay.deck_bounds;
    assert.ok(inPlay.bounds.x + inPlay.bounds.width <= d.x + d.width && inPlay.bounds.y + inPlay.bounds.height <= d.y + d.height && inPlay.bounds.width > 200, `工具列在投影片右下角：${all}`);
    assert.equal(inPlay.level_text, '1×');
    assert.deepEqual([magOn.page_magnify, magOn.level_text, magOn.magnify_active], [2, '2×', true], '工具列開放大鏡');
    assert.match(magOn.page_transform, /scale\(2\)/);
    assert.equal(magIn.page_magnify, 2.5, '＋ 加大倍率');
    assert.equal(magOut.page_magnify, 2, '− 縮小倍率');
    assert.equal(hkOn.page_magnify, 1, '⌘⇧M 關掉放大鏡');
    assert.equal(hkOn.magnify_active, false);
    assert.equal(hkOff.page_magnify, 2, '⌘⇧M 再開');
    assert.equal(exit.mode, 'script', '「結束播放」回到進來前的逐字稿模式');
    assert.equal(exit.shown, false);
    assert.deepEqual([chatPlay.mode, chatPlay.shown], ['play', true]);
    assert.equal(chatBack.mode, 'chat', '⌘⇧2 再按一次回到進來前的對話模式');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
