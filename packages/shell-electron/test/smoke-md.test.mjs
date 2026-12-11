// Markdown 與 HTML 檢視器（docs/14 E15）：AI 的回答不直接印出 markdown 符號。
// 示範 AI 回「這頁講什麼」是清單（- 開頭）；回「這頁的 html 結構」是粗體＋行內程式碼＋```html 區塊＋清單。
// 對話模式要畫成清單、粗體、程式碼；html 區塊走 HTML 檢視器（sandbox iframe，預設看畫面，可切到原始碼）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('AI 的回答畫成 markdown；html 區塊用 HTML 檢視器（畫面／原始碼）', { timeout: 180000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-md-')));
  try {
    const out = path.join(tmp, 'out.json');
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { key: 'Right', times: 1 },
      { mode: 'chat' },
      { chat: { ask: '這頁講什麼？' } }, { md_probe: 'chat' },
      { chat: { ask: '這頁的 html 結構' } }, { md_probe: 'chat' }, { md_probe: 'chat', toggle: 'source' }, { md_probe: 'chat', toggle: 'render' },
    ]));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(path.join(ROOT, 'node_modules/.bin/electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), '--bot', 'demo',
      '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'), '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    const [list, html, src, back] = res.steps.filter((x) => x.step === 'md_probe');
    const all = JSON.stringify([list, html, src, back], null, 1);
    // 1. 清單
    assert.equal(list.rendered, true, all);
    assert.ok(list.items >= 2, `「- 」畫成清單項目：${all}`);
    assert.equal(list.raw, false, `畫面上不能看到 markdown 符號：${all}`);
    // 2. 粗體、行內程式碼、HTML 檢視器（預設看畫面）
    assert.ok(html.bold.some((b) => /第 2 頁「第二頁：本季目標」的 HTML 結構/.test(b)), all);
    assert.ok(html.code.includes('deck_slide'), all);
    assert.equal(html.frames.length, 1, all);
    assert.deepEqual([html.frames[0].sandbox, html.frames[0].shown, html.frames[0].has_h2], ['', true, true], 'sandbox iframe（不執行 script），預設看畫面');
    assert.equal(html.src[0].shown, false);
    assert.equal(html.raw, false, all);
    // 3. 切到原始碼，再切回畫面
    assert.deepEqual([src.frames[0].shown, src.src[0].shown], [false, true], all);
    assert.match(src.src[0].text, /<section|<h2/);
    assert.deepEqual([back.frames[0].shown, back.src[0].shown], [true, false]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
