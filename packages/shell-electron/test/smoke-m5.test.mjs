// Electron 外殼的冒煙測試（M5，第 1 層：會執行、做錯就失敗）。
// AI 用 mock 卡帶（cassettes/electron-m5.cassette.ndjson），不呼叫真實模型、不連網。
// 以步驟檔（--smoke-plan steps）用真的鍵盤、滑鼠、側欄按鈕、AI 頭像視窗與選單（熱鍵）操作：
//   逐字稿模式：側欄顯示這一頁的逐字稿與備忘錄（講者備註）；
//   示範解說：字幕跟著逐字稿一段一段走、框出講到的元素，→ ← 換段，講完一頁翻頁；
//   純播放：側欄收掉、投影片佔滿視窗、字幕收掉；放大鏡開關與倍率；
//   AI 頭像視窗：提問 → AI 想翻頁 → 主持人同意才翻（記錄上翻頁的是主持人）；不同意就不翻；追問直接在對話框回答；
//   請 AI 修改 → 提案在對話框 → 套用 → 投影片熱重載出現新文字；
//   熱鍵（選單項目）：叫出 AI 問話聚焦輸入框、快速筆記聚焦筆記框、模式切換。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { inspectLog, loadSchemas, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';
import { turnProblems } from '../../core/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);

