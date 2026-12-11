// 把回答品質的結果排成給人看的盲測樣本：同一題的兩個回答並排，不標是哪個模型寫的。
//   node pairs.mjs [--in out/b-quality.ndjson] [--deck M]
// 產生 out/b-quality-pairs.md（給人看）與 out/b-quality-key.json（對照表，看完再打開）。
// 投影片是合成的，所以內容可以留在結果裡；兩個檔都放在不進版控的 out/。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '../tv3-draft-diff/lib/mutate.mjs';
import { TYPE_NAMES } from './lib/deck.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const DECK = arg('deck', 'M');
const rows = fs.readFileSync(path.resolve(HERE, arg('in', 'out/b-quality.ndjson')), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !r.meta && r.deck === DECK && r.answered);
const models = [...new Set(rows.map((r) => r.model))].sort();
const rng = mulberry32(20261129);
const key = {};
const out = ['# 回答品質的盲測樣本', '', `投影片 ${DECK}（合成的）。每一題有兩個回答，分別由兩個模型寫的，順序是隨機的。`, '請在每一題的「我選」填 A、B 或「一樣」，全部看完再打開對照表 `b-quality-key.json`。', ''];
for (const q of [...new Set(rows.map((r) => r.q))]) {
  const a = rows.find((r) => r.q === q && r.model === models[0]);
  const b = rows.find((r) => r.q === q && r.model === models[1]);
  if (!a || !b) continue;
  const [x, y] = rng() < 0.5 ? [a, b] : [b, a];
  key[q] = { A: x.model, B: y.model };
  const show = (r) => `${r.answer}\n\n  狀態：${r.status}；引用的頁：${r.refs.map((v) => `${v.page}${v.loose ? '' : '（未核對）'}`).join('、') || '無'}`;
  out.push(`## ${q}（${TYPE_NAMES[a.type]}）`, '', `提問：${a.text}`, '', `- A：${show(x)}`, `- B：${show(y)}`, '', '我選：', '');
}
fs.writeFileSync(path.join(HERE, 'out', 'b-quality-pairs.md'), out.join('\n'));
fs.writeFileSync(path.join(HERE, 'out', 'b-quality-key.json'), JSON.stringify(key, null, 2));
process.stdout.write(`已產生 ${Object.keys(key).length} 題\n`);
