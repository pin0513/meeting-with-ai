#!/usr/bin/env node
// 以無視窗外殼執行劇情腳本。
//
//   node packages/scenario-runner/bin/mwai-scenario.mjs [--mode test|demo] [--keep] <腳本…>
//   npm run scenario -- specs/scenarios/S15-portable-meeting-dir.scenario.yaml
//
// --mode test（預設）：最快速度，只印每份腳本的結果與失敗的步驟。
// --mode demo：每一步印出旁白（say）與這一步產生的事實，步驟之間停 400 毫秒。仍然沒有視窗（有視窗的演示屬於 M2）。
// --keep：保留沙箱目錄，印出位置，方便打開會議目錄看。
// 任何一份腳本失敗就以結束碼 1 結束。
import path from 'node:path';
import { runScenarioFile } from '../index.mjs';

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--mode');
const mode = modeIdx >= 0 ? args[modeIdx + 1] : 'test';
const keepSandbox = args.includes('--keep');
const files = args.filter((a, i) => !a.startsWith('--') && !(modeIdx >= 0 && i === modeIdx + 1));
if (!files.length || !['test', 'demo'].includes(mode)) {
  console.error('用法：mwai-scenario [--mode test|demo] [--keep] <腳本…>');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
for (const file of files) {
  const steps = [];
  const r = await runScenarioFile(path.resolve(file), {
    mode,
    keepSandbox,
    onStep: (s) => steps.push(s),
  });
  if (mode === 'demo') {
    for (const s of steps) {
      console.log(`${s.ok ? '  ✓' : '  ✗'} ${s.id}　${s.say}`);
      if (s.facts.length) console.log(`      事實：${s.facts.join('、')}`);
      await sleep(400);
    }
  }
  console.log(`${r.ok ? '[通過]' : '[失敗]'} ${r.id}：${r.steps.length} 步，${(r.durationMs / 1000).toFixed(1)} 秒`);
  for (const s of r.steps.filter((x) => !x.ok)) {
    console.log(`    步驟 ${s.id}：`);
    for (const f of s.failures) console.log(`      - ${f}`);
  }
  if (r.sandbox) console.log(`    沙箱：${r.sandbox}`);
  if (!r.ok) failed += 1;
}
console.log(failed ? `結果：失敗，${failed}/${files.length} 份腳本沒有通過。` : `結果：全部通過（${files.length} 份）。`);
process.exit(failed ? 1 : 0);
