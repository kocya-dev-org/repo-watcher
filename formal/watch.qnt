// 監視サイクル、通知の保存、popup の並行動作のモデル。
//
// 仕様書 spec/01-state.md、02-detection.md、03-notification-store.md、04-watch-cycle.md を写したもの。
// 現在の実装の動作(既知の問題を含む)をそのまま表す。省いたことは formal/README.md にまとめた。
module watch {
  /// GitHub の項目の ID。先頭が "P" なら PR、それ以外は Issue とみなす。
  const ITEMS: Set[str]
  const PULL_REQUESTS: Set[str]
  /// 時刻の上限。検査する範囲を有限にする。
  const MAX_TIME: int
  /// 通知の保持期間(ST-V10)。モデルの時刻 1 は、突き合わせでは 1 日に当たる。
  const RETENTION: int

  // ---- 型 ----

  /// state は "absent" "open" "closed" "gone"。"gone" は GitHub が null を返す項目(EX-A05)。
  type GhItem = { state: str, created: int, updated: int }
  /// ST-D03 のうち、通知の有無とバッジに影響する部分。
  type Notif = { kinds: Set[str], detectedAt: int }
  /// ST-V11〜ST-V15。通知は ID をキーとする対応表で表す(ST-I01)。
  /// runs は監視中の 1 ワークフローの結果。"none" は結果なし。
  type Local = { notifs: str -> Notif, readIds: Set[str], badge: int, runs: str, lastChecked: int }
  /// ST-V23 と WC-D02。stage は "idle" "settings" "baseline" "search" "runs" "merge" "status" "save" "commit"。
  type Cycle = {
    stage: str,
    notifyIssues: bool,
    since: int,
    detectedAt: int,
    hits: str -> GhItem,
    runs: str,
    work: str -> Notif,
    dropped: str -> str,
    pruned: Set[str],
    saved: bool,
  }
  type Snapshot = { notifs: str -> Notif, readIds: Set[str], runs: str, notifyIssues: bool }
  /// ST-V25〜ST-V28。phase は "closed" "reading" "read" "applied" "loaded"。
  type Popup = { phase: str, view: Snapshot, snap: Snapshot, oldRuns: str, waiting: bool }
  /// WC-T02 の途中経過。phase は "idle" "pending" "write"。
  type Restore = { phase: str, notifs: str -> Notif, badge: int, shrunk: bool }

  // ---- 状態 ----

  var now: int
  var gh: str -> GhItem
  var ghRun: str
  var notifyIssues: bool
  var local: Local
  var badgeText: int
  var cycle: Cycle
  var popup: Popup
  var restore: Restore

  // 検査のためだけの記録。拡張の動作には影響しない。

  /// 通知されなかった、または消えた項目の理由。"" は理由なし。項目が更新されると "" に戻る。
  var loss: str -> str
  /// 保存されたバッジ数が、正しい値から最初に外れたときの遷移。"" は一致している。
  var drift: str

  // ---- 純関数 ----

  pure def isPr(i: str): bool = PULL_REQUESTS.contains(i)

  pure def without(m: str -> a, ids: Set[str]): str -> a =
    m.keys().exclude(ids).mapBy(i => m.get(i))

  /// NS-D05 と NS-D06。
  pure def failures(runs: str): int = if (runs == "failure") 1 else 0
  pure def badgeOf(notifs: str -> Notif, readIds: Set[str], runs: str, issues: bool): int =
    notifs.keys().filter(i => not(readIds.contains(i)) and (isPr(i) or issues)).size() + failures(runs)

  /// DT-D06 と DT-D12。
  pure def kindsOf(node: GhItem, since: int): Set[str] =
    if (node.created > since) Set("new")
    else if (node.updated > since) Set("updated")
    else Set()

  /// NS-D08。
  pure def merge(cur: Notif, inc: Notif): Notif = {
    val both = cur.kinds.union(inc.kinds)
    {
      kinds: if (both.contains("updated")) both.exclude(Set("new")) else both,
      detectedAt: if (inc.detectedAt >= cur.detectedAt) inc.detectedAt else cur.detectedAt,
    }
  }

  /// DT-D13。
  pure def detect(hits: str -> GhItem, since: int, detectedAt: int): str -> Notif =
    hits.keys().filter(i => kindsOf(hits.get(i), since) != Set())
      .mapBy(i => { kinds: kindsOf(hits.get(i), since), detectedAt: detectedAt })

