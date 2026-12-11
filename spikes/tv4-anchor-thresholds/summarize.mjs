// 彙總 run.mjs 的結果。只輸出數字。
//   node summarize.mjs [out] > out/summary.txt
//
// 判定方式（docs/05-anchor-format.md）：
//   最高分 ≥ S 而且領先第二名 ≥ M → 自動綁定；最高分 ≥ A → 有多個候選（交給人）；其餘 → 找不到（交給人）
// 錯綁 = 自動綁定，但綁到的不是原本那個元素（包含原本的元素已經不在新版裡的情況）。
// 門檻都是在編號為偶數的投影片上挑的，表格裡標「驗證」的數字只用編號為奇數的投影片。

import fs from 'node:fs';
import path from 'node:path';
import { CONFIGS, VARIANTS, SOFT, CATS, CAT_NAMES } from './lib/configs.mjs';
import { REGIMES } from './lib/regen.mjs';

const DIR = process.argv[2] || 'out';
const CAP = 0.005;
const REG = Object.keys(REGIMES);
const REG_NAMES = {
  identity: '完全沒改', reserialize: '整份重新輸出', 'text-10': '改 10% 的文字', 'text-30': '改 30% 的文字', 'insert-slide': '插入一頁', 'remove-slide': '移除一頁', 'move-slide': '調換一頁的位置',
  items: '增刪搬移清單項目與區塊', 'wrap-slides': '每頁內容多包一層', 'wrap-blocks': '區塊包進容器、拆掉容器', 'class-churn': '改 30% 元素的 class', 'remove-targets': '移除 15% 的目標元素',
  'regen-light': '輕度重新產生（合併 4 種）', 'regen-heavy': '重度重新產生（合併 8 種）', 'duplicate-slide': '原封不動複製一頁（刁難）',
};
const ADVERSARIAL = new Set(['duplicate-slide']);
const SPEC = { S: 850, M: 150, A: 600 };
const pct = (a, b, d = 2) => (b ? `${((100 * a) / b).toFixed(d)}%` : '—');
const pad = (v, n) => { const s = String(v); const wide = (s.match(/[^\x00-\xff]/g) || []).length; return s + ' '.repeat(Math.max(1, n - s.length - wide)); };
const th2 = (th) => `${(th.S / 1000).toFixed(2)} / ${(th.M / 1000).toFixed(2)}`;

// 一種做法 = 哪一組結果（R 主要做法、V 其他做法、Q 不先選頁）的第幾個設定
const M = {};
CONFIGS.forEach((c, k) => { M[c.name] = { arr: 'R', k, pair: 'as', label: c.name, about: c.about }; });
VARIANTS.forEach((v, k) => { M[v.name] = { arr: 'V', k, pair: null, label: v.name, about: v.about }; });
SOFT.forEach((c, k) => { M[c.name] = { arr: 'Q', k, pair: 'qs', label: c.name, about: `不先選頁；${c.about}${c.emptyText === 'ctx' ? '；加重前後文' : ''}` }; });

// ───────────────────────── 讀檔 ─────────────────────────

const rows = [];
const decks = new Map();
const runs = [];
for (const f of fs.readdirSync(DIR).filter((x) => /^rows-\d+\.ndjson$/.test(x)).sort()) {
  for (const line of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.meta === 1) { decks.set(r.d, r); continue; }
    if (r.meta === 2) { runs.push(r); continue; }
    rows.push({ d: r.d, r: REG.indexOf(r.r), c: CATS.indexOf(r.c), k: r.k, t: r.t, sc: r.sc, ft: r.ft, al: r.al, n: r.n, R: Int16Array.from(r.R), V: Int16Array.from(r.V), Q: Int16Array.from(r.Q), F: r.F ? Int16Array.from(r.F) : null, as: r.as ? Int16Array.from(r.as) : null, qs: r.qs ? Int16Array.from(r.qs) : null });
  }
}
const main = rows.filter((r) => !ADVERSARIAL.has(REG[r.r]));
const calib = main.filter((r) => r.d % 2 === 0);
const valid = main.filter((r) => r.d % 2 === 1);

function outcome(row, m, th, opt = {}) {
  const a = row[m.arr];
  const s = a[3 * m.k];
  const mg = a[3 * m.k + 1];
  if ((s >= th.S && mg >= th.M) || (opt.perfect && s >= 999)) return a[3 * m.k + 2] === 0 ? 'ok' : 'mis';
  if (s >= th.A) return 'amb';
  if (opt.degrade && row.F && m.arr === 'R') {
    const fs_ = row.F[3 * m.k];
    if (fs_ >= th.S && row.F[3 * m.k + 1] >= th.M) return row.F[3 * m.k + 2] === 0 ? 'degOk' : 'degMis';
  }
  return 'nf';
}

