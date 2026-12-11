// 開始畫面：開啟簡報檔、最近的專案、建立示範專案（docs/14）。所有動作都送給 main，畫面只照狀態畫。
const $ = (id) => document.getElementById(id);
const send = (a, d) => window.mwai.send(a, d);
for (let n = 1; n <= 10; n++) { const o = document.createElement('option'); o.value = String(n); o.textContent = `${n} 頁`; $('demo-pages').append(o); }
$('btn-open').onclick = () => send('open.file');
$('btn-quick').onclick = () => send('demo.quick');
$('btn-dir').onclick = () => send('demo.dir');
$('btn-auth').onclick = () => send('auth.check');
$('btn-setup').onclick = () => send('setup.open');
$('btn-setup-term').onclick = () => send('setup.terminal');
$('btn-setup-verify').onclick = () => send('setup.verify');
$('btn-setup-close').onclick = () => send('setup.close');
$('ai-bot').onchange = (e) => send('bot.select', e.target.value);
$('btn-gen').onclick = () => send('demo.generate', { topic: $('demo-topic').value.trim(), pages: Number($('demo-pages').value) });
let inited = false;
const openCopies = new Set(); // 展開了「選工作副本」的專案（清單位置）
window.mwai.onState((s) => { window.__lastStart = s; render(s); });
function render(s) {
  if (!inited) { $('demo-topic').value = s.topic; $('demo-pages').value = String(s.pages); inited = true; }
  $('demo-dir').value = s.dir;
  const sel = $('ai-bot');
  if (sel.options.length !== s.bots.length) {
    sel.textContent = '';
    for (const b of s.bots) { const o = document.createElement('option'); o.value = b.id; o.disabled = !b.supported; o.textContent = b.label; sel.append(o); }
  }
  sel.value = s.botId;
  sel.disabled = s.busy;
  const list = $('projects');
  list.textContent = '';
  if (!s.projects.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = '還沒有專案。開一份簡報，或先按上面的「直接看示範」。'; list.append(li); }
  const q = $('project-filter').value.trim().toLowerCase();
  s.projects.forEach((p, i) => {
    if (q && !`${p.title} ${p.deckPath}`.toLowerCase().includes(q)) return;
    const li = document.createElement('li');
    if (!p.exists) li.className = 'missing';
    const b = document.createElement('button');
    b.dataset.project = String(i);
    b.disabled = !p.exists;
    b.append(p.title);
    if (p.copies > 1) {
      const c = document.createElement('span'); c.className = 'copies'; c.textContent = `${p.copies} 份工作副本 ${openCopies.has(i) ? '▴' : '▾'}`;
      c.title = '同一份來源檔有多份工作副本，各有自己的筆記與修改。按名稱接回最近一份；按這裡選要接回哪一份';
      c.onclick = (e) => { e.stopPropagation(); if (openCopies.has(i)) openCopies.delete(i); else openCopies.add(i); render(window.__lastStart); };
      b.append(' ', c);
    }
    if (p.sot_state === 'backup') { const w = document.createElement('span'); w.className = 'drift sot'; w.textContent = '用備份'; w.title = '原檔找不到：開啟時先在原處附近找搬家的原檔，找不到就用工作目錄裡的備份'; b.append(' ', w); }
    if (p.drift) { const w = document.createElement('span'); w.className = `drift ${p.drift}`; w.textContent = p.drift === 'both' ? '雙向偏離' : '來源檔已更新'; w.title = p.drift === 'both' ? '來源檔在上次之後變了，工作副本也有修改：開啟後先對版' : '來源檔在上次之後變了：開啟後先對版'; b.append(' ', w); }
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = `${p.exists ? '' : '（簡報檔不見了）'}${p.deckPath}｜${p.updated ? p.updated.slice(0, 16).replace('T', ' ') : ''}｜${p.meetings} 場`;
    b.append(sub);
    b.onclick = () => send('open.project', { index: i });
    li.append(b);
    if (openCopies.has(i) && p.workCopies) {
      const ul = document.createElement('ul'); ul.className = 'copy-list'; ul.dataset.copies = String(i);
      p.workCopies.forEach((w, k) => {
        const cb = document.createElement('button'); cb.dataset.copy = w.id; cb.disabled = !p.exists;
        cb.textContent = `${w.created ? `建立 ${w.created}｜` : ''}最後使用 ${w.label}${k === 0 ? '（最近）' : ''}｜${w.agentDisplay}｜筆記 ${w.notes} 則｜修改 ${w.edits} 次`;
        cb.onclick = () => send('open.copy', { index: i, copy: w.id });
        const row = document.createElement('li'); row.append(cb); ul.append(row);
      });
      li.append(ul);
    }
    list.append(li);
  });
  const a = s.auth;
  $('auth').className = `ai ${a.state === 'ok' ? 'ok' : a.state === 'checking' || a.state === 'off' ? '' : 'bad'}`;
  $('auth-msg').textContent = a.message;
  // 設定精靈（docs/17）
  const su = s.setup;
  $('setup').hidden = !su.open;
  $('btn-setup').textContent = a.state === 'ok' ? 'AI 助手設定' : '設定 AI 助手';
  const mark = (c) => (!c ? '…' : c.ok === null ? `… ${c.message}` : `${c.ok ? '✓' : '✗'} ${c.message}`);
  $('chk-runtime').textContent = mark(su.checks?.runtime);
  $('chk-net').textContent = mark(su.checks?.network);
  $('setup-cmd').textContent = su.cmd ?? '（找不到 Claude Code：先安裝，再按「重新檢查」）';
  $('btn-setup-term').disabled = !su.cmd;
  $('btn-setup-term').textContent = su.terminal?.ok ? '已開終端機（再開一次）' : '開終端機登入';
  $('btn-setup-verify').disabled = su.verifying;
  $('btn-setup-verify').textContent = su.verifying ? '試問中…' : '登入好了，試問';
  const r = su.result;
  $('setup-result').textContent = su.verifying ? '用你的 Claude Code 問一句…' : r ? `${r.ok ? '✓' : '✗'} ${r.message}` : '用你的 Claude Code 問一句，通過才啟用（花費約 0.01 USD 以內）';
  $('setup-result').className = r ? (r.ok ? 'ok' : 'bad') : 'muted';
  $('btn-gen').disabled = a.state !== 'ok' || s.busy;
  $('btn-gen').textContent = s.busy && s.busy !== 'quick' ? '產生中…' : '產生並開啟';
  $('btn-quick').disabled = Boolean(s.busy);
  $('btn-quick').textContent = s.busy === 'quick' ? '準備中…' : '▶ 直接看示範';
  $('btn-open').disabled = Boolean(s.busy);
  $('progress').hidden = !s.progress;
  $('progress').textContent = s.progress || '';
  $('progress').scrollTop = $('progress').scrollHeight;
  $('error').hidden = !s.error;
  $('error').textContent = s.error || '';
  document.body.dataset.seq = String(s.seq);
}
send('ready');

// 快速選專案：打字過濾，Enter 開第一份（E17）
$('project-filter').oninput = () => { if (window.__lastStart) render(window.__lastStart); };
$('project-filter').onkeydown = (e) => { if (e.key === 'Enter') { const b = document.querySelector('#projects li button:not(:disabled)'); if (b) b.click(); } };
