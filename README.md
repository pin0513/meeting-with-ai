# MeetingWithAI

會議中播放 HTML 投影片，人與 AI 一起標記、提問、筆記、即時修改；所有更動可追蹤、可還原；AI session 讀得到 app 的事件週期。

ⓘ [通知] 狀態：開發中，還沒有發版。第一版會在 GitHub Releases 提供 macOS 與 Windows 安裝檔（發版設計見 [docs/20-open-source.md](docs/20-open-source.md)）。

## 快速開始（從原始碼執行）

```
npm install
npm run app -- <簡報.html>
```

不帶參數執行 `npm run app` 會打開開始畫面，可以選簡報或接續之前的會議。操作方式見 [packages/shell-electron/README.md](packages/shell-electron/README.md)。小助手 AI 用 Claude Agent SDK，第一次使用時 app 會帶你設定（[docs/17-ai-setup.md](docs/17-ai-setup.md)）。

## 從哪裡開始讀

| 你想知道 | 讀這份 |
|---|---|
| 這個 app 是什麼、有哪些限制 | [docs/00-overview.md](docs/00-overview.md) |
| 架構與事件怎麼流動 | [docs/02-architecture.md](docs/02-architecture.md)、[docs/03-event-lifecycle.md](docs/03-event-lifecycle.md) |
| 每一條需求落在哪裡 | [docs/01-requirements-trace.md](docs/01-requirements-trace.md) |
| 畫面長什麼樣 | 用瀏覽器開 [design/ui-canvas/index.html](design/ui-canvas/index.html)；每個畫面背後的事件見 [docs/09-ui-interaction.md](docs/09-ui-interaction.md) |
| 有哪些設定定義檔 | [docs/08-config-reference.md](docs/08-config-reference.md) |
| 還有哪些事沒查證 | [docs/12-open-questions-roadmap.md](docs/12-open-questions-roadmap.md) |
| 怎麼參與開發 | [CONTRIBUTING.md](CONTRIBUTING.md) |

## 目錄

```
packages/   core（純邏輯）、engine（事件與 AI）、shell-electron（桌面 app）、shell-headless、scenario-runner（劇情腳本）
specs/      規格：JSON Schema、預設定義檔、會議目錄樣板、劇情腳本
docs/       設計文件（00–20）、架構決策紀錄（adr/）、各階段的開發紀錄（history/）
design/     UI 擬稿的畫布（ui-canvas/）
fixtures/   測試用的簡報與定義檔
cassettes/  測試用的 AI 回應錄音（不連真實模型）
spikes/     技術驗證的程式與結果（設計文件引用的量測）
tools/      verify、守門腳本
```

## 驗證

```
npm install
npm run verify
```

`npm install` 會接好兩個 git hook：

| 時機 | 跑什麼 | 時間（2026-12-11 實測） |
|---|---|---|
| `git commit` 之前 | 快層 `npm run verify:fast`：全部檢查與無視窗測試，Electron 冒煙只跑 11 個較快的檔（含示範解說一輪） | 25–30 秒（系統負載 17 時） |
| `git push` 之前 | 推送守門（`tools/check-push.mjs`），再跑完整的 `npm run verify` | 75 秒（沒有開著其他 Electron 時） |

沒通過就中止提交或推送。

`npm run verify` 一次跑完七項檢查（含測試與 Electron 冒煙測試），失敗時逐筆列出「檔案:行號 [規則] 說明」：

| 檢查 | 內容 |
|---|---|
| 規格驗證 | 預設定義檔與會議樣板符合 schema；劇情腳本符合 schema 且只用事件目錄內的事件；每條 invariant 與每條需求都有腳本或人工檢查涵蓋；`specs/` 內沒有禁字與絕對路徑 |
| 禁字 | `README.md` 與 `docs/` |
| 絕對路徑 | `README.md` 與 `docs/` |
| Mermaid 轉檔 | 所有 `.md` 內的 Mermaid 圖都能轉成圖檔；沒改過的圖沿用快取 |
| UI 擬稿畫布 | `design/ui-canvas/` 的畫布頁面與畫板是從 `src/` 產生的最新結果；樣板用到沒定義的值或連到不存在的畫板也在這裡擋下 |
| 套件邊界 | 套件之間的相依方向、core 不做 I/O、設定值都在定義檔、原始碼不含絕對路徑與金鑰 |
| 測試 | `packages/` 與 `tools/` 的所有 `*.test.mjs`、劇情腳本、Electron 冒煙測試 |

只跑其中幾項：`npm run verify -- --only banned,abspath`。Mermaid 不用快取：`npm run verify -- --no-cache`。只跑規格驗證：`npm run validate:specs`。

改了 UI 擬稿之後：`npm run canvas:build` 重新產生畫布，`npm run canvas:check` 用瀏覽器把每張畫板畫出來，和 `design/ui-canvas/png/` 的圖逐像素比對（約 1 分鐘，不在 `npm run verify` 裡）。

## 打包

`npm run dist:mac`（macOS Apple Silicon）與 `npm run dist:win`（Windows x64）各產出一個免安裝 zip 到 `dist/`，在 macOS 上兩個都能打。

- 腳本 `tools/build-dist.mjs` 交給 electron-builder（設定在 `electron-builder.yml`）；打完檢查 zip 裡該有的檔都在、app 目錄最上層只有 `package.json`、`LICENSE`、`packages`、`specs`、`node_modules`，也沒有 Claude 執行檔與只對打包那台有用的原生元件。
- 不附帶 Claude 執行檔（docs/20）：要用 AI 助手，使用者先自己安裝 Claude Code 並執行 `claude auth login`；app 的「設定 AI 助手」會找到它、引導登入、試問一句。大小：macOS arm64 123 MB、Windows x64 149 MB。
- 沒有簽章（docs/20 Q3）：Windows 第一次執行會跳 SmartScreen，按「其他資訊」→「仍要執行」；macOS 要在 Finder 對 app 按右鍵 →「打開」。
- `dist:mac` 同時產生 `<zip>.sha256`。發版時 zip 和 `.sha256` 都要附在 GitHub Release：裝好的 Mac app 會查 Releases latest，沒有 `.sha256` 就不下載（docs/20 最後一段）。
- 自己這台要裝成 Mac app：`npm run app:install` 裝進 `/Applications`。之後每次 commit 會在背景更新；app 開著時跳通知請你重新啟動，或在結束 app 時換上。
- macOS 版在 Apple Silicon 上實際啟動測過；Windows 版只在 macOS 上檢查過檔案，還沒有在 Windows 上實際執行。

## 用詞

| 詞 | 意思 |
|---|---|
| intent（意圖） | 還沒發生、可以被擴充攔截或拒絕的請求 |
| fact（事實） | 已經發生、寫進記錄檔、不可更改的事件 |
| 工作副本 | 這場會議裡實際播放與修改的那份投影片；原始檔不會被改動 |
| 定位點 | 記錄「標記掛在哪個元素上」的資料，HTML 重新產生後用它找回元素 |
| 待安置 | 定位點在新版投影片裡找不到唯一對應位置的標記或修改 |

## 授權

[MIT](LICENSE)。小助手 AI 用的 Claude Agent SDK 與 Claude 執行檔不在 MIT 範圍內，受 Anthropic 的條款約束（docs/20）。
