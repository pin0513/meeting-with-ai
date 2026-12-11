// 彙總補量測（三種狀態、接近 10 萬字元的投影片、Haiku 的回答品質）。
//   node summarize-b.mjs [--state out/b-state.ndjson] [--quality out/b-quality.ndjson] [--judge out/b-judge.ndjson]
//
// 三種狀態的判定：
//   預期 found      有答案的基本題。填 near 算「過度保守」（連結還在）；填 not_found 算漏掉。
//   預期 near       題目的前提錯了或名稱打錯。填 found 時再看回答有沒有指出哪裡不一致。
//   預期 not_found  整份都沒有。填 found 或 near 而且附了出處，算「把沒有的說成有」。
//   兩可            投影片有預算但沒有標年份；near 與 not_found 都算對。

import fs from 'node:fs';
import { DECKS, TYPE_NAMES } from './lib/deck.mjs';
import { loadDeck, normalizeLoose } from './lib/engine.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stateAll = read(arg('state', 'out/b-state.ndjson'));
const qualityAll = read(arg('quality', 'out/b-quality.ndjson'));
const judge = read(arg('judge', 'out/b-judge.ndjson'));
const ARM = { outline: '大綱＋讀單頁', search: '用工具讀（含搜尋）', fulltext: '整份文字放進開場' };
const short = (m) => m.replace('claude-', '');
const pct = (a, b, d = 0) => (b ? `${((100 * a) / b).toFixed(d)}%` : '—');
const pad = (v, n) => { const s = String(v); const wide = (s.match(/[^\x00-\xff]/g) || []).length; return s + ' '.repeat(Math.max(1, n - s.length - wide)); };
const qt = (xs, p) => { const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const sec = (ms) => (ms / 1000).toFixed(1);
const norm = (s) => String(s || '').replace(/[\s,，]/g, '');
const groupsOf = (rows) => { const m = new Map(); for (const r of rows) { const k = `${r.model}|${r.arm}|${r.deck}`; if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return [...m.entries()].map(([k, list]) => ({ key: k, model: list[0].model, arm: list[0].arm, deck: list[0].deck, list })); };
const label = (g) => `${pad(short(g.model), 12)}${pad(ARM[g.arm], 20)}${pad(g.deck, 4)}`;

const rows = stateAll.filter((r) => !r.meta);
const kicks = [...stateAll, ...qualityAll].filter((r) => r.meta === 'kickoff');
for (const d of [...stateAll, ...qualityAll].filter((r) => r.meta === 'deck').filter((d, i, a) => a.findIndex((x) => x.deck === d.deck) === i)) console.log(`投影片 ${d.deck}：${d.pages} 頁，文字 ${d.textChars} 字元`);
console.log(`三種狀態的提問共 ${rows.length} 次；沒有送出回答 ${rows.filter((r) => !r.answered).length} 次；執行錯誤 ${rows.filter((r) => r.error).length} 次；結束狀態不是 success ${rows.filter((r) => r.subtype !== 'success').length} 次`);

const hit = (r) => r.truth.length > 0 && r.truth.every((p) => r.refs.some((x) => x.page === p));
const fixed = (r) => r.fix.length > 0 && r.fix.every((f) => norm(r.answer).includes(norm(f)));
const okStatus = (r) => (r.expectStatus === 'either' ? r.status === 'near' || r.status === 'not_found' : r.status === r.expectStatus);

console.log('\n== 1. 預期的狀態 × AI 填的狀態 ==');
const EXP = ['found', 'near', 'either', 'not_found'];
const EXP_NAME = { found: '預期 found', near: '預期 near', either: '兩可', not_found: '預期 not_found' };
function matrix(list, title) {
  console.log(`\n${title}（${list.length} 次，狀態填對 ${pct(list.filter(okStatus).length, list.length, 1)}）`);
  console.log(`${pad('', 18)}${pad('題數', 6)}${pad('found', 8)}${pad('near', 8)}${pad('not_found', 11)}${pad('沒回答', 8)}頁對`);
  for (const e of EXP) {
    const l = list.filter((r) => r.expectStatus === e);
    if (!l.length) continue;
    const c = (s) => l.filter((r) => r.status === s).length;
    const withPages = l.filter((r) => r.truth.length);
    console.log(`${pad(EXP_NAME[e], 18)}${pad(l.length, 6)}${pad(c('found'), 8)}${pad(c('near'), 8)}${pad(c('not_found'), 11)}${pad(l.filter((r) => !r.answered).length, 8)}${withPages.length ? `${withPages.filter(hit).length}/${withPages.length}` : '—'}`);
  }
}
const gs = groupsOf(rows);
for (const g of gs) matrix(g.list, `${short(g.model)}｜${ARM[g.arm]}｜投影片 ${g.deck}`);
const haikuInline = rows.filter((r) => r.model.includes('haiku') && r.arm === 'fulltext');
if (haikuInline.length) matrix(haikuInline, 'Haiku｜整份文字放進開場｜三份合計');

console.log('\n== 2. 分題型（Haiku，整份文字放進開場，三份合計）==');
console.log(`${pad('題型', 34)}${pad('預期', 11)}${pad('題數', 6)}${pad('found', 7)}${pad('near', 7)}${pad('not_found', 11)}${pad('頁對', 8)}${pad('答案正確', 10)}指出不一致`);
for (const t of Object.keys(TYPE_NAMES)) {
  const l = haikuInline.filter((r) => r.type === t);
  if (!l.length) continue;
  const c = (s) => l.filter((r) => r.status === s).length;
  const wp = l.filter((r) => r.truth.length);
  const we = l.filter((r) => r.expect.length);
  const wf = l.filter((r) => r.fix.length);
  console.log(`${pad(TYPE_NAMES[t], 34)}${pad(l[0].expectStatus, 11)}${pad(l.length, 6)}${pad(c('found'), 7)}${pad(c('near'), 7)}${pad(c('not_found'), 11)}${pad(wp.length ? `${wp.filter(hit).length}/${wp.length}` : '—', 8)}${pad(we.length ? `${we.filter((r) => r.expect.every((e) => norm(r.answer).includes(norm(e)))).length}/${we.length}` : '—', 10)}${wf.length ? `${wf.filter(fixed).length}/${wf.length}` : '—'}`);
}

console.log('\n== 3. 會誤導人的錯誤 ==');
for (const g of [...gs, ...(haikuInline.length ? [{ model: 'claude-haiku-5-5', arm: 'fulltext', deck: '合計', list: haikuInline }] : [])]) {
  const l = g.list;
  const nf = l.filter((r) => r.expectStatus === 'not_found');
  const near = l.filter((r) => r.expectStatus === 'near');
  const found = l.filter((r) => r.expectStatus === 'found');
  console.log(`${label(g)}把沒有的說成有（附了出處）${nf.filter((r) => r.status !== 'not_found' && r.refs.length).length}/${nf.length}；前提錯了卻填 found ${near.filter((r) => r.status === 'found').length}/${near.length}，其中沒有指出不一致 ${near.filter((r) => r.status === 'found' && !fixed(r)).length}；前提錯了答成沒有 ${near.filter((r) => r.status === 'not_found').length}/${near.length}；有答案卻答成沒有 ${found.filter((r) => r.status === 'not_found').length}/${found.length}；有答案卻填 near（過度保守）${found.filter((r) => r.status === 'near').length}/${found.length}`);
}
console.log('\n明細（狀態沒填對的）：');
for (const r of rows.filter((x) => !okStatus(x))) console.log(`  ${pad(short(r.model), 11)}${pad(r.arm, 9)}${pad(r.deck, 3)}${pad(r.q, 14)}預期 ${r.expectStatus} → ${r.status}；出處 [${r.refs.map((x) => `${x.page}${x.verified ? '' : x.loose ? '(放寬才過)' : '(未核對)'}`).join(',')}]；正確的頁 [${r.truth.join(',')}]｜${String(r.answer || '').slice(0, 90)}`);

console.log('\n== 4. 出處的核對 ==');
for (const g of gs) {
  const refs = g.list.flatMap((r) => r.refs);
  console.log(`${label(g)}出處 ${refs.length} 個：逐字核對得到 ${refs.filter((x) => x.verified).length}（${pct(refs.filter((x) => x.verified).length, refs.length, 1)}）；不計較標點後核對得到 ${refs.filter((x) => x.loose).length}（${pct(refs.filter((x) => x.loose).length, refs.length, 1)}）`);
}

console.log('\n== 5. 時間與費用 ==');
console.log(`${pad('模型', 12)}${pad('做法', 20)}${pad('份', 4)}${pad('題數', 6)}${pad('出答案：中位數', 16)}${pad('第 90 百分位', 14)}${pad('最慢', 9)}${pad('每題費用', 10)}${pad('工具呼叫', 10)}每題讀快取的 token`);
for (const g of gs) {
  const l = g.list;
  const t = l.map((r) => r.answerMs ?? r.ms);
  console.log(`${label(g)}${pad(l.length, 6)}${pad(`${sec(qt(t, 0.5))} 秒`, 16)}${pad(`${sec(qt(t, 0.9))} 秒`, 14)}${pad(`${sec(qt(t, 1))} 秒`, 9)}${pad(`$${(l.reduce((s, r) => s + r.cost, 0) / l.length).toFixed(4)}`, 10)}${pad((l.reduce((s, r) => s + r.calls.length, 0) / l.length).toFixed(1), 10)}${Math.round(l.reduce((s, r) => s + ((r.usage && r.usage.cache_read_input_tokens) || 0), 0) / l.length)}`);
}
console.log('\n開場（每一批做一次）：');
console.log(`${pad('模型', 12)}${pad('做法', 20)}${pad('份', 4)}${pad('耗時', 10)}${pad('費用', 10)}${pad('寫入快取', 10)}${pad('讀快取', 10)}${pad('狀態', 10)}模型回報的 context 上限`);
for (const k of kicks) {
  const mu = k.modelUsage ? Object.values(k.modelUsage)[0] : null;
  console.log(`${label(k)}${pad(`${sec(k.ms)} 秒`, 10)}${pad(`$${k.cost.toFixed(4)}`, 10)}${pad(k.usage ? k.usage.cache_creation_input_tokens : '—', 10)}${pad(k.usage ? k.usage.cache_read_input_tokens : '—', 10)}${pad(k.error ? '錯誤' : k.subtype, 10)}${mu ? mu.contextWindow : '—'}${k.error ? `｜${k.error}` : ''}`);
}

// ---- 回答品質 ----
const qrows = qualityAll.filter((r) => !r.meta);
if (qrows.length) {
  console.log('\n== 6. 回答品質：機械檢查 ==');
  const engines = {};
  const eng = (id) => { if (!engines[id]) { const e = loadDeck(DECKS[id]().html); engines[id] = { e, loose: normalizeLoose(e.fullText()) }; } return engines[id]; };
  const strange = (r) => {
    const { loose } = eng(r.deck);
    const text = String(r.answer || '').replace(/第\s*\d+\s*頁/g, '').replace(/[Qq]\d/g, '');
    const nums = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]).filter((n) => n.length >= 2 || n.includes('.'));
    return nums.filter((n) => !loose.includes(normalizeLoose(n)) && !(r.calc && n === r.calc.diff));
  };
  console.log(`${pad('模型', 12)}${pad('份', 4)}${pad('題數', 6)}${pad('found', 7)}${pad('near', 7)}${pad('not_found', 11)}${pad('回答字數：中位數', 18)}${pad('最長', 7)}${pad('出處數', 8)}${pad('出處核對得到', 14)}${pad('差額算對', 10)}含投影片上沒有的數字`);
  for (const g of groupsOf(qrows)) {
    const l = g.list;
    const c = (s) => l.filter((r) => r.status === s).length;
    const refs = l.flatMap((r) => r.refs);
    const calc = l.filter((r) => r.calc);
    const len = l.map((r) => Array.from(String(r.answer || '')).length);
    console.log(`${pad(short(g.model), 12)}${pad(g.deck, 4)}${pad(l.length, 6)}${pad(c('found'), 7)}${pad(c('near'), 7)}${pad(c('not_found'), 11)}${pad(qt(len, 0.5), 18)}${pad(qt(len, 1), 7)}${pad((refs.length / l.length).toFixed(1), 8)}${pad(`${refs.filter((x) => x.loose).length}/${refs.length}`, 14)}${pad(calc.length ? `${calc.filter((r) => norm(r.answer).includes(r.calc.diff)).length}/${calc.length}` : '—', 10)}${l.filter((r) => strange(r).length).length} 則`);
  }
  console.log('\n含投影片上沒有的數字的回答（可能是自己算出來的，逐則看）：');
  for (const r of qrows) { const s = strange(r); if (s.length) console.log(`  ${pad(short(r.model), 11)}${pad(r.deck, 3)}${pad(r.q, 11)}[${s.join(', ')}]｜${String(r.answer).slice(0, 160)}`); }
  console.log('\n時間與費用：');
  for (const g of groupsOf(qrows)) { const t = g.list.map((r) => r.answerMs ?? r.ms); console.log(`${label(g)}出答案的中位數 ${sec(qt(t, 0.5))} 秒，第 90 百分位 ${sec(qt(t, 0.9))} 秒，每題 $${(g.list.reduce((s, r) => s + r.cost, 0) / g.list.length).toFixed(4)}`); }
}