function tally(list, m, th, opt) {
  const T = { n: 0, ok: 0, mis: 0, amb: 0, nf: 0, degOk: 0, degMis: 0, present: 0, handedPresent: 0, misAbsent: 0 };
  for (const row of list) {
    const o = outcome(row, m, th, opt);
    T.n += 1;
    T[o] += 1;
    if (row.t) T.present += 1;
    if (!row.t && o === 'mis') T.misAbsent += 1;
    if (row.t && (o === 'amb' || o === 'nf')) T.handedPresent += 1;
  }
  return T;
}

const W = 34;
const header = (label, w = W) => `${pad(label, w)}${pad('次數', 8)}${pad('綁對', 8)}${pad('錯綁', 8)}${pad('錯綁/已綁', 10)}${pad('多個候選', 9)}${pad('找不到', 8)}還在卻交給人`;
const line = (label, T, w = W) => `${pad(label, w)}${pad(T.n, 8)}${pad(pct(T.ok, T.n, 1), 8)}${pad(pct(T.mis + T.degMis, T.n), 8)}${pad(pct(T.mis + T.degMis, T.ok + T.mis + T.degOk + T.degMis), 10)}${pad(pct(T.amb, T.n, 1), 9)}${pad(pct(T.nf, T.n, 1), 8)}${pct(T.handedPresent, T.present, 1)}`;
const byRegime = (list, m, th, opt) => { for (let i = 0; i < REG.length; i += 1) { const l = list.filter((r) => r.r === i); if (l.length) console.log(line(REG_NAMES[REG[i]], tally(l, m, th, opt))); } };
const byCat = (list, m, th, opt) => { for (let i = 0; i < CATS.length; i += 1) console.log(line(CAT_NAMES[CATS[i]], tally(list.filter((r) => r.c === i), m, th, opt))); };

// ───────────────────────── 1. 語料與樣本 ─────────────────────────

const D = [...decks.values()].filter((d) => !d.error);
console.log('== 1. 語料與樣本 ==');
console.log(`投影片 ${D.length} 份（準備階段失敗 ${[...decks.values()].filter((d) => d.error).length} 份）；切頁方式：class「slide」${D.filter((d) => d.how === 'class').length} 份、並列的 section ${D.filter((d) => d.how === 'section').length} 份、沒有分頁 ${D.filter((d) => d.how === 'none').length} 份`);
const withSlides = D.filter((d) => d.slides > 0);
console.log(`有分頁的 ${withSlides.length} 份裡：頁的 id 依位置編號 ${withSlides.filter((d) => d.pos).length} 份；有標題重複的頁 ${withSlides.filter((d) => d.dupTitle > 0).length} 份；有沒標題的頁 ${withSlides.filter((d) => d.untitled > 0).length} 份`);
console.log(`抽樣的定位點 ${D.reduce((s, d) => s + d.anchors, 0)} 個（每份每一類最多 30 個）；解析次數 ${rows.length}（定位點 × 情境），其中刁難情境 ${rows.length - main.length}`);
console.log(`各類：${CATS.map((c, i) => `${CAT_NAMES[c]} ${rows.filter((r) => r.r === 0 && r.c === i).length}`).join('、')}`);
console.log(`解析時目標還在新版裡 ${main.filter((r) => r.t).length} 次、已經不在 ${main.filter((r) => !r.t).length} 次`);
const errs = runs.filter((r) => r.error);
console.log(`情境執行 ${runs.filter((r) => !r.skipped && !r.error).length} 次、略過 ${runs.filter((r) => r.skipped).length} 次（該份投影片不適用，例如沒有分頁）、錯誤 ${errs.length} 次${errs.length ? `：${[...new Set(errs.map((e) => e.error))].slice(0, 5).join('；')}` : ''}`);

// ───────────────────────── 2. 照文件現在寫的做 ─────────────────────────

