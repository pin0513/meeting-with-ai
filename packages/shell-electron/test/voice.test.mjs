// 語音模組（第 1 層）。不出聲：用 fake。真的 say 會出聲，只在設了 MWAI_TEST_SAY=1 時執行（verify 與 pre-commit 不出聲）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoice, detectVoice } from '../src/voice.mjs';

test('語音偵測：macOS 用 say、Windows 用 SAPI、其他平台沒有語音（靜音模式）', () => {
  assert.equal(detectVoice('win32'), 'sapi');
  assert.equal(detectVoice('linux'), null);
  if (process.platform === 'darwin') assert.equal(detectVoice('darwin'), 'say');
});

test('fake 語音：念完回報 cancelled false；新的一段會先停掉上一段（回報 cancelled true）', async () => {
  const v = createVoice('fake', { fakeMs: 30 });
  const first = v.speak('第一段');
  const second = v.speak('第二段');
  assert.deepEqual(await first, { cancelled: true, error: null });
  assert.deepEqual(await second, { cancelled: false, error: null });
  assert.deepEqual(v.spoken, ['第一段', '第二段']);
});

test('語音程式失敗：回報 error，不當成念完', async () => {
  const r = await createVoice('fail').speak('x');
  assert.equal(r.cancelled, false);
  assert.match(r.error, /失敗/);
});

test('macOS 的 say：停止時回報 cancelled（音量不檢查，念的時間很短）', { skip: (process.platform !== 'darwin' || process.env.MWAI_TEST_SAY !== '1') && '只在 macOS 且 MWAI_TEST_SAY=1 時執行' }, async () => {
  const v = createVoice('say', { rate: 400 });
  const p = v.speak('測試');
  v.stop();
  assert.deepEqual(await p, { cancelled: true, error: null });
});

test('speechText：去掉模擬 AI 標記、條列符號、網址與程式碼框；換行變句號但不疊在標點後；太長在句號處截斷', async () => {
  const { speechText } = await import('../src/voice.mjs');
  assert.equal(speechText('【模擬 AI】第 2 頁「標題」的重點：\n- 寫下完成定義\n- 寫下上限'), '第 2 頁「標題」的重點：寫下完成定義。寫下上限');
  assert.equal(speechText('看 https://example.com/a 這裡\n```js\nx()\n```\n`deck_goto` 可以翻頁'), '看 這裡。deck_goto 可以翻頁');
  assert.equal(speechText(''), '');
  const long = speechText('一二三四五六七八九十。'.repeat(40), 100);
  assert.ok(long.length <= 110 && long.endsWith('。（以下省略）'), long);
});
