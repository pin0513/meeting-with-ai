# 更新紀錄

格式：每一版一節，標題是 `## vX.Y.Z — 日期`。發版時 release workflow 取該版這一節當 GitHub Release 的說明，並檢查版本號與 `package.json`、tag 一致（docs/20 的 O5）。

## 未發版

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
