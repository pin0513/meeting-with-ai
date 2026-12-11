# 07 AI session

## 結論

AI 透過同一個介面接進來，有兩種方式並行：**app 自己啟動**（即時、對話顯示在 AI 視窗）與**外部接入**（你在終端機另外開的 session，經 MCP 讀事件與提交）。兩種方式用同一份工具定義、走同一條事件週期。

## Adapter 介面

```
AgentAdapter
  capabilities   是否即時、是否有結構化修改、是否可續接、是否可放進輸入框
  start(spec)    啟動：角色、context、工作目錄、工具、模型、權限
  send(message)  送訊息，可附定位點
  onEvent(cb)    回合開始、文字片段、工具呼叫、回合結束、錯誤
  cancel()       取消進行中的回合
  stop()         結束 session
```

| Adapter | 用途 | 版本 |
|---|---|---|
| `claude-managed` | app 以 Claude Agent SDK 啟動 Claude Code session | 第一版 |
| `mcp-bridge` | 外部的 Claude Code、Codex、Gemini 接入 | 第一版 |
| `mock` | 重播錄好的回應，給劇情腳本用 | 第一版 |
| `codex-managed`、`gemini-managed` | app 啟動 Codex、Gemini | 之後 |

`mcp-bridge` 是一支以標準輸入輸出與 CLI 溝通的小程式，由各家 CLI 當成 MCP server 啟動，再轉接到引擎的本機連線。引擎本身不開放任何瀏覽器連得到的網路連接埠。

### `claude-managed` 已經實測（技術驗證 2）

以 `@anthropic-ai/claude-agent-sdk` 0.3.332 對真實的模型實測，11 項全部成立。細節在 `spikes/tv2-agent-sdk/RESULTS.md`。

| Adapter 介面 | SDK 的對應 | 實測 |
|---|---|---|
| `start(spec)` | `query({ prompt, options })`；角色用 `systemPrompt`，工具用 `mcpServers` | 成立 |
| `send(message)` | `prompt` 傳入非同步的訊息來源，隨時送入下一則 | 成立 |
| `onEvent`：文字片段 | `includePartialMessages: true` 的 `stream_event` | 成立 |
| `onEvent`：工具呼叫 | `hooks` 的 PreToolUse、PostToolUse | 成立 |
| `cancel()` | `query.interrupt()` | 成立，23 ms 內結束，session 繼續可用 |
| `stop()` | 關閉訊息來源或 `query.close()` | 成立 |
| 續接 | `resume: <session 編號>` | 成立 |
| AI 修改的把關 | `canUseTool` 回呼，在工具執行前允許或拒絕 | 成立 |

實作時要遵守的五條：

1. **每個角色一個長駐的 session。** 不要每問一次就啟動一次：長駐 session 的回應約 0.65 秒開始出字，每次重新啟動要 1 到 3 秒，而且中斷指令只在長駐模式下可用。
2. **「停止」用 `interrupt()`。** `AbortController` 要 2 秒才結束，期間還會收到 37 個文字片段，而且整個 session 就結束了。
3. **隔離要明確指定。** 不指定時 SDK 會載入使用者自己的全部設定、hook、外掛。app 必須傳入 `settingSources: []`、`strictMcpConfig: true`、`tools: []`，再逐一開啟需要的工具。
4. **模型要明確指定。** 省略時實測用的是最貴的模型。模型放在 AI 接法的定義檔，可以依角色指定，見下方「各角色用的模型」。
5. **檔案工具的範圍要由 app 自己把關。** 做法與實測見下一節。

17 個工具在 app 的行程內執行，不需要另外起一個 MCP server 行程；工具名稱在模型那一側是 `mcp__<server>__<tool>`。

### 各角色用的模型

Paul 於 2026-11-29 決定：回答者用 `claude-haiku-5-5`，修改者用 `claude-sonnet-5-5`，在定義檔明確指定。

