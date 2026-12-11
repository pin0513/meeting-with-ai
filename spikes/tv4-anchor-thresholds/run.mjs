// 技術驗證 4：定位點門檻與權重的量測。
//
//   node run.mjs --corpus ../tv1-two-trees/out/corpus.txt --out out/rows.ndjson [--shard 0/8] [--limit N] [--only regimes] [--per-cat 30]
//
// 對每份投影片：抽樣一批元素建立定位點 → 模擬來源重新產生 → 在新版裡解析每個定位點 → 與標準答案比對。
// 同一個新版也用技術驗證 3 的樹比對算一次「這個元素對到誰」，當成替代做法一起量。
// 語料只讀不寫。輸出只有編號與數字，不含路徑與投影片內容。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel } from '../tv3-draft-diff/lib/tree.mjs';
import { diffDraft } from '../tv3-draft-diff/lib/diff.mjs';
import { instrument, hasGt, strip, copyGt } from './lib/gt.mjs';
import { indexDoc, createAnchor, evaluate, textOf } from './lib/anchor.mjs';
import { REGIMES, mulberry32 } from './lib/regen.mjs';
import { CONFIGS, POLICY, VARIANTS, SOFT, SOFT_POLICY, CATS } from './lib/configs.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const CORPUS = path.resolve(arg('corpus', '../tv1-two-trees/out/corpus.txt'));
const OUT = path.resolve(arg('out', 'out/rows.ndjson'));
const [SHARD, SHARDS] = arg('shard', '0/1').split('/').map(Number);
const LIMIT = Number(arg('limit', '0'));
const ONLY = arg('only', '');
const PER_CAT = Number(arg('per-cat', '30'));

const seen = new Set();
const decks = [];
for (const line of fs.readFileSync(CORPUS, 'utf8').split('\n')) {
  const file = line.split('\t')[1];
  if (!file || !fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const sha = createHash('sha256').update(src).digest('hex');
  if (seen.has(sha)) continue;
  seen.add(sha);
  decks.push({ sha, file, kind: line.split('\t')[0] });
}
decks.sort((a, b) => (a.sha < b.sha ? -1 : 1));
const mine = decks.map((d, i) => ({ ...d, idx: i })).filter((d) => d.idx % SHARDS === SHARD).slice(0, LIMIT || undefined);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const fd = fs.openSync(OUT, 'w');
const emit = (row) => fs.writeSync(fd, `${JSON.stringify(row)}\n`);
const regimes = ONLY ? ONLY.split(',') : Object.keys(REGIMES);
const q = (x) => Math.round(x * 1000);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'br', 'wbr', 'link', 'meta', 'base', 'title', 'head', 'html', 'body', 'source', 'track', 'param', 'col', 'colgroup']);

function category(ctx, el) {
  if (el.ns && el.tag !== 'svg') return 'svg';
  if (/^h[1-6]$/.test(el.tag)) return 'heading';
  if (el.tag === 'td' || el.tag === 'th') return 'cell';
  if (el.tag === 'li') return 'item';
  if (textOf(ctx, el).empty) return 'notext';
  return el.children.some((c) => c.kind === 'el') ? 'block' : 'leaf';
}

