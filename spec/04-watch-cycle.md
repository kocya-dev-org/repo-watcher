# 04 監視サイクル

この文書は、background が起こす状態遷移を定める。監視サイクルの契機、手順、失敗、並行性を対象とする。判定と計算の関数は [02-detection.md](02-detection.md) と [03-notification-store.md](03-notification-store.md) を参照する。記法は [00-overview.md](00-overview.md) に従う。

## 1. 定義

<a id="wc-d01"></a>

### WC-D01 秒精度の時刻

`sec(t)` は `t` のミリ秒を切り捨てた時刻である。基準時刻 `T` と検知時刻 `D` は、どちらも秒精度で扱う。

- **根拠**: `src/background/watchCycle.ts:353-355`(toUtcIsoSeconds)

<a id="wc-d02"></a>

### WC-D02 サイクルの段階

`bg.cycle` は、`idle` か、次の段階と作業用の値(`ctx`)の組である。

| 段階       | 次に起きる遷移    | この段階までに決まる `ctx` の値 |
| ---------- | ----------------- | ------------------------------- |
| `settings` | [WC-T05](#wc-t05) | なし                            |
| `baseline` | [WC-T07](#wc-t07) | `settings`(設定の写し)、`pat`   |
| `viewer`   | [WC-T08](#wc-t08) | `T`                             |
| `fetch`    | [WC-T09](#wc-t09) | `viewer`                        |
| `detect`   | [WC-T10](#wc-t10) | `nodes`、`runs`、`D`            |
| `merge`    | [WC-T11](#wc-t11) | `detected`                      |
| `status`   | [WC-T12](#wc-t12) | `merged`                        |
| `save`     | [WC-T13](#wc-t13) | `settled`、`count`              |
| `badge`    | [WC-T14](#wc-t14) | 同上                            |
| `commit`   | [WC-T15](#wc-t15) | 同上                            |

```text
idle → settings → baseline → viewer → fetch → detect → merge → status → save → badge → commit → idle
          │           └────────┴────────┴───────┴──────────────┴── 失敗(WC-T16)→ idle
          └── 設定不足(skipped)→ idle
```

- どの段階からも、SW の停止([WC-T17](#wc-t17))で `idle` に戻る。
- **根拠**: `src/background/watchCycle.ts:595-651`(runWatchCycle)

<a id="wc-d03"></a>

### WC-D03 サイクルの結果

| 結果           | 意味                         | popup への応答                                   |
| -------------- | ---------------------------- | ------------------------------------------------ |
| `completed`    | 最後まで終わった             | `{ ok: 真 }`                                     |
| `skipped(msg)` | 設定が足りず、何もしなかった | `{ ok: 偽, errorMessage: msg }`                  |
| 失敗(例外)     | 途中で失敗した               | `{ ok: 偽, errorMessage: 伏せ字にした例外の文 }` |

- 型には `paused` もあるが、返す処理はない。
- 伏せ字の規則は `redactSensitiveText` による。トークンらしき文字列を `[REDACTED]` に替える。
- **根拠**: `src/background/watchCycle.ts:77-87`(WatchCycleResult)、`:193-200`(toErrorMessage)、`src/background/eventListeners.ts:67-94`、`src/background/security.ts:180-193`(redactSensitiveText)

## 2. サイクルの外の遷移

<a id="wc-t01"></a>

### WC-T01 アラームの設定

- **契機**: 拡張のインストールまたは更新(`onInstalled`)、または [WC-T04](#wc-t04)
- **事前条件**: なし
- **事後条件**: `chrome.alarm' = { periodInMinutes: max(MIN_INTERVAL, sync.intervalMinutes) }`。最初の発火は、設定した時点から 1 周期後である([EX-A10](09-external.md#ex-a10))
- **不変**: ほかすべて。監視サイクルは始まらない
- **補足**: 設定の読み取り、アラームの消去、作成は別々のステップである。消去と作成の間に SW が止まると、アラームがない状態が残りうる。
- **根拠**: `src/background/watchCycle.ts:675-686`(setupAlarms)、`src/background/eventListeners.ts:21-23`

<a id="wc-t02"></a>

### WC-T02 SW の起動処理

- **契機**: SW の起動(ブラウザの起動時だけでなく、停止から起き直すたび)、または `sync.notifyDraftPr` の変更
- **事前条件**: なし。監視サイクルの実行中でも起きる
- **事後条件**: `local` を読み、次に `sync` を読んだ後、次のとおりにする
  - `N₁` を、`sync.autoRemoveExpired` が真なら `expire(local.notifications, now, sync.expiredRetentionDays)`、偽なら `local.notifications` とする
  - `c = badge(N₁, local.readNotificationIds, local.workflowRuns, sync)` とする
  - `#N₁ ≠ #local.notifications` なら、`local.notifications' = N₁`、`local.badgeCount' = c`
  - そうでなく `c ≠ local.badgeCount` なら、`local.badgeCount' = c`
  - どの場合も `chrome.badgeText' = badgeText(c)`
- **不変**: ほかすべて。`local.readNotificationIds` は変わらないため、消した通知の ID が残りうる([ST-I06](01-state.md#st-i06))
- **補足 1**: SW の起動時には、これと並行して最新版の確認([EX-T01](09-external.md#ex-t01))も始まる。
- **補足 2**: ブラウザの起動時には、PAT の再暗号化も並行して始まる。`05-credentials.md` で定める。
- **根拠**: `src/background/watchCycle.ts:691-711`(restoreBadge)、`src/background/index.ts:13-16`、`src/background/eventListeners.ts:41-43`

<a id="wc-t03"></a>

### WC-T03 アラームの発火

- **契機**: 名前が `repo-watcher-watch` のアラームが発火した
- **事前条件**: なし
- **事後条件**: `sync.isWatchPaused` を読み、
  - 真なら何もしない。アラームは残る
  - 偽で `bg.cycle = idle` なら `bg.cycle' = settings`
  - 偽で `bg.cycle ≠ idle` なら、実行中のサイクルの結果を待つだけで、新しいサイクルは始めない
- **不変**: ほかすべて
- **補足**: 一時停止は、読み取った時点の値で判断する。サイクルが始まった後に一時停止しても、そのサイクルは最後まで進む。
- **根拠**: `src/background/eventListeners.ts:47-64`、`src/background/watchCycle.ts:321-324`(isScheduledWatchPaused)、`:660-668`(runWatchCycleOnce)

<a id="wc-t04"></a>

### WC-T04 設定の変更への反応

- **契機**: `chrome.storage.sync` の変更通知。ほかの端末からの同期を含む([EX-A12](09-external.md#ex-a12))
- **事前条件**: なし
- **事後条件**:

| 変わった変数                                               | 起きる遷移        |
| ---------------------------------------------------------- | ----------------- |
| `sync.intervalMinutes`、`sync.repos`、`sync.isWatchPaused` | [WC-T01](#wc-t01) |
| `sync.notifyDraftPr`                                       | [WC-T02](#wc-t02) |
| そのほか                                                   | なし              |

- **不変**: ほかすべて。実行中のサイクルは、開始時に読んだ設定を使い続ける
- **補足**: アラームを作り直すと周期も始めから数え直す。一時停止の切り替えだけでも、次の監視は 1 周期後になる。
- **既知の問題**: `sync.notifyIssues` と `sync.notifyAssignedIssuesOnly` を変えても、background はバッジを計算し直さない([KG-10](90-known-gaps.md#kg-10))。
- **根拠**: `src/background/eventListeners.ts:33-44`

<a id="wc-t06"></a>

### WC-T06 手動更新の要求

- **契機**: popup から `refresh-watch-cycle` のメッセージが届いた
- **事前条件**: なし。`sync.isWatchPaused` は調べない
- **事後条件**: `bg.cycle = idle` なら `bg.cycle' = settings`。そうでなければ、実行中のサイクルに相乗りする。どちらの場合も、サイクルが終わると [WC-D03](#wc-d03) の応答を返す
- **不変**: ほかすべて
- **根拠**: `src/background/eventListeners.ts:67-94`、`src/shared/runtimeMessages.ts:21-27`(isRefreshWatchCycleRequest)

## 3. サイクルの中の遷移

この章の遷移の契機は、すべて「直前の遷移が終わったこと」である。契機の欄は省く。事前条件の `bg.cycle = x` は、段階が `x` であることを指す。

<a id="wc-t05"></a>

### WC-T05 設定の確認

- **事前条件**: `bg.cycle = settings`
- **事後条件**: `sync` を読み、次に PAT を復号する。`sync.repos` が配列で 1 件以上あり、PAT を得られたかで分かれる
  - 両方そろえば `bg.cycle' = baseline`、`ctx.settings' = sync`、`ctx.pat' = PAT`
  - どちらかが欠ければ `bg.cycle' = idle`。結果は `skipped` で、欠けたものを並べた文を付ける
- **不変**: ほかすべて。GitHub との通信はない。ただし、どちらに分かれる場合も、PAT の読み出しが `local.encryptedPat` を書き換えることがある(`05-credentials.md` の CR-D05、CR-T06、CR-T07)
- **根拠**: `src/background/watchCycle.ts:270-281`(getIncompleteSettingsError)、`:290-315`(loadSettings)、`:596-603`

<a id="wc-t07"></a>

### WC-T07 基準時刻の決定

- **事前条件**: `bg.cycle = baseline`
- **事後条件**:
  - `ctx.T' = sec(local.lastCheckedAt)`。`none` なら、端末の現地時刻での今日の 0:00
  - `bg.runtimeState'` は、`local` の同名の 3 つの値
  - `bg.cycle' = viewer`
- **不変**: ほかすべて
- **失敗時**: `local.lastCheckedAt` が日時として読めない文字列なら例外になり、[WC-T16](#wc-t16) へ進む。拡張自身はそのような値を書かない
- **補足**: 設定画面で `lastCheckedAt` を消した後の基準時刻も、今日の 0:00 になる。前回の監視が昨日以前だった場合は、消すと範囲が狭まり、その間の更新は調べられない。
- **根拠**: `src/background/watchCycle.ts:468-472`(getTodayMidnight)、`:480-483`(resolveLastCheckedAt)、`:606-610`

<a id="wc-t08"></a>

### WC-T08 閲覧者の確認

- **事前条件**: `bg.cycle = viewer`
- **事後条件**: `h` を PAT の SHA-256 の 16 進表記とする(`05-credentials.md` の CR-D03)
  - `local.viewerLogin ≠ none ∧ local.viewerLoginPatKey = h` なら、`ctx.viewer' = local.viewerLogin`。通信しない
  - そうでなければ GitHub に問い合わせ、得たログイン名を `v` として `ctx.viewer' = v`、`local.viewerLogin' = v`、`local.viewerLoginPatKey' = h`
  - `bg.cycle' = fetch`
- **不変**: ほかすべて
- **失敗時**: 問い合わせに失敗すると [WC-T16](#wc-t16) へ進む
- **補足**: 同じ PAT を使う間は問い合わせ直さない。ログイン名を変えた場合、PAT を入れ替えるまで古い名前で判定する。
- **根拠**: `src/background/watchCycle.ts:366-395`(ensureViewerLogin)、`src/background/security.ts:114-121`(buildPatCacheKey)

<a id="wc-t09"></a>

### WC-T09 取得

- **事前条件**: `bg.cycle = fetch`
- **事後条件**: 次の 3 種類の取得を並行に始め、すべて終わってから進む
  - PR の検索 `repoQuery(ctx.settings.repos, ctx.T, PR)`
  - Issue の検索 `repoQuery(ctx.settings.repos, ctx.T, Issue)`
  - `ctx.settings.workflows` の各要素の最新の実行結果(`06-workflows.md` の WF-D04)

  結果は次のとおりである。
  - `ctx.nodes'` は、PR の検索結果の後に Issue の検索結果をつないだ列
  - `ctx.runs'` は、取得に成功し、実行が 1 件以上あったワークフローの結果の列(WF-D05)
  - `ctx.D' = sec(now)`。`now` は、すべての取得が終わった時点の時刻である
  - `bg.cycle' = detect`

- **不変**: ほかすべて
- **失敗時**: 検索のどちらかが失敗すると [WC-T16](#wc-t16) へ進む。ワークフローの取得の失敗はサイクルを止めず、そのワークフローを `ctx.runs` から外すだけである
- **既知の問題**:
  - 検索してから `D` を決めるまでの間の更新は、今回の検索にも次回の検索範囲にも入らない([KG-03](90-known-gaps.md#kg-03))。`D` は秒に切り捨てるので、ずれは最大で「取得にかかった時間」になる。ワークフローの取得が遅いと、ずれも広がる
  - 100 件を超えた分は取得されない([KG-04](90-known-gaps.md#kg-04))
  - 取得に失敗したワークフローは、前回の結果も残らない([KG-06](90-known-gaps.md#kg-06))
- **根拠**: `src/background/watchCycle.ts:492-507`(fetchUpdatedIssuesAndPullRequests)、`:618-627`

<a id="wc-t10"></a>

### WC-T10 検知

- **事前条件**: `bg.cycle = detect`
- **事後条件**: 更新された PR があれば、そのレビュースレッドを 1 回で問い合わせて `threads` とする。`ctx.detected' = detect(ctx.nodes, threads, ctx.T, ctx.viewer, ctx.D)`([DT-D13](02-detection.md#dt-d13))、`bg.cycle' = merge`
- **不変**: ほかすべて
- **失敗時**: 問い合わせに失敗すると [WC-T16](#wc-t16) へ進む
- **根拠**: `src/background/watchCycle.ts:628-639`、`:518-536`(detectThreadNotifications)

<a id="wc-t11"></a>

### WC-T11 読み直しと統合

- **事前条件**: `bg.cycle = merge`
- **事後条件**: `local` を読み直し、`ctx.merged' = reconcile(local.notifications, local.readNotificationIds, ctx.detected)`([NS-D09](03-notification-store.md#ns-d09))、`bg.cycle' = status`
- **不変**: ほかすべて。この時点では保存しない
- **補足**: 読み直すのは、WC-T05 から WC-T10 までの間に popup が書いた既読を取り込むためである。WC-T11 から WC-T13 までの間に書かれた既読は取り込まれない([WC-I07](#wc-i07)、[KG-20](90-known-gaps.md#kg-20))。
- **根拠**: `src/background/watchCycle.ts:551-557`

<a id="wc-t12"></a>

### WC-T12 項目の状態の確認

- **事前条件**: `bg.cycle = status`
- **事後条件**:
  - `ctx.merged` の `sourceNodeId` を 50 件ずつ順に問い合わせ、結果 `L` を得る。`L.open` は、`closed = 偽` と返った項目の集合である。対象がなければ問い合わせない
  - `ctx.settled' = settle(ctx.merged, L, ctx.settings.autoRemoveClosed)`([NS-D11](03-notification-store.md#ns-d11))
  - `ctx.count' = badge(ctx.settled', [], ctx.runs, ctx.settings)`([NS-D06](03-notification-store.md#ns-d06))
  - `bg.cycle' = save`
- **不変**: ほかすべて
- **失敗時**: 問い合わせの失敗、または結果に `null` の項目が含まれる場合は、[WC-T16](#wc-t16) へ進む
- **既知の問題**: 削除された項目や見えなくなった項目の通知が残っていると、サイクルが毎回ここで失敗する可能性がある([KG-05](90-known-gaps.md#kg-05))。`null` で失敗することは【実行】、GitHub がどう返すかは【推測】である
- **根拠**: `src/background/watchCycle.ts:405-462`(fetchLatestOpenNotificationNodeIds)、`:558-568`

<a id="wc-t13"></a>

### WC-T13 保存

- **事前条件**: `bg.cycle = save`
- **事後条件**: 次の 4 つを 1 回の `set` で書く。`bg.cycle' = badge`
  - `local.notifications' = ctx.settled`
  - `local.readNotificationIds' = []`
  - `local.workflowRuns' = ctx.runs`
  - `local.badgeCount' = ctx.count`
- **不変**: ほかすべて
- **補足**: 書き込みが失敗しても検出せず、WC-T15 へ進む([EX-A08](09-external.md#ex-a08)、[KG-22](90-known-gaps.md#kg-22))。
- **根拠**: `src/background/watchCycle.ts:576-581`、`src/background/runtimeStorage.ts:52-56`(saveLocalRuntimeStorage)

<a id="wc-t14"></a>

### WC-T14 バッジの表示

- **事前条件**: `bg.cycle = badge`
- **事後条件**: `chrome.badgeText' = badgeText(ctx.count)`、`bg.cycle' = commit`
- **不変**: ほかすべて
- **根拠**: `src/background/watchCycle.ts:643`、`:341-346`(setBadge)

<a id="wc-t15"></a>

### WC-T15 基準時刻の保存と完了

- **事前条件**: `bg.cycle = commit`
- **事後条件**: `local.lastCheckedAt' = ctx.D`、`bg.runtimeState.lastCheckedAt' = ctx.D`、`bg.cycle' = idle`。結果は `completed` である
- **不変**: ほかすべて
- **補足**: 実行中に設定画面で `lastCheckedAt` を消しても、この書き込みで上書きされる。
- **根拠**: `src/background/watchCycle.ts:330-333`(saveLastCheckedAt)、`:645-650`

<a id="wc-t16"></a>

### WC-T16 失敗

- **契機**: WC-T05 から WC-T12 までのどこかで例外が起きた
- **事前条件**: `bg.cycle ∉ { idle, badge, commit }`
- **事後条件**: `bg.cycle' = idle`。作業用の値はすべて捨てる
- **不変**: ほかすべて。WC-T08 がすでに保存したログイン名は残る
- **補足**: 自動の再試行はない。次のアラームか手動更新で、同じ `T` から調べ直す。アラームによるサイクルの失敗は、コンソールに出るだけで画面には出ない。
- **根拠**: `src/background/watchCycle.ts:660-668`(runWatchCycleOnce)、`src/background/eventListeners.ts:61-63`、`:84-91`

<a id="wc-t17"></a>

### WC-T17 SW の停止

- **契機**: Chrome が SW を止めた([EX-A09](09-external.md#ex-a09))
- **事前条件**: なし。どの段階でも起きうる
- **事後条件**: `bg.cycle' = idle`、`bg.runtimeState'` は初期値
- **不変**: `sync` と `local` のすべて、`chrome.alarm`、`chrome.badgeText`
- **根拠**: 環境の動作であり、対応するコードはない

## 4. 性質

<a id="wc-i01"></a>

### WC-I01 サイクルは同時に 1 つ以下である

- **判定**: 条件つき成立。SW が同時に 1 つしか動かないことを前提とする([EX-A09](09-external.md#ex-a09))
- **理由**: 始める遷移は WC-T03 と WC-T06 だけで、どちらも `bg.cycle = idle` のときにしか始めない。確認と開始の間に `await` はない。

<a id="wc-i02"></a>

### WC-I02 失敗したサイクルは監視結果を変えない

WC-T16 で終わったサイクルは、次の変数を変えない。

`local.notifications`、`local.readNotificationIds`、`local.workflowRuns`、`local.badgeCount`、`local.lastCheckedAt`、`chrome.badgeText`

- **判定**: 成立
- **理由**: これらを書くのは WC-T13 以降だけで、WC-T16 は WC-T13 より前からしか起きない。

<a id="wc-i03"></a>

### WC-I03 基準時刻は戻らない

サイクルの完了だけを見たとき、`local.lastCheckedAt' ≥ local.lastCheckedAt`

- **判定**: 条件つき成立。端末の時計が戻らないこと([EX-A11](09-external.md#ex-a11))と、設定画面で消されないことを前提とする

<a id="wc-i04"></a>

### WC-I04 保存と完了の間で止まっても通知は重複しない

WC-T13 の後、WC-T15 の前に WC-T17 が起きた場合、次のサイクルは同じ `T` から調べ直すが、同じ項目の通知は 1 件のままである。

- **判定**: 成立
- **理由**: [NS-I01](03-notification-store.md#ns-i01) と [NS-I02](03-notification-store.md#ns-i02) による。
- **補足**: 止まった後、次のサイクルの前に利用者が既読にし、popup を開き直して通知が取り除かれていた場合は、同じ更新がもう一度通知される。

<a id="wc-i05"></a>

### WC-I05 監視対象の更新はいつか通知される

`sync.repos` の open の項目が `T` より後に更新され、サイクルが何度でも完了するなら、その更新はいつか `local.notifications` に反映される。

- **判定**: 不成立
- **反例**: [KG-02](90-known-gaps.md#kg-02)(既読にした後の更新)、[KG-03](90-known-gaps.md#kg-03)(検索と `D` の間の更新)、[KG-04](90-known-gaps.md#kg-04)(100 件を超えた分)、[KG-05](90-known-gaps.md#kg-05)(失敗し続けてサイクルが完了しない。上の仮定を外した場合)、[KG-21](90-known-gaps.md#kg-21)(残った既読 ID)、[KG-23](90-known-gaps.md#kg-23)(古い写しによる上書き)
- **補足**: 更新がこれらに当たらず、[EX-A01](09-external.md#ex-a01) から [EX-A04](09-external.md#ex-a04) と [EX-A08](09-external.md#ex-a08) が成り立てば、検索した時点で open の項目について成り立つ。通知される前に close された項目は通知されない。

<a id="wc-i06"></a>

### WC-I06 検索の範囲にすき間がない

あるサイクルが検索した時刻を `q`、保存した基準時刻を `D` とすると、`D < sec(q)` である。GitHub の時刻が秒精度のとき([EX-A02](09-external.md#ex-a02))、これは `q` 以降の更新がすべて次回の範囲 `> D` に入るための条件になる。

- **判定**: 不成立
- **反例**: `D` は検索の後の時刻を秒に切り捨てた値なので、いつも `D ≥ sec(q)` になる(端末と GitHub の時計が合っている場合)。`q` より後で、時刻の秒が `D` 以下の更新が漏れる([KG-03](90-known-gaps.md#kg-03))

<a id="wc-i07"></a>

### WC-I07 サイクル中の既読は失われない

popup が書いた既読 ID は、その通知が取り除かれるまで残る。

- **判定**: 不成立
- **反例**: WC-T11 の後、WC-T13 の前に NS-T03 が起きる。WC-T13 は、既読を取り込んでいない `ctx.settled` と空の既読 ID を書くため、通知は未読に戻る。間には GitHub への問い合わせ(WC-T12)がある([KG-20](90-known-gaps.md#kg-20))。【実行】

<a id="wc-i08"></a>

### WC-I08 一時停止中はアラームでサイクルが始まらない

WC-T03 が `sync.isWatchPaused = 真` を読んだとき、サイクルは始まらない。

- **判定**: 成立
- **補足**: 手動更新(WC-T06)は一時停止中でも始まる。

<a id="wc-i09"></a>

### WC-I09 `skipped` のサイクルは GitHub と通信しない

- **判定**: 成立
- **理由**: 通信する遷移は WC-T08 以降だけで、`skipped` は WC-T05 で決まる。
