// watch.qnt の遷移に名前を付けて記録するモジュール。実装との突き合わせに使う。
//
// ここで作った実行の記録(トレース)を、formal/replay/watch.replay.tsx が実際の拡張のコードで再生する。
// 名前が Test で終わる run は、既知の問題(spec/90-known-gaps.md)を最短に近い手順で起こす。
module watch_replay {
  // RETENTION = 2: 検知から 3 日目に期限切れになる。
  import watch(ITEMS = Set("I1", "P1"), PULL_REQUESTS = Set("P1"), MAX_TIME = 6, RETENTION = 2).* from "./watch"

  /// 直前の遷移。node は対象の項目、ok は成功したか。
  var act: { name: str, node: str, ok: bool }

  action did(name: str, node: str, ok: bool): bool = act' = { name: name, node: node, ok: ok }

  action initR = all { init, did("init", "", true) }

  action rTick = all { tick, did("tick", "", true) }
  action rGhWorkflow = all { ghWorkflow, did("ghWorkflow", "", true) }
  action rAlarm = all { alarm, did("alarm", "", true) }
  action rCycleSettings = all { cycleSettings, did("cycleSettings", "", true) }
  action rCycleBaseline = all { cycleBaseline, did("cycleBaseline", "", true) }
  action rCycleSearch = all { cycleSearch, did("cycleSearch", "", true) }
  action rCycleList = all { cycleList, did("cycleList", "", true) }
  action rCycleStatus = all { cycleStatus, did("cycleStatus", "", true) }
  action rCycleFail = all { cycleFail, did("cycleFail", "", true) }
  action rCycleSave = all { cycleSave, did("cycleSave", "", true) }
  action rCycleSaveFail = all { cycleSaveFail, did("cycleSaveFail", "", true) }
  action rSwRestart = all { swRestart, did("swRestart", "", true) }
  action rRestore = all { restore, did("restore", "", true) }
  action rPopupOpen = all { popupOpen, did("popupOpen", "", true) }
  action rPopupClose = all { popupClose, did("popupClose", "", true) }
  action rPopupPrune = all { popupPrune, did("popupPrune", "", true) }
  action rPopupLoad = all { popupLoad, did("popupLoad", "", true) }
  action rPopupRefresh = all { popupRefresh, did("popupRefresh", "", true) }
  action rToggleNotifyIssues = all { toggleNotifyIssues, did("toggleNotifyIssues", "", true) }
  action rGhCreate(i: str): bool = all { ghCreate(i), did("ghCreate", i, true) }
  action rGhUpdate(i: str): bool = all { ghUpdate(i), did("ghUpdate", i, true) }
  action rGhClose(i: str): bool = all { ghClose(i), did("ghClose", i, true) }
  action rGhDelete(i: str): bool = all { ghDelete(i), did("ghDelete", i, true) }
  action rPopupToggle(i: str): bool = all { popupToggle(i), did("popupToggle", i, true) }
  action rCycleRuns(ok: bool): bool = all { cycleRuns(ok), did("cycleRuns", "", ok) }

  // ---- 無作為な実行 ----

  /// サイクルと popup を進める遷移。
  action progress = any {
    rCycleSettings, rCycleBaseline, rCycleSearch, rCycleRuns(true), rCycleList,
    rCycleStatus, rCycleSave, rRestore, rPopupLoad, rPopupPrune,
  }

  /// 起きにくい遷移。
  action rare = any { rGhWorkflow, rCycleRuns(false), rCycleFail, rCycleSaveFail, rSwRestart, rToggleNotifyIssues }

  action start = any {
    rTick, rAlarm, rPopupOpen, rPopupClose, rPopupRefresh,
    nondet i = ITEMS.oneOf()
    any { rGhCreate(i), rGhUpdate(i), rGhClose(i), rGhDelete(i), rPopupToggle(i) },
  }

  /// 途中の処理が進みやすいように偏らせる。どの順序も起こりうる。
  action stepR = {
    nondet dice = 1.to(10).oneOf()
    if (dice <= 5) any { progress, start } else if (dice <= 9) start else any { rare, start }
  }

  // ---- 決まった手順 ----

  action beginCycle = rAlarm.then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
  action fetchStatus = rCycleRuns(true).then(rCycleList).then(rCycleStatus)
  action wholeCycle = beginCycle.then(fetchStatus).then(rCycleSave)
  action openPopup = rPopupOpen.then(rPopupLoad)
  action closePopup = rPopupClose.then(rPopupPrune)

  /// 正常な流れ。通知され、popup に出て、既読にして閉じると消える。
  run normalFlowTest = initR
    .then(rGhWorkflow)
    .then(rGhCreate("I1")).then(rGhCreate("P1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1", "P1") and local.badge == 2)
    .then(rTick).then(wholeCycle).then(rGhUpdate("P1")).then(rTick).then(wholeCycle)
    .expect(local.notifs.get("P1").kinds == Set("updated") and local.notifs.get("I1").kinds == Set("new"))
    .then(openPopup)
    .expect(badgeText == 2)
    .then(rPopupToggle("I1"))
    .expect(badgeText == 1 and local.notifs.keys() == Set("I1", "P1"))
    .then(closePopup)
    .expect(local.notifs.keys() == Set("P1") and local.readIds == Set() and badgeText == 1)

