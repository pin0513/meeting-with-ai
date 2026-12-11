// ExtensionHostPort 的 Node 實作：設定目錄裡的擴充（extensions.yaml 中 source 不是 builtin 的 middleware）在獨立的 worker 執行。
//
// 引擎的 dispatch 是同步的；這裡用 SharedArrayBuffer + Atomics.wait 讓主執行緒「最多等 budget_ms」，
// 時間到就不再等，回報 timeout，並把卡住的 worker 終止、換一個新的。擴充因此不能讓翻頁或還原卡住（I14）。
//
// 擴充模組的介面（M3 的最小版）：export function middleware(intent, ctx) → undefined（放行）| { reject: '原因' }。
// 不支援改寫 intent；ctx 只有 phase（擴充拿不到引擎內部狀態）。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';

const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const { port, flag, url } = workerData;
const done = (msg) => { port.postMessage(msg); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); };
let mod = null;
let loadError = null;
const ready = import(url).then((m) => { mod = m; }, (e) => { loadError = e; });
port.on('message', async ({ intent, ctx }) => {
  await ready;
  if (loadError) return done({ fault: 'exception', message: '載入失敗：' + (loadError.message || String(loadError)) });
  try {
    if (typeof mod.middleware !== 'function') return done({ fault: 'invalid_output', message: '擴充沒有匯出 middleware 函式' });
    const out = await mod.middleware(intent, ctx);
    if (out === undefined || out === null) return done({ ok: true });
    if (typeof out === 'object' && typeof out.reject === 'string') return done({ ok: true, reject: out.reject });
    return done({ fault: 'invalid_output', message: '回傳值只能是 undefined 或 { reject: 字串 }' });
  } catch (e) {
    done({ fault: 'exception', message: e && e.message ? e.message : String(e) });
  }
});
`;

class Slot {
  constructor(file) {
    this.file = file;
    this.spawn();
  }

  spawn() {
    const { port1, port2 } = new MessageChannel();
    this.flag = new Int32Array(new SharedArrayBuffer(4));
    this.port = port1;
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { port: port2, flag: this.flag, url: pathToFileURL(this.file).href },
      transferList: [port2],
    });
    this.worker.unref();
    this.port.unref();
  }

  call(intent, ctx, budgetMs) {
    const t0 = performance.now();
    Atomics.store(this.flag, 0, 0);
    this.port.postMessage({ intent, ctx });
    const waited = Atomics.wait(this.flag, 0, 0, budgetMs);
    const elapsed = Math.round(performance.now() - t0);
    if (waited === 'timed-out') {
      // 卡住的 worker 直接終止，換一個新的（新的在背景載入，下一次呼叫照樣受 budget 限制）
      this.worker.terminate();
      this.port.close();
      this.spawn();
      return { fault: 'timeout', elapsed_ms: elapsed, message: `超過 ${budgetMs} 毫秒沒有回應` };
    }
    const msg = receiveMessageOnPort(this.port)?.message ?? { fault: 'invalid_output', message: '沒有收到回應' };
    return { ...msg, elapsed_ms: elapsed };
  }

  close() {
    this.worker.terminate();
    this.port.close();
  }
}

export function createExtensionHost() {
  const slots = new Map(); // 擴充 id → Slot
  return {
    // def：extensions.yaml 的一筆；configDir：source 的相對路徑以設定目錄為準
    call(def, configDir, intent, ctx, budgetMs) {
      let slot = slots.get(def.id);
      if (!slot) {
        const file = path.resolve(configDir, def.source.replace(/^\{configDir\}\/?/, ''));
        if (!file.startsWith(path.resolve(configDir) + path.sep)) return { fault: 'exception', elapsed_ms: 0, message: `擴充 ${def.id} 的路徑在設定目錄以外` };
        slot = new Slot(file);
        slots.set(def.id, slot);
      }
      return slot.call(intent, ctx, budgetMs);
    },
    closeAll() {
      for (const s of slots.values()) s.close();
      slots.clear();
    },
  };
}
