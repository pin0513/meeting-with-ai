// 產生逐字稿（第 1 層）。用假的 SDK，不連網、不花錢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../../core/src/index.mjs';
import { generateTranscript } from '../src/transcript-gen.mjs';

const slides = Array.from({ length: 10 }, (_, i) => ({ index: i + 1, key: `s${i + 1}`, title: `第 ${i + 1} 頁`, lines: [`內容 ${i + 1}`] }));
const fakeSdk = (reply, calls) => async () => ({
  query: ({ prompt, options }) => {
    calls.push({ prompt, options });
    const idx = [...prompt.matchAll(/\[第 (\d+) 頁/g)].map((m) => Number(m[1]));
    return (async function* () { yield { type: 'result', subtype: 'success', total_cost_usd: 0.1, result: reply(idx) }; })();
  },
});

test('沒有 SDK：只用投影片文字組成草稿，照實標出全部是草稿', async () => {
  const r = await generateTranscript({ slides });
  assert.equal(r.source, 'draft');
  assert.equal(parseTranscript(r.markdown).length, 10);
  assert.equal(r.filled.length, 10);
});

test('SDK 載入失敗：回草稿並帶原因，不當成成功', async () => {
  const r = await generateTranscript({ slides, loadSdk: async () => { throw new Error('找不到套件'); } });
  assert.equal(r.source, 'draft');
  assert.match(r.error, /找不到套件/);
});

test('有 SDK：每 8 頁一批、不給工具、每批 1 輪、預算遞減；AI 少寫的頁用草稿補', async () => {
  const calls = [];
  const reply = (idx) => idx.filter((i) => i !== 3).map((i) => `## ${i}｜s${i}｜第 ${i} 頁\n- 時長：約 30 秒\n\n這是第 ${i} 頁的口語版，**關鍵 ${i}**。`).join('\n\n');
  const progress = [];
  const r = await generateTranscript({ slides, loadSdk: fakeSdk(reply, calls), budgetUsd: 1, onProgress: (p) => progress.push(p) });
  assert.equal(r.source, 'ai');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].options.tools, []);
  assert.equal(calls[0].options.maxTurns, 1);
  assert.equal(calls[0].options.maxBudgetUsd, 1);
  assert.ok(Math.abs(calls[1].options.maxBudgetUsd - 0.9) < 1e-9);
  assert.deepEqual(r.filled, [3]);
  const pages = parseTranscript(r.markdown);
  assert.equal(pages.length, 10);
  assert.deepEqual(pages[0].paragraphs[0].keys, ['關鍵 1']);
  assert.deepEqual(progress.map((p) => p.done), [1, 2]);
});

test('花費到上限：後面的批次不再呼叫，用草稿補並說明原因', async () => {
  const calls = [];
  const r = await generateTranscript({ slides, loadSdk: fakeSdk((idx) => idx.map((i) => `## ${i}｜s${i}｜t\n\n口語 ${i}。`).join('\n\n'), calls), budgetUsd: 0.1 });
  assert.equal(calls.length, 1);
  assert.match(r.error, /上限/);
  assert.deepEqual(r.filled, [9, 10]);
});
