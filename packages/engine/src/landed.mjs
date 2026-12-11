// 落地檔：從記錄檔重建出來的檔案（筆記、工作副本）。當機復原與 verify 都用同一份算法（I5）。
import path from 'node:path';
import {
  applyOps, canonicalJson, domainView, notesWithFiles, renderMinutes, renderNoteFile, replay, sha256,
} from '../../core/src/index.mjs';

// 回傳 Map(相對路徑 → 內容)。profile 是工作副本用的辨識規則（切頁與穩定屬性）。
export function expectedLanded({ fs, meetingDir, state, profile }) {
  const out = new Map();
  for (const n of notesWithFiles(state)) out.set(`notes/${n.id}.md`, renderNoteFile(n));
  // M4：會議記錄的條目（kind: minutes）投影成 minutes.md；沒有條目時不產生
  const minutes = renderMinutes(state);
  if (minutes !== null) out.set('minutes.md', minutes);
  if (state.deck) {
    const snapPath = path.join(meetingDir, state.deck.snapshot);
    const snap = fs.readText(snapPath);
    const want = state.deck.sha256 ?? state.deck.history[state.deck.history.length - 1].sha256;
    if (sha256(snap) !== want) throw new Error(`來源快照 ${state.deck.snapshot} 的雜湊與記錄的不同`);
    const anchors = Object.fromEntries(Object.values(state.marks).map((m) => [m.id, m.anchor]));
    const applied = Object.values(state.revisions)
      .filter((r) => r.state === 'applied' && r.deck_rev === state.deck.rev)
      .sort((a, b) => a.applied_seq - b.applied_seq);
    let html = snap;
    for (const r of applied) {
      for (const a of r.anchors) anchors[a.id] = a;
      html = applyOps(html, r.ops, { anchors, profile, baseHtml: snap });
    }
    out.set('work/deck.html', html);
  }
  return out;
}

// 比對磁碟上的落地檔與重建結果。notes/ 底下多出來的檔也算不一致。
export function compareLanded({ fs, meetingDir, expected }) {
  const mismatches = [];
  for (const [rel, content] of expected) {
    const p = path.join(meetingDir, rel);
    if (!fs.exists(p)) mismatches.push({ file: rel, problem: 'missing' });
    else if (fs.readText(p) !== content) mismatches.push({ file: rel, problem: 'different' });
  }
  for (const rel of fs.listFiles(path.join(meetingDir, 'notes'))) {
    if (!expected.has(`notes/${rel}`)) mismatches.push({ file: `notes/${rel}`, problem: 'unexpected' });
  }
  return mismatches;
}

export function digestOf(state, expected) {
  const files = [...expected.entries()].map(([rel, c]) => [rel, sha256(c)]).sort((a, b) => a[0].localeCompare(b[0]));
  return sha256(canonicalJson({ files, domain: domainView(state) }));
}

export { replay };
