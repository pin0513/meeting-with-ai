// 把 out/results.ndjson 彙整成不含檔案路徑的統計。
//   node summarize.mjs [out/results.ndjson]

import fs from 'node:fs';

const file = process.argv[2] || 'out/results.ndjson';
const recs = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const ok = recs.filter((r) => r.ok);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
const bump = (o, k, by = 1) => { o[k] = (o[k] || 0) + by; };
const top = (o, n = 12) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}×${v}`).join('、') || '無';
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

console.log(`語料：${recs.length} 份，成功 ${ok.length} 份，失敗 ${recs.length - ok.length} 份`);
const errs = {};
for (const r of recs) if (!r.ok) bump(errs, r.error || 'unknown');
if (Object.keys(errs).length) console.log(`  失敗原因：${top(errs)}`);
console.log(`頁面可見狀態：${top(ok.reduce((o, r) => (bump(o, r.visibility), o), {}))}`);
console.log(`每份耗時中位數：${median(ok.map((r) => r.ms))} ms；檔案大小中位數 ${Math.round(median(ok.map((r) => r.bytes)) / 1024)} KB，最大 ${Math.round(Math.max(...ok.map((r) => r.bytes)) / 1024)} KB`);
console.log('');

console.log('== 1. 寫回方式 ==');
console.log(`整份重新序列化後與來源逐位元組相同：${ok.filter((r) => r.roundTripIdentical).length}/${ok.length}（${pct(ok.filter((r) => r.roundTripIdentical).length, ok.length)}）`);
const withT = ok.filter((r) => (r.targets || []).length);
console.log(`只改起始標籤那一處，重新解析後其餘完全相同：${withT.filter((r) => r.patchOnlyTargets).length}/${withT.length}`);
console.log(`每個目標增加的位元組數（中位數）：${median(withT.map((r) => Math.round(r.bytesAdded / r.targets.length)))}`);
console.log('');

console.log('== 2. 加上識別屬性是否改變頁面結構 ==');
console.log(`原樣載入與加識別屬性後載入，結構簽章相同：${ok.filter((r) => r.instrumentationNeutral).length}/${ok.length}`);
console.log(`修補後重新載入，結構簽章與修補前相同：${withT.filter((r) => r.reloadSigSame).length}/${withT.filter((r) => r.patchOnlyTargets).length}`);
console.log('');

console.log('== 3. 兩棵樹的差異（依辨識規則分組）==');
const groups = {};
for (const r of ok) (groups[r.profile || '未命中'] ||= []).push(r);
const order = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length);
const row = (cols) => cols.map((c, i) => String(c).padEnd(i === 0 ? 15 : 9)).join('');
console.log(row(['規則', '份數', '有變動', '在宣告內', '有新增', '新增可見', '有移除', '有複製', '有搬移', '路徑不同', '文字變']));
const totals = { n: 0, mut: 0, cov: 0, created: 0, cvis: 0, removed: 0, cloned: 0, moved: 0, path: 0, text: 0 };
for (const g of order) {
  const rs = groups[g];
  const c = (f) => rs.filter(f).length;
  const v = {
    n: rs.length,
    mut: c((r) => r.cmp.mutatedEls > 0),
    cov: c((r) => r.volatile.covered),
    created: c((r) => r.cmp.created > 0),
    cvis: c((r) => r.cmp.createdVisible > 0),
    removed: c((r) => r.cmp.removed > 0),
    cloned: c((r) => r.cmp.cloned > 0),
    moved: c((r) => r.cmp.moved > 0),
    path: c((r) => r.cmp.pathMismatch > 0),
    text: c((r) => r.cmp.textChanged > 0),
  };
  for (const k of Object.keys(totals)) totals[k] += v[k];
  console.log(row([g, v.n, v.mut, v.cov, v.created, v.cvis, v.removed, v.cloned, v.moved, v.path, v.text]));
}
console.log(row(['合計', totals.n, totals.mut, totals.cov, totals.created, totals.cvis, totals.removed, totals.cloned, totals.moved, totals.path, totals.text]));
console.log('（每格是「有這種情況的投影片份數」。「在宣告內」= 執行期的變動全部落在該規則宣告的 volatile 之內）');
console.log('');

const sum = (f) => ok.reduce((a, r) => a + f(r), 0);
const staticEls = sum((r) => r.cmp.staticEls - r.cmp.staticImplied);
console.log('== 4. 元素層級的總量 ==');
console.log(`來源裡有起始標籤的元素：${staticEls}`);
console.log(`  在頁面上剛好找到一個：${sum((r) => r.cmp.matched)}（${pct(sum((r) => r.cmp.matched), staticEls)}）`);
console.log(`  被 script 移除：${sum((r) => r.cmp.removed)}（${pct(sum((r) => r.cmp.removed), staticEls)}）；被複製成多個：${sum((r) => r.cmp.cloned)}`);
console.log(`  屬性在執行期被改動：${sum((r) => r.cmp.mutatedEls)}（${pct(sum((r) => r.cmp.mutatedEls), staticEls)}）`);
console.log(`  被搬到別的父元素：${sum((r) => r.cmp.moved)}；結構路徑與來源不同：${sum((r) => r.cmp.pathMismatch)}（${pct(sum((r) => r.cmp.pathMismatch), staticEls)}）`);
console.log(`  自身文字被改動：${sum((r) => r.cmp.textChanged)}（${pct(sum((r) => r.cmp.textChanged), staticEls)}）`);
const liveEls = sum((r) => r.cmp.liveEls);
console.log(`頁面上的元素：${liveEls}；其中由 script 產生、來源裡沒有的：${sum((r) => r.cmp.created)}（${pct(sum((r) => r.cmp.created), liveEls)}），可見的 ${sum((r) => r.cmp.createdVisible)}`);
const ratios = ok.map((r) => (r.cmp.totalTextLen ? r.cmp.createdTextLen / r.cmp.totalTextLen : 0));
console.log(`文字量有多少在 script 產生的元素裡：超過 10% 的 ${ratios.filter((x) => x > 0.1).length} 份，超過 50% 的 ${ratios.filter((x) => x > 0.5).length} 份`);
console.log('');

console.log('== 5. 執行期被改動的是什麼 ==');
const agg = { classAdded: {}, classRemoved: {}, styleProps: {}, otherAttrs: {}, createdTags: {}, removedTags: {}, textChangedTags: {} };
const deckCount = { classAdded: {}, classRemoved: {}, styleProps: {}, otherAttrs: {} };
for (const r of ok) {
  for (const k of Object.keys(agg)) for (const [name, v] of Object.entries(r.cmp[k] || {})) bump(agg[k], name, v);
  for (const k of Object.keys(deckCount)) for (const name of Object.keys(r.cmp[k] || {})) bump(deckCount[k], name);
}
console.log(`加上的 class（份數）：${top(deckCount.classAdded, 15)}`);
console.log(`拿掉的 class（份數）：${top(deckCount.classRemoved, 10)}`);
console.log(`改動的行內樣式屬性（份數）：${top(deckCount.styleProps, 15)}`);
console.log(`改動的其他屬性（份數）：${top(deckCount.otherAttrs, 15)}`);
console.log(`script 產生的元素標籤（個數）：${top(agg.createdTags, 12)}`);
console.log(`script 移除的元素標籤（個數）：${top(agg.removedTags, 8)}`);
console.log(`文字被改動的元素標籤（個數）：${top(agg.textChangedTags, 8)}`);
const unc = { classes: {}, styleProps: {}, attrs: {} };
for (const r of ok) for (const k of Object.keys(unc)) for (const name of Object.keys(r.volatile.uncovered[k] || {})) bump(unc[k], name);
console.log(`不在宣告內的 class（份數）：${top(unc.classes, 15)}`);
console.log(`不在宣告內的樣式屬性（份數）：${top(unc.styleProps, 15)}`);
console.log(`不在宣告內的其他屬性（份數）：${top(unc.attrs, 15)}`);
console.log('');

console.log('== 6. 修改測試 ==');
for (const kind of ['visible', 'hidden', 'shadow']) {
  const live = [];
  const re = [];
  for (const r of withT) {
    r.targets.forEach((t, i) => {
      if (t.kind !== kind) return;
      live.push(r.liveApply && r.liveApply[i]);
      if (r.reloadApply) re.push(r.reloadApply[i]);
    });
  }
  if (!live.length) { console.log(`${kind}：沒有這種目標`); continue; }
  console.log(`${kind}：${live.length} 個目標；頁面上即時生效 ${live.filter((x) => x && x.applied).length}；寫回後重新載入仍生效 ${re.filter((x) => x && x.applied).length}/${re.length}`);
}
console.log('');

console.log('== 7. 在隔離環境選取元素 ==');
for (const kind of ['visible', 'shadow']) {
  const hits = withT.flatMap((r) => (r.hit || []).filter((h) => h.kind === kind));
  if (!hits.length) { console.log(`${kind}：沒有這種目標`); continue; }
  const rel = {};
  for (const h of hits) bump(rel, !h.found ? '找不到元素' : !h.visible ? '不可見' : h.relation);
  console.log(`${kind}：${hits.length} 個；結果 ${top(rel)}`);
}
const sh = ok.filter((r) => r.cmp.shadowStatic > 0);
console.log(`含 declarative shadow DOM 的投影片：${sh.length} 份；shadow 內的元素 ${sh.reduce((a, r) => a + r.cmp.shadowStatic, 0)} 個，在頁面上對到 ${sh.reduce((a, r) => a + r.cmp.shadowMatched, 0)} 個`);
console.log('');

console.log('== 7b. 翻三頁之後 ==');
const nav = ok.filter((r) => r.afterNav);
if (nav.length) {
  const c = (f) => nav.filter(f).length;
  console.log(`量測 ${nav.length} 份；按鍵後頁面狀態有變（翻頁有作用）的 ${c((r) => r.afterNav.changed)} 份`);
  console.log(`翻頁後來源元素仍剛好對到一個：${nav.reduce((a, r) => a + r.afterNav.matched, 0)}/${nav.reduce((a, r) => a + (r.cmp.staticEls - r.cmp.staticImplied), 0)}`);
  console.log(`翻頁後出現元素被移除的 ${c((r) => r.afterNav.removed > 0)} 份、被複製的 ${c((r) => r.afterNav.cloned > 0)} 份、新增元素數比翻頁前多的 ${c((r) => r.afterNav.created > r.cmp.created)} 份、結構路徑不同的 ${c((r) => r.afterNav.pathMismatch > 0)} 份`);
} else console.log('沒有翻頁後的資料');
console.log('');

console.log('== 8. 被封鎖的對外連線 ==');
const hosts = {};
for (const r of ok) for (const h of Object.keys(r.blockedHosts || {})) bump(hosts, h);
console.log(`有對外連線的投影片：${ok.filter((r) => Object.keys(r.blockedHosts || {}).length).length} 份；主機（份數）：${top(hosts, 10)}`);
