# 01 状態

この文書は、拡張が持つ状態変数、型、初期状態、保存領域から読むときの正規化を定める。記法は [00-overview.md](00-overview.md) に従う。

## 1. 型

<a id="st-d01"></a>

### ST-D01 基本の型

| 型           | 値                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `Kind`       | `new` `updated` `mention` `thread` `assignee`                                                                             |
| `Conclusion` | `success` `failure` `neutral` `cancelled` `skipped` `timed_out` `action_required` `startup_failure` `stale` または `none` |
| `NodeId`     | GitHub が項目に付ける node ID。空でない文字列                                                                             |

- **根拠**: `src/shared/notifications.ts:1`(NotificationKind)、`src/shared/workflows.ts:10-20`(WorkflowConclusion)

<a id="st-d02"></a>

### ST-D02 監視対象 `Repo` と `Workflow`

| 型         | フィールド                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------ |
| `Repo`     | `owner: String`、`name: String`、`color: String?`                                          |
| `Workflow` | `owner: String`、`name: String`、`workflowId: Int`、`workflowName: String`、`path: String` |

- **根拠**: `src/shared/repositories.ts:1-5`(WatchTargetRepo)、`src/shared/workflows.ts:2-8`(WatchTargetWorkflow)

<a id="st-d03"></a>

### ST-D03 通知 `StoredNotification`

| フィールド                            | 型                                        | 意味                                                                |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------- |
| `id`                                  | `NodeId`                                  | 通知の ID。項目の node ID と同じ                                    |
| `sourceNodeId`                        | `NodeId`                                  | 項目の node ID                                                      |
| `kinds`                               | `Set<Kind>?`                              | 種別。コードでは配列だが、この仕様では集合として扱う                |
| `isPullRequest`                       | `Bool`                                    | PR なら真、Issue なら偽                                             |
| `isDraft`                             | `Bool?`                                   | PR が draft か。Issue では `none`                                   |
| `isApproved`                          | `Bool?`                                   | PR の `reviewDecision` が `APPROVED` か。Issue では `none`          |
| `isChangesRequested`                  | `Bool?`                                   | PR の `reviewDecision` が `CHANGES_REQUESTED` か。Issue では `none` |
| `isViewerAssignee`                    | `Bool?`                                   | Issue の担当に閲覧者がいるか。PR では `none`                        |
| `owner` `repo` `number` `title` `url` | `String` `String` `Int` `String` `String` | 項目の所在と表示用の値                                              |
| `detectedAt`                          | `Instant`                                 | 最後に検知した時刻。秒精度                                          |
| `commentCount`                        | `Int?`                                    | コメント数                                                          |
| `latestCommentUrl`                    | `String?`                                 | 最新コメントの URL                                                  |
| `isPresentInLatestResult`             | `Bool?`                                   | 偽なら、項目が open ではないと判定された                            |

- **根拠**: `src/shared/notifications.ts:5-23`(StoredNotification)

<a id="st-d04"></a>

### ST-D04 ワークフローの実行結果 `WorkflowRun`

フィールドは `workflowId: Int`、`workflowName: String`、`conclusion: Conclusion`、`status: String`、`htmlUrl: String`、`workflowHtmlUrl: String`、`owner: String`、`repo: String` である。

- **根拠**: `src/shared/workflows.ts:23-32`(WorkflowRunResult)

<a id="st-d05"></a>

### ST-D05 定数

| 名前                | 値      | 根拠                                                               |
| ------------------- | ------- | ------------------------------------------------------------------ |
| `DEFAULT_INTERVAL`  | 15(分)  | `src/shared/settings.ts:8`(DEFAULT_INTERVAL_MINUTES)               |
| `MIN_INTERVAL`      | 15(分)  | `src/shared/settings.ts:15`(MIN_INTERVAL_MINUTES)                  |
| `DEFAULT_RETENTION` | 30(日)  | `src/shared/settings.ts:18`(DEFAULT_EXPIRED_RETENTION_DAYS)        |
| `STATUS_CHUNK`      | 50(件)  | `src/background/watchCycle.ts:104`(NOTIFICATION_STATUS_CHUNK_SIZE) |
| `SEARCH_LIMIT`      | 100(件) | `src/background/queries.ts:21`(WATCH_ISSUES_AND_PRS_QUERY)         |

## 2. 状態変数

「初期値」は、保存領域に値がないときに読み取られる値である。拡張は、インストール時に初期値を書き込まない。

### 2.1 `chrome.storage.sync`

