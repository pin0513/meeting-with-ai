# MeetingWithAI 現況調查（2026-12-07）

ⓘ [通知] 本檔是唯讀調查的產出，沒有提交。調查期間沒有修改 repo 內任何既有檔案。

## 0. 結論

1. **這個 repo 還沒有產品程式碼。** 它只有設計文件、規格（JSON Schema、預設定義檔、20 份劇情腳本）、UI 擬稿畫布、5 項技術驗證的量測程式。`package.json` 的 description 寫明「本階段不含 app 程式碼」，`README.md` 也寫「目前是設計階段」。git 沒有任何 commit，也沒有遠端與 CI。
2. **「報告」在這個專案指的是會議中播放的 HTML 投影片或長文件。** 證據：`specs/scenarios/S13-long-doc-and-shadow-dom.scenario.yaml` 寫「這次報告不是投影片，而是一份沒有分頁的長文件」；文件多處把舊工具稱為「既有的報告修改器」。所以「報告進行、修改」對到「播放與標記」「追蹤修訂」兩塊設計。
3. **「對V」最可能是「對版」（新舊版本比對），屬推論。** 次可能是「驗證」。「對焦」在 repo 內找不到對應功能。理由見第 2.3 節。
4. **現有自動檢查全部通過，但它們只驗證「文件與規格」，不驗證任何功能行為。** 我實際執行了 `npm run verify`（5 項全過）、`npm run verify -- --no-cache`（5 項全過）、`npm run canvas:check`（27 張畫板逐像素相同）。另外在暫存複本刻意做壞 5 次，5 次都被擋下（結束碼 1）。
5. **20 份劇情腳本從來沒有被執行過。** 執行器、app、樣本投影片、AI 卡帶都還不存在（`docs/10-scenario-spec.md:50`、`docs/12-open-questions-roadmap.md` 的「目前的驗證程度」）。
6. **建議：照 repo 自己的里程碑，先做 M1 骨架（引擎、事件記錄、無視窗外殼、劇情執行器），讓 S12、S15、S16 成為第一批會跑的自動測試。** 同時補 4 組規格缺口的測試向量。對照方案見第 5 節。

```
現況一覽
 產品程式碼 ................ 0 行（沒有 packages/、src/）
 規格與設計 ................ docs 13 份 + ADR 5 份；schema 73 份；劇情腳本 20 份（209 步）
 自動檢查（文件層） ........ verify 5 項 ██████████ 全過
 自動檢查（行為層） ........ 0 項       （劇情腳本只驗格式，未執行）
 技術驗證程式 .............. 5 項，量測用，不是通過/失敗型測試；語料在 repo 外
 提交前檢查 ................ 已接上（core.hooksPath=.githooks）
 CI ........................ 沒有
```

---

## 1. 專案用途與主要功能

### 1.1 用途

會議中播放 HTML 投影片，人與 AI 一起標記、提問、筆記、即時修改；所有更動可追蹤、可還原；AI session 讀得到 app 的事件週期（`README.md:3`）。目標平台先 macOS，後 Windows（R20）。

### 1.2 設計上的架構（尚未實作）

出處：`docs/02-architecture.md`。

```
            +--------------------- 外殼 Shell（Electron；之後 Tauri；另有無視窗外殼）
            |   視窗 / 全域 hotkey / 檔案對話框 / 投影片檢視
            |        |  注入
            |        v
            |   page-agent（投影片頁面內：選取、算定位點、套修改、高亮）
            |
 介面 UI    |  JSON-RPC（unix socket 0600 + 每場 token）
 (React) ---+-------------------------+
 小助手                               v
 筆記抽屜              +------------- 引擎 Engine（獨立 Node 行程）-------------+
 時間軸                | core：事件核心 / 投影 / 修訂 / 定位點 / 設定 / 劇情執行器 |
 AI 視窗               | ports：11 個（Fs、Clock、Id、Process、AgentAdapter ...） |
                       | adapters：claude-managed / mcp-bridge / mock            |
                       +---------------------------+-----------------------------+
                                                   | 只增不改
                                                   v
                                          events.ndjson（唯一事實來源）
                                                   ^
 外部 AI session（Claude Code / Codex / Gemini） ---+  MCP（需本場 token）或直接讀檔
```

