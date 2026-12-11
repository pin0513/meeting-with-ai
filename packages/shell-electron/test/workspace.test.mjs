// 助手的工作目錄（docs/13）：A3 同一份簡報固定同一個目錄、A4 不寫進簡報目錄、歷史與續接、匯出不含 token。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorkspace, workspaceDirFor, initDirFor, buildKnowledge, buildSystemPrompt, readMemory, addMemory, removeMemory, MEMORY_LIMIT, SYSTEM_PROMPT_LIMIT, appManual, appendHistory, readHistory, historyText, appendCost, exportWorkspace } from '../src/workspace.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-ws-')));
const listAll = (d) => fs.readdirSync(d, { recursive: true }).sort();

test('A3：工作目錄由簡報的實際路徑決定；同一份固定、不同份不共用、連結指到同一份也一樣', () => {
  const t = tmp();
  fs.mkdirSync(path.join(t, 'a')); fs.mkdirSync(path.join(t, 'b'));
  fs.writeFileSync(path.join(t, 'a', 'index.html'), 'x'); fs.writeFileSync(path.join(t, 'b', 'index.html'), 'x');
  fs.symlinkSync(path.join(t, 'a', 'index.html'), path.join(t, 'link.html'));
  const root = path.join(t, 'home');
  const a1 = workspaceDirFor(root, path.join(t, 'a', 'index.html')).dir;
  assert.equal(workspaceDirFor(root, path.join(t, 'a', 'index.html')).dir, a1);
  assert.equal(workspaceDirFor(root, path.join(t, 'link.html')).dir, a1);
  assert.notEqual(workspaceDirFor(root, path.join(t, 'b', 'index.html')).dir, a1);
  assert.match(path.basename(a1), /^a-[0-9a-f]{8}$/, 'index.html 用所在目錄名');
});

test('起始目錄三種：deck_dir（預設）、deck_file、parent；A4：開工作目錄不動簡報目錄', () => {
  const t = tmp();
  const deckDir = path.join(t, 'talks', 'shift');
  fs.mkdirSync(deckDir, { recursive: true });
  const deck = path.join(deckDir, 'index.html');
  fs.writeFileSync(deck, '<html></html>');
  const before = listAll(deckDir);
  const ws = openWorkspace({ root: path.join(t, 'home'), deckPath: deck, meetingDir: '/m/1' });
  assert.deepEqual(listAll(deckDir), before);
  assert.deepEqual(initDirFor('deck_dir', deck, ws.dir), { mode: 'deck_dir', cwd: deckDir, roots: [deckDir, ws.dir] });
  assert.deepEqual(initDirFor('deck_file', deck, ws.dir), { mode: 'deck_file', cwd: ws.dir, roots: [ws.dir, deck] });
  assert.deepEqual(initDirFor('parent', deck, ws.dir).cwd, path.join(t, 'talks'));
  assert.deepEqual(openWorkspace({ root: path.join(t, 'home'), deckPath: deck, meetingDir: '/m/2' }).meta.meetings, ['/m/1', '/m/2']);
});

test('開場知識：skills、操作說明（由熱鍵設定產生）、每頁結構；角色與工作規則在系統提示；逐字稿不整份放進來（用工具按頁取）', () => {
  const manual = appManual({ actions: { 'assistant.page': { label: '簡報助手', keys: 'Mod+Shift+H', ui: 'x' } } });
  assert.match(manual, /\| 簡報助手 \| ⌘⇧H \| assistant\.page \|/);
  const k = buildKnowledge({
    bot: { display: '簡報助手', soul: '先講結論。', skills: [{ title: '講解這頁', prompt: '講第 {page} 頁' }] },
    deckTitle: '左移', deckPath: '/d/index.html', init: { mode: 'deck_dir', cwd: '/d' },
    outline: [{ index: 1, title: '封面', section: null }, { index: 2, title: 'A|B', section: '開場' }], transcriptPages: 2, manual,
  });
  for (const x of ['- 講解這頁：講第 {page} 頁', '| 2 | 開場 | A｜B |', '⌘⇧H', '起始目錄：/d（簡報所在目錄）', '逐字稿有 2 頁']) assert.ok(k.includes(x), x);
  // 角色與工作規則搬到系統提示（docs/19 L0），開場知識不再重複
  for (const x of ['先講結論。', '## 工作方式', '把握低於 50%']) assert.ok(!k.includes(x), `開場知識不該有：${x}`);
  assert.ok(!k.includes('## 逐字稿（講者每頁要講的內容）'), '不再放整份逐字稿');
});

