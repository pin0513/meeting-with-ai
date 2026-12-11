# 02 架構

## 結論

app 分成四塊，彼此只透過訊息溝通。**引擎不 import 任何外殼的 API**，這是「之後能快速換框架」的唯一保證。

```mermaid
flowchart TB
  subgraph Shell["外殼 Shell：Electron，之後可換 Tauri，另有無視窗版"]
    WIN["視窗、全域 hotkey、檔案對話框"]
    VIEW["投影片檢視：載入工作副本並注入 page-agent"]
  end
  subgraph UI["介面 UI：React"]
    AST["小助手"]
    NOTE["筆記抽屜"]
    TL["時間軸"]
    AIW["AI 視窗"]
  end
  subgraph Engine["引擎 Engine host：獨立 Node 行程"]
    CORE["core：事件核心、投影、修訂、定位點、設定解析、劇情執行器"]
    PORTS["ports：11 個介面"]
    ADP["adapters：claude-managed、mcp-bridge、mock"]
  end
  PA["page-agent：注入投影片頁面的隔離環境"]
  EXT["外部 AI session：Claude Code、Codex、Gemini"]
  LOG[("events.ndjson")]

  UI -- "JSON-RPC" --> Engine
  Shell -- "JSON-RPC" --> Engine
  VIEW --- PA
  PA -- "頁面訊息橋" --> Shell
  Engine --> LOG
  EXT -- "MCP，需要本場 token" --> Engine
  EXT -. "也可以直接讀檔" .-> LOG
```

## 四塊各自負責什麼

| 區塊 | 負責 | 不負責 |
|---|---|---|
| 引擎 | 所有狀態與規則：事件週期、修訂、定位點、設定、AI session、劇情腳本 | 畫任何畫面 |
| 外殼 | 視窗、全域 hotkey、檔案對話框、把工作副本載入檢視並注入 page-agent | 任何業務規則 |
| 介面 | 把引擎算好的投影結果畫出來，把操作轉成意圖送給引擎 | 持有權威狀態 |
| page-agent | 在投影片頁面內選取元素、算定位點、套用修改、畫高亮 | 決定要不要套用 |

小助手與 AI 視窗是外殼開的獨立視窗，不寫進投影片的 DOM。既有的 `inject.js` 把工具列塞進頁面，這個做法不沿用，原因是它會被存進工作副本，也會被投影片自己的樣式影響。

## 行程模型

```mermaid
sequenceDiagram
  participant P as Paul
  participant S as 外殼
  participant E as 引擎
  participant A as AI session（app 啟動）
  P->>S: 開啟 app
  S->>E: 啟動引擎行程，建立連線
  E-->>S: engine.started
  P->>S: 選擇投影片檔案
  S->>E: 意圖 deck.load
  E->>E: 複製來源到 source，建立工作副本與大綱
  E-->>S: 事實 deck.loaded、deck.outline.built
  S->>S: 載入工作副本並注入 page-agent
  P->>S: 按下開始會議
  S->>E: 意圖 meeting.phase.advance
  E->>A: 啟動 session，送出 kickoff
  A-->>E: agent_ready（六項）
  E-->>S: 事實 meeting.phase.changed
```

- 引擎在 Electron 下以 `utilityProcess` 啟動，在 Tauri 下以 sidecar 啟動。兩種情況引擎的程式碼相同。
- 連線是 JSON-RPC：macOS 用 unix socket（權限 0600），Windows 用 named pipe。每場會議產生一個 token，沒有 token 的連線一律拒絕。
- 引擎當掉時外殼負責重新啟動並重連；引擎從記錄檔重建狀態（見 [04](04-data-model.md)）。

## Ports

引擎對外界的所有依賴都收在 11 個介面裡。上限定為 12 個，超過就代表外殼的責任在擴張。

