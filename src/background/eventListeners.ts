import { pruneRead, updateNotificationStore } from '../shared/notificationStore';
import { rotateEncryptedPatForStartup } from '../shared/patStorage';
import type { WatchTargetRepo } from '../shared/repositories';
import { isRefreshWatchCycleRequest, POPUP_PORT_NAME, type RefreshWatchCycleResponse } from '../shared/runtimeMessages';
import type { WatchTargetWorkflow } from '../shared/workflows';
import { debugLog } from './logging';
import { sanitizeError } from './security';
import {
  applySettingsChange,
  isScheduledWatchPaused,
  runWatchCycleOnce,
  setupAlarms,
  toErrorMessage,
  WATCH_ALARM_NAME,
} from './watchCycle';

/**
 * storage の変更通知に含まれる値を配列として返す。
 * @param value 変更前または変更後の値
 * @returns 配列でなければ空の配列
 */
function toArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * background service worker が購読する Chrome イベントをまとめて登録する。
 *
 * 検知ロジック本体 (`watchCycle`) と Chrome API の副作用をこのモジュールへ分離している。
 */
export function registerEventListeners() {
  // 拡張機能インストール時にアラームを初期化
  chrome.runtime.onInstalled.addListener(() => {
    setupAlarms();
  });

  // ブラウザ起動時に PAT を前回起動時刻で複号し、今回起動時刻で再暗号化する
  chrome.runtime.onStartup.addListener(() => {
    void rotateEncryptedPatForStartup().catch((err) => {
      console.error('pat rotation failed', sanitizeError(err));
    });
  });

  // 設定変更時にアラームや viewer キャッシュを再評価する
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') {
      return;
    }

    if (changes.intervalMinutes || changes.repos || changes.isWatchPaused) {
      setupAlarms();
    }
    if (
      changes.notifyDraftPr ||
      changes.notifyIssues ||
      changes.notifyAssignedIssuesOnly ||
      changes.repos ||
      changes.workflows
    ) {
      void applySettingsChange(
        { repos: toArray<WatchTargetRepo>(changes.repos?.oldValue), workflows: toArray(changes.workflows?.oldValue) },
        {
          repos: toArray<WatchTargetRepo>(changes.repos?.newValue),
          workflows: toArray<WatchTargetWorkflow>(changes.workflows?.newValue),
        },
      ).catch((err) => {
        console.error('applying settings change failed', sanitizeError(err));
      });
    }
  });

  // popup が閉じたら、既読の通知を取り除く
  const popupPorts = new Set<chrome.runtime.Port>();
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== POPUP_PORT_NAME) {
      return;
    }

    popupPorts.add(port);
    port.onDisconnect.addListener(() => {
      popupPorts.delete(port);
      void updateNotificationStore((state) => (popupPorts.size === 0 ? pruneRead(state) : {})).catch((err) => {
        console.error('pruning read notifications failed', sanitizeError(err));
      });
    });
  });

  // アラーム発火時に監視サイクルを実行する
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== WATCH_ALARM_NAME) {
      return;
    }

    void isScheduledWatchPaused()
      .then((paused) => {
        if (paused) {
          debugLog('watch cycle skipped: scheduled watch is paused');
          return;
        }

        return runWatchCycleOnce();
      })
      .catch((err) => {
        console.error('watch cycle failed', JSON.stringify(sanitizeError(err), null, 2));
      });
  });

  // popup からの手動更新要求で監視サイクルを実行する
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isRefreshWatchCycleRequest(message)) {
      return;
    }

    debugLog('manual watch cycle requested');
    void runWatchCycleOnce()
      .then((result) => {
        const response: RefreshWatchCycleResponse =
          result.status === 'completed' || result.status === 'paused'
            ? { ok: true }
            : {
                ok: false,
                errorMessage: result.errorMessage,
              };
        sendResponse(response);
      })
      .catch((err) => {
        console.error('manual watch cycle failed', sanitizeError(err));
        const response: RefreshWatchCycleResponse = {
          ok: false,
          errorMessage: toErrorMessage(err),
        };
        sendResponse(response);
      });

    return true;
  });
}