test('M5：逐字稿、示範解說、純播放、放大鏡、AI 頭像（翻頁要同意、追問、修改後熱重載）、熱鍵（mock 卡帶）', { timeout: 150000 }, () => {
  const bin = (() => { try { return require('electron'); } catch { return null; } })();
  assert.ok(bin && fs.existsSync(bin), '找不到 Electron 執行檔；請先在 repo 內執行 npm install');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m5-')));
  const deck = path.join(tmp, 'deck', 'fit-click-nav-6p.html');
  fs.mkdirSync(path.dirname(deck), { recursive: true });
  // 第 2 頁加一段講者備註（畫面上看不到），給備忘錄模式讀
  const html = fs.readFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), 'utf8')
    .replace('<p>目標二：客訴降到每週三件以下</p>', '<p>目標二：客訴降到每週三件以下</p>\n <aside class="notes" style="display:none">備忘：先講目標一，再講客訴</aside>');
  assert.ok(html.includes('備忘：先講目標一'));
  fs.writeFileSync(deck, html);
  // 逐字稿放在簡報旁邊（<簡報檔名>.transcript.md），由 app 自己找到
  fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.transcript.md'), path.join(tmp, 'deck', 'fit-click-nav-6p.transcript.md'));
  const steps = [
    { key: 'Right', times: 1 },
    { mode: 'script' },
    { script: true },
    { mode: 'demo' },
    { demo_pause: true },
    { demo_probe: true },
    { demo_key: 'Right' },
    { demo_key: 'Right' },
    { demo_key: 'Left' },
    { mode: 'play' },
    { magnify: 'toggle' },
    { magnify: 'in' },
    { magnify: 'toggle' },
    { hotkey: 'mode.edit' },
    { mark: { slide: 2, text: '目標一：推出兩個新功能' } },
    { note: '冒煙測試 M5：目標一要寫上線日期' },
    { avatar_ask: '最大的風險在哪裡？' },
    { nav_consent: 'approve' },
    { avatar_ask: '追問：測試環境為什麼不穩？' },
    { avatar_ask: '封面寫什麼？' },
    { nav_consent: 'decline' },
    { avatar_ask: '把第二頁標題加上 Q3', role: 'editor' },
    { avatar_proposal: 'preview' },
    { avatar_proposal: 'accept' },
    { work_text: '第二頁：本季目標（Q3）' },
    { hotkey: 'ask.quick' },
    { hotkey: 'note.quick' },
  ];
  const stepsFile = path.join(tmp, 'steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const out = path.join(tmp, 'smoke.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', stepsFile,
    '--home', path.join(tmp, 'home'), '--hidden', '--agent', 'mock', '--cassette', path.join(ROOT, 'cassettes/electron-m5.cassette.ndjson'), deck], { env, encoding: 'utf8', timeout: 140000 });
  assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
  assert.equal(run.status, 0, `Electron 結束碼 ${run.status}\n${run.stdout}\n${run.stderr}`);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(r.ok, true, r.error);
  try {
    const all = JSON.stringify(r.steps, null, 1);
    const by = (name) => r.steps.filter((s) => s.step === name);

    // 逐字稿模式：側欄放寬，顯示第 2 頁的逐字稿（粗體關鍵句）與備忘錄
    const [modeScript, modeDemo, modePlay, modeEdit] = by('mode');
    assert.equal(modeScript.mode, 'script', all);
    assert.equal(modeScript.panel.width, 460, '逐字稿模式側欄應放寬到 460 點');
    const [sc] = by('script');
    assert.match(sc.transcript, /第 2 頁　第二頁：本季目標/);
    assert.match(sc.transcript, /客訴降到每週三件以下/);
    assert.equal(sc.memo, '備忘：先講目標一，再講客訴');

    // 示範解說：第 2 頁第 1 段的字幕，框出「目標一」；→ 換到第 2 段框出「目標二」；→ 講完翻到第 3 頁；← 回到第 2 頁最後一段
    assert.equal(modeDemo.mode, 'demo');
    assert.equal(by('demo_pause')[0].paused, true);
    const [dp] = by('demo_probe');
    assert.match(dp.subtitle, /本季有兩個目標/);
    assert.ok(dp.spot_texts.includes('目標一：推出兩個新功能'), all);
    assert.deepEqual([dp.engine_current, dp.demo.para], [2, 0]);
    assert.match(dp.panel_cur_para, /本季有兩個目標/, '側欄的逐字稿要標出目前這一段');
    const [k1, k2, k3] = by('demo_key');
    assert.match(k1.subtitle, /客訴降到每週三件以下/);
    assert.ok(k1.spot_texts.includes('目標二：客訴降到每週三件以下'), all);
    assert.deepEqual([k1.engine_current, k1.demo.para], [2, 1]);
    assert.deepEqual([k2.engine_current, k2.visible, k2.demo.para], [3, 3, 0], '講完第 2 頁應翻到第 3 頁');
    assert.match(k2.subtitle, /風險是測試環境不穩定/);
    assert.deepEqual([k3.engine_current, k3.demo.para], [2, 1]);
    // 框線不畫到投影片外面（框線比元素外擴 6 點）；字幕在投影片下方的留白裡，不蓋住投影片
    for (const st of [dp, k1, k2, k3]) {
      const sr = st.slide_rect;
      for (const b of st.spot_rects) assert.ok(b.x >= sr.left - 7 && b.y >= sr.top - 7 && b.x + b.w <= sr.right + 7 && b.y + b.h <= sr.bottom + 7, `框線超出投影片：${JSON.stringify({ b, sr })}`);
      assert.ok(st.subtitle_rect.top >= sr.bottom, `字幕蓋到投影片：${JSON.stringify({ sub: st.subtitle_rect, sr })}`);
    }

    // 純播放：側欄收掉、投影片佔滿 1440 點寬、字幕收掉
    assert.equal(modePlay.mode, 'play');
    assert.equal(modePlay.deck.width, 1440, all);
    assert.equal(modePlay.panel.width, 0);
    assert.equal(modePlay.script_visible, false);
    // 放大鏡：開（2 倍）→ 加大（2.5 倍）→ 關
    const [mg1, mg2, mg3] = by('magnify');
    assert.deepEqual([mg1.agent_level, mg1.transform], [2, 'scale(2)']);
    assert.deepEqual([mg2.agent_level, mg2.transform], [2.5, 'scale(2.5)']);
    assert.deepEqual([mg3.agent_level, mg3.transform], [1, null]);

    // 熱鍵（選單）：回到編輯模式
    const [hkEdit, hkAsk, hkNote] = by('hotkey');
    assert.equal(hkEdit.accelerator, 'CmdOrCtrl+Shift+1');
    assert.equal(modeEdit, undefined);
    assert.equal(hkEdit.mode, 'edit');

    // 標記與筆記照常
    assert.equal(by('mark')[0].anchor_text, '目標一：推出兩個新功能');
    assert.equal(by('note')[0].notes, 1);

    // AI 頭像：提問帶著選取的元素；AI 想翻到第 3 頁 → 對話框出現請求，投影片還沒翻
    const [ask1, ask2, ask3, ask4] = by('avatar_ask');
    assert.equal(ask1.role, 'responder');
    assert.ok(ask1.anchor, '提問應帶著選取的定位點');
    assert.equal(ask1.expanded, true, 'AI 想翻頁時頭像視窗要展開');
    assert.equal(ask1.consents.length, 1, all);
    assert.match(ask1.consents[0], /AI 想翻到第 3 頁/);
    assert.match(ask1.consents[0], /風險寫在第 3 頁/);
    assert.equal(ask1.engine_current, 2, 'AI 的請求不可以直接翻頁');
    assert.ok(ask1.thread.some((x) => x.startsWith('me|') && x.includes('最大的風險在哪裡')));
    assert.ok(ask1.thread.some((x) => x.startsWith('ai|') && x.includes('測試環境不穩定') && /\n第 3 頁\n(已存到|存到)第 2 頁筆記/.test(x) && x.split('\n第 3 頁').length === 2), `回答下面要有一個可點的出處「第 3 頁」（同一頁兩處出處合成一個），再下面是存到提問當下第 2 頁筆記的狀態（docs/21）：${JSON.stringify(ask1.thread)}`);
    // 同意 → 翻到第 3 頁，記錄上翻頁的是主持人
    const [ok, no] = by('nav_consent');
    assert.equal(ok.request.status, 'approved');
    assert.deepEqual([ok.engine_current, ok.visible], [3, 3]);
    assert.equal(ok.last_nav_actor.kind, 'human');
    assert.equal(ok.consents_left, 0);
    // 追問：直接在對話框回答，同一串裡有兩問兩答
    assert.equal(ask2.consents.length, 0);
    assert.equal(ask2.thread.filter((x) => x.startsWith('me|')).length, 2);
    assert.ok(ask2.thread.at(-1).includes('先補測試環境'), all);
    // 不同意 → 不翻
    assert.equal(ask3.consents.length, 1);
    assert.equal(no.request.status, 'declined');
    assert.equal(no.engine_current, 3, '按「不用」不翻頁');
    // 請 AI 修改：提案在對話框；預覽不改投影片；套用後熱重載
    assert.equal(ask4.role, 'editor');
    assert.equal(ask4.proposals.length, 1);
    assert.equal(by('avatar_preview')[0].state, 'proposed');
    const [acc] = by('avatar_accept');
    assert.equal(acc.state, 'applied');
    assert.equal(acc.proposals_left, 0);
    assert.equal(by('work_text')[0].present, true, '套用之後投影片上應出現新文字（熱重載）');

    // 熱鍵：叫出 AI 問話 → 頭像展開、輸入框聚焦；快速筆記 → 側欄的筆記框聚焦
    assert.equal(hkAsk.accelerator, 'CmdOrCtrl+Shift+A');
    assert.equal(hkAsk.avatar_expanded, true);
    assert.equal(hkAsk.focus.avatar, 'input');
    assert.equal(hkNote.accelerator, 'CmdOrCtrl+Shift+N');
    assert.equal(hkNote.focus.panel, 'note-input');

    // 記錄檔：雜湊鏈與 schema 完整；回應輪一致；AI 翻頁請求記在 ai.tool.called
    const schemas = loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas'));
    const log = inspectLog(fs.readFileSync(path.join(r.meeting_dir, 'events.ndjson'), 'utf8'), { validateEnvelope: (f) => schemas.validate('event-envelope.schema.json', f) });
    assert.deepEqual(log.problems, []);
    for (const x of log.facts) assert.deepEqual(schemas.validate(`events/${x.type}.schema.json`, x.data), [], x.type);
    assert.deepEqual(turnProblems(log.facts), []);
    assert.equal(log.facts.filter((f) => f.type === 'ai.tool.called' && f.data.tool === 'deck_goto').length, 2);
    assert.equal(log.facts.some((f) => f.type === 'deck.navigated' && f.actor.kind === 'agent'), false, 'AI 不可以自己翻頁');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ───────────── 沒有逐字稿：產生草稿、語音念完自動換段、語音失敗改靜音、只產生逐字稿 ─────────────
function runElectron(extraArgs, steps, { withTranscript = false } = {}) {
  const bin = require('electron');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m5b-')));
  const deck = path.join(tmp, 'deck', 'fit-click-nav-6p.html');
  fs.mkdirSync(path.dirname(deck), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), deck);
  if (withTranscript) fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.transcript.md'), path.join(tmp, 'deck', 'fit-click-nav-6p.transcript.md'));
  const out = path.join(tmp, 'smoke.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MWAI_CLAUDE_SDK_DIR;
  const smoke = steps ? ['--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json')] : [];
  if (steps) fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));
  const run = spawnSync(bin, [path.join(ROOT, 'packages/shell-electron/main.mjs'), ...smoke, '--home', path.join(tmp, 'home'), '--hidden', ...extraArgs.map((a) => a.replaceAll('$TMP', tmp)), deck], { env, encoding: 'utf8', timeout: 110000 });
  assert.equal(run.error?.code, undefined, `Electron 超過時限沒有結束（${run.error?.code}）\n${run.stdout}\n${run.stderr}`);
  return { tmp, deck, run, result: steps && fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
}

