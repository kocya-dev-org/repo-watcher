// PAT の保存、読み出し、起動時の再暗号化の並行動作のモデル。
//
// 仕様書 spec/05-credentials.md の 3 章(CR-T01〜CR-T10)を写したもの。
// 暗号は、同じ鍵でだけ復号できる記号として扱う(CR-A01)。
module pat {
  /// 鍵の元になる起動時刻の数の上限。検査する範囲を有限にする。
  const MAX_KEY: int

  /// 0 は「なし」を表す。enc.pat は暗号文の中の PAT、enc.key は鍵の元。
  type Enc = { pat: int, key: int }
  type Stored = { enc: Enc, cur: int, prev: int }
  /// 動作 1 つの途中経過。phase は "idle" "read" "key" "write"。
  /// pat と key は、書き込む PAT と鍵の元。
  type Op = { phase: str, pat: int, key: int, snap: Stored }

  var stored: Stored
  /// 次に使う時刻。使うたびに増えるので、鍵の元は重複しない。
  var clock: int
  /// 設定画面での保存(CR-T02、CR-T03)。
  var saving: Op
  /// background か設定画面の読み出し(CR-T05〜CR-T07)。
  var reading: Op
  /// 起動時の再暗号化(CR-T08〜CR-T10)。
  var rotating: Op

  // 検査のためだけの記録。

  /// 最後に保存した PAT。削除すると 0 になる。
  var expected: int
  /// 直前に終わった読み出しの結果と、その時点の expected。
  var result: { value: int, expected: int }

  pure val NO_ENC: Enc = { pat: 0, key: 0 }
  pure val EMPTY: Stored = { enc: NO_ENC, cur: 0, prev: 0 }
  pure val IDLE: Op = { phase: "idle", pat: 0, key: 0, snap: EMPTY }

  /// CR-D02。0 は復号の失敗。
  pure def dec(enc: Enc, key: int): int = if (key != 0 and enc.key == key) enc.pat else 0
  pure def readable(s: Stored): bool = dec(s.enc, s.cur) != 0 or dec(s.enc, s.prev) != 0

  action init = all {
    stored' = EMPTY, clock' = 1,
    saving' = IDLE, reading' = IDLE, rotating' = IDLE,
    expected' = 0, result' = { value: 0, expected: 0 },
  }

  action keepRecords = all { expected' = expected, result' = result }

  // ---- 保存と削除 ----

