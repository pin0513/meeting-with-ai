# 參與開發

## 開始

```
npm install
npm run verify
npm run app -- <簡報.html>
```

`npm install` 會接好 git hook：`git commit` 之前跑快層 `npm run verify:fast`（25–30 秒），`git push` 之前跑完整的 `npm run verify`（75 秒），沒通過就中止。操作方式見 [packages/shell-electron/README.md](packages/shell-electron/README.md)。

## 先讀哪些

| 你要改 | 先讀 |
|---|---|
| 任何功能 | [docs/02-architecture.md](docs/02-architecture.md)、[docs/03-event-lifecycle.md](docs/03-event-lifecycle.md) |
| 事件、定義檔 | [specs/](specs/) 的 schema，與 [docs/10-scenario-spec.md](docs/10-scenario-spec.md) 的劇情腳本 |
| 畫面 | [design/ui-canvas/](design/ui-canvas/) 的擬稿與 [docs/09-ui-interaction.md](docs/09-ui-interaction.md) |
| 資安相關 | [docs/11-security-invariants-premortem.md](docs/11-security-invariants-premortem.md) |

## 規則

| 規則 | 由誰擋 |
|---|---|
| 快層全過才能提交；完整驗證全過才能推送 | pre-commit、pre-push hook 與 CI |
| 新行為要有會失敗的測試或劇情腳本；新的檢查要拿一個刻意做壞的版本跑過，看到它失敗 | 審查 |
| 文件用正體中文；專有名詞保留英文 | 審查 |
| 文件不寫禁字、不寫絕對路徑 | `npm run verify` 的禁字、絕對路徑檢查 |
| 原始碼、文件、測試資料不放金鑰與權杖 | `npm run verify` 的套件邊界檢查 |

## 提交

- 一個 commit 做一件事，說明寫「改了什麼、為什麼」。
- 對 `main` 開 Pull Request；CI 跑完 verify 才能合併。
