# 05 トークン(PAT)

この文書は、PAT の暗号化保存、読み出し、起動時の再暗号化、破棄、伏せ字を定める。記法は [00-overview.md](00-overview.md) に従う。PAT を入力する画面は [08-options.md](08-options.md)、監視サイクルでの使われ方は [04-watch-cycle.md](04-watch-cycle.md) で定める。

PAT の実際の値は扱わない。`p` は任意の PAT を表す記号である。

状態変数は [ST-V16〜ST-V20](01-state.md#st-v16) で定めたものを使う。この文書では次の略記を使う。

| 略記 | 変数 |
| --- | --- |
| `enc` | `local.encryptedPat`([CR-D04](#cr-d04) で正規化した値) |
| `cur` | `local.patCurrentStartupAt`(同上) |
| `prev` | `local.patPreviousStartupAt`(同上) |

## 1. 定義

<a id="cr-d01"></a>

### CR-D01 暗号化した PAT `EncryptedPat`

フィールドは `version = 1`、`ciphertext: String`、`iv: String`、`salt: String`、`iterations: Number`、`encryptedAt: String` である。`ciphertext`、`iv`、`salt` は base64 の文字列である。

- **根拠**: `src/background/security.ts:20-27`(EncryptedPatPayload)、`src/background/security.ts:142-149`(encryptPat)

<a id="cr-d02"></a>

### CR-D02 暗号化 `Enc(p, k)` と復号 `Dec(e, k)`

- `k` は起動時刻の文字列(ISO 8601)で、鍵の元になる。
- 方式は AES-GCM、鍵は 256 ビット。鍵は `k` から PBKDF2(SHA-256)で導く。
- `Enc` は、16 バイトの salt と 12 バイトの iv を毎回乱数で作り、反復回数は 120,000 とする。したがって、同じ `p` と `k` でも結果は毎回異なる。
- `Dec` は、`e` に保存された salt、iv、反復回数を使う。復号できなければ `fail` とする(コードでは例外)。
- **根拠**: `src/background/security.ts:36`(PAT_ENCRYPTION_ITERATIONS)、`src/background/security.ts:87-107`(derivePatEncryptionKey)、`src/background/security.ts:129-150`(encryptPat)、`src/background/security.ts:158-173`(decryptPat)

<a id="cr-d03"></a>

### CR-D03 PAT のハッシュ `Hash(p)`

`p` の SHA-256 を 16 進の小文字で表した文字列である。`local.viewerLoginPatKey` に入り、閲覧者のキャッシュが今の PAT のものかを調べるために使う。

- **根拠**: `src/background/security.ts:114-121`(buildPatCacheKey)、`src/background/watchCycle.ts:321-352`(ensureViewerLogin)

<a id="cr-d04"></a>

### CR-D04 読み込み時の正規化

| 変数 | 保存されている値 `v` から得る値 |
| --- | --- |
| `enc` | `v` が [CR-D01](#cr-d01) の形なら `v`、それ以外は `none` |
| `cur`、`prev` | `v` が文字列なら `v`、それ以外は `none` |

形が合わない値は `none` とみなすだけで、保存領域からは消さない。

- **根拠**: `src/shared/patStorage.ts:21-35`(isEncryptedPatPayload)、`src/shared/patStorage.ts:41-48`(loadStoredPatState)

<a id="cr-d05"></a>

### CR-D05 読み出しの判定 `readPat(enc, cur, prev)`

結果は `(値, 続く動作)` の組である。上から順に調べ、最初に当てはまった行を使う。

| 順 | 条件 | 値 | 続く動作 |
| --- | --- | --- | --- |
| 1 | `enc = none` | `none` | `keep` |
| 2 | `cur ≠ none ∧ Dec(enc, cur) ≠ fail` | `Dec(enc, cur)` | `keep` |
| 3 | `prev ≠ none ∧ Dec(enc, prev) ≠ fail ∧ cur ≠ none ∧ cur ≠ prev` | `Dec(enc, prev)` | `reencrypt` |
| 4 | `prev ≠ none ∧ Dec(enc, prev) ≠ fail` | `Dec(enc, prev)` | `keep` |
| 5 | それ以外 | `none` | `discard` |

- **根拠**: `src/shared/patStorage.ts:103-140`(loadDecryptedPat)

<a id="cr-d06"></a>

### CR-D06 PAT を読み出す場所

| 場所 | 契機 | 根拠 |
| --- | --- | --- |
| background | 監視サイクルの設定読み込み | `src/background/watchCycle.ts:274-276`(loadSettings) |
| 設定画面 | 画面を開いたとき、保存の後、削除の後。値は捨て、`none` でないかだけを使う | `src/options/optionsApp.tsx:128`(loadPatStatus)、`src/shared/patStorage.ts:146-149`(hasReadablePat) |
| 設定画面 | ワークフロー設定ダイアログを開いたとき | `src/options/WorkflowDialog.tsx:34`(loadDecryptedPat) |

- どの場所でも、読み出しに続いて [CR-T06](#cr-t06) または [CR-T07](#cr-t07) の書き込みが起こりうる。状態の確認だけのつもりの呼び出しも例外ではない。
- 監視サイクルは、監視対象リポジトリが空でも先に PAT を読み出す。

<a id="cr-d07"></a>

### CR-D07 PAT を送る先

- 監視サイクルとワークフロー設定ダイアログは、GitHub への要求の `authorization` ヘッダーに `bearer` を付けて PAT を載せる。
- REST の送信先は `https://api.github.com` に固定されている。GraphQL の送信先は `@octokit/graphql` の既定値である。
- 最新版の確認には PAT を使わない。
- **根拠**: `src/shared/githubWorkflows.ts:7-14`(githubGet)、`src/background/watchCycle.ts:142-154`(createGithubClient)、`src/shared/releaseCheck.ts:33-37`(fetchLatestReleaseVersion)

<a id="cr-d08"></a>

### CR-D08 伏せ字 `redact(text)`

次の置き換えを上から順に、当てはまる箇所すべてに行う。「値」は英数字と `_` の列である。

| 順 | 対象 | 大文字と小文字 | 置き換えた後 |
| --- | --- | --- | --- |
| 1 | `github_pat_` に値が続く部分 | 区別する | `[REDACTED]` |
| 2 | `ghp_` `gho_` `ghu_` `ghs_` `ghr_` のどれかに値が続く部分 | 区別する | `[REDACTED]` |
| 3 | `authorization`、`:` または `=`、`token` または `bearer`、空白、文字列(空白、`,`、`;` の手前まで) | 区別しない | `authorization` と区切りを残し、後ろを `[REDACTED]` |
| 4 | `token`、空白、値 | 区別しない | `token` と空白を残し、後ろを `[REDACTED]` |
| 5 | `bearer`、空白、値 | 区別しない | `bearer` と空白を残し、後ろを `[REDACTED]` |

順 4 と 5 は PAT ではない文にも当てはまる。例えば `token is` は `token [REDACTED]` になる。

- **根拠**: `src/background/security.ts:29-35`(TOKEN_PATTERNS)、`src/background/security.ts:180-193`(redactSensitiveText)

<a id="cr-d09"></a>

### CR-D09 エラーの整形 `sanitizeError(e)`

| `e` | 結果 |
| --- | --- |
| 文字列 | `name = "Error"`、`message = redact(e)` |
| オブジェクトでない値 | `name = "UnknownError"`、`message = "Unknown error"` |
| オブジェクト | `name`(文字列でなければ `"Error"`)、`redact` した `message`、数値の `status`、GraphQL エラーごとの `redact` した `message` と文字列の `type` だけを取り出す |

- background が popup に返す例外の文面には、これを適用する。
- 設定画面が `console.error` に出す例外には適用しない。
- **根拠**: `src/background/security.ts:200-257`(sanitizeGraphQLErrors、sanitizeError)、`src/background/watchCycle.ts:227-234`(toErrorMessage)、`src/options/optionsApp.tsx:231-232`(handleSubmit の catch)、`src/options/optionsApp.tsx:256-257`(handleClearPat の catch)

## 2. 前提

<a id="cr-a01"></a>

### CR-A01 復号できるのは同じ鍵の元だけである

`Dec(Enc(p, k), k) = p` であり、`k ≠ k'` なら `Dec(Enc(p, k), k') = fail` である。AES-GCM の認証による。衝突の確率は無視する。

<a id="cr-a02"></a>

### CR-A02 `onStartup` はブラウザの起動時に届く

`chrome.runtime.onStartup` は、拡張が入ったブラウザのプロファイルが起動したときに届き、SW が起き直しただけでは届かない。【推測】

## 3. 遷移

保存、読み出し、起動時の再暗号化は、どれも「1 回の読み取り、計算、書き込み」に分かれる。読み取りと書き込みの間には、ほかの遷移が割り込める。割り込みを表すため、動作ごとに写し `snap = (enc, cur, prev)` を持つものとする。`snap` は、その動作が終わると消える。

<a id="cr-t01"></a>

### CR-T01 写しの読み取り

- **契機**: 保存([OP-T09](08-options.md#op-t09))、読み出し([CR-D06](#cr-d06))、ブラウザの起動(`chrome.runtime.onStartup`)のどれかが始まる
- **事前条件**: なし
- **事後条件**: `snap' = (enc, cur, prev)`
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:41-48`(loadStoredPatState)、`src/background/eventListeners.ts:38-42`(onStartup)

<a id="cr-t02"></a>

### CR-T02 保存: 起動時刻を作る

- **契機**: 保存の [CR-T01](#cr-t01) の後
- **事前条件**: `snap.cur = none`
- **事後条件**: `cur' = now`、`snap.cur' = now`
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:62-71`(ensurePatStartupTime)
- **補足**: `snap.cur ≠ none` なら、この遷移を飛ばす

<a id="cr-t03"></a>

### CR-T03 保存: 暗号化して書く

- **契機**: 保存の [CR-T01](#cr-t01) または [CR-T02](#cr-t02) の後
- **事前条件**: `snap.cur ≠ none`、`p` は前後の空白を除いた空でない文字列([OP-T09](08-options.md#op-t09) が保証する)
- **事後条件**: `enc' = Enc(p, snap.cur)`
- **不変**: ほかすべて。`local.viewerLogin` と `local.viewerLoginPatKey` も変わらない
- **失敗時**: 書き込みに失敗すると例外になり、設定画面は保存の失敗を表示する([OP-T11](08-options.md#op-t11))
- **根拠**: `src/shared/patStorage.ts:77-81`(saveEncryptedPat)、`src/shared/patStorage.ts:54-56`(saveStoredPatState)
- **補足**: PAT が GitHub で有効かは確かめない

<a id="cr-t04"></a>

### CR-T04 削除

- **契機**: 設定画面での削除([OP-T14](08-options.md#op-t14))
- **事前条件**: なし
- **事後条件**: `enc' = none`、`local.viewerLogin' = none`、`local.viewerLoginPatKey' = none`。1 回の `set` で書く
- **不変**: ほかすべて。`cur` と `prev` は残る
- **失敗時**: 書き込みに失敗すると例外になり、設定画面は削除の失敗を表示する([OP-T15](08-options.md#op-t15))
- **根拠**: `src/shared/patStorage.ts:86-88`(clearEncryptedPat)
- **補足**: ロック([ST-D08](01-state.md#st-d08))の中で行う。監視サイクルが同時にログイン名を取得していても、削除した後に書き戻さない([WC-T08](04-watch-cycle.md#wc-t08))

<a id="cr-t05"></a>

### CR-T05 読み出し: そのまま返す

- **契機**: 読み出しの [CR-T01](#cr-t01) の後
- **事前条件**: `readPat(snap) = (v, keep)`
- **事後条件**: 呼び出し元に `v` を返す
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:103-140`(loadDecryptedPat)

<a id="cr-t06"></a>

### CR-T06 読み出し: 今の起動時刻で暗号化し直す

- **契機**: 読み出しの [CR-T01](#cr-t01) の後
- **事前条件**: `readPat(snap) = (v, reencrypt)`
- **事後条件**: `enc' = Enc(v, snap.cur)`。呼び出し元に `v` を返す
- **不変**: ほかすべて
- **失敗時**: 暗号化または書き込みに失敗しても、`enc` を変えずに `v` を返す。次の読み出しで、もう一度この遷移が起きる
- **根拠**: `src/shared/patStorage.ts:103-140`(loadDecryptedPat)

<a id="cr-t07"></a>

### CR-T07 読み出し: 復号できない PAT を捨てる

- **契機**: 読み出しの [CR-T01](#cr-t01) の後
- **事前条件**: `readPat(snap) = (none, discard)`
- **事後条件**: `enc' = none`、`local.viewerLogin' = none`、`local.viewerLoginPatKey' = none`。呼び出し元に `none` を返す
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:103-140`(loadDecryptedPat)
- **補足**: 捨てたことを知らせる専用の表示はない。設定画面では「未設定」、手動更新では PAT を読めないというエラーとして現れる

<a id="cr-t08"></a>

### CR-T08 起動: PAT がない場合に起動時刻を進める

- **契機**: ブラウザの起動による [CR-T01](#cr-t01) の後
- **事前条件**: `snap.cur = none ∨ snap.enc = none`
- **事後条件**: `cur' = t`。`snap.cur ≠ none` なら、同じ書き込みで `prev' = snap.cur`
- **不変**: ほかすべて。`snap.cur = none` なら `prev` も変わらない
- **根拠**: `src/shared/patStorage.ts:155-170`(rotateEncryptedPatForStartup)
- **補足**: `t` は、この動作が始まった時刻である

<a id="cr-t09"></a>

### CR-T09 起動: 新しい起動時刻で暗号化し直す

- **契機**: ブラウザの起動による [CR-T01](#cr-t01) の後
- **事前条件**: `snap.cur ≠ none ∧ snap.enc ≠ none ∧ Dec(snap.enc, snap.cur) ≠ fail`
- **事後条件**: 1 回の書き込みで `enc' = Enc(Dec(snap.enc, snap.cur), t)`、`prev' = snap.cur`、`cur' = t`
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:172-178`(rotateEncryptedPatForStartup)

<a id="cr-t10"></a>

### CR-T10 起動: 復号できず何も変えない

- **契機**: ブラウザの起動による [CR-T01](#cr-t01) の後
- **事前条件**: `snap.cur ≠ none ∧ snap.enc ≠ none ∧ Dec(snap.enc, snap.cur) = fail`
- **事後条件**: [CR-D09](#cr-d09) で整形したエラーを `console.error` に出す
- **不変**: ほかすべて
- **根拠**: `src/shared/patStorage.ts:172`(decryptPat)、`src/background/eventListeners.ts:39-41`(rotateEncryptedPatForStartup)
- **補足**: ここでは `prev` を試さない。次の読み出しが [CR-T06](#cr-t06) か [CR-T07](#cr-t07) で処理する

## 4. 不変条件と性質

「逐次」は、保存、削除、読み出し、起動時の再暗号化が 1 つずつ最後まで進み、割り込みがないことを指す。反例の割り込みは、`chrome.storage` を模した環境で順序をそろえ、実際に起こることを確かめた。【実行】ブラウザの起動時にどのくらい起こりやすいかは調べていない。

<a id="cr-i01"></a>

### CR-I01 PAT があれば起動時刻もある

`enc ≠ none ⇒ cur ≠ none`

- **判定**: 成立
- **理由**: `enc` に値を入れるのは [CR-T03](#cr-t03)、[CR-T06](#cr-t06)、[CR-T09](#cr-t09) だけで、どれも `cur` がある状態で動く。`cur` を `none` に戻す遷移はない。

<a id="cr-i02"></a>

### CR-I02 保存されている PAT は復号できる

`enc ≠ none ⇒ Dec(enc, cur) ≠ fail ∨ (prev ≠ none ∧ Dec(enc, prev) ≠ fail)`

- **判定**: 不成立(逐次なら成立)
- **反例**: `cur = none` で設定画面が保存を始め、[CR-T01](#cr-t01) を行う。起動時の処理も [CR-T01](#cr-t01) を行う。設定画面が [CR-T02](#cr-t02) で `cur = k` を書く。起動時の処理が [CR-T08](#cr-t08) で `cur = t` を書く(`prev` は `none` のまま)。設定画面が [CR-T03](#cr-t03) で `Enc(p, k)` を書く。`k` はどこにも残っていない。
- **補足**: `cur ≠ none` で始まった保存に起動時の再暗号化が 1 回割り込んだだけなら、`enc` は `prev` で復号でき、次の読み出しが [CR-T06](#cr-t06) で直す。

<a id="cr-i03"></a>

### CR-I03 読み出した値は最後に保存した値である

読み出しが `none` でない値を返すとき、その値は最後に [CR-T03](#cr-t03) で保存した `p` に等しい。

- **判定**: 不成立(逐次なら成立)
- **反例**: 起動時の再暗号化が古い `enc` を読む。設定画面が新しい PAT を保存する([CR-T03](#cr-t03))。再暗号化が [CR-T09](#cr-t09) で書く。新しい PAT は失われ、古い PAT に戻る。

<a id="cr-i04"></a>

### CR-I04 削除した PAT は、再び保存するまで読み出せない

- **判定**: 不成立(逐次なら成立)
- **反例**: 起動時の再暗号化が `enc` を読む。設定画面が削除する([CR-T04](#cr-t04))。再暗号化が [CR-T09](#cr-t09) で書く。削除した PAT が戻る。

<a id="cr-i05"></a>

### CR-I05 保存した PAT は、削除するか上書きするまで読み出せる

- **判定**: 不成立(逐次なら成立)
- **反例**: 読み出しが、復号できない古い `enc` を読む。設定画面が新しい PAT を保存する。読み出しが [CR-T07](#cr-t07) で `none` を書く。

<a id="cr-i06"></a>

### CR-I06 平文の PAT を保存領域に書かない

拡張が `sync` と `local` に書く値に、平文の PAT は含まれない。

- **判定**: 成立
- **理由**: PAT を保存する経路は [CR-T03](#cr-t03)、[CR-T06](#cr-t06)、[CR-T09](#cr-t09) だけで、書くのは `Enc` の結果である。設定画面が `sync` に書く項目に PAT は含まれない(`src/options/optionsApp.tsx:195-239`(handleSubmit))。
- **限界**: 鍵の元になる `cur` と `prev` は、暗号文と同じ `local` に平文で入る。`local` を読める相手は PAT を復号できるので、この性質は PAT の秘密を守ることを意味しない。

<a id="cr-i07"></a>

### CR-I07 削除の後、PAT から導いた値は残らない

`enc = none ⇒ local.viewerLoginPatKey = none`

- **判定**: 条件つき成立。v1.2.1 までの版が残した値を除く。残った値は、次に PAT を削除したときに消える
- **理由**: `enc` を `none` にするのは [CR-T04](#cr-t04) と [CR-T07](#cr-t07) だけで、どちらも同時に `none` にする。監視サイクルは、PAT が保存されているときだけ書く([WC-T08](04-watch-cycle.md#wc-t08))。
- **限界**: CR-T07 はロックを使わないので、監視サイクルの書き込みと重なると残ることがある。