  /// CR-T01。鍵の元がなければ、この時点の時刻を使う。
  action saveRead(p: int): bool = all {
    saving.phase == "idle",
    clock <= MAX_KEY,
    saving' = {
      phase: if (stored.cur == 0) "key" else "write",
      pat: p,
      key: if (stored.cur == 0) clock else stored.cur,
      snap: EMPTY,
    },
    clock' = if (stored.cur == 0) clock + 1 else clock,
    stored' = stored, reading' = reading, rotating' = rotating,
    keepRecords,
  }

  /// CR-T02。
  action saveKey = all {
    saving.phase == "key",
    stored' = { ...stored, cur: saving.key },
    saving' = { ...saving, phase: "write" },
    clock' = clock, reading' = reading, rotating' = rotating,
    keepRecords,
  }

  /// CR-T03。
  action saveWrite = all {
    saving.phase == "write",
    stored' = { ...stored, enc: { pat: saving.pat, key: saving.key } },
    saving' = IDLE,
    expected' = saving.pat, result' = result,
    clock' = clock, reading' = reading, rotating' = rotating,
  }

  /// CR-T04。保存と削除は同時に進まない(OP-I07)。
  action clear = all {
    saving.phase == "idle",
    stored.enc != NO_ENC,
    stored' = { ...stored, enc: NO_ENC },
    expected' = 0, result' = result,
    clock' = clock, saving' = saving, reading' = reading, rotating' = rotating,
  }

  // ---- 読み出し ----

  /// CR-T01 と CR-T05。書き込みが要らなければ、ここで結果が決まる。
  action readRead = {
    val s = stored
    val byCur = dec(s.enc, s.cur)
    val byPrev = dec(s.enc, s.prev)
    val done = s.enc == NO_ENC or byCur != 0 or (byPrev != 0 and s.cur == 0)
    all {
      reading.phase == "idle",
      reading' = if (done) IDLE else { phase: "write", pat: byPrev, key: s.cur, snap: EMPTY },
      result' = if (done) { value: if (byCur != 0) byCur else byPrev, expected: expected } else result,
      expected' = expected,
      stored' = stored, clock' = clock, saving' = saving, rotating' = rotating,
    }
  }

  /// CR-T06 と CR-T07。
  action readWrite = all {
    reading.phase == "write",
    stored' = {
      ...stored,
      enc: if (reading.pat != 0) { pat: reading.pat, key: reading.key } else NO_ENC,
    },
    result' = { value: reading.pat, expected: expected },
    reading' = IDLE,
    expected' = expected, clock' = clock, saving' = saving, rotating' = rotating,
  }

  // ---- 起動時の再暗号化 ----

  /// ブラウザの起動。新しい起動時刻は、この時点で決まる。
  action rotateStart = all {
    rotating.phase == "idle",
    clock <= MAX_KEY,
    rotating' = { ...IDLE, phase: "read", key: clock },
    clock' = clock + 1,
    stored' = stored, saving' = saving, reading' = reading,
    keepRecords,
  }

  /// CR-T01 と CR-T10。復号できなければ何も書かない。
  action rotateRead = {
    val fails = stored.cur != 0 and stored.enc != NO_ENC and dec(stored.enc, stored.cur) == 0
    all {
      rotating.phase == "read",
      rotating' = if (fails) IDLE else { ...rotating, phase: "write", snap: stored },
      stored' = stored, clock' = clock, saving' = saving, reading' = reading,
      keepRecords,
    }
  }

  /// CR-T08 と CR-T09。
  action rotateWrite = {
    val s = rotating.snap
    all {
      rotating.phase == "write",
      stored' = {
        enc: if (s.cur != 0 and s.enc != NO_ENC) { pat: s.enc.pat, key: rotating.key } else stored.enc,
        cur: rotating.key,
        prev: if (s.cur != 0) s.cur else stored.prev,
      },
      rotating' = IDLE,
      clock' = clock, saving' = saving, reading' = reading,
      keepRecords,
    }
  }

  // ---- すべての遷移 ----

  val quiet = saving.phase == "idle" and reading.phase == "idle" and rotating.phase == "idle"

  action begin = any {
    nondet p = Set(1, 2).oneOf()
    saveRead(p),
    clear, readRead, rotateStart,
  }

  action proceed = any { saveKey, saveWrite, readWrite, rotateRead, rotateWrite }

  /// 割り込みを許す。
  action step = any { begin, proceed }

  /// 逐次。動作が 1 つ終わるまで、次の動作を始めない。
  action stepSequential = any {
    all { quiet, begin },
    proceed,
  }

  // ---- 性質 ----

  /// CR-I01。割り込みがあっても成り立つ。
  val crI01 = stored.enc != NO_ENC implies stored.cur != 0

  /// CR-I02。逐次なら成り立つ。
  val crI02 = stored.enc != NO_ENC implies readable(stored)

  /// CR-I03 と CR-I04。読み出した値は、最後に保存した値か「なし」である。逐次なら成り立つ。
  val crI03 = result.value == 0 or result.value == result.expected

  /// CR-I05。保存した PAT は、動作が終わったところで必ず読み出せる。逐次なら成り立つ。
  val crI05 = quiet implies (
    (expected != 0 implies readable(stored) and stored.enc.pat == expected)
    and (expected == 0 implies stored.enc == NO_ENC)
  )

  val sequentialSafety = and { crI01, crI02, crI03, crI05 }
}
