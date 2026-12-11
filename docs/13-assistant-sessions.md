# 13 助手 session（M6）：ACP 接法、助手設定、工作目錄、問答歷史

## 結論

助手與對話模式背後是一個**背景執行的 agent 行程**，app 以 **Agent Client Protocol（ACP）** 跟它對話（JSON-RPC 2.0，走標準輸入輸出）。
同一套接法可以換 Claude、Gemini、Codex，只改設定檔。每份簡報在 app 底下有一個**固定的工作目錄**，問答歷史、開場知識、費用、匯出都在那裡，
所以關掉 app 再開，助手接得回來。

```
   簡報 index.html                         app 的工作目錄（每份簡報一個，固定）
   ├─ 助手的起始目錄（預設：簡報所在目錄）    {home}/MeetingWithAI/workspaces/<簡報名>-<路徑雜湊 8 碼>/
   │                                         ├─ workspace.json    對應：簡報路徑、起始目錄、用哪個助手
   │                                         ├─ knowledge/KNOWLEDGE.md  開場知識（每次啟動重建）
   │                                         ├─ sessions/<助手>.ndjson   問答歷史（一行一則）
   │                                         ├─ costs.ndjson       每一回合的費用
   │                                         └─ exports/<時間>/    匯出：工作紀錄、筆記、問答、費用、修改後的簡報
   app ──ACP（stdio）──> agent 行程（claude-agent-acp／gemini --experimental-acp／codex-acp）
                              └─ MCP（stdio）──> mwai-mcp-bridge ──本機 socket──> 引擎的 19 個工具
```

## 決定（雙向門，先定預設，之後可改設定）

| 編號 | 決定 | 理由 |
|---|---|---|
| D1 | 助手的後端用 ACP，新增 adapter `acp` | ACP 是各家 CLI 共同支援的協定（實際執行 `gemini --help` 有 `--experimental-acp`；npm 上查得到 Claude 與 Codex 的 ACP 轉接套件，版本見 `agents/acp-*.yaml`）。換廠商只改設定檔 |
| D2 | 預設接 `acp-claude`，套件版本釘死在設定檔 | 這台電腦已有 Claude Code 登入；釘版本讓行為可重現 |
| D3 | 工具沿用 `mcp-bridge`：adapter 自己開一個本機 socket、每個 session 一把隨機 token，在 `session/new` 的 `mcpServers` 帶入 bridge 指令 | 19 個工具與驗證都在引擎，不重寫一份 |
| D4 | agent 自己的工具：讀與搜尋只准在起始目錄與工作目錄內；改檔、刪除、搬移、執行指令、上網一律拒絕 | 改簡報只能走 `rev_propose` 提案、人按接受（沿用 M4 的界線）。拒絕都記在問答歷史裡 |
| D5 | 開場知識＝助手的 soul、skills、app 操作說明（由 hotkeys.yaml 產生）、簡報結構（每頁頁碼、標題、章節）、逐字稿（有的話）。寫成 `knowledge/KNOWLEDGE.md`，在第一則訊息以內嵌資源送出（agent 不支援內嵌資源時改成純文字） | 檔案看得到、可匯出；不寫進使用者的簡報目錄 |
| D6 | 問答歷史存在工作目錄；續接時 agent 支援 `session/load` 就用原 session，不支援就開新 session 並附最近 10 則問答 | 換電腦、換 agent 也接得回來（docs/07「對話紀錄與續接」同一個原則） |
| D7 | 起始目錄三選一：`deck_dir`（預設，簡報所在目錄）、`deck_file`（只有簡報檔本身，起始目錄是工作目錄）、`parent`（上一層目錄） | Paul 2026-12-10 的要求 |
| D8 | 啟動指令「揭露」不「設定」：設定檔可以寫指令，但畫面一律顯示實際執行的完整指令與起始目錄 | Paul：「其實不必要，就先揭露」 |

## 不變式（每條都要有測試）

