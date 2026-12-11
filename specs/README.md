# specs — MeetingWithAI 的定義檔規格

這個目錄是規格，不是 app 程式碼。它定義三件事：

1. **資料長什麼樣**：事件、定位點、修訂操作、各個定義檔的 schema。
2. **預設值是什麼**：隨 app 發佈的全域定義檔，以及一場會議目錄的樣板。
3. **怎樣算做對**：20 份劇情腳本，每一份對應一個使用情境、它驗證的需求（R01 到 R29）與它要守住的 invariant；腳本驗證不了的事列在人工檢查表。

實作時，引擎、殼層與測試都以這裡為準；這裡的檔案彼此一致與否，由 `tools/validate.mjs` 檢查。

## 怎麼跑驗證

在 repo 根目錄執行：

```
npm install
npm run validate:specs
```

### 輸出格式

先印每一類的摘要（通過的受檢單位數／總數），再印參考資訊（invariant 與需求的涵蓋、待查證與待填寫的位置）。有失敗時，最後印「失敗明細」，一行一筆：

```
<檔案路徑>[:<行號>]  [<規則代號> <規則名稱>]  <原因>
```

- 檔案路徑相對於 repo 根目錄。規則針對的是一組檔案時（例如少了一份腳本），路徑是那個目錄。
- 行號在能定位到時才有：schema 不符會指到出問題的那個鍵，文字掃描類會指到命中的那一行。
- 三個欄位之間以兩個半形空白分隔，方便其他工具擷取。

例如：

```
specs/config-defaults/app.yaml:32  [config-schema 定義檔必須通過對應的 schema]  /ai_revision_policy must be equal to one of the allowed values {"allowedValues":["propose","auto_style_only","auto"]}
specs/scenarios/S04-ask-on-mark.scenario.yaml:22  [scenario-ref 劇情腳本引用的 intent、fact、工具、動作、步驟必須存在]  步驟 goto3：intent「deck.jump」不在事件目錄
```

### 結束碼

| 結束碼 | 意義 |
|---|---|
| 0 | 全部通過。 |
| 1 | 有任何一筆失敗。 |
| 2 | 驗證腳本本身無法執行：缺少相依套件（先執行 `npm install`），或腳本內部出錯。這種情況同樣印成上面的一行格式，不會被當成通過。 |

### 規則代號

| 代號 | 規則 |
|---|---|
| `load` | 檔案必須存在、可讀取且可解析。 |
| `schema-compile` | schema 必須是可編譯的 JSON Schema draft 2020-12。 |
| `event-catalog` | 事件目錄必須通過 schema 且內部一致。 |
| `event-data-schema` | 每個 fact 必須有對應的 data schema。 |
| `tool-surface`、`tool-set`、`tool-rule` | 工具定義通過 schema；剛好是指定的 17 個；符合讀寫規則。 |
| `schema-pointer` | 定義檔第一行必須指向對應的 schema。 |
| `config-schema` | 定義檔必須通過對應的 schema。 |
| `id-filename` | `id` 必須與檔名相同。 |
| `expected-files` | 應有的檔案必須存在，且不得有未對應 schema 的檔案。 |
| `override-merge` | 覆寫檔與全域預設值合併後必須通過同一份 schema。 |
| `event-sample`、`event-seq` | 事件記錄樣本每行通過封包與 data 的 schema；`seq` 從 1 起連續，時間與階段不倒退。 |
| `cross-ref` | 定義檔引用的項目必須存在且一致。 |
| `anchor-weights` | 定位點權重總和必須為 1，門檻順序正確。 |
| `safety-intent` | 標了 `guard` 的 middleware 不得涵蓋安全類 intent。 |
| `hotkey-unique` | 同一組按鍵不得綁到兩個動作。 |
| `detect-no-reveal` | `detect` 不得使用 reveal。 |
| `scenario-schema`、`scenario-ref`、`scenario-set` | 劇情腳本通過 schema；引用的 intent、fact、工具、動作、步驟、需求編號都存在；S01 到 S16 各一份。 |
| `invariant-coverage` | I1 到 I16 每一條至少被一份腳本引用。 |
| `requirement-catalog`、`manual-checklist`、`requirement-coverage` | 需求目錄剛好是 R01 到 R29；人工檢查表的 frontmatter 與內文一致；每一條需求至少被腳本引用或列在人工檢查表。 |
| `portable-path` | 不得出現絕對路徑。 |
| `banned-word` | 不得出現禁字。 |
| `md-marker` | Markdown 不得使用方括號英文標記。 |
| `dependencies`、`internal-error` | 相依套件必須已安裝；驗證腳本本身不得出錯。 |

## 目錄

