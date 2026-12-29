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
   *
   * 応答を受け取る前の時刻だけを渡す。最初の応答の時刻より後にはならない。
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
  let earliestServerTime = Number.POSITIVE_INFINITY;

  return {
    observe: (dateHeader, receivedAt) => {
      const serverTime = dateHeader ? Date.parse(dateHeader) : Number.NaN;
      if (Number.isNaN(serverTime)) {
        return;
      }
      // どの測定も実際のずれ以下になるため、最も大きいものが最も正確である
      offset = Math.max(offset ?? Number.NEGATIVE_INFINITY, serverTime - receivedAt);
      earliestServerTime = Math.min(earliestServerTime, serverTime);
    },
    // 応答を待つ間に端末の時計が戻されると、ずれを大きく測ってしまう。応答の時刻を上限にする
    toServerTime: (localTime) => Math.min(localTime + (offset ?? 0), earliestServerTime),
  };
}
