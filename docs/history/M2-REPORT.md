# M2 播放與標記：完成報告（2026-12-07）

## 結論

1. **S01、S02、S06、S13 在無視窗外殼 4 份全部通過**（`npm run scenario:m2`：16、6、7、9 步）。
2. **視窗開得起來**：`npm run app -- <簡報.html>` 開出 Electron 視窗，可以翻頁、點選元素標記、寫筆記，全部寫進會議的 `events.ndjson`。用真的鍵盤與滑鼠事件操作的冒煙測試 2 份通過（stage-hash 樣本、長文件加 shadow DOM 樣本）。
3. `npm run verify` 7 項全過（測試 60 項，通過 60），`npm run canvas:check` 27 張畫板相同。提交前檢查每次都跑 Electron 冒煙測試。

```
提交  638675b  無視窗外殼：S01 S02 S06 S13 通過
      77320ef  Electron 外殼與冒煙測試
      89dca24  Electron 45.6.1、shadow DOM 冒煙、附屬檔與目錄逃逸檢查、人工檢查表
測試  M1 既有  42  ██████████████████████████████████████████
      M2 新增  18  ██████████████████   （core 9、劇情 4、做壞的劇情 3、冒煙 2）
```

## 一行指令（在 repo 根目錄）

```sh
git checkout feat/m2-playback && npm install && npm run app -- <你的簡報.html> --people 小芳,阿哲
```

會議存在 使用者家目錄下的 `MeetingWithAI/meetings/<日期-時間-名稱>/`（M2 當時的位置；docs/18 起改成每份簡報一個工作資料夾）。操作方式見 `packages/shell-electron/README.md`。

用樣本實跑（從 repo 以外的目錄下指令，確認相對路徑以下指令的目錄為準）：

```
npm --prefix <repo> run app -- deck/stage-hash-12p.html --people 小芳,阿哲 --home home --smoke out.json
→ 結束碼 0；loaded 第 1 頁 → navigate 第 3 頁（頁面與引擎一致）→ mark 1 個 → note 1 則
```

## 證明層對照

| # | 保證 | 層 | 執行它的地方 |
|---|---|---|---|
| 1 | S01、S02、S06、S13 在無視窗外殼通過 | 1 | `packages/scenario-runner/test/acceptance-m2.test.mjs` |
| 2 | 執行器會擋：3 份做壞的劇情在預期的那一步失敗 | 1 | 同上 |
| 3 | 視窗啟動、載入、翻頁、標記、筆記、結束；記錄檔事實序列與內容、schema、雜湊鏈 | 1 | `packages/shell-electron/test/smoke.test.mjs` |
| 4 | 投影片頁面真的翻到第 3 頁（live DOM，不是靜態檔） | 1 | 同上 |
| 5 | 被標記元素與側欄的實際外框不相交 | 1 | 同上 |
| 6 | shadow DOM、長文件的節、表格座標的定位點；重新綁定過門檻、刪掉或重複時不自動綁定 | 1 | `packages/core/test/m2.test.mjs` |
| 7 | 版面：側欄、抽屜、時間軸都推開投影片；浮動蓋上去的版面會被判出相交 | 1 | 同上 |
| 8 | I1 來源檔不被改、I3 記錄檔完整、I5 落地檔等於重建結果 | 1 | 執行器每一步自動檢查；冒煙測試另驗一次 |
| 9 | 附屬檔只能從簡報目錄讀（`..%2f` 回 403） | 1 | 冒煙測試；拿掉防護時同一請求讀到外部檔案（200） |
| 10 | I6：core、engine、scenario-runner 不 import Electron 或外殼 | 2 | `tools/check-boundaries.mjs`（verify 的 boundary）；這次注入 3 筆違規全被擋 |
| 11 | 新測試在每次提交前執行 | 2 | `.githooks/pre-commit` → `npm run verify` |
| 12 | 選單按鍵來自 `hotkeys.yaml` | 3 | 只有程式碼，沒有測試 |
| 13 | H1 到 H9（你的簡報、縮放、投影機、輸入法、視覺） | 4 | `packages/shell-electron/README.md` 的人工檢查表 |

比例：第 1 層 9、第 2 層 2、第 3 層 1、第 4 層 1 條（內含 9 個人工項目）。以人工項目逐項計算時第 4 層是 9，**不是倒金字塔**。可以升級的：H4 選單接線（用 Menu API 觸發並檢查畫面狀態）、H2 縮放（量 scrollWidth 與視窗寬度）、H5 圖釘位置（page-agent 回報圖釘與元素外框）。

另：「冒煙測試會擋」是我刻意讓 page-agent 不送出點選、看到測試失敗後還原，只做了一次，沒有留成常駐測試。

## 執行過的指令與輸出摘要