console.log('\n== 2. 照文件現在寫的做（起始權重 0.45/0.20/0.20/0.15；分數 0.85、領先 0.15、候選 0.60）==');
console.log('不含刁難情境。「還在卻交給人」＝目標還在新版裡，卻沒有自動綁定。目標：錯綁 ≤ 0.5%，交給人 ≤ 15%。');
console.log(header('不適用的訊號怎麼算（文件沒寫）'));
for (const name of ['docs-literal', 'docs-renorm', 'docs-agree']) console.log(line(M[name].about.replace('照文件：', ''), tally(main, M[name], SPEC)));
console.log('\n-- 各情境（docs-renorm）--');
console.log(header('情境'));
byRegime(rows, M['docs-renorm'], SPEC);
console.log('\n-- 各類元素（docs-renorm）--');
console.log(header('元素種類'));
byCat(main, M['docs-renorm'], SPEC);

// ───────────────────────── 3. 找範圍 ─────────────────────────

console.log('\n== 3. 「先找到是哪一頁」這一步 ==');
const scoped = rows.filter((r) => r.k === 0 && r.t === 1);
console.log('主要做法（標題相同的頁都當成範圍）下，目標還在新版裡的定位點：');
console.log(`${pad('情境', W)}${pad('次數', 8)}${pad('找對一頁', 10)}${pad('多頁含正確', 12)}${pad('找錯', 8)}找不到頁`);
for (let i = 0; i < REG.length; i += 1) {
  const l = scoped.filter((r) => r.r === i);
  if (!l.length) continue;
  const c = (v) => l.filter((r) => r.sc === v).length;
  console.log(`${pad(REG_NAMES[REG[i]], W)}${pad(l.length, 8)}${pad(pct(c(0), l.length, 1), 10)}${pad(pct(c(5), l.length, 1), 12)}${pad(pct(c(1), l.length, 1), 8)}${pct(c(2), l.length, 1)}`);
}
console.log('\n-- 一次只換一個做法（起始權重 spec-renorm、起始門檻）--');
console.log(header('做法', 40));
console.log(line('主要的做法', tally(main, M['spec-renorm'], SPEC), 40));
for (const name of ['tie-index', 'trust-slide-id', 'strict-scope', 'stable-id-only', 'stable-off', 'no-scope']) console.log(line(M[name].about, tally(main, M[name], SPEC), 40));
const posDecks = new Set(D.filter((d) => d.pos).map((d) => d.d));
const posRows = main.filter((r) => posDecks.has(r.d));
console.log(`\n-- 只看頁的 id 依位置編號的 ${posDecks.size} 份 --`);
console.log(header('做法', 40));
console.log(line('自動認出並忽略這種 id', tally(posRows, M['spec-renorm'], SPEC), 40));
console.log(line('頁的 id 一律當成穩定', tally(posRows, M['trust-slide-id'], SPEC), 40));

// ───────────────────────── 4. 校正門檻 ─────────────────────────

console.log('\n== 4. 校正門檻 ==');
console.log(`挑門檻用編號為偶數的 ${new Set(calib.map((r) => r.d)).size} 份（${calib.length} 次解析），驗證用奇數的 ${new Set(valid.map((r) => r.d)).size} 份（${valid.length} 次解析）。`);
console.log(`挑法：錯綁率不超過 ${pct(CAP, 1, 1)} 的前提下，讓自動綁對的比例最高。`);

function grid(list, m) {
  const N = 102;
  const ok = new Float64Array(N * N);
  const bad = new Float64Array(N * N);
  for (const row of list) {
    const a = row[m.arr];
    const s = Math.min(100, Math.floor(a[3 * m.k] / 10));
    const mg = Math.min(100, Math.floor(a[3 * m.k + 1] / 10));
    if (a[3 * m.k + 2] === 0) ok[s * N + mg] += 1; else bad[s * N + mg] += 1;
  }
  for (let s = 100; s >= 0; s -= 1) for (let mg = 100; mg >= 0; mg -= 1) {
    ok[s * N + mg] += ok[(s + 1) * N + mg] + ok[s * N + mg + 1] - ok[(s + 1) * N + mg + 1];
    bad[s * N + mg] += bad[(s + 1) * N + mg] + bad[s * N + mg + 1] - bad[(s + 1) * N + mg + 1];
  }
  return { ok, bad, N, n: list.length };
}
function best(G, cap) {
  let pick = null;
  for (let s = 30; s <= 100; s += 1) for (let mg = 0; mg <= 50; mg += 1) {
    const ok = G.ok[s * G.N + mg];
    const bad = G.bad[s * G.N + mg];
    if (bad / G.n > cap) continue;
    if (!pick || ok > pick.ok || (ok === pick.ok && s + mg > pick.s + pick.m)) pick = { s, m: mg, ok, bad };
  }
  return pick ? { S: pick.s * 10, M: pick.m * 10, A: 600 } : null;
}

