// 本頁思維導圖：設計工具匯出的簡報（整頁包一層絕對定位外框、標題是 role="heading"）也要畫得出內容（第 1 層）。
// 2026-12-12 Paul 回報：這種簡報的思維導圖只有一個「第 3 頁」節點，頁標題也是空的。合成樣本 fixtures/decks/abs-frame-3p.html。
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

test('思維導圖穿過整頁外框：根是 role="heading" 的標題，下面列出內容，頁碼不列', { timeout: 120000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-mindmap-')));
  try {
    const deck = path.join(tmp, 'abs-frame-3p.html');
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/abs-frame-3p.html'), deck);
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify([
      { overview: 'open' },
      { overview_radial: { page: 2, choice: 'mindmap' } },
    ]));
    const out = path.join(tmp, 'out.json');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', deck], { env, encoding: 'utf8', timeout: 100000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
    const mind = res.steps.find((s) => s.step === 'overview_radial');
    const all = JSON.stringify(mind.mind_labels);
    assert.ok(mind.detail_title.includes('先建地圖，再問架構'), `頁標題要抓到 role="heading"：${mind.detail_title}`);
    assert.equal(mind.mind_labels.at(-1), '先建地圖，再問架構', `根節點（畫在最後）要是標題：${all}`);
    assert.ok(mind.mind_nodes >= 4, `外框裡的內容要列出來，不能只有根節點：${all}`);
    for (const t of ['示範重點甲', '示範重點乙', '示範重點丙']) assert.ok(mind.mind_labels.some((x) => x.startsWith(t)), `${t} 要在思維導圖裡：${all}`);
    assert.ok(!mind.mind_labels.some((x) => x.includes('2 / 3')), `頁碼（絕對定位的小元素）不列：${all}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
