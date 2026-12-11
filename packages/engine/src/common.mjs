// 引擎內共用的錯誤與 actor。獨立成一個檔，避免 engine.mjs 與 agents/ 互相 import。
export class Rejection extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

export const ENGINE_ACTOR = Object.freeze({ kind: 'engine', id: 'engine', display: '引擎', via: 'internal' });
