// 「▶ 講解這頁」（docs/14 E9）：只有講解會念出來（以頁為單位），一般問答不出聲；講解中按鈕變成「■ 中止」，隨時可以中止。
// 兩條路徑：沒有逐字稿 → 請助手講（模擬 AI 回答後念出來）；有逐字稿 → 示範解說只講這一頁。
// 另外重現 2026-12-10 截圖：標題本來就有顏色時，模擬 AI 改紅色會 stale_base；現在補上目前的值重提。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ELECTRON = path.join(ROOT, 'node_modules/.bin/electron');
const SRC = path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html');

function run(steps, { transcript = false, color = false, env: extra = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-explain-')));
  try {
    fs.mkdirSync(path.join(tmp, 'deck'));
    let html = fs.readFileSync(SRC, 'utf8');
    if (color) html = html.replace('<h1>', '<h1 style="color: rgb(242, 166, 121)">'); // 引擎比對的是工作副本上的 inline style（不是 CSS 規則算出來的值）
    const deck = path.join(tmp, 'deck', 'fit-click-nav-6p.html');
    fs.writeFileSync(deck, html);
    if (transcript) fs.copyFileSync(SRC.replace(/\.html$/, '.transcript.md'), deck.replace(/\.html$/, '.transcript.md'));
    const out = path.join(tmp, 'out.json');
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));
    const env = { ...process.env, MWAI_DEMO_AGENT_DELAY_MS: '40', ...extra };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(ELECTRON, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--deck', deck, '--bot', 'demo', '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'fake', '--stt', 'off'], { env, encoding: 'utf8', timeout: 150000 });
    assert.ok(fs.existsSync(out), r.stderr + r.stdout);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, res.error);
    return res;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('沒有逐字稿：講解這頁請助手講並念出來；講解中按鈕是「■ 中止」，再按一次就中止（回合取消、停止念）；一般問答不念', { timeout: 200000 }, () => {
  const res = run([
    { mode: 'chat' },
    { explain: 'run' },
    { chat: { ask: '聽眾會問什麼？' } },
    { explain: 'stop' },
  ], { env: { MWAI_FAKE_VOICE_MS: '600' } });
  const [ran, stopped] = res.steps.filter((x) => x.step === 'explain');
  const all = JSON.stringify(res.steps, null, 1);
  assert.equal(ran.busy.rail, '中止', all);
  assert.match(ran.last_turn.prompt, /講解第 1 頁的重點/);
  assert.equal(ran.last_turn.stop, 'end');
  assert.equal(ran.spoken_new.length, 1, '講解念了一次');
  assert.match(ran.spoken_new[0], /^第 1 頁「季度回顧樣本」的重點/);
  const chat = res.steps.find((x) => x.step === 'chat' && x.thread?.length);
  assert.equal(chat.spoken.length, 1, '一般問答不念');
  assert.equal(stopped.spoken_new.length, 0, '中止後不念');
  assert.equal(stopped.last_turn.status, 'completed');
  assert.equal(stopped.last_turn.stop, 'cancelled', '還在回答時按中止：回合取消');
  assert.equal(stopped.message, '已中止講解');
});

test('有逐字稿：講解這頁是示範解說這一頁，講解中按鈕是「■ 中止」，按下立刻停並回到原本的模式', { timeout: 200000 }, () => {
  const res = run([{ mode: 'chat' }, { explain: 'stop' }], { transcript: true, env: { MWAI_FAKE_VOICE_MS: '3000' } });
  const e = res.steps.find((x) => x.step === 'explain');
  assert.equal(e.busy.rail, '中止');
  assert.equal(e.demo_on, false, '示範解說停了');
  assert.equal(e.mode, 'chat', '回到原本的對話模式');
  assert.equal(e.message, '已中止講解');
});

test('標題本來就有顏色（rgb(242, 166, 121)）：模擬 AI 改紅色不再 stale_base，提案成功、套用後變紅', { timeout: 200000 }, () => {
  const res = run([
    { mode: 'chat' },
    { chat: { ask: '把標題改成紅色', role: 'editor' } },
    { chat: { act: { proposal: 'accept' } } },
    { computed: { text: '季度回顧樣本', prop: 'color' } },
  ], { color: true });
  const chats = res.steps.filter((x) => x.step === 'chat');
  const ans = chats[0].thread.at(-1).text;
  assert.match(ans, /提了一筆修改：把「季度回顧樣本」改成 #c0392b 色/, ans);
  assert.doesNotMatch(ans, /stale_base|\{"error"/);
  assert.equal(res.steps.find((x) => x.step === 'computed').value, 'rgb(192, 57, 43)');
});
