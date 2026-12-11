// docs/18 第 3 階段（S4）：重新指定 SOT 的四種情況判斷、頁面相似度、要問的那一題
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRepoint, dice, pageTexts, repointQuestion, similarPages } from '../src/repoint-kit.mjs';

const pages = ['季度回顧樣本 這一份是合成的樣本簡報', '第二頁：本季目標 目標一：推出兩個新功能', '第三頁：進度摘要 風險：測試環境不穩定', '第四頁：本週分工 前端 後端 測試', '第五頁：下一步 先補測試環境', '第六頁：謝謝 問題與討論'];

test('相似度：相同 1、小修改仍高於門檻、完全不同接近 0；一對一配對', () => {
  assert.equal(dice('一樣的字', '一樣的字'), 1);
  assert.ok(dice('目標一：推出兩個新功能', '目標一：推出三個新功能') >= 0.5);
  assert.ok(dice('目標一：推出兩個新功能', 'Quarterly revenue grew') < 0.1);
  assert.equal(similarPages(pages, pages), 6);
  assert.equal(similarPages([pages[0], pages[0]], [pages[0]]), 1, '一頁只能配一次');
});

test('四種情況：與備份相同 → 1；不同且沒修改 → 2；有修改 → 3；相似的頁不到三分之一 → 4；PDF 不判斷 4', () => {
  const base = { backupSha: 'a', oldTexts: pages };
  assert.equal(classifyRepoint({ ...base, newSha: 'a', workEdits: 3, newTexts: ['完全不同'] }).case, 1, '相同就是搬家，不看修改與相似度');
  const edited = [...pages]; edited[2] = '第三頁：進度摘要 風險：測試環境已經穩定';
  assert.equal(classifyRepoint({ ...base, newSha: 'b', workEdits: 0, newTexts: edited }).case, 2);
  assert.deepEqual(classifyRepoint({ ...base, newSha: 'b', workEdits: 2, newTexts: edited }), { case: 3, work: 2 });
  const alien = ['Quarterly revenue', 'Hiring plan', 'Roadmap', 'Q&A', pages[0]];
  assert.deepEqual(classifyRepoint({ ...base, newSha: 'b', workEdits: 0, newTexts: alien }), { case: 4, similar: 1, total: 6 });
  // 剛好三分之一不算另一份
  assert.equal(classifyRepoint({ ...base, newSha: 'b', workEdits: 0, newTexts: [pages[0], pages[1], 'x1', 'x2', 'x3', 'x4'] }).case, 2);
  assert.equal(classifyRepoint({ backupSha: 'a', newSha: 'b', workEdits: 0 }).case, 2, 'PDF：沒有每頁文字');
});

test('要問的那一題：情況 3 三個選項、情況 4 兩個選項，第一個是建議；情況 1、2 不問', () => {
  const q3 = repointQuestion(3, { work: 2 });
  assert.deepEqual(q3.options.map((o) => o.id), ['new', 'backup', 'both']);
  assert.match(q3.options[0].label, /2 筆修改（建議）/);
  const q4 = repointQuestion(4, { similar: 1, total: 6 });
  assert.deepEqual(q4.options.map((o) => o.id), ['both', 'new']);
  assert.match(q4.text, /相似的頁 1\/6/);
  assert.equal(repointQuestion(1), null);
  assert.equal(repointQuestion(2), null);
});

test('pageTexts 依 profile 切頁', () => {
  const html = '<section class="slide"><h1>一</h1><p>甲</p></section><section class="slide"><h2>二</h2></section>';
  assert.deepEqual(pageTexts(html, { slide_selector: 'section.slide', title_selectors: ['h1', 'h2'] }), ['一甲', '二']);
});
