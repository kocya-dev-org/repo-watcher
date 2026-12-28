# 07 popup

この文書は、拡張のアイコンから開く popup の状態、操作、表示を定める。記法は [00-overview.md](00-overview.md) に従う。

`local` の通知、既読 ID、バッジを書き換える次の遷移は [03-notification-store.md](03-notification-store.md) で定める。この文書では、それを起こす操作と、popup だけが持つ変数の変化を定める。

| 遷移 | 内容 |
| --- | --- |
| [NS-T01](03-notification-store.md#ns-t01) | 再読み込み |
| [NS-T02](03-notification-store.md#ns-t02) | 後始末 |
| [NS-T03](03-notification-store.md#ns-t03) | 既読の切り替え |
| [NS-T04](03-notification-store.md#ns-t04) | 一括切り替え |

## 1. 状態変数

通知、既読 ID、実行結果、絞り込み設定の写しは [ST-V25〜ST-V28](01-state.md#st-v25) で定めた。ここでは残りを定める。どれも popup のメモリにあり、保存されない。

| ID | 変数 | 型 | 初期値 | 意味 |
| --- | --- | --- | --- | --- |
| <a id="pu-v01"></a>PU-V01 | `popup.isLoading` | `Bool` | 真 | 最初の再読み込みが終わっていない |
| <a id="pu-v02"></a>PU-V02 | `popup.settings` | `{ repos: Seq<Repo>, isWatchPaused, notifyDraftPr, notifyIssues, notifyAssignedIssuesOnly }?` | `none` | 設定の写し。`repos` は [PU-D01](#pu-d01) を満たすものだけ |
| <a id="pu-v03"></a>PU-V03 | `popup.tab` | `pull_request` `issue` `workflow` | `pull_request` | 選択中のタブ |
| <a id="pu-v04"></a>PU-V04 | `popup.selectedRepos` | `Seq<String>`(`owner/name`) | `[]` | 絞り込みに選んだリポジトリ。空なら絞り込まない |
| <a id="pu-v05"></a>PU-V05 | `popup.collapsedRepos` | `Set<String>`(`owner/repo`) | `∅` | 折りたたんだ見出し。PR と Issue のタブで共有する |
| <a id="pu-v06"></a>PU-V06 | `popup.isRepoMenuOpen` | `Bool` | 偽 | メニュー内のリポジトリ一覧を開いている |
| <a id="pu-v07"></a>PU-V07 | `popup.isRefreshing` | `Bool` | 偽 | 手動更新の応答を待っている |
| <a id="pu-v08"></a>PU-V08 | `popup.refreshError` | `String?` | `none` | 最後の手動更新のエラー文 |
| <a id="pu-v09"></a>PU-V09 | `popup.hasUpdate` | `Bool` | 偽 | 新しい版がある |

- **根拠**: `src/popup/App.tsx:337-352`(App)

## 2. 定義

`repoKey(n) = n.owner + "/" + n.repo` とする(`src/popup/App.tsx:161-163`(getNotificationRepositoryValue))。

<a id="pu-d01"></a>

### PU-D01 有効なリポジトリ `validRepo(r)`

`validRepo(r) ⇔ r` はオブジェクトで、`r.owner` と `r.name` が空でない文字列である。

- **根拠**: `src/shared/repositories.ts:14-23`(isValidRepo)、`src/popup/App.tsx:296`(loadPopupSettings)

<a id="pu-d02"></a>

### PU-D02 絞り込みの選択肢 `repoOptions`

`popup.settings.repos` の `owner/name` から重複を除き、`localeCompare` の昇順に並べた列。`popup.settings = none` なら `[]`。通知にあっても設定にないリポジトリは含まない。

- **根拠**: `src/popup/App.tsx:220-229`(listRepositoryOptions)、`src/popup/App.tsx:499`(repositoryOptions)

<a id="pu-d03"></a>

### PU-D03 表示対象の通知 `visibleItems(tab)`

次を順に適用した列である。

1. `popup.notifications` を、`popup.settings` の通知設定で絞り込む([NS-D05](03-notification-store.md#ns-d05))。`popup.settings = none` なら既定値を使う。
2. `popup.selectedRepos ≠ []` なら、`repoKey(n) ∈ popup.selectedRepos` のものだけを残す。
3. `tab = pull_request` なら `isPullRequest` が真のもの、`tab = issue` なら偽のものを残す。`tab = workflow` なら `[]` とする。
4. `detectedAt` の降順に並べる。同じ時刻なら元の順を保つ。

- 折りたたんだ見出しの通知も `visible` に含まれる。
- **根拠**: `src/popup/App.tsx:501-507`(settingsFilteredNotifications、activeNotifications)、`src/popup/App.tsx:237-247`(filterNotificationsByRepositories)、`src/popup/App.tsx:135-154`(groupByType)

<a id="pu-d04"></a>

### PU-D04 表示対象の実行結果 `visibleRuns`

`popup.workflowRuns` のうち、`popup.selectedRepos = []` か `owner/repo ∈ popup.selectedRepos` のもの。`owner/repo`、`workflowName` の順に `localeCompare` の昇順で並べる。通知設定では絞り込まない。

- **根拠**: `src/popup/App.tsx:510-515`(visibleWorkflowRuns)

<a id="pu-d05"></a>

### PU-D05 一覧の既読状態 `bulkState`

`V = visibleItems(popup.tab)` とする。

| 条件(上から順) | `bulkState` |
| --- | --- |
| `V = []` | `all_unread` |
| `V` のどれも `popup.readIds` にない | `all_unread` |
| `V` のすべてが `popup.readIds` にある | `all_read` |
| それ以外 | `partial` |

- **根拠**: `src/popup/App.tsx:255-271`(getBulkReadState)

<a id="pu-d06"></a>

### PU-D06 版の比較 `newer(a, b)`

先頭の `v` と、最初の `-` か `+` より後ろを除き、`.` で分けた先頭 3 つを整数として左から比べる。欠けた部分と数でない部分は 0 とする。最初に違ったところで `a` が大きければ真、すべて同じなら偽である。

- **根拠**: `src/shared/releaseCheck.ts:62-84`(isNewerVersion)

## 3. 前提

<a id="pu-a01"></a>

### PU-A01 popup を閉じるとページごと破棄される

popup を閉じると、ページの JavaScript はその場で終わり、React の後始末は動かない。

- 【実行】ビルドした popup の HTML を Chromium のタブで開き、1 件を既読にして閉じた。`local.notifications` と `local.readNotificationIds` は閉じる前のままだった。アイコンから開く popup の窓では確かめていない。

## 4. 遷移

### 4.1 開く、読み直す、閉じる

<a id="pu-t01"></a>

### PU-T01 開く

- **契機**: 利用者が拡張のアイコンを押す
- **事前条件**: なし
- **事後条件**: `popup.*` がすべて初期値になる。[PU-T02](#pu-t02) と [PU-T03](#pu-t03) を始める
- **不変**: `sync.*`、`local.*`、`chrome.*`
- **根拠**: `src/popup/App.tsx:337-352`(App)、`src/popup/App.tsx:440-452`(useEffect)、`public/manifest.json:14-18`(default_popup)

<a id="pu-t02"></a>

### PU-T02 新しい版の有無を読む

- **契機**: [PU-T01](#pu-t01)
- **事前条件**: なし
- **事後条件**: `popup.hasUpdate' ⇔ local.latestReleaseVersion` が空でない文字列で、`newer(local.latestReleaseVersion, 自分の版)` が真
- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:358-366`(setHasUpdate)
- **既知の問題**: [KG-09](90-known-gaps.md#kg-09)
- **補足**: popup を開いている間に 1 回だけ読む。GitHub へは問い合わせない

<a id="pu-t03"></a>

### PU-T03 再読み込み

- **契機**: 次のどれか。[PU-T01](#pu-t01)、`sync` のどれかの変更([PU-T04](#pu-t04))、手動更新の成功([PU-T12](#pu-t12))
- **事前条件**: なし
- **事後条件**: [NS-T01](03-notification-store.md#ns-t01) に加えて、次のとおり
  - `popup.settings'` は、読み取った `sync` の値
  - `popup.selectedRepos' = [x ∈ popup.selectedRepos : x ∈ repoOptions']`
  - `repoOptions' = []` なら `popup.isRepoMenuOpen' = 偽`
  - `popup.isLoading' = 偽`
- **不変**: `popup.tab`、`popup.collapsedRepos`、`popup.isRefreshing`、`popup.refreshError`、`popup.hasUpdate`、`sync.*`
- **根拠**: `src/popup/App.tsx:386-419`(reloadPopupState)
- **補足**: `popup.workflowRuns` が必ず新しい列に入れ替わるため、続けて [NS-T02](03-notification-store.md#ns-t02) が起こる
- **既知の問題**: [KG-01](90-known-gaps.md#kg-01)

<a id="pu-t04"></a>

### PU-T04 設定の変更を受け取る

- **契機**: `chrome.storage.onChanged` が `sync` の変更を知らせる。どの項目の変更かは見ない
- **事前条件**: popup が開いている
- **事後条件**: [PU-T03](#pu-t03) を始める
- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:421-432`(handleStorageChanged)
- **既知の問題**: [KG-14](90-known-gaps.md#kg-14)(再読み込みは既読の通知を取り除くので、一時停止を切り替えただけでも、既読にした通知が一覧から消える)【実行】
- **補足**: `local` の変更は無視する。開いている間に定期の監視サイクルが終わっても、表示は変わらない【実行】

<a id="pu-t05"></a>

### PU-T05 閉じる

- **契機**: 利用者が popup の外を押すなどして popup を閉じる
- **事前条件**: なし
- **事後条件**: `popup.*` が消える
- **不変**: `sync.*`、`local.*`、`chrome.*`([PU-A01](#pu-a01))
- **根拠**: `src/popup/App.tsx:454-465`(useEffect の後始末)
- **既知の問題**: [KG-14](90-known-gaps.md#kg-14)(コードは閉じたときに既読の通知を取り除く意図だが、動かない。取り除かれるのは次の再読み込みか監視サイクルである)

### 4.2 既読

<a id="pu-t06"></a>

### PU-T06 1 件の既読を切り替える

- **契機**: 通知の左のチェックボックスを押す
- **事前条件**: その通知が表示されている
- **事後条件**: [NS-T03](03-notification-store.md#ns-t03)。通知は一覧に残り、チェックだけが変わる
- **不変**: NS-T03 で変わらないものすべて
- **根拠**: `src/popup/App.tsx:494-497`(toggleReadAndUpdate)、`src/popup/NotificationItem.tsx:55-68`(IconButton)
- **補足**: タイトルやコメント数のリンクを押しても既読にはならない

<a id="pu-t07"></a>

### PU-T07 一覧をまとめて切り替える

- **契機**: 一括切り替えのボタンを押す
- **事前条件**: `visibleItems(popup.tab) ≠ []`。したがって `workflow` のタブでは押せない
- **事後条件**: `V = visibleItems(popup.tab)` を対象に [NS-T04](03-notification-store.md#ns-t04) を行う
  - `bulkState = all_read` なら、`ids(V)` を既読から外す
  - それ以外なら、`ids(V)` を既読に加える
- **不変**: NS-T04 で変わらないものすべて。`V` にない通知の既読は変わらない
- **根拠**: `src/popup/App.tsx:599-613`(toggleBulkReadState)、`src/popup/App.tsx:701-707`(disabled)
- **補足**: 折りたたんだ見出しの通知も対象になる

### 4.3 タブと絞り込み

<a id="pu-t08"></a>

### PU-T08 タブを選ぶ

- **契機**: タブを押す
- **事前条件**: 選ぶタブ `t` が表示されている([PU-D07](#pu-d07))
- **事後条件**: `popup.tab' = t`
- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:578-582`(handleTabChange)

<a id="pu-t09"></a>

### PU-T09 表示できないタブから戻る

- **契機**: 描画の後の確認
- **事前条件**: `(popup.tab = issue ∧ popup.settings.notifyIssues = 偽) ∨ (popup.tab = workflow ∧ visibleRuns = [])`
- **事後条件**: `popup.tab' = pull_request`
- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:434-438`(setSelectedTab)、`src/popup/App.tsx:525-529`(setSelectedTab)

<a id="pu-t10"></a>

### PU-T10 リポジトリの絞り込みを切り替える

- **契機**: メニューのリポジトリ一覧で `x` を押す
- **事前条件**: `popup.isRepoMenuOpen = 真 ∧ x ∈ repoOptions`
- **事後条件**: `x ∈ popup.selectedRepos` なら取り除き、なければ末尾に加える
- **不変**: ほかすべて。バッジも変わらない
- **根拠**: `src/popup/App.tsx:588-594`(toggleRepositorySelection)

<a id="pu-t11"></a>

### PU-T11 開閉する

| 契機 | 事後条件 | 根拠 |
| --- | --- | --- |
| 通知の見出し `g` を押す | `popup.collapsedRepos` に `g` があれば取り除き、なければ加える | `src/popup/App.tsx:926-938`(setCollapsedRepositories) |
| メニューの「リポジトリ」を押す | `popup.isRepoMenuOpen' = ¬popup.isRepoMenuOpen` | `src/popup/App.tsx:748-750`(setIsRepositoryMenuOpen) |
| メニューが閉じる | `popup.isRepoMenuOpen' = 偽` | `src/popup/App.tsx:374-378`(handlePopoverToggle) |

- **事前条件**: なし
- **不変**: ほかすべて
- **補足**: ワークフローのタブの見出しは開閉できない

### 4.4 手動更新と一時停止

<a id="pu-t12"></a>

### PU-T12 手動更新

1 回の更新は、開始と、応答による終了の 2 段階である。

| 段階 | 契機 | 事前条件 | 事後条件 |
| --- | --- | --- | --- |
| 開始 | 更新のボタンを押す | `popup.isRefreshing = 偽` | `popup.refreshError' = none`、`popup.isRefreshing' = 真`。background に更新を要求する |
| 成功 | 応答 `{ ok: 真 }` | `popup.isRefreshing = 真` | [PU-T03](#pu-t03) を行い、それが終わると `popup.isRefreshing' = 偽` |
| 失敗 | 応答 `{ ok: 偽, errorMessage }` | 同上 | `popup.refreshError' = errorMessage`、`popup.isRefreshing' = 偽` |
| 通信の失敗 | `chrome.runtime.lastError` がある、または応答が空 | 同上 | `popup.refreshError'` は `lastError` の文面、または「応答がない」という文面。`popup.isRefreshing' = 偽` |

- **不変**: ほかすべて
- **根拠**: `src/popup/App.tsx:559-576`(handleRefresh)、`src/popup/App.tsx:310-326`(requestWatchCycleRefresh)、`src/background/eventListeners.ts:67-94`(onMessage)
- **補足**:
  - 一時停止中でも、設定を読み込む前でも押せる。
  - 失敗したときは再読み込みをしない。
  - background が返すエラー文は、画面の言語にかかわらず、拡張が作るものは日本語、GitHub が返すものは元の文面である。
  - 待ち時間の上限はない。

<a id="pu-t13"></a>

### PU-T13 定期監視の一時停止を切り替える

- **契機**: 一時停止または再開のボタンを押す
- **事前条件**: `popup.settings ≠ none`
- **事後条件**: `popup.settings.isWatchPaused' = b`、続けて `sync.isWatchPaused' = b`。ここで `b = ¬popup.settings.isWatchPaused`
- **不変**: ほかすべて
- **失敗時**: `sync` への書き込みの失敗は検出しない。表示だけが切り替わる
- **根拠**: `src/popup/App.tsx:627-640`(toggleScheduledWatchPause)
- **補足**: `sync` が変わるので [PU-T04](#pu-t04) が続き、background ではアラームが作り直される([WC-T04](04-watch-cycle.md#wc-t04))
- **既知の問題**: [KG-14](90-known-gaps.md#kg-14)

### 4.5 ほかの画面を開く

<a id="pu-t14"></a>

### PU-T14 ほかの画面を開く

| 契機 | 開くもの | 根拠 |
| --- | --- | --- |
| 通知のタイトル | `notification.url` を新しいタブで | `src/popup/NotificationItem.tsx:69-85`(notification.url) |
| コメント数。`commentCount > 0` で `latestCommentUrl` がある場合だけ | `latestCommentUrl` を新しいタブで | `src/popup/NotificationItem.tsx:32`(hasComments)、`src/popup/NotificationItem.tsx:150-161`(latestCommentUrl) |
| ワークフローの名前 | `workflowHtmlUrl` を新しいタブで | `src/popup/WorkflowItem.tsx:23-37`(workflowHtmlUrl) |
| ワークフローの結果 | `htmlUrl` を新しいタブで | `src/popup/WorkflowItem.tsx:38-40`(htmlUrl) |
| メニューの設定 | 設定画面。`popup.isRepoMenuOpen' = 偽` | `src/popup/App.tsx:535-539`(openOptions) |
| メニューのヘルプ | 日本語の UI なら `ja`、それ以外は `en` の説明ページ。`popup.isRepoMenuOpen' = 偽` | `src/popup/App.tsx:544-548`(openHelp)、`src/shared/linkUrls.ts:3-6`(getHelpUrl)、`src/shared/i18n.ts:17-19`(normalizeLanguage) |
| `NEW` の印。`popup.hasUpdate = 真` の場合だけ | Chrome ウェブストアのページ。`popup.isRepoMenuOpen' = 偽` | `src/popup/App.tsx:553-557`(openWebStore) |

- **不変**: ほかすべて。既読も変わらない

## 5. 表示

表示は状態だけから決まる。ここでは状態の意味を表すものだけを定める。

<a id="pu-d07"></a>

### PU-D07 表示するタブ

| タブ | 表示する条件 |
| --- | --- |
| `pull_request` | つねに |
| `issue` | `popup.settings = none ∨ popup.settings.notifyIssues = 真` |
| `workflow` | `visibleRuns ≠ []` |

- **根拠**: `src/popup/App.tsx:872-904`(Tab)

<a id="pu-d08"></a>

### PU-D08 本文

上から順に、最初に当てはまったものを表示する。

| 順 | 条件 | 表示 |
| --- | --- | --- |
| 1 | `popup.isLoading` | 読み込み中 |
| 2 | `popup.notifications = [] ∧ popup.workflowRuns = []` | 通知なし。タブも表示しない |
| 3 | 選択中のタブの対象(`visibleItems(popup.tab)` または `visibleRuns`)が空 | タブと、このタブには通知がないという文 |
| 4 | それ以外 | タブと、リポジトリごとの一覧 |

- 順 2 は絞り込む前の列で判定する。設定ですべて除外されている場合は順 3 になる。
- `popup.refreshError ≠ none` なら、その文面を本文の上に表示する。
- 見出しは `owner/repo` の `localeCompare` の昇順に並ぶ。
- **根拠**: `src/popup/App.tsx:850-910`(refreshError、isLoading、activeItemCount)、`src/popup/App.tsx:170-186`(groupByRepository)

<a id="pu-d09"></a>

### PU-D09 通知 1 件の表示

| 表示 | 条件または値 |
| --- | --- |
| チェック | `id ∈ popup.readIds` |
| 灰色の背景 | `isPresentInLatestResult = 偽` |
| ドラフトの印 | `isPullRequest ∧ isDraft = 真` |
| 承認済みの印 | `isApproved = 真` |
| 変更要求の印 | `isChangesRequested = 真` |
| 種別の印 | `kinds` の要素ごとに 1 つ。未知の値は無視する |
| コメント数 | `commentCount ?? 0` を 0 以上 99 以下に丸めた数 |
| リポジトリの色 | 設定の `owner/name` が一致するリポジトリの色。同じ名前が複数あれば後のもの。なければ `#0969da` |

- **根拠**: `src/popup/NotificationItem.tsx:25-32`(NotificationItem)、`src/popup/NotificationItem.tsx:96-148`(isDraft、isApproved、isChangesRequested、kindLabels)、`src/shared/notifications.ts:63-65`(getNotificationKinds)、`src/popup/App.tsx:193-213`(buildRepositoryColorMap、getNotificationColor)、`src/shared/repositories.ts:7`(DEFAULT_REPO_COLOR)

実行結果 1 件の表示は [WF-D03](06-workflows.md#wf-d03) で定める([KG-07](90-known-gaps.md#kg-07))。

<a id="pu-d10"></a>

### PU-D10 ボタンの状態

| ボタン | 表示 | 押せる条件 |
| --- | --- | --- |
| 一時停止 | `popup.settings.isWatchPaused` が真なら「再開」、それ以外は「一時停止」 | `popup.settings ≠ none` |
| 更新 | `popup.isRefreshing` なら「更新中」、それ以外は「更新」 | `¬popup.isRefreshing` |
| 一括切り替え | `all_read` なら「すべて未読」、`partial` なら「表示中を既読」、`all_unread` なら「すべて既読」 | `visibleItems(popup.tab) ≠ []` |
| メニュー | `popup.hasUpdate` なら青い点を付ける | つねに |

- **根拠**: `src/popup/App.tsx:615-622`(bulkReadButtonLabel、watchPauseButtonLabel、refreshButtonLabel)、`src/popup/App.tsx:666-732`(IconButton)

## 6. 不変条件と性質

<a id="pu-i01"></a>

### PU-I01 選択中のリポジトリは選択肢にある

`popup.isLoading = 偽 ⇒ ∀ x ∈ popup.selectedRepos : x ∈ repoOptions`

- **判定**: 成立
- **理由**: 加えるのは [PU-T10](#pu-t10) だけで、選択肢が変わる [PU-T03](#pu-t03) は、同じ更新で選択肢にないものを取り除く。

<a id="pu-i02"></a>

### PU-I02 選択中のタブは表示されている

描画後の確認([PU-T09](#pu-t09))が終わった時点で、`popup.tab` は [PU-D07](#pu-d07) の条件を満たす。

- **判定**: 成立
- **理由**: [PU-T09](#pu-t09) の事前条件は、[PU-D07](#pu-d07) の否定に等しい。

<a id="pu-i03"></a>

### PU-I03 リポジトリの絞り込みは保存とバッジに影響しない

[PU-T10](#pu-t10) は `sync.*`、`local.*`、`chrome.badgeText` を変えない。

- **判定**: 成立
- **理由**: `popup.selectedRepos` を読むのは表示と [PU-T07](#pu-t07) だけである。[PU-T07](#pu-t07) は対象の選び方に使うが、その後のバッジは絞り込みに関係なく全体から計算する(`src/popup/App.tsx:471-474`(applyReadIds))。

<a id="pu-i04"></a>

### PU-I04 既読にした通知は popup を閉じるまで一覧に残る

- **判定**: 不成立
- **反例**: 1 件を既読にし、一時停止のボタンを押す。[PU-T04](#pu-t04) から再読み込みが起こり、その通知が消える([KG-14](90-known-gaps.md#kg-14))。【実行】

<a id="pu-i05"></a>

### PU-I05 表示は保存された状態と一致する

`popup.isLoading = 偽 ⇒ popup.notifications = local.notifications ∧ popup.workflowRuns = local.workflowRuns`

- **判定**: 不成立
- **反例**: popup を開いたまま、アラームによる監視サイクルが終わる。`local` だけが変わる。【実行】(`local` を直接書き換えて確かめた)

<a id="pu-i06"></a>

### PU-I06 開いた直後のバッジは、未読数と失敗数の和である

- **判定**: 不成立
- **反例**: 未読 2 件、失敗したワークフロー 1 件、バッジ 3 の状態で開く。バッジは 2 になる([KG-01](90-known-gaps.md#kg-01))。【実行】
