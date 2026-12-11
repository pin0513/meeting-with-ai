// 技術驗證 4 的第二部分：語料裡同一份報告的前後版本（<title> 相同、內容不同），拿舊版建定位點、到新版解析。
//
//   node real-pairs.mjs --corpus ../tv1-two-trees/out/corpus.txt --out out/pairs.ndjson [--S 0.85 --M 0.15]
//
// 真實的版本沒有標準答案。這裡用兩種替代的依據：
//   1. 內容獨一無二的元素：同一個標籤、同一段完整文字（至少 12 個字），在舊版與新版都剛好只有一個 → 視為同一個元素。
//   2. 定位點評分與樹比對是兩種互相獨立的做法，兩者挑的元素不同時，至少有一個是錯的。
// 語料只讀不寫。輸出只有編號與數字。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel } from '../tv3-draft-diff/lib/tree.mjs';
import { diffDraft } from '../tv3-draft-diff/lib/diff.mjs';
import { indexDoc, createAnchor, evaluate, textOf } from './lib/anchor.mjs';
import { mulberry32 } from './lib/regen.mjs';
import { CONFIGS, POLICY, VARIANTS, SOFT, SOFT_POLICY, CATS } from './lib/configs.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const CORPUS = path.resolve(arg('corpus', '../tv1-two-trees/out/corpus.txt'));
const OUT = path.resolve(arg('out', 'out/pairs.ndjson'));
const PER_CAT = Number(arg('per-cat', '30'));
const MAX_PAIRS = Number(arg('max-pairs', '80'));