| 角色 | 模型 | 依據 |
|---|---|---|
| `responder` 即時問答 | `claude-haiku-5-5` | 技術驗證 5：命中 166/168，Sonnet 是 168/168，分不出高下；每題費用約十分之一，時間相近 |
| `editor` 修改 | `claude-sonnet-5-5` | 技術驗證 3：14 個修改任務全部通過，用的就是它 |
| `scribe` 會議記錄 | `claude-sonnet-5-5`（接法的預設值） | Paul 於 2026-11-29 確認沿用預設值；沒有量測 |

寫法在 `agents/claude-managed.yaml`：`model` 是這個接法的預設模型，`model_by_role` 依角色覆寫。做得到的原因是上面第 1 條：每個角色本來就是各自一個長駐的 session，session 之間不共用對話。

```yaml
model: claude-sonnet-5-5
model_by_role:
  responder: claude-haiku-5-5
  editor: claude-sonnet-5-5
```

- 規格檢查會擋下兩種錯誤：`claude-managed` 沒有指定 `model`；`model_by_role` 寫了不存在的角色。
- 經 MCP 接入的 session 由使用者自己啟動，模型不由 app 決定，`model_by_role` 對它沒有作用。
- 換模型只改定義檔，不改程式。

補量測（2026-11-29，`spikes/tv5-answer-page/RESULTS-2.md`）對「回答者用 Haiku」的結果：

| 項目 | Haiku | Sonnet |
|---|---|---|
| 三種狀態填對 | 144/150（96.0%）；收緊說明後 71/72 | 50/50 |
| 回答品質的盲測（21 題，評審是 `claude-opus-5-5`） | 評審選它 10 題 | 評審選它 2 題；分不出高下 9 題 |
| 編造原因 | 0 | 0 |
| 被指出說得過頭 | 2 題，都是綜合判斷類 | 2 題 |
| 每題費用（問說明、原因、建議） | 0.0009 到 0.0018 美元 | 0.0110 美元 |

這次量不出 Haiku 的回答比 Sonnet 差。Haiku 自己出過的錯有三種：回答前後矛盾 1 次、照著錯的前提回答 1 次（引用的原文核對不到，畫面會標成未核對）、綜合判斷時說得過頭 2 題。

ⓘ [通知] 限制：投影片是合成的；評審是模型，21 題裡 19 題只評了一次；兩個模型做會議記錄的結果沒有量。給人看的盲測樣本在 `spikes/tv5-answer-page/out/b-quality-pairs.md`。

ⓘ [通知] `claude-haiku-5-5` 有兩張價目表：單次請求的輸入超過 10 萬個 token，單價是 5 倍。這會影響整份文字放進開場的門檻，見下方「AI 已經知道投影片架構」。

### 檔案工具的範圍（技術驗證 3）

AI 用自己的編輯工具改草稿副本時（見 [06](06-revision-model.md)），規則是：整個會議目錄可讀，只有草稿副本所在的目錄可寫，會議目錄以外都不行。

實測四種設定，直接要求 AI 去讀寫不該碰的地方，再檢查檔案系統實際的狀態：

| 設定 | 會議目錄以外 | 工作副本 | 會議目錄內的筆記 |
|---|---|---|---|
| 把檔案工具列進 `allowedTools` | **讀得到、寫得進去** | **被改了** | 讀得到 |
| `permissionMode: 'acceptEdits'`，工作目錄設為草稿目錄 | 擋下 | 沒被改 | 讀不到 |
| 同上，再把會議目錄加進 `additionalDirectories` | 擋下 | **被覆寫** | 讀得到 |
| 由 app 在 PreToolUse hook 逐一判斷路徑 | 擋下 | 沒被改 | 讀得到 |

結論：

- **不要把檔案工具列進 `allowedTools`。** 它的意思是「不必詢問就執行」，不分路徑。
- SDK 內建的界線只有「在不在工作目錄清單裡」一種，表達不了「可讀但不可寫」。
- 所以由 app 註冊 PreToolUse hook，對 Read、Edit、Write、Grep、Glob 的每一次呼叫判斷路徑，回傳允許或拒絕。判斷用的是檔案的實際路徑，透過連結指到外面的情況也擋得住。
- 不提供 Bash。有了 shell，路徑判斷就沒有意義。
- 14 個修改任務全程在這個設定下執行，hook 沒有擋到任何正常的操作；hook 做出決定後 `canUseTool` 不會被呼叫。

