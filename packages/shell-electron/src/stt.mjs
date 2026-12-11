// 筆記的語音輸入（docs/14 E8）：側欄錄音（MediaRecorder，webm/opus）→ ffmpeg 轉 16 kHz 單聲道 wav → whisper-cli 轉文字。
// 全部在本機跑，不上傳。模型（ggml-*.bin）要自己下載；沒有模型時回 unavailable 與提示，側欄改提示用 macOS 聽寫（按兩下 Fn）。
// fake：測試用，不碰麥克風以外的東西，回固定文字（可用 MWAI_STT_FAKE_TEXT 換）。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const which = (name, dirs = (process.env.PATH ?? '').split(path.delimiter).concat(['/opt/homebrew/bin', '/usr/local/bin'])) => dirs.map((d) => path.join(d, name)).find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) ?? null;
const run = (cmd, argv, timeout) => new Promise((resolve, reject) => execFile(cmd, argv, { timeout, maxBuffer: 8 << 20 }, (e, stdout, stderr) => (e ? reject(new Error(`${path.basename(cmd)} 失敗：${String(stderr || e.message).trim().split('\n').slice(-2).join(' ')}`)) : resolve(String(stdout)))));

export const NO_MODEL_HINT = '沒有語音模型：把 whisper.cpp 的 ggml 模型（例 ggml-small.bin）放到 MeetingWithAI/models/，或設環境變數 MWAI_WHISPER_MODEL。現在可以先用 macOS 聽寫：游標放在筆記框，按兩下 Fn。';

// 找模型：環境變數優先，再找 {home}/MeetingWithAI/models/ggml-*.bin（大的優先：準確度較高）
export function findModel(home, env = process.env) {
  if (env.MWAI_WHISPER_MODEL) return fs.existsSync(env.MWAI_WHISPER_MODEL) ? env.MWAI_WHISPER_MODEL : null;
  const dir = path.join(home, 'MeetingWithAI', 'models');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^ggml-.+\.bin$/.test(f)).map((f) => path.join(dir, f)); } catch { return null; }
  return files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0] ?? null;
}

// whisper 對中文常給簡體或混雜；提示詞用繁體中文帶它
const PROMPT = '以下是繁體中文的會議筆記。';

export function createTranscriber(kind, { home = os.homedir(), env = process.env, tmpDir = os.tmpdir() } = {}) {
  if (kind === 'off') return { kind, available: false, reason: '語音輸入關閉（--stt off）', transcribe: async () => { throw new Error('語音輸入關閉'); } };
  if (kind === 'fake') return { kind, available: true, reason: '測試用的假轉寫', transcribe: async (bytes) => { if (!bytes?.length) throw new Error('沒有錄到聲音'); return env.MWAI_STT_FAKE_TEXT ?? '（語音）這一頁的數字要再對一次來源'; } };
  const whisper = which('whisper-cli');
  const ffmpeg = which('ffmpeg');
  const model = findModel(home, env);
  const missing = [!whisper && '找不到 whisper-cli（brew install whisper-cpp）', !ffmpeg && '找不到 ffmpeg（brew install ffmpeg）', !model && NO_MODEL_HINT].filter(Boolean);
  if (missing.length) return { kind: 'whisper', available: false, reason: missing.join('；'), transcribe: async () => { throw new Error(missing.join('；')); } };
  return {
    kind: 'whisper', available: true, reason: `whisper-cli｜${path.basename(model)}`, model,
    async transcribe(bytes, { lang = 'zh' } = {}) {
      if (!bytes?.length) throw new Error('沒有錄到聲音');
      const dir = fs.mkdtempSync(path.join(tmpDir, 'mwai-stt-'));
      try {
        const src = path.join(dir, 'in.webm');
        const wav = path.join(dir, 'in.wav');
        fs.writeFileSync(src, Buffer.from(bytes));
        await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], 60000);
        const out = await run(whisper, ['-m', model, '-l', lang, '-nt', '-np', '--prompt', PROMPT, '-f', wav], 180000);
        return out.split('\n').map((l) => l.trim()).filter(Boolean).join('');
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  };
}
