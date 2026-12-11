// M3 的純計算：修訂操作（set_text、set_attr、set_class）、寫回後核對、反向操作、樹比對、對版計畫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  parseHtml, slidesOf, buildAnchor, applyOps, invertOp, opKey, matchTrees, planReload, textSimilarity,
  OpVerifyFailed, composedText, normalizeText, replay,
} from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const P = YAML.parse(read('specs/config-defaults/deck-profiles/stage-hash.yaml'));
const CFG = YAML.parse(read('specs/config-defaults/anchors.yaml'));
const R1 = read('fixtures/decks/stage-hash-12p.html');
const R2 = read('fixtures/decks/stage-hash-12p.r2.html');
const BAD = read('fixtures/decks/stage-hash-12p.wrong-cell.html');

const mark = (html, slide, text, id) => {
  const slides = slidesOf(parseHtml(html), P);
  return { id, status: 'bound', anchor: { ...buildAnchor({ deckRev: 1, slide: slides[slide - 1], text, stableAttrs: P.stable_attrs || [], context: CFG.text_context }), id } };
};

test('set_text、set_attr、set_class 只改目標那一段位元組；反向操作還原成原檔', () => {
  const a = mark(R1, 3, '逾期 12 件', 'a_0001');
  const anchors = { a_0001: a.anchor };
  const ops = [
    { op: 'set_text', target: { anchor: 'a_0001' }, before: '逾期 12 件', after: '逾期 12 件（含 <延續> & 5 件）' },
    { op: 'set_attr', target: { anchor: 'a_0001' }, name: 'title', before: null, after: '來源 "週報"' },
    { op: 'set_class', target: { anchor: 'a_0001' }, before: [], after: ['hot', 'big'] },
    { op: 'set_style', target: { anchor: 'a_0001' }, prop: 'color', before: null, after: '#c0392b' },
  ];
  const out = applyOps(R1, ops, { anchors, profile: P, baseHtml: R1 });
  assert.match(out, /<td title="來源 &quot;週報&quot;" class="hot big" style="color: #c0392b">逾期 12 件（含 &lt;延續&gt; &amp; 5 件）<\/td>/);
  // 除了這一格，其他位元組完全相同
  const at = out.indexOf('<td title=');
  assert.equal(out.slice(0, at), R1.slice(0, at));
  assert.equal(out.slice(out.indexOf('</td>', at)), R1.slice(R1.indexOf('</td>', R1.indexOf('逾期 12 件'))));
  // 文字被改過之後，同一個定位點的下一個操作仍找得到元素（身分以來源快照確認、位置在工作副本找）
  const back = applyOps(out, [...ops].reverse().map(invertOp), { anchors, profile: P, baseHtml: R1 });
  assert.equal(back, R1);
});

test('寫回後重新解析核對：讀回的值不是 after 就整筆退回', () => {
  const a = mark(R1, 3, '逾期 12 件', 'a_0001');
  // 屬性名稱含空白：寫回之後瀏覽器（與這裡的解析器）會拆成兩個屬性，讀回的值不是 after
  assert.throws(() => applyOps(R1, [{ op: 'set_attr', target: { anchor: 'a_0001' }, name: 'data x', before: null, after: 'v' }], { anchors: { a_0001: a.anchor }, profile: P }), OpVerifyFailed);
});

test('opKey：同一個定位點的同一個屬性才算動到同一個地方', () => {
  const k = (op) => opKey({ target: { anchor: 'a_0001' }, ...op });
  assert.equal(k({ op: 'set_style', prop: 'color' }), k({ op: 'set_style', prop: 'color' }));
  assert.notEqual(k({ op: 'set_style', prop: 'color' }), k({ op: 'set_style', prop: 'font-size' }));
  assert.notEqual(k({ op: 'set_attr', name: 'title' }), k({ op: 'set_text' }));
});

test('樹比對：新欄插在中間時，舊格子對到新版同一列同一欄的格子；整段移除的元素沒有對到', () => {
  const o = parseHtml(R1);
  const n = parseHtml(R2);
  const map = matchTrees(o, n);
  const find = (doc, text) => [...function* walk(node) { for (const c of node.children || []) { if (c.type === 'element') { if (normalizeText(composedText(c)) === text) yield c; yield* walk(c); } } }(doc)].pop();
  assert.equal(normalizeText(composedText(map.get(find(o, '逾期 12 件')))), '逾期 12 件');
  assert.equal(normalizeText(composedText(map.get(find(o, '完成 31 件')))), '完成 33 件');
  assert.equal(map.get(find(o, '測試通過率 92%')), undefined);
  assert.ok(textSimilarity('完成 31 件', '完成 33 件') > textSimilarity('完成 31 件', '完成 28 件'));
});

