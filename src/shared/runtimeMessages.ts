export const REFRESH_WATCH_CYCLE_MESSAGE = 'refresh-watch-cycle';

/**
 * popup が開いている間、background へつないでおく接続の名前。
 *
 * popup は閉じるとページごと破棄され、自分では後始末ができない。接続が切れたことで background が検知する。
 */
export const POPUP_PORT_NAME = 'popup';

export type RefreshWatchCycleRequest = {
  type: typeof REFRESH_WATCH_CYCLE_MESSAGE;
};

export type RefreshWatchCycleResponse =
  | {
      ok: true;
    }
  | {
      ok: false;
      errorMessage: string;
    };

/**
 * runtime message が手動更新要求かどうかを判定する。
 * @param value 判定対象の message
 * @returns 手動更新要求の形なら true
 */
export function isRefreshWatchCycleRequest(value: unknown): value is RefreshWatchCycleRequest {
  if (!value || typeof value !== 'object') {
    return false;
  }

  return 'type' in value && (value as RefreshWatchCycleRequest).type === REFRESH_WATCH_CYCLE_MESSAGE;
}