  /// NS-D09。
  pure def reconcile(notifs: str -> Notif, readIds: Set[str], inc: str -> Notif): str -> Notif = {
    val kept = notifs.without(readIds)
    val added = inc.without(readIds)
    kept.keys().union(added.keys()).mapBy(i =>
      if (not(added.keys().contains(i))) kept.get(i)
      else if (not(kept.keys().contains(i))) added.get(i)
      else merge(kept.get(i), added.get(i))
    )
  }

  /// NS-D12 の対象になる通知。
  pure def expired(notifs: str -> Notif, t: int): Set[str] =
    notifs.keys().filter(i => t - notifs.get(i).detectedAt > RETENTION)

  pure def badgeOk(l: Local, issues: bool): bool =
    l.badge == badgeOf(l.notifs, l.readIds, l.runs, issues)

  pure val NO_SNAPSHOT: Snapshot = { notifs: Map(), readIds: Set(), runs: "none", notifyIssues: true }
  pure val IDLE: Cycle = {
    stage: "idle", notifyIssues: true, since: 0, detectedAt: 0, hits: Map(), runs: "none",
    work: Map(), dropped: Map(), pruned: Set(), saved: false,
  }
  pure val CLOSED: Popup =
    { phase: "closed", view: NO_SNAPSHOT, snap: NO_SNAPSHOT, oldRuns: "none", waiting: false }
  pure val NO_RESTORE: Restore = { phase: "idle", notifs: Map(), badge: 0, shrunk: false }

  // ---- 遷移の部品 ----

