// 技術驗證 3 的第一部分：以真實投影片為起點，模擬 AI 的各種改法，量測「差異轉成操作」的結果。
//
//   node run-corpus.mjs --corpus ../tv1-two-trees/out/corpus.txt --out out/corpus.ndjson [--shard 0/4] [--limit N]
//
// 語料只讀不寫。輸出只有編號與數字，不含路徑與投影片內容。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel } from './lib/tree.mjs';
import { diffDraft, summarize, applyTextEdits, applyOpsToTree, conflicts } from './lib/diff.mjs';
import { prepare, MUT, ORDER, textEdit } from './lib/mutate.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const CORPUS = path.resolve(arg('corpus', '../tv1-two-trees/out/corpus.txt'));
const OUT = path.resolve(arg('out', 'out/corpus.ndjson'));
const [SHARD, SHARDS] = arg('shard', '0/1').split('/').map(Number);
const LIMIT = Number(arg('limit', '0'));
const ONLY = arg('only', '');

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
const out = fs.createWriteStream(OUT);
const emit = (row) => out.write(`${JSON.stringify(row)}\n`);
const sumBytes = (edits) => edits.reduce((s, e) => s + (e.end - e.start) + e.text.length, 0);
const order = (ops) => [...ops.filter((o) => o.kind !== 'remove_node'), ...ops.filter((o) => o.kind === 'remove_node')];
const kinds = ONLY ? ONLY.split(',') : ORDER;

let done = 0;
for (const d of mine) {
  const src = fs.readFileSync(d.file, 'utf8');
  const t0 = performance.now();
  const base = buildModel(src);
  const baseMs = performance.now() - t0;
  const seed = parseInt(d.sha.slice(0, 8), 16);
  const head = { deck: d.idx, corpus: d.kind, bytes: src.length, els: base.elCount };
  const C = prepare(src, base, seed);

  kinds.forEach((kind, k) => {
    C.taken = [];
    let m;
    try { m = MUT[kind](C, k); } catch (e) { emit({ ...head, kind, error: `mutate:${e.message}` }); return; }
    if (!m) { emit({ ...head, kind, skipped: true }); return; }
    const draft = m.draft || applyTextEdits(src, m.edits);
    if (draft === null) { emit({ ...head, kind, error: 'mutate:overlap' }); return; }
    try {
      const t = performance.now();
      const res = diffDraft(src, draft, base);
      const total = performance.now() - t;
      emit({ ...head, kind, exp: m.exp, ideal: m.ideal, expFlags: m.flags, zero: m.zero, parts: m.parts, mutBytes: m.edits ? sumBytes(m.edits) : null, ...summarize(res), byteEqual: res.patched === draft, ms: { base: baseMs, parse: res.ms.parse, diff: res.ms.diff, total } });
    } catch (e) { emit({ ...head, kind, error: `diff:${e.message}` }); }
  });

  // ── 兩組各自從同一個起點出發的修改能不能合併（人改工作副本的同時，AI 改草稿副本）──
  try {
    C.taken = [];
    const h = MUT['text-leaf'](C, 'H');
    const a = h && MUT.multi(C, 'A');
    if (h && a) {
      const rh = diffDraft(src, applyTextEdits(src, h.edits), base, 'h');
      const ra = diffDraft(src, applyTextEdits(src, a.edits), base, 'a');
      const truth = buildModel(applyTextEdits(src, [...h.edits, ...a.edits])).hash;
      const merged = applyTextEdits(src, [...rh.edits, ...ra.edits]);
      let okOps = false;
      try { okOps = applyOpsToTree(base, order([...ra.ops, ...rh.ops])).hash === truth; } catch { okOps = false; }
      emit({ ...head, kind: 'merge:independent', conflicts: conflicts(base, rh.ops, ra.ops).length, okText: merged !== null && buildModel(merged).hash === truth, okOps, fine: rh.level === 'fine' && ra.level === 'fine' });

      const n = h.node;
      // 同一個元素的同一段文字，兩邊改成不同內容
      const r2 = diffDraft(src, applyTextEdits(src, [textEdit(C, n, '另一邊的改法')]), base, 'b');
      emit({ ...head, kind: 'merge:same-text', types: conflicts(base, rh.ops, r2.ops).map((c) => c.type) });
      // 一邊改文字，另一邊把包含它的元素整個移除
      const p = n.parent;
      if (p.kind === 'el' && p.loc && p.loc.st && p.loc.et && p.tag !== 'body' && p.tag !== 'html') {
        const r3 = diffDraft(src, applyTextEdits(src, [{ start: p.loc.start, end: p.loc.end, text: '' }]), base, 'c');
        emit({ ...head, kind: 'merge:removed-ancestor', types: conflicts(base, rh.ops, r3.ops).map((c) => c.type), fine: r3.level === 'fine' });
      }
      // 同一個元素，一邊改文字，另一邊加屬性：不算衝突，而且能合併
      const attrEdit = { start: n.loc.st[1] - 1, end: n.loc.st[1] - 1, text: ' data-mwai-b="1"' };
      if (C.src[n.loc.st[1] - 2] !== '/') {
        const r4 = diffDraft(src, applyTextEdits(src, [attrEdit]), base, 'd');
        const truth4 = buildModel(applyTextEdits(src, [...h.edits, attrEdit])).hash;
        const merged4 = applyTextEdits(src, [...rh.edits, ...r4.edits]);
        emit({ ...head, kind: 'merge:same-element-other-facet', conflicts: conflicts(base, rh.ops, r4.ops).length, okText: merged4 !== null && buildModel(merged4).hash === truth4, okOps: applyOpsToTree(base, order([...rh.ops, ...r4.ops])).hash === truth4 });
      }
    } else emit({ ...head, kind: 'merge:independent', skipped: true });
  } catch (e) { emit({ ...head, kind: 'merge:independent', error: e.message }); }

  done += 1;
  if (done % 10 === 0) process.stderr.write(`  ${done}/${mine.length}\n`);
}
out.end(() => process.stderr.write(`完成：${mine.length} 份，全部語料 ${decks.length} 份\n`));
