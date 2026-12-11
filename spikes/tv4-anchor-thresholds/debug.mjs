// 除錯用：重跑指定投影片與情境，只印結構與數字，不印內容。
//   node debug.mjs <投影片編號> <情境>
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { buildModel } from '../tv3-draft-diff/lib/tree.mjs';
import { diffDraft } from '../tv3-draft-diff/lib/diff.mjs';
import { instrument, strip, copyGt } from './lib/gt.mjs';
import { indexDoc, createAnchor, findScope } from './lib/anchor.mjs';
import { REGIMES, mulberry32 } from './lib/regen.mjs';
import { POLICY } from './lib/configs.mjs';

const [idx, regime] = [Number(process.argv[2]), process.argv[3]];
const seen = new Set(); const decks = [];
for (const line of fs.readFileSync('../tv1-two-trees/out/corpus.txt', 'utf8').split('\n')) {
  const file = line.split('\t')[1];
  if (!file || !fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const sha = createHash('sha256').update(src).digest('hex');
  if (seen.has(sha)) continue; seen.add(sha); decks.push({ sha, file });
}
decks.sort((a, b) => (a.sha < b.sha ? -1 : 1));
const d = decks[idx];
const src0 = fs.readFileSync(d.file, 'utf8');
const inst = instrument(src0);
const base = buildModel(src0); copyGt(buildModel(inst), base);
const ctxB = indexDoc(base);
const mask = (s) => (s === null ? '∅' : s.replace(/[^\x00-\x7f]/g, '字').replace(/[A-Za-z]/g, 'a'));
const desc = (ctx) => ctx.slides.map((s) => `${s.index}:${mask(s.domId)}:t${s.title.length}:${s.key.slice(0, 4)}:e${s.el.elCount}`).join(' ');
console.log('起點', ctxB.slideHow, 'pos', JSON.stringify(ctxB.posIds));
console.log(desc(ctxB));
const seed = parseInt(d.sha.slice(0, 8), 16);
const ri = Object.keys(REGIMES).indexOf(regime);
const mutated = REGIMES[regime](inst, mulberry32(seed + 7919 * (ri + 1)), { posIds: ctxB.posIds, removeGts: [] });
const res = diffDraft(src0, strip(mutated), base); copyGt(buildModel(mutated), res.draft);
const ctxN = indexDoc(res.draft);
console.log('新版', ctxN.slideHow, 'level', res.level);
console.log(desc(ctxN));
const tally = {};
for (const s of ctxB.slides) {
  const el = s.el.children.find((c) => c.kind === 'el' && c.gt);
  if (!el) continue;
  const a = createAnchor(ctxB, el);
  const sc = findScope(a, ctxN, POLICY);
  const truth = (ctxN.byGt.get(el.gt) || [])[0];
  const k = `${sc.how}:${!sc.el ? 'none' : truth && truth.scopeRoot === sc.el ? 'ok' : 'wrong'}`;
  tally[k] = (tally[k] || 0) + 1;
}
console.log(tally);
