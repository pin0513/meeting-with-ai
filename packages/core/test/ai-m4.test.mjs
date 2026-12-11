// M4 的純函式：出處核對、觸發條件、會議記錄投影、回應輪一致性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchFactPattern, quoteKey, renderMinutes, triggerMatches, turnProblems, verifyQuote } from '../src/index.mjs';

test('出處核對：不計較標點、空白、全形半形；少於 4 個字一律不算', () => {
  assert.equal(verifyQuote('逾期件數以週五 18:00 為準。', '逾期件數以週五18：00為準'), true);
  assert.equal(verifyQuote('ＡＢＣ 逾期 12 件', 'abc逾期12件'), true);
  assert.equal(verifyQuote('逾期 12 件', '逾期 13 件'), false);
  assert.equal(verifyQuote('逾期 12 件', '逾期'), false);
  assert.equal(quoteKey('（第 1 週）'), '第1週');
});

test('觸發條件：前綴樣式與 where 等值', () => {
  assert.equal(matchFactPattern('note.*', 'note.created'), true);
  assert.equal(matchFactPattern('note.*', 'notes.created'), false);
  const t = { fact: 'note.created', where: { 'data.kind': 'note' } };
  assert.equal(triggerMatches(t, { type: 'note.created', data: { kind: 'note' } }), true);
  assert.equal(triggerMatches(t, { type: 'note.created', data: { kind: 'question' } }), false);
});

test('minutes.md：依寫入順序，沒有條目時不產生', () => {
  assert.equal(renderMinutes({ notes: {} }), null);
  const n = (id, seq, body, slide) => ({ id, kind: 'minutes', created_seq: seq, body, slide: slide && { index: slide }, author: { display: 'ai' } });
  const text = renderMinutes({ notes: { b: n('b', 9, '第二條', null), a: n('a', 5, '第一條', 2), c: { id: 'c', kind: 'note', created_seq: 1, body: 'x', author: { display: 'p' } } } });
  assert.equal(text, '# 會議記錄\n\n- （第 2 頁，ai，#5）第一條\n- （整場，ai，#9）第二條\n');
});

const F = (seq, type, data) => ({ seq, type, data });
test('回應輪一致性：正確的序列沒有問題', () => {
  assert.deepEqual(turnProblems([
    F(1, 'ai.asked', { turn: 't_0001' }), F(2, 'ai.turn.started', { turn: 't_0001', trigger: { type: 'ai.asked', seq: 1 } }),
    F(3, 'ai.cancelled', { turn: 't_0001' }), F(4, 'ai.turn.completed', { turn: 't_0001' }),
  ]), []);
});

test('做壞：ai.asked 與 ai.turn.started 各配一次編號（M4 實際犯過的錯）→ 抓得到', () => {
  const p = turnProblems([
    F(1, 'ai.asked', { turn: 't_0001' }), F(2, 'ai.turn.started', { turn: 't_0002', trigger: { type: 'ai.asked', seq: 1 } }),
    F(3, 'ai.cancelled', { turn: 't_0001' }), F(4, 'ai.turn.completed', { turn: 't_0001' }),
  ]);
  assert.equal(p.length, 2);
  assert.match(p[0], /t_0002 與 ai.asked/);
  assert.match(p[1], /沒有開始過/);
});

test('做壞：同一輪結束兩次 → 抓得到', () => {
  assert.match(turnProblems([F(1, 'ai.turn.started', { turn: 't_0001', trigger: { type: 'deck.navigated', seq: 0 } }), F(2, 'ai.turn.completed', { turn: 't_0001' }), F(3, 'ai.turn.completed', { turn: 't_0001' })])[0], /結束了兩次/);
});
