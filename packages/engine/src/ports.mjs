// 引擎對外界的全部依賴（docs/02-architecture.md 的 Ports）。上限 12 個，由 tools/check-boundaries.mjs 檢查。
// M1 實作並使用的：FsPort、ClockPort、IdPort、AgentAdapterPort、DeckSurfacePort（由外殼提供，劇情執行器用來算定位點）、UiDriverPort（外殼）。
// 其餘五個在 M1 沒有呼叫端，只保留名稱。
export const PORTS = [
  'FsPort',
  'ClockPort',
  'IdPort',
  'ProcessPort',
  'AgentAdapterPort',
  'DeckSurfacePort',
  'WindowPort',
  'HotkeyPort',
  'DialogPort',
  'UiDriverPort',
  'NetFetchPort',
];

/**
 * @typedef {object} FsPort
 * @property {(p:string)=>boolean} exists
 * @property {(p:string)=>string} readText
 * @property {(p:string)=>Buffer} readBytes
 * @property {(p:string, text:string|Buffer)=>void} writeAtomic   寫暫存檔再改名
 * @property {(p:string, text:string)=>void} append                 記錄檔的附加寫入
 * @property {(p:string, size:number)=>void} truncate
 * @property {(p:string)=>number} size
 * @property {(dir:string)=>string[]} listFiles                     遞迴列出相對路徑（/ 分隔）
 * @property {(p:string)=>void} mkdirp
 * @property {(p:string)=>void} remove
 * @property {(p:string)=>{release:()=>void}} lock                  單一寫入者鎖
 *
 * @typedef {object} ClockPort
 * @property {()=>number} nowMs
 * @property {(ms:number)=>string} format   RFC 3339，帶時區
 * @property {(ms:number)=>void} advance     虛擬時鐘前進；真實時鐘不做事
 *
 * @typedef {object} IdPort
 * @property {()=>string} ulid
 * @property {()=>number} random            [0,1)
 *
 * @typedef {object} AgentAdapterPort
 * @property {(def:object)=>{ask:(req:object)=>{events:object[], stop:string, duration_ms:number, answer:string}}} attach
 */
