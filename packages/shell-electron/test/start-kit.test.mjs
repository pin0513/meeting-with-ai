// 開始畫面的邏輯（第 1 層）：專案清單、AI 認證檢查、示範簡報的解析與產生（docs/14）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAcpAdapter, createToolsOpener, spawnAgentProcess } from '../../engine/src/index.mjs';
import { RECENT_LIMIT, buildGenPrompt, checkAuth, deckTitle, generateDemoContent, listProjects, parseDeckJson, renderDeck, renderTranscript, writeDemoProject } from '../src/start-kit.mjs';
import { openWorkspace, recordMapping } from '../src/workspace.mjs';
import crypto from 'node:crypto';
import { parseTranscript } from '../../core/src/transcript.mjs';


const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FAKE = path.join(ROOT, 'packages/engine/test/fixtures/fake-acp-agent.mjs');
const tmpdir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-start-')));
const CLAUDE = { id: 'acp-claude', display: 'Claude', auth_check: { argv: ['claude', 'auth', 'status'], timeout_ms: 1000, json_field: 'loggedIn', hint: '請先登入 Claude' } };

test('最近的專案：列出工作目錄對應的簡報，新的在前，標出簡報檔還在不在', () => {
  const t = tmpdir();
  const root = path.join(t, 'MeetingWithAI');
  for (const n of ['a', 'b']) { fs.mkdirSync(path.join(t, n)); fs.writeFileSync(path.join(t, n, 'index.html'), '<p>x</p>'); }
  const a = openWorkspace({ root, deckPath: path.join(t, 'a', 'index.html') });
  const b = openWorkspace({ root, deckPath: path.join(t, 'b', 'index.html') });
  const older = JSON.parse(fs.readFileSync(a.file, 'utf8'));
  fs.writeFileSync(a.file, JSON.stringify({ ...older, updated: '2026-01-01T00:00:00.000Z' }));
  fs.rmSync(path.join(t, 'a', 'index.html'));
  const list = listProjects(root);
  assert.equal(list.length, 2);
  assert.equal(list[0].deckPath, b.deckPath);
  assert.deepEqual(list.map((x) => [x.title, x.exists]), [['b', true], ['a', false]]);
  assert.deepEqual(listProjects(path.join(t, 'none')), []);
});

test('AI 認證：已登入、沒登入（給提示）、指令失敗、沒有設定檢查的 agent 不支援', async () => {
  assert.equal((await checkAuth(CLAUDE, async () => ({ code: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }))).state, 'ok');
  const no = await checkAuth(CLAUDE, async () => ({ code: 1, stdout: '{"loggedIn":false}' }));
  assert.deepEqual([no.ok, no.state, no.message], [false, 'not_logged_in', '請先登入 Claude']);
  assert.equal((await checkAuth(CLAUDE, async () => ({ error: 'ENOENT' }))).state, 'error');
  assert.equal((await checkAuth(CLAUDE, async () => ({ code: 0, stdout: 'not json' }))).state, 'not_logged_in');
  const g = await checkAuth({ id: 'acp-gemini', display: 'Gemini' }, async () => assert.fail('不該執行'));
  assert.deepEqual([g.ok, g.state], [false, 'no_check']);
});

test('解析 AI 的回覆：抓 json 程式碼框、頁數要對、壞掉的內容回清楚的錯誤', () => {
  const ok = parseDeckJson('前言\n```json\n{"title":"T","pages":[{"title":"封面","bullets":["副"]},{"title":"二","bullets":["a","b"],"say":"講"}]}\n```\n後記', 2);
  assert.equal(ok.pages.length, 2);
  assert.equal(ok.pages[1].say, '講');
  assert.throws(() => parseDeckJson('```json\n{"pages":[{"title":"a"}]}\n```', 3), /要 3 頁，AI 回了 1 頁/);
  assert.throws(() => parseDeckJson('這不是 JSON', 1), /不是 JSON/);
  assert.throws(() => parseDeckJson('{"pages":[{"bullets":[]}]}', 1), /第 1 頁沒有標題/);
  assert.match(buildGenPrompt({ topic: '主題', pages: 4 }), /4 頁[\s\S]*MWAI-GEN 頁數：4/);
});

