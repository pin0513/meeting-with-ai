# 20. 開源發行：公開 repo、官網、執行檔發版

ⓘ [通知] 狀態：設計已確認（2026-12-11 Paul 選定 Q1～Q3），分階段實作中。

## 結論

- MeetingWithAI 公開到 Paul 的 GitHub（帳號 pin0513）。公開的 repo 從一個乾淨的初始 commit 開始，作者用 GitHub noreply 信箱；本機保留完整的開發歷史，不推上去。
- 樣板是 Slidev（開發者用的簡報工具，MIT，monorepo，VitePress 官網）。照它的分法：套件在 `packages/`、官網一個目錄、示範簡報一個目錄、根目錄放 CONTRIBUTING、CODE_OF_CONDUCT、LICENSE。
- 發版只有一個入口：打 tag `vX.Y.Z`。CI 跑完 verify 才打包；macOS 與 Windows 執行檔附在 GitHub Release；官網與 repo 頁面的擷圖、版本跟著更新。
- 官網的擷圖由冒煙測試的 `screenshot` 步驟產生，每次發版重拍，不手動截圖。demo 影片待排。

## 樣板對照：Slidev（2026-12-11 用 GitHub API 讀過）

| Slidev | 內容 | MeetingWithAI 對應 |
|---|---|---|
| `packages/`（client、parser、slidev、types、vscode…） | 每個套件各自一個目錄 | 現有 `packages/`（core、engine、shell-electron、shell-headless、scenario-runner），不動 |
| `docs/`（`.vitepress`、guide、features、builtin、resources） | 官網兼教學 | 新增 `website/`。現有 `docs/` 是設計文件，官網的「架構」頁從這裡摘 |
| `demo/` | 示範簡報 | 新增 `examples/`（示範專案的簡報搬過來） |
| `.github/workflows/`（release、test、smoke…） | 發版、測試 | 新增 ci、release、pages |
| CONTRIBUTING、CODE_OF_CONDUCT、LICENSE（MIT） | 社群文件 | 新增，另加 SECURITY（回報資安問題的管道） |
| `netlify.toml` | 官網部署 | 改用 GitHub Pages（跟 repo 同一個地方，不另開帳號） |

ⓘ [通知] Slidev 不是 Electron app，沒有「打包執行檔」這一段；這一段照 Electron 官方的做法另外設計（見下）。

## 公開 repo 的歷史

| 項目 | 做法 |
|---|---|
| 初始 commit | 本機 repo 開一個孤兒分支 `public`，只放要公開的檔，作者 `pin0513 <11343366+pin0513@users.noreply.github.com>`，推成公開 repo 的 `main` |
| 之後的開發 | 從 `public` 開分支；repo 層級的 `user.email` 設成 noreply 信箱 |
| 舊歷史 | 留在本機原有分支，永遠不推 |
| 防呆 | pre-push hook（`tools/check-push.mjs`）：要推的 commit 作者或提交者不是 noreply 信箱、或檔案內容與 commit 訊息含本機清單 `local/public-denylist.txt` 的字，就擋下（第 2 層）。只在設了 `git config mwai.publicGuard=true` 的 clone 生效；啟用了卻找不到清單也擋下。清單放 `local/` 不進版控，因為清單本身就是不能公開的字 |

根目錄的工作紀錄（`M2-REPORT.md`～`M4-REPORT.md`、`INVESTIGATION.md`、`PROPOSAL-*`、`ai-smoke*.json`）搬到 `docs/history/`，引用它們的程式註解、設定檔、文件一起改路徑。

ⓘ [通知] 與原設計不同：原本要移除這些檔與 `spikes/`，實作時發現程式註解、設定檔、設計文件引用它們當量測證據（`spikes/` 被引用約 60 處），移除會留下斷掉的引用；`spikes/` 的測試簡報是程式產生的假資料，所以改成保留 `spikes/`、工作紀錄搬進 `docs/history/`。`local/` 已經在 `.gitignore` 裡。

## 目錄結構（公開後）

```
MeetingWithAI/
├─ packages/            core、engine、shell-electron、shell-headless、scenario-runner
├─ specs/               定義檔規格（事件、工具、劇情）
├─ docs/                設計文件 00～20；history/ 是各階段的開發紀錄
├─ website/             官網（VitePress）：首頁、教學、擷圖使用說明、架構、下載
│  └─ public/screenshots/   冒煙測試產生，發版時重拍
├─ examples/            示範簡報
├─ design/              UI 擬稿畫布
├─ spikes/              技術驗證的程式與結果（設計文件引用的量測）
├─ tools/               verify、守門腳本、發版腳本
├─ .github/workflows/   ci.yml、release.yml、pages.yml
├─ README.md            一頁看懂：做什麼、擷圖、下載、快速開始
├─ CHANGELOG.md、LICENSE、CONTRIBUTING.md、CODE_OF_CONDUCT.md、SECURITY.md
```

