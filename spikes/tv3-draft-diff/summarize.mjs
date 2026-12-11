// 彙總 run-corpus.mjs 的結果。只輸出數字。
//   node summarize.mjs [out/corpus.ndjson]

import fs from 'node:fs';

const file = process.argv[2] || 'out/corpus.ndjson';
const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const pct = (xs, p) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const med = (xs) => pct(xs, 50);
const pad = (v, n) => String(v).padEnd(n);

const NAMES = {
  'text-leaf': '改文字：元素只有一段文字', 'text-mixed': '改文字：文字後面還有子元素', 'attr-add': '加屬性', 'attr-change': '改屬性值', 'attr-remove': '移除屬性',
  'class-add': '加 class', 'style-change': '改行內樣式', 'wrap-inline': '把一段字包成粗體', 'insert-sibling': '新增同類的下一個', duplicate: '複製一個元素',
  'remove-item': '移除清單項目', 'move-item': '搬移清單項目', 'move-block': '搬移整個區塊', 'move-block-and-edit': '搬移整個區塊並改裡面的字', 'remove-block': '移除整個區塊',
  'table-cells': '改同一列的三格', 'reformat-tag': '只重排屬性與引號（內容沒變）', reindent: '只改縮排', 'rewrite-list': '整個清單換成新內容', 'wrap-block': '把兩個區塊包進新的容器',
  unwrap: '拆掉一層容器', retag: '換標籤（h2 換成 h5）', unclosed: '留下沒有關閉的標籤', 'css-edit': '改 style 元素的內容', 'script-edit': '改 script 元素的內容', inject: '加入會執行的內容',
  reserialize: '整份重新輸出後只改一段字', multi: '一次改 2 到 5 處',
};

const decks = new Set(rows.map((r) => r.deck));
const sizes = [...new Map(rows.map((r) => [r.deck, r])).values()];
console.log(`語料：${decks.size} 份；大小中位數 ${Math.round(med(sizes.map((r) => r.bytes)) / 1024)} KB，最大 ${Math.round(Math.max(...sizes.map((r) => r.bytes)) / 1024)} KB；元素數中位數 ${med(sizes.map((r) => r.els))}，最大 ${Math.max(...sizes.map((r) => r.els))}`);
console.log('');
console.log(`${pad('模擬的改法', 34)}${pad('案例', 6)}${pad('細操作', 8)}${pad('退回整段', 9)}${pad('退回整份', 9)}${pad('筆數相符', 10)}${pad('身分相符', 10)}${pad('空白操作', 9)}修補/改動`);

const T = { n: 0, fine: 0, sub: 0, doc: 0, err: 0, expN: 0, expOk: 0, lostOk: 0 };
const mut = rows.filter((r) => !r.kind.startsWith('merge'));
const errors = [];
const mismatch = {};
for (const kind of Object.keys(NAMES)) {
  const all = mut.filter((r) => r.kind === kind);
  const ok = all.filter((r) => !r.skipped && !r.error);
  for (const r of all) if (r.error) errors.push(`${kind}#${r.deck}:${r.error}`);
  const fine = ok.filter((r) => r.level === 'fine').length;
  const sub = ok.filter((r) => r.level === 'subtree').length;
  const doc = ok.filter((r) => r.level === 'document').length;
  const withExp = ok.filter((r) => r.exp && r.exp.sub !== null);
  const expOk = withExp.filter((r) => r.subTotal === r.exp.sub).length;
  const lostOk = withExp.filter((r) => r.lostEls === r.exp.lost).length;
  for (const r of withExp) if (r.subTotal !== r.exp.sub || r.lostEls !== r.exp.lost) (mismatch[kind] ||= []).push(`#${r.deck} 操作 ${r.subTotal}/${r.exp.sub} 身分 ${r.lostEls}/${r.exp.lost} ${r.level}`);
  const ratio = ok.filter((r) => r.mutBytes).map((r) => r.editBytes / r.mutBytes);
  T.n += ok.length; T.fine += fine; T.sub += sub; T.doc += doc; T.err += all.filter((r) => r.error).length; T.expN += withExp.length; T.expOk += expOk; T.lostOk += lostOk;
  console.log(`${pad(NAMES[kind], 34 - (NAMES[kind].match(/[^\x00-\xff]/g) || []).length)}${pad(ok.length, 6)}${pad(fine, 8)}${pad(sub, 9)}${pad(doc, 9)}${pad(withExp.length ? `${expOk}/${withExp.length}` : '—', 10)}${pad(withExp.length ? `${lostOk}/${withExp.length}` : '—', 10)}${pad(med(ok.map((r) => r.ws)), 9)}${ratio.length ? med(ratio).toFixed(2) : '—'}`);
}
console.log('');
console.log(`合計：${T.n} 個案例；細的操作通過兩種核對 ${T.fine}；退回成整段替換 ${T.sub}；退回成整份替換 ${T.doc}；執行錯誤 ${T.err}`);
console.log(`有明確基準的案例 ${T.expN} 個：實質操作筆數與基準相同 ${T.expOk}；失去身分的元素數與基準相同 ${T.lostOk}`);
if (errors.length) console.log(`執行錯誤：${errors.slice(0, 10).join('；')}`);
for (const [k, list] of Object.entries(mismatch)) console.log(`  與基準不同（${NAMES[k]}，${list.length} 個）：${list.slice(0, 5).join('；')}`);

