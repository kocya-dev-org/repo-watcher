# 09 外部への前提

この文書は、GitHub と Chrome の動作のうち、この仕様書のほかの部分が前提とするものを定める。後半で、最新版の確認を定める。記法は [00-overview.md](00-overview.md) に従う。

形式検証では、前提(`A`)を環境のモデルの制約として扱う。前提が崩れると、「条件つき成立」とした性質は保証されない。

## 1. GitHub

<a id="ex-a01"></a>

### EX-A01 検索の結果

検索 `repoQuery(repos, T, target)` は、`repos` のどれかに属し、open で、`updatedAt > T` で、種類が `target` である項目を最大 100 件返す。100 件に絞るのは仕様である([KG-04](90-known-gaps.md#kg-04))。返す項目は `null` ではなく、`id` とリポジトリの情報を持つ。

- 複数の `repo:` を並べると「どれか」の意味になることは【推測】である。
- コードは `null` の項目を検査しない。含まれていれば WC-T10 で例外になり、サイクルが失敗する。
- 見えないリポジトリが混じる場合、REST の検索は、一部だけ見えないときは黙って除き、全部見えないときは 422 を返す【文書】。拡張が使う GraphQL の検索が同じかは【推測】である。
- 参考: [REST API endpoints for search](https://docs.github.com/en/rest/search/search)

<a id="ex-a02"></a>

### EX-A02 時刻の関係

`n.createdAt ≤ n.updatedAt` であり、GitHub の時刻は秒精度である。【推測】

<a id="ex-a03"></a>

### EX-A03 更新の反映

コメントの追加、編集、レビュー、状態の変更は、項目の `updatedAt` をその時刻に進める。【推測】

- 進めない変化があれば、その変化は検知されない。

<a id="ex-a04"></a>

### EX-A04 検索への反映の速さ

更新は、60 秒以内に検索結果に現れる。【推測】

- 続けて行う検索の範囲を 60 秒重ねることで、この遅れを吸収する([DT-D15](02-detection.md#dt-d15))。60 秒より遅れると、その更新は漏れることがある。

<a id="ex-a05"></a>

### EX-A05 ID による問い合わせ

`nodes(ids:)` は、渡した ID ごとに項目を返す。項目が削除された場合や見えなくなった場合は、その位置に `null` を返し、`type` が `NOT_FOUND` のエラーを `errors` に付ける。【推測】

| 応答                                                                                               | 扱い                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `null` で、エラーがない                                                                            | close 済みと同じ                                                                                                                                                                                   |
| `errors` がすべて個々の項目のもので、`type = NOT_FOUND`                                            | close 済みと同じ                                                                                                                                                                                   |
| `errors` がすべて個々の項目のもので、`type` がほかの値。項目の一部の値だけを取得できない場合も含む | 状態の問い合わせでは、状態を確認できなかったものとし、通知をそのまま残す([NS-D11](03-notification-store.md#ns-d11))。レビュースレッドの問い合わせでは、[WC-T10](04-watch-cycle.md#wc-t10) のとおり |
| 項目を特定できないエラーがある、または `data.nodes` がない                                         | 問い合わせの失敗([EX-A06](#ex-a06))                                                                                                                                                                |

- **根拠**: `src/background/watchCycle.ts:193-220`(queryNodes)

<a id="ex-a06"></a>

### EX-A06 GraphQL の失敗

応答に `errors` があるか、HTTP の状態が失敗を示すとき、問い合わせは例外になる。検索では、`errors` と一緒に一部のデータが返っても、データは使われない。`nodes(ids:)` の問い合わせでは、[EX-A05](#ex-a05) の表のとおり使う。

- `errors` で例外になることは、`@octokit/graphql` 9 系のコードで確かめた。
- 時間切れは設定していない。応答が返らない場合の打ち切りは、Chrome の動作による([EX-A09](#ex-a09))。
- **根拠**: `src/background/watchCycle.ts:142-154`(createGithubClient)

## 2. Chrome

<a id="ex-a07"></a>

### EX-A07 保存領域の 1 操作は分割できない

`chrome.storage` の 1 回の `get` は、ある 1 時点の値を返す。1 回の `set` は、渡したすべてのキーを同時に書く。書き込みに失敗した場合は、どのキーも変わらない。【推測】

- 複数の操作をまとめて排他するには、ロック([EX-A15](#ex-a15))を使う。

<a id="ex-a08"></a>

### EX-A08 保存の失敗は知らされる

`chrome.storage` の読み書きに失敗すると、`chrome.runtime.lastError` が設定される【文書】。拡張はこれを調べ、呼び出し元の処理を失敗させる。

- 例外は、popup での一時停止の切り替え([PU-T13](07-popup.md#pu-t13))、画面の表示だけに使う読み取り([PU-T02](07-popup.md#pu-t02)、[OP-T04](08-options.md#op-t04))、最新版の確認([EX-T01](#ex-t01))である。これらは失敗を調べない。
- **根拠**: `src/shared/chromeStorage.ts:15-26`(getStorage)、`:36-47`(setStorage)

<a id="ex-a09"></a>

### EX-A09 SW の寿命

SW は同時に 1 つだけ動く。Chrome は SW をいつでも止めることがあり、止まるとメモリ上の値は消える。イベントが届くと起き直す。

- 止まる条件は、30 秒間何も起きない、1 つの処理が 5 分を超える、`fetch` の応答が 30 秒を超えて届かない、のどれかである【文書】。
- 同時に 1 つだけであることは【推測】である。
- 参考: [The extension service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

<a id="ex-a10"></a>

### EX-A10 アラーム

- 周期だけを指定したアラームは、作ってから 1 周期後に最初に発火する【文書】。
- 同じ名前のアラームを作ると、前のものと置き換わる【文書】。
- 既定では、ブラウザを再起動しても残り、拡張の更新で消える【文書】。更新時は `onInstalled` で作り直す([WC-T01](04-watch-cycle.md#wc-t01))。
- 端末の休止中に過ぎた発火は、復帰後に 1 回だけ起きる【文書】。
- 発火は遅れることがある【文書】。
- 参考: [chrome.alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms)

<a id="ex-a11"></a>

### EX-A11 端末の時計

端末の時計は、1 回の監視サイクルの中では戻らない。

- GitHub の時計とずれていてもよい。基準時刻は GitHub の時計に換算する([EX-D03](#ex-d03))。
- 例外は、`local.lastCheckedAt = none` のときの「今日の 0:00」で、端末の時計と時間帯で決まる。

<a id="ex-a12"></a>

### EX-A12 設定の変更通知

`chrome.storage.sync` の値が変わると、変わったキーの一覧が、開いている popup と SW の両方に届く。ほかの端末からの同期による変更でも届く。【推測】

<a id="ex-a13"></a>

### EX-A13 ワークフローの実行結果

GitHub REST API の実行一覧は新しい順に並び、先頭が最新の実行である。【推測】詳しくは `06-workflows.md` の WF-D04 で定める。

<a id="ex-a14"></a>

### EX-A14 popup を閉じたときの動作

popup を閉じるとページごと破棄され、React の後始末は実行されない。background との接続(`chrome.runtime.connect`)は切れ、background に `onDisconnect` が届く。SW が止まったときは、popup に `onDisconnect` が届く。

- 【実行】ビルドした拡張の popup のページを Chromium のタブで開いて閉じ、background が既読の通知を取り除くこと、SW を止めた後も popup がつなぎ直して同じ動作をすることを確かめた。アイコンから開く popup の窓では確かめていない。
- 既読 ID は [NS-T03](03-notification-store.md#ns-t03) がその場で保存するため、保存が終わっていれば、閉じても残る。保存は popup の中で行い、ほかの処理が[ロック](01-state.md#st-d08)を取っていれば待つので、押した直後に閉じると残らないことがある。

<a id="ex-a15"></a>

### EX-A15 ロック

Web Locks API(`navigator.locks`)のロックは、同じ拡張の SW、popup、設定画面で共有される。同じ名前のロックは同時に 1 つの処理だけが持ち、持っているページや SW が終わると解放される。【文書】

- 参考: [Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)

## 3. 時計の換算

<a id="ex-d03"></a>

### EX-D03 GitHub の時計への換算 `toServerTime(t)`

`t` は、検索を送る直前に端末の時計で測った時刻である。検索の応答ごとに、`Date` ヘッダーの時刻から受信した端末の時刻を引いた差を求め、その最大を `offset`、`Date` ヘッダーの時刻の最小を `first` とする。

`toServerTime(t) = min(t + offset, first)`。どの応答にも `Date` ヘッダーがなければ、`toServerTime(t) = t` とする。

- `Date` ヘッダーは秒未満が切り捨てられ、応答が届くまでの時間も含まないので、差は実際のずれ以下になる。このため、換算した時刻は実際の GitHub の時刻より遅くならない。検索の範囲は広がる側にだけずれる。
- 検索の応答を待つ間に端末の時計が変わると、`offset` は正しくない。戻された場合は `offset` が大きくなりすぎるので、`first` を上限にする。進められた場合は時刻が早まり、検索の範囲が広がるだけである。
- 前提として、`Date` ヘッダーの時計と、項目の更新時刻の時計は同じとする。【推測】
- **根拠**: `src/background/serverClock.ts:29-46`(createServerClock)、`src/background/watchCycle.ts:142-154`(createGithubClient)

## 4. 最新版の確認

最新版の確認をインストール後に一度しか行わないのは、仕様である。Chrome 拡張は自動で更新されるため、最新版かを確認し続ける必要がない([KG-09](90-known-gaps.md#kg-09) の決定)。

<a id="ex-d01"></a>

### EX-D01 最新版の取得 `fetchLatest()`

このリポジトリの最新リリースを REST API で取得し、タグ名の先頭の `v` または `V` を除いた文字列を返す。PAT は使わない。通信の失敗、HTTP の失敗、タグ名がない場合は `none` を返し、例外にはしない。

- **根拠**: `src/shared/releaseCheck.ts:33-52`(fetchLatestReleaseVersion)

<a id="ex-d02"></a>

### EX-D02 版の比較 `isNewer(latest, current)`

`-` または `+` より後ろを除き、`.` で区切った先頭の 3 つを整数として左から比べる。`latest` が大きければ真、等しければ偽である。欠けた部分と数でない部分は 0 とする。

- popup は、保存された版が `isNewer` で現在の版より新しいときに、更新の案内を出す。
- **根拠**: `src/shared/releaseCheck.ts:62-84`(isNewerVersion)、`src/popup/App.tsx:329-337`

<a id="ex-t01"></a>

### EX-T01 最新版の確認

- **契機**: SW の起動(起き直すたび)
- **事前条件**: `local.latestReleaseVersion = none ∧ local.latestReleaseCheckedAt = none`
- **事後条件**: `local.latestReleaseVersion' = fetchLatest()`、`local.latestReleaseCheckedAt' = now`
- **不変**: ほかすべて。事前条件が成り立たなければ、通信もせず何も変えない
- **補足**: `local.latestReleaseCheckedAt` を消す処理はない。最初の確認に失敗した場合も、確認し直さない
- **根拠**: `src/background/releaseCheck.ts:13-26`(checkLatestReleaseOnce)、`src/background/index.ts:19`

<a id="ex-i01"></a>

### EX-I01 確認は高々一度である

`local.latestReleaseCheckedAt ≠ none` になった後、`local.latestReleaseVersion` は変わらない。

- **判定**: 成立