console.log(`${pad('做法', 18)}${pad('挑出的門檻', 14)}${pad('驗證：綁對', 12)}${pad('驗證：錯綁', 12)}${pad('驗證：交給人', 14)}${pad('還在卻交給人', 14)}說明`);
const picked = {};
for (const name of ['docs-renorm', ...CONFIGS.map((c) => c.name), ...SOFT.map((c) => c.name)]) {
  const m = M[name];
  const th = best(grid(calib, m), CAP);
  if (!th) { console.log(`${pad(name, 18)}沒有符合上限的門檻`); continue; }
  const T = tally(valid, m, th);
  picked[name] = { th, T };
  console.log(`${pad(name, 18)}${pad(th2(th), 14)}${pad(pct(T.ok, T.n, 1), 12)}${pad(pct(T.mis, T.n), 12)}${pad(pct(T.amb + T.nf, T.n, 1), 14)}${pad(pct(T.handedPresent, T.present, 1), 14)}${m.about}`);
}
const ranked = Object.entries(picked).filter(([, v]) => v.T.mis / v.T.n <= CAP * 1.2).sort((a, b) => b[1].T.ok - a[1].T.ok);
const BEST = ranked.length ? ranked[0][0] : 'spec-renorm';
console.log(`\n驗證時錯綁率沒有超過上限 1.2 倍、綁對比例最高的是：${BEST}`);

for (const name of [...new Set(['spec-renorm', BEST])]) {
  console.log(`\n-- 不同的錯綁率上限（${name}）--`);
  console.log(`${pad('上限', 8)}${pad('挑出的門檻', 14)}${pad('驗證：綁對', 12)}${pad('驗證：錯綁', 12)}驗證：交給人`);
  for (const cap of [0.001, 0.0025, 0.005, 0.01, 0.02]) {
    const th = best(grid(calib, M[name]), cap);
    if (!th) { console.log(`${pad(pct(cap, 1), 8)}沒有符合上限的門檻`); continue; }
    const T = tally(valid, M[name], th);
    console.log(`${pad(pct(cap, 1), 8)}${pad(th2(th), 14)}${pad(pct(T.ok, T.n, 1), 12)}${pad(pct(T.mis, T.n), 12)}${pct(T.amb + T.nf, T.n, 1)}`);
  }
}

console.log('\n-- 起始門檻附近的敏感度（spec-renorm，全部投影片）--');
console.log(`${pad('分數 \\ 領先', 12)}${[0, 0.02, 0.05, 0.1, 0.15, 0.2].map((m) => pad(m.toFixed(2), 16)).join('')}`);
const GA = grid(main, M['spec-renorm']);
for (const s of [0.6, 0.7, 0.8, 0.85, 0.9, 0.95]) console.log(`${pad(s.toFixed(2), 12)}${[0, 0.02, 0.05, 0.1, 0.15, 0.2].map((m) => { const i = Math.round(s * 100) * GA.N + Math.round(m * 100); return pad(`${pct(GA.ok[i], GA.n, 1)} / ${pct(GA.bad[i], GA.n)}`, 16); }).join('')}`);
console.log('每格：綁對的比例 / 錯綁的比例');

// ───────────────────────── 5. 最好的那一組的細節 ─────────────────────────

