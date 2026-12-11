// 示範解說的語音（main 行程）。用作業系統內建的語音，不連網：
//   macOS：/usr/bin/say。不指定聲音時用「系統設定 > 輔助使用 > 語音內容」選的系統聲音（可以是 Siri 聲音）；
//          --voice-name 指定聲音（例如 Meijia），用 `say -v ?` 列出可用的。
//   Windows：PowerShell 的 System.Speech（SAPI）。文字從 stdin 傳入，不拼進指令。
//   其他平台、或找不到語音：沒有語音，示範解說用靜音模式（只有字幕，依字數計時翻段）。
//   fake：測試用，不出聲，每段固定毫秒後結束，並記下念過的文字。
import { spawn } from 'node:child_process';
import fs from 'node:fs';

export function detectVoice(platform = process.platform) {
  if (platform === 'darwin' && fs.existsSync('/usr/bin/say')) return 'say';
  if (platform === 'win32') return 'sapi';
  return null;
}

const SAPI_SCRIPT = [
  'Add-Type -AssemblyName System.Speech;',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
  'if ($env:MWAI_VOICE_NAME) { try { $s.SelectVoice($env:MWAI_VOICE_NAME) } catch {} }',
  'if ($env:MWAI_VOICE_RATE) { $s.Rate = [int]$env:MWAI_VOICE_RATE }',
  '$t = [Console]::In.ReadToEnd();',
  '$s.Speak($t)',
].join(' ');

// 回傳 { kind, speak(text) → Promise<{ cancelled, error }>, stop() }。同一時間只念一段：新的一段會先停掉上一段。
export function createVoice(kind, { name = null, rate = null, fakeMs = 150 } = {}) {
  let child = null;
  let pending = null; // { resolve, timer }
  const spoken = [];
  const finish = (cancelled, error = null) => { const p = pending; pending = null; child = null; if (p) { clearTimeout(p.timer); p.resolve({ cancelled, error }); } };
  const stop = () => {
    if (child) { try { child.kill(); } catch { /* 已結束 */ } }
    finish(true);
  };
  const speak = (text) => {
    stop();
    spoken.push(text);
    return new Promise((resolve) => {
      pending = { resolve, timer: null };
      if (kind === 'fake') { pending.timer = setTimeout(() => finish(false), fakeMs); return; }
      if (kind === 'fail') { setTimeout(() => finish(false, '測試用：語音程式失敗'), 10); return; }
      let c;
      if (kind === 'say') {
        const a = [];
        if (name) a.push('-v', name);
        if (rate) a.push('-r', String(rate));
        a.push('--', text);
        c = spawn('/usr/bin/say', a, { stdio: 'ignore' });
      } else if (kind === 'sapi') {
        c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SAPI_SCRIPT], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, MWAI_VOICE_NAME: name ?? '', MWAI_VOICE_RATE: rate ?? '' }, windowsHide: true });
        c.stdin.end(text, 'utf8');
      } else { finish(false); return; }
      child = c;
      // 被 stop() 殺掉時 pending 已清空。語音程式失敗（結束碼不是 0、啟動不了）回報 error，由呼叫端改成靜音模式，不會一路快轉
      c.on('exit', (code) => { if (child === c) finish(false, code === 0 ? null : `語音程式結束碼 ${code}`); });
      c.on('error', (e) => { if (child === c) finish(false, e.message); });
    });
  };
  return { kind, speak, stop, spoken };
}

// 助手回答念出來（docs/14 E9）：把回答整理成適合念的文字。去掉「【模擬 AI】」標記、markdown 符號、網址與程式碼；
// 太長只念前面（max 字，在句號處切），避免一個回答念好幾分鐘。
export function speechText(answer, max = 280) {
  let t = String(answer ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/【模擬 AI】/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*(#+|[-*]|\d+\.|\|)\s*/gm, '')
    .replace(/[*#|>]/g, '')
    .replace(/\s*\n+\s*/g, '。')
    .replace(/([：。！？，、；])。/g, '$1')
    .replace(/。{2,}/g, '。')
    .replace(/^。|\s+/g, (m) => (m === '。' ? '' : ' '))
    .trim();
  if (t.length > max) { const cut = t.lastIndexOf('。', max); t = `${t.slice(0, cut > max / 2 ? cut + 1 : max)}（以下省略）`; }
  return t;
}
