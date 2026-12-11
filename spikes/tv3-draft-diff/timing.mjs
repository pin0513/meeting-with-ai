// 單獨量最大的幾份投影片的處理時間（不與其他工作同時執行）。
//   node timing.mjs [取最大的幾份，預設 3]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { buildModel } from './lib/tree.mjs';
import { diffDraft, applyTextEdits } from './lib/diff.mjs';
import { prepare, MUT } from './lib/mutate.mjs';

const top = Number(process.argv[2] || 3);
const seen = new Set();
const decks = [];
for (const line of fs.readFileSync('../tv1-two-trees/out/corpus.txt', 'utf8').split('\n')) {
  const file = line.split('\t')[1];
  if (!file || !fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const sha = createHash('sha256').update(src).digest('hex');
  if (seen.has(sha)) continue;
  seen.add(sha);
  decks.push({ sha, src });
}
decks.sort((a, b) => b.src.length - a.src.length);
const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
for (const d of decks.slice(0, top)) {
  const t0 = performance.now();
  const base = buildModel(d.src);
  const baseMs = performance.now() - t0;
  const C = prepare(d.src, base, parseInt(d.sha.slice(0, 8), 16));
  console.log(`投影片 ${(d.src.length / 1048576).toFixed(2)} MB，${base.elCount} 個元素；解析起點 ${baseMs.toFixed(0)} ms`);
  for (const kind of ['text-leaf', 'multi', 'move-block', 'wrap-block']) {
    const parse = []; const diff = []; const total = [];
    let level = '';
    for (let k = 0; k < 5; k += 1) {
      C.taken = [];
      const m = MUT[kind](C, k);
      if (!m) break;
      const draft = applyTextEdits(d.src, m.edits);
      const t = performance.now();
      const res = diffDraft(d.src, draft, base);
      total.push(performance.now() - t);
      parse.push(res.ms.parse);
      diff.push(res.ms.diff);
      level = res.level;
    }
    if (total.length) console.log(`  ${kind.padEnd(12)} 解析草稿 ${med(parse).toFixed(0)} ms；比對 ${med(diff).toFixed(0)} ms；含兩種核對的總時間 中位數 ${med(total).toFixed(0)} ms、最大 ${Math.max(...total).toFixed(0)} ms（${level}）`);
  }
}