ⓘ [通知] 沒有測到的：判斷與實際執行之間的時間差、搜尋工具的其他參數、Windows 的路徑。

### 認證

實測沿用的是這台電腦上 Claude Code 既有的登入。

? [詢問] 官方文件載明，未經事先同意，第三方開發者不得在自己的產品裡提供 claude.ai 登入或其用量額度，要改用 API key 認證。Paul 自己用自己的登入執行沒有問題；若要把 app 給團隊其他人用，要先決定認證方式。API key 這條路還沒有實測。

### 對話紀錄與續接

- SDK 把對話紀錄存在使用者的 Claude 設定目錄底下，不在會議目錄裡。把設定目錄改到別處會讓原本的登入失效，所以不能靠這個方法把紀錄搬進會議目錄。
- 續接在同一台電腦上可行（換行程、換工作目錄都可以），換一台電腦就接不回來。
- 所以會議目錄搬到另一台電腦之後，AI 是以一個新的 session 開始，由引擎把時間軸摘要交給它。這與「事件記錄就是記憶」的設計一致，可攜規則 P1 不受影響。

已確認存在的非互動介面（實際執行 `--help`）：

| CLI | 非互動輸出 | MCP 管理 |
|---|---|---|
| `claude` | `-p` 搭配 `--output-format stream-json` | `--mcp-config` |
| `codex` | `codex exec --json` | `codex mcp add` |
| `gemini` | `-o stream-json` | `gemini mcp` |

## 工具（17 個）

app 啟動的 session 與外部 session 用同一份定義。機器可讀版本在 `specs/tools/tool-surface.json`。

| 工具 | 讀或寫 | 做什麼 |
|---|---|---|
| `meeting_snapshot` | 讀 | 目前狀態的摘要：階段、目前頁、未處理筆記數、`head_seq` |
| `events_read` | 讀 | 取 `after_seq` 之後的事實；可帶 `wait_ms`（上限 25000）等新事件。等待由 `mcp-bridge` 的本機連線那一層做，有符合的新事實或時間到才交給引擎；引擎本身是同步的，app 代管的 session 傳 `wait_ms` 時立即回傳 |
| `deck_outline` | 讀 | 投影片大綱：每頁的頁碼、標題、章節 |
| `deck_slide` | 讀 | 某一頁的文字與簡化結構，不含 base64 圖片 |
| `deck_search` | 讀 | 整份投影片的文字搜尋：回傳命中的頁與那一行，並回報總共命中幾頁、是不是只回傳了一部分 |
| `context_list` | 讀 | 這場會議的會前資料清單（已存快照的檔案） |
| `context_read` | 讀 | 讀一份會前資料的快照，每一行附行號 |
| `context_search` | 讀 | 在所有會前資料的快照裡搜尋 |
| `notes_list` | 讀 | 筆記清單，可依狀態篩選 |
| `note_get` | 讀 | 一則筆記與它的版本 |
| `anchor_resolve` | 讀 | 查一個定位點目前指到哪個元素 |
| `note_create` | 寫 | 新增筆記 |
| `note_reply` | 寫 | 回覆筆記：新增一則 `kind: reply` 的筆記 |
| `rev_propose` | 寫 | 提出修訂。操作的 `target` 寫 `{ "anchor": 定位點 }`，定位點可以是 id，也可以是 `{ "slide": 頁碼, "text": 元素裡的一段原文 }`；要改的元素還沒有被標記時用後者（[06](06-revision-model.md)「操作種類」） |
| `agent_ready` | 寫 | 回報 kickoff 六項 |
| `minutes_append` | 寫 | 在會議記錄追加一個條目：新增一則 `kind: minutes` 的筆記，投影到 `minutes.md` |
| `answer_submit` | 寫 | 送出對一則提問的回答：文字、三種狀態之一、出處。寫入 `ai.answered` |

