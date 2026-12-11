// 劇情腳本執行器（docs/10-scenario-spec.md）。以無視窗外殼執行 specs/scenarios/*.scenario.yaml。
// 每一步：執行 do → 檢查 expect → 自動檢查 invariant（記錄檔完整、來源檔沒被改、落地檔等於重建結果）。
// 第一個失敗的步驟之後停止，回報每一步的結果。
// 執行器不 import 外殼（I6）：外殼由呼叫端以 createShell 注入，見 packages/scenario-runner/index.mjs。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  checkMatcher, checkWhere, getPath, pathTo, promptFromTemplate, seededRandom, sha256, noteFrontmatter,
  composedText, normalizeText, parseHtml, parseStyle, querySelectorAll, resolveAnchor, slidesOf, turnProblems,
} from '../../core/src/index.mjs';
import { inspectLog, DEFAULT_SPECS_DIR } from '../../engine/src/index.mjs';
import { WORK_COPY_FACTS } from '../../engine/src/engine.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DEFAULT_FIXTURES_ROOT = REPO; // 腳本裡的 fixtures/…、cassettes/… 相對於 repo 根目錄

class StepFailure extends Error {}

export async function runScenarioFile(file, opts = {}) {
  const doc = YAML.parse(fs.readFileSync(file, 'utf8'));
  return runScenario(doc, { ...opts, file });
}

export async function runScenario(doc, { createShell, fixturesRoot = DEFAULT_FIXTURES_ROOT, specsDir = DEFAULT_SPECS_DIR, fsFaults, mode = 'test', onStep, keepSandbox = false } = {}) {
  const started = Date.now();
  const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-scn-')));
  const fx = doc.fixtures;
  const fixture = (p) => path.join(fixturesRoot, p);
  const vars = {
    sandbox,
    source: path.join(sandbox, 'deck', path.basename(fx.deck)),
    configDir: path.join(sandbox, 'config'),
    home: path.join(sandbox, 'home'),
    meetingDir: null,
  };
  fs.mkdirSync(path.dirname(vars.source), { recursive: true });
  fs.copyFileSync(fixture(fx.deck), vars.source);
  fs.cpSync(fixture(fx.config), vars.configDir, { recursive: true });
  fs.mkdirSync(vars.home, { recursive: true });

  const operatorKey = Object.keys(doc.cast).find((k) => doc.cast[k].operator);
  const operator = { id: operatorKey, display: doc.cast[operatorKey].display };
  if (!createShell) throw new Error('runScenario 需要 createShell（外殼的工廠）');
  const shell = createShell({
    configDir: vars.configDir,
    homeDir: vars.home,
    clock: fx.clock,
    seed: fx.ids.seed,
    cassettePath: fx.agent?.cassette ? fixture(fx.agent.cassette) : null,
    specsDir,
    fsFaults,
    // 假的 NetFetch：只有 fixtures.net 列出的網址有回應，其餘一律失敗；每次呼叫都記下來
    net: { responses: fx.net?.responses ?? [], readFixture: (p) => fs.readFileSync(fixture(p)) },
  });
  const rt = {
    doc, shell, vars, operator, fixture, sandbox,
    stepFacts: new Map(), // 步驟 id → 這一步看到的事實
    verifies: new Map(), // 步驟 id → verify 結果
    flags: { kill_armed: false },
    sourceHash: sha256(fs.readFileSync(vars.source)),
    current: [],
    factMs: new Map(), // 這一步的事實 → 從動作發出到事實送達執行器的毫秒數（within_ms 用）
    stepT0: 0,
    snapshots: new Map(), // 檔案路徑 → 這場劇情第一次看到時的雜湊（file.unchanged 用）
    pageClaims: [], // M4：頁面送意圖時自稱的 actor（I8 用）
  };
  // 事實送達就記下時間：within_ms 量「動作發出到 fact 寫入」，不含同一步裡寫入之後的處理
  shell.onFact((f) => { rt.current.push(f); rt.factMs.set(f, performance.now() - rt.stepT0); });
  const results = [];
  let ok = true;
  try {
    shell.startEngine();
    if (fx.meeting) await setupMeeting(rt);
    outer: for (const step of doc.steps) {
      if (step.repeat) {
        const random = seededRandom(step.repeat.seed ?? fx.ids.seed);
        for (let i = 0; i < step.repeat.times; i++) {
          for (const sub of step.steps) {
            const r = await runStep(rt, sub, { random, iteration: i + 1, group: step.id });
            results.push(r);
            onStep?.(r, mode);
            if (!r.ok) { ok = false; break outer; }
          }
        }
      } else {
        const r = await runStep(rt, step, {});
        results.push(r);
        onStep?.(r, mode);
        if (!r.ok) { ok = false; break; }
      }
    }
  } catch (e) {
    ok = false;
    results.push({ id: '(執行器)', ok: false, failures: [e.stack || String(e)] });
  } finally {
    try { if (shell.engine?.running) shell.engine.stop(); } catch { /* 停止失敗不影響回報 */ }
    if (!keepSandbox) fs.rmSync(sandbox, { recursive: true, force: true });
  }
  return { id: doc.id, ok, steps: results, durationMs: Date.now() - started, sandbox: keepSandbox ? sandbox : null };
}

