# E2E テスト

ビルドした拡張を Chromium に読み込み、`spec/` の仕様書どおりに動くかを確かめる。GitHub の応答は模擬のもので、実際のネットワークには出ない。PAT も要らない。

## 実行

```sh
npx playwright install chromium   # 初回だけ
npm run test:e2e
```

一部だけ動かすときは、`npm run build` の後に `npx playwright test -g "KG-01"` のように ID で絞り込む。

## 構成

| ファイル                | 内容                                                                           |
| ----------------------- | ------------------------------------------------------------------------------ |
| `watch-cycle.e2e.ts`    | 監視サイクル、検知、アラーム、service worker の起き直し(`spec/02`〜`06`、`09`) |
| `popup.e2e.ts`          | popup の表示と操作(`spec/03`、`07`)                                            |
| `options.e2e.ts`        | 設定画面と PAT(`spec/05`、`08`)                                                |
| `fixed-gaps.e2e.ts`     | 修正した問題が再び起きないこと(`spec/90`)                                      |
| `support/extension.ts`  | 拡張の起動、状態の読み書き、アラームや再起動などの契機                         |
| `support/fakeGithub.ts` | 模擬の GitHub。応答を止める、失敗させることもできる                            |

テスト名の先頭に、確かめる仕様の ID を書く。

## 既知の問題の扱い

`spec/90-known-gaps.md` の問題のうち、修正したものは `fixed-gaps.e2e.ts` で、仕様としたもの(KG-04、KG-11)は `watch-cycle.e2e.ts` で確かめる。KG-09 は、機能を削除したので対象がない。

新しく見つけた不具合をすぐに直さないときは、期待する動作を検証するテストを書き、破れる性質を確かめる直前で `knownGap('KG-nn')` を呼ぶ。今は失敗することの宣言で、一覧では `✘` と表示されるが、全体の結果は成功になる。直すと「Expected to fail, but passed」で失敗するので、`knownGap` の行を消してふつうのテストにし、`spec/` も合わせる。

## 確かめていないこと

- アイコンから開く popup の窓。popup の HTML をタブで開いて代わりにしている。
- 実際の GitHub の応答。模擬の応答は `spec/09-external.md` の前提に従う。
- Chrome が送る起動イベント(`onStartup`)。テスト用に読み込んだ拡張には、起動し直しても届かなかったため、テストから送っている。