### 1.3 功能清單與「入口檔案」

ⓘ [通知] 沒有程式碼，所以「入口檔案」是該功能的**設計與規格入口**，不是可執行的程式進入點。

| # | 功能 | 需求 | 設計入口 | 規格入口 | 劇情腳本 | 畫板 |
|---|---|---|---|---|---|---|
| F1 | 開檔、建大綱、全螢幕播放 | R05 | `docs/02-architecture.md` | `specs/config-defaults/deck-profiles/*.yaml` | S01 | A1、A3 |
| F2 | 小助手標記元素、提問筆記 | R03、R06、R07 | `docs/05-anchor-format.md`、`docs/09-ui-interaction.md` | `specs/schemas/anchor.schema.json`、`note-frontmatter.schema.json` | S02、S13 | A4 |
| F3 | 筆記編修、還原、版本 | R10、R13 | `docs/04-data-model.md` | `specs/meeting-template/notes/n_0001.md` | S06 | A5、A8 |
| F4 | 即時改樣式（所見即所得） | R11 | `docs/06-revision-model.md` | `specs/schemas/revision-op.schema.json` | S05 | A6 |
| F5 | 追蹤修訂與還原到任一時間點 | R14 | `docs/06-revision-model.md`、`docs/adr/0003-ops-plus-checkpoints.md` | `revision-op.schema.json` | S05、S07 | A8 |
| F6 | Hot reload（來源更新後手動載入新版） | R24 | `docs/06-revision-model.md:208` | `specs/config-defaults/anchors.yaml` | S09、S13 | A9 |
| F7 | AI session 啟動、提問、修改提案 | R04、R09、R15 | `docs/07-agent-adapters.md` | `specs/config-defaults/agents/*.yaml`、`specs/tools/tool-surface.json`（17 個工具） | S04、S07、S10 | A7 |
| F8 | 常駐 AI 視窗：會議記錄、快捷按鈕 | R16、R17 | `docs/07-agent-adapters.md` | `quick-actions.yaml`、`roles/scribe.md` | S08 | A7 |
| F9 | 活的投影片：回答附頁碼連結、出處核對 | R26 | `docs/07-agent-adapters.md` | `common.schema.json` 的 `answer_status` | S17 | A12、A13 |
| F10 | 會前資料（context） | R27 | `docs/04-data-model.md` | `app.yaml`、`MEETING.md` | S18 | A14、A15 |
| F11 | 會前重點摘要 | R28 | `docs/09-ui-interaction.md` | `app.yaml` | S19 | A16 |
| F12 | 會議準備：角色、kickoff、handoff | R08 | `docs/07-agent-adapters.md` | `specs/meeting-template/handoff/` | S03 | A1 |
| F13 | 會後處理與匯出 | R10 | `docs/06-revision-model.md:244` | — | S11 | A11 |
| F14 | 設定定義檔與設定檔地圖 | R02、R18、R22 | `docs/08-config-reference.md`、`docs/adr/0005-config-format.md` | `specs/config-defaults/**`、`specs/schemas/config/**` | S03、S16 | A10 |
| F15 | 環境檢查與預先安裝 | R23 | `docs/08-config-reference.md` | `env.darwin.yaml`、`env.win32.yaml` | S14 | A2 |
| F16 | 可攜的會議目錄 | R21 | `docs/04-data-model.md:109` | `specs/meeting-template/` | S15 | A10 |
| F17 | 當機復原 | R01 | `docs/04-data-model.md:51` | `event-envelope.schema.json` | S12 | — |
| F18 | 自演示、自測試（劇情腳本） | R19 | `docs/10-scenario-spec.md` | `specs/schemas/scenario.schema.json` | 20 份本身 | — |
| F19 | 多解析度相容 | R29 | `docs/09-ui-interaction.md` | — | S20 | 9 張 W 系列畫板 |
| F20 | 語音輸入與 hotkey | R12 | `docs/09-ui-interaction.md` | `hotkeys.yaml` | 無（只有人工 M01、M02） | — |