## 發版流程

```mermaid
flowchart LR
  T[打 tag vX.Y.Z] --> V[CI：npm run verify]
  V --> B1[macOS 打包 .dmg]
  V --> B2[Windows 打包 .exe]
  V --> S[冒煙測試擷圖]
  B1 --> R[GitHub Release：執行檔＋CHANGELOG 該版說明]
  B2 --> R
  S --> W[官網重建 → GitHub Pages]
  R --> P[README 的版本徽章與下載連結指到最新版]
```

| 步驟 | 做法 | 失敗時 |
|---|---|---|
| verify | 跟本機同一支 `npm run verify` | 不打包、不發版 |
| 打包 | electron-builder；macOS（arm64、x64）、Windows（x64）各在自己的 runner 打 | 那個平台的檔不上傳，Release 留在草稿 |
| Claude 執行檔 | Agent SDK 的 `claude` 執行檔依平台不同（darwin-arm64 約 401 MB），放在 asar 外面（docs/17） | 打包後的冒煙測試抓 |
| 擷圖 | 冒煙測試的 `screenshot` 步驟，固定視窗大小、示範簡報 | 官網不更新，Release 照發 |
| 版本號 | tag、`package.json`、CHANGELOG 三處要一致，不一致 CI 直接失敗（第 2 層） | 不發版 |

## 不變式

| # | 保證 | 層 | 證明方式 |
|---|---|---|---|
| O1 | 公開 repo 裡沒有公司信箱、公司名稱、本機絕對路徑、憑證 | 2 | pre-push hook（`tools/check-push.mjs`，測試 `tools/test/check-push.test.mjs`）＋ verify 的 secret 規則 |
| O2 | 發版的執行檔一定通過 verify | 1 | release.yml 打包前跑 verify |
| O3 | 執行檔裝好打得開、AI 設定精靈找得到 Claude 執行檔 | 1 | 各平台打包後跑一次冒煙測試（開示範簡報） |
| O4 | 官網擷圖與發版的版本一致 | 1 | 擷圖在同一個 workflow 產生，檔名帶版本號 |
| O5 | tag、package.json、CHANGELOG 版本一致 | 2 | release.yml 第一步檢查 |

## 決定（2026-12-11 Paul 選定 Q1～Q3；Q4 照建議）

| # | 問題 | 決定 | 為什麼 |
|---|---|---|---|
| Q1 | repo 名稱 | `meeting-with-ai` | 與 `package.json` 的 name 相同 |
| Q2 | 授權 | MIT | 與 Slidev 相同；最少限制，方便別人採用 |
| Q3 | 執行檔簽章 | 第一版不簽，下載頁寫明怎麼打開 | macOS 公證要 Apple Developer Program（每年 99 美元）；Windows 簽章要另買憑證。不簽時 macOS 會擋（要右鍵打開），Windows 會跳 SmartScreen 警告 |
| Q4 | 官網網址 | 先用 GitHub Pages 預設網址 | 自有網域之後再接，不影響內容 |

## 分階段

| 階段 | 內容 | 對外動作 |
|---|---|---|
| 1 | 清理、社群文件、孤兒分支 `public`、pre-push hook | 無 |
| 2 | 建 GitHub repo、推 `main`、CI 跑 verify | 建公開 repo（做之前再問一次） |
| 3 | electron-builder 打包、release.yml、第一次發 v0.1.0 | 發 Release |
| 4 | 官網（VitePress）、擷圖自動化、Pages | 官網上線 |
| 5 | demo 影片 | 待排 |

## 不知道的事

- GitHub Actions 的 macOS runner 跑 Electron 冒煙測試會不會穩：本機 34 項冒煙測試沒在 CI 跑過；Windows 上完全沒跑過（目前所有測試只在 macOS 跑過）。
- 不簽章的執行檔，使用者實際打開的摩擦有多大：要第一版發出去之後找人試。
- Agent SDK 的授權是否允許把 `claude` 執行檔包進第三方安裝檔再散布：見下一節，官方文件沒有明說。

## Claude 執行檔與登入方式（2026-12-11 讀官方文件）

Agent SDK 安裝時會帶一個平台套件（例 `@anthropic-ai/claude-agent-sdk-darwin-arm64`），裡面是 `claude` 執行檔，授權檔寫「© Anthropic PBC. All rights reserved」，條款指向 Claude Code 的 Legal and compliance 頁。MIT 管不到它。

