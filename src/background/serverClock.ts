/**
 * 端末の時計で測った時刻を、GitHub の時計の時刻へ換算する。
 *
 * 検索の基準時刻は GitHub の更新時刻と比べるため、端末の時計がずれていると更新が漏れる。
 * 応答の `Date` ヘッダーは秒未満が切り捨てられ、応答が届くまでの時間も含まないので、
 * 換算した時刻は実際の GitHub の時刻より遅くならない。
 */
export type ServerClock = {
  /**
   * 応答の `Date` ヘッダーからずれを測る。
   * @param dateHeader `Date` ヘッダーの値
   * @param receivedAt 応答を受け取った端末の時刻 (ミリ秒)
   */
  observe: (dateHeader: string | null, receivedAt: number) => void;
  /**
   * 端末の時刻を GitHub の時刻へ換算する。ずれを測れていなければそのまま返す。
   * @param localTime 端末の時刻 (ミリ秒)
   * @returns GitHub の時刻 (ミリ秒)
   */
  toServerTime: (localTime: number) => number;
};

/**
 * {@link ServerClock} を作る。
 * @returns ずれを測る前の時計
 */
export function createServerClock(): ServerClock {
  let offset: number | null = null;

  return {
    observe: (dateHeader, receivedAt) => {
      const serverTime = dateHeader ? Date.parse(dateHeader) : Number.NaN;
      if (Number.isNaN(serverTime)) {
        return;
      }
      // どの測定も実際のずれ以下になるため、最も大きいものが最も正確である
      offset = Math.max(offset ?? Number.NEGATIVE_INFINITY, serverTime - receivedAt);
    },
    toServerTime: (localTime) => localTime + (offset ?? 0),
  };
}
