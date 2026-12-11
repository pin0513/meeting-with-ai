// S05 專用的故障擴充：睡 5000 毫秒之後丟出例外。
// 擴充在獨立的 worker 執行；引擎只等 budget_ms（預設 200 毫秒），逾時就跳過並記 ext.fault。
export function middleware(intent) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  throw new Error(`故障擴充：攔到 ${intent.type}，睡了 5000 毫秒之後丟出例外`);
}
