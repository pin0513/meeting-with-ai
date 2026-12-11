// 引擎：意圖 → 檢查 → 提交 → 事實（docs/03-event-lifecycle.md）。
// 不 import 任何外殼；對外界的依賴全部經 ports（FsPort、ClockPort、IdPort、AgentAdapterPort）傳入。
import path from 'node:path';
import YAML from 'yaml';
import {
  applyFact, applyOps, assertPhasesMatchCatalog, buildAnchor, canAdvance, detectProfile, getPath, initialState,
  isUserNote, localId, noteBodyOf, parseHtml, renderMinutes, renderNoteFile, renderTemplate, sha256, slidesOf, OpNotSupported, OpTargetMissing,
  OpVerifyFailed, SUPPORTED_OPS, invertOp, locateForOp, opKey, planReload, readOpValue, replay, sameOpValue,
} from '../../core/src/index.mjs';
import { EventLog } from './log.mjs';
import { loadConfig, hashTree, kindOf } from './config-loader.mjs';
import { compareLanded, digestOf, expectedLanded } from './landed.mjs';
import { ENGINE_ACTOR, Rejection } from './common.mjs';
import { AI_HANDLERS, AI_METHODS, initAi } from './agents/ai.mjs';

export const ENGINE_VERSION = '0.1.0';
const NOTE_BODY_MAX_BYTES = 8192; // docs/04：超過 8 KB 改存 blobs/（M1 尚未實作 blob，超過時拒絕）

export { Rejection };
export class EngineKilled extends Error {
  constructor() { super('引擎在寫入途中被強制終止'); this.code = 'killed'; }
}
export class EngineNotRunning extends Error {
  constructor() { super('引擎沒有在執行'); this.code = 'not_running'; }
}

const MEETING_FILE = 'meeting.yaml';
const RESOLVED_FILE = 'config.resolved.json';

export class Engine {
  /**
   * @param {object} o
   * @param {object} o.ports  { fs, clock, ids, adapters: (definition, agentId) => adapter, net?: NetFetchPort }
   * @param {object} o.paths  { specsDir, configDir, homeDir }
   * @param {string} o.shell  'electron' | 'tauri' | 'headless'
   * @param {string} o.platform
   * @param {object} o.schemas  loadSchemas(...) 的結果
   */
  constructor({ ports, paths, shell, platform, schemas }) {
    this.fs = ports.fs;
    this.clock = ports.clock;
    this.ids = ports.ids;
    this.adapterFactory = ports.adapters;
    // NetFetchPort：只在以網址為來源建立快照時用一次。沒有提供時，網址來源一律拒絕。
    this.net = ports.net ?? null;
    // ExtensionHostPort：執行設定目錄裡的擴充（有時間預算）。沒有提供時，非內建的擴充一律不執行。
    this.extHost = ports.extensions ?? null;
    this.paths = paths;
    this.shell = shell;
    this.platform = platform;
    this.schemas = schemas;
    assertPhasesMatchCatalog(schemas.catalog.phases);
    this.state = initialState();
    this.listeners = new Set();
    this.middlewares = new Map(); // intent 型別 → [fn(ctx, intent, next)]：擴充點
    this.adapters = new Map(); // agentId → adapter
    this.running = true;
    this.meetingDir = null;
    this.log = null;
    this.lock = null;
    this.frozen = null; // 進入 prepare 後凍結的設定
    this.reloadConfig();
    initAi(this); // M4：工具定義、session、觸發規則（agents/ai.mjs）
  }

  // ───────────── 生命週期 ─────────────

  // 開啟既有的會議目錄：修復記錄檔尾端、重建狀態、比對並重寫落地檔（docs/04 的當機復原四步）。
  openMeeting(meetingDir) {
    this.meetingDir = meetingDir;
    this.fs.addWriteRoot?.(meetingDir);
    this.lock = this.fs.lock(path.join(meetingDir, 'run', 'engine.lock'));
    this.log = new EventLog({ fs: this.fs, file: path.join(meetingDir, 'events.ndjson') });
    const { truncated } = this.log.open();
    this.state = initialState();
    for (const f of this.log.facts) applyFact(this.state, f);
    this.loadFrozenConfig();
    const expected = this.expectedLanded();
    const mismatches = compareLanded({ fs: this.fs, meetingDir, expected });
    const rebuilt = [];
    for (const m of mismatches) {
      const p = path.join(meetingDir, m.file);
      if (m.problem === 'unexpected') this.fs.remove(p);
      else this.fs.writeAtomic(p, expected.get(m.file));
      rebuilt.push(m.file);
    }
    const drafts = [{ type: 'engine.started', actor: ENGINE_ACTOR, data: this.startedData(this.log.head) }];
    if (truncated > 0 || rebuilt.length) {
      drafts.push({ type: 'engine.recovered', actor: ENGINE_ACTOR, data: { last_good_seq: this.log.head, truncated_bytes: truncated, rebuilt } });
    }
    this.commit(drafts, { intentId: null });
    this.issueAgentToken();
    this.meetingHashes = this.hashMeetingFiles();
    return { truncated, rebuilt };
  }

  stop() {
    this.stopSessions();
    this.revokeAgentToken();
    this.lock?.release();
    this.running = false;
    this.extHost?.closeAll?.();
  }

  stopSessions() {
    for (const s of this.sessions?.values() ?? []) { try { s.stop(); } catch { /* 結束時的錯誤不影響關閉 */ } }
    this.sessions?.clear();
    this.turnRt?.clear();
    this.pendingTriggers = [];
  }

