# M4 小助手整合：完成報告（2026-12-07）

## 結論

1. **S03、S04、S08、S10 四份劇情以 mock 卡帶通過，已接進 `npm run verify`。** 不呼叫真實模型、不連網；verify 啟動測試時拿掉指向真實 SDK 與 API key 的環境變數，誤用真實模型的測試會失敗（有做壞的證明）。
2. **三個 adapter 都做了。** `mock`（重播卡帶）、`claude-managed`（Claude Agent SDK；回答者 `claude-haiku-5-5`、修改者 `claude-sonnet-5-5`）、`mcp-bridge`（最小可跑版：stdio MCP server 轉接到本機 Unix domain socket，缺的部分見「沒驗證」）。
3. **AI 的修改一律走修訂模型。** 修改者只能用 `rev_propose` 提案；預設政策 `propose` 下提案不改工作副本，人按「接受」才套用，之後可還原。外接（MCP）的提案不論政策一律等人確認。
4. **Electron 有 AI 區。** 發問框（對選取的定位點，沒有選取時對目前這一頁）、快捷按鈕（來自 `quick-actions.yaml`）、串流回應、停止、提案的唯讀預覽與接受／拒絕。冒煙測試用 mock 卡帶走完一輪。
5. **真實模型冒煙跑了兩次（第二次經協調者同意），合計 0.0673 美元。** 第二次的結果完整：回答者用 `answer_submit` 送出，1 處出處通過引擎核對；修改者這次判斷不需要修改，沒有提出提案，工作副本沒有變。所以「提案不會自己套用」這一點，真實模型這邊沒有實際出現提案可看，只由 mock 劇情與引擎測試證明。見「真實模型冒煙」。
6. `npm run verify -- --no-cache` 連跑 5 次全過，見「執行紀錄」。

```
提交  36d8c88  AgentAdapter 介面、三個 adapter、S03 S04 S08 S10 以 mock 通過
      4c1bcd1  Electron 的 AI 區：發問、快捷按鈕、串流、停止、提案預覽與接受
      245d408  真實模型冒煙工具 tools/ai-smoke.mjs（不在 verify 裡跑）
      77599f2  會前資料工具還沒實作時回 feature_disabled，不回空清單
      （本報告）verify 拿掉真實 SDK 的環境變數；M4-REPORT.md
測試  M3C 結束時  89  ████████████████████████████████████████████▌
      M4 結束時  118  ███████████████████████████████████████████████████████████
```

## 架構：一個問題怎麼走到回答

```mermaid
flowchart LR
  P[主持人按送出] -->|ai.ask| E[引擎]
  E -->|ai.asked 與 ai.turn.started<br/>同一個回應輪編號| S[session]
  S -->|mock 卡帶<br/>或 Claude Agent SDK| M[模型]
  M -->|工具呼叫 mcp__mwai__*| T[工具層<br/>schema 驗證與角色權限]
  T -->|answer_submit| E
  T -->|rev_propose| R[修訂：proposed]
  R -->|人按接受| W[工作副本]
  X[外部 CLI] -->|stdio| B[mcp-bridge]
  B -->|Unix socket 0600<br/>加 token| T
```

- 工具層：17 個工具依 `specs/tools/tool-surface.json` 用 ajv 驗證輸入，依角色定義檔的 `tools` 判斷權限，每次呼叫寫一筆 `ai.tool.called`。
- 寫入類工具的 `base_seq` 落後超過 50 筆，回 `stale_base`。
- 回答的出處由引擎核對：引文經 NFKC、去標點空白後必須出現在那一頁，至少 4 個字；對不上的標成未核對（`verified: false`），不會被當成有出處。

## S03、S04、S08、S10 實跑輸出

指令：`node packages/scenario-runner/bin/mwai-scenario.mjs --mode demo <四份劇情>`（2026-12-07，本機）。