  action keepEnv = all { now' = now, gh' = gh, ghRun' = ghRun }
  action keepStore = all {
    notifyIssues' = notifyIssues, local' = local, badgeText' = badgeText, loss' = loss, drift' = drift,
  }

  /// 保存領域を書き、バッジ数のずれを記録する。
  action store(who: str, l: Local, issues: bool): bool = all {
    local' = l,
    notifyIssues' = issues,
    drift' = if (badgeOk(l, issues)) "" else if (drift != "") drift else who,
  }

  /// サイクルが完了せずに終わる。手動更新を待つ popup には失敗が返る。
  action abortCycle = all {
    cycle' = IDLE,
    popup' = { ...popup, waiting: false },
  }

  action init = all {
    now' = 1,
    gh' = ITEMS.mapBy(_ => { state: "absent", created: 0, updated: 0 }),
    ghRun' = "failure",
    notifyIssues' = true,
    local' = { notifs: Map(), readIds: Set(), badge: 0, runs: "none", lastChecked: 0 },
    badgeText' = 0,
    cycle' = IDLE,
    popup' = CLOSED,
    restore' = NO_RESTORE,
    loss' = ITEMS.mapBy(_ => ""),
    drift' = "",
  }

  // ---- 環境: 時計と GitHub ----

  action keepExtension = all { cycle' = cycle, popup' = popup, restore' = restore }

  action tick = all {
    now < MAX_TIME,
    now' = now + 1,
    gh' = gh, ghRun' = ghRun,
    keepStore, keepExtension,
  }

  action ghItem(i: str, node: GhItem): bool = all {
    gh' = gh.set(i, node),
    now' = now, ghRun' = ghRun,
    notifyIssues' = notifyIssues, local' = local, badgeText' = badgeText, drift' = drift,
    // 完了したサイクルの検知時刻と同じ秒の更新は、次の検索の範囲に入らない。
    loss' = loss.set(i, if (now <= local.lastChecked) "KG-03" else ""),
    keepExtension,
  }

  action ghCreate(i: str): bool = all {
    gh.get(i).state == "absent",
    ghItem(i, { state: "open", created: now, updated: now }),
  }

  action ghUpdate(i: str): bool = all {
    gh.get(i).state == "open",
    gh.get(i).updated < now,
    ghItem(i, { ...gh.get(i), updated: now }),
  }

  action ghClose(i: str): bool = all {
    gh.get(i).state == "open",
    ghItem(i, { ...gh.get(i), state: "closed", updated: now }),
  }

  action ghDelete(i: str): bool = all {
    Set("open", "closed").contains(gh.get(i).state),
    ghItem(i, { ...gh.get(i), state: "gone" }),
  }

  action ghWorkflow = all {
    ghRun' = if (ghRun == "failure") "success" else "failure",
    now' = now, gh' = gh,
    keepStore, keepExtension,
  }

  // ---- 監視サイクル(04-watch-cycle.md) ----

  /// WC-T03。一時停止は扱わない。
  action alarm = all {
    cycle.stage == "idle",
    cycle' = { ...IDLE, stage: "settings" },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T05。設定が足りない場合は扱わない。
  action cycleSettings = all {
    cycle.stage == "settings",
    cycle' = { ...cycle, stage: "baseline", notifyIssues: notifyIssues },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T07 と WC-T08。閲覧者はキャッシュにあるものとする。
  action cycleBaseline = all {
    cycle.stage == "baseline",
    cycle' = { ...cycle, stage: "search", since: local.lastChecked },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T09 の前半。GitHub が検索を処理する。
  action cycleSearch = all {
    cycle.stage == "search",
    cycle' = {
      ...cycle,
      stage: "runs",
      hits: gh.keys().filter(i => gh.get(i).state == "open" and gh.get(i).updated > cycle.since)
        .mapBy(i => gh.get(i)),
    },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T09 の後半と WC-T10。ワークフローの取得が終わり、検知時刻 D が決まる。
  action cycleRuns(ok: bool): bool = all {
    cycle.stage == "runs",
    cycle' = { ...cycle, stage: "merge", detectedAt: now, runs: if (ok) ghRun else "none" },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T11。
  action cycleMerge = {
    val detected = detect(cycle.hits, cycle.since, cycle.detectedAt)
    val droppedIds = detected.keys().intersect(local.readIds)
    all {
      cycle.stage == "merge",
      cycle' = {
        ...cycle,
        stage: "status",
        work: reconcile(local.notifs, local.readIds, detected),
        dropped: droppedIds.mapBy(i => if (local.notifs.keys().contains(i)) "KG-02" else "KG-21"),
        pruned: local.readIds,
      },
      popup' = popup, restore' = restore,
      keepEnv, keepStore,
    }
  }

  /// WC-T12 の成功。取得できない項目があれば成功しない。
  action cycleStatus = all {
    cycle.stage == "status",
    cycle.work.keys().forall(i => gh.get(i).state != "gone"),
    cycle' = {
      ...cycle,
      stage: "save",
      work: cycle.work.without(cycle.work.keys().filter(i => gh.get(i).state != "open")),
    },
    popup' = popup, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T12 が、取得できない項目のために失敗する(KG-05)。
  action cycleStatusGone = all {
    cycle.stage == "status",
    cycle.work.keys().exists(i => gh.get(i).state == "gone"),
    abortCycle, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T16。通信の失敗。
  action cycleFail = all {
    or { cycle.stage == "search", and { cycle.stage == "status", cycle.work != Map() } },
    abortCycle, restore' = restore,
    keepEnv, keepStore,
  }

  /// WC-T13 と WC-T14。ok が偽なら、書き込みだけが失敗する(KG-22)。
  action cycleSave(ok: bool): bool = {
    val count = badgeOf(cycle.work, Set(), cycle.runs, cycle.notifyIssues)
    val removed = local.notifs.keys().exclude(cycle.work.keys())
    all {
      cycle.stage == "save",
      if (ok) all {
        // 実行中に設定が変わっていれば、開始時の設定で数えた値を書く。
        store(if (cycle.notifyIssues == notifyIssues) "cycleSave" else "toggleNotifyIssues", {
          ...local, notifs: cycle.work, readIds: Set(), runs: cycle.runs, badge: count,
        }, notifyIssues),
        loss' = ITEMS.mapBy(i =>
          if (removed.contains(i) and cycle.pruned.contains(i)) "read" else loss.get(i)),
      } else all {
        store("cycleSave", local, notifyIssues),
        loss' = loss,
      },
      badgeText' = count,
      cycle' = { ...cycle, stage: "commit", saved: ok },
      popup' = popup, restore' = restore,
      keepEnv,
    }
  }

  /// WC-T15。通知できなかった更新があれば、その理由を記録する。
  action cycleCommit = all {
    cycle.stage == "commit",
    store("cycleCommit", { ...local, lastChecked: cycle.detectedAt }, notifyIssues),
    loss' = ITEMS.mapBy(i => {
      val hit = cycle.hits.keys().contains(i)
      if (gh.get(i).updated > cycle.since and gh.get(i).updated <= cycle.detectedAt
          and (not(hit) or cycle.hits.get(i).updated < gh.get(i).updated)) "KG-03"
      else if (cycle.dropped.keys().contains(i)) cycle.dropped.get(i)
      else if (hit and not(cycle.saved)) "KG-22"
      else loss.get(i)
    }),
    badgeText' = badgeText,
    cycle' = IDLE,
    // 手動更新が成功すると、popup は読み直す(NS-T01)。
    popup' = if (popup.waiting) { ...popup, phase: "reading", waiting: false } else popup,
    restore' = restore,
    keepEnv,
  }

  /// WC-T17 と、その後の起動。起動すると WC-T02 が始まる。
  action swRestart = all {
    abortCycle,
    restore' = { ...NO_RESTORE, phase: "pending" },
    keepEnv, keepStore,
  }

  /// WC-T02 の読み取り。書くものがなければ、ここでバッジを表示して終わる。
  action restoreRead = {
    val kept = local.notifs.without(expired(local.notifs, now))
    val count = badgeOf(kept, local.readIds, local.runs, notifyIssues)
    val shrunk = kept != local.notifs
    val writes = shrunk or count != local.badge
    all {
      restore.phase == "pending",
      restore' = if (writes) { phase: "write", notifs: kept, badge: count, shrunk: shrunk } else NO_RESTORE,
      badgeText' = if (writes) badgeText else count,
      notifyIssues' = notifyIssues, local' = local, loss' = loss, drift' = drift,
      cycle' = cycle, popup' = popup,
      keepEnv,
    }
  }

  /// WC-T02 の書き込み。
  action restoreWrite = {
    val removed = if (restore.shrunk) local.notifs.keys().exclude(restore.notifs.keys()) else Set()
    all {
      restore.phase == "write",
      store("restoreWrite", {
        ...local,
        notifs: if (restore.shrunk) restore.notifs else local.notifs,
        badge: restore.badge,
      }, notifyIssues),
      loss' = ITEMS.mapBy(i =>
        if (not(removed.contains(i))) loss.get(i)
        else if (expired(local.notifs, now).contains(i)) "expired"
        else STALE_WRITE),
      badgeText' = restore.badge,
      restore' = NO_RESTORE,
      cycle' = cycle, popup' = popup,
      keepEnv,
    }
  }

  /// 古い写しの書き込みで、新しい通知が消えた(KG-23)。
  pure val STALE_WRITE = "KG-23"

  // ---- popup(03-notification-store.md の 6 章) ----

  action popupOpen = all {
    popup.phase == "closed",
    popup' = { ...CLOSED, phase: "reading" },
    cycle' = cycle, restore' = restore,
    keepEnv, keepStore,
  }

  /// EX-A14。閉じても後始末は動かない。
  action popupClose = all {
    popup.phase == "loaded",
    popup' = CLOSED,
    cycle' = cycle, restore' = restore,
    keepEnv, keepStore,
  }

  /// NS-T01a。
  action popupRead = all {
    popup.phase == "reading",
    popup' = {
      ...popup,
      phase: "read",
      snap: { notifs: local.notifs, readIds: local.readIds, runs: local.runs, notifyIssues: notifyIssues },
    },
    cycle' = cycle, restore' = restore,
    keepEnv, keepStore,
  }

  /// popup が通知の列を丸ごと書くときに消える項目の理由。
  def lossAfterPopupWrite(written: str -> Notif): str -> str =
    ITEMS.mapBy(i =>
      if (not(local.notifs.keys().contains(i)) or written.keys().contains(i)) loss.get(i)
      else if (local.readIds.contains(i)) "read"
      else STALE_WRITE)

  /// NS-T01b。
  action popupApply = {
    val s = popup.snap
    val kept = s.notifs.without(s.readIds)
    val count = badgeOf(kept, Set(), s.runs, s.notifyIssues)
    val rewrite = s.readIds != Set() or kept != s.notifs
    val fixBadge = kept.keys().size() != count
    all {
      popup.phase == "read",
      popup' = {
        ...popup,
        phase: "applied",
        view: { ...s, notifs: kept, readIds: Set() },
        snap: NO_SNAPSHOT,
        oldRuns: popup.view.runs,
      },
      store("popupApply",
        if (rewrite) { ...local, notifs: kept, readIds: Set(), badge: count }
        else if (fixBadge) { ...local, badge: count }
        else local,
        notifyIssues),
      loss' = if (rewrite) lossAfterPopupWrite(kept) else loss,
      badgeText' = if (rewrite or fixBadge) count else badgeText,
      cycle' = cycle, restore' = restore,
      keepEnv,
    }
  }

