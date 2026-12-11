// 開始畫面的視窗（docs/14）：沒有指定簡報時先開這個視窗，選好簡報才進主畫面。
// 回傳 { deck, via: 'file'|'project'|'demo', demo? }；使用者關掉視窗回 null。
// 冒煙測試（smokeStart）：依步驟操作同一個畫面（按鈕、輸入框），對話框改用步驟裡給的路徑；結果寫到 <smoke>.start.json。
import { BrowserWindow, dialog, ipcMain, net, safeStorage } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAcpAdapter, createNodeFs, createToolsOpener, loadConfig, loadSchemas } from '../../engine/src/index.mjs';
import { resolveCommand, setTokenProvider, spawnBuiltinAware } from './builtin-agents.mjs';
import { checkNetwork, claudeBin, acpEntry, loadToken, openSetupTerminal, removeToken, saveToken, setupTokenCommand, tokenMeta, verifyToken } from './ai-setup.mjs';
import { expiryText, normalizeToken } from './ai-setup-kit.mjs';
import { DEMO_PAGES, DEMO_TOPIC, checkAuth, generateDemoContent, listProjects, writeDemoProject } from './start-kit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const QUICK_TOPIC = '用 4 頁介紹「先算清楚再動手」：為什麼要先結算、怎麼做、明天可以先試哪一步';

// 執行認證檢查的指令：不經過 shell；結束碼不看（claude auth status 沒登入時也可能是 0），只看輸出的 JSON。
// 內建指令（mwai-claude）換成 app 帶的 Claude 執行檔（docs/17）
const runCheck = (argv, timeoutMs) => new Promise((resolve) => {
  let c;
  try { c = resolveCommand({ command: argv[0], args: argv.slice(1), env: {} }); } catch (e) { resolve({ error: e.message }); return; }
  execFile(c.command, c.args, { timeout: timeoutMs, windowsHide: true, env: { ...process.env, ...(c.env || {}) } }, (err, stdout) => {
    if (err && !stdout) resolve({ error: err.code === 'ENOENT' ? `找不到 ${argv[0]}` : err.killed ? '逾時' : err.message });
    else resolve({ code: err?.code ?? 0, stdout: String(stdout) });
  });
});

