#!/usr/bin/env node
// app 圖示：build/icon.svg → build/icon.png（1024）＋ build/icon.icns（macOS，iconutil）。electron-builder 讀 build/ 的這兩個檔。
// 用 mermaid-cli 帶的 headless Chromium 畫 SVG（濾鏡與漸層照瀏覽器的畫法）；圖示檔要進版控，改 SVG 之後跑一次：node tools/build-icon.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = path.join(ROOT, 'build');
const svg = fs.readFileSync(path.join(B, 'icon.svg'), 'utf8');
const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1024, height: 1024, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  const el = await page.$('svg');
  await el.screenshot({ path: path.join(B, 'icon.png'), omitBackground: true });
} finally { await browser.close(); }

// macOS iconset：16～512 各兩種密度
const set = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-icon-')) + '/icon.iconset';
fs.mkdirSync(set);
for (const s of [16, 32, 128, 256, 512]) {
  execFileSync('sips', ['-z', String(s), String(s), path.join(B, 'icon.png'), '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
  execFileSync('sips', ['-z', String(s * 2), String(s * 2), path.join(B, 'icon.png'), '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(B, 'icon.icns')]);
fs.rmSync(path.dirname(set), { recursive: true, force: true });
console.log(`完成：build/icon.png、build/icon.icns（${(fs.statSync(path.join(B, 'icon.icns')).size / 1024).toFixed(0)} KB）`);
