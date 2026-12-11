#!/usr/bin/env node
// 一個指令跑完全部驗證。
//
//   npm run verify                        全部檢查
//   npm run verify -- --only banned,abspath   只跑指定的檢查
//   npm run verify -- --no-cache          Mermaid 不沿用快取，全部重新轉檔
//   npm run verify -- --fast              快層（pre-commit 用，目標 30 秒內）：冒煙只跑 FAST_SMOKE 列的檔；完整的在 pre-push 跑
//
// 檢查項目：
//   specs    規格驗證（委派 specs/tools/validate.mjs；它也涵蓋 specs/ 內的禁字與絕對路徑）
//   banned   禁字（README.md、docs/、design/ 的文件與設定檔）
//   abspath  絕對路徑（README.md、docs/、design/ 的文件與設定檔）
//   mermaid  Mermaid 圖能否轉檔（README.md、docs/、specs/ 內所有 .md）
//   canvas   UI 擬稿畫布的產出是否與原始檔一致（委派 design/ui-canvas/build.mjs --check）
//   boundary 套件邊界（委派 tools/check-boundaries.mjs：I6、core 無 I/O、I13、絕對路徑）
//   tests    packages/ 的測試（node --test）：M1 的 S12、S15、S16、M2 的 S01、S02、S06、S13、M3 的 S05、S07、S09 與掛錯格劇情、M4 的 S03、S04、S08、S10（mock 卡帶，不連網）在無視窗外殼執行，
//            以及 Electron 外殼的冒煙測試（真的開視窗；找不到 Electron 執行檔時失敗）
//
// 任何一項失敗就以結束碼 1 結束，並逐筆列出「檔案:行號 [規則] 說明」。

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const args = process.argv.slice(2);
const noCache = args.includes('--no-cache');
const fast = args.includes('--fast');
// 快層的冒煙檔：單獨執行都在 4 秒以內（2026-12-11 關掉其他 Electron 逐檔實測），涵蓋開簡報、標記、筆記、
// 修訂、AI（mock）、播放、選取、Markdown、首頁、debug、語音輸入、示範解說一輪（2 頁專用簡報）。
// smoke-reopen（4.4 秒）2026-12-11 移出：加進 smoke-demo 後快層實測 27.7–29.8 秒，太貼近 30 秒的目標。其他冒煙檔只在完整層（pre-push）跑。
const FAST_SMOKE = ['smoke', 'smoke-m3', 'smoke-m3b', 'smoke-m4', 'smoke-play', 'smoke-pick', 'smoke-md', 'smoke-front', 'smoke-debug', 'smoke-dictate', 'smoke-demo']
  .map((n) => `packages/shell-electron/test/${n}.test.mjs`);
const FAST_BUDGET_S = 30;
const onlyIdx = args.indexOf('--only');
const ALL = ['specs', 'banned', 'abspath', 'mermaid', 'canvas', 'boundary', 'tests'];
const only = onlyIdx >= 0 && args[onlyIdx + 1] ? args[onlyIdx + 1].split(',').map((s) => s.trim()) : ALL;
const unknown = only.filter((id) => !ALL.includes(id));
if (unknown.length) {
  console.error(`不認得的檢查項目：${unknown.join('、')}。可用的項目：${ALL.join('、')}`);
  process.exit(2);
}

// ───────────────────────── 共用 ─────────────────────────

function walk(start, exts) {
  const out = [];
  if (!fs.existsSync(start)) return out;
  const stat = fs.statSync(start);
  if (stat.isFile()) return exts.includes(path.extname(start)) ? [start] : [];
  for (const entry of fs.readdirSync(start, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(start, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.includes(path.extname(entry.name))) out.push(full);
  }
  return out.sort();
}

const DOC_TEXT_EXTS = ['.md', '.yaml', '.yml', '.json', '.txt'];
// design/ 只看文件與設定檔；畫板本身是 HTML，不在這兩項檢查的範圍
const docFiles = () => [
  ...walk(path.join(ROOT, 'README.md'), DOC_TEXT_EXTS),
  ...walk(path.join(ROOT, 'docs'), DOC_TEXT_EXTS),
  ...walk(path.join(ROOT, 'design'), DOC_TEXT_EXTS),
];

function scanLines(files, rules) {
  const failures = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const rule of rules) {
        if (rule.re.test(line)) {
          failures.push(`${rel(file)}:${i + 1}  [${rule.label}]  ${line.trim().slice(0, 100)}`);
        }
      }
    });
  }
  return { checked: files.length, failures };
}

// ───────────────────────── specs ─────────────────────────

