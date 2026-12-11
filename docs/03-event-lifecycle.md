# 03 事件週期（主幹引擎）

## 結論

app 裡發生的每件事都走同一條路：**意圖 → 檢查 → 提交 → 事實**。意圖可以被擴充改寫或拒絕；事實寫進記錄檔後不可更改。介面、app 啟動的 AI、外部接入的 AI、劇情腳本，四種使用者共用這一條路，沒有捷徑。

給非工程背景讀者：把它想成公司的簽核流程。任何人（或 AI）想做一件事，先填一張申請單（意圖）；申請單經過幾關審核（擴充），可能被修改或退件；通過後蓋章歸檔（事實）。歸檔的紀錄不能塗改，所以事後查得到誰在幾點做了什麼，也能依紀錄把狀態重新算出來。

## 兩層週期

### 會議階段

```mermaid
stateDiagram-v2
  [*] --> setup
  setup --> prepare: 設定通過驗證
  prepare --> ready: AI 回報就緒或主持人略過
  ready --> live: 主持人開始
  live --> paused: 暫停
  paused --> live: 繼續
  live --> wrapup: 主持人結束
  wrapup --> review: 主持人確認
  review --> archived: 主持人封存
  archived --> [*]
```

| 階段 | 做什麼 | 離開條件 |
|---|---|---|
| `setup` | 選投影片、改設定、指派 AI 角色、貼 context 或匯入 handoff、環境檢查 | 定義檔沒有錯誤級的問題 |
| `prepare` | 存來源快照、辨識投影片格式、建大綱、啟動 AI session、kickoff | 每個 AI 回報六項，或主持人略過 |
| `ready` | 等主持人開始 | 主持人觸發 |
| `live` | 播放、標記、提問、修改 | 主持人結束 |
| `paused` | 暫停記錄 | 主持人繼續 |
| `wrapup` | AI 產出會議記錄草稿與未處理筆記清單 | 主持人確認 |
| `review` | 會後處理筆記、匯出 | 主持人封存 |
| `archived` | 唯讀 | — |

階段由引擎主定，清單定義在事件目錄 `specs/schemas/event-catalog.json` 的 `phases`，不開放使用者修改。擴充要介入階段轉換，是對 `meeting.phase.advance` 掛 middleware（例如在離開 `setup` 前多做一項檢查），而不是改階段清單。

### 互動週期

每一次操作走 7 步：

```
capture → intent → gate → commit → project → present → deliver
```

| 步驟 | 內容 |
|---|---|
| capture | 介面、page-agent、AI、劇情腳本捕捉到一個操作 |
| intent | 包成意圖送給引擎 |
| gate | 依序通過 middleware；可以改寫或拒絕 |
| commit | 引擎配發 `seq`，寫入記錄檔 |
| project | 更新讀模型與落地檔（筆記檔、工作副本） |
| present | 介面與 page-agent 呈現結果 |
| deliver | 送給訂閱這類事實的 AI session |

## 三種訊息

| 種類 | 命名方式 | 可攔截 | 寫入記錄檔 | 例子 |
|---|---|---|---|---|
| intent（意圖） | 命令式 | 可以改寫、可以拒絕 | 否 | `mark.create`、`rev.propose`、`deck.reload` |
| fact（事實） | 過去式 | 只通知 | 是 | `mark.created`、`rev.applied`、`deck.reloaded` |
| signal（訊號） | — | 否 | 否 | `rev.preview`、`ai.turn.delta`、`ui.hover` |

signal 存在的原因：拖曳調整樣式時每秒可能產生 60 次變化，這些不該進記錄檔。只有放開時的那一次才成為意圖。

## 事件目錄

| 領域 | intent | fact |
|---|---|---|
| meeting | `meeting.create`、`meeting.phase.advance`、`meeting.close` | `meeting.created`、`meeting.phase.changed`、`meeting.closed`、`meeting.briefing.built` |
| deck | `deck.load`、`deck.navigate`、`deck.reload` | `deck.loaded`、`deck.outline.built`、`deck.navigated`、`deck.source.changed`、`deck.reloaded` |
| context | `context.add` | `context.added`、`context.source.changed` |
| anchor | — | `anchor.rebound`、`anchor.ambiguous`、`anchor.orphaned` |
| mark | `mark.create`、`mark.reattach` | `mark.created`、`mark.reattached` |
| note | `note.create`、`note.edit`、`note.revert`、`note.set_status` | `note.created`、`note.edited`、`note.reverted`、`note.status.changed` |
| rev | `rev.propose`、`rev.apply`、`rev.reject`、`rev.undo`、`rev.restore`、`rev.checkpoint` | `rev.proposed`、`rev.applied`、`rev.rejected`、`rev.undone`、`rev.restored`、`rev.checkpointed`、`rev.rebased`、`rev.absorbed`、`rev.conflicted` |
| ai | `ai.ask`、`ai.prompt.compose`、`ai.tool.call`、`ai.answer`、`ai.cancel` | `ai.asked`、`ai.turn.started`、`ai.turn.completed`、`ai.tool.called`、`ai.answered`、`ai.cancelled` |
| agent | `agent.attach`、`agent.kickoff`、`agent.detach` | `agent.attached`、`agent.ready`、`agent.detached`、`agent.lagging` |
| env | `env.check`、`env.install` | `env.checked`、`env.installed` |
| config | `config.set` | `config.changed` |
| ext | — | `ext.loaded`、`ext.fault` |
| engine | — | `log.opened`、`engine.started`、`engine.recovered`、`intent.rejected` |
| scenario | `scenario.step` | `scenario.step.passed`、`scenario.step.failed` |