### 1.4 repo 內實際能執行的東西

| 類別 | 檔案 | 指令 | 性質 |
|---|---|---|---|
| 總驗證 | `tools/verify.mjs` | `npm run verify` | 通過/失敗型，文件與規格層 |
| 規格驗證 | `specs/tools/validate.mjs`（1,054 行） | `npm run validate:specs` | 同上，12 類規則 |
| 畫布產生 | `design/ui-canvas/build.mjs` | `npm run canvas:build` | 產生器（會寫檔） |
| 畫布像素比對 | `design/ui-canvas/check.mjs` | `npm run canvas:check` | 通過/失敗型，需 puppeteer，約 1 分鐘 |
| 提交前檢查 | `.githooks/pre-commit`、`tools/install-hooks.mjs` | `npm install` 時自動接上 | 跑 `npm run verify` |
| 技術驗證 tv1 | `spikes/tv1-two-trees/` | `npm run run`（electron） | 量測程式 |
| 技術驗證 tv2 | `spikes/tv2-agent-sdk/verify.mjs` | 直接跑 | 量測，呼叫真實模型 |
| 技術驗證 tv3 | `spikes/tv3-draft-diff/` | `corpus` / `ai` | 量測；`ai` 呼叫真實模型 |
| 技術驗證 tv4 | `spikes/tv4-anchor-thresholds/` | `npm run run` | 量測，離線 |
| 技術驗證 tv5 | `spikes/tv5-answer-page/` | `npm run run` | 量測，呼叫真實模型 |

---

## 2. 「報告」相關功能：產生、進行、修改、對版／驗證

### 2.1 報告怎麼「產生」與「進行」

報告（HTML 投影片）**不由這個 app 產生**，由外部腳本從 md 產生後交給 app 播放（`docs/06-revision-model.md:208`：「來源檔在外部被更新（例如由 md 重新產生 HTML）」；S09 寫「產生週報的腳本重跑」）。app 負責「進行」：建會議、播放、標記、提問。

會議階段（`docs/03-event-lifecycle.md:13`；清單在 `specs/schemas/event-catalog.json` 的 `phases`，共 8 個）：

```
 setup ──設定通過驗證──> prepare ──AI 回報就緒或略過──> ready ──開始──> live <──> paused
   |                       |                                              |
   | 選投影片、改設定、    | 存來源快照、辨識格式、建大綱、               | 主持人結束
   | 指派角色、handoff、   | 啟動 AI、kickoff（六項）                     v
   | 環境檢查              |                                            wrapup ──確認──> review ──封存──> archived
                                                                     AI 產會議記錄      會後處理筆記、    唯讀
                                                                     草稿與未處理清單   匯出
```

每一次操作走同一條 7 步互動週期（`docs/03-event-lifecycle.md:40`）：

```
capture → intent → gate(middleware 可改寫或拒絕) → commit(配 seq、寫 events.ndjson) → project → present → deliver(送 AI)
```

| 環節 | 設計 | 規格 | 腳本 | 畫板 |
|---|---|---|---|---|
| 建會議與載入 | `docs/02-architecture.md` 行程模型 | 意圖 `deck.load`、`meeting.create`；事實 `deck.loaded`、`deck.outline.built` | S01 | A1 |
| 階段轉換 | `docs/03-event-lifecycle.md` | `meeting.phase.advance` → `meeting.phase.changed` | S01、S03、S19 | A1、A16 |
| 播放與翻頁 | `docs/09-ui-interaction.md` | `deck.navigate`、`deck-profiles/*.yaml`（7 種辨識規則） | S01、S20 | A3 |
| 標記與筆記 | `docs/05-anchor-format.md` | `mark.create`、`note.create` | S02、S04 | A4、A5 |
| 會議記錄 | `docs/07-agent-adapters.md` | `roles/scribe.md`、工具 `minutes_append` | S08 | A7 |

### 2.2 報告怎麼「修改」

