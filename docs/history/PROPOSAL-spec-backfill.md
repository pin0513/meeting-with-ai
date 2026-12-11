# 提案：把 M4 的工程接法回寫進規格（A 類 8 條）

ⓘ [通知] 這份是草稿，docs/ 與 specs/ 都還沒改。Paul 逐條選「照寫」「改寫」或「不寫」。
ⓘ [通知] 來源是 `M4-REPORT.md`「規格矛盾與這次的決定」表的第 1 到 7 條與第 9 條。第 8 條（頁面白名單）與第 10 條（快捷按鈕範本）是 B 類，見 `PROPOSAL-quick-actions.md`。
ⓘ [通知] 現況：`npm run verify` 全部通過，118 項（2026-12-08 重跑）。

## 結論

8 條裡有 5 條有測試直接證明，可以照寫。2 條（第 7、9 條）只有程式碼，測試沒有斷言到那個行為，建議回寫時一併補測試。第 4 條要優先處理：今天的真實模型冒煙顯示，修改者不知道可以用「頁碼加文字」指目標，兩次 `rev_propose` 都被 `schema_invalid` 擋下，一筆提案都沒送出。

| # | 一句話 | 證明強度 | 建議 |
|---|---|---|---|
| 1 | 樣本簡報第 3 頁補「逾期明細」小標題 | 強：S10 兩個步驟 | 照寫 |
| 2 | 劇情的 `adapter: mcp-bridge` 是接法，對到定義檔 `claude-external` | 強：S10 整份 | 照寫 |
| 3 | 修訂操作的 `target.anchor` 可以是定位點物件，引擎轉成 id | 強：S10、I9 | 照寫 |
| 4 | `rev_propose` 接受「頁碼加文字」的目標 | mock 強；真實模型失敗 | 照寫，而且要寫進工具說明 |
| 5 | `ai.asked` 不經觸發規則，直接送給目標角色 | 強：做壞的引擎測試 | 照寫 |
| 6 | 自動留痕的筆記一律 `kind: question` | 強：S08 | 照寫 |
| 7 | kickoff 用 `roles[0]` 的 session | 弱：只有程式碼 | 照寫，並補 S03 斷言 |
| 9 | `events_read` 的 `wait_ms` 在連線那一層等 | 弱：等待本身沒有測試 | 照寫，並補 socket 測試 |

## 逐條草稿

### 第 1 條：樣本簡報的「逾期明細」

- 要改的檔：`fixtures/decks/README.md` 第 7 行（`stage-hash-12p.html` 那一列）。
- 草稿文字（取代該列的「用到的劇情」與「說明」兩欄）：

  > S10、S12、S15｜`#deck .stage > section.slide`，12 頁。第 3 頁有「逾期 12 件」的表格格子；表格註腳後有 `<h2 class="sub">逾期明細</h2>`，是 S10 修改的目標。`stage-hash-12p.r2.html`、`stage-hash-12p.wrong-cell.html` 同樣有這個小標題。

- 證據：
  - `fixtures/decks/stage-hash-12p.html:34`、`stage-hash-12p.r2.html:34`、`stage-hash-12p.wrong-cell.html:33`
  - `specs/scenarios/S10-mcp-external-session.scenario.yaml:107`（步驟 `paul_edit`）、`:126`（步驟 `stale_proposal`）
  - `packages/scenario-runner/test/acceptance-m4.test.mjs:21`（S10 以 mock 卡帶通過）

### 第 2 條：`fixtures.agent.adapter` 是接法

- 要改的檔：`specs/schemas/scenario.schema.json` 第 62 行 `fixtures.agent` 的 `description`；`docs/10-scenario-spec.md` 第 19 行範例附近補一句。
- 草稿文字：

  > `adapter` 是接法（`mock`、`mcp-bridge`），不是定義檔的 id。執行器在設定目錄的 `agents/` 裡取第一個 `adapter` 等於這個值的定義檔：`mock` 對到 `mock`，`mcp-bridge` 對到 `claude-external`。

- 證據：
  - `packages/scenario-runner/src/runner.mjs:123`（`definitionFor`）、`:139-142`（呼叫處）
  - `specs/scenarios/S10-mcp-external-session.scenario.yaml:15`（`agent: { adapter: mcp-bridge }`）
  - `packages/scenario-runner/test/acceptance-m4.test.mjs:21`（S10 通過）

### 第 3 條：修訂操作的目標可以是定位點物件