const bm = M[BEST];
const bth = picked[BEST] ? picked[BEST].th : SPEC;
console.log(`\n== 5. ${BEST}（門檻 ${th2(bth)}）的細節，只用驗證的那一半 ==`);
console.log(header('情境'));
byRegime(rows.filter((r) => r.d % 2 === 1), bm, bth);
console.log('\n-- 各類元素 --');
console.log(header('元素種類'));
byCat(valid, bm, bth);
const mis = valid.filter((r) => outcome(r, bm, bth) === 'mis');
console.log(`\n錯綁的 ${mis.length} 次裡：目標已經不在新版裡 ${mis.filter((r) => !r.t).length} 次；目標還在但綁到別的元素 ${mis.filter((r) => r.t).length} 次（其中正確的元素排在前五名 ${mis.filter((r) => r.t && r[bm.arr][3 * bm.k + 2] === 1).length} 次）`);
const handed = valid.filter((r) => ['amb', 'nf'].includes(outcome(r, bm, bth)) && r.t);
console.log(`目標還在卻交給人的 ${handed.length} 次裡：正確的元素就是第一名 ${handed.filter((r) => r[bm.arr][3 * bm.k + 2] === 0).length} 次、在前五名 ${handed.filter((r) => r[bm.arr][3 * bm.k + 2] === 1).length} 次、更後面或不在候選裡 ${handed.filter((r) => r[bm.arr][3 * bm.k + 2] === 2).length} 次`);
if (bm.arr === 'R') {
  const T = tally(valid, bm, bth, { degrade: true });
  console.log(`加上「找不到時降級到上層區塊」：降級後綁對 ${T.degOk} 次、綁錯 ${T.degMis} 次（占全部 ${pct(T.degMis, T.n)}）；找不到的比例從 ${pct(tally(valid, bm, bth).nf, T.n, 1)} 降到 ${pct(T.nf, T.n, 1)}`);
}
{
  const T = tally(valid, bm, bth, { perfect: true });
  console.log(`加上「滿分就綁定，不看領先差距」：綁對 ${pct(T.ok, T.n, 1)}、錯綁 ${pct(T.mis, T.n)}`);
}
const perDeck = new Map();
for (const r of valid) { if (!perDeck.has(r.d)) perDeck.set(r.d, { n: 0, mis: 0 }); const x = perDeck.get(r.d); x.n += 1; if (outcome(r, bm, bth) === 'mis') x.mis += 1; }
const rates = [...perDeck.values()].map((x) => x.mis / x.n).sort((a, b) => a - b);
console.log(`以投影片為單位的錯綁率：${rates.filter((x) => x === 0).length}/${rates.length} 份是 0；中位數 ${pct(rates[rates.length >> 1], 1)}；第 90 百分位 ${pct(rates[Math.floor(rates.length * 0.9)], 1)}；最高 ${pct(rates[rates.length - 1], 1)}`);

// ───────────────────────── 6. 以樹比對帶身分 ─────────────────────────

console.log('\n== 6. 替代做法：用技術驗證 3 的樹比對，直接得到「舊元素對到新版的哪個元素」==');
console.log(`${pad('情境', W)}${pad('次數', 8)}${pad('對到正確', 10)}${pad('對到錯的', 10)}${pad('沒對到(還在)', 13)}${pad('已移除卻對到', 13)}已移除且沒對到`);
const alLine = (label, list) => { const c = [0, 0, 0, 0, 0]; for (const r of list) c[r.al] += 1; return `${pad(label, W)}${pad(list.length, 8)}${pad(pct(c[0], list.length, 1), 10)}${pad(pct(c[1], list.length), 10)}${pad(pct(c[2], list.length, 1), 13)}${pad(pct(c[3], list.length), 13)}${pct(c[4], list.length, 1)}`; };
for (let i = 0; i < REG.length; i += 1) { const l = rows.filter((r) => r.r === i); if (l.length) console.log(alLine(REG_NAMES[REG[i]], l)); }
console.log(alLine('合計（不含刁難情境）', main));