  // 模擬行程被強制終止：鎖檔留著，記憶體狀態丟掉。
  kill() {
    this.lock?.abandon();
    this.running = false;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  use(intentType, fn) {
    if (!this.middlewares.has(intentType)) this.middlewares.set(intentType, []);
    this.middlewares.get(intentType).push(fn);
  }

  get head() { return this.log?.head ?? 0; }
  get phase() { return this.state.meeting?.phase ?? null; }

  startedData(lastSeq) {
    return { engine_version: ENGINE_VERSION, shell: this.shell, platform: this.platform, last_seq: lastSeq };
  }

  // ───────────── 設定 ─────────────

  configLayers() {
    return [
      { name: 'builtin', dir: path.join(this.paths.specsDir, 'config-defaults') },
      { name: 'global', dir: this.paths.configDir },
      ...(this.meetingDir ? [{ name: 'meeting', dir: path.join(this.meetingDir, 'overrides') }] : []),
    ];
  }

  reloadConfig() {
    this.cfg = loadConfig({ fs: this.fs, schemas: this.schemas, layers: this.configLayers(), platform: this.platform });
    this.configHashes = hashTree(this.fs, this.paths.configDir);
    // 每個全域檔解析後的值，config.changed 的 before 與 after 用它
    this.configValues = {};
    for (const rel of Object.keys(this.configHashes)) {
      const p = path.join(this.paths.configDir, rel);
      try { this.configValues[rel] = rel.endsWith('.md') ? this.fs.readText(p) : YAML.parse(this.fs.readText(p)) ?? null; } catch { this.configValues[rel] = null; }
    }
  }

  get config() { return this.frozen?.config ?? this.cfg.config; }

  loadFrozenConfig() {
    const p = path.join(this.meetingDir, RESOLVED_FILE);
    if (this.phase && this.phase !== 'setup' && this.fs.exists(p)) this.frozen = JSON.parse(this.fs.readText(p));
    else { this.frozen = null; this.reloadConfig(); }
  }

  // 設定檔地圖：獨立列舉各層目錄（不沿用載入結果），I7 才有意義。
  configMap() {
    const entries = new Map();
    for (const l of this.configLayers()) {
      if (!this.fs.exists(l.dir)) continue;
      for (const rel of this.fs.listFiles(l.dir)) {
        const kind = kindOf(rel);
        if (!kind || (kind.platformOnly && rel !== `env.${this.platform}.yaml`)) continue;
        const f = this.cfg.files[rel];
        entries.set(rel, { file: rel, layer: f?.layer ?? 'unloaded', valid: f?.valid ?? false, overridden: f?.overridden ?? false });
      }
    }
    return [...entries.values()].sort((a, b) => a.file.localeCompare(b.file));
  }

  loadedFiles() { return [...new Set(this.cfg.loaded.map((x) => x.file))].sort(); }

  // 模擬檔案監看：比對設定目錄的雜湊，app 以外的程式改了哪個檔，就記一筆 config.changed（actor.via 是 file）。
  rescanFiles() {
    this.assertRunning();
    const beforeHashes = this.configHashes;
    const beforeValues = this.configValues;
    this.reloadConfig();
    if (!this.log) return [];
    const rels = [...new Set([...Object.keys(beforeHashes), ...Object.keys(this.configHashes)])].sort();
    const op = this.operatorActor('file');
    const facts = [];
    const drafts = rels
      .filter((rel) => beforeHashes[rel] !== this.configHashes[rel])
      .map((rel) => ({
        type: 'config.changed',
        actor: op,
        data: { file: rel, layer: 'global', path: null, before: beforeValues[rel] ?? null, after: this.configValues[rel] ?? null },
      }));
    if (drafts.length) facts.push(...this.commit(drafts, { intentId: this.ids.ulidAt(this.clock.nowMs()) }));
    facts.push(...this.rescanMeetingFiles(op), ...this.rescanNotes(op), ...this.rescanSource());
    return facts;
  }

  // M4（S03）：會議目錄裡由人直接編輯的檔（MEETING.md）被改了，記一筆 config.changed（layer: meeting、actor.via: file）。
  // meeting.yaml 由 config.set 改，不在這裡；overrides/ 屬於設定層，M4 沒有監看。
  hashMeetingFiles() {
    const out = {};
    for (const rel of MEETING_WATCHED) {
      const p = path.join(this.meetingDir, rel);
      out[rel] = this.fs.exists(p) ? sha256(this.fs.readText(p)) : null;
    }
    return out;
  }

  rescanMeetingFiles(op) {
    if (!this.meetingDir || !this.meetingHashes) return [];
    const now = this.hashMeetingFiles();
    const changed = MEETING_WATCHED.filter((rel) => now[rel] !== this.meetingHashes[rel]);
    this.meetingHashes = now;
    if (!changed.length) return [];
    return this.commit(changed.map((rel) => ({ type: 'config.changed', actor: op, data: { file: rel, layer: 'meeting', path: null, before: null, after: now[rel] ? { sha256: now[rel] } : null } })), { intentId: this.ids.ulidAt(this.clock.nowMs()) });
  }

  // 筆記檔被 app 以外的程式改了內文：吸收成一個新版本（不覆蓋，docs/04）
  rescanNotes(op) {
    const out = [];
    for (const n of Object.values(this.state.notes)) {
      if (!isUserNote(n)) continue;
      const p = path.join(this.meetingDir, 'notes', `${n.id}.md`);
      if (!this.fs.exists(p)) continue;
      const text = this.fs.readText(p);
      if (text === renderNoteFile(n)) continue;
      const body = noteBodyOf(text);
      if (body === null || body === n.body || !body.trim()) continue;
      if (Buffer.byteLength(body) > NOTE_BODY_MAX_BYTES) continue;
      out.push(...this.commit([{ type: 'note.edited', actor: op, subject: { note: n.id }, data: { version: n.version + 1, previous_version: n.version, body } }], { intentId: this.ids.ulidAt(this.clock.nowMs()) }));
    }
    return out;
  }

  // 來源檔（本機檔）被重新產生：只記錄，不自動載入（docs/06：hot reload 由人確認）
  sourcePath() {
    const src = this.state.deck?.source;
    if (!src || src.kind !== 'file') return null;
    return path.resolve(this.meetingDir, src.location);
  }

  rescanSource() {
    const abs = this.sourcePath();
    if (!abs || !this.fs.exists(abs)) return [];
    const bytes = this.fs.readBytes(abs);
    const sha = sha256(bytes);
    if (sha === this.state.deck.seen_sha256) return [];
    return this.commit([{ type: 'deck.source.changed', actor: ENGINE_ACTOR, subject: { deck_rev: this.state.deck.rev }, data: { sha256: sha, previous_sha256: this.state.deck.seen_sha256, bytes: bytes.length } }]);
  }

  operatorActor(via) {
    const op = this.state.meeting?.participants.find((p) => p.id === this.state.meeting.operator);
    return { kind: 'human', id: op?.id ?? 'operator', display: op?.display ?? 'operator', via };
  }

  // ───────────── 互動週期 ─────────────

  assertRunning() { if (!this.running) throw new EngineNotRunning(); }

  // intent：{ type, data, actor, base_seq?, id? }
  dispatch(intent) {
    this.assertRunning();
    this.dispatchDepth += 1;
    try {
      return this.dispatchOne(intent);
    } finally {
      this.dispatchDepth -= 1;
      // 最外層的意圖處理完，才開到期的觸發（不在寫入事實的途中重入）
      if (this.dispatchDepth === 0 && this.running && this.log) this.tick();
    }
  }

  dispatchOne(intent) {
    const it = { ...intent, id: intent.id ?? this.ids.ulidAt(this.clock.nowMs()), data: intent.data ?? {} };
    try {
      if (!this.schemas.catalog.intents[it.type]) throw new Rejection('schema_invalid', `不認得的 intent：${it.type}`);
      this.runExtensions(it);
      const chain = [...(this.middlewares.get(it.type) || [])];
      const run = (i) => (chain.length ? chain.shift()(this.ctx(), i, run) : this.handle(i));
      return run(it);
    } catch (e) {
      if (!(e instanceof Rejection)) throw e;
      if (!this.log) return { rejected: { reason: e.reason, message: e.message }, facts: [] };
      const facts = this.commit([{ type: 'intent.rejected', actor: ENGINE_ACTOR, data: { intent: it.type, intent_id: it.id, reason: e.reason, message: e.message, ...(e.by && { by: e.by }) } }], { intentId: it.id });
      return { rejected: { reason: e.reason, message: e.message }, facts };
    }
  }

  ctx() { return { config: this.config, state: this.state, phase: this.phase }; }

  // 設定目錄裡的擴充（extensions.yaml，source 不是 builtin 的 middleware）。依檔案順序執行，各有時間預算。
  // 逾時、例外、輸出不合法：記一筆 ext.fault；標 guard 的拒絕該 intent，其餘跳過。
  // 安全類 intent（rev.undo、ai.cancel、meeting.close）擴充只能觀察：故障一律跳過，拒絕也不採用（I14）。
  runExtensions(it) {
    const ext = this.config.extensions;
    if (!ext || !this.extHost || !this.log) return;
    const safety = (this.schemas.catalog.safety_intents || []).includes(it.type);
    const matches = (on) => (on || []).some((p) => (p.endsWith('.*') ? it.type.startsWith(p.slice(0, -1)) : p === it.type));
    for (const def of ext.extensions) {
      if (!def.enabled || def.kind !== 'middleware' || def.source === 'builtin' || !matches(def.on)) continue;
      const budget = def.budget_ms ?? ext.defaults.budget_ms;
      const res = this.extHost.call(def, this.paths.configDir, { type: it.type, data: it.data, actor: it.actor }, { phase: this.phase }, budget);
      if (res.fault) {
        const action = def.guard && !safety ? 'rejected' : 'skipped';
        this.commit([{ type: 'ext.fault', actor: ENGINE_ACTOR, data: { id: def.id, on: it.type, fault: res.fault, budget_ms: budget, elapsed_ms: Math.max(0, res.elapsed_ms ?? 0), action, ...(res.message && { message: String(res.message).slice(0, 500) }) } }]);
        if (action === 'rejected') throw Object.assign(new Rejection('guard_rejected', `擴充 ${def.id} ${res.fault === 'timeout' ? '逾時' : '故障'}，這個動作被擋下：${res.message ?? ''}`), { by: def.id });
      } else if (res.reject && !safety) {
        throw Object.assign(new Rejection('guard_rejected', `擴充 ${def.id} 拒絕：${res.reject}`), { by: def.id });
      }
    }
  }

  handle(it) {
    const h = HANDLERS[it.type];
    if (!h) throw new Rejection('feature_disabled', `intent ${it.type} 在 M1 還沒有實作`);
    if (it.type !== 'meeting.create' && !this.log) throw new Rejection('phase_not_allowed', '還沒有建立會議');
    return h.call(this, it);
  }

  // 寫入一組事實：配 seq、驗證 schema、附加到記錄檔、更新讀模型與落地檔、通知訂閱者。
  commit(drafts, { intentId, corr } = {}) {
    const n = drafts.length;
    const opened = this.state.log?.opened_ts ?? null;
    const envelopes = drafts.map((d, i) => {
      const nowMs = this.clock.nowMs();
      const openedMs = opened ? Date.parse(opened) : nowMs;
      const phase = d.type === 'meeting.phase.changed' ? d.data.to : this.phase ?? 'setup';
      const cause = { intent: d.actor.kind === 'engine' && d.type !== 'intent.rejected' ? null : intentId ?? null };
      if (d.parent) cause.parent = d.parent;
      if (corr) cause.corr = corr;
      const env = {
        v: 1,
        id: this.ids.ulidAt(nowMs),
        type: d.type,
        schema: `${d.type}@${this.schemas.catalog.facts[d.type].version}`,
        kind: 'fact',
        ts: this.clock.format(nowMs),
        mono: Math.max(0, nowMs - openedMs),
        meeting: this.state.meeting?.id ?? d.meetingId,
        phase,
        actor: d.actor,
        cause,
        subject: d.subject ?? {},
      };
      if (n > 1 && d.batch !== false && drafts.every((x) => x.actor.kind !== 'engine')) env.batch = { i: i + 1, n };
      env.data = d.data;
      return env;
    });
    for (const e of envelopes) this.assertFactValid(e);
    let facts;
    try {
      facts = this.log.append(envelopes);
    } catch (e) {
      if (e.code === 'killed') { this.kill(); throw new EngineKilled(); }
      throw e;
    }
    for (const f of facts) applyFact(this.state, f);
    // 全部事實套進讀模型之後才寫落地檔：同一批裡的 deck.reloaded、anchor.rebound、rev.rebased 不論先後都得到同一份工作副本
    for (const f of facts) this.projectNote(f);
    if (facts.some((f) => WORK_COPY_FACTS.has(f.type))) this.projectWorkCopy();
    for (const f of facts) for (const fn of this.listeners) fn(f);
    return facts;
  }

  assertFactValid(env) {
    const errs = [
      ...this.schemas.validate('event-envelope.schema.json', { ...env, seq: 1, sum: '0000000000000000' }),
      ...this.schemas.validate(`events/${env.type}.schema.json`, env.data),
    ];
    if (errs.length) throw new Error(`引擎產生了不合 schema 的事實 ${env.type}：${errs.join('；')}`);
  }

  // ───────────── 落地檔 ─────────────

  profileFor(id) { return this.config.deck_profiles[id]; }

  expectedLanded() {
    return expectedLanded({ fs: this.fs, meetingDir: this.meetingDir, state: this.state, profile: this.state.deck ? this.profileFor(this.state.deck.profile) : null });
  }

  projectNote(f) {
    const s = f.subject || {};
    if (NOTE_FACTS.has(f.type)) {
      const n = this.state.notes[s.note];
      if (n && isUserNote(n)) this.fs.writeAtomic(path.join(this.meetingDir, 'notes', `${n.id}.md`), renderNoteFile(n));
      if (n && n.kind === 'minutes') this.fs.writeAtomic(path.join(this.meetingDir, 'minutes.md'), renderMinutes(this.state));
    }
  }

  projectWorkCopy() {
    const work = this.expectedLanded().get('work/deck.html');
    this.fs.writeAtomic(path.join(this.meetingDir, 'work', 'deck.html'), work);
  }

  // 工作副本的頁（劇情執行器的 DeckSurface 與 note.create 用）
  workDoc() { return parseHtml(this.fs.readText(path.join(this.meetingDir, 'work', 'deck.html'))); }

  slides() {
    if (!this.state.deck) return [];
    return slidesOf(this.workDoc(), this.profileFor(this.state.deck.profile));
  }

  outline() {
    return this.slides().map((s) => ({ index: s.index, key: s.key, title: s.title, ...(s.section_path && { section_path: s.section_path }) }));
  }

  slideRef(index) {
    const sl = this.slides().find((x) => x.index === index);
    if (!sl) throw new Rejection('not_found', `沒有第 ${index} 頁`);
    return { index: sl.index, key: sl.key };
  }

  // slide 省略時找整份（長文件依位置判斷在哪一節）
  anchorFor({ slide, text, nth }) {
    const slides = this.slides();
    const sl = slide === undefined || slide === null ? undefined : slides.find((x) => x.index === slide);
    if (slide != null && !sl) return null;
    const profile = this.profileFor(this.state.deck.profile);
    return buildAnchor({ deckRev: this.state.deck.rev, slide: sl, slides, text, nth, stableAttrs: profile.stable_attrs || [], context: this.config.anchors.text_context });
  }

  // ───────────── 讀模型 ─────────────

  view() {
    const notes = Object.values(this.state.notes);
    const by_status = {};
    for (const n of notes) by_status[n.status] = (by_status[n.status] || 0) + 1;
    return {
      meeting: this.state.meeting && { id: this.state.meeting.id, title: this.state.meeting.title, phase: this.state.meeting.phase },
      deck: this.state.deck && { rev: this.state.deck.rev, profile: this.state.deck.profile, slide_count: this.state.deck.slide_count, current: this.state.deck.current, source_changed: this.state.deck.seen_sha256 !== this.state.deck.sha256 },
      notes: { count: notes.length, by_status },
      revisions: { count: Object.keys(this.state.revisions).length, by_state: countBy(Object.values(this.state.revisions), (r) => r.state) },
      // 待安置：找不到或有多個候選的標記，加上衝突的修訂（docs/06；永不自動刪除）
      pending: { count: this.pendingItems().length },
      net: { requests: this.net ? [...this.net.requests] : [] },
      agents: this.state.agents,
      features: { disabled: [] },
      config: { quick_actions: this.config.quick_actions, errors: this.frozen ? [] : this.cfg.errors },
      head_seq: this.head,
    };
  }

  query(p) { return getPath(this.view(), p); }

  pendingItems() {
    const marks = Object.values(this.state.marks).filter((m) => m.status && m.status !== 'bound')
      .map((m) => ({ kind: 'mark', id: m.id, status: m.status, text: m.anchor.target.text.exact }));
    const revs = Object.values(this.state.revisions).filter((r) => r.state === 'conflicted')
      .map((r) => ({ kind: 'revision', id: r.id, status: 'conflicted', text: r.summary, conflicts: r.conflicts ?? [] }));
    return [...marks, ...revs];
  }

  // ───────────── M3：兩棵樹、對版、時間軸 ─────────────

  snapshotText() { return this.fs.readText(path.join(this.meetingDir, this.state.deck.snapshot)); }

  // 定位點在某份文件（工作副本、預覽）裡的元素：先在來源快照確認身分，再依位置找（core/revision.mjs）。
  resolveIn(doc, anchor, baseHtml = this.snapshotText()) {
    return locateForOp(doc, parseHtml(baseHtml), this.profileFor(this.state.deck.profile), anchor);
  }

  // 對版預演：讀來源檔、與目前的快照比對，回傳逐筆的計畫。不寫任何記錄或檔案。
  previewReload() {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    const abs = this.sourcePath();
    if (!abs || !this.fs.exists(abs)) throw new Rejection('not_found', '找不到來源檔；網址來源不支援重新載入');
    const bytes = this.fs.readBytes(abs);
    const plan = planReload({
      oldDoc: parseHtml(this.snapshotText()),
      newDoc: parseHtml(bytes.toString('utf8')),
      profile: this.profileFor(this.state.deck.profile),
      marks: Object.values(this.state.marks),
      revisions: Object.values(this.state.revisions),
      fromRev: this.state.deck.rev,
      toRev: this.state.deck.rev + 1,
      cfg: this.config.anchors,
    });
    return { ...plan, bytes, sha256: sha256(bytes), source_changed: sha256(bytes) !== this.state.deck.sha256 };
  }

  // 時間軸：某個 seq 當下的工作副本（唯讀預覽）。由記錄檔重放到該點再算落地檔，不寫任何檔案。
  workAt(seq) {
    const facts = this.log.facts.filter((f) => f.seq <= seq);
    const st = replay(facts);
    if (!st.deck) return null;
    const html = expectedLanded({ fs: this.fs, meetingDir: this.meetingDir, state: st, profile: this.profileFor(st.deck.profile) }).get('work/deck.html');
    return { seq, html, snapshotHtml: this.fs.readText(path.join(this.meetingDir, st.deck.snapshot)), deck_rev: st.deck.rev };
  }

  // 修訂操作在工作副本上的目前值（rev.propose 核對 before 用）
  currentValueOf(op, anchors) {
    const anchor = anchors[op.target.anchor];
    if (!anchor) return { missing: true };
    const el = this.resolveIn(this.workDoc(), anchor);
    if (!el) return { missing: true };
    return { value: readOpValue(el, op) };
  }

  // 最近一筆可以還原的修訂（目前這一版上、已套用、最後套用的）
  lastApplied() {
    return Object.values(this.state.revisions).filter((r) => r.state === 'applied' && r.deck_rev === this.state.deck?.rev).sort((a, b) => b.applied_seq - a.applied_seq)[0] ?? null;
  }

  verify() {
    const expected = this.expectedLanded();
    const mismatches = compareLanded({ fs: this.fs, meetingDir: this.meetingDir, expected });
    return { ok: mismatches.length === 0, mismatches, digest: digestOf(this.state, expected) };
  }
}

// ───────────── 各 intent 的處理 ─────────────

// M4：會議目錄裡由人直接編輯、引擎要監看的檔
const MEETING_WATCHED = ['MEETING.md'];
const NOTE_FACTS = new Set(['note.created', 'note.edited', 'note.reverted', 'note.status.changed']);
// 會改變工作副本的事實（I2：工作副本的每次變動都對應其中一筆帶 actor 的事實）
export const WORK_COPY_FACTS = new Set(['deck.loaded', 'rev.applied', 'deck.reloaded', 'anchor.rebound', 'rev.rebased', 'rev.undone', 'rev.restored', 'rev.absorbed', 'rev.conflicted', 'rev.rejected', 'mark.reattached']);
const countBy = (list, fn) => { const o = {}; for (const x of list) { const k = fn(x); o[k] = (o[k] || 0) + 1; } return o; };

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
const expandHome = (p, home) => p.replace(/^\{home\}/, home);
const portable = (from, to) => path.relative(from, to).split(path.sep).join('/');

const HANDLERS = {
  'meeting.create'(it) {
    if (this.log) throw new Rejection('duplicate', '這個引擎已經開著一場會議');
    const d = it.data;
    const src = d.deck?.source;
    if (src && src.kind !== 'file' && src.kind !== 'url') throw new Rejection('schema_invalid', `不認得的來源種類 ${src.kind}`);
    const nowMs = this.clock.nowMs();
    const local = this.clock.format(nowMs); // 2026-01-05T09:30:00.001+08:00
    const base = `${local.slice(0, 10).replace(/-/g, '')}-${local.slice(11, 16).replace(':', '')}-${d.slug || slugify(d.title) || 'meeting'}`;
    const root = this.paths.meetingsRoot ?? expandHome(this.config.app.meetings_root, this.paths.homeDir); // 外殼指定（一份簡報一個資料夾，docs/18 P1）時用它
    // 同一分鐘、同一個 slug（例如中文標題的 slug 都是 meeting）時加序號，不覆蓋既有的會議目錄
    let id = base;
    for (let n = 2; this.fs.exists(path.join(root, id)); n++) {
      if (n > 99) throw new Rejection('duplicate', `會議目錄 ${base} 已存在`);
      id = `${base}-${n}`;
    }
    const dir = path.join(root, id);
    const participants = d.participants ?? [{ id: it.actor.id, display: it.actor.display }];
    const operator = d.operator ?? it.actor.id;
    this.fs.addWriteRoot?.(dir);
    this.fs.mkdirp(dir);
    const meetingYaml = {
      schema: 'mwai.meeting/1',
      id,
      title: d.title,
      scheduled_at: local,
      deck: { source: !src ? { kind: 'file', path: 'source/none.html' } : src.kind === 'url' ? { kind: 'url', url: src.url } : { kind: 'file', path: portable(dir, src.path) }, profile: d.deck?.profile ?? 'auto' },
      participants,
      operator,
      agents: d.agents ?? [],
      context: 'MEETING.md',
    };
    const errs = this.schemas.validate('config/meeting.schema.json', meetingYaml);
    if (errs.length) throw new Rejection('schema_invalid', `meeting.yaml 不合法：${errs.join('；')}`);
    this.fs.writeAtomic(path.join(dir, MEETING_FILE), YAML.stringify(meetingYaml, { lineWidth: 0 }));
    this.fs.writeAtomic(path.join(dir, 'MEETING.md'), '---\nschema: mwai.meeting-context/1\nfiles: []\nurls: []\nrepos: []\n---\n\n# 會議 context\n');
    this.meetingDir = dir;
    this.lock = this.fs.lock(path.join(dir, 'run', 'engine.lock'));
    this.log = new EventLog({ fs: this.fs, file: path.join(dir, 'events.ndjson') });
    this.reloadConfig();
    this.commit([
      { type: 'log.opened', actor: ENGINE_ACTOR, meetingId: id, data: { format: 'mwai.events/1', engine_version: ENGINE_VERSION } },
    ]);
    this.commit([{ type: 'engine.started', actor: ENGINE_ACTOR, meetingId: id, data: this.startedData(1) }]);
    const created = this.commit([{ type: 'meeting.created', actor: it.actor, meetingId: id, data: { title: d.title, participants, operator } }], { intentId: it.id });
    this.issueAgentToken();
    this.meetingHashes = this.hashMeetingFiles();
    return { facts: created };
  },

  'meeting.phase.advance'(it) {
    const from = this.phase;
    const to = it.data.to;
    if (!canAdvance(from, to)) throw new Rejection('phase_not_allowed', `不能從 ${from} 直接到 ${to}`);
    if (from === 'setup' && this.cfg.errors.length) {
      const files = [...new Set(this.cfg.errors.map((e) => e.file))].join('、');
      throw new Rejection('phase_not_allowed', `定義檔有錯誤，不能離開會議準備階段：${files}。修正後再試一次。`);
    }
    if (to === 'prepare') {
      const resolved = {
        schema: 'mwai.config.resolved/1',
        files: Object.fromEntries(Object.entries(this.cfg.files).map(([rel, f]) => [rel, { layer: f.layer, overridden: f.overridden }])),
        config: this.cfg.config,
      };
      this.fs.writeAtomic(path.join(this.meetingDir, RESOLVED_FILE), `${JSON.stringify(resolved, null, 2)}\n`);
      this.frozen = resolved;
    }
    const facts = this.commit([{ type: 'meeting.phase.changed', actor: it.actor, data: { from, to } }], { intentId: it.id });
    // 進入準備階段時由引擎建立大綱（AI 讀大綱，不讀整份 HTML）
    if (to === 'prepare' && this.state.deck) {
      const outline = this.outline();
      facts.push(...this.commit([{ type: 'deck.outline.built', actor: ENGINE_ACTOR, subject: { deck_rev: this.state.deck.rev }, data: { deck_rev: this.state.deck.rev, slide_count: outline.length, outline } }]));
    }
    return { facts };
  },

  'meeting.close'(it) {
    const reason = it.data.reason ?? 'completed';
    const counts = {
      notes: Object.keys(this.state.notes).length,
      revisions: Object.keys(this.state.revisions).length,
      pending: this.view().pending.count,
    };
    const facts = this.commit([{ type: 'meeting.closed', actor: it.actor, data: { reason, counts } }], { intentId: it.id });
    // 關閉後引擎放開這場會議，可以再建立下一場
    this.revokeAgentToken();
    this.lock?.release();
    this.lock = null;
    this.log = null;
    this.meetingDir = null;
    this.frozen = null;
    this.stopSessions();
    this.mcpSessions.clear();
    this.adapters.clear();
    this.state = initialState();
    this.reloadConfig();
    return { facts };
  },

  'deck.load'(it) {
    const src = it.data.source;
    let bytes;
    let location;
    if (src?.kind === 'file') {
      const abs = path.isAbsolute(src.path) ? src.path : path.resolve(this.meetingDir, src.path);
      if (!this.fs.exists(abs)) throw new Rejection('not_found', `找不到來源檔：${src.path}`);
      bytes = this.fs.readBytes(abs);
      location = portable(this.meetingDir, abs);
    } else if (src?.kind === 'url') {
      if (!/^https?:\/\//.test(src.url || '')) throw new Rejection('schema_invalid', '網址只支援 http 與 https');
      if (!this.net) throw new Rejection('feature_disabled', '這個外殼沒有提供網路抓取');
      // 對外連線只有這一次：抓下來存成快照，之後一律用快照（S01）
      const res = this.net.fetch(src.url);
      if (!res.ok) throw new Rejection('not_found', `抓不到網址：${src.url}（${res.status ?? res.error}）`);
      bytes = res.body;
      location = src.url;
    } else {
      throw new Rejection('schema_invalid', '來源要是 file 或 url');
    }
    const html = bytes.toString('utf8');
    const doc = parseHtml(html);
    const meetingYaml = YAML.parse(this.fs.readText(path.join(this.meetingDir, MEETING_FILE)));
    const want = meetingYaml.deck?.profile ?? 'auto';
    const profile = want === 'auto' ? detectProfile(doc, Object.values(this.config.deck_profiles)) : this.profileFor(want);
    if (!profile) throw new Rejection('not_found', `沒有可用的投影片辨識規則（${want}）`);
    const rev = (this.state.deck?.rev ?? 0) + 1;
    const snapshot = `source/deck.r${rev}.html`;
    this.fs.writeAtomic(path.join(this.meetingDir, snapshot), bytes);
    const slides = slidesOf(doc, profile);
    return {
      facts: this.commit([{
        type: 'deck.loaded',
        actor: it.actor,
        subject: { deck_rev: rev, slide: { index: 1, key: slides[0].key } },
        data: { deck_rev: rev, source: { kind: src.kind, location, sha256: sha256(bytes), bytes: bytes.length }, snapshot, profile: profile.id, slide_count: slides.length },
      }], { intentId: it.id }),
    };
  },

  'deck.navigate'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    const cur = this.state.deck.current?.index ?? 1;
    const to = Number.isInteger(it.data.to) ? it.data.to : Number.isInteger(it.data.by) ? cur + it.data.by : null;
    if (to === null) throw new Rejection('schema_invalid', 'deck.navigate 要有 to 或 by');
    const ref = this.slideRef(to);
    return { facts: this.commit([{ type: 'deck.navigated', actor: it.actor, subject: { deck_rev: this.state.deck.rev, slide: ref }, data: { from: this.state.deck.current?.index ?? null, to } }], { intentId: it.id }) };
  },

  'mark.create'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    // M4：標記與修訂自帶的定位點共用 a_ 編號（agents/ai.mjs 的 nextAnchorNumber），不能重複
    const id = localId('a', this.nextAnchorNumber());
    const anchor = { ...it.data.anchor, id };
    const errs = this.schemas.validate('anchor.schema.json', anchor);
    if (errs.length) throw new Rejection('schema_invalid', `定位點不合法：${errs.join('；')}`);
    const data = { anchor };
    if (it.data.label) data.label = it.data.label;
    const slide = anchor.scope.slide ? { index: anchor.scope.slide.index, key: anchor.scope.slide.key } : undefined;
    return { facts: this.commit([{ type: 'mark.created', actor: it.actor, subject: { deck_rev: anchor.deck_rev, ...(slide && { slide }), anchor: id }, data }], { intentId: it.id }) };
  },