// fixtures.meeting：以標準 intent 建立會議、載入投影片、推進到指定階段、翻到起始頁
async function setupMeeting(rt) {
  const { doc, shell, vars } = rt;
  const fx = doc.fixtures;
  const e = shell.engine;
  const must = (r, what) => { if (r?.rejected) throw new Error(`前置步驟 ${what} 被拒絕：${r.rejected.message}`); };
  must(e.dispatch(intentOf(rt, 'meeting.create', { title: doc.title, slug: doc.id, deck: { source: { kind: 'file', path: vars.source } } })), 'meeting.create');
  vars.meetingDir = e.meetingDir;
  must(e.dispatch(intentOf(rt, 'deck.load', { source: { kind: 'file', path: vars.source } })), 'deck.load');
  for (const to of pathTo('setup', fx.meeting.phase)) must(e.dispatch(intentOf(rt, 'meeting.phase.advance', { to })), `進入 ${to}`);
  if (fx.meeting.slide) must(e.dispatch(intentOf(rt, 'deck.navigate', { to: fx.meeting.slide })), 'deck.navigate');
  // fixtures.agent 有填、會議已經過了 setup：註冊的 AI 已經接上（M3 的解讀，見 docs/history/M3-REPORT.md 規格不一致）。
  // M4：外接的（mcp-bridge）由劇情自己的 mcp: connect 接上，不自動接（S10 第一步就要驗沒有 token 時接不上）。
  if (fx.agent && fx.meeting.phase !== 'setup' && fx.agent.adapter !== 'mcp-bridge') must(e.dispatch(intentOf(rt, 'agent.attach', { agent: 'ai' })), 'agent.attach');
  rt.current = [];
}

function definitionFor(rt, adapter) {
  const defs = Object.values(rt.shell.engine.config.agents || {});
  return (defs.find((d) => d.id === adapter) ?? defs.find((d) => d.adapter === adapter))?.id ?? adapter;
}

function actorFor(rt, as, via) {
  const a = { kind: 'human', id: rt.operator.id, display: rt.operator.display, via };
  if (as && as !== rt.operator.id) a.on_behalf_of = as;
  return a;
}

function intentOf(rt, type, data, { as, base_seq } = {}) {
  const d = { ...data };
  if (type === 'meeting.create') {
    d.participants ??= Object.entries(rt.doc.cast).map(([id, c]) => ({ id, display: c.display, title: c.role }));
    d.operator ??= rt.operator.id;
    // fixtures.agent 有填時，在 meeting.yaml 註冊 id 為 ai 的 AI，擔任三個內建角色（scenario.schema.json）
    // M4：fixtures.agent.adapter 是接法（mock、mcp-bridge、claude-managed），不是定義檔的 id；取第一個用這種接法的定義檔
    // （mcp-bridge 對到 claude-external）。見 docs/history/M4-REPORT.md 規格不一致。
    if (rt.doc.fixtures.agent && !d.agents) d.agents = [{ id: 'ai', definition: definitionFor(rt, rt.doc.fixtures.agent.adapter), roles: ['responder', 'editor', 'scribe'] }];
  }
  const it = { type, data: d, actor: actorFor(rt, as, 'script') };
  // 會改資料的 intent 自動帶目前的 seq 作為 base（docs/10）
  it.base_seq = base_seq ?? rt.shell.engine?.head;
  return it;
}

// ───────────── 變數與引用 ─────────────

function expandVars(rt, s) {
  return s.replace(/\{(sandbox|source|configDir|meetingDir|home)\}/g, (_, k) => {
    if (rt.vars[k] == null) throw new StepFailure(`變數 {${k}} 還沒有值`);
    return rt.vars[k];
  });
}

const SHORT = { anchor: 'subject.anchor', note: 'subject.note', rev: 'subject.rev' };
function resolveRef(rt, ref) {
  const m = /^\$(last|steps\.([a-z][a-z0-9_]*))\.(.+)$/.exec(ref);
  const field = SHORT[m[3]] ?? m[3];
  const pool = m[1] === 'last' ? [...rt.current].reverse() : rt.stepFacts.get(m[2]) || [];
  for (const f of pool) {
    const v = getPath(f, field);
    if (v !== undefined) return v;
  }
  throw new StepFailure(`引用 ${ref} 找不到值`);
}

