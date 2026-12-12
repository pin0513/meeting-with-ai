#!/usr/bin/env node
// 把 git 的 hook 目錄指到版控內的 .githooks/。
// npm install 時會自動執行（package.json 的 prepare），也可以手動執行 npm run hooks:install。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!fs.existsSync(path.join(ROOT, '.git'))) {
  console.log('這個目錄還不是 git repo，略過 hook 設定。執行 git init 之後再跑 npm run hooks:install。');
  process.exit(0);
}

const hook = path.join(ROOT, '.githooks', 'pre-commit');
if (!fs.existsSync(hook)) {
  console.error('找不到 .githooks/pre-commit，無法設定提交前檢查。');
  process.exit(1);
}
for (const f of fs.readdirSync(path.join(ROOT, '.githooks'))) fs.chmodSync(path.join(ROOT, '.githooks', f), 0o755);   // pre-commit、pre-push
execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: ROOT, stdio: 'inherit' });
console.log('已設定 core.hooksPath=.githooks：每次 git commit 之前會執行 npm run verify；commit 之後，裝過 Mac app（npm run app:install）的機器會在背景更新 app。');