```
 人拖曳樣式 ──訊號 rev.preview（不落地）──放開──> 意圖 rev.propose ──gate──> 事實 rev.applied（帶 actor、before、after）
 AI 改草稿副本 ──差異轉成操作──> rev.proposed ──依把關政策──> 人接受 rev.applied / 拒絕 rev.rejected
                                                    └─ 帶 script、事件屬性 → 一律先成為提案（2026-11-28 決定）
 還原：rev.undo（逐筆）、rev.restore（到任一時間點）；存檔點 rev.checkpointed
 修改只落在「工作副本」，原始檔不動（I1）
```

| 項目 | 檔案 |
|---|---|
| 操作種類、兩棵樹寫回、即時生效、還原、AI 修改 | `docs/06-revision-model.md`、`docs/adr/0003-ops-plus-checkpoints.md` |
| 操作格式 | `specs/schemas/revision-op.schema.json` |
| 把關政策預設值（待 Paul 決定） | `specs/config-defaults/app.yaml` |
| 劇情腳本 | S05（人改、還原）、S07（AI 提案、接受、還原、過期 seq 被拒） |
| 量測依據 | `spikes/tv1-two-trees/RESULTS.md`（198 份投影片寫回）、`spikes/tv3-draft-diff/RESULTS.md`（AI 草稿差異） |
| 會後交付 | `docs/06-revision-model.md:244`：給正本的修改清單（prompt）、修補後的 HTML |

### 2.3 「對V」的判讀（推論）

| 候選 | repo 內的證據 | 我的判讀 |
|---|---|---|
| **對版**（新舊版本比對） | Hot reload 預演報告逐筆列出「重新套用／已被吸收／衝突」與「重新綁定／待安置」（`docs/06-revision-model.md:208-241`）；筆記切換版本（R13、S06）；時間軸還原（R14）。「報告修改器」的舊缺陷正是版本更新後標記掛錯格（`docs/05-anchor-format.md:7`） | **最可能**。V 對到 Version；與「進行、修改」並列，構成「播 → 改 → 新版回來時對版」的完整循環 |
| 驗證（Verify） | `npm run verify`、劇情腳本、AI 回答出處的核對（I15、R26，`answer_ref`）、`mwai verify <meeting>`（`docs/04-data-model.md:107`，實作階段提供） | 次可能。但 Paul 把「建立自動測試」另外列出，「對V」若是驗證會與它重疊 |
| 對焦 | 只有 kickoff 六項、會前摘要（R28）勉強相關 | 可能性最低；repo 內沒有「對焦」一詞 |

ⓘ [通知] 以上是依 repo 內容的推論，沒有向 Paul 確認。下表把兩個主要候選都對到檔案，方便確認後直接使用。

### 2.4 對版（hot reload）與驗證各自對應的檔案

```
對版（hot reload）
 來源檔內容雜湊變 → deck.source.changed（只提示，不自動載入）
   → 意圖 deck.reload（預演，不寫記錄）→ 預演報告（A9）
   → 確認 → source/deck.r2.html
        ├─ 標記：樹比對 + 定位點評分同挑一個 → anchor.rebound
        │                   分數不夠／多個候選 → anchor.ambiguous → 待安置匣
        │                   找不到           → anchor.orphaned  → 待安置匣
        └─ 修訂：新值 = before → rev.rebased；= after → rev.absorbed；皆非 → rev.conflicted（三值由人選）
   守恆：載入前標記數 = 重新綁定數 + 待安置數（I10）；整次載入可一鍵還原
```

| 用途 | 檔案 |
|---|---|
| 對版流程 | `docs/06-revision-model.md`、`docs/05-anchor-format.md`、`docs/adr/0004-anchor-scoring.md` |
| 門檻與權重 | `specs/config-defaults/anchors.yaml`（權重總和 1、`auto_bind_min_score: 0.85`、`auto_bind_min_margin: 0.05`） |
| 事件 | `specs/schemas/events/anchor.*.schema.json`、`rev.rebased/absorbed/conflicted.schema.json`、`deck.source.changed/reloaded.schema.json` |
| 劇情腳本 | S09（一筆重新套用、一筆衝突、一個待安置）、S13（長文件與 shadow DOM 重新綁定） |
| 量測 | `spikes/tv4-anchor-thresholds/RESULTS.md`：自動綁對 93.6%、錯綁 0.12%、交給人 6.2%（`docs/06-revision-model.md:228` 引用） |
| 畫板 | `design/ui-canvas/src/Reload.dc.html`（A9） |
| 驗證：出處核對 | I15、S17、`common.schema.json` 的 `answer_status`、工具 `answer_submit` |
| 驗證：落地檔與記錄一致 | I5、`mwai verify`（未實作）、S02/S06/S11/S12/S15 |