// 合用的規則。ps：樹比對挑的那個元素在定位點評分裡的分數；agree：它同時也是評分的第一名。
function prep(list, m) {
  const n = list.length;
  const P = { n, s: new Int16Array(n), mg: new Int16Array(n), cls: new Int8Array(n), ps: new Int16Array(n), al: new Int8Array(n), t: new Int8Array(n) };
  list.forEach((row, i) => {
    const a = row[m.arr];
    P.s[i] = a[3 * m.k]; P.mg[i] = a[3 * m.k + 1]; P.cls[i] = a[3 * m.k + 2];
    P.ps[i] = row[m.pair] ? row[m.pair][m.k] : 0; P.al[i] = row.al; P.t[i] = row.t;
  });
  return P;
}
function hEval(P, rule, p) {
  const T = { n: P.n, ok: 0, mis: 0, handed: 0, present: 0, hp: 0 };
  for (let i = 0; i < P.n; i += 1) {
    const al = P.al[i];
    const paired = al === 0 || al === 1 || al === 3;
    const s = P.s[i];
    let o; // 0 綁對、1 錯綁、2 交給人
    if (rule === 'gate') o = paired && P.ps[i] >= p.g ? (al === 0 ? 0 : 1) : 2;
    else if (rule === 'gate+scorer') {
      if (paired && P.ps[i] >= p.g) o = al === 0 ? 0 : 1;
      else o = s >= p.S && P.mg[i] >= p.M ? (P.cls[i] === 0 ? 0 : 1) : 2;
    } else if (paired && P.ps[i] >= s && s > 0 && s >= p.g) o = al === 0 ? 0 : 1;   // agree：兩種做法挑同一個元素
    else if (!paired && s >= p.S && P.mg[i] >= p.M) o = P.cls[i] === 0 ? 0 : 1;      // 樹比對沒對到時才單獨用評分
    else o = 2;                                                                       // 兩者挑的不同就交給人
    if (o === 0) T.ok += 1; else if (o === 1) T.mis += 1; else T.handed += 1;
    if (P.t[i]) { T.present += 1; if (o === 2) T.hp += 1; }
  }
  return T;
}
const hTally = (list, m, rule, p) => hEval(prep(list, m), rule, p);
function hBest(m, rule) {
  let pick = null;
  const P = prep(calib, m);
  const Ss = rule === 'gate' ? [0] : [600, 700, 800, 850, 900, 950, 1001];
  const Ms = rule === 'gate' ? [0] : [0, 20, 50, 100, 150, 200, 300];
  for (let g = 0; g <= 1000; g += 50) for (const S of Ss) for (const Mg of Ms) {
    const T = hEval(P, rule, { g, S, M: Mg });
    if (T.mis / T.n > CAP) continue;
    if (!pick || T.ok > pick.T.ok) pick = { p: { g, S, M: Mg }, T };
  }
  return pick;
}
console.log('\n-- 樹比對與定位點評分合用（門檻在偶數那一半挑，數字是奇數那一半）--');
console.log('  gate：樹比對挑的元素，評分達到把關分數才綁定');
console.log('  gate+scorer：同上；沒過的再單獨用評分（分數與領先差距）');
console.log('  agree：樹比對與評分挑同一個元素才綁定；樹比對沒對到時才單獨用評分；兩者挑的不同就交給人');
console.log(`${pad('評分用的設定', 18)}${pad('規則', 14)}${pad('把關 / 分數 / 領先', 22)}${pad('綁對', 9)}${pad('錯綁', 9)}${pad('交給人', 9)}還在卻交給人`);
const HY = [];
for (const name of [...new Set(['spec-renorm', 'context-blend', 'soft-25-ctx', BEST])]) {
  const m = M[name];
  if (!m.pair) continue;
  for (const rule of ['gate', 'gate+scorer', 'agree']) {
    const b = hBest(m, rule);
    if (!b) { console.log(`${pad(name, 18)}${pad(rule, 14)}沒有符合上限的門檻`); continue; }
    const T = hTally(valid, m, rule, b.p);
    HY.push({ name, rule, p: b.p, T });
    const ptxt = rule === 'gate' ? (b.p.g / 1000).toFixed(2) : `${(b.p.g / 1000).toFixed(2)} / ${b.p.S > 1000 ? '不用' : (b.p.S / 1000).toFixed(2)} / ${(b.p.M / 1000).toFixed(2)}`;
    console.log(`${pad(name, 18)}${pad(rule, 14)}${pad(ptxt, 22)}${pad(pct(T.ok, T.n, 1), 9)}${pad(pct(T.mis, T.n), 9)}${pad(pct(T.handed, T.n, 1), 9)}${pct(T.hp, T.present, 1)}`);
  }
}
const hb = HY.filter((h) => h.T.mis / h.T.n <= CAP * 1.2).sort((a, b) => b.T.ok - a.T.ok)[0];
if (hb) {
  console.log(`\n-- 合用裡最好的一組（${hb.name}、${hb.rule}）在各情境的結果，只用驗證的那一半 --`);
  console.log(`${pad('情境', W)}${pad('次數', 8)}${pad('綁對', 9)}${pad('錯綁', 9)}${pad('交給人', 9)}還在卻交給人`);
  for (let i = 0; i < REG.length; i += 1) {
    const l = rows.filter((r) => r.r === i && r.d % 2 === 1);
    if (!l.length) continue;
    const T = hTally(l, M[hb.name], hb.rule, hb.p);
    console.log(`${pad(REG_NAMES[REG[i]], W)}${pad(T.n, 8)}${pad(pct(T.ok, T.n, 1), 9)}${pad(pct(T.mis, T.n), 9)}${pad(pct(T.handed, T.n, 1), 9)}${pct(T.hp, T.present, 1)}`);
  }
  console.log('各類元素：');
  for (let i = 0; i < CATS.length; i += 1) { const T = hTally(valid.filter((r) => r.c === i), M[hb.name], hb.rule, hb.p); console.log(`${pad(CAT_NAMES[CATS[i]], W)}${pad(T.n, 8)}${pad(pct(T.ok, T.n, 1), 9)}${pad(pct(T.mis, T.n), 9)}${pad(pct(T.handed, T.n, 1), 9)}${pct(T.hp, T.present, 1)}`); }
}

