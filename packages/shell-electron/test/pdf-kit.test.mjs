// PDF 對照檔的逐頁比對（docs/15）：對齊看內文（不含頁碼），夾在中間的頁按相似度配對
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPdfDeck, diffPages, diffSummary, pageEntry, titleOf } from '../src/pdf-kit.mjs';

const pg = (lines, { no = null, img = 'x' } = {}) => pageEntry({ index: 0, img: 'p.png', pngBytes: Buffer.from(img + (no ?? '')), items: [...lines.map((str, k) => ({ str, x: 10, y: 10 + k * 40, w: 100, size: k ? 20 : 30 })), ...(no ? [{ str: String(no), x: 900, y: 500, w: 10, size: 12 }] : [])] });
const deck = (pages) => pages.map(([lines, img], i) => pg(lines, { no: i + 1, img }));
const A = ['封面：第三季回顧', '準時率 92%'];
const B = ['逾期的三個原因', '需求變更', '測試環境排隊', '等客戶回覆'];
const C = ['下一季要決定的事', '加一套測試環境', '變更關卡誰把關'];

test('標題取字最大的那一行；文字層的第一個標題行變成 h2', () => {
  assert.equal(titleOf([{ str: '小字', y: 0, size: 10 }, { str: '大標題', y: 50, size: 30 }]), '大標題');
  const html = buildPdfDeck({ title: 't', pages: [{ img: 'pages/001.png', width: 1920, height: 1080, items: [{ str: '大標題', x: 0, y: 0, w: 100, size: 60 }, { str: '<內文>', x: 0, y: 100, w: 100, size: 30 }] }] });
  assert.match(html, /<h2 class="t" style="left:0\.0px;top:0\.0px;width:66\.7px;font-size:40\.0px">大標題<\/h2>/);
  assert.match(html, /&lt;內文&gt;/, '文字要跳脫');
});

test('只有頁碼變（前面插頁）：對齊內文，列成「只有畫面不同」，不算內容改動', () => {
  const d = diffPages(deck([[A], [B], [C]]), deck([[A], [['新插的一頁', '本季數字']], [B], [C]]));
  assert.deepEqual(d.added.map((x) => x.to), [2]);
  assert.deepEqual(d.changed.map((x) => [x.from, x.to, x.kind]), [[2, 3, 'image'], [3, 4, 'image']]);
  assert.equal(d.removed.length, 0);
  assert.match(diffSummary(d), /^新增 1 頁（新版第 2 頁）；2 頁內文沒變、只有畫面不同/);
});

test('刪一頁、改一頁、換掉整頁', () => {
  const d1 = diffPages(deck([[A], [B], [C]]), deck([[A], [C]]));
  assert.deepEqual([d1.removed.map((x) => x.from), d1.added, d1.changed.filter((c) => c.kind === 'text')], [[2], [], []]);
  const B2 = ['逾期的四個原因', '需求變更', '測試環境排隊', '等客戶回覆', '部署窗口太少'];
  const d2 = diffPages(deck([[A], [B], [C]]), deck([[A], [B2], [C]]));
  assert.deepEqual(d2.changed.filter((c) => c.kind === 'text').map((x) => [x.from, x.to]), [[2, 2]]);
  const d3 = diffPages(deck([[A], [B], [C]]), deck([[A], [['完全不同的內容', '另一個主題']], [C]]));
  assert.deepEqual([d3.removed.map((x) => x.from), d3.added.map((x) => x.to)], [[2], [2]], '相似度太低：算刪一頁、加一頁，不硬配');
});

test('兩頁對調：算「換了位置」，不算刪一頁加一頁', () => {
  const d = diffPages(deck([[A], [B], [C]]), deck([[A], [C], [B]]));
  assert.deepEqual([d.added, d.removed, d.changed.filter((c) => c.kind === 'text')], [[], [], []]);
  assert.deepEqual(d.moved.filter((m) => m.reordered).map((m) => [m.from, m.to]).length, 1);
  assert.match(diffSummary(d), /1 頁換了位置（舊第 \d 頁→新第 \d 頁）/);
  assert.equal(diffSummary(diffPages(deck([[A], [B]]), deck([[A], [B]]))), '每一頁都沒變');
});
