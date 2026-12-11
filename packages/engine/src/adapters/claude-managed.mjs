// claude-managed adapter：app 以 Claude Agent SDK 啟動並代管 Claude Code session（docs/07）。
//
// 對應（技術驗證 2 實測，spikes/tv2-agent-sdk/RESULTS.md）：
//   start(spec)   → query({ prompt: 訊息來源, options })；每個角色一個長駐的 session（第 1 條）
//   send(message) → 把一則 user 訊息推進訊息來源
//   onEvent       → stream_event 的 text_delta（文字片段）；result（這一輪結束）
//   cancel()      → query.interrupt()（第 2 條；不用 AbortController）
//   stop()        → 關閉訊息來源與 query.close()
// 隔離（第 3 條）：settingSources: []、strictMcpConfig: true、tools: []，只開這個角色可用的 mwai 工具。
// 模型（第 4 條）：spec.model 一定要有值（agents/claude-managed.yaml 的 model 與 model_by_role）。
// 檔案工具（第 5 條）：M4 不開任何內建工具（沒有草稿副本），PreToolUse hook 與 canUseTool 把 mwai 以外的工具一律拒絕。
//
// SDK 由呼叫端注入（loadSdk），這個檔不 import SDK：自動測試用假的 SDK，不連網、不需要登入。

export const MCP_SERVER = 'mwai';
const toolName = (n) => `mcp__${MCP_SERVER}__${n}`;

// 訊息來源：可以隨時推入下一則訊息的非同步迭代器（技術驗證 2 的寫法）
export function channel() {
  const q = [];
  let wake = null;
  let closed = false;
  return {
    push(v) { q.push(v); if (wake) wake(); },
    close() { closed = true; if (wake) wake(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (q.length) yield q.shift();
        if (closed) return;
        await new Promise((r) => { wake = r; });
        wake = null;
      }
    },
  };
}

const userMsg = (text) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
const isTextDelta = (m) => m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta';

// tool-surface.json 的輸入定義（JSON Schema 子集）轉成 SDK 的 tool() 要的 zod 形狀。
// 引擎收到呼叫後會再以原本的 JSON Schema 驗一次，所以這裡只求讓模型看得到參數，不求完全等價。
export function zodShapeOf(schema, z) {
  const conv = (p = {}) => {
    let t;
    if (p.enum) t = p.enum.every((x) => typeof x === 'string') ? z.enum(p.enum) : z.any();
    else if (p.type === 'integer') { t = z.number().int(); if (p.minimum !== undefined) t = t.min(p.minimum); if (p.maximum !== undefined) t = t.max(p.maximum); }
    else if (p.type === 'number') t = z.number();
    else if (p.type === 'string') { t = z.string(); if (p.minLength) t = t.min(p.minLength); }
    else if (p.type === 'boolean') t = z.boolean();
    else if (p.type === 'array') t = z.array(conv(p.items));
    else if (p.type === 'object') {
      const shape = Object.fromEntries(Object.entries(p.properties || {}).map(([k, v]) => [k, (p.required || []).includes(k) ? conv(v) : conv(v).optional()]));
      t = Object.keys(shape).length ? z.object(shape) : z.record(z.string(), z.any());
    } else t = z.any();
    return p.description ? t.describe(p.description) : t;
  };
  return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => [k, (schema.required || []).includes(k) ? conv(v) : conv(v).optional()]));
}

// 給模型的一則訊息：提問、提問所指的元素、時間軸摘要（docs/07「記憶層」：每一回合開頭附上「上次之後」的摘要）
export function composeMessage(msg) {
  const parts = [];
  if (msg.digest?.length) parts.push(`上次之後會議裡發生的事（時間軸摘要）：\n${msg.digest.join('\n')}`);
  parts.push(msg.prompt);
  return parts.join('\n\n');
}

/**
 * @param {object} o
 * @param {() => Promise<{query, tool, createSdkMcpServer, z}>} o.loadSdk
 * @param {object} [o.limits]  { maxTurns, maxBudgetUsd }：每個 session 的上限（冒煙測試用小的值）
 */
