// pat.qnt の遷移に名前を付けて記録するモジュール。formal/replay/pat.replay.ts が実際のコードで再生する。
module pat_replay {
  import pat(MAX_KEY = 8).* from "./pat"

  /// 直前の遷移。pat は saveRead で保存する PAT。
  var act: { name: str, pat: int }

  action did(name: str, p: int): bool = act' = { name: name, pat: p }

  action initR = all { init, did("init", 0) }
  action rSaveRead(p: int): bool = all { saveRead(p), did("saveRead", p) }
  action rSaveKey = all { saveKey, did("saveKey", 0) }
  action rSaveWrite = all { saveWrite, did("saveWrite", 0) }
  action rClear = all { clear, did("clear", 0) }
  action rReadRead = all { readRead, did("readRead", 0) }
  action rReadWrite = all { readWrite, did("readWrite", 0) }
  action rRotateStart = all { rotateStart, did("rotateStart", 0) }
  action rRotateRead = all { rotateRead, did("rotateRead", 0) }
  action rRotateWrite = all { rotateWrite, did("rotateWrite", 0) }

  action stepR = any {
    nondet p = Set(1, 2).oneOf()
    rSaveRead(p),
    rSaveKey, rSaveWrite, rClear, rReadRead, rReadWrite, rRotateStart, rRotateRead, rRotateWrite,
  }

  action save(p: int): bool = rSaveRead(p).then(rSaveWrite)
  action firstSave(p: int): bool = rSaveRead(p).then(rSaveKey).then(rSaveWrite)
  action rotate = rRotateStart.then(rRotateRead).then(rRotateWrite)

  /// 正常な流れ。起動をまたいでも PAT を読み出せる。
  run normalFlowTest = initR
    .then(firstSave(1)).then(rReadRead)
    .expect(result == { value: 1, expected: 1 })
    .then(rotate).then(rotate).then(rReadRead)
    .expect(result == { value: 1, expected: 1 } and stored.prev != 0)
    .then(save(2)).then(rReadRead)
    .expect(result == { value: 2, expected: 2 })
    .then(rClear).then(rReadRead)
    .expect(result == { value: 0, expected: 0 })

  /// 保存に再暗号化が割り込んでも、前回の鍵で復号して直す(CR-T06)。
  run readRepairsOldKeyTest = initR
    .then(firstSave(1)).then(rSaveRead(2)).then(rotate).then(rSaveWrite)
    .expect(dec(stored.enc, stored.cur) == 0 and readable(stored))
    .then(rReadRead).then(rReadWrite)
    .expect(result == { value: 2, expected: 2 } and dec(stored.enc, stored.cur) == 2)

  run crI02FirstSaveLosesKeyTest = initR
    .then(rRotateStart).then(rSaveRead(1)).then(rRotateRead).then(rSaveKey).then(rRotateWrite).then(rSaveWrite)
    .expect(not(crI02))
    .then(rReadRead).then(rReadWrite)
    .expect(result == { value: 0, expected: 1 })

  run crI03RotationRestoresOldPatTest = initR
    .then(firstSave(1)).then(rRotateStart).then(rRotateRead).then(save(2)).then(rRotateWrite).then(rReadRead)
    .expect(not(crI03) and result == { value: 1, expected: 2 })

  run crI04RotationRestoresDeletedPatTest = initR
    .then(firstSave(1)).then(rRotateStart).then(rRotateRead).then(rClear).then(rRotateWrite).then(rReadRead)
    .expect(not(crI03) and result == { value: 1, expected: 0 })

  run crI05ReadDiscardsNewPatTest = initR
    // 復号できない古い暗号文を作る。
    .then(rRotateStart).then(rSaveRead(1)).then(rRotateRead).then(rSaveKey).then(rRotateWrite).then(rSaveWrite)
    .then(rReadRead).then(save(2)).then(rReadWrite)
    .expect(not(crI05) and stored.enc == NO_ENC and expected == 2)
}