- 要改的檔：`specs/schemas/revision-op.schema.json` 第 20-26 行 `$defs.target` 的 `description`；`docs/06-revision-model.md` 的操作說明補同一段。
- 草稿文字：

  > `rev.propose` 的意圖與 `rev_propose` 工具收到的 `target.anchor` 有三種寫法：定位點 id、完整的定位點物件、`{ slide, text, nth }`。後兩種由引擎在工作副本找出元素：那個元素已經有定位點（標記或同一版先前的修訂）就沿用它的 id，否則配一個新 id 放進這筆修訂的 `data.anchors`。寫進記錄的 `rev.proposed` 一律是定位點 id。沿用同一個 id，過期判斷（I9）才看得出兩筆修改動到同一個元素。

- 證據：
  - `packages/engine/src/agents/ai.mjs:305-340`（`liftOpTargets`）、`packages/engine/src/engine.mjs:780`（`rev.propose` 先轉換再驗證）
  - S10 步驟 `paul_edit`（`:100-110`，人用定位點物件提案）與 `stale_proposal`（`:117-131`，同一個元素的過期提案被 I9 擋下）

### 第 4 條：`rev_propose` 接受「頁碼加文字」

- 要改的檔：`specs/tools/tool-surface.json` 第 219 行 `rev_propose` 的 `description`；`docs/07-agent-adapters.md` 工具表 `rev_propose` 那一列；`specs/config-defaults/roles/editor.md`「職責」第 2 點。
- 草稿文字（工具說明，給模型看的）：

  > 每個操作的 `target` 寫 `{ "anchor": <定位點> }`。定位點可以是 id（例 `a_0001`），也可以是 `{ "slide": 頁碼, "text": 元素裡的一段原文 }`：要改的元素還沒有被標記時用後者，引擎會找出元素並配好定位點。

- 草稿文字（editor.md 職責第 2 點後加）：

  > 要改的元素還沒有定位點時，`target` 寫 `{ "anchor": { "slide": 頁碼, "text": 元素的原文 } }`，不要自己編定位點 id。

- 證據：
  - mock：`cassettes/s08.cassette.ndjson:12` 用的就是 `{"slide":1,"text":"本週摘要"}`；S08 步驟 `press_better`（`:72-77`）斷言 `rev.proposed` 成立。
  - 真實模型（今天，`ai-smoke-quick-actions-propose.json`）：與會者明確要求改第 2 頁標題，修改者（claude-sonnet-5-5）兩次 `rev_propose` 都是 `schema_invalid`，一次把 `slide` 放在操作最外層，一次寫成 `{ slide, selector }`；又猜了 `a_0000`、`a_0002` 兩個不存在的定位點。最後回答「需要先為標題建立定位點」。原因是工具說明只寫「操作的形狀見 schemas/revision-op.schema.json」，而那份 schema 的 target 只寫了定位點 id。
- ► [指示] 這一條不只是補文件。不改工具說明，真實模型的「how to better」在元素沒被標記時提不出提案。

### 第 5 條：`ai.asked` 不經觸發規則

- 要改的檔：`docs/07-agent-adapters.md` 第 352-356 行內建角色表的「觸發」欄下方加一句；`docs/08-config-reference.md` 角色定義檔 `triggers` 的說明。
- 草稿文字：

  > `ai.ask` 直接把一輪送給 `target_role` 指定的角色，不經觸發規則。角色定義檔的 `triggers` 列了 `ai.asked`，只表示這個角色接受提問；引擎不會因為這一條再開第二輪。AI 自己寫的事實不觸發它自己。

- 證據：
  - `packages/engine/src/agents/ai.mjs:152`、`:160`（觸發時略過 `ai.asked`）
  - `packages/core/src/ai.mjs:86-98`（回應輪一致性：由 `ai.asked` 開的一輪，編號必須等於那筆 `ai.asked` 的編號；多開一輪會被抓到）
  - `packages/scenario-runner/test/acceptance-m4.test.mjs:57`（做壞的引擎：不沿用編號，S08 在第一次發問就失敗）
  - 真實模型（今天，`ai-smoke-quick-actions.json`）：四個按鈕各只開一輪，`turns_started_after_press` 都只有一筆（例「!」是 `scribe←ai.asked`）。

### 第 6 條：自動留痕的筆記種類

