// 筆記語音輸入的轉寫器（docs/14 E8）：找模型、沒模型時的提示、假轉寫
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTranscriber, findModel, NO_MODEL_HINT } from '../src/stt.mjs';

test('findModel：環境變數優先；否則挑 MeetingWithAI/models 裡最大的 ggml-*.bin；沒有回 null', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-stt-'));
  try {
    assert.equal(findModel(home, {}), null);
    const dir = path.join(home, 'MeetingWithAI', 'models');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ggml-base.bin'), Buffer.alloc(10));
    fs.writeFileSync(path.join(dir, 'ggml-small.bin'), Buffer.alloc(20));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    assert.equal(findModel(home, {}), path.join(dir, 'ggml-small.bin'));
    assert.equal(findModel(home, { MWAI_WHISPER_MODEL: path.join(dir, 'ggml-base.bin') }), path.join(dir, 'ggml-base.bin'));
    assert.equal(findModel(home, { MWAI_WHISPER_MODEL: path.join(dir, 'nope.bin') }), null, '指定了但檔案不存在：不退回找目錄（不默默換模型）');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('沒有模型：不可用，理由含模型位置與 macOS 聽寫的替代做法；轉寫直接丟錯，不回空字串', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mwai-stt-'));
  try {
    const t = createTranscriber('whisper', { home, env: { PATH: process.env.PATH } });
    assert.equal(t.available, false);
    assert.match(t.reason, /ggml/);
    if (t.reason.includes(NO_MODEL_HINT)) assert.match(t.reason, /按兩下 Fn/);
    await assert.rejects(() => t.transcribe(new Uint8Array(10)));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('fake 與 off：fake 回固定文字（可用環境變數換）、空錄音丟錯；off 不可用', async () => {
  const f = createTranscriber('fake', { env: { MWAI_STT_FAKE_TEXT: '你好' } });
  assert.equal(f.available, true);
  assert.equal(await f.transcribe(new Uint8Array(5)), '你好');
  await assert.rejects(() => f.transcribe(new Uint8Array(0)), /沒有錄到聲音/);
  assert.equal(createTranscriber('off').available, false);
});