| 官方文件說的（原文摘要） | 來源 |
|---|---|
| 把 Claude Code 預先裝進自己的產品（例：託管的沙箱、agent 基礎設施），要同意 Commercial Terms，執行檔不能改，要照 Anthropic 發布的樣子安裝與執行，不能拿掉或限制內建的登入方式 | Claude Code 文件 Legal and compliance |
| 不能替使用者付費、轉售或居中處理 Claude 的用量；每位使用者用自己的 API key、Claude 訂閱方案或雲端供應商的憑證登入，費用直接算在使用者身上 | 同上 |
| 第三方開發者不能在自己的 app 提供 claude.ai 登入；用 Agent SDK 做的產品應該用 API key；不能收集、儲存或居中處理 claude.ai 的憑證，登入要走 Anthropic 自己的流程 | 同上；Agent SDK overview 也寫了同一段 |
| 使用者用自己的訂閱登入「沒改過的 Claude Code 執行檔」不在限制內 | Legal and compliance |
| 產品要有自己的名稱，不能叫 Claude Code，也不能看起來像 Anthropic 的產品；可以在說明裡寫「執行 Claude Code」 | Agent SDK overview、Legal and compliance |

ⓘ [通知] 「預先安裝」舉的例子是託管環境，沒有提到使用者下載的安裝檔；可不可以把執行檔包進 .dmg、.exe，文件沒有明說。文件給的路是聯絡 Anthropic sales。

ⓘ [通知] 對 docs/17 的影響：docs/17 的設定精靈讓使用者用 `claude setup-token`（自己的訂閱）。上表第 3、4 列對這種用法的方向不一致，文件沒有給定論。

ⓘ [通知] 2026-12-11 Paul 決定：不包 Claude 執行檔，用使用者自己裝的 Claude Code 與它自己的登入（`claude auth login`）；app 不收、不存任何 Claude 憑證，原本的 setup-token 保存拿掉（docs/17 開頭的改版說明）。附帶效果：免安裝 zip 從 307–330 MB 降到 123 MB（macOS arm64）與 149 MB（Windows x64）。打包腳本檢查 zip 裡沒有任何平台的 Claude 執行檔。


ⓘ [通知] 2026-12-12 Paul：「直接當 Mac app 幫我裝，一有新版一併更新」「開著 app 的時候也要能更新：本地發佈後的檔案更新、抓 GitHub 新版的自動更新」。做法（`packages/shell-electron/src/updater.mjs`）：

- 兩個來源都先放進「更新區」（使用者家目錄的 `MeetingWithAI/updates/`：一份 `MeetingWithAI.app` 加 `staged.json`）。開著的 app 每 10 秒看一次，有比自己新的就跳系統通知；按通知或選單「MeetingWithAI → 重新啟動並更新」，app 結束、背景的 shell 等它結束後換掉安裝位置的 .app 再打開；沒按的話，結束 app 時換上。換的過程寫在 `MeetingWithAI/logs/app-install.log`。
- 本地發佈：`npm run app:install`（`tools/install-mac-app.mjs`）打包成 .app；app 沒開就直接換掉 `/Applications/MeetingWithAI.app`（寫不進去就裝到家目錄的 `Applications`），開著就放進更新區。不論哪種，都用新的那份跑一次冒煙。`.githooks/post-commit` 每次 commit 後在背景跑同一支（`--if-installed`：這台機器用 `app:install` 裝過才動作，其他人 clone 下來不受影響）。
- GitHub：app 開啟 15 秒後、之後每 6 小時、以及切回 app 而距離上次查超過 10 分鐘時，查一次 Releases latest（選單「檢查更新…」可以手動查），版本比目前新、而且有 `MeetingWithAI-<版本>-arm64-mac.zip` 與 `.sha256` 才下載；SHA-256 對不上、沒有 `.sha256`、連不上都當失敗寫進 log，不放進更新區。所以發版時兩個檔都要上傳（`npm run dist:mac` 會一起產生）。
- 切回 app 時有準備好的新版，跳對話框「重新啟動並更新｜稍後」（2026-12-12 Paul：「切回 app，若有小版更新，就提示用戶」）。純播放、全螢幕時不問（台上不打斷）；選「稍後」的那一版一小時內不再問，結束 app 時照樣換上。
- app 圖示：`build/icon.svg` 是原稿，`node tools/build-icon.mjs` 產生 `build/icon.png` 與 `build/icon.icns`（electron-builder 的 `mac.icon`）。
- 不用 electron-updater：它在 macOS 靠 Squirrel.Mac，app 要簽章（上面 Q3：第一版不簽）。用 Node 下載的檔沒有隔離屬性，換上之後 Gatekeeper 不擋。
- 版本、commit、有沒有未提交的改動記在 app 裡的 `Contents/Resources/mwai-build.json`；本地發佈版本號常常一樣，看 commit 與打包時間判斷新舊，GitHub 來的只看版本號。