const seen = new Set();
const files = [];
for (const line of fs.readFileSync(CORPUS, 'utf8').split('\n')) {
  const file = line.split('\t')[1];
  if (!file || !fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const sha = createHash('sha256').update(src).digest('hex');
  if (seen.has(sha)) continue;
  seen.add(sha);
  const title = ((src.match(/<title[^>]*>([^<]*)</i) || [])[1] || '').trim();
  files.push({ sha, file, title, mtime: fs.statSync(file).mtimeMs });
}
const groups = new Map();
for (const f of files) { if (!f.title) continue; if (!groups.has(f.title)) groups.set(f.title, []); groups.get(f.title).push(f); }
const pairs = [];
[...groups.values()].filter((g) => g.length > 1).sort((a, b) => (a[0].sha < b[0].sha ? -1 : 1)).forEach((g, gi) => {
  g.sort((a, b) => a.mtime - b.mtime || (a.sha < b.sha ? -1 : 1));
  for (let i = 0; i + 1 < g.length; i += 1) pairs.push({ group: gi, old: g[i], next: g[i + 1] });
});

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'br', 'wbr', 'link', 'meta', 'base', 'title', 'head', 'html', 'body', 'source', 'track', 'param', 'col', 'colgroup']);
function category(ctx, el) {
  if (el.ns && el.tag !== 'svg') return 'svg';
  if (/^h[1-6]$/.test(el.tag)) return 'heading';
  if (el.tag === 'td' || el.tag === 'th') return 'cell';
  if (el.tag === 'li') return 'item';
  if (textOf(ctx, el).empty) return 'notext';
  return el.children.some((c) => c.kind === 'el') ? 'block' : 'leaf';
}
const eligible = (el) => !SKIP_TAGS.has(el.tag) && el.scopeRoot !== el;
const key = (ctx, el) => { const t = textOf(ctx, el); return t.s.length >= 12 ? `${el.tag}|${t.full}` : null; };
function uniqueByKey(ctx) {
  const m = new Map();
  for (const el of ctx.els) { if (!eligible(el)) continue; const k = key(ctx, el); if (!k) continue; m.set(k, m.has(k) ? null : el); }
  return m;
}
function identityMap(match) {
  const map = new Map();
  const both = (a, b) => { map.set(a, b); if (a.children) for (let i = 0; i < a.children.length; i += 1) both(a.children[i], b.children[i]); };
  for (const [a, b] of match) { if (a.hash === b.hash) both(a, b); else map.set(a, b); }
  return map;
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const fd = fs.openSync(OUT, 'w');
const emit = (row) => fs.writeSync(fd, `${JSON.stringify(row)}\n`);
const q = (x) => Math.round(x * 1000);
const byName = (list, name) => list.find((c) => c.name === name);
const docs = byName(VARIANTS, 'docs-renorm');
// 要比較的做法：[名稱, 設定, 找範圍的做法]
const METHODS = [
  ['docs-renorm', CONFIGS[docs.config], docs.policy],
  ['spec-renorm', byName(CONFIGS, 'spec-renorm'), POLICY],
  ['context-blend', byName(CONFIGS, 'context-blend'), POLICY],
  ['soft-25', byName(SOFT, 'soft-25'), SOFT_POLICY],
  ['soft-25-ctx', byName(SOFT, 'soft-25-ctx'), SOFT_POLICY],
  ['soft-35-ctx', byName(SOFT, 'soft-35-ctx'), SOFT_POLICY],
];

emit({ meta: 0, methods: METHODS.map((m) => m[0]) });
let done = 0;
for (const [pi, p] of pairs.slice(0, MAX_PAIRS).entries()) {
  try {
    const srcA = fs.readFileSync(p.old.file, 'utf8');
    const srcB = fs.readFileSync(p.next.file, 'utf8');
    const base = buildModel(srcA);
    const res = diffDraft(srcA, srcB, base);
    const ctxA = indexDoc(base);
    const ctxB = indexDoc(res.draft);
    const idmap = identityMap(res.match);
    const uA = uniqueByKey(ctxA);
    const uB = uniqueByKey(ctxB);
    const rng = mulberry32(parseInt(p.old.sha.slice(0, 8), 16));
    const pools = new Map(CATS.map((c) => [c, []]));
    for (const el of ctxA.els) if (eligible(el)) pools.get(category(ctxA, el)).push(el);
    let n = 0;
    for (const [cat, pool] of pools) {
      for (let i = pool.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      for (const el of pool.slice(0, PER_CAT)) {
        const a = createAnchor(ctxA, el);
        const k = key(ctxA, el);
        const truthEl = k && uA.get(k) === el && uB.get(k) ? uB.get(k) : null;
        const paired = idmap.get(el) || null;
        const cache = { memo: new Map(), vec: new Map() };
        const truthSet = new Set(truthEl ? [truthEl] : []);
        // 每種做法：[最高分, 領先, 第一名是不是依據的那個元素, 第一名是不是樹比對挑的元素, 樹比對挑的元素的分數]
        const X = [];
        let how = '';
        for (const [name, config, policy] of METHODS) {
          const ev = evaluate(a, ctxB, [config], policy, truthSet, paired, cache);
          const r = ev.results[0];
          if (name === 'spec-renorm') how = ev.scope.how;
          X.push(q(r.s), q(r.m), truthEl ? (r.top === truthEl ? 1 : 0) : -1, paired && r.top === paired ? 1 : 0, ev.extra ? q(ev.extra[0]) : 0);
        }
        emit({ p: pi, g: p.group, c: cat, u: truthEl ? 1 : 0, alIsTruth: truthEl ? (paired === truthEl ? 1 : paired ? 0 : -1) : null, paired: paired && paired.t0 !== undefined && paired.tag === el.tag ? 1 : 0, X, scope: how });
        n += 1;
      }
    }
    emit({ p: pi, g: p.group, meta: 1, level: res.level, elsA: ctxA.els.length, elsB: ctxB.els.length, slidesA: ctxA.slides.length, slidesB: ctxB.slides.length, sameShare: Math.round((100 * [...idmap.keys()].filter((x) => x.kind === 'el').length) / Math.max(1, base.elCount)), anchors: n });
  } catch (e) { emit({ p: pi, g: p.group, meta: 1, error: e.message }); }
  done += 1;
  process.stderr.write(`${done}/${Math.min(pairs.length, MAX_PAIRS)}\n`);
}
fs.closeSync(fd);
process.stderr.write(`完成：${groups.size} 種標題裡有 ${[...groups.values()].filter((g) => g.length > 1).length} 組重複，共 ${pairs.length} 對前後版本\n`);
