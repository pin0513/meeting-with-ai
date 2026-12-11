// Debug 模式的紀錄（npm run app:debug、--debug-console）：收 main 行程的 console、每個視窗的 console、引擎事件、側欄操作與錯誤，
// 存在記憶體（環狀，最多 max 筆）給「Debug 主控台」視窗顯示，同時一行一筆寫進 ndjson 檔，讓 Claude 或人事後用 grep 查。
// 寫進檔案與送到視窗之前先遮掉金鑰與權杖（docs/17 的 setup-token 不能出現在 log）。

import fs from 'node:fs';
import path from 'node:path';

export const LEVELS = ['debug', 'info', 'warn', 'error'];
const SECRET_KEY = /token|secret|password|passwd|api_?key|authorization|cookie/i;
const DETAIL_MAX = 20000; // 一筆的 detail 序列化後最多幾個字元；超過就截斷（例 deck.loaded 帶整份 HTML）

/** 遮掉字串裡看起來像金鑰或權杖的部分。 */
export function redactText(s) {
  return String(s)
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-***')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    .replace(/\b(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=\S+/g, '$1=***');
}

/** detail 轉成可以寫檔、可以送 IPC 的值：鍵名像機密的換成 ***，字串過一次 redactText，太長就截斷。 */
export function safeDetail(detail) {
  if (detail === undefined) return undefined;
  const seen = new WeakSet();
  let text;
  try {
    text = JSON.stringify(detail, (k, v) => {
      if (k && SECRET_KEY.test(k) && v != null && typeof v !== 'object') return '***';
      if (typeof v === 'string') return redactText(v);
      if (typeof v === 'bigint') return String(v);
      if (v instanceof Error) return { name: v.name, message: redactText(v.message), stack: redactText(v.stack ?? '') };
      if (v && typeof v === 'object') { if (seen.has(v)) return '[循環參照]'; seen.add(v); }
      return v;
    });
  } catch (e) { return { unserializable: String(e.message) }; }
  if (text === undefined) return undefined;
  return text.length > DETAIL_MAX ? { truncated: true, chars: text.length, head: text.slice(0, DETAIL_MAX) } : JSON.parse(text);
}

/** console.log 的參數組成一行文字（物件用 JSON），並遮掉機密。 */
export function formatArgs(list) {
  return redactText(list.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.name}: ${a.message}` : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' '));
}

/**
 * @param {{ file?: string|null, max?: number, now?: () => number }} opts
 */
export function createDebugLog({ file = null, max = 5000, now = Date.now } = {}) {
  const buf = [];
  const subs = new Set();
  let seq = 0;
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });
  return {
    file,
    /** source：main｜renderer:<視窗>｜fact｜intent｜ipc｜process；level：debug｜info｜warn｜error */
    add(source, level, message, detail) {
      const e = { seq: ++seq, t: now(), source, level: LEVELS.includes(level) ? level : 'info', message: redactText(message) };
      const d = safeDetail(detail);
      if (d !== undefined) e.detail = d;
      buf.push(e);
      if (buf.length > max) buf.shift();
      if (file) { try { fs.appendFileSync(file, `${JSON.stringify(e)}\n`); } catch { /* 寫不進去不擋 app */ } }
      for (const fn of subs) { try { fn(e); } catch { /* 一個訂閱者壞掉不影響其他 */ } }
      return e;
    },
    entries: () => buf.slice(),
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

/** 把 console.log／info／warn／error／debug 接到 log（原本的輸出照常）。回傳還原函式。 */
export function hookConsole(log, target = console, source = 'main') {
  const orig = {};
  const map = { log: 'info', info: 'info', warn: 'warn', error: 'error', debug: 'debug' };
  for (const [fn, level] of Object.entries(map)) {
    orig[fn] = target[fn];
    target[fn] = (...a) => { orig[fn].apply(target, a); log.add(source, level, formatArgs(a)); };
  }
  return () => Object.assign(target, orig);
}

/** Electron 的 console-message level（0–3，或新版的字串）轉成 LEVELS。 */
export function consoleLevel(level) {
  if (typeof level === 'string') return level === 'warning' ? 'warn' : LEVELS.includes(level) ? level : 'info';
  return ['debug', 'info', 'warn', 'error'][level] ?? 'info';
}