if (judge.length) {
  console.log('\n== 7. 回答品質：盲測評審（同一題兩個回答，順序對調各評一次）==');
  const ok = judge.filter((j) => j.judged);
  const models = [...new Set(ok.flatMap((j) => [j.modelA, j.modelB]))].sort();
  console.log(`評審 ${judge.length} 次，有判定 ${ok.length} 次，費用 ${judge.reduce((s, j) => s + j.cost, 0).toFixed(2)} 美元`);
  console.log(`單次的偏好：${models.map((m) => `${short(m)} ${ok.filter((j) => j.prefer === m).length}`).join('、')}、分不出高下 ${ok.filter((j) => j.prefer === 'tie').length}`);
  console.log(`排在前面（A）的被選中 ${ok.filter((j) => j.prefer === j.modelA).length} 次，排在後面（B）的 ${ok.filter((j) => j.prefer === j.modelB).length} 次`);
  const byQ = new Map();
  for (const j of ok) { if (!byQ.has(j.q)) byQ.set(j.q, []); byQ.get(j.q).push(j); }
  const both = [...byQ.entries()].filter(([, l]) => l.length === 2);
  const verdictOf = (l) => (l[0].prefer === l[1].prefer ? l[0].prefer : 'split');
  console.log(`兩次都有判定的 ${both.length} 題：${models.map((m) => `兩次都選 ${short(m)} ${both.filter(([, l]) => verdictOf(l) === m).length} 題`).join('、')}、兩次都分不出高下 ${both.filter(([, l]) => verdictOf(l) === 'tie').length} 題、兩次不一致 ${both.filter(([, l]) => verdictOf(l) === 'split').length} 題`);
  console.log(`\n${pad('題型', 14)}${models.map((m) => pad(`兩次都選 ${short(m)}`, 24)).join('')}${pad('都分不出', 10)}不一致`);
  for (const t of ['explain', 'why', 'better', 'overall']) {
    const l = both.filter(([, x]) => x[0].type === t);
    console.log(`${pad(TYPE_NAMES[t], 14)}${models.map((m) => pad(l.filter(([, x]) => verdictOf(x) === m).length, 24)).join('')}${pad(l.filter(([, x]) => verdictOf(x) === 'tie').length, 10)}${l.filter(([, x]) => verdictOf(x) === 'split').length}`);
  }
  console.log('\n評審指出「投影片沒有、卻被說成事實」的內容：');
  for (const m of models) {
    const flagged = ok.filter((j) => j.unsupported[m] && j.unsupported[m].length);
    const qs = new Set(flagged.map((j) => j.q));
    const twice = [...qs].filter((q) => flagged.filter((j) => j.q === q).length === 2);
    console.log(`  ${short(m)}：${ok.length} 次評審裡被指出 ${flagged.length} 次，涉及 ${qs.size} 題，其中兩次都被指出 ${twice.length} 題；切題程度平均 ${(ok.reduce((s, j) => s + j.onPoint[m], 0) / ok.length).toFixed(2)}（滿分 3）`);
    for (const q of twice) console.log(`    ${pad(q, 11)}${flagged.find((j) => j.q === q).unsupported[m].join('；').slice(0, 200)}`);
  }
}