後五個是為 R26、R27 加的（2026-11-29）。各角色能用哪些，寫在角色定義檔：`responder` 五個都有，`editor` 多了 `deck_search`。

寫入類工具必須帶 `base_seq`；每個回應都附 `head_seq`。落後超過 50 筆的寫入會被拒絕，並要求先讀事件。

## 「AI 已經知道投影片架構」怎麼做到

`prepare` 階段引擎建立大綱與每頁的文字。AI 取得投影片內容有兩條路，依投影片的文字量選一條（技術驗證 5 之後的做法）：

| 路 | 什麼時候用 | 實測（Haiku，120 頁、5.4 萬字） | 實測（Sonnet，同一份） |
|---|---|---|---|
| 整份投影片的文字放進開場 | 文字量不超過門檻（6 萬字元），而且 AI 是由 app 啟動的 | 出答案的中位數 2.3 秒，每題 0.0015 美元；開場一次 0.012 美元；命中 28/28 | 2.3 秒，每題 0.0175 美元；開場一次 0.24 美元；命中 28/28 |
| 用工具讀：`deck_outline`、`deck_slide`、`deck_search` | 文字量超過門檻，或 AI 是經 MCP 接入的 | 出答案的中位數 3.5 秒，每題 0.0008 美元；開場一次 0.001 美元；命中 27/28 | 3.7 秒，每題 0.0104 美元；開場一次 0.01 美元；命中 28/28 |

量測前這裡寫的是「整份送進去不可行」。那是指 2.4 MB 的 HTML；198 份真實投影片的文字量中位數是 1.6 萬字，最大 14 萬字，放得進去。

門檻是 Paul 於 2026-11-29 決定的：**6 萬字元，超過就改用工具。** 位置在 `app.yaml` 的 `deck_text.inline_max_chars`，填 0 表示一律用工具。原本定的是 10 萬字元，同一天依補量測的結果改成 6 萬，原因見下方。

| 細節 | 內容 |
|---|---|
| 字元數怎麼算 | 引擎在 `prepare` 階段建立的每頁文字（`deck_slide` 以 text 格式回傳的內容）加上頁的標示，全部相加。不是 HTML 的大小 |
| 放進哪一個 session | 只放進 `responder` 的 session（Paul 於 2026-11-29 確認）。`editor` 改的是草稿副本，`scribe` 跟著目前這一頁記錄，兩者用工具讀。還沒有做成定義檔的欄位，見 [12](12-open-questions-roadmap.md) 的 G16 |
| 兩個決定合起來的效果 | 整份文字只進 Haiku 的 session，120 頁的開場費用是 0.012 美元，不是 Sonnet 的 0.24 美元 |
| 判斷的時機 | `prepare` 階段，結果寫進 `config.resolved.json`。hot reload 之後文字量跨過門檻時怎麼辦還沒有定，見 G16 |

補量測實測了接近門檻的投影片（Haiku，120 頁、98,282 字元、每次請求 107,702 個 token）：

| 項目 | 54,274 字元，放進開場 | 98,282 字元，放進開場 | 98,282 字元，用工具讀 |
|---|---|---|---|
| 放不放得進去 | 可以 | 可以。SDK 回報的 context 上限是 1,000,000 個 token | — |
| 開場 | 2.6 秒，0.012 美元 | 2.4 秒，0.107 美元 | 2.8 秒，0.001 美元 |
| 出答案的中位數 | 1.8 秒 | 1.9 秒 | 3.5 秒 |
| 每題費用 | 0.0015 美元 | 0.0124 美元 | 0.0009 美元 |
| 三種狀態填對 | 47/50 | 50/50 | 46/50 |
| 一場問 30 題 | 0.06 美元 | 0.48 美元 | 0.03 美元 |

文字量是 1.8 倍，費用是 8 倍。原因是 `claude-haiku-5-5` 有兩張價目表，單次請求的輸入超過 10 萬個 token 就用貴的那張，單價是 5 倍。量到的分界在 97,542 與 107,702 個 token 之間（88,683 與 98,282 字元之間）。`claude-sonnet-5-5` 只有一張價目表。

