// Electron 外殼（M2、M3）：開一個視窗播放使用者指定的 HTML 簡報，翻頁、標記、寫筆記、改樣式、還原，
// 以及來源更新後「重新載入簡報並對版」（先看預演報告再確認）與時間軸，全部經引擎寫進會議的記錄檔。
//
//   npm run app -- <簡報.html> [--people 小芳,阿哲] [--home <目錄>] [--title <會議名稱>]
//                  [--agent mock --cassette <卡帶.ndjson>] [--agent claude-managed] [--agent claude-external --agent-socket]
//
// M4：--agent 指定這場會議的 AI（定義檔 id，見 specs/config-defaults/agents/）。小助手多一塊 AI 區：發問框、快捷按鈕、
// 串流回應、停止；修改者的提案只列在 AI 區，按「預覽」在另一個唯讀視窗看改完的樣子，按「接受」才套用（之後可還原）。
// --agent-socket 開本機的 Unix domain socket（不開 TCP），並印出外部 session 接入用的 bridge 指令。
//
// M5：四種模式（⌘⇧1 編輯／⌘⇧2 純播放／⌘⇧3 逐字稿與備忘錄／⌘⇧4 示範解說）；浮動的 AI 頭像視窗（置頂、可拖曳，收起時只剩頭像，
// 展開是對話框：提問、追問、請 AI 修改、AI 想翻頁時先問主持人）；放大鏡（⌘⇧M，⌘＝ ⌘－ 調倍率）。
// --transcript <逐字稿.md> 指定逐字稿；沒指定時找簡報旁邊的「<簡報檔名>.transcript.md」或「transcript.md」。
// 沒有逐字稿時，逐字稿卡上可按「AI 產生逐字稿」（Claude Agent SDK，花費有上限）或「用投影片文字產生草稿」（不連網）；
// --make-transcript <輸出.md> [--transcript-ai] 只產生逐字稿就結束（拿到投影片後先做好）。
// 示範解說的語音：--voice auto｜off｜say｜sapi（預設 auto：macOS 用 say、Windows 用 SAPI；都沒有就是靜音模式，只有字幕、依字數計時）；
// --voice-name <聲音> --voice-rate <速度>。⌘⇧V 切換語音與靜音。
// 筆記總覽（⌘⇧O）：蓋滿主視窗的畫布，每頁一張卡（縮圖＋這頁的筆記），卡上可展開逐字稿與備忘錄，點縮圖回到那一頁。
// 縮圖由一個不顯示的離屏視窗載入同一份工作副本、逐頁截圖；工作副本改了就重新截。
//
// 版面：左邊是投影片（WebContentsView，注入 page-agent），右邊是筆記抽屜與小助手（另一個 WebContentsView）。
// 兩者的矩形由 core/layout.mjs 算出，與無視窗外殼判斷「不相交」用的是同一份算法。
// 引擎在 main 行程裡執行，與無視窗外殼用同一套 engine 與 Node 版的 ports（I6：引擎不 import 外殼，外殼 import 引擎）。
import { app, BrowserWindow, dialog, Notification, safeStorage, Menu, WebContentsView, globalShortcut, ipcMain, nativeTheme, net, protocol, screen, shell, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Engine, createAdapterFactory, createClock, createExtensionHost, createIds, createNodeFs, loadSchemas, DEFAULT_SPECS_DIR,
  startAgentSocket, loadClaudeSdk, LockHeld,
} from '../engine/src/index.mjs';
import { WORK_COPY_FACTS } from '../engine/src/engine.mjs';
import { createVoice, detectVoice, speechText } from './src/voice.mjs';
import { generateTranscript, GEN_DEFAULTS } from './src/transcript-gen.mjs';
import { importPdf } from './src/pdf-import.mjs';
import { diffSummary } from './src/pdf-kit.mjs';
import { backupMain, backupAsset, readSotManifest, recoverSource } from './src/sot-backup.mjs';
import { classifyRepoint, pageTexts, repointQuestion } from './src/repoint-kit.mjs';
import { recordMapping, workCopiesFor, agentsOf, openWorkspace, locateWorkspace, findLostWorkspace, migrateWorkspaces, wasMigrated, inWs, initDirFor, buildKnowledge, buildSystemPrompt, readMemory, addMemory, removeMemory, MEMORY_LIMIT, appManual, appendHistory, readHistory, historyText, readSessionState, writeSessionState, appendCost, readCosts, exportWorkspace } from './src/workspace.mjs';
import { runStartScreen } from './src/start-window.mjs';
import { createDebugLog, hookConsole, consoleLevel } from './src/debug-log.mjs';
import * as updater from './src/updater.mjs';
import { spawnBuiltinAware } from './src/builtin-agents.mjs';
import { withClaudeExecutable } from './src/ai-setup.mjs';
// SDK 的 query 一律帶上使用者裝的 Claude Code 的位置（app 不附帶 Claude 執行檔，docs/20）
const loadSdkWithClaude = async () => withClaudeExecutable(await loadClaudeSdk());
import { createTranscriber } from './src/stt.mjs';
import { fitNote, notePrompt, noteBody, plainPoints, rawNoteBody } from './src/note-mode.mjs';
import { measureScript, whitespaceRatio, consistency, controllability, fontSummary, shortenSource, METHODS } from './src/page-analysis.mjs';
import { applyOps, intersects, isUserNote, layoutPanels, parseTranscript, transcriptFor, paragraphDurations, spotlightTargets } from '../core/src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T0 = performance.now(); // 量測載入時間的起點（main 行程開始執行這個模組）
const timings = {}; // 毫秒，相對於 T0；冒煙測試寫進結果檔
const SCHEME = 'mwai-deck';
const MODES = ['edit', 'play', 'script', 'demo', 'chat'];
const AI_OFF_TIP = 'AI 助手沒有啟用：按側欄的「首頁」（⌘⇧0）回開始畫面，按「設定 AI 助手」（約 3 分鐘）'; // M6：chat 對話模式（投影片在左、對話在右）
// M6：acp 接法的 session 由外殼補上起始目錄、開場知識、續接（docs/13）；引擎建好、工作目錄開好之後才填 options
const acpCtx = { options: null };
let startHold = null; // docs/14：開始畫面到主視窗之間暫時不讓 app 因為沒有視窗而結束
const WORK_URL = `${SCHEME}://deck/__work__.html`;

// ───────────── 參數 ─────────────

// npm run 會把工作目錄切到 repo 根目錄；相對路徑以使用者下指令的目錄（INIT_CWD）為準
const CWD = process.env.INIT_CWD || process.cwd();
function parseArgs(argv) {
  const o = { people: [], home: os.homedir(), title: null, smoke: null, hidden: false, deck: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--people') o.people = String(argv[++i] || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    else if (a === '--home') o.home = path.resolve(CWD, argv[++i]);
    else if (a === '--title') o.title = argv[++i];
    else if (a === '--agent') o.agent = argv[++i];
    else if (a === '--cassette') o.cassette = path.resolve(CWD, argv[++i]);
    else if (a === '--agent-socket') o.agentSocket = true;
    else if (a === '--smoke') o.smoke = path.resolve(CWD, argv[++i]);
    else if (a === '--hidden') o.hidden = true;
    else if (a === '--update-dir') o.updateDir = path.resolve(CWD, argv[++i]); // Mac app 更新區（測試用；預設 <家目錄>/MeetingWithAI/updates）
    else if (a === '--smoke-plan') o.smokePlan = argv[++i];
    else if (a === '--screenshot') o.screenshot = path.resolve(CWD, argv[++i]);
    else if (a === '--theme') o.theme = argv[++i]; // light｜dark｜system：截圖與測試時固定深淺色
    else if (a === '--deck-update') o.deckUpdate = path.resolve(CWD, argv[++i]); // 冒煙測試 reload 計畫：拿來覆蓋來源檔的新版
    else if (a === '--smoke-steps') o.smokeSteps = path.resolve(CWD, argv[++i]); // 冒煙測試 steps 計畫：步驟檔（JSON）
    else if (a === '--smoke-start') o.smokeStart = path.resolve(CWD, argv[++i]); // 冒煙測試：開始畫面的步驟檔（docs/14）
    else if (a === '--transcript') o.transcript = path.resolve(CWD, argv[++i]); // M5：逐字稿（Markdown）
    else if (a === '--mode') o.mode = argv[++i]; // M5：啟動時的模式 edit｜play｜script｜demo
    else if (a === '--voice') o.voice = argv[++i]; // M5：auto｜off｜say｜sapi（fake、fail 給測試）
    else if (a === '--stt') o.stt = argv[++i]; // 筆記語音輸入：auto（whisper，沒模型就提示）｜off｜fake（測試）
    else if (a === '--voice-name') o.voiceName = argv[++i];
    else if (a === '--voice-rate') o.voiceRate = Number(argv[++i]);
    else if (a === '--make-transcript') o.makeTranscript = path.resolve(CWD, argv[++i]); // M5：只產生逐字稿就結束
    else if (a === '--transcript-ai') o.transcriptAi = true;
    else if (a === '--transcript-budget') o.transcriptBudget = Number(argv[++i]);
    else if (a === '--bot') o.bot = argv[++i]; // M6：助手設定 bots/<id>.yaml（接法用它的 agent）
    else if (a === '--init-dir') o.initDir = argv[++i]; // M6：deck_dir｜deck_file｜parent，覆寫助手設定
    else if (a === '--new-meeting') o.newMeeting = true; // E18：不接回這份簡報上一場，開新的一份工作副本
    else if (a === '--meeting') o.meeting = argv[++i]; // E18：接回指定的那一份工作副本（會議目錄名稱，開始畫面選的）；AI 設定跟著那一份
    else if (a === '--debug-console') o.debug = true; // Debug 模式（不能叫 --debug：Electron 會當成已廢除的 node --debug 而拒絕啟動）：Debug 主控台視窗＋log 檔（npm run app:debug）
    else if (a === '--debug-log') o.debugLog = path.resolve(CWD, argv[++i]); // Debug 模式的 log 檔（預設 <home>/MeetingWithAI/logs/debug-<時間>.ndjson）
    else if (a === '--fresh') o.fresh = true; // M6：不續接上次的對話，開新的
    else if (!a.startsWith('-') && !a.endsWith('main.mjs') && !o.deck) o.deck = a;
  }
  return o;
}
const args = parseArgs(process.argv.slice(1));
if (process.env.MWAI_DEBUG === '1') args.debug = true;