---

## 3. 測試現況

### 3.1 現有的檢查在哪、怎麼跑

```
git commit
  └─ .githooks/pre-commit（core.hooksPath=.githooks，已確認）
       └─ npm run verify  → tools/verify.mjs
            ├─ specs    → specs/tools/validate.mjs（12 類規則）
            ├─ banned   → README.md、docs/、design/ 的文字檔
            ├─ abspath  → 同上
            ├─ mermaid  → README.md、docs/、specs/ 的 .md（mmdc 轉檔，有快取）
            └─ canvas   → design/ui-canvas/build.mjs --check（產出與 src/ 一致）
另外手動：npm run canvas:check（puppeteer 逐像素比對 27 張畫板，不在 verify 與 hook 裡）
```

### 3.2 實際執行紀錄（2026-12-07，本機）

環境：`node --version` → v22.23.2；`npm --version` → 10.9.8；`node_modules/` 已存在，**沒有執行 npm install**。

| # | 指令 | 結果 | 耗時 |
|---|---|---|---|
| 1 | `npm run verify` | 5 項全部通過；規格 12 類全過；禁字 26 檔、絕對路徑 26 檔 0 筆；Mermaid 9 張（9 張沿用快取）；畫布 27 張畫板、2 個頁面一致 | 1.6 秒 |
| 2 | `npm run verify -- --no-cache` | 5 項全部通過；Mermaid 9 張，0 張沿用快取（真的重新轉檔） | 11.2 秒 |
| 3 | `npm run canvas:check` | 「全部通過：27 張畫板與基準圖相同」；兩個畫布頁面的全覽、點畫板、連結、Esc、手機大小都檢查過 | 66.7 秒 |
| 4 | `node specs/tools/validate.mjs` | 12 類全過；schema 73/73、事件目錄 52/52、工具 19/19、預設定義檔 44/44、會議樣板 13/13、事件樣本 13/13、交叉引用 24/24、劇情腳本 22/22、需求涵蓋 3/3、可攜 128/128、禁字 128/128、Markdown 標記 8/8 | 約 1 秒 |
| 5 | `node run.mjs --limit 3 --out <暫存區>`（在 `spikes/tv4-anchor-thresholds/`） | 跑完 3 份投影片，產出 6,848 列；語料清單共 199 份 | 33.7 秒 |

副作用：#1、#2 會改寫 `node_modules/.cache/mwai-verify/mermaid-pass.json`（工具本身的快取，在 repo 的 `.gitignore` 範圍內）；#2、#3 在系統暫存目錄建立後刪除暫存檔；#5 的輸出寫到本 session 的暫存區，沒有寫進 repo。

### 3.3 反向測試：檢查真的會擋嗎

在暫存區複製一份 repo（不含 `node_modules`、`spikes`、`.git`，`node_modules` 以連結指回原處），每次只做壞一處，跑完即還原：

| # | 刻意做壞 | 結束碼 | 擋下的規則與訊息 |
|---|---|---|---|
| N1 | `docs/00-overview.md` 末尾加一個禁字 | 1 | `[禁字]` docs/00-overview.md:76 |
| N2 | 刪掉 S20 劇情腳本 | 1 | `[scenario-set]` 缺少 S20 |
| N3 | S09 第 54 行的 fact 改成不存在的 `rev.nonexistent` | 1 | `[scenario-ref]` 不在事件目錄 |
| N4 | `anchors.yaml` 的 `text` 權重 0.45 → 0.50 | 1 | `[anchor-weights]` 總和 1.05，應為 1 |
| N5 | S18 拿掉 R27（R27 唯一的涵蓋） | 1 | `[requirement-coverage]` R27 沒有被任何劇情腳本引用 |
| — | 全部還原後再跑 | 0 | 全部通過 |