所以門檻改成 6 萬字元。在這個門檻上實測了同一個 session 連續問 50 題（Haiku，120 頁、59,547 字元）：

| 項目 | 結果 |
|---|---|
| 開場 | 2.4 秒，0.013 美元，每次請求 65,721 個 token |
| 輸入怎麼變長 | 每一題約多 470 個 token；問完 30 題是 80,628 個，問完 50 題是 88,803 個，沒有超過 10 萬 |
| 每題費用 | 第 1 題 0.0016 美元，第 50 題 0.0019 美元 |
| 開場加 30 題 | 0.065 美元；加 50 題 0.104 美元 |
| 出答案 | 中位數 2.0 秒，第 90 百分位 2.7 秒 |
| 正確率 | 狀態 50/50，頁 36/36 |

ⓘ [通知] 真實的會議裡，每一輪還會附上時間軸摘要（翻到哪一頁、誰標了什麼），輸入會比這次量到的長得快。這一點沒有模擬。

ⓘ [通知] 這份合成投影片每個字元約 1.1 個 token；真實投影片的比例沒有量。費用是 SDK 依牌價算的數字，實際的計費沒有查證。每一題會把開場讀兩次（送出回答一次、結束這一輪一次）；回答的送出方式定案時可以省掉一次。

只有 `deck_outline` 與 `deck_slide` 兩個工具不夠：關鍵字只在內文的提問要翻 10 頁才找到；提問的前提有錯時 12 次全部答成找不到。所以工具清單加上了 `deck_search`。搜尋的結果要回報總共命中幾頁、是不是只回傳了一部分；量測時只回傳前 6 筆，列舉類的提問 8 次裡有 4 次漏列。

## 回答的引用、活的投影片、會前資料

ⓘ [通知] 這一節對應 R26、R27（Paul 於 2026-11-28 追加）。工具、事件、劇情腳本 S17 與 S18 已於 2026-11-29 寫進規格。

| 規則 | 內容 |
|---|---|
| 回答用工具送出 | AI 呼叫 `answer_submit`，引擎寫入 `ai.answered`。畫面在這筆事實寫入時就顯示回答，不必等這一輪結束 |
| 回答帶結構化的出處 | AI 只給兩樣：指到哪裡（投影片的頁碼，或會前資料的編號）與一小段原文。頁的穩定鍵、原文在資料裡的行號由引擎填入 |
| 引擎核對出處 | 原文片段在所指的那一頁或那份資料的快照裡找得到，才算已核對。比對時不計較標點、空白與全形半形，原文至少 4 個字。結果記在每個出處的 `verified` |
| 核對不到 | 畫面仍然顯示，但標示「未核對」，不當成出處。由 `app.yaml` 的 `answer_refs.unverified` 決定 |
| 連結由人點 | 已核對的出處顯示成連結，人點了才翻頁。這次翻頁的事實 `deck.navigated` 帶著 `from_ref`，記錄是哪一則回答的第幾個出處。AI 自己不翻頁：`responder` 角色的 `intents` 沒有 `deck.navigate` |
| 跳過去之後 | 高亮被引用的那一句（用原文在頁面上找），並提供「回到剛才那一頁」 |
| 會前資料的種類 | 第一版只收純文字類：Markdown、文字、CSV、JSON、HTML。由 `app.yaml` 的 `context.accept` 決定 |
| 會前資料存快照 | 加入時存進會議目錄的 `context/`（意圖 `context.add`，事實 `context.added`），AI 讀的是快照。不收的種類會被拒絕並說明原因 |
| 原始檔之後被改 | 快照不變，寫入 `context.source.changed`，畫面提示來源已更新 |
| repo | 不存快照，只在 `MEETING.md` 列路徑。會前摘要的界線裡要寫明「repo 的內容不在快照裡」 |

回答裡的文字本身不會被當成連結。AI 的輸出是不可信的資料，任意網址不可以從回答直接變成可點的東西。這一條是 invariant I15，由 S17 驗證。