console.log('\n-- 取整數的門檻，在驗證的那一半各是多少 --');
console.log(`${pad('評分用的設定', 16)}${pad('單獨用評分', 14)}${pad('綁對', 8)}${pad('錯綁', 8)}${pad('交給人', 9)}| ${pad('兩者挑同一個才綁', 20)}${pad('綁對', 8)}${pad('錯綁', 8)}${pad('交給人', 9)}還在卻交給人`);
for (const name of ['spec-renorm', 'renorm-ctx', 'context-blend']) {
  for (const [S, Mg] of [[800, 50], [850, 50], [850, 100], [900, 50], [900, 100]]) {
    const th = { S, M: Mg, A: 600 };
    const T = tally(valid, M[name], th);
    const H = hTally(valid, M[name], 'agree', { g: 500, S, M: Mg });
    console.log(`${pad(name, 16)}${pad(th2(th), 14)}${pad(pct(T.ok, T.n, 1), 8)}${pad(pct(T.mis, T.n), 8)}${pad(pct(T.amb + T.nf, T.n, 1), 9)}| ${pad(`把關 0.50，${th2(th)}`, 20)}${pad(pct(H.ok, H.n, 1), 8)}${pad(pct(H.mis, H.n), 8)}${pad(pct(H.handed, H.n, 1), 9)}${pct(H.hp, H.present, 1)}`);
  }
}

// 建議採用的那一組：context-blend、分數 0.85、領先 0.05；與樹比對合用時把關分數 0.50
const REC = { name: 'context-blend', th: { S: 850, M: 50, A: 600 }, p: { g: 500, S: 850, M: 50 } };
console.log(`\n== 建議的設定（${REC.name}，分數 0.85、領先 0.05；合用時把關 0.50）在各情境的結果，只用驗證的那一半 ==`);
console.log(`${pad('情境', W)}${pad('次數', 8)}${pad('單獨：綁對', 12)}${pad('錯綁', 8)}${pad('交給人', 9)}| ${pad('合用：綁對', 12)}${pad('錯綁', 8)}${pad('交給人', 9)}還在卻交給人`);
const recLine = (label, l) => { const T = tally(l, M[REC.name], REC.th); const H = hTally(l, M[REC.name], 'agree', REC.p); return `${pad(label, W)}${pad(T.n, 8)}${pad(pct(T.ok, T.n, 1), 12)}${pad(pct(T.mis, T.n), 8)}${pad(pct(T.amb + T.nf, T.n, 1), 9)}| ${pad(pct(H.ok, H.n, 1), 12)}${pad(pct(H.mis, H.n), 8)}${pad(pct(H.handed, H.n, 1), 9)}${pct(H.hp, H.present, 1)}`; };
for (let i = 0; i < REG.length; i += 1) { const l = rows.filter((r) => r.r === i && r.d % 2 === 1); if (l.length) console.log(recLine(REG_NAMES[REG[i]], l)); }
console.log(recLine('合計（不含刁難情境）', valid));
console.log('各類元素：');
for (let i = 0; i < CATS.length; i += 1) console.log(recLine(CAT_NAMES[CATS[i]], valid.filter((r) => r.c === i)));
{
  const P = prep(valid, M[REC.name]);
  let disagree = 0; let disagreeTruthTop = 0; let disagreeTruthPair = 0; let unpaired = 0;
  for (let i = 0; i < P.n; i += 1) {
    const paired = P.al[i] === 0 || P.al[i] === 1 || P.al[i] === 3;
    if (!paired) { unpaired += 1; continue; }
    if (!(P.ps[i] >= P.s[i] && P.s[i] > 0)) { disagree += 1; if (P.cls[i] === 0) disagreeTruthTop += 1; if (P.al[i] === 0) disagreeTruthPair += 1; }
  }
  console.log(`樹比對有對到、但與評分的第一名不是同一個元素：${disagree} 次（${pct(disagree, P.n)}）；其中評分對 ${disagreeTruthTop} 次、樹比對對 ${disagreeTruthPair} 次。樹比對沒對到：${unpaired} 次（${pct(unpaired, P.n)}）`);
  const perDeck2 = new Map();
  valid.forEach((r, i) => { if (!perDeck2.has(r.d)) perDeck2.set(r.d, { n: 0, mis: 0 }); const x = perDeck2.get(r.d); x.n += 1; const al = P.al[i]; const paired = al === 0 || al === 1 || al === 3; let bad = false; if (paired && P.ps[i] >= P.s[i] && P.s[i] >= REC.p.g) bad = al !== 0; else if (!paired && P.s[i] >= REC.p.S && P.mg[i] >= REC.p.M) bad = P.cls[i] !== 0; if (bad) x.mis += 1; });
  const rs = [...perDeck2.values()].map((x) => x.mis / x.n).sort((a, b) => a - b);
  console.log(`合用時以投影片為單位的錯綁率：${rs.filter((x) => x === 0).length}/${rs.length} 份是 0；中位數 ${pct(rs[rs.length >> 1], 1)}；第 90 百分位 ${pct(rs[Math.floor(rs.length * 0.9)], 1)}；最高 ${pct(rs[rs.length - 1], 1)}`);
}

