# 08 設定画面(options)

この文書は、設定画面の状態と操作を定める。記法は [00-overview.md](00-overview.md) に従う。PAT の保存と削除の中身は [05-credentials.md](05-credentials.md)、ワークフロー一覧の取得は [06-workflows.md](06-workflows.md) で定める。

設定画面での編集は、保存を押すまで `options.form` の中だけにある。ダイアログの OK も `options.form` を変えるだけで、保存はしない。例外は、PAT の削除と最新取得日時のリセットで、押すとすぐに `local` へ書く。

## 1. 状態変数

| ID | 変数 | 型 | 初期値 | 意味 |
| --- | --- | --- | --- | --- |
| <a id="op-v01"></a>OP-V01 | `options.form` | [OP-D01](#op-d01) | [OP-D01](#op-d01) の初期値 | 編集中の設定 |
| <a id="op-v02"></a>OP-V02 | `options.hasSavedPat` | `Bool` | 偽 | 読み出せる PAT がある(最後に確かめた結果) |
| <a id="op-v03"></a>OP-V03 | `options.isSaving` | `Bool` | 偽 | 保存または PAT の削除の途中 |
| <a id="op-v04"></a>OP-V04 | `options.saveMessage` | `String?` | `none` | 成功の文 |
| <a id="op-v05"></a>OP-V05 | `options.saveError` | `String?` | `none` | 失敗の文 |
| <a id="op-v06"></a>OP-V06 | `options.lastCheckedAt` | `String?` | `none` | `local.lastCheckedAt` の写し |
| <a id="op-v07"></a>OP-V07 | `options.repoDialog` | `Seq<{ text: String, color: String }>?` | `none` | リポジトリ設定ダイアログの行。`none` なら閉じている |
| <a id="op-v08"></a>OP-V08 | `options.workflowDialog` | [OP-D04](#op-d04)`?` | `none` | ワークフロー設定ダイアログ。`none` なら閉じている |

- **根拠**: `src/options/optionsApp.tsx:65-83`(OptionsApp)、`src/options/RepositoryDialog.tsx:27-32`(editableRepos)、`src/options/WorkflowDialog.tsx:21-25`(WorkflowDialog)

## 2. 定義

<a id="op-d01"></a>

### OP-D01 編集中の設定 `Form`

| フィールド | 型 | 初期値 | 対応する変数 |
| --- | --- | --- | --- |
| `pat` | `String` | `""` | なし。保存済みの PAT は表示しない |
| `repos` | `Seq<Repo>` | `[]` | `sync.repos` |
| `workflows` | `Seq<Workflow>` | `[]` | `sync.workflows` |
| `intervalMinutes` | `Number` | 15 | `sync.intervalMinutes` |
| `notifyDraftPr` | `Bool` | 真 | `sync.notifyDraftPr` |
| `autoRemoveClosed` | `Bool` | 真 | `sync.autoRemoveClosed` |
| `notifyIssues` | `Bool` | 真 | `sync.notifyIssues` |
| `notifyAssignedIssuesOnly` | `Bool` | 偽 | `sync.notifyAssignedIssuesOnly` |
| `autoRemoveExpired` | `Bool` | 真 | `sync.autoRemoveExpired` |
| `expiredRetentionDays` | `Number` | 30 | `sync.expiredRetentionDays` |

`sync.isWatchPaused` は含まない。設定画面は、この値を読みも書きもしない。

- **根拠**: `src/options/optionsApp.tsx:18-29`(SettingsForm)、`src/options/optionsApp.tsx:65-76`(setForm)

<a id="op-d02"></a>

### OP-D02 保存する値 `toSync(form)`

`form` から `pat` を除き、次の 2 つを置き換えたもの。

| 項目 | 値 |
| --- | --- |
| `intervalMinutes` | `max(15, form.intervalMinutes)`。0 または数でなければ 15 |
| `notifyAssignedIssuesOnly` | `form.notifyIssues ∧ form.notifyAssignedIssuesOnly` |

ほかの項目は検査も変換もしない。

- **根拠**: `src/options/optionsApp.tsx:180-194`(intervalMinutes、notifyAssignedIssuesOnly)

<a id="op-d03"></a>

### OP-D03 リポジトリ名の読み取り `parseRepos(rows)`

各行の `text` の前後の空白を除き、最初の `/` で分ける。左を `owner`、右の残り全部を `name` とする。どちらかが空なら、その行を捨てる。順序は保つ。

| 入力 | 結果 |
| --- | --- |
| `a/b` | `owner = "a"`、`name = "b"` |
| `a/b/c` | `owner = "a"`、`name = "b/c"` |
| `https://github.com/a/b` | `owner = "https:"`、`name = "/github.com/a/b"` |
| `a / b` | `owner = "a "`、`name = " b"` |
| `a`、`a/`、`/b`、空 | 捨てる。知らせはない |

重複は取り除かない。GitHub に存在するかも確かめない。表の結果は【実行】で確かめた。

- **根拠**: `src/options/RepositoryDialog.tsx:121-126`(validRepos)
- **既知の問題**: [KG-18](90-known-gaps.md#kg-18)

<a id="op-d04"></a>

### OP-D04 ワークフロー設定ダイアログ `WorkflowDialogState`

| フィールド | 型 | 開いたときの値 |
| --- | --- | --- |
| `phase` | `loading` `ready` `error` | `loading` |
| `available` | `Seq<Workflow>` | `[]` |
| `selected` | `Seq<Workflow>` | `options.form.workflows` |
| `collapsed` | `Set<String>`(`owner/name`) | `∅` |

コードでは `phase` を `loading` と `error` の 2 つの変数で表す。

- **根拠**: `src/options/WorkflowDialog.tsx:21-25`(WorkflowDialog)

<a id="op-d05"></a>

### OP-D05 入力検査 `formValid(form)`

ブラウザは、次をすべて満たすときだけ送信を通す。

- `form.intervalMinutes` は 15 以上の整数である
- `form.autoRemoveExpired = 偽`、または `form.expiredRetentionDays` は 1 以上の整数である

自動削除を外すと日数の入力欄が無効になり、検査の対象から外れる。

- **根拠**: `src/options/optionsApp.tsx:414-421`(MIN_INTERVAL_MINUTES)、`src/options/optionsApp.tsx:370-378`(expiredRetentionDays)、[OP-A01](#op-a01)

## 3. 前提

<a id="op-a01"></a>

### OP-A01 ブラウザは送信の前に入力欄を検査する

`form` 要素に `noValidate` がないので、Chrome は `min` と既定の刻み幅 1 に合わない入力欄があると、送信のイベントを起こさず、入力欄に警告を出す。【実行】ビルドした設定画面を Chromium で開き、間隔 10、間隔 15.5、日数 −5 では保存されず、間隔 20 では保存されることを確かめた。

- **根拠**: `src/options/optionsApp.tsx:265`(onSubmit)

## 4. 遷移

### 4.1 開く

開くと、3 つの読み込みが別々に始まる。どの順に終わるかは決まっていない。読み込みが終わる前でも、入力も保存もできる。

<a id="op-t01"></a>

### OP-T01 開く

- **契機**: 利用者が設定画面を開く
- **事前条件**: なし
- **事後条件**: `options.*` がすべて初期値になる。[OP-T02](#op-t02)、[OP-T03](#op-t03)、[OP-T04](#op-t04) を始める
- **不変**: `sync.*`、`local.*`、`chrome.*`
- **根拠**: `src/options/optionsApp.tsx:98-156`(useEffect)、`public/manifest.json:13`(options_page)

<a id="op-t02"></a>

### OP-T02 設定を読み込む

- **契機**: [OP-T01](#op-t01)
- **事前条件**: なし
- **事後条件**: `options.form'` は、`pat = ""`、ほかは `sync` を [ST-D06](01-state.md#st-d06) と同じ規則で正規化した値。`repos` は、配列でなければ `[]`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:113-151`(setForm)
- **補足**: 読み込みが終わる前の入力は上書きされる。この後に `sync` が変わっても `options.form` は変わらない

<a id="op-t03"></a>

### OP-T03 PAT の有無を調べる

- **契機**: [OP-T01](#op-t01)
- **事前条件**: なし
- **事後条件**: PAT の読み出し([CR-D05](05-credentials.md#cr-d05))を行い、`options.hasSavedPat' ⇔` 結果の値 `≠ none`
- **不変**: ほかすべて。ただし [CR-T06](05-credentials.md#cr-t06) または [CR-T07](05-credentials.md#cr-t07) が起こりうる
- **根拠**: `src/options/optionsApp.tsx:101-105`(loadPatStatus)

<a id="op-t04"></a>

### OP-T04 最新取得日時を読む

- **契機**: [OP-T01](#op-t01)
- **事前条件**: なし
- **事後条件**: `options.lastCheckedAt' = local.lastCheckedAt`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:91-96`(loadLastCheckedAt)、`src/options/optionsApp.tsx:107-111`(setLastCheckedAt)
- **補足**: 1 回だけ読む。表示は端末の時間帯の `YYYY/MM/DD HH:mm:ss` で、`none` または日時として読めない値なら「未設定」とする(`src/options/optionsApp.tsx:39-54`(formatLastCheckedAt))

### 4.2 編集

<a id="op-t05"></a>

### OP-T05 項目を編集する

| 操作 | `options.form` の変化 | 根拠 |
| --- | --- | --- |
| PAT を入力 | `pat' = 入力値` | `src/options/optionsApp.tsx:290-296`(pat) |
| `notifyDraftPr` `autoRemoveClosed` `autoRemoveExpired` を切り替え | その項目だけが変わる | `src/options/optionsApp.tsx:316-332`(notifyDraftPr、autoRemoveClosed)、`src/options/optionsApp.tsx:361-368`(autoRemoveExpired) |
| `notifyIssues` を入れる | `notifyIssues' = 真` | `src/options/optionsApp.tsx:335-345`(notifyIssues) |
| `notifyIssues` を外す | `notifyIssues' = 偽`、`notifyAssignedIssuesOnly' = 偽` | 同上 |
| `notifyAssignedIssuesOnly` を切り替え。`notifyIssues = 真` の場合だけ | その項目だけが変わる | `src/options/optionsApp.tsx:349-355`(notifyAssignedIssuesOnly) |
| 間隔を入力 | `intervalMinutes' = Number(入力値)`。0、空、数でなければ 1 | `src/options/optionsApp.tsx:414-421`(intervalMinutes) |
| 日数を入力。`autoRemoveExpired = 真` の場合だけ | `expiredRetentionDays' = Number(入力値)`。0、空、数でなければ 1 | `src/options/optionsApp.tsx:370-378`(expiredRetentionDays) |

- **事前条件**: 表に書いたもののほかはない。`options.isSaving = 真` でも編集できる
- **不変**: ほかすべて

### 4.3 保存

保存は [OP-T07](#op-t07) から [OP-T10](#op-t10) へ順に進む。途中で例外が起きると [OP-T11](#op-t11) に移る。保存する値は、保存を押した時点の `options.form` であり、途中の編集は含まない。これを `f` と書く。

<a id="op-t06"></a>

### OP-T06 保存を押したが検査で止まる

- **契機**: 保存のボタンを押す、または入力欄で Enter を押す
- **事前条件**: `options.isSaving = 偽 ∧ ¬formValid(options.form)`
- **事後条件**: ブラウザが警告を出す
- **不変**: ほかすべて
- **根拠**: [OP-D05](#op-d05)、[OP-A01](#op-a01)

<a id="op-t07"></a>

### OP-T07 保存を始める

- **契機**: 保存のボタンを押す、または入力欄で Enter を押す
- **事前条件**: `options.isSaving = 偽 ∧ formValid(options.form)`
- **事後条件**: `options.isSaving' = 真`、`options.saveMessage' = none`、`options.saveError' = none`、`options.form.intervalMinutes' = toSync(f).intervalMinutes`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:173-181`(handleSubmit)、`src/options/optionsApp.tsx:447`(disabled)

<a id="op-t08"></a>

### OP-T08 設定を書く

- **契機**: [OP-T07](#op-t07) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: 1 回の書き込みで、`toSync(f)` の 9 項目すべてを `sync` の同じ名前の変数に入れる。変更していない項目も書く
- **不変**: ほかすべて。`sync.isWatchPaused` は変わらない
- **失敗時**: 書き込みに失敗すると `sync` は変わらない。失敗は検出せず、成功として次へ進む【実行】
- **根拠**: `src/options/optionsApp.tsx:182-197`(chrome.storage.sync.set)
- **補足**: `sync` が変わると、background がアラームやバッジを更新し([04-watch-cycle.md](04-watch-cycle.md))、開いている popup が読み直す([PU-T04](07-popup.md#pu-t04))
- **既知の問題**: [KG-10](90-known-gaps.md#kg-10)、[KG-12](90-known-gaps.md#kg-12)、[KG-13](90-known-gaps.md#kg-13)、[KG-16](90-known-gaps.md#kg-16)、[KG-17](90-known-gaps.md#kg-17)

<a id="op-t09"></a>

### OP-T09 PAT を保存する

- **契機**: [OP-T08](#op-t08) の後
- **事前条件**: `f.pat` の前後の空白を除いた文字列 `p` が空でない
- **事後条件**: `p` を渡して [CR-T01](05-credentials.md#cr-t01) から [CR-T03](05-credentials.md#cr-t03) を行う
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:199-201`(saveEncryptedPat)
- **補足**: `p` が空なら飛ばし、保存済みの PAT はそのまま残る

<a id="op-t10"></a>

### OP-T10 保存を終える

- **契機**: [OP-T08](#op-t08) または [OP-T09](#op-t09) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [OP-T03](#op-t03) と同じ方法で `options.hasSavedPat` を更新した後、`options.form.pat' = ""`、`options.saveMessage' = 保存の成功`、`options.isSaving' = 偽`。2 秒後に `options.saveMessage' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:203-206`(setSaveMessage)、`src/options/optionsApp.tsx:211-213`(setIsSaving)
- **既知の問題**: [KG-13](90-known-gaps.md#kg-13)

<a id="op-t11"></a>

### OP-T11 保存の途中で例外が起きる

- **契機**: [OP-T07](#op-t07) から [OP-T10](#op-t10) の間の例外。例えば PAT の暗号化の失敗
- **事前条件**: `options.isSaving = 真`
- **事後条件**: `options.saveError' = 保存の失敗`、`options.isSaving' = 偽`。4 秒後に `options.saveError' = none`
- **不変**: ほかすべて。`options.form.pat` は残る。すでに終わった書き込みは戻さないので、[OP-T08](#op-t08) の後なら `sync` は新しい値のままである
- **根拠**: `src/options/optionsApp.tsx:207-213`(setSaveError)

### 4.4 PAT の削除

<a id="op-t12"></a>

### OP-T12 削除を取りやめる

- **契機**: PAT の削除のボタンを押し、確認でキャンセルを選ぶ
- **事前条件**: `options.isSaving = 偽 ∧ options.hasSavedPat = 真`
- **事後条件**: なし
- **不変**: すべて
- **根拠**: `src/options/optionsApp.tsx:217-221`(handleClearPat)

<a id="op-t13"></a>

### OP-T13 削除を始める

- **契機**: PAT の削除のボタンを押し、確認で OK を選ぶ
- **事前条件**: `options.isSaving = 偽 ∧ options.hasSavedPat = 真`
- **事後条件**: `options.isSaving' = 真`、`options.saveMessage' = none`、`options.saveError' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:217-225`(handleClearPat)、`src/options/optionsApp.tsx:298-303`(disabled)

<a id="op-t14"></a>

### OP-T14 削除する

- **契機**: [OP-T13](#op-t13) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [CR-T04](05-credentials.md#cr-t04)
- **不変**: ほかすべて。`sync.*` は変わらない
- **根拠**: `src/options/optionsApp.tsx:227`(clearEncryptedPat)
- **既知の問題**: [KG-13](90-known-gaps.md#kg-13)、[KG-15](90-known-gaps.md#kg-15)

<a id="op-t15"></a>

### OP-T15 削除を終える

- **契機**: [OP-T14](#op-t14) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [OP-T03](#op-t03) と同じ方法で `options.hasSavedPat` を更新した後、`options.form.pat' = ""`、`options.saveMessage' = 削除の成功`、`options.isSaving' = 偽`。2 秒後に `options.saveMessage' = none`
- **不変**: ほかすべて
- **失敗時**: 例外が起きると、`options.saveError' = 削除の失敗`、`options.isSaving' = 偽`。4 秒後に `options.saveError' = none`
- **根拠**: `src/options/optionsApp.tsx:228-238`(setSaveMessage、setSaveError)

### 4.5 最新取得日時のリセット

<a id="op-t16"></a>

### OP-T16 リセットする

- **契機**: リセットのボタンを押す
- **事前条件**: `options.isSaving = 偽`
- **事後条件**: `local.lastCheckedAt' = none`、続けて `options.lastCheckedAt' = none`
- **不変**: ほかすべて。通知、既読 ID、バッジは変わらない
- **根拠**: `src/options/optionsApp.tsx:245-252`(handleResetLastCheckedAt)
- **補足**:
  - 確認は出ない。次の監視サイクルは、端末の時間帯で当日 0 時を基準時刻にする([04-watch-cycle.md](04-watch-cycle.md))。
  - 監視サイクルの実行中に押すと、サイクルの最後に `local.lastCheckedAt` が書かれ、リセットは失われる。

### 4.6 リポジトリ設定ダイアログ

<a id="op-t17"></a>

### OP-T17 開く

- **契機**: リポジトリ設定のボタンを押す
- **事前条件**: `options.repoDialog = none`
- **事後条件**: `options.repoDialog'` は、`options.form.repos` の要素ごとに `{ text = owner + "/" + name, color = color ?? "#0969da" }` とした列
- **不変**: ほかすべて
- **根拠**: `src/options/RepositoryDialog.tsx:27-32`(editableRepos)、`src/options/optionsApp.tsx:387-390`(setIsRepositoryDialogOpen)

<a id="op-t18"></a>

### OP-T18 行を編集する

| 操作 | `options.repoDialog` の変化 |
| --- | --- |
| 名前または色を変える | その行の `text` または `color` だけが変わる |
| 行を削除する | その行を取り除く |
| 追加を押す | 末尾に `{ text = "", color = 乱数の色 }` を加える |

- **事前条件**: `options.repoDialog ≠ none`
- **不変**: ほかすべて
- **根拠**: `src/options/RepositoryDialog.tsx:34-42`(updateRepo、deleteRepo)、`src/options/RepositoryDialog.tsx:107-110`(generateRandomColor)

<a id="op-t19"></a>

### OP-T19 OK を押す

- **契機**: ダイアログの OK を押す
- **事前条件**: `options.repoDialog ≠ none`
- **事後条件**: `options.form.repos' = parseRepos(options.repoDialog)`、`options.repoDialog' = none`
- **不変**: ほかすべて。`options.form.workflows` も変わらない
- **根拠**: `src/options/RepositoryDialog.tsx:118-127`(onOk)、`src/options/optionsApp.tsx:457-460`(handleChange)
- **既知の問題**: [KG-12](90-known-gaps.md#kg-12)、[KG-18](90-known-gaps.md#kg-18)

<a id="op-t20"></a>

### OP-T20 キャンセルを押す

- **契機**: ダイアログのキャンセルを押す
- **事前条件**: `options.repoDialog ≠ none`
- **事後条件**: `options.repoDialog' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:461`(onCancel)

### 4.7 ワークフロー設定ダイアログ

<a id="op-t21"></a>

### OP-T21 開く

- **契機**: ワークフロー設定のボタンを押す
- **事前条件**: `options.workflowDialog = none`
- **事後条件**: `options.workflowDialog'` は [OP-D04](#op-d04) の開いたときの値。PAT を読み出し([CR-D05](05-credentials.md#cr-d05))、読めたら `options.form.repos` の全要素について [WF-D06](06-workflows.md#wf-d06) を並行に行う
- **不変**: ほかすべて。ただし [CR-T06](05-credentials.md#cr-t06) または [CR-T07](05-credentials.md#cr-t07) が起こりうる
- **根拠**: `src/options/WorkflowDialog.tsx:27-36`(loadDecryptedPat、fetchRepositoryWorkflows)
- **補足**: 使うのは保存済みの PAT である。入力欄に入れただけの PAT は使わない。リポジトリは、保存前の編集を含む

<a id="op-t22"></a>

### OP-T22 一覧がそろう

- **契機**: [OP-T21](#op-t21) の取得がすべて成功する
- **事前条件**: `options.workflowDialog.phase = loading`
- **事後条件**: `phase' = ready`、`available'` は `options.form.repos` の順に結果をつないだ列、`selected' = [w ∈ selected : ∃ a ∈ available' : wkey(a) = wkey(w)]`
- **不変**: ほかすべて。`options.form.workflows` はまだ変わらない
- **根拠**: `src/options/WorkflowDialog.tsx:37-48`(setAvailable、setSelected)、`src/options/WorkflowDialog.tsx:51-53`(setLoading)
- **補足**: 監視対象でなくなったリポジトリのワークフローは、ここで選択から外れる。一覧は 1 リポジトリにつき 100 件までなので、それより後ろのワークフローも選択から外れる

<a id="op-t23"></a>

### OP-T23 一覧を取得できない

- **契機**: 保存済みの PAT を読めない、または [WF-D06](06-workflows.md#wf-d06) が 1 つでも `fail` になる
- **事前条件**: `options.workflowDialog.phase = loading`
- **事後条件**: `phase' = error`。文面は、PAT を読めない場合と取得に失敗した場合の 2 通り
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:32-35`(errorPat)、`src/options/WorkflowDialog.tsx:49-51`(setError)
- **既知の問題**: [KG-19](90-known-gaps.md#kg-19)

<a id="op-t24"></a>

### OP-T24 選ぶ、開閉する

| 操作 | 変化 |
| --- | --- |
| ワークフロー `w` のチェックを切り替える | `wkey(w)` が同じ要素が `selected` にあれば取り除き、なければ `w` を末尾に加える |
| 見出し `g` を押す | `collapsed` に `g` があれば取り除き、なければ加える |

- **事前条件**: `options.workflowDialog.phase = ready`
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:60-79`(toggle、toggleRepository)

<a id="op-t25"></a>

### OP-T25 OK を押す

- **契機**: ダイアログの OK を押す
- **事前条件**: `options.workflowDialog.phase = ready`
- **事後条件**: `options.form.workflows' = options.workflowDialog.selected`、`options.workflowDialog' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:169-174`(onOk)、`src/options/optionsApp.tsx:468-471`(handleChange)

<a id="op-t26"></a>

### OP-T26 キャンセルを押す

- **契機**: ダイアログのキャンセルを押す
- **事前条件**: `options.workflowDialog ≠ none`。`phase` は問わない
- **事後条件**: `options.workflowDialog' = none`。取得の途中なら、結果は届いても使わない
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:55-57`(active)、`src/options/optionsApp.tsx:472`(onCancel)

## 5. 不変条件と性質

<a id="op-i01"></a>

### OP-I01 編集とダイアログの操作は保存領域を変えない

[OP-T05](#op-t05)、[OP-T17](#op-t17)〜[OP-T20](#op-t20)、[OP-T22](#op-t22)〜[OP-T26](#op-t26) は `sync.*` と `local.*` を変えない。

- **判定**: 成立
- **理由**: 事後条件が `options.*` だけに触れる。[OP-T21](#op-t21) は、PAT の読み出しが `local.encryptedPat` を書き換えうるので除いた。

<a id="op-i02"></a>

### OP-I02 担当だけの設定は、Issue の通知が有効なときだけ真になる

`sync.notifyAssignedIssuesOnly = 真 ⇒ sync.notifyIssues = 真`

- **判定**: 成立
- **理由**: `sync` のこの 2 項目を書くのは [OP-T08](#op-t08) だけで、[OP-D02](#op-d02) が論理積を取る。

<a id="op-i03"></a>

### OP-I03 保存される監視間隔は 15 分以上である

`sync.intervalMinutes ≥ 15`

- **判定**: 成立
- **理由**: `sync.intervalMinutes` を書くのは [OP-T08](#op-t08) だけで、[OP-D02](#op-d02) が下限を付ける。値がない場合は 15 と読む。

<a id="op-i04"></a>

### OP-I04 保存される保持日数は 1 以上である

`sync.expiredRetentionDays ≥ 1`

- **判定**: 不成立
- **反例**: 日数に −5 を入れ、自動削除を外して保存する。`sync.expiredRetentionDays = −5` になる([KG-17](90-known-gaps.md#kg-17))。【実行】
- `sync.autoRemoveExpired = 真 ⇒ sync.expiredRetentionDays ≥ 1` は、[OP-A01](#op-a01) の下で成立する。

<a id="op-i05"></a>

### OP-I05 成功の文が出たら、値は保存されている

[OP-T10](#op-t10) の直後、`sync` の 9 項目は `toSync(f)` に等しい。

- **判定**: 不成立
- **反例**: 1 項目の上限を超える長さのリポジトリ名を入れて保存する。`sync` は変わらないが、成功の文が出る([KG-13](90-known-gaps.md#kg-13))。【実行】

<a id="op-i06"></a>

### OP-I06 保存で変わるのは、利用者が編集した項目だけである

- **判定**: 不成立
- **反例 1**: 設定画面を 2 つ開き、1 つ目で間隔を変えて保存する。2 つ目でほかの項目を変えて保存すると、間隔が元に戻る([KG-16](90-known-gaps.md#kg-16))。
- **反例 2**: [OP-T02](#op-t02) が終わる前に保存すると、`sync` は [OP-D01](#op-d01) の初期値で上書きされ、`sync.repos` は `[]` になる([KG-16](90-known-gaps.md#kg-16))。

<a id="op-i07"></a>

### OP-I07 保存と削除は同時に 1 つしか進まない

- **判定**: 条件つき成立(設定画面が 1 つだけ開いていること)
- **理由**: [OP-T07](#op-t07) と [OP-T13](#op-t13) はどちらも `options.isSaving = 偽` を事前条件とし、真にする。

<a id="op-i08"></a>

### OP-I08 リポジトリは重複しない

`∀ i ≠ j : (sync.repos[i].owner, sync.repos[i].name) ≠ (sync.repos[j].owner, sync.repos[j].name)`

- **判定**: 不成立
- **反例**: 同じ名前の行を 2 つ入れて OK を押し、保存する([KG-18](90-known-gaps.md#kg-18))。
