// 彙總 real-pairs.mjs 的結果。只輸出數字。
//   node summarize-pairs.mjs [out/pairs.ndjson] [--th 做法=分數/領先 ...]
// 例：node summarize-pairs.mjs --th spec-renorm=0.91/0.05 --th soft-25-ctx=0.88/0.04
import fs from 'node:fs';
const argv = process.argv.slice(2);
const file = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'out/pairs.ndjson';
const extra = new Map();
argv.forEach((a, i) => { if (a === '--th' && argv[i + 1]) { const [name, v] = argv[i + 1].split('='); const [S, M] = v.split('/').map(Number); extra.set(name, [Math.round(S * 1000), Math.round(M * 1000)]); } });
const all = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const methods = all.find((r) => r.meta === 0).methods;
const meta = all.filter((r) => r.meta === 1);
const rows = all.filter((r) => r.meta === undefined);
const pct = (a, b, d = 1) => (b ? `${((100 * a) / b).toFixed(d)}%` : '—');
const pad = (v, n) => { const s = String(v); const wide = (s.match(/[^\x00-\xff]/g) || []).length; return s + ' '.repeat(Math.max(1, n - s.length - wide)); };
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const okMeta = meta.filter((m) => !m.error);
console.log(`前後版本 ${meta.length} 對（執行錯誤 ${meta.length - okMeta.length}），來自 ${new Set(meta.map((m) => m.g)).size} 份報告；定位點 ${rows.length} 個`);
console.log(`兩版之間樹比對對得上的節點占舊版元素數的比例：中位數 ${med(okMeta.map((m) => m.sameShare))}%，最低 ${Math.min(...okMeta.map((m) => m.sameShare))}%`);
console.log(`差異的層級：細的操作 ${okMeta.filter((m) => m.level === 'fine').length} 對、整段替換 ${okMeta.filter((m) => m.level === 'subtree').length} 對、整份替換 ${okMeta.filter((m) => m.level === 'document').length} 對`);
const u = rows.filter((r) => r.u);
console.log(`有依據可以判對錯的（內容獨一無二、兩版都在）：${u.length} 個（${pct(u.length, rows.length)}）`);
console.log(`\n${pad('做法', 16)}${pad('門檻', 13)}${pad('全部：自動綁定', 16)}${pad('多個候選', 10)}${pad('找不到', 9)}${pad('有依據：綁對', 14)}${pad('綁錯', 12)}${pad('交給人', 9)}與樹比對挑的不同`);
const report = (name, S, M) => {
  const k = methods.indexOf(name);
  if (k < 0) return;
  const g = (r, j) => r.X[5 * k + j];
  const o = (r) => (g(r, 0) >= S && g(r, 1) >= M ? 'bind' : g(r, 0) >= 600 ? 'amb' : 'nf');
  const c = { bind: 0, amb: 0, nf: 0 };
  for (const r of rows) c[o(r)] += 1;
  const ub = u.filter((r) => o(r) === 'bind');
  const bad = ub.filter((r) => g(r, 2) !== 1).length;
  const both = rows.filter((r) => o(r) === 'bind' && r.paired);
  console.log(`${pad(name, 16)}${pad(`${S / 1000} / ${M / 1000}`, 13)}${pad(pct(c.bind, rows.length), 16)}${pad(pct(c.amb, rows.length), 10)}${pad(pct(c.nf, rows.length), 9)}${pad(pct(ub.length - bad, u.length), 14)}${pad(`${bad}（${pct(bad, u.length, 2)}）`, 12)}${pad(pct(u.length - ub.length, u.length), 9)}${both.filter((r) => !g(r, 3)).length}/${both.length}（${pct(both.filter((r) => !g(r, 3)).length, both.length, 2)}）`);
};
for (const name of methods) { report(name, 850, 150); if (extra.has(name)) report(name, ...extra.get(name)); }
console.log(`\n-- 樹比對單獨使用（有依據的 ${u.length} 個）--`);
console.log(`對到正確 ${pct(u.filter((r) => r.alIsTruth === 1).length, u.length)}、對到錯的 ${u.filter((r) => r.alIsTruth === 0).length} 個（${pct(u.filter((r) => r.alIsTruth === 0).length, u.length, 2)}）、沒對到 ${pct(u.filter((r) => r.alIsTruth === -1).length, u.length)}`);
console.log(`全部定位點裡，樹比對有對到同標籤的元素：${pct(rows.filter((r) => r.paired).length, rows.length)}`);
console.log('\n-- 兩種做法挑同一個元素才綁定（有依據的那一批）--');
console.log(`${pad('評分用的做法', 16)}${pad('把關分數', 10)}${pad('綁對', 10)}${pad('綁錯', 14)}交給人`);
for (const name of methods) {
  const k = methods.indexOf(name);
  for (const gate of [0, 500, 700, ...(extra.has(`agree:${name}`) ? [extra.get(`agree:${name}`)[0]] : [])]) {
    const b = u.filter((r) => r.alIsTruth !== -1 && r.X[5 * k + 3] === 1 && r.X[5 * k] >= gate);
    const bad = b.filter((r) => r.alIsTruth === 0).length;
    console.log(`${pad(name, 16)}${pad((gate / 1000).toFixed(2), 10)}${pad(pct(b.length - bad, u.length), 10)}${pad(`${bad}（${pct(bad, u.length, 2)}）`, 14)}${pct(u.length - b.length, u.length)}`);
  }
}
const sc = {}; for (const r of rows) sc[r.scope] = (sc[r.scope] || 0) + 1;
console.log(`\n找範圍的方式（主要做法）：${Object.entries(sc).map(([k, v]) => `${k} ${pct(v, rows.length)}`).join('、')}`);