  'note.create'(it) {
    const d = it.data;
    if (typeof d.body !== 'string' || !d.body.trim()) throw new Rejection('schema_invalid', '筆記內文不能是空的');
    if (Buffer.byteLength(d.body) > NOTE_BODY_MAX_BYTES) throw new Rejection('too_large', '筆記超過 8 KB；存進 blobs/ 的做法還沒有實作');
    const id = localId('n', Object.keys(this.state.notes).length + 1);
    const subject = { note: id };
    const kind = d.kind ?? 'note';
    let replyTo;
    if (kind === 'reply' || d.reply_to) {
      // 回覆：掛在被回覆的那則筆記的同一個位置（docs/07 的 note_reply）
      const parent = this.state.notes[d.reply_to];
      if (!parent) throw new Rejection('not_found', `沒有被回覆的筆記 ${d.reply_to}`);
      if (kind !== 'reply') throw new Rejection('schema_invalid', 'reply_to 只能用在 kind: reply');
      replyTo = parent.id;
      if (parent.anchor) subject.anchor = parent.anchor;
      if (parent.slide) subject.slide = { ...parent.slide };
    } else if (d.anchor) {
      const m = this.state.marks[d.anchor];
      if (!m) throw new Rejection('not_found', `沒有定位點 ${d.anchor}`);
      subject.anchor = d.anchor;
      if (m.anchor.scope.slide) subject.slide = { index: m.anchor.scope.slide.index, key: m.anchor.scope.slide.key };
    } else if (d.slide) subject.slide = this.slideRef(d.slide);
    const data = { kind, body: d.body, version: 1, status: 'open' };
    if (replyTo) data.reply_to = replyTo;
    return { facts: this.commit([{ type: 'note.created', actor: it.actor, subject, data }], { intentId: it.id }) };
  },

