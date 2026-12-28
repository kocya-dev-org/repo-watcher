# 03 通知の保存

この文書は、保存された通知の統合、既読、削除、絞り込み、バッジ計算を定める。前半は純関数、後半は popup が起こす状態遷移である。background が起こす遷移は [04-watch-cycle.md](04-watch-cycle.md) で定める。記法は [00-overview.md](00-overview.md) に従う。

以下で `N` は `Seq<StoredNotification>`、`R` は既読 ID の列である。

## 1. 既読

<a id="ns-d01"></a>

### NS-D01 有効な種別 `kinds(n)`

`kinds(n) = { k ∈ n.kinds : k は Kind の値 }`。`n.kinds` が `none` なら `∅` とする。

- **根拠**: `src/shared/notifications.ts:63-65`(getNotificationKinds)

<a id="ns-d02"></a>

### NS-D02 既読の取り除き `prune(N, R)`

`prune(N, R) = [n ∈ N : n.id ∉ R]`

- この関数を使う遷移は、同時に既読 ID を空にする。取り除いた通知も既読の記録も残らない。
- **根拠**: `src/shared/notifications.ts:240-256`(pruneReadNotifications)

<a id="ns-d03"></a>

### NS-D03 未読数 `unread(N, R)`

`unread(N, R) = #prune(N, R)`

- **根拠**: `src/shared/notifications.ts:201-204`(calculateUnreadCount)

<a id="ns-d04"></a>

### NS-D04 既読の反転 `toggle(R, id)`

- `id ∈ R` なら、`R` から `id` を除いたもの
- `id ∉ R` なら、`R` の末尾に `id` を加えたもの
- 同じファイルの `markNotificationAsRead`(既読にするだけの関数)は、拡張のどこからも呼ばれない。
- **根拠**: `src/shared/notifications.ts:226-232`(toggleNotificationRead)

## 2. 絞り込みとバッジ

<a id="ns-d05"></a>

### NS-D05 設定による絞り込み `visible(N, s)`

`s` は `notifyDraftPr`、`notifyIssues`、`notifyAssignedIssuesOnly` を持つ。

`visible(N, s) = [n ∈ N : draftOk(n) ∧ issueOk(n)]`

- `draftOk(n) ⇔ s.notifyDraftPr ∨ ¬(n.isPullRequest ∧ n.isDraft = 真)`
- `issueOk(n) ⇔ n.isPullRequest ∨ (s.notifyIssues ∧ (¬s.notifyAssignedIssuesOnly ∨ n.isViewerAssignee = 真))`

絞り込みは表示とバッジにだけ効く。外れた通知も保存され、設定を戻すと再び現れる。

- **根拠**: `src/shared/notifications.ts:126-135`(filterNotificationsByDraftSetting)、`:146-160`(filterNotificationsByIssueSettings)

<a id="ns-d06"></a>

### NS-D06 バッジ数 `badge(N, R, W, s)`

`badge(N, R, W, s) = unread(visible(N, s), R) + #[w ∈ W : isWorkflowFailure(w.conclusion)]`

- `isWorkflowFailure(c) ⇔ c ∈ { failure, timed_out, startup_failure, action_required }`。`06-workflows.md` の WF-D01 と同じである。
- popup のリポジトリの絞り込みは、バッジに影響しない。
- **根拠**: `src/background/watchCycle.ts:562-568`(reconcileAndPersistNotifications)、`:698-704`(restoreBadge)、`src/popup/App.tsx:390-393`(reloadPopupState)、`src/shared/workflows.ts:35-42`(isWorkflowFailure)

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
- **根拠**: `src/shared/notifications.ts:92-118`(mergeStoredNotifications)

<a id="ns-d09"></a>

### NS-D09 検知結果の取り込み `reconcile(N, R, I)`

`I` は今回検知した通知の列である。

1. `M := prune(N, R)` を、ID をキーとする順序付きの対応表とみなす
2. `I` の各 `i` を順に処理する
   - `i.id ∈ R` なら何もしない
   - `i.id` が `M` にあれば `M[i.id] := merge(M[i.id], i)`。位置は変えない
   - どちらでもなければ `i` を末尾に加える
3. 結果は `M` の値の列。既読 ID は空にする