  /// NS-T02。替わる前の実行結果で数える(KG-01)。
  action popupCleanup = {
    val v = popup.view
    val count = badgeOf(v.notifs, Set(), popup.oldRuns, v.notifyIssues)
    all {
      popup.phase == "applied",
      popup' = { ...popup, phase: "loaded", oldRuns: "none" },
      store("popupCleanup", { ...local, notifs: v.notifs, readIds: Set(), badge: count }, notifyIssues),
      loss' = lossAfterPopupWrite(v.notifs),
      badgeText' = count,
      cycle' = cycle, restore' = restore,
      keepEnv,
    }
  }

  /// NS-T03。
  action popupToggle(i: str): bool = {
    val v = popup.view
    val nextIds = if (v.readIds.contains(i)) v.readIds.exclude(Set(i)) else v.readIds.union(Set(i))
    val count = badgeOf(v.notifs, nextIds, v.runs, v.notifyIssues)
    all {
      popup.phase == "loaded",
      v.notifs.keys().contains(i),
      isPr(i) or v.notifyIssues,
      popup' = { ...popup, view: { ...v, readIds: nextIds } },
      store("popupToggle", { ...local, readIds: nextIds, badge: count }, notifyIssues),
      loss' = loss,
      badgeText' = count,
      cycle' = cycle, restore' = restore,
      keepEnv,
    }
  }