test('A2：問答歷史一行一則，續接附最近 N 則；匯出含問答、筆記、紀錄、費用、修改後的簡報', () => {
  const t = tmp();
  const deck = path.join(t, 'index.html');
  fs.writeFileSync(deck, '<p>原稿</p>');
  const ws = openWorkspace({ root: path.join(t, 'home'), deckPath: deck });
  for (let i = 1; i <= 12; i++) appendHistory(ws.dir, 'presenter', { kind: 'qa', turn: `t_${i}`, page: i, question: `問題${i}`, answer: `回答${i}`, stop: 'end', cost_usd: 0.01 });
  appendHistory(ws.dir, 'presenter', { kind: 'restart', reason: '使用者按重新啟動' });
  const h = readHistory(ws.dir, 'presenter');
  assert.equal(h.length, 13);
  const txt = historyText(h, 10);
  assert.ok(!txt.includes('問題2\n') && txt.includes('問題3') && txt.includes('問題12'));
  appendCost(ws.dir, { bot: 'presenter', turn: 't_1', role: 'responder', stop: 'end', cost_usd: 0.0123 });
  const work = path.join(t, 'work.html');
  fs.writeFileSync(work, '<p>改過</p>');
  const r = exportWorkspace({ ws: ws.dir, bot: 'presenter', title: '左移', notes: [{ page: 3, author: '主持人', status: 'open', body: '補負責人' }], facts: [{ seq: 1, type: 'meeting.created', actor: { display: '主持人' } }], workCopyPath: work, deckPath: deck });
  assert.deepEqual(r.files.sort(), ['README.md', 'costs.csv', 'deck.modified.html', 'notes.md', 'qa.md', 'worklog.md'].sort());
  assert.match(fs.readFileSync(path.join(r.dir, 'qa.md'), 'utf8'), /\*\*問\*\*：問題12/);
  assert.match(fs.readFileSync(path.join(r.dir, 'costs.csv'), 'utf8'), /合計 0\.0123 USD/);
  assert.match(fs.readFileSync(path.join(r.dir, 'notes.md'), 'utf8'), /第 3 頁｜主持人｜open：補負責人/);
});

// docs/19 L0：系統提示有角色、工作規則、要記住的事（新的在前），不超過上限；放不下的只說還有幾條
test('系統提示：角色、6 條工作規則、要記住的事新的在前；超過 4,000 字元就截斷並說還有幾條', () => {
  const bot = { display: '簡報助手', soul: '先講結論。' };
  const plain = buildSystemPrompt({ bot, deckTitle: '左移', pages: 12 });
  for (const x of ['「左移」這份簡報的簡報助手', '先講結論。', '共 12 頁', '## 工作方式', 'meeting_snapshot', '把握低於 50%', 'memory_note']) assert.ok(plain.includes(x), x);
  assert.ok(!plain.includes('要記住的事'), '沒有記憶就不列這一節');
  const memory = [{ id: 'a', body: '舊的那條' }, { id: 'b', body: '回答控制在三句內' }];
  const withMem = buildSystemPrompt({ bot, deckTitle: '左移', pages: 12, memory });
  assert.ok(withMem.indexOf('回答控制在三句內') < withMem.indexOf('舊的那條'), '新的在前');
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, body: `第 ${i} 條：${'很長的偏好說明'.repeat(20)}` }));
  const cut = buildSystemPrompt({ bot, deckTitle: '左移', pages: 12, memory: many });
  assert.ok(cut.length <= SYSTEM_PROMPT_LIMIT + 60, `長度 ${cut.length}`);
  assert.match(cut, /還有 \d+ 條較舊的沒有列出/);
  assert.ok(cut.includes('第 49 條'), '最新的一定在');
});

// docs/19 L3：MEMORY.md 一行一條；可以手動刪行；同一個編號不重複；滿了不寫；內容裡的換行與分隔符號不會弄壞格式
test('MEMORY.md：記下、重複不加、刪除、手動刪行、上限、格式不被內容弄壞', () => {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-mem-')));
  try {
    assert.deepEqual(readMemory(ws), []);
    addMemory(ws, { id: 'n1', body: '回答控制在\n三句內', source: 'AI，第 3 頁', at: '2026-12-10T09:45:12Z' });
    addMemory(ws, { id: 'n2', body: '第 5 頁營收 ｜ 已改成 1.2 億', source: '主持人，第 5 頁', at: '2026-12-10T09:50:00Z' });
    assert.equal(addMemory(ws, { id: 'n1', body: '再一次', source: 'AI' }).duplicate, true);
    const items = readMemory(ws);
    assert.deepEqual(items.map((m) => [m.id, m.body, m.at]), [['n1', '回答控制在 三句內', '2026-12-10 09:45'], ['n2', '第 5 頁營收 | 已改成 1.2 億', '2026-12-10 09:50']]);
    const text = fs.readFileSync(path.join(ws, 'MEMORY.md'), 'utf8');
    assert.match(text, /^- 回答控制在 三句內 ｜ AI，第 3 頁 ｜ 2026-12-10 09:45 ｜ n1$/m);
    // 使用者在編輯器刪掉一行、加一行說明：說明保留不讀，刪掉的那條不見
    fs.writeFileSync(path.join(ws, 'MEMORY.md'), text.replace(/^- 回答控制.*\n/m, '').replace('# 助手記憶', '# 助手記憶\n我自己加的說明'));
    assert.deepEqual(readMemory(ws).map((m) => m.id), ['n2']);
    assert.deepEqual(removeMemory(ws, 'n2'), []);
    for (let i = 0; i < MEMORY_LIMIT; i += 1) addMemory(ws, { id: `x${i}`, body: `條目 ${i}`, source: 'AI' });
    const full = addMemory(ws, { id: 'over', body: '超過', source: 'AI' });
    assert.equal(full.ok, false);
    assert.equal(readMemory(ws).length, MEMORY_LIMIT);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
