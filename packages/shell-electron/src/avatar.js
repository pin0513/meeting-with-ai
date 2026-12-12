// 浮動 AI 頭像視窗。狀態全部由 main 推過來（ui:avatar），這裡只畫與送出動作；使用者與 AI 的內容一律用 textContent。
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
const STATUS = { idle: '待命', thinking: '思考中…', answering: '回答中…' };
let st = null;
let pinnedBottom = true;

$('bubble').onclick = () => send('avatar.toggle');
$('btn-drift-ai').onclick = () => send('drift.ask_ai');
$('btn-to-deck').onclick = () => send('window.swap', 'deck');
$('btn-collapse').onclick = () => send('avatar.toggle');
$('btn-bigger').onclick = () => send('avatar.scale', 0.1);
$('btn-smaller').onclick = () => send('avatar.scale', -0.1);
$('btn-explain').onclick = () => send('assistant.explain');
$('btn-qa').onclick = () => { send('assistant.qa'); $('input').focus(); };
$('btn-chat').onclick = () => send('mode.set', 'chat');
$('chk-subtitle').onchange = () => send('assistant.answer_on_slide');
$('chk-speak').onchange = () => send('assistant.speak_answers');
$('chk-qa-autosave').onchange = () => send('assistant.qa_autosave');
$('btn-stop').onclick = () => { if (st?.running) send('ai.cancel', { turn: st.running }); };
const role = () => document.querySelector('input[name="role"]:checked').value;
// docs/21：輸入框三種：提問、筆記（打重點，AI 整理成這頁的筆記）、請 AI 修改
const ROLE_UI = {
  responder: { ph: '問 AI，或接著追問。⌘＋Enter 送出', btn: '送出' },
  note: { ph: '打重點就好，AI 會整理成這一頁的筆記並加出處。⌘＋Enter 送出', btn: '整理成筆記' },
  editor: { ph: '說要怎麼改這一頁，AI 會提出修改等你套用。⌘＋Enter 送出', btn: '送出' },
};
const syncRole = () => { const u = ROLE_UI[role()] ?? ROLE_UI.responder; $('input').placeholder = u.ph; $('btn-send').textContent = u.btn; };
document.querySelectorAll('input[name="role"]').forEach((r) => r.addEventListener('change', syncRole));
const submit = () => {
  const text = $('input').value.trim();
  if (!text) return;
  if (role() === 'note') send('assistant.note', { text });
  else send('avatar.ask', { text, target_role: role() });
  $('input').value = '';
  pinnedBottom = true;
};
$('btn-send').onclick = submit;
// docs/21：⚙ 收字級、字幕、念出來、回到簡報；常用問題按了就收起選單
$('btn-gear').onclick = () => { const g = $('gear'); g.hidden = !g.hidden; $('btn-gear').setAttribute('aria-expanded', String(!g.hidden)); };
$('skills').addEventListener('click', (e) => { if (e.target.closest('button')) $('faq').open = false; });
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } });
$('thread').addEventListener('scroll', (e) => { const t = e.target; pinnedBottom = t.scrollTop + t.clientHeight >= t.scrollHeight - 8; });

// AI 回答中的進度（docs/21）：秒數每 2 秒更新、三個點輪流亮，有工具呼叫就顯示最近一步，超過 60 秒提示可以停止
const DOTS = ['·', '··', '···'];
function progressText(s, now = Date.now()) {
  if (s.status === 'idle') return s.lastSeconds !== null && s.lastSeconds !== undefined ? `待命 · 這次 ${s.lastSeconds} 秒` : STATUS.idle;
  const started = s.progress?.started;
  // 從這一輪開始算，每滿 2 秒跳一格（秒數與點數一起變）
  const tick = started ? Math.max(0, Math.floor((now - started) / 2000)) : 0;
  const sec = tick * 2;
  const head = `${s.status === 'answering' ? '回答中' : '思考中'}${DOTS[tick % 3]} ${sec} 秒`;
  if (sec >= 60) return `${head} · 比平常久，可以按停止`;
  return s.progress?.step ? `${head} · ${s.progress.step}` : head;
}
function renderStatus() {
  if (!st) return;
  const a = st.assistant;
  const text = a && a.status === 'exited' ? '已停止（按對話模式的「重新啟動」）' : a && a.status === 'starting' && st.status === 'idle' ? '啟動中…' : progressText(st);
  $('status').textContent = text;
  const busy = st.status !== 'idle' && st.progress?.started;
  $('bubble-time').hidden = !busy;
  if (busy) $('bubble-time').textContent = `${Math.floor(Math.max(0, Date.now() - st.progress.started) / 2000) * 2} 秒`;
}
// 下一次重畫排在這一輪「下一個滿 2 秒」的時間點（固定間隔的計時器會跟這一輪錯開，畫面最多晚一個間隔才變）
let statusTimer = null;
function scheduleStatus() {
  clearTimeout(statusTimer);
  const started = st && st.status !== 'idle' ? st.progress?.started : null;
  const ms = started ? 2000 - (Math.max(0, Date.now() - started) % 2000) + 15 : 1000;
  statusTimer = setTimeout(() => { renderStatus(); scheduleStatus(); }, ms);
}
scheduleStatus();