  'note.edit'(it) {
    const n = this.state.notes[it.data.note];
    if (!n) throw new Rejection('not_found', `沒有筆記 ${it.data.note}`);
    // 不做後寫覆蓋（docs/03 保證 5）：base 之後這則筆記被改過，就拒絕。自動 rebase 屬於之後的里程碑。
    if (Number.isInteger(it.base_seq) && n.updated_seq > it.base_seq) throw new Rejection('stale_base', `筆記 ${n.id} 在 seq ${n.updated_seq} 被改過，晚於 base ${it.base_seq}`);
    if (Buffer.byteLength(it.data.body) > NOTE_BODY_MAX_BYTES) throw new Rejection('too_large', '筆記超過 8 KB');
    return { facts: this.commit([{ type: 'note.edited', actor: it.actor, subject: { note: n.id }, data: { version: n.version + 1, previous_version: n.version, body: it.data.body } }], { intentId: it.id }) };
  },

  'note.revert'(it) {
    const n = this.state.notes[it.data.note];
    if (!n) throw new Rejection('not_found', `沒有筆記 ${it.data.note}`);
    const v = n.versions.find((x) => x.version === it.data.to_version);
    if (!v) throw new Rejection('not_found', `筆記 ${n.id} 沒有第 ${it.data.to_version} 版`);
    if (Number.isInteger(it.base_seq) && n.updated_seq > it.base_seq) throw new Rejection('stale_base', `筆記 ${n.id} 在 seq ${n.updated_seq} 被改過，晚於 base ${it.base_seq}`);
    return { facts: this.commit([{ type: 'note.reverted', actor: it.actor, subject: { note: n.id }, data: { version: n.version + 1, to_version: v.version, body: v.body } }], { intentId: it.id }) };
  },

