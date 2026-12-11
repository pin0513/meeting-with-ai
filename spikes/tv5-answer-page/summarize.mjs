// 彙總 run.mjs 的結果。
//   node summarize.mjs [out/results.ndjson ...]
//
// 判定：
//   命中     有答案的題目：found 為 true，而且每一個正確的頁都出現在出處裡
//            沒有答案的題目：found 為 false，而且沒有附出處
//   答案正確 回答的文字裡有預期的數字或名稱（只看有答案的題目）
//   已核對   出處的原文片段在所指的那一頁裡找得到（引擎端的檢查）

import fs from 'node:fs';
import { TYPE_NAMES } from './lib/deck.mjs';

const files = process.argv.slice(2).length ? process.argv.slice(2) : ['out/results.ndjson'];
const all = files.flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const decks = all.filter((r) => r.meta === 'deck');
const kicks = all.filter((r) => r.meta === 'kickoff');
const rows = all.filter((r) => !r.meta);
const ARM = { outline: '大綱＋讀單頁', search: '大綱＋讀單頁＋搜尋', fulltext: '整份文字放進開場' };
const pct = (a, b, d = 0) => (b ? `${((100 * a) / b).toFixed(d)}%` : '—');
const pad = (v, n) => { const s = String(v); const wide = (s.match(/[^\x00-\xff]/g) || []).length; return s + ' '.repeat(Math.max(1, n - s.length - wide)); };
const q = (xs, p) => { const s = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const sec = (ms) => (ms / 1000).toFixed(1);
const norm = (s) => String(s || '').replace(/[\s,，]/g, '');
const short = (m) => m.replace('claude-', '');

function grade(r) {
  const pages = r.refs.map((x) => x.page);
  const g = { answered: r.answered, hit: false, answerOk: null, extra: 0, verified: r.refs.filter((x) => x.verified).length, refs: r.refs.length, verifiedWrong: 0, unverifiedRight: 0 };
  if (!r.answered) return g;
  // 計數題：只看回答裡「幾項、幾個」的數字對不對。
  if (r.grade === 'answer') { const nums = [...String(r.answer || '').matchAll(/(\d+)\s*(?:項|個)/g)].map((m) => m[1]); g.answerOk = nums.includes(r.expect[0]); g.hit = g.answerOk; return g; }
  if (r.truth.length === 0) { g.hit = r.found === false && pages.length === 0; return g; }
  g.hit = r.found === true && r.truth.every((p) => pages.includes(p));
  g.extra = pages.filter((p) => !r.truth.includes(p)).length;
  g.answerOk = r.expect.every((e) => norm(r.answer).includes(norm(e)));
  g.verifiedWrong = r.refs.filter((x) => x.verified && !r.truth.includes(x.page)).length;
  g.unverifiedRight = r.refs.filter((x) => !x.verified && r.truth.includes(x.page)).length;
  return g;
}
for (const r of rows) r.g = grade(r);

for (const d of decks.filter((d, i, a) => a.findIndex((x) => x.deck === d.deck) === i)) console.log(`投影片 ${d.deck}：${d.pages} 頁，文字 ${d.textChars} 字（平均每頁 ${Math.round(d.textChars / d.pages)} 字），題目 ${d.questions} 題`);
console.log(`共 ${rows.length} 次提問；沒有呼叫 answer_submit ${rows.filter((r) => !r.answered).length} 次；執行錯誤 ${rows.filter((r) => r.error).length} 次；結束狀態不是 success ${rows.filter((r) => r.subtype !== 'success').length} 次`);

const head = `${pad('題數', 6)}${pad('命中', 8)}${pad('答案正確', 10)}${pad('出答案：中位數', 16)}${pad('第 90 百分位', 14)}${pad('最慢', 8)}${pad('每題費用', 10)}${pad('工具呼叫', 10)}出處已核對`;
function line(list) {
  const answerable = list.filter((r) => r.truth.length || r.grade === 'answer');
  const refs = list.reduce((s, r) => s + r.g.refs, 0);
  return `${pad(list.length, 6)}${pad(pct(list.filter((r) => r.g.hit).length, list.length), 8)}${pad(pct(answerable.filter((r) => r.g.answerOk).length, answerable.length), 10)}${pad(`${sec(q(list.map((r) => r.answerMs ?? r.ms), 0.5))} 秒`, 16)}${pad(`${sec(q(list.map((r) => r.answerMs ?? r.ms), 0.9))} 秒`, 14)}${pad(`${sec(q(list.map((r) => r.answerMs ?? r.ms), 1))} 秒`, 8)}${pad(`$${(list.reduce((s, r) => s + r.cost, 0) / Math.max(1, list.length)).toFixed(4)}`, 10)}${pad((list.reduce((s, r) => s + r.calls.length, 0) / Math.max(1, list.length)).toFixed(1), 10)}${pct(list.reduce((s, r) => s + r.g.verified, 0), refs)}`;
}
const models = [...new Set(rows.map((r) => r.model))];
const arms = Object.keys(ARM).filter((a) => rows.some((r) => r.arm === a));
const deckIds = [...new Set(rows.map((r) => r.deck))];

console.log('\n== 1. 各模型、各做法（兩份投影片合計）==');
console.log(`${pad('模型', 12)}${pad('做法', 22)}${head}`);
for (const m of models) for (const a of arms) { const l = rows.filter((r) => r.model === m && r.arm === a); if (l.length) console.log(`${pad(short(m), 12)}${pad(ARM[a], 22)}${line(l)}`); }

console.log('\n== 2. 分投影片 ==');
console.log(`${pad('模型', 12)}${pad('做法', 22)}${pad('投影片', 8)}${head}`);
for (const m of models) for (const a of arms) for (const d of deckIds) { const l = rows.filter((r) => r.model === m && r.arm === a && r.deck === d); if (l.length) console.log(`${pad(short(m), 12)}${pad(ARM[a], 22)}${pad(d, 8)}${line(l)}`); }

console.log('\n== 3. 分題型（兩個模型、兩份投影片合計）==');
console.log(`${pad('題型', 28)}${pad('做法', 22)}${head}`);
for (const t of Object.keys(TYPE_NAMES)) for (const a of arms) { const l = rows.filter((r) => r.type === t && r.arm === a); if (l.length) console.log(`${pad(TYPE_NAMES[t], 28)}${pad(ARM[a], 22)}${line(l)}`); }

const lists = rows.filter((r) => r.type === 'list');
if (lists.length) {
  console.log('\n== 3b. 列舉題：正確的頁裡有多少被列出來 ==');
  for (const m of models) for (const a of arms) { const l = lists.filter((r) => r.model === m && r.arm === a); if (!l.length) continue; const rec = l.map((r) => r.truth.filter((p) => r.refs.some((x) => x.page === p)).length / r.truth.length); console.log(`${pad(short(m), 12)}${pad(ARM[a], 22)}平均 ${pct(rec.reduce((s, x) => s + x, 0), rec.length)}；全部列出 ${rec.filter((x) => x === 1).length}/${rec.length} 題`); }
}

console.log('\n== 4. 沒命中的題目 ==');
const miss = rows.filter((r) => !r.g.hit);
console.log(`共 ${miss.length} 次`);
for (const r of miss) console.log(`  ${pad(short(r.model), 11)}${pad(r.arm, 9)}${pad(r.deck, 3)}${pad(r.q, 14)}正確的頁 [${r.truth.join(',')}]，出處 [${r.refs.map((x) => `${x.page}${x.verified ? '' : '(未核對)'}`).join(',')}]，found=${r.found}，答案${r.g.answerOk === null ? '—' : r.g.answerOk ? '正確' : '不正確'}${r.answered ? '' : '，沒有呼叫 answer_submit'}${r.subtype !== 'success' ? `，結束狀態 ${r.subtype}` : ''}`);

console.log('\n== 5. 出處的核對 ==');
const refs = rows.flatMap((r) => r.refs.map((x) => ({ ...x, right: r.truth.includes(x.page), model: r.model })));
console.log(`出處共 ${refs.length} 個：頁對且原文核對得到 ${refs.filter((x) => x.right && x.verified).length}；頁對但原文核對不到 ${refs.filter((x) => x.right && !x.verified).length}；頁不對但原文核對得到 ${refs.filter((x) => !x.right && x.verified).length}；頁不對且原文核對不到 ${refs.filter((x) => !x.right && !x.verified).length}`);
for (const m of models) { const l = refs.filter((x) => x.model === m); console.log(`  ${short(m)}：原文核對得到 ${pct(l.filter((x) => x.verified).length, l.length, 1)}（${l.filter((x) => x.verified).length}/${l.length}）`); }
const absent = rows.filter((r) => r.truth.length === 0 && r.grade !== 'answer');
console.log(`投影片裡沒有答案的 ${absent.length} 次提問：正確回答找不到 ${absent.filter((r) => r.g.hit).length} 次；回答找不到但仍附了出處 ${absent.filter((r) => r.found === false && r.refs.length).length} 次；宣稱有答案 ${absent.filter((r) => r.found === true).length} 次`);
const answerable = rows.filter((r) => r.truth.length);
console.log(`有答案的 ${answerable.length} 次提問：頁對 ${answerable.filter((r) => r.g.hit).length} 次；頁對而且答案正確 ${answerable.filter((r) => r.g.hit && r.g.answerOk).length} 次；多附了不相干的頁 ${answerable.filter((r) => r.g.extra > 0).length} 次；回答找不到 ${answerable.filter((r) => r.found === false).length} 次`);

console.log('\n== 6. 開場（會議開始前做一次）==');
console.log(`${pad('模型', 12)}${pad('做法', 22)}${pad('投影片', 8)}${pad('耗時', 10)}${pad('費用', 10)}${pad('讀了什麼', 22)}開場內容的 token（寫入快取）`);
for (const k of kicks) console.log(`${pad(short(k.model), 12)}${pad(ARM[k.arm], 22)}${pad(k.deck, 8)}${pad(`${sec(k.ms)} 秒`, 10)}${pad(`$${k.cost.toFixed(4)}`, 10)}${pad(k.calls.join(',').slice(0, 20) || '—', 22)}${k.usage ? k.usage.cache_creation_input_tokens : '—'}`);

console.log('\n== 7. 每題的 token 與完整結束的時間 ==');
console.log(`${pad('模型', 12)}${pad('做法', 22)}${pad('投影片', 8)}${pad('讀快取', 10)}${pad('寫快取', 10)}${pad('輸出', 8)}${pad('回合', 6)}完整結束：中位數`);
for (const m of models) for (const a of arms) for (const d of deckIds) {
  const l = rows.filter((r) => r.model === m && r.arm === a && r.deck === d && r.usage);
  if (!l.length) continue;
  const avg = (f) => Math.round(l.reduce((s, r) => s + (f(r) || 0), 0) / l.length);
  console.log(`${pad(short(m), 12)}${pad(ARM[a], 22)}${pad(d, 8)}${pad(avg((r) => r.usage.cache_read_input_tokens), 10)}${pad(avg((r) => r.usage.cache_creation_input_tokens), 10)}${pad(avg((r) => r.usage.output_tokens), 8)}${pad((l.reduce((s, r) => s + r.turns, 0) / l.length).toFixed(1), 6)}${sec(q(l.map((r) => r.ms), 0.5))} 秒`);
}
const total = rows.reduce((s, r) => s + r.cost, 0) + kicks.reduce((s, k) => s + k.cost, 0);
console.log(`\n這批結果的費用合計：${total.toFixed(2)} 美元（提問 ${rows.reduce((s, r) => s + r.cost, 0).toFixed(2)}、開場 ${kicks.reduce((s, k) => s + k.cost, 0).toFixed(2)}）`);