結論：文件與規格層的守門是有效的第 2 層檢查（靜態檢查），5 次做壞 5 次被擋。

### 3.4 覆蓋了什麼、沒覆蓋什麼

```
                         有自動檢查        有設計好的劇情腳本     腳本真的跑過
規格格式與交叉引用        ██████████              —                    —
禁字、絕對路徑            ██████████              —                    —
Mermaid 可轉檔            ██████████              —                    —
UI 擬稿與基準圖一致       ██████████              —                    —
需求 R01–R29 有人負責     ██████████（只查「有被引用」）
F1–F19 的功能行為         ░░░░░░░░░░         ██████████（20 份）       ░░░░░░░░░░（0 份）
F20 語音、hotkey          ░░░░░░░░░░         ░░（只有人工 M01、M02）  ░░
技術驗證的量測數字        ░░░░░░░░░░（RESULTS.md 是文字，沒有回歸檢查）
驗證工具本身              ░░░░░░░░░░（verify.mjs、validate.mjs 沒有自己的測試；本次 N1–N5 是手動）
```

規格層的涵蓋統計（`node specs/tools/validate.mjs` 輸出）：

| 項目 | 數字 |
|---|---|
| 劇情腳本 | 20 份、209 步，其中 `via: ui` 47 步（22%） |
| 需求只由腳本涵蓋 | 23 條 |
| 需求只由人工檢查涵蓋 | 2 條（R12←M01/M02、R20←M05） |
| 腳本與人工都有 | 4 條（R03、R09、R16、R29） |
| invariant 只有一份腳本 | I3、I6、I7、I8、I12、I14、I15、I16（`docs/11-security-invariants-premortem.md:29`） |
| `TODO-VERIFY` | 17 個檔案 |
| `TODO(Paul)` | 3 個檔案（`specs/README.md`、`app.yaml`、`quick-actions.yaml`） |

### 3.5 檢查工具本身的小問題（已查證）

| # | 現象 | 出處 |
|---|---|---|
| T1 | 規則說明寫「劇情腳本必須是 S01 到 S16 各一份」，實際檢查的是 S01 到 S20（N2 刪 S20 被擋） | `specs/tools/validate.mjs:48` |
| T2 | `canvas:check`（像素比對）不在 `npm run verify` 與提交前檢查裡；改了擬稿而沒跑它，提交不會被擋 | `tools/verify.mjs`、`README.md` |
| T3 | `spikes/` 不在任何檢查的範圍；`spikes/**/out/` 被 `.gitignore` 排除，量測輸出不進版控 | `.gitignore`、`tools/verify.mjs` 的 `docFiles()` |
| T4 | 技術驗證的語料清單（420 行，199 份投影片）指向 repo 外的本機路徑，換一台電腦無法重跑 | `spikes/tv1-two-trees/out/corpus.txt` |
| T5 | 沒有 CI，也沒有遠端；守門只靠本機 hook，`git commit --no-verify` 可略過 | `git remote -v` 無輸出；`.githooks/pre-commit` 註解 |

---

## 4. 缺口與風險：沒有自動測試的功能，依風險排序

ⓘ [通知] 因為沒有產品程式碼，**F1–F20 全部沒有會執行的測試**。下表的排序依三個因素：出錯時是否沉默（使用者看不出來）、是否不可逆（資料毀損或洩漏）、有多少功能依賴它。

