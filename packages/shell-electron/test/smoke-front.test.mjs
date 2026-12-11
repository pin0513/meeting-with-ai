// 簡報與助手窗互換到前景（docs/14 E16）：⌘⇧J 來回切；助手窗的「回到簡報」把助手縮回頭像、簡報到前景；
// 側欄的「AI」（展開頭像）也算把助手叫到前景。沒有接 AI 時這個熱鍵停用（另見 smoke-search）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('⌘⇧J 與「回到簡報」：簡報和助手窗互換到前景', { timeout: 150000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-front-')));
  try {
    const out = path.join(tmp, 'out.json');
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { front: 'look' },
      { hotkey: 'window.swap' }, { front: 'look' },
      { front: 'btn-to-deck' },
      { hotkey: 'window.swap' }, { front: 'look' },
      { hotkey: 'window.swap' }, { front: 'look' },
      { rail: 'avatar.toggle' }, { front: 'look' },
    ]));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), '--bot', 'demo',
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'), '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 120000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const f = res.steps.filter((x) => x.step === 'front');
    const all = JSON.stringify(f, null, 1);
    const [start, swap1, toDeck, swap2, swap3, rail] = f;
    assert.equal(start.expanded, false, all);
    assert.deepEqual([swap1.front, swap1.expanded], ['assistant', true], `⌘⇧J 叫出助手：${all}`);
    assert.equal(swap1.avatar_focus, 'input', '焦點在助手的輸入框');
    assert.ok(swap1.avatar_bounds.width >= 400);
    assert.deepEqual([toDeck.front, toDeck.expanded], ['deck', false], `「回到簡報」：助手縮回頭像：${all}`);
    assert.equal(toDeck.avatar_bounds.width, 96);
    assert.deepEqual([swap2.front, swap2.expanded], ['assistant', true]);
    assert.deepEqual([swap3.front, swap3.expanded], ['deck', false], '再按一次換回簡報');
    assert.deepEqual([rail.front, rail.expanded], ['assistant', true], '側欄「AI」也是叫出助手');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
