# 09 外部への前提

この文書は、GitHub と Chrome の動作のうち、この仕様書のほかの部分が前提とするものを定める。後半で、最新版の確認を定める。記法は [00-overview.md](00-overview.md) に従う。

形式検証では、前提(`A`)を環境のモデルの制約として扱う。前提が崩れると、「条件つき成立」とした性質は保証されない。

## 1. GitHub

<a id="ex-a01"></a>

### EX-A01 検索の結果

検索 `repoQuery(repos, T, target)` は、`repos` のどれかに属し、open で、`updatedAt > T` で、種類が `target` である項目を最大 100 件返す。返す項目は `null` ではなく、`id` とリポジトリの情報を持つ。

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

更新は、すぐ検索結果に現れる。【推測】

- 反映が遅れ、その間に基準時刻が更新時刻を追い越すと、[KG-03](90-known-gaps.md#kg-03) と同じ形で漏れる。

<a id="ex-a05"></a>

### EX-A05 ID による問い合わせ

`nodes(ids:)` は、渡した ID ごとに項目を返す。項目が削除された場合や見えなくなった場合は、その位置に `null` を返し、`errors` を付ける。【推測】

- `null` でも `errors` でも、サイクルは WC-T12 で失敗する([KG-05](90-known-gaps.md#kg-05))。

<a id="ex-a06"></a>

### EX-A06 GraphQL の失敗

応答に `errors` があるか、HTTP の状態が失敗を示すとき、問い合わせは例外になる。`errors` と一緒に一部のデータが返っても、データは使われない。

- `errors` で例外になることは、`@octokit/graphql` 9 系のコードで確かめた。
- 時間切れは設定していない。応答が返らない場合の打ち切りは、Chrome の動作による([EX-A09](#ex-a09))。
- **根拠**: `src/background/watchCycle.ts:153-159`(createGithubClient)

## 2. Chrome

<a id="ex-a07"></a>

### EX-A07 保存領域の 1 操作は分割できない

`chrome.storage` の 1 回の `get` は、ある 1 時点の値を返す。1 回の `set` は、渡したすべてのキーを同時に書く。複数の操作をまとめて排他する手段は使っていない。【推測】

<a id="ex-a08"></a>

### EX-A08 保存は成功する

`chrome.storage` の書き込みは成功する。

- コードは、書き込みの失敗(`chrome.runtime.lastError`)を調べない。WC-T13 の書き込みだけが失敗すると、通知が保存されないまま WC-T15 で基準時刻が進み、その間の更新は通知されない([KG-22](90-known-gaps.md#kg-22))。
- **根拠**: `src/background/runtimeStorage.ts:52-56`(saveLocalRuntimeStorage)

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

端末の時計は戻らず、GitHub の時計と合っている。

- 端末の時計が進んでいると、`D` が GitHub の時刻より先になり、その差の間の更新が次回の検索範囲から外れる。
- 遅れている場合は、同じ更新を 2 回検知することがある。ID で統合されるため通知は重複しないが、間に既読にしていれば再び通知される。

<a id="ex-a12"></a>

### EX-A12 設定の変更通知

`chrome.storage.sync` の値が変わると、変わったキーの一覧が、開いている popup と SW の両方に届く。ほかの端末からの同期による変更でも届く。【推測】

<a id="ex-a13"></a>

### EX-A13 ワークフローの実行結果

GitHub REST API の実行一覧は新しい順に並び、先頭が最新の実行である。【推測】詳しくは `06-workflows.md` の WF-D04 で定める。

<a id="ex-a14"></a>

### EX-A14 popup を閉じたときの動作

popup を閉じるとページごと破棄され、React の後始末([NS-T02](03-notification-store.md#ns-t02))は実行されない。

- 【実行】ビルドした拡張の popup のページを Chromium のタブで開いて閉じ、既読の通知と既読 ID が残ることを確かめた。
- 既読 ID は [NS-T03](03-notification-store.md#ns-t03) がその場で保存するため、閉じても残る。

## 3. 最新版の確認

<a id="ex-d01"></a>

### EX-D01 最新版の取得 `fetchLatest()`

このリポジトリの最新リリースを REST API で取得し、タグ名の先頭の `v` または `V` を除いた文字列を返す。PAT は使わない。通信の失敗、HTTP の失敗、タグ名がない場合は `none` を返し、例外にはしない。

- **根拠**: `src/shared/releaseCheck.ts:33-52`(fetchLatestReleaseVersion)

<a id="ex-d02"></a>

### EX-D02 版の比較 `isNewer(latest, current)`

`-` または `+` より後ろを除き、`.` で区切った先頭の 3 つを整数として左から比べる。`latest` が大きければ真、等しければ偽である。欠けた部分と数でない部分は 0 とする。

- popup は、保存された版が `isNewer` で現在の版より新しいときに、更新の案内を出す。
- **根拠**: `src/shared/releaseCheck.ts:62-84`(isNewerVersion)、`src/popup/App.tsx:358-366`

<a id="ex-t01"></a>

### EX-T01 最新版の確認

- **契機**: SW の起動(起き直すたび)
- **事前条件**: `local.latestReleaseVersion = none ∧ local.latestReleaseCheckedAt = none`
- **事後条件**: `local.latestReleaseVersion' = fetchLatest()`、`local.latestReleaseCheckedAt' = now`
- **不変**: ほかすべて。事前条件が成り立たなければ、通信もせず何も変えない
- **既知の問題**: `local.latestReleaseCheckedAt` を消す処理がないため、確認は一度しか行われない。最初の確認に失敗した場合も、二度と確認しない([KG-09](90-known-gaps.md#kg-09))
- **根拠**: `src/background/releaseCheck.ts:13-26`(checkLatestReleaseOnce)、`src/background/index.ts:16`

<a id="ex-i01"></a>

### EX-I01 確認は高々一度である

`local.latestReleaseCheckedAt ≠ none` になった後、`local.latestReleaseVersion` は変わらない。

- **判定**: 成立。これは期待される動作ではなく、KG-09 の内容を性質として書いたものである