| 路徑 | 內容 |
|---|---|
| `schemas/` | JSON Schema（draft 2020-12）。 |
| `schemas/common.schema.json` | 共用定義：會議階段、各種 id 的格式、可攜路徑、內容與 blob 參照。 |
| `schemas/event-catalog.json` | 事件目錄：intent、fact、signal 的完整名稱清單與對應關係。其他檔案引用的事件名稱都以它為準。 |
| `schemas/requirement-catalog.json` | 需求目錄：R01 到 R29 的編號與名稱。劇情腳本、人工檢查表與設計文件用同一套編號。 |
| `schemas/event-envelope.schema.json` | `events.ndjson` 每一行（fact）的封包。 |
| `schemas/events/<type>.schema.json` | 每一種 fact 的 `data` 形狀，共 50 份，與事件目錄的 fact 一一對應。 |
| `schemas/anchor.schema.json` | 定位點，以及解析結果（`$defs/resolution`）。 |
| `schemas/revision-op.schema.json` | 修訂操作，九種，每筆帶 `before` 與 `after`。 |
| `schemas/scenario.schema.json` | 劇情腳本。 |
| `schemas/cassette.schema.json` | mock adapter 重播用的卡帶（NDJSON 的一行）。 |
| `schemas/tool-surface.schema.json` | AI 工具定義。 |
| `schemas/note-frontmatter.schema.json`、`schemas/handoff-meta.schema.json` | 會議目錄內筆記檔的 frontmatter、handoff 的 `meta.json`。 |
| `schemas/manual-checklist-frontmatter.schema.json` | 人工檢查表的 frontmatter。 |
| `schemas/config/` | 11 份定義檔的 schema：`app`、`hotkeys`、`quick-actions`、`anchors`、`deck-profile`、`role-frontmatter`、`agent`、`extensions`、`env`、`meeting`、`meeting-md-frontmatter`。 |
| `config-defaults/` | 全域定義檔的預設值：7 份全域檔、7 份投影片辨識規則、3 份 AI 角色、5 份 AI 接法。 |
| `meeting-template/` | 一場會議目錄的樣板，含一個示範覆寫、handoff、一則示範筆記、12 行的事件記錄樣本。 |
| `tools/tool-surface.json` | 17 個工具的定義（11 個讀取、6 個寫入）。 |
| `tools/validate.mjs` | 驗證腳本。 |
| `scenarios/` | S01 到 S16 的劇情腳本。 |
| `scenarios/manual-checklist.md` | 人工檢查表：劇情腳本涵蓋不到、必須由人檢查的五個項目（M01 到 M05）。 |

## 驗證腳本檢查什麼

| 類別 | 檢查內容 |
|---|---|
| schema 本身 | 每份 schema 都宣告 draft 2020-12 並可編譯，`$ref` 都解析得到。 |
| 事件目錄 | intent 與 fact 互相對應；每個 fact 都有 `data` 形狀；安全類 intent 存在。 |
| 工具定義 | 剛好 17 個、名稱與讀寫分類正確；寫入類必帶 `base_seq`；`events_read.wait_ms` 上限 25000；每個輸入 schema 本身合法。 |
| 定義檔預設值 | `config-defaults/**` 每個檔對應到正確的 schema 並通過；Markdown 檔取 frontmatter 驗證；`id` 與檔名一致。 |
| 會議目錄樣板 | `meeting-template/**` 每個檔對應到正確的 schema 並通過；`overrides/` 下的檔案與同名的全域預設值合併後再驗證。 |
| 事件記錄樣本 | 每行通過封包 schema 與該型別的 `data` schema；`seq` 從 1 起連續；階段推移與 `meeting.phase.changed` 一致。 |
| 交叉引用 | 快捷按鈕的角色、角色的工具與事件、擴充訂閱的事件、hotkey 的 intent、會議設定引用的 AI 與角色，都指向存在的項目；定位點權重總和為 1；標了 `guard` 的 middleware 不涵蓋安全類 intent。 |
| 劇情腳本 | 20 份都通過 schema；用到的 intent、fact、工具、動作 id 都存在；`where` 的路徑確實在該 fact 的形狀內；I1 到 I16 每一條至少被引用一次。 |
| 需求涵蓋 | 腳本與人工檢查表只引用需求目錄內的編號；R01 到 R29 每一條至少被一份腳本引用，或列在人工檢查表。輸出會分開列出哪些只由腳本涵蓋、哪些只由人工檢查涵蓋、哪些兩者都有。 |
| 可攜 | `specs/` 內所有文字檔不得出現三種絕對路徑寫法：使用者家目錄的絕對路徑、Windows 磁碟機代號路徑、以波浪號開頭的路徑。 |
| 禁字 | `specs/` 內所有文字檔（含註解）不得出現禁字清單裡的七個詞。清單在 `validate.mjs` 內以 Unicode 碼位儲存，所以這份 README 不重複列出。 |
| Markdown 標記 | `.md` 檔不得使用方括號英文標記。 |

