---
name: local-run
description: 在本機用 debug 模式啟動 MeetingWithAI（Electron app），打開 Debug 主控台視窗，並讀 debug log 檔找錯誤。使用者說「/local-run」「跑起來看看」「debug 模式啟動」「開 app 看 log」「app 哪裡報錯」時使用；說「測筆記」「真 Claude 測筆記」「筆記功能自動測」時，跑下面「自動測筆記」那一段。
---

# local-run：debug 模式啟動 app

debug 模式（`npm run app:debug`，等於 `--debug-console`）會多開一個「Debug 主控台」視窗，並把同樣的紀錄寫進一個 ndjson 檔。主控台給人看，ndjson 檔給 Claude 用 grep 查。

| 來源（source） | 內容 |
|---|---|
| `main` | main 行程的 console 輸出，以及啟動參數與版本 |
| `renderer:<畫面>` | 各視窗的 console、載入失敗、preload 錯誤、畫面行程結束、畫面沒有回應。畫面名稱：`deck`（投影片）、`panel`（側欄）、`start`（開始畫面）、`avatar`、`overview`、`debug-console` 等 |
| `fact` | 引擎寫進記錄檔的事件（例 `deck.loaded`、`note.created`） |
| `intent` | 被引擎拒絕的請求，附拒絕代碼 |
| `ipc` | 側欄與選單送出的 `ui:action` |
| `process` | main 行程沒有接住的例外（只記錄，不改變 app 的行為） |

金鑰與權杖在寫檔前就遮掉了（`sk-ant-…`、`Bearer …`、鍵名像 token、secret、api_key 的值）。

## 步驟

1. **確認環境**：repo 根目錄有 `node_modules/`，沒有就先跑 `npm install`。用 `pgrep -fl "shell-electron/main.mjs"` 看有沒有已經在跑的 app：同一份簡報的工作資料夾有鎖，第二個實例會開不起來。有的話先問使用者要不要關掉舊的。

2. **在背景啟動**（Bash 的 `run_in_background: true`），把輸出寫到這個 session 的 scratchpad：

   ```
   env -u ELECTRON_RUN_AS_NODE npm run app:debug -- [簡報路徑] [其他參數] > <scratchpad>/local-run.out 2>&1
   ```

   - 一定要 `env -u ELECTRON_RUN_AS_NODE`：這個環境變數在時，Electron 會當成一般的 Node 執行，`import { app } from 'electron'` 拿不到東西，app 開不起來。
   - 不帶簡報路徑：打開開始畫面。帶了就直接開那份簡報。
   - 常用參數：`--people 小芳,阿哲`、`--mode edit|play|script|demo|chat`、`--home <目錄>`（測試用的資料根目錄，不碰使用者真的資料）、`--debug-log <檔案>`（指定 log 檔位置）。
   - 不要用 `--debug`：Electron 會當成已廢除的 `node --debug`，直接拒絕啟動。

3. **找 log 檔**：等 `<scratchpad>/local-run.out` 出現 `MeetingWithAI debug：log 檔 <路徑>` 這一行（用 Monitor 的 until 迴圈等，不用 sleep）。預設位置是 `<home>/MeetingWithAI/logs/debug-<時間>.ndjson`。

4. **告訴使用者**：app 已啟動、log 檔路徑、主控台在「會議」選單的「Debug 主控台」（⌘⌥D，關掉之後可以從這裡再打開）。主控台可以依等級與來源篩選、搜尋、點一列展開細節、複製目前顯示的紀錄，以及開投影片、側欄、主控台本身的 DevTools。

5. **查問題**（使用者回報「按了沒反應」「畫面怪怪的」時）：

   ```
   grep -n '"level":"error"' <log 檔> | tail -20
   grep -n '"level":"warn"' <log 檔> | tail -20
   grep -n '"source":"intent"' <log 檔> | tail -20
   tail -n 40 <log 檔>
   ```

   回報時寫出看到的那幾行（時間、來源、訊息），說明是 log 裡的哪一筆，不要只給結論。log 沒有寫到的事，說「log 裡沒有」，不要推測成已發生。

6. **結束**：使用者在 app 按 ⌘Q，或用 TaskStop 停掉背景工作。結束後 log 檔還在，可以繼續查。

7. **收尾掃 log**（每次都做）：app 結束後跑 `npm run --silent note-log -- <log 檔>`。它印出 error、warn 筆數，與這次每一則筆記模式的結果：第幾頁、AI 整理或沒整理、出處留下／拿掉幾個、有沒有「答：」、花幾秒、標題（不印筆記全文）。有「不合格」就把那幾行原樣回報，再去 log 裡找那一輪的 `ai.turn.completed` 看 AI 原本的回答。

## 自動測筆記（真 Claude）

使用者說「測筆記」，或改了助手筆記（`src/note-mode.mjs`、`main.mjs` 的筆記模式、提示詞）之後、發版之前，跑：

```
env -u ELECTRON_RUN_AS_NODE npm run --silent ai-smoke:note
```

- 開真的 app（隱藏視窗）、接真的 Claude，在測試資料夾開合成樣本簡報，筆記模式送 5 次重點，再用 `tools/note-log.mjs` 判斷。不碰使用者的 `~/MeetingWithAI`。
- 過關標準：5 則都是 AI 整理、有標題與條列、每則至少留下 1 個出處，全部拿掉的出處不超過 20%。結束碼 0 過、1 不過、2 app 沒跑完（多半是沒登入 Claude Code）。
- 用的是使用者自己的 Claude Code 登入，會算進他的用量；2026-12-12 實測 5 次共約 20 秒。所以不放進 verify，也不要一直重跑。
- 不過時，加 `--keep` 重跑一次保留測試資料夾，回報表格與不過的原因；`--show` 可以顯示視窗。
- 不用真 Claude 的部分（出處核對、提示詞、8 KB 截斷）在 `test/note-mode.test.mjs`；用假 agent 的 e2e 在 `test/smoke-note21.test.mjs`，這兩個都在 verify 裡。

## 不要做的事

- 不要把 log 檔的原文貼到外部服務：裡面有簡報內容、筆記、問答。
- 不要拿使用者真的資料做會改東西的實驗；要實驗就加 `--home <scratchpad 裡的目錄>`。