| ID                        | 変数                            | 型              | 初期値 | 書き込む側 |
| ------------------------- | ------------------------------- | --------------- | ------ | ---------- |
| <a id="st-v01"></a>ST-V01 | `sync.repos`                    | `Seq<Repo>`     | `[]`   | 設定画面   |
| <a id="st-v02"></a>ST-V02 | `sync.workflows`                | `Seq<Workflow>` | `[]`   | 設定画面   |
| <a id="st-v03"></a>ST-V03 | `sync.intervalMinutes`          | `Number`        | 15     | 設定画面   |
| <a id="st-v04"></a>ST-V04 | `sync.isWatchPaused`            | `Bool`          | 偽     | popup      |
| <a id="st-v05"></a>ST-V05 | `sync.notifyDraftPr`            | `Bool`          | 真     | 設定画面   |
| <a id="st-v06"></a>ST-V06 | `sync.autoRemoveClosed`         | `Bool`          | 真     | 設定画面   |
| <a id="st-v07"></a>ST-V07 | `sync.notifyIssues`             | `Bool`          | 真     | 設定画面   |
| <a id="st-v08"></a>ST-V08 | `sync.notifyAssignedIssuesOnly` | `Bool`          | 偽     | 設定画面   |
| <a id="st-v09"></a>ST-V09 | `sync.autoRemoveExpired`        | `Bool`          | 真     | 設定画面   |
| <a id="st-v10"></a>ST-V10 | `sync.expiredRetentionDays`     | `Number`        | 30     | 設定画面   |

- **根拠**: `src/background/watchCycle.ts:218-262`(loadSyncSettings)、`src/options/optionsApp.tsx:183-196`(handleSubmit)、`src/popup/App.tsx:634`(toggleScheduledWatchPause)

### 2.2 `chrome.storage.local`