  'note.set_status'(it) {
    const n = this.state.notes[it.data.note];
    if (!n) throw new Rejection('not_found', `沒有筆記 ${it.data.note}`);
    if (n.status === it.data.status) throw new Rejection('duplicate', `筆記 ${n.id} 已經是 ${n.status}`);
    return { facts: this.commit([{ type: 'note.status.changed', actor: it.actor, subject: { note: n.id }, data: { from: n.status, to: it.data.status } }], { intentId: it.id }) };
  },

  // hot reload（對版）：重新讀來源、存新快照；標記先樹比對再評分把關，修訂依新來源的值逐筆判斷（docs/06）。
  // 預演（previewReload）與這裡用同一份計畫（core/reload.mjs），報告與實際結果一定相同。
  // 來源檔改到新位置（docs/18 R2）：會議目錄搬家、原檔搬家、改綁備份、使用者重新指定。只改位置，不重新載入
  'deck.source.relocate'(it) {
    const src = this.state.deck?.source;
    if (!src || src.kind !== 'file') throw new Rejection('phase_not_allowed', '這場會議的來源不是檔案，沒有位置可以改');
    const d = it.data ?? {};
    if (typeof d.path !== 'string' || !d.path) throw new Rejection('schema_invalid', 'deck.source.relocate 要帶 path（新位置）');
    if (!['moved', 'backup', 'repointed', 'migrated'].includes(d.reason)) throw new Rejection('schema_invalid', 'reason 要是 moved、backup、repointed、migrated 之一');
    const abs = path.isAbsolute(d.path) ? d.path : path.resolve(this.meetingDir, d.path);
    if (!this.fs.exists(abs)) throw new Rejection('not_found', `找不到新位置的檔：${d.path}`);
    const location = portable(this.meetingDir, abs);
    if (location === src.location) throw new Rejection('duplicate', '新位置與目前的位置相同');
    const data = { location, previous_location: src.location, sha256: sha256(this.fs.readBytes(abs)), reason: d.reason };
    return { facts: this.commit([{ type: 'deck.source.relocated', actor: it.actor, subject: { deck_rev: this.state.deck.rev }, data }], { intentId: it.id }) };
  },