  /// PU-T12 と WC-T06。実行中のサイクルがあれば相乗りする。
  action popupRefresh = all {
    popup.phase == "loaded",
    not(popup.waiting),
    popup' = { ...popup, waiting: true },
    cycle' = if (cycle.stage == "idle") { ...IDLE, stage: "settings" } else cycle,
    restore' = restore,
    keepEnv, keepStore,
  }

  /// 設定画面での sync.notifyIssues の変更。開いている popup は読み直す(PU-T04)が、background は
  /// バッジを計算し直さない(KG-10)。popup の読み込みと重なる場合は扱わない。
  action toggleNotifyIssues = all {
    popup.phase == "closed" or popup.phase == "loaded",
    not(popup.waiting),
    store("toggleNotifyIssues", local, not(notifyIssues)),
    badgeText' = badgeText, loss' = loss,
    popup' = if (popup.phase == "loaded") { ...popup, phase: "reading" } else popup,
    cycle' = cycle, restore' = restore,
    keepEnv,
  }

  // ---- すべての遷移 ----

  action env = any {
    tick,
    ghWorkflow,
    nondet i = ITEMS.oneOf()
    any { ghCreate(i), ghUpdate(i), ghClose(i), ghDelete(i) },
  }

  action background = any {
    alarm, cycleSettings, cycleBaseline, cycleSearch, cycleRuns(true), cycleRuns(false), cycleMerge,
    cycleStatus, cycleStatusGone, cycleFail, cycleSave(true), cycleSave(false), cycleCommit,
    swRestart, restoreRead, restoreWrite,
  }

  action user = any {
    popupOpen, popupClose, popupRead, popupApply, popupCleanup, popupRefresh, toggleNotifyIssues,
    nondet i = ITEMS.oneOf()
    popupToggle(i),
  }

  action step = any { env, background, user }

  // ---- 成り立つはずの性質 ----

  /// ST-I03 と ST-I05。
  val kindsWellFormed = local.notifs.keys().forall(i => {
    val kinds = local.notifs.get(i).kinds
    kinds != Set() and not(Set("new", "updated").subseteq(kinds))
  })

  /// WC-I03。
  val baselineMonotonic = cycle.stage == "commit" implies cycle.detectedAt >= local.lastChecked

  /// WC-I05 のうち成り立つ部分。基準時刻が追い越した更新は、通知に残っているか、理由が分かっている。
  /// 理由は、既読、期限切れ、既知の問題のどれかである。
  val noUnexplainedLoss = ITEMS.forall(i => {
    val node = gh.get(i)
    (node.state == "open" and node.updated <= local.lastChecked) implies
      (local.notifs.keys().contains(i) or loss.get(i) != "")
  })

  /// ST-I07 のうち成り立つ部分。バッジ数がずれる最初の遷移は、既知のものだけである。
  val KNOWN_DRIFT = Set("", "popupCleanup", "toggleNotifyIssues", "popupToggle", "restoreWrite", "popupApply")
  val noUnexplainedDrift = KNOWN_DRIFT.contains(drift)

  val safety = and { kindsWellFormed, baselineMonotonic, noUnexplainedLoss, noUnexplainedDrift }
}
