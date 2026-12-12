// 側欄的畫面。所有狀態由 main 推過來（引擎的讀模型＋畫面旗標）；這裡只負責畫與送出動作。
// 使用者內容一律用 textContent 放進 DOM。
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) n.append(k);
  return n;
};
const send = (action, data) => window.mwai.send(action, data);
const STATUS_LABEL = { open: '待處理', resolved: '已解決', deferred: '延後', dropped: '不處理' };

let state = null;
const viewing = new Map(); // 筆記 id → 正在看的版本（只是檢視，不送出）
const editing = new Set();

$('btn-collapse').onclick = () => send('assistant.toggle');
for (const b of document.querySelectorAll('#rail button')) {
  b.onclick = () => { const a = b.dataset.rail; if (a.startsWith('mode.')) send('mode.set', a.slice(5)); else send(a); };
}
$('btn-prev').onclick = () => send('deck.navigate', { by: -1 });
$('btn-next').onclick = () => send('deck.navigate', { by: 1 });
$('btn-select').onclick = () => send('select.toggle');
$('btn-pins').onclick = () => send('pins.toggle');
$('btn-drawer').onclick = () => send('drawer.toggle');
$('btn-overview').onclick = () => send('overview.toggle');
$('btn-assistant').onclick = () => send('assistant.page');
$('btn-open-deck2').onclick = () => send('open.deck_dir');
$('btn-open-ws2').onclick = () => send('open.workspace');
$('btn-fullscreen').onclick = () => send('fullscreen.toggle');
$('speaker').onchange = (e) => send('speaker.set', e.target.value);
const submitNote = () => {
  const text = $('note-input').value.trim();
  if (!text) return;
  send('note.create', { body: text });
  $('note-input').value = '';
};
$('btn-note').onclick = submitNote;

