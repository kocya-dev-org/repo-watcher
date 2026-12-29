# 03 通知の保存

この文書は、保存された通知の統合、既読、削除、絞り込み、バッジ計算を定める。前半は純関数と、保存状態を書き換える共通の手順、後半は popup の操作で起きる状態遷移である。background が起こす遷移は [04-watch-cycle.md](04-watch-cycle.md) で定める。記法は [00-overview.md](00-overview.md) に従う。

以下で `N` は `Seq<StoredNotification>`、`R` は既読 ID の列である。

## 1. 既読

<a id="ns-d01"></a>

### NS-D01 有効な種別 `kinds(n)`

`kinds(n) = { k ∈ n.kinds : k は Kind の値 }`。`n.kinds` が `none` なら `∅` とする。

- **根拠**: `src/shared/notifications.ts:63-65`(getNotificationKinds)

<a id="ns-d02"></a>

### NS-D02 既読の取り除き `prune(N, R)`

`prune(N, R) = [n ∈ N : n.id ∉ R]`

- この関数を使う遷移は [NS-D13](#ns-d13) を通るので、取り除いた通知の既読 ID も同時に消える。
- **根拠**: `src/shared/notifications.ts:231-237`(pruneReadNotifications)

<a id="ns-d03"></a>

### NS-D03 未読数 `unread(N, R)`

`unread(N, R) = #prune(N, R)`

- **根拠**: `src/shared/notifications.ts:206-209`(calculateUnreadCount)

<a id="ns-d04"></a>

### NS-D04 既読の設定と解除 `mark(R, V, b)`

`V` は対象の ID の集合である。

- `b = 真` なら、`R` の末尾に、`V` のうち `R` にないものを加えたもの
- `b = 偽` なら、`R` から `V` を除いたもの

`src/shared/notifications.ts` の `markNotificationAsRead`(既読にするだけの関数)は、拡張のどこからも呼ばれない。

- **根拠**: `src/popup/App.tsx:287-297`(withReadState)

## 2. 絞り込みとバッジ

<a id="ns-d05"></a>

### NS-D05 設定による絞り込み `visible(N, s)`

`s` は `notifyDraftPr`、`notifyIssues`、`notifyAssignedIssuesOnly` を持つ。

`visible(N, s) = [n ∈ N : draftOk(n) ∧ issueOk(n)]`

- `draftOk(n) ⇔ s.notifyDraftPr ∨ ¬(n.isPullRequest ∧ n.isDraft = 真)`
- `issueOk(n) ⇔ n.isPullRequest ∨ (s.notifyIssues ∧ (¬s.notifyAssignedIssuesOnly ∨ n.isViewerAssignee = 真))`

絞り込みは表示とバッジにだけ効く。外れた通知も保存され、設定を戻すと再び現れる。

- **根拠**: `src/shared/notifications.ts:107-116`(filterNotificationsByDraftSetting)、`:127-141`(filterNotificationsByIssueSettings)、`:156-165`(filterNotificationsBySettings)

<a id="ns-d06"></a>

### NS-D06 バッジ数 `badge(N, R, W, s)`

`badge(N, R, W, s) = unread(visible(N, s), R) + #[w ∈ W : isWorkflowFailure(w.conclusion)]`

- `isWorkflowFailure(c) ⇔ c ∈ { failure, timed_out, startup_failure, action_required }`。`06-workflows.md` の WF-D01 と同じである。
- popup のリポジトリの絞り込みは、バッジに影響しない。
- **根拠**: `src/shared/notificationStore.ts:40-48`(calculateBadgeCount)、`src/shared/workflows.ts:37-44`(isWorkflowFailure)

<a id="ns-d07"></a>

### NS-D07 バッジの文字列 `badgeText(c)`

`c > 0` なら `c` の 10 進表記、そうでなければ空文字列(バッジなし)。上限はない。

- **根拠**: `src/shared/notifications.ts:32-34`(formatBadgeText)

## 3. 統合

<a id="ns-d08"></a>

### NS-D08 同じ項目の通知の統合 `merge(cur, inc)`

`cur` は保存済みの通知、`inc` は今回検知した通知で、`cur.id = inc.id` とする。

| フィールド                                                                               | 結果                                                                                     |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `id`、`sourceNodeId`                                                                     | `cur` の値                                                                               |
| `kinds`                                                                                  | `K = kinds(cur) ∪ kinds(inc)` とし、`updated ∈ K` なら `K \ {new}`、そうでなければ `K`   |
| `detectedAt`                                                                             | `inc.detectedAt ≥ cur.detectedAt` なら `inc.detectedAt`、そうでなければ `cur.detectedAt` |
| `isPresentInLatestResult` `isDraft` `isViewerAssignee` `commentCount` `latestCommentUrl` | `inc` の値 `??` `cur` の値                                                               |
| そのほか(`isApproved`、`isChangesRequested`、`title`、`url` など)                        | `inc` の値。`inc` にキーがなければ `cur` の値                                            |

- 種別は、既読にして取り除かれるまで増えていく。ただし `new` は、`updated` が加わると消える。
- **根拠**: `src/shared/notifications.ts:73-99`(mergeStoredNotifications)

<a id="ns-d09"></a>

### NS-D09 検知結果の取り込み `reconcile(N, R, I)`

`I` は今回検知した通知の列である。結果は、通知の列と既読 ID の列の組である。

1. `M := N` を、ID をキーとする順序付きの対応表とみなす
2. `I` の各 `i` を順に処理する
   - `i.id` が `M` にあり、`i.id ∉ R` なら `M[i.id] := merge(M[i.id], i)`
   - `i.id` が `M` にあり、`i.id ∈ R` なら `M[i.id] := i`、`R := R \ {i.id}`。既読にした後の更新なので、前の種別を引き継がず、新しい未読の通知にする
   - `i.id` が `M` になければ `i` を末尾に加える
   - `M` にあった通知の位置は変えない
3. 結果は、`M` の値の列と `R`

- 検知されなかった既読の通知は、既読のまま残す。開いている popup の一覧に合わせるためである。取り除くのは [NS-T01](#ns-t01) と [NS-T02](#ns-t02) である。
- **根拠**: `src/shared/notifications.ts:249-273`(reconcileNotificationState)

## 4. 項目の最新状態の反映

`L` は、通知元の項目の状態を GitHub に問い合わせた結果である。

- `L.open`: open である項目の ID の集合
- `L.unresolved`: 状態を確認できなかった項目の ID の集合。GitHub が「存在しない」以外の理由で項目ごとのエラーを返したもの(一部の値だけを取得できなかったものを含む)と、問い合わせた後に保存された通知のものからなる
- `L.info`: ID から、`commentCount` と、PR なら `isApproved`、`isChangesRequested`、`isDraft` への対応表。`L.unresolved` の項目は含まない

<a id="ns-d10"></a>

### NS-D10 状態の反映 `refresh(n, L)`

`n.sourceNodeId` が `L.info` にあれば、そこにあるフィールドを `n` に上書きする。なければ `n` のままとする。

- `title`、`latestCommentUrl`、`isViewerAssignee`、`detectedAt`、`kinds` は、この処理では変わらない。
- **根拠**: `src/background/watchLogic.ts:440-474`(applyLatestResultStatus)、`:485-521`(removeClosedNotifications)、`src/background/watchCycle.ts:362-410`(fetchLatestNotificationStatus)

<a id="ns-d11"></a>

### NS-D11 close 済みの扱い `settle(N, L, autoRemoveClosed)`

`n.sourceNodeId ∈ L.unresolved` の通知は、どちらの設定でも `refresh(n, L)` とし、`isPresentInLatestResult` を変えずに残す。ほかの通知は次のとおりである。

| `autoRemoveClosed` | 結果                                                                         |
| ------------------ | ---------------------------------------------------------------------------- |
| 真                 | `n.sourceNodeId ∈ L.open` なら `refresh(n, L)`。そうでなければ取り除く       |
| 偽                 | `refresh(n, L) with { isPresentInLatestResult = (n.sourceNodeId ∈ L.open) }` |

- 削除された項目と、読む権限を失った項目(GitHub が `null` または「存在しない」と返すもの)は、close 済みと同じに扱う。
- `sourceNodeId` が空の通知は、真なら残し、偽なら `isPresentInLatestResult = 偽` とする。[ST-I02](01-state.md#st-i02) により、現在の実装が作る通知では起きない。
- 偽の場合、close 済みの通知も未読としてバッジに数える。popup は色を変えて表示する。
- **根拠**: `src/background/watchLogic.ts:440-474`(applyLatestResultStatus)、`:485-521`(removeClosedNotifications)

## 5. 期限切れ

<a id="ns-d12"></a>

### NS-D12 期限切れの取り除き `expire(N, t, days)`

- `days` が有限でないか 0 以下なら `N`
- それ以外は `[n ∈ N : n.detectedAt が日時として読めない ∨ t − n.detectedAt ≤ days × 86,400,000]`

- ちょうど `days` 日の通知は残る。既読か未読かは区別しない。
- 呼ばれるのは [WC-T02](04-watch-cycle.md#wc-t02) だけで、監視サイクルの中では呼ばれない。
- **根拠**: `src/shared/notifications.ts:179-198`(removeExpiredNotifications)

## 6. 保存状態の書き換え

<a id="ns-d13"></a>

### NS-D13 保存状態の更新 `update(g)`

通知、既読 ID、実行結果、バッジ数、反映済みの更新を書き換える唯一の手順である。`g` は、現在の `local` と `sync` から、変更する変数の新しい値を返す関数とする。

ロック([ST-D08](01-state.md#st-d08))の中で、次を行う。

1. `sync`、`local` の順に読む
2. `g` の結果を `local` に重ねて `x` とする
3. `x.readNotificationIds := [r ∈ x.readNotificationIds : r ∈ ids(x.notifications)]`
4. `x.badgeCount := badge(x.notifications, x.readNotificationIds, x.workflowRuns, sync)`
5. 変わった変数だけを、1 回の `set` で `local` に書く。変わったものがなければ書かない
6. `chrome.badgeText' = badgeText(x.badgeCount)`

- 1 回の `set` で書くので、一部だけが保存されることはない([EX-A07](09-external.md#ex-a07))。
- **失敗時**: 読み書きに失敗すると、`local` もバッジも変えずに、呼び出し元の処理を失敗させる。
- **根拠**: `src/shared/notificationStore.ts:69-90`(updateNotificationStore)

## 7. popup の操作で起きる遷移

画面の操作との対応は `07-popup.md` で定める。

<a id="ns-t01"></a>

### NS-T01 再読み込み

次の 2 つの遷移からなる。間にほかの遷移が割り込める。

**NS-T01a 既読の取り除きと読み込み**

- **契機**: popup を開いたとき、手動更新が成功したとき
- **事前条件**: popup が開いている
- **事後条件**: [NS-D13](#ns-d13) により `local.notifications' = prune(local.notifications, local.readNotificationIds)`。したがって `local.readNotificationIds' = []`
- **不変**: ほかすべて
- **失敗時**: 保存できなければ、`local` を変えずに読み、`prune` を適用した一覧を popup にだけ反映する

**NS-T01b 反映**

- **事前条件**: NS-T01a が終わった
- **事後条件**: `popup.readIds' = ∅`、`popup.notifications'`、`popup.workflowRuns'`、`popup.filter'` は、NS-T01a を終えた時点の値
- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:247-258`(loadPopupState)、`:368-378`(reloadPopupState)、`src/shared/notificationStore.ts:97-99`(pruneRead)

<a id="ns-t02"></a>

### NS-T02 popup を閉じた後の後始末

- **契機**: popup と background の接続が切れた。popup を閉じると起きる([PU-T05](07-popup.md#pu-t05)、[EX-A14](09-external.md#ex-a14))
- **事前条件**: なし
- **事後条件**: ほかに接続中の popup がなければ、[NS-D13](#ns-d13) により `local.notifications' = prune(local.notifications, local.readNotificationIds)`、`local.readNotificationIds' = []`。あれば、通知は変えない
- **不変**: ほかすべて
- **補足 1**: 実行するのは background である。popup のページは閉じると同時に破棄されるため、popup 自身では行えない。
- **補足 2**: SW が止まると接続も切れる。開いている popup は 1 秒後につなぎ直し、SW を起こす。止まってからつなぎ直すまでの間に popup を閉じた場合、この遷移は起きず、既読の通知は次に popup を開くまで残る。バッジには影響しない。
- **根拠**: `src/background/eventListeners.ts:73`(popupPorts)、`:80-85`、`src/popup/App.tsx:399-405`(connect)

<a id="ns-t03"></a>

### NS-T03 既読の切り替え

- **契機**: 通知 `id` の既読ボタンを押した
- **事前条件**: popup が開いていて、`id ∈ ids(popup.notifications)`
- **事後条件**: `b = (id ∉ popup.readIds)` とする
  - `popup.readIds' = mark(popup.readIds, {id}, b)`([NS-D04](#ns-d04))
  - 続けて、[NS-D13](#ns-d13) により `local.readNotificationIds' = mark(local.readNotificationIds, {id}, b)`
- **不変**: `local.notifications`、`popup.notifications`、ほかすべて
- **失敗時**: 保存できなければ、`popup.readIds` からこの操作の変更だけを取り消し、`popup.refreshError` にエラーを表示する
- **補足 1**: 通知のリンクを開くだけでは既読にならない。
- **補足 2**: 保存するのは、押した通知の既読だけである。popup の写しが古くても、ほかの通知の既読と、読み込んだ後に届いた通知は変わらない。
- **補足 3**: popup を開いている間に、監視サイクルが同じ項目の新しい更新を保存していても、popup の一覧には現れない。このとき既読にすると、見えていない更新も既読になる。
- **根拠**: `src/popup/App.tsx:439-466`(applyReadState)、`:472-474`(toggleReadAndUpdate)、`src/popup/NotificationItem.tsx:56`

<a id="ns-t04"></a>

### NS-T04 既読の一括切り替え

- **契機**: 一括切り替えボタンを押した
- **事前条件**: popup が開いている。`V` を、選択中のタブとリポジトリの絞り込みで表示されている通知の ID の集合とする
- **事後条件**: `b = ¬(V ≠ ∅ ∧ V ⊆ popup.readIds)` とし、`{id}` の代わりに `V` を対象として NS-T03 と同じ
- **不変**: NS-T03 と同じ
- **失敗時**: NS-T03 と同じ。続けて同じ通知を切り替えた操作があれば、その結果は残る
- **根拠**: `src/popup/App.tsx:223-239`(getBulkReadState)、`:576-581`(toggleBulkReadState)

## 8. 性質

<a id="ns-i01"></a>

### NS-I01 取り込みは ID の重複を作らない

`N` の ID が重複しなければ、`reconcile(N, R, I)` の ID も重複しない。`I` の中の重複は問わない。

- **判定**: 成立

<a id="ns-i02"></a>

### NS-I02 取り込みは冪等である

`R = []` のとき、`N₁` を `reconcile(N, [], I)` の通知の列とすると、`reconcile(N₁, [], I)` の通知の列は `N₁` に等しい。

- **判定**: 条件つき成立。`I` の ID が重複しないことを前提とし、`kinds` は集合として比べる。

<a id="ns-i03"></a>

### NS-I03 通知は取り込みで消えない

`∀ n ∈ N : n.id ∈ ids(reconcile(N, R, I) の通知の列)`

- **判定**: 成立

<a id="ns-i04"></a>

### NS-I04 検知した通知は、取り込みの後、未読で残る

`∀ i ∈ I : i.id ∈ ids(reconcile(N, R, I) の通知の列) ∧ i.id ∉ (reconcile(N, R, I) の既読 ID)`

- **判定**: 成立([KG-02](90-known-gaps.md#kg-02) の修正)

<a id="ns-i05"></a>

### NS-I05 絞り込みの順序は結果に影響しない

draft の絞り込みと Issue の絞り込みは、どちらを先に行っても結果が同じである。

- **判定**: 成立

<a id="ns-i06"></a>

### NS-I06 既読の設定は、解除すると元に戻る

集合として、`V ∩ R = ∅` のとき `mark(mark(R, V, 真), V, 偽) = R`

- **判定**: 成立
