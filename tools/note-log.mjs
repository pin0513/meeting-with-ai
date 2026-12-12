#!/usr/bin/env node
// docs/21 助手的筆記：從 debug log（app:debug 的 ndjson）找出每一輪筆記模式，列出 AI 有沒有整理、出處留下與拿掉幾個、花幾秒。
//
//   node tools/note-log.mjs [log 檔]     不給就讀 ~/MeetingWithAI/logs 裡最新的一份
//
// local-run 收尾時跑（.claude/skills/local-run），tools/ai-smoke-note.mjs 也用這裡的 noteRuns() 與 judge() 判斷過不過。
// 只讀 log，不改任何東西；印出的是筆記的標題與數字，不印筆記全文。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REF_PAGE, REF_NOTE } from '../packages/shell-electron/src/note-mode.mjs';

const refCount = (s) => (String(s).match(REF_PAGE) ?? []).length + (String(s).match(REF_NOTE) ?? []).length;

// ndjson 的每一行 → 只留引擎的事件
export const factsOf = (text) => text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((l) => l?.source === 'fact' && l.detail?.type).map((l) => l.detail);

// 每一輪筆記模式一列。AI 沒啟動、沒接受時直接照原文存（沒有回應輪），也各算一列
export function noteRuns(facts) {
  const turns = new Map();
  const rows = [];
  for (const f of facts) {
    const d = f.data ?? {};
    if (f.type === 'ai.asked' && /^請把我在第 \d+ 頁/.test(d.prompt ?? '')) {
      turns.set(d.turn, { turn: d.turn, page: Number(d.prompt.match(/^請把我在第 (\d+) 頁/)[1]), stop: null, ms: null, refs_answer: null });
    } else if (f.type.startsWith('ai.turn.') && turns.has(d.turn) && d.stop) {
      Object.assign(turns.get(d.turn), { stop: d.stop, ms: d.duration_ms ?? null, refs_answer: d.answer == null ? null : refCount(d.answer) });
    } else if (f.type === 'note.created' && d.kind === 'note') {
      // 存筆記是在那一輪結束之後；找最早一輪已結束、還沒配到筆記的。照原文存的筆記沒有標記，只能靠這個配對
      const t = [...turns.values()].find((x) => x.stop && !x.note);
      const body = String(d.body ?? '');
      const marked = /\n— AI 整理|（沒整理：/.test(body);
      if (!marked && !t) continue; // 工具面板手打的一般筆記
      const verbatim = !marked;
      const tidy = /\n— AI 整理/.test(body);
      const main = tidy ? body.slice(0, body.lastIndexOf('\n— AI 整理')) : body;
      const lines = main.split('\n').map((x) => x.trim()).filter(Boolean);
      const row = {
        turn: t?.turn ?? null, page: f.subject?.slide?.index ?? t?.page ?? null, stop: t?.stop ?? null, ms: t?.ms ?? null,
        note: f.subject?.note ?? null, tidy,
        verbatim, why: tidy ? null : verbatim ? '重點太少，照原文存' : (body.match(/（沒整理：([^）]+)）/)?.[1] ?? null),
        title: tidy ? (lines[0] ?? '') : null,
        bullets: tidy ? lines.filter((x) => x.startsWith('- ')).length : 0,
        answer_line: tidy && lines.some((x) => /^- ?答[:：]/.test(x)),
        kept: tidy ? refCount(main) : 0,
        dropped: tidy ? Number(body.match(/（拿掉 (\d+) 個對不到的出處）/)?.[1] ?? 0) : 0,
        refs_answer: t?.refs_answer ?? null,
      };
      if (t) t.note = row.note;
      rows.push(row);
    }
  }
  return rows;
}

// 過關標準（2026-12-12 Paul 選「三層都補」時採用的預設）：每一輪都是 AI 整理、有標題、有條列、至少留下 1 個出處；
// 全部拿掉的出處不超過 20%；另外 AI 回答裡的出處數要等於留下加拿掉（核對沒有漏算）
export const PASS = { maxDropRate: 0.2 };
//   allowVerbatim：重點太少、照原文存的那幾則不算不合格（手動試用的 log 用；真 Claude 冒煙只在預期的那一次允許）
export function judge(rows, { runs, allowVerbatim = false } = {}) {
  const fails = [];
  if (runs != null && rows.length !== runs) fails.push(`筆記應有 ${runs} 則，實際 ${rows.length} 則`);
  rows.forEach((r, i) => {
    const who = `第 ${i + 1} 則（第 ${r.page} 頁）`;
    if (r.verbatim && (allowVerbatim === true || (Array.isArray(allowVerbatim) && allowVerbatim.includes(i)))) return;
    if (!r.tidy) { fails.push(`${who} 沒整理：${r.why}`); return; }
    if (!r.title || r.title.startsWith('- ')) fails.push(`${who} 第一行不是標題`);
    if (r.bullets < 1) fails.push(`${who} 沒有「- 」條列`);
    if (r.kept < 1) fails.push(`${who} 沒有留下任何出處`);
    if (r.refs_answer != null && r.refs_answer !== r.kept + r.dropped) fails.push(`${who} AI 寫了 ${r.refs_answer} 個出處，留下 ${r.kept}＋拿掉 ${r.dropped} 對不起來`);
  });
  const kept = rows.reduce((a, r) => a + r.kept, 0);
  const dropped = rows.reduce((a, r) => a + r.dropped, 0);
  const dropRate = kept + dropped ? dropped / (kept + dropped) : 0;
  if (dropRate > PASS.maxDropRate) fails.push(`拿掉的出處 ${(dropRate * 100).toFixed(0)}%，超過 ${PASS.maxDropRate * 100}%`);
  return { ok: fails.length === 0, fails, kept, dropped, dropRate };
}

export function formatRows(rows) {
  if (!rows.length) return '（這份 log 沒有筆記模式的紀錄）';
  const head = '#  頁   結果      出處留/拿  條列  答  秒數   標題';
  return [head, ...rows.map((r, i) => [
    String(i + 1).padEnd(2), String(r.page ?? '?').padEnd(4),
    (r.tidy ? 'AI 整理' : r.verbatim ? '照原文' : '沒整理').padEnd(8),
    `${r.kept}/${r.dropped}`.padEnd(10), String(r.bullets).padEnd(5), (r.answer_line ? '有' : '-').padEnd(3),
    (r.ms == null ? '-' : (r.ms / 1000).toFixed(1)).padEnd(6),
    r.tidy ? r.title.slice(0, 30) : `（${r.why}）`,
  ].join(' '))].join('\n');
}

function latestLog() {
  const dir = path.join(os.homedir(), 'MeetingWithAI', 'logs');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson')).sort() : [];
  if (!files.length) throw new Error(`${dir} 裡沒有 debug log`);
  return path.join(dir, files.at(-1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.resolve(process.argv[2] ?? latestLog());
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const rows = noteRuns(factsOf(text));
  const j = judge(rows, { allowVerbatim: true });
  console.log(`log：${file}`);
  console.log(`error ${lines.filter((l) => l.level === 'error').length} 筆、warn ${lines.filter((l) => l.level === 'warn').length} 筆`);
  console.log(formatRows(rows));
  if (rows.length) console.log(j.ok ? `筆記模式 ${rows.length} 則，全部合格（出處留下 ${j.kept}、拿掉 ${j.dropped}）` : `不合格：\n- ${j.fails.join('\n- ')}`);
}