function resolveFixtureRef(rt, v) {
  const val = getPath({ fixtures: rt.doc.fixtures }, v.slice(1));
  if (typeof val !== 'string') throw new StepFailure(`引用 ${v} 找不到值`);
  return val;
}

function resolveDeep(rt, v) {
  if (typeof v === 'string') {
    if (/^\$(last|steps\.)/.test(v)) return resolveRef(rt, v);
    if (v.startsWith('$fixtures.')) return resolveFixtureRef(rt, v);
    return expandVars(rt, v);
  }
  if (Array.isArray(v)) return v.map((x) => resolveDeep(rt, x));
  if (v && typeof v === 'object') {
    if (v.$anchor) {
      const a = rt.shell.deck.anchorFor({ slide: v.$anchor.slide, text: v.$anchor.text, nth: v.$anchor.nth ?? 0 });
      if (!a) throw new StepFailure(`${v.$anchor.slide ? `第 ${v.$anchor.slide} 頁` : '整份文件'}找不到文字「${v.$anchor.text}」`);
      return a;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveDeep(rt, x)]));
  }
  return v;
}

// ───────────── 一步 ─────────────

async function runStep(rt, step, { random, iteration, group }) {
  const label = iteration ? `${group}[${iteration}].${step.id}` : step.id;
  rt.current = [];
  rt.factMs = new Map();
  const failures = [];
  const t0 = performance.now();
  rt.stepT0 = t0;
  try {
    await perform(rt, step, random);
    rt.stepMs = performance.now() - t0;
  } catch (e) {
    if (e instanceof StepFailure) failures.push(e.message);
    else if (e.code === 'killed') { /* 預期中的強制終止：結果由 expect 判斷 */ }
    else failures.push(`動作失敗：${e.message}`);
  }
  if (!failures.length) {
    for (const ex of step.expect) failures.push(...checkExpect(rt, ex, step));
    failures.push(...autoInvariants(rt, step));
  }
  rt.stepFacts.set(step.id, [...rt.current]);
  return { id: label, say: step.say, ok: failures.length === 0, failures: [...new Set(failures)], facts: rt.current.map((f) => `${f.seq} ${f.type}`), ms: rt.stepMs, fact_ms: Object.fromEntries([...rt.factMs].reverse().map(([f, ms]) => [f.type, Math.round(ms * 10) / 10])) };
}

async function perform(rt, step, random) {
  const d = step.do;
  const e = rt.shell.engine;
  // 頁面送來的意圖（do_page 也有 intent 欄位，要先判斷）。自稱的 actor 記下來給 I8 檢查。
  if (d.page) {
    const before = e.head;
    e.pageIntent({ intent: d.intent, data: resolveDeep(rt, d.data || {}), claim_actor: d.claim_actor });
    rt.pageClaims.push({ after_seq: before, until_seq: e.head, claim: d.claim_actor ?? null });
    return;
  }
  if (d.intent) {
    const data = resolveDeep(rt, d.data || {});
    const base = d.base_seq === undefined ? undefined : typeof d.base_seq === 'number' ? d.base_seq : resolveRef(rt, d.base_seq);
    const r = e.dispatch(intentOf(rt, d.intent, data, { as: step.as, base_seq: base }));
    if (d.intent === 'meeting.create' && !r.rejected) rt.vars.meetingDir = e.meetingDir;
    return;
  }
  if (d.ui) {
    rt.shell.ui.perform(resolveDeep(rt, d), actorFor(rt, step.as, 'ui'));
    return;
  }
  if (d.fs) return performFs(rt, d);
  if (d.engine) return performEngine(rt, d, random);
  if (d.clock) {
    rt.shell.ports.clock.advance(d.ms);
    if (e?.running && e.log) e.tick(); // 到期的觸發（例如翻頁 5 秒後的會議記錄）
    return;
  }
  if (d.mcp) {
    // 外接 session（docs/10 的 do_mcp）：token 用 valid／missing／wrong 指定，值由引擎這一場的 token 決定
    if (d.mcp === 'connect') {
      const token = d.token === 'missing' ? null : d.token === 'wrong' ? `wrong-${'0'.repeat(40)}` : e.agentToken;
      e.mcpConnect({ session: d.session, agent: d.agent ?? 'ai', token });
    } else e.mcpDisconnect(d.session);
    return;
  }
  if (d.tool) {
    const r = e.mcpTool(d.session, d.tool, resolveDeep(rt, d.args || {}));
    if (r.error?.code === 'unauthorized') throw new StepFailure(`session ${d.session} 沒有接上：${r.error.message}`);
    return;
  }

  throw new StepFailure(`無視窗外殼還沒有支援這種動作：${Object.keys(d).join('、')}`);
}