| ID                        | 変数                           | 型                        | 初期値 | 書き込む側                                    |
| ------------------------- | ------------------------------ | ------------------------- | ------ | --------------------------------------------- |
| <a id="st-v11"></a>ST-V11 | `local.lastCheckedAt`          | `Instant?`                | `none` | 監視サイクル、設定画面(`none` に戻すだけ)     |
| <a id="st-v12"></a>ST-V12 | `local.notifications`          | `Seq<StoredNotification>` | `[]`   | 監視サイクル、SW の起動処理、popup            |
| <a id="st-v13"></a>ST-V13 | `local.readNotificationIds`    | `Seq<NodeId>`             | `[]`   | 監視サイクル、popup                           |
| <a id="st-v14"></a>ST-V14 | `local.badgeCount`             | `Int`                     | 0      | 監視サイクル、SW の起動処理、popup            |
| <a id="st-v15"></a>ST-V15 | `local.workflowRuns`           | `Seq<WorkflowRun>`        | `[]`   | 監視サイクル                                  |
| <a id="st-v16"></a>ST-V16 | `local.viewerLogin`            | `String?`                 | `none` | 監視サイクル                                  |
| <a id="st-v17"></a>ST-V17 | `local.viewerLoginPatKey`      | `String?`                 | `none` | 監視サイクル                                  |
| <a id="st-v18"></a>ST-V18 | `local.encryptedPat`           | `EncryptedPat?`           | `none` | `05-credentials.md` で定める                  |
| <a id="st-v19"></a>ST-V19 | `local.patCurrentStartupAt`    | `String?`                 | `none` | `05-credentials.md` で定める                  |
| <a id="st-v20"></a>ST-V20 | `local.patPreviousStartupAt`   | `String?`                 | `none` | `05-credentials.md` で定める                  |
| <a id="st-v21"></a>ST-V21 | `local.latestReleaseVersion`   | `String?`                 | `none` | 最新版の確認([EX-T01](09-external.md#ex-t01)) |
| <a id="st-v22"></a>ST-V22 | `local.latestReleaseCheckedAt` | `Instant?`                | `none` | 最新版の確認([EX-T01](09-external.md#ex-t01)) |

- **根拠**: `src/background/runtimeStorage.ts:18-26`(LOCAL_RUNTIME_DEFAULTS)、`src/shared/patStorage.ts:9-13`(PAT_STORAGE_DEFAULTS)、`src/shared/releaseCheck.ts:21-24`(LATEST_RELEASE_DEFAULTS)、`src/options/optionsApp.tsx:248`(handleResetLastCheckedAt)

### 2.3 background のメモリ

| ID                        | 変数              | 型                                                     | 初期値        | 意味                                                                       |
| ------------------------- | ----------------- | ------------------------------------------------------ | ------------- | -------------------------------------------------------------------------- |
| <a id="st-v23"></a>ST-V23 | `bg.cycle`        | `idle` または実行中の段階                              | `idle`        | 監視サイクルの進み具合。段階は [WC-D02](04-watch-cycle.md#wc-d02) で定める |
| <a id="st-v24"></a>ST-V24 | `bg.runtimeState` | `{ viewerLogin?, viewerLoginPatKey?, lastCheckedAt? }` | すべて `none` | `local` の同名の値の写し                                                   |

- `bg.cycle` は、コードの `runningWatchCycle`(実行中の Promise)と、サイクル内の処理位置をまとめて表した変数である。
- `bg.runtimeState` はサイクルのたびに `local` から上書きされるため、独立した状態としての効果はない。
- SW が止まると、どちらも初期値に戻る。
- **根拠**: `src/background/watchCycle.ts:71-75`(RuntimeState)、`:108-119`(INITIAL_RUNTIME_STATE、runtimeState)、`:206-212`(hydrateRuntimeState)、`:654`(runningWatchCycle)

### 2.4 popup のメモリ

通知の保存に影響する変数だけをここで定める。ほかは `07-popup.md` で定める。

| ID                        | 変数                  | 型                                                          | 初期値           | 意味                           |
| ------------------------- | --------------------- | ----------------------------------------------------------- | ---------------- | ------------------------------ |
| <a id="st-v25"></a>ST-V25 | `popup.notifications` | `Seq<StoredNotification>`                                   | `[]`             | 最後に読み込んだ通知の写し     |
| <a id="st-v26"></a>ST-V26 | `popup.readIds`       | `Set<NodeId>`                                               | `∅`              | 既読 ID の写し                 |
| <a id="st-v27"></a>ST-V27 | `popup.workflowRuns`  | `Seq<WorkflowRun>`                                          | `[]`             | 最後に読み込んだ実行結果の写し |
| <a id="st-v28"></a>ST-V28 | `popup.filter`        | `{ notifyDraftPr, notifyIssues, notifyAssignedIssuesOnly }` | `{ 真, 真, 偽 }` | 通知の絞り込み設定の写し       |

- popup は `local` の変更を監視しない。写しが更新されるのは [NS-T01](03-notification-store.md#ns-t01) のときだけである。
- **根拠**: `src/popup/App.tsx:337-341`、`:349-351`(notificationsRef、readIdsRef、filterSettingsRef)、`:421-432`(handleStorageChanged)

### 2.5 Chrome が持つ状態

| ID                        | 変数               | 型                             | 初期値 | 意味                                       |
| ------------------------- | ------------------ | ------------------------------ | ------ | ------------------------------------------ |
| <a id="st-v29"></a>ST-V29 | `chrome.alarm`     | `{ periodInMinutes: Number }?` | `none` | 名前が `repo-watcher-watch` の周期アラーム |
| <a id="st-v30"></a>ST-V30 | `chrome.badgeText` | `String`                       | `""`   | アイコンに表示中のバッジの文字列           |

- **根拠**: `src/background/watchCycle.ts:101`(WATCH_ALARM_NAME)、`:341-346`(setBadge)、`:675-686`(setupAlarms)

## 3. 読み込み時の正規化

保存領域の値は、型が保証されていない。background は読むたびに次の関数で値を整える。ほかの文書で `sync.x` や `local.x` を読むと書いた場合は、正規化した後の値を指す。

<a id="st-d06"></a>

### ST-D06 `sync` の正規化

| 変数                                                  | 保存されている値 `v` から得る値                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `sync.repos`                                          | `v` のまま。配列でない場合や空の場合は、サイクルが [WC-T05](04-watch-cycle.md#wc-t05) で読み飛ばされる |
| `sync.workflows`                                      | `v` が配列なら `v`、それ以外は `[]`                                                                    |
| `sync.intervalMinutes`                                | `Number(v)`。0 または数でなければ 15                                                                   |
| `sync.expiredRetentionDays`                           | `Number(v)`。0 または数でなければ 30。負の数はそのまま通る                                             |
| `sync.isWatchPaused`、`sync.notifyAssignedIssuesOnly` | `Boolean(v)`                                                                                           |
| そのほかの真偽値                                      | `v` がなければ真、あれば `Boolean(v)`                                                                  |

- 配列の要素の形は検査しない。
- **根拠**: `src/background/watchCycle.ts:245-256`(loadSyncSettings)

<a id="st-d07"></a>

### ST-D07 `local` の正規化

| 変数                                                                     | 保存されている値 `v` から得る値         |
| ------------------------------------------------------------------------ | --------------------------------------- |
| `local.lastCheckedAt`、`local.viewerLogin`、`local.viewerLoginPatKey`    | `v` が文字列なら `v`、それ以外は `none` |
| `local.notifications`、`local.readNotificationIds`、`local.workflowRuns` | `v` が配列なら `v`、それ以外は `[]`     |
| `local.badgeCount`                                                       | `Number(v ?? 0)`                        |

- 配列の要素の形と、`lastCheckedAt` が日時として読めるかは検査しない。読めない文字列が入っていると、サイクルは [WC-T07](04-watch-cycle.md#wc-t07) で失敗する。拡張自身が書くのは、秒精度の ISO 8601 文字列か `none` だけである。
- **根拠**: `src/background/runtimeStorage.ts:32-46`(loadLocalRuntimeStorage)

## 4. 不変条件

<a id="st-i01"></a>

### ST-I01 通知の ID は重複しない

`∀ i ≠ j : local.notifications[i].id ≠ local.notifications[j].id`

- **判定**: 成立
- **理由**: 通知を増やすのは [NS-D09](03-notification-store.md#ns-d09) の `reconcile` だけで、結果は ID をキーとする対応表から作られる。ほかの遷移は、一部を取り除くか、`reconcile` が作った列の写しを書く。

<a id="st-i02"></a>

### ST-I02 `id` と `sourceNodeId` は等しい

`∀ n ∈ local.notifications : n.id = n.sourceNodeId`

- **判定**: 成立
- **理由**: [DT-D11](02-detection.md#dt-d11) が両方に同じ値を入れ、[NS-D08](03-notification-store.md#ns-d08) は両方を既存の値のまま保つ。

<a id="st-i03"></a>

### ST-I03 `new` と `updated` は同時に付かない

`∀ n ∈ local.notifications : ¬(new ∈ n.kinds ∧ updated ∈ n.kinds)`

- **判定**: 成立
- **理由**: [DT-I01](02-detection.md#dt-i01) と [NS-D08](03-notification-store.md#ns-d08) による。

<a id="st-i04"></a>

### ST-I04 承認済みと変更要求は同時に真にならない

`∀ n ∈ local.notifications : ¬(n.isApproved = 真 ∧ n.isChangesRequested = 真)`

- **判定**: 成立
- **理由**: 2 つの値は、つねに同じ `reviewDecision` から同時に決まり、同時に書き換わる([DT-D11](02-detection.md#dt-d11)、[NS-D08](03-notification-store.md#ns-d08)、[NS-D10](03-notification-store.md#ns-d10))。

<a id="st-i05"></a>

### ST-I05 保存された通知は種別を 1 つ以上持つ

`∀ n ∈ local.notifications : n.kinds ≠ ∅`

- **判定**: 成立
- **理由**: サイクルは種別が空の通知を捨て([DT-D13](02-detection.md#dt-d13))、統合では、種別は和集合から `new` を除くことしかしない。`new` を除くのは `updated` があるときだけなので、空にはならない。

<a id="st-i06"></a>

### ST-I06 既読 ID は保存された通知の ID である

`∀ r ∈ local.readNotificationIds : r ∈ ids(local.notifications)`

- **判定**: 不成立
- **反例 1**: 既読の通知が期限切れで消える([WC-T02](04-watch-cycle.md#wc-t02))。このとき既読 ID は残る。【実行】
- **反例 2**: popup を開いたまま監視サイクルが終わると、既読の通知は消えるが `popup.readIds` には残る。その後に popup で既読を切り替えると、消えた通知の ID が書き戻される([NS-T03](03-notification-store.md#ns-t03))。【実行】
- **影響**: 残った ID の項目が次のサイクルで検知されると、その検知は捨てられる([KG-21](90-known-gaps.md#kg-21))。【実行】

<a id="st-i07"></a>

### ST-I07 バッジ数は保存された状態と一致する

`local.badgeCount = badge(local.notifications, local.readNotificationIds, local.workflowRuns, sync)`

`badge` は [NS-D06](03-notification-store.md#ns-d06) で定める。

- **判定**: 不成立
- **反例 1**: popup の写しの後始末が、古い実行結果で計算する([NS-T02](03-notification-store.md#ns-t02)、[KG-01](90-known-gaps.md#kg-01))。
- **反例 2**: `sync.notifyIssues` または `sync.notifyAssignedIssuesOnly` を変えても再計算されない([WC-T04](04-watch-cycle.md#wc-t04)、[KG-10](90-known-gaps.md#kg-10))。
- **成立する範囲**: 監視サイクルの保存([WC-T13](04-watch-cycle.md#wc-t13))の直後は、`sync` がサイクルの開始時から変わっていなければ成り立つ。
