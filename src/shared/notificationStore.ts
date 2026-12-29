/**
 * 通知の保存状態 (通知、既読 ID、実行結果、バッジ数) を変更する唯一の入口。
 *
 * background と popup は別々のページで動き、どちらも同じ local storage を書き換える。
 * 古い写しで上書きしないよう、読み取りから書き込みまでを拡張全体で共有するロックの中で行う。
 */
import {
  calculateUnreadCount,
  filterNotificationsBySettings,
  formatBadgeText,
  pruneReadNotifications,
} from './notifications';
import { loadLocalRuntimeStorage, saveLocalRuntimeStorage, type LocalRuntimeStorage } from './runtimeStorage';
import { loadSyncSettings, type SyncSettings } from './syncSettings';
import { isWorkflowFailure } from './workflows';

const STORE_LOCK_NAME = 'repo-watcher-store';

/** 未読件数バッジの背景色。 */
const BADGE_BACKGROUND_COLOR = '#d93025';

/**
 * 保存状態のロックを取って処理を行う。
 *
 * ロックは再入できないため、`run` の中で {@link withStoreLock} や {@link updateNotificationStore} を呼ばない。
 * また、ほかの画面の操作を待たせるため、`run` の中で通信しない。
 * @param run ロックの中で行う処理
 * @returns `run` の結果
 */
export async function withStoreLock<T>(run: () => Promise<T>): Promise<T> {
  return (await navigator.locks.request(STORE_LOCK_NAME, run)) as T;
}

/**
 * 保存状態からバッジ数を計算する。
 * @param state 保存状態
 * @param settings 絞り込みに使う設定
 * @returns 表示対象の未読通知と失敗ワークフローの合計
 */
export function calculateBadgeCount(
  state: Pick<LocalRuntimeStorage, 'notifications' | 'readNotificationIds' | 'workflowRuns'>,
  settings: SyncSettings,
): number {
  return (
    calculateUnreadCount(filterNotificationsBySettings(state.notifications, settings), state.readNotificationIds) +
    state.workflowRuns.filter((run) => isWorkflowFailure(run.conclusion)).length
  );
}

/**
 * アイコンのバッジ表示を更新する。
 * @param count バッジ数
 */
function setBadge(count: number) {
  chrome.action.setBadgeText({ text: formatBadgeText(count) });
  if (count > 0) {
    chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND_COLOR });
  }
}

/**
 * 保存状態を読み、変更を加えて書き戻す。
 *
 * 通知のない既読 ID は取り除き、バッジ数は変更後の状態と現在の設定から計算し直す。
 * 変わった項目だけを 1 回の書き込みで保存するので、一部だけが保存されることはない。
 * @param update 現在の状態から、変更する項目を返す関数
 * @returns 変更後の状態と、計算に使った設定。保存に失敗した場合は reject する
 */
export function updateNotificationStore(
  update: (state: LocalRuntimeStorage, settings: SyncSettings) => Partial<LocalRuntimeStorage>,
): Promise<{ state: LocalRuntimeStorage; settings: SyncSettings }> {
  return withStoreLock(async () => {
    const settings = await loadSyncSettings();
    const current = await loadLocalRuntimeStorage();
    const next = { ...current, ...update(current, settings) };
    const notificationIds = new Set(next.notifications.map((notification) => notification.id));
    next.readNotificationIds = next.readNotificationIds.filter((id) => notificationIds.has(id));
    next.badgeCount = calculateBadgeCount(next, settings);

    const changedEntries = Object.entries(next).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(current[key as keyof LocalRuntimeStorage]),
    );
    if (changedEntries.length > 0) {
      await saveLocalRuntimeStorage(Object.fromEntries(changedEntries));
    }
    setBadge(next.badgeCount);

    return { state: next, settings };
  });
}

/**
 * 既読の通知を取り除く変更。{@link updateNotificationStore} に渡して使う。
 * @param state 現在の保存状態
 * @returns 既読の通知を除いた通知一覧
 */
export function pruneRead(state: LocalRuntimeStorage): Partial<LocalRuntimeStorage> {
  return { notifications: pruneReadNotifications(state.notifications, state.readNotificationIds) };
}
