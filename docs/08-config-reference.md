# 08 設定定義檔、可攜、預先安裝

## 結論

凡是會因人、因會議、因投影片格式而不同的行為，都由定義檔決定。定義檔一共 12 種，app 內的「設定檔地圖」列出每一個檔的位置、是否合法、目前生效的值來自哪一層。

程式碼裡不得有寫死的 selector、prompt 文字、按鈕清單、hotkey、AI 啟動指令、MCP 註冊指令。

## 定義檔總表

格式：YAML 加 JSON Schema 驗證。選 YAML 的原因見 [adr/0005](adr/0005-config-format.md)。預設值在 `specs/config-defaults/`，schema 在 `specs/schemas/config/`。

| 檔案 | 層級 | 決定什麼 |
|---|---|---|
| `app.yaml` | 全域 | 外觀、小助手預設位置、會議根目錄、存檔點間隔、AI 修改的把關政策、未核對的引用怎麼顯示、整份投影片的文字放進開場的門檻、會前摘要要不要顯示、會前資料收哪些種類、支援的最小螢幕與抽屜放不下時的做法 |
| `hotkeys.yaml` | 全域 | 動作對應到按鍵；範圍分全域與 app 內。按鍵用抽象的修飾鍵 `Mod` 書寫，由 `env.<os>.yaml` 對應到各平台的實際按鍵，所以這個檔不分平台 |
| `quick-actions.yaml` | 全域 | 快捷按鈕：標籤、hotkey、prompt 範本、送給哪個角色、是否需要定位點、是否自動建筆記 |
| `anchors.yaml` | 全域 | 定位點的權重與門檻；hot reload 時樹比對沒對到的處理方式 |
| `deck-profiles/<name>.yaml` | 全域 | 投影片辨識規則 |
| `roles/<name>.md` | 全域 | AI 角色 |
| `agents/<name>.yaml` | 全域 | 一個 AI 接法一份：預設模型、各角色用的模型、權限，以及環境檢查與安裝 |
| `extensions.yaml` | 全域 | 啟用哪些擴充、執行順序 |
| `env.<os>.yaml` | 全域，每個平台一份 | 只放平台差異 |
| `meeting.yaml` | 每場會議 | 標題、投影片來源、與會者、角色與 AI |
| `MEETING.md` | 每場會議 | 會議 context |
| `overrides/**` | 每場會議 | 任何全域檔的同名覆寫 |

## 分層與覆寫

```
內建預設（隨 app 發佈） → 全域定義檔 → 會議的 overrides/ → 會議中的變更
```

- 會議中的變更經 `config.set` 意圖，記成 `config.changed` 事實，可以選擇存回會議或存回全域。
- `env.<os>.yaml` 與上述各層正交，只提供平台相關的鍵。

合併規則：

| 情況 | 規則 |
|---|---|
| 物件 | 逐鍵合併，覆寫檔只需要寫要改的鍵 |
| 純量與清單 | 整個取代 |

合併後的結果必須通過同一份 schema。清單整個取代的意思是：這場會議要多加一個快捷按鈕，覆寫檔要寫出完整的按鈕清單。選這個規則的原因是它沒有例外情況，看覆寫檔就知道結果。

哪些東西不是定義檔：會議階段的清單與事件目錄由引擎主定，放在 `specs/schemas/event-catalog.json`，不開放使用者修改（見 [03](03-event-lifecycle.md)）。

進入 `prepare` 階段時，引擎把最終生效值寫成會議目錄裡的 `config.resolved.json`，每個鍵附上來源檔。這場會議就以這份為準，之後重播才能重現。

## 驗證

- 每個定義檔第一行以註解標出對應的 schema。
- 驗證時機：載入時、`config.set` 時、執行驗證指令時。
- 檔案不合法：該檔退回下一層的值，setup 畫面顯示錯在哪一行。有錯誤級的問題時不能離開 setup。
- 缺檔不等於空設定。缺的檔用內建預設，並在設定檔地圖上標示「使用內建預設」。

