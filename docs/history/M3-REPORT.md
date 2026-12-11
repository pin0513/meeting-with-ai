# M3 修訂、還原、時間軸與對版：完成報告（2026-12-07）

## 結論

1. **S05、S07、S09 在無視窗外殼 3 份全部通過**（`npm run scenario:m3`：9、9、14 步）；另加一份「掛錯格」劇情也通過（7 步）。
2. **對版預演報告在 Electron 視窗裡看得到**：來源檔被覆蓋後側欄出現提示，按「重新載入簡報並對版」會顯示報告（徽章筆數、每個標記與修訂的去向、守恆等式），預演不寫記錄；確認後才載入。冒煙測試用真的鍵盤與滑鼠事件走完一輪並通過。
3. **對版的核心判準有刻意做壞的測試**：把定位點門檻歸零、不看表格座標時，同一份掛錯格劇情在 reload 與預演報告兩個地方都會失敗；正常設定下錯格不會變紅、標記進待安置。
4. `npm run verify` 7 項全過（測試 79 項，通過 79），`npm run canvas:check` 27 張畫板相同。

```
提交  1701a28  引擎與無視窗外殼：S05 S07 S09 通過；對版預演報告與掛錯格的刻意做壞測試
      814fa8f  Electron 外殼：重新載入並對版、待安置、時間軸、樣式與還原；對版冒煙測試
測試  M1+M2 既有  60  ████████████████████████████████████████████████████████████
      M3 新增     19  ███████████████████   （core 6、劇情與做壞 8、擴充主機 2、樣本檢查 2、Electron 冒煙 1）
```

對版在做什麼（r2 樣本實跑的數字）：

```mermaid
flowchart LR
  A["第 1 版<br/>標記 3 個<br/>修訂 1 筆（逾期格標紅）"] --> B["來源檔被覆蓋<br/>deck.source.changed<br/>只提示，不載入"]
  B --> C["預演報告<br/>不寫記錄"]
  C --> D1["重新綁定 2<br/>逾期 12 件 0.73<br/>完成 31→33 件 0.55"]
  C --> D2["待安置 1<br/>測試通過率 92%<br/>（整段移除）"]
  C --> D3["重新套用 1<br/>紅色跟到同一格"]
  D1 & D2 & D3 --> E["確認載入<br/>先寫 checkpoint<br/>deck_rev 2"]
  E --> F["還原這次載入<br/>回到 deck_rev 1<br/>紅色還在"]
```

## 一行指令（在 repo 根目錄）

```sh
git checkout feat/m3-revision && npm install && npm run scenario:m3 && npm run app:smoke
```

## 怎麼試用對版

在 repo 根目錄，先把樣本複製成 demo.html 再開視窗（不要直接開 fixtures 裡的檔，覆蓋會改到樣本；用完刪掉 demo.html）：

```sh
cp fixtures/decks/stage-hash-12p.html demo.html && npm run app -- demo.html
# 翻到第 3 頁，點「逾期 12 件」「完成 31 件」，第 7 頁點「測試通過率 92%」，在小助手按「標成紅色」
# 視窗開著時，在另一個終端機：
cp fixtures/decks/stage-hash-12p.r2.html demo.html
# 小助手出現提示 → 按「重新載入簡報並對版」→ 看報告 → 確認載入
```

兩份簡報檔的差別（`fixtures/decks/`）：

| 位置 | `stage-hash-12p.html`（第 1 版） | `stage-hash-12p.r2.html`（第 2 版） |
|---|---|---|
| 第 3 頁表格 | 本週一欄 | 「本週」後面插入「上週」欄 |
| 第 3 頁完成列 | 完成 31 件 | 完成 33 件 |
| 第 7 頁 | 段落「測試通過率 92%」 | 段落移除，改成方框裡的清單「測試通過率 94%」 |

預期：重新綁定 2、待安置 1、重新套用 1；載入後頁面多出「上週」欄，紅色還在「逾期 12 件」那一格；待安置匣有 1 筆。

樣本實跑（從 repo 以外的目錄，用冒煙模式自動做上面的操作；指令中的相對路徑以下指令的目錄為準）：

