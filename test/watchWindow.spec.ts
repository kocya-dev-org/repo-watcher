import { describe, expect, it } from 'vitest';

import { createServerClock } from '../src/background/serverClock';
import {
  collectProcessedUpdates,
  excludeProcessedUpdates,
  resolveNextLastCheckedAt,
  type IssueOrPullRequestNode,
} from '../src/background/watchLogic';

const node = (id: string, updatedAt: string) => ({ id, updatedAt }) as IssueOrPullRequestNode;
const at = (iso: string) => Date.parse(iso);

describe('serverClock', () => {
  it('測っていなければ端末の時刻を返す', () => {
    const clock = createServerClock();
    clock.observe(null, 1_000);
    clock.observe('not a date', 1_000);
    expect(clock.toServerTime(5_000)).toBe(5_000);
  });

  it.each([-3_600_000, 0, 3_600_000])('端末が %i ミリ秒ずれていても、GitHub の時刻より遅くしない', (skew) => {
    const clock = createServerClock();
    // GitHub が 10.7 秒に応答し、端末は 0.4 秒後に受け取る
    const responded = at('2026-05-06T09:00:10.700Z');
    clock.observe('Wed, 06 May 2026 09:00:10 GMT', responded + 400 + skew);
    // 端末の時計で測った検索の時刻を換算する
    const searched = at('2026-05-06T09:00:09.500Z');
    const converted = clock.toServerTime(searched + skew);
    expect(converted).toBeLessThanOrEqual(searched);
    expect(converted).toBeGreaterThan(searched - 2_000);
  });

  it('複数の応答から、最も正確なずれを使う', () => {
    const clock = createServerClock();
    clock.observe('Wed, 06 May 2026 09:00:00 GMT', at('2026-05-06T09:00:05.000Z'));
    clock.observe('Wed, 06 May 2026 09:00:10 GMT', at('2026-05-06T09:00:10.500Z'));
    clock.observe('Wed, 06 May 2026 09:00:20 GMT', at('2026-05-06T09:00:23.000Z'));
    expect(clock.toServerTime(1_000)).toBe(500);
  });
});

describe('応答を待つ間に端末の時計が変わったとき', () => {
  const started = at('2026-05-06T09:00:10.000Z');
  const FIVE_MINUTES = 300_000;

  it.each([-FIVE_MINUTES, FIVE_MINUTES])('%i ミリ秒ずれても、応答の時刻より後にしない', (jump) => {
    const clock = createServerClock();
    clock.observe('Wed, 06 May 2026 09:00:11 GMT', started + 1_500 + jump);
    expect(clock.toServerTime(started)).toBeLessThanOrEqual(at('2026-05-06T09:00:11.000Z'));
  });
});

describe('検索の範囲(KG-03)', () => {
  const searchedAt = at('2026-05-06T09:00:30.500Z');

  it('次の基準時刻は、検索した時刻より 1 分前にする', () => {
    expect(resolveNextLastCheckedAt('2026-05-06T08:00:00Z', searchedAt)).toBe('2026-05-06T08:59:30Z');
  });

  it('続けて監視しても、基準時刻は戻らない', () => {
    expect(resolveNextLastCheckedAt('2026-05-06T08:59:45Z', searchedAt)).toBe('2026-05-06T08:59:45Z');
  });

  it('時計のずれで未来になっている基準時刻は直す', () => {
    expect(resolveNextLastCheckedAt('2026-05-06T10:00:00Z', searchedAt)).toBe('2026-05-06T08:59:30Z');
  });

  it('範囲の重なる部分にある更新だけを、反映済みとして記録する', () => {
    const nodes = [
      node('before', '2026-05-06T08:59:30Z'),
      node('overlap', '2026-05-06T08:59:31Z'),
      // 検索と同じ秒の更新は、同じ秒のうちに再び更新されても区別できない
      node('same-second', '2026-05-06T09:00:30Z'),
    ];
    expect(collectProcessedUpdates(nodes, '2026-05-06T08:59:30Z', searchedAt)).toEqual({
      overlap: '2026-05-06T08:59:31Z',
    });
  });

  it('反映済みの更新を除き、その後に更新された項目は残す', () => {
    const processed = { a: '2026-05-06T08:59:31Z', b: '2026-05-06T08:59:31Z' };
    const nodes = [
      node('a', '2026-05-06T08:59:31Z'),
      node('b', '2026-05-06T08:59:50Z'),
      node('c', '2026-05-06T08:59:31Z'),
    ];
    expect(excludeProcessedUpdates(nodes, processed).map(({ id }) => id)).toEqual(['b', 'c']);
  });
});