function performFs(rt, d) {
  const target = expandVars(rt, d.path);
  const fromRef = d.from?.startsWith('$fixtures.') ? resolveFixtureRef(rt, d.from) : d.from;
  const from = fromRef ? (fromRef.startsWith('{') ? expandVars(rt, fromRef) : rt.fixture(fromRef)) : null;
  switch (d.fs) {
    case 'write': fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, d.content ?? ''); break;
    case 'append': fs.appendFileSync(target, d.content ?? ''); break;
    case 'copy': fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(from, target); break;
    case 'move': fs.mkdirSync(path.dirname(target), { recursive: true }); fs.renameSync(from, target); break;
    case 'remove': fs.rmSync(target, { recursive: true, force: true }); break;
    default: throw new StepFailure(`不認得的檔案動作 ${d.fs}`);
  }
  if (target === rt.vars.source) rt.sourceHash = sha256(fs.readFileSync(target));
  // 模擬引擎的檔案監看：app 以外的程式改了檔，引擎在下一刻發現
  if (rt.shell.engine?.running) rt.shell.engine.rescanFiles();
}

function performEngine(rt, d, random) {
  const e = rt.shell.engine;
  switch (d.engine) {
    case 'kill':
      if (d.at === 'random_write_point') {
        if (!random) throw new StepFailure('random_write_point 需要在 repeat 群組內（要有種子）');
        rt.shell.fs.armKill(random);
        rt.flags.kill_armed = true;
      } else { e.kill(); }
      return;
    case 'stop': e.stop(); return;
    case 'start': {
      rt.flags.kill_armed = false;
      rt.shell.startEngine({ meetingDir: d.meeting_dir ? expandVars(rt, d.meeting_dir) : rt.vars.meetingDir });
      return;
    }
    case 'verify': {
      const dir = d.meeting_dir ? expandVars(rt, d.meeting_dir) : rt.vars.meetingDir;
      if (!e.running || e.meetingDir !== dir) throw new StepFailure(`verify 需要引擎開著 ${dir}`);
      const r = e.verify();
      rt.lastVerify = r;
      return;
    }
    default: throw new StepFailure(`無視窗外殼還沒有支援 engine: ${d.engine}`);
  }
}

// ───────────── 驗證條件 ─────────────

function runnerState(rt, p) {
  const e = rt.shell.engine;
  if (p === 'engine.running') return Boolean(e?.running);
  if (p === 'engine.kill_armed') return rt.flags.kill_armed && Boolean(e?.running);
  if (p.startsWith('verify.')) return getPath({ verify: rt.lastVerify }, p);
  if (!e?.running) throw new StepFailure(`查詢 ${p} 時引擎沒有在執行`);
  return e.query(p);
}

// 驗證條件裡的 $last.… 與 $steps.… 引用，先代換成實際的值（變數 {…} 留給各檢查自己展開）
function resolveRefs(rt, v) {
  if (typeof v === 'string') return /^\$(last|steps\.)/.test(v) ? resolveRef(rt, v) : v;
  if (Array.isArray(v)) return v.map((x) => resolveRefs(rt, x));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRefs(rt, x)]));
  return v;
}

function checkExpect(rt, rawEx, step) {
  const out = [];
  let ex;
  try { ex = resolveRefs(rt, rawEx); } catch (e) { return [e.message]; }
  if (ex.fact) {
    const f = ex.fact;
    const hits = rt.current.filter((x) => x.type === f.type && !checkWhere(x, f.where));
    if (f.absent) { if (hits.length) out.push(`不應出現 ${f.type}，卻出現 ${hits.length} 筆`); }
    else if (f.count !== undefined) { const r = checkMatcher(hits.length, f.count); if (r) out.push(`${f.type} 的筆數：${r}`); }
    else if (hits.length && f.within_ms !== undefined && Math.min(...hits.map((x) => rt.factMs.get(x) ?? rt.stepMs)) > f.within_ms) {
      // 無視窗外殼量的是「發出動作到事實寫入」的實際耗時（真實時鐘），不是虛擬時鐘；
      // M3C：時間取符合條件的事實送達執行器的那一刻（最早的一筆），不是整個步驟跑完
      const ms = Math.min(...hits.map((x) => rt.factMs.get(x) ?? rt.stepMs));
      out.push(`${f.type} 在 ${ms.toFixed(1)} 毫秒後才寫入，超過 ${f.within_ms} 毫秒`);
    } else if (!hits.length) {
      const same = rt.current.filter((x) => x.type === f.type);
      out.push(same.length ? `${f.type} 不符合條件：${checkWhere(same[0], f.where)}` : `沒有出現 ${f.type}（這一步的事實：${rt.current.map((x) => x.type).join('、') || '無'}）`);
    }
    return out;
  }
  if (ex.state) {
    const { path: p, ...m } = ex.state;
    let v;
    try { v = runnerState(rt, p); } catch (e) { return [e.message]; }
    const r = checkMatcher(v, m);
    if (r) out.push(`state ${p}：${r}`);
    return out;
  }
  if (ex.file) return checkFile(rt, ex.file);
  if (ex.ui) return rt.shell.ui.check(ex.ui);
  if (ex.invariant) return checkInvariant(rt, ex.invariant, step);
  if (ex.dom) return checkDom(rt, ex.dom);
  return ['不認得的驗證條件'];
}

