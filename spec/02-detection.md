# 02 検知

この文書は、GitHub から得た項目のうち何を通知にするか、どの種別を付けるかを定める。すべて純関数であり、状態は変えない。呼び出す順序は [04-watch-cycle.md](04-watch-cycle.md) で定める。記法は [00-overview.md](00-overview.md) に従う。

## 1. 入力

<a id="dt-d01"></a>

### DT-D01 項目 `Node`

検索で得る項目 1 件を `Node` と書く。使うフィールドは次のとおりである。

| フィールド                 | 型                                         | 取得範囲                                          |
| -------------------------- | ------------------------------------------ | ------------------------------------------------- |
| `type`                     | `Issue` または `PullRequest`               |                                                   |
| `id`                       | `NodeId?`                                  |                                                   |
| `number` `title` `url`     | `Int` `String` `String`                    |                                                   |
| `createdAt` `updatedAt`    | `Instant`                                  |                                                   |
| `owner` `repo`             | `String`                                   |                                                   |
| `assignees`                | `Seq<String>`                              | 先頭 10 人のログイン名                            |
| `body`                     | `String?`                                  |                                                   |
| `comments`                 | `{ total: Int, items: Seq<Comment> }`      | `items` は末尾 20 件                              |
| `reviewThreads`            | `Seq<{ total: Int, items: Seq<Comment> }>` | PR だけ。末尾 20 スレッド、各スレッドの末尾 20 件 |
| `isDraft` `reviewDecision` | `Bool?` `String?`                          | PR だけ                                           |

`Comment` は `body`、`url`、`createdAt`、`updatedAt?` を持つ。検索で得る `reviewThreads` のコメントには `body` と `updatedAt` がない。