## 讓使用者知道有哪些檔

| 管道 | 內容 |
|---|---|
| 設定檔地圖（畫板 A10） | 每個檔的路徑、層級、是否合法、是否被這場會議覆寫；可以用編輯器開啟、在檔案管理員顯示 |
| `mwai config where` | 設定目錄的解析順序與實際命中的位置 |
| `mwai config show` | 目前生效值與來源檔 |
| `mwai config validate` | 驗證全部定義檔 |
| `mwai config init` | 把內建預設展開成可編輯的檔案 |

設定檔地圖列出的檔案集合，必須等於引擎實際讀取的集合（invariant I7）。

## 重點定義檔說明

### quick-actions.yaml

每個按鈕的欄位：

| 欄位 | 說明 |
|---|---|
| `id`、`label` | 識別與顯示文字 |
| `hotkey` | 選填 |
| `target_role` | 送給哪個角色 |
| `needs_anchor` | 是否必須先選取元素 |
| `auto_note` | 是否同時建立一則筆記。筆記的 `kind` 一律是 `question`，內文是按鈕標籤、自訂訊息、選取的文字，以「：」相接（空的略過）；有選取時掛在那個定位點，沒有時掛在目前這一頁。會議記錄角色的觸發條件只看 `kind: note`，所以留痕不會多開一輪會議記錄 |
| `prompt_template` | 範本 |

範本可用的變數：選取的文字、頁標題、頁碼、筆記內文、輸入框的自訂訊息。變數的寫法見 `specs/config-defaults/quick-actions.yaml` 開頭的註解。

► [指示] 四個內建按鈕的 `prompt_template` 留給 Paul 親手寫。這四句決定 AI 在會議中怎麼回話。

### deck-profiles

| 欄位 | 說明 |
|---|---|
| `detect` | 用哪些 selector 與數量條件判定這是哪種格式 |
| `slide_selector` | 一頁的邊界 |
| `title_selectors` | 標題在哪個元素，依序嘗試 |
| `nav` | 怎麼跳頁：網址 hash、切換 class、切換 display、捲動、鍵盤事件 |
| `volatile` | 執行期才會變的 class 與樣式屬性。技術驗證 1 之後，這一欄不再是判斷依據：引擎改用實際觀測（見 [06](06-revision-model.md)）。欄位暫時保留，待規格調整 |
| `stable_attrs` | 可以當穩定線索的屬性 |
| `positional_id_patterns` | 依位置編號、不算穩定的 id 樣式 |
| `priority` | 多份規則都命中時，數字大的優先 |

完整欄位見 `specs/schemas/config/deck-profile.schema.json`。

內建 7 份。下表是技術驗證 1 以 198 份實際檔案（177 份投影片、21 份長文件樣本）回測 `detect` 的結果：

| 規則 | 特徵 | 命中份數 |
|---|---|---|
| `stage-hash` | 固定 1280×720 舞台，網址 `#N` | 43 |
| `retro-display` | 一次顯示一頁，沒有 hash，可能有 shadow DOM | 27 |
| `class-toggle` | 切換 class；名稱是參數 | 21 |
| `scroll-snap` | 全螢幕捲動對齊，網址 `#sN` | 18 |
| `marp` | Marp 產出 | 1 |
| `long-scroll` | 沒有分頁的長文件，以標題分節 | 21 |
| `generic` | 接住其餘，退回用 `.slide` 順序加鍵盤事件 | 67 |

ⓘ [通知] 回測修正了 `stage-hash` 的判定條件（原本少寫一層，43 份全部漏判）。修正後仍有 67 份（34%）只命中 `generic`，辨識規則還要再補。回測只驗證了 `detect`，各規則的 `nav`（怎麼跳頁）還沒有回測。

ⓘ [通知] `detect` 不得使用 `class="reveal"`。在盤點到的檔案裡它只是淡入動畫，不是 reveal.js。