機器可讀的版本在 `specs/schemas/event-catalog.json`。

2026-11-29 為 R26 到 R28 加的四種事實：

| 事實 | 什麼時候寫入 | 重點 |
|---|---|---|
| `ai.answered` | AI 用 `answer_submit` 送出回答時 | 帶回答的文字、三種狀態之一、出處；每個出處附引擎核對的結果 |
| `context.added` | 一份會前資料存成快照時 | 帶編號、原始位置、快照的位置與雜湊 |
| `context.source.changed` | 原始檔在存快照之後被改過 | 快照不會自動更新 |
| `meeting.briefing.built` | 進入 `ready` 階段，以及摘要的輸入改變時 | 會前摘要的內容，見 [07](07-agent-adapters.md) |

`deck.navigated` 多一個選用的 `from_ref`：人點回答裡的出處連結而翻頁時，記錄是哪一則回答的第幾個出處。

## 攔截規則

| 類別 | 擴充可以做的事 |
|---|---|
| 一般 intent | 放行、改寫資料後放行、拒絕並附原因、放行後補做事 |
| 安全類 intent：`ai.cancel`、`rev.undo`、`meeting.close` | 只能觀察。任何擴充都不能擋住人按停止、還原、結束 |
| fact | 只通知。訂閱者可以再發新的 intent，引擎自動記下因果關係 |
| 封包中的 `id`、`actor`、`meeting`、`cause` | 由引擎填寫，擴充改寫會被拒絕 |

- 時間預算：一般 intent 的 middleware 合計 200 ms，`ai.prompt.compose` 為 2000 ms。超過或丟出例外時跳過該 middleware，並記一筆 `ext.fault`。
- 註冊時標示 `guard: true` 的 middleware，失敗時改為拒絕該 intent。用在安全檢查。
- 迴圈保護：因果深度上限 8 層；每個 actor 每秒上限 20 個 intent。

## 事件封包

```json
{
  "v": 1,
  "seq": 412,
  "id": "01JDK3ZQ8W4M6T0V2X5Y7B9C1D",
  "type": "rev.applied",
  "schema": "rev.applied@1",
  "kind": "fact",
  "ts": "2026-01-05T10:24:11.482+08:00",
  "mono": 1451482,
  "meeting": "20260105-1000-q4-review",
  "phase": "live",
  "actor": { "kind": "human", "id": "paul", "display": "Paul", "via": "ui" },
  "cause": { "intent": "01JDK3ZQ7N2K4R6S8U0W1A3B5C", "parent": 409, "corr": "01JDK3ZP5H7J9L1N3Q5S7U9W0Y" },
  "subject": { "deck_rev": 1, "slide": { "index": 3, "key": "a91f03c2" }, "anchor": "a_0007", "rev": "r_0031" },
  "data": {},
  "sum": "9c1e77a0b2d4f610"
}
```

| 欄位 | 說明 |
|---|---|
| `seq` | 這場會議內從 1 開始、連續無缺號 |
| `mono` | 會議開始後的毫秒數。時間軸與重播用它，不用牆上時間 |
| `actor.kind` | `human`、`agent`、`engine`、`scenario` |
| `actor.via` | `ui`、`hotkey`、`managed`、`mcp`、`file`、`script`、`internal`（引擎自行產生、沒有外部發起者的事實）。`actor.kind` 為 `engine` 時必定是 `internal`，其他 `kind` 不得使用 |
| `cause.intent` | 觸發這筆事實的意圖編號；引擎自行產生的事實為空值 |
| `actor.on_behalf_of` | 操作者代替哪位與會者輸入，例如 Paul 替小芳記下問題 |
| `cause.corr` | 把「提問 → AI 回合 → 提出修改 → 套用」串成一條鏈 |
| `sum` | 前一筆的 `sum` 加上本行內容的雜湊，取前 16 個十六進位字元。用來發現記錄檔中段被刪改 |

