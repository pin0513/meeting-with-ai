# ADR 0001：引擎放在外殼之外的獨立行程

狀態：已採納

## 背景

Paul 的要求：第一版用 Electron，但之後要能快速換成 Tauri。另一個既定事實：app 啟動 Claude Code session 要用 Claude Agent SDK，它是 Node 套件。

## 方案

| 方案 | 做法 |
|---|---|
| A | 邏輯寫在 Electron 主行程，用抽象層隔開 Electron API |
| B | 邏輯寫在獨立的 Node 行程（引擎），外殼只實作一組 port |
| C | 邏輯用 Rust 寫，Electron 與 Tauri 都呼叫它 |

## 對比

| 項目 | A 主行程加抽象層 | B 獨立行程 | C Rust 核心 |
|---|---|---|---|
| 換成 Tauri 時引擎要改的量 | 要把主行程的邏輯搬出來，因為 Tauri 的後端是 Rust | 0 | 0 |
| Claude Agent SDK | 直接可用 | 直接可用 | 仍要另起 Node 行程 |
| 邊界是否被強制 | 靠自律與檢查規則 | 行程邊界強制；另加檢查規則 | 語言邊界強制 |
| 無視窗執行（測試） | 要啟動 Electron | 不需要 Electron | 不需要 |
| 額外成本 | 無 | 行程間通訊；引擎當掉時外殼要重啟並重連 | 兩種語言；SDK 仍要一個 Node 行程，等於三個部分 |
| 與 Paul 團隊技能的距離 | TypeScript | TypeScript | Rust 需要另外學 |

## 決定

採 B。

決定性的理由：Tauri 的後端是 Rust，方案 A 的主行程邏輯搬不過去，「快速換」不成立。方案 C 能換，但 Claude Agent SDK 仍需要 Node 行程，結果比 B 多一種語言而沒有少一個行程。

## 代價

- 多一層行程間通訊。
- 引擎當掉時，外殼要重啟它並重連；引擎要能從記錄檔重建狀態（這個能力本來就為了當機復原而需要）。
- 「快速換」只涵蓋外殼。渲染引擎在 macOS 會從 Chromium 變成 WebKit，投影片顯示是否一致沒有量測過。

## 怎麼確認這個決定有被遵守

- 檢查規則：`core`、`engine`、`page-agent`、`ui` 不得 import `electron`。
- 無視窗外殼跑完所有不含畫面操作的劇情步驟。
- port 的數量不超過 12 個。
