// 快速搜尋（docs/14 E13）與 AI 助手不啟用（E14）。
// 搜尋比對使用者看到的字：script 畫出來的頁碼找得到；只在原始碼裡的字（<title>、註解、script、class 名稱）找不到。結果用縮圖列出，點了翻過去。
// 沒有接 AI 助手時：對話模式、AI 頭像等按鈕停用，選單裡的對應項目也停用；選取元素後的選單「問 AI」「請 AI 修改」停用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('快速搜尋看得到的字、縮圖結果、點了翻頁；AI 助手不啟用時 AI 的按鈕都停用', { timeout: 180000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-search-')));
  try {
    const out = path.join(tmp, 'out.json');
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { panel_probe: true },
      { hotkey: 'mode.chat' }, { panel_probe: true },
      { search: '本季目標' },
      { search: '2 / 6' },
      { search: '阿哲' },
      { search: '設計稿 小美' },
      { search: '合成樣本' }, { search: 'classList' }, { search: 'lead' },
      { search: '第' },
      { search: '阿哲' }, { search_open: 0 },
      { key: 'Left', times: 2 },
      { mark: { slide: 2, text: '第二頁：本季目標' } }, { pick_menu: 'look' }, { pick_menu: 'cancel' },
    ]));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'),
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'), '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const all = JSON.stringify(res.steps, null, 1);
    // AI 助手不啟用
    const [p0, p1] = res.steps.filter((x) => x.step === 'panel_probe');
    for (const k of ['chat_mode', 'rail_chat', 'rail_ai', 'avatar']) {
      assert.equal(p0[k].disabled, true, `${k} 要停用：${all}`);
      assert.match(p0[k].title, /AI 助手沒有啟用/);
    }
    assert.deepEqual(p0.menu_enabled, { 'mode.chat': false, 'ask.quick': false, 'ai_window.toggle': false, 'search.quick': true });
    assert.equal(p0.demo_note, null);
    assert.equal(p1.mode, 'edit', '按對話模式的熱鍵也進不去');
    assert.match(p1.message, /AI 助手沒有啟用/);
    const pm = res.steps.find((x) => x.step === 'pick_menu');
    assert.deepEqual(pm.menu_disabled, ['ask', 'edit'], '選取後的選單：問 AI、請 AI 修改停用');
    // 搜尋
    const S = Object.fromEntries(res.steps.filter((x) => x.step === 'search').map((x) => [x.q, x]));
    assert.deepEqual(S['本季目標'].results.map((x) => x.page), [2], all);
    assert.equal(S['本季目標'].results[0].mark, '本季目標');
    assert.ok(S['本季目標'].results[0].thumb_w >= 300, '結果是縮圖');
    assert.match(S['本季目標'].meta, /出現在 1 頁/);
    assert.deepEqual(S['2 / 6'].results.map((x) => x.page), [2], 'script 畫出來的頁碼是看得到的字');
    assert.deepEqual(S['阿哲'].results.map((x) => x.page), [4], '表格裡的字');
    assert.deepEqual(S['設計稿 小美'].results.map((x) => x.page), [4], '相鄰兩格之間有空白，照看到的樣子比對');
    for (const q of ['合成樣本', 'classList', 'lead']) {
      assert.equal(S[q].total, 0, `「${q}」只在原始碼裡，不能搜到：${JSON.stringify(S[q])}`);
      assert.match(S[q].meta, /找不到/);
    }
    assert.deepEqual(S['第'].results.map((x) => x.page), [2, 3, 4, 5, 6]);
    assert.equal(res.steps.find((x) => x.step === 'search_open').page, 4, '點縮圖翻到那一頁');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