### agents

模型的兩個鍵（Paul 於 2026-11-29 決定要明確指定）：

| 鍵 | 內容 | `claude-managed` 的預設值 |
|---|---|---|
| `model` | 這個接法的預設模型。由 app 啟動的接法必須填 | `claude-sonnet-5-5` |
| `model_by_role` | 依角色指定模型；沒有列到的角色用 `model` | `responder`：`claude-haiku-5-5`；`editor`：`claude-sonnet-5-5` |

依據與沒有量測的部分見 [07](07-agent-adapters.md) 的「各角色用的模型」。

每個 AI 接法的定義檔，除了啟動方式，還宣告下列段落：

| 段落 | 內容 |
|---|---|
| `detect` | 怎麼判斷已安裝、已登入 |
| `install` | 安裝步驟；是否需要使用者同意；哪些步驟要人操作 |
| `verify` | 安裝後怎麼確認可用 |
| `wiring` | 只有外部接入的接法有：把本場 MCP server 註冊到該 CLI、會議結束時移除的指令 |
| `fallback` | 缺少時停用哪些功能、給使用者的下一步 |

`wiring` 獨立成一段的原因：註冊指令每家 CLI 不同，寫在引擎裡就違反「不把行為寫死」。

ⓘ [通知] 各家 CLI 的安裝指令與 MCP 註冊指令都沒有查證。預設定義檔的 `install.steps`、`wiring.register`、`wiring.unregister` 目前是待查證的佔位，不是可執行的指令。`specs/config-defaults/` 內共有 37 處待查證，位置由 `npm run validate:specs` 的輸出列出。

## 可攜規則

| 規則 | 做法 | 驗證 |
|---|---|---|
| P1 會議目錄自足、可搬移 | 目錄內只用相對路徑；來源快照存在目錄內 | 搬到不同路徑後重開，重建結果的雜湊相同（S15） |
| P2 設定目錄可重新指定 | 依序取自 `--config-dir`、環境變數 `MWAI_HOME`、作業系統預設位置；定義檔內只用變數與相對路徑 | 絕對路徑搜尋為 0 筆 |
| P3 平台差異集中在一層 | 只有 `env.<os>.yaml` 分平台 | 同一組定義檔在兩個平台都通過 schema |
| P4 不依賴個人環境 | 不依賴 herdr、harness-hud、個人的設定目錄、任何特定 AI CLI | 空白設定目錄加上沒有 AI，執行 S01、S02、S05、S06 |
| P5 執行所需隨 app 發佈 | 引擎用 app 內建的 Node 執行；不需要系統安裝 Node、Python、git | 以只含系統目錄的 `PATH` 啟動 |
| P6 外部依賴自動檢查與安裝，缺了只降級 | 見下一節 | S14 |

定義檔可用的變數：`{home}`、`{configDir}`、`{meetingDir}`。

## 預先安裝（環境檢查）

setup 階段執行。也可以隨時從設定進入。

```mermaid
flowchart LR
  D["detect：檢查是否可用"] -->|可用| OK["就緒"]
  D -->|缺少| C{"能自動安裝嗎"}
  C -->|能| S["顯示完整指令，等使用者同意"]
  S -->|同意| I["install"]
  I --> V["verify"]
  V -->|通過| OK
  V -->|失敗| F["fallback：停用對應功能，顯示下一步"]
  S -->|略過| F
  C -->|不能，例如帳號登入| H["給一個按鈕帶到那一步"]
  H --> F
```

三條規則：

1. 任何外部依賴缺少或安裝失敗，結果只會是「對應功能停用，加上可以執行的下一步」。app 啟動與會議進行不被阻擋。
2. 會改動使用者電腦上其他工具設定的動作，一律先顯示完整指令，同意後才執行。
3. 播放、標記、筆記、追蹤修訂不需要任何外部工具。

畫面見畫板 A2。
