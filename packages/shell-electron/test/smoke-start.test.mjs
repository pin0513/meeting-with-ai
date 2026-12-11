// Electron 冒煙測試（docs/14，第 1 層）：沒有指定簡報 → 開始畫面。
// 用使用者設定層把預設助手（presenter）接到假的 ACP agent，認證檢查也換成假的指令；不連網、不呼叫模型。
// 情境串起來：AI 沒登入時擋下產生並說要先登入 → 登入後產生 3 頁示範簡報 → 開進主畫面（示範導覽）→ 筆記 → 筆記總覽 → 環狀選單跳頁
//            → 問助手 → 導覽四步打勾 → 關掉再開：最近的專案列出它 → 點它打開，助手接回上次的問答。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const FAKE = path.join(ROOT, 'packages/engine/test/fixtures/fake-acp-agent.mjs');

function setupHome(tmp, loggedIn) {
  const cfg = path.join(tmp, 'home', 'MeetingWithAI', 'config');
  fs.mkdirSync(path.join(cfg, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(cfg, 'bots'), { recursive: true });
  const agent = fs.readFileSync(path.join(ROOT, 'specs/config-defaults/agents/acp-claude.yaml'), 'utf8')
    .replace('id: acp-claude', 'id: acp-fake').replace(/display: .*/, 'display: 假的 Claude（測試）')
    .replace(/  argv: \[mwai-claude-acp\].*/, `  argv: [node, ${JSON.stringify(FAKE)}, --load]`)
    .replace('  argv: [mwai-claude, auth, status]', `  argv: [node, -e, ${JSON.stringify(`console.log(JSON.stringify({loggedIn:${loggedIn},authMethod:'test'}))`)}]`);
  assert.ok(agent.includes('loggedIn:') && agent.includes(JSON.stringify(FAKE)), '認證檢查與啟動指令都要換成假的');
  fs.writeFileSync(path.join(cfg, 'agents', 'acp-fake.yaml'), agent);
  // 覆寫預設助手（presenter）的接法：開始畫面走的就是預設助手
  fs.writeFileSync(path.join(cfg, 'bots', 'presenter.yaml'), fs.readFileSync(path.join(ROOT, 'specs/config-defaults/bots/presenter.yaml'), 'utf8').replace('agent: acp-claude', 'agent: acp-fake'));
}
function run(tmp, startSteps, steps = [], extraEnv = {}, voice = 'off') {
  const id = crypto.randomBytes(3).toString('hex');
  const out = path.join(tmp, `smoke-${id}.json`);
  fs.writeFileSync(path.join(tmp, `start-${id}.json`), JSON.stringify(startSteps));
  fs.writeFileSync(path.join(tmp, `steps-${id}.json`), JSON.stringify(steps));
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, `steps-${id}.json`),
    '--smoke-start', path.join(tmp, `start-${id}.json`), '--home', path.join(tmp, 'home'), '--hidden', '--voice', voice, '--stt', 'fake'], { env, encoding: 'utf8', timeout: 110000 });
  assert.equal(r.error?.code, undefined, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
  return { res, start: JSON.parse(fs.readFileSync(`${out}.start.json`, 'utf8')) };
}

