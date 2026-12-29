import { getStorage } from './chromeStorage';
import type { WatchTargetRepo } from './repositories';
import { DEFAULT_EXPIRED_RETENTION_DAYS, DEFAULT_INTERVAL_MINUTES } from './settings';
import type { WatchTargetWorkflow } from './workflows';

/** chrome.storage.sync に保持する設定のスキーマ。 */
export type SyncSettings = {
  repos: WatchTargetRepo[];
  workflows: WatchTargetWorkflow[];
  intervalMinutes: number;
  isWatchPaused: boolean;
  notifyDraftPr: boolean;
  autoRemoveClosed: boolean;
  notifyIssues: boolean;
  notifyAssignedIssuesOnly: boolean;
  autoRemoveExpired: boolean;
  expiredRetentionDays: number;
};

/** sync storage 読み込み時に使用する既定値。 */
export const SYNC_SETTINGS_DEFAULTS: SyncSettings = {
  repos: [],
  workflows: [],
  intervalMinutes: DEFAULT_INTERVAL_MINUTES,
  isWatchPaused: false,
  notifyDraftPr: true,
  autoRemoveClosed: true,
  notifyIssues: true,
  notifyAssignedIssuesOnly: false,
  autoRemoveExpired: true,
  expiredRetentionDays: DEFAULT_EXPIRED_RETENTION_DAYS,
};

/**
 * sync storage から監視対象と監視設定を読み込む。
 * @returns 型を整えた設定
 */
export async function loadSyncSettings(): Promise<SyncSettings> {
  const items = await getStorage('sync', SYNC_SETTINGS_DEFAULTS);
  const flag = (key: keyof SyncSettings) => Boolean(items[key] ?? SYNC_SETTINGS_DEFAULTS[key]);

  return {
    repos: Array.isArray(items.repos) ? (items.repos as WatchTargetRepo[]) : [],
    workflows: Array.isArray(items.workflows) ? (items.workflows as WatchTargetWorkflow[]) : [],
    intervalMinutes: Number(items.intervalMinutes) || DEFAULT_INTERVAL_MINUTES,
    isWatchPaused: flag('isWatchPaused'),
    notifyDraftPr: flag('notifyDraftPr'),
    autoRemoveClosed: flag('autoRemoveClosed'),
    notifyIssues: flag('notifyIssues'),
    notifyAssignedIssuesOnly: flag('notifyAssignedIssuesOnly'),
    autoRemoveExpired: flag('autoRemoveExpired'),
    expiredRetentionDays: Number(items.expiredRetentionDays) || DEFAULT_EXPIRED_RETENTION_DAYS,
  };
}
