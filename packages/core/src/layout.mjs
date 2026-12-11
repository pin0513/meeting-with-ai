// 畫面版面（純計算）。無視窗外殼的畫面模型與 Electron 外殼用同一份算法：
// Electron 依這裡算出的矩形擺放投影片與側欄；無視窗外殼依同一組矩形判斷「不相交」。
//
// M2 的版面：投影片在左；右側由內到外是筆記抽屜、小助手；時間軸在下方。三者都「推開」投影片，不蓋在上面
// （docs/09「抽屜與時間軸用推開而不是覆蓋」）。小助手在 M2 也是推開的側欄，不是浮動視窗（與 docs/09 的差異，見 M2 報告）。
// 所以任何落在投影片區域內的元素，都不會與這些面板相交。

export const PANEL = Object.freeze({ assistant: 320, assistantCollapsed: 36, drawer: 340, timeline: 180 });

// M5：assistant.width 可放寬側欄（逐字稿模式要讀長段文字）；play 是純播放：側欄與抽屜都收掉，投影片佔滿視窗。
export function layoutPanels({ viewport, assistant = { collapsed: true }, drawerOpen = false, timelineOpen = false, fullscreen = false, play = false }) {
  const { w, h } = viewport;
  // 全螢幕播放時，小助手只剩一個點（縮成窄條），抽屜與時間軸照常推開
  const aw = play ? 0 : assistant.collapsed || fullscreen ? PANEL.assistantCollapsed : Math.max(PANEL.assistant, Math.min(assistant.width ?? PANEL.assistant, Math.floor(w / 2)));
  const dw = drawerOpen && !play ? PANEL.drawer : 0;
  const th = timelineOpen ? PANEL.timeline : 0;
  const deckW = Math.max(0, w - aw - dw);
  const deckH = Math.max(0, h - th);
  return {
    deck: { x: 0, y: 0, w: deckW, h: deckH },
    timeline: { x: 0, y: deckH, w: deckW, h: th },
    drawer: { x: deckW, y: 0, w: dw, h },
    assistant: { x: deckW + dw, y: 0, w: aw, h },
  };
}

export function intersects(a, b) {
  if (!a || !b || a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// 矩形 a 完整落在 b 裡面
export const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

// 時間軸的模型：泳道依畫面順序是「頁、人、各個 AI、存檔點」（docs/09）。
const TIMELINE_TYPES = /^(deck\.(navigated|loaded|reloaded)|mark\.|note\.|rev\.|anchor\.|ai\.asked|ai\.turn\.completed|agent\.ready)/;
export function timelineModel(facts) {
  const events = facts.filter((f) => TIMELINE_TYPES.test(f.type));
  const humans = [];
  const agents = [];
  for (const f of events) {
    if (f.actor.kind === 'human' && !humans.includes(f.actor.id)) humans.push(f.actor.id);
    if (f.actor.kind === 'agent' && !agents.includes(f.actor.id)) agents.push(f.actor.id);
  }
  const lanes = ['slides', ...humans.map((id) => `human:${id}`), ...agents.map((id) => `agent:${id}`), 'checkpoints'];
  const laneOf = (f) => {
    if (f.type === 'rev.checkpointed') return 'checkpoints';
    if (f.type.startsWith('deck.')) return 'slides';
    return `${f.actor.kind === 'agent' ? 'agent' : f.actor.kind === 'human' ? 'human' : 'engine'}:${f.actor.id}`;
  };
  return { lanes, events: events.map((f) => ({ seq: f.seq, type: f.type, mono: f.mono, lane: laneOf(f), on_behalf_of: f.actor.on_behalf_of ?? null })) };
}
