# 技術驗證 2：Claude Agent SDK 的五個能力

日期：2026-11-28。套件：`@anthropic-ai/claude-agent-sdk` 0.3.332（自帶 Claude Code 2.1.332）、Node 22。

## 結論

五個能力都有對應的介面，而且對真實的模型實測成立。設計裡「由 app 啟動 Claude Code session」這條路可以照做，不需要退回「自己啟動 `claude -p` 再解析輸出」。

有四件事會改變實作方式，另有一件需要 Paul 決定（認證）。對設計文件的影響寫在 `docs/07-agent-adapters.md` 與 `docs/12-open-questions-roadmap.md`。

## 依據

- 介面一律取自套件內的型別定義 `sdk.d.ts`，沒有憑記憶寫。
- 認證的使用限制與續接的範圍，取自官方文件（Agent SDK 的 overview 與 sessions 兩頁）。
- 11 項測試全部對真實的模型執行，一次完整執行的費用合計 0.23 美元（SDK 回報的數字）。

## 五個能力

| 能力 | 介面 | 結果 |
|---|---|---|
| 啟動 | `query({ prompt, options })`；角色設定用 `systemPrompt` | 通過。收到 `system/init`（含 session 編號、模型、工具清單），回答用到了角色設定裡的內容 |
| 串流 | `includePartialMessages: true`，收到 `stream_event` | 通過。一個回合 23 個文字片段，串起來與最終文字逐字相同 |
| 自訂工具 | `createSdkMcpServer({ name, tools: [tool(...)] })`，放進 `mcpServers` | 通過。工具在 app 的行程內執行；模型依序呼叫兩個工具並用到結果。工具名稱是 `mcp__<server>__<tool>` |
| 取消 | `query.interrupt()` 或 `abortController` | 通過，兩種行為差很多，見下 |
| 續接 | `resume: <session 編號>` | 通過。同一行程、另一個行程、換了工作目錄，都接得回先前的對話 |

## 與設計相關的另外六項

| 項目 | 結果 |
|---|---|
| 長駐 session 連續送訊息（`prompt` 傳入非同步的訊息來源） | 通過。同一個行程連續兩個回合，第二回合記得第一回合 |
| 權限把關（`canUseTool`） | 通過。回呼收到工具名稱、參數、來源標示 `sdk`；回傳拒絕後工具本體沒有被執行，模型收到拒絕的理由 |
| 把工具呼叫接進事件週期（`hooks`） | 通過。依序收到 UserPromptSubmit、PreToolUse、PostToolUse、Stop |
| 不依賴系統安裝的 Claude Code | 通過。`PATH` 裡找不到 `claude` 時仍可執行 |
| 與使用者自己的設定隔離 | 通過，但要明確指定，見下 |
| 把設定目錄改到別處 | 不可行：改了之後原本的登入失效 |

## 會改變實作方式的發現

### 1. 每個角色要用一個長駐的 session，不要每問一次就啟動一次

| 情況 | 第一段文字到達 |
|---|---|
| 每次重新啟動 | 約 1.0 到 3.0 秒 |
| 長駐 session 的第二回合 | 約 0.65 秒 |

而且 `interrupt()` 這類控制指令只在長駐模式下可用。

### 2. 「停止」要用 `interrupt()`，不要用 `AbortController`

| 做法 | 多久結束 | 之後還收到的文字片段 | session 還能不能用 |
|---|---|---|---|
| `interrupt()` | 23 ms | 0 | 可以，下一回合正常 |
| `abortController.abort()` | 約 2,000 ms | 37 | 整個查詢結束 |

被中斷的那一回合，結果訊息是 `error_during_execution`，原因 `aborted_streaming`。這是正常的中斷，不要當成錯誤顯示給使用者。

### 3. 隔離要明確指定

不指定 `settingSources` 時，SDK 會載入使用者的全部設定（與 CLI 相同），包括使用者的 hook 與外掛。要隔離必須傳入：

```
settingSources: []        不載入使用者、專案、本機的設定檔
strictMcpConfig: true     只用 app 傳入的 MCP server
tools: []                 關掉所有內建工具（需要時再逐一開啟）
```

實測這樣設定後：使用者自己的技能與外掛都沒有被載入。仍然會有 5 個內建外掛、20 個內建技能、56 個斜線指令，這些是 Claude Code 自帶的。

### 4. 省略模型時用的是最貴的那一個

沒有指定 `model` 時，實測用的是 `claude-fable-5-2`。一個很短的回合約 0.013 美元。模型要在 AI 接法的定義檔裡明確指定，不要依賴預設。SDK 有每次查詢的費用上限選項 `maxBudgetUsd`（本次有設定，沒有實測觸發上限時的行為）。

## 執行檔與發佈

- SDK 自帶 Claude Code 執行檔，放在各平台獨立的套件裡。macOS arm64 那一份是 384 MB。
- 所以由 app 啟動的 Claude 不需要另外安裝任何東西，可攜規則 P5 成立。
- 代價是安裝檔會多出這一份執行檔的大小。

## 認證

實測時沒有設定 API key，SDK 用的是這台電腦上 Claude Code 既有的登入（訂閱類型 Claude Team）。

官方文件的原文：

> Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead.

這代表：Paul 自己用自己的登入執行，技術上可行；但若要把 app 給團隊其他人用，依文件要改用 API key 認證。API key 這條路這次沒有實測（環境裡沒有設定 key）。

把設定目錄改到別處（`CLAUDE_CONFIG_DIR`）之後，原本的登入失效，回報「Not logged in」。所以在使用登入的前提下，不能靠改設定目錄把對話紀錄放進會議目錄。

## 續接的範圍

| 情況 | 結果 | 依據 |
|---|---|---|
| 同一行程 | 可以 | 實測 |
| 另一個行程 | 可以，對話存在磁碟上 | 實測 |
| 工作目錄換了（同一台電腦） | 可以 | 實測；文件說明 2.1.223 起會跨目錄尋找 |
| 另一台電腦 | 不行，除非搬移檔案或使用 session store | 官方文件 |

對話紀錄存在使用者的 Claude 設定目錄底下，不在會議目錄裡。官方文件對跨機器的建議之一是不要依賴續接，把需要的結果存成應用程式自己的狀態，再交給新的 session。這與本設計「事件記錄就是記憶」的做法一致。

## 沒有驗證到的

| 項目 | 說明 |
|---|---|
| API key 認證 | 環境裡沒有 key |
| 在 Electron 的引擎行程裡執行 | 這次用一般的 Node 執行。打包後執行檔的位置要另外處理，沒有實測 |
| Windows | 沒有測 |
| 內建的檔案工具限定在會議目錄 | AI 改自己的草稿副本那條路需要開啟檔案工具並限制範圍，沒有測 |
| 費用上限被觸發時的行為 | 有設定，沒有觸發 |
| session store（把對話紀錄鏡射到自己的儲存） | 標示為 alpha，沒有測 |
| 長時間的 session（自動壓縮上下文之後的行為） | 沒有測 |
| 關掉內建技能與斜線指令 | 沒有測 |

## 重現

```
cd spikes/tv2-agent-sdk
npm install
node verify.mjs            # 會對真實的模型送出幾個很短的回合
node verify.mjs --only t1,t6
```

測試結束時會刪除它在 Claude 設定目錄裡建立的對話紀錄。