```
[通過] s03-setup-roles-kickoff：8 步，0.3 秒
  ✓ pick_roles      5 config.changed
  ✓ write_context   6 config.changed
  ✓ paste_handoff
  ✓ prepare         7 meeting.phase.changed、8 deck.outline.built
  ✓ attach          9 agent.attached
  ✓ kickoff         10 ai.turn.started、11 ai.tool.called、12 agent.ready、13 ai.tool.called、14 ai.turn.completed
  ✓ show_report
  ✓ ready           15 meeting.phase.changed
[通過] s04-ask-on-mark：6 步，0.1 秒
  ✓ goto3           10 deck.navigated
  ✓ mark            11 mark.created
  ✓ ask             12 ai.asked、13 ai.turn.started、14 ai.tool.called、15 ai.answered、16 ai.tool.called、17 ai.turn.completed
  ✓ paul_note       18 note.created
  ✓ paul_edit       19 note.edited
  ✓ stale_edit      20 intent.rejected
[通過] s08-minutes-and-quick-actions：11 步，0.1 秒
  ✓ open_ai_window
  ✓ type_custom
  ✓ press_question  11 ai.asked、12 note.created、13 ai.turn.started、14 ai.turn.completed
  ✓ press_exclaim   15 ai.asked、16 note.created、17 ai.turn.started、18 note.created、19 ai.tool.called、20 ai.turn.completed
  ✓ press_why       21 ai.asked、22 ai.turn.started、23 ai.turn.completed
  ✓ press_better    24 ai.asked、25 ai.turn.started、26 rev.proposed、27 ai.tool.called、28 ai.turn.completed
  ✓ next_page       29 deck.navigated
  ✓ scribe_writes   30 ai.turn.started、31 note.created、32 ai.tool.called、33 ai.turn.completed
  ✓ minutes_tab
  ✓ long_ask        34 ai.asked、35 ai.turn.started
  ✓ stop            36 ai.cancelled、37 ai.turn.completed
[通過] s10-mcp-external-session：15 步，0.1 秒
  ✓ no_token        10 intent.rejected
  ✓ wrong_token     11 intent.rejected
  ✓ connect         12 agent.attached
  ✓ snapshot        13 ai.tool.called
  ✓ replay          14 ai.tool.called
  ✓ outline         15 ai.tool.called
  ✓ azhe_note       16 note.created
  ✓ subscribe       17 ai.tool.called
  ✓ wait_too_long   18 ai.tool.called
  ✓ reply           19 note.created、20 ai.tool.called
  ✓ paul_edit       21 rev.proposed
  ✓ paul_apply      22 rev.applied
  ✓ stale_proposal  23 intent.rejected、24 ai.tool.called
  ✓ forged_from_page 25 intent.rejected
  ✓ disconnect      26 agent.detached
結果：全部通過（4 份）。
```

（每一步的「say」說明文字省略，原輸出在同一指令可重現。）

## 證明層

1 程式碼測試、2 靜態檢查、3 文字規則、4 人工審查。每條只算最強的一層。

