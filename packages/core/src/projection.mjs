// 讀模型：由事實逐筆推出目前狀態。純函式：同一串事實永遠得到同一個狀態（當機復原與 verify 都靠這一點）。
//
// 對版（新舊版本比對）的擴充點：
//   - deck.history 保留每一次載入的版次、快照路徑與雜湊，不只最新一版；
//   - 每筆修訂保留完整的 ops（含 before 與 after）與提出時的 deck_rev；
//   - 每個定位點保留建立時的 deck_rev 與完整訊號。
// 這三者正是 docs/06-revision-model.md 的 hot reload（rebased／absorbed／conflicted）與「兩版之間差在哪」所需的輸入，
// M1 不做比對，但資料不會在投影時被丟掉。

export function initialState() {
  return {
    head_seq: 0,
    last_sum: null,
    meeting: null,
    deck: null,
    marks: {},
    notes: {},
    revisions: {},
    agents: {},
    turns: {},
    config_changes: 0,
    checkpoints: 0,
    // M3：每個 checkpoint 當下的修訂狀態、投影片版次與標記（還原用）。只由事實推出，不讀檔。
    checkpoint_states: {},
    // M3：每個定位點最近一次被修訂動到的 seq（rev.propose 的過期判斷用，I9）
    touched: {},
    engine: { starts: 0, recoveries: 0 },
  };
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function applyFact(state, f) {
  state.head_seq = f.seq;
  state.last_sum = f.sum;
  if (state.meeting) state.meeting.phase = f.phase;
  const d = f.data;
  const s = f.subject || {};
  switch (f.type) {
    case 'log.opened':
      state.log = { opened_ts: f.ts, format: d.format };
      break;
    case 'engine.started':
      state.engine.starts += 1;
      break;
    case 'engine.recovered':
      state.engine.recoveries += 1;
      break;
    case 'meeting.created':
      state.meeting = { id: f.meeting, title: d.title, participants: clone(d.participants), operator: d.operator, phase: f.phase };
      break;
    case 'deck.loaded':
      state.deck = {
        rev: d.deck_rev,
        profile: d.profile,
        slide_count: d.slide_count,
        snapshot: d.snapshot,
        source: clone(d.source),
        current: { index: s.slide?.index ?? 1, key: s.slide?.key ?? null },
        history: [...(state.deck?.history || []), { rev: d.deck_rev, snapshot: d.snapshot, sha256: d.source.sha256, seq: f.seq }],
        sha256: d.source.sha256, // 目前這一版快照的雜湊
        seen_sha256: d.source.sha256, // 最近一次看到的來源雜湊（來源被重新產生時更新）
      };
      break;
    case 'deck.source.relocated': // docs/18 R2：只改位置；內容比對照舊用 seen_sha256
      if (state.deck) state.deck.source = { ...state.deck.source, location: d.location };
      break;
    case 'deck.source.changed':
      if (state.deck) state.deck.seen_sha256 = d.sha256;
      break;
    case 'deck.reloaded':
      // deck.reloaded 不帶雜湊：新快照的雜湊就是最近一次看到的來源雜湊（引擎在同一批先寫 deck.source.changed）
      if (state.deck) {
        state.deck.rev = d.to_rev;
        state.deck.snapshot = d.snapshot;
        state.deck.sha256 = state.deck.seen_sha256;
        state.deck.history.push({ rev: d.to_rev, snapshot: d.snapshot, sha256: state.deck.seen_sha256, seq: f.seq });
        // 套用在舊版上的修訂先標成 orphaned；同一批的 rev.rebased／rev.absorbed／rev.conflicted 再改成各自的結果
        for (const r of Object.values(state.revisions)) if (r.state === 'applied' && r.deck_rev === d.from_rev) r.state = 'orphaned';
      }
      break;
    case 'rev.checkpointed':
      state.checkpoints += 1;
      state.checkpoint_states[d.checkpoint] = {
        id: d.checkpoint,
        seq: f.seq,
        reason: d.reason,
        deck: state.deck && { rev: state.deck.rev, snapshot: state.deck.snapshot, sha256: state.deck.sha256 },
        marks: clone(state.marks),
        revisions: Object.fromEntries(Object.values(state.revisions).map((r) => [r.id, { state: r.state, deck_rev: r.deck_rev, applied_seq: r.applied_seq }])),
      };
      break;
    case 'rev.restored': {
      const cp = state.checkpoint_states[d.checkpoint];
      if (!cp) break;
      if (state.deck && cp.deck) Object.assign(state.deck, cp.deck);
      // 標記：checkpoint 當時就有的標記回到當時的定位點；之後才建立的標記不動（標記不是修訂）
      for (const [id, m] of Object.entries(cp.marks)) {
        if (state.marks[id]) { state.marks[id].anchor = clone(m.anchor); state.marks[id].status = m.status; state.touched[id] = f.seq; }
      }
      for (const r of Object.values(state.revisions)) {
        const was = cp.revisions[r.id];
        if (was) Object.assign(r, { state: was.state, deck_rev: was.deck_rev, applied_seq: was.applied_seq });
        else if (r.state === 'applied') r.state = 'undone';
        for (const op of r.ops) if (op.target) state.touched[op.target.anchor] = f.seq;
      }
      break;
    }
    case 'anchor.rebound':
      if (state.marks[s.anchor]) Object.assign(state.marks[s.anchor], { anchor: clone(d.anchor), status: 'bound' });
      state.touched[s.anchor] = f.seq;
      break;
    case 'mark.reattached':
      if (state.marks[s.anchor]) Object.assign(state.marks[s.anchor], { anchor: clone(d.anchor), status: 'bound' });
      state.touched[s.anchor] = f.seq;
      break;
    case 'anchor.ambiguous':
      if (state.marks[s.anchor]) state.marks[s.anchor].status = 'ambiguous';
      break;
    case 'anchor.orphaned':
      if (state.marks[s.anchor]) state.marks[s.anchor].status = 'orphaned';
      break;
    case 'rev.rebased':
      if (state.revisions[s.rev]) Object.assign(state.revisions[s.rev], { state: 'applied', deck_rev: d.to_rev });
      break;
    case 'rev.absorbed':
      if (state.revisions[s.rev]) Object.assign(state.revisions[s.rev], { state: 'absorbed', deck_rev: d.to_rev });
      break;
    case 'rev.conflicted':
      if (state.revisions[s.rev]) Object.assign(state.revisions[s.rev], { state: 'conflicted', conflicts: clone(d.conflicts) });
      break;
    case 'rev.rejected':
      if (state.revisions[s.rev]) state.revisions[s.rev].state = 'rejected';
      break;
    case 'rev.undone': {
      const r = state.revisions[s.rev];
      if (r) { r.state = 'undone'; r.undone_seq = f.seq; for (const op of r.ops) if (op.target) state.touched[op.target.anchor] = f.seq; }
      break;
    }
    case 'deck.outline.built':
      if (state.deck) state.deck.outline_rev = d.deck_rev;
      break;
    case 'meeting.closed':
      if (state.meeting) state.meeting.closed = d.reason;
      break;
    case 'agent.ready':
      if (state.agents[f.actor.id]) state.agents[f.actor.id].status = 'ready';
      break;
    case 'deck.navigated':
      if (state.deck) state.deck.current = { index: d.to, key: s.slide?.key ?? null };
      break;
    case 'mark.created':
      state.marks[s.anchor] = { id: s.anchor, anchor: clone(d.anchor), label: d.label ?? null, created_seq: f.seq, status: 'bound', author: authorOf(f.actor) };
      break;
    case 'note.created':
      state.notes[s.note] = {
        id: s.note,
        kind: d.kind,
        anchor: s.anchor ?? null,
        slide: s.slide ? clone(s.slide) : null,
        author: authorOf(f.actor),
        version: d.version,
        status: d.status,
        reply_to: d.reply_to,
        body: d.body,
        versions: [{ version: d.version, body: d.body, seq: f.seq }],
        created_seq: f.seq,
        updated_seq: f.seq,
      };
      break;
    case 'note.edited': {
      const n = state.notes[s.note];
      if (n) {
        n.version = d.version;
        n.body = d.body;
        n.versions.push({ version: d.version, body: d.body, seq: f.seq });
        n.updated_seq = f.seq;
      }
      break;
    }
    case 'note.reverted': {
      const n = state.notes[s.note];
      if (n) {
        n.version = d.version;
        n.body = d.body;
        n.versions.push({ version: d.version, body: d.body, seq: f.seq, reverted_from: d.to_version });
        n.updated_seq = f.seq;
      }
      break;
    }
    case 'note.status.changed': {
      const n = state.notes[s.note];
      if (n) { n.status = d.to; n.updated_seq = f.seq; }
      break;
    }
    case 'rev.proposed':
      state.revisions[s.rev] = {
        id: s.rev,
        state: 'proposed',
        summary: d.summary,
        origin: d.origin,
        ops: clone(d.ops),
        anchors: clone(d.anchors || []),
        deck_rev: s.deck_rev ?? state.deck?.rev ?? null,
        proposed_seq: f.seq,
        applied_seq: null,
        actor: clone(f.actor),
      };
      break;
    case 'rev.applied': {
      const r = state.revisions[s.rev];
      if (r) {
        r.state = 'applied'; r.applied_seq = f.seq; r.decided_by = d.decided_by;
        for (const op of r.ops) if (op.target) state.touched[op.target.anchor] = f.seq;
      }
      break;
    }
    case 'agent.attached':
      state.agents[d.agent] = { id: d.agent, definition: d.definition, adapter: d.adapter, roles: [...d.roles], delivery: d.delivery, status: 'attached' };
      break;
    case 'agent.detached':
      if (state.agents[d.agent]) state.agents[d.agent].status = 'detached';
      break;
    case 'ai.asked':
      state.turns[d.turn] = { id: d.turn, agent: d.agent, target_role: d.target_role, quick_action: d.quick_action, prompt: d.prompt, status: 'asked', asked_seq: f.seq, anchor: s.anchor ?? null };
      break;
    case 'ai.turn.started':
      // M4：由事實觸發的一輪（例如翻頁後的會議記錄）沒有 ai.asked，在這裡建立
      if (!state.turns[d.turn]) state.turns[d.turn] = { id: d.turn, agent: d.agent, target_role: d.role, quick_action: null, prompt: null, status: 'running', asked_seq: null, anchor: null };
      Object.assign(state.turns[d.turn], { status: 'running', role: d.role, trigger: clone(d.trigger), started_seq: f.seq });
      break;
    case 'ai.cancelled':
      if (state.turns[d.turn]) state.turns[d.turn].cancelled = d.reason;
      break;
    case 'ai.answered':
      if (d.turn && state.turns[d.turn]) state.turns[d.turn].answered = { status: d.status, answer: d.answer, refs: clone(d.refs), seq: f.seq };
      break;
    case 'ai.turn.completed':
      if (state.turns[d.turn]) Object.assign(state.turns[d.turn], { status: 'completed', stop: d.stop, answer: d.answer ?? null, completed_seq: f.seq });
      break;
    case 'config.changed':
      state.config_changes += 1;
      break;
    default:
      break;
  }
  return state;
}

function authorOf(actor) {
  const a = { kind: actor.kind === 'agent' ? 'agent' : 'human', id: actor.id, display: actor.display };
  if (actor.on_behalf_of) a.on_behalf_of = actor.on_behalf_of;
  return a;
}

export const replay = (facts) => facts.reduce(applyFact, initialState());

// 領域摘要：只取會議內容（不含引擎啟動次數等生命週期），verify 用它判斷搬移前後是否相同。
export function domainView(state) {
  return {
    meeting: state.meeting && { id: state.meeting.id, title: state.meeting.title, phase: state.meeting.phase },
    deck: state.deck && { rev: state.deck.rev, profile: state.deck.profile, slide_count: state.deck.slide_count, current: state.deck.current, history: state.deck.history },
    marks: state.marks,
    notes: state.notes,
    revisions: state.revisions,
    agents: state.agents,
    turns: state.turns,
  };
}