export async function runStartScreen({ home, specsDir, botId = null, hidden = false, smoke = null, smokeStart = null }) {
  const root = path.join(home, 'MeetingWithAI');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  const { config } = loadConfig({ fs: createNodeFs({ writeRoots: [] }), schemas: loadSchemas(path.join(specsDir, 'schemas')), layers: [{ name: 'builtin', dir: path.join(specsDir, 'config-defaults') }, { name: 'global', dir: configDir }], platform: process.platform });
  // 可選的助手：接 acp 的 bot；模擬 AI（示範模式）排第一個、預設選它（docs/14 E7）
  const bots = Object.values(config.bots ?? {}).filter((b) => config.agents?.[b.agent]?.adapter === 'acp')
    .map((b) => ({ id: b.id, display: b.display, agent: b.agent, agentDisplay: config.agents[b.agent].display, simulated: Boolean(config.agents[b.agent].simulated), supported: Boolean(config.agents[b.agent].simulated || config.agents[b.agent].auth_check) }))
    .sort((a, b) => Number(b.simulated) - Number(a.simulated) || a.id.localeCompare(b.id));
  // AI 助手只有「不啟用」與「啟用（真的 AI）」兩種（docs/14 E14）；模擬 AI 只給「直接看示範」用，不出現在選單
  const OFF = 'off';
  const choices = [{ id: OFF, label: '不啟用', supported: true }, ...bots.filter((b) => !b.simulated).map((b) => ({ id: b.id, label: `啟用（${b.agentDisplay}）${b.supported ? '' : '：之後支援'}`, supported: b.supported }))];
  const demoBot = bots.find((b) => b.simulated)?.id ?? null;
  let bot = null;
  let def = null;
  const selectBot = (id) => { bot = id === OFF ? null : config.bots?.[id] ?? null; def = bot ? config.agents?.[bot.agent] : null; };
  // 上次選的 AI 記在 <root>/start.json；沒有記錄就用模擬 AI（不用設定就能用）
  const prefsFile = path.join(root, 'start.json');
  const readPrefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile, 'utf8')); } catch { return {}; } };
  const remembered = readPrefs().bot;
  const usable = (id) => choices.some((b) => b.id === id && b.supported);
  selectBot(botId ?? (usable(remembered) ? remembered : OFF));
  const savePrefs = () => { try { fs.writeFileSync(prefsFile, JSON.stringify({ ...readPrefs(), bot: st.botId }, null, 2)); } catch { /* 記不住只是下次要重選 */ } };
  // 「直接看示範」產生簡報一律用模擬 AI（固定範本、馬上好、不花錢）；進簡報後的助手用上面選的 AI
  const simDef = Object.values(config.agents ?? {}).find((a) => a.simulated && a.adapter === 'acp') ?? null;

  const st = {
    seq: 0, projects: listProjects(root), dir: path.join(home, 'MeetingWithAI-demo'), topic: DEMO_TOPIC, pages: DEMO_PAGES.default,
    auth: { state: 'checking', message: '檢查中…' }, setup: { open: false, checks: null, cmd: null, terminal: null, verifying: false, result: null, configured: null }, busy: false, progress: '', error: null, bots: choices, botId: bot?.id ?? (botId && botId !== OFF ? botId : OFF),
  };
  const win = new BrowserWindow({
    width: 1100, height: 800, show: false, title: 'MeetingWithAI',
    webPreferences: { preload: path.join(HERE, 'start-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const push = () => { st.seq += 1; if (!win.isDestroyed()) win.webContents.send('start:state', st); };
  const checkNow = async () => {
    st.auth = { state: 'checking', message: '檢查中…' };
    push();
    const want = st.botId;
    st.setup.configured = tokenMeta(home);
    const tm = st.setup.configured;
    // 精靈存過 setup-token（docs/17）：就算設定好了；到期前 30 天提醒
    const r = st.botId === OFF ? { ok: false, state: 'off', message: tm ? 'AI 助手不啟用（token 已設定，選「啟用」就能用）' : 'AI 助手不啟用：可以看簡報、記筆記、搜尋。要用 AI 就按「設定 AI 助手」' }
      : tm && !tm.expiry?.expired ? { ok: true, state: 'ok', message: `已設定 setup-token（${tm.mask}）；${expiryText(tm.expiry)}` }
        : bot ? await checkAuth(def, runCheck) : { ok: false, state: 'error', message: `找不到助手設定 bots/${st.botId}.yaml` };
    if (want !== st.botId) return; // 檢查途中換了助手：以新的為準
    st.auth = r;
    if (!r.ok && st.botId !== OFF) openSetup(); // 選了「啟用」但還沒設定：直接帶進精靈
    push();
  };

  // ───────────── 設定精靈（docs/17）：檢查 → 產生 setup-token → 貼上 → 試問 ─────────────
  setTokenProvider(() => loadToken(home, safeStorage));
  const realBot = () => choices.find((b) => b.id !== OFF && b.supported)?.id ?? null;
  async function openSetup() {
    st.setup = { ...st.setup, open: true, result: null, cmd: setupTokenCommand(), configured: tokenMeta(home), checks: { runtime: { ok: Boolean(claudeBin() && acpEntry()), message: claudeBin() && acpEntry() ? 'app 內建，不用安裝' : 'app 安裝不完整：找不到內建的 Claude' }, network: { ok: null, message: '檢查中…' } } };
    push();
    const n = await checkNetwork(net);
    st.setup.checks.network = n.ok ? { ok: true, message: '連得到 Claude' } : n;
    push();
  }
  async function saveSetup(raw) {
    const n = normalizeToken(raw);
    if (!n.ok) { st.setup.result = { ok: false, message: n.message }; push(); return; }
    st.setup.verifying = true; st.setup.result = null; push();
    const v = await verifyToken(n.token);
    st.setup.verifying = false;
    if (!v.ok) { st.setup.result = v; push(); return; } // 試問沒過：不存、不啟用（不變式 A2）
    try { saveToken(home, n.token, safeStorage); } catch (e) { st.setup.result = { ok: false, message: e.message }; push(); return; }
    st.setup.result = { ok: true, message: `試問成功${v.cost_usd != null ? `（花費 ${v.cost_usd.toFixed(4)} USD）` : ''}：AI 助手已啟用`, cost_usd: v.cost_usd ?? null };
    const id = realBot();
    if (id) { selectBot(id); st.botId = id; savePrefs(); }
    st.setup.open = false;
    await checkNow();
  }
  function removeSetup() {
    removeToken(home);
    st.setup.configured = null;
    st.setup.result = { ok: true, message: '已移除 token：AI 助手改成不啟用' };
    selectBot(OFF); st.botId = OFF; savePrefs();
    checkNow();
  }

  let finish;
  const done = new Promise((r) => { finish = r; });
  const log = [];
  // 不啟用 → bot 是 null（主畫面不接助手）；「直接看示範」一律接示範 AI
  const pick = (deck, via, extra = {}, botOverride) => { savePrefs(); const b = botOverride ?? (st.botId === OFF ? null : st.botId); log.push({ step: 'picked', via, deck, bot: b }); finish({ deck, via, bot: b, ...extra }); };

  async function generate({ topic, pages, quick = false }) {
    if (st.busy) return;
    const gen = quick ? simDef : def;
    if (!gen) { st.error = '找不到模擬 AI 的設定（agents/acp-demo.yaml）'; push(); return; }
    if (!quick && st.botId === OFF) { st.error = '要先按上面的「設定 AI 助手」，設定好才能用 AI 產生'; push(); return; }
    if (!quick && st.auth.state !== 'ok') { st.error = st.auth.message; push(); return; }
    const n = Math.max(DEMO_PAGES.min, Math.min(DEMO_PAGES.max, Number(pages) || DEMO_PAGES.default));
    st.busy = quick ? 'quick' : 'gen'; st.error = null; st.progress = quick ? '' : `請 ${gen.display} 產生 ${n} 頁…\n`;
    st.topic = topic || DEMO_TOPIC; st.pages = n;
    push();
    try {
      fs.mkdirSync(st.dir, { recursive: true });
      const makeAdapter = (d, sessionOptions) => createAcpAdapter({ def: d, sessionOptions, spawnAgent: spawnBuiltinAware, openTools: createToolsOpener({ nodeEnv: { ELECTRON_RUN_AS_NODE: '1' } }) });
      const r = await generateDemoContent({ def: gen, makeAdapter, topic: st.topic, pages: n, cwd: st.dir, onText: (t) => { if (!quick) st.progress = `請 ${gen.display} 產生 ${n} 頁…\n${t.slice(-1200)}`; push(); } });
      const cost = r.cost_usd == null ? null : Math.round(r.cost_usd * 10000) / 10000;
      const p = writeDemoProject(st.dir, r.content, { topic: st.topic, pages: n, agent: gen.id, cost_usd: cost });
      log.push({ step: 'generated', dir: p.dir, pages: r.content.pages.length, cost_usd: cost, title: r.content.title });
      st.progress = '';
      pick(p.deck, 'demo', { demo: { dir: p.dir, pages: r.content.pages.length, cost_usd: cost, agent: gen.display, simulated: Boolean(gen.simulated), quick, topic: st.topic, title: r.content.title } }, quick ? demoBot : undefined);
    } catch (e) {
      st.busy = false; st.error = `產生失敗：${e.message}`;
      log.push({ step: 'error', message: e.message });
      push();
    }
  }

  const onAction = async (e, { action, data }) => {
    if (e.sender !== win.webContents) return;
    if (action === 'ready') { push(); checkNow(); return; }
    if (action === 'auth.check') { checkNow(); return; }
    if (action === 'setup.open') { openSetup(); return; }
    if (action === 'setup.close') { st.setup.open = false; push(); return; }
    if (action === 'setup.terminal') { st.setup.terminal = openSetupTerminal(); push(); return; }
    if (action === 'setup.save') { saveSetup(data?.token); return; }
    if (action === 'setup.remove') { removeSetup(); return; }
    if (action === 'bot.select') { if (data === OFF || config.bots?.[data]) { selectBot(data); st.botId = data; st.error = null; checkNow(); } return; }
    if (action === 'open.project') { const p = st.projects[data?.index]; if (p?.exists) pick(p.deckPath, 'project'); return; }
    if (action === 'open.file') {
      if (smoke) return; // 冒煙測試用步驟裡的路徑（open_file）
      const r = await dialog.showOpenDialog(win, { title: '開啟簡報', properties: ['openFile'], filters: [{ name: '簡報（HTML、PDF）', extensions: ['html', 'htm', 'pdf'] }] });
      if (!r.canceled && r.filePaths[0]) pick(r.filePaths[0], 'file');
      return;
    }
    if (action === 'demo.dir') {
      if (smoke) return;
      const r = await dialog.showOpenDialog(win, { title: '示範專案放在哪個目錄', defaultPath: st.dir, properties: ['openDirectory', 'createDirectory'], buttonLabel: '用這個目錄' });
      if (!r.canceled && r.filePaths[0]) { st.dir = r.filePaths[0]; push(); }
      return;
    }
    if (action === 'demo.generate') generate(data || {});
    if (action === 'demo.quick') generate({ topic: QUICK_TOPIC, pages: 4, quick: true }); // 示範 AI 的範本是 4 頁：封面、為什麼、怎麼做、明天先試一步
  };
  ipcMain.on('start:action', onAction);
  win.on('closed', () => finish(null));
  await win.loadFile(path.join(HERE, 'start.html'));
  if (!hidden) win.show();

  if (smokeStart) runStartSmoke({ win, st, smokeStart, log, pick, finish }).catch((e) => { log.push({ step: 'error', message: e.message }); finish(null); });
  const res = await done;
  ipcMain.removeListener('start:action', onAction);
  if (smoke) fs.writeFileSync(`${smoke}.start.json`, JSON.stringify({ result: res, log }, null, 2));
  if (!win.isDestroyed()) win.destroy();
  return res;
}

// 冒煙步驟：{ "auth": "ok"|"not_logged_in" } 等認證結果；{ "snap": true } 記下畫面；
// { "demo": { "dir", "topic", "pages" } } 填表按「產生並開啟」；{ "quick": true|"<目錄>" } 按「直接看示範」；{ "project": 0 } 按最近的專案；{ "file": "<路徑>" } 開檔；{ "quit": true } 關掉
async function runStartSmoke({ win, st, smokeStart, log, pick, finish }) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (fn, what, ms = 60000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error(`開始畫面等不到：${what}`); await new Promise((r) => setTimeout(r, 50)); } };
  const snap = async () => ({
    bot: st.botId, auth: { ...st.auth }, setup: { open: await js("!document.getElementById('setup').hidden"), checks: st.setup.checks, result: st.setup.result, configured: st.setup.configured ? { mask: st.setup.configured.mask } : null, cmd: Boolean(st.setup.cmd), terminal: st.setup.terminal ? { ok: st.setup.terminal.ok } : null, ai_buttons_hint: await js("document.getElementById('auth-msg').textContent") }, bot_label: await js("document.getElementById('ai-bot').selectedOptions[0]?.textContent ?? null"), quick_disabled: await js("document.getElementById('btn-quick').disabled"), gen_disabled: await js("document.getElementById('btn-gen').disabled"), auth_text: await js("document.getElementById('auth-msg').textContent"),
    projects: await js("[...document.querySelectorAll('#projects li')].map((li) => li.innerText)"), error: await js("document.getElementById('error').hidden ? null : document.getElementById('error').textContent"),
  });
  for (const s of smokeStart) {
    await until(async () => Number(await js('document.body.dataset.seq || 0')) >= st.seq, '畫面畫出最新狀態');
    if (s.auth) { await until(() => st.auth.state === s.auth, `認證狀態 ${s.auth}`, 30000); await until(async () => Number(await js('document.body.dataset.seq || 0')) >= st.seq, '畫面畫出認證結果'); log.push({ step: 'auth', ...(await snap()) }); }
    else if (s.bot) { await js(`(() => { const e = document.getElementById('ai-bot'); e.value = ${JSON.stringify(s.bot)}; e.dispatchEvent(new Event('change')); })()`); await until(() => st.botId === s.bot && st.auth.state !== 'checking', `換成 ${s.bot}`); log.push({ step: 'bot', ...(await snap()) }); }
    else if (s.snap) log.push({ step: 'snap', ...(await snap()) });
    // 設定精靈：setup＝open｜terminal｜remove｜close；setup_save＝要貼的 token（等試問結束）
    else if (s.setup) {
      const n0 = st.seq;
      await js(`document.getElementById(${JSON.stringify({ open: 'btn-setup', terminal: 'btn-setup-term', remove: 'btn-setup-remove', close: 'btn-setup-close' }[s.setup])}).click()`);
      await until(() => st.seq > n0 && (s.setup !== 'open' || st.setup.checks?.network?.ok !== null), `精靈 ${s.setup}`);
      await until(() => st.auth.state !== 'checking', '認證檢查結束', 30000);
      await until(async () => Number(await js('document.body.dataset.seq || 0')) >= st.seq, '畫面畫出精靈');
      log.push({ step: 'setup', action: s.setup, ...(await snap()) });
    } else if (s.setup_save !== undefined) {
      const n0 = st.seq;
      await js(`(() => { document.getElementById('setup-token').value = ${JSON.stringify(s.setup_save)}; document.getElementById('btn-setup-save').click(); })()`);
      await until(() => st.seq > n0 && !st.setup.verifying && st.setup.result !== null, '試問結束', 120000);
      await until(() => st.auth.state !== 'checking', '認證檢查結束', 30000);
      await until(async () => Number(await js('document.body.dataset.seq || 0')) >= st.seq, '畫面畫出結果');
      log.push({ step: 'setup_save', ...(await snap()), input_after: await js("document.getElementById('setup-token').value") });
    }
    else if (s.quick) { if (s.quick !== true) st.dir = s.quick; await js("document.getElementById('btn-quick').click()"); return; }
    else if (s.shot) { try { fs.writeFileSync(s.shot, (await win.webContents.capturePage()).toPNG()); log.push({ step: 'shot', file: s.shot }); } catch (e) { log.push({ step: 'shot', error: e.message }); } }
    else if (s.demo) {
      if (s.demo.dir) st.dir = s.demo.dir;
      await js(`(() => { document.getElementById('demo-topic').value = ${JSON.stringify(s.demo.topic ?? DEMO_TOPIC)}; document.getElementById('demo-pages').value = ${JSON.stringify(String(s.demo.pages ?? DEMO_PAGES.default))}; document.getElementById('btn-gen').click(); })()`);
      if (s.demo.expect_error) { await until(() => Boolean(st.error), '產生失敗的訊息', 60000); log.push({ step: 'demo_error', ...(await snap()) }); }
      else return; // 成功時由 generate 呼叫 pick 結束
    } else if (s.project !== undefined) { await js(`document.querySelector('[data-project="${s.project}"]').click()`); return; }
    else if (s.file) { pick(s.file, 'file'); return; }
    else if (s.quit) { finish(null); return; }
  }
}
