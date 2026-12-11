# 00 總覽

## 結論

MeetingWithAI 是一個桌面 app（先 macOS，後 Windows）。它的設計由四個決定撐起來：

1. **引擎獨立於外殼。** 所有邏輯跑在一個獨立的 Node 行程裡，Electron 只負責視窗。之後換成 Tauri 時只重寫外殼。
2. **每個動作都走同一條事件週期。** 人的操作、AI 的操作、劇情腳本的操作，都先變成「意圖」，通過擴充的檢查後才變成「事實」寫進記錄檔。記錄檔是唯一事實來源。
3. **修改記成一筆一筆的操作，不是整份檔案的快照。** 每筆操作帶著修改前與修改後的值，所以來源投影片重新產生後，可以逐筆判斷要重新套用、已被吸收、還是衝突。寫回檔案時只改被修改的那一處，其餘位元組不動。
4. **凡是會因人、因會議、因投影片格式而不同的行為，都放在定義檔。** app 內有一頁列出全部定義檔與目前生效的值。

## 給非工程背景讀者的版本

想像一場用投影片開的會。主持人 Paul 在播放，PM 小芳指著一個數字說「這個我看不懂」。

- Paul 按快捷鍵叫出一個小工具列，點那個數字，輸入小芳的問題。這則筆記存成一個檔案，會後還找得到。
- 旁邊的 AI 視窗立刻回答。AI 知道現在在第幾頁、被點的是哪一格，因為 app 會把會議中發生的每件事告訴它。
- Paul 覺得那個數字要更醒目，直接把它改成紅色粗體，畫面馬上變。原本的投影片檔案沒有被動到，改的是這場會議自己的一份副本。
- 畫面下方有一條時間軸，誰在幾點做了什麼都看得到。改錯了可以退回任何一個時間點。
- 會議中有人更新了原始投影片。Paul 按一下「載入新版」，app 先列出報告：哪些筆記還掛在原位、哪些找不到位置、哪些修改和新版衝突。沒有任何一則筆記會自己消失。
- 會後，app 把沒處理完的筆記整理成一份清單，交給 AI 去改投影片的原始稿。

## 三個要先知道的限制

| # | 限制 | 影響 |
|---|---|---|
| 1 | 你在終端機另外開的 Codex、Gemini session 無法被 app 叫醒 | 這些 CLI 是一問一答的；它們只會在下一次有人對它說話時才讀到新事件。由 app 啟動的 session 不受此限 |
| 2 | 「快速換成 Tauri」只涵蓋外殼 | 引擎不用動。但 macOS 上 Tauri 使用 WebKit，投影片顯示是否與 Electron 一致，沒有量測過 |
| 3 | 網址來源的投影片，第一版只支援抓成本機快照的靜態頁 | 需要登入才看得到的頁面不支援 |

## 已定案的決定

| 題目 | 決定 | 紀錄 |
|---|---|---|
| 桌面框架 | 第一版 Electron；引擎放在外殼之外 | [adr/0001](adr/0001-engine-out-of-process.md) |
| 事件模型 | 意圖與事實分開 | [adr/0002](adr/0002-intent-fact-split.md) |
| 追蹤修訂 | 操作紀錄加存檔點 | [adr/0003](adr/0003-ops-plus-checkpoints.md) |
| 定位點 | 多訊號評分，三種結果 | [adr/0004](adr/0004-anchor-scoring.md) |
| 設定格式 | YAML 加 JSON Schema | [adr/0005](adr/0005-config-format.md) |
| AI 接法 | app 啟動的 session 與外部接入並行 | [07](07-agent-adapters.md) |
| 修改落點 | 一律改工作副本；來源更新後由主持人手動載入 | [06](06-revision-model.md) |

## 文件地圖

| 檔案 | 內容 |
|---|---|
| [01-requirements-trace.md](01-requirements-trace.md) | 需求對照表 |
| [02-architecture.md](02-architecture.md) | 分層、行程、ports、外殼替換 |
| [03-event-lifecycle.md](03-event-lifecycle.md) | 事件週期（主幹引擎） |
| [04-data-model.md](04-data-model.md) | 會議目錄與落地格式 |
| [05-anchor-format.md](05-anchor-format.md) | 定位點 |
| [06-revision-model.md](06-revision-model.md) | 追蹤修訂與 hot reload |
| [07-agent-adapters.md](07-agent-adapters.md) | AI session |
| [08-config-reference.md](08-config-reference.md) | 設定定義檔、可攜、預先安裝 |
| [09-ui-interaction.md](09-ui-interaction.md) | 畫面與互動 |
| [10-scenario-spec.md](10-scenario-spec.md) | 劇情腳本（自演示、自測試） |
| [11-security-invariants-premortem.md](11-security-invariants-premortem.md) | 安全、invariants、事前驗屍 |
| [12-open-questions-roadmap.md](12-open-questions-roadmap.md) | 未查證事項與里程碑 |

## 本設計的查證狀態

| 類別 | 狀態 |
|---|---|
| 既有「報告修改器」的實作與缺陷 | 已讀原始碼 |
| 168 份實際投影片的結構 | 已實際計數 |
| `claude`、`codex`、`gemini` 的非互動輸出與 MCP 子指令存在 | 已執行 `--help` |
| 相關 npm 套件的版本 | 已查詢 |
| 靜態文件樹與頁面 DOM 的一致性、shadow DOM 內選取 | 已以 198 份真實投影片驗證（技術驗證 1），見 [06](06-revision-model.md) |
| Claude Agent SDK 的啟動、串流、自訂工具、取消、續接 | 已對真實的模型實測（技術驗證 2），見 [07](07-agent-adapters.md) |
| AI 草稿副本的差異轉成操作、檔案工具限定範圍 | 已以 198 份真實投影片與真實的 AI 驗證（技術驗證 3），見 [06](06-revision-model.md) |
| 定位點的門檻與權重 | 已以 198 份真實投影片上的模擬重新產生量測並修訂（技術驗證 4），見 [05](05-anchor-format.md)。真實的前後版本只有 49 對 |
| Tauri 的各項能力、API key 認證 | **未查證**，列在 [12](12-open-questions-roadmap.md) |
| 真實的 AI 找不找得到答案在哪一頁（活的投影片） | 已在合成的投影片上對真實的模型實測（技術驗證 5），見 [07](07-agent-adapters.md)。真實的投影片與真實的提問沒有量 |
| 2026-11-28 追加的四條要求（活的投影片、會前資料、會前摘要、解析度相容） | 已進需求目錄（R26 到 R29）並寫進規格：5 個工具、4 種事實、2 條 invariant、劇情腳本 S17 到 S20、UI 擬稿的畫板 A12 到 A16 與 9 張不同螢幕尺寸的版本。擬稿還沒有收到回饋 |
| 2026-11-29 的決定（各角色的模型、回答的第三種狀態、樹比對沒對到就交給人、開場門檻） | 已寫進定義檔與 schema。三種狀態與 Haiku 的回答品質已在合成的投影片上補量測。開場門檻先定 10 萬字元，補量測發現它落在 Haiku 比較貴的價目表上，改成 6 萬字元並實測過，見 [07](07-agent-adapters.md) |
