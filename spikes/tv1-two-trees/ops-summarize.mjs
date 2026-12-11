// 彙整 out/ops-results.ndjson，不輸出檔案路徑。
//   node ops-summarize.mjs [out/ops-results.ndjson]

import fs from 'node:fs';

const file = process.argv[2] || 'out/ops-results.ndjson';
const recs = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const ok = recs.filter((r) => r.ok);
const bump = (o, k, by = 1) => { o[k] = (o[k] || 0) + by; };
const top = (o, n = 8) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}×${v}`).join('；') || '無';

console.log(`語料：${recs.length} 份，成功 ${ok.length} 份，失敗 ${recs.length - ok.length} 份；含 CRLF 換行的 ${ok.filter((r) => r.crlf).length} 份`);
const errs = {};
for (const r of recs) if (!r.ok) bump(errs, r.error || 'unknown');
if (Object.keys(errs).length) console.log(`  失敗原因：${top(errs)}`);
console.log('');

const KINDS = [
  ['text-single', '改文字：元素只有一段文字'],
  ['text-mixed', '改文字：文字後面還有子元素'],
  ['text-shadow', '改文字：shadow DOM 內'],
  ['attr-add', '改屬性：新增'],
  ['attr-change', '改屬性：改值'],
  ['attr-remove', '改屬性：移除'],
  ['class-add', '改 class：加一個'],
  ['class-remove', '改 class：拿掉一個'],
  ['class-runtime', '改 class：元素帶有執行期 class'],
  ['style-runtime', '改樣式：元素帶有執行期樣式'],
  ['insert-sibling', '新增元素：同類的下一個'],
  ['insert-inline', '新增元素：文字後面加一段'],
  ['remove', '移除元素'],
  ['move', '搬移元素'],
];
const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad('操作', 36)}${pad('目標', 7)}${pad('樹相符', 8)}${pad('值逐字', 8)}${pad('即時', 7)}${pad('重載', 7)}${pad('兩邊相同', 9)}位元組`);
const reasons = {};
const notes = {};
const diffs = {};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const totals = { n: 0, st: 0, live: 0, reload: 0 };
for (const [kind, label] of KINDS) {
  const items = ok.map((r) => r.ops[kind]).filter(Boolean);
  const st = items.filter((x) => x.static);
  const exact = items.filter((x) => x.exact !== undefined);
  const run = items.filter((x) => x.live !== undefined);
  const re = items.filter((x) => x.reload !== undefined);
  for (const x of items) {
    if (!x.static) bump(reasons, `${kind}：${x.staticReason}`);
    if (x.applyNote && x.applyNote !== 'ok') bump(notes, `${kind}：${x.applyNote}`);
    if (x.reload !== undefined && !x.same) bump(diffs, kind);
  }
  totals.n += items.length; totals.st += st.length; totals.live += run.filter((x) => x.live).length; totals.reload += re.filter((x) => x.reload).length;
  console.log(`${pad(label, 36 - (label.length - [...label].filter((c) => c.charCodeAt(0) < 128).length))}${pad(items.length, 7)}${pad(`${st.length}/${items.length}`, 8)}${pad(exact.length ? `${exact.filter((x) => x.exact).length}/${exact.length}` : '—', 8)}${pad(`${run.filter((x) => x.live).length}/${run.length}`, 7)}${pad(`${re.filter((x) => x.reload).length}/${re.length}`, 7)}${pad(`${re.filter((x) => x.same).length}/${re.length}`, 9)}${median(items.map((x) => x.bytes || 0))}`);
}
console.log(`合計：${totals.n} 個目標；重新解析後的樹與預期相符 ${totals.st}；即時套用成功 ${totals.live}；重新載入後成立 ${totals.reload}`);
console.log('');
console.log('欄位：樹相符 = 修補後重新解析，整棵樹等於「原樹套用該操作」；值逐字 = 解碼後的文字或屬性值逐字相同；');
console.log('      即時 = 在頁面上套用後檢查成立；重載 = 修補後的檔案重新載入後檢查成立；兩邊相同 = 兩者的局部快照完全相同');
console.log('');
console.log(`樹不相符的原因：${top(reasons, 12)}`);
console.log(`即時套用的備註：${top(notes, 12)}`);
console.log(`兩邊快照不同的操作：${top(diffs, 14)}`);
const withCombined = ok.filter((r) => r.combinedStatic !== undefined);
console.log('');
console.log(`同一份投影片的全部操作一起修補：${withCombined.filter((r) => r.combinedStatic).length}/${withCombined.length} 份的樹與預期相符`);
const cr = {};
for (const r of withCombined) if (!r.combinedStatic) bump(cr, r.combinedReason);
if (Object.keys(cr).length) console.log(`  不相符的原因：${top(cr, 8)}`);
const reloaded = withCombined.filter((r) => r.sidCountSame !== undefined);
console.log(`重新載入後，其餘元素的數量與即時套用後相同：${reloaded.filter((r) => r.sidCountSame).length}/${reloaded.length}；出現編號重複或遺失的：${reloaded.filter((r) => r.badSids[0] || r.badSids[1]).length} 份`);
console.log(`沒有編號的元素數量（script 產生的加上新增的）兩邊相同：${reloaded.filter((r) => r.noSid[0] === r.noSid[1]).length}/${reloaded.length}`);
console.log(`每份投影片測到的操作數（中位數）：${median(ok.map((r) => Object.keys(r.ops).length))}`);

const textOps = ok.flatMap((r) => ['text-single', 'text-mixed', 'text-shadow'].map((k) => r.ops[k]).filter((x) => x && x.reload !== undefined && x.observed !== undefined));
if (textOps.length) {
  const failed = textOps.filter((x) => !x.reload);
  const passed = textOps.filter((x) => x.reload);
  console.log('');
  console.log('== 監看 script 的寫入，能不能事先認出「改了會被蓋回去」的文字 ==');
  console.log(`重新載入後不成立的文字目標：${failed.length} 個，其中事先被監看標記的 ${failed.filter((x) => x.observed).length} 個`);
  console.log(`重新載入後成立的文字目標：${passed.length} 個，其中被監看誤標的 ${passed.filter((x) => x.observed).length} 個`);
  const obs = ok.filter((r) => r.observe);
  const sum = (f) => obs.reduce((a, r) => a + f(r.observe), 0);
  console.log(`全部元素：監看標記為文字被 script 寫過的 ${sum((o) => o.text)} 個；比對兩棵樹發現文字不同的 ${sum((o) => o.diffText)} 個；`);
  console.log(`  只有監看抓到（值與來源相同，比對看不出來）${sum((o) => o.observedOnly)} 個；只有比對抓到（監看漏掉）${sum((o) => o.diffOnly)} 個`);
}