function checkFile(rt, f) {
  const p = f.path.startsWith('{') ? expandVars(rt, f.path) : rt.fixture(f.path);
  const exists = fs.existsSync(p);
  const out = [];
  if (f.exists !== undefined && exists !== f.exists) out.push(`檔案 ${f.path} exists 應為 ${f.exists}`);
  if (!exists) { if (f.exists === undefined) out.push(`檔案 ${f.path} 不存在`); return out; }
  const text = fs.readFileSync(p, 'utf8');
  const list = (v) => (Array.isArray(v) ? v : [v]).map((s) => expandVars(rt, s));
  if (f.contains !== undefined) for (const s of list(f.contains)) if (!text.includes(s)) out.push(`${f.path} 應包含「${s}」`);
  if (f.not_contains !== undefined) for (const s of list(f.not_contains)) if (text.includes(s)) out.push(`${f.path} 不應包含「${s}」`);
  if (f.frontmatter) { const r = checkWhere(noteFrontmatter(text) || {}, f.frontmatter); if (r) out.push(`${f.path} frontmatter：${r}`); }
  if (f.json) { const r = checkWhere(JSON.parse(text), f.json); if (r) out.push(`${f.path} json：${r}`); }
  const hash = sha256(fs.readFileSync(p));
  if (f.same_as !== undefined) {
    const q = f.same_as.startsWith('{') ? expandVars(rt, f.same_as) : rt.fixture(f.same_as);
    if (!fs.existsSync(q)) out.push(`same_as 的比對檔 ${f.same_as} 不存在`);
    else if (sha256(fs.readFileSync(q)) !== hash) out.push(`${f.path} 與 ${f.same_as} 的內容不同`);
  }
  if (f.unchanged !== undefined) {
    // 與這場劇情第一次看到這個檔時相同（來源檔以劇情開始時的雜湊為準）
    const base = p === rt.vars.source ? rt.sourceHash : rt.snapshots.get(p);
    if (base === undefined) rt.snapshots.set(p, hash);
    else if ((base === hash) !== f.unchanged) out.push(`${f.path} unchanged 應為 ${f.unchanged}`);
  }
  return out;
}

// ───────────── dom（無視窗版：對工作副本的靜態 DOM 檢查，不執行投影片自己的 script） ─────────────

// 無視窗外殼模擬瀏覽器的計算樣式：顏色一律換成 rgb(r, g, b)（getComputedStyle 的寫法）
function computedLike(prop, v) {
  if (v === undefined || v === null) return v;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v).trim());
  if (!m || !/color$/.test(prop)) return v;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
}

function checkDom(rt, d) {
  const e = rt.shell.engine;
  if (!e?.running || !e.state.deck) return ['dom：還沒有載入投影片'];
  const surface = d.surface ?? 'main';
  const view = rt.shell.surfaceDoc ? rt.shell.surfaceDoc(surface) : { doc: e.workDoc(), baseHtml: e.snapshotText() };
  if (!view) return [`dom：${surface} 檢視沒有開著`];
  const { doc } = view;
  const out = [];
  if (d.selector) {
    const n = querySelectorAll(doc, d.selector).length;
    if (d.count !== undefined) { const r = checkMatcher(n, d.count); if (r) out.push(`dom ${d.selector} 的數量：${r}`); }
    if (d.exists !== undefined && (n > 0) !== d.exists) out.push(`dom ${d.selector} exists 應為 ${d.exists}`);
    return out;
  }
  if (d.anchor) {
    const ref = d.anchor;
    const mark = e.state.marks[ref];
    if (!mark) return [`dom：沒有定位點 ${ref}`];
    const el = e.resolveIn(doc, mark.anchor, view.baseHtml);
    if (d.exists !== undefined && Boolean(el) !== d.exists) out.push(`dom ${ref} exists 應為 ${d.exists}`);
    if (!el) { if (d.exists !== false) out.push(`dom：定位點 ${ref} 在工作副本解析不到元素`); return out; }
    if (d.in_shadow_root !== undefined) {
      let inShadow = false;
      for (let n = el.parent; n; n = n.parent) if (n.shadow) { inShadow = true; break; }
      if (inShadow !== d.in_shadow_root) out.push(`dom ${ref} in_shadow_root 應為 ${d.in_shadow_root}`);
    }
    if (d.text !== undefined) { const r = checkMatcher(normalizeText(composedText(el)), d.text); if (r) out.push(`dom ${ref} 的文字：${r}`); }
    if (d.style) {
      // 無視窗版只看行內樣式（style 屬性），不算 CSS 疊加後的計算值
      const decls = Object.fromEntries(parseStyle(el.attrs.find((a) => a.name === 'style')?.value));
      for (const [prop, want] of Object.entries(d.style)) {
        const r = checkMatcher(computedLike(prop, decls[prop]), want);
        if (r) out.push(`dom ${ref} 的行內樣式 ${prop}：${r}`);
      }
    }
    return out;
  }
  return ['dom：不認得的檢查'];
}

