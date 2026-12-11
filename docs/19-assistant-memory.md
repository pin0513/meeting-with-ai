# 19. 助手的記憶層：對話被壓縮、重開之後，助手不掉該記得的事

ⓘ [通知] 狀態：L0、L3、設定來源已實作（2026-12-10）；L1 狀態卡延後（短對話壓縮基準沒有掉規則，見「壓縮基準實測」）。

## 結論

- 記憶放在 app，不放在對話裡。工作目錄的檔案是權威來源，對話只是暫存；對話被壓縮或接不回來，都從工作目錄重建。
- 分四層：L0 系統提示（壓縮也不會掉）、L1 對話本身（壓縮後補一張狀態卡）、L2 續接舊 session、L3 工作目錄裡的長期記憶（MEMORY.md、問答歷史、筆記、逐字稿）。
- 工作規則、助手角色、簡報身分從「第一則使用者訊息」搬到 L0 系統提示；L0 有字數上限，其餘交給工具按需查。
- ACP 只載入 project 層設定（工作目錄的設定），不載入使用者個人的 Claude Code 設定（個人的 CLAUDE.md、hooks），每台電腦的助手表現一致。

## 現況（2026-12-10 查證：app 原始碼與 ACP 套件 0.116.0 原始碼）

| 項目 | 現況 | 會不會掉 |
|---|---|---|
| 開場知識（KNOWLEDGE.md，含工作規則） | 當成第一則使用者訊息送出（engine 的 adapters/acp.mjs 第 167～171 行） | 會：Claude Code 壓縮對話時，第一則訊息會被摘要 |
| 對話壓縮 | Claude Code 在 context 快滿時自動壓縮；ACP 另外在閒置 0.9 小時、對話超過 200K tokens 時先壓縮（idle-compaction.js） | app 沒有宣告 compaction 能力，ACP 改用 tool_call 回報，app 沒有處理 |
| 續接 | 有舊 session 編號而且 agent 支援時送 session/load；失敗就開新的，帶開場知識與最近 10 則問答 | 重開接得回；逐字紀錄存在使用者主目錄的 .claude，不在工作目錄，搬家後接不回 |
| 設定來源 | ACP 預設 settingSources 為 user、project、local（v1/acp-agent.js 第 8415 行） | 使用者個人的 CLAUDE.md、hooks 會在會議中生效 |
| 長期記憶 | 問答歷史、筆記、逐字稿都在工作目錄；deck_search、deck_slide 可查 | 不會掉，但沒有「要長期記住的事」這一類 |

ACP 提供、這次要用的三個能力：

| 能力 | 怎麼用 | 出處 |
|---|---|---|
| 系統提示 | session/new 帶 systemPrompt，mode 用 append：接在 Claude Code 預設系統提示後面 | client-system-prompt.js |
| 壓縮通知 | initialize 宣告 session.compaction，ACP 改送 compaction_update | v1/acp-agent.js 第 2246～2251 行 |
| SDK 選項 | session/new 的 `_meta.claudeCode.options`，排在 ACP 預設值之後，會蓋過 settingSources | v1/acp-agent.js 第 8303、8442 行 |

## 情境：業務經理小芳排練 40 頁的年度簡報

| 時間 | 發生什麼 | 現在 | 改了之後 |
|---|---|---|---|
| 09:00 | 開簡報，助手接上 | 開場知識當第一則訊息 | 工作規則在 L0；第一則只放大綱 |
| 09:40 | 問了 30 題，AI 讀了 25 頁內容，context 快滿 | Claude Code 壓縮；「先用 app 的工具」這類規則可能只剩摘要 | L0 不受影響；app 收到 compaction_update，下一題前面附一張狀態卡 |
| 09:45 | 小芳說「之後回答都控制在三句內」 | 只存在對話裡，壓縮或重開就不見 | AI 用 memory_note 記下，存進 MEMORY.md；畫面列出，小芳可以刪 |
| 隔天 | 重開 app | session/load 接回 | 同左；接不回時新 session 一樣有 L0、MEMORY.md 重點、最近 10 則問答 |
| 下週 | 整個工作目錄搬到新電腦（docs/18） | 舊逐字紀錄不在，從頭開始；「三句內」不見 | 舊逐字紀錄一樣不在，但 MEMORY.md 跟著搬，助手照樣遵守 |

## 四層的設計

| 層 | 放什麼 | 大小 | 誰寫 | 什麼時候送 |
|---|---|---|---|---|
| L0 系統提示 | 工作規則（先用 app 的工具）、助手角色、簡報名稱與頁數、MEMORY.md 的條目 | 上限 4,000 字元；MEMORY.md 超出的部分只列標題，提示用工具查 | app 組出來 | 每次 session/new；續接時不能換，下次新 session 才更新 |
| L1 對話 | 問答本身 | Claude Code 管 | Claude Code | 收到 compaction_update 後，下一題前面附狀態卡：目前第幾頁、什麼模式、還沒回答的問題、MEMORY.md 最近改的條目 |
| L2 續接 | 舊 session 的逐字紀錄 | Claude Code 管 | Claude Code | 已有，不改 |
| L3 長期記憶 | MEMORY.md（要長期記住的事）、問答歷史、筆記、逐字稿、修改紀錄 | MEMORY.md 上限 50 條 | MEMORY.md：AI 經 memory_note 工具、使用者在助手面板；其餘照舊 | 用工具按需查；MEMORY.md 的條目另外放進 L0 |