| 排名 | 功能 | 為什麼排這裡 | 設計上的驗證 | 現在缺什麼 |
|---|---|---|---|---|
| 1 | 事件記錄與當機復原（F17；I3、I5） | 所有功能都從記錄檔重建狀態；記錄壞了等於整場會議的筆記與修訂一起壞，不可逆 | S12：100 個隨機寫入點強制終止 | 執行器、引擎、`mwai verify` |
| 2 | 修訂寫回與還原（F4、F5；I2） | 直接改工作副本的位元組；寫錯會毀損投影片，且「看起來正常」 | S05、S07；tv1 在 198 份投影片驗證過 | 產品版的寫回程式與回歸測試；G9（文字節點）、G11（style 元素）未定 |
| 3 | 對版：hot reload 重新綁定（F6；I4、I10） | 錯綁是沉默的：筆記掛到別的格子而不報錯（舊工具的實際缺陷）；量測錯綁 0.12% | S09、S13；tv4 量測 | 量測程式沒有變成回歸測試；G12、G13 未定；語料在 repo 外 |
| 4 | AI 修改與安全邊界（F7；I1、I8、I9） | 洩漏或越權不可逆；tv3 已發現 SDK 內建的目錄界線擋不住 AI 改工作副本，改由 app 的 hook 把關 | S07、S10、S04 | hook 與 token 驗證的實作與反向測試 |
| 5 | 出處核對（F9；I15） | 錯誤的可點連結會讓人相信 AI 編的內容；G14 正規化規則只有文字，沒有測試向量 | S17 | 測試向量、卡帶 |
| 6 | 會後交付與匯出（F13） | 是會議成果的出口；G1：匯出不產生事實，與「每件事都走事件週期」不一致 | S11 | 先定 G1 再寫測試 |
| 7 | 筆記版本（F3；I5） | 筆記是使用者的主要產出；app 外編輯器改檔也要對上記錄 | S06 | 執行器 |
| 8 | 設定載入、可攜、不寫死（F14、F16；I7、I11、I13） | 錯了多半會立刻看見，影響可回復 | S03、S15、S16；規格層已有 schema 檢查 | 行為層測試 |
| 9 | 會前資料與摘要（F10、F11；I16） | 摘要與實際授權不一致會誤導，但不毀資料 | S18、S19 | 執行器 |
| 10 | 環境檢查（F15；I12） | 缺依賴只降級；各家 CLI 安裝指令全是待查證佔位 | S14 | U8 查證 |
| 11 | 多解析度相容（F19） | 看得見、可回復；執行器模擬螢幕的做法沒實測 | S20、M06 | 執行器能力 |
| 12 | 語音輸入與 hotkey（F20） | 只能人工，自動化收益低 | M01、M02 | 維持人工 |

---

## 5. 建議的導入順序（未開始實作）

ⓘ [通知] 下列工作天是推論，沒有量測依據；用途只在方案之間相對比較。

| 方案 | 內容 | 先得到什麼 | 成本（推論） | 代價與風險 |
|---|---|---|---|---|
| **A（推薦）M1 骨架先行** | 照 `docs/12-open-questions-roadmap.md` 里程碑：`packages/core` + `engine` + 無視窗外殼 + 劇情執行器 + mock 卡帶；以 S12、S15、S16 在無視窗外殼通過為完成條件。同時補 G2（雜湊鏈）、G9、G12、G14 的測試向量 | 第一批會執行的行為測試；之後每個里程碑都有自動測試可依靠；排名 1、8 的風險先被覆蓋 | 15–25 個工作天 | 前幾週沒有畫面可以展示；執行器本身是新程式，要先證明它會擋（照 N1–N5 的做法） |
| B 技術驗證先轉回歸測試 | 把 tv1、tv3、tv4 的核心程式抽成函式庫，用合成的固定語料（不放公司真實報告）做黃金檔比對，把 93.6% / 0.12% / 6.2% 這類數字變成門檻 | 排名 2、3 的量測數字不會在之後的改動中悄悄退化 | 5–8 個工作天 | 量測程式不是產品程式，之後要再搬移一次；合成語料與真實語料的分布不同，數字要重新量 |
| C 先做畫面（M2 播放與標記） | Electron 外殼、page-agent、小助手、筆記，先讓 Paul 能在會議上用 | 最快看得到、能拿去開會 | 15–20 個工作天 | 違反 repo 自己的順序理由（M1 先做是為了有自動測試可依靠）；沒有執行器時只能手測；外殼依賴容易滲進引擎（I6 沒有守門） |
| D 只強化規格層 | 補 T1–T5、把 `canvas:check` 加進 verify、補 G 系列測試向量、加 CI | 文件層守門更完整 | 2–4 個工作天 | 不產生任何功能；行為層的覆蓋仍是 0 |