function render(s) {
  st = s;
  document.documentElement.style.setProperty('--scale', String(s.scale));
  document.body.className = s.status;
  $('bubble').hidden = s.expanded;
  $('card').hidden = !s.expanded;
  const dr = s.drift;
  $('drift-banner').hidden = !dr?.sot;
  if (dr?.sot) $('drift-text').textContent = dr.state === 'both' ? `雙向偏離：來源檔已更新，工作副本也有 ${dr.work} 筆修改。` : '來源檔已更新，工作副本還是舊版。';
  if (pendingFocus) setTimeout(tryFocus, 0);
  const waiting = s.consents.length + s.proposals.length;
  $('bubble-badge').hidden = !waiting;
  $('bubble-badge').textContent = String(waiting);
  const a = s.assistant;
  $('who').textContent = a ? a.display : 'AI 助理';
  renderStatus();
  scheduleStatus();
  $('chk-subtitle').checked = Boolean(s.answerOnSlide);
  $('chk-subtitle').parentElement.hidden = !a;
  $('chk-speak').checked = Boolean(s.speakAnswers);
  $('chk-qa-autosave').checked = s.qaAutoSave !== false;
  $('chk-qa-autosave').parentElement.hidden = !a;
  $('btn-explain').textContent = s.explainBusy ? '■ 中止' : '▶ 講解這頁';
  $('btn-explain').classList.toggle('stop', Boolean(s.explainBusy));
  $('chk-speak').parentElement.hidden = !a || !s.canSpeak;
  const sk = $('skills');
  sk.textContent = '';
  for (const x of a?.skills ?? []) if (x.id !== 'explain-page') sk.append(el('button', { 'data-skill': x.id, text: x.title, onclick: () => send('assistant.skill', { id: x.id }) }));
  $('context').textContent = `第 ${s.page.current} / ${s.page.count} 頁${s.page.title ? `　${s.page.title}` : ''}${s.selection ? `｜選取「${s.selection}」` : ''}${s.assistant?.simulated ? '｜示範用的 AI 助手：不連網、不會有花費' : ''}`;
  $('btn-stop').disabled = !s.running;
  $('message').textContent = s.message || '';

  // AI 想翻頁：主持人按同意才翻
  const cs = $('consents');
  cs.textContent = '';
  for (const c of s.consents) {
    cs.append(el('li', { 'data-consent': c.id }, [
      el('div', { class: 'q', text: `AI 想翻到第 ${c.to} 頁${c.title ? `「${c.title}」` : ''}` }),
      el('div', { text: c.reason }),
      el('div', { class: 'acts' }, [
        el('button', { 'data-act': 'decline', text: '不用', onclick: () => send('nav.resolve', { id: c.id, approve: false }) }),
        el('button', { class: 'primary', 'data-act': 'approve', text: '同意翻頁', onclick: () => send('nav.resolve', { id: c.id, approve: true }) }),
      ]),
    ]));
  }
  // AI 的修改提案：預覽之後才套用；套用後投影片自動重新載入（熱重載）
  const ps = $('proposals');
  ps.textContent = '';
  for (const p of s.proposals) {
    ps.append(el('li', { 'data-proposal': p.id }, [
      el('div', { class: 'q', text: `修改提案：${p.summary}` }),
      el('div', { class: 'ops', text: p.ops.join('\n') }),
      el('div', { class: 'acts' }, [
        el('button', { 'data-act': 'reject', text: '拒絕', onclick: () => send('rev.reject', { rev: p.id, reason: '主持人在 AI 視窗拒絕' }) }),
        el('button', { 'data-act': 'preview', text: '預覽', onclick: () => send('proposal.preview', { rev: p.id }) }),
        el('button', { class: 'primary', 'data-act': 'accept', text: '套用', onclick: () => send('rev.apply', { rev: p.id }) }),
      ]),
    ]));
  }
  // 對話：問題（右）與回答（左）；追問接在同一串
  const th = $('thread');
  th.textContent = '';
  // 之前幾場的問答（同一份簡報，存在工作目錄）：淡色顯示在前面
  for (const h of s.history ?? []) {
    th.append(el('li', { class: 'me past', text: h.question }));
    th.append(el('li', { class: 'ai past' }, [el('span', { class: 'tag', text: `上次｜第 ${h.page ?? '?'} 頁` }), h.answer ? window.mdView.render(h.answer) : `（${h.stop}）`]));
  }
  if (!s.turns.length && !(s.history ?? []).length) th.append(el('li', { class: 'ai', text: '我在這裡。可以問我這一頁的內容、請我找資料、或請我修改投影片。標記元素後再問，我會針對那個元素回答。' }));
  for (const t of s.turns) {
    if (t.prompt) th.append(el('li', { class: t.note_mode ? 'me note' : 'me', 'data-turn-q': t.id }, [t.note_mode ? el('span', { class: 'tag', text: '筆記重點' }) : '', t.prompt]));
    const refs = t.refs.length ? [el('div', { class: 'refs' }, t.refs.map((r) => el('button', { title: r.quote || '', text: `第 ${r.slide} 頁`, onclick: () => send('deck.navigate', { to: r.slide }) })))] : [];
    const body = t.text || (t.status === 'completed' ? (t.stop === 'cancelled' ? '（已停止）' : '（沒有文字回覆）') : '…');
    const tag = t.note_mode ? '筆記' : t.role === 'editor' ? '修改者' : t.role === 'scribe' ? '記錄者' : '回答者';
    th.append(el('li', { class: 'ai', 'data-turn': t.id }, [el('span', { class: 'tag', text: tag }), t.text ? (t.note_mode ? el('div', { class: 'note-body', text: t.text }) : window.mdView.render(t.text)) : body, ...refs, ...saveRow(t)]));
  }
  if (pinnedBottom) th.scrollTop = th.scrollHeight;
}
// docs/21：回答旁的筆記狀態：已存到第 N 頁筆記 · 移除／存到這頁筆記；筆記模式標 AI 整理或沒整理
function saveRow(t) {
  const v = t.save;
  if (!v) return [];
  if (v.kind === 'note') {
    if (!v.note) return [];
    const how = v.tidy ? `AI 整理${v.dropped ? `，拿掉 ${v.dropped} 個對不到的出處` : ''}` : v.verbatim ? '重點太少，照你打的存' : '沒整理，照原文存';
    return [el('div', { class: 'saved', 'data-save': 'note' }, [el('span', { text: `已存到第 ${v.page} 頁筆記（${how}）` })])];
  }
  if (v.note) return [el('div', { class: 'saved', 'data-save': 'qa' }, [el('span', { text: `已存到第 ${v.page} 頁筆記` }), ' · ', el('button', { class: 'link', 'data-act': 'unsave', text: '移除', onclick: () => send('qa.unsave', { turn: t.id }) })])];
  return [el('div', { class: 'saved', 'data-save': 'none' }, [el('button', { class: 'link', 'data-act': 'save', text: v.page ? `存到第 ${v.page} 頁筆記` : '存到這頁筆記', onclick: () => send('qa.save', { turn: t.id }) })])];
}
window.mwai.onAvatar((s) => { render(s); document.body.dataset.avatarSeq = String(s.seq ?? 0); });
// 焦點：叫出助手時焦點指令可能比「展開」的狀態先到（卡片還藏著，隱藏的輸入框拿不到焦點），先記著，畫完再給
let pendingFocus = null;
const tryFocus = () => { const n = pendingFocus && $(pendingFocus); if (n && n.offsetParent !== null) { n.focus(); pendingFocus = null; } };
window.mwai.onFocus((id) => { pendingFocus = id; tryFocus(); });