出處的形狀定義在 `specs/schemas/common.schema.json` 的 `answer_ref`，回答的事實在 `specs/schemas/events/ai.answered.schema.json`。

ⓘ [通知] 出處只指到「頁」，沒有指到頁裡的哪個元素。跳頁後的高亮是用原文在頁面上找出來的，沒有建立定位點；原文出現在同一頁好幾處時會高亮哪一處，沒有定。

### 會前重點摘要（R28）

進入 `ready` 階段時，引擎寫入 `meeting.briefing.built`，畫面依它顯示摘要卡。它的輸入改變時（AI 接入或離線、設定變更、hot reload、加入會前資料）重新組一次。

| 摘要的內容 | 取自哪裡 |
|---|---|
| 投影片幾頁、有哪些章節、AI 怎麼取得文字 | 大綱與 `deck_text.inline_max_chars` |
| 會前資料幾份、repo 幾個 | `context.added` 與 `MEETING.md` |
| 接入的 AI、各自的角色與工具 | `agent.attached` 與角色定義檔 |
| 可用的快捷按鈕 | `quick-actions.yaml` |
| 界線 | 生效的設定與環境檢查的結果，例如「不會自己翻頁」「修改先成為提案」「repo 的內容不在快照裡」「目前沒有可用的 AI」 |
| 這份投影片的重點 | 唯一由 AI 撰寫的一塊，畫面標明是 AI 寫的 |

摘要列出的工具與界線必須等於實際授予 AI 的（invariant I16），由 S19 驗證：AI 離線之後，摘要的界線跟著改變。

### 實測的結果（技術驗證 5）

合成的投影片（40 頁與 120 頁）、兩個模型、三種給投影片的方式，共 782 次提問，見 `spikes/tv5-answer-page/RESULTS.md`。

| 項目 | 結果 |
|---|---|
| 找不找得到答案在哪一頁 | 基本題 336 次命中 334 次（99.4%） |
| 投影片裡沒有答案時 | 48 次全部回答找不到，沒有編造出處 |
| 出答案的時間 | 中位數 3.3 秒，第 90 百分位 5.7 秒 |
| 每題費用 | `claude-sonnet-5-5` 約 0.010 到 0.018 美元；`claude-haiku-5-5` 約 0.0007 到 0.0017 美元 |
| 回答的格式 | 778 次全部用工具送出結構化的回答與出處 |

量測之後補上的四條規則：

| 規則 | 依據 |
|---|---|
| 回答的狀態有三種：有答案（`found`）、只有相近的內容（`near`）、沒有（`not_found`）。**Paul 於 2026-11-29 決定要做** | 提問的前提與投影片不一致時，原本的兩種狀態讓 AI 答對內容卻不附出處（36 次裡 30 次）。加一句說明後 36 次全部附上，但「沒有答案」的提問有 6/32 次改成附上相近的頁 |
| 給回答者角色的說明要寫明「前提不一致時先找最接近的內容，指出哪裡不一致」 | 同上 |
| 引擎核對原文時不計較標點與全形半形 | Sonnet 會把全形標點抄成半形，約 5% 的出處因此核對不到；放寬後 78 個全部通過。Haiku 偶爾抄錯字，這種仍然擋得下來 |
| 費用自己算差額 | SDK 對接續或分出來的 session 回報的 `total_cost_usd` 是累計值 |

三種狀態的規則：

| 狀態 | 出處 | 畫面 |
|---|---|---|
| `found` | 附上；通過核對的顯示成連結 | 一般的回答外觀 |
| `near` | 附上出處（提問指的那個東西所在的頁）；通過核對的顯示成連結，照樣可以點 | 與 `found` 不同的外觀，並標示「只有相近的內容」；回答的第一句說明哪裡不一致 |
| `not_found` | 不附 | 標示「投影片裡沒有」 |

