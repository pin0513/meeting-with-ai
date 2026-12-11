// 選取元素後的選單（docs/14 E12）：點投影片上的元素 → 元素旁邊跳出「記筆記／問 AI／請 AI 修改／改樣式／取消選取」；
// 選了就打開對應的輸入框並拿到焦點，輸入框上方帶著元素的位置與文字結構；點選單不會讓簡報把點擊當成翻頁。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('選取元素 → 選單 → 記筆記／問 AI／請 AI 修改／改樣式／取消，各自帶入元素與文字結構', { timeout: 180000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-pick-')));
  try {
    const out = path.join(tmp, 'out.json');
    const t = { slide: 2, text: '第二頁：本季目標' };
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { key: 'Right', times: 1 },
      { panel_probe: true },
      { mark: t }, { pick_menu: 'look' }, { pick_menu: 'note' },
      { note: '標題要更醒目' },
      { mark: t }, { pick_menu: 'ask' },
      { mark: t }, { pick_menu: 'edit' },
      { mark: t }, { pick_menu: 'style' },
      { mark: t }, { pick_menu: 'cancel' },
      { tour: true },
    ]));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), '--bot', 'demo',
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'), '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const pm = Object.fromEntries(res.steps.filter((x) => x.step === 'pick_menu').map((x) => [x.action, x]));
    const all = JSON.stringify(pm, null, 1);
    assert.deepEqual(pm.look.menu, ['記筆記', '問 AI', '請 AI 修改', '改樣式', '取消選取']);
    assert.match(pm.look.menu_title, /<h2>「第二頁：本季目標」/);
    for (const a of ['note', 'ask', 'edit', 'style', 'cancel']) {
      assert.equal(pm[a].page_after, 2, `點「${a}」不能讓簡報翻頁：${all}`);
      assert.equal(pm[a].menu_open_after, false, `${a} 之後選單關掉`);
    }
    assert.deepEqual([pm.note.mode, pm.note.focused, pm.note.collapsed], ['edit', 'note-input', false], all);
    assert.ok(pm.note.chips.some((c) => /第 2 頁/.test(c) && /h2/.test(c) && /第二頁：本季目標/.test(c)), `筆記輸入框上方帶著元素位置與文字：${all}`);
    assert.deepEqual([pm.ask.mode, pm.ask.focused, pm.ask.chat_role], ['chat', 'chat-input', 'responder'], all);
    assert.ok(pm.ask.chips.some((c) => /第二頁：本季目標/.test(c)), all);
    assert.deepEqual([pm.edit.mode, pm.edit.focused, pm.edit.chat_role], ['chat', 'chat-input', 'editor'], all);
    assert.deepEqual([pm.style.mode, pm.style.focused], ['edit', 'btn-style-red'], all);
    assert.equal(pm.cancel.selection, null);
    assert.deepEqual(pm.cancel.chips, []);
    // 示範 AI：AI 的按鈕可以按，對話框上方寫明是示範用、不會有花費（docs/14 E14）
    const pp = res.steps.find((x) => x.step === 'panel_probe');
    assert.equal(pp.chat_mode.disabled, false);
    assert.equal(pp.page_menu_visible, false, '還沒選取時投影片上不能有選單的空框（2026-12-10 截圖：左上角多一塊）');
    assert.match(pp.demo_note ?? '', /示範用的 AI 助手.*不會有花費/);
    assert.equal(pm.look.menu_disabled.length, 0);
    // 筆記綁在選取的元素上
    const note = res.steps.find((x) => x.step === 'note');
    assert.ok(note, JSON.stringify(res.steps.map((x) => x.step)));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
