// 確認一件事：從既有 session 分出來（resume + forkSession）的那一輪，回報的 total_cost_usd 有沒有把原本那個 session 的費用算進去。
// 做法：同一個提問，一次從開場的 session 分出來問，一次開全新的 session 問，比較兩者回報的費用與 token 用量。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, deleteSession } from '../tv2-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.join(HERE, 'out', 'work');
fs.mkdirSync(WORK, { recursive: true });
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(_|CODE)/.test(k) && k !== 'CLAUDECODE'));
const filler = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 條：這是一段用來把開場內容撐大的固定文字，編號 ${i * 7919 % 1000}。`).join('\n');
const base = { cwd: WORK, env: cleanEnv, settingSources: [], strictMcpConfig: true, tools: [], systemPrompt: `你是測試用的助手，回答要極短。\n${filler}`, model: 'claude-sonnet-5-5', maxTurns: 2, maxBudgetUsd: 0.3 };
const ids = [];
async function ask(prompt, extra = {}) {
  let res = null;
  for await (const m of query({ prompt, options: { ...base, ...extra } })) { if (m.type === 'system' && m.subtype === 'init') ids.push(m.session_id); if (m.type === 'result') res = m; }
  const u = res.usage || {};
  return { id: ids[ids.length - 1], cost: res.total_cost_usd, in: u.input_tokens, read: u.cache_read_input_tokens, create: u.cache_creation_input_tokens, out: u.output_tokens, modelUsage: Object.fromEntries(Object.entries(res.modelUsage || {}).map(([k, v]) => [k, { cost: v.costUSD, read: v.cacheReadInputTokens, create: v.cacheCreationInputTokens, out: v.outputTokens }])) };
}
const kick = await ask('只回答「就緒」。');
console.log('開場      ', JSON.stringify(kick));
const fork = await ask('只回答「好」。', { resume: kick.id, forkSession: true });
console.log('分出來問  ', JSON.stringify(fork));
const fresh = await ask('只回答「好」。');
console.log('全新 session', JSON.stringify(fresh));
const cont = await ask('只回答「好」。', { resume: kick.id });
console.log('接著原本的問', JSON.stringify(cont));
for (const id of ids) { try { await deleteSession(id, { dir: WORK }); } catch { /* 可能已不存在 */ } }
