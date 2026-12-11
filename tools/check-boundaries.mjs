#!/usr/bin/env node
// 套件邊界的靜態檢查（第 2 層）。
//
//   node tools/check-boundaries.mjs [--root <repo>]
//
// 規則：
//   I6     packages/core、packages/engine、packages/scenario-runner 不得 import electron、tauri、
//          puppeteer 或任何 packages/shell-* 的程式（靜態 import、動態 import()、require() 都算）。
//   I6-port packages/engine/src/ports.mjs 宣告的 port 不超過 12 個。
//   core   packages/core 不做 I/O：不得 import node:fs、node:child_process、node:net、node:http(s)、node:os。
//   I13    packages/core、packages/engine 的字串常值不得等於預設定義檔裡的 selector、按鈕標籤、
//          hotkey、prompt 範本（這些值只能來自定義檔）。
//   abspath packages/、fixtures/、cassettes/ 的文字檔不得含本機絕對路徑。
//   I8-port packages/core、engine、scenario-runner、mcp-bridge 不得開 TCP 連接埠：不得 import http、https、http2、dgram、tls，
//          .listen( 的第一個參數不得是數字或 port（引擎只開 Unix domain socket 或 named pipe；docs/11 的 I8）。
//   secret packages/、fixtures/、cassettes/、tools/、docs/、specs/ 與 repo 根目錄的 .md 不得含 API key 或登入資訊的樣式（M4）。
//
// 任何一筆違規就以結束碼 1 結束，逐筆列出「檔案:行號 [規則] 說明」。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const ROOT = rootIdx >= 0 ? path.resolve(args[rootIdx + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

function walk(start, exts) {
  if (!fs.existsSync(start)) return [];
  const out = [];
  for (const e of fs.readdirSync(start, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(start, e.name);
    if (e.isDirectory()) out.push(...walk(full, exts));
    else if (!exts || exts.includes(path.extname(e.name))) out.push(full);
  }
  return out.sort();
}

const failures = [];
const fail = (file, line, rule, msg) => failures.push(`${rel(file)}:${line}  [${rule}]  ${msg}`);

// 取出一行裡所有被 import / require 的模組名稱
const IMPORT_RES = [
  /\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
];
function importsOf(line) {
  const out = [];
  for (const re of IMPORT_RES) for (const m of line.matchAll(re)) out.push(m[1]);
  return out;
}

const SHELL_PKGS = [/^electron(\/|$)/, /^@electron\//, /^electron-/, /^@tauri-apps\//, /^tauri(\/|$)/, /^puppeteer/];
const CORE_IO = [/^(node:)?(fs|fs\/promises|child_process|net|http|https|os|dgram|worker_threads)$/];

const SRC_EXTS = ['.mjs', '.js', '.cjs', '.ts', '.mts'];
const guarded = ['core', 'engine', 'scenario-runner'];
for (const pkg of guarded) {
  for (const file of walk(path.join(ROOT, 'packages', pkg, 'src'), SRC_EXTS)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const spec of importsOf(line)) {
        if (SHELL_PKGS.some((re) => re.test(spec))) fail(file, i + 1, 'I6', `不得 import 外殼套件「${spec}」`);
        if (spec.startsWith('.')) {
          const target = rel(path.resolve(path.dirname(file), spec));
          if (/^packages\/shell-/.test(target)) fail(file, i + 1, 'I6', `不得 import 外殼的程式「${spec}」`);
          if (pkg === 'core' && !target.startsWith('packages/core/')) fail(file, i + 1, 'core', `core 只能 import core 自己的程式，不得 import「${spec}」`);
        }
        if (pkg === 'core' && CORE_IO.some((re) => re.test(spec))) fail(file, i + 1, 'core', `core 不做 I/O，不得 import「${spec}」`);
      }
    });
  }
}

