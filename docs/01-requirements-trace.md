# 01 需求對照表

每一條需求對到：設計章節、驗證它的劇情腳本或人工檢查、UI 擬稿的畫板。

需求編號 R01–R29 定義在 `specs/schemas/requirement-catalog.json`。「驗證」欄的內容來自各腳本的 `covers.requirements` 與人工檢查表，`npm run verify` 會檢查每一條至少被其中一種涵蓋。

ⓘ [通知] 劇情腳本目前只通過格式與交叉引用檢查，**還沒有被執行過**。app、執行器、樣本投影片都還不存在。這張表說的是「設計上由誰驗證」，不是「已經驗證通過」。

## 架構要求

| 編號 | 需求 | 設計章節 | 驗證 | 畫板 |
|---|---|---|---|---|
| R01 | 主幹引擎主定事件週期，可擴充、可增強 | [03](03-event-lifecycle.md) | S01、S05、S12 | — |
| R02 | 配置與資料分離 | [04](04-data-model.md)、[08](08-config-reference.md) | S03、S15 | A10 |
| R03 | 畫面互動友善，小助手不遮蔽投影片 | [09](09-ui-interaction.md) | S02、S04；人工 M03 | A3、A4、A5 |
| R04 | 各家原生 AI session 讀得到事件週期 | [03](03-event-lifecycle.md)、[07](07-agent-adapters.md) | S01、S08、S10 | A7 |

## 情境

| 編號 | 需求 | 設計章節 | 驗證 | 畫板 |
|---|---|---|---|---|
| R05 | 開檔（本機檔或網址）後 AI 已知投影片架構，可全螢幕播放 | [02](02-architecture.md)、[07](07-agent-adapters.md)、[08](08-config-reference.md) | S01 | A1、A3 |
| R06 | 小助手對任一元素標記，變成提問筆記 | [05](05-anchor-format.md)、[09](09-ui-interaction.md) | S02、S13 | A4 |
| R07 | 筆記落地在 `notes` 目錄，隨時可開啟查看 | [04](04-data-model.md) | S02、S06 | A5 |
| R08 | 播放前 setup：設定 app、AI 的職責與 context、kickoff 或 handoff | [07](07-agent-adapters.md)、[08](08-config-reference.md) | S03 | A1 |
| R09 | 對標記元素即時提問 | [07](07-agent-adapters.md) | S04；人工 M04 | A4、A7 |
| R10 | 筆記可以會中處理，也可以會後處理 | [04](04-data-model.md)、[09](09-ui-interaction.md) | S06、S11 | A5、A11 |
| R11 | 修改元素樣式即時所見即所得 | [06](06-revision-model.md) | S05 | A6 |
| R12 | 所有輸入框支援作業系統語音輸入；有 hotkey | [09](09-ui-interaction.md) | 人工 M01、M02 | A1、A4、A7 |
| R13 | 筆記可編修、還原、切換版本，有時間軸 | [04](04-data-model.md)、[06](06-revision-model.md) | S06 | A5、A8 |
| R14 | 人與 AI 的更動都追蹤修訂，可還原到任一時間點 | [06](06-revision-model.md) | S05、S07 | A8 |
| R15 | 指定 AI 環境後可啟動 session 提問與直接修改 | [07](07-agent-adapters.md) | S04、S07 | A7 |
| R16 | 常駐 AI 視窗：會議記錄、即時問答、依時間軸累積記憶 | [07](07-agent-adapters.md) | S08；人工 M04 | A7 |
| R17 | 快捷按鈕（`?`、`!`、`why`、`how to better`）可帶入自訂訊息 | [08](08-config-reference.md) | S08、S16 | A4、A7 |
| R18 | 所有配置都是 app 可控、使用者看得到的設定定義檔 | [08](08-config-reference.md) | S03、S16 | A10 |
| R19 | app 可以自演示、自測試，有劇情驗證 | [10](10-scenario-spec.md) | S01；20 份腳本本身就是這項需求的實現 | — |
| R20 | 先支援 macOS，之後 Windows | [02](02-architecture.md)、[08](08-config-reference.md) | 人工 M05 | — |

## 追加的要求

