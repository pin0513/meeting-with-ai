#!/usr/bin/env node
// 推送前守門（docs/20 的 O1）：公開 repo 不能出現公司信箱、公司名稱、本機路徑。
// 由 .githooks/pre-push 呼叫；只在這個 clone 設了 git config mwai.publicGuard=true 時生效，
// 其他人 clone 下來、推到自己的 fork 不受影響。
//
// 兩項檢查，任一項不過就中止推送：
//   1. 要推的每個 commit，作者與提交者的信箱都是 GitHub noreply 信箱。
//   2. 要推的 commit 的檔案內容與 commit 訊息，都不含 local/public-denylist.txt 列的字串（每行一個正規表示式，不分大小寫）。
//      清單檔放在 local/（不進版控），因為清單本身就是不能公開的字。檔案內容比對前去掉雜湊值（見 stripHashes）。啟用守門卻找不到清單，一律擋下。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOREPLY = /^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/;
const ZERO = /^0+$/;

/** 讀清單檔的內容：空行與 # 開頭的行略過；每行編成不分大小寫的正規表示式。 */
export function parseDenylist(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => new RegExp(l, 'i'));
}

// 雜湊值（npm 的 integrity「sha512-<base64>」等）是隨機字元，偶爾會拼出清單裡的字（2026-12-11 package-lock.json 兩筆誤擋）：比對前去掉
const HASH = /\bsha(?:1|256|384|512)-[A-Za-z0-9+/]+=*/g;
export const stripHashes = (text) => text.replace(HASH, 'sha-…');

/** commits：[{ sha, authorEmail, committerEmail, message }]。回傳問題清單（字串），空陣列代表通過。 */
export function commitProblems(commits, deny = []) {
  const out = [];
  for (const c of commits) {
    const short = c.sha.slice(0, 7);
    if (!NOREPLY.test(c.authorEmail)) out.push(`${short} 作者信箱不是 GitHub noreply：${c.authorEmail}`);
    if (!NOREPLY.test(c.committerEmail)) out.push(`${short} 提交者信箱不是 GitHub noreply：${c.committerEmail}`);
    for (const re of deny) if (re.test(c.message)) out.push(`${short} commit 訊息含禁止公開的字（清單第 ${deny.indexOf(re) + 1} 條）`);
  }
  return out;
}

/** pre-push 從 stdin 收到的每一行：<local ref> <local sha> <remote ref> <remote sha>。刪除分支（local sha 全 0）不用檢查。 */
export function parsePushLines(text) {
  return text.split(/\r?\n/).filter(Boolean).map((l) => {
    const [localRef, localSha, remoteRef, remoteSha] = l.split(' ');
    return { localRef, localSha, remoteRef, remoteSha };
  }).filter((u) => !ZERO.test(u.localSha));
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** 實際檢查一次推送。回傳問題清單。 */
export function checkPush({ cwd, remote, stdin, denylistPath }) {
  let guard = '';
  try { guard = git(cwd, ['config', '--get', 'mwai.publicGuard']).trim(); } catch (e) { if (e.status !== 1) throw e; }   // 沒設定時 git 回 1
  if (guard !== 'true') return [];
  if (!fs.existsSync(denylistPath)) return [`守門已啟用（mwai.publicGuard=true），但找不到清單檔 ${path.relative(cwd, denylistPath)}`];
  const deny = parseDenylist(fs.readFileSync(denylistPath, 'utf8'));
  const problems = [];
  for (const u of parsePushLines(stdin)) {
    const range = ZERO.test(u.remoteSha) ? [u.localSha, '--not', `--remotes=${remote}`] : [`${u.remoteSha}..${u.localSha}`];
    const log = git(cwd, ['log', '--format=%H%x1f%ae%x1f%ce%x1f%B%x1e', ...range]);
    const commits = log.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
      const [sha, authorEmail, committerEmail, message] = r.split('\x1f');
      return { sha, authorEmail, committerEmail, message };
    });
    problems.push(...commitProblems(commits, deny));
    deny.forEach((re, i) => {
      let hits = '';
      try { hits = git(cwd, ['grep', '-I', '-i', '-l', '-E', re.source, u.localSha]); } catch (e) { if (e.status !== 1) throw e; }
      for (const f of hits.split('\n').filter(Boolean).filter((f) => re.test(stripHashes(git(cwd, ['show', f]))))) problems.push(`${u.localRef} 的檔案 ${f.replace(`${u.localSha}:`, '')} 含禁止公開的字（清單第 ${i + 1} 條）`);
    });
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cwd = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const problems = checkPush({ cwd, remote: process.argv[2] ?? 'origin', stdin: fs.readFileSync(0, 'utf8'), denylistPath: path.join(cwd, 'local', 'public-denylist.txt') });
  if (problems.length) {
    console.error('pre-push：這次推送含不能公開的內容，已中止。');
    for (const p of problems) console.error(`  - ${p}`);
    console.error('作者信箱的問題：git config user.email 設成 GitHub noreply 信箱後，重寫那幾個 commit 再推。');
    process.exit(1);
  }
}