```
npm --prefix <repo> run app -- deck/demo.html --home home --smoke out.json --smoke-plan reload --deck-update <repo>/fixtures/decks/stage-hash-12p.r2.html --hidden
→ 結束碼 0，ok true
  marked          標記 3、修訂 1、目前第 7 頁、紅色 rgb(192, 57, 43)
  source_changed  提示顯示、deck_rev 1、deck.reloaded 0 筆
  dry_run         報告顯示；徽章 重新綁定 2／待安置 1／重新套用 1／其餘 0；deck.reloaded 0 筆
                  重新綁定「逾期 12 件」→「逾期 12 件」（分數 0.73）
                  重新綁定「完成 31 件」→「完成 33 件」（分數 0.55）
                  待安置（找不到）「測試通過率 92%」（分數 0.5594）
                  重新套用 r_0001 color 改成 #c0392b
                  載入前 3 個標記 = 重新綁定 2 + 待安置 1；套用中的修訂 1 筆
  reload          deck_rev 2、有「上週」欄、紅色 rgb(192, 57, 43)、待安置 1（a_0003）
  timeline        預覽 mwai-deck://deck/__preview__.html?seq=21 是載入前內容；主畫面仍是新版
  undo_reload     deck_rev 1、沒有「上週」欄、紅色還在
```

## 證明層對照

| # | 保證 | 層 | 執行它的地方 |
|---|---|---|---|
| 1 | S05、S07、S09 在無視窗外殼通過 | 1 | `packages/scenario-runner/test/acceptance-m3.test.mjs` |
| 2 | 掛錯格：定位點不綁到別列的同字格子，修訂不靜默套用，錯格不變紅 | 1 | 同上，`test/m3/wrong-cell.scenario.yaml` |
| 3 | 上一條的檢查會擋：門檻歸零時在 reload 失敗、在預演報告失敗（`marks_pending 應為 1，實際 0`） | 1 | 同上，`test/broken/S09-wrong-cell-silent-apply.scenario.yaml`、`test/broken/config-anchors-zero/` |
| 4 | I9：AI 提案的 base 之後目標被改過就拒絕；拿掉 base 的引擎讓 S07 在 stale_proposal 失敗 | 1 | 同上 |
| 5 | I14：擴充擋不住安全類 intent；故障擴充設成 guard 擋下翻頁時，S05 在 turn_page 失敗 | 1 | 同上，`test/broken/config-guard-navigate/` |
| 6 | 修訂操作 set_style、set_text、set_attr、set_class 只改目標那段位元組；寫回後重新解析核對；反向操作還原成原檔 | 1 | `packages/core/test/m3.test.mjs` |
| 7 | 樹比對與對版計畫：r2 是重新綁定 2、待安置 1、重新套用 1、衝突 1；已被吸收的判定；checkpoint 與還原的讀模型 | 1 | 同上 |
| 8 | 擴充在 worker 執行：逾時與例外都記成 ext.fault，不卡住引擎 | 1 | `packages/engine/test/extension-host.test.mjs` |
| 9 | 視窗：來源更新只提示、預演報告看得到且不寫記錄、確認載入、紅色重新套用、待安置、時間軸預覽、還原這次載入；記錄檔事實序列、schema、雜湊鏈；落地檔等於重建結果 | 1 | `packages/shell-electron/test/smoke-m3.test.mjs` |
| 10 | I1 來源檔不被改、I3 記錄檔完整、I5 落地檔等於重建結果、I2、I4 | 1 | 執行器每一步自動檢查 |
| 11 | I6：core、engine、scenario-runner 不 import Electron 或外殼 | 2 | `tools/check-boundaries.mjs`；這次在 M3 新檔注入 3 筆違規全被擋 |
| 12 | 新測試在每次提交前執行（分兩輪：無視窗、Electron 冒煙） | 2 | `.githooks/pre-commit` → `npm run verify` |
| 13 | 時間軸預覽視窗不執行簡報的指令碼（`javascript: false`、CSP `script-src 'none'`） | 3 | 只有程式碼，冒煙測試只核對預覽內容 |
| 14 | H10 到 H14（報告用詞、重新指定、預覽畫面、你的簡報、視窗裡的衝突處理） | 4 | `packages/shell-electron/README.md` 的人工檢查表 |