test('對版計畫：r2 版是重新綁定 2、待安置 1、重新套用 1、衝突 1；掛錯格版把標記與修訂交給人', () => {
  const marks = [mark(R1, 3, '逾期 12 件', 'a_0001'), mark(R1, 3, '完成 31 件', 'a_0002'), mark(R1, 7, '測試通過率 92%', 'a_0003')];
  const revisions = [
    { id: 'r_0001', state: 'applied', deck_rev: 1, anchors: [], summary: '紅色', ops: [{ op: 'set_style', target: { anchor: 'a_0001' }, prop: 'color', before: null, after: '#c0392b' }] },
    { id: 'r_0002', state: 'applied', deck_rev: 1, anchors: [], summary: '含補登', ops: [{ op: 'set_text', target: { anchor: 'a_0002' }, before: '完成 31 件', after: '完成 31 件（含補登）' }] },
  ];
  const plan = (html) => planReload({ oldDoc: parseHtml(R1), newDoc: parseHtml(html), profile: P, marks, revisions, fromRev: 1, toRev: 2, cfg: CFG });
  const p2 = plan(R2);
  assert.deepEqual(p2.counts, { marks: { total: 3, rebound: 2, ambiguous: 0, orphaned: 1 }, revisions: { total: 2, rebased: 1, absorbed: 0, conflicted: 1, orphaned: 0 } });
  assert.deepEqual(p2.revisions.find((r) => r.id === 'r_0002').conflicts, [{ op_index: 0, before: '完成 31 件', after: '完成 31 件（含補登）', source: '完成 33 件' }]);
  const bad = plan(BAD);
  assert.equal(bad.marks.find((m) => m.id === 'a_0001').status === 'rebound', false);
  assert.equal(bad.revisions.find((r) => r.id === 'r_0001').decision, 'orphaned');
  // 新來源已經包含修改：判為已吸收
  const absorbed = plan(R1.replace('<td>逾期 12 件</td>', '<td style="color: #c0392b">逾期 12 件</td>'));
  assert.equal(absorbed.revisions.find((r) => r.id === 'r_0001').decision, 'absorbed');
});

test('讀模型：checkpoint 之後套用的修訂，rev.restored 之後變成 undone；之前的狀態回來', () => {
  const env = (seq, type, subject, data) => ({ seq, type, subject, data, phase: 'live', actor: { kind: 'human', id: 'paul' }, ts: '', sum: '' });
  const op = { op: 'set_style', target: { anchor: 'a_0001' }, prop: 'color', before: null, after: 'red' };
  const st = replay([
    env(1, 'rev.proposed', { rev: 'r_0001', deck_rev: 1 }, { summary: 'x', origin: 'direct', ops: [op] }),
    env(2, 'rev.applied', { rev: 'r_0001' }, { decided_by: 'human' }),
    env(3, 'rev.checkpointed', {}, { checkpoint: 'c_0001', reason: 'manual' }),
    env(4, 'rev.proposed', { rev: 'r_0002', deck_rev: 1 }, { summary: 'y', origin: 'direct', ops: [op] }),
    env(5, 'rev.applied', { rev: 'r_0002' }, { decided_by: 'human' }),
    env(6, 'rev.restored', {}, { to_seq: 3, checkpoint: 'c_0001', undone: ['r_0002'], inverse_ops_count: 1 }),
  ]);
  assert.equal(st.revisions.r_0001.state, 'applied');
  assert.equal(st.revisions.r_0002.state, 'undone');
  assert.equal(st.touched.a_0001, 6);
});

// 2026-12-10 真 Claude 實測：set_style 的 before 送空字串，工作副本是 null（沒有這個屬性），被當成 stale_base
test('sameOpValue set_style：null、undefined、空字串都算「沒有這個屬性」；有值時不分大小寫與前後空白', async () => {
  const { sameOpValue } = await import('../src/revision.mjs');
  const op = { op: 'set_style', prop: 'color' };
  assert.equal(sameOpValue(op, null, ''), true);
  assert.equal(sameOpValue(op, undefined, '  '), true);
  assert.equal(sameOpValue(op, ' RED ', 'red'), true);
  assert.equal(sameOpValue(op, null, 'red'), false);
  assert.equal(sameOpValue(op, 'rgb(242, 166, 121)', ''), false);
});