function checkSpecs() {
  const script = path.join(ROOT, 'specs', 'tools', 'validate.mjs');
  if (!fs.existsSync(script)) {
    return { summary: '找不到驗證腳本', failures: [`${rel(script)}  [缺檔]  規格驗證腳本不存在`] };
  }
  const run = spawnSync(process.execPath, [script], { cwd: ROOT, encoding: 'utf8' });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  const lines = output.split('\n');
  const resultLine = lines.filter((l) => l.startsWith('結果：')).pop() || `結束碼 ${run.status}`;
  if (run.status === 0) return { summary: resultLine.replace(/^結果：/, ''), failures: [] };
  // 失敗：取「失敗明細」區塊（一行一筆：檔案路徑[:行號]  [規則]  原因）
  const failures = [];
  const start = lines.findIndex((l) => l.startsWith('失敗明細'));
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      if (line.startsWith('---')) break;
      if (line.trim()) failures.push(line.trim());
    }
  }
  // 沒有明細區塊時，退回列出未通過的類別；再沒有就列出輸出的最後 15 行，不讓失敗變成沒有說明
  if (!failures.length) failures.push(...lines.filter((l) => l.startsWith('[失敗]')));
  if (!failures.length) failures.push(...lines.filter((l) => l.trim()).slice(-15));
  return { summary: resultLine.replace(/^結果：/, ''), failures };
}

// ───────────────────────── 禁字 ─────────────────────────

function checkBanned() {
  const words = ['合理', 'trade-off', 'out-of-scope', '接受 residual', '自然 migrate', '通常', '應該沒問題'];
  const rules = words.map((w) => ({
    label: `禁字「${w}」`,
    re: new RegExp(w.replace(/[-]/g, '\\-').replace(/ /g, '\\s*'), 'i'),
  }));
  const { checked, failures } = scanLines(docFiles(), rules);
  return { summary: `${checked} 個檔案`, failures };
}

// ───────────────────────── 絕對路徑 ─────────────────────────