比例：第 1 層 10、第 2 層 2、第 3 層 1、第 4 層 1 條（內含 5 個人工項目）。以人工項目逐項計算時第 4 層是 5，大於第 2 層的 2，**不是倒金字塔**。可以升級的：H11、H14 加進冒煙測試的 smoke-plan（引擎與無視窗外殼的 S09 已經走過這兩條）；第 13 條在冒煙測試裡讓預覽頁的 script 寫一個標記，驗證它沒有出現。

另：「Electron 對版冒煙測試會擋」是我刻意拿掉工作副本變動後的頁面重新載入、看到測試失敗後還原，只做了一次，沒有留成常駐測試。

## 執行過的指令與輸出摘要

| 指令 | 結果 |
|---|---|
| 在 M2 版本（af37bee）的暫時工作樹放入 M3 樣本與劇情後跑 S05、S07、S09、掛錯格 | 4/4 失敗（紅燈）：S05 `style_panel visible 應為 true，實際 false`；S07 `沒有出現 rev.checkpointed`；S09 `沒有出現 rev.applied`；掛錯格 `reload_report visible 應為 true` |
| `npm run scenario:m3` | 4 份通過：S05 9 步 1.0 秒、S07 9 步 0.1 秒、S09 14 步 0.1 秒、掛錯格 7 步 0.1 秒 |
| `npm run verify` | 7 項全過；測試 79 項，通過 79，失敗 0（無視窗 76、Electron 冒煙 3） |
| `npm run verify -- --only tests` 連跑 3 次（改成分兩輪之後） | 3 次全過；改之前同樣連跑 3 次有 1 次失敗（S05 release） |
| `npm run canvas:check` | 27 張畫板與基準圖相同 |
| `node tools/check-boundaries.mjs --root <注入違規的複本>` | 結束碼 1，3 筆（2 筆 I6、1 筆 core），注入位置是 M3 新增的 `extension-host.mjs` 與 `reload.mjs` |
| 上面「樣本實跑」那一條 | 結束碼 0，數字如上 |

對版分數的出處：門檻在 `specs/config-defaults/anchors.yaml`（auto_bind 0.85／領先 0.05、ambiguous 0.60、tree_match_min_score 0.50）。r2 版 a_0001 樹比對分數 0.73、a_0002 0.55、a_0003 樹沒有對到、評分第一名 0.5594；掛錯格版 a_0001 樹挑的格子與評分第一名不一致（0.45），錯格分數 0.43 低於 0.50，所以判為 ambiguous，跟著它的修訂判為 orphaned。

### 偶發失敗與處理

並行跑全部測試時，S05 的 release 步驟偶爾失敗：`rev.applied 在 159.6 毫秒後才寫入，超過 50 毫秒`。50 毫秒是 S05 的規格值，執行器量的是真實時鐘。單獨執行 10 次的實測是 2.5 到 10 毫秒；失敗只出現在兩個 Electron 程序同時啟動的時候。處理：不改規格時限，把 `tools/verify.mjs` 的測試改成兩輪依序執行（先無視窗、再 Electron 冒煙），涵蓋的測試不變。劇情步驟的結果也多了耗時欄位 `ms`。單獨跑 `npm test` 仍是一輪並行，仍可能遇到同樣的偶發失敗。

## 規格之間的不一致與這次的決定（沒有改規格，只列出）

