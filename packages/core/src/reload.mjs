// 對版（hot reload 的預演報告）：舊來源快照與新來源比對之後，逐筆決定標記與修訂怎麼處理（docs/06「Hot reload」）。
// 純函式：預演（不寫任何記錄）與確認載入（寫事實）用同一份計畫，兩者的結果因此一定相同。
//
// 標記：先做樹比對（treematch.mjs），再用定位點評分把關（anchor.mjs 的 rebindAnchor）。
//   rebound（重新綁定）、ambiguous（有多個候選，待安置）、orphaned（找不到，待安置）。
// 修訂（只看套用在舊版上的）：每個操作到新來源讀目標元素的值。
//   全部等於 before 或 after（至少一個等於 before）→ rebased（重新套用）；
//   全部等於 after → absorbed（新來源已經包含這個修改）；
//   有任何一個兩者皆非 → conflicted（並列三個值由人選）；
//   目標的標記沒有重新綁定 → orphaned（跟著標記進待安置，不套用）。
import { locateAnchor, rebindAnchor, resolveAnchor } from './anchor.mjs';
import { slidesOf } from './deck.mjs';
import { readOpValue, sameOpValue } from './revision.mjs';
import { matchTrees } from './treematch.mjs';

/**
 * @param {object} o
 * @param {object} o.oldDoc   舊來源快照（parseHtml）
 * @param {object} o.newDoc   新來源（parseHtml）
 * @param {object} o.profile  辨識規則
 * @param {object[]} o.marks  讀模型的標記（{ id, anchor, status }）
 * @param {object[]} o.revisions  讀模型的修訂（{ id, state, deck_rev, ops, anchors, summary }）
 * @param {number} o.fromRev
 * @param {number} o.toRev
 * @param {object} o.cfg      anchors.yaml
 */
export function planReload({ oldDoc, newDoc, profile, marks, revisions, fromRev, toRev, cfg }) {
  const tree = matchTrees(oldDoc, newDoc);
  const oldSlides = slidesOf(oldDoc, profile);
  const markRows = [];
  const counts = { marks: { total: 0, rebound: 0, ambiguous: 0, orphaned: 0 }, revisions: { total: 0, rebased: 0, absorbed: 0, conflicted: 0, orphaned: 0 } };
  const newAnchors = new Map(); // 標記 id → 新版上的定位點（只有 rebound 的）
  for (const m of marks) {
    counts.marks.total += 1;
    const oldEl = resolveAnchor(oldDoc, profile, m.anchor, oldSlides);
    // 舊來源裡解析不到（例如本來就在待安置）時沒有樹比對可用，只用評分
    const treeTarget = oldEl ? (tree.get(oldEl) ?? null) : undefined;
    const r = rebindAnchor({ doc: newDoc, profile, anchor: m.anchor, deckRev: toRev, cfg, treeTarget });
    counts.marks[r.status] += 1;
    if (r.status === 'rebound') newAnchors.set(m.id, r.anchor);
    markRows.push({
      id: m.id,
      text: m.anchor.target.text.exact,
      status: r.status,
      method: r.method,
      score: r.score,
      margin: r.margin,
      ...(r.anchor && { anchor: r.anchor, new_text: r.anchor.target.text.exact }),
      ...(r.candidates && { candidates: r.candidates }),
    });
  }
  const newSlides = slidesOf(newDoc, profile);
  const revRows = [];
  for (const r of revisions) {
    if (r.state !== 'applied' || r.deck_rev !== fromRev) continue;
    counts.revisions.total += 1;
    const row = { id: r.id, summary: r.summary, ops_count: r.ops.length };
    // 修訂自己帶的定位點（data.anchors）在 M3 不重新綁定：rev.rebased 沒有欄位可以帶新的定位點
    const missing = r.ops.filter((op) => !op.target || !newAnchors.has(op.target.anchor) || r.anchors.some((a) => a.id === op.target.anchor));
    if (missing.length) {
      counts.revisions.orphaned += 1;
      revRows.push({ ...row, decision: 'orphaned', reason: `目標的標記沒有重新綁定：${[...new Set(missing.map((op) => op.target?.anchor ?? '（無目標）'))].join('、')}` });
      continue;
    }
    const values = r.ops.map((op, i) => {
      const el = locateAnchor(newDoc, profile, newAnchors.get(op.target.anchor), newSlides);
      const source = el ? readOpValue(el, op) : null;
      return { op_index: i, op: op.op, before: op.before, after: op.after, source, isBefore: el ? sameOpValue(op, source, op.before) : false, isAfter: el ? sameOpValue(op, source, op.after) : false };
    });
    const conflicts = values.filter((v) => !v.isBefore && !v.isAfter);
    let decision;
    if (conflicts.length) decision = 'conflicted';
    else if (values.every((v) => v.isAfter)) decision = 'absorbed';
    else decision = 'rebased';
    counts.revisions[decision] += 1;
    revRows.push({
      ...row,
      decision,
      values: values.map(({ op_index, op, before, after, source }) => ({ op_index, op, before, after, source })),
      ...(conflicts.length && { conflicts: conflicts.map(({ op_index, before, after, source }) => ({ op_index, before, after, source })) }),
    });
  }
  return { from_rev: fromRev, to_rev: toRev, marks: markRows, revisions: revRows, counts };
}