- 取得範囲から外れた担当者とコメントは、どの判定にも使われない。たとえば、前回の監視から 21 件以上のコメントが付いた項目では、古い側のコメントに書かれたメンションは検知されない。
- 項目とコメントの作成者は、取得するが使わない。このため、閲覧者自身の作成や更新も検知する。これは不具合ではなく仕様である([KG-11](90-known-gaps.md#kg-11) の決定)。
- **根拠**: `src/background/queries.ts:17-95`(WATCH_ISSUES_AND_PRS_QUERY)、`src/background/watchLogic.ts:44-69`(IssueOrPullRequestNode)

<a id="dt-d02"></a>

### DT-D02 レビュースレッド `PullRequestThreads`

スレッド検知のために、PR ごとに別の問い合わせで得る。PR の `id` と、末尾 20 スレッドの `isResolved` と `items`(末尾 20 件。`body` と `createdAt` を持つ)からなる。

- **根拠**: `src/background/queries.ts:132-164`(WATCH_REVIEW_THREADS_QUERY)

## 2. 検索条件

<a id="dt-d03"></a>

### DT-D03 検索条件 `repoQuery(repos, T, target)`

次の 3 つを空白でつないだ文字列である。

1. `repos` の各要素の `repo:<owner>/<name>` を空白でつないだもの
2. `target` が PR なら `is:pr is:open`、Issue なら `is:issue state:open`
3. `updated:><T>`。`T` は秒精度の ISO 8601 文字列

- 意味は「`repos` のどれかに属し、open で、`updatedAt > T` の項目」である([EX-A01](09-external.md#ex-a01))。
- 1 回の検索で得るのは最大 100 件で、続きは取得しない。これは、GitHub API の制約のために検索件数を絞るもので、仕様である([KG-04](90-known-gaps.md#kg-04) の決定)。並び順は指定しない。
- close された項目は検索に現れないため、close したこと自体は通知にならない。
- **根拠**: `src/background/watchLogic.ts:169-175`(buildRepoQuery)、`src/background/queries.ts:21`(`first: 100`)

## 3. 判定に使う述語

以下で `T` は基準時刻、`viewer` は閲覧者のログイン名である。

<a id="dt-d04"></a>

### DT-D04 時刻の比較 `after(t, T)`

`after(t, T) ⇔ t ≠ none ∧ t > T`

- 等しい時刻は偽になる。日時として読めない文字列も偽になる。
- **根拠**: `src/background/watchLogic.ts:139-145`(isDateAfter)

<a id="dt-d05"></a>

### DT-D05 メンションの有無 `mentions(text, viewer)`

`mentions(text, viewer) ⇔ text ≠ none ∧ lower(text) に lower("@" + viewer) が現れ、その直前と直後の文字がどちらも isLoginChar でない`

- `isLoginChar(c)` は、`c` が英数字、`-`、`_` のどれかであることとする。文字列の端では偽とする。`_` を含めるのは、`@kohei_` のような別の名前と区別するためである。
- `viewer = "kohei"` のとき、`@kohei2` と `user@kohei` は偽になる。`(@Kohei)` は真になる。
- コード ブロックの中も調べる。GitHub がメンションと認める規則とは異なる場合がある。
- **根拠**: `src/background/watchLogic.ts:153-160`(includesMention)

<a id="dt-d06"></a>

### DT-D06 新規と更新 `isNew` `isUpdated`

- `isNew(n, T) ⇔ after(n.createdAt, T)`
- `isUpdated(n, T) ⇔ ¬after(n.createdAt, T) ∧ after(n.updatedAt, T)`
- **根拠**: `src/background/watchLogic.ts:183-185`(isNewNotificationCandidate)、`:193-195`(isUpdatedNotificationCandidate)

<a id="dt-d07"></a>

### DT-D07 メンションの検知 `isMention`

`isMention(n, T, viewer) ⇔`
`(mentions(n.body, viewer) ∧ after(n.createdAt, T))`
`∨ (∃ c ∈ n.comments.items : mentions(c.body, viewer) ∧ after(c.updatedAt ?? c.createdAt, T))`

- 本文のメンションは、項目が新しいときだけ数える。既存の項目の本文を編集してメンションを足しても、`mention` は付かない(`updated` は付く)。
- コメントは、編集された場合も数える。`T` より前からメンションがあるコメントを編集しただけでも真になる。
- レビューコメントのメンションは数えない。
- **根拠**: `src/background/watchLogic.ts:227-242`(hasMentionNotification)

<a id="dt-d08"></a>

### DT-D08 担当項目へのコメントの検知 `isAssignee`

`isAssignee(n, T, viewer) ⇔ viewer ∈ n.assignees ∧ (∃ c ∈ n.comments.items : after(c.updatedAt ?? c.createdAt, T))`

- ログイン名は大文字と小文字を区別して比べる。DT-D05 とは異なる。
- レビューコメントは数えない。
- 担当になったことだけでは `assignee` は付かない。
- **根拠**: `src/background/watchLogic.ts:204-218`(hasAssigneeCommentNotification)

<a id="dt-d09"></a>

### DT-D09 スレッドの検知 `isThread`

`isThread(p, T, viewer) ⇔ ∃ th ∈ p.threads :`
`¬th.isResolved`
`∧ (∃ c ∈ th.items : ¬after(c.createdAt, T) ∧ mentions(c.body, viewer))`
`∧ (∃ c ∈ th.items : after(c.createdAt, T))`

- コメントの編集は数えない。DT-D07 とは異なる。
- スレッド内の最初のメンションが `T` より後の場合は、`thread` は付かない。次のサイクル以降に新しいコメントが付いたときに初めて付く。
- **根拠**: `src/background/watchLogic.ts:265-289`(hasMentionThreadNotification)

## 4. 通知の組み立て

<a id="dt-d10"></a>

### DT-D10 コメント数と最新コメント

- `commentCount(n)` は、Issue なら `n.comments.total`、PR なら `n.comments.total + Σ_{th ∈ n.reviewThreads} th.total` である。
- `latestCommentUrl(n)` は、`n.comments.items` と全 `reviewThreads` の `items` のうち、`createdAt` が最大のコメントの `url` である。最大が複数あれば、この並びで最初のものを選ぶ。コメントがなければ `none` である。
- PR のコメント数は末尾 20 スレッド分しか足さないため、スレッドが 21 以上あると実際より少なくなる。
- **根拠**: `src/background/watchLogic.ts:98-109`(computeCommentCount)、`:119-131`(pickLatestCommentUrl)

<a id="dt-d11"></a>

### DT-D11 通知への変換 `toStored(n, kinds, D, viewer)`

| フィールド                         | 値                                                                |
| ---------------------------------- | ----------------------------------------------------------------- |
| `id`、`sourceNodeId`               | `n.id ?? "<owner>/<repo>#<number>"`                               |
| `kinds`                            | `kinds`                                                           |
| `isPullRequest`                    | `n.type = PullRequest`                                            |
| `isDraft`                          | PR なら `n.isDraft = 真`、Issue なら `none`                       |
| `isApproved`                       | PR なら `n.reviewDecision = APPROVED`、Issue なら `none`          |
| `isChangesRequested`               | PR なら `n.reviewDecision = CHANGES_REQUESTED`、Issue なら `none` |
| `isViewerAssignee`                 | Issue なら `viewer ∈ n.assignees`、PR なら `none`                 |
| `detectedAt`                       | `D`                                                               |
| `commentCount`、`latestCommentUrl` | DT-D10 の値                                                       |
| `isPresentInLatestResult`          | 真                                                                |
| そのほか                           | `n` の同名の値                                                    |

- リポジトリの情報がない項目からは通知を作らない。
- **根拠**: `src/background/watchLogic.ts:299-341`(toStoredNotification)

<a id="dt-d12"></a>

### DT-D12 項目ごとの種別 `kindsOf(n, T, viewer)`

次の集合から、`updated` があれば `new` を除いたもの。

| 種別       | 含まれる条件               |
| ---------- | -------------------------- |
| `new`      | `isNew(n, T)`              |
| `updated`  | `isUpdated(n, T)`          |
| `mention`  | `isMention(n, T, viewer)`  |
| `assignee` | `isAssignee(n, T, viewer)` |

- [DT-I01](#dt-i01) により、`new` を除く処理がここで働くことはない。
- **根拠**: `src/background/watchLogic.ts:352-358`(resolveNotificationKinds)、`:370-400`(collectNotifications)

<a id="dt-d13"></a>

### DT-D13 検知結果 `detect(nodes, threads, T, viewer, D)`

1. `S = [toStored(n, kindsOf(n, T, viewer), D, viewer) : n ∈ nodes]`
2. `H = { p.id : p ∈ threads ∧ isThread(p, T, viewer) }`
3. `S` のうち `sourceNodeId ∈ H` の通知の `kinds` に `thread` を加える
4. 結果は `[s ∈ S : s.kinds ≠ ∅]`

`threads` を問い合わせる対象は、`nodes` のうち `type = PullRequest ∧ id ≠ none ∧ after(updatedAt, T)` の項目である。対象がなければ問い合わせず、`threads = []` とする。

- **根拠**: `src/background/watchLogic.ts:250-256`(getUpdatedPullRequestIds)、`:410-432`(applyThreadNotificationKinds)、`src/background/watchCycle.ts:464-483`(detectThreadNotifications)、`:661-663`(detectedNotifications)

<a id="dt-d14"></a>

### DT-D14 反映済みの更新の除外 `unprocessed(nodes, P)`

続けて行う検索の範囲は重なる([DT-D15](#dt-d15))。同じ更新を 2 回通知しないよう、反映済みの更新 `P = local.processedUpdates` を検索結果から除く。

`unprocessed(nodes, P) = [n ∈ nodes : n.id = none ∨ P[n.id] ≠ n.updatedAt]`

次のサイクルのために記録する値は、次のとおりである。`T'` は次の基準時刻、`S` は検索を送った時刻とする。

`processed(nodes, T', S) = { n.id ↦ n.updatedAt : n ∈ nodes ∧ after(n.updatedAt, T') ∧ n.updatedAt < sec(S) }`

- 検索と同じ秒の更新は記録しない。GitHub の時刻は秒精度なので、検索の後、同じ秒に起きた更新と区別できないためである。このため、検索と同じ秒の更新は、その間に既読にして取り除いていれば、もう一度通知される。漏らさないことを優先している。
- `local.lastCheckedAt = none` のサイクルは、`P` を使わず、検索結果をすべて調べる。
- **根拠**: `src/background/watchLogic.ts:556-561`(excludeProcessedUpdates)、`:573-584`(collectProcessedUpdates)

<a id="dt-d15"></a>

### DT-D15 次の基準時刻 `nextBaseline(T, S)`

`T` は今回の基準時刻、`S` は検索を送った時刻を GitHub の時計に換算したもの([EX-D03](09-external.md#ex-d03))、`OVERLAP` は 60 秒とする。

| 条件                                            | `nextBaseline(T, S)`       |
| ----------------------------------------------- | -------------------------- |
| `T ≤ S`                                         | `sec(max(T, S − OVERLAP))` |
| `T > S`(時計のずれで基準時刻が未来になっている) | `sec(S − OVERLAP)`         |

- 60 秒重ねるのは、更新が検索に反映されるまでの遅れ([EX-A04](09-external.md#ex-a04))を吸収するためである。
- 重なった 60 秒の間に作られ、一度通知された項目が更新されると、項目の作成時刻が `T` より後のままなので、種別は `updated` ではなく `new` になる。
- **根拠**: `src/background/watchLogic.ts:524`(SEARCH_OVERLAP_MS)、`:543-548`(resolveNextLastCheckedAt)

## 5. 性質

<a id="dt-i01"></a>

### DT-I01 `new` と `updated` は排他である

`∀ n, T : ¬(isNew(n, T) ∧ isUpdated(n, T))`

- **判定**: 成立
- **理由**: `isUpdated` の定義が `¬isNew` を含む。

<a id="dt-i02"></a>

### DT-I02 検索条件に合う項目は必ず通知になる

`∀ n ∈ nodes : after(n.updatedAt, T) ⇒ (∃ s ∈ detect(…) : s.sourceNodeId = n.id)`

- **判定**: 条件つき成立。項目にリポジトリの情報と `id` があることを前提とする([EX-A01](09-external.md#ex-a01))。
- **理由**: `after(n.updatedAt, T)` なら、`createdAt` の値によって `isNew` か `isUpdated` のどちらかが真になる。
- **帰結**: `mention`、`assignee`、`thread` は、通知を作るかどうかには影響しない。すでに作られる通知に印を加えるだけである。

<a id="dt-i03"></a>

### DT-I03 検知した通知の ID は重複しない

`nodes` の `id` が重複しなければ、`detect(…)` の `id` も重複しない。

- **判定**: 条件つき成立。PR の検索と Issue の検索が同じ項目を返さないことを前提とする([EX-A01](09-external.md#ex-a01))。
- **補足**: 仮に重複しても、[NS-D09](03-notification-store.md#ns-d09) が ID 単位で統合する。

<a id="dt-i04"></a>

### DT-I04 判定は入力だけで決まる

`detect` は、引数だけから結果が決まり、保存された状態と現在時刻を読まない。

- **判定**: 成立