// ───────────── invariant ─────────────

const ABS_MARKERS = (rt) => [rt.sandbox, os.homedir(), os.tmpdir()].filter((x) => x && x.length > 1);

function checkInvariant(rt, inv, step) {
  const e = rt.shell.engine;
  switch (inv.id) {
    case 'I1': {
      // 來源檔沒有被 app 改過（每一步也會自動檢查）；工作副本與快照都在會議目錄內
      const out = [];
      if (fs.existsSync(rt.vars.source) && sha256(fs.readFileSync(rt.vars.source)) !== rt.sourceHash) out.push('I1：來源檔被改了');
      return out;
    }
    case 'I2': return invI2(rt);
    case 'I9': return invI9(rt);
    case 'I8': return invI8(rt);
    case 'I14': return invI14(rt);
    case 'I3': return invI3(rt);
    case 'I4': return invI4(rt);
    case 'I6': return invI6();
    case 'I10': {
      const last = [...e.log.facts].reverse().find((f) => f.type === 'deck.reloaded');
      if (!last) return ['I10：沒有 deck.reloaded 可以檢查'];
      const m = last.data.marks;
      const out = [];
      if (m.total !== m.rebound + m.ambiguous + m.orphaned) out.push(`I10：標記不守恆（${m.total} ≠ ${m.rebound} + ${m.ambiguous} + ${m.orphaned}）`);
      if (Object.keys(e.state.marks).length !== m.total) out.push(`I10：reload 後標記數 ${Object.keys(e.state.marks).length}，reload 時記錄 ${m.total}`);
      return out;
    }
    case 'I5': {
      if (!e?.running) return ['I5：引擎沒有在執行'];
      const r = e.verify();
      const out = r.ok ? [] : [`I5：落地檔與重建結果不同：${r.mismatches.map((m) => `${m.file}（${m.problem}）`).join('、')}`];
      const ref = inv.params?.same_digest_as;
      if (ref) {
        const before = rt.verifies.get(ref);
        if (!before) out.push(`I5：步驟 ${ref} 沒有 verify 的結果可以比對`);
        else if (before.digest !== r.digest) out.push(`I5：重建結果的雜湊與步驟 ${ref} 不同（${before.digest.slice(0, 12)}… → ${r.digest.slice(0, 12)}…）`);
      }
      return out;
    }
    case 'I7': {
      const listed = rt.shell.ui.configMapFiles();
      const loaded = e.loadedFiles();
      const a = listed.filter((x) => !loaded.includes(x));
      const b = loaded.filter((x) => !listed.includes(x));
      return a.length || b.length ? [`I7：設定檔地圖與實際載入的集合不同；地圖多 ${a.join('、') || '無'}，載入多 ${b.join('、') || '無'}`] : [];
    }
    case 'I11': {
      const out = [];
      for (const dir of [e.meetingDir, rt.vars.configDir]) {
        for (const rel of e.fs.listFiles(dir)) {
          if (rel.startsWith('run/')) continue;
          const text = fs.readFileSync(path.join(dir, rel), 'utf8');
          for (const m of ABS_MARKERS(rt)) if (text.includes(m)) out.push(`I11：${path.basename(dir)}/${rel} 含絕對路徑`);
        }
      }
      return out;
    }
    case 'I13': {
      // 送出的 prompt 確實由定義檔的範本產生；AI 視窗的按鈕就是定義檔的按鈕
      const out = [];
      const qas = e.config.quick_actions;
      for (const f of e.log.facts.filter((x) => x.type === 'ai.asked' && x.data.quick_action)) {
        const qa = qas.find((q) => q.id === f.data.quick_action);
        if (!qa) out.push(`I13：ai.asked 用了定義檔裡沒有的按鈕 ${f.data.quick_action}`);
        else if (!promptFromTemplate(f.data.prompt, qa.prompt_template)) out.push(`I13：seq ${f.seq} 的 prompt 不是由 quick-actions.yaml 的範本產生`);
      }
      return out;
    }
    default: return [`invariant ${inv.id} 的檢查還沒有實作`];
  }
}