MEMORY.md 每一條記：內容、來源（第幾題或「使用者手動加」）、時間。只放偏好與已確認的事實（「回答控制在三句內」「第 5 頁的營收數字已經改成 1.2 億」），不放問答內容本身（那在問答歷史）。

## 設定來源

session/new 的 `_meta.claudeCode.options` 帶 `settingSources: ["project"]`：只讀起始目錄（工作目錄或簡報目錄）裡的 .claude 設定，不讀使用者個人的。

## 不變式與證明（實作時寫成測試）

| 保證 | 層 | 證明方式 |
|---|---|---|
| M1 session/new 帶 systemPrompt（append），內含工作規則，長度不超過 4,000 字元；agent 不接受就退回第一則訊息 | 1 | acp-adapter「系統提示」兩項；workspace「系統提示」 |
| M2 第一則使用者訊息不再帶工作規則 | 1 | acp-adapter「系統提示」；workspace「開場知識」 |
| M3 收到 compaction_update 後，下一題附狀態卡；沒壓縮就不附 | — | 延後，還沒實作 |
| M4 session/new 與 session/load 帶 `settingSources: ["project"]` | 1 | acp-adapter「系統提示」；smoke-m6「助手記憶」（刻意拿掉時會失敗）；真的 Claude 實測：預設回出個人 CLAUDE.md 的標題，只給 project 回「沒有」 |
| M5 memory_note 寫進工作目錄的 MEMORY.md，每條有來源與時間；超過 50 條拒絕寫入並說明 | 1 | agents-m4「memory_note」；workspace「MEMORY.md」 |
| M6 MEMORY.md 的條目出現在下一個 session 的系統提示；使用者刪掉的條目不再出現 | 1 | smoke-m6「助手記憶」（刻意不放記憶時會失敗） |
| M7 MEMORY.md 不含 token（沿用 docs/17 的 A1 掃描） | 1 | smoke-start 精靈劇情的掃描範圍已含整個資料目錄 |
| M8 真的 Claude 壓縮之後，仍然先用 app 的工具 | 4 | 人工實測：用真的 Claude 問到觸發壓縮，看壓縮後的第一題有沒有先呼叫 deck_search 或 deck_slide |

## 壓縮基準實測（2026-12-10，真的 Claude，經內附 ACP 0.116.0）

做法：開場知識（7,038 字元，含 5 條工作規則）→ 問 3 題 → 請它逐條列出工作規則 → 送 /compact → 再列一次 → 問「第一步呼叫哪個工具」。A＝規則在第一則使用者訊息（現況）；B＝規則在 systemPrompt append（L0）。各跑 2 次。

| 組 | 壓縮前保留 | 壓縮後保留 | 壓縮後第一步的工具 | 收到 compaction_update | 花費（USD） |
|---|---|---|---|---|---|
| A1 | 5/5 | 5/5（逐字） | deck_slide | 是 | 0.216 |
| A2 | 5/5 | 5/5 | deck_slide | 是 | 0.222 |
| B1 | 5/5 | 5/5（逐字） | deck_slide | 是 | 0.290 |
| B2 | 5/5 | 5/5 | deck_slide | 是 | 0.217 |

ⓘ [通知] 讀法：對話約 3 萬 tokens 時，現況（A）壓縮後也沒有掉規則；這次的資料證明不了 L0 比現況好，只證明 L0 的機制可用（B 的第一則訊息沒有規則，仍然 5/5）。長對話（幾十萬 tokens、大量工具結果）壓縮後會不會掉，沒有測。
ⓘ [通知] 已實測確認：v1 協定在 session/new 帶 `systemPrompt: { mode: "append", content: [文字] }` 可用（initialize 回報的能力只列 override，append 照樣接受）；initialize 宣告 `session.compaction` 後收得到 compaction_update（in_progress、completed）。
ⓘ [通知] 實測樣本：每組 2 次，對話長度只有一種；結論只適用於短對話。

## 還不確定、要實測的

- 長對話（幾十萬 tokens、大量工具結果）壓縮後，工作規則與使用者中途交代的偏好會不會掉：短對話的基準見上一節。
- 續接（session/load）的 session 用的是當初的系統提示；MEMORY.md 新增的條目要等下一個新 session 才進 L0，續接中靠狀態卡補上。

## 決定（2026-12-10 Paul 選定）

| # | 決定 | 為什麼 |
|---|---|---|
| D1 | memory_note 由 AI 直接寫入 MEMORY.md；助手面板列出每一條（內容、來源、時間），使用者可以刪 | 排練或報告中不打斷講者；記錯的條目事後刪掉 |
| D2 | 只載入 project 層設定（settingSources 只有 project） | 每台電腦的助手表現一致；會議中不執行使用者個人的 hooks |
| D3 | 實作前先用真的 Claude 做壓縮基準：壓縮前後各問一次工作規則，記下保留了幾條 | 改完才有對照，知道 L0 是不是真的有改善 |