- 手順 2 の最初の分岐により、既読にした後の新しい更新も捨てられる([KG-02](90-known-gaps.md#kg-02))。【実行】
- 関数は「追加または種別が変わった通知」の一覧も返すが、デバッグ用ログで件数を出すほかには使わない。
- **根拠**: `src/shared/notifications.ts:265-309`(reconcileNotificationState)

## 4. 項目の最新状態の反映

`L` は、通知元の項目の状態を GitHub に問い合わせた結果である。

- `L.open`: open である項目の ID の集合
- `L.info`: ID から、`commentCount` と、PR なら `isApproved`、`isChangesRequested`、`isDraft` への対応表

<a id="ns-d10"></a>

### NS-D10 状態の反映 `refresh(n, L)`

`n.sourceNodeId` が `L.info` にあれば、そこにあるフィールドを `n` に上書きする。なければ `n` のままとする。

- `title`、`latestCommentUrl`、`isViewerAssignee`、`detectedAt`、`kinds` は、この処理では変わらない。
- **根拠**: `src/background/watchLogic.ts:443-460`(applyLatestResultStatus)、`:480-501`(removeClosedNotifications)、`src/background/watchCycle.ts:439-458`(fetchLatestOpenNotificationNodeIds)

<a id="ns-d11"></a>

### NS-D11 close 済みの扱い `settle(N, L, autoRemoveClosed)`

| `autoRemoveClosed` | 結果                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------- |
| 真                 | `[refresh(n, L) : n ∈ N, n.sourceNodeId ∈ L.open]`                                     |
| 偽                 | `[refresh(n, L) with { isPresentInLatestResult = (n.sourceNodeId ∈ L.open) } : n ∈ N]` |

- `sourceNodeId` が空の通知は、真なら残し、偽なら `isPresentInLatestResult = 偽` とする。[ST-I02](01-state.md#st-i02) により、現在の実装が作る通知では起きない。
- 偽の場合、close 済みの通知も未読としてバッジに数える。popup は色を変えて表示する。
- 問い合わせ結果に含まれない項目は、close 済みと同じに扱う。結果が `null` の場合は [WC-T12](04-watch-cycle.md#wc-t12) で失敗する。
- **根拠**: `src/background/watchLogic.ts:437-461`(applyLatestResultStatus)、`:472-502`(removeClosedNotifications)

## 5. 期限切れ

<a id="ns-d12"></a>

### NS-D12 期限切れの取り除き `expire(N, t, days)`

- `days` が有限でないか 0 以下なら `N`
- それ以外は `[n ∈ N : n.detectedAt が日時として読めない ∨ t − n.detectedAt ≤ days × 86,400,000]`

- ちょうど `days` 日の通知は残る。既読か未読かは区別しない。
- 呼ばれるのは [WC-T02](04-watch-cycle.md#wc-t02) だけで、監視サイクルの中では呼ばれない。
- **根拠**: `src/shared/notifications.ts:174-193`(removeExpiredNotifications)

## 6. popup が起こす遷移

`s = popup.filter`、`fail(W) = #[w ∈ W : isWorkflowFailure(w.conclusion)]` とする。画面の操作との対応は `07-popup.md` で定める。

<a id="ns-t01"></a>

### NS-T01 再読み込み

次の 2 つの遷移からなる。間にほかの遷移が割り込める。

**NS-T01a 読み込み**

- **契機**: popup を開いたとき、`chrome.storage.sync` が変わったとき、手動更新が成功したとき
- **事前条件**: popup が開いている
- **事後条件**: `local` の通知、既読 ID、実行結果を `(N, R, W)` に、`sync` の絞り込み設定を `s'` に読み取る。2 つの読み取りは並行に行われ、順序は決まらない
- **不変**: 保存領域のすべての変数

**NS-T01b 反映**

- **事前条件**: NS-T01a の `(N, R, W)` と `s'` がそろった
- **事後条件**:
  - `N₁ = prune(N, R)`、`c = badge(N₁, [], W, s')` とする
  - `popup.notifications' = N₁`、`popup.readIds' = ∅`、`popup.workflowRuns' = W`、`popup.filter' = s'`
  - `#R > 0 ∨ #N₁ ≠ #N` なら、`local.notifications' = N₁`、`local.readNotificationIds' = []`、`local.badgeCount' = c`、`chrome.badgeText' = badgeText(c)`
  - そうでなく `#N₁ ≠ c` なら、`local.badgeCount' = c`、`chrome.badgeText' = badgeText(c)`
  - どちらでもなければ、保存領域とバッジは変わらない
- **不変**: ほかすべて
- **補足**: 2 番目の分岐は、保存されているバッジ数ではなく、絞り込み前の通知数 `#N₁` と比べている。このため、`local.badgeCount` が古くても `#N₁ = c` なら書き直さない。直後の NS-T02 がバッジを書くため、結果への影響は NS-T02 の値で決まる。
- **根拠**: `src/popup/App.tsx:386-419`(reloadPopupState)、`:421-432`(handleStorageChanged)、`:440-452`、`:559-576`(handleRefresh)

<a id="ns-t02"></a>

### NS-T02 再読み込みの後始末

- **契機**: `popup.workflowRuns` が新しい値に替わった後の再描画。NS-T01b は毎回新しい配列を入れるため、再読み込みのたびに 1 回起きる
- **事前条件**: `W_old` を、替わる前の `popup.workflowRuns` とする
- **事後条件**:
  - `N₁ = prune(popup.notifications, popup.readIds)`、`c = unread(visible(N₁, s), []) + fail(W_old)` とする
  - `local.notifications' = N₁`、`local.readNotificationIds' = []`、`local.badgeCount' = c`、`chrome.badgeText' = badgeText(c)`
- **不変**: ほかすべて
- **既知の問題**: popup を開いた直後は `W_old = []` なので、失敗ワークフローの分がバッジから消える([KG-01](90-known-gaps.md#kg-01))。【実行】
- **補足 1**: NS-T01b と NS-T02 の間に監視サイクルが通知を保存すると、NS-T02 がその結果を古い写しで上書きする。間はごく短い([KG-23](90-known-gaps.md#kg-23))。
- **補足 2**: popup を閉じたときには、この遷移は起きない([EX-A14](09-external.md#ex-a14)、[KG-14](90-known-gaps.md#kg-14))。このため、既読の通知は次に popup を開くか、次のサイクルが保存するまで残る。
- **根拠**: `src/popup/App.tsx:454-465`

<a id="ns-t03"></a>

### NS-T03 既読の切り替え

- **契機**: 通知 `id` の既読ボタンを押した
- **事前条件**: popup が開いていて、`id ∈ ids(popup.notifications)`
- **事後条件**:
  - `R₁ = toggle(popup.readIds, id)`、`c = badge(popup.notifications, R₁, popup.workflowRuns, s)` とする
  - `popup.readIds' = R₁`、`local.readNotificationIds' = R₁`、`local.badgeCount' = c`、`chrome.badgeText' = badgeText(c)`
- **不変**: `local.notifications`、`popup.notifications`、ほかすべて
- **補足 1**: 通知のリンクを開くだけでは既読にならない。
- **補足 2**: `popup.readIds` と `popup.notifications` は写しであり、読み込んだ後に監視サイクルが終わっていれば古い。その場合、消えた通知の ID を書き戻し([ST-I06](01-state.md#st-i06) の反例 2)、バッジ数には新しい通知を数えない。【実行】
- **既知の問題**: 補足 2 の書き戻しは [KG-21](90-known-gaps.md#kg-21) にあたる。
- **根拠**: `src/popup/App.tsx:471-488`(applyReadIds)、`:494-497`(toggleReadAndUpdate)、`src/popup/NotificationItem.tsx:56`

<a id="ns-t04"></a>

### NS-T04 既読の一括切り替え

- **契機**: 一括切り替えボタンを押した
- **事前条件**: popup が開いている。`V` を、選択中のタブとリポジトリの絞り込みで表示されている通知の ID の集合とする
- **事後条件**:
  - `V ≠ ∅ ∧ V ⊆ popup.readIds` なら `R₁ = popup.readIds \ V`、そうでなければ `R₁ = popup.readIds ∪ V` とする
  - 残りは NS-T03 と同じ
- **不変**: NS-T03 と同じ
- **根拠**: `src/popup/App.tsx:255-271`(getBulkReadState)、`:599-613`(toggleBulkReadState)

## 7. 性質

<a id="ns-i01"></a>

### NS-I01 取り込みは ID の重複を作らない

`N` の ID が重複しなければ、`reconcile(N, R, I)` の ID も重複しない。`I` の中の重複は問わない。

- **判定**: 成立

<a id="ns-i02"></a>

### NS-I02 取り込みは冪等である

`R = []` のとき、`reconcile(reconcile(N, [], I), [], I) = reconcile(N, [], I)`

- **判定**: 条件つき成立。`I` の ID が重複しないことを前提とし、`kinds` は集合として比べる。
- **使い道**: サイクルが保存の後、`lastCheckedAt` の更新の前に止まっても、同じ範囲を調べ直して通知が重複しないことの根拠になる([WC-I04](04-watch-cycle.md#wc-i04))。

<a id="ns-i03"></a>

### NS-I03 未読の通知は取り込みで消えない

`∀ n ∈ N : n.id ∉ R ⇒ n.id ∈ ids(reconcile(N, R, I))`

- **判定**: 成立

<a id="ns-i04"></a>

### NS-I04 検知した通知は取り込みで失われない

`∀ i ∈ I : i.id ∈ ids(reconcile(N, R, I))`

- **判定**: 不成立
- **反例**: `i.id ∈ R` のとき、`i` は捨てられる([KG-02](90-known-gaps.md#kg-02))。`R ∩ ids(I) = ∅` なら成り立つ。

<a id="ns-i05"></a>

### NS-I05 絞り込みの順序は結果に影響しない

draft の絞り込みと Issue の絞り込みは、どちらを先に行っても結果が同じである。

- **判定**: 成立

<a id="ns-i06"></a>

### NS-I06 既読の反転は 2 回で元に戻る

集合として `toggle(toggle(R, id), id) = R`

- **判定**: 条件つき成立。`R` に重複がないことを前提とする。
