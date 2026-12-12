// docs/21 助手的筆記：e2e 冒煙測試（第 1 層）。真的開 Electron，用假的 ACP agent（不連網、不呼叫模型）。
// 證明：U4 自動存開著時，每則提問結束後「提問當下那頁」多一則問答筆記（回答中翻頁也不寫錯頁）；按「移除」後不見；
//       關掉自動存後不會自己存，按「存到這頁筆記」才存。
//       U8 筆記模式送出後，那一頁一定多一則筆記：對得到的出處留下並變成側欄可以點的按鈕，對不到的出處拿掉；
//       AI 逾時時照原文存，標「沒整理」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const FAKE = path.join(ROOT, 'packages/engine/test/fixtures/fake-acp-agent.mjs');

function setup(tmp) {
  const cfg = path.join(tmp, 'home', 'MeetingWithAI', 'config');
  fs.mkdirSync(path.join(cfg, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(cfg, 'bots'), { recursive: true });
  const agent = fs.readFileSync(path.join(ROOT, 'specs/config-defaults/agents/acp-claude.yaml'), 'utf8')
    .replace('id: acp-claude', 'id: acp-fake').replace(/display: .*/, 'display: 假的 ACP agent（測試）')
    .replace(/  argv: \[mwai-claude-acp\].*/, `  argv: [node, ${JSON.stringify(FAKE)}, --load]`);
  assert.ok(agent.includes(JSON.stringify(FAKE)), '啟動指令要換成假的 ACP agent（換不到就會跑真的 Claude）');
  fs.writeFileSync(path.join(cfg, 'agents', 'acp-fake.yaml'), agent);
  fs.writeFileSync(path.join(cfg, 'bots', 'fake.yaml'), fs.readFileSync(path.join(ROOT, 'specs/config-defaults/bots/presenter.yaml'), 'utf8')
    .replace('id: presenter', 'id: fake').replace('agent: acp-claude', 'agent: acp-fake'));
  const deck = path.join(tmp, 'deck');
  fs.mkdirSync(deck);
  for (const f of ['fit-click-nav-6p.html', 'fit-click-nav-6p.transcript.md']) fs.copyFileSync(path.join(ROOT, 'fixtures/decks', f), path.join(deck, f));
  return path.join(deck, 'fit-click-nav-6p.html');
}

const click = (sel) => `(() => { const n = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); if (!n) return false; n.click(); return true; })()`;
const SAVED = "[...document.querySelectorAll('#thread li.ai .saved')].map((n) => n.dataset.save + '|' + n.innerText)";
const PANEL_NOTES = "(() => ({ items: [...document.querySelectorAll('#page-notes li')].map((li) => li.innerText), refs: [...document.querySelectorAll('#page-notes button.ref')].map((b) => Number(b.dataset.refPage)) }))()";
const GOOD = '〔第 2 頁：「客訴降到每週三件以下」〕';
const BAD_QUOTE = '〔第 2 頁：「營收翻倍」〕';
const BAD_NOTE = '〔筆記 n99〕';

test('docs/21 助手的筆記：問答存到提問當下那頁（自動、移除、手動）；筆記模式整理、核對出處、逾時照原文存', { timeout: 150000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-note21-')));
  try {
    const deck = setup(tmp);
    const steps = [
      { key: 'Right', times: 1 }, // 第 2 頁
      { mode: 'edit' },
      { hotkey: 'assistant.toggle' },
      { hotkey: 'window.swap' },
      // U4：第 2 頁提問，回答中翻到第 3 頁；問答要存在第 2 頁
      { avatar_ask: '本季目標是什麼？', nowait: true },
      { key: 'Right', times: 1 },
      { wait: 5000 },
      { eval: { name: 'auto', notes: true, avatar: SAVED } },
      { eval: { name: 'unsave', avatar: click('#thread [data-act="unsave"]') } }, { wait: 600 },
      { eval: { name: 'after_unsave', notes: true, avatar: SAVED } },
      // 關掉自動存：再問一次不會自己存；按「存到第 3 頁筆記」才存
      { eval: { name: 'autosave_off', avatar: "(() => { document.getElementById('chk-qa-autosave').click(); return document.getElementById('chk-qa-autosave').checked; })()" } }, { wait: 300 },
      { avatar_ask: '風險有哪些？' }, { wait: 600 },
      { eval: { name: 'manual_before', notes: true, avatar: SAVED } },
      { eval: { name: 'manual_save', avatar: click('#thread [data-act="save"]') } }, { wait: 600 },
      { eval: { name: 'manual_after', notes: true, avatar: SAVED } },
      // U8：筆記模式。示範 AI 回一個對得到的出處、一個對不到的引文、一個不存在的筆記
      { eval: { name: 'note_role', avatar: "(() => { document.querySelector('input[name=\"role\"][value=\"note\"]').click(); return document.getElementById('btn-send').textContent; })()" } },
      { avatar_ask: `客訴目標要追 [reply:客訴目標\n- 每週三件以下 ${GOOD}\n- 營收 ${BAD_QUOTE}\n- 見 ${BAD_NOTE}]`, role: 'note' }, { wait: 800 },
      { eval: { name: 'tidy', notes: true, avatar: SAVED, panel: PANEL_NOTES } },
      // U8：AI 逾時（示範 AI 不回答，直到被停止）→ 照原文存，標「沒整理」
      { avatar_ask: '先補測試環境 [slow]', role: 'note' }, { wait: 800 },
      { eval: { name: 'timeout', notes: true, avatar: SAVED } },
      // 重點太少：示範 AI 回〔照原文〕→ 筆記就是打的字（Paul 2026-12-12「打什麼就填什麼」）
      { avatar_ask: 'tt [reply:〔照原文〕]', role: 'note' }, { wait: 800 },
      { eval: { name: 'verbatim', notes: true, avatar: SAVED } },
    ];
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));
    const out = path.join(tmp, 'out.json');
    const env = { ...process.env, FAKE_ACP_DELAY_MS: '1500', MWAI_NOTE_TIMEOUT_MS: '5000' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--bot', 'fake', deck], { env, encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
    const e = Object.fromEntries(res.steps.filter((x) => x.step === 'eval').map((x) => [x.name, x]));
    const all = JSON.stringify(e, null, 1);
    const qa = (x) => x.notes.filter((n) => n.kind === 'question');

    // U4：自動存；回答中翻到第 3 頁，筆記仍在第 2 頁
    assert.equal(e.auto.page, 3, `回答中要翻到第 3 頁才證得到「寫到提問當下那頁」\n${all}`);
    const [q1] = qa(e.auto);
    assert.ok(q1, `自動存開著，提問結束後要多一則問答筆記\n${all}`);
    assert.equal(q1.slide, 2, all);
    assert.match(q1.body, /^問：本季目標是什麼？\n\n答：\S/, all);
    assert.ok(e.auto.avatar.some((t) => t.startsWith('qa|已存到第 2 頁筆記')), all);
    // 移除：筆記標成 dropped，回答旁換成「存到第 2 頁筆記」
    assert.equal(e.unsave.avatar, true, all);
    assert.equal(qa(e.after_unsave).find((n) => n.id === q1.id).status, 'dropped', all);
    assert.ok(e.after_unsave.avatar.some((t) => t === 'none|存到第 2 頁筆記'), all);
    // 關掉自動存：不會自己存；按了才存，存在提問當下的第 3 頁
    assert.equal(e.autosave_off.avatar, false, all);
    assert.equal(qa(e.manual_before).length, 1, `關掉自動存後不該多出問答筆記\n${all}`);
    assert.equal(e.manual_save.avatar, true, all);
    const q2 = qa(e.manual_after).find((n) => n.id !== q1.id);
    assert.ok(q2, all);
    assert.equal(q2.slide, 3, all);
    assert.match(q2.body, /^問：風險有哪些？/, all);

    // U8：筆記模式
    assert.equal(e.note_role.avatar, '整理成筆記', all);
    const tidy = e.tidy.notes.filter((n) => n.kind === 'note');
    assert.equal(tidy.length, 1, all);
    assert.equal(tidy[0].slide, 3, all);
    assert.ok(tidy[0].body.startsWith('客訴目標\n- 每週三件以下'), all);
    assert.ok(tidy[0].body.includes(GOOD), `對得到的出處要留下\n${all}`);
    assert.ok(!tidy[0].body.includes(BAD_QUOTE) && !tidy[0].body.includes(BAD_NOTE), `對不到的出處要拿掉\n${all}`);
    assert.ok(tidy[0].body.includes('— AI 整理（拿掉 2 個對不到的出處）'), all);
    assert.ok(tidy[0].body.includes('原文：客訴目標要追'), all);
    assert.ok(e.tidy.avatar.some((t) => t.startsWith('note|已存到第 3 頁筆記（AI 整理')), all);
    assert.deepEqual(e.tidy.panel.refs, [2], `側欄的筆記裡，出處要是一個可以點、到第 2 頁的按鈕\n${all}`);
    // U8：逾時照原文存
    const raw = e.timeout.notes.filter((n) => n.kind === 'note').find((n) => n.id !== tidy[0].id);
    assert.ok(raw, `AI 逾時也要存筆記\n${all}`);
    assert.match(raw.body, /^先補測試環境 \[slow\]\n\n（沒整理：AI 逾時或被停止）$/, all);
    assert.ok(e.timeout.avatar.some((t) => t.startsWith('note|已存到第 3 頁筆記（沒整理')), all);
    // 重點太少：照打的字存，不加 AI 的說明也不加「沒整理」
    const vb = e.verbatim.notes.filter((n) => n.kind === 'note').at(-1);
    assert.equal(vb.body, 'tt [reply:［照原文］]', all);
    assert.ok(e.verbatim.avatar.some((t) => t.startsWith('note|已存到第 3 頁筆記（重點太少，照你打的存')), all);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
