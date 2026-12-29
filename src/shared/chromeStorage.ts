type StorageAreaName = 'local' | 'sync';

/** 直前の Chrome API 呼び出しが失敗していれば Error を返す。 */
function takeLastError(): Error | null {
  const lastError = chrome.runtime?.lastError;
  return lastError ? new Error(lastError.message ?? 'chrome.storage error') : null;
}

/**
 * storage から値を読み込む。
 * @param area 対象の保存領域
 * @param defaults 読み込むキーと既定値
 * @returns 読み込んだ値。失敗した場合は reject する
 */
export function getStorage(area: StorageAreaName, defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    chrome.storage[area].get(defaults, (items: Record<string, unknown>) => {
      const error = takeLastError();
      if (error) {
        reject(error);
        return;
      }
      resolve(items);
    });
  });
}

/**
 * storage に値を書き込む。
 *
 * 容量超過などの失敗を成功と取り違えないよう、`chrome.runtime.lastError` を必ず確認する。
 * @param area 対象の保存領域
 * @param items 書き込む値
 * @returns 書き込みの完了。失敗した場合は reject する
 */
export function setStorage(area: StorageAreaName, items: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage[area].set(items, () => {
      const error = takeLastError();
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
