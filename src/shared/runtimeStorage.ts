import { getStorage, setStorage } from './chromeStorage';
import type { StoredNotification } from './notifications';
import type { WorkflowRunResult } from './workflows';

/**
 * chrome.storage.local に保持するランタイム状態のスキーマ。
 */
export type LocalRuntimeStorage = {
  /** 次の検索の基準時刻。これより後の更新を次の監視サイクルで調べる。 */
  lastCheckedAt: string | null;
  viewerLogin: string | null;
  viewerLoginPatKey: string | null;
  notifications: StoredNotification[];
  readNotificationIds: string[];
  badgeCount: number;
  workflowRuns: WorkflowRunResult[];
  /**
   * `lastCheckedAt` より後の更新のうち、通知へ反映済みのもの (node ID -> updatedAt)。
   *
   * 続けて行う検索の範囲は重なるため、同じ更新を 2 回通知しないために使う。
   */
  processedUpdates: Record<string, string>;
};

/** local storage 読み込み時に使用する既定値。 */
export const LOCAL_RUNTIME_DEFAULTS: LocalRuntimeStorage = {
  lastCheckedAt: null,
  viewerLogin: null,
  viewerLoginPatKey: null,
  notifications: [],
  readNotificationIds: [],
  badgeCount: 0,
  workflowRuns: [],
  processedUpdates: {},
};

/**
 * local storage からランタイム用の永続データを読み込む。
 * @returns ローカルストレージ上のランタイムデータ
 */
export async function loadLocalRuntimeStorage(): Promise<LocalRuntimeStorage> {
  const items = await getStorage('local', LOCAL_RUNTIME_DEFAULTS);
  return {
    lastCheckedAt: typeof items.lastCheckedAt === 'string' ? items.lastCheckedAt : null,
    viewerLogin: typeof items.viewerLogin === 'string' ? items.viewerLogin : null,
    viewerLoginPatKey: typeof items.viewerLoginPatKey === 'string' ? items.viewerLoginPatKey : null,
    notifications: Array.isArray(items.notifications) ? (items.notifications as StoredNotification[]) : [],
    readNotificationIds: Array.isArray(items.readNotificationIds) ? (items.readNotificationIds as string[]) : [],
    badgeCount: Number(items.badgeCount ?? 0),
    workflowRuns: Array.isArray(items.workflowRuns) ? (items.workflowRuns as WorkflowRunResult[]) : [],
    processedUpdates:
      items.processedUpdates && typeof items.processedUpdates === 'object'
        ? (items.processedUpdates as Record<string, string>)
        : {},
  };
}

/**
 * local storage にランタイム用のデータを書き込む。
 * @param items 保存する項目
 */
export function saveLocalRuntimeStorage(items: Partial<LocalRuntimeStorage>): Promise<void> {
  return setStorage('local', items);
}