test('M5：沒有逐字稿 → 用投影片文字產生草稿（存到簡報旁邊）→ 示範解說用語音念，念完自動換段', { timeout: 120000 }, () => {
  const { tmp, deck, run, result: r } = runElectron(['--voice', 'fake'], [
    { mode: 'script' },
    { script: true },
    { gen_transcript: 'draft' },
    { key: 'Right', times: 1 },
    { mode: 'demo' },
    { demo_probe: true },
    { demo_auto: true },
    { demo_auto: true },
  ]);
  try {
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.equal(r.ok, true, r.error);
    const all = JSON.stringify(r.steps, null, 1);
    const by = (n) => r.steps.filter((x) => x.step === n);
    assert.match(by('script')[0].transcript, /沒有逐字稿/, '一開始沒有逐字稿');
    const [g] = by('gen_transcript');
    assert.deepEqual([g.gen.source, g.gen.error], ['draft', null], all);
    assert.match(g.source, /投影片文字草稿/);
    assert.match(g.transcript, /第 1 頁　季度回顧樣本/);
    // 簡報旁邊原本沒有逐字稿：存一份，下次開啟自動讀到
    const beside = deck.replace(/\.html$/, '.transcript.md');
    assert.ok(fs.existsSync(beside));
    assert.match(fs.readFileSync(beside, 'utf8'), /## 2｜/);
    // 示範：語音開著（fake 不出聲），字幕標「朗讀中」；念完自動換段，第 2 頁只有一段 → 翻到第 3 頁
    const [dp] = by('demo_probe');
    assert.deepEqual([dp.voice.kind, dp.voice.on], ['fake', true]);
    assert.match(dp.subtitle, /朗讀中/);
    assert.match(dp.subtitle, /目標一：推出兩個新功能/);
    const [a1, a2] = by('demo_auto');
    assert.deepEqual(a1.demo, { page: 3, para: 0 }, all);
    assert.equal(a1.engine_current, 3);
    assert.deepEqual(a2.demo, { page: 4, para: 0 });
    assert.ok(a2.spoken.length >= 3, '每一段都交給語音念');
    assert.match(a2.spoken[0], /目標一：推出兩個新功能/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// 語音失敗改靜音：移到 smoke-demo（2 頁專用簡報、10 倍速，2 秒），這裡原本用 6 頁簡報照實際時間等，要 7 秒
test('M5：--make-transcript 只產生逐字稿就結束', { timeout: 120000 }, () => {
  const b = runElectron(['--make-transcript', '$TMP/out.transcript.md'], null);
  try {
    assert.equal(b.run.status, 0, `${b.run.stdout}\n${b.run.stderr}`);
    assert.match(b.run.stdout, /投影片文字草稿，6 頁/);
    const md = fs.readFileSync(path.join(b.tmp, 'out.transcript.md'), 'utf8');
    assert.equal((md.match(/^## \d+｜/gm) || []).length, 6);
  } finally { fs.rmSync(b.tmp, { recursive: true, force: true }); }
});

const ALL_NOTES = "(() => { document.querySelector('#notes-scope [data-scope=\"all\"]').click(); return [...document.querySelectorAll('#page-notes li')].map((li) => li.classList.contains('group') ? `G${li.dataset.groupPage}|${li.innerText}` : `N|${li.innerText.replace(/\\n/g, ' ')}`); })()";
test('M5：總覽（切頁用，縮圖＋筆記數）與側欄筆記「全部」→ 點縮圖開環狀選單：樣式與技術資訊（含原始碼）、思維導圖、逐字稿、回到簡報頁', { timeout: 150000 }, () => {
  const { tmp, run, result: r } = runElectron([], [
    { rail: 'mode.play' },
    { mode: 'edit' },
    { note: '冒煙：第 1 頁的筆記' },
    { key: 'Right', times: 2 },
    { mark: { slide: 3, text: '風險：測試環境不穩定' } },
    { note: '冒煙：風險要列負責人' },
    // 側欄筆記分頁切到「全部」：依頁分組列出所有筆記；點第 1 頁的分組標題翻到第 1 頁，再翻回第 3 頁
    { eval: { name: 'all_notes', panel: ALL_NOTES } },
    { eval: { name: 'group_nav', panel: "(() => { document.querySelector('#page-notes li.group[data-group-page=\"1\"] button').click(); return true; })()" } }, { wait: 800 },
    { eval: { name: 'after_group_nav', panel: 'true' } },
    { key: 'Right', times: 2 },
    { overview: 'open' },
    { overview_radial: { page: 3, choice: 'tech' } },
    { overview_radial: { page: 2, choice: 'mindmap' } },
    { overview_radial: { page: 2, choice: 'transcript' } },
    { overview_radial: { page: 4, choice: 'open' } },
    { overview_radial: { page: 4, choice: 'tech', via: 'assistant' } },
  ], { withTranscript: true });
  try {
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.equal(r.ok, true, r.error);
    const all = JSON.stringify(r.steps, null, 1);
    const by = (n) => r.steps.filter((x) => x.step === n);
    // 側欄收合時：直立入口列每顆都有字與熱鍵（docs/21 拿掉「對話」）；按「播放」進純播放，側欄收掉，投影片上提示怎麼回來
    const [rail] = by('rail');
    assert.deepEqual(rail.rail.map((b) => b.text), ['首頁', '展開', '播放', '示範', '講解', '助手', '總覽', 'AI'], all);
    assert.ok(rail.rail.every((b) => /⌘⇧/.test(b.title)));
    assert.equal(rail.mode, 'play');
    assert.equal(rail.panel_width, 0);
    assert.match(rail.hint, /⌘⇧2 或右下角「結束播放」回到原本的畫面/);
    // 記下筆記後提示去哪裡看
    assert.match(by('note')[0].message, /筆記分頁的「全部」/);
    // 側欄筆記「全部」（2026-12-12 Paul：總覽是切頁用的，筆記總覽在右邊）：依頁分組、頁序由小到大、標記的筆記帶著標記的文字
    const ev = Object.fromEntries(by('eval').map((x) => [x.name, x]));
    const allNotes = ev.all_notes.panel;
    assert.deepEqual(allNotes.filter((x) => x.startsWith('G')).map((x) => x.split('|')[0]), ['G1', 'G3'], JSON.stringify(allNotes));
    assert.ok(allNotes[1].includes('冒煙：第 1 頁的筆記') && allNotes[3].includes('風險要列負責人') && allNotes[3].includes('「風險：測試環境不穩定」'), JSON.stringify(allNotes));
    assert.equal(ev.all_notes.page, 3, '點分組標題之前在第 3 頁');
    assert.equal(ev.after_group_nav.page, 1, '點分組標題要翻到那一頁');
    // 總覽：6 張卡、6 張不同的縮圖；縮圖上的筆記數在對的頁；目前頁標出來
    const [ov] = by('overview');
    assert.equal(ov.cards.length, 6, all);
    assert.equal(ov.thumbs, 6);
    assert.equal(ov.thumbs_distinct, 6, '每一頁的縮圖要不同（真的翻頁截圖）');
    assert.ok(ov.cards.every((c) => c.img));
    assert.equal(ov.bounds.width, 1440, '總覽蓋滿主視窗');
    const card = (p) => ov.cards.find((c) => c.page === p);
    // 總覽是切頁用的：卡片不列筆記內容，只在縮圖上標有幾則
    assert.ok(ov.cards.every((c) => c.notes.length === 0), all);
    assert.equal(card(1).count, '1 則筆記');
    assert.equal(card(3).count, '1 則筆記');
    assert.equal(card(2).count, null);
    assert.equal(card(3).current, true);
    const [tech, mind, script, open, assist] = by('overview_radial');
    // 環狀選單四個選項
    assert.equal(tech.radial_visible, true);
    assert.deepEqual(tech.spokes, ['open:回到簡報頁', 'mindmap:本頁思維導圖', 'transcript:檢視逐字稿', 'tech:樣式與技術資訊']);
    // 樣式與技術資訊：字數、字體字級、留白度、文字面積比、前後頁一致性、結構可控性，附算法；下面是這一頁的原始碼
    for (const k of ['字數', '字體', '字級', '留白度', '文字面積比', '與前一頁一致性', '與後一頁一致性', '結構可控性', '縮圖裡與背景色相同的像素比例']) assert.ok(tech.detail_text.includes(k), `缺 ${k}：${tech.detail_text}`);
    assert.match(tech.detail_text, /留白度\s+\d+%/);
    assert.match(tech.detail_text, /與前一頁一致性\s+\d+ 分/);
    assert.match(tech.source, /^<section class="slide">/);
    assert.match(tech.source, /風險：測試環境不穩定/);
    // 思維導圖：根是標題，下面是頁上的內容
    assert.ok(mind.mind_nodes >= 3, all);
    assert.equal(mind.mind_labels[0] === '第二頁：本季目標' || mind.mind_labels.includes('第二頁：本季目標'), true, JSON.stringify(mind.mind_labels));
    assert.ok(mind.mind_labels.some((t) => t.startsWith('目標一')));
    // 逐字稿
    assert.match(script.detail_title, /逐字稿與備忘錄/);
    assert.match(script.detail_text, /推出兩個新功能/);
    // 回到簡報頁：總覽關掉，翻到第 4 頁
    assert.equal(open.overview_open, false);
    assert.equal(open.overview_bounds.width, 0);
    assert.deepEqual([open.engine_current, open.visible], [4, 4]);
    // 簡報助手：在投影片上直接叫出，環狀選單開在目前頁（第 4 頁），選「樣式與技術資訊」得到第 4 頁的分析與原始碼
    assert.equal(assist.radial_visible, true);
    assert.equal(assist.spokes.length, 4);
    assert.match(assist.detail_title, /^第 4 頁.*樣式與技術資訊/);
    assert.match(assist.detail_text, /結構可控性\s+\d+ 分/);
    assert.ok(assist.source.startsWith('<section'), assist.source);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