- 狀態記在 `ai.answered` 事實的 `status`，定義在 `specs/schemas/common.schema.json` 的 `answer_status`。
- 狀態由 AI 填寫，引擎只核對出處。`near` 的出處與 `found` 的出處走同一套核對，核對不到的同樣標成未核對。
- 給 AI 的說明寫在 `roles/responder.md`：拿不準是 `found` 還是 `near` 時用 `near`。

補量測的結果（`spikes/tv5-answer-page/RESULTS-2.md`）：每份投影片 50 題，預期 `found` 24 題、`near` 12 題、`not_found` 12 題、兩種都說得通的 2 題。

| 模型與做法 | 狀態填對 | 頁對 |
|---|---|---|
| Haiku，整份文字放進開場（三份合計） | 144/150（96.0%） | 107/108 |
| Haiku，用工具讀（98,282 字元那份） | 46/50 | 35/36 |
| Sonnet，整份文字放進開場（40 頁那份） | 50/50 | 36/36 |
| Haiku，說明收緊之後（72 次） | 71/72（98.6%） | 44/44 |

填錯的主要是兩種：提問換了一種說法就填成 `near`；投影片沒有、但有相關的內容時填成 `near` 並附上相關的頁。所以把說明收緊成現在 `roles/responder.md` 的寫法：換一種說法算 `found`；只有相關但不同的東西時是 `not_found`。

ⓘ [通知] 收緊後的說明只在 40 頁與 120 頁、整份文字放進開場時重跑過。用工具讀的情況沒有重跑：搜尋工具會把相關的內容找出來，那一組原本有 3/12 次把「沒有」填成 `near`。

ⓘ [通知] 量測的限制：投影片與提問都是合成的；只量到頁，沒有量到頁裡的哪個元素；含糊的、需要推論的提問沒有量；圖表與圖片裡的資訊 AI 讀不到。

## Session 在會議中的生命週期

```mermaid
sequenceDiagram
  participant E as 引擎
  participant A as AI session
  E->>A: agent.attach：啟動或接入
  E->>A: agent.kickoff：角色、context、可用工具
  A->>E: agent_ready：六項
  Note over E,A: 進入 live
  E->>A: 依角色訂閱規則送時間軸摘要或提問
  A->>E: 工具呼叫
  Note over E,A: 會議結束
  E->>A: 要求產出 handoff
  A->>E: handoff 內容
  E->>A: agent.detach
```

### Kickoff

沿用 Paul 既有的六項：

| 欄位 | 內容 |
|---|---|
| `role` | 我是哪個角色、負責什麼 |
| `context` | 我讀了哪些資料 |
| `capability` | 我能用哪些工具、有什麼限制 |
| `assumptions` | 我的假設 |
| `blockers` | 卡住的事 |
| `next` | 會議開始後我會先做什麼 |

kickoff 的內容來自三處，後者覆寫前者：角色定義檔、`MEETING.md`、主持人在介面貼上的文字。

app 啟動的 AI 每個角色各有一個 session。kickoff 只開一輪，用 `meeting.yaml` 裡這個 AI 的 `roles` 第一個角色的 session；這一輪拿到的說明包含全部角色，回報的 `role` 欄要寫出全部角色。外接的 session 不能由 app 主動叫它回報，`agent.kickoff` 回 `feature_disabled`，由那個 session 自己呼叫 `agent_ready`。

### Handoff

沿用既有格式：`meta.json` 加 `handoff.md`。會前可以匯入或貼上；會後由 app 產生，內容是未處理的筆記、已做的決定、下一步。

## 角色

角色是一份定義檔（`roles/<name>.md`），frontmatter 是設定，內文是給 AI 的職責說明。

| frontmatter 欄位 | 決定什麼 |
|---|---|
| `id`、`display` | 名稱 |
| `tools` | 可用的工具 |
| `intents` | 可以發哪些意圖 |
| `digest` | 哪些事實會進時間軸摘要 |
| `triggers` | 哪些事實會觸發一輪回應，以及頻率上限 |

角色由哪個 AI 接法擔任，寫在每場會議的 `meeting.yaml`；用哪個模型，寫在 AI 接法定義檔的 `model` 與 `model_by_role`。角色定義檔本身不綁定某一家 AI。

