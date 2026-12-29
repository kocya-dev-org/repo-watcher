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
| <a id="op-v07"></a>OP-V07 | `options.repoDialog` | `Seq<{ text: String, color: String }>?` | `none` | リポジトリ設定ダイアログの行。`none` なら閉じている。入力の誤りを知らせる文も持つ |
| <a id="op-v09"></a>OP-V09 | `options.loaded` | [OP-D01](#op-d01) から `pat` を除いたもの`?` | `none` | 画面に読み込んだ時点の設定。`none` の間は保存できない |
| <a id="op-v10"></a>OP-V10 | `options.loadError` | `Bool` | 偽 | 設定の読み込みに失敗した |
| <a id="op-v08"></a>OP-V08 | `options.workflowDialog` | [OP-D04](#op-d04)`?` | `none` | ワークフロー設定ダイアログ。`none` なら閉じている |

- **根拠**: `src/options/optionsApp.tsx:114-509`(OptionsApp)、`src/options/RepositoryDialog.tsx:27-32`、`src/options/WorkflowDialog.tsx:21-195`(WorkflowDialog)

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

- **根拠**: `src/options/optionsApp.tsx:21`(EditableSettings)、`:23`(SettingsForm)、`src/shared/syncSettings.ts:21-32`(SYNC_SETTINGS_DEFAULTS)

<a id="op-d02"></a>

### OP-D02 保存できる値に整える `toSync(form)`

`form` から `pat` を除き、次の 3 つを置き換えたもの。

| 項目 | 値 |
| --- | --- |
| `intervalMinutes` | `max(15, form.intervalMinutes)`。0 または数でなければ 15 |
| `notifyAssignedIssuesOnly` | `form.notifyIssues ∧ form.notifyAssignedIssuesOnly` |
| `expiredRetentionDays` | `max(1, form.expiredRetentionDays)`。0 または数でなければ 1 |

ほかの項目は検査も変換もしない。

- **根拠**: `src/options/optionsApp.tsx:30-37`(normalizeSettings)

<a id="op-d03"></a>

### OP-D03 リポジトリ名の読み取り `parseRepos(rows)`

各行の `text` の前後の空白を除いて、次のように調べる。`rkey` は `owner/name` を小文字にしたものとする。

| 入力 | 結果 |
| --- | --- |
| 空 | 無視する |
| `owner/name` の形で、`owner` は英数字、`-`、`_`、`name` は英数字、`-`、`_`、`.` だけからなる | `{ owner, name, color }` |
| 上の形で、`rkey` が前の行と同じ | 誤り(重複) |
| そのほか。`a`、`a/`、`a/b/c`、`a / b`、`https://github.com/a/b` など | 誤り(形式) |

誤りが 1 つもなければ、読み取った列を順に並べたものを返す。1 つでもあれば、誤りの列を返す。GitHub に存在するかは確かめない。

- **根拠**: `src/options/RepositoryDialog.tsx:39-66`(handleOk)、`src/shared/repositories.ts:31-33`(getRepoKey)、`:40-43`(parseRepoText)

<a id="op-d04"></a>

### OP-D04 ワークフロー設定ダイアログ `WorkflowDialogState`

| フィールド | 型 | 開いたときの値 |
| --- | --- | --- |
| `phase` | `loading` `ready` `error` | `loading` |
| `available` | `Seq<Workflow>` | `[]` |
| `selected` | `Seq<Workflow>` | `options.form.workflows` |
| `failed` | `Set<String>`(`owner/name` を小文字にしたもの) | `∅` |
| `collapsed` | `Set<String>`(`owner/name`) | `∅` |

コードでは `phase` を `loading` と `error` の 2 つの変数で表す。

- **根拠**: `src/options/WorkflowDialog.tsx:21-195`(WorkflowDialog)

<a id="op-d05"></a>

### OP-D05 入力検査 `formValid(form)`

ブラウザは、次をすべて満たすときだけ送信を通す。

- `form.intervalMinutes` は 15 以上の整数である
- `form.autoRemoveExpired = 偽`、または `form.expiredRetentionDays` は 1 以上の整数である

自動削除を外すと日数の入力欄が無効になり、検査の対象から外れる。

- **根拠**: `src/options/optionsApp.tsx:436-443`(MIN_INTERVAL_MINUTES)、`src/options/optionsApp.tsx:392-400`(expiredRetentionDays)、[OP-A01](#op-a01)

## 3. 前提

<a id="op-a01"></a>

### OP-A01 ブラウザは送信の前に入力欄を検査する

`form` 要素に `noValidate` がないので、Chrome は `min` と既定の刻み幅 1 に合わない入力欄があると、送信のイベントを起こさず、入力欄に警告を出す。【実行】ビルドした設定画面を Chromium で開き、間隔 10、間隔 15.5、日数 −5 では保存されず、間隔 20 では保存されることを確かめた。

- **根拠**: `src/options/optionsApp.tsx:287`(onSubmit)

## 4. 遷移

### 4.1 開く

開くと、3 つの読み込みが別々に始まる。どの順に終わるかは決まっていない。設定の読み込み([OP-T02](#op-t02))が終わるまで、保存はできない。

<a id="op-t01"></a>

### OP-T01 開く

- **契機**: 利用者が設定画面を開く
- **事前条件**: なし
- **事後条件**: `options.*` がすべて初期値になる。[OP-T02](#op-t02)、[OP-T03](#op-t03)、[OP-T04](#op-t04) を始める
- **不変**: `sync.*`、`local.*`、`chrome.*`
- **根拠**: `src/options/optionsApp.tsx:151-178`(useEffect)、`public/manifest.json:13`(options_page)

<a id="op-t02"></a>

### OP-T02 設定を読み込む

- **契機**: [OP-T01](#op-t01)、または `options.loadError = 真` のときに出る再試行のボタンを押す
- **事前条件**: なし
- **事後条件**: `options.loaded'` は、`sync` を [ST-D06](01-state.md#st-d06) に従って正規化した値。`options.form'` も、`pat` を除いて同じ値。`options.loadError' = 偽`
- **不変**: ほかすべて。`options.form.pat` も変わらない
- **失敗時**: 読み込みに失敗すると `options.loadError' = 真` とし、失敗の文と再試行のボタンを出す。`options.loaded = none` のままなので、保存できない
- **根拠**: `src/options/optionsApp.tsx:77-80`(loadEditableSettings)、`:142-152`(loadForm)、`:114-509`(OptionsApp)
- **補足**: 読み込みが終わる前の入力は、PAT を除いて上書きされる。この後に `sync` が変わっても、`options.form` は保存するまで変わらない

<a id="op-t03"></a>

### OP-T03 PAT の有無を調べる

- **契機**: [OP-T01](#op-t01)
- **事前条件**: なし
- **事後条件**: PAT の読み出し([CR-D05](05-credentials.md#cr-d05))を行い、`options.hasSavedPat' ⇔` 結果の値 `≠ none`
- **不変**: ほかすべて。ただし [CR-T06](05-credentials.md#cr-t06) または [CR-T07](05-credentials.md#cr-t07) が起こりうる
- **根拠**: `src/options/optionsApp.tsx:157-161`(loadPatStatus)

<a id="op-t04"></a>

### OP-T04 最新取得日時を読む

- **契機**: [OP-T01](#op-t01)
- **事前条件**: なし
- **事後条件**: `options.lastCheckedAt' = local.lastCheckedAt`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:134-139`(loadLastCheckedAt)、`src/options/optionsApp.tsx:163-167`(setLastCheckedAt)
- **補足**: 1 回だけ読む。表示は端末の時間帯の `YYYY/MM/DD HH:mm:ss` で、`none` または日時として読めない値なら「未設定」とする(`src/options/optionsApp.tsx:90-105`(formatLastCheckedAt))

### 4.2 編集

<a id="op-t05"></a>

### OP-T05 項目を編集する

| 操作 | `options.form` の変化 | 根拠 |
| --- | --- | --- |
| PAT を入力 | `pat' = 入力値` | `src/options/optionsApp.tsx:312-318`(pat) |
| `notifyDraftPr` `autoRemoveClosed` `autoRemoveExpired` を切り替え | その項目だけが変わる | `src/options/optionsApp.tsx:338-354`(notifyDraftPr、autoRemoveClosed)、`src/options/optionsApp.tsx:383-390`(autoRemoveExpired) |
| `notifyIssues` を入れる | `notifyIssues' = 真` | `src/options/optionsApp.tsx:357-367`(notifyIssues) |
| `notifyIssues` を外す | `notifyIssues' = 偽`、`notifyAssignedIssuesOnly' = 偽` | 同上 |
| `notifyAssignedIssuesOnly` を切り替え。`notifyIssues = 真` の場合だけ | その項目だけが変わる | `src/options/optionsApp.tsx:371-377`(notifyAssignedIssuesOnly) |
| 間隔を入力 | `intervalMinutes' = Number(入力値)`。0、空、数でなければ 1 | `src/options/optionsApp.tsx:436-443`(intervalMinutes) |
| 日数を入力。`autoRemoveExpired = 真` の場合だけ | `expiredRetentionDays' = Number(入力値)`。0、空、数でなければ 1 | `src/options/optionsApp.tsx:392-400`(expiredRetentionDays) |

- **事前条件**: 表に書いたもののほかはない。`options.isSaving = 真` でも編集できる
- **不変**: ほかすべて

### 4.3 保存

保存は [OP-T07](#op-t07) から [OP-T10](#op-t10) へ順に進む。途中で例外が起きると [OP-T11](#op-t11) に移る。保存する値は、保存を押した時点の `options.form` であり、途中の編集は含まない。これを `f` と書く。

<a id="op-t06"></a>

### OP-T06 保存を押したが検査で止まる

- **契機**: 保存のボタンを押す、または入力欄で Enter を押す
- **事前条件**: `options.isSaving = 偽 ∧ options.loaded ≠ none ∧ ¬formValid(options.form)`
- **事後条件**: ブラウザが警告を出す
- **不変**: ほかすべて
- **根拠**: [OP-D05](#op-d05)、[OP-A01](#op-a01)

<a id="op-t07"></a>

### OP-T07 保存を始める

- **契機**: 保存のボタンを押す、または入力欄で Enter を押す
- **事前条件**: `options.isSaving = 偽 ∧ options.loaded ≠ none ∧ formValid(options.form)`
- **事後条件**: `options.isSaving' = 真`、`options.saveMessage' = none`、`options.saveError' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:195-239`(handleSubmit)、`:469-492`

<a id="op-t08"></a>

### OP-T08 設定を書く

- **契機**: [OP-T07](#op-t07) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: 次の順に行う。1 と 3 の間にほかの遷移が割り込める
  1. `sync` を読み直して `cur` とする
  2. `next` を、`cur` に、`toSync(f)` のうち `options.loaded` と値が違う項目を重ねたものとする。`next.notifyIssues = 偽` なら `next.notifyAssignedIssuesOnly = 偽` とする。`next.workflows` から、`next.repos` にないリポジトリのものを除く
  3. `next` のうち `cur` と値が違う項目だけを、1 回の書き込みで `sync` に入れる。なければ書かない
  4. `options.loaded' = next`、`options.form'` は、`pat` と、保存を始めた後に編集された項目を除いて `next`。編集された項目は、次に保存するときに書く
- **不変**: ほかすべて。`sync.isWatchPaused` は変わらない
- **失敗時**: 書き込みに失敗すると `sync` は変わらず、[OP-T11](#op-t11) へ進む。例えば、1 項目の上限 8,192 バイトを超える場合である
- **根拠**: `src/options/optionsApp.tsx:195-239`(handleSubmit)、`:45-51`(pickChangedSettings)、`:60-71`(pickUneditedSettings)、`:77-80`(loadEditableSettings)
- **補足 1**: 比べるのは項目ごとである。`repos` と `workflows` は列の全体で 1 項目なので、2 つの画面で別々のリポジトリを加えると、後から保存した列だけが残る。
- **補足 2**: `sync` が変わると、background がアラームやバッジを更新し([WC-T04](04-watch-cycle.md#wc-t04))、開いている popup が設定を読み直す([PU-T04](07-popup.md#pu-t04))

<a id="op-t09"></a>

### OP-T09 PAT を保存する

- **契機**: [OP-T08](#op-t08) の後
- **事前条件**: `f.pat` の前後の空白を除いた文字列 `p` が空でない
- **事後条件**: `p` を渡して [CR-T01](05-credentials.md#cr-t01) から [CR-T03](05-credentials.md#cr-t03) を行う
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:195-239`(handleSubmit)
- **補足**: `p` が空なら飛ばし、保存済みの PAT はそのまま残る

<a id="op-t10"></a>

### OP-T10 保存を終える

- **契機**: [OP-T08](#op-t08) または [OP-T09](#op-t09) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [OP-T03](#op-t03) と同じ方法で `options.hasSavedPat` を更新した後、保存を始めた後に `pat` が編集されていなければ `options.form.pat' = ""`。`options.saveMessage' = 保存の成功`、`options.isSaving' = 偽`。2 秒後に `options.saveMessage' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:227-230`(setSaveMessage)、`src/options/optionsApp.tsx:235-237`(setIsSaving)

<a id="op-t11"></a>

### OP-T11 保存の途中で例外が起きる

- **契機**: [OP-T07](#op-t07) から [OP-T10](#op-t10) の間の例外。例えば、設定または PAT の書き込みの失敗、PAT の暗号化の失敗
- **事前条件**: `options.isSaving = 真`
- **事後条件**: `options.saveError' = 保存の失敗`、`options.isSaving' = 偽`。4 秒後に `options.saveError' = none`
- **不変**: ほかすべて。`options.form.pat` は残る。すでに終わった書き込みは戻さないので、[OP-T08](#op-t08) の後なら `sync` は新しい値のままである
- **根拠**: `src/options/optionsApp.tsx:231-237`(setSaveError)

### 4.4 PAT の削除

<a id="op-t12"></a>

### OP-T12 削除を取りやめる

- **契機**: PAT の削除のボタンを押し、確認でキャンセルを選ぶ
- **事前条件**: `options.isSaving = 偽 ∧ options.hasSavedPat = 真`
- **事後条件**: なし
- **不変**: すべて
- **根拠**: `src/options/optionsApp.tsx:241-245`(handleClearPat)

<a id="op-t13"></a>

### OP-T13 削除を始める

- **契機**: PAT の削除のボタンを押し、確認で OK を選ぶ
- **事前条件**: `options.isSaving = 偽 ∧ options.hasSavedPat = 真`
- **事後条件**: `options.isSaving' = 真`、`options.saveMessage' = none`、`options.saveError' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:241-249`(handleClearPat)、`src/options/optionsApp.tsx:320-325`(disabled)

<a id="op-t14"></a>

### OP-T14 削除する

- **契機**: [OP-T13](#op-t13) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [CR-T04](05-credentials.md#cr-t04)
- **不変**: ほかすべて。`sync.*` は変わらない
- **根拠**: `src/options/optionsApp.tsx:241-264`(handleClearPat)

<a id="op-t15"></a>

### OP-T15 削除を終える

- **契機**: [OP-T14](#op-t14) の後
- **事前条件**: `options.isSaving = 真`
- **事後条件**: [OP-T03](#op-t03) と同じ方法で `options.hasSavedPat` を更新した後、`options.form.pat' = ""`、`options.saveMessage' = 削除の成功`、`options.isSaving' = 偽`。2 秒後に `options.saveMessage' = none`
- **不変**: ほかすべて
- **失敗時**: 例外が起きると、`options.saveError' = 削除の失敗`、`options.isSaving' = 偽`。4 秒後に `options.saveError' = none`
- **根拠**: `src/options/optionsApp.tsx:252-262`(setSaveMessage、setSaveError)

### 4.5 最新取得日時のリセット

<a id="op-t16"></a>

### OP-T16 リセットする

- **契機**: リセットのボタンを押す
- **事前条件**: `options.isSaving = 偽`
- **事後条件**: `local.lastCheckedAt' = none`、続けて `options.lastCheckedAt' = none`
- **不変**: ほかすべて。通知、既読 ID、バッジは変わらない
- **根拠**: `src/options/optionsApp.tsx:269-274`(handleResetLastCheckedAt)
- **補足**:
  - 確認は出ない。次の監視サイクルは、端末の時間帯で当日 0 時を基準時刻にする([WC-T07](04-watch-cycle.md#wc-t07))。
  - 監視サイクルの実行中に押すと、サイクルの最後に `local.lastCheckedAt` が書かれ、リセットは失われる。

### 4.6 リポジトリ設定ダイアログ

<a id="op-t17"></a>

### OP-T17 開く

- **契機**: リポジトリ設定のボタンを押す
- **事前条件**: `options.repoDialog = none`
- **事後条件**: `options.repoDialog'` は、`options.form.repos` の要素ごとに `{ text = owner + "/" + name, color = color ?? "#0969da" }` とした列
- **不変**: ほかすべて
- **根拠**: `src/options/RepositoryDialog.tsx:27-32`(editableRepos)、`src/options/optionsApp.tsx:409-412`(setIsRepositoryDialogOpen)

<a id="op-t18"></a>

### OP-T18 行を編集する

| 操作 | `options.repoDialog` の変化 |
| --- | --- |
| 名前または色を変える | その行の `text` または `color` だけが変わる |
| 行を削除する | その行を取り除く |
| 追加を押す | 末尾に `{ text = "", color = 乱数の色 }` を加える |

- **事前条件**: `options.repoDialog ≠ none`
- **不変**: ほかすべて
- **根拠**: `src/options/RepositoryDialog.tsx:68-76`(updateRepo、deleteRepo)、`src/options/RepositoryDialog.tsx:150-153`(generateRandomColor)

<a id="op-t19"></a>

### OP-T19 OK を押す

- **契機**: ダイアログの OK を押す
- **事前条件**: `options.repoDialog ≠ none`
- **事後条件**: `parseRepos(options.repoDialog)`([OP-D03](#op-d03))の結果で分かれる
  - 誤りがなければ、`options.form.repos'` はその列、`options.repoDialog' = none`
  - 誤りがあれば、ダイアログを閉じず、誤りをすべて表示する。`options.form` は変わらない
- **不変**: ほかすべて。`options.form.workflows` も変わらない。外したリポジトリのワークフローは、保存するときに除く([OP-T08](#op-t08))
- **根拠**: `src/options/RepositoryDialog.tsx:39-66`(handleOk)、`src/options/optionsApp.tsx:487`

<a id="op-t20"></a>

### OP-T20 キャンセルを押す

- **契機**: ダイアログのキャンセルを押す
- **事前条件**: `options.repoDialog ≠ none`
- **事後条件**: `options.repoDialog' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/optionsApp.tsx:493`(onCancel)

### 4.7 ワークフロー設定ダイアログ

<a id="op-t21"></a>

### OP-T21 開く

- **契機**: ワークフロー設定のボタンを押す
- **事前条件**: `options.workflowDialog = none`
- **事後条件**: `options.workflowDialog'` は [OP-D04](#op-d04) の開いたときの値。PAT を読み出し([CR-D05](05-credentials.md#cr-d05))、読めたら `options.form.repos` の全要素について [WF-D06](06-workflows.md#wf-d06) を並行に行う
- **不変**: ほかすべて。ただし [CR-T06](05-credentials.md#cr-t06) または [CR-T07](05-credentials.md#cr-t07) が起こりうる
- **根拠**: `src/options/WorkflowDialog.tsx:21-195`(WorkflowDialog)
- **補足**: 使うのは保存済みの PAT である。入力欄に入れただけの PAT は使わない。リポジトリは、保存前の編集を含む

<a id="op-t22"></a>

### OP-T22 一覧がそろう

- **契機**: [OP-T21](#op-t21) の取得がすべて終わる。失敗したものを含んでよい
- **事前条件**: `options.workflowDialog.phase = loading`
- **事後条件**: `phase' = ready`
  - `failed'` は、取得に失敗したリポジトリの集合
  - `available'` は、成功した結果を `options.form.repos` の順につないだ列
  - `selected' = [w ∈ selected : (∃ a ∈ available' : wkey(a) = wkey(w)) ∨ w のリポジトリ ∈ failed']`
- **不変**: ほかすべて。`options.form.workflows` はまだ変わらない
- **根拠**: `src/options/WorkflowDialog.tsx:21-195`(WorkflowDialog)
- **補足 1**: 失敗したリポジトリの見出しの下には、取得に失敗したという文を表示する。そのリポジトリの選択は変えられず、そのまま残る。
- **補足 2**: 監視対象でなくなったリポジトリのワークフローは、ここで選択から外れる。一覧は 1 リポジトリにつき 100 件までなので、それより後ろのワークフローも選択から外れる

<a id="op-t23"></a>

### OP-T23 一覧を取得できない

- **契機**: 保存済みの PAT を読めない
- **事前条件**: `options.workflowDialog.phase = loading`
- **事後条件**: `phase' = error`。PAT を読めないという文を表示する。保存領域の読み取りに失敗した場合は、取得に失敗したという文にする
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:21-195`(WorkflowDialog)

<a id="op-t24"></a>

### OP-T24 選ぶ、開閉する

| 操作 | 変化 |
| --- | --- |
| ワークフロー `w` のチェックを切り替える | `wkey(w)` が同じ要素が `selected` にあれば取り除き、なければ `w` を末尾に加える |
| 見出し `g` を押す | `collapsed` に `g` があれば取り除き、なければ加える |

- **事前条件**: `options.workflowDialog.phase = ready`
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:69-88`(toggle、toggleRepository)

<a id="op-t25"></a>

### OP-T25 OK を押す

- **契機**: ダイアログの OK を押す
- **事前条件**: `options.workflowDialog.phase = ready`
- **事後条件**: `options.form.workflows' = options.workflowDialog.selected`、`options.workflowDialog' = none`
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:183-188`(onOk)、`src/options/optionsApp.tsx:500-503`(handleChange)

<a id="op-t26"></a>

### OP-T26 キャンセルを押す

- **契機**: ダイアログのキャンセルを押す
- **事前条件**: `options.workflowDialog ≠ none`。`phase` は問わない
- **事後条件**: `options.workflowDialog' = none`。取得の途中なら、結果は届いても使わない
- **不変**: ほかすべて
- **根拠**: `src/options/WorkflowDialog.tsx:64-66`(active)、`src/options/optionsApp.tsx:504`(onCancel)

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
- **理由**: `sync` のこの 2 項目を書くのは [OP-T08](#op-t08) だけで、ほかの画面が書いた値と重ねた後に論理積を取る。

<a id="op-i03"></a>

### OP-I03 保存される監視間隔は 15 分以上である

`sync.intervalMinutes ≥ 15`

- **判定**: 成立
- **理由**: `sync.intervalMinutes` を書くのは [OP-T08](#op-t08) だけで、[OP-D02](#op-d02) が下限を付ける。値がない場合は 15 と読む。

<a id="op-i04"></a>

### OP-I04 保存される保持日数は 1 以上である

`sync.expiredRetentionDays ≥ 1`

- **判定**: 条件つき成立。v1.2.1 までの版が保存した値を除く
- **理由**: `sync.expiredRetentionDays` を書くのは [OP-T08](#op-t08) だけで、[OP-D02](#op-d02) が下限を付ける。値がない場合は 30 と読む。

<a id="op-i05"></a>

### OP-I05 成功の文が出たら、変えた項目は保存されている

[OP-T10](#op-t10) の時点で、利用者が変えた項目は `sync` で `toSync(f)` の値になっている。

- **判定**: 条件つき成立。[OP-T08](#op-t08) の後にほかの画面や端末が同じ項目を変えないことを前提とする
- **理由**: 書き込みに失敗すると [OP-T11](#op-t11) へ進み、成功の文は出ない。`workflows` だけは、`repos` から外したリポジトリの分が除かれる。

<a id="op-i06"></a>

### OP-I06 保存で変わるのは、利用者が編集した項目だけである

- **判定**: 条件つき成立。[OP-T08](#op-t08) の読み直しから書き込みまでの間に、ほかの画面や端末が同じ項目を変えないことを前提とする
- **理由**: [OP-T08](#op-t08) は、画面で変えた項目だけを書く。ただし、リポジトリを外すとそのワークフローを `workflows` から除き、`notifyIssues` を偽にすると `notifyAssignedIssuesOnly` も偽にする。

<a id="op-i07"></a>

### OP-I07 保存と削除は同時に 1 つしか進まない

- **判定**: 条件つき成立(設定画面が 1 つだけ開いていること)
- **理由**: [OP-T07](#op-t07) と [OP-T13](#op-t13) はどちらも `options.isSaving = 偽` を事前条件とし、真にする。

<a id="op-i08"></a>

### OP-I08 リポジトリは重複しない

`∀ i ≠ j : rkey(sync.repos[i]) ≠ rkey(sync.repos[j])`

- **判定**: 条件つき成立。v1.2.1 までの版が保存した値を除く
- **理由**: `sync.repos` に入る列は、[OP-D03](#op-d03) が重複を調べたものだけである。
