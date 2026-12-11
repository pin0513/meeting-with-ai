// docs/21 介面簡化的 e2e 冒煙測試（第 1 層）：真的開 Electron，用假的 ACP agent（不連網、不呼叫模型），淺色、深色各跑一次。
// 證明：U1 畫面上可見的 AI 輸入框最多一個；U2 沒有提醒時看不到狀態區；U3 提醒卡字與背景對比 ≥ 4.5；
//       U5 回答中狀態文字每 2 秒會變；工具面板只剩三個分頁與底列，舊模式列看不到；分頁切換對到對的區塊與模式；
//       筆記分頁列出這一頁的筆記；語音不能用時不常駐長說明；助手的設定收在 ⚙。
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

// 在頁面裡算：相對亮度與對比（WCAG 2）
const CONTRAST = `const lum = (c) => { const [r, g, b] = c.match(/[0-9.]+/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };`;
const shown = `const shown = (n) => Boolean(n) && n.offsetParent !== null && getComputedStyle(n).display !== 'none';`;

const PANEL_LAYOUT = `(() => { ${CONTRAST} ${shown}
  const ids = ['sot-banner', 'repoint-card', 'drift-banner'];
  return {
    expanded: !document.getElementById('assistant').classList.contains('collapsed'),
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
    modes_shown: shown(document.getElementById('modes')),
    status_shown: getComputedStyle(document.getElementById('status-stack')).display !== 'none',
    tabs: [...document.querySelectorAll('#ptabs [data-ptab]')].map((b) => b.dataset.ptab),
    dock: [...document.querySelectorAll('#dock > button, #dock > details > summary')].filter(shown).map((b) => b.textContent.trim()),
    ai_inputs: ['chat-input', 'ai-input'].filter((id) => shown(document.getElementById(id))),
    dictate_text: document.getElementById('dictate-status').textContent,
    contrast: Object.fromEntries(ids.map((id) => { const cs = getComputedStyle(document.getElementById(id)); return [id, ratio(cs.color, cs.backgroundColor)]; })),
  }; })()`;
const PANES = `(() => { ${shown} return { on: document.querySelector('#ptabs button.on')?.dataset.ptab ?? null, notes: shown(document.getElementById('pane-notes')), script: shown(document.getElementById('pane-script')), edit: shown(document.getElementById('pane-edit')) }; })()`;
const click = (sel) => `(() => { document.querySelector(${JSON.stringify(sel)}).click(); return true; })()`;
const AVATAR = `(() => { ${shown} return {
  status: document.getElementById('status').textContent,
  inputs: [...document.querySelectorAll('textarea')].filter(shown).length,
  gear_shown: shown(document.getElementById('gear')),
  header: [...document.querySelectorAll('#drag button')].filter(shown).map((b) => b.textContent.trim()),
  faq: Boolean(document.querySelector('#faq #skills')),
}; })()`;

