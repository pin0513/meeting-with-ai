# 04 資料模型

## 結論

一場會議就是一個資料夾。資料夾裡分兩種檔：**配置**（人可以改）與**資料**（只有引擎寫）。資料裡只有一個檔是事實來源：`events.ndjson`。其他資料檔都能從它重新算出來。

整個資料夾只用相對路徑，可以壓縮後搬到另一台電腦原樣開啟。

## 會議目錄

```
<meetings-root>/<YYYYMMDD-HHmm-slug>/
├─ meeting.yaml              配置：標題、投影片來源、與會者、角色與 AI
├─ MEETING.md                配置：會議 context
├─ overrides/                配置：這場會議對全域定義檔的覆寫
├─ handoff/                  配置：會前匯入或貼上的 handoff
│  ├─ meta.json
│  └─ handoff.md
├─ config.resolved.json      資料：進入 prepare 時凍結的生效值，每個鍵附來源檔
├─ events.ndjson             資料：唯一事實來源
├─ blobs/<sha256>            資料：超過 8 KB 的內容
├─ source/deck.r<N>.html     資料：來源快照，每次載入一份
├─ context/                  資料：會前資料的快照（每份一個檔，context.added 記錄來源與雜湊，見 07）
├─ work/deck.html            資料：工作副本，播放的就是這份
├─ work/outline.json         資料：投影片大綱
├─ notes/<id>.md             資料：每則筆記一個檔
├─ agents/<id>/deck.html     資料：各 AI 的草稿副本
├─ snapshots/<seq>.json      資料：每 500 筆事件一份狀態摘要，加速開啟
├─ checkpoints/<rev>.html    資料：可還原的存檔點
├─ minutes.md                資料：會議記錄
└─ run/engine.lock           資料：單一寫入者的鎖
```

## 配置與資料的分界

| | 配置 | 資料 |
|---|---|---|
| 誰能改 | 人；或經 `config.set` 意圖 | 只有引擎 |
| 改了之後 | 重新驗證，記一筆 `config.changed` | — |
| 例外 | — | `notes/*.md`：人會直接用編輯器改它 |

`notes/*.md` 的例外處理：引擎監看這個資料夾。人在 app 外面改了某則筆記，引擎比對內容雜湊發現不一致，就把改動吸收成一筆 `note.edit`（`actor.via` 為 `file`），筆記多一個版本。不會把人的修改蓋掉。

## 記錄檔格式

- 檔名 `events.ndjson`，一行一筆事實，UTF-8，換行為 LF，鍵的順序固定。
- 單行上限 64 KB。超過 8 KB 的內容（HTML 片段、貼上的 context、長回答、截圖）另存在 `blobs/`，事件只帶雜湊引用。
- 只增不改。每一行帶 `sum` 雜湊鏈（見 [03](03-event-lifecycle.md)）。
- 第一版不分段。

### 當機復原

記錄檔任何「到最後一個完整行為止」的前綴都是合法狀態。重開時：

1. 檢查最後一行是否完整；不完整就截掉。
2. 記一筆 `engine.recovered`。
3. 從最近的 `snapshots/` 加上之後的事件重建狀態。
4. 把落地檔（筆記、工作副本）與重建結果比對，不一致就以重建結果為準重寫。

## 筆記檔

```markdown
---
schema: mwai.note/1
id: n_0002
kind: question
anchor: a_0007
slide: { index: 3, key: risk-detail }
author: { kind: human, id: paul, display: Paul, on_behalf_of: xiaofang }
version: 3
status: open
created_seq: 388
updated_seq: 402
---

這 12 件是同一個原因，還是各自卡住？
```

| 欄位 | 說明 |
|---|---|
| `kind` | `note` 一般筆記、`question` 提問、`reply` 對另一則筆記的回覆、`minutes` 會議記錄的一個條目 |
| `status` | `open` 未處理、`resolved` 已處理、`deferred` 留到會後、`dropped` 不處理 |
| `version` | 每次編修加 1。舊版本的內容在記錄檔裡，不另存檔 |
| `anchor` | 定位點編號，格式見 [05](05-anchor-format.md) |
| `reply_to` | 只有 `reply` 有：回覆的是哪一則筆記 |
| `created_seq`、`updated_seq` | 對應記錄檔的哪一筆 |

完整定義在 `specs/schemas/note-frontmatter.schema.json`，樣板在 `specs/meeting-template/notes/`。

- **回覆是另一則筆記。** AI 或人回答一個提問，是新增一則 `kind: reply`、`reply_to` 指向原提問的筆記。畫面上顯示的「已回答」是推算出來的：一則未處理的提問底下已經有回覆。
- **會議記錄也是筆記。** `kind: minutes` 的條目不產生 `notes/` 下的檔案，而是依序投影成 `minutes.md`。
- **版本切換與還原**：還原是發一筆 `note.revert`，產生新版本，內容等於指定的舊版本。歷史不會被刪除。

## 大綱

`work/outline.json` 在 `prepare` 階段建立，AI 透過工具讀取，不必讀整份 HTML。

| 欄位 | 說明 |
|---|---|
| `profile` | 命中的投影片辨識規則 |
| `slides[].index`、`key`、`title`、`section` | 頁碼、標題雜湊、標題、章節名 |
| `slides[].text_digest` | 這一頁的純文字摘要（不含 base64 圖片） |
| `slides[].source_ref` | 若 HTML 帶有對應到正本的屬性（例如 `data-src`），記在這裡 |

## 驗證指令（實作階段提供）

`mwai verify <meeting>`：從記錄檔把所有落地檔重建到暫存區，逐一與目前的檔案比對，回報不一致的項目。劇情腳本每一步之後自動執行同一項檢查。

## 會議目錄的可攜性

| 規則 | 做法 |
|---|---|
| 不含絕對路徑 | `meeting.yaml` 的來源路徑記成相對於會議目錄的路徑，或原始網址；來源內容已存在 `source/` |
| 搬移後可重開 | 開啟時只需要這個資料夾本身 |
| 搬移後可驗證 | `mwai verify` 的結果與搬移前相同 |

樣板在 `specs/meeting-template/`。
