# 17. AI 助手設定精靈：沒有環境的使用者，引導到設定好 setup-token

ⓘ [通知] 2026-12-11 改版，以本段為準：app 不附帶 Claude 執行檔、不收也不存任何 Claude 憑證（理由見 docs/20 最後一節：第三方不能儲存或居中處理 claude.ai 的憑證；散布執行檔要另外談授權）。精靈改成三步：檢查（找到使用者裝的 Claude Code、網路）→ 開終端機執行 `claude auth login`（Anthropic 自己的登入流程）→ 試問，通過才啟用。下文的 setup-token、token 加密保存、到期提醒（A1、A4）已經拿掉；「不用安裝 Claude Code」不再成立。做法見 packages/shell-electron/README.md 的「設定 AI 助手」。

ⓘ [通知] 狀態：v1 已實作（2026-12-10）：開始畫面的「設定 AI 助手」精靈、內建 ACP 與 Claude 執行檔、token 加密保存。用真的 setup-token 走完整流程還沒實測。

## 結論

- 沒有 AI 環境的使用者，AI 助手預設「不啟用」；看簡報、筆記、搜尋、示範模式都照常可用。
- 開始畫面與每個停用的 AI 按鈕都指向同一個「設定 AI 助手」精靈，四步：檢查 → 產生 setup-token → 貼上 → 試問。通過才切成「啟用」。
- 驗證走 ACP：app 啟動 ACP 程序時帶環境變數 `CLAUDE_CODE_OAUTH_TOKEN`。app 不做登入，只引導使用者自己產生 token、貼回來。
- 不用安裝 Node 與 Claude Code：ACP 套件裝進 app，用 Electron 內建的 Node（24.23.0）執行；Agent SDK 附有各平台的 Claude 執行檔，精靈用它開 `setup-token`。

## 官方依據（2026-12-10 查證）

| 事實 | 出處 |
|---|---|
| `claude setup-token` 產生一年期的 OAuth token，給 CI 與腳本用；開瀏覽器授權，token 印在終端機、不幫你存；需要 Claude 訂閱 | authentication.md、cli-reference.md |
| token 設成 `CLAUDE_CODE_OAUTH_TOKEN` 環境變數；優先順序排在 API key 之後、訂閱登入之前 | authentication.md |
| Agent SDK 0.3.337 以 optional dependencies 附各平台的原生 Claude 執行檔（darwin-arm64 解壓約 412 MB） | npm view 實查 |
| ACP 套件 0.116.0 要求 node 22 以上；Electron 45.6.1 內建 Node 24.23.0 | npm view 實查、實測 |

https://code.claude.com/docs/en/authentication.md

https://code.claude.com/docs/en/cli-reference.md

? [詢問] Agent SDK overview 寫「未經核准，第三方開發者不得在產品中提供 claude.ai 登入」。本設計由使用者自己產生 token、app 不提供登入。發給公司以外的人之前，要不要向 Anthropic 確認，由 Paul 決定。

## 情境：業務經理小芳（Mac，有 Claude Pro，沒裝過 Node 與 Claude Code）

| 時間 | 畫面 | 誰做 |
|---|---|---|
| 0:00 | 開 app。AI 助手是「不啟用」，上方一行：「AI 助手還沒設定（約 3 分鐘）→ 設定」 | app |
| 0:05 | 小芳先按「直接看示範」，看完才按「設定」 | 小芳 |
| 0:10 | 第 1 步「檢查」自動跑完：執行環境 ✓（app 內建）、網路 ✓（連得到 api.anthropic.com；有系統代理就帶完整網址）、token ✗ | app |
| 0:20 | 第 2 步「產生 token」：按「開終端機產生」→ app 開一個終端機視窗執行內建的 `claude setup-token` → 瀏覽器跳出授權頁 | app |
| 0:40 | 小芳在瀏覽器按同意，終端機印出 token，她複製 | 小芳 |
| 1:00 | 第 3 步「貼上」：貼進輸入框。app 存進系統鑰匙圈，畫面只顯示末 4 碼 | 小芳、app |
| 1:10 | 第 4 步「試問」：「用一句話介紹這個 app」→ 回答與花費 → ✓ → 選單自動切成「啟用（Claude）」 | app |
| 失敗 | token 錯（401）、訂閱不含 Claude Code、代理擋住：停在不啟用，畫面寫原因與下一步；示範照常 | app |

## 步驟細節

| 步 | app 自動做 | 使用者做 | 通過條件 |
|---|---|---|---|
| 1 檢查 | 找內建執行檔與 ACP 套件；連線 api.anthropic.com（帶代理）；看鑰匙圈有沒有 token；開發者環境另外偵測 `CLAUDE_CODE_OAUTH_TOKEN`、`claude auth status` | 無 | 執行環境、網路都 ✓ |
| 2 產生 | macOS 用 Terminal、Windows 用 PowerShell 開新視窗執行內建的 `claude setup-token`；也列出指令讓使用者自己貼 | 在瀏覽器授權、複製 token | 使用者按「我複製好了」 |
| 3 貼上 | 去掉頭尾空白；存進鑰匙圈（Electron safeStorage 加密的檔，放在 app 資料目錄）；記下設定日期，不記 token | 貼上 | 非空白 |
| 4 試問 | 用這個 token 啟動 ACP、問一句、關掉；記花費 | 無 | 有回答 |

## 不變式與證明（實作時寫成測試）

| 保證 | 層 | 證明方式 |
|---|---|---|
| A1 token 只在鑰匙圈與 ACP 程序的環境變數裡；工作目錄、記錄檔、匯出、開場知識都沒有 | 1 | smoke-start「設定 AI 助手精靈」：存好 token 後掃整個資料目錄，不含 token 明文（試過的錯 token 也一樣） |
| A2 四步全過才切成「啟用」；任何一步失敗都停在「不啟用」 | 1 | 冒煙測試：假 ACP 回 401 → 選單仍是不啟用 |
| A3 「移除 token」之後回到不啟用，鑰匙圈裡沒有這筆 | 1 | 冒煙測試 |
| A4 token 到期前 30 天提醒（依設定日期算一年） | 1 | 單元測試：給設定日期與今天，算出要不要提醒 |
| A5 不啟用時所有功能照常（看簡報、筆記、搜尋、示範） | 1 | 既有 smoke-search、smoke-play |
| A6 verify 底下（MWAI_VERIFY=1）不執行真實的 Claude：SDK 與執行檔已經隨 ACP 套件裝進 node_modules，不能再靠「沒裝」擋 | 1 | agents-m4「verify 環境」、ai-setup-kit「verify 底下內建的 Claude 指令一律拒絕」 |

## 還不確定、要實測的

- 內附的執行檔是 Claude Code 2.1.337，`setup-token --help` 有這個指令（已查證）；用它產生 token、貼回精靈、真的問一題，還沒實測。
- 內附的執行檔 darwin-arm64 約 401 MB：打包發佈時要放在 asar 外面，app 會變大。
- Windows 開新 PowerShell 視窗執行的方式，要在 Windows 上實測。
- 公司代理：官方說 SDK 啟動時 `HTTPS_PROXY` 要寫完整網址；系統代理設定怎麼讀，要實測。