| 編號 | 需求 | 設計章節 | 驗證 | 畫板 |
|---|---|---|---|---|
| R21 | 可攜（P1–P6） | [08](08-config-reference.md) | S14、S15 | A10 |
| R22 | 可設定，不把行為寫死 | [08](08-config-reference.md)、[11](11-security-invariants-premortem.md) I13 | S08、S16 | A10 |
| R23 | 預先安裝的項目由 app 自動化，缺了只降級 | [08](08-config-reference.md) | S14 | A2 |
| R24 | 來源更新後由主持人手動 hot reload | [06](06-revision-model.md) | S09、S13 | A9 |
| R25 | 外殼可替換（Electron 換 Tauri） | [02](02-architecture.md)、[adr/0001](adr/0001-engine-out-of-process.md) | S01（以無視窗外殼執行，對應 I6） | — |
| R26 | 活的投影片：AI 預設知道可以從整份投影片取得資訊。有人提問時，AI 回答答案是什麼、在哪一頁，並附上互動連結，一點就跳到那一頁 | [07](07-agent-adapters.md)、[09](09-ui-interaction.md) | S17 | A12、A13 |
| R27 | 會前 context 的額外資料：開會的人在會議前提供資料，AI 在會議中拿來回答與討論，回答附上資料出處 | [04](04-data-model.md)、[07](07-agent-adapters.md) | S18 | A14、A15 |
| R28 | 會前重點摘要：會議開始前，會議助手告訴大家這場會議有哪些資訊、可以用哪些工具、助手的能耐與界線 | [07](07-agent-adapters.md)、[09](09-ui-interaction.md) | S19 | A16 |
| R29 | 支援 MacBook 各種解析度（13、14、16 吋，Retina 縮放，外接螢幕）；不做響應式版面與手機版 | [09](09-ui-interaction.md) | S20、M06 | 9 張不同螢幕尺寸的畫板 |

## 2026-11-28 追加的四條

R26 到 R29 是 Paul 於 2026-11-28 追加的，2026-11-29 進了需求目錄，各有一份劇情腳本（S17 到 S20）。它們帶出來的決定寫在 `specs/config-defaults/app.yaml`，過程見 [12](12-open-questions-roadmap.md)。

| 決定 | 值 |
|---|---|
| AI 可不可以自己翻頁 | 不可以，只給連結由人點 |
| 核對不到的出處 | 顯示但標示未核對 |
| 會前資料的種類 | 只收純文字類；repo 不存快照 |
| 摘要卡 | 由定義檔決定，預設顯示 |
| 抽屜放不下時 | 改成蓋在投影片上並標示 |
| 最小螢幕 | 1280 × 720 |
| 回答的狀態 | 三種：有答案、只有相近的內容、沒有 |
| 整份文字放進開場的門檻 | 6 萬字元 |

## 驗證力道不足的地方

| 需求 | 缺口 |
|---|---|
| R12 | 只有人工檢查。腳本以動作編號觸發小助手，證明的是動作有效，不是作業系統層級的按鍵有效 |
| R20 | 只有人工檢查，而且第一版不做 Windows |
| R25 | 腳本驗證的是「引擎不依賴 Electron」。Tauri 外殼本身沒有任何腳本或人工項目驗證，要等真的換外殼時才知道 |
| R26 | 腳本用卡帶重播 AI 的回應，證明的是流程。真實的 AI 找不找得到答案在哪一頁，只在合成的投影片上量過（技術驗證 5） |
| R27 | 會前資料的出處沒有對真實的 AI 量過；大小上限還沒定 |
| R29 | 腳本靠執行器模擬螢幕尺寸與清晰度，這個做法沒有實測；瀏海、接上與拔掉外接螢幕只能靠人工檢查 M06 |

## 人工檢查表

劇情腳本用合成的操作與重播的 AI 回應驅動 app，下列六件事它驗證不到，列在 `specs/scenarios/manual-checklist.md`：

| 編號 | 項目 | 需求 |
|---|---|---|
| M01 | 作業系統語音輸入在每個輸入框的實際行為 | R12 |
| M02 | 全域 hotkey 與其他 app 的衝突 | R12 |
| M03 | 投影機或螢幕分享下，小助手與 AI 視窗的層級 | R03 |
| M04 | 真實 AI 的回答品質 | R09、R16 |
| M05 | Windows 上的安裝與執行 | R20 |
| M06 | 實機的螢幕：瀏海、外接螢幕的接上與拔掉、鏡像與延伸、720p 投影機 | R29 |

ⓘ [通知] M04 的通過門檻（5 秒內開始回答、200 字內、會議記錄錯漏 2 處內）是起始值，沒有量測依據。