function run(theme) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `mwai-ui21-${theme}-`)));
  try {
    const deck = setup(tmp);
    const steps = [
      { key: 'Right', times: 1 },
      { mode: 'edit' },
      { hotkey: 'assistant.toggle' }, // 冒煙測試啟動時側欄是收合的：展開
      { hotkey: 'window.swap' },
      { eval: { name: 'layout', panel: PANEL_LAYOUT, avatar: AVATAR } },
      { eval: { name: 'tab_edit', panel: click('#ptabs [data-ptab="edit"]') } }, { wait: 300 },
      { eval: { name: 'panes_edit', panel: PANES } },
      { eval: { name: 'tab_notes', panel: click('#ptabs [data-ptab="notes"]') } }, { wait: 300 },
      { eval: { name: 'panes_notes', panel: PANES } },
      { note: '講到這裡停 5 秒。' },
      { eval: { name: 'page_notes', panel: "[...document.querySelectorAll('#page-notes li')].map((li) => li.innerText)" } },
      { eval: { name: 'gear', avatar: `(() => { document.getElementById('btn-gear').click(); return !document.getElementById('gear').hidden; })()` } },
      { avatar_ask: '這頁的重點是什麼？', nowait: true },
      { eval: { name: 'busy0', avatar: AVATAR, panel: PANEL_LAYOUT } }, { wait: 2100 },
      { eval: { name: 'busy1', avatar: AVATAR } }, { wait: 2100 },
      { eval: { name: 'busy2', avatar: AVATAR } }, { wait: 6000 },
      { eval: { name: 'done', avatar: AVATAR } },
      { eval: { name: 'tab_script', panel: click('#ptabs [data-ptab="script"]') } }, { wait: 800 },
      { eval: { name: 'panes_script', panel: PANES } },
    ];
    fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));
    const out = path.join(tmp, 'out.json');
    const env = { ...process.env, FAKE_ACP_DELAY_MS: '6000' };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
      '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--bot', 'fake', '--theme', theme, deck], { env, encoding: 'utf8', timeout: 110000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const res = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
    return Object.fromEntries(res.steps.filter((x) => x.step === 'eval').map((x) => [x.name, x]));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

for (const theme of ['light', 'dark']) {
  test(`docs/21 介面簡化（${theme === 'dark' ? '深色' : '淺色'}）：四層工具面板、三區助手、回答中進度、提醒卡對比`, { timeout: 150000 }, () => {
    const e = run(theme);
    const all = JSON.stringify(e, null, 1);
    const L = e.layout.panel;
    assert.equal(L.dark, theme === 'dark', `深淺色沒有照 --theme 切換\n${all}`);
    assert.equal(L.expanded, true, `側欄要展開才量得到版面\n${all}`);
    // 工具面板：舊模式列看不到；只有三個分頁；底列是播放、示範、助手、更多
    assert.equal(L.modes_shown, false, all);
    assert.deepEqual(L.tabs, ['notes', 'script', 'edit'], all);
    assert.deepEqual(L.dock, ['播放', '示範', '助手', '⋯'], all);
    // U2：沒有提醒時，狀態區不佔位
    assert.equal(L.status_shown, false, all);
    // U3：三種提醒卡的字與背景對比 ≥ 4.5（深色模式下曾經是淺底淺字，看起來像空白框）
    for (const [id, c] of Object.entries(L.contrast)) assert.ok(c >= 4.5, `${id} 對比 ${c} < 4.5\n${all}`);
    // 語音不能用時不常駐長說明
    assert.equal(L.dictate_text, '', all);
    // U1：可見的 AI 輸入框最多一個（助手展開：助手 1、側欄 0）
    assert.deepEqual(L.ai_inputs, [], all);
    assert.equal(e.layout.avatar.inputs, 1, all);
    assert.equal(e.busy0.panel.ai_inputs.length + e.busy0.avatar.inputs, 1, all);
    // 助手三區：標題列只有 ⚙ 與收起；字級、字幕等在 ⚙ 裡，按了才出現；常用問題收成選單
    assert.deepEqual(e.layout.avatar.header, ['⚙', '—'], all);
    assert.equal(e.layout.avatar.gear_shown, false, all);
    assert.equal(e.gear.avatar, true, all);
    assert.equal(e.layout.avatar.faq, true, all);
    // 分頁切換：編輯、筆記只切畫面；逐字稿切到逐字稿模式
    assert.deepEqual(e.panes_edit.panel, { on: 'edit', notes: false, script: false, edit: true }, all);
    assert.deepEqual(e.panes_notes.panel, { on: 'notes', notes: true, script: false, edit: false }, all);
    assert.deepEqual(e.panes_script.panel, { on: 'script', notes: false, script: true, edit: false }, all);
    // 筆記分頁列出這一頁的筆記
    assert.ok(e.page_notes.panel.some((t) => t.includes('講到這裡停 5 秒')), all);
    // U5：回答中，狀態文字每 2 秒變一次（秒數與點數），不像凍結；完成後顯示這次花幾秒
    const busy = [e.busy0, e.busy1, e.busy2].map((x) => x.avatar.status);
    for (const s of busy) assert.match(s, /^(思考中|回答中)·{1,3} \d+ 秒/, all);
    assert.equal(new Set(busy).size, 3, `狀態文字沒有每 2 秒變：${busy.join('｜')}`);
    assert.match(e.done.avatar.status, /^待命 · 這次 \d+ 秒$/, all);
  });
}
