// Electron 外殼的冒煙測試（M6，第 1 層）：助手 session 走 ACP（docs/13）。
// 用假的 ACP agent（packages/engine/test/fixtures/fake-acp-agent.mjs），由使用者設定層的 agents/acp-fake.yaml 與 bots/fake.yaml 接上；不連網、不呼叫模型。
// 證明：對話模式問答（真的經 mcp-bridge 呼叫引擎工具）、A1 權限、A2 歷史（關掉再開看得到、續接原 session）、A4 簡報目錄不被動、
//       A6 重新啟動結束舊行程、A7 工作目錄沒有 token、匯出、開啟目錄、講解這頁（示範這一頁、講完停）。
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

function setupHome(tmp) {
  const cfg = path.join(tmp, 'home', 'MeetingWithAI', 'config');
  fs.mkdirSync(path.join(cfg, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(cfg, 'bots'), { recursive: true });
  const agent = fs.readFileSync(path.join(ROOT, 'specs/config-defaults/agents/acp-claude.yaml'), 'utf8')
    .replace('id: acp-claude', 'id: acp-fake').replace(/display: .*/, 'display: 假的 ACP agent（測試）')
    .replace(/  argv: \[mwai-claude-acp\].*/, `  argv: [node, ${JSON.stringify(FAKE)}, --load]`);
  assert.ok(agent.includes(JSON.stringify(FAKE)), '啟動指令要換成假的 ACP agent（換不到就會跑真的 Claude）');
  fs.writeFileSync(path.join(cfg, 'agents', 'acp-fake.yaml'), agent);
  fs.writeFileSync(path.join(cfg, 'bots', 'fake.yaml'), fs.readFileSync(path.join(ROOT, 'specs/config-defaults/bots/presenter.yaml'), 'utf8')
    .replace('id: presenter', 'id: fake').replace('agent: acp-claude', 'agent: acp-fake').replace('display: 簡報助手', 'display: 測試助手'));
}
function run(tmp, steps, extraEnv = {}) {
  steps = JSON.parse(JSON.stringify(steps).replaceAll('$TMP', tmp));
  const out = path.join(tmp, `smoke-${crypto.randomBytes(3).toString('hex')}.json`);
  fs.writeFileSync(path.join(tmp, 'steps.json'), JSON.stringify(steps));
  const env = { ...process.env, MWAI_DEMO_SPEED: '40', ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(require('electron'), [path.join(ROOT, 'packages/shell-electron/main.mjs'), '--smoke', out, '--smoke-plan', 'steps', '--smoke-steps', path.join(tmp, 'steps.json'),
    '--home', path.join(tmp, 'home'), '--hidden', '--voice', 'off', '--bot', 'fake', path.join(tmp, 'deck', 'fit-click-nav-6p.html')], { env, encoding: 'utf8', timeout: 110000 });
  assert.equal(r.error?.code, undefined, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(res.ok, true, `冒煙步驟失敗：${res.error}`);
  return res;
}
const hashDir = (d) => Object.fromEntries(fs.readdirSync(d).sort().map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(d, f))).digest('hex')]));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('M6：對話模式經 ACP 問答、權限、匯出、重新啟動、講解這頁；關掉再開接回原 session 並看得到歷史', { timeout: 240000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-m6-')));
  try {
    const deckDir = path.join(tmp, 'deck');
    fs.mkdirSync(deckDir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), path.join(deckDir, 'fit-click-nav-6p.html'));
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.transcript.md'), path.join(deckDir, 'fit-click-nav-6p.transcript.md'));
    setupHome(tmp);
    fs.writeFileSync(path.join(tmp, 'sibling.txt'), '上一層目錄的檔');
    const before = hashDir(deckDir);

    const r1 = run(tmp, [
      { key: 'Right', times: 2 },
      { wait: 6000 }, // 會議記錄（scribe）翻頁後 5 秒去抖動才觸發：等過這段，證明助手不會因翻頁而啟動、花錢
      { mode: 'chat' },
      { chat: { ask: '這頁講什麼？[tool:meeting_snapshot]' } },
      { chat: { ask: '[perm:edit][perm:execute][perm:read-outside][perm:read]' } },
      { chat: { click: 'btn-export' } },
      { chat: { click: 'btn-open-deck' } },
      { chat: { click: 'btn-chat-restart' } },
      { key: 'Left', times: 1 },
      { chat: { click: 'btn-chat-explain', until: 'mode:chat' } },
      // 起始目錄：上一層目錄 → 行程真的在上一層啟動，可讀同層的檔；只有簡報檔 → 在工作目錄啟動，簡報旁的逐字稿讀不到、簡報檔讀得到
      { chat: { select: 'parent', ask: `[cwd][perm-read:${'$TMP'}/sibling.txt]` } },
      { chat: { select: 'deck_file', ask: `[cwd][perm-read:${'$TMP'}/deck/fit-click-nav-6p.transcript.md][perm-read:${'$TMP'}/deck/fit-click-nav-6p.html]` } },
      // 熱鍵（選單項目＝全域快捷鍵同一個動作）：隨時隱藏、再叫出助手窗與右側欄
      { hotkey: 'ai_window.toggle' },
      { hotkey: 'ai_window.toggle' },
      { hotkey: 'assistant.toggle' },
      { hotkey: 'assistant.toggle' },
    ]);
    const all = JSON.stringify(r1.steps, null, 1);
    const chats = r1.steps.filter((x) => x.step === 'chat');
    const [ask1, ask2, exp, open, restart, explain] = chats;
    // 對話模式：問答經 ACP；工具真的打到引擎（meeting_snapshot 回目前頁 3）
    assert.equal(ask1.chat_visible, true);
    assert.equal(ask1.mode, 'chat');
    const a1 = ask1.thread.at(-1).text;
    assert.match(a1, /收到：目前在第 3 頁/, all);
    assert.match(a1, /工具 meeting_snapshot：\{"phase":"live".*"current":\{"index":3/, a1);
    assert.equal(ask1.info.status, 'ready');
    assert.match(ask1.info.command, /fake-acp-agent\.mjs --load$/, '啟動指令原樣揭露');
    assert.equal(ask1.info.cwd, deckDir, '起始目錄預設是簡報所在目錄');
    assert.match(ask1.info_text, /啟動指令（揭露）/);
    // 翻頁不能啟動會議記錄（scribe）的 agent：每翻一頁都會花一輪的錢；助手只有提問時才啟動回答者
    assert.deepEqual(ask1.info.processes.map((p) => p.role), ['responder'], all);
    assert.equal(ask1.info.error, null);
    const sid = ask1.info.sessions.responder.id;
    const pid = ask1.info.processes[0].pid;
    assert.ok(sid && pid);
    // A1：改檔、執行、讀目錄外拒絕；讀起始目錄允許
    const a2 = ask2.thread.at(-1).text;
    for (const k of ['edit', 'execute', 'read-outside']) assert.match(a2, new RegExp(`權限 ${k}=no`), a2);
    assert.match(a2, /權限 read=ok/);
    // 匯出
    assert.ok(exp.info.exportDir && fs.existsSync(path.join(exp.info.exportDir, 'qa.md')), all);
    assert.match(fs.readFileSync(path.join(exp.info.exportDir, 'qa.md'), 'utf8'), /這頁講什麼/);
    assert.match(fs.readFileSync(path.join(exp.info.exportDir, 'costs.csv'), 'utf8'), /合計 0\.02 USD/, '假 agent 每輪回報 0.01 USD');
    // 開啟簡報目錄（冒煙測試不開 Finder，只記下目標）
    assert.equal(open.info.lastOpened, deckDir);
    // A6：重新啟動結束舊行程
    assert.equal(restart.info.status, 'idle');
    assert.deepEqual(restart.info.processes, []);
    assert.ok(restart.seen_pids.includes(pid));
    assert.deepEqual(restart.alive_pids, [], '重新啟動後、app 還開著時，舊的 agent 行程就要結束');
    // 講解這頁（第 2 頁有逐字稿）：示範這一頁，講完回到對話模式
    assert.equal(explain.mode, 'chat');
    assert.equal(explain.demo.on, false);
    assert.equal(explain.engine_current, 2, '講完這一頁就停，不翻到下一頁');
    assert.match(explain.message, /第 2 頁講解完了/);
    const [, , , , , , parent, deckFile] = chats;
    assert.equal(parent.info.initMode, 'parent');
    assert.match(parent.thread.at(-1).text, new RegExp(`工作目錄=${tmp}。`), '行程在上一層目錄啟動');
    assert.match(parent.thread.at(-1).text, /讀 sibling\.txt=ok/);
    assert.equal(deckFile.info.initMode, 'deck_file');
    const ws1 = deckFile.info.workspace;
    assert.match(deckFile.thread.at(-1).text, new RegExp(`工作目錄=${ws1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}。`), '只有簡報檔：行程在工作目錄啟動');
    assert.match(deckFile.thread.at(-1).text, /讀 fit-click-nav-6p\.transcript\.md=no/, '只開簡報檔：旁邊的逐字稿讀不到');
    assert.match(deckFile.thread.at(-1).text, /讀 fit-click-nav-6p\.html=ok/);
    const hk = r1.steps.filter((x) => x.step === 'hotkey');
    assert.deepEqual(hk.map((x) => [x.id, x.accelerator]), [['ai_window.toggle', 'CmdOrCtrl+Shift+I'], ['ai_window.toggle', 'CmdOrCtrl+Shift+I'], ['assistant.toggle', 'CmdOrCtrl+Shift+Space'], ['assistant.toggle', 'CmdOrCtrl+Shift+Space']], all);
    assert.deepEqual(hk.map((x) => x.avatar_hidden), [true, false, false, false], '⌘⇧I 隱藏再叫出助手窗');
    assert.deepEqual(hk.map((x) => x.collapsed), [false, false, true, false], '⌘⇧A 收起再展開右側欄');

    // A2：關掉再開——畫面上看得到上次的問答；續接原 session（假 agent 支援 session/load）
    const r2 = run(tmp, [{ mode: 'chat' }, { chat: { ask: '接著問：剛剛說到哪？' } }]);
    const [c2] = r2.steps.filter((x) => x.step === 'chat');
    const past = c2.thread.filter((x) => x.cls.includes('past'));
    assert.ok(past.some((x) => x.text.includes('這頁講什麼？')), JSON.stringify(c2.thread));
    assert.equal(c2.info.sessions.responder.id, sid, '接回同一個 session');
    assert.equal(c2.info.sessions.responder.loaded, true);
    assert.equal(c2.info.historyCount, 5);

    // A4：簡報目錄沒有被動（開場知識、歷史都在 app 的工作目錄）
    assert.deepEqual(hashDir(deckDir), before);
    // A7：工作目錄裡沒有 token（48 碼十六進位）也沒有 token 檔路徑
    const ws = c2.info.workspace;
    assert.ok(ws.startsWith(path.join(tmp, 'home', 'MeetingWithAI', 'workspaces')));
    for (const f of walk(ws)) {
      const t = fs.readFileSync(f, 'utf8');
      // 剛好 48 碼（token 的長度）；workspace.json 記的來源檔 sha256 是 64 碼，不是 token（E17）
      assert.doesNotMatch(t, /(?<![0-9a-f])[0-9a-f]{48}(?![0-9a-f])/, f);
      assert.doesNotMatch(t, /--token-file/, f);
    }
    assert.ok(fs.existsSync(path.join(ws, 'knowledge', 'KNOWLEDGE.md')));
    assert.match(fs.readFileSync(path.join(ws, 'knowledge', 'KNOWLEDGE.md'), 'utf8'), /## 這個 app 怎麼操作/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// docs/19：AI 用 memory_note 記下的事存進工作目錄的 MEMORY.md、面板列出、可刪；開新對話時系統提示只帶留下的那條；只載入 project 層設定
test('助手記憶：AI 記下兩條 → MEMORY.md 與面板 → 刪一條 → 新對話的系統提示只剩另一條；settingSources 只有 project', { timeout: 180000 }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-electron-mem-')));
  try {
    const deckDir = path.join(tmp, 'deck');
    fs.mkdirSync(deckDir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'fixtures/decks/fit-click-nav-6p.html'), path.join(deckDir, 'fit-click-nav-6p.html'));
    setupHome(tmp);
    const log = path.join(tmp, 'fake-acp.ndjson');
    const r = run(tmp, [
      { mode: 'chat' },
      { chat: { ask: '之後都這樣：[remember:回答控制在三句內]' } },
      { chat: { ask: '確認一下：[remember:第 5 頁營收已改成 1.2 億]' } },
      { chat: { click: 'btn-memory-del-0' } },
      { chat: { click: 'btn-chat-new' } },
      { chat: { ask: '新的對話' } },
    ], { FAKE_ACP_LOG: log });
    const chats = r.steps.filter((x) => x.step === 'chat');
    const [, two, del] = chats;
    const all = JSON.stringify(chats.map((c) => c.thread?.at(-1)?.text));
    assert.match(two.thread.at(-1).text, /記住 第 5 頁營收已改成 1\.2 億：\{"note":/, all);
    assert.deepEqual(two.info.memory.map((m) => m.body), ['回答控制在三句內', '第 5 頁營收已改成 1.2 億']);
    assert.match(two.info.memory[0].source, /^AI，第 \d+ 頁$/);
    assert.match(two.info_text, /要記住的事（2\/50）/);
    assert.deepEqual(del.info.memory.map((m) => m.body), ['第 5 頁營收已改成 1.2 億'], '刪掉第一條');
    const ws = two.info.workspace;
    const mem = fs.readFileSync(path.join(ws, 'MEMORY.md'), 'utf8');
    assert.ok(mem.includes('第 5 頁營收已改成 1.2 億') && !mem.includes('三句內'), mem);
    // 事件記錄留下稽核：兩條都是 kind 為 memory 的 note.created，不產生 notes/ 下的檔案
    const meetingDir = path.dirname(fs.readdirSync(path.join(ws, 'meetings'), { recursive: true }).map((f) => path.join(ws, 'meetings', f)).find((f) => f.endsWith('events.ndjson')));
    assert.equal(fs.existsSync(path.join(tmp, 'home', 'MeetingWithAI', 'meetings')), false, '會議目錄在工作目錄裡（docs/18 P1）');
    const facts = fs.readFileSync(path.join(meetingDir, 'events.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((f) => f.type === 'note.created' && f.data.kind === 'memory');
    assert.equal(facts.length, 2);
    assert.ok(facts.every((f) => f.actor.kind === 'agent'));
    assert.equal(fs.existsSync(path.join(meetingDir, 'notes', `${facts[0].subject.note}.md`)), false);
    // 送給 agent 的：每個 session/new 都帶 settingSources project；新對話的系統提示只有留下的那條
    const sent = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.new);
    assert.ok(sent.length >= 2, JSON.stringify(sent));
    assert.ok(sent.every((x) => JSON.stringify(x.setting_sources) === '["project"]'));
    const last = sent.at(-1).system_prompt.content[0].text;
    assert.equal(sent.at(-1).system_prompt.mode, 'append');
    assert.ok(last.includes('## 工作方式') && last.includes('第 5 頁營收已改成 1.2 億') && !last.includes('三句內'), last);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
