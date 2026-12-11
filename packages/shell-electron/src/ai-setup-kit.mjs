// AI 助手設定精靈（docs/17）不碰視窗的部分：token 的整理與遮罩、到期提醒、試問結果的解讀。第 1 層測試直接呼叫。
export const TOKEN_DAYS = 365; // claude setup-token 產生一年期的 token（官方 authentication.md）
export const REMIND_DAYS = 30;

// 貼上的 token：去掉頭尾空白與換行；中間有空白就是貼錯（多貼了別的字）
export function normalizeToken(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return { ok: false, message: '還沒貼上 token' };
  if (/\s/.test(t)) return { ok: false, message: 'token 中間有空白或換行：只要複製終端機印出的那一串' };
  if (t.length < 20) return { ok: false, message: 'token 太短：請確認整串都複製到了' };
  return { ok: true, token: t };
}
export const maskToken = (t) => `…${String(t).slice(-4)}`;

// 到期：依設定日期算一年；剩 30 天內提醒
export function expiryInfo(setAt, now = new Date()) {
  const set = new Date(setAt);
  if (Number.isNaN(set.getTime())) return null;
  const expires = new Date(set.getTime() + TOKEN_DAYS * 86400000);
  const daysLeft = Math.ceil((expires.getTime() - now.getTime()) / 86400000);
  return { expires_at: expires.toISOString().slice(0, 10), days_left: daysLeft, expired: daysLeft <= 0, remind: daysLeft <= REMIND_DAYS };
}
export function expiryText(info) {
  if (!info) return '';
  if (info.expired) return `token 已在 ${info.expires_at} 到期：請重新產生並貼上`;
  if (info.remind) return `token 將在 ${info.expires_at} 到期（剩 ${info.days_left} 天）：到期前重新產生並貼上`;
  return `token 有效到 ${info.expires_at}`;
}

// 試問：claude -p --output-format json 的輸出。is_error 或沒有結果就是失敗；401 類的錯誤翻成使用者看得懂的下一步
export function parseVerify({ code, stdout = '', stderr = '', error = null }) {
  if (error) return { ok: false, message: `沒辦法執行內建的 Claude：${error}` };
  let j = null;
  try { j = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { /* 不是 JSON */ }
  const text = `${j?.result ?? ''} ${stderr}`;
  if (j && j.is_error === false && j.result) return { ok: true, cost_usd: j.total_cost_usd ?? null, answer: String(j.result).slice(0, 200) };
  if (/401|unauthori[sz]ed|invalid.*(token|api key)|authentication/i.test(text)) return { ok: false, message: 'token 沒有通過驗證：可能複製不完整或已經失效。請重新執行 setup-token，再貼一次' };
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|proxy|network/i.test(text)) return { ok: false, message: '連不上 Claude：請確認網路，公司網路要設定代理伺服器' };
  return { ok: false, message: `試問沒有成功（結束碼 ${code}）：${text.trim().slice(0, 200) || '沒有輸出'}` };
}