## 共同約定

### 路徑

`specs/` 內不寫絕對路徑。路徑只有兩種寫法：相對路徑，或以變數開頭。

| 變數 | 意義 |
|---|---|
| `{home}` | 使用者家目錄。 |
| `{configDir}` | 設定目錄。依序取自 `--config-dir`、環境變數 `MWAI_HOME`、`env.<os>.yaml` 的 `paths.config_dir_default`。 |
| `{meetingDir}` | 目前這場會議的目錄。 |

劇情腳本另有兩個只在腳本內使用的變數：`{sandbox}`（每次執行的暫存根目錄）與 `{source}`（複製到沙箱的樣本投影片，也就是那場會議的來源檔）。在腳本內，`{meetingDir}` 指向最近一次 `meeting.create` 建立的會議目錄。

### schema 指標

每個 YAML 定義檔的第一行是：

```
# yaml-language-server: $schema=<到 schema 的相對路徑>
```

這個寫法讓支援 YAML Language Server 的編輯器直接提示錯誤。Markdown 定義檔（角色、`MEETING.md`、筆記）把同一行放在 frontmatter 的第一行。除了覆寫檔之外，每個定義檔另有 `schema:` 欄位標示格式名稱與版本，例如 `mwai.config.app/1`。

### 識別字

| 對象 | 格式 | 例子 |
|---|---|---|
| 會議 | `YYYYMMDD-HHmm-slug`，等於會議目錄名稱 | `20260105-1000-weekly-review` |
| fact、intent | ULID | `01KE5XHKA0HWBENGF2S4KPXRQA` |
| 定位點、筆記、修訂、checkpoint、回應輪 | 字首加四位以上流水號 | `a_0001`、`n_0001`、`r_0001`、`c_0001`、`t_0001` |
| 定義檔的 `id` | 小寫英數與連字號，且等於檔名 | `stage-hash`、`claude-managed` |

### 覆寫

會議目錄的 `overrides/<同名路徑>` 覆寫全域定義檔，只需要寫要改的鍵。合併規則：物件逐鍵合併，純量與陣列整個取代；合併後的結果必須通過同一份 schema。

### 事件

- 只有 fact 寫入 `events.ndjson`；intent 與 signal 不落地。
- 封包的 `phase` 是這筆 fact 寫入後的階段。
- 封包的 `mono` 從記錄檔建立（`log.opened`）起算。
- 封包的 `cause.intent` 是觸發它的 intent 的 id；引擎自行產生的 fact 填 `null`。
- 封包的 `actor.via` 有七個值：`ui`、`hotkey`、`managed`、`mcp`、`file`、`script`、`internal`。`internal` 代表引擎自行產生、沒有外部發起者的 fact（例如 `log.opened`、`engine.started`、`deck.outline.built`、`anchor.*`、`rev.rebased`）。`actor.kind` 是 `engine` 時 `via` 一定是 `internal`，其他 `kind` 不得使用 `internal`；封包 schema 會檢查這一點。
- 定位點的完整內容放在 `mark.created`、`mark.reattached`、`anchor.rebound` 的 `data.anchor`；其他地方只引用定位點 id。
- 每一筆修訂都先有 `rev.proposed`（帶操作內容），再有 `rev.applied`。人在畫面上直接修改時，兩個 intent 接連發出。
- 會議記錄的條目是 `kind` 為 `minutes` 的筆記（`note.created`），投影到 `minutes.md`。

### 劇情腳本

- 未標 `via: ui` 的步驟直接發 intent，headless shell 可以執行；標了的步驟由 UI driver 以語意目標操作畫面。兩者的步數比例由 `validate.mjs` 每次執行時印出。
- 步驟以 `as` 指定是誰提出的。腳本代替操作者發出的 intent，`actor.kind` 是 `human`、`actor.via` 是 `script`；`as` 不是操作者時，fact 帶 `actor.on_behalf_of`。
- `fixtures.agent` 有填時，執行器在會議裡註冊一個 id 為 `ai` 的 AI。
- `fixtures.net` 是假的 NetFetch：只有列出的網址會得到回應，其餘對外連線一律失敗，每一次嘗試都記錄在投影路徑 `net.requests`。腳本動作裡出現的網址都必須列在這裡（`validate.mjs` 會檢查）。S01 的第二段用它驗證以網址為來源時只連線一次。
- intent 的 `data` 內寫 `{ $anchor: { slide, text } }`，由執行器展開成完整的定位點。
- `$last.<欄位>` 與 `$steps.<步驟 id>.<欄位>` 引用先前相符的 fact。
- `state` 條件查詢引擎的投影。腳本目前用到的路徑：`meeting.phase`、`deck.rev`、`deck.profile`、`deck.current.index`、`notes.count`、`notes.by_status.<狀態>`、`revisions.count`、`pending.count`、`agents.<id>.status`、`features.disabled`、`config.quick_actions`、`config.errors`、`engine.running`、`engine.kill_armed`、`verify.ok`、`net.requests`。
- `covers.requirements` 只能用 `schemas/requirement-catalog.json` 的 R01 到 R29，不自創編號。
- `fixtures/` 與 `cassettes/` 下的檔案本階段尚未建立，腳本只引用相對路徑。

