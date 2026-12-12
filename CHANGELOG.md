# 更新紀錄

格式：每一版一節，標題是 `## vX.Y.Z — 日期`。發版時 release workflow 取該版這一節當 GitHub Release 的說明，並檢查版本號與 `package.json`、tag 一致（docs/20 的 O5）。

## 未發版

## v0.2.1 — 2026-12-12

- 新的 app 圖示：一張投影片（人標的重點）加上 AI 的對話泡泡。
- Mac app 會自己更新：開啟 15 秒後、之後每 6 小時、以及切回 app（距離上次查超過 10 分鐘）時，查 GitHub Releases 有沒有新版；有的話在背景下載、核對 SHA-256，好了就問「重新啟動並更新」。選「稍後」也沒關係，結束 app 時自動換上，一小時內不再問；純播放、全螢幕時不問。選單「MeetingWithAI → 檢查更新…」可以手動查。
- 側欄筆記分頁加「這一頁｜全部」：「全部」依頁分組列出所有筆記，點頁標題翻到那一頁。總覽改成只用來切頁，卡片不列筆記內容，縮圖上標「N 則筆記」。
- 思維導圖：設計工具匯出的簡報（整頁外框、`role=heading` 的標題）畫得出內容，頁標題也抓得到。
- 筆記模式：打的重點看不出意思（例如測試用的 tt）時，照打的字存。
- 放大鏡：整頁內容放在 fixed 容器裡的簡報，放大後不再變黑。
- 免安裝版：macOS Apple Silicon（`MeetingWithAI-0.2.1-arm64-mac.zip`，附 `.sha256`）、Windows x64（`MeetingWithAI-0.2.1-win.zip`）。從 0.2.0 升上來要手動下載一次；0.2.1 起的 Mac app 會自己更新。

## v0.2.0 — 2026-12-11

- 助手的筆記：問小助手的問答，自動存成提問當下那一頁的筆記；可以移除，也可以在 ⚙ 關掉自動存，關掉後每則問答旁邊有「存到第 N 頁筆記」。
- 助手輸入框多了「筆記」：打幾個重點，AI 整理成這一頁的筆記，附上投影片原文當出處。出處存檔前會跟投影片內容核對，對不到的拿掉；AI 逾時或沒有回答時，照原文存。
- 介面簡化：工具面板分成狀態、頁面、筆記／逐字稿／編輯、底列四層；小助手分三區，設定收進 ⚙；AI 回答中每 2 秒更新已等候的秒數；深色模式的提醒卡看得到字。
- 開始畫面可以選要接回哪一份工作副本；沒存標題的專案用檔名當標題（不再顯示「Downloads」）。
- 免安裝版：Windows x64（`MeetingWithAI-0.2.0-win.zip`，149 MB）、macOS Apple Silicon（`MeetingWithAI-0.2.0-arm64-mac.zip`，123 MB）。
- AI 助手要先自己安裝 Claude Code，並在終端機執行 `claude auth login` 登入（Claude 訂閱或 API key）；app 不附帶 Claude 執行檔，也不收、不存任何 Claude 憑證。不用 AI 也能播放、標記、筆記、搜尋。
- 都沒有簽章：Windows 第一次執行會跳 SmartScreen，按「其他資訊」→「仍要執行」；macOS 要在 Finder 對 app 按右鍵 →「打開」。
- 已知限制：Windows 版只在 macOS 上檢查過檔案，還沒有在 Windows 上實際執行；Intel Mac（x64）這一版沒有。

## v0.1.0 — 2026-12-11

- 第一次公開：播放 HTML 與 PDF 簡報、標記與筆記、即時修改與還原、對版、小助手 AI（Claude Agent SDK）、每份簡報一個可攜的工作資料夾（docs/18）。
- 免安裝版：Windows x64（`MeetingWithAI-0.1.0-win.zip`，149 MB）、macOS Apple Silicon（`MeetingWithAI-0.1.0-arm64-mac.zip`，123 MB）。
- AI 助手要先自己安裝 Claude Code，並在終端機執行 `claude auth login` 登入（Claude 訂閱或 API key）；app 不附帶 Claude 執行檔，也不收、不存任何 Claude 憑證。不用 AI 也能播放、標記、筆記、搜尋。
- 都沒有簽章：Windows 第一次執行會跳 SmartScreen，按「其他資訊」→「仍要執行」；macOS 要在 Finder 對 app 按右鍵 →「打開」。
- 已知限制：Windows 版只在 macOS 上檢查過檔案，還沒有在 Windows 上實際執行；Intel Mac（x64）這一版沒有。