// 筆記語音輸入：按一下開始錄音，再按一下停止 → 主程序轉文字 → 接在筆記框後面（不自動送出，讓人先看過再按「記下筆記」）
const dictate = { rec: null, chunks: [], status: null };
const dictateSay = (t, state) => { $('dictate-status').textContent = t; document.body.dataset.dictate = state; };
// 不能用時不在畫面上常駐一大段說明（docs/21）：按鈕標「不能用」，原因放在提示，按了才顯示完整說明
window.mwai.sttStatus().then((st) => { dictate.status = st; if (!st.available) { document.body.dataset.dictate = 'unavailable'; $('btn-dictate').title = `語音輸入不能用：${st.reason}`; $('btn-dictate').classList.add('off'); } else document.body.dataset.dictate = 'idle'; });
$('btn-dictate').onclick = () => startOrStopDictate().catch((e) => { dictate.rec = null; $('btn-dictate').textContent = '語音輸入'; dictateSay(`語音輸入出錯：${e.message}`, 'error'); });
async function startOrStopDictate() {
  if (dictate.status && !dictate.status.available) { dictateSay(`語音輸入不能用：${dictate.status.reason}`, 'unavailable'); $('note-input').focus(); return; }
  if (dictate.rec) { dictate.rec.stop(); return; }
  let stream;
  if (dictate.status?.synthMic) {
    // 冒煙測試：合成音當麥克風（見 main.mjs 的 stt:status）
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    const dst = ac.createMediaStreamDestination();
    osc.connect(dst);
    osc.start();
    stream = dst.stream;
  } else {
    const m = await window.mwai.micAccess();
    if (!m.ok) { dictateSay(m.reason, 'error'); return; }
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { dictateSay(`拿不到麥克風：${e.message}`, 'error'); return; }
  }
  dictate.chunks = [];
  document.body.dataset.dictateBytes = '0';
  const rec = new MediaRecorder(stream, { mimeType: 'audio/webm' });
  dictate.rec = rec;
  rec.ondataavailable = (e) => { if (e.data.size) { dictate.chunks.push(e.data); document.body.dataset.dictateBytes = String(dictate.chunks.reduce((n, c) => n + c.size, 0)); } };
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    dictate.rec = null;
    $('btn-dictate').textContent = '語音輸入';
    dictateSay('轉文字中…', 'transcribing');
    try {
      const bytes = new Uint8Array(await new Blob(dictate.chunks, { type: 'audio/webm' }).arrayBuffer());
      const text = (await window.mwai.transcribe(bytes)).trim();
      if (!text) { dictateSay('沒有聽到內容', 'idle'); return; }
      const t = $('note-input');
      t.value = t.value.trim() ? `${t.value.trim()}\n${text}` : text;
      t.focus();
      dictateSay(`已轉成文字（${text.length} 字），確認後按「記下筆記」`, 'done');
    } catch (e) { dictateSay(`轉文字失敗：${e.message.replace(/^Error invoking remote method 'stt:transcribe': (Error: )?/, '')}`, 'error'); }
  };
  rec.start(250); // 每 250 ms 交一段：錄音中就看得到錄了多少
  $('btn-dictate').textContent = '停止錄音';
  dictateSay('錄音中…再按一次「停止錄音」', 'recording');
}
$('note-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitNote(); } });

function renderNotes(s) {
  const list = $('notes');
  list.textContent = '';
  $('note-count').textContent = `${s.notes.length} 則`;
  for (const n of s.notes) {
    const v = viewing.get(n.id) ?? n.version;
    const shown = n.versions.find((x) => x.version === v) ?? n;
    const versionSel = el('select', { 'aria-label': '版本', onchange: (e) => { viewing.set(n.id, Number(e.target.value)); render(); } },
      n.versions.map((x) => { const o = el('option', { value: String(x.version), text: `第 ${x.version} 版` }); if (x.version === v) o.selected = true; return o; }));
    const statusSel = el('select', { 'aria-label': '狀態', onchange: (e) => send('note.set_status', { note: n.id, status: e.target.value }) },
      Object.entries(STATUS_LABEL).map(([k, label]) => { const o = el('option', { value: k, text: label }); if (k === n.status) o.selected = true; return o; }));
    const who = n.on_behalf_of_display ? `${n.on_behalf_of_display}（由 ${n.author_display} 記）` : n.author_display;
    const where = n.anchor_text ? `「${n.anchor_text}」` : n.slide ? `第 ${n.slide} 頁` : '';
    const actions = el('div', { class: 'actions' });
    let body;
    if (editing.has(n.id)) {
      body = el('textarea', { rows: '4' });
      body.value = n.body;
      actions.append(
        el('button', { text: '儲存成新版本', onclick: () => { editing.delete(n.id); send('note.edit', { note: n.id, body: body.value }); } }),
        el('button', { text: '取消', onclick: () => { editing.delete(n.id); render(); } }),
      );
    } else {
      body = el('div', { class: 'body', text: shown.body });
      actions.append(el('button', { text: '編輯', onclick: () => { editing.add(n.id); render(); } }));
      if (v !== n.version) actions.append(el('button', { text: `還原到第 ${v} 版`, onclick: () => { viewing.delete(n.id); send('note.revert', { note: n.id, to_version: v }); } }));
    }
    list.append(el('li', { 'data-note': n.id }, [
      el('div', { class: 'meta' }, [el('strong', { text: n.id }), el('span', { text: who }), el('span', { text: where }), statusSel, versionSel]),
      body,
      actions,
    ]));
  }
}

// docs/21：筆記分頁預設列這一頁的筆記，切到「全部」依頁分組列出所有筆記（編輯與版本在「全部筆記」抽屜）
// docs/21：筆記裡的出處〔第 N 頁：「原文」〕變成可以點的按鈕（main 寫入前已核對過那一頁真的有這段字）
function noteBodyParts(body) {
  const parts = [];
  let last = 0;
  for (const m of body.matchAll(/〔第\s*(\d+)\s*頁[:：]\s*「([^」]+)」〕/g)) {
    parts.push(body.slice(last, m.index));
    parts.push(el('button', { class: 'ref', title: m[2], 'data-ref-page': m[1], text: `第 ${m[1]} 頁「${m[2].slice(0, 16)}${m[2].length > 16 ? '…' : ''}」`, onclick: () => send('deck.navigate', { to: Number(m[1]) }) }));
    last = m.index + m[0].length;
  }
  parts.push(body.slice(last));
  return parts;
}
// 筆記範圍：這一頁（預設）或全部（依頁分組，點頁標題翻到那一頁）。2026-12-12 Paul：總覽是切頁用的，筆記總覽在右邊
let notesScope = 'page';
for (const b of document.querySelectorAll('#notes-scope button')) {
  b.onclick = () => { notesScope = b.dataset.scope; for (const x of document.querySelectorAll('#notes-scope button')) x.classList.toggle('on', x === b); render(); };
}
function pageNoteItem(n) {
  const who = n.on_behalf_of_display ? `${n.on_behalf_of_display}（由 ${n.author_display} 記）` : n.author_display;
  return el('li', { 'data-page-note': n.id }, [
    el('div', { class: 'meta', text: [n.kind === 'question' ? '問答' : null, who, n.anchor_text ? `「${n.anchor_text}」` : null].filter(Boolean).join(' · ') }),
    el('div', { class: 'body' }, noteBodyParts(n.body)),
  ]);
}
function renderPageNotes(s) {
  const list = $('page-notes');
  list.textContent = '';
  const live = s.notes.filter((n) => n.status !== 'dropped'); // 移除的問答筆記不顯示
  const mine = live.filter((n) => n.slide === s.page.current);
  $('ptab-note-count').textContent = mine.length ? String(mine.length) : '';
  if (notesScope === 'all') {
    if (!live.length) { list.append(el('li', { class: 'empty muted', text: '還沒有任何筆記。' })); return; }
    const pages = [...new Set(live.map((n) => n.slide ?? 0))].sort((a, b) => a - b);
    for (const p of pages) {
      const title = p ? `第 ${p} 頁${s.pageTitles?.[p - 1] ? `　${s.pageTitles[p - 1]}` : ''}` : '不屬於任何一頁';
      list.append(el('li', { class: `group${p === s.page.current ? ' current' : ''}`, 'data-group-page': String(p) }, [
        p ? el('button', { text: title, title: `翻到第 ${p} 頁`, onclick: () => send('deck.navigate', { to: p }) }) : el('b', { text: title }),
      ]));
      for (const n of live.filter((x) => (x.slide ?? 0) === p)) list.append(pageNoteItem(n));
    }
    return;
  }
  if (!mine.length) { list.append(el('li', { class: 'empty muted', text: `第 ${s.page.current} 頁還沒有筆記。` })); return; }
  for (const n of mine.slice(-12)) list.append(pageNoteItem(n));
}

function render() {
  const s = state;
  if (!s) return;
  document.title = `${s.title}｜小助手`;
  $('assistant').classList.toggle('collapsed', s.collapsed);
  $('drawer').hidden = !s.drawerOpen;
  $('title').textContent = s.title;
  $('page').textContent = `${s.page.current} / ${s.page.count}${s.page.title ? `　${s.page.title}` : ''}`;
  const sp = $('speaker');
  if (sp.options.length !== s.participants.length) {
    sp.textContent = '';
    for (const p of s.participants) sp.append(el('option', { value: p.id, text: p.display }));
  }
  sp.value = s.speaker;
  $('btn-select').classList.toggle('on', s.selectMode);
  $('btn-select').textContent = s.selectMode ? '選取中（Esc 取消）' : '選取元素';
  $('btn-pins').textContent = s.pinsHidden ? '顯示圖釘' : '隱藏圖釘';
  $('btn-drawer').classList.toggle('on', s.drawerOpen);
  $('btn-fullscreen').classList.toggle('on', s.fullscreen);
  const selEl = $('selection');
  selEl.classList.toggle('has', Boolean(s.selection));
  renderSelChips(s.selection);
  renderAiSwitch(s);
  selEl.textContent = s.selection ? `已選取「${s.selection.text}」（${s.selection.id}${s.selection.unique ? '，唯一命中' : ''}）` : '還沒有選取元素。按「選取元素」後點投影片上的文字。';
  $('message').textContent = s.message || '';
  $('meeting-dir').textContent = `會議目錄：${s.meetingDir}`;
  renderNotes(s);
  renderPageNotes(s);
  // docs/14：示範導覽
  $('tour').hidden = !s.tour;
  if (s.tour) {
    const ol = $('tour-steps');
    ol.textContent = '';
    for (const t of s.tour.steps) { const li = document.createElement('li'); li.dataset.step = t.id; li.className = t.done ? 'done' : ''; li.textContent = `${t.done ? '✓ ' : ''}${t.label}`; ol.append(li); }
    $('tour-count').textContent = `${s.tour.steps.filter((t) => t.done).length} / ${s.tour.steps.length}`;
    const d = s.tour.demo;
    $('tour-demo').textContent = d ? `這份簡報由${d.simulated ? '模擬 AI（固定句型，不是真的 AI）' : ` ${d.agent ?? 'AI'} `}產生（${d.pages} 頁${d.cost_usd != null ? `，${d.cost_usd} USD` : ''}），放在 ${d.dir}；可以直接改那個檔，app 會熱重載。` : '';
  }
}

// M3C：畫完才回寫序號（冒煙測試等這個序號，不用固定毫秒猜側欄畫完了沒）
window.mwai.onState((s) => { state = s; render(); document.body.dataset.stateSeq = String(s.seq ?? 0); });

// ───────────── M3：樣式、還原、對版、待安置、時間軸 ─────────────
const MARK_LABEL = { rebound: '重新綁定', ambiguous: '待安置（多個候選）', orphaned: '待安置（找不到）' };
const DECISION_LABEL = { rebased: '重新套用', absorbed: '已被吸收', conflicted: '衝突', orphaned: '跟著標記待安置' };
const TL_LABEL = { 'rev.checkpointed': 'checkpoint', 'rev.applied': '套用', 'rev.undone': '還原', 'rev.restored': '還原到', 'rev.rebased': '重新套用', 'rev.absorbed': '已吸收', 'rev.conflicted': '衝突', 'rev.rejected': '拒絕', 'deck.reloaded': '載入新版' };
const val = (v) => (v === null || v === undefined ? '（沒有）' : JSON.stringify(v));

$('btn-style-red').onclick = () => send('rev.style', { prop: 'color', value: '#c0392b' });
$('btn-style-big').onclick = () => send('rev.style', { prop: 'font-size', value: '48px' });
$('btn-undo').onclick = () => send('rev.undo');
$('btn-timeline').onclick = () => send('timeline.toggle');
$('btn-checkpoint').onclick = () => send('rev.checkpoint');
$('btn-reload-preview').onclick = () => send('reload.preview');
$('btn-reload-confirm').onclick = () => send('reload.confirm');
$('btn-reload-cancel').onclick = () => send('reload.cancel');
$('btn-sot-repoint').onclick = () => send('sot.repoint');
$('btn-sot-save').onclick = () => send('sot.save_backup');

// 來源檔偏離的常駐提醒（E17）：sot＝來源檔先變了；both＝來源檔變了、工作副本也有修改
const DRIFT_TEXT = {
  sot: '來源檔已更新，工作副本還是舊版。對版之前這個提醒會一直在。',
  both: (n) => `雙向偏離：來源檔已更新，工作副本也有 ${n} 筆修改。先請 AI 助手比較，再重新載入並對版。`,
};
const driftText = (d) => (d.state === 'both' ? DRIFT_TEXT.both(d.work) : DRIFT_TEXT.sot);
function renderM3(m) {
  const b = m.sotBinding;
  $('sot-banner').hidden = b?.state !== 'backup';
  $('sot-banner').dataset.state = b?.state ?? 'original';
  if (b?.state === 'backup') $('sot-text').textContent = `SOT：用備份（原檔找不到：${b.original}）。筆記、問 AI、播放都照常。`;
  const q = m.repoint;
  $('repoint-card').hidden = !q;
  if (q) {
    $('repoint-text').textContent = q.text;
    const box = $('repoint-options');
    box.textContent = '';
    q.options.forEach((o, i) => {
      const btn = document.createElement('button');
      btn.dataset.repoint = o.id;
      if (i === 0) btn.className = 'primary';
      btn.textContent = o.label;
      const hint = document.createElement('small'); hint.textContent = o.hint;
      btn.append(hint);
      btn.onclick = () => send('sot.repoint.choose', o.id);
      box.append(btn);
    });
  }
  const d = m.drift;
  const on = Boolean(d?.sot);
  $('drift-banner').hidden = !on;
  $('rail-drift').hidden = !on;
  $('drift-banner').dataset.state = d?.state ?? 'sync';
  if (on) $('drift-text').textContent = driftText(d);
  $('btn-drift-ai').disabled = !d?.aiEnabled;
  $('btn-drift-ai').title = d?.aiEnabled ? '請 AI 助手比較來源檔與工作副本，給對版建議' : 'AI 助手沒有啟用：回開始畫面把 AI 助手改成啟用';
  $('btn-undo').disabled = !m.canUndo;
  $('btn-timeline').classList.toggle('on', m.timelineOpen);
  $('reload-notice').hidden = !m.sourceChanged || Boolean(m.report);
  const rep = m.report;
  $('reload-report').hidden = !rep;
  if (rep) {
    const c = rep.counts;
    const parts = {
      marks_rebound: c.marks.rebound, marks_pending: c.marks.ambiguous + c.marks.orphaned,
      revisions_rebased: c.revisions.rebased, revisions_absorbed: c.revisions.absorbed, revisions_conflicted: c.revisions.conflicted, revisions_orphaned: c.revisions.orphaned,
    };
    for (const b of document.querySelectorAll('#reload-report [data-part]')) b.textContent = String(parts[b.dataset.part]);
    $('report-conservation').textContent = `載入前 ${c.marks.total} 個標記 = 重新綁定 ${c.marks.rebound} + 待安置 ${c.marks.ambiguous + c.marks.orphaned}；套用中的修訂 ${c.revisions.total} 筆`;
    const rows = $('report-rows');
    rows.textContent = '';
    for (const x of rep.marks) rows.append(el('li', { 'data-mark': x.id, 'data-status': x.status }, [el('span', { class: 'tag', text: MARK_LABEL[x.status] }), el('span', { text: `「${x.text}」${x.new_text ? ` → 「${x.new_text}」` : ''}（分數 ${x.score}）` })]));
    for (const x of rep.revisions) {
      const detail = x.conflicts ? `：原本 ${val(x.conflicts[0].before)}、改成 ${val(x.conflicts[0].after)}、新來源 ${val(x.conflicts[0].source)}` : x.reason ? `：${x.reason}` : '';
      rows.append(el('li', { 'data-rev': x.id, 'data-decision': x.decision }, [el('span', { class: 'tag', text: DECISION_LABEL[x.decision] }), el('span', { text: `${x.id} ${x.summary}${detail}` })]));
    }
  }
  $('last-reload').hidden = !m.lastReload;
  if (m.lastReload) {
    $('last-reload-text').textContent = `已載入第 ${m.lastReload.to_rev} 版。`;
    $('btn-reload-undo').onclick = () => send('rev.restore', { checkpoint: m.lastReload.checkpoint });
  }
  $('pending').hidden = m.pending.length === 0;
  $('pending-badge').textContent = String(m.pending.length);
  const pr = $('pending-rows');
  pr.textContent = '';
  for (const x of m.pending) {
    const li = el('li', { 'data-pending': x.id }, [el('span', { class: 'tag', text: x.kind === 'mark' ? '標記' : '衝突' }), el('span', { text: x.kind === 'mark' ? `「${x.text}」` : `${x.id} ${x.text}` })]);
    if (x.kind === 'revision') {
      const c = x.conflicts[0];
      if (c) li.append(el('div', { class: 'muted', text: `原本 ${val(c.before)}；改成 ${val(c.after)}；新來源 ${val(c.source)}` }));
      li.append(el('button', { text: '採用新來源的值', onclick: () => send('rev.reject', { rev: x.id, reason: '採用新來源的值' }) }));
    } else {
      li.append(el('button', { text: m.reattach === x.id ? '點投影片上的元素…' : '重新指定', onclick: () => send('mark.reattach.start', { anchor: x.id }) }));
    }
    pr.append(li);
  }
  $('timeline').hidden = !m.timelineOpen;
  const tr = $('timeline-rows');
  tr.textContent = '';
  for (const x of m.timeline) {
    const li = el('li', { 'data-seq': String(x.seq), 'data-type': x.type }, [
      el('span', { class: 'tag', text: TL_LABEL[x.type] ?? x.type }),
      el('span', { text: `${x.ts} ${x.actor}${x.checkpoint ? ` ${x.checkpoint}` : ''}${x.rev ? ` ${x.rev}` : ''}${x.reason ? `（${x.reason}）` : ''}` }),
      el('button', { text: '預覽', 'data-act': 'preview', onclick: () => send('timeline.preview', { seq: x.seq }) }),
    ]);
    if (x.type === 'rev.checkpointed') li.append(el('button', { text: '還原到這裡', 'data-act': 'restore', onclick: () => send('rev.restore', { checkpoint: x.checkpoint }) }));
    tr.append(li);
  }
}
window.mwai.onM3((m) => { renderM3(m); document.body.dataset.m3Seq = String(m.seq ?? 0); });

// ───────────── M4：AI 區 ─────────────
const ROLE_LABEL = { responder: '回答', editor: '修改', scribe: '記錄' };
const TURN_LABEL = { asked: '排隊中', running: '回應中', completed: '完成' };
let aiState = null;
const askAi = (quick) => {
  const text = $('ai-input').value.trim();
  if (!quick && !text) return;
  send('ai.ask', quick ? { quick_action: quick, text } : { text });
  $('ai-input').value = '';
};
$('btn-ai-ask').onclick = () => askAi(null);
$('ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); askAi(null); } });
$('btn-ai-stop').onclick = () => { if (aiState?.running) send('ai.cancel', { turn: aiState.running }); };

function renderAi(a) {
  $('ai').hidden = !a.enabled;
  if (!a.enabled) return;
  $('ai-agent').textContent = a.agent;
  const q = $('ai-quick');
  if (q.childElementCount !== a.quick.length) {
    q.textContent = '';
    for (const x of a.quick) q.append(el('button', { text: x.label, 'data-quick': x.id, title: '帶入輸入框的文字與選取的元素', onclick: () => askAi(x.id) }));
  }
  $('btn-ai-stop').disabled = !a.running;
  const pr = $('ai-proposal-rows');
  pr.textContent = '';
  $('ai-proposals').hidden = a.proposals.length === 0;
  for (const p of a.proposals) {
    pr.append(el('li', { 'data-proposal': p.id }, [
      el('div', { text: `${p.id} ${p.summary}` }),
      ...p.ops.map((o) => el('div', { class: 'muted', text: o })),
      el('div', { class: 'row2' }, [
        el('button', { text: '預覽', 'data-act': 'preview', onclick: () => send('proposal.preview', { rev: p.id }) }),
        el('button', { text: '接受並套用', class: 'primary', 'data-act': 'accept', onclick: () => send('rev.apply', { rev: p.id }) }),
        el('button', { text: '拒絕', 'data-act': 'reject', onclick: () => send('rev.reject', { rev: p.id, reason: '主持人拒絕' }) }),
      ]),
    ]));
  }
  const tr = $('ai-turns');
  tr.textContent = '';
  for (const t of a.turns) {
    const head = `${ROLE_LABEL[t.role] ?? t.role}・${TURN_LABEL[t.status] ?? t.status}${t.stop && t.stop !== 'end' ? `（${t.stop}）` : ''}${t.quick_action ? `・${t.quick_action}` : ''}`;
    const li = el('li', { 'data-turn': t.id, 'data-status': t.status }, [el('span', { class: 'tag', text: head })]);
    if (t.prompt) li.append(el('div', { class: 'muted', text: t.prompt }));
    // AI 的回答畫成 markdown（E15）；出處數接在後面
    const mdBody = (part, text, tail) => { const b = el('div', { class: 'body', 'data-part': part }); b.append(window.mdView.render(text)); if (tail) b.append(el('div', { class: 'muted', text: tail })); return b; };
    if (t.answer) li.append(mdBody('answer', t.answer, t.refs ? `（出處 ${t.refs} 處）` : ''));
    else if (t.text) li.append(mdBody('stream', t.text));
    tr.append(li);
  }
  $('ai-socket').hidden = !a.socket;
  if (a.socket) $('ai-socket').textContent = `外部 session 接入：${a.socket.command}`;
}
window.mwai.onAi((a) => { aiState = a; renderAi(a); document.body.dataset.aiSeq = String(a.seq ?? 0); });

// ───────────── M5：模式、逐字稿與備忘錄、示範解說 ─────────────
let scriptTab = 'transcript';
let scriptScale = Number(localStorage.getItem('mwai.scriptScale')) || 1;
document.documentElement.style.setProperty('--script-scale', String(scriptScale));
for (const b of document.querySelectorAll('#modes button')) b.onclick = () => send('mode.set', b.dataset.mode);
// docs/21：核心工具三個分頁。逐字稿＝逐字稿模式（側欄會變寬）；筆記與編輯都在編輯模式，只切畫面
let ptab = localStorage.getItem('mwai.ptab') || 'notes';
let curMode = 'edit';
function renderTabs() {
  const tab = curMode === 'script' || curMode === 'demo' ? 'script' : ptab === 'script' ? 'notes' : ptab;
  for (const b of document.querySelectorAll('#ptabs [data-ptab]')) { b.classList.toggle('on', b.dataset.ptab === tab); b.setAttribute('aria-selected', String(b.dataset.ptab === tab)); }
  $('pane-notes').hidden = tab !== 'notes';
  $('pane-script').hidden = tab !== 'script';
  $('pane-edit').hidden = tab !== 'edit';
  $('legacy-ai').hidden = curMode !== 'chat';
  for (const b of document.querySelectorAll('#dock [data-dock]')) b.classList.toggle('on', b.dataset.dock === `mode.${curMode}`);
}
for (const b of document.querySelectorAll('#ptabs [data-ptab]')) b.onclick = () => {
  const t = b.dataset.ptab;
  if (t === 'script') { send('mode.set', 'script'); return; }
  ptab = t; localStorage.setItem('mwai.ptab', t);
  if (curMode === 'script' || curMode === 'chat') send('mode.set', 'edit');
  renderTabs();
};
for (const b of document.querySelectorAll('#dock [data-dock]')) b.onclick = () => send('mode.set', b.dataset.dock.slice(5));
// 「⋯ 更多」選單：點了裡面的按鈕就收起來
for (const b of document.querySelectorAll('#more .more-menu button')) b.addEventListener('click', () => { $('more').open = false; });
renderTabs();
for (const b of document.querySelectorAll('#script .tabs button[data-tab]')) {
  b.onclick = () => { scriptTab = b.dataset.tab; renderScript(lastScript); };
}
const setScale = (d) => { scriptScale = Math.min(2, Math.max(0.8, Math.round((scriptScale + d) * 10) / 10)); localStorage.setItem('mwai.scriptScale', String(scriptScale)); document.documentElement.style.setProperty('--script-scale', String(scriptScale)); };
$('btn-script-smaller').onclick = () => setScale(-0.1);
$('btn-script-bigger').onclick = () => setScale(0.1);
$('btn-demo-prev').onclick = () => send('demo.step', -1);
$('btn-demo-next').onclick = () => send('demo.step', 1);
$('btn-demo-pause').onclick = () => send('demo.pause');
$('btn-magnify').onclick = () => send('magnify.toggle');
$('btn-gen-ai').onclick = () => send('transcript.generate', { ai: true });
$('btn-gen-draft').onclick = () => send('transcript.generate', { ai: false });
$('btn-voice').onclick = () => send('voice.toggle');
$('btn-avatar').onclick = () => send('avatar.toggle');

// 逐字稿的段落：粗體關鍵句用 <b>，一律 textContent
function paragraphEl(p, cur) {
  // 段落裡的 markdown（`程式碼`、*斜體*、[連結](網址)）畫成排版；關鍵句仍標粗體（E15）
  const n = el('p', cur ? { class: 'cur' } : {});
  n.append(window.mdView.inline(p.text, (p.keys || []).filter(Boolean)));
  return n;
}
let lastScript = null;
function renderScript(sc) {
  lastScript = sc;
  if (!sc) return;
  for (const b of document.querySelectorAll('#modes button')) b.classList.toggle('on', b.dataset.mode === sc.mode);
  curMode = sc.mode; renderTabs();
  $('script').hidden = !(sc.mode === 'script' || sc.mode === 'demo');
  $('demo').hidden = sc.mode !== 'demo';
  $('chat').hidden = sc.mode !== 'chat';
  for (const b of document.querySelectorAll('#script .tabs button[data-tab]')) b.classList.toggle('on', b.dataset.tab === scriptTab);
  $('script-transcript').hidden = scriptTab !== 'transcript';
  $('script-memo').hidden = scriptTab !== 'memo';
  const box = $('script-transcript');
  box.textContent = '';
  const t = sc.transcript;
  if (!sc.hasTranscript) box.append(el('div', { class: 'muted', text: '沒有逐字稿。啟動時加 --transcript <逐字稿.md>，或把「簡報檔名.transcript.md」放在簡報旁邊。' }));
  else if (!t) box.append(el('div', { class: 'muted', text: `逐字稿裡沒有第 ${sc.page} 頁。` }));
  else {
    box.append(el('h4', { text: `第 ${t.index} 頁　${t.title || ''}` }));
    box.append(el('div', { class: 'meta', text: [t.section, t.seconds ? `約 ${t.seconds} 秒` : null].filter(Boolean).join('｜') }));
    if (t.points.length) box.append(el('ol', { class: 'points' }, t.points.map((x) => el('li', { text: x }))));
    t.paragraphs.forEach((p, i) => box.append(paragraphEl(p, sc.demo && sc.demo.para === i)));
    if (t.bridge) box.append(el('div', { class: 'meta', text: `承接：${t.bridge}` }));
  }
  $('script-memo').textContent = '';
  $('script-memo').append(sc.memo ? window.mdView.render(sc.memo) : '這一頁沒有備忘錄（講者備註）。');
  // 逐字稿來源與產生進度；沒有逐字稿時兩個產生按鈕放在最上面
  const g = sc.gen;
  const src = { file: '逐字稿檔', ai: 'AI 產生（請校對）', draft: '投影片文字草稿（不是講者的話）' }[sc.transcriptSource] || '還沒有逐字稿';
  $('script-source').textContent = g?.running ? `產生中…${g.total ? ` ${g.done} / ${g.total} 批` : ''}${g.ai ? `，累計 ${g.cost_usd} USD（上限 ${sc.genBudget}）` : ''}` : `來源：${src}`;
  $('btn-gen-ai').textContent = `AI 產生逐字稿（上限 ${sc.genBudget} USD）`;
  $('btn-gen-ai').disabled = Boolean(g?.running);
  $('btn-gen-draft').disabled = Boolean(g?.running);
  $('script-gen').hidden = sc.transcriptSource === 'file' && !g;
  const v = sc.voice || {};
  $('btn-voice').textContent = v.kind ? (v.on ? '語音：開' : '語音：關（靜音）') : '靜音模式';
  $('btn-voice').disabled = !v.kind;
  $('voice-state').textContent = v.kind ? `${v.kind === 'say' ? 'macOS 系統語音' : v.kind === 'sapi' ? 'Windows 語音' : v.kind}${v.error ? `；${v.error}` : ''}` : '這台電腦沒有可用的內建語音，只有字幕';
  if (sc.demo) {
    $('demo-pos').textContent = sc.demo.total ? `第 ${sc.page} 頁　${sc.demo.para + 1} / ${sc.demo.total} 段` : `第 ${sc.page} 頁`;
    $('btn-demo-pause').textContent = sc.demo.paused ? '繼續' : '暫停';
    box.querySelector('p.cur')?.scrollIntoView({ block: 'nearest' });
  }
}
window.mwai.onScript((sc) => { renderScript(sc); document.body.dataset.scriptSeq = String(sc.seq ?? 0); });
// AI 助手沒有啟用：AI 相關的按鈕停用（灰掉、不能點），游標停上去說怎麼啟用（docs/14 E14）
const AI_OFF_TIP = 'AI 助手沒有啟用：按「首頁」（⌘⇧0）回開始畫面，按「設定 AI 助手」（約 3 分鐘）';
function renderAiSwitch(s) {
  for (const b of document.querySelectorAll('[data-rail="mode.chat"], [data-rail="avatar.toggle"], [data-mode="chat"], #btn-avatar')) {
    if (b.dataset.tip === undefined) b.dataset.tip = b.title || '';
    b.disabled = !s.aiEnabled;
    b.classList.toggle('ai-off', !s.aiEnabled);
    b.title = s.aiEnabled ? b.dataset.tip : AI_OFF_TIP;
  }
  $('ai-demo-note').hidden = !s.aiSimulated;
}

// ───────────── 快速搜尋（docs/14 E13）─────────────
let searchTimer = null;
let searchQ = '';
$('search-input').addEventListener('input', (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => send('search.run', e.target.value), 250); });
$('search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; send('search.run', ''); }
  if (e.key === 'Enter') { clearTimeout(searchTimer); const first = document.querySelector('#search-results button'); if (first && searchQ === e.target.value.replace(/\s+/g, ' ').trim()) first.click(); else send('search.run', e.target.value); }
});
window.mwai.onSearch((r) => {
  searchQ = r.q;
  const list = $('search-results');
  list.textContent = '';
  const meta = $('search-meta');
  meta.hidden = !r.q;
  meta.textContent = r.error ? r.error : r.total ? `「${r.q}」出現在 ${r.total} 頁${r.total > r.results.length ? `（列出前 ${r.results.length} 頁）` : ''}；按 Enter 翻到第一個` : `投影片上找不到「${r.q}」`;
  for (const h of r.results) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.dataset.page = String(h.index);
    b.title = `翻到第 ${h.index} 頁`;
    const img = document.createElement('img');
    img.alt = `第 ${h.index} 頁縮圖`;
    const cap = document.createElement('div');
    cap.className = 'cap';
    const pg = document.createElement('b');
    pg.textContent = `第 ${h.index} 頁${h.count > 1 ? `（${h.count} 處）` : ''}`;
    const snip = document.createElement('div');
    const mk = document.createElement('mark');
    mk.textContent = h.hit;
    snip.append(h.before, mk, h.after);
    cap.append(pg, snip);
    b.append(img, cap);
    b.onclick = () => send('deck.navigate', { to: h.index });
    li.append(b);
    list.append(li);
  }
});
window.mwai.onSearchThumb((t) => { if (t.q !== searchQ) return; const img = document.querySelector(`#search-results button[data-page="${t.index}"] img`); if (img) img.src = t.src; });