test('開始畫面：AI 沒設定 → 不能產生示範簡報，畫面說要設定 setup-token，精靈自動打開', { timeout: 120000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-start-')));
  try {
    setupHome(tmp, false);
    const { res, start } = run(tmp, [{ bot: 'presenter' }, { auth: 'not_logged_in' }, { quit: true }], [], { MWAI_SETUP_FAKE: '1' });
    assert.equal(res.start_only, true);
    const a = start.log.find((x) => x.step === 'auth');
    assert.equal(start.log[0].bot, 'presenter');
    assert.equal(a.gen_disabled, true);
    assert.match(a.auth_text, /還沒設定 Claude 的 setup-token/);
    assert.equal(a.setup.open, true, '選了啟用但沒設定：精靈自動打開');
    assert.deepEqual(a.projects, ['還沒有專案。開一份簡報，或先按上面的「直接看示範」。']);
    assert.equal(fs.existsSync(path.join(tmp, 'demo')), false, '沒登入就不產生任何東西');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('開始畫面 → 產生 3 頁示範簡報 → 筆記、語音輸入、筆記總覽、環狀選單跳頁、問助手（導覽五步；微調元素留給示範模式）→ 關掉再開從最近的專案接回', { timeout: 240000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-start-')));
  try {
    setupHome(tmp, true);
    const demoDir = path.join(tmp, 'demo');
    const { res: r1, start: s1 } = run(tmp, [
      { bot: 'presenter' },
      { auth: 'ok' },
      { demo: { dir: demoDir, topic: '測試主題', pages: 3 } },
    ], [
      { tour: true },
      { key: 'Right', times: 1 },
      { mark: { slide: 2, text: '要點 1-1' } },
      { note: '示範：這一點要補例子' },
      { voice_note: { submit: true } },
      { overview: 'open' },
      { overview_radial: { page: 3, choice: 'open' } },
      { mode: 'chat' },
      { chat: { ask: '這份簡報在講什麼？' } },
      { tour: true },
    ]);
    const all = JSON.stringify(r1.steps, null, 1);
    // 開始畫面：認證通過才能按；產生 3 頁寫到示範目錄
    assert.equal(s1.log.find((x) => x.step === 'auth').gen_disabled, false);
    const gen = s1.log.find((x) => x.step === 'generated');
    assert.equal(gen.pages, 3);
    assert.equal(s1.result.via, 'demo');
    const deck = s1.result.deck;
    assert.ok(deck.startsWith(demoDir) && fs.existsSync(deck));
    assert.ok(fs.existsSync(deck.replace(/index\.html$/, 'index.transcript.md')));
    assert.equal((fs.readFileSync(deck, 'utf8').match(/<section class="slide/g) || []).length, 3);
    // 主畫面：示範導覽出現、側欄展開；四步做完都打勾
    const [t0, t1] = r1.steps.filter((x) => x.step === 'tour');
    assert.equal(t0.collapsed, false);
    assert.deepEqual(t0.tour.steps.map((x) => x.done), Array(10).fill(false));
    assert.match(t0.panel, /示範導覽[\s\S]*0 \/ 10/);
    assert.equal(t0.info.agent, 'acp-fake', '從開始畫面開的簡報預設接上助手');
    const jump = r1.steps.find((x) => x.step === 'overview_radial');
    assert.equal(jump.engine_current, 3, '環狀選單「回到簡報頁」跳到第 3 頁');
    assert.equal(jump.overview_open, false);
    assert.deepEqual(t1.tour.steps.filter((x) => x.done).map((x) => x.id), ['overview', 'jump', 'ask', 'dictate'], all);
    assert.equal(t1.tour.steps.find((x) => x.id === 'note').done, false, '筆記只記在一頁：「兩頁以上」還沒做到');
    assert.match(t1.panel, /4 \/ 10/);
    assert.doesNotMatch(t1.message ?? '', /示範導覽完成/);
    assert.equal(r1.steps.find((x) => x.step === 'voice_note').last_note.slide, 2, '語音筆記記在目前這一頁');
    const ask = r1.steps.find((x) => x.step === 'chat');
    assert.match(ask.thread.at(-1).text, /收到：目前在第 3 頁/, all);

    // 關掉再開：最近的專案列出示範簡報，點它打開；助手接回上次的問答
    const { start: s2, res: r2 } = run(tmp, [{ bot: 'presenter' }, { snap: true }, { project: 0 }], [{ tour: true }]);
    assert.match(s2.log.find((x) => x.step === 'snap').projects[0], /demo-/);
    assert.equal(s2.result.via, 'project');
    assert.equal(s2.result.deck, deck);
    const [t2] = r2.steps.filter((x) => x.step === 'tour');
    assert.equal(t2.tour, null, '從專案打開不再顯示示範導覽');
    assert.ok(t2.past.some((x) => x.question.includes('這份簡報在講什麼')), JSON.stringify(t2.past));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('示範 critical path（模擬 AI）：播放到完 → 播放中兩頁記筆記 → 總覽筆記完整、縮圖跳頁 → 匯出內容完整 → 同頁問 AI 得建議答案、答案在別頁時引導翻頁 → 快速面板改樣式 → AI 用 app 的指令改投影片立刻生效 → 語音筆記', { timeout: 300000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-start-')));
  try {
    setupHome(tmp, false); // Claude 沒登入也不影響示範模式
    const env = { MWAI_DEMO_AGENT_DELAY_MS: '0' };
    const { res: r, start: s } = run(tmp, [
      { snap: true },
      { quick: path.join(tmp, 'demo') },
    ], [
      // 1. 播放到完，2. 播放中記筆記（第 2、3 頁）
      { mode: 'play' },
      { key: 'Right', times: 1 },
      { note: '第 2 頁：補一個重做成本的真實例子' },
      { key: 'Right', times: 1 },
      { note: '第 3 頁：上限要怎麼訂，大家意見不一' },
      { key: 'Right', times: 1 },
      { tour: true },
      // 2. 總覽筆記完整、從縮圖跳回第 2 頁；匯出
      { overview: 'open' },
      { overview_radial: { page: 2, choice: 'open' } },
      { mode: 'chat' },
      { chat: { click: 'btn-export' } },
      // 3. 同頁問 AI：答案在別頁 → 建議答案＋引導翻頁 → 同意 → 看結果；答案在這頁 → 不翻頁
      { chat: { ask: '時間上限要怎麼訂？' } },
      { chat: { act: { consent: 'approve' } } },
      { chat: { ask: '完成定義要寫什麼？' } },
      // 4. 快速面板改樣式（選元素 → 紅字）
      { mark: { slide: 3, text: '寫下怎樣算完成、怎麼驗證' } },
      { style: 'red' },
      { computed: { text: '寫下怎樣算完成、怎麼驗證', prop: 'color' } },
      // 5. AI 用 app 的指令（rev_propose）改投影片，套用後立刻看到
      { chat: { ask: '把標題改成紅色', role: 'editor' } },
      { chat: { act: { proposal: 'accept' } } },
      { computed: { text: '怎麼做：動手前寫下完成定義與上限', prop: 'color' } },
      // 延伸：回答者問修改照實說沒權限；操作問題；語音筆記
      { chat: { ask: '把標題改成紅色', role: 'responder' } },
      { chat: { ask: '放大鏡怎麼開？' } },
      { voice_note: { submit: true } },
      { tour: true },
    ], env, 'fake');
    const all = JSON.stringify(r.steps, null, 1);
    const snap = s.log.find((x) => x.step === 'snap');
    assert.equal(snap.bot, 'off', '開始畫面的 AI 助手預設不啟用');
    assert.equal(snap.quick_disabled, false, '直接看示範不需要登入');
    assert.equal(s.result.bot, 'demo', '直接看示範一律接示範 AI');
    assert.equal(s.log.find((x) => x.step === 'generated').cost_usd, 0);
    // 1. 播放到最後一頁
    const [t0, t] = r.steps.filter((x) => x.step === 'tour');
    assert.equal(t0.engine_current, 4);
    assert.deepEqual(t0.tour.steps.filter((x) => x.done).map((x) => x.id), ['play', 'note'], all);
    // 2. 總覽：第 2、3 頁的縮圖下有剛記的筆記；縮圖跳回第 2 頁
    const ov = r.steps.find((x) => x.step === 'overview');
    const card = (p) => ov.cards.find((c) => c.page === p);
    assert.ok(ov.cards.every((c) => c.img), '每頁都有縮圖');
    assert.match(card(2).notes.join('\n'), /重做成本的真實例子/);
    assert.match(card(3).notes.join('\n'), /上限要怎麼訂/);
    assert.equal(r.steps.find((x) => x.step === 'overview_radial').engine_current, 2);
    // 匯出：notes.md 兩則筆記都在、頁碼對
    const chats = r.steps.filter((x) => x.step === 'chat');
    const exp = chats[0].info.exportDir;
    assert.ok(exp && fs.existsSync(path.join(exp, 'notes.md')), all);
    const notesMd = fs.readFileSync(path.join(exp, 'notes.md'), 'utf8');
    assert.match(notesMd, /第 2 頁｜[^\n]*重做成本的真實例子/);
    assert.match(notesMd, /第 3 頁｜[^\n]*上限要怎麼訂/);
    // 3. 同頁問 AI：在第 2 頁問「上限」→ 建議答案＋引導到第 3 頁；同意後翻過去；在第 3 頁問「完成定義」→ 就在這頁
    const ans = (i) => chats[i].thread.at(-1).text;
    assert.equal(chats[1].engine_current, 2);
    assert.match(ans(1), /建議答案：[\s\S]*這一頁（第 2 頁）沒有直接講到「[^」]+」；第 3 頁「怎麼做：動手前寫下完成定義與上限」有完整的說明。我請主持人同意翻到第 3 頁/, ans(1));
    assert.equal(chats[2].engine_current, 3, '按「同意翻頁」才翻到第 3 頁');
    assert.match(ans(3), /建議答案：[^\n]*完成定義[^\n]*\n就在這一頁（第 3 頁/, ans(3));
    assert.equal(chats[3].engine_current, 3, '答案在這頁就不翻頁');
    // 4. 快速面板改樣式：選取的元素變紅
    const [c1, c2] = r.steps.filter((x) => x.step === 'computed');
    assert.equal(c1.value, 'rgb(192, 57, 43)', '快速面板的紅字');
    // 5. AI 提案套用後，標題立刻變紅
    assert.match(ans(4), /提了一筆修改：把「怎麼做：動手前寫下完成定義與上限」改成 #c0392b 色（第 3 頁）/, all);
    assert.equal(c2.value, 'rgb(192, 57, 43)', 'AI 修改套用後標題變紅');
    assert.match(ans(6), /這個角色沒有開修改權限（工具清單裡沒有 rev_propose）/);
    assert.match(ans(7), /從這個 app 的操作說明（開場知識）找到：[\s\S]*放大鏡/);
    assert.deepEqual(chats.at(-1).spoken, [], '一般問答不念（只有講解這頁會念）');
    // 導覽十步全勾
    assert.deepEqual(t.tour.steps.filter((x) => !x.done).map((x) => x.id), [], all);
    assert.match(t.panel, /10 \/ 10/);
    assert.match(t.panel, /這份簡報由模擬 AI（固定句型，不是真的 AI）產生（4 頁，0 USD）/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('一鍵示範與回到開始畫面：AI 助手預設不啟用、按「直接看示範」不用選目錄就進簡報與導覽（示範 AI）；側欄「首頁」重新啟動到開始畫面；選過的 AI 下次預設；不啟用就不接助手', { timeout: 300000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-start-')));
  try {
    setupHome(tmp, false); // Claude 沒登入也能一鍵示範
    const env = { MWAI_DEMO_AGENT_DELAY_MS: '0' };
    // 1. 什麼都不設：預設模擬 AI、按鈕可按；一鍵示範產生 3 頁、帶導覽、助手是模擬 AI
    const { res: r1, start: s1 } = run(tmp, [{ snap: true }, { quick: path.join(tmp, 'demo') }], [{ tour: true }, { rail: 'app.home' }, { tour: true }], env);
    const snap = s1.log.find((x) => x.step === 'snap');
    assert.equal(snap.bot, 'off', JSON.stringify(snap));
    assert.equal(snap.bot_label, '不啟用');
    assert.equal(snap.gen_disabled, true, '不啟用時不能請 AI 產生簡報');
    assert.equal(snap.quick_disabled, false);
    assert.equal(s1.result.via, 'demo');
    assert.equal(s1.result.bot, 'demo');
    assert.deepEqual([s1.result.demo.quick, s1.result.demo.simulated, s1.result.demo.pages], [true, true, 4]);
    assert.ok(s1.result.deck.startsWith(path.join(tmp, 'demo')), s1.result.deck);
    const [t1, t2] = r1.steps.filter((x) => x.step === 'tour');
    assert.equal(t1.tour.steps.length, 10, '一鍵示範帶導覽');
    assert.equal(t1.collapsed, false, '導覽在側欄，側欄展開');
    // 2. 首頁：重新啟動的參數不帶簡報與 AI（開始畫面重選），保留其他參數
    assert.match(t2.message, /回到開始畫面/);
    assert.ok(Array.isArray(t2.home_args), JSON.stringify(t2));
    for (const f of ['--deck', '--bot', '--agent']) assert.ok(!t2.home_args.includes(f), `${f} 不該帶：${t2.home_args}`);
    assert.ok(t2.home_args.includes('--home'));
    // 3. 換成 Claude → 下次開始畫面預設 Claude；換回模擬 AI 也記得
    // AI 助手選「啟用（Claude）」而且沒登入，也能一鍵示範：示範一律用示範 AI（不受選擇影響）
    const { start: s2 } = run(tmp, [{ bot: 'presenter' }, { quick: path.join(tmp, 'demo2') }], [], env);
    assert.equal(s2.result.bot, 'demo');
    assert.deepEqual([s2.result.via, s2.result.demo.simulated], ['demo', true], JSON.stringify(s2.log));
    const { start: s3, res: r3 } = run(tmp, [{ snap: true }, { bot: 'off' }, { project: 0 }], [{ tour: true }], env);
    assert.equal(s3.log.find((x) => x.step === 'snap').bot, 'presenter', '記得上次選的 AI');
    const { start: s4 } = run(tmp, [{ snap: true }, { quit: true }], [], env);
    assert.equal(s3.result.bot, null, '不啟用：主畫面不接助手');
    assert.equal(r3.steps.find((x) => x.step === 'tour').info, null, JSON.stringify(r3.steps.at(-1)).slice(0, 300));
    assert.equal(s4.log.find((x) => x.step === 'snap').bot, 'off');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// docs/17：設定精靈。A2 試問沒過就不啟用、不存；A3 移除後回到不啟用；A1 token 不以明文出現在 app 資料目錄
test('設定 AI 助手精靈：貼錯（中間有空白）→ 401 的 token 不存不啟用 → 正確的 token 試問通過才啟用 → 重開仍是啟用 → 移除回到不啟用；token 不以明文留在資料目錄', { timeout: 180000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-setup-')));
  const GOOD = 'test-oat-GOOD-' + crypto.randomBytes(24).toString('hex');
  const BAD = 'test-oat-BAD-' + crypto.randomBytes(24).toString('hex');
  const FAKE_ENV = { MWAI_SETUP_FAKE: '1' };
  try {
    setupHome(tmp, false);
    const secrets = path.join(tmp, 'home', 'MeetingWithAI', 'secrets');
    // 第 1 次開：設定
    const { start: s1 } = run(tmp, [
      { auth: 'off' },
      { setup: 'open' },
      { setup_save: 'abc def ghi jkl mno pqr stu' },
      { setup_save: BAD },
      { setup_save: GOOD },
      { quit: true },
    ], [], FAKE_ENV);
    const [open, spaced, bad, good] = s1.log.filter((x) => x.step === 'setup' || x.step === 'setup_save');
    assert.equal(open.setup.open, true);
    assert.equal(open.setup.checks.runtime.ok, true, '內建的 Claude 執行檔與 ACP 套件都找得到');
    assert.equal(open.setup.checks.network.ok, true);
    assert.equal(open.setup.cmd, true, '有可以自己貼的指令');
    assert.match(spaced.setup.result.message, /中間有空白/);
    assert.equal(spaced.bot, 'off');
    assert.equal(bad.setup.result.ok, false);
    assert.match(bad.setup.result.message, /沒有通過驗證/);
    assert.equal(bad.bot, 'off', 'A2：試問沒過不啟用');
    assert.equal(bad.setup.configured, null, 'A2：試問沒過不存');
    assert.equal(bad.input_after, '', '送出後輸入框清空，token 不留在畫面上');
    assert.equal(good.setup.result.ok, true, JSON.stringify(good.setup.result));
    assert.equal(good.bot, 'presenter', '試問通過才切成啟用');
    assert.equal(good.auth.state, 'ok');
    assert.match(good.auth.message, new RegExp(`已設定 setup-token（…${GOOD.slice(-4)}）；token 有效到 `));
    assert.equal(good.setup.open, false, '通過後精靈收起來');
    // A1：存好之後，資料目錄裡任何檔案都不含 token 明文（試過的錯 token 也一樣）
    const leaks = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else { const b = fs.readFileSync(f); if (b.includes(GOOD.slice(0, 40)) || b.includes(BAD.slice(0, 40))) leaks.push(path.relative(tmp, f)); } } };
    walk(path.join(tmp, 'home'));
    assert.deepEqual(leaks, [], 'A1：token 不以明文寫進資料目錄');
    assert.deepEqual(fs.readdirSync(secrets).sort(), ['claude-setup-token.bin', 'claude-setup-token.json']);
    // 第 2 次開：記得啟用與 token；移除後回到不啟用
    const { start: s2 } = run(tmp, [{ auth: 'ok' }, { setup: 'open' }, { setup: 'remove' }, { quit: true }], [], FAKE_ENV);
    const again = s2.log.find((x) => x.step === 'auth');
    assert.equal(again.bot, 'presenter', '重開仍是啟用');
    assert.match(again.auth.message, /已設定 setup-token/);
    const removed = s2.log.filter((x) => x.step === 'setup').pop();
    assert.equal(removed.bot, 'off', 'A3：移除後回到不啟用');
    assert.equal(removed.setup.configured, null);
    assert.deepEqual(fs.readdirSync(secrets), [], 'A3：加密檔已刪');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
