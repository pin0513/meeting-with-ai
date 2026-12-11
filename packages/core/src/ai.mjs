// M4：AI 相關的純函式（不做 I/O）。引擎的工具執行層、觸發規則、會議記錄投影都用它們。
import { composedText, normalizeText, walkElements } from './html.mjs';
import { getPath } from './config.mjs';

// 一頁的文字，一行一個區塊：沒有子元素的元素（或含直接文字的元素）各成一行，依文件順序，去掉重複的相鄰行。
// deck_slide（text 格式）與 deck_search 用；出處核對也比對這些行。
// 長文件的一節（kind: section）以 start、end 指定範圍。
export function slideLines(slideEl, range = null) {
  const lines = [];
  for (const el of walkElements(slideEl)) {
    if (el === slideEl || el.tag === 'script' || el.tag === 'style') continue;
    if (range && (el.start < range.start || el.end > range.end)) continue;
    const hasElementChild = (el.children || []).some((c) => c.type === 'element' && !c.shadow);
    const hasDirectText = (el.children || []).some((c) => c.type === 'text' && c.text.trim());
    if (hasElementChild && !hasDirectText && !el.shadowRoot) continue;
    const t = normalizeText(composedText(el));
    if (t && lines[lines.length - 1] !== t) lines.push(t);
  }
  // 含直接文字的父元素會把子元素的字也算進去；子元素的行若已完整出現在緊接的父行裡就拿掉
  return lines.filter((l, i) => !(i > 0 && lines[i - 1] !== l && lines[i - 1].includes(l) && lines[i - 1].length > l.length));
}

// 出處核對用的正規化：全形轉半形（NFKC）、去掉標點與空白、英文字母一律小寫。
// docs/07：「比對時不計較標點、空白與全形半形，原文至少 4 個字」。
export function quoteKey(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

export const QUOTE_MIN_CHARS = 4;

// 原文片段在這段文字裡找得到嗎（正規化後比對）。少於 4 個字一律算核對不到。
export function verifyQuote(haystack, quote) {
  const q = quoteKey(quote);
  if ([...q].length < QUOTE_MIN_CHARS) return false;
  return quoteKey(haystack).includes(q);
}

// 事件名稱的樣式：完全相同，或以 .* 結尾的前綴
export function matchFactPattern(pattern, type) {
  return pattern.endsWith('.*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type;
}

// 角色定義檔的一條 trigger 是否被這筆事實觸發（where 的鍵是從封包根部算起的點號路徑，值要相等）
export function triggerMatches(trigger, fact) {
  if (!matchFactPattern(trigger.fact, fact.type)) return false;
  for (const [k, v] of Object.entries(trigger.where || {})) {
    if (getPath(fact, k) !== v) return false;
  }
  return true;
}

// 一個事實一行：內文的換行與空行壓成空白（問答筆記「問：…\n\n答：…」原樣放進來，會把摘要切成好幾段，讀的人分不出哪段是摘要）
const oneLine = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
// 時間軸摘要：依角色的 digest 規則，把事實轉成一行一筆的文字。決定性的轉換，不靠模型（docs/07「記憶層」）。
export function digestLines(facts, patterns) {
  const out = [];
  for (const f of facts) {
    if (!patterns.some((p) => matchFactPattern(p, f.type))) continue;
    const who = f.actor?.display ?? f.actor?.id ?? '?';
    const d = f.data || {};
    let what;
    switch (f.type) {
      case 'deck.navigated': what = `翻到第 ${d.to} 頁`; break;
      case 'mark.created': what = `標記了「${d.anchor?.target?.text?.exact ?? ''}」`; break;
      case 'note.created': what = `寫了${d.kind === 'minutes' ? '會議記錄' : d.kind === 'memory' ? '要記住的事' : d.kind === 'reply' ? '回覆' : d.kind === 'question' ? '問答筆記' : '筆記'}：${oneLine(d.body)}`; break;
      case 'note.edited': what = `改了筆記 ${f.subject?.note}：${oneLine(d.body)}`; break;
      case 'ai.asked': what = `問 ${d.target_role}：${oneLine(d.prompt)}`; break;
      default: what = f.type;
    }
    out.push(`#${f.seq} ${who}：${what}`);
  }
  return out;
}

// minutes.md：kind 為 minutes 的筆記依寫入順序排成清單。完全由讀模型決定（I5 的落地檔之一）。
export function renderMinutes(state) {
  const items = Object.values(state.notes).filter((n) => n.kind === 'minutes').sort((a, b) => a.created_seq - b.created_seq);
  if (!items.length) return null;
  const lines = ['# 會議記錄', ''];
  for (const n of items) {
    const where = n.slide ? `第 ${n.slide.index} 頁` : '整場';
    lines.push(`- （${where}，${n.author.display}，#${n.created_seq}）${n.body.replace(/\n+/g, ' ')}`);
  }
  return `${lines.join('\n')}\n`;
}

// 回應輪的一致性（M4；劇情執行器每一步之後檢查）：
//   1. 由 ai.asked 觸發的 ai.turn.started，回應輪編號必須等於那筆 ai.asked 的編號；
//   2. 每一輪最多結束一次；ai.cancelled 指的回應輪必須已經開始。
// 第 1 條是 M4 實際犯過的錯：ai.asked 與 ai.turn.started 各配一次編號，停止時找不到進行中的那一輪。
export function turnProblems(facts) {
  const bySeq = new Map(facts.map((f) => [f.seq, f]));
  const started = new Set();
  const completed = new Map();
  const out = [];
  for (const f of facts) {
    if (f.type === 'ai.turn.started') {
      started.add(f.data.turn);
      const t = f.data.trigger;
      if (t?.type === 'ai.asked') {
        const asked = bySeq.get(t.seq);
        if (!asked || asked.type !== 'ai.asked') out.push(`seq ${f.seq} 的觸發 seq ${t.seq} 不是 ai.asked`);
        else if (asked.data.turn !== f.data.turn) out.push(`seq ${f.seq} 開的回應輪 ${f.data.turn} 與 ai.asked（seq ${asked.seq}）的 ${asked.data.turn} 不同`);
      }
    }
    if (f.type === 'ai.cancelled' && !started.has(f.data.turn)) out.push(`seq ${f.seq} 取消的回應輪 ${f.data.turn} 沒有開始過`);
    if (f.type === 'ai.turn.completed') {
      if (completed.has(f.data.turn)) out.push(`回應輪 ${f.data.turn} 結束了兩次（seq ${completed.get(f.data.turn)}、${f.seq}）`);
      completed.set(f.data.turn, f.seq);
    }
  }
  return out;
}
