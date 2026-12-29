import { describe, expect, it } from 'vitest';

import {
  applyThreadNotificationKinds,
  collectNotifications,
  type IssueOrPullRequestNode,
} from '../../src/background/watchLogic';

/**
 * 検知の判定(spec/02-detection.md)を、小さな入力の全組み合わせで調べる。
 *
 * 状態を持たない純関数なので、Quint のモデルにはせず、仕様の定義を下に書き写して実装と比べる。
 */

type Comment = { body: string; createdAt: number; updatedAt: number | null };
type Thread = { isResolved: boolean; items: Comment[] };

const VIEWER = 'me';
const SINCE = 2;
const TIMES = [1, 2, 3];
const BODIES = ['', 'hi @me', '@ME!', '@me2', 'a@me', '@me2 @me'];

const iso = (time: number) => `2026-01-0${time}T00:00:00Z`;

/** DT-D04。 */
const after = (time: number) => time > SINCE;
/** DT-D05。前後にログイン名の文字が続くものは、別の名前とみなす(KG-08)。 */
const mentions = (text: string) => {
  const target = `@${VIEWER}`;
  const isLoginChar = (char: string | undefined) => char !== undefined && /[a-z0-9_-]/.test(char);
  const lower = text.toLowerCase();
  return [...lower].some(
    (_, index) =>
      lower.startsWith(target, index) && !isLoginChar(lower[index - 1]) && !isLoginChar(lower[index + target.length]),
  );
};

/** DT-D12。 */
function expectedKinds(
  createdAt: number,
  updatedAt: number,
  body: string,
  assignee: string | null,
  comments: Comment[],
) {
  const touched = (comment: Comment) => after(comment.updatedAt ?? comment.createdAt);
  return [
    after(createdAt) && 'new',
    !after(createdAt) && after(updatedAt) && 'updated',
    // DT-D07
    ((mentions(body) && after(createdAt)) || comments.some((item) => mentions(item.body) && touched(item))) &&
      'mention',
    // DT-D08。ログイン名の大文字と小文字を区別する
    assignee === VIEWER && comments.some(touched) && 'assignee',
  ].filter(Boolean);
}

/** DT-D09。 */
const isThread = ({ isResolved, items }: Thread) =>
  !isResolved &&
  items.some((item) => !after(item.createdAt) && mentions(item.body)) &&
  items.some((item) => after(item.createdAt));

const toComment = ({ body, createdAt, updatedAt }: Comment) => ({
  body,
  url: '',
  createdAt: iso(createdAt),
  updatedAt: updatedAt === null ? null : iso(updatedAt),
});

function toNode(
  id: string,
  createdAt: number,
  updatedAt: number,
  body: string,
  assignee: string | null,
  comments: Comment[],
): IssueOrPullRequestNode {
  return {
    __typename: 'PullRequest',
    id,
    number: 1,
    title: '',
    url: '',
    createdAt: iso(createdAt),
    updatedAt: iso(updatedAt),
    repository: { name: 'repo', owner: { login: 'octo' } },
    assignees: { nodes: assignee === null ? [] : [{ login: assignee }] },
    body,
    comments: { totalCount: comments.length, nodes: comments.map(toComment) },
  };
}

describe('検知の判定が仕様の定義と一致する', () => {
  it('DT-D06〜D08、DT-D12: 項目の種別', () => {
    const commentCases: Comment[][] = [
      [],
      ...BODIES.flatMap((body) =>
        TIMES.flatMap((createdAt) => [null, ...TIMES].map((updatedAt) => [{ body, createdAt, updatedAt }])),
      ),
    ];
    const nodes: IssueOrPullRequestNode[] = [];
    const expected: unknown[] = [];

    for (const createdAt of TIMES) {
      for (const updatedAt of TIMES) {
        for (const body of BODIES) {
          for (const assignee of [null, 'me', 'ME']) {
            for (const comments of commentCases) {
              nodes.push(toNode(`N${nodes.length}`, createdAt, updatedAt, body, assignee, comments));
              expected.push(expectedKinds(createdAt, updatedAt, body, assignee, comments));
            }
          }
        }
      }
    }

    const actual = collectNotifications(nodes, iso(SINCE), VIEWER, iso(4));
    expect(actual.map((item) => item.kinds)).toEqual(expected);
    // DT-I01 と DT-I02
    expect(actual.every((item) => !(item.kinds?.includes('new') && item.kinds.includes('updated')))).toBe(true);
    expect(actual.every((item, index) => nodes[index].updatedAt <= iso(SINCE) || (item.kinds ?? []).length > 0)).toBe(
      true,
    );
  });

  it('DT-D09、DT-D13: レビュースレッド', () => {
    const comments: Comment[] = TIMES.flatMap((createdAt) =>
      BODIES.map((body) => ({ body, createdAt, updatedAt: null })),
    );
    const threads: Thread[] = [true, false].flatMap((isResolved) =>
      comments.flatMap((first) => comments.map((second) => ({ isResolved, items: [first, second] }))),
    );
    const nodes = threads.map((_, index) => toNode(`N${index}`, 1, 3, '', null, []));
    const detected = collectNotifications(nodes, iso(SINCE), VIEWER, iso(4));
    const reviewThreads = threads.map((thread, index) => ({
      id: `N${index}`,
      number: 1,
      title: '',
      url: '',
      repository: { name: 'repo' },
      reviewThreads: {
        nodes: [{ id: 'T', isResolved: thread.isResolved, comments: { nodes: thread.items.map(toComment) } }],
      },
    }));

    const actual = applyThreadNotificationKinds(detected, reviewThreads, iso(SINCE), VIEWER);
    expect(actual.map((item) => item.kinds?.includes('thread'))).toEqual(threads.map(isThread));
  });
});
