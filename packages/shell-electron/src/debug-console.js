// Debug 主控台：顯示 main 行程送來的紀錄（debug-log.mjs 的格式），篩選、搜尋、展開細節、複製。
const api = window.debugConsole;
const list = document.getElementById('list');
const sourceSel = document.getElementById('source');
const q = document.getElementById('q');
const MAX_ROWS = 5000;
const all = [];
const sources = new Set();
let paused = false;
const levels = () => new Set([...document.querySelectorAll('[data-level]')].filter((x) => x.checked).map((x) => x.dataset.level));

function time(t) {
  const d = new Date(t);
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}
function visible(e, lv = levels(), src = sourceSel.value, text = q.value.trim().toLowerCase()) {
  if (!lv.has(e.level)) return false;
  if (src && e.source !== src) return false;
  if (text && !`${e.message} ${e.detail ? JSON.stringify(e.detail) : ''}`.toLowerCase().includes(text)) return false;
  return true;
}
function row(e) {
  const div = document.createElement('div');
  div.className = `entry ${e.level}`;
  div.dataset.seq = e.seq;
  const head = document.createElement('div');
  head.innerHTML = '<span class="t"></span> <span class="lv"></span> <span class="s"></span> <span class="m"></span> <span class="more"></span>';
  head.querySelector('.t').textContent = time(e.t);
  head.querySelector('.lv').textContent = e.level;
  head.querySelector('.s').textContent = `[${e.source}]`;
  head.querySelector('.m').textContent = e.message;
  if (e.detail !== undefined) head.querySelector('.more').textContent = '▸ 細節';
  div.append(head);
  div.addEventListener('click', () => {
    const pre = div.querySelector('pre');
    if (pre) { pre.remove(); return; }
    if (e.detail === undefined) return;
    const p = document.createElement('pre');
    p.textContent = JSON.stringify(e.detail, null, 2);
    div.append(p);
  });
  return div;
}
function counts() {
  const err = all.filter((e) => e.level === 'error').length;
  const warn = all.filter((e) => e.level === 'warn').length;
  document.getElementById('counts').innerHTML = `共 ${all.length} 筆　<span class="e">錯誤 ${err}</span>　<span class="w">警告 ${warn}</span>`;
}
function addSource(s) {
  if (sources.has(s)) return;
  sources.add(s);
  const o = document.createElement('option');
  o.value = s; o.textContent = s;
  sourceSel.append(o);
}
function append(e) {
  all.push(e);
  if (all.length > MAX_ROWS) all.shift();
  addSource(e.source);
  if (visible(e)) {
    list.append(row(e));
    while (list.childElementCount > MAX_ROWS) list.firstElementChild.remove();
    if (!paused) list.scrollTop = list.scrollHeight;
  }
}
function rerender() {
  const lv = levels(); const src = sourceSel.value; const text = q.value.trim().toLowerCase();
  list.replaceChildren(...all.filter((e) => visible(e, lv, src, text)).map(row));
  if (!paused) list.scrollTop = list.scrollHeight;
  counts();
}

document.querySelectorAll('[data-level]').forEach((x) => x.addEventListener('change', rerender));
sourceSel.addEventListener('change', rerender);
q.addEventListener('input', rerender);
document.getElementById('pause').addEventListener('click', (ev) => { paused = !paused; ev.target.classList.toggle('on', paused); ev.target.textContent = paused ? '繼續捲動' : '暫停捲動'; });
document.getElementById('clear').addEventListener('click', () => { all.length = 0; list.replaceChildren(); counts(); });
document.getElementById('copy').addEventListener('click', async () => {
  const text = all.filter((e) => visible(e)).map((e) => JSON.stringify(e)).join('\n');
  try { await navigator.clipboard.writeText(text); } catch (err) { console.warn(`[debug-console] 複製失敗：${err.message}`); }
});
document.querySelectorAll('[data-devtools]').forEach((b) => b.addEventListener('click', () => api.devtools(b.dataset.devtools)));
document.getElementById('reveal').addEventListener('click', () => api.reveal());

// 先訂閱再拿現有紀錄：兩者之間進來的紀錄先暫存，用 seq 去掉重複
let lastSeq = 0;
let early = [];
api.onEntry((e) => {
  if (early) { early.push(e); return; }
  if (e.seq <= lastSeq) return;
  lastSeq = e.seq; append(e); counts();
});
const init = await api.init();
document.getElementById('file').textContent = init.file ? `log 檔：${init.file}` : '（沒有寫 log 檔）';
document.getElementById('file').title = init.file ?? '';
for (const e of [...init.entries, ...early]) if (e.seq > lastSeq) { lastSeq = e.seq; append(e); }
early = null;
counts();
// 冒煙測試用這一行確認主控台真的畫出紀錄（它也會經 console-message 進到紀錄）
console.info(`[debug-console] 已顯示 ${list.childElementCount} 筆`);