// 選取後選單選了「問 AI／請 AI 修改」：對話模式切到對應的角色
window.mwai.onChatRole((r) => { const x = document.querySelector(`input[name="chat-role"][value="${r}"]`); if (x) x.checked = true; });
// 選取的元素帶到輸入框上方：位置（第幾頁 › 結構）與元素裡的文字（清單逐項）；送出時筆記與問題都綁在這個元素上
function renderSelChips(sel) {
  for (const c of document.querySelectorAll('.sel-chip')) {
    c.hidden = !sel;
    c.textContent = '';
    if (!sel) continue;
    const where = document.createElement('div');
    where.className = 'where';
    where.textContent = `針對 第 ${sel.slide ?? '?'} 頁${sel.path ? ` › ${sel.path}` : ''}`;
    const body = document.createElement('div');
    body.className = 'lines';
    const lines = sel.lines?.length ? sel.lines : [sel.text];
    body.textContent = lines.slice(0, 4).map((l) => `「${l.length > 40 ? `${l.slice(0, 40)}…` : l}」`).join(' ') + (lines.length > 4 ? ` 等 ${lines.length} 行` : '');
    const x = document.createElement('button');
    x.className = 'clear';
    x.title = '取消選取：改成針對整頁';
    x.textContent = '✕';
    x.onclick = () => send('selection.clear');
    c.append(x, where, body);
  }
}
// 要聚焦的元素在沒打開的分頁裡（例：選取選單的「改樣式」→ 編輯分頁的「標成紅色」）：先切到那個分頁
window.mwai.onFocus((id) => {
  const n = $(id);
  if (!n) return;
  const pane = n.closest('.pane');
  if (pane && pane.hidden && pane.id !== 'pane-script') { ptab = pane.id.slice(5); localStorage.setItem('mwai.ptab', ptab); renderTabs(); }
  n.scrollIntoView({ block: 'center' });
  n.focus();
});

