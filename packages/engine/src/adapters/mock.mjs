// mock adapter：重播卡帶（specs/schemas/cassette.schema.json）。
// 卡帶開頭記錄工具定義的雜湊；與目前的 tool-surface.json 不同時，以「需要重錄」失敗，避免卡帶全部通過、真實 AI 卻接不上。
//
// M4：與 claude-managed、mcp-bridge 用同一個介面（docs/07 的 AgentAdapter）：
//   adapter.capabilities；adapter.start(spec) → session { send, onEvent, cancel, stop, wants }
// 重播是同步的：send() 回傳前，這一輪的文字片段、工具呼叫、結束都已經送出。
// 卡帶裡沒有 completed 的一輪就一直「進行中」，用來驗證停止（S08）。
import { sha256 } from '../../../core/src/index.mjs';

export class CassetteStale extends Error {
  constructor(msg) { super(`卡帶需要重錄：${msg}`); this.code = 'cassette_stale'; }
}

export function loadCassette({ text, toolSurfaceText, validateLine }) {
  const lines = text.split('\n').filter((l) => l.trim()).map((l, i) => {
    let o;
    try { o = JSON.parse(l); } catch { throw new CassetteStale(`第 ${i + 1} 行不是 JSON`); }
    const errs = validateLine(o);
    if (errs.length) throw new CassetteStale(`第 ${i + 1} 行不符合格式：${errs.join('；')}`);
    return o;
  });
  const header = lines[0];
  if (header?.kind !== 'header') throw new CassetteStale('第一行必須是 header');
  const want = sha256(toolSurfaceText);
  if (header.tool_surface_sha256 !== want) throw new CassetteStale(`工具定義的雜湊 ${header.tool_surface_sha256.slice(0, 12)}… 與目前的 ${want.slice(0, 12)}… 不同`);
  const turns = new Map();
  for (const l of lines.slice(1)) {
    if (!turns.has(l.turn)) turns.set(l.turn, { input: null, outputs: [] });
    if (l.kind === 'input') turns.get(l.turn).input = l;
    else turns.get(l.turn).outputs.push(l);
  }
  return { header, turns };
}

// 比對鍵是「觸發型別、角色、快捷按鈕、提問文字的片段」，不是整段 prompt（docs/10-scenario-spec.md）。
function matches(input, { trigger, role, quick_action: qa, prompt }) {
  const m = input.match;
  if (m.trigger && m.trigger !== trigger) return false;
  if (m.role && m.role !== role) return false;
  if (m.quick_action && m.quick_action !== qa) return false;
  if (m.text_contains && !String(prompt ?? '').includes(m.text_contains)) return false;
  return true;
}

// 一捲卡帶給一個 AI（所有角色共用；每一輪只用一次）
export function createMockAdapter(cassette) {
  const used = new Set();
  const find = (msg) => {
    for (const [n, t] of cassette.turns) if (!used.has(n) && t.input && matches(t.input, msg)) return n;
    return null;
  };
  return {
    capabilities: { streaming: true, structured_edits: true, resume: false, prompt_fill: false, cancel: true, virtual_time: true },
    start(spec) {
      const listeners = new Set();
      const emit = (ev) => { for (const fn of listeners) fn(ev); };
      let stopped = false;
      return {
        onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        // 由事實觸發的一輪，卡帶裡沒有錄到就不開（錄製時 AI 沒有回應）
        wants: (msg) => find({ ...msg, role: msg.role ?? spec.role }) !== null,
        send(msg) {
          if (stopped) throw new Error('session 已經結束');
          const n = find({ ...msg, role: msg.role ?? spec.role });
          if (n === null) {
            emit({ type: 'completed', turn: msg.turn, stop: 'error', answer: '卡帶裡沒有相符的輸入，需要重錄。', elapsed_ms: 0 });
            return;
          }
          used.add(n);
          const outs = [...cassette.turns.get(n).outputs].sort((a, b) => a.at_ms - b.at_ms);
          for (const o of outs) {
            const ev = o.event;
            if (ev.type === 'delta') emit({ type: 'delta', turn: msg.turn, text: ev.text });
            else if (ev.type === 'tool_call') spec.callTool(ev.tool, ev.args, { turn: msg.turn });
            else if (ev.type === 'completed') { emit({ type: 'completed', turn: msg.turn, stop: ev.stop, elapsed_ms: o.at_ms }); return; }
          }
          // 沒有 completed：這一輪停在進行中，直到被取消
        },
        cancel() { /* 重播是同步的，沒有東西要中斷；引擎負責寫 ai.cancelled 與結束這一輪 */ },
        stop() { stopped = true; listeners.clear(); },
      };
    },
  };
}