test('產生的 HTML 與逐字稿：每頁一個 .slide、內容有跳脫、逐字稿用 app 的格式讀得回來', () => {
  const c = { title: 'A<b>', pages: [{ title: '封面<script>', bullets: ['副'], say: '' }, { title: '二', bullets: ['x & y'], say: '這頁講 x。' }] };
  const html = renderDeck(c);
  assert.equal((html.match(/<section class="slide/g) || []).length, 2);
  assert.ok(!html.includes('<script>alert') && html.includes('封面&lt;script&gt;') && html.includes('x &amp; y'));
  const t = parseTranscript(renderTranscript(c));
  assert.equal(t.length, 2);
  assert.equal(t[1].title, '二');
  assert.match(t[1].paragraphs.map((x) => x.text).join(''), /這頁講 x/);
});

test('一輪產生：經假的 ACP agent 拿到內容、寫成示範專案；壞內容回錯誤；行程結束', async () => {
  const t = tmpdir();
  const def = { id: 'acp-fake', display: '假', command: { argv: [process.execPath, FAKE] } };
  const makeAdapter = (d, sessionOptions) => createAcpAdapter({ def: d, sessionOptions, spawnAgent: spawnAgentProcess, openTools: createToolsOpener() });
  const texts = [];
  const r = await generateDemoContent({ def, makeAdapter, topic: '測試', pages: 4, cwd: t, onText: (x) => texts.push(x.length) });
  assert.equal(r.content.pages.length, 4);
  assert.ok(texts.length >= 1);
  const p = writeDemoProject(t, r.content, { topic: '測試', pages: 4, agent: 'acp-fake', cost_usd: r.cost_usd, now: new Date('2026-12-10T05:06:07Z') });
  assert.equal(p.deck, path.join(t, 'demo-20261210-0506', 'index.html'));
  assert.ok(fs.existsSync(path.join(p.dir, 'index.transcript.md')) && fs.existsSync(path.join(p.dir, 'prompt.md')));
  await assert.rejects(generateDemoContent({ def, makeAdapter, topic: '[gen-bad]', pages: 2, cwd: t }), /不是 JSON/);
  assert.equal(r.info?.pid > 0, true);
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) { try { process.kill(r.info.pid, 0); await new Promise((res) => setTimeout(res, 50)); } catch { alive = false; } }
  assert.equal(alive, false, '產生完要結束 agent 行程');
});

test('最近的專案最多 50 份；來源檔在上次之後變了要標出來（修改時間不同才算 hash），工作副本也有修改＝雙向偏離（E17）', () => {
  const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-recent-')));
  const root = path.join(t, 'MeetingWithAI');
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const mk = (n, body = '<p>x</p>') => { fs.mkdirSync(path.join(t, n), { recursive: true }); const f = path.join(t, n, 'index.html'); fs.writeFileSync(f, body); return { f, ws: openWorkspace({ root, deckPath: f }) }; };
  const sync = mk('sync'); recordMapping(sync.ws.file, { source_sha256: sha(sync.f), source_mtime_ms: fs.statSync(sync.f).mtimeMs, work_revisions: 0, drift: 'sync' });
  const touched = mk('touched'); recordMapping(touched.ws.file, { source_sha256: sha(touched.f), source_mtime_ms: 1, work_revisions: 2, drift: 'work' }); // 只有時間變、內容沒變：不算
  const sot = mk('sot'); recordMapping(sot.ws.file, { source_sha256: sha(sot.f), source_mtime_ms: fs.statSync(sot.f).mtimeMs, work_revisions: 0, drift: 'sync' });
  fs.writeFileSync(sot.f, '<p>新版</p>'); fs.utimesSync(sot.f, new Date(), new Date(Date.now() + 5000));
  const both = mk('both'); recordMapping(both.ws.file, { source_sha256: sha(both.f), source_mtime_ms: fs.statSync(both.f).mtimeMs, work_revisions: 3, drift: 'work' });
  fs.writeFileSync(both.f, '<p>新版</p>'); fs.utimesSync(both.f, new Date(), new Date(Date.now() + 5000));
  const flagged = mk('flagged'); recordMapping(flagged.ws.file, { source_sha256: sha(flagged.f), source_mtime_ms: fs.statSync(flagged.f).mtimeMs, work_revisions: 0, drift: 'sot' }); // app 執行中已經發現：照記錄
  const fresh = mk('fresh'); // 沒有記錄過對應：不判斷
  const by = Object.fromEntries(listProjects(root).map((p) => [path.basename(path.dirname(p.deckPath)), p.drift]));
  assert.deepEqual(by, { sync: null, touched: null, sot: 'sot', both: 'both', flagged: 'sot', fresh: null });
  for (let i = 0; i < RECENT_LIMIT; i++) mk(`d${i}`);
  assert.equal(RECENT_LIMIT, 50);
  assert.equal(listProjects(root).length, 50);
  fs.rmSync(t, { recursive: true, force: true });
});

test('沒存標題的專案用檔名當標題；檔名是 index 才用資料夾名稱（之前一律用資料夾名稱，下載的檔都叫「Downloads」）', () => {
  assert.equal(deckTitle(path.join('h', 'Downloads', 'AI 開發七個核心概念 (1).html')), 'AI 開發七個核心概念 (1)');
  assert.equal(deckTitle(path.join('h', 'MeetingWithAI-demo', 'index.html')), 'MeetingWithAI-demo');
  assert.equal(deckTitle(path.join('h', 'x', 'review.pdf')), 'review');
});