## 樣本內的示意值

ⓘ [通知] `meeting-template/events.sample.ndjson` 的 `sum` 是以「前一行的 `sum` 接上本行去掉 `sum` 之後的 JSON 字串，取 SHA-256 的前 16 個十六進位字元」算出的示意值。雜湊鏈的正式演算法（含欄位排序規則）尚未定案，驗證腳本只檢查格式。

ⓘ [通知] 樣本引用的 blob（截圖、大綱）與來源快照沒有隨樣板附上；樣板只示範人可以編輯的檔案與事件記錄的格式。

ⓘ [通知] `config-defaults/extensions.yaml` 列出的內建擴充 id 是規格階段的暫定命名。

## 留給 Paul 親手寫的兩處

► [指示] `config-defaults/quick-actions.yaml`：四個按鈕的 `prompt_template`。欄位與可用變數都已建好，值目前是 `TODO(Paul): …` 佔位。同一檔的 `target_role`、`needs_anchor`、`auto_note` 是暫定值，請一併確認。

► [指示] `config-defaults/app.yaml` 的 `ai_revision_policy`：目前填 `propose`，是暫定值。

ⓘ [通知] `config-defaults/anchors.yaml` 的 `when_tree_unmatched` 原本也留給 Paul 決定，已於 2026-11-29 定為 `handoff`。

## 尚未查證的項目

檔案內以 `TODO-VERIFY` 標示，後面說明要查證什麼。`validate.mjs` 每次執行都會列出它們出現在哪些檔案。

| 位置 | 要查證的事 |
|---|---|
| `config-defaults/agents/*.yaml` 的 `install.steps`、`install.manual` | 各家 AI CLI 的官方安裝指令、能否無人值守執行、登入流程。 |
| `config-defaults/agents/*-external.yaml` 的 `wiring`、`verify` | `mcp add` 的完整參數寫法、移除的子指令、能否列出已註冊的 server。 |
| `config-defaults/agents/claude-managed.yaml` | Claude Agent SDK 是否自帶 Claude Code 執行檔；串流、取消、續接、自訂工具四個能力。 |
| `config-defaults/agents/claude-external.yaml` 的 `provides.delivery` | 把文字放進外接 session 輸入框的介面是否可用。 |
| `config-defaults/deck-profiles/*.yaml` | `detect` 尚未對實際投影片回測；hash 的起始編號；各格式執行期才變的 class 與 style；Marp 的翻頁與 id 慣例。 |
| `config-defaults/anchors.yaml` | 門檻已依技術驗證 4 量測修訂；量測用的是模擬的重新產生，真實的前後版本只有 49 對。 |
| `config-defaults/app.yaml` 的 `checkpoint` | 間隔是起始值，尚未量測還原耗時。 |
| `config-defaults/app.yaml` 的 `deck_text` | 字元換算成 token 的比例（只有合成的中文投影片的數字）；同一個 session 連續問、輸入逐漸變長時的費用。 |
| `config-defaults/agents/claude-managed.yaml` 的 `model`、`model_by_role` | 兩個模型做會議記錄的結果。 |
| `config-defaults/env.darwin.yaml` | 向登入 shell 查詢 PATH 的做法。 |
| `config-defaults/env.win32.yaml` | 應用程式資料目錄被重新導向時的預設設定目錄。 |

## 待確認的設計問題

以下兩項已列為待決定事項，規格暫不更動。

? [詢問] 事件目錄沒有匯出相關的事件。S11 的匯出以執行器動詞 `engine: export` 表示、不產生 fact；匯出是否需要留下記錄？

? [詢問] S09 最後一步假設「還原到 reload 之前的 checkpoint」會連同來源版次一起退回。這是「整次 reload 可以一鍵還原」的一種解讀，需要在修訂模型的文件裡確認。