// ───────────── Debug 模式（--debug-console、MWAI_DEBUG=1）─────────────
// 收 main 行程的 console、每個視窗的 console 與載入錯誤、引擎事件、被拒絕的 intent、側欄操作、未處理的例外；
// 顯示在「Debug 主控台」視窗（會議選單 ⌘⌥D），同時寫進 ndjson 檔。不改變 app 的行為（例外只觀察，不攔截）。
const dbg = args.debug ? createDebugLog({ file: args.debugLog ?? path.join(args.home, 'MeetingWithAI', 'logs', `debug-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`) }) : null;
const dbgTargets = { deck: null, panel: null }; // DevTools 按鈕要開的畫面；主視窗建好後填
let debugWin = null;
if (dbg) {
  hookConsole(dbg);
  console.log(`MeetingWithAI debug：log 檔 ${dbg.file}`);
  dbg.add('main', 'info', '啟動參數', { argv: process.argv.slice(1), cwd: CWD, platform: process.platform, versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome } });
  process.on('uncaughtExceptionMonitor', (err, origin) => dbg.add('process', 'error', `${origin}：${err?.message ?? err}`, { error: err }));
  const wcLabel = (wc) => {
    const url = (() => { try { return wc.getURL(); } catch { return ''; } })();
    if (url.startsWith(`${SCHEME}:`)) return 'renderer:deck';
    const base = path.basename(url.split(/[?#]/)[0] || '', '.html');
    return base ? `renderer:${base}` : `renderer:wc-${wc.id}`;
  };
  app.on('web-contents-created', (_e, wc) => {
    // Electron 35 起資料都在 event 上；只收一個參數，用位置參數會印出棄用警告
    wc.on('console-message', (ev) => dbg.add(wcLabel(wc), consoleLevel(ev.level), ev.message, { source: ev.sourceId, line: ev.lineNumber }));
    wc.on('did-fail-load', (_ev, code, desc, url, isMain) => dbg.add(wcLabel(wc), 'error', `載入失敗 ${code} ${desc}`, { url, isMainFrame: isMain }));
    wc.on('preload-error', (_ev, preloadPath, error) => dbg.add(wcLabel(wc), 'error', `preload 錯誤：${error?.message}`, { preloadPath, error }));
    wc.on('render-process-gone', (_ev, details) => dbg.add(wcLabel(wc), 'error', `畫面行程結束：${details?.reason}`, details));
    wc.on('unresponsive', () => dbg.add(wcLabel(wc), 'warn', '畫面沒有回應'));
  });
}
function openDebugConsole() {
  if (!dbg) return;
  if (debugWin && !debugWin.isDestroyed()) { debugWin.show(); debugWin.focus(); return; }
  debugWin = new BrowserWindow({ width: 1000, height: 640, show: !args.hidden, title: 'Debug 主控台｜MeetingWithAI', backgroundColor: '#111111',
    webPreferences: { preload: path.join(HERE, 'src', 'debug-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  debugWin.loadFile(path.join(HERE, 'src', 'debug-console.html'));
}
if (dbg) {
  dbg.subscribe((e) => { if (debugWin && !debugWin.isDestroyed()) debugWin.webContents.send('debug:entry', e); });
  ipcMain.handle('debug:init', () => ({ file: dbg.file, entries: dbg.entries() }));
  ipcMain.handle('debug:devtools', (_e, target) => {
    const wc = target === 'self' ? debugWin?.webContents : dbgTargets[target];
    if (!wc || wc.isDestroyed()) return { opened: false, reason: '這個畫面還沒開（主視窗開好之後才有投影片與側欄）' };
    wc.openDevTools({ mode: 'detach' });
    return { opened: true };
  });
  ipcMain.handle('debug:reveal', () => { shell.showItemInFolder(dbg.file); return true; });
}

function fail(msg) {
  console.error(`MeetingWithAI：${msg}`);
  if (args.smoke) fs.writeFileSync(args.smoke, JSON.stringify({ ok: false, error: msg }));
  app.exit(1);
}

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// ───────────── 引擎 ─────────────

function rfc3339Now() {
  const off = -new Date().getTimezoneOffset();
  const d = new Date(Date.now() + off * 60000).toISOString().replace('Z', '');
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

async function fetchOnce(url) {
  // 網址來源：在 main 抓一次，交給引擎存成快照（之後播放只用快照）
  const res = await net.fetch(url);
  const body = Buffer.from(await res.arrayBuffer());
  const requests = [];
  return {
    requests,
    fetch(u) {
      requests.push({ url: u });
      return u === url ? { ok: res.ok, status: res.status, body } : { ok: false, error: 'offline' };
    },
  };
}

async function startMeeting() {
  if (!args.deck) throw new Error('請指定簡報：npm run app -- <簡報.html>');
  const isUrl = /^https?:\/\//.test(args.deck);
  // PDF 來源（docs/15）：先轉成 imports/ 底下的 HTML 簡報（每頁圖片＋文字層）與對照檔 sot-map.json，之後照 HTML 簡報走
  let sot = null;
  let deckArg = args.deck;
  const root = path.join(args.home, 'MeetingWithAI');
  // 一份簡報一個資料夾（docs/18 P1、R1）：用原檔（HTML 或 PDF）找工作目錄；會議目錄與 PDF 轉檔都放在裡面
  let srcPath = isUrl ? null : path.resolve(CWD, args.deck);
  // 原檔不見（docs/18 第 2 階段）：用記下的原檔路徑找回工作目錄 → 在原處附近找同內容的檔（搬家）→ 找不到就改用 sot/ 的備份
  let recovered = null;
  if (srcPath && !fs.existsSync(srcPath)) {
    const dir = findLostWorkspace(root, srcPath);
    const r = dir ? recoverSource(dir, srcPath) : null;
    if (!r) throw new Error(`找不到簡報：${srcPath}${dir ? '（這份簡報的工作目錄裡也沒有備份）' : ''}`);
    recovered = { ...r, original: srcPath, dir };
    srcPath = r.path;
    deckArg = r.path;
  }
  const loc = srcPath ? (recovered ? { dir: recovered.dir } : locateWorkspace(root, srcPath)) : null;
  const wsMeta = loc ? (() => { try { return JSON.parse(fs.readFileSync(path.join(loc.dir, 'workspace.json'), 'utf8')); } catch { return null; } })() : null;
  // 綁定狀態：用備份＝原檔找不到，改用工作目錄的 sot/；其他都是綁原檔
  const binding = recovered?.how === 'backup' ? { state: 'backup', original: recovered.original } : null;
  if (!isUrl && /\.pdf$/i.test(deckArg)) {
    const pdfPath = srcPath;
    // 轉換用的離屏視窗關掉時，主視窗還沒開：不要因為「沒有視窗」就結束 app（跟開始畫面同一套，主視窗開好後移除）
    if (!startHold) { startHold = () => {}; app.on('window-all-closed', startHold); }
    const keep = wsMeta?.sot?.import_dir ? inWs(loc.dir, wsMeta.sot.import_dir) : null;
    const r = await importPdf({ pdfPath, root: loc.dir, dir: keep && fs.existsSync(keep) ? keep : null, electron: { BrowserWindow, ipcMain } });
    sot = { path: pdfPath, kind: 'pdf', dir: r.dir, sha256: r.map.source.sha256, reused: r.reused, change: r.reused ? null : r.map.last_change, pages: r.map.pages.length };
    deckArg = r.deckPath;
  }
  const deckPath = isUrl ? null : path.resolve(CWD, deckArg);
  if (deckPath && !fs.existsSync(deckPath)) throw new Error(`找不到簡報：${deckPath}`);
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  const ports = {
    fs: createNodeFs({ writeRoots: [configDir] }),
    clock: createClock({ mode: 'real', start: rfc3339Now() }),
    ids: createIds(crypto.randomInt(1, 2 ** 31)),
    adapters: createAdapterFactory({
      cassettePath: args.cassette ?? null,
      loadSdk: loadSdkWithClaude,
      // M6：mcp-bridge 用 Electron 的執行檔跑成 Node（ELECTRON_RUN_AS_NODE），不依賴系統另外裝的 node
      acp: { sessionOptions: (def, spec) => { if (!acpCtx.options) throw new Error('助手還沒準備好'); return acpCtx.options(def, spec); }, tools: { nodeEnv: { ELECTRON_RUN_AS_NODE: '1' } }, spawnAgent: spawnBuiltinAware },
    }),
    net: isUrl ? await fetchOnce(args.deck) : null,
    extensions: createExtensionHost(),
  };
  const engine = new Engine({
    ports,
    paths: { specsDir: DEFAULT_SPECS_DIR, configDir, homeDir: args.home, ...(loc && { meetingsRoot: path.join(loc.dir, 'meetings') }) },
    shell: 'electron',
    platform: ['darwin', 'win32', 'linux'].includes(process.platform) ? process.platform : 'linux',
    schemas: loadSchemas(path.join(DEFAULT_SPECS_DIR, 'schemas')),
  });
  if (dbg) {
    // Debug 模式：建好就接，deck.loaded 等開場事件也收得到
    engine.on((f) => dbg.add('fact', 'info', f.type, f));
    const dispatch0 = engine.dispatch.bind(engine);
    engine.dispatch = (it, ...rest) => {
      const r = dispatch0(it, ...rest);
      if (r?.rejected) dbg.add('intent', 'warn', `${it?.type} 被拒絕：${r.rejected.code ?? ''} ${r.rejected.message ?? ''}`.trim(), { intent: it, rejected: r.rejected });
      return r;
    };
  }
  const participants = [{ id: 'host', display: '主持人' }, ...args.people.map((d, i) => ({ id: `p${i + 1}`, display: d }))];
  const actor = { kind: 'human', id: 'host', display: '主持人', via: 'ui' };
  const must = (type, data) => {
    const r = engine.dispatch({ type, data, actor });
    if (r.rejected) throw new Error(`${type} 被拒絕：${r.rejected.message}`);
    return r;
  };
  const title = args.title || (isUrl ? new URL(args.deck).hostname : path.basename(sot?.path ?? deckPath, path.extname(sot?.path ?? deckPath)));
  const source = isUrl ? { kind: 'url', url: args.deck } : { kind: 'file', path: deckPath };
  // M6：助手（--bot，或 --agent 指定 acp 接法時用預設的 presenter）
  // 指定接回某一份工作副本（開始畫面選的或 --meeting）：AI 設定跟著那一份，才接得回去（會議建立時就固定）
  const chosen = args.meeting && srcPath ? workCopiesFor(root, srcPath, loc.dir).find((c) => c.id === args.meeting) ?? null : null;
  if (args.meeting && !chosen) throw new Error(`這份簡報沒有叫 ${args.meeting} 的工作副本`);
  if (chosen) {
    const def = agentsOf(chosen.dir)?.[0]?.definition ?? null;
    args.agent = def ?? undefined;
    args.bot = def && engine.config.agents?.[def]?.adapter === 'acp' ? (Object.values(engine.config.bots ?? {}).find((b) => b.agent === def)?.id ?? undefined) : undefined;
  }
  let bot = null;
  if (args.bot || engine.config.agents?.[args.agent]?.adapter === 'acp') {
    const id = args.bot ?? 'presenter';
    bot = engine.config.bots?.[id];
    if (!bot) throw new Error(`找不到助手設定 bots/${id}.yaml`);
    if (args.bot || !args.agent) args.agent = bot.agent;
    if (engine.config.agents?.[args.agent]?.adapter !== 'acp') throw new Error(`助手 ${id} 的接法 ${args.agent} 不是 acp`);
    if (!deckPath) throw new Error('助手需要本機的簡報檔（網址來源還不支援工作目錄）');
    if (args.initDir && !['deck_dir', 'deck_file', 'parent'].includes(args.initDir)) throw new Error(`--init-dir 只能是 deck_dir、deck_file、parent`);
  }
  // 助手（acp）只接回答者與修改者：會議記錄（scribe）翻頁就觸發，每翻一頁都會啟動 agent、花一輪的錢（2026-12-10 真實執行發現）
  const agents = args.agent ? [{ id: 'ai', definition: args.agent, roles: bot ? ['responder', 'editor'] : ['responder', 'editor', 'scribe'] }] : [];
  // E18：同一份來源檔重開，預設接回這份簡報最近一場（工作副本、筆記、標記、修改都在）。
  // 接不回來時開新的一場並說原因：AI 設定跟那一場不同（會議建立時就固定）、另一個視窗正開著它、指定 --new-meeting。
  const notices = [];
  if (sot?.change) notices.push(`來源 PDF 更新了：${diffSummary(sot.change)}`);
  if (recovered?.how === 'backup') notices.push(`原檔找不到（${recovered.original}），改用工作目錄裡的備份；可以照常記筆記、問 AI、播放`);
  else if (recovered?.how === 'moved') notices.push(`原檔搬到 ${recovered.path}，已經綁回去`);
  else if (wsMeta?.binding?.state === 'backup') notices.push('原檔找回來了，改回綁原檔');
  else if (loc?.found === 'hash') notices.push(`原檔搬到 ${srcPath}，已經接回原本的工作目錄`);
  let resumed = null;
  const copies = srcPath ? workCopiesFor(root, srcPath, loc.dir) : [];
  if (copies.length && args.newMeeting) notices.push('這次指定開新的一份工作副本');
  else if (copies.length) {
    const last = chosen ?? copies[0];
    const same = JSON.stringify(agentsOf(last.dir)) === JSON.stringify(agents.map((a) => ({ id: a.id, definition: a.definition })));
    if (!same) notices.push(`上一份工作副本（${last.label}）是用不同的 AI 設定建立的，接不回來，這次開新的一份`);
    else {
      try { engine.openMeeting(last.dir); resumed = last; } catch (e) {
        notices.push(e instanceof LockHeld ? `上一份工作副本（${last.label}）正在另一個視窗開著，這次開新的一份` : `上一份工作副本（${last.label}）打不開（${e.message}），這次開新的一份`);
      }
    }
  }
  if (resumed) {
    const order = ['setup', 'prepare', 'ready', 'live'];
    for (const to of order.slice(order.indexOf(engine.state.meeting.phase) + 1)) must('meeting.phase.advance', { to });
    // 接回的會議：引擎記的來源檔位置一定要是這次開的檔（docs/18 R2）。會議目錄搬進工作目錄（migrated）或原檔搬家（moved）時補一筆
    const realOf = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
    const cur = engine.sourcePath();
    if (cur && realOf(cur) !== realOf(deckPath)) {
      const reason = binding ? 'backup' : wasMigrated(loc.dir, resumed.dir) ? 'migrated' : 'moved';
      must('deck.source.relocate', { path: deckPath, reason });
    }
    engine.rescanFiles(); // 上次關掉之後來源檔變了：記成 deck.source.changed，常駐提醒接手（E17）
  } else {
    must('meeting.create', { title, deck: { source }, participants, operator: 'host', agents });
    must('deck.load', { source });
    for (const to of ['prepare', 'ready', 'live']) must('meeting.phase.advance', { to });
  }
  // 多份工作副本綁同一份來源檔：提醒（開始畫面的清單也標出份數）
  const total = copies.length + (resumed ? 0 : 1);
  if (total > 1) notices.push(`這份來源檔有 ${total} 份工作副本（每份各有自己的筆記與修改）；${resumed ? `接回${resumed === copies[0] ? '最近一份' : '你選的那一份'}（${resumed.label}）` : '這次是新的一份'}`);
  else if (resumed) notices.push(`接回上次的工作副本（${resumed.label}）`);
  // 內建的 AI（mock、claude-managed）由 app 接上；外接的（claude-external）等外部 session 帶 token 經 socket 接入
  let aiNotice = null;
  if (args.agent && engine.config.agents?.[args.agent]?.adapter !== 'mcp-bridge') {
    // 接回的會議：記錄檔裡 AI 還是「已接上」，但上一個程序的連線已經不在了，先記成斷開再接（E18）
    if (resumed && engine.state.agents.ai && engine.state.agents.ai.status !== 'detached') engine.dispatch({ type: 'agent.detach', data: { agent: 'ai' }, actor });
    const r = engine.dispatch({ type: 'agent.attach', data: { agent: 'ai' }, actor });
    if (r.rejected) aiNotice = `AI 沒有接上：${r.rejected.message}`;
  }
  return { engine, actor, title, sourceDir: deckPath ? path.dirname(deckPath) : null, deckPath, wsDir: loc?.dir ?? null, binding, aiNotice, bot, sot, resumed: Boolean(resumed), bindNotice: notices.join('。') || null };
}

// ───────────── 視窗 ─────────────

const LAUNCHED_AT = new Date().toISOString(); // 這次啟動的時間：之前的問答算「上次的問答」
// ───────────── Mac app 更新（src/updater.mjs；2026-12-12 Paul：開著 app 也要能更新，本地發佈與 GitHub 新版都要）─────────────
const upd = { dir: null, bundle: null, running: null, ready: null, applying: false, announced: null, checkedAt: 0, snoozed: null, prompting: false, quiet: () => false };
const UPDATE_LOG = path.join(os.homedir(), 'MeetingWithAI', 'logs', 'app-install.log');
function setupUpdater() {
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  upd.bundle = updater.bundleOf(process.execPath);
  if (!upd.bundle || (args.smoke && !args.updateDir)) return; // 不是從 .app 跑的、或是冒煙測試：不更新
  upd.dir = args.updateDir ?? updater.updateDir(os.homedir());
  upd.running = updater.readStamp(upd.bundle) ?? { version: app.getVersion() };
  console.log(`[更新] 目前 v${upd.running.version} ${upd.running.commit ?? ''}；更新區 ${upd.dir}`);
  const poll = () => {
    const s = updater.staged(upd.dir);
    upd.ready = s && updater.isNewer(s.info, upd.running) ? s : null;
    const it = Menu.getApplicationMenu()?.getMenuItemById('app.update_apply');
    if (it) it.enabled = Boolean(upd.ready);
    if (upd.ready) announceUpdate(upd.ready.info);
  };
  poll();
  const timer = setInterval(poll, Number(process.env.MWAI_UPDATE_POLL_MS) || 10000);
  if (!process.env.MWAI_NO_UPDATE_CHECK && !args.smoke) {
    setTimeout(() => checkUpdates(false), 15000);
    setInterval(() => checkUpdates(false), 6 * 3600 * 1000);
  }
  // 切回 app：超過 10 分鐘沒查就查一次 GitHub，有新版就問要不要重新啟動（純播放、全螢幕時不問）
  app.on('did-become-active', async () => {
    if (!args.smoke && !process.env.MWAI_NO_UPDATE_CHECK && Date.now() - upd.checkedAt > (Number(process.env.MWAI_UPDATE_RECHECK_MS) || updater.RECHECK_ON_ACTIVATE_MS)) await checkUpdates(false);
    promptUpdate();
  });
  // 沒按「重新啟動並更新」就結束 app：結束時換上（不重新打開）
  app.on('before-quit', () => { clearInterval(timer); if (upd.ready && !upd.applying) applyUpdate(false); });
}
async function promptUpdate() {
  const info = upd.ready?.info;
  if (upd.prompting || !updater.shouldPrompt({ ready: info, quiet: upd.quiet(), snoozed: upd.snoozed })) return;
  upd.prompting = true;
  console.log(`[更新] 切回 app，詢問是否更新到 ${updateLabel(info)}`);
  try {
    const r = await dialog.showMessageBox({ type: 'info', message: 'MeetingWithAI 有新版', detail: `${updateLabel(info)} 準備好了，要現在重新啟動並更新嗎？\n選「稍後」也沒關係：結束 app 時會自動換上，一小時內不再問。`, buttons: ['重新啟動並更新', '稍後'], defaultId: 0, cancelId: 1 });
    if (r.response === 0) applyUpdate(true);
    else { upd.snoozed = { key: updater.promptKey(info), at: Date.now() }; console.log('[更新] 使用者選了稍後'); }
  } finally { upd.prompting = false; }
}
const updateLabel = (i) => (i.source === 'github' ? `v${i.version}（GitHub）` : `v${i.version}（${i.commit ?? ''}${i.dirty ? '，含未提交的改動' : ''}）`);
function announceUpdate(info) {
  const key = JSON.stringify([info.version, info.commit, info.built_at]);
  if (upd.announced === key) return;
  upd.announced = key;
  console.log(`[更新] 新版已就緒：${updateLabel(info)}`);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: 'MeetingWithAI 有新版', body: `${updateLabel(info)} 準備好了。按這裡重新啟動並更新；不按的話，結束 app 時會自動換上。` });
  n.on('click', () => applyUpdate(true));
  n.show();
}
function applyUpdate(relaunch) {
  if (!upd.ready || upd.applying) return;
  try { fs.accessSync(path.dirname(upd.bundle), fs.constants.W_OK); } catch {
    console.error(`[更新] ${path.dirname(upd.bundle)} 寫不進去，沒辦法換上新版`); return;
  }
  upd.applying = true;
  fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true });
  const pid = updater.spawnApply({ dir: upd.dir, dest: upd.bundle, pid: process.pid, relaunch, log: UPDATE_LOG });
  console.log(`[更新] 結束後換上 ${updateLabel(upd.ready.info)}${relaunch ? '，換好重新打開' : ''}（背景程序 ${pid}，紀錄 ${UPDATE_LOG}）`);
  if (relaunch) app.quit();
}
// 查 GitHub Releases latest；manual＝使用者從選單按的，結果都要告訴他
async function checkUpdates(manual) {
  if (!upd.dir) return;
  const tell = (body) => { if (manual && Notification.isSupported()) new Notification({ title: 'MeetingWithAI 更新', body }).show(); };
  let repo = null;
  try { repo = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).repository?.url?.match(/github\.com[/:](.+?)(?:\.git)?$/)?.[1] ?? null; } catch { /* 下面處理 */ }
  if (!repo) { console.error('[更新] package.json 沒有 GitHub repository，沒辦法查新版'); tell('找不到 GitHub 的位置，沒辦法查新版'); return; }
  try {
    upd.checkedAt = Date.now();
    const r = await updater.checkGithub({ repo, current: upd.running.version, dir: upd.dir });
    console.log(`[更新] GitHub ${repo}：${r.status} v${r.version}`);
    if (r.status === 'latest') tell(`已是最新版（v${upd.running.version}）`);
    const s = updater.staged(upd.dir);
    upd.ready = s && updater.isNewer(s.info, upd.running) ? s : null;
    const it = Menu.getApplicationMenu()?.getMenuItemById('app.update_apply');
    if (it) it.enabled = Boolean(upd.ready);
    if (upd.ready) { if (manual) upd.announced = null; announceUpdate(upd.ready.info); }
  } catch (e) {
    console.error(`[更新] 查 GitHub 新版失敗：${e.message}`);
    tell(`查新版失敗：${e.message}`);
  }
}

async function main() {
  await app.whenReady();
  if (['light', 'dark', 'system'].includes(args.theme)) nativeTheme.themeSource = args.theme;
  openDebugConsole(); // Debug 模式才開（開始畫面之前就開，開始畫面的問題也看得到）
  if (process.platform === 'darwin' && !app.isPackaged) { const ic = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../build/icon.png'); if (fs.existsSync(ic)) app.dock?.setIcon(ic); } // 開發時 Dock 也用 app 圖示
  setupUpdater(); // 裝在 /Applications 的 Mac app 才動作：更新區有新版就提示，結束時換上；定期查 GitHub 新版
  // 舊版資料搬進「一份簡報一個資料夾」（docs/18 P1）：複製搬入、原處保留；失敗就照舊用原處，不擋開啟
  try { for (const x of migrateWorkspaces(path.join(args.home, 'MeetingWithAI'))) console.log(`[搬移] ${x.from} → ${x.to}`); } catch (e) { console.error(`[搬移] 沒有完成，照舊使用原本的位置：${e.message}`); }
  let m;
  timings.app_ready = Math.round(performance.now() - T0);
  // docs/14：沒有指定簡報 → 開始畫面（開啟簡報檔、最近的專案、建立示範專案）。從這裡開的簡報就是專案：預設接上簡報助手（presenter）
  if (!args.deck && !args.makeTranscript) {
    const holdOpen = () => {}; // 開始畫面關掉、主視窗還沒開的空檔，不要因為「沒有視窗」就結束 app
    app.on('window-all-closed', holdOpen);
    let picked;
    try { picked = await runStartScreen({ home: args.home, specsDir: DEFAULT_SPECS_DIR, botId: args.bot ?? null, hidden: args.hidden, smoke: args.smoke, smokeStart: args.smokeStart ? JSON.parse(fs.readFileSync(args.smokeStart, 'utf8')) : null }); } catch (e) { fail(`開始畫面：${e.message}`); return; }
    if (!picked) {
      if (args.smoke) fs.writeFileSync(args.smoke, JSON.stringify({ ok: true, start_only: true }));
      app.exit(0);
      return;
    }
    args.deck = picked.deck;
    if (picked.meeting) args.meeting = picked.meeting; // 開始畫面選了某一份工作副本（E18）
    if (!args.agent && !args.bot && picked.bot) args.bot = picked.bot; // 開始畫面選「不啟用」：不接助手（docs/14 E14）
    args.started = picked;
    if (picked.demo?.title && !args.title) args.title = picked.demo.title; // 示範專案用 AI 產生的標題，不用檔名 index
    startHold = holdOpen;
  }
  try { m = await startMeeting(); } catch (e) { fail(e.message); return; }
  timings.meeting_started = Math.round(performance.now() - T0);
  const { engine, title } = m;
  if (dbg) ipcMain.on('ui:action', (_e, msg) => dbg.add('ipc', 'debug', `ui:action ${msg?.action}`, msg?.data === undefined ? undefined : { data: msg.data }));
  const slideInputs = () => engine.slides().map((x) => ({ index: x.index, key: x.key, title: x.title ?? null, lines: engine.slideTextLines(x) }));
  if (args.makeTranscript) {
    // 只產生逐字稿：不開視窗。--transcript-ai 才呼叫模型（花費上限 --transcript-budget，預設 1.5 USD）
    const r = await generateTranscript({ slides: slideInputs(), title, loadSdk: args.transcriptAi ? loadSdkWithClaude : null, budgetUsd: args.transcriptBudget || GEN_DEFAULTS.budgetUsd, onProgress: (p) => console.log(`MeetingWithAI：逐字稿 ${p.done}/${p.total} 批，累計 ${p.cost_usd} USD`) });
    fs.writeFileSync(args.makeTranscript, r.markdown);
    console.log(`MeetingWithAI：逐字稿寫到 ${args.makeTranscript}（${r.source === 'ai' ? 'AI 產生' : '投影片文字草稿'}，${engine.slides().length} 頁，草稿補的頁 ${r.filled.length}，花費 ${r.cost_usd} USD${r.error ? `，問題：${r.error}` : ''}）`);
    try { engine.stop(); } catch { /* 已停止 */ }
    app.exit(r.error && r.source !== 'ai' && args.transcriptAi ? 2 : 0);
    return;
  }
  const workPath = path.join(engine.meetingDir, 'work', 'deck.html');
  const profile = engine.profileFor(engine.state.deck.profile);

  // 投影片頁面讀到的是會議目錄裡的工作副本；相對路徑的圖片與樣式從原始檔所在的目錄讀（只讀，且不得離開那個目錄）
  protocol.handle(SCHEME, (req) => {
    const u = new URL(req.url);
    if (u.pathname === '/__work__.html') return new Response(fs.readFileSync(workPath), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    // 時間軸預覽：某個 seq 當下的工作副本（由記錄檔重放算出，只在記憶體，唯讀）。預覽頁不執行投影片的 script。
    if (u.pathname === '/__preview__.html') {
      const w = engine.workAt(Number(u.searchParams.get('seq')));
      if (!w) return new Response('那個時間點還沒有載入投影片', { status: 404 });
      return new Response(w.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'none'" } });
    }
    // M4：AI 修改提案的預覽（工作副本＋這筆提案的 ops，只在記憶體，唯讀）。不執行投影片的 script。
    if (u.pathname === '/__proposal__.html') {
      const rev = engine.state.revisions[u.searchParams.get('rev')];
      if (!rev) return new Response('找不到這筆提案', { status: 404 });
      const anchors = Object.fromEntries([...Object.values(engine.state.marks).map((x) => [x.id, x.anchor]), ...(rev.anchors || []).map((a) => [a.id, a])]);
      try {
        const html = applyOps(fs.readFileSync(workPath, 'utf8'), rev.ops, { anchors, profile: engine.profileFor(engine.state.deck.profile), baseHtml: engine.snapshotText() });
        return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'none'" } });
      } catch (err) { return new Response(`這筆提案套不上目前的工作副本：${err.message}`, { status: 409 }); }
    }
    const sourceDir = m.sourceDir; // 改綁（docs/18）會換到新位置或 sot/
    if (!sourceDir) return new Response('網址來源只有快照，沒有附屬檔', { status: 404 });
    const file = path.resolve(sourceDir, `.${decodeURIComponent(u.pathname)}`);
    if (!file.startsWith(sourceDir + path.sep)) return new Response('不允許讀取簡報目錄以外的檔案', { status: 403 });
    if (!fs.existsSync(file)) {
      // 原檔目錄裡沒有（原檔所在的目錄不見了、或檔被刪了）：改讀工作目錄 sot/ 的備份（docs/18 S2）
      const b = proj ? path.join(proj.dir, 'sot', path.relative(sourceDir, file)) : null;
      if (b && fs.existsSync(b)) return net.fetch(pathToFileURL(b).toString());
      return new Response('找不到檔案', { status: 404 });
    }
    if (proj) try { backupAsset(proj.dir, sourceDir, file); } catch (e) { console.error(`[備份] ${file}：${e.message}`); }
    return net.fetch(pathToFileURL(file).toString());
  });

  // docs/14：示範專案的導覽，四步做到就打勾（筆記 → 筆記總覽 → 從環狀選單跳頁 → 問助手）
  function tourDone(id) { const x = ui.tour?.steps.find((t) => t.id === id); if (x && !x.done) { x.done = true; if (ui.tour.steps.every((t) => t.done)) ui.message = '示範導覽完成。這份示範簡報就是一個專案：下次從開始畫面的「最近的專案」打開，問答歷史會接回來。'; } }
  // 示範導覽＝demo 的 critical path（2026-12-10 Paul 定的順序）：播放到完 → 播放中記筆記 → 總覽與匯出 → 同頁問 AI 與翻頁引導 → 快速面板改樣式 → AI 用 app 的指令改投影片
  const TOUR = [
    { id: 'play', label: '純播放（⌘⇧2）：從第 1 頁一路播到最後一頁' },
    { id: 'note', label: '播放中在兩頁以上記筆記（點元素再寫，或直接寫在這一頁）' },
    { id: 'overview', label: '打開總覽（⌘⇧O）：每頁縮圖，點縮圖切頁' },
    { id: 'jump', label: '點一張縮圖，從環狀選單「回到簡報頁」跳到那一頁' },
    { id: 'export', label: '匯出（助手 session → 匯出），打開匯出的筆記與問答' },
    { id: 'ask', label: '在這一頁問 AI 一個問題：AI 給建議答案' },
    { id: 'guide', label: '答案在別頁時 AI 會引導翻頁：按「同意翻頁」看結果' },
    { id: 'style', label: '選一個元素，用快速面板改樣式（紅字、放大）' },
    { id: 'edit', label: 'AI 用 app 的指令改投影片：對話模式選「請 AI 修改投影片」，說「把標題改成紅色」，按「套用」立刻看到' },
    { id: 'dictate', label: '延伸：按「語音輸入」講一句話，轉好的文字填進筆記框' },
  ];
  const ui = {
    tour: args.started?.via === 'demo' ? { steps: TOUR.map((x) => ({ ...x, done: false })), demo: args.started.demo } : null,
    collapsed: args.started?.via === 'demo' ? false : engine.config.app?.assistant?.start_collapsed ?? true, drawerOpen: false, pinsHidden: false, fullscreen: false, selectMode: false, speaker: 'host', selection: null, message: '',
    report: null, // 對版預演報告（只在畫面上，不進記錄檔）
    lastReload: null, // 最近一次確認載入的 checkpoint（「還原這次載入」用）
    timelineOpen: false,
    reattach: null, // 正在重新指定的待安置標記 id：下一次點選改發 mark.reattach
    stream: {}, // M4：回應輪 id → 串流到目前的文字（訊號 ai.turn.delta，不進記錄檔）
    socket: null, // M4：--agent-socket 時的 socket 路徑與 bridge 指令
    mode: MODES.includes(args.mode) ? args.mode : 'edit', // M5：edit｜play｜script｜demo
    magnify: 1, // M5：放大鏡倍率（1 是關閉）
    gen: null, // M5：產生逐字稿的進度 { running, done, total, cost_usd, source, error }
    overview: false, // M5：筆記總覽是否打開
  };
  let as = null; // M6：助手（docs/13）；--bot 或 acp 接法時才有
  // M5：語音。auto 時偵測作業系統內建語音；冒煙測試預設不出聲（除非明確指定 --voice）
  const voiceKind = args.voice === 'off' ? null : args.voice && args.voice !== 'auto' ? args.voice : (args.smoke ? null : detectVoice());
  const voice = voiceKind ? createVoice(voiceKind, { name: args.voiceName ?? null, rate: args.voiceRate || null, ...(process.env.MWAI_FAKE_VOICE_MS && { fakeMs: Number(process.env.MWAI_FAKE_VOICE_MS) }) }) : null;
  ui.voice = { kind: voiceKind, on: Boolean(voice), error: null };
  // M5：逐字稿（只讀，不進記錄檔）
  const besideOf = (f) => [f.replace(/\.(html?|pdf|pptx)$/i, '.transcript.md'), path.join(path.dirname(f), 'transcript.md')];
  let transcriptPath = args.transcript ?? (m.deckPath ? [...(m.sot ? besideOf(m.sot.path) : []), ...besideOf(m.deckPath)].find((f) => fs.existsSync(f)) : null);
  let transcript = [];
  let proj = null; // 這份簡報的工作目錄（workspace.json）：不論有沒有 AI 都記，最近的專案與來源檔對應用（E17）
  let transcriptSource = transcriptPath ? 'file' : null;
  if (transcriptPath) {
    try { transcript = parseTranscript(fs.readFileSync(transcriptPath, 'utf8')); } catch (e) { ui.message = `逐字稿讀不到：${e.message}`; }
  }
  // 逐字稿交給 AI 的工具按頁、按段取（deck_slide 的 transcript、deck_search 命中逐字稿），開場知識不再放整份（docs/13 A6）
  engine.speakerScript = (i) => { const t = transcript.find((p) => p.index === i); return t ? { points: t.points, paragraphs: t.paragraphs.map((p) => p.text) } : null; };
  if (m.bindNotice) ui.message = m.bindNotice;
  if (m.aiNotice) ui.message = m.bindNotice ? `${m.bindNotice}。${m.aiNotice}` : m.aiNotice;
  let previewWin = null;
  const pickNth = new Map(); // 定位點 id → 在那一頁的第幾個命中（畫圖釘用，只存在這次執行）

  // M5：筆電螢幕（MacBook Air 13 吋 1440×900、Pro 14 吋 1512×982）用整個可用區域；冒煙測試固定 1440×900 讓量測可重現
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const winSize = args.smoke ? { width: 1440, height: 900 } : { width: Math.min(1728, wa.width), height: Math.min(1117, wa.height) };
  const win = new BrowserWindow({ ...winSize, show: !args.hidden, title: `${title}｜MeetingWithAI`, backgroundColor: '#111111' });
  if (startHold) { app.removeListener('window-all-closed', startHold); startHold = null; } // 主視窗開好了，恢復「沒有視窗就結束」
  const deckView = new WebContentsView({ webPreferences: { preload: path.join(HERE, 'src', 'page-agent.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const panelView = new WebContentsView({ webPreferences: { preload: path.join(HERE, 'src', 'panel-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  // M5：筆記總覽蓋在最上層（最後加入的 view 在最上面），平常不顯示
  const overviewView = new WebContentsView({ webPreferences: { preload: path.join(HERE, 'src', 'overview-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  // 筆記語音輸入（docs/14 E8）：只有側欄可以用麥克風；其他權限與其他畫面（投影片是外部 HTML）一律拒絕
  const stt = createTranscriber(args.stt === 'fake' || args.stt === 'off' ? args.stt : 'whisper', { home: args.home ?? os.homedir() });
  panelView.webContents.session.setPermissionRequestHandler((wc, perm, cb, details) => cb(wc === panelView.webContents && perm === 'media' && (details.mediaTypes ?? []).every((t) => t === 'audio')));
  panelView.webContents.session.setPermissionCheckHandler((wc, perm) => wc === panelView.webContents && perm === 'media');
  // 冒煙測試沒有人能按 macOS 的麥克風授權，側欄改用合成音（WebAudio）當音源；錄音、轉文字、記筆記照真的跑
  ipcMain.handle('stt:status', () => ({ available: stt.available, reason: stt.reason, kind: stt.kind, synthMic: Boolean(args.smoke) }));
  // macOS 的麥克風授權在 Chromium 之下：還沒決定時 getUserMedia 會一直等，所以先由主程序問系統（跳系統對話框）
  ipcMain.handle('stt:mic', async () => {
    if (process.platform !== 'darwin') return { ok: true };
    const before = systemPreferences.getMediaAccessStatus('microphone');
    if (before === 'granted') return { ok: true };
    if (before === 'denied' || before === 'restricted') return { ok: false, reason: '系統不讓 MeetingWithAI 用麥克風：系統設定 → 隱私權與安全性 → 麥克風，打開後再試' };
    const ok = await systemPreferences.askForMediaAccess('microphone');
    return ok ? { ok: true } : { ok: false, reason: '沒有允許麥克風' };
  });
  ipcMain.handle('stt:transcribe', async (e, bytes) => {
    if (e.sender !== panelView.webContents) throw new Error('只有側欄可以送語音');
    const t0 = Date.now();
    const text = await stt.transcribe(bytes);
    if (text) { tourDone('dictate'); pushState(); }
    console.log(`MeetingWithAI：語音輸入 ${bytes?.byteLength ?? bytes?.length ?? 0} bytes → ${text.length} 字（${Date.now() - t0} ms，${stt.kind}）`);
    return text;
  });
  // 純播放的浮動工具列（docs/14 E10）：獨立的 view 疊在投影片上，不受放大鏡的 transform 影響，簡報的程式也碰不到
  const playbarView = new WebContentsView({ webPreferences: { preload: path.join(HERE, 'src', 'playbar-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  playbarView.setBackgroundColor('#00000000');
  win.contentView.addChildView(deckView);
  win.contentView.addChildView(panelView);
  win.contentView.addChildView(playbarView);
  win.contentView.addChildView(overviewView);
  overviewView.setVisible(false);
  overviewView.webContents.on('will-navigate', (e) => e.preventDefault());
  deckView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  deckView.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(WORK_URL)) e.preventDefault(); });
  panelView.webContents.on('will-navigate', (e) => e.preventDefault());

  const rect = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) });
  function relayout() {
    const [w, h] = win.getContentSize();
    // M5：純播放時側欄與抽屜都收掉；逐字稿模式側欄放寬到 460 點（長段文字要讀得到）
    const l = layoutPanels({ viewport: { w, h }, assistant: { collapsed: ui.collapsed, width: ui.mode === 'chat' ? 500 : ui.mode === 'script' || ui.mode === 'demo' ? 460 : undefined }, drawerOpen: ui.drawerOpen, fullscreen: ui.fullscreen, play: ui.mode === 'play' });
    const before = deckView.getBounds();
    deckView.setBounds(rect(l.deck));
    // M5：投影片區域變了就請 page-agent 補發 resize：隱藏或被遮住的視窗不跑畫面更新，瀏覽器不會送 resize，
    // 簡報自己的 fit() 就停在舊的縮放（實測：側欄放寬後投影片仍是 1404 點寬的縮放，超出畫面）
    if (before.width !== Math.round(l.deck.w) || before.height !== Math.round(l.deck.h)) deckView.webContents.send('agent:viewport');
    const pw = l.drawer.w + l.assistant.w;
    panelView.setVisible(pw > 0);
    panelView.setBounds(rect({ x: l.drawer.w ? l.drawer.x : l.assistant.x, y: 0, w: pw, h }));
    const showBar = ui.mode === 'play' && !ui.overview;
    playbarView.setVisible(showBar);
    ui.playbarShown = showBar;
    if (showBar) { const bw = Math.min(520, Math.round(l.deck.w) - 24); playbarView.setBounds({ x: Math.round(l.deck.x + l.deck.w - bw - 12), y: Math.round(h - 56 - 12), width: bw, height: 56 }); }
    overviewView.setVisible(Boolean(ui.overview));
    overviewView.setBounds({ x: 0, y: 0, width: ui.overview ? w : 0, height: ui.overview ? h : 0 });
    return l;
  }
  win.on('resize', relayout);
  win.on('enter-full-screen', () => { ui.fullscreen = true; ui.collapsed = true; relayout(); pushState(); });
  win.on('leave-full-screen', () => { ui.fullscreen = false; relayout(); pushState(); });
  upd.quiet = () => ui.fullscreen || ui.mode === 'play'; // 台上（純播放、全螢幕）切回 app 不跳更新的詢問

  // 工作副本變了（套用、還原、對版）：重新載入投影片頁面，翻回目前這一頁
  // M3C：deckLoads 記下「要求重新載入」與「載入完成」的代數；兩者相等才表示頁面上已經是最新的工作副本（冒煙測試用 deckSettled 等它）
  let reloadTimer = null;
  const deckLoads = { wanted: 0, done: 0 };
  engine.on((f) => {
    if (!WORK_COPY_FACTS.has(f.type) || f.type === 'deck.loaded') return;
    const gen = ++deckLoads.wanted;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      // 被下一次 loadURL 取代時會 reject（ERR_ABORTED）；那一次的完成由較新的代數負責
      deckView.webContents.loadURL(WORK_URL).then(() => { deckLoads.done = Math.max(deckLoads.done, gen); }, () => {});
    }, 30);
  });
  // M3C：筆記寫完保留選取；翻到別頁時，選取的標記不在這一頁就清掉（之後的筆記記在目前這一頁）
  engine.on((f) => {
    if (f.type !== 'deck.navigated' || !ui.selection) return;
    const mk = engine.state.marks[ui.selection.id];
    if (!mk || slideIndexOfMark(mk) !== engine.state.deck.current.index) ui.selection = null;
  });
  // ───────────── SOT 的綁定（docs/18）─────────────
  // original＝原檔；backup＝原檔找不到，用工作目錄 sot/ 的備份。m.deckPath、m.sourceDir、m.sot.path 跟著改綁更新，監看與資源讀取都跟著走
  function sotBinding() {
    return m.binding ? { state: 'backup', original: m.binding.original } : { state: 'original', original: m.sot?.path ?? m.deckPath ?? null };
  }
  const watched = new Set();
  function watchSource() {
    for (const p of watched) fs.unwatchFile(p);
    watched.clear();
    // 來源檔監看：被重新產生時只通知（deck.source.changed），不自動載入（docs/06）
    if (m.deckPath) {
      fs.watchFile(m.deckPath, { interval: 300 }, () => {
        if (!m.sot && !fs.existsSync(m.deckPath)) { try { rebindLost(); } catch (e) { ui.message = `原檔不見了，改綁失敗：${e.message}`; } pushState(); return; }
        try { if (engine.running && engine.rescanFiles().some((f) => f.type === 'deck.source.changed')) pushState(); } catch (e) { ui.message = `檢查來源檔失敗：${e.message}`; pushState(); }
      });
      watched.add(m.deckPath);
    }
    // PDF 來源被改了：重新轉換（逐頁比對寫進 sot-map.json），轉出的 deck.html 一變，上面的監看就接手（常駐提醒、對版）
    if (m.sot) {
      fs.watchFile(m.sot.path, { interval: 500 }, () => {
        if (!fs.existsSync(m.sot.path)) { try { rebindLost(); } catch (e) { ui.message = `原檔不見了，改綁失敗：${e.message}`; } pushState(); return; } // 轉好的頁面照用
        reimportPdf();
      });
      watched.add(m.sot.path);
    }
  }
  function reimportPdf() {
    return importPdf({ pdfPath: m.sot.path, root: m.wsDir, dir: m.sot.dir, electron: { BrowserWindow, ipcMain } })
      .then((r) => { m.sot.sha256 = r.map.source.sha256; if (!r.reused) { ui.message = `來源 PDF 更新了：${r.map.last_change ? diffSummary(r.map.last_change) : `${r.map.pages.length} 頁`}`; m.sot.change = r.map.last_change; pushState(); } })
      .catch((e) => { ui.message = e.message; pushState(); });
  }
  watchSource();
  app.on('before-quit', () => { for (const p of watched) fs.unwatchFile(p); });

  // 改綁到 target（原檔搬家、用備份、重新指定、另存）。HTML：引擎記一筆 deck.source.relocated；PDF：引擎的來源是轉出的 HTML，換的是原檔，再重新轉換
  function bindTo(target, { reason, binding }) {
    if (!m.sot) {
      const res = engine.dispatch({ type: 'deck.source.relocate', data: { path: target, reason }, actor: m.actor });
      if (res.rejected) throw new Error(res.rejected.message);
      m.deckPath = target;
      m.sourceDir = path.dirname(target);
    } else m.sot.path = target;
    m.binding = binding;
    openWorkspace({ root: path.join(args.home, 'MeetingWithAI'), dir: proj.dir, binding: m.binding, deckPath: m.deckPath, sourcePath: target, sot: m.sot ? { path: target, kind: m.sot.kind, import_dir: m.sot.dir, sha256: m.sot.sha256 } : null });
    if (!binding) backupMain(proj.dir, target);
    watchSource();
    if (m.sot) m.reimporting = reimportPdf(); // 冒煙測試等它做完（sotKit.settled）
    else if (engine.running) engine.rescanFiles(); // 新位置的內容跟上次看到的不同：記 deck.source.changed，常駐提醒與對版接手
  }
  // 執行中原檔不見（docs/18「原檔不見時」）：先找搬家，找不到改綁備份；都不擋操作
  function rebindLost() {
    if (m.binding || !proj) return;
    const original = m.sot?.path ?? m.deckPath;
    const r = recoverSource(proj.dir, original);
    if (!r) { ui.message = '原檔不見了，工作目錄裡也沒有備份'; return; }
    bindTo(r.path, { reason: r.how, binding: r.how === 'backup' ? { state: 'backup', original } : null });
    ui.message = r.how === 'backup' ? `原檔不見了（${original}），改用工作目錄裡的備份；可以照常記筆記、問 AI、播放` : `原檔搬到 ${r.path}，已經綁回去`;
  }
  // 重新指定 SOT（docs/18 第 3 階段）：能自動判斷的不問（情況 1、2）；要問時只問一題（情況 3、4），答案在 chooseRepoint
  function repointSot(file) {
    if (!proj) throw new Error('網址來源沒有工作目錄，不能重新指定 SOT');
    const n = fs.realpathSync(file);
    const isPdf = /\.pdf$/i.test(n);
    if (isPdf !== Boolean(m.sot)) throw new Error(m.sot ? '這份是 PDF 簡報：重新指定也要選 PDF' : '這份是 HTML 簡報：重新指定也要選 HTML');
    const cur = m.sot?.path ?? m.deckPath;
    if (!m.binding && fs.existsSync(cur) && fs.realpathSync(cur) === n) { ui.message = '這就是目前綁的原檔'; return { case: 0 }; }
    const newSha = crypto.createHash('sha256').update(fs.readFileSync(n)).digest('hex');
    const texts = m.sot ? {} : { oldTexts: pageTexts(engine.snapshotText(), profile), newTexts: pageTexts(fs.readFileSync(n, 'utf8'), profile) };
    const c = classifyRepoint({ newSha, backupSha: readSotManifest(proj.dir)?.sha256 ?? null, workEdits: driftState()?.work ?? 0, ...texts });
    ui.repoint = null;
    if (c.case === 1 || c.case === 2) {
      bindTo(n, { reason: 'repointed', binding: null });
      ui.message = c.case === 1 ? `新指定的檔跟備份相同（只是搬家），已經綁到 ${n}` : `已經綁到 ${n}；新檔內容不同，先看預演報告再重新載入並對版`;
    } else ui.repoint = { path: n, case: c.case, ...repointQuestion(c.case, c) };
    return c;
  }
  function chooseRepoint(id) {
    const q = ui.repoint;
    if (!q || !q.options.some((o) => o.id === id)) return;
    ui.repoint = null;
    if (id === 'new') {
      bindTo(q.path, { reason: 'repointed', binding: null });
      ui.message = `已經綁到 ${q.path}；先看預演報告再重新載入，套不上的修改列在待安置`;
    } else if (id === 'backup') {
      const ws = JSON.parse(fs.readFileSync(proj.file, 'utf8'));
      ws.candidates = [...(ws.candidates ?? []).filter((x) => x.path !== q.path), { path: q.path, at: new Date().toISOString() }];
      fs.writeFileSync(proj.file, `${JSON.stringify(ws, null, 2)}\n`);
      ui.message = `維持目前的狀態；${q.path} 記在候選，之後可以再選`;
    } else if (id === 'both') { // 新檔另開成一個專案：重新啟動 app 開新檔，AI 設定不變（同「回到開始畫面」的重啟方式）
      const argv = process.argv.slice(1);
      const i = argv.indexOf('--deck');
      if (i >= 0) argv[i + 1] = q.path; else argv.push('--deck', q.path);
      ui.homeArgs = argv;
      ui.message = `新檔另開成一個專案：${q.path}`;
      if (!args.smoke) { app.relaunch({ args: argv }); app.quit(); }
    }
  }
  // 把備份另存成原檔：主檔存到使用者選的位置，記下的附屬檔照相對路徑放在旁邊（已經存在的不覆蓋），再綁到那份
  function saveBackupAs(target) {
    const man = proj && readSotManifest(proj.dir);
    if (!man) throw new Error('工作目錄裡沒有備份');
    const from = path.join(proj.dir, 'sot');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, man.main), target);
    const kept = [];
    for (const rel of man.files) {
      const to = path.join(path.dirname(target), rel);
      if (fs.existsSync(to)) { kept.push(rel); continue; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(from, rel), to);
    }
    bindTo(target, { reason: 'repointed', binding: null });
    ui.message = `備份另存到 ${target}，已經綁到這份${kept.length ? `（${kept.length} 個附屬檔原本就在，沒有覆蓋）` : ''}`;
  }

  const dispatch = (type, data) => {
    const actor = { ...m.actor };
    if (ui.speaker !== 'host' && ['mark.create', 'note.create', 'ai.ask'].includes(type)) actor.on_behalf_of = ui.speaker;
    const r = engine.dispatch({ type, data, actor });
    ui.message = r.rejected ? `沒有完成：${r.rejected.message}` : '';
    return r;
  };

  function slideIndexOfMark(mk) {
    const sc = mk.anchor.scope;
    if (sc.kind === 'slide') return sc.slide.index;
    const want = sc.section_path.join('\n');
    return engine.slides().find((s) => (s.section_path || []).join('\n') === want)?.index ?? null;
  }

  let pushSeq = 0;
  // 來源檔（SOT）與工作副本的偏離（docs/14 E17）。機械判斷：來源檔 hash 跟工作副本的基準不同＝來源檔先變了；
  // 有 applied 或 conflicted 的修訂＝工作副本也改了。來源檔變了就一直提醒，直到「重新載入並對版」確認、基準換成新版為止。
  function driftState() {
    const d = engine.state.deck;
    if (!d || !m.deckPath) return null;
    const sot = d.seen_sha256 !== d.sha256;
    const work = Object.values(engine.state.revisions).filter((r) => r.state === 'applied' || r.state === 'conflicted').length;
    return { state: sot ? (work ? 'both' : 'sot') : work ? 'work' : 'sync', sot, work, aiEnabled: Boolean(args.agent) };
  }
  let mappingKey = null;
  function saveMapping() {
    const dr = driftState();
    if (!proj || !dr) return;
    const key = `${engine.state.deck.seen_sha256}|${dr.state}|${dr.work}`;
    if (key === mappingKey) return;
    mappingKey = key;
    const patch = { source_sha256: engine.state.deck.seen_sha256, work_revisions: dr.work, drift: dr.state };
    if (!dr.sot) { try { patch.source_mtime_ms = fs.statSync(m.deckPath).mtimeMs; } catch { /* 來源檔不見了：保留上次的時間 */ } }
    try { recordMapping(proj.file, patch); } catch (e) { ui.message = `記錄來源檔對應失敗：${e.message}`; }
  }
  function pushState() {
    saveMapping();
    if (!playbarView.webContents.isDestroyed()) playbarView.webContents.send('ui:playbar', { drift: driftState(), aiEnabled: Boolean(args.agent), magnify: ui.magnify ?? 1, avatarVisible: Boolean(avatarWin && !avatarWin.isDestroyed() && avatarWin.isVisible()), seq: pushSeq });
    if (ui.mode === 'play' && engine.state.deck && engine.state.deck.current.index === engine.state.deck.slide_count) tourDone('play'); // 純播放播到最後一頁
    const seq = ++pushSeq;
    const st = engine.state;
    const parts = st.meeting.participants;
    const display = (id) => parts.find((p) => p.id === id)?.display ?? id;
    const cur = st.deck.current.index;
    const slide = engine.slides().find((s) => s.index === cur);
    const notes = Object.values(st.notes).filter(isUserNote).map((n) => ({
      id: n.id, kind: n.kind, body: n.body, version: n.version, status: n.status, slide: n.slide?.index ?? null,
      versions: n.versions.map((v) => ({ version: v.version, body: v.body })),
      author_display: n.author.display, on_behalf_of_display: n.author.on_behalf_of ? display(n.author.on_behalf_of) : null,
      anchor_text: n.anchor ? st.marks[n.anchor]?.anchor.target.text.exact ?? null : null,
    }));
    panelView.webContents.send('ui:state', {
      title, meetingDir: engine.meetingDir, page: { current: cur, count: st.deck.slide_count, title: slide?.title ?? null },
      participants: parts.map((p) => ({ id: p.id, display: p.display })), speaker: ui.speaker,
      selection: ui.selection, collapsed: ui.collapsed, drawerOpen: ui.drawerOpen, pinsHidden: ui.pinsHidden,
      fullscreen: ui.fullscreen, selectMode: ui.selectMode, message: ui.message, notes, seq, tour: ui.tour,
      pageTitles: engine.slides().map((x) => x.title ?? null), // 筆記分頁「全部」的分組標題
      aiEnabled: Boolean(args.agent), aiSimulated: Boolean(engine.config.agents?.[args.agent]?.simulated),
    });
    const revs = Object.values(st.revisions);
    const report = ui.report && {
      counts: ui.report.counts,
      marks: ui.report.marks.map((x) => ({ id: x.id, status: x.status, text: x.text, new_text: x.new_text ?? null, score: x.score })),
      revisions: ui.report.revisions.map((x) => ({ id: x.id, decision: x.decision, summary: x.summary, conflicts: x.conflicts ?? null, reason: x.reason ?? null })),
    };
    const tl = engine.log.facts.filter((f) => f.type === 'rev.checkpointed' || /^rev\.(applied|undone|restored|rebased|absorbed|conflicted|rejected)$/.test(f.type) || f.type === 'deck.reloaded')
      .map((f) => ({ seq: f.seq, type: f.type, ts: f.ts.slice(11, 19), actor: f.actor.display, checkpoint: f.data.checkpoint ?? null, reason: f.data.reason ?? null, rev: f.subject.rev ?? null }));
    panelView.webContents.send('ui:m3', {
      deckRev: st.deck.rev,
      sourceChanged: st.deck.seen_sha256 !== st.deck.sha256,
      drift: driftState(),
      sotBinding: sotBinding(),
      repoint: ui.repoint ?? null,
      report,
      lastReload: ui.lastReload,
      pending: engine.pendingItems(),
      timelineOpen: ui.timelineOpen,
      timeline: tl,
      canUndo: Boolean(engine.lastApplied()),
      revisions: revs.map((r) => ({ id: r.id, state: r.state, summary: r.summary })),
      reattach: ui.reattach,
      seq,
    });
    panelView.webContents.send('ui:ai', aiState(seq));
    const pins = Object.values(st.marks).filter((mk) => mk.status === 'bound').map((mk) => ({ id: mk.id, slide: slideIndexOfMark(mk), text: mk.anchor.target.text.exact, nth: pickNth.get(mk.id) ?? 0 }));
    deckView.webContents.send('agent:pins', { pins, hidden: ui.pinsHidden || ui.mode === 'play' });
    panelView.webContents.send('ui:script', scriptState(seq));
    const av = avatarWin || as ? avatarState(seq) : null;
    if (av) av.drift = driftState();
    if (avatarWin && !avatarWin.isDestroyed()) avatarWin.webContents.send('ui:avatar', av);
    if (av) panelView.webContents.send('ui:chat', av); // M6：對話模式與助手窗是同一串對話
    if (ui.overview) overviewView.webContents.send('ui:overview', overviewState(seq, notes));
  }

  // ───────────── M4：AI ─────────────
  // 狀態：最近 6 輪（提問、串流文字、回答、出處數、結束原因）、等人確認的 AI 提案（before → after）
  const opLine = (o) => {
    const t = engine.state.marks[o.target?.anchor]?.anchor.target.text.exact ?? o.target?.anchor ?? '';
    const what = o.op === 'set_style' ? `${o.prop}：${o.before ?? '（沒有）'} → ${o.after}` : `${JSON.stringify(o.before ?? '')} → ${JSON.stringify(o.after ?? '')}`;
    return `${o.op}「${String(t).slice(0, 30)}」${what}`;
  };
  function aiState(seq) {
    const st = engine.state;
    const turns = Object.values(st.turns).slice(-6).reverse().map((t) => ({
      id: t.id, role: t.role ?? t.target_role, status: t.status, quick_action: t.quick_action ?? null,
      prompt: t.prompt ? String(t.prompt).split('\n').at(-1).slice(0, 120) : null,
      text: ui.stream[t.id] ?? t.answer ?? '', answer: t.answered?.answer ?? null, answer_status: t.answered?.status ?? null,
      refs: t.answered?.refs?.length ?? 0, stop: t.stop ?? null,
    }));
    const proposals = Object.values(st.revisions).filter((r) => r.state === 'proposed' && r.origin === 'tool')
      .map((r) => ({ id: r.id, summary: r.summary, ops: r.ops.map(opLine) }));
    return {
      enabled: Boolean(args.agent), agent: args.agent ?? null,
      quick: (engine.config.quick_actions || []).map((q) => ({ id: q.id, label: q.label })),
      turns, running: turns.find((t) => t.status === 'running')?.id ?? null, proposals, socket: ui.socket, seq,
    };
  }
  // AI 的事實可能在任何時候到（claude-managed 是非同步的）：合併成一次推送
  let pushTimer = null;
  const schedulePush = () => { if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; pushState(); }, 30); };
  engine.on((f) => { if (/^(ai|agent|rev|note)\./.test(f.type)) schedulePush(); });
  // AI 回答中的進度（docs/21）：每一輪的開始時間與最近一步，助手畫面每 2 秒自己重算秒數
  const TOOL_STEP = { meeting_snapshot: '正在看會議現況', events_read: '正在讀最近的紀錄', deck_outline: '正在看簡報大綱', deck_slide: '正在讀投影片', deck_search: '正在搜尋投影片', deck_goto: '正在請你同意翻頁', context_list: '正在看參考資料', context_read: '正在讀參考資料', context_search: '正在搜尋參考資料', notes_list: '正在看筆記', note_get: '正在讀筆記', anchor_resolve: '正在核對出處', note_create: '正在寫筆記', note_reply: '正在回覆筆記', rev_propose: '正在提出修改', minutes_append: '正在寫紀要', memory_note: '正在記住這件事', answer_submit: '正在整理回答' };
  const turnProgress = new Map(); // 回應輪 → { started（毫秒）, step }
  const askedPage = new Map(); // 回應輪 → 提問時的頁
  engine.on((f) => { if (f.type === 'ai.asked') askedPage.set(f.data.turn, engine.state.deck.current.index); });
  // docs/21：問答與筆記模式的狀態（avatarState 會讀，先宣告）
  let qaAutoSave = true; // ⚙「問答自動存到筆記」
  const qaSavable = new Set(); // 自動存的回應輪：提問、常用問題。講解這頁、請 AI 修改、對版不自動存（回答旁一樣有「存到這頁筆記」）
  const qaSaved = new Map(); // 回應輪 → 筆記 id
  const noteTurns = new Map(); // 筆記模式的回應輪 → { raw, page, note, tidy, timer }
  let lastTurnSeconds = null;
  engine.on((f) => {
    // 從按下送出（ai.asked）就開始算：啟動 AI 程序那一兩秒也算在內，畫面不會停在 0 秒；由事實觸發、沒有 ai.asked 的一輪從 ai.turn.started 算
    if ((f.type === 'ai.asked' || f.type === 'ai.turn.started') && f.data.turn && !turnProgress.has(f.data.turn)) turnProgress.set(f.data.turn, { started: Date.now(), step: null });
    else if (f.type === 'ai.tool.called' && turnProgress.has(f.data.turn)) {
      const slide = f.data.tool === 'deck_slide' && /第\s*(\d+)\s*頁/.exec(String(f.data.result ?? ''));
      turnProgress.get(f.data.turn).step = slide ? `正在讀第 ${slide[1]} 頁` : TOOL_STEP[f.data.tool] ?? `正在用 ${f.data.tool}`;
    } else if (f.type === 'ai.turn.completed' && turnProgress.has(f.data.turn)) {
      lastTurnSeconds = Math.round((Date.now() - turnProgress.get(f.data.turn).started) / 1000);
      turnProgress.delete(f.data.turn);
    }
  });
  engine.onSignal((sig) => {
    if (sig.type === 'ai.turn.delta') {
      ui.stream[sig.turn] = (ui.stream[sig.turn] ?? '') + sig.text;
      // M6：回答顯示在投影片下方的留白（字幕位置），不遮住內容
      if (as?.answerOnSlide && !demo.on) deckView.webContents.send('agent:demo', { keys: [], subtitle: { text: ui.stream[sig.turn], keys: [], meta: `${as.bot.display}　回答中` } });
    }
    if (sig.type === 'ai.turn.end' && as && sig.agent === 'ai') {
      // A2：每一回合結束都寫一行問答歷史（成功、錯誤、取消）；費用另記一行
      const t = engine.state.turns[sig.turn];
      // 沒有提問文字的回合（由事實觸發的）記成 turn，不出現在「上次的問答」
      const rec = { kind: t?.prompt ? 'qa' : 'turn', meeting: engine.meetingDir, turn: sig.turn, role: sig.role, page: askedPage.get(sig.turn) ?? engine.state.deck.current.index,
        question: String(t?.prompt ?? ''), answer: String(t?.answered?.answer ?? t?.answer ?? ui.stream[sig.turn] ?? ''), stop: sig.stop, cost_usd: sig.cost_usd ?? null };
      appendHistory(as.ws.dir, as.bot.id, rec);
      as.history.push({ ...rec, at: new Date().toISOString() });
      appendCost(as.ws.dir, { bot: as.bot.id, turn: sig.turn, role: sig.role, stop: sig.stop, cost_usd: sig.cost_usd ?? null, meeting: engine.meetingDir });
      if (as.answerOnSlide && !demo.on) deckView.webContents.send('agent:demo', { keys: [], subtitle: { text: rec.answer || `（${sig.stop}）`, keys: [], meta: `${as.bot.display}　第 ${rec.page} 頁的回答` } });
      // 只有「講解這頁」的回答會念出來（以頁為單位）；一般問答不出聲。念完或被中止才算講解結束
      if (as.explain?.turn === sig.turn) {
        const text = sig.stop === 'end' && as.speakAnswers && voice && ui.voice.on && !demo.on ? speechText(rec.answer) : '';
        if (text) {
          as.explain.phase = 'speaking';
          as.spoken.push(text);
          voice.speak(text).then((r) => { if (r.error) ui.voice.error = r.error; if (as.explain?.turn === sig.turn) as.explain = null; pushState(); });
        } else as.explain = null;
      }
    }
    // M5：AI 想翻頁：展開頭像視窗問主持人（純播放時也會出現）
    if (sig.type === 'ai.navigate.requested') setAvatar({ expanded: true });
    schedulePush();
  });
  // 到期的觸發（debounce）由計時器推進；最外層 dispatch 結束時引擎自己也會 tick
  const tickTimer = setInterval(() => { try { if (engine.running) engine.tick(); } catch (err) { ui.message = `AI 觸發失敗：${err.message}`; schedulePush(); } }, 500);
  app.on('before-quit', () => clearInterval(tickTimer));
  if (args.agentSocket) {
    const sock = startAgentSocket({ engine });
    await sock.listening;
    const bridge = path.join(HERE, '..', 'mcp-bridge', 'bin', 'mwai-mcp-bridge.mjs');
    ui.socket = { path: sock.socketPath, command: `node ${bridge} --socket ${sock.socketPath} --token-file ${path.join(engine.meetingDir, 'run', 'agent.token')} --agent ai` };
    console.log(`MeetingWithAI：外部 session 接入指令（token 在檔案裡，不印出）\n  ${ui.socket.command}`);
    app.on('before-quit', () => sock.close());
  }

  // ───────────── M5：模式、AI 頭像、放大鏡、示範解說 ─────────────
  // 頭像視窗：獨立、置頂、可拖曳；收起時 96×96 只剩頭像，展開 420×640 是對話框。位置以右下角為準，展開與收起不跳位置。
  const avatar = { expanded: false, scale: 1 };
  let avatarWin = null;
  if (args.agent) {
    const da = screen.getDisplayMatching(win.getBounds()).workArea;
    avatarWin = new BrowserWindow({
      width: 96, height: 96, x: da.x + da.width - 96 - 24, y: da.y + da.height - 96 - 24, frame: false, transparent: true, resizable: false,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false, fullscreenable: false, minimizable: false, maximizable: false, show: false, title: 'AI',
      webPreferences: { preload: path.join(HERE, 'src', 'avatar-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    avatarWin.setAlwaysOnTop(true, 'floating');
    avatarWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    avatarWin.webContents.on('will-navigate', (ev) => ev.preventDefault());
    avatarWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    avatarWin.once('ready-to-show', () => { if (!args.hidden && ui.mode !== 'play') avatarWin.showInactive(); });
    win.on('closed', () => { if (!avatarWin.isDestroyed()) avatarWin.destroy(); });
  }
  function driftPrompt(dr) {
    return [
      `來源檔（${m.deckPath}）在工作副本之後被更新了${dr.state === 'both' ? `，工作副本也有 ${dr.work} 筆修改（雙向偏離）` : ''}。請幫我對版：`,
      '1. 用 deck_outline、deck_slide 讀目前的工作副本；這次例外，可以用檔案工具唯讀地讀來源檔。',
      '2. 列出來源檔新增、刪除、改動了哪幾頁（頁碼與一句話）。',
      dr.work ? '3. 工作副本的修改（rev_ 開頭）哪些會跟來源檔的改動撞在一起、哪些可以直接重新套用。' : '3. 這次工作副本沒有修改，只要確認筆記與標記會不會失去位置。',
      '4. 最後給建議，並提醒主持人按側欄的「重新載入簡報並對版」，看過預演報告再確認；你不要改任何檔案。',
    ].join('\n');
  }
  function swapFront(to) {
    ui.front = to;
    if (to === 'assistant') {
      setAvatar({ expanded: true, show: true });
      if (!args.hidden) { avatarWin.show(); avatarWin.focus(); }
      avatarWin.webContents.focus();
      avatarWin.webContents.send('ui:focus', 'input');
    } else {
      setAvatar({ expanded: false });
      if (!args.hidden) { win.show(); win.focus(); }
      deckView.webContents.focus();
    }
    ui.message = to === 'assistant' ? '助手到前景（⌘⇧J 換回簡報）' : '簡報到前景（⌘⇧J 叫出助手）';
    schedulePush();
  }
  function setAvatar({ expanded = avatar.expanded, show = false } = {}) {
    if (!avatarWin || avatarWin.isDestroyed()) return;
    const b = avatarWin.getBounds();
    const da = screen.getDisplayMatching(b).workArea;
    const [w, h] = expanded ? [420, Math.min(640, da.height - 40)] : [96, 96];
    const right = b.x + b.width;
    const bottom = b.y + b.height;
    const x = Math.max(da.x, Math.min(right - w, da.x + da.width - w));
    const y = Math.max(da.y, Math.min(bottom - h, da.y + da.height - h));
    avatar.expanded = expanded;
    if (show || expanded) avatar.userHidden = false; // AI 要人確認或使用者叫出來時，就不再算「隱藏」
    avatarWin.setResizable(expanded);
    avatarWin.setBounds({ x, y, width: w, height: h });
    if ((show || expanded) && !args.hidden && !avatarWin.isVisible()) avatarWin.showInactive();
    schedulePush();
  }
  function avatarState(seq) {
    const st = engine.state;
    const running = Object.values(st.turns).find((t) => t.status === 'running');
    const turns = Object.values(st.turns).filter((t) => t.asked_seq !== null && t.asked_seq !== undefined).slice(-20).map((t) => ({
      id: t.id, role: t.role ?? t.target_role, status: t.status, stop: t.stop ?? null,
      prompt: noteTurns.has(t.id) ? noteTurns.get(t.id).raw : t.prompt ? String(t.prompt).slice(0, 600) : null,
      text: noteTurns.get(t.id)?.note ? engine.state.notes[noteTurns.get(t.id).note]?.body ?? '' : t.answered?.answer ?? ui.stream[t.id] ?? t.answer ?? '',
      note_mode: noteTurns.has(t.id), save: saveInfo(t),
      // 出處的頁是 { index, key }（引擎核對後的形狀）
      // 同一頁的多個出處合成一個按鈕（引文用換行併在 title 裡）
      refs: Object.values((t.answered?.refs || []).filter((r) => r.slide).reduce((acc, r) => { const i = r.slide.index ?? r.slide; acc[i] = acc[i] ? { ...acc[i], quote: [acc[i].quote, r.quote].filter(Boolean).join('\n') } : { slide: i, quote: r.quote ?? null }; return acc; }, {})),
    }));
    const titleOf = (i) => engine.slides().find((x) => x.index === i)?.title ?? null;
    const cur = st.deck.current.index;
    return {
      expanded: avatar.expanded, scale: avatar.scale, mode: ui.mode,
      status: running ? (ui.stream[running.id] ? 'answering' : 'thinking') : 'idle', running: running?.id ?? null,
      progress: running ? { started: turnProgress.get(running.id)?.started ?? null, step: turnProgress.get(running.id)?.step ?? null } : null, lastSeconds: lastTurnSeconds,
      page: { current: cur, count: st.deck.slide_count, title: titleOf(cur) }, selection: ui.selection?.text ?? null,
      consents: engine.pendingNavRequests().map((r) => ({ id: r.id, to: r.to, reason: r.reason, title: titleOf(r.to) })),
      proposals: Object.values(st.revisions).filter((r) => r.state === 'proposed' && r.origin === 'tool').map((r) => ({ id: r.id, summary: r.summary, ops: r.ops.map(opLine) })),
      turns, message: ui.message, seq,
      assistant: assistantInfo(), history: pastHistory(), answerOnSlide: Boolean(as?.answerOnSlide), speakAnswers: Boolean(as?.speakAnswers), qaAutoSave, canSpeak: Boolean(voice), explainBusy: explainBusy(),
    };
  }

  // ───────────── M6：助手 session（ACP，docs/13）─────────────
  // 工作目錄每份簡報固定一個；開場知識每次啟動重建；問答歷史、續接用的 session 編號、費用都寫在那裡。
  if (m.deckPath) proj = openWorkspace({ root: path.join(args.home, 'MeetingWithAI'), dir: m.wsDir, binding: m.binding, deckPath: m.deckPath, sourcePath: m.sot?.path ?? m.deckPath, meetingDir: engine.meetingDir, sot: m.sot ? { path: m.sot.path, kind: m.sot.kind, import_dir: m.sot.dir, sha256: m.sot.sha256 } : null });
  // SOT 備份（docs/18 P2）：綁原檔時把原檔備份到工作目錄的 sot/；簡報請求過的本機檔在下面的 protocol 裡補記
  if (proj && !m.binding) try { backupMain(proj.dir, m.sot?.path ?? m.deckPath); } catch (e) { console.error(`[備份] 原檔沒有備份成功：${e.message}`); }
  as = m.bot && proj ? (() => {
    const ws = proj;
    ws.dir = fs.realpathSync(ws.dir);
    return { bot: m.bot, ws, initMode: args.initDir ?? m.bot.init_dir, fresh: Boolean(args.fresh), status: 'idle', error: null, command: null, cwd: null,
      sessions: {}, history: readHistory(ws.dir, m.bot.id), knowledgeChars: 0, exportDir: null, lastOpened: null, answerOnSlide: false,
      speakAnswers: true, spoken: [], explain: null }; // 講解這頁時念出來（預設開）；explain＝進行中的講解 { turn, phase: running｜speaking }
  })() : null;
  const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  function writeKnowledge() {
    const init = initDirFor(as.initMode, as.ws.deckPath, as.ws.dir);
    const outline = engine.slides().map((x) => ({ index: x.index, title: x.title ?? null, section: x.section ?? null }));
    const md = buildKnowledge({ bot: as.bot, deckTitle: title, deckPath: as.ws.deckPath, init, outline, transcriptPages: transcript.length, manual: appManual(engine.config.hotkeys) });
    fs.writeFileSync(path.join(as.ws.dir, 'knowledge', 'KNOWLEDGE.md'), md);
    as.knowledgeChars = md.length;
    // 系統提示（docs/19 L0）：角色、工作規則、要記住的事；也寫一份到 knowledge/ 給人看
    const sp = buildSystemPrompt({ bot: as.bot, deckTitle: title, pages: outline.length, memory: readMemory(as.ws.dir) });
    fs.writeFileSync(path.join(as.ws.dir, 'knowledge', 'SYSTEM-PROMPT.md'), sp);
    as.systemPromptChars = sp.length;
    return { md, sp, init };
  }
  if (as) {
    // 助手記憶（docs/19 L3）：memory_note 的上限由 app 決定；記下的事轉存到工作目錄的 MEMORY.md
    engine.memory = { count: () => readMemory(as.ws.dir).length, limit: MEMORY_LIMIT };
    engine.on((f) => {
      if (f.type !== 'note.created' || f.data?.kind !== 'memory') return;
      const who = f.actor?.kind === 'agent' ? 'AI' : (f.actor?.display ?? '主持人');
      addMemory(as.ws.dir, { id: f.subject.note, body: f.data.body, source: `${who}，第 ${engine.state.deck.current?.index ?? '?'} 頁`, at: f.ts });
      schedulePush();
    });
    writeKnowledge();
    acpCtx.options = (def, spec) => {
      const { md, sp, init } = writeKnowledge();
      const st = readSessionState(as.ws.dir, as.bot.id);
      const resumeId = !as.fresh && st.agent === def.id ? st.sessions?.[spec.role] ?? null : null;
      const allowed = new Set(engine.config.roles?.[spec.role]?.tools ?? []);
      if (!as.bot.abilities.navigate) allowed.delete('deck_goto');
      if ((!as.bot.abilities.propose_edits && spec.role === 'responder') || m.sot) allowed.delete('rev_propose'); // PDF 來源改不回原檔：AI 不提修改（docs/15）
      as.command = def.command.argv.join(' ');
      as.cwd = init.cwd;
      as.status = 'starting';
      as.error = null;
      schedulePush();
      return {
        cwd: init.cwd, roots: (as.bot.abilities.read_init_dir ? init.roots : [as.ws.dir]).map(realOr), normalizePath: realOr,
        knowledge: md, systemPrompt: sp, settingSources: ['project'], resumeSessionId: resumeId, // 只載入工作目錄層的 Claude Code 設定，不載入使用者個人的（docs/19 D2） historyText: historyText(as.history, as.bot.history_resume ?? 10), tools: [...allowed],
        onSessionId: (id, { loaded }) => {
          const cur = readSessionState(as.ws.dir, as.bot.id);
          writeSessionState(as.ws.dir, as.bot.id, { agent: def.id, sessions: { ...(cur.agent === def.id ? cur.sessions : {}), [spec.role]: id }, updated: new Date().toISOString() });
          as.sessions[spec.role] = { id, loaded };
          as.status = 'ready';
          if (as.error?.startsWith(`${spec.role}：`)) as.error = null; // 同一個角色重新接上，它之前的錯誤就不再顯示
          as.fresh = false;
          appendHistory(as.ws.dir, as.bot.id, { kind: 'session', role: spec.role, session_id: id, loaded, cwd: init.cwd, meeting: engine.meetingDir });
          schedulePush();
        },
        onPermission: (rec) => appendHistory(as.ws.dir, as.bot.id, { kind: 'permission', meeting: engine.meetingDir, ...rec }),
        onExit: (_ex, msg) => { as.status = 'exited'; as.error = `${spec.role}：${msg}`; ui.message = `${msg}。按「重新啟動」再試一次`; schedulePush(); },
      };
    };
  }
  function assistantInfo() {
    if (!as) return null;
    const costs = readCosts(as.ws.dir);
    return {
      bot: as.bot.id, display: as.bot.display, agent: args.agent, simulated: Boolean(engine.config.agents?.[args.agent]?.simulated), status: as.status, error: as.error,
      command: as.command ?? engine.config.agents?.[args.agent]?.command?.argv?.join(' '), cwd: as.cwd ?? initDirFor(as.initMode, as.ws.deckPath, as.ws.dir).cwd,
      initMode: as.initMode, workspace: as.ws.dir, deckDir: path.dirname(as.ws.deckPath), knowledgeChars: as.knowledgeChars, systemPromptChars: as.systemPromptChars ?? 0,
      memory: readMemory(as.ws.dir), memoryLimit: MEMORY_LIMIT,
      sessions: as.sessions, historyCount: as.history.filter((r) => r.kind === 'qa').length,
      costTotal: Math.round(costs.reduce((a, c) => a + (c.cost_usd || 0), 0) * 10000) / 10000, exportDir: as.exportDir,
      skills: as.bot.skills.map((x) => ({ id: x.id, title: x.title })), lastOpened: as.lastOpened, fresh: as.fresh,
      processes: [...engine.sessions].filter(([k]) => k.startsWith('ai/')).map(([k, x]) => ({ role: k.slice(3), ...(x.info?.() ?? {}) })),
    };
  }
  // 之前幾場（同一份簡報）的問答：畫面上接在這場的對話之前（A2）
  // 上次的問答＝這次啟動之前的（E18 起重開會接回同一場會議，不能再用「別場會議」判斷）
  const pastHistory = () => (as ? as.history.filter((r) => r.kind === 'qa' && r.at < LAUNCHED_AT).slice(-20).map((r) => ({ at: r.at, page: r.page, question: r.question, answer: r.answer, stop: r.stop })) : []);
  function restartAssistant(reason, { fresh = false } = {}) {
    if (!as) return;
    as.fresh = fresh || as.fresh;
    engine.restartAgentSessions('ai', reason);
    as.status = 'idle';
    as.error = null;
    as.sessions = {};
    appendHistory(as.ws.dir, as.bot.id, { kind: 'restart', reason, fresh: as.fresh, init_dir: as.initMode, meeting: engine.meetingDir });
    ui.message = `${reason}：下一次提問會${as.fresh ? '開新的對話' : '接回上次的對話'}（起始目錄 ${initDirFor(as.initMode, as.ws.deckPath, as.ws.dir).cwd}）`;
  }

  // ── docs/21：問答寫進「提問當下那頁」的筆記；助手的筆記模式（打重點，AI 整理成筆記、加出處）──
  // 用的都是工具面板「記筆記」那個功能（note.create）：問答存成 kind: question，筆記模式存成 kind: note。
  const NOTE_TIMEOUT_MS = Number(process.env.MWAI_NOTE_TIMEOUT_MS) || 90000;
  const turnOfAsk = (r) => r?.facts?.find((f) => f.type === 'ai.asked')?.data.turn ?? null;
  function turnAnswer(id) { const t = engine.state.turns[id]; return String(t?.answered?.answer ?? t?.answer ?? ui.stream[id] ?? '').trim(); }
  const createNote = (data) => dispatch('note.create', data).facts?.find((f) => f.type === 'note.created')?.subject.note ?? null;
  function saveQa(turnId) {
    const t = engine.state.turns[turnId];
    const answer = turnAnswer(turnId);
    if (!t?.prompt || !answer || qaSaved.has(turnId)) return null;
    const page = askedPage.get(turnId) ?? engine.state.deck.current.index;
    const id = createNote({ kind: 'question', slide: page, body: fitNote(`問：${t.prompt}\n\n答：${answer}`, '\n\n（回答太長，完整內容在問答歷史）') });
    if (id) qaSaved.set(turnId, id);
    return id;
  }
  // 出處核對與提示詞在 src/note-mode.mjs（純函式）；這裡把引擎的查詢包成函式傳進去
  const refsOn = (page) => ({
    slideText: (n) => { const sl = engine.slides().find((s) => s.index === n); return sl ? engine.slideTextLines(sl).join('') : null; },
    noteOnPage: (id) => { const n = engine.state.notes[id]; return Boolean(n && n.status !== 'dropped' && n.slide?.index === page); },
  });
  const pageQa = (page) => Object.values(engine.state.notes).filter((n) => n.kind === 'question' && n.status !== 'dropped' && n.slide?.index === page);
  function noteFromPoints(raw) {
    const page = engine.state.deck.current.index;
    const plain = plainPoints(raw); // 原文裡的括號不當成出處
    const saveRaw = (why) => {
      const id = createNote({ kind: 'note', slide: page, body: rawNoteBody(plain, why) });
      ui.message = id ? `重點照原文存到第 ${page} 頁筆記（沒整理：${why}）` : ui.message;
      return id;
    };
    if (!as) return saveRaw('助手沒有啟動');
    const r = dispatch('ai.ask', { target_role: 'responder', text: notePrompt(raw, { page, title: engine.slides().find((x) => x.index === page)?.title ?? '', qa: pageQa(page) }) });
    const turn = turnOfAsk(r);
    if (!turn) return saveRaw(r.rejected?.message ?? 'AI 沒有接受');
    const timer = setTimeout(() => { const t = engine.state.turns[turn]; if (t && t.status !== 'completed') dispatch('ai.cancel', { turn, reason: 'timeout' }); }, NOTE_TIMEOUT_MS);
    noteTurns.set(turn, { raw: plain, page, note: null, tidy: null, timer });
    return null;
  }
  function finishNoteTurn(turnId, stop) {
    const nt = noteTurns.get(turnId);
    if (!nt || nt.note) return;
    clearTimeout(nt.timer);
    const r = noteBody({ stop, answer: turnAnswer(turnId), raw: nt.raw, refs: refsOn(nt.page) });
    nt.tidy = r.tidy; nt.dropped = r.dropped; nt.verbatim = Boolean(r.verbatim);
    nt.note = createNote({ kind: 'note', slide: nt.page, body: r.body });
  }
  engine.onSignal((sig) => {
    if (sig.type !== 'ai.turn.end') return;
    // 在引擎這一輪處理完之後才寫筆記，不在訊號回呼裡重入
    setImmediate(() => {
      if (noteTurns.has(sig.turn)) finishNoteTurn(sig.turn, sig.stop);
      else if (sig.stop === 'end' && qaAutoSave && qaSavable.has(sig.turn)) saveQa(sig.turn);
      schedulePush();
    });
  });
  // 回答旁的按鈕：已存到第 N 頁筆記 · 移除／存到這頁筆記
  function saveInfo(t) {
    if (t.status !== 'completed') return null;
    const nt = noteTurns.get(t.id);
    if (nt) return { kind: 'note', note: nt.note, page: nt.page, tidy: nt.tidy, verbatim: Boolean(nt.verbatim), dropped: nt.dropped ?? 0 };
    const n = engine.state.notes[qaSaved.get(t.id)];
    if (n && n.status !== 'dropped') return { kind: 'qa', note: n.id, page: n.slide?.index ?? null };
    if (!t.prompt || !turnAnswer(t.id)) return null;
    return { kind: 'qa', note: null, page: askedPage.get(t.id) ?? null };
  }

  // 備忘錄：投影片裡的講者備註（.notes／aside.notes，畫面上看不到）。依「工作副本版本＋頁」快取，從頁面讀
  const memoCache = new Map();
  function memoFor(index) {
    const key = `${engine.state.deck.rev}:${index}`;
    if (memoCache.has(key)) return memoCache.get(key);
    memoCache.set(key, null);
    const sel = JSON.stringify(profile.slide_selector || '');
    deckView.webContents.executeJavaScript(`(() => { const s = ${sel}; const el = s ? document.querySelectorAll(s)[${index - 1}] : null; const n = el && el.querySelector('aside.notes, .notes, [data-notes]'); return n ? n.textContent.trim() : ''; })()`)
      .then((t) => { memoCache.set(key, t); schedulePush(); }, () => memoCache.delete(key));
    return null;
  }
  function scriptState(seq) {
    const cur = engine.state.deck.current.index;
    const tp = transcriptFor(transcript, cur);
    return {
      mode: ui.mode, page: cur, hasTranscript: transcript.length > 0, transcriptPath, transcript: tp,
      memo: ui.mode === 'script' || ui.mode === 'demo' ? memoFor(cur) : null,
      demo: demo.on ? { para: demo.para, total: tp?.paragraphs.length ?? 0, paused: demo.paused } : null,
      transcriptSource, gen: ui.gen, voice: ui.voice, genBudget: args.transcriptBudget || GEN_DEFAULTS.budgetUsd, seq,
    };
  }

  // 產生逐字稿：寫到會議目錄（transcript.generated.md）；簡報旁邊還沒有逐字稿時，同時存成「<簡報檔名>.transcript.md」，下次開啟自動讀到
  async function makeTranscript(useAi) {
    if (ui.gen?.running) { ui.message = '逐字稿正在產生'; return; }
    ui.gen = { running: true, ai: useAi, done: 0, total: 0, cost_usd: 0, source: null, error: null };
    schedulePush();
    const r = await generateTranscript({
      slides: slideInputs(), title, loadSdk: useAi ? loadSdkWithClaude : null, budgetUsd: args.transcriptBudget || GEN_DEFAULTS.budgetUsd,
      onProgress: (p) => { Object.assign(ui.gen, p); schedulePush(); },
    });
    const out = path.join(engine.meetingDir, 'transcript.generated.md');
    fs.writeFileSync(out, r.markdown);
    const beside = m.deckPath ? m.deckPath.replace(/\.html?$/i, '.transcript.md') : null;
    if (beside && !fs.existsSync(beside)) { try { fs.writeFileSync(beside, r.markdown); } catch { /* 簡報目錄唯讀時只留會議目錄那一份 */ } }
    transcript = parseTranscript(r.markdown);
    transcriptPath = out;
    transcriptSource = r.source;
    ui.gen = { running: false, ai: useAi, done: ui.gen.done, total: ui.gen.total, cost_usd: r.cost_usd, source: r.source, filled: r.filled.length, error: r.error };
    ui.message = `逐字稿${r.source === 'ai' ? '由 AI 產生' : '用投影片文字產生草稿'}：${transcript.length} 頁${r.filled.length && r.source === 'ai' ? `（${r.filled.length} 頁用草稿補）` : ''}${r.cost_usd ? `，花費 ${Math.round(r.cost_usd * 1000) / 1000} USD` : ''}${r.error ? `；問題：${r.error}` : ''}`;
    if (demo.on) { demo.page = null; demoShow(); }
    pushState(); // 直接推：產生完的狀態要在 ui.gen 改完的同一刻送出（冒煙測試用序號等它）
  }

  // ───────────── 筆記總覽 ─────────────
  const memoAll = new Map(); // `${rev}` → [每頁的講者備註]
  function memosOfRev() {
    const rev = engine.state.deck.rev;
    if (memoAll.has(rev)) return memoAll.get(rev);
    memoAll.set(rev, null);
    const sel = JSON.stringify(profile.slide_selector || '');
    deckView.webContents.executeJavaScript(`(() => { const s = ${sel}; if (!s) return []; return [...document.querySelectorAll(s)].map((el) => { const n = el.querySelector('aside.notes, .notes, [data-notes]'); return n ? n.textContent.trim() : ''; }); })()`)
      .then((arr) => { memoAll.set(rev, arr); if (ui.overview) schedulePush(); }, () => memoAll.delete(rev));
    return null;
  }
  const STATUS_LABEL = { open: '待處理', resolved: '已解決', deferred: '延後', dropped: '不處理' };
  function overviewState(seq, notes = null) {
    const st = engine.state;
    const memos = memosOfRev() || [];
    const all = Object.values(st.notes).filter(isUserNote);
    const pageOf = (n) => n.slide?.index ?? (n.anchor && st.marks[n.anchor] ? slideIndexOfMark(st.marks[n.anchor]) : null);
    const display = (id) => st.meeting.participants.find((p) => p.id === id)?.display ?? id;
    void notes;
    return {
      current: st.deck.current.index, rev: st.deck.rev, seq,
      pages: engine.slides().map((x) => ({
        index: x.index, title: x.title ?? null, transcript: transcriptFor(transcript, x.index), memo: memos[x.index - 1] || null,
        notes: all.filter((n) => pageOf(n) === x.index).map((n) => ({
          id: n.id, body: n.body, version: n.version, status_label: STATUS_LABEL[n.status] ?? n.status, author: n.author.display,
          on_behalf_of: n.author.on_behalf_of ? display(n.author.on_behalf_of) : null,
          anchor_text: n.anchor ? st.marks[n.anchor]?.anchor.target.text.exact?.slice(0, 40) ?? null : null,
        })),
      })),
    };
  }
  // 縮圖：離屏視窗（offscreen，不顯示也會畫）載入工作副本，page-agent 逐頁翻、截圖，縮成 480 點寬的 JPEG。依「工作副本版本＋頁」快取
  const thumbCache = new Map();
  let thumbWin = null;
  let thumbReady = null;
  let thumbRev = null;
  let thumbsRunning = false;
  function ensureThumbWin() {
    if (thumbWin && !thumbWin.isDestroyed() && thumbRev === engine.state.deck.rev) return thumbReady;
    thumbRev = engine.state.deck.rev;
    if (!thumbWin || thumbWin.isDestroyed()) {
      thumbWin = new BrowserWindow({ width: 1280, height: 720, show: false, webPreferences: { offscreen: true, preload: path.join(HERE, 'src', 'page-agent.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
      thumbWin.webContents.setFrameRate(15);
      thumbWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      thumbWin.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(WORK_URL)) e.preventDefault(); });
      win.on('closed', () => { if (!thumbWin.isDestroyed()) thumbWin.destroy(); });
    }
    thumbReady = new Promise((resolve) => { thumbWin.__ready = resolve; });
    thumbWin.loadURL(WORK_URL).catch(() => {});
    return thumbReady;
  }
  // 離屏視窗一次只做一件事（截縮圖、量測都要先翻到那一頁）
  let thumbLock = Promise.resolve();
  const withThumb = (fn) => { const run = thumbLock.then(fn, fn); thumbLock = run.catch(() => {}); return run; };
  async function thumbGoto(i) {
    await ensureThumbWin();
    thumbWin.webContents.send('agent:goto', { index: i });
    const t0 = Date.now();
    while (Date.now() - t0 < 1500) { const p = await probeAgent(thumbWin); if (p.visible === i || p.visible === null) break; await new Promise((r) => setTimeout(r, 30)); }
    await new Promise((r) => setTimeout(r, 120)); // 等離屏畫面畫完這一頁
  }
  // 簡報助手的單頁分析：這一頁與前後頁的量測（排版後）、截圖的留白度、工作副本裡這一頁的原始碼
  const measureCache = new Map();
  const measure = (i) => withThumb(async () => {
    const key = `${engine.state.deck.rev}:${i}`;
    if (measureCache.has(key)) return measureCache.get(key);
    await thumbGoto(i);
    const mm = await thumbWin.webContents.executeJavaScript(measureScript(profile.slide_selector || 'body', i));
    if (mm) {
      const img = (await thumbWin.webContents.capturePage()).resize({ width: 320 });
      mm.whitespace = whitespaceRatio(img.toBitmap());
    }
    measureCache.set(key, mm);
    return mm;
  });
  function sourceOf(i) {
    const sl = engine.slides().find((x) => x.index === i);
    let d = sl?.el;
    while (d && d.type !== 'document') d = d.parent;
    if (!sl?.el || !d?.src || sl.kind === 'section') return null;
    return shortenSource(d.src.slice(sl.el.start, sl.el.end));
  }
  async function analyzePage(i) {
    if (!profile.slide_selector) { overviewView.webContents.send('ui:analysis', { page: i, error: '這份簡報辨識不出分頁（長文件），單頁分析只支援投影片' }); return; }
    try {
      const count = engine.state.deck.slide_count;
      const cur = await measure(i);
      if (!cur) throw new Error(`第 ${i} 頁量不到`);
      const prev = i > 1 ? await measure(i - 1) : null;
      const next = i < count ? await measure(i + 1) : null;
      const fs2 = fontSummary(cur);
      overviewView.webContents.send('ui:analysis', {
        page: i, mind: cur.mind,
        tech: {
          chars: cur.chars, whitespace: cur.whitespace === null ? null : Math.round(cur.whitespace * 100), text_area: Math.round(cur.text_area * 100),
          fonts: fs2.fonts, sizes: Object.fromEntries(Object.entries(fs2.sizes).map(([k, v]) => [Math.round(Number(k) / (cur.scale || 1)), v])), smallest: fs2.smallest === null ? null : Math.round(fs2.smallest / (cur.scale || 1)),
          title: cur.title && { text: cur.title.text, size: Math.round(cur.title.size) },
          consistency: { prev: consistency(cur, prev), next: consistency(cur, next) },
          controllability: controllability(cur.structure), structure: cur.structure, methods: METHODS,
        },
        source: sourceOf(i),
      });
    } catch (err) { overviewView.webContents.send('ui:analysis', { page: i, error: err.message }); }
  }
  async function thumbFor(i) {
    const key = `${engine.state.deck.rev}:${i}`;
    if (!thumbCache.has(key)) {
      await withThumb(async () => {
        if (thumbCache.has(key)) return;
        await thumbGoto(i);
        const img = await thumbWin.webContents.capturePage();
        thumbCache.set(key, `data:image/jpeg;base64,${img.resize({ width: 480 }).toJPEG(72).toString('base64')}`);
      });
    }
    return thumbCache.get(key);
  }
  // 快速搜尋（docs/14 E13）：比對使用者看到的字，不搜原始碼。在離屏視窗（簡報的 script 跑過之後的畫面）逐頁取文字：
  // 略過 script、style、template、noscript、hidden、aria-hidden；區塊元素之間補空白，免得兩行字黏成一個詞
  const VISIBLE_TEXT_JS = `(sel) => { const skip = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);
    const walk = (n) => { if (n.nodeType === 3) return n.textContent; if (n.nodeType !== 1) return '';
      if (skip.has(n.tagName) || n.hidden || n.getAttribute('aria-hidden') === 'true') return ' ';
      let o = ''; for (const k of (n.shadowRoot ? n.shadowRoot.childNodes : n.childNodes)) o += walk(k);
      return /block|flex|grid|list-item|table/.test(getComputedStyle(n).display) || n.tagName === 'BR' ? ' ' + o + ' ' : o; };
    return [...document.querySelectorAll(sel)].map((x) => walk(x).replace(/\\s+/g, ' ').trim()); }`;
  const visibleTextCache = new Map();
  const visibleTexts = () => withThumb(async () => {
    const key = engine.state.deck.rev;
    if (!visibleTextCache.has(key)) {
      await ensureThumbWin();
      visibleTextCache.set(key, await thumbWin.webContents.executeJavaScript(`(${VISIBLE_TEXT_JS})(${JSON.stringify(profile.slide_selector)})`));
    }
    return visibleTextCache.get(key);
  });
  let searchSeq = 0;
  async function runSearch(q) {
    const seq = ++searchSeq;
    const query = String(q ?? '').replace(/\s+/g, ' ').trim();
    const reply = (x) => { if (seq === searchSeq) { ui.search = { q: query, ...x }; panelView.webContents.send('ui:search', ui.search); } };
    if (!query) { reply({ results: [], total: 0 }); return; }
    if (!profile?.slide_selector) { reply({ results: [], total: 0, error: '這份簡報辨識不出分頁（長文件），快速搜尋只支援投影片' }); return; }
    try {
      const texts = await visibleTexts();
      const qn = query.toLowerCase();
      const hits = [];
      texts.forEach((t, k) => {
        const low = t.toLowerCase();
        const pos = low.indexOf(qn);
        if (pos < 0) return;
        let count = 0; for (let p = pos; p >= 0; p = low.indexOf(qn, p + qn.length)) count += 1;
        const a = Math.max(0, pos - 16);
        hits.push({ index: k + 1, count, before: (a > 0 ? '…' : '') + t.slice(a, pos), hit: t.slice(pos, pos + query.length), after: t.slice(pos + query.length, pos + query.length + 28) + (pos + query.length + 28 < t.length ? '…' : '') });
      });
      reply({ results: hits.slice(0, 30), total: hits.length });
      for (const h of hits.slice(0, 30)) {
        if (seq !== searchSeq) return; // 換了關鍵字：舊的縮圖不用截了
        const src = await thumbFor(h.index);
        if (seq === searchSeq) panelView.webContents.send('ui:search-thumb', { q: query, index: h.index, src });
      }
    } catch (e) { reply({ results: [], total: 0, error: `搜尋失敗：${e.message}` }); }
  }
  async function makeThumbs() {
    if (thumbsRunning) return;
    thumbsRunning = true;
    try {
      const count = engine.state.deck.slide_count;
      // 先截目前這一頁，再往前後擴散（打開總覽時最先看的就是目前頁附近）
      const cur = engine.state.deck.current.index;
      const order = Array.from({ length: count }, (_, k) => k + 1).sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur) || a - b);
      for (const i of order) {
        if (!ui.overview) break;
        const src = await thumbFor(i);
        if (ui.overview) overviewView.webContents.send('ui:thumb', { index: i, src });
      }
    } catch (err) { ui.message = `縮圖沒有完成：${err.message}`; schedulePush(); } finally { thumbsRunning = false; }
  }
  // 工作副本改了（套用修改、還原、對版）：總覽開著就重新截縮圖
  engine.on((f) => { if (WORK_COPY_FACTS.has(f.type) && f.type !== 'deck.loaded' && ui.overview) setTimeout(() => { overviewView.webContents.send('ui:overview', { ...overviewState(pushSeq), resetThumbs: true }); makeThumbs(); }, 50); });

  // 「講解這頁」進行中：助手還在回答或正在念（AI 路徑），或示範解說只講這一頁（逐字稿路徑）
  function explainBusy() { return Boolean(as?.explain) || (demo.on && demo.onlyPage != null); }
  function stopExplain() {
    if (as?.explain) {
      const t = engine.state.turns[as.explain.turn];
      if (t && t.status !== 'completed') dispatch('ai.cancel', { turn: t.id });
      as.explain = null;
      voice?.stop();
    }
    if (demo.on && demo.onlyPage != null) setMode(demo.returnMode ?? 'edit');
    ui.message = '已中止講解';
  }

  function setMode(mode) {
    if (!MODES.includes(mode)) { ui.message = `不認得的模式 ${mode}`; return; }
    // 「播放」是開關：播放中再要一次播放（⌘⇧2、側欄「播放」、工具列「結束播放」）就回到進來前的模式
    if (mode === 'play' && ui.mode === 'play') mode = ui.playReturn && ui.playReturn !== 'play' ? ui.playReturn : 'edit';
    if (mode === 'play') ui.playReturn = ui.mode;
    const was = ui.mode;
    ui.mode = mode;
    if (mode === 'script' || mode === 'demo' || mode === 'chat') { ui.collapsed = false; ui.drawerOpen = false; }
    if (mode !== 'demo') { demo.onlyPage = null; }
    if (mode === 'play') { ui.selectMode = false; deckView.webContents.send('agent:select-mode', false); }
    if (mode === 'play' && was !== 'play') deckView.webContents.send('agent:hint', { text: '純播放：⌘⇧2 或右下角「結束播放」回到原本的畫面　⌘⇧M 放大鏡　⌘⇧O 筆記總覽' });
    if (avatarWin && !avatarWin.isDestroyed() && !args.hidden) {
      if (mode === 'play' && !avatar.expanded) avatarWin.hide(); else if (!avatarWin.isVisible()) avatarWin.showInactive();
    }
    if (mode === 'demo' && !demo.on) { demo.on = true; demo.paused = false; demo.page = null; demo.para = 0; demoShow(); }
    if (mode !== 'demo' && demo.on) { demo.on = false; clearTimeout(demo.timer); voice?.stop(); deckView.webContents.send('agent:demo', { keys: [], subtitle: null }); }
    relayout();
    if (was !== mode) deckView.webContents.focus();
  }
  function setMagnify(level) {
    ui.magnify = level;
    deckView.webContents.send('agent:magnify', { level });
  }

  // 示範解說：依逐字稿一段一段顯示字幕，框出這一段講到的元素；時間到換下一段，講完一頁翻下一頁（翻頁經引擎，記錄上是主持人）。
  // MWAI_DEMO_SPEED 可加快（冒煙測試用）；暫停時只換段不計時。
  const demo = { on: false, paused: false, page: null, para: 0, timer: null, onlyPage: null, returnMode: null }; // M6：onlyPage＝「講解這頁」講完這一頁就停
  const demoSpeed = Number(process.env.MWAI_DEMO_SPEED) || 1;
  const requestCandidates = () => new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    const t = setTimeout(() => { ipcMain.removeAllListeners(`agent:candidates:${reqId}`); resolve(null); }, 1500);
    ipcMain.once(`agent:candidates:${reqId}`, (_e, r) => { clearTimeout(t); resolve(r); });
    deckView.webContents.send('agent:candidates', { reqId });
  });
  let demoGen = 0;
  async function demoShow() {
    clearTimeout(demo.timer);
    voice?.stop();
    const gen = ++demoGen;
    if (!demo.on) return;
    const cur = engine.state.deck.current.index;
    if (demo.page !== cur) { demo.page = cur; demo.para = 0; }
    const tp = transcriptFor(transcript, cur);
    const paras = tp?.paragraphs ?? [];
    const p = paras[demo.para] ?? null;
    let keys = [];
    if (p) { const c = await requestCandidates(); if (c && c.slide === cur) keys = spotlightTargets(p, c.items); }
    if (gen !== demoGen || !demo.on) return; // 期間換了段、換了頁或關掉
    const meta = `第 ${cur} 頁${tp?.title ? `　${tp.title}` : ''}${paras.length ? `　${demo.para + 1} / ${paras.length} 段` : ''}${demo.paused ? '　暫停中' : voice && ui.voice.on ? '　朗讀中' : '　靜音'}`;
    const subtitle = p ? { text: p.text, keys: p.keys, meta } : { text: transcript.length ? '這一頁沒有逐字稿。' : '沒有逐字稿：啟動時加 --transcript <逐字稿.md>。', keys: [], meta };
    deckView.webContents.send('agent:demo', { keys, subtitle });
    demo.trace?.push({ page: cur, para: demo.para, paras: paras.length, keys: keys.length, text: p?.text ?? null, meta, paused: demo.paused, at: Date.now() }); // 冒煙步驟 demo_run 才有 trace
    schedulePush();
    if (demo.paused) return;
    // 有語音且開著：念完這一段才換下一段；語音失敗就改成靜音模式（照字數計時），不會一路快轉
    if (voice && ui.voice.on && p) {
      voice.speak(p.text).then((r) => {
        if (gen !== demoGen || !demo.on || demo.paused || r.cancelled) return;
        if (r.error) { ui.voice.on = false; ui.voice.error = r.error; ui.message = `語音失敗，改成靜音模式：${r.error}`; demoShow(); return; }
        demoStep(1);
      });
      return;
    }
    demo.timer = setTimeout(() => demoStep(1), (p ? paragraphDurations(tp)[demo.para] : 3000) / demoSpeed);
  }
  function demoStep(d) {
    const cur = engine.state.deck.current.index;
    const n = transcriptFor(transcript, cur)?.paragraphs.length ?? 0;
    const next = demo.para + d;
    if (next >= 0 && next < n) { demo.para = next; demoShow(); return; }
    const to = cur + (d > 0 ? 1 : -1);
    if (demo.onlyPage === cur && d > 0) { const back = demo.returnMode ?? 'edit'; demo.onlyPage = null; demo.returnMode = null; setMode(back); ui.message = `第 ${cur} 頁講解完了`; pushState(); return; }
    if (to < 1 || to > engine.state.deck.slide_count) { if (d > 0) demo.paused = true; demoShow(); return; }
    demo.page = to;
    demo.para = d > 0 ? 0 : Math.max(0, (transcriptFor(transcript, to)?.paragraphs.length ?? 1) - 1);
    navigate({ to });
    demoShow();
  }
  // 示範中主持人自己翻頁（點畫面、側欄按鈕、AI 翻頁同意）：從那一頁的第一段開始
  engine.on((f) => { if (f.type === 'deck.navigated' && demo.on && demo.page !== engine.state.deck.current.index) setImmediate(demoShow); });

  const navigate = (data) => {
    const r = dispatch('deck.navigate', data);
    if (!r.rejected) deckView.webContents.send('agent:goto', { index: engine.state.deck.current.index });
    pushState();
    return r;
  };

  // page-agent 的訊息
  const fromDeck = (e) => e.sender === deckView.webContents;
  ipcMain.on('agent:ready', (e) => {
    // 縮圖用的離屏視窗：從第 1 頁開始，不畫圖釘、不回報翻頁
    if (thumbWin && !thumbWin.isDestroyed() && e.sender === thumbWin.webContents) {
      e.sender.send('agent:init', { slide_selector: profile.slide_selector, sections: profile.sections ?? null, nav: profile.nav, slide_count: engine.state.deck.slide_count, current: 1 });
      thumbWin.__ready?.();
      return;
    }
    if (!fromDeck(e)) return;
    e.sender.send('agent:init', { slide_selector: profile.slide_selector, sections: profile.sections ?? null, nav: profile.nav, slide_count: engine.state.deck.slide_count, current: engine.state.deck.current.index });
    // M5：重新載入（熱重載）後恢復放大鏡與示範解說的字幕
    if (ui.magnify > 1) e.sender.send('agent:magnify', { level: ui.magnify });
    if (demo.on) demoShow();
    pushState();
  });
  ipcMain.on('agent:key', (e, data) => {
    if (!fromDeck(e)) return;
    // M5：示範解說時 → ← 是換段（講完一頁的最後一段再翻頁）
    if (demo.on && data.by) { demoStep(data.by); return; }
    navigate(data);
  });
  // 簡報自己翻頁（page-agent 看到畫面上換了一頁）：引擎跟上。頁面已經在那一頁，不再送 agent:goto。
  ipcMain.on('agent:observed', (e, { index }) => {
    if (!fromDeck(e) || index === engine.state.deck.current.index) return;
    dispatch('deck.navigate', { to: index });
    pushState();
  });
  ipcMain.on('agent:select-mode', (e, on) => { if (fromDeck(e)) { ui.selectMode = on; pushState(); } });
  ipcMain.on('agent:pick', (e, pick) => {
    if (!fromDeck(e)) return;
    ui.selectMode = false;
    if (pick.error) { ui.message = pick.error; pushState(); return; }
    const anchor = engine.anchorFor({ slide: pick.slide, text: pick.text, nth: pick.nth });
    if (!anchor) { ui.message = `工作副本裡找不到「${pick.text.slice(0, 30)}」；這個元素可能是投影片的 script 產生的`; pushState(); return; }
    if (ui.reattach) {
      // 待安置的標記：重新指到剛點的元素
      const id = ui.reattach;
      ui.reattach = null;
      if (!dispatch('mark.reattach', { anchor: id, to: anchor }).rejected) pickNth.set(id, pick.nth);
      pushState();
      return;
    }
    const r = dispatch('mark.create', { anchor });
    const f = r.facts?.find((x) => x.type === 'mark.created');
    if (f) {
      pickNth.set(f.subject.anchor, pick.nth);
      const st = pick.structure ?? { tag: null, path: '', lines: [] };
      ui.selection = { id: f.subject.anchor, text: anchor.target.text.exact.slice(0, 40), slide: pick.slide, tag: st.tag, path: st.path, lines: st.lines };
      // 選取後在元素旁邊跳出選單：記筆記、問 AI、請 AI 修改、改樣式、取消（docs/14 E12）。側欄先不動，選了才打開對應的地方
      deckView.webContents.send('agent:pick-menu', { rect: pick.rect, tag: st.tag ?? '元素', label: ui.selection.text.slice(0, 24), ai: Boolean(args.agent), aiOffTip: AI_OFF_TIP, editable: !m.sot, readOnlyTip: m.sot ? 'PDF 來源：改不回原檔，只能記筆記、問 AI' : '' });
    }
    pushState();
  });

  // 選取後的選單選了哪一項：把選取（元素與文字結構）帶到對應的輸入框
  ipcMain.on('agent:pick-action', (e, act) => {
    if (!fromDeck(e)) return;
    ui.pickAction = act;
    if (act === 'cancel') { ui.selection = null; ui.message = '已取消選取'; pushState(); return; }
    if (!ui.selection) { ui.message = '先選取一個元素'; pushState(); return; }
    if ((act === 'ask' || act === 'edit') && !args.agent) { ui.message = AI_OFF_TIP; pushState(); return; }
    if (act === 'note' || act === 'style') {
      if (ui.mode === 'play' || ui.mode === 'chat') setMode('edit');
      ui.collapsed = false; relayout(); pushState();
      panelView.webContents.focus();
      panelView.webContents.send('ui:focus', act === 'note' ? 'note-input' : 'btn-style-red');
      return;
    }
    if (ui.mode !== 'chat') setMode('chat');
    ui.collapsed = false; relayout(); pushState();
    panelView.webContents.focus();
    panelView.webContents.send('ui:chat-role', act === 'edit' ? 'editor' : 'responder');
    panelView.webContents.send('ui:focus', 'chat-input');
  });

  // 唯讀預覽開在另一個視窗；正在投影的畫面不動（S07 的 preview_restore；M4 的提案預覽也用它）
  function openPreview(title, url) {
    if (!previewWin || previewWin.isDestroyed()) {
      previewWin = new BrowserWindow({ width: 960, height: 600, show: !args.hidden, title, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      previewWin.webContents.on('will-navigate', (ev) => ev.preventDefault());
    }
    previewWin.setTitle(title);
    previewWin.loadURL(url);
  }

  // 側欄的動作
  ipcMain.on('ui:action', (e, { action, data }) => {
    if (e.sender !== panelView.webContents && e.sender !== avatarWin?.webContents && e.sender !== overviewView.webContents && e.sender !== playbarView.webContents) return;
    // 工具列只能送這幾個動作
    if (e.sender === playbarView.webContents && !['mode.set', 'magnify.toggle', 'magnify.in', 'magnify.out', 'avatar.visibility'].includes(action)) return;
    switch (action) {
      case 'assistant.toggle': ui.collapsed = !ui.collapsed; relayout(); break;
      case 'select.toggle': ui.selectMode = !ui.selectMode; deckView.webContents.send('agent:select-mode', ui.selectMode); if (ui.selectMode) deckView.webContents.focus(); break;
      case 'pins.toggle': ui.pinsHidden = !ui.pinsHidden; break;
      case 'drawer.toggle': ui.drawerOpen = !ui.drawerOpen; relayout(); break;
      case 'fullscreen.toggle': win.setFullScreen(!win.isFullScreen()); break;
      case 'speaker.set': ui.speaker = data; break;
      case 'deck.navigate': navigate(data); return;
      case 'note.create': {
        const sel = ui.selection && engine.state.marks[ui.selection.id];
        const nr = dispatch('note.create', sel ? { anchor: ui.selection.id, body: data.body } : { slide: engine.state.deck.current.index, body: data.body });
        if (!nr.rejected) { ui.message = '已記下。看全部筆記：筆記分頁的「全部」，或筆記抽屜（⌘⇧L）'; if (new Set(Object.values(engine.state.notes).filter(isUserNote).map((n) => n.slide?.index)).size >= 2) tourDone('note'); }
        break;
      }
      case 'note.edit': dispatch('note.edit', data); break;
      case 'note.revert': dispatch('note.revert', data); break;
      case 'note.set_status': dispatch('note.set_status', data); break;
      // ── M3：樣式（最小版：選取元素後改顏色或字級，放開就是一筆修訂）──
      case 'rev.style': {
        const sel = ui.selection && engine.state.marks[ui.selection.id];
        if (!sel) { ui.message = '先選取一個元素'; break; }
        const el = engine.resolveIn(engine.workDoc(), sel.anchor);
        if (!el) { ui.message = '工作副本裡找不到這個元素'; break; }
        const cur = (el.attrs.find((a) => a.name === 'style')?.value || '').split(';').map((d) => d.split(':').map((x) => x.trim())).find(([k]) => k === data.prop)?.[1] ?? null;
        const r = dispatch('rev.propose', { summary: `${data.prop} 改成 ${data.value}`, ops: [{ op: 'set_style', target: { anchor: sel.id }, prop: data.prop, before: cur, after: data.value }] });
        const f = r.facts?.find((x) => x.type === 'rev.proposed');
        if (f) { dispatch('rev.apply', { rev: f.subject.rev }); if (engine.state.revisions[f.subject.rev]?.state === 'applied') tourDone('style'); }
        break;
      }
      case 'rev.undo': dispatch('rev.undo', {}); break;
      case 'rev.checkpoint': dispatch('rev.checkpoint', {}); break;
      case 'rev.restore': dispatch('rev.restore', { checkpoint: data.checkpoint }); if (data.checkpoint === ui.lastReload?.checkpoint) ui.lastReload = null; break;
      case 'rev.reject': dispatch('rev.reject', { rev: data.rev, reason: data.reason ?? null }); break;
      // ── M3：重新載入簡報並對版 ──
      case 'reload.preview':
        try { const { bytes: _b, ...plan } = engine.previewReload(); ui.report = plan; ui.collapsed = false; relayout(); } catch (err) { ui.message = `沒有完成：${err.message}`; }
        break;
      case 'reload.cancel': ui.report = null; break;
      case 'reload.confirm': {
        const r = dispatch('deck.reload', { confirm: true });
        const f = r.facts?.find((x) => x.type === 'deck.reloaded');
        if (f) { ui.lastReload = { checkpoint: f.data.checkpoint, to_rev: f.data.to_rev }; ui.report = null; }
        break;
      }
      case 'mark.reattach.start':
        ui.reattach = data.anchor; ui.selectMode = true;
        deckView.webContents.send('agent:select-mode', true); deckView.webContents.focus();
        break;
      case 'timeline.toggle': ui.timelineOpen = !ui.timelineOpen; break;
      // ── M4：AI ──
      case 'ai.ask': {
        // 對選取的元素發問（沒有選取時對目前這一頁）；快捷按鈕帶入輸入框裡的文字當補充
        const sel = ui.selection && engine.state.marks[ui.selection.id] ? { anchor: ui.selection.id } : {};
        const body = data.quick_action ? { quick_action: data.quick_action, custom: data.text || null } : { target_role: 'responder', text: data.text };
        if (!data.quick_action && !String(data.text || '').trim()) { ui.message = '先輸入問題'; break; }
        const turn = turnOfAsk(dispatch('ai.ask', { ...body, ...sel }));
        if (turn && !data.quick_action) qaSavable.add(turn);
        break;
      }
      case 'ai.cancel': dispatch('ai.cancel', { turn: data.turn }); break;
      case 'rev.apply': dispatch('rev.apply', { rev: data.rev }); if (engine.state.revisions[data.rev]?.state === 'applied' && engine.state.revisions[data.rev].origin === 'tool') tourDone('edit'); break;
      case 'proposal.preview': openPreview(`提案預覽（唯讀）：${data.rev}`, `${SCHEME}://deck/__proposal__.html?rev=${encodeURIComponent(data.rev)}`); break;
      case 'timeline.preview': openPreview(`時間軸預覽（唯讀）：seq ${data.seq}`, `${SCHEME}://deck/__preview__.html?seq=${Number(data.seq)}`); break;
      // ── M5：模式、放大鏡、AI 頭像、翻頁同意、示範解說、熱鍵聚焦 ──
      case 'mode.set': if (data === 'chat' && !args.agent) { ui.message = AI_OFF_TIP; break; } setMode(data); break;
      case 'search.run': runSearch(data); return;
      case 'focus.search':
        if (ui.mode === 'play') setMode('edit');
        ui.collapsed = false; relayout(); win.focus(); panelView.webContents.focus(); panelView.webContents.send('ui:focus', 'search-input');
        break;
      case 'selection.clear': ui.selection = null; deckView.webContents.send('agent:pick-menu', null); break;
      // ── docs/18：重新指定 SOT、把備份另存成原檔、回答「以哪一份為主」 ──
      case 'sot.repoint':
        dialog.showOpenDialog(win, { title: '重新指定 SOT', properties: ['openFile'], filters: [m.sot ? { name: 'PDF', extensions: ['pdf'] } : { name: 'HTML 簡報', extensions: ['html', 'htm'] }] })
          .then((r) => { if (!r.canceled && r.filePaths[0]) { try { repointSot(r.filePaths[0]); } catch (err) { ui.message = `重新指定沒有完成：${err.message}`; } pushState(); } });
        return;
      case 'sot.save_backup':
        dialog.showSaveDialog(win, { title: '把備份另存成原檔', defaultPath: path.basename(m.binding?.original ?? m.deckPath ?? 'deck.html') })
          .then((r) => { if (!r.canceled && r.filePath) { try { saveBackupAs(r.filePath); } catch (err) { ui.message = `另存沒有完成：${err.message}`; } pushState(); } });
        return;
      case 'sot.repoint.choose': try { chooseRepoint(data); } catch (err) { ui.message = `沒有完成：${err.message}`; } break;
      case 'app.home': { // 回到開始畫面（docs/14 E11）：重新啟動 app、不帶簡報與 AI，開始畫面就能重選；會議紀錄在 before-quit 收好
        const drop = new Set(['--deck', '--bot', '--agent', '--title', '--meeting']);
        const argv = process.argv.slice(1).filter((a, i, all) => !drop.has(a) && !drop.has(all[i - 1]));
        ui.homeArgs = argv;
        ui.message = '回到開始畫面…';
        if (!args.smoke) { app.relaunch({ args: argv }); app.quit(); }
        break;
      }
      case 'magnify.toggle': setMagnify(ui.magnify > 1 ? 1 : 2); break;
      case 'magnify.in': setMagnify(ui.magnify <= 1 ? 1.5 : Math.min(4, ui.magnify + 0.5)); break;
      case 'magnify.out': setMagnify(ui.magnify - 0.5 <= 1 ? 1 : ui.magnify - 0.5); break;
      case 'avatar.toggle': if (avatarWin && !avatarWin.isDestroyed()) swapFront(avatar.expanded ? 'deck' : 'assistant'); break; // 展開＝助手到前景，收起＝簡報到前景
      case 'avatar.scale': avatar.scale = Math.min(1.8, Math.max(0.8, Math.round((avatar.scale + Number(data || 0)) * 10) / 10)); break;
      case 'avatar.ask': {
        const text = String(data?.text || '').trim();
        if (!text) { ui.message = '先輸入問題'; break; }
        const sel = ui.selection && engine.state.marks[ui.selection.id] ? { anchor: ui.selection.id } : {};
        const editor = data.target_role === 'editor';
        const turn = turnOfAsk(dispatch('ai.ask', { target_role: editor ? 'editor' : 'responder', text, ...sel }));
        if (turn && !editor) qaSavable.add(turn);
        tourDone('ask');
        break;
      }
      case 'assistant.note': { // docs/21：助手的筆記模式，打重點，AI 整理成這一頁的筆記
        const text = String(data?.text || '').trim();
        if (!text) { ui.message = '先打重點'; break; }
        noteFromPoints(text);
        break;
      }
      case 'qa.save': if (engine.state.turns[data?.turn]) { const id = saveQa(data.turn); if (!id && !ui.message) ui.message = '這一輪沒有可以存的回答'; } break;
      case 'qa.unsave': {
        const id = qaSaved.get(data?.turn);
        if (id && engine.state.notes[id]?.status !== 'dropped') dispatch('note.set_status', { note: id, status: 'dropped' });
        qaSaved.delete(data?.turn);
        break;
      }
      case 'assistant.qa_autosave': qaAutoSave = !qaAutoSave; break;
      case 'nav.resolve': {
        const r = engine.resolveNavRequest(data.id, Boolean(data.approve));
        if (!r) { ui.message = '這個翻頁請求已經處理過了'; break; }
        if (r.status === 'approved') { tourDone('guide'); navigate({ to: r.to }); return; }
        break;
      }
      case 'demo.step': if (demo.on) demoStep(Number(data) || 1); break;
      case 'demo.pause': if (demo.on) { demo.paused = !demo.paused; demoShow(); } break;
      case 'voice.toggle':
        if (!voice) { ui.message = '這台電腦沒有可用的內建語音，示範解說用靜音模式（只有字幕）'; break; }
        ui.voice.on = !ui.voice.on; ui.voice.error = null;
        if (demo.on) demoShow();
        break;
      case 'transcript.generate': makeTranscript(Boolean(data?.ai)); break;
      case 'overview.toggle':
      case 'assistant.page': {
        // 簡報助手（⌘⇧H）：打開總覽並直接對目前這頁叫出環狀選單；已經在總覽裡就換成對目前頁開選單
        const assist = action === 'assistant.page';
        if (!assist || !ui.overview) { ui.overview = !ui.overview; relayout(); }
        if (ui.overview) { tourDone('overview'); overviewView.webContents.focus(); overviewView.webContents.send('ui:overview', { ...overviewState(pushSeq), resetThumbs: false, radialFor: assist ? engine.state.deck.current.index : null }); makeThumbs(); } else deckView.webContents.focus();
        break;
      }
      case 'overview.analyze': analyzePage(Number(data.page)); return;
      case 'overview.open':
        // 點縮圖：關掉總覽，翻到那一頁（單頁瀏覽，模式不變）
        ui.overview = false;
        relayout();
        navigate({ to: Number(data.to) });
        tourDone('jump');
        pushState();
        deckView.webContents.focus();
        return;
      case 'focus.ask':
        if (!args.agent) { ui.message = AI_OFF_TIP; break; }
        if (avatarWin) { setAvatar({ expanded: true, show: true }); avatarWin.focus(); avatarWin.webContents.focus(); avatarWin.webContents.send('ui:focus', 'input'); }
        else { ui.collapsed = false; relayout(); panelView.webContents.focus(); panelView.webContents.send('ui:focus', 'ai-input'); }
        break;
      case 'focus.note':
        if (ui.mode === 'play') setMode('edit');
        ui.collapsed = false; relayout(); win.focus(); panelView.webContents.focus(); panelView.webContents.send('ui:focus', 'note-input');
        break;
      // ───── M6：助手 ─────
      case 'drift.ask_ai': { // 請 AI 助手對版（E17）：助手比較來源檔與工作副本、給建議；真正換基準仍由主持人按「重新載入並對版」
        if (!args.agent) { ui.message = AI_OFF_TIP; break; }
        const dr = driftState();
        if (!dr?.sot) { ui.message = '來源檔沒有更新，不用對版'; break; }
        dispatch('ai.ask', { target_role: 'responder', text: driftPrompt(dr) });
        if (avatarWin && !avatarWin.isDestroyed()) swapFront('assistant');
        break;
      }
      case 'drift.show': // 播放工具列的「來源檔已更新」：回到原本的模式，打開對版預演
        if (ui.mode === 'play') setMode(ui.playReturn ?? 'edit');
        ui.message = '來源檔已更新：先看側欄的對版預演，或請 AI 助手對版';
        break;
      case 'window.swap': // ⌘⇧J：簡報與助手窗互換到前景（docs/14 E16）。助手窗浮在最上層，「簡報到前景」＝助手縮回頭像、焦點回投影片
        if (!avatarWin || avatarWin.isDestroyed()) { ui.message = AI_OFF_TIP; break; }
        swapFront(data === 'deck' || data === 'assistant' ? data : ui.front === 'assistant' ? 'deck' : 'assistant');
        break;
      case 'avatar.visibility': // ⌘⇧I：隨時顯示或隱藏助手窗
        if (!avatarWin || avatarWin.isDestroyed()) { ui.message = '這次沒有啟動 AI（啟動時加 --bot presenter 或 --agent）'; break; }
        // 記下使用者的意思（userHidden），不靠 isVisible()：--hidden 測試時視窗本來就不顯示
        avatar.userHidden = !avatar.userHidden;
        if (avatar.userHidden) avatarWin.hide(); else setAvatar({ expanded: true, show: true });
        break;
      case 'assistant.explain': { // ▶ 講解這頁：有逐字稿就從這頁示範解說（有語音就念），講完這頁停；沒有就請助手講（念出回答）
        if (explainBusy()) { stopExplain(); break; } // 講解中再按一次＝中止（按鈕變成「■ 中止」）
        const cur = engine.state.deck.current.index;
        if (transcriptFor(transcript, cur)?.paragraphs.length) {
          const back = ui.mode === 'demo' ? 'edit' : ui.mode;
          if (demo.on) setMode(back);
          demo.page = null;
          setMode('demo');
          demo.onlyPage = cur;
          demo.returnMode = back;
        } else if (as) {
          const sk = as.bot.skills.find((x) => x.id === 'explain-page') ?? as.bot.skills[0];
          const text = sk.prompt.replaceAll('{page}', String(cur));
          const r = dispatch('ai.ask', { target_role: 'responder', text });
          const t = !r.rejected && Object.values(engine.state.turns).filter((x) => x.prompt === text).sort((a, b) => (b.asked_seq ?? 0) - (a.asked_seq ?? 0))[0];
          if (t) as.explain = { turn: t.id, phase: 'running' };
          setAvatar({ expanded: true });
        } else ui.message = '這一頁沒有逐字稿，也沒有啟動助手';
        break;
      }
      case 'assistant.skill': {
        const sk = as?.bot.skills.find((x) => x.id === data?.id);
        if (!sk) { ui.message = `沒有這個技能 ${data?.id}`; break; }
        const turn = turnOfAsk(dispatch('ai.ask', { target_role: sk.role === 'editor' ? 'editor' : 'responder', text: sk.prompt.replaceAll('{page}', String(engine.state.deck.current.index)) }));
        if (turn && sk.role !== 'editor') qaSavable.add(turn);
        tourDone('ask');
        break;
      }
      case 'assistant.qa': // Q&A：展開助手窗、游標放進輸入框
        setAvatar({ expanded: true, show: true });
        avatarWin?.webContents.send('ui:focus', 'input');
        break;
      case 'assistant.speak_answers':
        if (!as) break;
        as.speakAnswers = !as.speakAnswers;
        if (!as.speakAnswers && !demo.on) voice?.stop();
        break;
      case 'assistant.answer_on_slide':
        if (!as) break;
        as.answerOnSlide = !as.answerOnSlide;
        if (!as.answerOnSlide && !demo.on) deckView.webContents.send('agent:demo', { keys: [], subtitle: null });
        break;
      case 'assistant.restart': restartAssistant('助手重新啟動'); break;
      case 'memory.remove': if (as && typeof data?.id === 'string') { removeMemory(as.ws.dir, data.id); ui.message = '已刪掉這一條；下一次開新的對話時，助手就不再看到它'; schedulePush(); } break;
      case 'assistant.new': restartAssistant('開新的對話', { fresh: true }); break;
      case 'assistant.init_dir':
        if (!as || !['deck_dir', 'deck_file', 'parent'].includes(data)) { ui.message = `起始目錄只能是 deck_dir、deck_file、parent`; break; }
        as.initMode = data;
        restartAssistant(`起始目錄改成 ${{ deck_dir: '簡報所在目錄', deck_file: '只有簡報檔', parent: '上一層目錄' }[data]}`);
        break;
      case 'open.deck_dir':
      case 'open.workspace': {
        const target = action === 'open.deck_dir' ? (m.deckPath ? path.dirname(m.deckPath) : null) : as?.ws.dir ?? engine.meetingDir;
        if (!target) { ui.message = '網址來源沒有本機目錄'; break; }
        if (as) as.lastOpened = target;
        if (args.smoke) ui.message = `（冒煙測試不開 Finder）${target}`; else shell.openPath(target).then((err) => { if (err) { ui.message = `開不了：${err}`; schedulePush(); } });
        break;
      }
      case 'assistant.export': {
        if (!as) { ui.message = '這次沒有啟動助手，沒有工作目錄可以匯出'; break; }
        const st = engine.state;
        const notes = Object.values(st.notes).filter(isUserNote).map((n) => ({ page: n.slide?.index ?? null, author: n.author.display, status: n.status, body: n.body }));
        const r = exportWorkspace({ ws: as.ws.dir, bot: as.bot.id, title, notes, facts: engine.log.facts.map((f) => ({ seq: f.seq, at: f.ts, type: f.type, actor: f.actor })), workCopyPath: path.join(engine.meetingDir, 'work', 'deck.html'), deckPath: as.ws.deckPath });
        as.exportDir = r.dir;
        tourDone('export');
        if (!args.smoke) shell.openPath(r.dir); // 匯出完直接打開資料夾檢視
        ui.message = `已匯出 ${r.files.length} 個檔到 ${r.dir}`;
        break;
      }
      default: ui.message = `不認得的動作 ${action}`;
    }
    pushState();
  });

  // 選單：按鍵來自 hotkeys.yaml（Mod 對應 env 的修飾鍵；Electron 用 CmdOrCtrl）
  const hk = engine.config.hotkeys?.actions ?? {};
  const accel = (id) => (typeof hk[id]?.keys === 'string' ? hk[id].keys.replace(/\bMod\b/g, 'CmdOrCtrl') : undefined);
  const NEEDS_AI = new Set(['ai_window.toggle', 'ask.quick', 'mode.chat', 'window.swap']); // AI 助手沒有啟用時停用（docs/14 E14）
  const item = (id, click) => ({ id, label: hk[id]?.label ?? id, accelerator: accel(id), click, enabled: !NEEDS_AI.has(id) || Boolean(args.agent) });
  const panelAction = (action) => () => ipcMain.emit('ui:action', { sender: panelView.webContents }, { action });
  const panelAction2 = (action, data) => () => ipcMain.emit('ui:action', { sender: panelView.webContents }, { action, data });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about' },
      ...(upd.dir ? [{ id: 'app.update_check', label: '檢查更新…', click: () => checkUpdates(true) }, { id: 'app.update_apply', label: '重新啟動並更新', enabled: Boolean(upd.ready), click: () => applyUpdate(true) }] : []),
      { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' },
    {
      label: '會議',
      submenu: [
        item('app.home', panelAction('app.home')),
        item('window.swap', panelAction('window.swap')),
        item('search.quick', panelAction('focus.search')),
        { type: 'separator' },
        item('assistant.toggle', panelAction('assistant.toggle')),
        item('ai_window.toggle', panelAction('avatar.visibility')),
        item('ask.quick', panelAction('focus.ask')),
        item('note.quick', panelAction('focus.note')),
        item('mark.select_mode', panelAction('select.toggle')),
        item('notes.drawer_toggle', panelAction('drawer.toggle')),
        item('notes.overview', panelAction('overview.toggle')),
        item('assistant.page', panelAction('assistant.page')),
        item('pins.toggle', panelAction('pins.toggle')),
        item('presentation.fullscreen', panelAction('fullscreen.toggle')),
        { id: 'sot.repoint', label: '重新指定 SOT…', click: panelAction('sot.repoint'), enabled: Boolean(m.deckPath) },
        { type: 'separator' },
        item('mode.edit', panelAction2('mode.set', 'edit')),
        item('mode.play', panelAction2('mode.set', 'play')),
        item('mode.script', panelAction2('mode.set', 'script')),
        item('mode.demo', panelAction2('mode.set', 'demo')),
        item('mode.chat', panelAction2('mode.set', 'chat')),
        item('assistant.explain', panelAction('assistant.explain')),
        item('demo.pause', panelAction('demo.pause')),
        item('demo.voice', panelAction('voice.toggle')),
        { type: 'separator' },
        item('magnifier.toggle', panelAction('magnify.toggle')),
        item('magnifier.in', panelAction('magnify.in')),
        item('magnifier.out', panelAction('magnify.out')),
        item('ai_window.text_bigger', panelAction2('avatar.scale', 0.1)),
        item('ai_window.text_smaller', panelAction2('avatar.scale', -0.1)),
        { type: 'separator' },
        { label: '開發者工具（投影片）', click: () => deckView.webContents.openDevTools({ mode: 'detach' }) },
        ...(dbg ? [{ label: 'Debug 主控台', accelerator: 'CmdOrCtrl+Alt+D', click: openDebugConsole }] : []),
      ],
    },
  ]));

  // M6：scope 為 global 的熱鍵向作業系統註冊（app 不在前景也有效）：叫出時先把視窗帶到前面。冒煙測試不註冊，避免搶走使用者的按鍵
  const globalClicks = {
    'assistant.toggle': () => { ui.collapsed = !ui.collapsed; if (ui.mode === 'play' && !ui.collapsed) setMode('edit'); relayout(); pushState(); },
    'ai_window.toggle': panelAction('avatar.visibility'), 'ask.quick': panelAction('focus.ask'), 'note.quick': panelAction('focus.note'),
  };
  ui.globalKeys = [];
  if (!args.smoke) {
    for (const [id, h] of Object.entries(hk)) {
      if (h.scope !== 'global' || !globalClicks[id] || !accel(id)) continue;
      const okReg = globalShortcut.register(accel(id), () => { if (!win.isVisible() || win.isMinimized()) win.show(); globalClicks[id](); });
      ui.globalKeys.push({ id, keys: accel(id), ok: okReg });
      if (!okReg) console.log(`MeetingWithAI：全域熱鍵 ${accel(id)}（${h.label}）註冊不成功，可能被別的 app 佔用；app 在前景時仍可用`);
    }
    if (ui.globalKeys.length) console.log(`MeetingWithAI：全域熱鍵 ${ui.globalKeys.map((g) => `${g.keys}${g.ok ? '' : '（未註冊）'}`).join('、')}`);
    app.on('will-quit', () => globalShortcut.unregisterAll());
  }

  relayout();
  await panelView.webContents.loadFile(path.join(HERE, 'src', 'panel.html'));
  await playbarView.webContents.loadFile(path.join(HERE, 'src', 'playbar.html'));
  relayout();
  if (avatarWin) await avatarWin.webContents.loadFile(path.join(HERE, 'src', 'avatar.html'));
  await overviewView.webContents.loadFile(path.join(HERE, 'src', 'overview.html'));
  await deckView.webContents.loadURL(WORK_URL);
  if (ui.mode !== 'edit') setMode(ui.mode);
  timings.deck_page_loaded = Math.round(performance.now() - T0);
  pushState();
  console.log(`MeetingWithAI：會議目錄 ${engine.meetingDir}`);

  app.on('before-quit', () => { try { engine.stop(); } catch { /* 已停止 */ } });
  win.on('closed', () => app.quit());
  dbgTargets.deck = deckView.webContents; dbgTargets.panel = panelView.webContents;

  const getPreviewWin = () => previewWin;
  const sync = { pushSeq: () => pushSeq, deckSettled: () => deckLoads.done === deckLoads.wanted, driftState: () => driftState(), mappingFile: () => proj?.file ?? null };
  if (args.smoke) {
    const run = args.smokePlan === 'reload' ? runSmokeReload : args.smokePlan === 'steps' ? runSmokeSteps : runSmoke;
    run({ engine, win, deckView, panelView, ui, relayout, pushState, deckPath: m.deckPath, getPreviewWin, profile, sync, m5: { sotKit: { repoint: repointSot, saveBackupAs, binding: sotBinding, original: () => m.sot?.path ?? m.deckPath, settled: () => m.reimporting ?? Promise.resolve() }, playbarView, avatarWin, avatar, demo, voice, overviewView, thumbCache, pushSeq: () => pushSeq, assistant: () => as, assistantInfo, pastHistory, pushState, memoReady: () => { const k = `${engine.state.deck.rev}:${engine.state.deck.current.index}`; return memoCache.has(k) && memoCache.get(k) !== null; } } }).catch((e) => fail(`冒煙測試失敗：${e.stack || e.message}`));
  }
}

// ───────────── 冒煙測試共用：等明確條件，不用固定毫秒 ─────────────
// M3C：冒煙流程原本在每個動作之後固定等 150～500 毫秒再讀畫面；高負載（verify 同時跑多支測試）下畫面還沒更新就被讀到。
// 改成等三種明確條件：引擎狀態（事實、筆數、目前頁）、投影片頁面（最後一次要求的重新載入完成、page-agent 看到的頁）、
// 側欄（畫完的序號追上 main 最後送出的序號）。等不到就以「等不到：…」失敗，不會無限等。
// 冒煙劇本每一步最多等多久；真 Claude 的冒煙（tools/ai-smoke-note.mjs）一輪可能超過 15 秒，用 MWAI_SMOKE_LIMIT_MS 放寬
const SMOKE_LIMIT_MS = Number(process.env.MWAI_SMOKE_LIMIT_MS) || 15000;
function smokeKit({ engine, deckView, panelView, sync }) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const POLL = Number(process.env.MWAI_SMOKE_POLL_MS) || 50;
  const until = async (fn, what, ms = SMOKE_LIMIT_MS) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error(`等不到：${what}`); await wait(POLL); } };
  // 只等、不中止：等不到時照樣往下記錄實際值，交給測試的斷言判斷（用在「要量的就是會不會一致」的步驟）
  const settleOrRecord = async (fn, what, ms = 5000) => { try { await until(fn, what, ms); return null; } catch (e) { return e.message; } };
  const deckJs = (code) => deckView.webContents.executeJavaScript(code);
  const panelJs = (code) => panelView.webContents.executeJavaScript(code);
  const probe = () => probeAgent(deckView);
  const pageReady = (what) => until(async () => { try { return await deckJs("document.readyState === 'complete'"); } catch { return false; } }, `投影片頁面載入（${what}）`);
  const panelSynced = async (what) => {
    const want = sync.pushSeq();
    await until(async () => { const [a, b, c] = await panelJs('[Number(document.body.dataset.stateSeq || 0), Number(document.body.dataset.m3Seq || 0), Number(document.body.dataset.aiSeq || 0)]'); return a >= want && b >= want && c >= want; }, `側欄畫出最新狀態（${what}）`);
  };
  // 投影片頁面：最後一次要求的重新載入完成、文件載入完成、page-agent 已初始化且（有分頁時）看得到引擎的目前頁
  const deckSettled = async (what) => {
    await until(() => sync.deckSettled(), `投影片重新載入（${what}）`);
    await pageReady(what);
    await until(async () => { const p = await probe(); return p.ready && (p.visible === null || p.visible === engine.state.deck.current.index); }, `畫面停在第 ${engine.state.deck.current.index} 頁（${what}）`);
  };
  return { wait, until, settleOrRecord, deckJs, panelJs, probe, pageReady, panelSynced, deckSettled };
}

// ───────────── 冒煙測試（--smoke <結果檔>）─────────────
// 以真的輸入事件操作視窗：按兩次 →、進選取模式、點目標文字、在小助手寫筆記；量元素與側欄的實際外框；結束。
// 兩種計畫：stage（stage-hash 樣本，點表格裡的「逾期 12 件」）、long（長文件樣本，點 shadow DOM 裡的「p95 480 ms」）。
const SMOKE_PLANS = {
  stage: { text: '逾期 12 件', note: '冒煙測試：這個 12 件有包含上週延到這週的嗎？' },
  long: { text: 'p95 480 ms', note: '冒煙測試：p95 的量測區間要註明。' },
};
async function runSmoke({ engine, win, deckView, panelView, ui, relayout, pushState, sync }) {
  const { wait, until, deckJs, panelJs, probe, panelSynced, deckSettled } = smokeKit({ engine, deckView, panelView, sync });
  const askRect = (q) => new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    ipcMain.once(`agent:rect:${reqId}`, (_e, r) => resolve(r));
    deckView.webContents.send('agent:rect', { reqId, ...q });
  });
  const timer = setTimeout(() => fail('冒煙測試超過 30 秒沒有完成'), 30000);
  await deckSettled('開始');
  await panelSynced('開始');
  const plan = SMOKE_PLANS[args.smokePlan || 'stage'];
  // 目前看到的是第幾頁：投影片看 .stage.active；長文件看哪一個標題最靠近視窗頂端
  const activeStage = () => deckJs(`(() => {
    const st = [...document.querySelectorAll('#deck > .stage')];
    if (st.length) return st.findIndex((s) => s.classList.contains('active')) + 1;
    const hs = [...document.querySelectorAll('main h1, main h2')];
    let best = 0; hs.forEach((h, i) => { if (h.getBoundingClientRect().top <= 2) best = i; });
    return best + 1;
  })()`);
  const result = { ok: true, steps: [] };
  result.steps.push({ step: 'loaded', active_stage: await activeStage() });

  deckView.webContents.focus();
  for (let i = 0; i < 2; i++) {
    const from = engine.state.deck.current.index;
    deckView.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    deckView.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
    // 等引擎換頁，再等畫面（活動頁或最靠近頂端的標題）到同一頁
    await until(() => engine.state.deck.current.index !== from, `按 → 之後引擎換頁（第 ${i + 1} 下）`);
    await until(async () => (await activeStage()) === engine.state.deck.current.index, `按 → 之後畫面換到第 ${engine.state.deck.current.index} 頁`);
  }
  result.steps.push({ step: 'navigate', active_stage: await activeStage(), engine_current: engine.state.deck.current.index });

  // 「現在是誰在說」切到第一位與會者，接下來的標記與筆記算在他名下
  const speaker = await panelJs("(() => { const s = document.getElementById('speaker'); if (s.options.length < 2) return null; s.value = s.options[1].value; s.dispatchEvent(new Event('change')); return s.value; })()");
  if (speaker) await until(() => ui.speaker === speaker, '切換「現在是誰在說」');
  await panelJs("document.getElementById('btn-select').click()");
  await until(async () => (await probe()).select_mode, '進入選取模式');
  const target = await askRect({ slide: 3, text: plan.text, nth: 0 });
  if (!target) throw new Error(`第 3 頁找不到「${plan.text}」的外框`);
  const cx = Math.round(target.x + target.w / 2);
  const cy = Math.round(target.y + target.h / 2);
  deckView.webContents.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
  deckView.webContents.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
  deckView.webContents.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
  await until(() => Object.keys(engine.state.marks).length > 0 || ui.message, '標記');
  await panelSynced('標記');
  result.steps.push({ step: 'mark', marks: Object.keys(engine.state.marks).length, assistant_collapsed: ui.collapsed });

  await panelJs(`(() => { const t = document.getElementById('note-input'); t.value = ${JSON.stringify(plan.note)}; document.getElementById('btn-note').click(); })()`);
  await until(() => Object.keys(engine.state.notes).length > 0 || ui.message, '筆記');
  result.steps.push({ step: 'note', notes: Object.keys(engine.state.notes).length });

  // 實際外框：元素（換算成視窗座標）與側欄不相交
  const l = relayout();
  const after = await askRect({ slide: 3, text: plan.text, nth: 0 });
  const db = deckView.getBounds();
  const pb = panelView.getBounds();
  const elWin = { x: db.x + after.x, y: db.y + after.y, w: after.w, h: after.h };
  const panelRect = { x: pb.x, y: pb.y, w: pb.width, h: pb.height };
  result.geometry = { element: elWin, deck: { x: db.x, y: db.y, w: db.width, h: db.height }, panel: panelRect, layout: l, element_intersects_panel: intersects(elWin, panelRect) };
  result.pin_count = await deckJs("document.querySelector('mwai-overlay') ? 1 : 0");
  // 附屬檔：相對路徑從簡報目錄讀；編碼過的 .. 也不能讀到簡報目錄以外
  result.assets = await deckJs(`(async () => {
    const get = async (u) => { try { const r = await fetch(u); return { status: r.status, text: r.ok ? await r.text() : null }; } catch (e) { return { status: 0, error: String(e) }; } };
    // 瀏覽器會先把 %2e%2e 正規化掉；編碼過的斜線（..%2f）才會原樣送到 handler，是真正要擋的寫法
    return { probe: await get('assets/probe.txt'), escape: await get('..%2fsecret.txt') };
  })()`);
  result.meeting_dir = engine.meetingDir;
  if (args.screenshot) {
    // 打開筆記抽屜再截圖：投影片與側欄各一張
    ui.drawerOpen = true;
    relayout();
    pushState();
    await panelSynced('打開筆記抽屜');
    fs.mkdirSync(args.screenshot, { recursive: true });
    fs.writeFileSync(path.join(args.screenshot, 'deck.png'), (await deckView.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(args.screenshot, 'panel.png'), (await panelView.webContents.capturePage()).toPNG());
  }
  clearTimeout(timer);
  fs.writeFileSync(args.smoke, JSON.stringify(result, null, 2));
  win.close();
}

// ───────────── 冒煙測試：對版（--smoke-plan reload --deck-update <新版>）─────────────
// 以真的鍵盤與滑鼠事件標記三個元素、把第一個標成紅色；用新版覆蓋來源檔；等監看發現；
// 在側欄按「重新載入簡報並對版」看預演報告、按「確認載入新版」；量頁面上的實際狀態；打開時間軸預覽；最後「還原這次載入」。
async function runSmokeReload({ engine, win, deckView, panelView, deckPath, getPreviewWin, ui, sync }) {
  // M3C：每一步都等明確的條件（見 smokeKit），之後才讀畫面
  const { until: untilKit, deckJs, panelJs, probe, panelSynced, deckSettled } = smokeKit({ engine, deckView, panelView, sync });
  const until = (fn, _ms, what) => untilKit(fn, what);
  const LIMIT = SMOKE_LIMIT_MS;
  const click = (id) => panelJs(`document.getElementById(${JSON.stringify(id)}).click()`);
  const askRect = (q) => new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    ipcMain.once(`agent:rect:${reqId}`, (_e, r) => resolve(r));
    deckView.webContents.send('agent:rect', { reqId, ...q });
  });
  // 按鍵翻頁：每按一下都等引擎與畫面都到下一頁
  const key = async (code, times) => {
    for (let i = 0; i < times; i++) {
      const from = engine.state.deck.current.index;
      deckView.webContents.focus();
      deckView.webContents.sendInputEvent({ type: 'keyDown', keyCode: code });
      deckView.webContents.sendInputEvent({ type: 'keyUp', keyCode: code });
      await until(() => engine.state.deck.current.index !== from, LIMIT, `按 ${code} 之後引擎換頁`);
      await until(async () => (await probe()).visible === engine.state.deck.current.index, LIMIT, `按 ${code} 之後畫面換到第 ${engine.state.deck.current.index} 頁`);
    }
  };
  const markText = async (slide, text) => {
    await click('btn-select');
    // M3B：等 page-agent 真的進了選取模式再點
    await until(async () => (await probe()).select_mode, LIMIT, '進入選取模式');
    const r = await askRect({ slide, text, nth: 0 });
    if (!r || !(r.w > 0 && r.h > 0)) throw new Error(`第 ${slide} 頁「${text}」沒有可點的外框：${JSON.stringify(r)}`);
    const x = Math.round(r.x + r.w / 2);
    const y = Math.round(r.y + r.h / 2);
    const n0 = Object.keys(engine.state.marks).length;
    deckView.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    deckView.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    deckView.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    // M3B：等到標記真的建立再繼續
    try { await until(() => Object.keys(engine.state.marks).length > n0, LIMIT, `標記「${text}」`); } catch (e) {
      throw new Error(`${e.message}；引擎第 ${engine.state.deck.current.index} 頁、訊息「${ui.message}」、page-agent ${JSON.stringify(await probe())}、外框 ${JSON.stringify(r)}`);
    }
    // 點完之後 page-agent 自己離開選取模式；等它離開，下一次按「選取元素」才是重新進入
    await until(async () => !(await probe()).select_mode, LIMIT, '離開選取模式');
  };
  // 頁面上（live DOM）某段文字所在格子的計算顏色
  const liveColor = (text) => deckJs(`(() => { const el = [...document.querySelectorAll('td,li,p')].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); return el ? getComputedStyle(el).color : null; })()`);
  const hasNewColumn = () => deckJs("[...document.querySelectorAll('th')].some((t) => t.textContent.trim() === '上週')");
  const timer = setTimeout(() => fail('對版冒煙測試超過 45 秒沒有完成'), 45000);
  const result = { ok: true, steps: [] };
  await deckSettled('開始');
  await panelSynced('開始');

  await key('Right', 2);
  await markText(3, '逾期 12 件');
  await click('btn-style-red');
  await until(() => Object.keys(engine.state.revisions).length > 0, LIMIT, '標成紅色的修訂');
  await deckSettled('標成紅色');
  await markText(3, '完成 31 件');
  await key('Right', 4);
  await markText(7, '測試通過率 92%');
  result.steps.push({ step: 'marked', marks: Object.keys(engine.state.marks).length, revisions: Object.keys(engine.state.revisions).length, current: engine.state.deck.current.index, red_before: await liveColor('逾期 12 件') });

  // 來源被重新產生：只通知、不自動載入
  fs.copyFileSync(args.deckUpdate, deckPath);
  await until(() => engine.state.deck.seen_sha256 !== engine.state.deck.sha256, LIMIT, '監看發現來源檔更新');
  await panelSynced('來源檔更新');
  const mapping = () => (sync.mappingFile() ? JSON.parse(fs.readFileSync(sync.mappingFile(), 'utf8')).mapping ?? null : null);
  result.steps.push({ step: 'drift', when: 'source_changed', drift: sync.driftState()?.state, banner: await panelJs("!document.getElementById('drift-banner').hidden"), rail: await panelJs("!document.getElementById('rail-drift').hidden"), text: await panelJs("document.getElementById('drift-text').textContent"), mapping: mapping()?.drift ?? null });
  result.steps.push({ step: 'source_changed', deck_rev: engine.state.deck.rev, notice_visible: await panelJs("!document.getElementById('reload-notice').hidden"), reloaded_facts: engine.log.facts.filter((f) => f.type === 'deck.reloaded').length });

  await click('btn-reload-preview');
  await until(() => Boolean(ui.report) || ui.message, LIMIT, '預演報告');
  await panelSynced('預演報告');
  const badges = await panelJs("Object.fromEntries([...document.querySelectorAll('#reload-report [data-part]')].map((b) => [b.dataset.part, Number(b.textContent)]))");
  const rows = await panelJs("[...document.querySelectorAll('#report-rows li')].map((li) => ({ mark: li.dataset.mark || null, rev: li.dataset.rev || null, status: li.dataset.status || li.dataset.decision, text: li.textContent }))");
  result.steps.push({ step: 'dry_run', report_visible: await panelJs("!document.getElementById('reload-report').hidden"), badges, rows, conservation: await panelJs("document.getElementById('report-conservation').textContent"), reloaded_facts: engine.log.facts.filter((f) => f.type === 'deck.reloaded').length });

  await click('btn-reload-confirm');
  await until(() => engine.log.facts.some((f) => f.type === 'deck.reloaded') || (ui.message && !ui.report), LIMIT, '確認載入');
  await deckSettled('確認載入');
  await panelSynced('確認載入');
  result.steps.push({ step: 'drift', when: 'reloaded', drift: sync.driftState()?.state, banner: await panelJs("!document.getElementById('drift-banner').hidden"), rail: await panelJs("!document.getElementById('rail-drift').hidden"), mapping: mapping()?.drift ?? null, mapping_sha: mapping()?.source_sha256 === engine.state.deck.seen_sha256 });
  result.steps.push({
    step: 'reload',
    deck_rev: engine.state.deck.rev,
    has_new_column: await hasNewColumn(),
    red_after: await liveColor('逾期 12 件'),
    pending_badge: await panelJs("Number(document.getElementById('pending-badge').textContent)"),
    pending_rows: await panelJs("[...document.querySelectorAll('#pending-rows li')].map((li) => li.dataset.pending)"),
  });

  // 時間軸：列出 checkpoint；預覽載入前的那一刻（另一個唯讀視窗），正在投影的畫面不動
  await click('btn-timeline');
  await until(() => ui.timelineOpen, LIMIT, '打開時間軸');
  await panelSynced('時間軸');
  const tl = await panelJs("[...document.querySelectorAll('#timeline-rows li')].map((li) => ({ seq: Number(li.dataset.seq), type: li.dataset.type }))");
  const cp = tl.find((x) => x.type === 'rev.checkpointed');
  if (!cp) throw new Error('時間軸上沒有 checkpoint');
  await panelJs(`document.querySelector('#timeline-rows li[data-seq="${cp.seq}"] button[data-act="preview"]').click()`);
  await until(() => getPreviewWin() && !getPreviewWin().webContents.isLoading() && getPreviewWin().webContents.getURL().includes('__preview__'), LIMIT, '時間軸預覽視窗');
  const previewHtml = await deckJs(`fetch('${SCHEME}://deck/__preview__.html?seq=${cp.seq}').then((r) => r.text())`);
  await deckSettled('時間軸預覽');
  result.steps.push({
    step: 'timeline',
    rows: tl.length,
    checkpoint_seq: cp.seq,
    preview_url: getPreviewWin().webContents.getURL(),
    preview_has_old_text: previewHtml.includes('完成 31 件') && !previewHtml.includes('上週'),
    main_still_new: await hasNewColumn(),
  });

  // 還原這次載入
  const restored0 = engine.log.facts.filter((f) => f.type === 'rev.restored').length;
  await click('btn-reload-undo');
  await until(() => engine.log.facts.filter((f) => f.type === 'rev.restored').length > restored0 || ui.message, LIMIT, '還原這次載入');
  await deckSettled('還原這次載入');
  result.steps.push({ step: 'undo_reload', deck_rev: engine.state.deck.rev, has_new_column: await hasNewColumn(), red: await liveColor('逾期 12 件') });

  result.meeting_dir = engine.meetingDir;
  clearTimeout(timer);
  fs.writeFileSync(args.smoke, JSON.stringify(result, null, 2));
  getPreviewWin()?.destroy();
  win.close();
}

