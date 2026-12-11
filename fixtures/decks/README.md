# 樣本投影片

合成的樣本，不含公司的真實報告（docs/10-scenario-spec.md 的「樣本投影片」）。

| 檔案 | 用在 | 特徵 |
|---|---|---|
| `stage-hash-12p.html` | S10、S12、S15 | `#deck .stage > section.slide`，12 頁，第 3 頁有「逾期 12 件」的表格格子；表格註腳後有 `<h2 class="sub">逾期明細</h2>`，是 S10 修改的目標。`stage-hash-12p.r2.html`、`stage-hash-12p.wrong-cell.html` 同樣有這個小標題 |
| `custom-page-class-4p.html` | S16 | 用 `body > .page` 分頁，內建的辨識規則只會認成 `generic` |
| `fit-click-nav-6p.html` | M3B 冒煙、core 對版 | `.slide` 以 class `on` 切換，固定 1280×720 由簡報自己的 script 縮放；點畫面右半邊下一頁、左半邊上一頁；頁碼由 script 填入。重現真簡報試用時的翻頁機制，不含真簡報內容 |
| `demo-explain-2p.html`、`demo-explain-2p.transcript.md` | 示範解說冒煙（`smoke-demo.test.mjs`） | 示範解說專用，2 頁 4 段：同頁換段、往後換頁、講完停下、往回換頁回到上一頁最後一段、框一般文字、框表格格子、重點不在投影片上時不框。測試的預期值從這兩個檔推出來，改內容不用改測試 |
| `fit-click-nav-6p.r2.html` | M3B core 對版 | 上一份的第 2 版：第 3 頁插入一個區塊、第 4 頁表格最前面插入「編號」欄、第 5 頁改一個字 |