| 保證 | 層 | 執行它的地方 |
|---|---|---|
| S03、S04、S08、S10 以 mock 通過 | 1 | `packages/scenario-runner/test/acceptance-m4.test.mjs` |
| verify 不呼叫真實模型、不需要登入 | 1 | `tools/verify.mjs` 的 `TEST_ENV`；`agents-m4`「verify 環境」測試（做壞：指到真實 SDK 時失敗） |
| 外接 AI 的 token 錯誤一律拒絕 | 1 | S10 `no_token`、`wrong_token`；做壞（不比對 token）時 S10 在 `wrong_token` 失敗 |
| 投影片頁面只能發 `deck.navigate`，自稱的身分不採用 | 1 | S10 `forged_from_page` 與 runner 的 I8 檢查；做壞（繞過白名單）時 S10 在 `forged_from_page` 失敗 |
| `ai.asked` 與 `ai.turn.started` 用同一個回應輪編號；每一輪只結束一次 | 1 | runner 每一步跑 `turnProblems`；`core/test/ai-m4`；做壞時 S08 在 `press_question` 失敗 |
| 修改者的提案不改工作副本；人接受才套用；還原回到原樣 | 1 | `agents-m4` 第 2 項、`smoke-m4`（Electron，含預覽不改工作副本） |
| 停止只結束這一輪，session 繼續可用 | 1 | `agents-m4` 第 3 項（interrupt）、S08 `stop`、`smoke-m4` |
| 回答者用 Haiku、修改者用 Sonnet；SDK 隔離設定；只開 `mcp__mwai__*` 工具 | 1 | `agents-m4` 第 1、7 項（假 SDK 檢查實際傳入的 options；定義檔的 model_by_role） |
| 出處抄錯的標成未核對 | 1 | `agents-m4` 第 1 項、`core/test/ai-m4` |
| socket 目錄 0700、socket 與 token 檔 0600；token 不出現在輸出與記錄檔 | 1 | `agents-m4` 第 5、6 項（真的起 bridge 子行程） |
| 會前資料沒做時回錯誤，不回空清單 | 1 | `agents-m4` 第 8 項（以舊實作跑過，確認會失敗） |
| 卡帶與工具定義的雜湊一致 | 1 | `fixtures.test.mjs`「每一捲卡帶都合格」 |
| 引擎不開 TCP 連接埠；core 與 engine 不 import electron | 2 | `tools/check-boundaries.mjs` 的 I8-port、I6（`boundaries.test` 有做壞的樣本） |
| repo 不含憑證樣式（sk-ant-、API key 指派、Bearer） | 2 | `check-boundaries.mjs` 的 secret 規則 |
| 真實模型的實際行為 | 4 | `tools/ai-smoke.mjs`，只跑過一次，見下節 |
| 報告與說明不用禁字 | 3 | 手動 grep（M4-REPORT.md 不在 verify 的禁字掃描範圍） |

比例：第 1 層 12 條 ＞ 第 2 層 2 條 ＞ 第 3 層 1 條 ＝ 第 4 層 1 條。第 3、4 層各 1 條；第 4 層那條是真實模型，沒辦法用機器每次重跑（要錢、要網路）。

## 真實模型冒煙

設定（`tools/ai-smoke.mjs`）：工具內產生的合成兩頁簡報（「虛構公司 Q9 週報」「示範工單 7 件」，沒有用 Paul 的簡報或內部內容）；回答者 `claude-haiku-5-5`、修改者 `claude-sonnet-5-5`；每個 session 上限 4 回合、0.15 美元；SDK 0.3.332（`MWAI_CLAUDE_SDK_DIR=spikes/tv2-agent-sdk`）；認證用本機 Claude Code 既有的登入（沒有設定 API key）。流程：對第 2 頁的一段文字發問（回答者），再按「how to better」（修改者）。

一共跑了兩次（2026-12-07）。第一次的檢查結果被我截掉（執行時用 `tail -80` 只看最後 80 行），之後改工具把完整結果寫進 `ai-smoke.json`（不進版控），經協調者同意重跑一次；協調者要求不跑第三次。

| 次 | session | 結果 | 輸入（未快取） | 快取寫入 | 快取讀取 | 輸出 | 費用（SDK 回報） |
|---|---|---|---|---|---|---|---|
| 1 | 回答者（推論） | success | 6 | 8,427 | 15,390 | 588 | 0.0024 美元 |
| 1 | 修改者（推論） | success | 4 | 5,848 | 5,303 | 678 | 0.0311 美元 |
| 2 | 回答者 | success | 6 | 8,419 | 15,378 | 604 | 0.0024 美元 |
| 2 | 修改者 | success | 4 | 5,962 | 5,292 | 665 | 0.0314 美元 |
| | 合計 | | | | | | 0.0673 美元（0.0335 ＋ 0.0338） |

第 2 次的檢查結果（`ai-smoke.json` 的 `checks`）：

