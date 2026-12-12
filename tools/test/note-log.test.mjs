// tools/note-log.mjs：從 debug log 找出筆記模式每一輪，並判斷過不過（local-run 收尾與 tools/ai-smoke-note.mjs 共用）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factsOf, noteRuns, judge, formatRows } from '../note-log.mjs';

const line = (type, data, subject = {}) => JSON.stringify({ source: 'fact', level: 'info', message: type, detail: { type, data, subject } });
const asked = (turn, page) => line('ai.asked', { turn, prompt: `請把我在第 ${page} 頁「x」打的重點整理成一則筆記。` });
const done = (turn, stop, answer, ms = 9000) => line('ai.turn.completed', { turn, stop, duration_ms: ms, answer });
const note = (id, page, body) => line('note.created', { kind: 'note', body }, { note: id, slide: { index: page } });
const R = '〔第 2 頁：「客訴降到每週三件以下」〕';

function log() {
  return [
    JSON.stringify({ source: 'main', level: 'info', message: '啟動' }),
    asked('t1', 2), done('t1', 'end', `目標\n- a ${R}\n- b ${R}`), note('n1', 2, `目標\n- a ${R}\n- b ${R}\n\n— AI 整理\n原文：目標`),
    // 一般提問（不是筆記模式）與問答筆記：不算
    line('ai.asked', { turn: 't2', prompt: '這頁在講什麼？' }), done('t2', 'end', '答'), line('note.created', { kind: 'question', body: '問：…' }, { note: 'n2', slide: { index: 2 } }),
    asked('t3', 3), done('t3', 'end', `風險\n- c ${R}\n- d 〔第 3 頁：「沒有的字」〕\n- 答：e ${R}`),
    note('n3', 3, `風險\n- c ${R}\n- d\n- 答：e ${R}\n\n— AI 整理（拿掉 1 個對不到的出處）\n原文：風險？`),
    asked('t4', 5), line('ai.turn.cancelled', { turn: 't4', stop: 'cancelled', duration_ms: 90000 }), note('n4', 5, '下一步\n\n（沒整理：AI 逾時或被停止）'),
    // 工具面板手打的一般筆記（不是筆記模式）：不算
    note('n5', 5, '手打的筆記'),
    '這一行壞掉了 {',
  ].join('\n');
}

test('從 log 找出筆記模式每一輪：整理結果、出處留/拿、條列、答、秒數；一般提問不算', () => {
  const rows = noteRuns(factsOf(log()));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.turn, r.page, r.tidy, r.kept, r.dropped, r.refs_answer]),
    [['t1', 2, true, 2, 0, 2], ['t3', 3, true, 2, 1, 3], ['t4', 5, false, 0, 0, null]]);
  assert.equal(rows[0].title, '目標');
  assert.equal(rows[0].bullets, 2);
  assert.equal(rows[1].answer_line, true);
  assert.equal(rows[2].why, 'AI 逾時或被停止');
  assert.equal(rows[0].ms, 9000);
  assert.match(formatRows(rows), /AI 整理\s+2\/1/);
});

test('判斷：沒整理、沒有出處、拿掉超過 20%、則數不對，都要列出來', () => {
  const rows = noteRuns(factsOf(log()));
  const j = judge(rows, { runs: 4 });
  assert.equal(j.ok, false);
  assert.ok(j.fails.some((f) => f.includes('應有 4 則，實際 3 則')));
  assert.ok(j.fails.some((f) => f.includes('第 3 則（第 5 頁） 沒整理：AI 逾時或被停止')));
  assert.equal(j.dropped, 1);
  assert.equal(j.kept, 4);
  assert.ok(!j.fails.some((f) => f.includes('拿掉的出處')), '1/5 = 20% 剛好不算超過');
  const two = judge(rows.slice(0, 2), { runs: 2 });
  assert.equal(two.ok, true, two.fails.join('\n'));
  const noRef = judge([{ ...rows[0], kept: 0, dropped: 2, refs_answer: 2 }]);
  assert.ok(noRef.fails.some((f) => f.includes('沒有留下任何出處')));
  assert.ok(noRef.fails.some((f) => f.includes('拿掉的出處 100%')));
  const mismatch = judge([{ ...rows[0], refs_answer: 5 }]);
  assert.ok(mismatch.fails.some((f) => f.includes('對不起來')));
});

test('重點太少照原文存：沒有標記也配得到那一輪；手動 log 不算不合格，真 Claude 冒煙只在指定的那一次允許', () => {
  const text = [asked('t1', 6), done('t1', 'end', '〔照原文〕', 3000), note('n1', 6, 'tt'), note('n2', 6, '手打的筆記')].join('\n');
  const rows = noteRuns(factsOf(text));
  assert.equal(rows.length, 1, '手打的一般筆記不算');
  assert.deepEqual([rows[0].verbatim, rows[0].tidy, rows[0].why], [true, false, '重點太少，照原文存']);
  assert.equal(judge(rows, { allowVerbatim: true }).ok, true);
  assert.equal(judge(rows).ok, false);
  assert.equal(judge(rows, { allowVerbatim: [0] }).ok, true);
  assert.equal(judge(rows, { allowVerbatim: [1] }).ok, false);
  assert.match(formatRows(rows), /照原文/);
});