function checkAbsPath() {
  const rules = [
    { label: '絕對路徑：使用者家目錄', re: /\/Users\/[^\s/<>{}]+/ },
    { label: '絕對路徑：家目錄', re: /\/home\/[a-z_][\w.-]*\// },
    { label: '絕對路徑：Windows 磁碟機', re: /(^|[^A-Za-z])[A-Za-z]:\\/ },
    { label: '絕對路徑：以波浪號開頭', re: /(^|[\s"'`(=:：，。、])~\// },
  ];
  const { checked, failures } = scanLines(docFiles(), rules);
  return { summary: `${checked} 個檔案`, failures };
}

// ───────────────────────── Mermaid ─────────────────────────

function mermaidBlocks() {
  const files = [
    ...walk(path.join(ROOT, 'README.md'), ['.md']),
    ...walk(path.join(ROOT, 'docs'), ['.md']),
    ...walk(path.join(ROOT, 'specs'), ['.md']),
  ];
  const blocks = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    let start = -1;
    let buf = [];
    lines.forEach((line, i) => {
      if (start < 0 && /^```mermaid\s*$/.test(line)) { start = i + 1; buf = []; return; }
      if (start >= 0 && /^```\s*$/.test(line)) {
        blocks.push({ file, line: start, code: buf.join('\n') + '\n' });
        start = -1;
        return;
      }
      if (start >= 0) buf.push(line);
    });
    if (start >= 0) blocks.push({ file, line: start, code: null });
  }
  return blocks;
}

function runMmdc(bin, input, output) {
  return new Promise((resolve) => {
    const child = spawn(bin, ['-q', '-i', input, '-o', output], { cwd: ROOT });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('error', (e) => resolve({ code: 1, log: String(e) }));
    child.on('close', (code) => resolve({ code, log }));
  });
}

async function checkMermaid() {
  const blocks = mermaidBlocks();
  const failures = [];
  const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'mmdc.cmd' : 'mmdc');
  if (blocks.length && !fs.existsSync(bin)) {
    return { summary: `${blocks.length} 張`, failures: [`${rel(bin)}  [缺少工具]  找不到 mermaid-cli，請先執行 npm install`] };
  }
  const pkgPath = path.join(ROOT, 'node_modules', '@mermaid-js', 'mermaid-cli', 'package.json');
  const cliVersion = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version : 'unknown';
  const cacheFile = path.join(ROOT, 'node_modules', '.cache', 'mwai-verify', 'mermaid-pass.json');
  let cache = {};
  if (!noCache && fs.existsSync(cacheFile)) {
    try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = {}; }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-verify-'));
  let cached = 0;
  const todo = [];
  for (const b of blocks) {
    if (b.code === null) {
      failures.push(`${rel(b.file)}:${b.line}  [Mermaid]  區塊沒有結尾的 \`\`\``);
      continue;
    }
    b.hash = createHash('sha256').update(`${cliVersion}\n${b.code}`).digest('hex');
    if (cache[b.hash]) cached += 1;
    else todo.push(b);
  }
  const queue = [...todo];
  const worker = async () => {
    for (let b = queue.shift(); b; b = queue.shift()) {
      const input = path.join(tmp, `${b.hash.slice(0, 16)}.mmd`);
      const output = path.join(tmp, `${b.hash.slice(0, 16)}.svg`);
      fs.writeFileSync(input, b.code);
      const { code, log } = await runMmdc(bin, input, output);
      const svg = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
      const ok = code === 0 && svg.length > 0 && !/Syntax error in text/i.test(svg);
      if (ok) cache[b.hash] = true;
      else {
        const reason = log.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' ｜ ') || `mmdc 結束碼 ${code}，沒有產出圖檔`;
        failures.push(`${rel(b.file)}:${b.line}  [Mermaid 無法轉檔]  ${reason.slice(0, 240)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(cache));
  failures.sort();
  return { summary: `${blocks.length} 張，其中 ${cached} 張沿用快取`, failures };
}

// ───────────────────────── UI 擬稿畫布 ─────────────────────────

function checkCanvas() {
  const script = path.join(ROOT, 'design', 'ui-canvas', 'build.mjs');
  if (!fs.existsSync(script)) {
    return { summary: '找不到產生程式', failures: [`${rel(script)}  [缺檔]  畫布的產生程式不存在`] };
  }
  const run = spawnSync(process.execPath, [script, '--check'], { cwd: ROOT, encoding: 'utf8' });
  const lines = `${run.stdout || ''}${run.stderr || ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  if (run.status === 0) return { summary: lines.pop() || '一致', failures: [] };
  const files = lines.filter((l) => l.startsWith('design/'));
  const failures = files.length
    ? files.map((f) => `${f}  [畫布產出過期]  與 design/ui-canvas/src/ 不一致，請執行 npm run canvas:build`)
    : lines.slice(-5).map((l) => `design/ui-canvas/build.mjs  [畫布產生失敗]  ${l.slice(0, 200)}`);
  return { summary: `${failures.length} 筆`, failures };
}

// ───────────────────────── 套件邊界 ─────────────────────────

function checkBoundary() {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-boundaries.mjs')], { cwd: ROOT, encoding: 'utf8' });
  const lines = `${run.stdout || ''}${run.stderr || ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  if (run.status === 0) return { summary: lines[0] || '通過', failures: [] };
  const failures = lines.filter((l) => /\[[^\]]+\]/.test(l));
  return { summary: lines.pop() || `結束碼 ${run.status}`, failures: failures.length ? failures : lines.slice(-10) };
}

// ───────────────────────── 測試 ─────────────────────────

// 分兩輪依序執行：先跑無視窗的測試，再跑會啟動 Electron 的冒煙測試。
// 原因：劇情腳本的 within_ms 量的是真實時鐘（例 S05 release 規格 50 毫秒，單獨執行實測 2.5–10 毫秒），
// 和兩個 Electron 程序同時跑時曾量到 159.6 毫秒而偶發失敗。分輪不改變涵蓋的測試，只去掉 CPU 爭用。
function listTests(dir = path.join(ROOT, 'packages')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name === 'node_modules') return [];
    const p = path.join(dir, d.name);
    return d.isDirectory() ? listTests(p) : d.name.endsWith('.test.mjs') ? [path.relative(ROOT, p)] : [];
  }).sort();
}
const isElectronSmoke = (f) => /^packages\/shell-electron\/test\/smoke[^/]*\.test\.mjs$/.test(f.split(path.sep).join('/'));
// M4：測試一律用 mock 卡帶與注入的假 SDK。拿掉指向真實 SDK 與 API key 的環境變數，任何測試誤用真實模型都會因為載入不到 SDK 而失敗
// （root 的 node_modules 沒有裝 SDK；agents-m4 的「verify 環境」測試在 MWAI_VERIFY=1 時確認這一點）。
const TEST_ENV = (() => { const env = { ...process.env, MWAI_VERIFY: '1' }; delete env.MWAI_CLAUDE_SDK_DIR; delete env.ANTHROPIC_API_KEY; return env; })();
function runTap(globs, extra = []) {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...extra, ...globs], { cwd: ROOT, encoding: 'utf8', timeout: 600000, env: TEST_ENV });
  const out = `${run.stdout || ''}${run.stderr || ''}`;
  const num = (k) => Number((new RegExp(`^# ${k} (\\d+)`, 'm').exec(out) || [])[1] ?? NaN);
  return { status: run.status, out, tests: num('tests'), pass: num('pass'), fail: num('fail') };
}

function checkTests() {
  const all = [...listTests(), ...listTests(path.join(ROOT, 'tools'))];   // tools/ 的守門腳本也有測試（check-push）
  const runs = [
    runTap(all.filter((f) => !isElectronSmoke(f))),
    // M3B：Electron 冒煙測試增加到 4 個檔，同時開 4 個 Electron 時在高負載下偶發失敗；限制同時 2 個檔
    runTap(all.filter((f) => isElectronSmoke(f) && (!fast || FAST_SMOKE.includes(f.split(path.sep).join('/')))), ['--test-concurrency=2']),
  ];
  const sum = (k) => runs.reduce((a, r) => a + r[k], 0);
  const smokeFiles = all.filter(isElectronSmoke).length;
  const layer = fast ? `；快層：冒煙 ${FAST_SMOKE.length}/${smokeFiles} 個檔，其餘在 pre-push 的完整層` : '';
  const summary = `${sum('tests')} 項，通過 ${sum('pass')}，失敗 ${sum('fail')}（無視窗 ${runs[0].tests} 項、Electron 冒煙 ${runs[1].tests} 項，分兩輪${layer}）`;
  if (runs.every((r) => r.status === 0 && r.fail === 0 && r.tests > 0)) return { summary, failures: [] };
  // 每個失敗附上 error 區塊的前 4 行（偶發失敗時才有線索；M3B）
  const failures = runs.flatMap((r) => {
    const lines = r.out.split('\n');
    return lines.flatMap((l, i) => {
      if (!/^\s*not ok /.test(l)) return [];
      const e = lines.slice(i + 1, i + 40).findIndex((x) => /^\s*error: /.test(x));
      const detail = e < 0 ? [] : lines.slice(i + 2 + e, i + 6 + e).map((x) => `      ${x.trim().slice(0, 200)}`);
      return [`packages/  [測試失敗]  ${l.trim()}`, ...detail];
    });
  });
  return { summary, failures: failures.length ? failures : runs.filter((r) => r.status !== 0 || !(r.tests > 0)).map((r) => `packages/  [測試失敗]  結束碼 ${r.status}，測試 ${r.tests} 項`) };
}

// ───────────────────────── 主流程 ─────────────────────────

const CHECKS = {
  specs: { title: '規格驗證（specs/）', run: checkSpecs },
  banned: { title: '禁字（README.md、docs/、design/）', run: checkBanned },
  abspath: { title: '絕對路徑（README.md、docs/、design/）', run: checkAbsPath },
  mermaid: { title: 'Mermaid 轉檔（所有 .md）', run: checkMermaid },
  canvas: { title: 'UI 擬稿畫布（design/ui-canvas/）', run: checkCanvas },
  boundary: { title: '套件邊界（packages/、fixtures/、cassettes/）', run: checkBoundary },
  tests: { title: '測試、M1 到 M4 劇情腳本（M4 用 mock 卡帶）、Electron 冒煙測試（含 M3B 真簡報問題的重現）（packages/、tools/）', run: checkTests },
};

const T_START = Date.now();
console.log(`MeetingWithAI 驗證${fast ? '（快層）' : ''}`);
console.log('='.repeat(60));
let failedChecks = 0;
let failedItems = 0;
for (const id of ALL) {
  if (!only.includes(id)) continue;
  const started = Date.now();
  const { summary, failures } = await CHECKS[id].run();
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const ok = failures.length === 0;
  console.log(`${ok ? '[通過]' : '[失敗]'} ${CHECKS[id].title}：${summary}（${secs} 秒）`);
  if (!ok) {
    failedChecks += 1;
    failedItems += failures.length;
    for (const f of failures) console.log(`    ${f}`);
  }
}
console.log('-'.repeat(60));
if (failedChecks) {
  console.log(`結果：失敗。${failedChecks} 項檢查未通過，共 ${failedItems} 筆。`);
  process.exit(1);
}
const totalS = (Date.now() - T_START) / 1000;
console.log(`結果：全部通過（${only.length} 項檢查，${totalS.toFixed(1)} 秒）。`);
// 快層超過 30 秒只提醒、不擋提交：時間受機器負載影響（例如同時開著其他 Electron 會慢一倍以上），擋下會讓提交隨機失敗
if (fast && totalS > FAST_BUDGET_S) console.log(`[提醒] 快層花了 ${totalS.toFixed(1)} 秒，超過 ${FAST_BUDGET_S} 秒的目標。先關掉其他 Electron 再看一次；還是超過就把最慢的冒煙檔移出 FAST_SMOKE。`);