console.log('\n-- 樹比對沒對到的定位點怎麼辦（context-blend、合用、把關 0.50；驗證的那一半）--');
console.log(`${pad('做法', 34)}${pad('綁對', 9)}${pad('錯綁', 9)}${pad('交給人', 9)}${pad('還在卻交給人', 14)}${pad('移除目標：錯綁', 16)}重度重新產生：錯綁`);
for (const [label, S, Mg] of [['一律交給人', 1001, 0], ['單獨用評分 0.85 / 0.05', 850, 50], ['單獨用評分 0.90 / 0.10', 900, 100], ['單獨用評分 0.95 / 0.15', 950, 150]]) {
  const p = { g: 500, S, M: Mg };
  const T = hTally(valid, M[REC.name], 'agree', p);
  const a = hTally(valid.filter((r) => REG[r.r] === 'remove-targets'), M[REC.name], 'agree', p);
  const b = hTally(valid.filter((r) => REG[r.r] === 'regen-heavy'), M[REC.name], 'agree', p);
  console.log(`${pad(label, 34)}${pad(pct(T.ok, T.n, 1), 9)}${pad(pct(T.mis, T.n), 9)}${pad(pct(T.handed, T.n, 1), 9)}${pad(pct(T.hp, T.present, 1), 14)}${pad(pct(a.mis, a.n), 16)}${pct(b.mis, b.n)}`);
}

console.log('\n-- 合用、樹比對沒對到一律交給人（定義檔的預設）：各情境與各類元素，驗證的那一半 --');
console.log(`${pad('情境或元素', W)}${pad('次數', 8)}${pad('綁對', 9)}${pad('錯綁', 9)}${pad('交給人', 9)}還在卻交給人`);
{
  const p = { g: 500, S: 1001, M: 0 };
  const row = (label, l) => { const H = hTally(l, M[REC.name], 'agree', p); return `${pad(label, W)}${pad(H.n, 8)}${pad(pct(H.ok, H.n, 1), 9)}${pad(pct(H.mis, H.n), 9)}${pad(pct(H.handed, H.n, 1), 9)}${pct(H.hp, H.present, 1)}`; };
  for (let i = 0; i < REG.length; i += 1) { const l = rows.filter((r) => r.r === i && r.d % 2 === 1); if (l.length) console.log(row(REG_NAMES[REG[i]], l)); }
  console.log(row('合計（不含刁難情境）', valid));
  for (let i = 0; i < CATS.length; i += 1) console.log(row(CAT_NAMES[CATS[i]], valid.filter((r) => r.c === i)));
}

// ───────────────────────── 7. 耗時 ─────────────────────────

console.log('\n== 7. 耗時與候選數 ==');
const ms = runs.filter((r) => r.msAnchors !== undefined);
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const perAnchor = ms.map((r) => r.msAnchors / Math.max(1, (decks.get(r.d) || {}).anchors || 1));
console.log(`每個定位點在一個新版裡解析（毫秒；含 ${CONFIGS.length + SOFT.length} 組設定與 ${VARIANTS.length} 種做法，而且候選涵蓋整份文件，所以比實際使用慢）：中位數 ${q(perAnchor, 0.5).toFixed(2)}、第 95 百分位 ${q(perAnchor, 0.95).toFixed(2)}、最大 ${Math.max(...perAnchor).toFixed(1)}`);
console.log(`選定一頁之後的候選數：中位數 ${q(rows.map((r) => r.n), 0.5)}、第 95 百分位 ${q(rows.map((r) => r.n), 0.95)}、最大 ${rows.reduce((mx, r) => Math.max(mx, r.n), 0)}`);
