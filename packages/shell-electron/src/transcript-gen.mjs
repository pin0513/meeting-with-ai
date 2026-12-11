// 產生逐字稿（main 行程）。拿到投影片之後，一鍵產生示範解說用的逐字稿：
//   有 Claude Agent SDK（npm 套件或 MWAI_CLAUDE_SDK_DIR）時：每 8 頁一批請模型寫口語逐字稿（不給任何工具、每批 1 輪、總花費有上限），
//     AI 沒寫到或格式不對的頁用草稿補；
//   沒有 SDK、或呼叫失敗：只用投影片文字組成草稿（不連網）。失敗的原因照實回報，不當成成功。
import { draftTranscript, mergeTranscripts, parseTranscript, transcriptPrompt } from '../../core/src/index.mjs';

export const GEN_DEFAULTS = Object.freeze({ batch: 8, model: 'claude-sonnet-5-5', budgetUsd: 1.5 });

// slides：[{ index, key, title, lines }]。onProgress({ done, total, cost_usd })。
// 回傳 { markdown, source: 'ai' | 'draft', filled: [頁碼], cost_usd, error }
export async function generateTranscript({ slides, title = '', loadSdk = null, model = GEN_DEFAULTS.model, budgetUsd = GEN_DEFAULTS.budgetUsd, batch = GEN_DEFAULTS.batch, style = '', onProgress = () => {}, signal = null }) {
  const draft = draftTranscript(slides, { title });
  if (!loadSdk) return { markdown: draft, source: 'draft', filled: slides.map((s) => s.index), cost_usd: 0, error: null };
  let sdk;
  try { sdk = await loadSdk(); } catch (e) { return { markdown: draft, source: 'draft', filled: slides.map((s) => s.index), cost_usd: 0, error: `沒有 AI：${e.message}` }; }
  const batches = [];
  for (let i = 0; i < slides.length; i += batch) batches.push(slides.slice(i, i + batch));
  const aiPages = [];
  let cost = 0;
  let error = null;
  for (let b = 0; b < batches.length; b++) {
    if (signal?.aborted) { error = '已停止'; break; }
    const left = budgetUsd - cost;
    if (left <= 0.01) { error = `花費到上限 ${budgetUsd} USD，後面的頁用草稿`; break; }
    try {
      const q = sdk.query({
        prompt: transcriptPrompt(batches[b], { total: slides.length, title, style }),
        options: { model, settingSources: [], strictMcpConfig: true, tools: [], allowedTools: [], maxTurns: 1, maxBudgetUsd: left, systemPrompt: '你是簡報講者的逐字稿撰稿人。只依使用者提供的投影片文字寫，不使用任何工具。' },
      });
      let text = '';
      for await (const m of q) {
        if (m.type === 'result') {
          if (typeof m.total_cost_usd === 'number') cost += m.total_cost_usd;
          if (m.subtype === 'success') text = m.result ?? '';
          else error = `第 ${b + 1} 批沒有完成：${m.subtype}`;
        }
      }
      const want = new Set(batches[b].map((s) => s.index));
      aiPages.push(...parseTranscript(text).filter((p) => want.has(p.index)));
    } catch (e) { error = `第 ${b + 1} 批失敗：${e.message}`; }
    onProgress({ done: b + 1, total: batches.length, cost_usd: Math.round(cost * 10000) / 10000 });
  }
  if (!aiPages.length) return { markdown: draft, source: 'draft', filled: slides.map((s) => s.index), cost_usd: cost, error: error ?? 'AI 沒有回任何一頁' };
  const { markdown, filled } = mergeTranscripts(aiPages, parseTranscript(draft), { title });
  return { markdown, source: 'ai', filled, cost_usd: cost, error };
}