| 編號 | 不變式 | 證明 |
|---|---|---|
| A1 | agent 的改檔、刪除、搬移、執行、上網請求，app 一律回覆拒絕；讀與搜尋的路徑不在允許的目錄內也拒絕 | 假 agent 送出這些請求，檢查回覆 |
| A2 | 每一回合結束（成功、錯誤、取消）都寫一行問答歷史；app 重開後畫面上看得到同樣的歷史 | 冒煙測試：問、關、再開、比對 |
| A3 | 工作目錄由簡報的實際路徑決定：同一份簡報每次都是同一個目錄，不同簡報不會共用 | 單元測試 |
| A4 | 開場知識不寫進使用者的簡報目錄；簡報目錄裡的檔案在整個流程中不被改動 | 冒煙測試前後比對簡報目錄的檔案雜湊 |
| A5 | agent 行程掛掉或啟動失敗：進行中的回合以錯誤結束、畫面顯示原因與「重新啟動」，不卡住 | 假 agent 的故障模式 |
| A6 | 重新啟動助手會結束舊行程（不留孤兒行程），再以目前設定開新的 | 冒煙測試檢查舊行程已結束 |
| A7 | token 不出現在畫面、記錄、歷史、匯出裡 | grep 匯出目錄 |

## 助手設定（`bots/<id>.yaml`）

```yaml
schema: mwai.config.bot/1
id: presenter
display: 簡報助手
agent: acp-claude          # agents/ 裡 adapter 為 acp 的一份
role: responder            # 用哪個角色的工具與界線
init_dir: deck_dir         # deck_dir | deck_file | parent
soul: |                    # 個性與說話方式
  你是這份簡報的助手……
skills:                    # 會做的事；每項一段說明，放進開場知識
  - id: explain-page
    title: 講解這一頁
    prompt: 依逐字稿與頁面結構，用三句話講解第 {page} 頁。
abilities:                 # 開哪些能力（對應工具與權限）
  navigate: true           # deck_goto（翻頁仍要主持人同意）
  propose_edits: false     # rev_propose
  read_init_dir: true      # agent 可以讀起始目錄的檔案
```

## 畫面

| 入口 | 做什麼 |
|---|---|
| 助手窗的 ▶ 講解這頁 | 從目前這一頁的逐字稿開始示範解說（有語音就念），講完這一頁停 |
| 助手窗的 Q&A | 開始對話；回答顯示在助手窗，助手窗自動避開投影片內容 |
| 助手窗的「到對話模式」／⌘⇧5 | 對話模式：投影片在左、對話在右，與助手窗是同一串對話 |
| 對話模式的工具列 | 歷史（續接）、重新啟動、起始目錄、開啟簡報目錄、開啟工作目錄、匯出、啟動指令（揭露） |
| ⌘⇧Space／⌘⇧I | 隨時顯示或隱藏側欄／助手窗 |

## 實測（2026-12-10）

- 假的 ACP agent（第 1 層）：`packages/shell-electron/test/smoke-m6.test.mjs` 覆蓋對話模式問答（經 mcp-bridge 真的呼叫 meeting_snapshot）、A1 權限、A2 關掉再開看得到上次的問答並續接同一個 session、A4 簡報目錄雜湊不變、A6 重新啟動時 app 還開著就確認舊行程已結束、A7 工作目錄沒有 token、匯出、開啟簡報目錄、講解這頁講完即停、⌘⇧I／⌘⇧Space 隱藏再叫出。
- 變異測試：權限全放行、不記 session 編號、重新啟動不結束行程，三種故意做壞都被測試擋下。
- 真實 acp-claude（claude-agent-acp 0.116.0）對 68 頁的左移簡報：兩次啟動，第二次接回同一個 session（loaded=true），問「我剛剛問的是哪一頁」答出第 4 頁；兩輪合計 0.1734 USD；簡報目錄雜湊不變。

## 實測發現而改的設計

- **助手只接回答者與修改者，不接會議記錄（scribe）**：scribe 在翻頁後 5 秒觸發一輪；第一次真實執行時，翻頁就另外啟動了第二個 agent 行程（兩個 npx 同時第一次安裝，其中一個 exit 127），若啟動成功，每翻一頁都要付一輪的錢。用 `--agent claude-managed` 等非助手的接法時仍有 scribe。冒煙測試在翻頁後等 6 秒，再斷言只有回答者的行程（修正前會失敗，已實際看過它失敗）。
- **錯誤分角色記**：某個角色的行程結束，錯誤訊息帶角色名；同一個角色重新接上後清掉，不再蓋掉其他角色正常的狀態。
- **沒有提問文字的回合記成 turn**：不出現在「上次的問答」與匯出的 qa.md。
- **全域熱鍵**：hotkeys.yaml 裡 scope 為 global 的四個（⌘⇧Space 側欄、⌘⇧N 快速筆記、⌘⇧A 快速提問、⌘⇧I 助手窗）在 app 不在前景時也有效；被別的 app 佔用時在終端機印出哪一個沒註冊成功，app 在前景時仍可用。