export function createClaudeManagedAdapter({ loadSdk, limits = {}, log = () => {} }) {
  let sdkPromise = null;
  const sdk = () => (sdkPromise ??= loadSdk());
  return {
    capabilities: { streaming: true, structured_edits: true, resume: true, prompt_fill: false, cancel: true, virtual_time: false },
    start(spec) {
      if (!spec.model) throw new Error(`claude-managed 的 ${spec.role} 沒有指定模型；請在 agents/claude-managed.yaml 填 model 或 model_by_role`);
      const listeners = new Set();
      const emit = (ev) => { for (const fn of listeners) fn(ev); };
      const ch = channel();
      const order = []; // 已送出、還沒結束的回合（SDK 依序處理訊息，每則訊息結束時給一個 result）
      const allowed = new Set(spec.tools.map((t) => toolName(t.name)));
      let q = null;
      let stopped = false;
      let costSoFar = 0;
      const current = () => order[0] ?? null;
      const finishHead = (ev) => { const turn = order.shift(); if (turn) emit({ ...ev, turn }); };

      const ready = sdk().then(({ query, tool, createSdkMcpServer, z }) => {
        if (stopped) return;
        const tools = spec.tools.map((t) => tool(t.name, t.description, zodShapeOf(t.input_schema, z), async (args) => {
          const r = await spec.callTool(t.name, args, { turn: current() });
          return { content: [{ type: 'text', text: JSON.stringify(r.ok ? r.result : { error: r.error }) }], isError: !r.ok };
        }));
        const server = createSdkMcpServer({ name: MCP_SERVER, version: '0.1.0', tools });
        // mwai 以外的工具一律拒絕（不提供 Bash 與檔案工具；docs/07 的第 5 條）
        const guard = async (input) => (allowed.has(input.tool_name)
          ? {}
          : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `MeetingWithAI 不允許 ${input.tool_name}` } });
        q = query({
          prompt: ch,
          options: {
            cwd: spec.meetingDir,
            settingSources: [],
            strictMcpConfig: true,
            tools: [],
            model: spec.model,
            systemPrompt: spec.systemPrompt,
            mcpServers: { [MCP_SERVER]: server },
            allowedTools: [...allowed],
            includePartialMessages: true,
            hooks: { PreToolUse: [{ hooks: [guard] }] },
            canUseTool: async (name, input) => (allowed.has(name) ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `MeetingWithAI 不允許 ${name}` }),
            ...(limits.maxTurns && { maxTurns: limits.maxTurns }),
            ...(limits.maxBudgetUsd && { maxBudgetUsd: limits.maxBudgetUsd }),
          },
        });
        (async () => {
          try {
            for await (const m of q) {
              if (isTextDelta(m)) { const turn = current(); if (turn) emit({ type: 'delta', turn, text: m.event.delta.text }); continue; }
              if (m.type === 'system' && m.subtype === 'init') { log({ type: 'init', role: spec.role, model: m.model, session_id: m.session_id }); continue; }
              if (m.type === 'result') {
                // total_cost_usd 是累計值，自己算差額（docs/07 量測之後補上的規則）
                const cost = typeof m.total_cost_usd === 'number' ? Math.max(0, m.total_cost_usd - costSoFar) : null;
                if (typeof m.total_cost_usd === 'number') costSoFar = m.total_cost_usd;
                const stop = m.subtype === 'success' ? 'end' : m.subtype === 'error_max_turns' ? 'max_turns' : 'error';
                log({ type: 'result', role: spec.role, subtype: m.subtype, usage: m.usage, cost_usd: cost });
                finishHead({ type: 'completed', stop, usage: m.usage && { input_tokens: (m.usage.input_tokens ?? 0) + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0), output_tokens: m.usage.output_tokens ?? 0 }, cost_usd: cost, ...(stop === 'error' && { message: String(m.errors?.join?.('；') || m.subtype) }) });
              }
            }
          } catch (e) {
            while (order.length) finishHead({ type: 'error', message: `Claude session 中斷：${e.message}` });
          }
        })();
      }).catch((e) => {
        while (order.length) finishHead({ type: 'error', message: `找不到可用的 Claude Agent SDK：${e.message}` });
        throw e;
      });
      ready.catch(() => {});

      return {
        onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        send(msg) {
          if (stopped) throw new Error('session 已經結束');
          order.push(msg.turn);
          ch.push(userMsg(composeMessage(msg)));
        },
        // 只中斷這一回合，session 繼續可用（技術驗證 2：23 ms 內結束）
        cancel(turn) {
          const i = order.indexOf(turn);
          if (i === 0 && q) q.interrupt().catch(() => {});
          // 被取消的回合仍會收到 SDK 的 result；引擎已經結束這一輪，之後的事件會被丟掉
        },
        stop() {
          stopped = true;
          ch.close();
          try { q?.close?.(); } catch { /* 已經結束 */ }
          listeners.clear();
        },
        ready,
      };
    },
  };
}
