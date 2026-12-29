export type NotificationKind = 'new' | 'updated' | 'mention' | 'thread' | 'assignee';

const NOTIFICATION_KIND_ORDER: NotificationKind[] = ['new', 'updated', 'mention', 'thread', 'assignee'];

export type StoredNotification = {
  id: string;
  kinds?: NotificationKind[];
  sourceNodeId: string;
  isPullRequest: boolean;
  isDraft?: boolean;
  isApproved?: boolean;
  isChangesRequested?: boolean;
  isViewerAssignee?: boolean;
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  detectedAt: string;
  commentCount?: number;
  latestCommentUrl?: string;
  isPresentInLatestResult?: boolean;
};

/**
 * 未読件数から拡張機能バッジの表示テキストを生成する。
 *
 * 0 件のときは空文字を返してバッジを非表示にする。
 * @param count 未読通知数
 * @returns バッジ表示用テキスト
 */
export function formatBadgeText(count: number): string {
  return count > 0 ? String(count) : '';
}

/**
 * 通知種別を i18n 翻訳キーへ変換する。
 * @param kind 通知種別
 * @returns i18n 翻訳キー
 */
export function formatNotificationKindLabel(kind: NotificationKind): string {
  switch (kind) {
    case 'new':
      return 'notificationKind.new';
    case 'updated':
      return 'notificationKind.updated';
    case 'mention':
      return 'notificationKind.mention';
    case 'thread':
      return 'notificationKind.thread';
    case 'assignee':
      return 'notificationKind.assignee';
    default:
      return kind;
  }
}

/**
 * 保存済み通知から kind 一覧を正規化して返す。
 * @param notification 通知データ
 * @returns 重複を除いた通知種別一覧
 */
export function getNotificationKinds(notification: StoredNotification): NotificationKind[] {
  return notification.kinds?.filter((kind): kind is NotificationKind => NOTIFICATION_KIND_ORDER.includes(kind)) ?? [];
}

/**
 * 2 つの通知データを item 単位で統合する。
 * @param current 既存の通知データ
 * @param incoming 新たに検知した通知データ
 * @returns kind を統合した通知データ
 */
export function mergeStoredNotifications(
  current: StoredNotification,
  incoming: StoredNotification,
): StoredNotification {
  const mergedKinds = NOTIFICATION_KIND_ORDER.filter((kind) =>
    [...getNotificationKinds(current), ...getNotificationKinds(incoming)].includes(kind),
  );

  const finalKinds = mergedKinds.includes('updated') ? mergedKinds.filter((kind) => kind !== 'new') : mergedKinds;

  return {
    ...current,
    ...incoming,
    id: current.id,
    sourceNodeId: current.sourceNodeId,
    kinds: finalKinds,
    detectedAt:
      new Date(incoming.detectedAt).getTime() >= new Date(current.detectedAt).getTime()
        ? incoming.detectedAt
        : current.detectedAt,
    isPresentInLatestResult: incoming.isPresentInLatestResult ?? current.isPresentInLatestResult,
    isDraft: incoming.isDraft ?? current.isDraft,
    isViewerAssignee: incoming.isViewerAssignee ?? current.isViewerAssignee,
    commentCount: incoming.commentCount ?? current.commentCount,
    latestCommentUrl: incoming.latestCommentUrl ?? current.latestCommentUrl,
  };
}

/**
 * ドラフト PR 通知の表示設定に応じて通知一覧を絞り込む。
 * @param notifications 通知一覧
 * @param notifyDraftPr ドラフト PR を通知対象にする設定
 * @returns 設定に応じた通知一覧
 */
export function filterNotificationsByDraftSetting(
  notifications: StoredNotification[],
  notifyDraftPr: boolean,
): StoredNotification[] {
  if (notifyDraftPr) {
    return notifications;
  }

  return notifications.filter((notification) => !(notification.isPullRequest && notification.isDraft));
}

/**
 * Issue 通知の表示設定に応じて通知一覧を絞り込む。
 *
 * PR は設定に関わらず常に残す。
 * @param notifications 通知一覧
 * @param notifyIssues Issue を通知対象にする設定
 * @param notifyAssignedIssuesOnly 自分が assignee の Issue だけを通知対象にする設定
 * @returns 設定に応じた通知一覧
 */
export function filterNotificationsByIssueSettings(
  notifications: StoredNotification[],
  notifyIssues: boolean,
  notifyAssignedIssuesOnly: boolean,
): StoredNotification[] {
  if (!notifyIssues) {
    return notifications.filter((notification) => notification.isPullRequest);
  }

  if (!notifyAssignedIssuesOnly) {
    return notifications;
  }

  return notifications.filter((notification) => notification.isPullRequest || notification.isViewerAssignee === true);
}

