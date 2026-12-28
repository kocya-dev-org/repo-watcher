// watch.qnt を、到達できる全状態について検査するための設定。
//
// すべての遷移を混ぜると状態が多すぎるため、性質ごとに関係する遷移だけを動かす。
// 全部を混ぜた組み合わせは、watch_replay.qnt の無作為な実行で調べる。
module watch_mc {
  // RETENTION = 0 は「検知した時刻を過ぎたら期限切れ」を表す。時刻の範囲を小さく保つための値である。
  import watch(ITEMS = Set("I1"), PULL_REQUESTS = Set("P1"), MAX_TIME = 2, RETENTION = 0).* from "./watch"

  /// 通知の漏れ。ワークフローと絞り込みの設定は変えない。
  action stepNotifications = any {
    tick, ghCreate("I1"), ghUpdate("I1"), ghClose("I1"), ghDelete("I1"),
    alarm, cycleSettings, cycleBaseline, cycleSearch, cycleRuns(true), cycleMerge,
    cycleStatus, cycleStatusGone, cycleFail, cycleSave(true), cycleSave(false), cycleCommit,
    swRestart, restoreRead, restoreWrite,
    popupOpen, popupClose, popupRead, popupApply, popupCleanup, popupRefresh, popupToggle("I1"),
  }

  /// バッジ数。時刻は進めず、項目は作られるだけとし、通信と保存は成功するものとする。
  action stepBadge = any {
    ghCreate("I1"), ghWorkflow,
    alarm, cycleSettings, cycleBaseline, cycleSearch, cycleRuns(true), cycleMerge,
    cycleStatus, cycleSave(true), cycleCommit,
    swRestart, restoreRead, restoreWrite,
    popupOpen, popupClose, popupRead, popupApply, popupCleanup, popupRefresh, popupToggle("I1"),
    toggleNotifyIssues,
  }
}