| Port | 提供什麼 | 測試時的替身 |
|---|---|---|
| `FsPort` | 讀寫檔案，只允許會議目錄與設定目錄；原子性附加寫入 | 記憶體檔案系統 |
| `ClockPort` | 現在時間、會議經過毫秒數、計時器 | 虛擬時鐘 |
| `IdPort` | 產生 ULID | 固定種子 |
| `ProcessPort` | 啟動外部程式（檢查與安裝 AI CLI） | 假的安裝器 |
| `AgentAdapterPort` | 啟動、傳訊、接收、取消、停止 AI session | `mock` 加卡帶 |
| `DeckSurfacePort` | 載入工作副本、注入 page-agent、收發頁面訊息、翻頁、截取元素縮圖 | 無視窗的 DOM |
| `WindowPort` | 建立與擺放視窗、全螢幕、置頂 | 無動作 |
| `HotkeyPort` | 註冊全域與 app 內 hotkey | 無動作 |
| `DialogPort` | 檔案選擇、在檔案管理員顯示、用編輯器開啟 | 回傳固定路徑 |
| `UiDriverPort` | 劇情腳本以語意目標操作介面 | 同一份實作 |
| `NetFetchPort` | 把網址來源抓成本機快照 | 回傳固定內容 |

## 兩個外殼

第一天就有兩個外殼：

1. **Electron 外殼**：給人用。
2. **無視窗外殼**：沒有任何視窗，`DeckSurfacePort` 用無視窗的 DOM 實作。它跑所有不含畫面操作的劇情步驟。

無視窗外殼的存在本身就是「外殼可替換」的證明：如果引擎偷偷依賴 Electron，無視窗外殼會立刻跑不起來。

## Electron 與 Tauri 的對應

ⓘ [通知] 下表 Electron 欄是依我對 Electron 的既有知識填寫，Tauri 欄全部沒有查證。兩欄都要在實作前以官方文件與小型實驗確認，列在 [12](12-open-questions-roadmap.md)。

| 需要的能力 | Electron | Tauri 2 |
|---|---|---|
| 啟動引擎行程 | `utilityProcess` | sidecar |
| 載入任意 HTML 並注入隔離環境的 script | `WebContentsView` 加 preload | 未查證 |
| 以自訂協定載入工作副本 | `protocol.handle` | 未查證 |
| 多個獨立視窗、置頂、全螢幕 | `BrowserWindow` | 未查證 |
| 全域 hotkey | `globalShortcut` | 未查證 |
| 截取元素縮圖 | `capturePage` | 未查證 |
| 渲染引擎 | 兩個平台都是 Chromium | macOS 是 WebKit，Windows 是 WebView2 |

換框架的估計：獨立設計審查時估 10 到 15 個工作天、信心 60%。這是估算，不是量測。

## 為什麼引擎一定要帶 Node

Claude Agent SDK 是 Node 套件。即使外殼換成 Tauri，仍然需要一個 Node 執行環境來跑它。所以引擎從第一天就設計成獨立的 Node 行程，而不是 Electron 主行程的一部分。細節見 [adr/0001](adr/0001-engine-out-of-process.md)。

## 發佈時帶什麼（對應可攜規則 P5）

| 隨 app 發佈 | 不隨 app 發佈 |
|---|---|
| 引擎與它需要的 Node 執行環境 | Codex、Gemini 的 CLI |
| Claude Code 執行檔（Claude Agent SDK 自帶，macOS arm64 約 384 MB） | |
| HTML 解析、JSON Schema 驗證、MCP server | 使用者的帳號登入狀態 |
| 預設定義檔 | |
| 劇情腳本與合成的樣本投影片 | |

app 啟動路徑上不呼叫任何未隨 app 發佈的執行檔。外部工具的檢查與安裝在 setup 階段的「環境檢查」進行，見 [08](08-config-reference.md)。

## 建議的原始碼佈局（實作階段用）

```
packages/
  core/            純 TypeScript，無 I/O
  engine/          引擎行程、ports 的 Node 實作、adapters
  page-agent/      注入投影片頁面的 script
  ui/              React 介面
  shell-electron/  Electron 外殼
  shell-headless/  無視窗外殼
```

檢查規則：`core`、`engine`、`page-agent`、`ui` 不得 import `electron`。
