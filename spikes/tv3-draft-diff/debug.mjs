// 除錯用：重跑指定的投影片與改法，只印結構資訊（標籤、屬性名、長度），不印內容。
//   node debug.mjs <deck 編號> <改法>
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { buildModel, firstDifference } from './lib/tree.mjs';
import { diffDraft, applyTextEdits, summarize } from './lib/diff.mjs';
import { prepare, MUT, ORDER } from './lib/mutate.mjs';

const [deckIdx, kind] = [Number(process.argv[2]), process.argv[3]];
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
decks.sort((a, b) => (a.sha < b.sha ? -1 : 1));
const { src, sha } = decks[deckIdx];
const base = buildModel(src);
const C = prepare(src, base, parseInt(sha.slice(0, 8), 16));
let m;
ORDER.forEach((k, i) => { C.taken = []; const r = MUT[k](C, i); if (k === kind) m = r; });
const draft = m.draft || applyTextEdits(src, m.edits);
const res = diffDraft(src, draft, base);
const s = summarize(res);
console.log('level', s.level, JSON.stringify(s.checks), JSON.stringify(s.sub), 'ws', s.ws, 'lost', s.lostEls);
const tagAt = (off) => { let best = null; const visit = (n) => { if (n.loc && n.loc.start <= off && off <= n.loc.end) { if (n.kind === 'el') best = n; (n.children || []).forEach(visit); } else if (!n.loc && n.children) n.children.forEach(visit); }; visit(base); return best; };
for (const e of m.edits || []) {
  const n = tagAt(e.start);
  const chain = []; for (let p = n; p && p.kind === 'el'; p = p.parent) chain.push(`${p.tag}${p.loc && p.loc.st ? '' : '(隱含)'}${p.loc && p.loc.st && !p.loc.et ? '(無結束標籤)' : ''}`);
  console.log('改動位置', e.start, '-', e.end, '新文字長度', e.text.length, '所在元素', chain.slice(0, 8).join(' < '));
  if (n && n.loc && n.loc.st) console.log('  起始標籤的屬性名：', [...n.attrs.keys()].map((k) => k.replace(/[^\x00-\x7f]+/g, "…")).join(','), '；來源裡的屬性位置鍵：', Object.keys(n.loc.attrs || {}).map((k) => k.replace(/[^\x00-\x7f]+/g, "…")).join(','), '；起始標籤長度', n.loc.st[1] - n.loc.st[0]);
}

if (res.fine) {
  console.log('細的操作：', res.fine.ops.map((o) => `${o.kind}${o.name ? `(${o.name})` : ''}${o.tag ? `<${o.tag}>` : ''}`).join(' '));
  console.log('細的修補：', res.fine.edits.map((e) => `[${e.start},${e.end})+${e.text.length}`).join(' '));
  console.log('退回時往上找的元素（起訖標籤 起點/草稿）：', res.chain.join(' > '));
  if (res.fine.patched) console.log('修補後與草稿副本的第一個差異：', firstDifference(buildModel(res.fine.patched), res.draft).replace(/[^\x00-\x7f]+/g, '…'));
}
