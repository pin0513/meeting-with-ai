// M3B：真簡報試用發現的對版評分問題（第 1 層）。
// 現象：表格最前面插一欄、或元素前面插一個區塊時，文字沒變、全頁唯一的元素也掉進待安置（真簡報實測 0.4375 < 0.50）。
// 原因（已查證）：規格的門檻（0.85、0.50）是用技術驗證 4 的漸進式訊號量出來的（前後文 Dice 相似度、css_path 序列相似度、
//   子元素位置依距離遞減、表格標題相似度），core 實作卻全部用「相等得 1、不等得 0」。
// 這裡用合成樣本重現，並守住兩件事：位移時要綁回同一個元素；掛錯格時仍不能綁到別列的同字格子。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { parseHtml, slidesOf, buildAnchor, planReload } from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CFG = YAML.parse(read('specs/config-defaults/anchors.yaml'));
const GENERIC = YAML.parse(read('specs/config-defaults/deck-profiles/generic.yaml'));
const STAGE = YAML.parse(read('specs/config-defaults/deck-profiles/stage-hash.yaml'));

const markOf = (html, profile, slide, text, id) => {
  const slides = slidesOf(parseHtml(html), profile);
  return { id, status: 'bound', anchor: { ...buildAnchor({ deckRev: 1, slide: slides[slide - 1], text, stableAttrs: profile.stable_attrs || [], context: CFG.text_context }), id } };
};
const plan = (r1, r2, profile, marks) => planReload({ oldDoc: parseHtml(r1), newDoc: parseHtml(r2), profile, marks, revisions: [], fromRev: 1, toRev: 2, cfg: CFG });
const outcome = (p) => Object.fromEntries(p.marks.map((m) => [m.text, m.status === 'rebound' ? `rebound→${m.new_text}` : m.status]));

test('M3B 問題 2：表格最前面插一欄、元素前面插一個區塊，文字沒變的元素自動綁回同一個元素', () => {
  const R1 = read('fixtures/decks/fit-click-nav-6p.html');
  const R2 = read('fixtures/decks/fit-click-nav-6p.r2.html');
  const marks = [
    markOf(R1, GENERIC, 4, '部署到測試站', 'a_0001'),
    markOf(R1, GENERIC, 4, '小芳', 'a_0002'),
    markOf(R1, GENERIC, 4, '負責人', 'a_0003'),
    markOf(R1, GENERIC, 3, '風險：測試環境不穩定', 'a_0004'),
    markOf(R1, GENERIC, 5, '先補測試環境，再排下半季的三項。', 'a_0005'),
  ];
  const p = plan(R1, R2, GENERIC, marks);
  assert.deepEqual(outcome(p), {
    部署到測試站: 'rebound→部署到測試站',
    小芳: 'rebound→小芳',
    負責人: 'rebound→負責人',
    '風險：測試環境不穩定': 'rebound→風險：測試環境不穩定',
    '先補測試環境，再排下半季的三項。': 'rebound→先補測試環境，再排下半季的四項。',
  }, JSON.stringify(p.marks.map((m) => [m.text, m.status, m.score])));
});

test('M3B 問題 2：新欄插在「本週」前面時，不綁到新欄裡的同類格子（M3 報告列的未驗證項）', () => {
  const R1 = read('fixtures/decks/stage-hash-12p.html');
  // r2 的「上週」欄移到「本週」前面：每列的第 2、3 格對調
  const R2 = read('fixtures/decks/stage-hash-12p.r2.html')
    .replace('<th>本週</th><th>上週</th>', '<th>上週</th><th>本週</th>')
    .replace('<td>24 件</td><td>20 件</td>', '<td>20 件</td><td>24 件</td>')
    .replace('<td>逾期 12 件</td><td>逾期 9 件</td>', '<td>逾期 9 件</td><td>逾期 12 件</td>')
    .replace('<td>完成 33 件</td><td>完成 28 件</td>', '<td>完成 28 件</td><td>完成 33 件</td>');
  assert.match(R2, /<td>完成 28 件<\/td><td>完成 33 件<\/td>/);
  const marks = [markOf(R1, STAGE, 3, '逾期 12 件', 'a_0001'), markOf(R1, STAGE, 3, '完成 31 件', 'a_0002')];
  const out = outcome(plan(R1, R2, STAGE, marks));
  // 絕不能綁到上週那一格
  assert.notEqual(out['逾期 12 件'], 'rebound→逾期 9 件');
  assert.notEqual(out['完成 31 件'], 'rebound→完成 28 件');
  // 文字沒變、全頁唯一的格子要綁回去
  assert.equal(out['逾期 12 件'], 'rebound→逾期 12 件');
});

test('M3B 表格座標否決會擋：掛錯格的錯格分數已過 0.50，只靠否決才沒有綁上；table_coords 權重 0 時否決關掉', () => {
  const R1 = read('fixtures/decks/stage-hash-12p.html');
  const BAD = read('fixtures/decks/stage-hash-12p.wrong-cell.html');
  const m = markOf(R1, STAGE, 3, '逾期 12 件', 'a_0001');
  const p = plan(R1, BAD, STAGE, [m]);
  const x = p.marks[0];
  assert.equal(x.status, 'ambiguous');
  // 錯格（「新進」列的同字格子）是評分第一名而且過了樹比對的把關分數：拿掉否決就會自動綁到它
  assert.ok(x.score >= CFG.thresholds.tree_match_min_score, `錯格分數 ${x.score}`);
  assert.match(x.candidates[0].css_path, /tr:nth-child\(1\) > td:nth-child\(2\)$/);
  // 權重設成不看表格座標時，同一個情況就會綁上（做壞的設定 config-anchors-zero 靠這個在劇情裡失敗）
  const noCoords = { ...CFG, weights: { ...CFG.weights, table_coords: 0, text: CFG.weights.text + CFG.weights.table_coords } };
  const q = planReload({ oldDoc: parseHtml(R1), newDoc: parseHtml(BAD), profile: STAGE, marks: [m], revisions: [], fromRev: 1, toRev: 2, cfg: noCoords });
  assert.equal(q.marks[0].status, 'rebound');
});
