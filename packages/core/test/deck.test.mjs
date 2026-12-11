import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  parseHtml, querySelectorAll, detectProfile, slidesOf, buildAnchor, resolveAnchorExact,
  applyOps, OpNotSupported, textContent, normalizeText, pathTo, canAdvance, assertPhasesMatchCatalog,
  renderTemplate, promptFromTemplate, mergeLayers, checkMatcher, checkWhere, seededRandom, ulid,
} from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const profiles = fs.readdirSync(path.join(ROOT, 'specs/config-defaults/deck-profiles'))
  .map((f) => YAML.parse(read(`specs/config-defaults/deck-profiles/${f}`)));
const CTX = { prefix_chars: 32, suffix_chars: 32 };

test('解析器：位置、隱含結束、實體', () => {
  const src = '<ul><li>a<li>b &amp; c</ul><p>x<p>y';
  const doc = parseHtml(src);
  const lis = querySelectorAll(doc, 'ul > li');
  assert.equal(lis.length, 2);
  assert.equal(textContent(lis[1]), 'b & c');
  assert.equal(src.slice(lis[0].start, lis[0].startTagEnd), '<li>');
  assert.equal(querySelectorAll(doc, 'p').length, 2);
});

test('selector：子層、後代、屬性前綴、選擇器清單', () => {
  const doc = parseHtml('<main><h1>a</h1><div><h2>b</h2></div></main><section class="slide" id="s1"></section>');
  assert.equal(querySelectorAll(doc, 'main h1, main h2').length, 2);
  assert.equal(querySelectorAll(doc, 'main > h2').length, 0);
  assert.equal(querySelectorAll(doc, 'section.slide[id^="s"]').length, 1);
  assert.throws(() => querySelectorAll(doc, 'a:hover'), /不支援/);
});

test('辨識：stage-hash 樣本認成 stage-hash、12 頁；.page 樣本只認成 generic', () => {
  const a = parseHtml(read('fixtures/decks/stage-hash-12p.html'));
  const pa = detectProfile(a, profiles);
  assert.equal(pa.id, 'stage-hash');
  assert.equal(slidesOf(a, pa).length, 12);
  assert.equal(slidesOf(a, pa)[2].title, '逾期工單');
  const b = parseHtml(read('fixtures/decks/custom-page-class-4p.html'));
  assert.equal(detectProfile(b, profiles).id, 'generic');
  const pageClass = { id: 'page-class', priority: 35, detect: { all: [{ selector: 'body > .page', min: 2 }] }, slide_selector: 'body > .page', title_selectors: ['h1'] };
  const pb = detectProfile(b, [...profiles, pageClass]);
  assert.equal(pb.id, 'page-class');
  assert.equal(slidesOf(b, pb).length, 4);
});

test('定位點：找到格子、符合 schema 的欄位、精確解析回同一個元素', () => {
  const doc = parseHtml(read('fixtures/decks/stage-hash-12p.html'));
  const p = profiles.find((x) => x.id === 'stage-hash');
  const slides = slidesOf(doc, p);
  const a = buildAnchor({ deckRev: 1, slide: slides[2], text: '逾期 12 件', stableAttrs: p.stable_attrs, context: CTX });
  assert.equal(a.target.tag, 'td');
  assert.equal(a.target.text.exact, '逾期 12 件');
  assert.equal(a.target.role.kind, 'table_cell');
  assert.equal(normalizeText(textContent(resolveAnchorExact(slides, a, p.stable_attrs))), '逾期 12 件');
  assert.equal(buildAnchor({ deckRev: 1, slide: slides[0], text: '不存在的字', stableAttrs: [], context: CTX }), null);
});

test('修訂：set_style 只改目標的開始標籤，其餘位元組不變；增刪搬移元素的操作明確失敗', () => {
  const html = read('fixtures/decks/stage-hash-12p.html');
  const p = profiles.find((x) => x.id === 'stage-hash');
  const slides = slidesOf(parseHtml(html), p);
  const a = { ...buildAnchor({ deckRev: 1, slide: slides[2], text: '逾期 12 件', stableAttrs: p.stable_attrs, context: CTX }), id: 'a_0001' };
  const ops = [{ op: 'set_style', target: { anchor: 'a_0001' }, prop: 'color', before: null, after: '#c0392b' }];
  const out = applyOps(html, ops, { anchors: { a_0001: a }, profile: p });
  assert.equal(out.replace(' style="color: #c0392b"', ''), html);
  assert.match(out, /<td style="color: #c0392b">逾期 12 件<\/td>/);
  // 再套一次 after=null 會移除
  const back = applyOps(out, [{ ...ops[0], before: '#c0392b', after: null }], { anchors: { a_0001: a }, profile: p });
  assert.equal(back, html);
  // M3 實作了 set_text、set_attr、set_class；增刪搬移元素的操作仍明確失敗
  assert.throws(() => applyOps(html, [{ op: 'move_node', target: { anchor: 'a_0001' }, before: { parent: 'a_0001', index: 0 }, after: { parent: 'a_0001', index: 1 } }], { anchors: { a_0001: a }, profile: p }), OpNotSupported);
});

test('階段：轉換表與事件目錄一致；最短路徑', () => {
  assertPhasesMatchCatalog(JSON.parse(read('specs/schemas/event-catalog.json')).phases);
  assert.deepEqual(pathTo('setup', 'live'), ['prepare', 'ready', 'live']);
  assert.equal(canAdvance('setup', 'live'), false);
});

test('範本與合併', () => {
  const t = '列出這一頁的三個風險。頁：{{slide.title}}。補充：{{custom}}';
  const p = renderTemplate(t, { slide: { title: '數據' }, custom: '' });
  assert.equal(p, '列出這一頁的三個風險。頁：數據。補充：');
  assert.equal(promptFromTemplate(p, t), true);
  assert.equal(promptFromTemplate('別的文字', t), false);
  assert.deepEqual(mergeLayers({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { c: 3 }, l: [9] }), { a: { b: 1, c: 3 }, l: [9] });
});

test('比對條件', () => {
  assert.equal(checkMatcher(null, null), null);
  assert.notEqual(checkMatcher(undefined, null), null, '不存在的欄位不等於 null');
  assert.equal(checkMatcher(3, { gte: 2 }), null);
  assert.notEqual(checkMatcher(1, { gte: 2 }), null);
  assert.equal(checkMatcher([1, 2], { length: 2 }), null);
  assert.equal(checkWhere({ data: { message: 'anchors.yaml 不合法' } }, { 'data.message': { matches: 'anchors\\.yaml' } }), null);
  assert.equal(checkMatcher('a b c', { contains: ['a', 'c'] }), null);
});

test('ULID 可重現且符合格式', () => {
  const a = ulid(1767578400000, seededRandom(1));
  assert.equal(a, ulid(1767578400000, seededRandom(1)));
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
});