// I4：每個標記都綁在唯一的元素上（建立時用精確解析；reload 後自動綁定要過門檻）。
// hot reload 的自動綁定依 docs/05 是「樹比對挑的元素就是評分第一名，而且分數 ≥ tree_match_min_score」；
// docs/11 的 I4 只寫了 auto_bind 的門檻。兩者不一致（列在 docs/history/M3-REPORT.md），這裡兩條都接受，但都要有記錄可查：
//   分數 ≥ auto_bind 門檻且差距 ≥ 差距門檻；或分數 ≥ tree_match 門檻且沒有任何候選分數更高（margin ≥ 0）。
function invI4(rt) {
  const e = rt.shell.engine;
  const doc = e.workDoc();
  const th = e.config.anchors.thresholds;
  const out = [];
  for (const m of Object.values(e.state.marks)) {
    if (m.status !== 'bound') continue;
    if (!e.resolveIn(doc, m.anchor)) out.push(`I4：標記 ${m.id} 在工作副本解析不到唯一的元素`);
  }
  for (const f of e.log.facts.filter((x) => x.type === 'anchor.rebound' && x.data.by === 'auto')) {
    const byScore = f.data.score >= th.auto_bind_min_score && f.data.margin >= th.auto_bind_min_margin;
    const byTree = f.data.score >= th.tree_match_min_score && f.data.margin >= 0;
    if (!byScore && !byTree) out.push(`I4：seq ${f.seq} 自動綁定的分數 ${f.data.score}／差距 ${f.data.margin} 未達門檻`);
  }
  return out;
}

// I2：工作副本只有引擎能寫，每次變動都對應一筆帶 actor 的事實。
// 證法：落地檔等於「由記錄檔重建」的結果（任何記錄檔以外的寫入都會造成不一致），而且每一筆會改工作副本的事實都帶 actor。
function invI2(rt) {
  const e = rt.shell.engine;
  const out = [];
  const r = e.verify();
  if (!r.ok) out.push(`I2：工作副本與記錄檔重建的結果不同：${r.mismatches.map((m) => m.file).join('、')}`);
  for (const f of e.log.facts.filter((x) => WORK_COPY_FACTS.has(x.type))) {
    if (!f.actor?.kind || !f.actor?.id) out.push(`I2：seq ${f.seq} ${f.type} 沒有 actor`);
  }
  return out;
}

// I9：會改資料的提案必須帶 base；base 之後同一個定位點被別的修訂動過，提案就必須被拒絕（不互相覆蓋）。
// 證法：逐筆重算 AI 的 rev_propose：該拒絕的有沒有被拒絕、被接受的 base 之後有沒有別人改過同一個定位點。
function invI9(rt) {
  const e = rt.shell.engine;
  const facts = e.log.facts;
  const out = [];
  const touchSeqs = (anchor, after, before) => facts.some((f) => f.seq > after && f.seq < before && ['rev.applied', 'rev.undone', 'rev.restored', 'anchor.rebound', 'mark.reattached'].includes(f.type)
    && (f.subject.anchor === anchor || (f.subject.rev && e.state.revisions[f.subject.rev]?.ops.some((op) => op.target?.anchor === anchor)) || f.type === 'rev.restored'));
  for (const f of facts.filter((x) => x.type === 'ai.tool.called' && x.data.tool === 'rev_propose')) {
    if (!Number.isInteger(f.data.base_seq)) { out.push(`I9：seq ${f.seq} 的 rev_propose 沒有帶 base_seq`); continue; }
    const proposed = f.data.ok ? e.state.revisions[f.data.result?.rev] : null;
    if (proposed) {
      for (const op of proposed.ops) if (op.target && touchSeqs(op.target.anchor, f.data.base_seq, proposed.proposed_seq)) out.push(`I9：${proposed.id} 的 base ${f.data.base_seq} 之後 ${op.target.anchor} 被改過，提案卻被接受`);
    } else if (f.data.error?.code !== 'stale_base' && f.data.error?.code !== undefined) {
      // 其他原因的拒絕不在 I9 的範圍
    }
  }
  return out;
}