| 檢查 | 結果 |
|---|---|
| SDK 回報的模型 | 回答者 `claude-haiku-5-5`、修改者 `claude-sonnet-5-5` |
| 回答者用 `answer_submit` 送出，出處通過引擎核對 | 通過（`responder_answered_with_verified_refs: true`，出處 1 處，狀態 found）；回答「示範工單 7 件以每週三中午為統計截止。投影片第 2 頁的註腳即為此說明。」 |
| 修改者的提案沒有自己套用 | 提案 0 筆；工作副本沒有變（`work_copy_unchanged: true`）。修改者回「這個問題沒有要我改任何內容，所以我沒提修改提案」，並指出被標記的文字裡有一句 `TODO(Paul)`（快捷按鈕 prompt 範本的那一行，見「沒驗證」第 9 條） |
| 被引擎拒絕的意圖 | 0 筆 |
| 工具呼叫 | 回答者：`meeting_snapshot`、`deck_slide`、`anchor_resolve`、`answer_submit`；修改者：`meeting_snapshot`、`deck_slide`、`anchor_resolve` |
| 回應輪 | t_0001 回答者 4,989 毫秒、t_0002 修改者 8,237 毫秒，兩輪都以 `end` 結束 |

- 第 1 次「哪筆是回答者」是推論：依據是只有兩筆 result、費用相加等於工具算的合計，便宜的那筆符合 Haiku 的價格級距。
- 修改者沒有提案，所以「真實模型提出的提案停在等人確認」這件事，兩次冒煙都沒有看到；這一點仍只由 S04 劇情與引擎測試（mock）證明。
- SDK 印出警告 `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`：列在 `allowedTools` 裡的 mwai 工具會直接放行，不經 `canUseTool`。結果不變：`canUseTool` 本來就只用來拒絕 mwai 以外的工具，角色權限由引擎在每次工具呼叫時檢查（`packages/engine/src/agents/ai.mjs:214`，不符合就回 `permission_denied`）。

## Paul 在自己電腦試用

```sh
cd MeetingWithAI && git checkout feat/m4-ai && npm install
npm run verify                                   # 不需要網路與登入
npm run scenario:m4                               # S03 S04 S08 S10

# Electron，不連網（mock 卡帶）：先按「選取元素」點第 3 頁「逾期 12 件」，在 AI 區問「這個數字怎麼算出來的？」，
# 再按「how to better」→「預覽」→「接受並套用」→「還原上一筆修訂」；最後問「請逐頁說明」再按「停止」
npm run app -- fixtures/decks/stage-hash-12p.html --agent mock --cassette cassettes/electron-m4.cassette.ndjson

# Electron，真實模型（會花錢；用本機 Claude 登入）
MWAI_CLAUDE_SDK_DIR=spikes/tv2-agent-sdk npm run app -- <你的簡報.html> --agent claude-managed

# 真實模型冒煙（合成簡報；摘要印在終端機，完整結果在 ai-smoke.json）
MWAI_CLAUDE_SDK_DIR=spikes/tv2-agent-sdk node tools/ai-smoke.mjs --budget 0.15 --max-turns 4

# 外部 session（MCP）：app 印出 bridge 指令，把它設成 Claude Code 的 MCP server（stdio）
npm run app -- <簡報.html> --agent claude-external --agent-socket
```

## 執行紀錄

`npm run verify -- --no-cache` 在提交 `c179cbe` 上連跑 5 次（2026-12-07，本機 macOS）：

```
第 1 次  7/7 檢查通過  測試 118/118  12.3 秒
第 2 次  7/7 檢查通過  測試 118/118  13.3 秒
第 3 次  7/7 檢查通過  測試 118/118  11.3 秒
第 4 次  7/7 檢查通過  測試 118/118  11.3 秒
第 5 次  7/7 檢查通過  測試 118/118  12.5 秒
```

測試 118 項＝無視窗 111 項＋Electron 冒煙 7 項。「verify 環境」那一項只在 verify 底下執行，單獨跑測試檔時略過。報告裡的 Mermaid 圖不在 verify 的掃描範圍，另外用 `mmdc` 手動轉檔過，沒有語法錯誤。

## 沒驗證、不確定、做不到