console.log('');
console.log('== 沒有明確基準的改法：實際得到什麼 ==');
for (const kind of ['rewrite-list', 'wrap-block', 'unwrap', 'retag', 'unclosed', 'reserialize']) {
  const ok = mut.filter((r) => r.kind === kind && !r.skipped && !r.error);
  if (!ok.length) continue;
  const ideal = ok.filter((r) => r.ideal);
  const idealOps = ideal.filter((r) => r.subTotal <= r.ideal.sub).length;
  const idealLost = ideal.filter((r) => r.lostEls <= r.ideal.lost).length;
  console.log(`${NAMES[kind]}：實質操作中位數 ${med(ok.map((r) => r.subTotal))}（最多 ${Math.max(...ok.map((r) => r.subTotal))}），失去身分的元素中位數 ${med(ok.map((r) => r.lostEls))}（最多 ${Math.max(...ok.map((r) => r.lostEls))}）${ideal.length ? `；不多於理想筆數 ${idealOps}/${ideal.length}，失去身分不多於理想 ${idealLost}/${ideal.length}` : ''}`);
}

console.log('');
console.log('== 主動內容的標記 ==');
for (const kind of ['css-edit', 'script-edit', 'inject']) {
  const ok = mut.filter((r) => r.kind === kind && !r.skipped && !r.error);
  const hit = ok.filter((r) => (r.expFlags || []).every((f) => r.flags && r.flags[f])).length;
  console.log(`${NAMES[kind]}：${hit}/${ok.length} 個被標記`);
}
const clean = mut.filter((r) => !r.skipped && !r.error && !['css-edit', 'script-edit', 'inject', 'unwrap', 'wrap-block', 'duplicate', 'move-block', 'move-block-and-edit', 'rewrite-list', 'reserialize', 'unclosed', 'multi', 'insert-sibling', 'retag'].includes(r.kind));
console.log(`不含主動內容的改法（改文字、改屬性等 ${clean.length} 個）被誤標：${clean.filter((r) => Object.keys(r.flags || {}).length).length} 個`);

console.log('');
console.log('== 只重排格式的改法 ==');
const zero = mut.filter((r) => r.kind === 'reformat-tag' && !r.skipped && !r.error);
console.log(`只重排屬性與引號：${zero.filter((r) => r.subTotal === 0 && r.ws === 0 && r.edits === 0).length}/${zero.length} 個得到 0 筆操作、0 處修補`);
const re = mut.filter((r) => r.kind === 'reindent' && !r.skipped && !r.error);
console.log(`只改縮排：${re.filter((r) => r.subTotal === 0).length}/${re.length} 個得到 0 筆實質操作；只動空白的操作中位數 ${med(re.map((r) => r.ws))} 筆`);

console.log('');
console.log('== 修補後的檔案 ==');
const fineRows = mut.filter((r) => r.level === 'fine' && r.mutBytes);
console.log(`修補後與草稿副本逐位元組相同：${fineRows.filter((r) => r.byteEqual).length}/${fineRows.length}（不相同是預期的：修補只動有差異的地方，其餘沿用起點的寫法）`);

console.log('');
console.log('== 耗時（毫秒，每個案例）==');
const ms = mut.filter((r) => r.ms);
console.log(`解析草稿副本：中位數 ${med(ms.map((r) => r.ms.parse)).toFixed(0)}，第 95 百分位 ${pct(ms.map((r) => r.ms.parse), 95).toFixed(0)}，最大 ${Math.max(...ms.map((r) => r.ms.parse)).toFixed(0)}`);
console.log(`比對並產生操作：中位數 ${med(ms.map((r) => r.ms.diff)).toFixed(1)}，第 95 百分位 ${pct(ms.map((r) => r.ms.diff), 95).toFixed(0)}，最大 ${Math.max(...ms.map((r) => r.ms.diff)).toFixed(0)}`);
console.log(`含兩種核對的總時間：中位數 ${med(ms.map((r) => r.ms.total)).toFixed(0)}，第 95 百分位 ${pct(ms.map((r) => r.ms.total), 95).toFixed(0)}，最大 ${Math.max(...ms.map((r) => r.ms.total)).toFixed(0)}`);
const lim = mut.filter((r) => r.stats && (r.stats.lcsTooLarge || r.stats.gapTooLarge || r.stats.moveTooLarge));
console.log(`碰到比對規模上限的案例：${lim.length} 個`);

console.log('');
console.log('== 兩組各自從同一個起點出發的修改 ==');
const m = (k) => rows.filter((r) => r.kind === k && !r.skipped && !r.error);
const ind = m('merge:independent');
console.log(`互不相干的兩組（人改一段字、AI 改 2 到 5 處）：${ind.length} 份；判定沒有衝突 ${ind.filter((r) => r.conflicts === 0).length}；合併後的樹正確（修補）${ind.filter((r) => r.okText).length}、（操作）${ind.filter((r) => r.okOps).length}`);
const st = m('merge:same-text');
console.log(`兩邊改同一段文字：${st.length} 份；判定為衝突 ${st.filter((r) => r.types.includes('same-facet')).length}`);
const ra = m('merge:removed-ancestor');
console.log(`一邊改文字、另一邊移除包含它的元素：${ra.length} 份；判定為衝突 ${ra.filter((r) => r.types.length > 0).length}`);
const of = m('merge:same-element-other-facet');
console.log(`同一個元素，一邊改文字、另一邊加屬性：${of.length} 份；判定沒有衝突 ${of.filter((r) => r.conflicts === 0).length}；合併後的樹正確（修補）${of.filter((r) => r.okText).length}、（操作）${of.filter((r) => r.okOps).length}`);
const mergeErr = rows.filter((r) => r.kind.startsWith('merge') && r.error);
if (mergeErr.length) console.log(`合併測試的執行錯誤：${mergeErr.length} 個，例如 ${mergeErr[0].error}`);