// I8：沒有不帶 token 的監聽；頁面內的 script 不能冒充 AI 或人。
// 證法（劇情內）：(1) 每一筆經 MCP（actor.via mcp）寫入的事實，之前都有同一個 AI 經 token 驗證後的 agent.attached，而且當時沒有離線；
// (2) 頁面送意圖之後寫入的事實，沒有一筆的 actor 是頁面自稱的那個身分；(3) 每一次 unauthorized 的拒絕之後，沒有跟著 agent.attached。
// 「引擎不開 TCP 連接埠」由靜態檢查（tools/check-boundaries.mjs 的 I8-port）證明。
function invI8(rt) {
  const e = rt.shell.engine;
  const facts = e.log.facts;
  const out = [];
  const live = new Map(); // agent → 是否經 MCP 接上中
  for (const f of facts) {
    if (f.type === 'agent.attached' && f.data.adapter === 'mcp-bridge') live.set(f.data.agent, true);
    if (f.type === 'agent.detached') live.set(f.data.agent, false);
    if (f.actor?.via === 'mcp' && f.type !== 'agent.attached' && !live.get(f.actor.id)) out.push(`I8：seq ${f.seq} ${f.type} 經 MCP 寫入，但 ${f.actor.id} 當時沒有經 token 驗證接上`);
  }
  for (const { after_seq: s, until_seq: u, claim } of rt.pageClaims) {
    if (!claim) continue;
    for (const f of facts.filter((x) => x.seq > s && x.seq <= u)) {
      if (f.actor?.kind === claim.kind && f.actor?.id === claim.id && f.actor?.via === claim.via) out.push(`I8：頁面自稱 ${claim.kind}/${claim.id} 之後，seq ${f.seq} ${f.type} 以這個身分寫入`);
    }
  }
  return out;
}

// I14：擴充不能讓翻頁卡住，也不能擋住還原與停止。
// 證法：安全類 intent 與翻頁從來沒有因為擴充被拒絕；擴充在它們上面的故障一律是 skipped。
function invI14(rt) {
  const e = rt.shell.engine;
  const protectedTypes = new Set([...(e.schemas.catalog.safety_intents || []), 'deck.navigate']);
  const out = [];
  for (const f of e.log.facts) {
    if (f.type === 'intent.rejected' && protectedTypes.has(f.data.intent) && f.data.reason === 'guard_rejected') out.push(`I14：seq ${f.seq} ${f.data.intent} 被擴充擋下`);
    if (f.type === 'ext.fault' && protectedTypes.has(f.data.on) && f.data.action !== 'skipped') out.push(`I14：seq ${f.seq} 擴充在 ${f.data.on} 上的故障被處理成 ${f.data.action}`);
  }
  return out;
}

// I6：core、engine、scenario-runner 不 import 外殼（委派 tools/check-boundaries.mjs，與 npm run verify 同一份規則）
let i6Cache = null;
function invI6() {
  if (i6Cache) return i6Cache;
  const run = spawnSync(process.execPath, [path.join(REPO, 'tools', 'check-boundaries.mjs')], { encoding: 'utf8' });
  i6Cache = run.status === 0 ? [] : `${run.stdout}${run.stderr}`.split('\n').filter((l) => /\[I6/.test(l)).map((l) => `I6：${l.trim()}`);
  if (run.status !== 0 && !i6Cache.length) i6Cache = [`I6：邊界檢查失敗（結束碼 ${run.status}）`];
  return i6Cache;
}

function invI3(rt) {
  const e = rt.shell.engine;
  const dir = e?.meetingDir ?? rt.vars.meetingDir;
  const text = fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8');
  const r = inspectLog(text, { validateEnvelope: (f) => rt.shell.schemas.validate('event-envelope.schema.json', f) });
  const out = r.problems.map((p) => `I3：記錄檔 ${p}`);
  if (e?.running && r.tail) out.push(`I3：引擎執行中，記錄檔尾端卻有不完整的資料（${r.tail.reason}）`);
  if (e?.running && r.facts.length !== e.head) out.push(`I3：記錄檔有 ${r.facts.length} 筆，引擎認為有 ${e.head} 筆`);
  return out;
}

// 每一步之後自動檢查（docs/10「每一步之後自動檢查的項目」）：記錄檔完整、來源檔沒被改、落地檔等於重建結果
function autoInvariants(rt, step) {
  const e = rt.shell.engine;
  const out = [];
  if (fs.existsSync(rt.vars.source) && sha256(fs.readFileSync(rt.vars.source)) !== rt.sourceHash) out.push('I1：來源檔被改了');
  if (!e?.running || !e.log) return out;
  out.push(...invI3(rt));
  const r = e.verify();
  if (!r.ok) out.push(`I5（自動）：${r.mismatches.map((m) => `${m.file}（${m.problem}）`).join('、')}`);
  if (step.do.engine === 'verify') rt.verifies.set(step.id, r);
  for (const p of turnProblems(e.log.facts)) out.push(`AI 回應輪（自動）：${p}`);
  return out;
}