完整定義在 `specs/schemas/event-envelope.schema.json`。

## 擴充點

擴充是一個資料夾：一份宣告檔，加上可有可無的程式模組。四種擴充點：

| 種類 | 做什麼 | 需要寫程式 |
|---|---|---|
| middleware | 掛在 intent 上，改寫或拒絕 | 是 |
| reactor | 訂閱 fact，可以再發 intent | 是 |
| projection | 新增一種讀模型，例如「決議清單」 | 是 |
| contribution | 純資料：快捷按鈕、投影片辨識規則、定位策略、AI 接法、劇情動詞 | 否 |

程式型擴充的註冊寫法，刻意與 Claude Code 的 mod 相同：

```js
export function register(on) {
  on('rev.propose', async (ctx, e, next) => {
    if (e.actor.kind === 'agent' && ctx.config.get('app.ai_revision_policy') === 'propose') {
      return next({ ...e, data: { ...e.data, needs_approval: true } });
    }
    return next(e);
  });
}
```

沿用這個寫法的原因：「可擴充」要能觀察也要能介入，一條有順序的鏈同時提供兩者；而 Paul 已經在 harness-hud 用同一種寫法，不需要再學一套。

內建功能本身也用這套機制實作（投影片辨識、快捷按鈕、prompt 組裝、AI 修改的把關），用來證明擴充點足夠。啟用哪些擴充、執行順序，由 `extensions.yaml` 決定；清單與各擴充的雜湊會寫進 `engine.started`，重播時知道當時載入了什麼。

## 保證

| # | 保證 | 做法 |
|---|---|---|
| 1 | 單一寫入者 | 每個會議目錄只有一個引擎能寫，用鎖檔強制 |
| 2 | 全序 | `seq` 連續 |
| 3 | 先寫後播 | fact 寫入並送出到作業系統之後，才通知任何訂閱者 |
| 4 | 批次原子性 | 一個 intent 產生的多筆 fact 連號寫入，以 `batch` 標示 |
| 5 | 不做後寫覆蓋 | 會改資料的 intent 必須帶 `base`（投影片版本、筆記版本或 `base_seq`）。過期時重新套用或以 `intent.rejected` 回覆 |
| 6 | 冪等 | intent 的 `id` 由發送端產生，引擎保留最近 1024 個去重 |
| 7 | 投遞 | 對訂閱者至少一次，訂閱者用 `seq` 去重 |

寫入的耐久性：每 1000 ms 強制寫入磁碟一次，另在建立存檔點與階段變更時強制。app 當掉不掉資料；斷電最多掉 1 秒。

## 四種使用者怎麼共用

| 使用者 | 送 intent 的身分 | 收 fact 的方式 | 備註 |
|---|---|---|---|
| 介面 | `human`，經 `ui` 或 `hotkey` | 訂閱 fact 與 signal | 只畫投影結果 |
| app 啟動的 AI | `agent`，經 `managed` | adapter 訂閱；依角色定義檔，在下一回合開頭附上時間軸摘要 | 即時 |
| 外部接入的 AI | `agent`，經 `mcp` | 讀記錄檔，或呼叫 `events_read` | 寫入要帶 `base_seq` |
| 劇情腳本 | `scenario`，經 `script` | 等待符合條件的 fact | 驗證條件就是對 fact 與投影結果的判斷式 |

## 外部 session 怎麼「重播過去加訂閱之後」

```mermaid
sequenceDiagram
  participant X as 外部 session（例如終端機裡的 Codex）
  participant E as 引擎（MCP）
  X->>E: meeting_snapshot()
  E-->>X: 第 380 筆時的狀態摘要
  X->>E: events_read(after_seq=380, wait_ms=25000)
  Note over E: 沒有新事件就先等
  E-->>X: 第 381 到 384 筆
  X->>E: rev_propose(base_seq=384, ...)
  E-->>X: 已受理，head_seq=386
```

- 晚加入的 session 不必重讀全部事件：先取摘要，再從那個 `seq` 往後讀。
- 游標由 session 自己保存。引擎只記每個 session 最後讀到哪裡，用來在 AI 視窗顯示「落後 N 筆」。
- 任何工具也可以直接讀 `events.ndjson`。

ⓘ [通知] 外部的 Codex、Gemini 是一問一答的，app 無法叫醒它們。這是已知限制，見 [07](07-agent-adapters.md)。

## 效能目標

| 項目 | 目標 | 狀態 |
|---|---|---|
| 翻頁：從 intent 到 fact | p95 ≤ 100 ms | 目標值，未量測 |
| 修改：從提交到畫面變化 | p95 ≤ 50 ms | 目標值，未量測 |
| 一場 2 小時會議的記錄檔大小 | 估計 1.5 到 3 MB、1500 到 3000 筆 | 估計，未量測 |