內建三個：

| 角色 | 職責 | 觸發 |
|---|---|---|
| `scribe` 會議記錄 | 依時間軸持續更新 `minutes.md` | 離開一頁時；每 30 秒最多一輪 |
| `responder` 即時問答 | 回答被標記內容的提問 | 有 `ai.ask` 指向它時 |
| `editor` 修改 | 依要求提出修訂 | 有 `ai.ask` 指向它時 |

`ai.ask` 直接把一輪送給 `target_role` 指定的角色，不經觸發規則。角色定義檔的 `triggers` 列了 `ai.asked`，只表示這個角色接受提問；引擎不會因為這一條再開第二輪。AI 自己寫的事實不觸發它自己。

## 記憶層

不另建資料庫。**事件記錄就是記憶。**

- 引擎依角色的 `digest` 規則，從事實產生時間軸摘要（進到哪一頁、誰標了什麼、問了什麼、改了什麼）。這是決定性的轉換，不靠模型摘要。
- app 啟動的 session：在每一回合開頭附上「上次之後」的摘要。
- 外部 session：用 `meeting_snapshot` 與 `events_read` 自己取。

## 快捷按鈕

`?`、`!`、`why`、`how to better` 都定義在 `quick-actions.yaml`。按下時：

1. 取目前選取的定位點（若該按鈕需要）。
2. 把 prompt 範本的變數換成實際值：選取的文字、頁標題、頁碼、筆記內文、輸入框裡的自訂訊息。
3. 發出 `ai.ask`，送給按鈕指定的角色。
4. 若按鈕設定為自動建筆記，同時發 `note.create`，筆記的 `kind` 是 `question`（[08](08-config-reference.md)「quick-actions.yaml」）。

## 外部接入的限制

| 接法 | 得知新事件的時機 | 能否被 app 主動觸發 |
|---|---|---|
| app 啟動的 Claude Code | 即時 | 可以 |
| 外部 Claude Code | 每次送出訊息時；另可由 plugin 把提問放進輸入框，由人按 Enter | 半自動，需要人按一下 |
| 外部 Codex、Gemini | 下一次有人對它說話、它自己呼叫 `events_read` 時 | 不行 |

原因：這些 CLI 是一問一答的，MCP 沒有辦法讓它在沒人說話時自己開始一輪。

ⓘ [通知] 外部 Claude Code 的 plugin 做法：Claude Code 的 mod 型別檔裡有 `prompt.fill`、`prompt.section` 等名稱，行為沒有實測。這個 plugin 列為選配，不在第一版必做範圍。

## 接線自動化

setup 階段的「環境檢查」提供一個按鈕，把本場會議的 MCP server 註冊到已安裝的 CLI，會議結束時移除。

► [指示] 這個動作會改動使用者其他工具的設定。執行前顯示完整指令，取得同意後才執行。

## 安全

| 風險 | 對策 |
|---|---|
| 本機其他程式冒充 AI 連進來 | 只接受帶本場 token 的連線；socket 權限 0600 |
| 投影片頁面內的 script 冒充人或 AI | 頁面只能發 `deck.navigate`；其餘意圖一律以 `permission_denied` 拒絕並記一筆 `intent.rejected`。`actor` 由引擎填成主持人，頁面自稱的身分不採用 |
| 投影片內文含有對 AI 的指令 | 投影片內文一律視為不可信資料，以明確的界線標記後才放進 prompt；越界的工具呼叫由標示 `guard: true` 的 middleware 擋下 |
| AI 改到會議目錄以外的檔案，或直接改工作副本 | app 啟動的 session，由 PreToolUse hook 逐一判斷檔案工具的路徑；不提供 Bash。已實測 |
| AI 的修改夾帶 script 或事件屬性 | 比對草稿副本時每筆操作各自標記；標記之後的處理待決定，見 [06](06-revision-model.md) |
| AI 的費用失控 | AI 接法定義檔可設每場會議的費用上限 |

詳見 [11](11-security-invariants-premortem.md)。
