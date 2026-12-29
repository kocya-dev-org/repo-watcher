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
  action rCycleMerge = all { cycleMerge, did("cycleMerge", "", true) }
  action rCycleStatus = all { cycleStatus, did("cycleStatus", "", true) }
  action rCycleStatusGone = all { cycleStatusGone, did("cycleStatusGone", "", true) }
  action rCycleFail = all { cycleFail, did("cycleFail", "", true) }
  action rCycleCommit = all { cycleCommit, did("cycleCommit", "", true) }
  action rSwRestart = all { swRestart, did("swRestart", "", true) }
  action rRestoreRead = all { restoreRead, did("restoreRead", "", true) }
  action rRestoreWrite = all { restoreWrite, did("restoreWrite", "", true) }
  action rPopupOpen = all { popupOpen, did("popupOpen", "", true) }
  action rPopupClose = all { popupClose, did("popupClose", "", true) }
  action rPopupRead = all { popupRead, did("popupRead", "", true) }
  action rPopupApply = all { popupApply, did("popupApply", "", true) }
  action rPopupCleanup = all { popupCleanup, did("popupCleanup", "", true) }
  action rPopupRefresh = all { popupRefresh, did("popupRefresh", "", true) }
  action rToggleNotifyIssues = all { toggleNotifyIssues, did("toggleNotifyIssues", "", true) }
  action rGhCreate(i: str): bool = all { ghCreate(i), did("ghCreate", i, true) }
  action rGhUpdate(i: str): bool = all { ghUpdate(i), did("ghUpdate", i, true) }
  action rGhClose(i: str): bool = all { ghClose(i), did("ghClose", i, true) }
  action rGhDelete(i: str): bool = all { ghDelete(i), did("ghDelete", i, true) }
  action rPopupToggle(i: str): bool = all { popupToggle(i), did("popupToggle", i, true) }
  action rCycleRuns(ok: bool): bool = all { cycleRuns(ok), did("cycleRuns", "", ok) }
  action rCycleSave(ok: bool): bool = all { cycleSave(ok), did("cycleSave", "", ok) }

  // ---- 無作為な実行 ----

  /// サイクルと popup を進める遷移。
  action progress = any {
    rCycleSettings, rCycleBaseline, rCycleSearch, rCycleRuns(true), rCycleMerge,
    rCycleStatus, rCycleStatusGone, rCycleSave(true), rCycleCommit,
    rRestoreRead, rRestoreWrite, rPopupRead, rPopupApply, rPopupCleanup,
  }

  /// 起きにくい遷移。
  action rare = any { rGhWorkflow, rCycleRuns(false), rCycleFail, rCycleSave(false), rSwRestart, rToggleNotifyIssues }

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

  // ---- 既知の問題の再現 ----

  action fetchAndDetect = rCycleRuns(true).then(rCycleMerge).then(rCycleStatus)
  action finish = rCycleSave(true).then(rCycleCommit)
  action wholeCycle = rAlarm.then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(fetchAndDetect).then(finish)
  action openPopup = rPopupOpen.then(rPopupRead).then(rPopupApply).then(rPopupCleanup)

  /// 正常な流れ。通知され、popup に出て、既読にして開き直すと消える。
  run normalFlowTest = initR
    .then(rGhWorkflow)
    .then(rGhCreate("I1")).then(rGhCreate("P1")).then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1", "P1") and local.badge == 2 and drift == "")
    .then(rTick).then(rGhUpdate("P1")).then(rTick).then(wholeCycle)
    .expect(local.notifs.get("P1").kinds == Set("updated") and local.notifs.get("I1").kinds == Set("new"))
    .then(openPopup)
    .expect(badgeText == 2)
    .then(rPopupToggle("I1"))
    .expect(badgeText == 1)
    .then(rPopupClose).then(openPopup)
    .expect(local.notifs.keys() == Set("P1") and local.readIds == Set() and loss.get("I1") == "read")

  /// WC-I04。保存と完了の間で SW が止まっても、同じ項目の通知は 1 件のままである。
  run restartBetweenSaveAndCommitTest = initR
    .then(rGhWorkflow).then(rGhCreate("I1"))
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch).then(fetchAndDetect)
    .then(rCycleSave(true)).then(rSwRestart).then(rRestoreRead)
    .expect(local.lastChecked == 0)
    .then(wholeCycle)
    .expect(local.notifs.keys() == Set("I1") and local.badge == 1 and local.lastChecked == 1)

  run kg01PopupDropsWorkflowFailuresTest = initR
    .then(wholeCycle)
    .expect(local.badge == 1)
    .then(openPopup)
    .expect(local.badge == 0 and not(badgeOk(local, notifyIssues)) and drift == "popupCleanup")

  run kg02UpdateAfterReadIsDroppedTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1")).then(rPopupClose)
    .then(rTick).then(rGhUpdate("I1")).then(wholeCycle)
    .expect(local.notifs == Map() and loss.get("I1") == "KG-02")
    .then(rTick).then(wholeCycle)
    .expect(local.notifs == Map() and gh.get("I1").state == "open")

  run kg03UpdateDuringFetchIsMissedTest = initR
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(rGhCreate("I1")).then(rTick).then(fetchAndDetect).then(finish)
    .expect(local.notifs == Map() and loss.get("I1") == "KG-03")
    .then(rTick).then(wholeCycle)
    .expect(local.notifs == Map())

  run kg05MissingNodeStopsWatchingTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(rGhDelete("I1"))
    .then(rTick).then(rGhCreate("P1"))
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(rCycleRuns(true)).then(rCycleMerge).then(rCycleStatusGone)
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(rCycleRuns(true)).then(rCycleMerge).then(rCycleStatusGone)
    .expect(local.notifs.keys() == Set("I1") and local.lastChecked == 1)

  run kg06WorkflowResultDisappearsTest = initR
    .then(wholeCycle)
    .expect(local.runs == "failure" and local.badge == 1)
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(rCycleRuns(false)).then(rCycleMerge).then(rCycleStatus).then(finish)
    .expect(ghRun == "failure" and local.runs == "none" and local.badge == 0)

  run kg10BadgeIgnoresSettingTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(rToggleNotifyIssues)
    .expect(local.badge == 2 and not(badgeOk(local, notifyIssues)) and drift == "toggleNotifyIssues")

  run kg20ReadDuringCycleIsLostTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup)
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch)
    .then(rCycleRuns(true)).then(rCycleMerge)
    .then(rPopupToggle("I1"))
    .expect(local.readIds == Set("I1"))
    .then(rCycleStatus).then(finish)
    .expect(local.readIds == Set() and local.notifs.keys() == Set("I1"))

  run kg21ExpiredReadIdDropsUpdateTest = initR
    .then(rGhCreate("I1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1")).then(rPopupClose)
    .then(rTick).then(rTick).then(rTick).then(rSwRestart).then(rRestoreRead).then(rRestoreWrite)
    .expect(local.notifs == Map() and local.readIds == Set("I1"))
    .then(rGhUpdate("I1")).then(wholeCycle)
    .expect(local.notifs == Map() and loss.get("I1") == "KG-21")

  run kg21PopupRestoresOldReadIdTest = initR
    .then(rGhCreate("I1")).then(rGhCreate("P1")).then(wholeCycle).then(openPopup).then(rPopupToggle("I1"))
    .then(wholeCycle)
    .expect(local.notifs.keys() == Set("P1") and local.readIds == Set())
    .then(rPopupToggle("P1"))
    .expect(local.readIds == Set("I1", "P1") and not(local.readIds.subseteq(local.notifs.keys())))

  run kg22FailedSaveLosesUpdateTest = initR
    .then(rGhCreate("I1"))
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch).then(fetchAndDetect)
    .then(rCycleSave(false)).then(rCycleCommit)
    .expect(local.notifs == Map() and local.lastChecked == 1 and loss.get("I1") == "KG-22")

  run kg23OpeningPopupErasesNewNotificationTest = initR
    .then(rGhCreate("I1"))
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch).then(fetchAndDetect)
    .then(rPopupOpen).then(rPopupRead)
    .then(finish)
    .expect(local.notifs.keys() == Set("I1"))
    .then(rPopupApply).then(rPopupCleanup)
    .expect(local.notifs == Map() and local.lastChecked == 1 and loss.get("I1") == "KG-23")
    .then(rTick).then(wholeCycle)
    .expect(local.notifs == Map() and gh.get("I1").state == "open")

  run kg23RestartErasesNewNotificationTest = initR
    .then(rGhCreate("I1")).then(wholeCycle)
    .then(rTick).then(rTick).then(rTick).then(rGhCreate("P1"))
    .then(rSwRestart)
    .then(rAlarm).then(rCycleSettings).then(rCycleBaseline).then(rCycleSearch).then(fetchAndDetect)
    .then(rRestoreRead).then(finish)
    .expect(local.notifs.keys() == Set("I1", "P1"))
    .then(rRestoreWrite)
    .expect(local.notifs == Map() and loss.get("P1") == "KG-23")
}