| # | 位置 | 內容 | 這次怎麼處理 |
|---|---|---|---|
| 1 | `docs/11` I4 與 `docs/05` hot reload | I4 只寫「自動綁定要過 auto_bind 門檻與領先差距」；hot reload 用樹比對加 tree_match_min_score 0.50 | 執行器的 I4 兩種都接受：過 auto_bind 門檻，或樹比對挑的就是評分第一名且 ≥ 0.50 |
| 2 | 劇情的 `fixtures.agent` | 沒寫是否等於「小助手已經接上」；S07 第一步就 ai.ask | 執行器在 setup 以外的階段看到 fixtures.agent 時自動送 agent.attach |
| 3 | 預演報告 | `docs/06` 的時序圖寫「意圖 deck.reload（預演）」；S09 的 dry_run 步驟說「預演不寫入任何記錄」，而 intent 走完檢查就會寫事實（含 intent.rejected） | 預演做成查詢（`engine.previewReload()`），不是 intent，不寫記錄；預演與確認載入共用 `core/reload.mjs` 的 planReload |
| 4 | `rev.rebased` 的 schema | 沒有欄位放新的定位點 | 修訂自帶的定位點（anchors 陣列）重新載入後一律判為 orphaned；只有透過標記指到的修訂能重新套用 |
| 5 | 事件目錄 | 沒有 `rev.orphaned` | 由 `deck.reloaded` 推得：讀模型先把舊版已套用的修訂標成 orphaned，之後的 rebased／absorbed／conflicted 再改寫 |
| 6 | 還原的範圍 | `docs/06`「還原」一節沒寫標記怎麼處理 | 還原只回復修訂、簡報版次與 checkpoint 當時就存在的標記；之後建立的標記不動 |
| 7 | `rev.restore` | `docs/06`「任一時間點的狀態 = 最近存檔點加上重放」，存檔點另在翻頁與階段變更時自動建立 | 只支援還原到 checkpoint；沒有自動建立存檔點 |
| 8 | 擴充介面 | `docs/03` 第 52 行：middleware「可以改寫或拒絕」 | 最小版：只能放行、擋下（guard）或觀察；安全類 intent（rev.undo 等）只能觀察 |
| 9 | 樣本 `stage-hash-12p.html` | S09 需要的元素原本沒有 | 改的是樣本：第 3 頁表格列標題改成 `<th>`、「結案 31 件」改「完成 31 件」、第 7 頁加段落「測試通過率 92%」 |

M2 報告列出的 5 處不一致仍然存在，這次沒有處理。

## 沒驗證、不確定、做不到的地方

| 項目 | 狀態 |
|---|---|
| 新欄插在「本週」前面 | **兩個標記都交給人，沒有錯綁**（2026-12-07 實測，把 r2 的「上週」欄移到「本週」前面）：「逾期 12 件」評分第一名是對的格子但 0.4925 低於 0.50，判為 ambiguous；「完成 31 件」評分第一名是**錯的格子**「完成 28 件」0.45，對的格子 0.4475，樹比對與評分不一致，判為 ambiguous。代表欄位位移時評分容易偏，要靠樹比對把關；樣本把新欄放在「本週」後面才能示範自動綁定。這個情況沒有寫成常駐測試 |
| 樹比對演算法 | 是簡化版（LCS 加同標籤依序配對或 Dice 相似度 ≥ 0.5）；`docs/06` 第 226 行的實測數字（自動綁對 93.6%、錯綁 0.12%）是規格作者用他們的做法量的，這個實作沒有用同一批資料重量；大型簡報的效能沒有量 |
| 你自己的簡報 | **沒有試過**（H13） |
| 沒有做的修訂操作 | replace_html、insert、remove、move、set_css_rule；送進來會明確失敗 |
| 沒有做的功能 | 自動 checkpoint、ext.loaded 事實、兩棵樹的識別屬性與執行期觀測、主動內容（script 產生的元素）的標記 |
| 時間軸的形式 | 是側欄裡的清單加唯讀預覽視窗，不是 `docs/09` 的泳道、也不是從下方展開 |
| 視窗裡的衝突處理與重新指定 | 有介面，冒煙測試沒有走（H11、H14）；無視窗外殼的 S09 有走 |
| 時間軸預覽不執行 script | 只有程式碼設定，沒有測試（第 13 條） |
| AI | 仍是手寫的 mock 卡帶（`cassettes/s07.cassette.ndjson`），不接真的 AI |
| 冒煙測試的環境 | 需要 macOS 圖形環境；提交前檢查多一次隱藏的 Electron 視窗 |
| 測試時限的穩定度 | 分兩輪後連跑 3 次全過；次數少，不代表不會再遇到負載造成的偶發失敗 |