- 要改的檔：`docs/08-config-reference.md` 第 81 行 `auto_note` 那一列；`docs/07-agent-adapters.md` 第 373 行「快捷按鈕」第 4 步。（`specs/schemas/config/quick-actions.schema.json:31` 已經寫了 `kind: question`，不用改。）
- 草稿文字：

  > `auto_note`：是否同時建立一則筆記。筆記的 `kind` 一律是 `question`，內文是按鈕標籤、自訂訊息、選取的文字，以「：」相接（空的略過）；有選取時掛在那個定位點，沒有時掛在目前這一頁。`question` 不在會議記錄角色的觸發條件內（它只看 `kind: note`），所以按鈕不會因為留痕而多開一輪會議記錄。

- 證據：
  - `packages/engine/src/agents/ai.mjs:603-608`
  - S08 步驟 `press_question`（`:40-54`）斷言 `note.created` 的 `data.kind` 是 `question`
  - `specs/config-defaults/roles/scribe.md` 的 `triggers`：`note.created` 限 `data.kind: note`
  - 真實模型（今天）：按「?」留下的筆記內文是「?：這個比例怎麼算的？：示範結案率 58%」，`kind: question`。

### 第 7 條：kickoff 用哪個角色的 session

- 要改的檔：`docs/07-agent-adapters.md` 第 317-330 行「Kickoff」一節，表格後加一段。
- 草稿文字：

  > app 啟動的 AI 每個角色各有一個 session。kickoff 只開一輪，用 `meeting.yaml` 裡這個 AI 的 `roles` 第一個角色的 session；這一輪拿到的說明包含全部角色，回報的 `role` 欄要寫出全部角色。外接的 session 不能由 app 主動叫它回報，`agent.kickoff` 回 `feature_disabled`，由那個 session 自己呼叫 `agent_ready`。

- 證據：
  - `packages/engine/src/agents/ai.mjs:565-574`（`roles[0]`、外接回 `feature_disabled`）
  - S03 步驟 `kickoff`（`:68-81`）只證明 kickoff 完成、六項齊全，沒有斷言用的是哪個角色。
- ► [指示] 建議在 S03 `kickoff` 步驟加一條 `fact: { type: ai.turn.started, where: { "data.role": responder, "data.trigger.type": agent.kickoff } }`，把這條從「只有程式碼」升成劇情證明。

### 第 9 條：`wait_ms` 在哪一層等

- 要改的檔：`docs/07-agent-adapters.md` 第 142 行工具表 `events_read` 那一列；`specs/tools/tool-surface.json` 第 25 行 `events_read` 的 `description`。
- 草稿文字：

  > `wait_ms` 只對經 `mcp-bridge` 接入的外接 session 有效：等待由本機連線那一層做，有符合的新事實或時間到才交給引擎執行。引擎本身是同步的，app 代管的 session 傳 `wait_ms` 時立即回傳。上限 25000 毫秒。

- 證據：
  - `packages/engine/src/node/agent-socket.mjs:10`、`:60-61`（`waitForFacts`）；`packages/engine/src/agents/ai.mjs:396`（註解）
  - S10 步驟 `subscribe`（`:70-74`）與 `wait_too_long`（`:76-80`）只證明參數合法與上限；劇情執行器走 `mcpTool`（`ai.mjs:250-253`）直接呼叫引擎，不經過 socket，所以「真的等到新事實」沒有任何測試。
- ► [指示] 建議在 `packages/engine/test/agents-m4.test.mjs` 的 mcp-bridge 測試加一個案例：先呼叫帶 `wait_ms` 的 `events_read`，之後再寫一則筆記，斷言呼叫在筆記寫入後才回傳。

## 順手發現、不在 8 條內的不一致

- `docs/07-agent-adapters.md:354` 寫會議記錄角色「離開一頁時；每 30 秒最多一輪」，`roles/scribe.md` 的 `triggers` 是翻頁去抖動 5000 毫秒、筆記 2000 毫秒，沒有 30 秒上限。兩邊要選一個。

## 證明層級

| 條 | 最強證明層 | 位置 |
|---|---|---|
| 1、2、3、5、6 | 1 程式碼（劇情或測試會失敗） | 見各條證據 |
| 4 | 1（mock）；真實模型目前失敗 | `cassettes/s08.cassette.ndjson:12`；`ai-smoke-quick-actions-propose.json` |
| 7、9 | 3 文字（只有程式碼與註解，沒有斷言） | 補測試後升到 1 |
