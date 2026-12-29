# 06 ワークフローの監視

この文書は、GitHub Actions のワークフロー一覧と最新の実行結果の取得、失敗の判定、実行結果の列の作り方を定める。記法は [00-overview.md](00-overview.md) に従う。

- 型は [ST-D02](01-state.md#st-d02) の `Workflow` と [ST-D04](01-state.md#st-d04) の `WorkflowRun`、変数は [ST-V02](01-state.md#st-v02) の `sync.workflows` と [ST-V15](01-state.md#st-v15) の `local.workflowRuns` を使う。
- この文書は遷移を持たない。`local.workflowRuns` を書き換えるのは監視サイクルの保存([WC-T13](04-watch-cycle.md#wc-t13))と設定の変更の反映([WC-T18](04-watch-cycle.md#wc-t18))だけ、`sync.workflows` を書き換えるのは設定画面の保存([OP-T08](08-options.md#op-t08))だけである。
- 表示は [07-popup.md](07-popup.md)、対象を選ぶ画面は [08-options.md](08-options.md) で定める。

## 1. 定義

<a id="wf-d01"></a>

### WF-D01 失敗の判定 `isWorkflowFailure(c)`

`isWorkflowFailure(c) ⇔ c ∈ {failure, timed_out, startup_failure, action_required}`

- **根拠**: `src/shared/workflows.ts:37-44`(isWorkflowFailure)

<a id="wf-d02"></a>

### WF-D02 失敗数 `failures(W)`

`failures(W) = #[r ∈ W : isWorkflowFailure(r.conclusion)]`

この数がバッジ数に加わる。既読による除外はない。

- **根拠**: `src/shared/notificationStore.ts:40-48`(calculateBadgeCount)

<a id="wf-d03"></a>

### WF-D03 表示の分類 `resultLabel(c)`

| `conclusion` | `resultLabel` | 色 | `isWorkflowFailure` |
| --- | --- | --- | --- |
| `success` | `Success` | 成功 | 偽 |
| `failure` `timed_out` `startup_failure` `action_required` | `Failure` | 危険 | 真 |
| `none`(実行が終わっていない) | `In progress` | 灰色 | 偽 |
| `cancelled` | `Cancelled` | 灰色 | 偽 |
| `skipped` | `Skipped` | 灰色 | 偽 |
| そのほか(`neutral`、`stale`、未知の値) | `Other` | 灰色 | 偽 |

`resultLabel` は英語の画面での文言である。`status` は保存するが、表示にも判定にも使わない。待機中の実行も `In progress` になる。

- **根拠**: `src/shared/workflows.ts:53-73`(getWorkflowResultDisplay)、`src/popup/WorkflowItem.tsx:9-43`(WorkflowItem)

<a id="wf-d04"></a>

### WF-D04 最新の実行結果の取得 `fetchLatestRun(w, p)`

- **入力**: `w: Workflow`、PAT `p`
- **要求**: `GET /repos/{w.owner}/{w.name}/actions/workflows/{w.workflowId}/runs?per_page=1`
- **結果**: 次のどれか

| GitHub の応答 | 結果 |
| --- | --- |
| 状態が 2xx で、実行が 1 件以上ある | 先頭の実行から作った `WorkflowRun` |
| 状態が 2xx で、実行がない | `none` |
| 状態が 2xx でない、通信できない、JSON として読めない | `fail`(コードでは例外) |

`WorkflowRun` の値は次のとおりである。

| フィールド | 値 |
| --- | --- |
| `conclusion` `status` `htmlUrl` | 応答の `conclusion` `status` `html_url` |
| `workflowId` `workflowName` `owner` `repo` | `w` の `workflowId` `workflowName` `owner` `name` |
| `workflowHtmlUrl` | `https://github.com/{w.owner}/{w.name}/actions/workflows/{w.path から先頭の .github/workflows/ を除いたもの}` |

- ブランチや起動イベントでは絞り込まない。どのブランチの実行でも、先頭の 1 件が対象になる。
- 応答の `conclusion` が [ST-D01](01-state.md#st-d01) の範囲にあるかは検査しない。範囲外の値は、表示では `Other`、判定では失敗でないものになる。
- 待ち時間の上限はない。
- **根拠**: `src/shared/githubWorkflows.ts:35-56`(fetchLatestWorkflowRun)、`src/shared/githubWorkflows.ts:7-19`(githubGet)

<a id="wf-d05"></a>

### WF-D05 実行結果の列 `collectRuns(ws, res, W)`

`ws` をサイクルの開始時に読んだ `sync.workflows` のうち、`sync.repos` にあるリポジトリのもの、`res[i]` を `fetchLatestRun(ws[i], p)` の結果、`W` を保存する時点の `local.workflowRuns` とする。

各 `ws[i]` について次の値を求め、`none` を除いて `ws` の順に並べたものである。

| `res[i]` | 値 |
| --- | --- |
| `WorkflowRun` | `res[i]` |
| `none`(実行がない) | `none` |
| `fail` | `W` にある同じワークフローの結果。なければ `none` |

- 取得は全要素について並行に行い、すべての結果がそろうまで待つ。Issue と PR の検索とも並行に進む。
- `fail` は監視サイクルの成否に影響しない。記録は debug ビルドのログだけで、利用者には知らせない。前回の結果が残っていることも、画面からは分からない。
- **根拠**: `src/background/watchCycle.ts:502-546`(persistWatchCycle)、`:272-299`(loadSettings)、`src/background/logging.ts:2-12`(DEBUG_LOG_ENABLED)

<a id="wf-d06"></a>

### WF-D06 ワークフロー一覧の取得 `fetchWorkflows(repo, p)`

- **入力**: `repo: Repo`、PAT `p`
- **要求**: `GET /repos/{repo.owner}/{repo.name}/actions/workflows?per_page=100`
- **結果**: 状態が 2xx なら、応答の `workflows` を順に `Workflow` へ変えた列(項目がなければ `[]`)。それ以外は `fail`
- 取得するのは最初の 1 ページ、最大 100 件だけである。
- 有効なワークフローと無効なワークフローを区別しない。
- **根拠**: `src/shared/githubWorkflows.ts:21-33`(fetchRepositoryWorkflows)

<a id="wf-d07"></a>

### WF-D07 ワークフローのキー `wkey(w)`

`wkey(w) = (lower(w.owner), lower(w.name), w.workflowId)`。拡張は、`Workflow` が同じかをこのキーだけで判断する。`workflowName` と `path` の違いは見ない。

- **根拠**: `src/shared/workflows.ts:82-84`(getWorkflowKey)、`src/options/WorkflowDialog.tsx:19`(toKey)

## 2. ほかの遷移との関係

| 出来事 | `local.workflowRuns` | 根拠 |
| --- | --- | --- |
| 監視サイクルが保存まで進む | `collectRuns` の結果で置き換わる | `src/background/watchCycle.ts:502-546`(persistWatchCycle) |
| 監視サイクルが保存より前で終わる(`skipped` または失敗) | 変わらない | `src/background/watchCycle.ts:609-681`(runWatchCycle) |
| `sync.workflows` からワークフローが外れる、または `sync.repos` からそのリポジトリが外れる | その結果だけが消える([WC-T18](04-watch-cycle.md#wc-t18)) | `src/background/watchCycle.ts:597-599`(applySettingsChange) |
| `sync.workflows` にワークフローが加わる | 変わらない。次に保存まで進んだサイクルで加わる | 同上 |

一時停止、監視間隔、手動更新は通知と共通で、ワークフローだけの設定はない。

## 3. 不変条件と性質

<a id="wf-i01"></a>

### WF-I01 実行結果は設定の並びの一部である

[WC-T13](04-watch-cycle.md#wc-t13) の直後、`local.workflowRuns` のキー `(owner, repo, workflowId)` の列は、大文字と小文字を区別しなければ、サイクルの開始時に読んだ `sync.workflows` の `wkey` の列から、いくつかを取り除いたものである。

- **判定**: 成立
- **理由**: [WF-D05](#wf-d05) は並びを保ち、[WF-D04](#wf-d04) はキーを `w` から写す。残した前回の結果も、同じキーを持つ。

<a id="wf-i02"></a>

### WF-I02 失敗数が減るのは、GitHub 上の結果か監視対象が変わったときだけである

- **判定**: 成立
- **理由**: 取得に失敗したワークフローは、前回の結果を残す([WF-D05](#wf-d05))。

<a id="wf-i03"></a>

### WF-I03 `Failure` と表示する実行結果は、失敗として数える

`∀ r ∈ local.workflowRuns : resultLabel(r.conclusion) = Failure ⇒ isWorkflowFailure(r.conclusion)`

- **判定**: 成立
- 逆の `isWorkflowFailure(c) ⇒ resultLabel(c) = Failure` は成立する。

<a id="wf-i04"></a>

### WF-I04 監視するワークフローは、監視対象リポジトリのものである

`∀ w ∈ sync.workflows : ∃ r ∈ sync.repos : r.owner = w.owner ∧ r.name = w.name`

- **判定**: 条件つき成立。v1.2.1 までの版が保存した値と、ほかの端末の古い版が書いた値を除く
- **理由**: 設定画面は、保存するときに、`sync.repos` にないリポジトリのワークフローを除く([OP-T08](08-options.md#op-t08))。
- **補足**: 残っていても、監視サイクルは取得しない([WF-D05](#wf-d05))。

<a id="wf-i05"></a>

### WF-I05 ワークフローの名前は GitHub 上の名前と一致する

`local.workflowRuns` の `workflowName` は、GitHub 上の今の名前に等しい。

- **判定**: 不成立
- **反例**: 選んだ後に GitHub で名前を変える。`workflowName` と `path` は選んだときの値が使われ続ける。ワークフロー設定で OK を押すだけでは変わらず、選択を外して選び直すと変わる。