function sample(ctx, rng) {
  const pools = new Map(CATS.map((c) => [c, []]));
  for (const el of ctx.els) {
    if (SKIP_TAGS.has(el.tag) || !el.gt || el.scopeRoot === el) continue;
    if ((ctx.byGt.get(el.gt) || []).length !== 1) continue;
    pools.get(category(ctx, el)).push(el);
  }
  const out = [];
  for (const [cat, pool] of pools) {
    for (let i = pool.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    for (const el of pool.slice(0, PER_CAT)) out.push({ el, cat, pool: pool.length });
  }
  return out;
}

function identityMap(match) {
  const map = new Map();
  const both = (a, b) => { map.set(a, b); if (a.children) for (let i = 0; i < a.children.length; i += 1) both(a.children[i], b.children[i]); };
  for (const [a, b] of match) { if (a.hash === b.hash) both(a, b); else map.set(a, b); }
  return map;
}

function classify(top, rank, truth) {
  if (top && truth.has(top)) return 0;      // 第一名就是標準答案
  if (!truth.size) return 3;                // 目標已經不在新版裡
  return rank > 0 && rank <= 5 ? 1 : 2;     // 第一名是別的元素：標準答案在前五名 / 不在
}

let done = 0;
for (const d of mine) {
  const src0 = fs.readFileSync(d.file, 'utf8');
  const head = { d: d.idx };
  if (hasGt(src0)) { emit({ ...head, meta: 1, error: 'has-data-gt' }); continue; }
  let inst;
  let base;
  try {
    inst = instrument(src0);
    base = buildModel(src0);
    copyGt(buildModel(inst), base);
  } catch (e) { emit({ ...head, meta: 1, error: `prepare:${e.message}` }); continue; }
  const ctxB = indexDoc(base);
  const seed = parseInt(d.sha.slice(0, 8), 16);
  const picks = sample(ctxB, mulberry32(seed));
  const anchors = picks.map((p) => {
    const par = p.el.parent;
    const parOk = par && par.kind === 'el' && par.gt && par.scopeRoot !== par && par.tag !== 'body' && (ctxB.byGt.get(par.gt) || []).length === 1;
    return { ...p, a: createAnchor(ctxB, p.el), f: parOk ? createAnchor(ctxB, par) : null };
  });
  const rngR = mulberry32(seed ^ 0x5bd1e995);
  const removeGts = anchors.filter(() => rngR() < 0.15).map((x) => x.a.gt);
  const info = { posIds: ctxB.posIds, removeGts };
  emit({ ...head, meta: 1, corpus: d.kind, bytes: src0.length, els: ctxB.els.length, slides: ctxB.slides.length, how: ctxB.slideHow, pos: Boolean(ctxB.posIds), untitled: ctxB.slides.filter((s) => !s.title).length, dupTitle: ctxB.slides.length - new Set(ctxB.slides.map((s) => s.key)).size, anchors: anchors.length, pools: Object.fromEntries(CATS.map((c) => [c, (picks.find((p) => p.cat === c) || { pool: 0 }).pool])) });

  regimes.forEach((name, ri) => {
    const t0 = performance.now();
    let mutated;
    try { mutated = REGIMES[name](inst, mulberry32(seed + 7919 * (ri + 1)), info); } catch (e) { emit({ ...head, r: name, meta: 2, error: `mutate:${e.message}` }); return; }
    if (mutated === null || mutated === undefined || (name !== 'identity' && mutated === inst)) { emit({ ...head, r: name, meta: 2, skipped: true }); return; }
    try {
      const res = diffDraft(src0, strip(mutated), base);
      copyGt(buildModel(mutated), res.draft);
      const ctxN = indexDoc(res.draft);
      const idmap = identityMap(res.match);
      const t1 = performance.now();
      for (const x of anchors) {
        const truth = new Set(ctxN.byGt.get(x.a.gt) || []);
        const paired = idmap.get(x.el) || null;
        const cache = { memo: new Map(), vec: new Map() };
        const main = evaluate(x.a, ctxN, CONFIGS, POLICY, truth, paired, cache);
        const R = [];
        main.results.forEach((r) => R.push(q(r.s), q(r.m), classify(r.top, r.rank, truth)));
        const V = [];
        for (const v of VARIANTS) { const r = evaluate(x.a, ctxN, [CONFIGS[v.config]], v.policy, truth, null, cache).results[0]; V.push(q(r.s), q(r.m), classify(r.top, r.rank, truth)); }
        const softEv = evaluate(x.a, ctxN, SOFT, SOFT_POLICY, truth, paired, cache);
        const Q = [];
        softEv.results.forEach((r) => Q.push(q(r.s), q(r.m), classify(r.top, r.rank, truth)));
        let sc = 3;
        if (x.a.scope.kind === 'slide') {
          if (!main.scope.els.length) sc = 2;
          else if (!truth.size) sc = 4;
          else sc = [...truth].some((t) => main.scope.els.includes(t.scopeRoot)) ? (main.scope.els.length > 1 ? 5 : 0) : 1;
        }
        let F = null;
        let ft = 0;
        if (x.f) {
          const ftruth = new Set(ctxN.byGt.get(x.f.gt) || []);
          ft = ftruth.size ? 1 : 0;
          F = [];
          evaluate(x.f, ctxN, CONFIGS, POLICY, ftruth, null).results.forEach((r) => F.push(q(r.s), q(r.m), classify(r.top, r.rank, ftruth)));
        }
        let al;
        if (paired) al = truth.has(paired) ? 0 : truth.size ? 1 : 3;
        else al = truth.size ? 2 : 4;
        emit({ ...head, r: name, c: x.cat, k: x.a.scope.kind === 'slide' ? 0 : 1, t: truth.size ? 1 : 0, sc, n: main.candidates, R, V, Q, F, ft, al, as: main.extra ? main.extra.map(q) : null, qs: softEv.extra ? softEv.extra.map(q) : null });
      }
      emit({ ...head, r: name, meta: 2, level: res.level, slides: ctxN.slides.length, msDiff: Math.round(t1 - t0), msAnchors: Math.round(performance.now() - t1) });
    } catch (e) { emit({ ...head, r: name, meta: 2, error: `run:${e.message}` }); }
  });
  done += 1;
  process.stderr.write(`[${SHARD}/${SHARDS}] ${done}/${mine.length} 投影片 #${d.idx}（${Math.round(src0.length / 1024)} KB，${anchors.length} 個定位點）\n`);
}
fs.closeSync(fd);
process.stderr.write(`完成：${done} 份，全部語料 ${decks.length} 份\n`);
