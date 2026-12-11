// 推送前守門（tools/check-push.mjs，docs/20 的 O1）。整合測試在暫存目錄建一個真的 git repo。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOREPLY, checkPush, commitProblems, parseDenylist, parsePushLines } from '../check-push.mjs';

const OK = '11343366+someone@users.noreply.github.com';
const ZERO = '0'.repeat(40);

test('noreply 信箱：只認 GitHub 的「數字+帳號@users.noreply.github.com」', () => {
  assert.equal(NOREPLY.test(OK), true);
  for (const bad of ['someone@users.noreply.github.com', 'dev@acme-corp.example', `${OK}.evil.com`, '']) assert.equal(NOREPLY.test(bad), false, bad);
});

test('清單檔：略過空行與註解，不分大小寫', () => {
  const deny = parseDenylist('# 公司\nacme-corp\n\n  /home/alice  \n');
  assert.equal(deny.length, 2);
  assert.equal(deny[0].test('ACME-Corp 的報告'), true);
});

test('commit 檢查：作者、提交者、訊息各自報出來', () => {
  const p = commitProblems([{ sha: 'a'.repeat(40), authorEmail: 'dev@acme-corp.example', committerEmail: OK, message: '修 acme-corp 的單' }], parseDenylist('acme-corp'));
  assert.equal(p.length, 2);
  assert.match(p[0], /作者信箱不是 GitHub noreply/);
  assert.match(p[1], /commit 訊息含禁止公開的字/);
  assert.deepEqual(commitProblems([{ sha: 'b'.repeat(40), authorEmail: OK, committerEmail: OK, message: '乾淨' }], parseDenylist('acme-corp')), []);
});

test('pre-push 的 stdin：刪除分支不檢查', () => {
  const u = parsePushLines(`refs/heads/a ${'1'.repeat(40)} refs/heads/a ${ZERO}\n(delete) ${ZERO} refs/heads/b ${'2'.repeat(40)}\n`);
  assert.deepEqual(u.map((x) => x.localRef), ['refs/heads/a']);
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-push-'));
  const g = (args, env = {}) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(dir, 'local'));
  fs.writeFileSync(path.join(dir, 'local', 'public-denylist.txt'), 'acme-corp\n');
  const commit = (file, text, email) => {
    fs.writeFileSync(path.join(dir, file), text);
    g(['add', file]);
    g(['commit', '-q', '-m', `改 ${file}`], { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: email });
    return g(['rev-parse', 'HEAD']);
  };
  const run = (sha) => checkPush({ cwd: dir, remote: 'origin', stdin: `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`, denylistPath: path.join(dir, 'local', 'public-denylist.txt') });
  return { dir, g, commit, run };
}

test('整合：沒啟用守門就不檢查（別人的 clone 推到自己的 fork）', () => {
  const r = repo();
  assert.deepEqual(r.run(r.commit('a.md', 'hi', 'dev@acme-corp.example')), []);
});

test('整合：啟用後，公司信箱的 commit 擋下；乾淨的 commit 通過', () => {
  const r = repo();
  r.g(['config', 'mwai.publicGuard', 'true']);
  assert.deepEqual(r.run(r.commit('a.md', 'hi', OK)), []);
  const p = r.run(r.commit('b.md', 'hi', 'dev@acme-corp.example'));
  assert.equal(p.filter((x) => /信箱不是 GitHub noreply/.test(x)).length, 2);
  assert.equal(p.some((x) => /commit 訊息/.test(x)), false);
});

test('整合：啟用後，檔案內容含清單的字就擋下，並指出檔名', () => {
  const r = repo();
  r.g(['config', 'mwai.publicGuard', 'true']);
  const p = r.run(r.commit('notes.md', '這是 ACME-CORP 的會議', OK));
  assert.deepEqual(p, ['refs/heads/main 的檔案 notes.md 含禁止公開的字（清單第 1 條）']);
});

test('整合：雜湊值裡碰巧拼出清單的字不擋（package-lock 的 integrity）；同一個檔在別處真的出現就擋', () => {
  const r = repo();
  r.g(['config', 'mwai.publicGuard', 'true']);
  fs.writeFileSync(path.join(r.dir, 'local', 'public-denylist.txt'), 'acmecorp\n');
  const lock = '{ "integrity": "sha512-KSVgmQmzAcmeCorpX0jAaa9U8uW8bbfyS2fWw==" }\n';
  assert.deepEqual(r.run(r.commit('package-lock.json', lock, OK)), []);
  const p = r.run(r.commit('package-lock.json', `${lock}{ "resolved": "https://acmecorp.example/npm/x.tgz" }\n`, OK));
  assert.deepEqual(p, ['refs/heads/main 的檔案 package-lock.json 含禁止公開的字（清單第 1 條）']);
});

test('整合：啟用了卻沒有清單檔，一律擋下', () => {
  const r = repo();
  r.g(['config', 'mwai.publicGuard', 'true']);
  fs.rmSync(path.join(r.dir, 'local', 'public-denylist.txt'));
  const p = r.run(r.commit('a.md', 'hi', OK));
  assert.equal(p.length, 1);
  assert.match(p[0], /找不到清單檔/);
});