// I8-port：不開瀏覽器連得到的網路連接埠（M4 加入；外部 AI 只經 Unix domain socket 或 named pipe 接入）
const NET_PKGS = [/^(node:)?(http|https|http2|dgram|tls)$/];
const TCP_LISTEN = /\.listen\(\s*(\d|\{\s*port\b|port\b|['"]\d)/;
for (const pkg of ['core', 'engine', 'scenario-runner', 'mcp-bridge']) {
  for (const file of walk(path.join(ROOT, 'packages', pkg), SRC_EXTS)) {
    if (/\/test\//.test(rel(file))) continue;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const spec of importsOf(line)) if (NET_PKGS.some((re) => re.test(spec))) fail(file, i + 1, 'I8-port', `不得 import「${spec}」（不開網路連接埠）`);
      if (TCP_LISTEN.test(line)) fail(file, i + 1, 'I8-port', `listen 的對象是連接埠：${line.trim().slice(0, 80)}`);
    });
  }
}

// secret：API key 與登入資訊不得寫進 repo（M4 加入；真實模型冒煙用的是本機既有的登入，不經 repo）
const SECRET = [
  { label: 'Anthropic API key', re: /sk-ant-[A-Za-z0-9_-]{8,}/ },
  { label: 'API key 指派', re: /(ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_API_KEY)\s*[=:]\s*['"]?[A-Za-z0-9_-]{12,}/ },
  { label: 'Bearer token', re: /Bearer\s+[A-Za-z0-9._-]{20,}/ },
];
const secretFiles = [
  ...['packages', 'fixtures', 'cassettes', 'tools', 'docs', 'specs'].flatMap((d) => walk(path.join(ROOT, d), [...SRC_EXTS, '.md', '.yaml', '.yml', '.json', '.ndjson', '.html', '.txt'])),
  ...(fs.existsSync(ROOT) ? fs.readdirSync(ROOT).filter((f) => f.endsWith('.md')).map((f) => path.join(ROOT, f)) : []),
];
for (const file of secretFiles) {
  if (/tools\/check-boundaries\.mjs$|packages\/engine\/test\/boundaries\.test\.mjs$/.test(rel(file))) continue;
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const r of SECRET) if (r.re.test(line)) fail(file, i + 1, 'secret', `${r.label}`);
  });
}

// port 數量上限
const portsFile = path.join(ROOT, 'packages', 'engine', 'src', 'ports.mjs');
if (fs.existsSync(portsFile)) {
  const m = /export const PORTS = \[([\s\S]*?)\]/.exec(fs.readFileSync(portsFile, 'utf8'));
  const n = m ? (m[1].match(/'[A-Za-z]+Port'/g) || []).length : 0;
  if (!m) fail(portsFile, 1, 'I6-port', '找不到 export const PORTS = [...]');
  else if (n > 12) fail(portsFile, 1, 'I6-port', `port 有 ${n} 個，上限 12 個`);
}

// I13：預設定義檔裡會因人而異的值，不得以字串常值出現在 core、engine
const forbidden = new Map(); // 值 → 來源
const defaults = path.join(ROOT, 'specs', 'config-defaults');
const add = (v, src) => { if (typeof v === 'string' && v.trim().length >= 2) forbidden.set(v, src); };
for (const f of walk(path.join(defaults, 'deck-profiles'), ['.yaml'])) {
  const d = YAML.parse(fs.readFileSync(f, 'utf8'));
  const src = rel(f);
  for (const k of ['all', 'any', 'none']) for (const c of d?.detect?.[k] || []) add(c.selector, src);
  add(d?.slide_selector, src);
  for (const s of d?.title_selectors || []) add(s, src);
}
const qaFile = path.join(defaults, 'quick-actions.yaml');
if (fs.existsSync(qaFile)) {
  for (const a of YAML.parse(fs.readFileSync(qaFile, 'utf8'))?.actions || []) {
    if (a.label.length >= 3) add(a.label, rel(qaFile));
    add(a.hotkey, rel(qaFile));
    add(a.prompt_template, rel(qaFile));
  }
}
const hkFile = path.join(defaults, 'hotkeys.yaml');
if (fs.existsSync(hkFile)) {
  for (const a of Object.values(YAML.parse(fs.readFileSync(hkFile, 'utf8'))?.actions || {})) {
    if (typeof a.keys === 'string') add(a.keys, rel(hkFile));
  }
}
const STR_RE = /(['"`])((?:\\.|(?!\1).)*)\1/g;
for (const pkg of ['core', 'engine']) {
  for (const file of walk(path.join(ROOT, 'packages', pkg, 'src'), SRC_EXTS)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const m of line.matchAll(STR_RE)) {
        if (forbidden.has(m[2])) fail(file, i + 1, 'I13', `字串「${m[2]}」寫死在程式裡；它屬於 ${forbidden.get(m[2])}`);
      }
    });
  }
}

// 絕對路徑
const ABS = [
  { label: '使用者家目錄', re: /\/Users\/[^\s/<>{}'"`]+/ },
  { label: '家目錄', re: /\/home\/[a-z_][\w.-]*\// },
  { label: 'Windows 磁碟機', re: /(^|[^A-Za-z])[A-Za-z]:\\\\?[A-Za-z]/ },
  { label: '暫存目錄', re: /\/(private\/)?tmp\/[\w.-]/ },
];
const TEXT_EXTS = [...SRC_EXTS, '.md', '.yaml', '.yml', '.json', '.ndjson', '.html', '.txt'];
for (const dir of ['packages', 'fixtures', 'cassettes']) {
  for (const file of walk(path.join(ROOT, dir), TEXT_EXTS)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const r of ABS) if (r.re.test(line)) fail(file, i + 1, '絕對路徑', `${r.label}：${line.trim().slice(0, 80)}`);
    });
  }
}

console.log(`套件邊界檢查：I6、core 無 I/O、I13（${forbidden.size} 個設定值）、絕對路徑、I8-port、secret`);
if (failures.length) {
  for (const f of failures) console.log(`    ${f}`);
  console.log(`結果：失敗，${failures.length} 筆。`);
  process.exit(1);
}
console.log('結果：通過。');