// ───────────── M6：對話模式 ─────────────
let chat = null;
let chatPinned = true;
const chatSubmit = () => {
  const text = $('chat-input').value.trim();
  if (!text) return;
  send('avatar.ask', { text, target_role: document.querySelector('input[name="chat-role"]:checked')?.value === 'editor' ? 'editor' : 'responder' });
  $('chat-input').value = '';
  chatPinned = true;
};
$('btn-chat-send').onclick = chatSubmit;
$('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); chatSubmit(); } });
$('btn-chat-stop').onclick = () => { if (chat?.running) send('ai.cancel', { turn: chat.running }); };
$('btn-chat-explain').onclick = () => send('assistant.explain');
$('chk-chat-subtitle').onchange = () => send('assistant.answer_on_slide');
$('chk-chat-speak').onchange = () => send('assistant.speak_answers');
$('btn-chat-new').onclick = () => send('assistant.new');
$('btn-chat-restart').onclick = () => send('assistant.restart');
$('sel-init-dir').onchange = (e) => send('assistant.init_dir', e.target.value);
$('btn-open-deck').onclick = () => send('open.deck_dir');
$('btn-open-ws').onclick = () => send('open.workspace');
$('btn-export').onclick = () => send('assistant.export');
$('chat-thread').addEventListener('scroll', (e) => { const t = e.target; chatPinned = t.scrollTop + t.clientHeight >= t.scrollHeight - 8; });
const CHAT_STATUS = { idle: '待命', starting: '啟動中…', ready: '已連線', exited: '已停止' };
function renderChat(c) {
  chat = c;
  const a = c.assistant;
  $('chat-who').textContent = a ? a.display : 'AI';
  $('chat-status').textContent = a ? `${c.status === 'idle' ? CHAT_STATUS[a.status] ?? a.status : c.status === 'thinking' ? '思考中…' : '回答中…'}${a.error ? `｜${a.error}` : ''}` : '這次沒有啟動助手（啟動時加 --bot presenter）';
  $('btn-chat-stop').disabled = !c.running;
  $('chk-chat-subtitle').checked = Boolean(c.answerOnSlide);
  $('chk-chat-speak').checked = Boolean(c.speakAnswers);
  $('btn-chat-explain').textContent = c.explainBusy ? '■ 中止' : '▶ 講解這頁';
  $('btn-chat-explain').classList.toggle('stop', Boolean(c.explainBusy));
  const railExplain = document.querySelector('[data-rail="assistant.explain"]');
  if (railExplain) { railExplain.textContent = c.explainBusy ? '中止' : '講解'; railExplain.classList.toggle('stop', Boolean(c.explainBusy)); }
  $('chk-chat-speak').parentElement.hidden = !c.canSpeak;
  const sk = $('chat-skills');
  sk.textContent = '';
  for (const x of a?.skills ?? []) if (x.id !== 'explain-page') { const b = document.createElement('button'); b.dataset.skill = x.id; b.textContent = x.title; b.onclick = () => send('assistant.skill', { id: x.id }); sk.append(b); }
  // AI 想翻頁（要主持人同意）與修改提案（預覽、套用、拒絕）：與助手窗同一份狀態、同一組動作
  const btn = (act, text, fn, primary) => { const b = document.createElement('button'); b.dataset.act = act; b.textContent = text; if (primary) b.className = 'primary'; b.onclick = fn; return b; };
  const cs = $('chat-consents');
  cs.textContent = '';
  for (const x of c.consents ?? []) {
    const n = document.createElement('li'); n.dataset.consent = x.id;
    n.append(`AI 想翻到第 ${x.to} 頁：${x.reason}　`, btn('decline', '不用', () => send('nav.resolve', { id: x.id, approve: false })), btn('approve', '同意翻頁', () => send('nav.resolve', { id: x.id, approve: true }), true));
    cs.append(n);
  }
  const ps = $('chat-proposals');
  ps.textContent = '';
  for (const p of c.proposals ?? []) {
    const n = document.createElement('li'); n.dataset.proposal = p.id;
    n.append(`修改提案：${p.summary}　`, btn('reject', '拒絕', () => send('rev.reject', { rev: p.id, reason: '主持人在對話模式拒絕' })), btn('preview', '預覽', () => send('proposal.preview', { rev: p.id })), btn('accept', '套用', () => send('rev.apply', { rev: p.id }), true));
    ps.append(n);
  }
  const th = $('chat-thread');
  th.textContent = '';
  const li = (cls, kids) => { const n = document.createElement('li'); n.className = cls; for (const k of kids) n.append(k); return n; };
  const tag = (t) => { const s = document.createElement('span'); s.className = 'tag'; s.textContent = t; return s; };
  for (const h of c.history ?? []) { th.append(li('me past', [h.question])); th.append(li('ai past', [tag(`上次｜第 ${h.page ?? '?'} 頁`), h.answer ? window.mdView.render(h.answer) : `（${h.stop}）`])); }
  for (const t of c.turns) {
    if (t.prompt) { const q = li('me', [t.prompt]); q.dataset.turnQ = t.id; th.append(q); }
    const body = t.text || (t.status === 'completed' ? (t.stop === 'cancelled' ? '（已停止）' : '（沒有文字回覆）') : '…');
    const refs = t.refs.map((r) => { const b = document.createElement('button'); b.textContent = `第 ${r.slide} 頁`; b.title = r.quote || ''; b.onclick = () => send('deck.navigate', { to: r.slide }); return b; });
    const n = li('ai', [tag(t.role === 'editor' ? '修改者' : '回答者'), t.text ? window.mdView.render(t.text) : body, ...refs]);
    n.dataset.turn = t.id;
    th.append(n);
  }
  if (!c.turns.length && !(c.history ?? []).length) th.append(li('ai', ['問我這份簡報的任何事：內容、依據在哪一頁、聽眾可能會問什麼、這個 app 怎麼操作。']));
  if (chatPinned) th.scrollTop = th.scrollHeight;
  if (a) {
    $('sel-init-dir').value = a.initMode;
    const dl = $('chat-info');
    dl.textContent = '';
    const row = (k, v) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); };
    row('啟動指令（揭露）', a.command || '—');
    row('起始目錄', a.cwd);
    row('工作目錄', a.workspace);
    row('開場知識', `${a.knowledgeChars} 字（工作目錄的 knowledge/KNOWLEDGE.md）`);
    row('系統提示', `${a.systemPromptChars} 字（工作規則與要記住的事；knowledge/SYSTEM-PROMPT.md，壓縮也不會掉）`);
    // 要記住的事（docs/19）：AI 用 memory_note 記下的，存在工作目錄的 MEMORY.md；主持人可以刪
    const mem = a.memory ?? [];
    const dt = document.createElement('dt'); dt.textContent = `要記住的事（${mem.length}/${a.memoryLimit}）`;
    const dd = document.createElement('dd'); dd.id = 'memory-list';
    if (!mem.length) dd.textContent = '還沒有。講者交代「之後都要這樣」時，AI 會記在這裡（工作目錄的 MEMORY.md）';
    for (const m of mem) {
      const item = document.createElement('div'); item.className = 'memory-item'; item.dataset.memory = m.id;
      const txt = document.createElement('span'); txt.textContent = m.body; txt.title = `${m.source}｜${m.at}`;
      const del = document.createElement('button'); del.id = `btn-memory-del-${mem.indexOf(m)}`; del.textContent = '刪除'; del.title = '刪掉這一條：下一次開新的對話時，助手就不再看到它'; del.onclick = () => send('memory.remove', { id: m.id });
      item.append(txt, ' ', del);
      dd.append(item);
    }
    dl.append(dt, dd);
    row('session', Object.entries(a.sessions).map(([r, x]) => `${r}：${x.id}${x.loaded ? '（接回上次）' : ''}`).join('；') || (a.fresh ? '下一次提問開新的' : '下一次提問接回上次'));
    row('問答歷史', `${a.historyCount} 則`);
    row('AI 費用累計', `${a.costTotal} USD（agent 有回報的回合）`);
    if (a.exportDir) row('上次匯出', a.exportDir);
  }
  document.body.dataset.chatSeq = String(c.seq ?? 0);
}
window.mwai.onChat(renderChat);

$('btn-drift-ai').onclick = () => send('drift.ask_ai');
$('btn-drift-reload').onclick = () => send('reload.preview');
