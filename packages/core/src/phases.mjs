// 會議階段的轉換。階段清單來自事件目錄（specs/schemas/event-catalog.json 的 phases），
// 轉換關係依 docs/03-event-lifecycle.md 的狀態圖，由引擎主定。
export const TRANSITIONS = {
  setup: ['prepare'],
  prepare: ['ready'],
  ready: ['live'],
  live: ['paused', 'wrapup'],
  paused: ['live'],
  wrapup: ['review'],
  review: ['archived'],
  archived: [],
};

export function assertPhasesMatchCatalog(catalogPhases) {
  const mine = Object.keys(TRANSITIONS);
  const missing = catalogPhases.filter((p) => !mine.includes(p));
  const extra = mine.filter((p) => !catalogPhases.includes(p));
  if (missing.length || extra.length) {
    throw new Error(`階段轉換表與事件目錄不一致：缺 ${missing.join('、') || '無'}；多 ${extra.join('、') || '無'}`);
  }
}

export const canAdvance = (from, to) => (TRANSITIONS[from] || []).includes(to);

// 從 from 走到 to 的最短路徑（不含 from）。劇情腳本的 fixtures.meeting 用它把會議推進到指定階段。
export function pathTo(from, to) {
  const prev = { [from]: null };
  const q = [from];
  while (q.length) {
    const cur = q.shift();
    if (cur === to) break;
    for (const n of TRANSITIONS[cur] || []) if (!(n in prev)) { prev[n] = cur; q.push(n); }
  }
  if (!(to in prev)) return null;
  const out = [];
  for (let c = to; c !== from; c = prev[c]) out.unshift(c);
  return out;
}
