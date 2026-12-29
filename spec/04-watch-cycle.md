# 04 監視サイクル

この文書は、background が起こす状態遷移を定める。監視サイクルの契機、手順、失敗、並行性を対象とする。判定と計算の関数は [02-detection.md](02-detection.md) と [03-notification-store.md](03-notification-store.md) を参照する。記法は [00-overview.md](00-overview.md) に従う。

## 1. 定義

<a id="wc-d01"></a>

### WC-D01 秒精度の時刻

`sec(t)` は `t` のミリ秒を切り捨てた時刻である。基準時刻 `T` と検知時刻 `D` は、どちらも秒精度で扱う。`T` は GitHub の時計、`D` は端末の時計による。

- **根拠**: `src/background/watchLogic.ts:531-533`(toUtcIsoSeconds)

<a id="wc-d02"></a>

### WC-D02 サイクルの段階

`bg.cycle` は、`idle` か、次の段階と作業用の値(`ctx`)の組である。

| 段階       | 次に起きる遷移    | この段階までに決まる `ctx` の値 |
| ---------- | ----------------- | ------------------------------- |
| `settings` | [WC-T05](#wc-t05) | なし                            |
| `baseline` | [WC-T07](#wc-t07) | `settings`(設定の写し)、`pat`   |
| `viewer`   | [WC-T08](#wc-t08) | `T`、`processed`                |
| `fetch`    | [WC-T09](#wc-t09) | `viewer`                        |
| `detect`   | [WC-T10](#wc-t10) | `nodes`、`results`、`S`、`D`    |
| `list`     | [WC-T11](#wc-t11) | `detected`                      |
| `status`   | [WC-T12](#wc-t12) | `ids`                           |
| `save`     | [WC-T13](#wc-t13) | `L`                             |

```text
idle → settings → baseline → viewer → fetch → detect → list → status → save → idle
          │           └────────┴────────┴───────┴────────┴───────┴───────┴── 失敗(WC-T16)→ idle
          └── 設定不足(skipped)→ idle
```

- どの段階からも、SW の停止([WC-T17](#wc-t17))で `idle` に戻る。
- **根拠**: `src/background/watchCycle.ts:617-691`(runWatchCycle)、`:510-554`(persistWatchCycle)

<a id="wc-d03"></a>

### WC-D03 サイクルの結果

| 結果           | 意味                         | popup への応答                                   |
| -------------- | ---------------------------- | ------------------------------------------------ |
| `completed`    | 最後まで終わった             | `{ ok: 真 }`                                     |
| `skipped(msg)` | 設定が足りず、何もしなかった | `{ ok: 偽, errorMessage: msg }`                  |
| 失敗(例外)     | 途中で失敗した               | `{ ok: 偽, errorMessage: 伏せ字にした例外の文 }` |

- 型には `paused` もあるが、返す処理はない。
- 伏せ字の規則は [CR-D08](05-credentials.md#cr-d08) による。トークンらしき文字列を `[REDACTED]` に替える。
- **根拠**: `src/background/watchCycle.ts:66-76`(WatchCycleResult)、`:227-234`(toErrorMessage)、`src/background/eventListeners.ts:109-136`、`src/background/security.ts:180-193`(redactSensitiveText)

## 2. サイクルの外の遷移

<a id="wc-t01"></a>

### WC-T01 アラームの設定

- **契機**: 拡張のインストールまたは更新(`onInstalled`)、または [WC-T04](#wc-t04)
- **事前条件**: なし
- **事後条件**: `chrome.alarm' = { periodInMinutes: max(MIN_INTERVAL, sync.intervalMinutes) }`。最初の発火は、設定した時点から 1 周期後である([EX-A10](09-external.md#ex-a10))
- **不変**: ほかすべて。監視サイクルは始まらない
- **補足**: 設定の読み取り、アラームの消去、作成は別々のステップである。消去と作成の間に SW が止まると、アラームがない状態が残りうる。
- **根拠**: `src/background/watchCycle.ts:715-725`(setupAlarms)、`src/background/eventListeners.ts:33-35`

<a id="wc-t02"></a>

### WC-T02 SW の起動処理

- **契機**: SW の起動(ブラウザの起動時だけでなく、停止から起き直すたび)
- **事前条件**: なし。監視サイクルの実行中でも起きる
- **事後条件**: [NS-D13](03-notification-store.md#ns-d13) により、`local.notifications'` を、`sync.autoRemoveExpired` が真なら `expire(local.notifications, now, sync.expiredRetentionDays)`、偽なら `local.notifications` とする。既読 ID とバッジ数も NS-D13 に従って整う
- **不変**: ほかすべて
- **失敗時**: `local` は変わらず、コンソールにエラーを出す
- **補足 1**: SW の起動時には、これと並行して最新版の確認([EX-T01](09-external.md#ex-t01))も始まる。
- **補足 2**: ブラウザの起動時には、PAT の再暗号化も並行して始まる。`05-credentials.md` で定める。
- **根拠**: `src/background/watchCycle.ts:732-738`(restoreBadge)、`src/background/index.ts:16-18`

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
- **根拠**: `src/background/eventListeners.ts:89-106`、`src/background/watchCycle.ts:307-310`(isScheduledWatchPaused)、`:700-708`(runWatchCycleOnce)

<a id="wc-t04"></a>

### WC-T04 設定の変更への反応

- **契機**: `chrome.storage.sync` の変更通知。ほかの端末からの同期を含む([EX-A12](09-external.md#ex-a12))
- **事前条件**: なし
- **事後条件**:

| 変わった変数                                                                                               | 起きる遷移        |
| ---------------------------------------------------------------------------------------------------------- | ----------------- |
| `sync.intervalMinutes`、`sync.repos`、`sync.isWatchPaused`                                                 | [WC-T01](#wc-t01) |
| `sync.notifyDraftPr`、`sync.notifyIssues`、`sync.notifyAssignedIssuesOnly`、`sync.repos`、`sync.workflows` | [WC-T18](#wc-t18) |
| そのほか                                                                                                   | なし              |

- **不変**: ほかすべて。実行中のサイクルは、開始時に読んだ設定で取得と検知を続ける。保存するときは、その時点の設定を使う([WC-T13](#wc-t13))
- **補足**: アラームを作り直すと周期も始めから数え直す。一時停止の切り替えだけでも、次の監視は 1 周期後になる。
- **根拠**: `src/background/eventListeners.ts:45-70`

<a id="wc-t06"></a>

### WC-T06 手動更新の要求

- **契機**: popup から `refresh-watch-cycle` のメッセージが届いた
- **事前条件**: なし。`sync.isWatchPaused` は調べない
- **事後条件**: `bg.cycle = idle` なら `bg.cycle' = settings`。そうでなければ、実行中のサイクルに相乗りする。どちらの場合も、サイクルが終わると [WC-D03](#wc-d03) の応答を返す
- **不変**: ほかすべて
- **根拠**: `src/background/eventListeners.ts:109-136`、`src/shared/runtimeMessages.ts:28-34`(isRefreshWatchCycleRequest)

<a id="wc-t18"></a>

### WC-T18 設定の変更の反映

- **契機**: [WC-T04](#wc-t04)
- **事前条件**: なし。監視サイクルの実行中でも起きる
- **事後条件**: 変更前と変更後の値を比べ、[NS-D13](03-notification-store.md#ns-d13) により次のとおりにする
  - `sync.repos` から外されたリポジトリの通知と実行結果を、`local.notifications` と `local.workflowRuns` から取り除く
  - `sync.workflows` から外されたワークフローの実行結果を、`local.workflowRuns` から取り除く
  - バッジ数は、NS-D13 により新しい設定で計算し直される
- **不変**: ほかすべて
- **失敗時**: `local` は変わらず、コンソールにエラーを出す
- **補足 1**: リポジトリは、大文字と小文字を区別せずに比べる。
- **補足 2**: 「設定にないもの」ではなく「設定から外されたもの」を取り除く。GitHub でリポジトリの名前が変わると、通知の名前と設定の名前が食い違うためである。
- **根拠**: `src/background/watchCycle.ts:605-607`(applySettingsChange)、`:566-584`(excludeUnwatched)、`:595-598`(listRemovedKeys)

## 3. サイクルの中の遷移

この章の遷移の契機は、すべて「直前の遷移が終わったこと」である。契機の欄は省く。事前条件の `bg.cycle = x` は、段階が `x` であることを指す。

<a id="wc-t05"></a>

### WC-T05 設定の確認

- **事前条件**: `bg.cycle = settings`
- **事後条件**: `sync` を読み、次に PAT を復号する。`sync.repos` が配列で 1 件以上あり、PAT を得られたかで分かれる
  - 両方そろえば `bg.cycle' = baseline`、`ctx.settings' = sync`(`workflows` は、`sync.repos` にあるリポジトリのものだけに絞る)、`ctx.pat' = PAT`
  - どちらかが欠ければ `bg.cycle' = idle`。結果は `skipped` で、欠けたものを並べた文を付ける
- **不変**: ほかすべて。GitHub との通信はない。ただし、どちらに分かれる場合も、PAT の読み出しが `local.encryptedPat` を書き換えることがある(`05-credentials.md` の CR-D05、CR-T06、CR-T07)
- **根拠**: `src/background/watchCycle.ts:254-265`(getIncompleteSettingsError)、`:274-301`(loadSettings)

<a id="wc-t07"></a>

### WC-T07 基準時刻の決定

- **事前条件**: `bg.cycle = baseline`
- **事後条件**:
  - `ctx.T' = sec(local.lastCheckedAt)`。`none` なら、端末の現地時刻での今日の 0:00
  - `ctx.processed'` は、`local.lastCheckedAt ≠ none` なら `local.processedUpdates`、`none` なら `∅`
  - `bg.runtimeState'` は、`local` の同名の 3 つの値
  - `bg.cycle' = viewer`
- **不変**: ほかすべて
- **失敗時**: `local.lastCheckedAt` が日時として読めない文字列なら例外になり、[WC-T16](#wc-t16) へ進む。拡張自身はそのような値を書かない
- **補足**: 設定画面で `lastCheckedAt` を消した後の基準時刻も、今日の 0:00 になる。前回の監視が昨日以前だった場合は、消すと範囲が狭まり、その間の更新は調べられない。
- **根拠**: `src/background/watchCycle.ts:416-420`(getTodayMidnight)、`:428-431`(resolveLastCheckedAt)、`:240-246`(hydrateRuntimeState)

<a id="wc-t08"></a>

### WC-T08 閲覧者の確認

- **事前条件**: `bg.cycle = viewer`
- **事後条件**: `h` を PAT の SHA-256 の 16 進表記とする(`05-credentials.md` の CR-D03)
  - `local.viewerLogin ≠ none ∧ local.viewerLoginPatKey = h` なら、`ctx.viewer' = local.viewerLogin`。通信しない
  - そうでなければ GitHub に問い合わせ、得たログイン名を `v` として `ctx.viewer' = v`。続けて、ロック([ST-D08](01-state.md#st-d08))の中で PAT を読み直し、`ctx.pat` と同じなら `local.viewerLogin' = v`、`local.viewerLoginPatKey' = h`。問い合わせの間に PAT が削除または変更されていれば、保存しない
  - `bg.cycle' = fetch`
- **不変**: ほかすべて
- **失敗時**: 問い合わせまたは保存に失敗すると [WC-T16](#wc-t16) へ進む
- **補足**: 同じ PAT を使う間は問い合わせ直さない。ログイン名を変えた場合、PAT を入れ替えるまで古い名前で判定する。
- **根拠**: `src/background/watchCycle.ts:321-352`(ensureViewerLogin)、`src/background/security.ts:114-121`(buildPatCacheKey)

<a id="wc-t09"></a>

### WC-T09 取得

- **事前条件**: `bg.cycle = fetch`
- **事後条件**: 次の 3 種類の取得を並行に始め、すべて終わってから進む
  - PR の検索 `repoQuery(ctx.settings.repos, ctx.T, PR)`
  - Issue の検索 `repoQuery(ctx.settings.repos, ctx.T, Issue)`
  - `ctx.settings.workflows` の各要素の最新の実行結果(`06-workflows.md` の WF-D04)

  結果は次のとおりである。
  - `ctx.nodes'` は、PR の検索結果の後に Issue の検索結果をつないだ列
  - `ctx.results'` は、ワークフローごとの取得結果(成功、実行なし、失敗)
  - `ctx.S'` は、取得を始める直前の時刻を、GitHub の時計に換算したもの([EX-D03](09-external.md#ex-d03))
  - `ctx.D' = sec(now)`。`now` は、すべての取得が終わった時点の、端末の時刻である。表示と保持期間に使い、基準時刻には使わない
  - `bg.cycle' = detect`

- **不変**: ほかすべて
- **失敗時**: 検索のどちらかが失敗すると [WC-T16](#wc-t16) へ進む。ワークフローの取得の失敗はサイクルを止めない
- **補足**: 100 件を超えた分は取得しない(仕様。[KG-04](90-known-gaps.md#kg-04))。サイクルは成功として進むので、その項目は、再び更新されるまで検知されない
- **根拠**: `src/background/watchCycle.ts:440-455`(fetchUpdatedIssuesAndPullRequests)、`:617-691`(runWatchCycle)

<a id="wc-t10"></a>

### WC-T10 検知

- **事前条件**: `bg.cycle = detect`
- **事後条件**: `N₀ = unprocessed(ctx.nodes, ctx.processed)`([DT-D14](02-detection.md#dt-d14))とする。`N₀` に更新された PR があれば、そのレビュースレッドを 1 回で問い合わせて `threads` とする。`ctx.detected' = detect(N₀, threads, ctx.T, ctx.viewer, ctx.D)`([DT-D13](02-detection.md#dt-d13))、`bg.cycle' = list`
- **不変**: ほかすべて
- **失敗時**: 問い合わせに失敗すると [WC-T16](#wc-t16) へ進む。項目ごとのエラーだけなら、`type` による。`NOT_FOUND` と `FORBIDDEN` は、待っても調べられないので、その PR を除いて続ける。ほかの値が 1 つでもあれば失敗とし、次のサイクルで調べ直す([EX-A05](09-external.md#ex-a05))
- **根拠**: `src/background/watchCycle.ts:469-491`(detectThreadNotifications)、`:193-220`(queryNodes)、`:617-691`(runWatchCycle)

<a id="wc-t11"></a>

### WC-T11 状態を確かめる項目を決める

- **事前条件**: `bg.cycle = list`
- **事後条件**: `local` を読み、`ctx.ids'` を、`local.notifications` と `ctx.detected` の `sourceNodeId` の集合とする。`bg.cycle' = status`
- **不変**: ほかすべて
- **補足**: 統合はここでは行わない。通信している間に popup などが状態を変えうるので、[WC-T13](#wc-t13) で最新の状態に対して行う。
- **根拠**: `src/background/watchCycle.ts:510-554`(persistWatchCycle)

<a id="wc-t12"></a>

### WC-T12 項目の状態の確認

- **事前条件**: `bg.cycle = status`
- **事後条件**: `ctx.ids` を 50 件ずつ順に問い合わせ、結果を `ctx.L'`([NS の 4 章](03-notification-store.md#4-項目の最新状態の反映))とする。対象がなければ問い合わせない。`bg.cycle' = save`
- **不変**: ほかすべて
- **失敗時**: 問い合わせに失敗すると [WC-T16](#wc-t16) へ進む。項目ごとのエラーと `null` では失敗しない([EX-A05](09-external.md#ex-a05))
- **根拠**: `src/background/watchCycle.ts:362-410`(fetchLatestNotificationStatus)、`:193-220`(queryNodes)

<a id="wc-t13"></a>

### WC-T13 統合と保存

- **事前条件**: `bg.cycle = save`
- **事後条件**: [NS-D13](03-notification-store.md#ns-d13) により、次のすべてを 1 回の `set` で書く。`N`、`R`、`W`、`sync` は、この時点で読んだ値である
  1. `(N₁, R₁) = reconcile(N, R, ctx.detected)`([NS-D09](03-notification-store.md#ns-d09))
  2. `L₁` を、`ctx.L` の `unresolved` に、`N₁` のうち `sourceNodeId ∉ ctx.ids` のものを加えたものとする
  3. `N₂ = settle(N₁, L₁, sync.autoRemoveClosed)`([NS-D11](03-notification-store.md#ns-d11))
  4. `W₂ = collectRuns(ctx.settings.workflows, ctx.results, W)`([WF-D05](06-workflows.md#wf-d05))
  5. `ctx.settings` にあり、`sync` にないリポジトリとワークフローの分を、`N₂` と `W₂` から除く。サイクルの間に監視対象から外されたものである
  6. `local.notifications' = N₂`、`local.readNotificationIds' = R₁`、`local.workflowRuns' = W₂`
  7. `local.lastCheckedAt' = nextBaseline(ctx.T, ctx.S)`([DT-D15](02-detection.md#dt-d15))
  8. `local.processedUpdates' = processed(ctx.nodes, local.lastCheckedAt', ctx.S)`([DT-D14](02-detection.md#dt-d14))
  9. `bg.cycle' = idle`。結果は `completed` である
- **不変**: ほかすべて
- **失敗時**: 読み書きに失敗すると [WC-T16](#wc-t16) へ進む。基準時刻も進まないので、次のサイクルで検知し直す
- **補足**: 実行中に設定画面で `lastCheckedAt` を消しても、この書き込みで上書きされる。
- **根拠**: `src/background/watchCycle.ts:510-554`(persistWatchCycle)

`WC-T14` と `WC-T15` は欠番とする。バッジの表示と基準時刻の保存は、[WC-T13](#wc-t13) に含まれる。

<a id="wc-t16"></a>

### WC-T16 失敗

- **契機**: WC-T05 から WC-T13 までのどこかで例外が起きた
- **事前条件**: `bg.cycle ≠ idle`
- **事後条件**: `bg.cycle' = idle`。作業用の値はすべて捨てる
- **不変**: ほかすべて。WC-T08 がすでに保存したログイン名は残る
- **補足**: 自動の再試行はない。次のアラームか手動更新で、同じ `T` から調べ直す。アラームによるサイクルの失敗は、コンソールに出るだけで画面には出ない。
- **根拠**: `src/background/watchCycle.ts:700-708`(runWatchCycleOnce)、`src/background/eventListeners.ts:103-105`、`:126-133`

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

`local.notifications`、`local.readNotificationIds`、`local.workflowRuns`、`local.badgeCount`、`local.lastCheckedAt`、`local.processedUpdates`、`chrome.badgeText`

- **判定**: 成立
- **理由**: サイクルの中でこれらを書くのは WC-T13 だけで、1 回の `set` で書く。書き込みに失敗すれば何も変わらない([EX-A07](09-external.md#ex-a07))。

<a id="wc-i03"></a>

### WC-I03 基準時刻は戻らない

サイクルの完了だけを見たとき、`local.lastCheckedAt' ≥ local.lastCheckedAt`

- **判定**: 条件つき成立。基準時刻が GitHub の時計で未来になっていないことと、設定画面で消されないことを前提とする
- **理由**: [DT-D15](02-detection.md#dt-d15) が `max` を取る。基準時刻が未来の場合だけは、正しい時刻へ戻す。

<a id="wc-i04"></a>

### WC-I04 途中で止まっても、通知は失われず重複しない

[WC-T13](#wc-t13) が終わる前に [WC-T17](#wc-t17) が起きると、`local` は変わらず、次のサイクルは同じ `T` から調べ直す。

- **判定**: 成立
- **理由**: 通知と基準時刻は、WC-T13 の 1 回の `set` で同時に変わる。

<a id="wc-i05"></a>

### WC-I05 監視対象の更新はいつか通知される

`sync.repos` の open の項目が `T` より後に更新され、サイクルが何度でも完了するなら、その更新はいつか `local.notifications` に反映される。

- **判定**: 条件つき成立。次を前提とする
  - [EX-A01](09-external.md#ex-a01) から [EX-A04](09-external.md#ex-a04) が成り立つ
  - 1 回の検索に当てはまる項目が、PR と Issue のそれぞれで 100 件を超えない(仕様。[KG-04](90-known-gaps.md#kg-04))
  - 検索されるまで、項目が open のままで、リポジトリが監視対象から外されない
- **理由**: [WC-I06](#wc-i06) により検索の範囲にすき間がなく、[NS-I04](03-notification-store.md#ns-i04) により検知した通知は未読で残る。[ST-D08](01-state.md#st-d08) により、ほかの処理が古い写しで消すこともない。

<a id="wc-i06"></a>

### WC-I06 検索の範囲にすき間がない

あるサイクルが検索を送った時刻を `S`、保存した基準時刻を `T'` とすると、`T' < sec(S)` である。GitHub の時刻が秒精度のとき([EX-A02](09-external.md#ex-a02))、これは `S` 以降の更新がすべて次回の範囲 `> T'` に入るための条件になる。

- **判定**: 条件つき成立。`T < sec(S)` と、[EX-D03](09-external.md#ex-d03) の換算が進みすぎないことを前提とする
- **理由**: [DT-D15](02-detection.md#dt-d15) により、`T'` は `T` か `sec(S − 60 秒)` のどちらかである。

<a id="wc-i07"></a>

### WC-I07 サイクル中の既読は失われない

サイクルの間に popup が既読にした通知は、サイクルが終わった後も既読であるか、取り除かれている。ただし、そのサイクルが同じ項目の更新を検知した場合を除く。

- **判定**: 成立
- **理由**: [WC-T13](#wc-t13) は、保存する時点の既読 ID を読み、検知した項目のもの以外を残す。
- **補足**: 検知した更新が、既読にする前のものか後のものかは区別しない。区別できない場合は、見落とさないよう未読にする。

<a id="wc-i08"></a>

### WC-I08 一時停止中はアラームでサイクルが始まらない

WC-T03 が `sync.isWatchPaused = 真` を読んだとき、サイクルは始まらない。

- **判定**: 成立
- **補足**: 手動更新(WC-T06)は一時停止中でも始まる。

<a id="wc-i09"></a>

### WC-I09 `skipped` のサイクルは GitHub と通信しない

- **判定**: 成立
- **理由**: 通信する遷移は WC-T08 以降だけで、`skipped` は WC-T05 で決まる。