  'deck.reload'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    if (it.data.confirm !== true) throw new Rejection('phase_not_allowed', 'deck.reload 需要人確認（confirm: true）；先看預演報告');
    const plan = this.previewReload();
    const { bytes, sha256: sha } = plan;
    const drafts = [];
    if (sha !== this.state.deck.seen_sha256) drafts.push({ type: 'deck.source.changed', actor: ENGINE_ACTOR, subject: { deck_rev: this.state.deck.rev }, data: { sha256: sha, previous_sha256: this.state.deck.seen_sha256, bytes: bytes.length } });
    const fromRev = plan.from_rev;
    const toRev = plan.to_rev;
    const snapshot = `source/deck.r${toRev}.html`;
    const checkpoint = localId('c', this.state.checkpoints + 1);
    const workSha = sha256(this.fs.readText(path.join(this.meetingDir, 'work', 'deck.html')));
    const after = [];
    for (const m of plan.marks) {
      if (m.status === 'rebound') {
        after.push({ type: 'anchor.rebound', actor: ENGINE_ACTOR, subject: { deck_rev: toRev, anchor: m.id }, data: { from_rev: fromRev, to_rev: toRev, score: m.score, margin: m.margin, degraded: false, by: 'auto', anchor: m.anchor } });
      } else if (m.status === 'ambiguous') {
        after.push({ type: 'anchor.ambiguous', actor: ENGINE_ACTOR, subject: { deck_rev: toRev, anchor: m.id }, data: { to_rev: toRev, top_score: m.score, margin: m.margin, candidates: m.candidates } });
      } else {
        after.push({ type: 'anchor.orphaned', actor: ENGINE_ACTOR, subject: { deck_rev: toRev, anchor: m.id }, data: { to_rev: toRev, top_score: m.score ?? null, last_text: m.text } });
      }
    }
    for (const r of plan.revisions) {
      const subject = { deck_rev: toRev, rev: r.id };
      if (r.decision === 'rebased') after.push({ type: 'rev.rebased', actor: ENGINE_ACTOR, subject, data: { from_rev: fromRev, to_rev: toRev, ops_count: r.ops_count } });
      else if (r.decision === 'absorbed') after.push({ type: 'rev.absorbed', actor: ENGINE_ACTOR, subject, data: { to_rev: toRev } });
      else if (r.decision === 'conflicted') after.push({ type: 'rev.conflicted', actor: ENGINE_ACTOR, subject, data: { to_rev: toRev, conflicts: r.conflicts } });
      // orphaned：沒有對應的事實；deck.reloaded 把套用在舊版、沒有後續結果的修訂標成 orphaned（core/projection.mjs）
    }
    this.fs.writeAtomic(path.join(this.meetingDir, snapshot), bytes);
    drafts.push({ type: 'rev.checkpointed', actor: ENGINE_ACTOR, subject: { deck_rev: fromRev }, data: { checkpoint, reason: 'pre_reload', work_sha256: workSha } });
    drafts.push({ type: 'deck.reloaded', actor: it.actor, subject: { deck_rev: toRev }, data: { from_rev: fromRev, to_rev: toRev, snapshot, checkpoint, marks: plan.counts.marks, revisions: plan.counts.revisions } });
    drafts.push(...after);
    return { facts: this.commit(drafts, { intentId: it.id }), report: plan };
  },

  'rev.propose'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    const d = this.liftOpTargets(it.data);
    const extra = Object.fromEntries((d.anchors || []).map((a) => [a.id, a]));
    const anchors = { ...Object.fromEntries(Object.values(this.state.marks).map((m) => [m.id, m.anchor])), ...extra };
    if (!Array.isArray(d.ops) || !d.ops.length) throw new Rejection('schema_invalid', '修訂至少要有一個操作');
    for (const op of d.ops) {
      const errs = this.schemas.validate('revision-op.schema.json', op);
      // 先給正確寫法再列細節：真實模型冒煙時修改者把 slide 放在操作外層、或寫成 { slide, selector }，細節訊息太長看不出該怎麼改
      if (errs.length) throw new Rejection('schema_invalid', `修訂操作不合法。target 要寫成 {"anchor":"a_0001"}（已有定位點）或 {"anchor":{"slide":頁碼,"text":"元素裡的一段原文"}}（還沒有標記的元素）；頁碼不要放在操作的最外層，也不要用 selector。細節：${errs.join('；')}`);
      if (!SUPPORTED_OPS.includes(op.op)) throw new Rejection('feature_disabled', `修訂操作 ${op.op} 在 M3 還沒有實作（只有 ${SUPPORTED_OPS.join('、')}）`);
      if (op.target && !anchors[op.target.anchor]) throw new Rejection('not_found', `修訂指向不存在的定位點 ${op.target.anchor}`);
      const m = this.state.marks[op.target.anchor];
      if (m && m.status !== 'bound') throw new Rejection('not_found', `定位點 ${m.id} 在待安置匣，先重新指定再修改`);
    }
    // 不做後寫覆蓋（I9）：base 之後同一個定位點被別的修訂動過，就拒絕，提出者要先讀新的事件再重提
    if (Number.isInteger(it.base_seq)) {
      const touched = d.ops.filter((op) => op.target && (this.state.touched[op.target.anchor] ?? 0) > it.base_seq);
      if (touched.length) {
        const a = touched[0].target.anchor;
        throw new Rejection('stale_base', `定位點 ${a} 在 seq ${this.state.touched[a]} 被修改過，晚於 base ${it.base_seq}；請先讀取新的事件再重新提出`);
      }
    }
    // before 必須是工作副本（靜態文件樹）上的目前值：hot reload 的逐筆判斷靠它（docs/06 兩棵樹的規則 1）
    for (const op of d.ops) {
      const cur = this.currentValueOf(op, anchors);
      if (cur.missing) throw new Rejection('not_found', `在工作副本找不到定位點 ${op.target.anchor} 的元素`);
      if (!sameOpValue(op, cur.value, op.before)) throw new Rejection('stale_base', `操作 ${op.op} 的 before 是 ${JSON.stringify(op.before)}，工作副本上目前是 ${JSON.stringify(cur.value)}`);
    }
    const id = localId('r', Object.keys(this.state.revisions).length + 1);
    const data = { summary: d.summary, origin: d.origin ?? (it.actor.kind === 'agent' ? 'tool' : 'direct'), ops: d.ops };
    if (d.anchors) data.anchors = d.anchors;
    if (d.note) data.note = d.note;
    return { facts: this.commit([{ type: 'rev.proposed', actor: it.actor, subject: { deck_rev: this.state.deck.rev, rev: id }, data }], { intentId: it.id }) };
  },

  'rev.apply'(it) {
    const r = this.state.revisions[it.data.rev];
    if (!r) throw new Rejection('not_found', `沒有修訂 ${it.data.rev}`);
    if (r.state !== 'proposed') throw new Rejection('phase_not_allowed', `修訂 ${r.id} 的狀態是 ${r.state}，不能套用`);
    if (r.deck_rev !== this.state.deck.rev) throw new Rejection('stale_base', `修訂 ${r.id} 是對第 ${r.deck_rev} 版提出的，投影片已經是第 ${this.state.deck.rev} 版`);
    // 先在記憶體試套（含寫回後重新解析核對），確認做得到才寫事實
    try {
      const anchors = Object.fromEntries(Object.values(this.state.marks).map((m) => [m.id, m.anchor]));
      for (const a of r.anchors) anchors[a.id] = a;
      applyOps(this.fs.readText(path.join(this.meetingDir, 'work', 'deck.html')), r.ops, { anchors, profile: this.profileFor(this.state.deck.profile), baseHtml: this.snapshotText() });
    } catch (e) {
      if (e instanceof OpNotSupported) throw new Rejection('feature_disabled', e.message);
      if (e instanceof OpTargetMissing) throw new Rejection('not_found', e.message);
      if (e instanceof OpVerifyFailed) throw new Rejection('schema_invalid', e.message);
      throw e;
    }
    const decidedBy = it.actor.kind === 'human' ? 'human' : 'policy';
    return {
      facts: this.commit([{
        type: 'rev.applied',
        actor: it.actor,
        subject: { deck_rev: r.deck_rev, rev: r.id },
        data: { decided_by: decidedBy, policy: this.config.app.ai_revision_policy, ops_count: r.ops.length },
      }], { intentId: it.id }),
    };
  },

  'rev.reject'(it) {
    const r = this.state.revisions[it.data.rev];
    if (!r) throw new Rejection('not_found', `沒有修訂 ${it.data.rev}`);
    if (r.state !== 'proposed' && r.state !== 'conflicted') throw new Rejection('phase_not_allowed', `修訂 ${r.id} 的狀態是 ${r.state}，只有提案中或衝突的修訂可以拒絕`);
    return { facts: this.commit([{ type: 'rev.rejected', actor: it.actor, subject: { deck_rev: this.state.deck.rev, rev: r.id }, data: { reason: it.data.reason ?? null } }], { intentId: it.id }) };
  },

  // 還原一筆修訂（安全類 intent：擴充擋不住）。沒指定時還原最後套用的那一筆。
  // 指定中間某一筆時，之後若有別的修訂動到同一個元素的同一個屬性，列出來並拒絕（docs/06「還原」）。
  'rev.undo'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    const r = it.data.rev ? this.state.revisions[it.data.rev] : this.lastApplied();
    if (!r) throw new Rejection('not_found', it.data.rev ? `沒有修訂 ${it.data.rev}` : '沒有可以還原的修訂');
    if (r.state !== 'applied') throw new Rejection('phase_not_allowed', `修訂 ${r.id} 的狀態是 ${r.state}，不能還原`);
    const keys = new Set(r.ops.map(opKey));
    const later = Object.values(this.state.revisions).filter((x) => x !== r && x.state === 'applied' && x.applied_seq > r.applied_seq && x.ops.some((op) => keys.has(opKey(op))));
    if (later.length) throw new Rejection('phase_not_allowed', `之後的修訂 ${later.map((x) => x.id).join('、')} 動到同一個地方；請先還原它們，或一起還原`);
    const inverse = [...r.ops].reverse().map(invertOp);
    return { facts: this.commit([{ type: 'rev.undone', actor: it.actor, subject: { deck_rev: this.state.deck.rev, rev: r.id }, data: { inverse_ops: inverse } }], { intentId: it.id }) };
  },

  'rev.checkpoint'(it) {
    if (!this.state.deck) throw new Rejection('phase_not_allowed', '還沒有載入投影片');
    const checkpoint = localId('c', this.state.checkpoints + 1);
    const workSha = sha256(this.fs.readText(path.join(this.meetingDir, 'work', 'deck.html')));
    return { facts: this.commit([{ type: 'rev.checkpointed', actor: it.actor, subject: { deck_rev: this.state.deck.rev }, data: { checkpoint, reason: 'manual', work_sha256: workSha } }], { intentId: it.id }) };
  },

  // 還原到 checkpoint：修訂狀態、投影片版次、checkpoint 當時就有的標記回到當時；不刪任何歷史，之後還能再還原回來。
  // M3 只支援以 checkpoint 指定還原點（任意 seq 只能在時間軸預覽，不能還原）。
  'rev.restore'(it) {
    const cpId = it.data.checkpoint;
    if (!cpId) throw new Rejection('feature_disabled', 'M3 只支援還原到 checkpoint；任意時間點請在時間軸預覽');
    const cp = this.state.checkpoint_states[cpId];
    if (!cp) throw new Rejection('not_found', `沒有 checkpoint ${cpId}`);
    if (cp.deck && cp.deck.rev !== this.state.deck.rev && !this.fs.exists(path.join(this.meetingDir, cp.deck.snapshot))) throw new Rejection('not_found', `找不到第 ${cp.deck.rev} 版的快照 ${cp.deck.snapshot}`);
    const undone = Object.values(this.state.revisions).filter((r) => r.state === 'applied' && (!cp.revisions[r.id] || cp.revisions[r.id].state !== 'applied'));
    const inverseCount = undone.reduce((n, r) => n + r.ops.length, 0);
    return {
      facts: this.commit([{
        type: 'rev.restored',
        actor: it.actor,
        subject: { deck_rev: cp.deck?.rev ?? this.state.deck.rev },
        data: { to_seq: cp.seq, checkpoint: cpId, undone: undone.map((r) => r.id), inverse_ops_count: inverseCount },
      }], { intentId: it.id }),
    };
  },

  // 待安置的標記重新指到新版的元素（人手動指定）
  'mark.reattach'(it) {
    const m = this.state.marks[it.data.anchor];
    if (!m) throw new Rejection('not_found', `沒有定位點 ${it.data.anchor}`);
    if (m.status === 'bound') throw new Rejection('duplicate', `定位點 ${m.id} 已經綁定，不需要重新指定`);
    const to = it.data.to;
    if (!to?.target) throw new Rejection('schema_invalid', 'mark.reattach 要有 to（新的定位點）');
    const anchor = { ...to, id: m.id };
    const errs = this.schemas.validate('anchor.schema.json', anchor);
    if (errs.length) throw new Rejection('schema_invalid', `定位點不合法：${errs.join('；')}`);
    const data = { from_status: m.status === 'ambiguous' ? 'ambiguous' : 'not_found', anchor };
    if (Number.isInteger(it.data.candidate_index)) data.candidate_index = it.data.candidate_index;
    const slide = anchor.scope.slide ? { index: anchor.scope.slide.index, key: anchor.scope.slide.key } : undefined;
    return { facts: this.commit([{ type: 'mark.reattached', actor: it.actor, subject: { deck_rev: anchor.deck_rev, ...(slide && { slide }), anchor: m.id }, data }], { intentId: it.id }) };
  },

  'config.set'(it) {
    const { file, path: keyPath, value } = it.data;
    if (file !== MEETING_FILE) throw new Rejection('feature_disabled', `M1 只支援改 ${MEETING_FILE}；${file} 請直接改檔`);
    const p = path.join(this.meetingDir, MEETING_FILE);
    const text = this.fs.readText(p);
    const doc = YAML.parseDocument(text);
    const keys = String(keyPath).split('.').map((k) => (/^\d+$/.test(k) ? Number(k) : k));
    const before = doc.getIn(keys) ?? null;
    doc.setIn(keys, value);
    const errs = this.schemas.validate('config/meeting.schema.json', doc.toJS());
    if (errs.length) throw new Rejection('schema_invalid', `${MEETING_FILE} 改完之後不合法：${errs.join('；')}`);
    this.fs.writeAtomic(p, doc.toString({ lineWidth: 0 }));
    return { facts: this.commit([{ type: 'config.changed', actor: it.actor, data: { file, layer: 'meeting', path: keyPath, before, after: value } }], { intentId: it.id }) };
  },

  ...AI_HANDLERS,
};

Object.assign(Engine.prototype, AI_METHODS);