| 指令 | 結果 |
|---|---|
| 寫實作前 `node --test …/acceptance-m2.test.mjs` | 4 份全部失敗（紅燈），例：`load: unchanged、same_as 還沒有實作` |
| `npm run scenario:m2` | 4 份通過：s01 16 步、s02 6 步、s06 7 步、s13 9 步 |
| `npm run verify` | 7 項全過；測試 60 項，通過 60，失敗 0 |
| `npm run canvas:check` | 27 張畫板與基準圖相同 |
| `npm run app:smoke` | 2 份通過（Electron 45.6.1） |
| `node tools/check-boundaries.mjs --root <注入違規的複本>` | 結束碼 1，3 筆（2 筆 I6、1 筆 core） |
| `npm audit` | 升級前 Electron 33.4.11 有 high；升到 45.6.1 後剩 5 個 low（katex，來自既有的 mermaid-cli） |

S13 重新綁定的實際分數：3 個標記 score 1.0，margin 0.75 到 0.91（門檻 0.85／0.05，出處 `specs/config-defaults/anchors.yaml`）。

## 規格之間的不一致（沒有改規格，只列出）

| # | 位置 | 內容 | 這次怎麼處理 |
|---|---|---|---|
| 1 | `docs/12` 里程碑表 | M2 完成條件要 S06（時間軸）與 S13（套用修改、重新載入後重新綁定），但時間軸與 hot reload 列在 M3 的內容 | 引擎做了最小版的 note.revert、deck.reload 重新綁定；時間軸只有無視窗的畫面模型，視窗沒有做 |
| 2 | `docs/11` 與 S02 | I4 的定義是「自動綁定要過分數門檻與領先差距」；S02 把 I4 放在「不遮蔽」的檢查旁邊，`docs/09` 又說 S02 驗的是不遮蔽 | I4 依 `docs/11` 實作（標記綁在唯一元素、自動綁定過門檻）；不遮蔽由 `not_intersecting` 檢查 |
| 3 | `deck.reloaded` 的 schema | 沒有新快照的雜湊、頁數、辨識規則 | 讀模型取同一批先寫的 `deck.source.changed` 的雜湊；reload 後的頁數沒有更新 |
| 4 | `anchor.schema.json` 的 `css_path` | 說「相對於 scope」，但 scope 是節時，節不是元素 | 改成相對於 `sections.root`（例如 main）；寫在 `packages/core/src/anchor.mjs` 開頭 |
| 5 | M1 的樣本 `stage-hash-12p.html` | 12 頁包在同一個 `.stage` 裡、沒有 `.active`；S01 的 `#deck > .stage.active > section.slide` 要剛好 1 個，辨識規則的註解也說每頁一個 `.stage` | 改的是樣本（不是規格）：每頁一個 `.stage`、第一頁 `active`、加上真的翻頁 script |

M1 回報的 3 處規格不一致：repo 裡找不到那份清單（`INVESTIGATION.md` 沒有列），無法逐條確認；這次沒有遇到被擋住的情況。

## 沒驗證、不確定、做不到的地方

| 項目 | 狀態 |
|---|---|
| 你自己的簡報 | **沒有試過**。7 份辨識規則的翻頁設定都標著 TODO-VERIFY；辨識不出分頁時（只有 1 頁）app 不攔截按鍵，交給簡報自己翻 |
| 固定尺寸簡報的縮放 | 沒有做。1280 寬的舞台在 1120 寬的投影片區域會被裁掉右邊 |
| 小助手的形式 | 與 `docs/09` 不同：是推開投影片的側欄，不是浮動可拖曳的視窗（理由見 `packages/shell-electron/README.md`） |
| 時間軸、重新載入、修改 | 視窗沒有介面；只在引擎與無視窗外殼可用 |
| 無視窗外殼的「不相交」 | 是版面模型的判斷（面板與投影片區域不相交、定位點解析得到），不是像素；像素只在冒煙測試量了 2 份樣本各 1 個元素 |
| 無視窗外殼的 dom 檢查 | 對工作副本的靜態 DOM，不執行簡報的 script；樣式只看行內 style，不是計算後的值 |
| 圖釘 | 冒煙測試只確認覆蓋層存在，沒有驗圖釘的數量與位置 |
| 翻頁 100 毫秒 | 無視窗外殼量實際耗時；視窗外殼沒有量 |
| AI | 視窗外殼不接 AI。S01 的 kickoff 用手寫的 mock 卡帶，不是對真實 AI 錄的 |
| 網址來源 | 視窗外殼有實作，沒有測（這次不對外連線）；投影片頁面自己的網路請求沒有擋，與 S01「不再對外連線」不同 |
| 冒煙測試的環境 | 需要 macOS 的圖形環境；沒有螢幕的 CI 或 ssh 會失敗。隱藏視窗截不到圖 |
| 提交前檢查變慢 | 每次提交多開兩次隱藏的 Electron 視窗（約 3 到 14 秒；第一次啟動新版執行檔較慢） |