// ───────────── M5 的冒煙步驟 ─────────────
async function m5Step(s, { engine, deckView, panelView, ui, kit, probe, snap, pagesAgree, getPreviewWin, m5 }) {
  const { until, panelJs, panelSynced, deckSettled, settleOrRecord } = kit;
  const av = m5.avatarWin;
  const avatarJs = (code) => av.webContents.executeJavaScript(code);
  const avatarSynced = async (what) => { const want = m5.pushSeq(); await until(async () => Number(await avatarJs('document.body.dataset.avatarSeq || 0')) >= want, `AI 視窗畫出最新狀態（${what}）`); };
  const emit = (action, data) => ipcMain.emit('ui:action', { sender: panelView.webContents }, { action, data });
  const bounds = () => ({ deck: deckView.getBounds(), panel: panelView.getBounds(), panel_visible: panelView.getVisible?.() ?? null });
  if (s.mode) {
    const visible = panelView.getVisible?.() !== false && panelView.getBounds().width > 40;
    if (visible) await panelJs(`document.querySelector('#modes button[data-mode="${s.mode}"]').click()`); else emit('mode.set', s.mode);
    await until(() => ui.mode === s.mode, 'mode 切換');
    await panelSynced(`mode ${s.mode}`);
    if (s.mode !== 'demo') await until(async () => (await probe()).subtitle === null, '字幕收掉');
    return { step: 'mode', mode: ui.mode, ...bounds(), avatar_visible: av ? av.isVisible() : null, script_visible: await panelJs("!document.getElementById('script').hidden"), ...(await snap()) };
  }
  if (s.script) {
    await panelSynced('逐字稿');
    // 備忘錄從頁面非同步讀回來：等它真的讀回來（不能只看側欄有字——「這一頁沒有備忘錄」的預設字也有字，會在讀回來之前就成立）
    const unsettled = await settleOrRecord(() => m5.memoReady(), '備忘錄');
    m5.pushState();
    await until(async () => Number(await panelJs('document.body.dataset.scriptSeq || 0')) >= m5.pushSeq(), '側欄畫出讀回來的備忘錄');
    return { step: 'script', ...(unsettled ? { unsettled } : {}), transcript: await panelJs("document.getElementById('script-transcript').innerText"), memo: await panelJs("document.getElementById('script-memo').textContent"), panel_width: panelView.getBounds().width, ...(await snap()) };
  }
  if (s.magnify) {
    emit(`magnify.${s.magnify}`);
    await until(async () => (await probe()).magnify === ui.magnify, '放大鏡倍率');
    const p = await probe();
    return { step: 'magnify', action: s.magnify, level: ui.magnify, agent_level: p.magnify, transform: p.transform, pins_drawn: p.pins_drawn };
  }
  // { "tour": true }：記下示範導覽（docs/14）與側欄畫出來的樣子
  if (s.tour) {
    m5.pushState();
    await until(async () => Number(await panelJs('document.body.dataset.stateSeq || 0')) >= m5.pushSeq(), '側欄畫出導覽');
    return {
      step: 'tour', tour: JSON.parse(JSON.stringify(ui.tour)), collapsed: ui.collapsed, home_args: ui.homeArgs ?? null, message: ui.message, started: args.started ?? null, past: m5.pastHistory?.() ?? null, info: m5.assistantInfo(),
      panel: await panelJs("document.getElementById('tour').hidden ? null : document.getElementById('tour').innerText"), ...(await snap()),
    };
  }
  if (s.chat) {
    const c = s.chat;
    const turnsBefore = Object.keys(engine.state.turns).length;
    if (c.speak !== undefined && Boolean(m5.assistant()?.speakAnswers) !== c.speak) { await panelJs("document.getElementById('chk-chat-speak').click()"); await until(() => Boolean(m5.assistant()?.speakAnswers) === c.speak, '切換回答念出來'); }
    if (c.role) await panelJs(`document.querySelector('input[name="chat-role"][value="${c.role}"]').click()`);
    if (c.select) await panelJs(`(() => { const e = document.getElementById('sel-init-dir'); e.value = ${JSON.stringify(c.select)}; e.dispatchEvent(new Event('change')); })()`);
    if (c.click) await panelJs(`document.getElementById(${JSON.stringify(c.click)}).click()`);
    // { act: { consent: 'approve'|'decline' } } 或 { act: { proposal: 'accept'|'reject' } }：按對話模式裡第一筆等人確認的按鈕
    if (c.act) {
      const [kind, act] = Object.entries(c.act)[0];
      // optional：真 AI 不一定會提出翻頁或修改；等不到就記成 none、照常往下（真 AI 實測用）
      const appeared = await until(async () => (await panelJs(`document.querySelectorAll('#chat-${kind}s li').length`)) > 0, `對話模式出現等人確認的${kind}`, c.optional ? 30000 : undefined).then(() => true, (e) => { if (c.optional) return false; throw e; });
      if (!appeared) return { step: 'chat', act: c.act, appeared: false, thread: [], info: m5.assistantInfo(), ...(await snap()) };
      await panelJs(`document.querySelector('#chat-${kind}s li button[data-act="${act}"]').click()`);
      if (kind === 'consent') await until(() => engine.pendingNavRequests().length === 0, '翻頁請求處理完');
      if (kind === 'consent' && act === 'approve') await until(async () => (await probe()).visible === engine.state.deck.current.index, '畫面翻到 AI 請求的那一頁');
      if (kind === 'proposal') await until(() => !Object.values(engine.state.revisions).some((r) => r.state === 'proposed'), '提案處理完');
      if (kind === 'proposal') await deckSettled(`對話模式 ${act}`);
    }
    if (c.ask !== undefined) {
      await panelJs(`(() => { document.getElementById('chat-input').value = ${JSON.stringify(c.ask)}; document.getElementById('btn-chat-send').click(); })()`);
      await until(() => Object.keys(engine.state.turns).length > turnsBefore, '送出提問', 15000);
      await until(() => !Object.values(engine.state.turns).some((t) => t.status === 'running'), '這一輪結束', 60000);
    }
    if (c.until?.startsWith('mode:')) await until(() => ui.mode === c.until.slice(5), `回到 ${c.until}`, 60000);
    // A6：記下見過的 agent 行程；按重新啟動之後，在 app 還開著的時候確認它們都結束了（等最多 4 秒）
    const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    m5.seenPids ??= new Set();
    for (const p of m5.assistantInfo()?.processes ?? []) if (p.pid) m5.seenPids.add(p.pid);
    if (c.click === 'btn-chat-restart') await until(() => ![...m5.seenPids].some(isAlive), '重新啟動後舊的 agent 行程結束', 4000);
    m5.pushState(); // 回合結束的推送是延後 30 ms 合併的：先推一次，再等畫面畫到這一次
    await until(async () => Number(await panelJs('document.body.dataset.chatSeq || 0')) >= m5.pushSeq(), '對話模式畫出最新狀態');
    return {
      step: 'chat', mode: ui.mode, message: ui.message, info: m5.assistantInfo(), seen_pids: [...m5.seenPids], alive_pids: [...m5.seenPids].filter(isAlive), demo: { on: m5.demo.on, onlyPage: m5.demo.onlyPage },
      spoken: m5.assistant()?.spoken?.slice() ?? [], speak_answers: Boolean(m5.assistant()?.speakAnswers), speak_box: await panelJs("!document.getElementById('chk-chat-speak').parentElement.hidden && document.getElementById('chk-chat-speak').checked"),
      chat_visible: await panelJs("!document.getElementById('chat').hidden"),
      thread: await panelJs("[...document.querySelectorAll('#chat-thread li')].map((li) => ({ cls: li.className, text: li.innerText }))"),
      info_text: await panelJs("document.getElementById('chat-info').textContent"),
      ...(await snap()),
    };
  }
  if (s.rail) {
    const rail = await panelJs("[...document.querySelectorAll('#rail button')].filter((b) => b.offsetWidth > 0).map((b) => ({ act: b.dataset.rail, text: b.textContent, title: b.title }))");
    await panelJs(`document.querySelector('#rail button[data-rail="${s.rail}"]').click()`);
    if (s.rail.startsWith('mode.')) await until(() => ui.mode === s.rail.slice(5), `切到 ${s.rail}`);
    if (s.rail === 'mode.play') await until(async () => Boolean((await probe()).hint), '純播放的提示');
    return { step: 'rail', rail, mode: ui.mode, hint: (await probe()).hint, panel_width: panelView.getBounds().width, ...(await snap()) };
  }
  if (s.overview) {
    const ov = m5.overviewView;
    const ovJs = (code) => ov.webContents.executeJavaScript(code);
    if ((s.overview === 'open') !== Boolean(ui.overview)) await panelJs("document.getElementById('btn-overview').click()");
    await until(() => Boolean(ui.overview) === (s.overview === 'open'), '筆記總覽開關');
    if (s.overview === 'close') return { step: 'overview', open: false, ...(await snap()) };
    const n = engine.state.deck.slide_count;
    await until(async () => Number(await ovJs('document.body.dataset.thumbs || 0')) >= n, `${n} 張縮圖產生完`, 60000);
    await until(async () => Number(await ovJs('document.body.dataset.overviewSeq || 0')) >= m5.pushSeq(), '總覽畫出最新狀態');
    const thumbs = [...m5.thumbCache.entries()].filter(([k]) => k.startsWith(`${engine.state.deck.rev}:`)).map(([, v]) => crypto.createHash('sha256').update(v).digest('hex').slice(0, 12));
    return {
      step: 'overview', open: true, bounds: ov.getBounds(), visible: ov.getVisible?.() ?? null,
      cards: await ovJs("[...document.querySelectorAll('.card')].map((c) => ({ page: Number(c.dataset.page), notes: [...c.querySelectorAll('.notes li')].map((li) => li.innerText), count: c.querySelector('.thumb .count')?.textContent ?? null, img: Boolean(c.querySelector('.thumb img')), current: c.classList.contains('current') }))"),
      summary: await ovJs("document.getElementById('summary').textContent"), thumbs_distinct: new Set(thumbs).size, thumbs: thumbs.length, ...(await snap()),
    };
  }
  if (s.overview_radial) {
    const ov = m5.overviewView;
    const ovJs = (code) => ov.webContents.executeJavaScript(code);
    const { page, choice, via } = s.overview_radial;
    if (via === 'assistant') {
      // 從 app 直接叫出簡報助手（側欄按鈕，等同 ⌘⇧H）：環狀選單開在目前頁
      await panelJs("document.getElementById('btn-assistant').click()");
      await until(async () => ui.overview && (await ovJs("!document.getElementById('radial').hidden && document.querySelector('#radial .hub')?.textContent")) === String(page), `簡報助手對第 ${page} 頁開選單`);
    } else await ovJs(`document.querySelector('.card[data-page="${page}"] .thumb').click()`);
    const spokes = await ovJs("[...document.querySelectorAll('#radial .spoke')].map((b) => b.dataset.act + ':' + b.textContent)");
    const radialVisible = await ovJs("!document.getElementById('radial').hidden");
    await ovJs(`document.querySelector('#radial .spoke[data-act="${choice}"]').click()`);
    if (choice === 'open') {
      await until(() => !ui.overview && engine.state.deck.current.index === page, `回到第 ${page} 頁`);
      await until(async () => (await probe()).visible === page, `畫面在第 ${page} 頁`);
      return { step: 'overview_radial', choice, spokes, radial_visible: radialVisible, overview_open: ui.overview, overview_bounds: ov.getBounds(), ...(await snap()) };
    }
    if (choice !== 'transcript') await until(async () => Number(await ovJs('document.body.dataset.analyzed || 0')) === page, `第 ${page} 頁分析完`, 30000);
    await until(async () => !(await ovJs("document.getElementById('detail-body').innerText")).startsWith('分析中'), '詳細面板畫完');
    return {
      step: 'overview_radial', choice, spokes, radial_visible: radialVisible,
      detail_title: await ovJs("document.getElementById('detail-title').textContent"),
      detail_text: await ovJs("document.getElementById('detail-body').innerText"),
      mind_nodes: await ovJs("Number(document.querySelector('#detail svg.mind')?.dataset.nodes || 0)"),
      mind_labels: await ovJs("[...document.querySelectorAll('#detail svg.mind text')].map((t) => t.firstChild?.textContent ?? '')"),
      source: await ovJs("document.querySelector('#detail pre.source')?.textContent ?? null"),
      ...(await snap()),
    };
  }
  if (s.gen_transcript) {
    await panelJs(`document.getElementById(${JSON.stringify(s.gen_transcript === 'ai' ? 'btn-gen-ai' : 'btn-gen-draft')}).click()`);
    await until(() => ui.gen && !ui.gen.running, '逐字稿產生完', 120000);
    await panelSynced('逐字稿產生完');
    return { step: 'gen_transcript', gen: ui.gen, message: ui.message, source: await panelJs("document.getElementById('script-source').textContent"), transcript: await panelJs("document.getElementById('script-transcript').innerText"), ...(await snap()) };
  }
  if (s.demo_auto) {
    const before = { page: m5.demo.page, para: m5.demo.para };
    await until(() => m5.demo.page !== before.page || m5.demo.para !== before.para, '示範自己換到下一段');
    await until(async () => { const p = await probe(); return p.subtitle && p.subtitle.includes(`${m5.demo.para + 1} / `); }, '字幕畫出新的一段');
    const p = await probe();
    return { step: 'demo_auto', from: before, demo: { page: m5.demo.page, para: m5.demo.para }, subtitle: p.subtitle, voice: { ...ui.voice }, spoken: m5.voice?.spoken?.slice() ?? null, message: ui.message, ...(await snap()) };
  }
  if (s.demo_run) {
    // 不按鍵，讓示範自己從目前這一段一路講到最後一頁講完（停在最後一段、標暫停）。每次畫上字幕都記一筆（demo.trace），
    // 所以就算語音很快、輪詢跟不上，也不會漏記段落或換頁
    const t0 = Date.now();
    m5.demo.trace = [];
    if (!m5.demo.on) emit('mode.set', 'demo'); // 從編輯模式切進示範：從目前這一頁的第一段講起，第一段也記得到
    await until(() => m5.demo.paused && m5.demo.trace.some((x) => x.paused), '示範講完最後一段並停下', 60000);
    const agree = await settleOrRecord(pagesAgree, '示範講完之後三者頁碼一致');
    const p = await probe();
    const trace = m5.demo.trace.map(({ at, ...x }) => ({ ...x, ms: at - t0 }));
    m5.demo.trace = null;
    return { step: 'demo_run', ms: Date.now() - t0, pages_agree_error: agree, trace, voice: { ...ui.voice }, message: ui.message, subtitle: p.subtitle, spot_texts: p.spot_texts, spoken: m5.voice?.spoken?.slice() ?? null, ...(await snap()) };
  }
  if (s.demo_pause) {
    emit('demo.pause');
    await until(async () => String((await probe()).subtitle || '').includes('暫停中') === m5.demo.paused, '示範暫停狀態畫上字幕');
    return { step: 'demo_pause', paused: m5.demo.paused };
  }
  if (s.demo_probe || s.demo_key) {
    const before = (await probe()).subtitle;
    if (s.demo_key) {
      deckView.webContents.focus();
      deckView.webContents.sendInputEvent({ type: 'keyDown', keyCode: s.demo_key });
      deckView.webContents.sendInputEvent({ type: 'keyUp', keyCode: s.demo_key });
      await until(async () => { const p = await probe(); return p.subtitle && p.subtitle !== before; }, `示範按 ${s.demo_key} 之後字幕換掉`);
      await settleOrRecord(pagesAgree, '示範換頁之後三者頁碼一致');
    } else await until(async () => Boolean((await probe()).subtitle), '示範字幕出現');
    await panelSynced('示範');
    const p = await probe();
    return { step: s.demo_key ? 'demo_key' : 'demo_probe', key: s.demo_key ?? null, voice: { ...ui.voice }, subtitle: p.subtitle, spots: p.spots, spot_texts: p.spot_texts, spot_rects: p.spot_rects, slide_rect: p.slide_rect, subtitle_rect: p.subtitle_rect, demo: { page: m5.demo.page, para: m5.demo.para, paused: m5.demo.paused }, panel_demo: await panelJs("document.getElementById('demo-pos').textContent"), panel_cur_para: await panelJs("document.querySelector('#script-transcript p.cur')?.innerText ?? null"), ...(await snap()) };
  }
  if (s.hotkey) {
    const item = Menu.getApplicationMenu().getMenuItemById(s.hotkey);
    if (!item) throw new Error(`選單裡沒有 ${s.hotkey}`);
    item.click();
    await panelSynced(`熱鍵 ${s.hotkey}`);
    if (av) await avatarSynced(`熱鍵 ${s.hotkey}`);
    const focus = {
      panel: await panelJs('document.activeElement?.id || null'),
      avatar: av ? await avatarJs('document.activeElement?.id || null') : null,
    };
    return { step: 'hotkey', id: s.hotkey, accelerator: item.accelerator ?? null, mode: ui.mode, magnify: ui.magnify, avatar_expanded: m5.avatar.expanded, avatar_hidden: Boolean(m5.avatar.userHidden), collapsed: ui.collapsed, focus, ...(await snap()) };
  }
  if (s.avatar_ask) {
    const n0 = Object.keys(engine.state.turns).length;
    await avatarJs(`(() => { document.querySelector('input[name="role"][value="${s.role || 'responder'}"]').checked = true; document.getElementById('input').value = ${JSON.stringify(s.avatar_ask)}; document.getElementById('btn-send').click(); })()`);
    await until(() => Object.keys(engine.state.turns).length > n0 || ui.message, 'AI 收到問題');
    const id = Object.keys(engine.state.turns).at(-1);
    if (s.nowait) return { step: 'avatar_ask', turn: id, nowait: true }; // 不等回答完（截「回答中」的畫面）
    await until(() => engine.state.turns[id]?.status === 'completed' || ui.message, `回應輪 ${id} 結束`);
    await avatarSynced('AI 回答');
    const t = engine.state.turns[id];
    return {
      step: 'avatar_ask', turn: id, role: t?.role, stop: t?.stop ?? null, anchor: t?.anchor ?? null,
      thread: await avatarJs("[...document.querySelectorAll('#thread li')].map((li) => li.className + '|' + li.innerText)"),
      consents: await avatarJs("[...document.querySelectorAll('#consents li')].map((li) => li.innerText)"),
      proposals: await avatarJs("[...document.querySelectorAll('#proposals li')].map((li) => li.dataset.proposal)"),
      expanded: m5.avatar.expanded, avatar_bounds: av.getBounds(), ...(await snap()),
    };
  }
  if (s.nav_consent) {
    const id = await avatarJs("document.querySelector('#consents li')?.dataset.consent ?? null");
    if (!id) throw new Error('AI 視窗沒有翻頁請求');
    const from = engine.state.deck.current.index;
    await avatarJs(`document.querySelector('#consents li[data-consent="${id}"] button[data-act="${s.nav_consent}"]').click()`);
    await until(() => !engine.pendingNavRequests().some((r) => r.id === id), '翻頁請求處理完');
    if (s.nav_consent === 'approve') await until(async () => (await probe()).visible === engine.state.deck.current.index, '畫面翻到 AI 請求的那一頁');
    await avatarSynced('翻頁請求');
    const nav = engine.log.facts.filter((f) => f.type === 'deck.navigated').at(-1);
    return { step: 'nav_consent', action: s.nav_consent, from, request: engine.navRequests.get(id), last_nav_actor: nav?.actor ?? null, consents_left: await avatarJs("document.querySelectorAll('#consents li').length"), ...(await snap()) };
  }
  if (s.avatar_proposal) {
    const rev = Object.values(engine.state.revisions).find((r) => r.state === 'proposed' && r.origin === 'tool');
    if (!rev) throw new Error('沒有等人確認的 AI 提案');
    await avatarJs(`document.querySelector('#proposals li[data-proposal="${rev.id}"] button[data-act="${s.avatar_proposal}"]').click()`);
    if (s.avatar_proposal === 'preview') {
      await until(() => getPreviewWin() && !getPreviewWin().webContents.isLoading() && getPreviewWin().webContents.getURL().includes(rev.id), '提案預覽視窗');
      return { step: 'avatar_preview', rev: rev.id, state: engine.state.revisions[rev.id].state };
    }
    await until(() => engine.state.revisions[rev.id].state !== 'proposed' || ui.message, `提案 ${rev.id} ${s.avatar_proposal}`);
    await deckSettled(`AI 視窗 ${s.avatar_proposal}`);
    await avatarSynced(`AI 視窗 ${s.avatar_proposal}`);
    return { step: `avatar_${s.avatar_proposal}`, rev: rev.id, state: engine.state.revisions[rev.id].state, proposals_left: await avatarJs("document.querySelectorAll('#proposals li').length"), ...(await snap()) };
  }
  throw new Error(`不認得的步驟 ${JSON.stringify(s)}`);
}

