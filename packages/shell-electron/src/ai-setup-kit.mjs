// AI 助手設定精靈（docs/17）不碰視窗的部分：試問結果的解讀。第 1 層測試直接呼叫。
// 試問：claude -p --output-format json 的輸出。is_error 或沒有結果就是失敗；401 類的錯誤翻成使用者看得懂的下一步
export function parseVerify({ code, stdout = '', stderr = '', error = null }) {
  if (error) return { ok: false, message: `沒辦法執行 Claude Code：${error}` };
  let j = null;
  try { j = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { /* 不是 JSON */ }
  const text = `${j?.result ?? ''} ${stderr}`;
  if (j && j.is_error === false && j.result) return { ok: true, cost_usd: j.total_cost_usd ?? null, answer: String(j.result).slice(0, 200) };
  if (/401|unauthori[sz]ed|invalid.*(token|api key)|authentication/i.test(text)) return { ok: false, message: 'Claude Code 沒有通過驗證：還沒登入或登入已失效。請按「開終端機登入」，用 claude auth login 登入後再試' };
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|proxy|network/i.test(text)) return { ok: false, message: '連不上 Claude：請確認網路，公司網路要設定代理伺服器' };
  return { ok: false, message: `試問沒有成功（結束碼 ${code}）：${text.trim().slice(0, 200) || '沒有輸出'}` };
}
