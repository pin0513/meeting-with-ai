# 更新紀錄

格式：每一版一節，標題是 `## vX.Y.Z — 日期`。發版時 release workflow 取該版這一節當 GitHub Release 的說明，並檢查版本號與 `package.json`、tag 一致（docs/20 的 O5）。

## 未發版

## v0.1.0 — 2026-12-11

- 第一次公開：播放 HTML 與 PDF 簡報、標記與筆記、即時修改與還原、對版、小助手 AI（Claude Agent SDK）、每份簡報一個可攜的工作資料夾（docs/18）。
- 免安裝版：Windows x64（`MeetingWithAI-0.1.0-win.zip`）、macOS Apple Silicon（`MeetingWithAI-0.1.0-arm64-mac.zip`）。都沒有簽章：Windows 第一次執行會跳 SmartScreen，按「其他資訊」→「仍要執行」；macOS 要在 Finder 對 app 按右鍵 →「打開」。
- 已知限制：Windows 版只在 macOS 上檢查過檔案，還沒有在 Windows 上實際執行；Intel Mac（x64）這一版沒有。
