// 監視サイクル、通知の保存、popup の並行動作のモデル。
//
// 仕様書 spec/01-state.md、02-detection.md、03-notification-store.md、04-watch-cycle.md を写したもの。
//
// 通知の保存状態を変える処理は、読み取りから書き込みまでを拡張全体のロックの中で行う(ST-D08)。
// そのため、モデルでは 1 つの遷移で表す。ロックを取っていることは、突き合わせの側で確かめる。
// 省いたことは formal/README.md にまとめた。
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
  /// version は検査のための記録で、通知のもとになった項目の更新時刻を表す。
  type Notif = { kinds: Set[str], detectedAt: int, version: int }
  /// ST-V11〜ST-V15、ST-V31。通知は ID をキーとする対応表で表す(ST-I01)。
  /// runs は監視中の 1 ワークフローの結果。"none" は結果なし。
  type Local = {
    notifs: str -> Notif, readIds: Set[str], badge: int, runs: str, lastChecked: int, processed: str -> int,
  }
  /// ST-V23 と WC-D02。stage は "idle" "settings" "baseline" "search" "runs" "list" "status" "save"。
  type Cycle = {
    stage: str,
    since: int,
    processed: str -> int,
    searchedAt: int,
    detectedAt: int,
    hits: str -> GhItem,
    runsOk: bool,
    runs: str,
    ids: Set[str],
    closed: Set[str],
  }
  /// ST-V25〜ST-V28。phase は "closed" "reading" "loaded"。
  type Popup = { phase: str, notifs: str -> Notif, readIds: Set[str], notifyIssues: bool, waiting: bool }

  // ---- 状態 ----

  var now: int
  var gh: str -> GhItem
  var ghRun: str
  var notifyIssues: bool
  var local: Local
  var badgeText: int
  var cycle: Cycle
  var popup: Popup
  /// 残っている再計算。"none" "settings"(設定の変更。WC-T18) "start"(SW の起動処理。WC-T02)。
  var restoring: str
  /// popup が閉じた後の後始末(NS-T02)が残っている。
  var pruning: bool

  /// 検査のためだけの記録。既読か期限切れで取り除いた通知の version。0 はなし。
  var dismissed: str -> int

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
      version: inc.version,
    }
  }

  /// DT-D13 と DT-D14。反映済みの更新は除く。
  pure def detect(c: Cycle): str -> Notif =
    c.hits.keys()
      .filter(i => not(c.processed.keys().contains(i)) or c.processed.get(i) != c.hits.get(i).updated)
      .filter(i => kindsOf(c.hits.get(i), c.since) != Set())
      .mapBy(i => {
        kinds: kindsOf(c.hits.get(i), c.since), detectedAt: c.detectedAt, version: c.hits.get(i).updated,
      })

  /// NS-D09。既読の通知が再び検知されたら、新しい通知に置き換える。
  pure def reconcile(notifs: str -> Notif, readIds: Set[str], inc: str -> Notif): str -> Notif =
    notifs.keys().union(inc.keys()).mapBy(i =>
      if (not(inc.keys().contains(i))) notifs.get(i)
      else if (not(notifs.keys().contains(i)) or readIds.contains(i)) inc.get(i)
      else merge(notifs.get(i), inc.get(i))
    )

  /// NS-D12 の対象になる通知。
  pure def expired(notifs: str -> Notif, t: int): Set[str] =
    notifs.keys().filter(i => t - notifs.get(i).detectedAt > RETENTION)

  pure def max(a: int, b: int): int = if (a >= b) a else b

  pure val IDLE: Cycle = {
    stage: "idle", since: 0, processed: Map(), searchedAt: 0, detectedAt: 0, hits: Map(),
    runsOk: true, runs: "none", ids: Set(), closed: Set(),
  }
  pure val CLOSED: Popup =
    { phase: "closed", notifs: Map(), readIds: Set(), notifyIssues: true, waiting: false }

  // ---- 遷移の部品 ----

  action keepEnv = all { now' = now, gh' = gh, ghRun' = ghRun }
  action keepStore = all {
    notifyIssues' = notifyIssues, local' = local, badgeText' = badgeText, dismissed' = dismissed,
  }
  action keepPending = all { restoring' = restoring, pruning' = pruning }

  /// NS-D13。通知のない既読 ID を除き、現在の設定でバッジ数を計算し直して、まとめて書く。
  /// gone は、既読か期限切れで取り除く通知。
  action updateStore(l: Local, gone: Set[str]): bool = {
    val readIds = l.readIds.intersect(l.notifs.keys())
    val count = badgeOf(l.notifs, readIds, l.runs, notifyIssues)
    all {
      local' = { ...l, readIds: readIds, badge: count },
      badgeText' = count,
      dismissed' = ITEMS.mapBy(i =>
        if (gone.contains(i) and local.notifs.keys().contains(i)) local.notifs.get(i).version
        else dismissed.get(i)),
      notifyIssues' = notifyIssues,
    }
  }

  /// NS-D07。
  action pruneRead = updateStore({ ...local, notifs: local.notifs.without(local.readIds) }, local.readIds)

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
    local' = { notifs: Map(), readIds: Set(), badge: 0, runs: "none", lastChecked: 0, processed: Map() },
    badgeText' = 0,
    cycle' = IDLE,
    popup' = CLOSED,
    restoring' = "none",
    pruning' = false,
    dismissed' = ITEMS.mapBy(_ => 0),
  }

  // ---- 環境: 時計と GitHub ----

  action keepExtension = all { cycle' = cycle, popup' = popup, keepPending }

  action tick = all {
    now < MAX_TIME,
    now' = now + 1,
    gh' = gh, ghRun' = ghRun,
    keepStore, keepExtension,
  }

  action ghItem(i: str, node: GhItem): bool = all {
    gh' = gh.set(i, node),
    now' = now, ghRun' = ghRun,
    keepStore, keepExtension,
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

  /// サイクルだけを進める。保存状態も popup も変えない。
  action advance(c: Cycle): bool = all {
    cycle' = c,
    popup' = popup,
    keepPending, keepEnv, keepStore,
  }

  /// WC-T03。一時停止は扱わない。
  action alarm = all { cycle.stage == "idle", advance({ ...IDLE, stage: "settings" }) }

  /// WC-T05。設定が足りない場合は扱わない。
  action cycleSettings = all { cycle.stage == "settings", advance({ ...cycle, stage: "baseline" }) }

  /// WC-T07 と WC-T08。閲覧者はキャッシュにあるものとする。検索を送る時刻がここで決まる。
  action cycleBaseline = all {
    cycle.stage == "baseline",
    advance({
      ...cycle, stage: "search", since: local.lastChecked, processed: local.processed, searchedAt: now,
    }),
  }

  /// WC-T09 の前半。GitHub が検索を処理する。
  action cycleSearch = all {
    cycle.stage == "search",
    advance({
      ...cycle,
      stage: "runs",
      hits: gh.keys().filter(i => gh.get(i).state == "open" and gh.get(i).updated > cycle.since)
        .mapBy(i => gh.get(i)),
    }),
  }

  /// WC-T09 の後半と WC-T10。ワークフローの取得が終わり、検知時刻 D が決まる。
  action cycleRuns(ok: bool): bool = all {
    cycle.stage == "runs",
    advance({ ...cycle, stage: "list", detectedAt: now, runsOk: ok, runs: if (ok) ghRun else "none" }),
  }

  /// WC-T11。状態を問い合わせる項目を決める。
  action cycleList = all {
    cycle.stage == "list",
    advance({ ...cycle, stage: "status", ids: local.notifs.keys().union(detect(cycle).keys()) }),
  }

  /// WC-T12。取得できない項目は、close した項目と同じように扱う。
  action cycleStatus = all {
    cycle.stage == "status",
    advance({ ...cycle, stage: "save", closed: cycle.ids.filter(i => gh.get(i).state != "open") }),
  }

  /// WC-T16。通信の失敗。
  action cycleFail = all {
    or { cycle.stage == "search", and { cycle.stage == "status", cycle.ids != Set() } },
    abortCycle, keepPending,
    keepEnv, keepStore,
  }

  /// WC-T13。通知と基準時刻を 1 回で書く。次の基準時刻は、検索を送った時刻より前にする。
  action cycleSave = {
    val detected = detect(cycle)
    val baseline = max(cycle.since, cycle.searchedAt - 1)
    all {
      cycle.stage == "save",
      updateStore({
        notifs: reconcile(local.notifs, local.readIds, detected).without(cycle.closed),
        readIds: local.readIds.exclude(detected.keys()),
        badge: 0,
        runs: if (cycle.runsOk) cycle.runs else local.runs,
        lastChecked: baseline,
        // 検索を送った後の更新は、同じ秒の更新と区別できないので記録しない(DT-D14)。
        processed: cycle.hits.keys()
          .filter(i => cycle.hits.get(i).updated > baseline and cycle.hits.get(i).updated <= cycle.searchedAt)
          .mapBy(i => cycle.hits.get(i).updated),
      }, Set()),
      cycle' = IDLE,
      // 手動更新が成功すると、popup は読み直す(NS-T01)。
      popup' = if (popup.waiting) { ...popup, phase: "reading", waiting: false } else popup,
      keepPending, keepEnv,
    }
  }

  /// WC-T13 の書き込みの失敗。何も変わらず、サイクルは失敗する。
  action cycleSaveFail = all {
    cycle.stage == "save",
    abortCycle, keepPending,
    keepEnv, keepStore,
  }

  /// WC-T17 と、その後の起動。起動すると WC-T02 が始まる。
  action swRestart = all {
    abortCycle,
    restoring' = "start", pruning' = false,
    keepEnv, keepStore,
  }

  /// WC-T02 と WC-T18。期限切れの通知は、起動処理でだけ除く。
  action restore = {
    val gone = if (restoring == "start") expired(local.notifs, now) else Set()
    all {
      restoring != "none",
      updateStore({ ...local, notifs: local.notifs.without(gone) }, gone),
      restoring' = "none", pruning' = pruning,
      cycle' = cycle, popup' = popup,
      keepEnv,
    }
  }

  // ---- popup(03-notification-store.md の 6 章) ----

  action popupOpen = all {
    popup.phase == "closed",
    popup' = { ...CLOSED, phase: "reading" },
    cycle' = cycle, keepPending,
    keepEnv, keepStore,
  }

  /// EX-A14。閉じると接続が切れ、background が後始末をする。
  action popupClose = all {
    popup.phase == "loaded",
    popup' = CLOSED,
    pruning' = true, restoring' = restoring,
    cycle' = cycle,
    keepEnv, keepStore,
  }

  /// NS-T02。後始末の前に popup が開き直されていれば、何もしない。
  action popupPrune = all {
    pruning,
    if (popup.phase == "closed") pruneRead else updateStore(local, Set()),
    pruning' = false, restoring' = restoring,
    cycle' = cycle, popup' = popup,
    keepEnv,
  }

  /// NS-T01。
  action popupLoad = all {
    popup.phase == "reading",
    pruneRead,
    popup' = {
      ...popup,
      phase: "loaded",
      notifs: local.notifs.without(local.readIds),
      readIds: Set(),
      notifyIssues: notifyIssues,
    },
    cycle' = cycle, keepPending,
    keepEnv,
  }

  /// NS-T03。保存された既読 ID のうち、切り替えた項目だけを変える。
  action popupToggle(i: str): bool = {
    val unread = popup.readIds.contains(i)
    def toggled(ids: Set[str]): Set[str] = if (unread) ids.exclude(Set(i)) else ids.union(Set(i))
    all {
      popup.phase == "loaded",
      popup.notifs.keys().contains(i),
      isPr(i) or popup.notifyIssues,
      popup' = { ...popup, readIds: toggled(popup.readIds) },
      updateStore({ ...local, readIds: toggled(local.readIds) }, Set()),
      cycle' = cycle, keepPending,
      keepEnv,
    }
  }

  /// PU-T12 と WC-T06。実行中のサイクルがあれば相乗りする。
  action popupRefresh = all {
    popup.phase == "loaded",
    not(popup.waiting),
    popup' = { ...popup, waiting: true },
    cycle' = if (cycle.stage == "idle") { ...IDLE, stage: "settings" } else cycle,
    keepPending,
    keepEnv, keepStore,
  }

  /// 設定画面での sync.notifyIssues の変更。background はバッジを計算し直し(WC-T18)、
  /// 開いている popup は設定だけを読み直す(PU-T04)。
  action toggleNotifyIssues = all {
    notifyIssues' = not(notifyIssues),
    local' = local, badgeText' = badgeText, dismissed' = dismissed,
    popup' = { ...popup, notifyIssues: if (popup.phase == "loaded") not(notifyIssues) else popup.notifyIssues },
    restoring' = if (restoring == "start") "start" else "settings", pruning' = pruning,
    cycle' = cycle,
    keepEnv,
  }

  // ---- 成り立つはずの性質 ----

  /// ST-I03 と ST-I05。
  val kindsWellFormed = local.notifs.keys().forall(i => {
    val kinds = local.notifs.get(i).kinds
    kinds != Set() and not(Set("new", "updated").subseteq(kinds))
  })

  /// WC-I03。
  val baselineMonotonic =
    cycle.stage == "save" implies max(cycle.since, cycle.searchedAt - 1) >= local.lastChecked

  /// WC-I05。基準時刻が追い越した更新は、通知に反映されているか、既読か期限切れで取り除かれている。
  val noLostUpdate = ITEMS.forall(i => {
    val node = gh.get(i)
    (node.state == "open" and node.updated <= local.lastChecked) implies or {
      local.notifs.keys().contains(i) and local.notifs.get(i).version >= node.updated,
      dismissed.get(i) >= node.updated,
    }
  })

  /// ST-I06。
  val readIdsExist = local.readIds.subseteq(local.notifs.keys())

  /// ST-I07。再計算が残っていなければ、バッジ数は保存された状態と現在の設定から計算した値に一致する。
  val badgeConsistent = restoring != "none" or and {
    local.badge == badgeOf(local.notifs, local.readIds, local.runs, notifyIssues),
    badgeText == local.badge,
  }

  val safety = and { kindsWellFormed, baselineMonotonic, noLostUpdate, readIdsExist, badgeConsistent }
}
