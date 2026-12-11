// 簡報助手單頁分析的純計算（第 1 層）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whitespaceRatio, consistency, controllability, fontSummary, shortenSource } from '../src/page-analysis.mjs';

test('留白度：背景色像素比例（BGRA）', () => {
  const px = (r, g, b) => [b, g, r, 255];
  const bmp = Buffer.from([...Array(75).fill(px(246, 247, 249)).flat(), ...Array(25).fill(px(20, 30, 40)).flat()]);
  assert.equal(whitespaceRatio(bmp, { step: 1 }), 0.75);
});

test('樣式一致性：同樣式 100 分；標題字級與位置不同就扣分；四項分數照實列出', () => {
  const page = (size, x, fonts) => ({ scale: 1, title: { size, x, y: 0.1 }, leaves: fonts.map((f, i) => ({ font: f, size: 22 + i })) });
  assert.equal(consistency(page(38, 0.05, ['Noto']), page(38, 0.05, ['Noto'])).score, 100);
  const c = consistency(page(38, 0.05, ['Noto']), page(52, 0.3, ['Noto', 'Arial']));
  assert.ok(c.score < 60, JSON.stringify(c));
  assert.deepEqual(Object.keys(c.parts), ['title_size', 'title_position', 'fonts', 'sizes']);
  assert.equal(consistency(null, page(38, 0, [])), null);
});

test('結構可控性：扣分項各自列出', () => {
  const r = controllability({ inline_styles: 3, absolute: 2, max_depth: 10, elements: 150 });
  assert.deepEqual(r.minus, { inline_styles: 6, absolute: 6, depth: 4, elements: 3 });
  assert.equal(r.score, 81);
});

test('字體字級摘要與原始碼裡的圖片資料省略', () => {
  const s = fontSummary({ leaves: [{ font: 'Noto', size: 22.4, text: '五個字喔喔' }, { font: 'Noto', size: 16, text: 'ab c' }] });
  assert.deepEqual(s, { fonts: { Noto: 8 }, sizes: { 22: 5, 16: 3 }, smallest: 16 });
  const html = `<img src="data:image/png;base64,${'A'.repeat(4000)}">`;
  assert.match(shortenSource(html), /data:image\/png;base64,…（圖片資料 3 KB 已省略）/);
});