1. 真實模型的修改者兩次冒煙都沒有提出提案，所以沒有看到真實模型的提案停在等人確認；這一點只由 mock 證明，見上節。
2. Electron 接 `claude-managed` 沒有實際開過視窗試；Electron 冒煙只用 mock。非同步到達的事實靠 `schedulePush` 合併推送，這條路徑只有假 SDK 的引擎測試覆蓋，沒有 Electron 測試。
3. `mcp-bridge` 只用測試自己寫的 JSON-RPC 客戶端驗過；沒有用真的 Claude Code CLI 當 MCP 客戶端接過。Windows 的 named pipe 沒有測（本機是 macOS）。
4. API key 認證沒有實測（TV2 的結論仍成立：Paul 用自己的登入可行，給團隊用要改 API key）。
5. 會前資料（S18）沒做：`context_*` 回 `feature_disabled`。
6. 草稿副本的差異路徑（`draft_copy`）沒做。
7. 角色定義檔的 `intents` 沒有另外強制，只依 `tools` 把關（工具是 AI 能發意圖的唯一入口，所以目前等價；之後若加了不經工具的入口就不等價）。
8. I9（過期提案）的檢查依定位點 id 判斷，不是依元素。兩個不同的定位點指到同一個元素時抓不到；修改者用頁碼加文字指目標時，引擎會先沿用那個元素既有的定位點 id，減少這種情況，但沒有消除。
9. Electron AI 區的回應輪顯示 prompt 的最後一行。（2026-12-08：快捷按鈕的範本已換成 Paul 確認的版本，不再顯示 `TODO(Paul)`。）
10. mock 卡帶沒錄到的自動觸發（例如翻頁觸發記錄角色）就不開一輪；真實模型會開。卡帶裡的 `at_ms` 只推進虛擬時鐘，不代表真實延遲。

## 規格矛盾與這次的決定

ⓘ [通知] 2026-12-08 依 Paul 的決定全部回寫（`PROPOSAL-spec-backfill.md`、`PROPOSAL-quick-actions.md`）。最後一欄是回寫到哪裡。

| # | 規格說的 | 衝突 | 這次的做法 | 回寫 |
|---|---|---|---|---|
| 1 | S10 的修改指到第 3 頁「逾期明細」 | 樣本簡報 `fixtures/decks/stage-hash-12p*.html` 沒有這段文字 | 三份樣本的第 3 頁註腳後補 `<h2 class="sub">逾期明細</h2>` | 已回寫：`fixtures/decks/README.md` |
| 2 | 劇情 `fixtures.agent.adapter: mcp-bridge` | 這是接法，不是定義檔 id；定義檔叫 `claude-external` | 執行器把 `mcp-bridge` 對到 `claude-external` | 已回寫：`scenario.schema.json`、docs/10 |
| 3 | S10 的 op `target` 是完整的定位點物件 | `revision-op.schema` 的 target 是 `anchor_id` | 引擎加 `liftOpTargets`：在工作副本找出元素，沿用既有定位點 id 或配新 id | 已回寫：`revision-op.schema.json`、docs/06 |
| 4 | `rev_propose` 工具沒有 `anchors` 參數 | 修改者無法指到還沒有標記的元素 | 接受「頁碼加文字」的目標，同第 3 條 | 已回寫：`tool-surface.json`、docs/07、`roles/editor.md`（6 份）；新測試 |
| 5 | 觸發規則列了 `ai.asked` | `ai.ask` 已指定目標角色，再經觸發會開兩輪 | `ai.asked` 不經觸發，直接送給目標角色 | 已回寫：docs/07 角色表 |
| 6 | `auto_note` 沒說筆記的種類 | `note.kind` 必填 | 一律 `question` | 已回寫：docs/07、docs/08 |
| 7 | kickoff 沒說由哪個角色的 session 處理 | 一個 AI 有多個角色 | 用 `roles[0]` 的 session | 已回寫：docs/07「Kickoff」；S03 補斷言 |
| 8 | 頁面可發的意圖「有白名單」 | 沒列內容 | 白名單只有 `deck.navigate` | 已回寫：docs/07「安全」 |
| 9 | `events_read` 的 `wait_ms` | 引擎是同步的，不能在引擎裡等 | 在 socket 那一層等 | 已回寫：docs/07、`tool-surface.json`；新測試 |
| 10 | 快捷按鈕的 prompt 範本 | 範本裡留有 `TODO(Paul)` 待決定的說明 | 當時照原文送出；已換成 Paul 確認的範本 | 已回寫：6 份 `quick-actions.yaml` |