  /// WC-I04。保存の前に SW が止まっても、次のサイクルで 1 件だけ通知する。
  run restartBeforeSaveTest = initR
    .then(rGhWorkflow).then(rGhCreate("I1"))
    .then(beginCycle).then(fetchStatus).then(rSwRestart).then(rRestore)
    .expect(local.notifs == Map() and local.lastChecked == 0)
    .then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1") and local.badge == 1)

  // ---- 修正した問題(spec/90-known-gaps.md)が起きないこと ----

  run kg01PopupKeepsWorkflowFailuresTest = initR
    .then(wholeCycle)
    .expect(local.badge == 1)
    .then(openPopup)
    .expect(local.badge == 1 and badgeText == 1)
    .then(closePopup)
    .expect(local.badge == 1 and badgeText == 1)

  run kg02UpdateAfterReadIsNotifiedTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1"))
    .then(rTick).then(rGhUpdate("I1")).then(wholeCycle)
    .expect(local.notifs.get("I1").version == 2 and local.readIds == Set())
    .then(closePopup)
    .expect(local.notifs.keys() == Set("I1"))

  run kg03UpdateDuringFetchIsNotifiedTest = initR
    .then(beginCycle)
    .then(rGhCreate("I1")).then(rTick).then(fetchStatus).then(rCycleSave)
    .expect(local.notifs == Map() and local.lastChecked == 0)
    .then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1"))

  /// 検索の範囲が重なっても、既読にした同じ更新は再び通知されない。
  run kg03OverlapDoesNotRepeatTest = initR
    .then(rGhCreate("I1")).then(wholeCycle)
    .expect(local.lastChecked == 0 and local.processed == Map("I1" -> 1))
    .then(openPopup).then(rPopupToggle("I1")).then(closePopup).then(wholeCycle)
    .expect(local.notifs == Map())
    .then(rTick).then(rGhUpdate("I1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1"))

  /// 検索の応答が遅れて、送った後の更新が結果に入っても、反映済みとは記録しない。
  run kg03DelayedSearchIsNotRecordedTest = initR
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline)
    .then(rTick).then(rGhCreate("I1")).then(rCycleSearch).then(fetchStatus).then(rCycleSave)
    .expect(local.notifs.keys() == Set("I1") and local.lastChecked == 0 and local.processed == Map())

  run kg05MissingNodeDoesNotStopWatchingTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(rGhDelete("I1"))
    .then(rTick).then(rGhCreate("P1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("P1") and local.lastChecked == 1)

  run kg06WorkflowResultIsKeptTest = initR
    .then(wholeCycle)
    .expect(local.runs == "failure" and local.badge == 1)
    .then(beginCycle)
    .then(rCycleRuns(false)).then(rCycleList).then(rCycleStatus).then(rCycleSave)
    .expect(local.runs == "failure" and local.badge == 1)

  run kg10BadgeFollowsSettingTest = initR
    .then(rGhCreate("I1")).then(wholeCycle)
    .expect(local.badge == 2)
    .then(rToggleNotifyIssues).then(rRestore)
    .expect(local.badge == 1 and badgeText == 1)

  run kg20ReadDuringCycleIsKeptTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup)
    .then(beginCycle).then(rCycleRuns(true)).then(rCycleList)
    .then(rPopupToggle("I1"))
    .then(rCycleStatus).then(rCycleSave)
    .expect(local.readIds == Set("I1") and local.badge == 1)

  run kg21ExpiredReadIdIsRemovedTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1"))
    .then(rTick).then(rTick).then(rTick).then(rSwRestart).then(rRestore)
    .expect(local.notifs == Map() and local.readIds == Set())
    .then(rGhUpdate("I1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1") and local.badge == 2)

  run kg21PopupDoesNotRestoreOldReadIdTest = initR
    .then(rGhCreate("I1")).then(rGhCreate("P1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1"))
    .then(rGhClose("I1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("P1") and local.readIds == Set())
    .then(rPopupToggle("P1"))
    .expect(local.readIds == Set("P1"))

  run kg22FailedSaveIsRetriedTest = initR
    .then(rGhCreate("I1"))
    .then(beginCycle).then(fetchStatus).then(rCycleSaveFail)
    .expect(local.notifs == Map() and local.lastChecked == 0 and local.processed == Map())
    .then(rTick).then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1"))

  run kg23OpeningPopupKeepsNewNotificationTest = initR
    .then(rGhCreate("I1"))
    .then(beginCycle).then(fetchStatus)
    .then(rPopupOpen).then(rCycleSave).then(rPopupLoad)
    .expect(local.notifs.keys() == Set("I1"))

  run kg23RestartKeepsNewNotificationTest = initR
    .then(rGhCreate("I1")).then(wholeCycle)
    .then(rTick).then(rTick).then(rTick).then(rGhCreate("P1"))
    .then(rSwRestart)
    .then(beginCycle).then(fetchStatus).then(rCycleSave).then(rRestore)
    .expect(local.notifs.keys() == Set("P1"))
}