// 冒煙測試用：問 page-agent 它認為的目前頁、選取模式、畫面上看得到的頁、畫出的圖釘
function probeAgent(deckView) {
  return new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    ipcMain.once(`agent:probe:${reqId}`, (_e, r) => resolve(r));
    deckView.webContents.send('agent:probe', { reqId });
  });
}

// ───────────── 冒煙測試：步驟檔（--smoke-plan steps --smoke-steps <步驟.json>）─────────────
// 依步驟檔用真的鍵盤與滑鼠事件操作，不綁特定簡報；拿來試用任何一份簡報並留下證據（截圖、量測、記錄檔大小）。
// 步驟（陣列，依序執行）：
//   { "key": "Right", "times": 2 }                      在投影片上按鍵；每按一下量「按鍵到畫面換頁」的毫秒數
//   { "mark": { "slide": 3, "text": "…", "nth": 0 } }    進選取模式，點那段文字的中心
//   { "note": "…" }                                    在小助手寫筆記並送出
//   { "style": "red" | "48px" }                         選取中的元素改樣式（標成紅色／字級 48px）
//   { "click": { "x": 10, "y": 10 } }                   在投影片上（非選取模式）點一下；量點完之後畫面與引擎的頁碼
//   { "click_ratio": { "x": 0.75, "y": 0.5 } }          同上，座標用投影片區域的比例
//   { "screenshot": "名稱" }                             投影片與側欄各存一張 PNG 到 --screenshot 目錄
//   { "resize": { "w": 1024, "h": 640 } }               改視窗大小
//   { "copy_deck": "<新版路徑>" }                         用新版覆蓋來源檔，等監看發現
//   { "reload_preview": true } / { "reload_confirm": true }  按「重新載入簡報並對版」／「確認載入新版」，記下報告
//   { "reattach": { "anchor": "a_0003", "slide": 3, "text": "…" } }  待安置匣按「重新指定」，再點投影片上的新元素
//   { "pending_accept": "r_0001" }                      待安置匣的衝突修訂按「採用新來源的值」
//   { "computed": { "text": "…", "prop": "color" } }    頁面上那段文字所在元素的計算樣式
//   { "ai_ask": "…" }                                   在 AI 區輸入問題並送出；等這一輪結束，記下側欄畫出的回答
//   { "ai_quick": "how-to-better", "text": "…" }        按快捷按鈕（輸入框先填 text）；等這一輪結束
//   { "ai_proposal": "preview" | "accept" | "reject" }  AI 提案的第一筆：預覽（記下預覽視窗的文字）、接受並套用、拒絕
//   { "ai_stop": true }                                 按「停止」；等進行中的那一輪以 cancelled 結束
//   { "undo": true }                                    按「還原上一筆修訂」
//   { "work_text": "…" }                                記下頁面（live DOM）上有沒有這段文字
//   { "wait": 300 }
// M5：
//   { "mode": "edit" | "play" | "script" | "demo" }     按側欄的模式按鈕（側欄收掉時改用選單）；記下投影片與側欄的外框
//   { "script": true }                                  記下側欄的逐字稿與備忘錄文字
//   { "magnify": "toggle" | "in" | "out" }              放大鏡；記下 page-agent 的倍率與 <html> 的 transform
//   { "demo_pause": true }                              示範解說暫停或繼續
//   { "demo_probe": true }                              記下字幕、框出的元素、目前段落
//   { "demo_key": "Right" | "Left" }                    示範中按方向鍵；等字幕換掉
//   { "hotkey": "ask.quick" }                           點選單裡那個熱鍵的項目（與按熱鍵同一個 click）；記下加速鍵與聚焦的輸入框
//   { "avatar_ask": "…", "role": "editor" }             在 AI 頭像視窗輸入並送出；等這一輪結束
//   { "nav_consent": "approve" | "decline" }            AI 想翻頁的請求按同意或不用
//   { "avatar_proposal": "preview" | "accept" | "reject" }  在 AI 頭像視窗處理第一筆提案
//   { "gen_transcript": "draft" | "ai" }                按逐字稿卡的產生按鈕；等產生完，記下來源與側欄文字
//   { "demo_auto": true }                               不按鍵，等示範自己換到下一段（語音念完或計時到）
//   { "demo_run": true }                                不按鍵，讓示範一路講到最後一頁講完；記下每一段的頁、段、框出幾個元素與耗時
//   { "rail": "mode.play" }                             收合的側欄上，按直立入口列的一顆（記下入口列的字與寬度）
//   { "chat": { "ask"?: "…", "click"?: "<側欄按鈕 id>", "select"?: "parent", "until"?: "mode:chat" } }  M6 對話模式：
//                                                       提問（等這一輪結束）、按工具列的按鈕、改起始目錄；記下對話、助手狀態、訊息
//   { "source_lost": "remove" | "move_up" }            執行中把這場會議的原檔刪掉或搬到上一層，等監看改綁（docs/18），記下訊息
//   { "repoint": "<新檔路徑>" }                         重新指定 SOT（跳過對話框）；記下情況 1～4、側欄那一題（docs/18 第 3 階段）
//   { "repoint_choose": "new" | "backup" | "both" }     按側欄那一題的選項
//   { "save_backup_as": "<路徑>" }                       把備份另存成原檔並綁到那份
//   { "sot": "look" }                                   SOT 狀態（docs/18）：側欄的「用備份」標記、簡報裡每張圖片有沒有載入
//   { "overview": "open" | "close" }                    側欄的「筆記總覽」；開啟時等全部縮圖產生完，記下卡片、筆記、縮圖
//   { "overview_radial": { "page": 3, "choice": "open" | "mindmap" | "transcript" | "tech", "via"?: "assistant" } }  點縮圖（或用簡報助手按鈕）開環狀選單，選一項
// 每一步都記下：引擎的目前頁、畫面上看得到的頁（slide_selector 命中、有外框的那一個）、標記數、修訂數。
async function runSmokeSteps({ engine, win, deckView, panelView, ui, relayout, pushState, deckPath, profile, sync, getPreviewWin, m5 }) {
  // 輪詢間隔：預設 50 毫秒（10 毫秒時與其他 Electron 冒煙測試同時跑會搶 CPU）；量延遲時可設 MWAI_SMOKE_POLL_MS=10
  // M3C：動作之後等明確的條件再記錄（見 smokeKit）；要量的就是「會不會一致」的步驟用 settleOrRecord：等不到也照樣記下實際值
  const kit = smokeKit({ engine, deckView, panelView, sync });
  const { wait, deckJs, panelJs, settleOrRecord, panelSynced, deckSettled } = kit;
  const until = (fn, ms, what) => kit.until(fn, what, ms);
  const askRect = (q) => new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    ipcMain.once(`agent:rect:${reqId}`, (_e, r) => resolve(r));
    deckView.webContents.send('agent:rect', { reqId, ...q });
  });
  const probe = () => probeAgent(deckView);
  const sel = JSON.stringify(profile.slide_selector || '');
  // 畫面上看得到的頁：slide_selector 命中、外框寬高大於 0、而且與視窗相交的第一個（1 起算；沒有分頁時 0）
  const visibleSlide = () => deckJs(`(() => { const s = ${sel}; if (!s) return 0; const els = [...document.querySelectorAll(s)];
    const i = els.findIndex((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; }); return i + 1; })()`).catch(() => -1);
  // 點擊或按鍵之後：引擎、page-agent、畫面三者的頁碼一致（等不到就照實記錄）
  const pagesAgree = async () => { const p = await probe(); const v = await visibleSlide(); return p.current === engine.state.deck.current.index && (v === 0 || v === p.current); };
  const steps = JSON.parse(fs.readFileSync(args.smokeSteps, 'utf8'));
  const TOTAL_MS = Number(process.env.MWAI_SMOKE_TOTAL_MS) || 120000; // 整份步驟檔的上限；真 Claude 的冒煙用環境變數放寬
  const timer = setTimeout(() => fail(`步驟冒煙測試超過 ${TOTAL_MS / 1000} 秒沒有完成`), TOTAL_MS);
  const result = { ok: true, timings: { ...timings }, profile: engine.state.deck.profile, slide_count: engine.state.deck.slide_count, steps: [] };
  const snap = async (extra) => {
    const p = await probe();
    return { engine_current: engine.state.deck.current.index, visible: await visibleSlide(), agent_current: p.current, pins_drawn: p.pins_drawn, marks: Object.keys(engine.state.marks).length, revisions: Object.keys(engine.state.revisions).length, message: ui.message || null, selection_id: ui.selection?.id ?? null, ...extra };
  };
  await deckSettled('開始');
  await panelSynced('開始');
  result.steps.push({ step: 'loaded', ...(await snap({ viewport: await deckJs('[innerWidth, innerHeight]'), deck_bounds: deckView.getBounds() })) });

  for (const s of steps) {
    if (s.key) {
      const lat = [];
      for (let i = 0; i < (s.times ?? 1); i++) {
        const before = await visibleSlide();
        const t0 = performance.now();
        deckView.webContents.focus();
        deckView.webContents.sendInputEvent({ type: 'keyDown', keyCode: s.key });
        deckView.webContents.sendInputEvent({ type: 'keyUp', keyCode: s.key });
        try { await until(async () => (await visibleSlide()) !== before, 3000, '畫面換頁'); lat.push(Math.round(performance.now() - t0)); } catch { lat.push(null); }
      }
      const unsettled = await settleOrRecord(pagesAgree, '按鍵之後三者頁碼一致');
      result.steps.push({ step: 'key', ...(unsettled ? { unsettled } : {}), key: s.key, times: s.times ?? 1, latency_ms: lat, ...(await snap()) });
    } else if (s.mark) {
      await panelJs("document.getElementById('btn-select').click()");
      await until(async () => (await probe()).select_mode, 5000, '進入選取模式');
      const r = await askRect({ slide: s.mark.slide, text: s.mark.text, nth: s.mark.nth ?? 0 });
      if (!r) { result.steps.push({ step: 'mark', target: s.mark, found_rect: false, ...(await snap()) }); await panelJs("document.getElementById('btn-select').click()"); continue; }
      const x = Math.round(r.x + r.w / 2);
      const y = Math.round(r.y + r.h / 2);
      const t0 = performance.now();
      const n0 = Object.keys(engine.state.marks).length;
      deckView.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      deckView.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      deckView.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      let ms = null;
      try { await until(() => Object.keys(engine.state.marks).length > n0 || ui.message, 3000, '標記'); ms = Math.round(performance.now() - t0); } catch { /* 記下沒有標到 */ }
      // 圖釘：main 先送 agent:pins 再送 probe，同一個 webContents 的訊息照順序到，probe 看到的就是畫完的圖釘
      await panelSynced('標記');
      const id = Object.keys(engine.state.marks).at(-1);
      const mk = id && engine.state.marks[id];
      result.steps.push({ step: 'mark', target: s.mark, rect: r, mark_ms: ms, anchor_text: mk?.anchor.target.text.exact ?? null, pins: await deckJs("document.querySelector('mwai-overlay') ? 1 : 0"), ...(await snap()) });
    } else if (s.search !== undefined) {
      // 快速搜尋：在側欄的搜尋框打字（真的觸發 input 事件），等結果與每一張縮圖都畫出來
      await panelJs(`(() => { const e = document.getElementById('search-input'); e.value = ${JSON.stringify(s.search)}; e.dispatchEvent(new Event('input')); })()`);
      const q = String(s.search).replace(/\s+/g, ' ').trim();
      await until(() => ui.search?.q === q, 15000, `搜尋「${q}」`);
      await until(async () => panelJs(`[...document.querySelectorAll('#search-results img')].every((i) => i.src.startsWith('data:image/')) && document.getElementById('search-results').children.length === ${ui.search.results.length}`), 30000, '搜尋結果的縮圖');
      result.steps.push({ step: 'search', q, total: ui.search.total, error: ui.search.error ?? null, meta: await panelJs("document.getElementById('search-meta').textContent"),
        results: await panelJs("[...document.querySelectorAll('#search-results button')].map((b) => ({ page: Number(b.dataset.page), caption: b.querySelector('.cap').innerText, mark: b.querySelector('mark').textContent, thumb_w: b.querySelector('img').naturalWidth }))") });
    } else if (s.search_open !== undefined) {
      await panelJs(`document.querySelectorAll('#search-results button')[${Number(s.search_open)}].click()`);
      const want = ui.search.results[Number(s.search_open)].index;
      await until(() => engine.state.deck.current.index === want, 5000, `翻到第 ${want} 頁`);
      await until(async () => (await probe()).current === want, 5000, '投影片畫到那一頁');
      result.steps.push({ step: 'search_open', page: engine.state.deck.current.index });
    } else if (s.panel_probe) {
      // 側欄目前的樣子：按鈕是否停用、說明是否顯示（AI 助手啟用與否，docs/14 E14）
      result.steps.push({ step: 'panel_probe', ...(await panelJs(`(() => { const q = (x) => document.querySelector(x); const btn = (x) => q(x) ? { disabled: q(x).disabled, title: q(x).title } : null;
        return { chat_mode: btn('[data-mode="chat"]'), rail_chat: btn('[data-rail="mode.chat"]'), rail_ai: btn('[data-rail="avatar.toggle"]'), avatar: btn('#btn-avatar'), demo_note: q('#ai-demo-note') && !q('#ai-demo-note').hidden ? q('#ai-demo-note').textContent : null }; })()`)),
        page_menu_visible: (await probe()).pick_menu_visible, mode: ui.mode, message: ui.message, menu_enabled: Object.fromEntries(['mode.chat', 'ask.quick', 'ai_window.toggle', 'search.quick'].map((id) => [id, Menu.getApplicationMenu().getMenuItemById(id)?.enabled ?? null])) });
    } else if (s.source_lost) {
      // docs/18：執行中原檔不見（測試端在 app 執行中沒辦法刪檔，所以由這一步做）。只動這場會議目前綁的原檔（PDF 是 PDF 本身，不是轉出的 HTML）：
      // remove＝刪掉；move_up＝搬到上一層
      const was = ui.message;
      const orig = m5.sotKit.original();
      if (s.source_lost === 'remove') fs.rmSync(orig);
      else if (s.source_lost === 'move_up') fs.renameSync(orig, path.join(path.dirname(path.dirname(orig)), path.basename(orig)));
      else throw new Error(`source_lost 只能是 remove 或 move_up：${s.source_lost}`);
      await until(async () => ui.message !== was && /原檔/.test(ui.message), 5000, '監看發現原檔不見並改綁');
      result.steps.push({ step: 'source_lost', action: s.source_lost, message: ui.message });
    } else if (s.repoint) {
      // docs/18 第 3 階段：重新指定 SOT（跳過開檔對話框，直接給路徑）；記下判斷的情況與要問的那一題
      const c = m5.sotKit.repoint(s.repoint);
      await m5.sotKit.settled(); // PDF：等重新轉換做完
      pushState();
      await panelSynced('重新指定 SOT');
      const card = await panelJs(`(() => { const c = document.getElementById('repoint-card'); return { shown: !c.hidden, text: document.getElementById('repoint-text').textContent, options: [...c.querySelectorAll('button[data-repoint]')].map((b) => b.dataset.repoint) }; })()`);
      result.steps.push({ step: 'repoint', case: c.case, card, message: ui.message, binding: m5.sotKit.binding() });
    } else if (s.repoint_choose) {
      // 按側欄那一題的選項（真的按面板上的按鈕）
      await panelJs(`document.querySelector('#repoint-card button[data-repoint="${s.repoint_choose}"]').click()`);
      await until(async () => !ui.repoint, 5000, '選項送出');
      pushState();
      await panelSynced('重新指定 SOT 的選項');
      result.steps.push({ step: 'repoint_choose', choice: s.repoint_choose, message: ui.message, binding: m5.sotKit.binding(), home_args: ui.homeArgs ?? null, card_shown: await panelJs("!document.getElementById('repoint-card').hidden") });
    } else if (s.save_backup_as) {
      m5.sotKit.saveBackupAs(s.save_backup_as);
      result.steps.push({ step: 'save_backup_as', message: ui.message, binding: m5.sotKit.binding() });
    } else if (s.sot) {
      // docs/18：側欄的 SOT 標記（用備份時常駐）與簡報裡的圖片有沒有載入（原檔不見時從工作目錄 sot/ 的備份讀）
      await panelSynced('SOT 標記');
      const images = await deckJs(`Promise.all([...document.images].map((im) => (im.complete ? im : new Promise((r) => { im.onload = im.onerror = () => r(im); })))).then((a) => a.map((im) => ({ src: im.getAttribute('src'), ok: im.naturalWidth > 0 })))`);
      const banner = await panelJs(`(() => { const b = document.getElementById('sot-banner'); return { shown: !b.hidden, text: document.getElementById('sot-text').textContent }; })()`);
      result.steps.push({ step: 'sot', images, banner, message: ui.message });
    } else if (s.meeting) {
      // E18：這次開的是哪一份工作副本（會議目錄）、有幾則筆記、開啟時的提醒
      result.steps.push({ step: 'meeting', dir: engine.meetingDir, slides: engine.slides().map((x) => x.title ?? null), lines: engine.slides().map((x) => engine.slideTextLines(x).length), notes: Object.values(engine.state.notes).map((n) => n.body), message: ui.message, source_changed: engine.state.deck.seen_sha256 !== engine.state.deck.sha256 });
    } else if (s.front) {
      // 前景是哪一邊（E16）：look＝只看；其他＝按助手窗裡那個 id 的按鈕
      if (s.front !== 'look') {
        const seq0 = sync.pushSeq();
        await m5.avatarWin.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(s.front)}).click()`);
        await until(() => sync.pushSeq() > seq0, 5000, `按 ${s.front}`);
      }
      result.steps.push({ step: 'front', action: s.front, front: ui.front ?? null, expanded: Boolean(m5.avatar.expanded), avatar_bounds: m5.avatarWin.getBounds(), message: ui.message,
        avatar_focus: await m5.avatarWin.webContents.executeJavaScript('document.activeElement?.id || null') });
    } else if (s.md_probe) {
      // 最後一則 AI 回答畫成什麼（E15）：清單、粗體、程式碼、HTML 檢視器；raw 是畫面上還看得到的 markdown 符號
      const where = s.md_probe === 'avatar' ? m5.avatarWin.webContents : panelView.webContents;
      const sel = s.md_probe === 'avatar' ? '#thread li.ai' : '#chat-thread li.ai';
      if (s.toggle) await where.executeJavaScript(`(() => { const a = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); a.querySelector('.md-html-bar button[data-view="${s.toggle}"]').click(); })()`);
      result.steps.push({ step: 'md_probe', where: s.md_probe, ...(await where.executeJavaScript(`(() => {
        const a = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1);
        if (!a) return { found: false };
        const md = a.querySelector('.md');
        const frames = [...a.querySelectorAll('.md-html iframe')].map((f) => ({ sandbox: f.getAttribute('sandbox'), shown: !f.hidden && f.offsetHeight > 0, has_h2: f.srcdoc.includes('<h2') }));
        const src = [...a.querySelectorAll('.md-html pre')].map((p) => ({ shown: !p.hidden && p.offsetHeight > 0, text: p.textContent.slice(0, 80) }));
        const text = md ? md.innerText : a.innerText;
        return { found: true, rendered: Boolean(md), lists: a.querySelectorAll('.md-list').length, items: a.querySelectorAll('.md-list li').length, bold: [...a.querySelectorAll('.md b')].map((b) => b.textContent), code: [...a.querySelectorAll('.md code')].map((c) => c.textContent.slice(0, 40)), frames, src,
          // 畫面上還看得到 markdown 符號嗎：程式碼與 HTML 檢視器之外，每個段落、清單項目、標題各自的文字
          raw: md ? [...md.querySelectorAll('p, li, .md-h, td, th')].filter((n) => !n.closest('.md-html, pre')).some((n) => /\\*\\*|\\x60\\x60\\x60|^\\s*([-*+]|#{1,6}) /.test(n.textContent)) : null, text: text.slice(0, 300) };
      })()`)) });
    } else if (s.pick_menu) {
      // 選取後的選單：look＝只看；其他＝用滑鼠點那一個選項（真的點在頁面上，驗證點擊不會讓簡報翻頁）
      await until(async () => Boolean((await probe()).pick_menu), 5000, '選取後的選單出現');
      const p0 = await probe();
      const page0 = engine.state.deck.current.index;
      if (s.pick_menu !== 'look') {
        const b = p0.pick_menu.find((x) => x.act === s.pick_menu);
        if (!b) throw new Error(`選單沒有 ${s.pick_menu}`);
        ui.pickAction = null;
        const [x, y] = [Math.round(b.x), Math.round(b.y)];
        deckView.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        deckView.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        deckView.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        await until(() => ui.pickAction === s.pick_menu, 5000, `選了 ${s.pick_menu}`);
        await panelSynced(`選單 ${s.pick_menu}`);
        await until(async () => (await panelJs('document.activeElement?.id || null')) !== null || s.pick_menu === 'cancel', 3000, '輸入框拿到焦點').catch(() => {});
      }
      const p1 = await probe();
      result.steps.push({ step: 'pick_menu', action: s.pick_menu, menu: p0.pick_menu.map((x) => x.text), menu_disabled: p0.pick_menu.filter((x) => x.disabled).map((x) => x.act), menu_title: p0.pick_menu_title, menu_open_after: Boolean(p1.pick_menu), page_before: page0, page_after: engine.state.deck.current.index, mode: ui.mode, collapsed: ui.collapsed, selection: ui.selection, message: ui.message,
        focused: await panelJs('document.activeElement?.id || null'), chat_role: await panelJs("document.querySelector('input[name=\"chat-role\"]:checked')?.value ?? null"),
        chips: await panelJs("[...document.querySelectorAll('.sel-chip')].filter((c) => !c.hidden && c.offsetParent).map((c) => c.innerText)") });
    } else if (s.playbar) {
      // 純播放的浮動工具列：look＝只看；其他＝按 btn-play-<名稱>，等工具列畫出最新狀態
      const pb = m5.playbarView.webContents;
      if (s.playbar !== 'look') {
        const seq0 = sync.pushSeq();
        await pb.executeJavaScript(`document.getElementById('btn-play-${s.playbar}').click()`);
        await until(() => sync.pushSeq() > seq0, 5000, `工具列 ${s.playbar}`);
      }
      await until(async () => Number(await pb.executeJavaScript('document.body.dataset.seq || 0')) >= sync.pushSeq() - 1, 5000, '工具列畫出最新狀態');
      const p = await probe();
      result.steps.push({ step: 'playbar', action: s.playbar, mode: ui.mode, shown: Boolean(ui.playbarShown), bounds: m5.playbarView.getBounds(), deck_bounds: deckView.getBounds(), level_text: await pb.executeJavaScript("document.getElementById('level').textContent"), magnify_active: await pb.executeJavaScript("document.getElementById('btn-play-magnify').classList.contains('active')"), page_magnify: p.magnify, page_transform: p.transform, panel_visible: panelView.getBounds().width > 0 && Boolean(ui.mode !== 'play') });
    } else if (s.explain) {
      // 「▶ 講解這頁」：run＝按下、看到「■ 中止」、等講完（按鈕變回）；stop＝按下、看到「■ 中止」後再按一次
      const label = () => panelJs("document.getElementById('btn-chat-explain').textContent");
      const n0 = m5.assistant()?.spoken.length ?? 0;
      await panelJs("document.getElementById('btn-chat-explain').click()");
      await until(async () => (await label()) === '■ 中止', 10000, '講解中按鈕變成中止');
      const busy = { avatar: m5.avatarWin && !m5.avatarWin.isDestroyed() ? await m5.avatarWin.webContents.executeJavaScript("document.getElementById('btn-explain').textContent") : null, rail: await panelJs("document.querySelector('[data-rail=\"assistant.explain\"]').textContent") };
      if (s.explain === 'stop') await panelJs("document.getElementById('btn-chat-explain').click()");
      await until(async () => (await label()) === '▶ 講解這頁', 30000, s.explain === 'stop' ? '中止後按鈕變回' : '講完後按鈕變回');
      const turns = Object.values(engine.state.turns).sort((a, b) => (b.asked_seq ?? 0) - (a.asked_seq ?? 0));
      result.steps.push({ step: 'explain', action: s.explain, busy, mode: ui.mode, demo_on: m5.demo.on, message: ui.message, spoken_new: (m5.assistant()?.spoken ?? []).slice(n0), last_turn: turns[0] ? { prompt: turns[0].prompt, status: turns[0].status, stop: turns[0].stop ?? null } : null, voice_spoken: m5.voice?.spoken?.length ?? null });
    } else if (s.voice_note) {
      // 語音輸入：按「語音輸入」→ 等錄到聲音（假麥克風）→ 停止 → 等轉成文字；submit 時接著按「記下筆記」
      const v = s.voice_note;
      const n0 = Object.keys(engine.state.notes).length;
      await panelJs("document.getElementById('note-input').value = ''; document.getElementById('btn-dictate').click()");
      const state = () => panelJs('document.body.dataset.dictate');
      await until(async () => ['recording', 'unavailable', 'error'].includes(await state()), 5000, '開始錄音').catch(async (e) => { throw new Error(`${e.message}（狀態 ${await state()}：${await panelJs("document.getElementById('dictate-status').textContent")}）`); });
      if ((await state()) === 'recording') {
        await until(async () => Number(await panelJs('document.body.dataset.dictateBytes || 0')) >= (v.min_bytes ?? 2000), 10000, '錄到聲音');
        await panelJs("document.getElementById('btn-dictate').click()");
        await until(async () => ['done', 'error', 'idle'].includes(await state()), 30000, '轉成文字');
      }
      const got = { state: await state(), bytes: Number(await panelJs('document.body.dataset.dictateBytes || 0')), text: await panelJs("document.getElementById('note-input').value"), status: await panelJs("document.getElementById('dictate-status').textContent") };
      if (v.submit && got.state === 'done') {
        await panelJs("document.getElementById('btn-note').click()");
        await until(() => Object.keys(engine.state.notes).length > n0 || ui.message, 5000, '語音筆記');
        await panelSynced('語音筆記');
      }
      const last = Object.values(engine.state.notes).at(-1);
      result.steps.push({ step: 'voice_note', ...got, notes: Object.keys(engine.state.notes).length, last_note: last ? { body: last.body, slide: last.slide?.index ?? null } : null });
    } else if (s.note) {
      const n0 = Object.keys(engine.state.notes).length;
      await panelJs(`(() => { const t = document.getElementById('note-input'); t.value = ${JSON.stringify(s.note)}; document.getElementById('btn-note').click(); })()`);
      await until(() => Object.keys(engine.state.notes).length > n0 || ui.message, 5000, '筆記');
      await panelSynced('筆記');
      result.steps.push({ step: 'note', notes: Object.keys(engine.state.notes).length, ...(await snap()) });
    } else if (s.style) {
      const r0 = Object.keys(engine.state.revisions).length;
      const seq0 = sync.pushSeq();
      await panelJs(`document.getElementById(${JSON.stringify(s.style === 'red' ? 'btn-style-red' : 'btn-style-big')}).click()`);
      // 成功：多一筆修訂；失敗：main 處理完這個動作會再送一次狀態（序號變大），訊息寫在 ui.message
      await until(() => Object.keys(engine.state.revisions).length > r0 || (sync.pushSeq() > seq0 && ui.message), 5000, '改樣式');
      await deckSettled('改樣式');
      await panelSynced('改樣式');
      result.steps.push({ step: 'style', style: s.style, ...(await snap()) });
    } else if (s.click) {
      deckView.webContents.focus();
      deckView.webContents.sendInputEvent({ type: 'mouseMove', x: s.click.x, y: s.click.y });
      deckView.webContents.sendInputEvent({ type: 'mouseDown', x: s.click.x, y: s.click.y, button: 'left', clickCount: 1 });
      deckView.webContents.sendInputEvent({ type: 'mouseUp', x: s.click.x, y: s.click.y, button: 'left', clickCount: 1 });
      const unsettled = await settleOrRecord(pagesAgree, '點擊之後三者頁碼一致');
      result.steps.push({ step: 'click', at: s.click, ...(unsettled ? { unsettled } : {}), ...(await snap()) });
    } else if (s.resize) {
      win.setContentSize(s.resize.w, s.resize.h);
      relayout();
      const b = deckView.getBounds();
      await until(async () => { const [w, h] = await deckJs('[innerWidth, innerHeight]'); return w === b.width && h === b.height; }, 5000, '視窗大小生效');
      result.steps.push({ step: 'resize', to: s.resize, deck_bounds: deckView.getBounds(), viewport: await deckJs('[innerWidth, innerHeight]'), ...(await snap()) });
    } else if (s.screenshot) {
      if (!args.screenshot) continue;
      fs.mkdirSync(args.screenshot, { recursive: true });
      // 截圖失敗（例如視窗被遮住、頁面正在重新載入）只記下來，不中止後面的步驟
      // 視窗被別的 app 蓋住時 capturePage 會丟 UnknownVizError：先把視窗拉到最前面，再重試到成功（最多 3 秒）
      const shot = async (view, suffix) => {
        let err = null;
        const once = async () => { try { fs.writeFileSync(path.join(args.screenshot, `${s.screenshot}-${suffix}.png`), (await view.webContents.capturePage()).toPNG()); err = null; return true; } catch (e) { err = e.message; return false; } };
        if (await once()) return null;
        if (!args.hidden) { win.show(); win.moveTop(); win.focus(); app.focus?.({ steal: true }); }
        try { await until(once, 3000, `截圖 ${suffix}`); return null; } catch { return `${suffix}: ${err}`; }
      };
      const errors = [await shot(deckView, 'deck'), await shot(panelView, 'panel'), m5?.avatarWin ? await shot(m5.avatarWin, 'avatar') : null, ui.playbarShown ? await shot(m5.playbarView, 'playbar') : null, ui.overview ? await shot(m5.overviewView, 'overview') : null].filter(Boolean);
      // 整個視窗（疊在一起的樣子）：看浮動工具列與投影片的相對位置
      // 整個視窗：macOS 用系統的 screencapture 截這個視窗（WebContentsView 疊起來的樣子；capturePage 只截得到底層，常是空白）
      if (s.window) {
        const file = path.join(args.screenshot, `${s.screenshot}-window.png`);
        try {
          if (process.platform === 'darwin') { const wid = win.getMediaSourceId().split(':')[1]; await new Promise((res, rej) => execFile('screencapture', ['-x', '-o', '-l', wid, file], (e) => (e ? rej(e) : res()))); }
          else fs.writeFileSync(file, (await win.capturePage()).toPNG());
        } catch (e) { errors.push(`window: ${e.message}`); }
      }
      result.steps.push({ step: 'screenshot', name: s.screenshot, ...(errors.length ? { errors } : {}) });
    } else if (s.copy_deck) {
      const t0 = performance.now();
      fs.copyFileSync(path.resolve(CWD, s.copy_deck), deckPath);
      await until(() => engine.state.deck.seen_sha256 !== engine.state.deck.sha256, 8000, '監看發現來源檔更新');
      result.steps.push({ step: 'copy_deck', detect_ms: Math.round(performance.now() - t0), ...(await snap()) });
    } else if (s.reload_preview) {
      const t0 = performance.now();
      await panelJs("document.getElementById('btn-reload-preview').click()");
      await until(() => Boolean(ui.report) || ui.message, 15000, '預演報告');
      const ms = Math.round(performance.now() - t0);
      await panelSynced('預演報告');
      const rep = ui.report && { counts: ui.report.counts, marks: ui.report.marks.map((x) => ({ id: x.id, status: x.status, text: x.text, new_text: x.new_text ?? null, score: x.score })), revisions: ui.report.revisions.map((x) => ({ id: x.id, decision: x.decision, summary: x.summary })) };
      result.steps.push({ step: 'reload_preview', preview_ms: ms, report: rep, ...(await snap()) });
    } else if (s.reload_confirm) {
      const t0 = performance.now();
      await panelJs("document.getElementById('btn-reload-confirm').click()");
      await until(() => engine.log.facts.some((f) => f.type === 'deck.reloaded') || ui.message, 15000, '確認載入');
      const ms = Math.round(performance.now() - t0);
      await deckSettled('確認載入');
      await panelSynced('確認載入');
      result.steps.push({ step: 'reload_confirm', confirm_ms: ms, deck_rev: engine.state.deck.rev, pending: engine.pendingItems(), ...(await snap()) });
    } else if (s.click_ratio) {
      // 依投影片區域的比例點一下（不受視窗大小影響）：{ x: 0.75, y: 0.5 } 是右半邊中間
      const b = deckView.getBounds();
      const x = Math.round(b.width * s.click_ratio.x);
      const y = Math.round(b.height * s.click_ratio.y);
      deckView.webContents.focus();
      deckView.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      deckView.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      deckView.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      const unsettled = await settleOrRecord(pagesAgree, '點擊之後三者頁碼一致');
      result.steps.push({ step: 'click', at: { x, y }, ...(unsettled ? { unsettled } : {}), ...(await snap()) });
    } else if (s.reattach) {
      // 待安置匣：按那一筆的「重新指定」，等選取模式開啟，點投影片上的新元素
      const { anchor, slide, text, nth } = s.reattach;
      await panelJs(`document.querySelector('#pending-rows li[data-pending="${anchor}"] button').click()`);
      await until(async () => (await probe()).select_mode, 5000, '重新指定的選取模式');
      const r = await askRect({ slide, text, nth: nth ?? 0 });
      if (!r) throw new Error(`第 ${slide} 頁找不到「${text}」的外框`);
      const x = Math.round(r.x + r.w / 2);
      const y = Math.round(r.y + r.h / 2);
      deckView.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      deckView.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      deckView.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      await until(() => engine.state.marks[anchor]?.status === 'bound' || ui.message, 5000, '重新指定');
      // mark.reattached 會重新載入投影片頁面（WORK_COPY_FACTS）；載入完、page-agent 收到圖釘之後才量
      await deckSettled('重新指定');
      await panelSynced('重新指定');
      result.steps.push({ step: 'reattach', anchor, status: engine.state.marks[anchor]?.status, anchor_text: engine.state.marks[anchor]?.anchor.target.text.exact, pending: engine.pendingItems(), ...(await snap()) });
    } else if (s.pending_accept) {
      // 待安置匣：衝突的修訂按「採用新來源的值」
      const id = s.pending_accept;
      await panelJs(`document.querySelector('#pending-rows li[data-pending="${id}"] button').click()`);
      await until(() => engine.state.revisions[id]?.state !== 'conflicted' || ui.message, 5000, '採用新來源的值');
      await deckSettled('採用新來源的值');
      await panelSynced('採用新來源的值');
      result.steps.push({ step: 'pending_accept', rev: id, state: engine.state.revisions[id]?.state, pending: engine.pendingItems(), ...(await snap()) });
    } else if (s.computed) {
      // 頁面上（live DOM）某段文字所在元素的計算樣式
      const v = await deckJs(`(() => { const el = [...document.querySelectorAll('p,td,li,div,h1,h2')].find((e) => e.textContent.trim() === ${JSON.stringify(s.computed.text)}); return el ? getComputedStyle(el)[${JSON.stringify(s.computed.prop)}] : null; })()`);
      result.steps.push({ step: 'computed', ...s.computed, value: v });
    } else if (s.ai_ask !== undefined || s.ai_quick) {
      // M4：發問或按快捷按鈕；等這一輪結束（mock 卡帶是同步重播，claude-managed 是非同步）
      const n0 = Object.keys(engine.state.turns).length;
      const code = s.ai_quick
        ? `(() => { const b = document.querySelector('#ai-quick button[data-quick="${s.ai_quick}"]'); if (!b) return '側欄沒有快捷按鈕 ${s.ai_quick}：' + document.getElementById('ai-quick').innerHTML; document.getElementById('ai-input').value = ${JSON.stringify(s.text ?? '')}; b.click(); return null; })()`
        : `(() => { document.getElementById('ai-input').value = ${JSON.stringify(s.ai_ask)}; document.getElementById('btn-ai-ask').click(); return null; })()`;
      const err = await panelJs(code);
      if (err) throw new Error(err);
      await until(() => Object.keys(engine.state.turns).length > n0 || ui.message, 5000, 'AI 收到問題');
      const id = Object.keys(engine.state.turns).at(-1);
      // "until": "running" 只等這一輪開始（之後用 ai_stop 停止）
      if (s.until === 'running') await until(() => ['running', 'completed'].includes(engine.state.turns[id]?.status) || ui.message, 5000, `回應輪 ${id} 開始`);
      else await until(() => engine.state.turns[id]?.status === 'completed' || ui.message, 15000, `回應輪 ${id} 結束`);
      await panelSynced('AI 回應');
      const shown = await panelJs(`(() => { const li = document.querySelector('#ai-turns li[data-turn="${id}"]'); return li ? li.innerText : null; })()`);
      const t = engine.state.turns[id];
      result.steps.push({ step: 'ai', turn: id, role: t?.role, quick_action: t?.quick_action ?? null, stop: t?.stop ?? null, anchor: t?.anchor ?? null, shown, proposals: Object.values(engine.state.revisions).filter((r) => r.state === 'proposed').map((r) => r.id), ...(await snap()) });
    } else if (s.ai_proposal) {
      const rev = Object.values(engine.state.revisions).find((r) => r.state === 'proposed' && r.origin === 'tool');
      if (!rev) throw new Error('沒有等人確認的 AI 提案');
      const work0 = fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8');
      await panelJs(`document.querySelector('#ai-proposal-rows li[data-proposal="${rev.id}"] button[data-act="${s.ai_proposal}"]').click()`);
      if (s.ai_proposal === 'preview') {
        await until(() => getPreviewWin() && !getPreviewWin().webContents.isLoading() && getPreviewWin().webContents.getURL().includes(rev.id), 5000, '提案預覽視窗');
        // 預覽視窗不執行 script（javascript: false），內容改由 main 用同一個網址取回來比對
        const text = await (await net.fetch(getPreviewWin().webContents.getURL())).text();
        const work1 = fs.readFileSync(path.join(engine.meetingDir, 'work', 'deck.html'), 'utf8');
        result.steps.push({ step: 'ai_preview', rev: rev.id, preview_text: text, work_unchanged: work0 === work1, state: engine.state.revisions[rev.id].state, ...(await snap()) });
      } else {
        await until(() => engine.state.revisions[rev.id].state !== 'proposed' || ui.message, 5000, `提案 ${rev.id} ${s.ai_proposal}`);
        await deckSettled(`提案 ${s.ai_proposal}`);
        await panelSynced(`提案 ${s.ai_proposal}`);
        result.steps.push({ step: `ai_${s.ai_proposal}`, rev: rev.id, state: engine.state.revisions[rev.id].state, ...(await snap()) });
      }
    } else if (s.ai_stop) {
      const id = Object.values(engine.state.turns).find((t) => t.status === 'running')?.id;
      if (!id) throw new Error('沒有進行中的回應輪可以停止');
      await panelSynced('停止之前');
      await panelJs("document.getElementById('btn-ai-stop').click()");
      await until(() => engine.state.turns[id].status === 'completed' || ui.message, 5000, `停止 ${id}`);
      await panelSynced('停止');
      result.steps.push({ step: 'ai_stop', turn: id, stop: engine.state.turns[id].stop, stop_disabled: await panelJs("document.getElementById('btn-ai-stop').disabled"), ...(await snap()) });
    } else if (s.undo) {
      const seq0 = engine.head;
      await panelJs("document.getElementById('btn-undo').click()");
      await until(() => engine.log.facts.some((f) => f.seq > seq0 && f.type === 'rev.undone') || ui.message, 5000, '還原');
      await deckSettled('還原');
      await panelSynced('還原');
      result.steps.push({ step: 'undo', ...(await snap()) });
    } else if (s.work_text) {
      result.steps.push({ step: 'work_text', text: s.work_text, present: await deckJs(`document.body.textContent.includes(${JSON.stringify(s.work_text)})`) });
    } else if (s.eval) {
      // 在側欄、助手窗各算一段 JS（e2e 量畫面：可見的輸入框數、計算後的顏色、狀態文字）
      const out = { step: 'eval', name: s.eval.name };
      if (s.eval.panel) out.panel = await panelJs(s.eval.panel);
      if (s.eval.avatar) out.avatar = await m5.avatarWin.webContents.executeJavaScript(s.eval.avatar);
      if (s.eval.deck) out.deck = await deckView.webContents.executeJavaScript(s.eval.deck); // 投影片頁本身（量捲動位置、transform）
      if (s.eval.notes) out.notes = Object.values(engine.state.notes).map((n) => ({ id: n.id, kind: n.kind, slide: n.slide?.index ?? null, status: n.status, body: n.body })); // 引擎裡的筆記（docs/21 U4、U8）
      out.page = engine.state.deck.current.index;
      result.steps.push(out);
    } else if (s.dump_panel) {
      // 把側欄當下的 DOM 與大小存成檔（擷取不到畫面時，離屏重畫來看版面）
      fs.mkdirSync(args.screenshot ?? path.dirname(args.smoke), { recursive: true });
      const html = await panelJs("document.documentElement.outerHTML");
      fs.writeFileSync(path.join(args.screenshot ?? path.dirname(args.smoke), `${s.dump_panel}-panel.json`), JSON.stringify({ html, bounds: panelView.getBounds(), dark: nativeTheme.shouldUseDarkColors }));
      result.steps.push({ step: 'dump_panel', name: s.dump_panel });
    } else if (s.wait) {
      await wait(s.wait);
    } else if (s.tour || s.chat || s.rail || s.overview || s.overview_radial || s.gen_transcript || s.demo_auto || s.demo_run || s.mode || s.script || s.magnify || s.demo_pause || s.demo_probe || s.demo_key || s.hotkey || s.avatar_ask || s.nav_consent || s.avatar_proposal) {
      result.steps.push(await m5Step(s, { engine, deckView, panelView, ui, kit, probe, snap, pagesAgree, getPreviewWin, m5 }));
    } else {
      // 不認得的步驟一律失敗：以前會被靜默略過，新步驟忘了加進上面的清單時，冒煙測試照樣回報成功（2026-12-11 demo_run 踩到）
      throw new Error(`不認得的冒煙步驟 ${JSON.stringify(s)}：沒有執行`);
    }
  }
  // 會議目錄的檔案大小（位元組）
  const sizes = {};
  for (const f of fs.readdirSync(engine.meetingDir, { recursive: true })) {
    const p = path.join(engine.meetingDir, f);
    if (fs.statSync(p).isFile()) sizes[f.split(path.sep).join('/')] = fs.statSync(p).size;
  }
  result.meeting_dir = engine.meetingDir;
  result.files = sizes;
  clearTimeout(timer);
  fs.writeFileSync(args.smoke, JSON.stringify(result, null, 2));
  win.close();
}

main();