```
推薦路線
 第 1 段  D 的一小部分（T1 修字、T2 決定 canvas:check 去留、加 CI）        約 1–2 天
 第 2 段  A：M1 骨架 + 劇情執行器 → S12、S15、S16 綠                        主體
 第 3 段  B 的對版部分：tv4 定位點評分搬進 core，合成語料做回歸測試         接 M3 之前
 第 4 段  M2 → M3 → M4 → M5，每段以 roadmap 列的劇情腳本通過為完成條件
```

推薦 A 的理由：repo 已經把 20 份劇情腳本、事件目錄、schema 驗證準備好，缺的正是「讓腳本跑起來的執行器」。先做它，之後每加一個功能都直接有一份已寫好的腳本當驗收測試；反之先做 C，測試債會隨每個畫面累積。

反方最強論點（Steel-man）：Paul 的目的是「導入」與「完善功能」，若他要先在真實會議中用起來，C 的價值較早出現。若 Paul 有時程壓力，可以改成「A 的執行器 + C 的最小播放」並行，但要先在 CI 加 I6 的 import 檢查（core、engine 不得 import electron），否則外殼可替換的保證會在第一週破功。

---

## 6. 沒查證、不確定的地方

| # | 項目 | 狀態 |
|---|---|---|
| U1 | 「對V」的意思 | 推論為「對版」，次可能「驗證」；沒有向 Paul 確認 |
| U2 | 「報告」是否還指別的東西（例如會議記錄、會後匯出的修改清單） | 依 repo 用詞判讀為「播放的 HTML 投影片或長文件」；會議記錄與匯出列在 F8、F13，沒有排除 Paul 指的是它們 |
| U3 | 既有「報告修改器」的原始碼位置 | repo 內只有引用（`inject.js`、`buildPrompt()`），沒有原始碼；我沒有去 repo 外找 |
| U4 | 第 5 節的工作天 | 推論，沒有量測依據 |
| U5 | tv1、tv2、tv3、tv5 能否重跑 | 沒有執行。tv1 需要 electron；tv2、tv3 的 `ai`、tv5 會呼叫真實模型（外部服務、有費用），依任務規則不執行。只執行了 tv4 的 3 份小量重跑 |
| U6 | `RESULTS.md` 內的量測數字 | 我只引用，沒有重新量測；tv4 只確認程式能跑，沒有比對數字 |
| U7 | `node_modules` 的來源與完整性 | 已存在，不是我安裝的；沒有執行 `npm ci` 確認它與 `package-lock.json` 一致 |
| U8 | `canvas:check` 依賴的 puppeteer | `package.json` 沒有直接列出 puppeteer，推測是 `@mermaid-js/mermaid-cli` 帶進來的間接依賴；沒有查證版本鎖定 |
| U9 | 各家 CLI 安裝與 MCP 註冊指令 | repo 自己標為待查證佔位（17 個檔案有 `TODO-VERIFY`） |
| U10 | Tauri 相關能力 | repo 自己標為未查證（`docs/02-architecture.md`、`docs/12-open-questions-roadmap.md` U9） |

---

## 證據

- `package.json`：description「本階段不含 app 程式碼」；scripts 6 個
- `README.md:5`：「目前是設計階段。這個 repo 只有設計文件與規格，還沒有 app 程式碼」
- `git log`：「your current branch 'main' does not have any commits yet」；`git remote -v` 無輸出；`git config --get core.hooksPath` → `.githooks`
- `docs/10-scenario-spec.md:50`、`docs/01-requirements-trace.md`：劇情腳本「還沒有被執行過」
- `docs/12-open-questions-roadmap.md`：里程碑 M0–M5 與完成條件；缺口 G1–G18；未查證 U6–U10
- `docs/11-security-invariants-premortem.md:7-29`：I1–I16
- `specs/schemas/event-catalog.json`：8 個階段、31 個意圖、50 個事實、3 個訊號（以 python 讀取計數）
- `specs/tools/tool-surface.json`：17 個工具
- 執行紀錄見第 3.2、3.3 節；反向測試在本 session 暫存區的複本進行，未動到 repo