/** バッジと表示の絞り込みに使う通知設定。 */
export type NotificationFilterSettings = {
  notifyDraftPr: boolean;
  notifyIssues: boolean;
  notifyAssignedIssuesOnly: boolean;
};

/**
 * ドラフト PR 設定と Issue 設定の両方を適用して通知一覧を絞り込む。
 * @param notifications 通知一覧
 * @param settings 通知設定
 * @returns 設定に応じた通知一覧
 */
export function filterNotificationsBySettings(
  notifications: StoredNotification[],
  settings: NotificationFilterSettings,
): StoredNotification[] {
  return filterNotificationsByIssueSettings(
    filterNotificationsByDraftSetting(notifications, settings.notifyDraftPr),
    settings.notifyIssues,
    settings.notifyAssignedIssuesOnly,
  );
}

/**
 * 最終更新日から一定日数を経過した通知を一覧から取り除く。
 *
 * `detectedAt` は更新検知のたびに新しい値へ更新されるため、事実上の最終更新日として扱う。
 * `now - detectedAt` が `retentionDays` 日を超えた通知だけを削除し、ちょうど同日数の通知は残す。
 * 誤削除を避けるため、`retentionDays` が 0 以下または数値として解釈できない場合は何も削除せず、
 * `detectedAt` が日付として解釈できない通知もそのまま残す。
 * @param notifications 通知一覧
 * @param now 判定基準となる現在時刻
 * @param retentionDays 保持日数。この日数を超えて経過した通知を削除する
 * @returns 期限切れ通知を除いた通知一覧
 */
export function removeExpiredNotifications(
  notifications: StoredNotification[],
  now: Date,
  retentionDays: number,
): StoredNotification[] {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return notifications;
  }

  const retentionMillis = retentionDays * 24 * 60 * 60 * 1000;

  return notifications.filter((notification) => {
    const detectedAtMillis = new Date(notification.detectedAt).getTime();
    if (Number.isNaN(detectedAtMillis)) {
      return true;
    }

    return now.getTime() - detectedAtMillis <= retentionMillis;
  });
}

/**
 * 通知一覧と既読 ID から未読件数を数える。
 * @param notifications 通知一覧
 * @param readNotificationIds 既読通知 ID 一覧
 * @returns 未読件数
 */
export function calculateUnreadCount(notifications: StoredNotification[], readNotificationIds: string[]): number {
  const readSet = new Set(readNotificationIds);
  return notifications.filter((notification) => !readSet.has(notification.id)).length;
}

/**
 * 指定した通知 ID を既読一覧へ追加する。
 * @param readNotificationIds 既読通知 ID 一覧
 * @param notificationId 追加する通知 ID
 * @returns 更新後の既読通知 ID 一覧
 */
export function markNotificationAsRead(readNotificationIds: string[], notificationId: string): string[] {
  if (readNotificationIds.includes(notificationId)) {
    return readNotificationIds;
  }

  return [...readNotificationIds, notificationId];
}

/**
 * 既読済み通知を通知一覧から取り除く。
 * @param notifications 通知一覧
 * @param readNotificationIds 既読通知 ID 一覧
 * @returns 未読の通知一覧
 */
export function pruneReadNotifications(
  notifications: StoredNotification[],
  readNotificationIds: string[],
): StoredNotification[] {
  const readSet = new Set(readNotificationIds);
  return notifications.filter((notification) => !readSet.has(notification.id));
}

/**
 * 新規検知分を既存通知へ統合する。
 *
 * 既読の通知が再び検知された場合は、既読にした後の更新なので、新しい未読の通知に置き換える。
 * 検知されなかった既読の通知は、開いている popup の一覧に合わせて残す。
 * @param existingNotifications 既存通知一覧
 * @param readNotificationIds 既読通知 ID 一覧
 * @param detectedNotifications 今回検知した通知一覧
 * @returns 統合後の通知一覧と既読通知 ID 一覧
 */
export function reconcileNotificationState(
  existingNotifications: StoredNotification[],
  readNotificationIds: string[],
  detectedNotifications: StoredNotification[],
): {
  notifications: StoredNotification[];
  readNotificationIds: string[];
} {
  const readSet = new Set(readNotificationIds);
  const notificationsById = new Map(existingNotifications.map((notification) => [notification.id, notification]));

  for (const notification of detectedNotifications) {
    const existingNotification = readSet.has(notification.id) ? undefined : notificationsById.get(notification.id);
    notificationsById.set(
      notification.id,
      existingNotification ? mergeStoredNotifications(existingNotification, notification) : notification,
    );
    readSet.delete(notification.id);
  }

  return {
    notifications: Array.from(notificationsById.values()),
    readNotificationIds: Array.from(readSet),
  };
}
