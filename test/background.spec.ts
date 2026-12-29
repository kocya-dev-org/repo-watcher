import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { WatchTargetRepo } from '../src/background/index';
import {
  applyLatestResultStatus,
  applyThreadNotificationKinds,
  buildRepoQuery,
  collectNotifications,
  computeCommentCount,
  pickLatestCommentUrl,
  resolveNotificationKinds,
  getUpdatedPullRequestIds,
  hasAssigneeCommentNotification,
  hasMentionNotification,
  hasMentionThreadNotification,
  isNewNotificationCandidate,
  isUpdatedNotificationCandidate,
  type IssueOrPullRequestNode,
  removeClosedNotifications,
  toStoredNotification,
  type LatestNotificationStatus,
} from '../src/background/watchLogic';
import {
  buildPatCacheKey,
  decryptPat,
  encryptPat,
  redactSensitiveText,
  sanitizeError,
} from '../src/background/security';
import {
  calculateUnreadCount,
  filterNotificationsByDraftSetting,
  markNotificationAsRead,
  mergeStoredNotifications,
  reconcileNotificationState,
  type StoredNotification,
} from '../src/shared/notifications';

// jsdom 環境では chrome API が存在しないため、最低限のモックを構成する
declare const global: any;

function setupChromeMock() {
  const alarmsListeners: Array<(alarm: { name: string }) => void> = [];
  const runtimeInstalledListeners: Array<() => void> = [];
  const runtimeStartupListeners: Array<() => void> = [];
  const storageChangedListeners: Array<(changes: Record<string, unknown>, areaName: string) => void> = [];
  const runtimeMessageListeners: Array<
    (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void
  > = [];

  const chromeMock = {
    storage: {
      sync: {
        get: vi.fn((defaults: any, cb: (items: any) => void) => {
          // デフォルト値をそのまま返す
          cb(defaults);
        }),
      },
      local: {
        get: vi.fn((defaults: any, cb: (items: any) => void) => {
          cb(defaults);
        }),
        set: vi.fn((items: any, cb?: () => void) => {
          cb?.();
        }),
      },
      onChanged: {
        addListener: vi.fn((fn: (changes: Record<string, unknown>, areaName: string) => void) => {
          storageChangedListeners.push(fn);
        }),
      },
    },
    action: {
      setBadgeText: vi.fn(),
      setBadgeBackgroundColor: vi.fn(),
    },
    tabs: {
      create: vi.fn(),
    },
    alarms: {
      clear: vi.fn((name: string, cb: () => void) => cb()),
      create: vi.fn(),
      onAlarm: {
        addListener: vi.fn((fn: (alarm: { name: string }) => void) => {
          alarmsListeners.push(fn);
        }),
      },
      // テスト用にリスナー呼び出しを行うヘルパー
      __trigger(name: string) {
        for (const l of alarmsListeners) l({ name });
      },
    },
    runtime: {
      sendMessage: vi.fn((message: unknown, callback?: (response: unknown) => void) => {
        let responded = false;
        let handledAsync = false;
        const sendResponse = (response: unknown) => {
          responded = true;
          callback?.(response);
        };

        for (const listener of runtimeMessageListeners) {
          const listenerResult = listener(message, {}, sendResponse);
          if (listenerResult === true) {
            handledAsync = true;
          }
          if (responded) {
            break;
          }
        }

        if (!responded && !handledAsync) {
          callback?.(undefined);
        }
      }),
      onInstalled: {
        addListener: vi.fn((fn: () => void) => {
          runtimeInstalledListeners.push(fn);
        }),
      },
      onStartup: {
        addListener: vi.fn((fn: () => void) => {
          runtimeStartupListeners.push(fn);
        }),
      },
      onConnect: { addListener: vi.fn() },
      onMessage: {
        addListener: vi.fn(
          (fn: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) => {
            runtimeMessageListeners.push(fn);
          },
        ),
      },
    },
  } as any;

  global.chrome = chromeMock;
  return chromeMock;
}

describe('background watch logic (sanity)', () => {
  let chromeMock: any;

  beforeEach(() => {
    chromeMock = setupChromeMock();
    vi.resetModules();
    // background 読み込み時の最新リリース確認が実際の GitHub API を叩かないようスタブ化する
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
  });

  afterEach(() => {
    // 汚染を避けるため削除
    delete (global as any).chrome;
    vi.unstubAllGlobals();
  });

  it('WatchTargetRepo 型が期待通りに扱える', () => {
    const repos: WatchTargetRepo[] = [
      { owner: 'owner1', name: 'repo1', color: '#ff0000' },
      { owner: 'owner2', name: 'repo2' },
    ];
    expect(repos).toHaveLength(2);
    expect(repos[0].owner).toBe('owner1');
    expect(repos[0].color).toBe('#ff0000');
    expect(repos[1].color).toBeUndefined();
  });

  it('background スクリプトが読み込まれると onInstalled / onAlarm リスナーが登録される', async () => {
    await import('../src/background/index');

    // onInstalled リスナー登録確認
    expect(chromeMock.runtime.onInstalled.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.runtime.onStartup.addListener).toHaveBeenCalledTimes(1);
    // onAlarm リスナー登録確認
    expect(chromeMock.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);
    // storage.onChanged も購読される
    expect(chromeMock.storage.onChanged.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMock.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
  });

  it('アラーム発火時にストレージへアクセスしようとする', async () => {
    await import('../src/background/index');

    // アラームを擬似的に発火
    chromeMock.alarms.__trigger('repo-watcher-watch');

    // runWatchCycle 内で storage.sync.get が 1 回以上呼ばれていることをざっくり確認
    expect(chromeMock.storage.sync.get).toHaveBeenCalled();
  });
});

describe('background security helpers', () => {
  it('PAT キャッシュキーは同じ入力から同じ SHA-256 ハッシュを返す', async () => {
    const pat = 'github_pat_example_secret_value';

    const first = await buildPatCacheKey(pat);
    const second = await buildPatCacheKey(pat);

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toContain('secret');
  });

  it('PAT キャッシュキーは異なる入力で変わる', async () => {
    const first = await buildPatCacheKey('github_pat_first_value');
    const second = await buildPatCacheKey('github_pat_second_value');

    expect(first).not.toBe(second);
  });

  it('PAT は起動時刻ベースで暗号化して複号できる', async () => {
    const startupAt = '2026-03-21T10:00:00.000Z';
    const pat = 'github_pat_example_secret_value';

    const encrypted = await encryptPat(pat, startupAt);
    const decrypted = await decryptPat(encrypted, startupAt);

    expect(JSON.stringify(encrypted)).not.toContain(pat);
    expect(decrypted).toBe(pat);
  });

  it('異なる起動時刻では PAT を複号できない', async () => {
    const encrypted = await encryptPat('github_pat_example_secret_value', '2026-03-21T10:00:00.000Z');

    await expect(decryptPat(encrypted, '2026-03-21T11:00:00.000Z')).rejects.toThrowError();
  });

  it('認証情報を含む文字列をログ出力前に伏せる', () => {
    const text = 'authorization: token github_pat_abcdefghijklmnopqrstuvwxyz bearer ghp_exampletoken';

    const redacted = redactSensitiveText(text);

    expect(redacted).not.toContain('github_pat_abcdefghijklmnopqrstuvwxyz');
    expect(redacted).not.toContain('ghp_exampletoken');
    expect(redacted).toContain('[REDACTED]');
  });

  it('例外オブジェクトから安全な最小情報だけを返す', () => {
    const sanitized = sanitizeError({
      name: 'GraphqlResponseError',
      message: 'authorization: token github_pat_abcdefghijklmnopqrstuvwxyz failed',
      status: 401,
      errors: [
        {
          message: 'bearer ghp_exampletoken is invalid',
          type: 'FORBIDDEN',
          request: {
            headers: {
              authorization: 'token github_pat_abcdefghijklmnopqrstuvwxyz',
            },
          },
        },
      ],
    });

    expect(sanitized).toEqual({
      name: 'GraphqlResponseError',
      message: 'authorization: [REDACTED] failed',
      status: 401,
      graphQLErrors: [
        {
          message: 'bearer [REDACTED] is invalid',
          type: 'FORBIDDEN',
        },
      ],
    });
  });

  it('文字列入力は redact 済みメッセージ付きの Error として返す', () => {
    const sanitized = sanitizeError('token ghp_exampletoken failed');

    expect(sanitized).toEqual({
      name: 'Error',
      message: 'token [REDACTED] failed',
    });
  });

  it('null 入力は UnknownError を返す', () => {
    expect(sanitizeError(null)).toEqual({
      name: 'UnknownError',
      message: 'Unknown error',
    });
  });

  it('非オブジェクト入力（数値）は UnknownError を返す', () => {
    expect(sanitizeError(42)).toEqual({
      name: 'UnknownError',
      message: 'Unknown error',
    });
  });

  it('errors が配列でない場合は graphQLErrors を含めない', () => {
    const sanitized = sanitizeError({
      name: 'GraphqlResponseError',
      message: 'boom',
      errors: 'not-an-array',
    });

    expect(sanitized).toEqual({
      name: 'GraphqlResponseError',
      message: 'boom',
    });
    expect(sanitized).not.toHaveProperty('graphQLErrors');
  });

  it('name が文字列でない場合は Error にフォールバックし機密メッセージを伏せる', () => {
    const sanitized = sanitizeError({
      message: 'authorization: token github_pat_abcdefghijklmnopqrstuvwxyz denied',
    });

    expect(sanitized.name).toBe('Error');
    expect(sanitized.message).not.toContain('github_pat_abcdefghijklmnopqrstuvwxyz');
    expect(sanitized.message).toContain('[REDACTED]');
  });
});

describe('background notification logic helpers', () => {
  const lastCheckedAt = '2026-03-21T10:00:00.000Z';
  const baseNode = {
    __typename: 'Issue' as const,
    id: 'ISSUE_1',
    number: 42,
    title: '通知テスト',
    url: 'https://github.com/octo/repo/issues/42',
    createdAt: '2026-03-21T10:05:00.000Z',
    updatedAt: '2026-03-21T10:05:00.000Z',
    repository: {
      name: 'repo',
      owner: { login: 'octo' },
    },
    assignees: {
      nodes: [{ login: 'viewer' }],
    },
    body: '',
    comments: {
      nodes: [],
    },
  };

  it('buildRepoQuery は PR 向けの open 条件を含む検索クエリを構築する', () => {
    const query = buildRepoQuery(
      [
        { owner: 'octo', name: 'repo1' },
        { owner: 'hubot', name: 'repo2' },
      ],
      lastCheckedAt,
      'pull_request',
    );

    expect(query).toContain('repo:octo/repo1 repo:hubot/repo2');
    expect(query).toContain('is:pr is:open');
    expect(query).toContain(`updated:>${lastCheckedAt}`);
    expect(query).not.toContain('assignee:');
    expect(query).not.toContain(' OR ');
    expect(query).not.toContain('(');
    expect(query).not.toContain(')');
  });

  it('buildRepoQuery は Issue 向けの open 条件を含む検索クエリを構築する', () => {
    const query = buildRepoQuery([{ owner: 'octo', name: 'repo1' }], lastCheckedAt, 'issue');

    expect(query).toContain('repo:octo/repo1');
    expect(query).toContain('is:issue state:open');
    expect(query).toContain(`updated:>${lastCheckedAt}`);
    expect(query).not.toContain('is:pr');
  });

  it('新規 PR/Issue 判定は createdAt が lastCheckedAt より後かで決まる', () => {
    expect(isNewNotificationCandidate(baseNode, lastCheckedAt)).toBe(true);
    expect(isNewNotificationCandidate({ ...baseNode, createdAt: '2026-03-21T09:55:00.000Z' }, lastCheckedAt)).toBe(
      false,
    );
  });

  it('更新通知判定は既存項目が前回監視後に更新された場合のみ真になる', () => {
    expect(
      isUpdatedNotificationCandidate(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          updatedAt: '2026-03-21T10:05:00.000Z',
        },
        lastCheckedAt,
      ),
    ).toBe(true);

    expect(isUpdatedNotificationCandidate(baseNode, lastCheckedAt)).toBe(false);
    expect(
      isUpdatedNotificationCandidate(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          updatedAt: '2026-03-21T09:56:00.000Z',
        },
        lastCheckedAt,
      ),
    ).toBe(false);
  });

  it('メンション判定は新しい本文または新しいコメントだけを対象にする', () => {
    expect(hasMentionNotification({ ...baseNode, body: 'hello @viewer' }, lastCheckedAt, 'viewer')).toBe(true);

    expect(
      hasMentionNotification(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          updatedAt: '2026-03-21T10:10:00.000Z',
          body: 'hello @viewer',
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(false);

    expect(
      hasMentionNotification(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          comments: {
            nodes: [
              {
                body: 'old @viewer',
                createdAt: '2026-03-21T09:56:00.000Z',
                updatedAt: '2026-03-21T09:56:00.000Z',
              },
              {
                body: 'new @viewer',
                createdAt: '2026-03-21T10:06:00.000Z',
                updatedAt: '2026-03-21T10:06:00.000Z',
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(true);
  });

  it('assignee コメント判定は assignee かつ新しいコメント更新がある場合のみ真になる', () => {
    expect(
      hasAssigneeCommentNotification(
        {
          ...baseNode,
          comments: {
            nodes: [
              {
                body: 'new comment',
                createdAt: '2026-03-21T10:06:00.000Z',
                updatedAt: '2026-03-21T10:06:00.000Z',
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(true);

    expect(
      hasAssigneeCommentNotification(
        {
          ...baseNode,
          assignees: { nodes: [{ login: 'someone-else' }] },
          comments: {
            nodes: [
              {
                body: 'new comment',
                createdAt: '2026-03-21T10:06:00.000Z',
                updatedAt: '2026-03-21T10:06:00.000Z',
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(false);
  });

  it('未解決 thread で過去メンション + 新規コメントがある場合のみ通知対象にする', () => {
    expect(
      hasMentionThreadNotification(
        {
          __typename: 'PullRequest',
          id: 'PR_1',
          number: 5,
          title: 'PR',
          url: 'https://github.com/octo/repo/pull/5',
          repository: {
            name: 'repo',
            owner: { login: 'octo' },
          },
          reviewThreads: {
            nodes: [
              {
                id: 'THREAD_1',
                isResolved: false,
                comments: {
                  nodes: [
                    {
                      body: '@viewer ping',
                      createdAt: '2026-03-21T09:59:00.000Z',
                    },
                    {
                      body: 'follow up',
                      createdAt: '2026-03-21T10:08:00.000Z',
                    },
                  ],
                },
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(true);

    expect(
      hasMentionThreadNotification(
        {
          __typename: 'PullRequest',
          id: 'PR_1',
          number: 5,
          title: 'PR',
          url: 'https://github.com/octo/repo/pull/5',
          repository: {
            name: 'repo',
            owner: { login: 'octo' },
          },
          reviewThreads: {
            nodes: [
              {
                id: 'THREAD_1',
                isResolved: true,
                comments: {
                  nodes: [
                    {
                      body: '@viewer ping',
                      createdAt: '2026-03-21T09:59:00.000Z',
                    },
                    {
                      body: 'follow up',
                      createdAt: '2026-03-21T10:08:00.000Z',
                    },
                  ],
                },
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(false);
  });

  it('StoredNotification は item 単位の ID と kind 一覧を作る', () => {
    const stored = toStoredNotification(baseNode, ['mention'], '2026-03-21T10:06:00.000Z');

    expect(stored).toEqual({
      id: 'ISSUE_1',
      kinds: ['mention'],
      sourceNodeId: 'ISSUE_1',
      isPullRequest: false,
      isViewerAssignee: false,
      owner: 'octo',
      repo: 'repo',
      number: 42,
      title: '通知テスト',
      url: 'https://github.com/octo/repo/issues/42',
      detectedAt: '2026-03-21T10:06:00.000Z',
      commentCount: 0,
      isPresentInLatestResult: true,
    });
  });

  it('toStoredNotification は Issue の viewer assignee 状態を反映する', () => {
    const assigned = toStoredNotification(
      { ...baseNode, assignees: { nodes: [{ login: 'viewer' }] } },
      ['new'],
      '2026-03-21T10:06:00.000Z',
      'viewer',
    );
    const notAssigned = toStoredNotification(
      { ...baseNode, assignees: { nodes: [{ login: 'someone' }] } },
      ['new'],
      '2026-03-21T10:06:00.000Z',
      'viewer',
    );

    expect(assigned?.isViewerAssignee).toBe(true);
    expect(notAssigned?.isViewerAssignee).toBe(false);
  });

  it('toStoredNotification は Pull Request の isDraft を反映する', () => {
    const stored = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_1',
        isDraft: true,
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );

    expect(stored?.isDraft).toBe(true);
  });

  it('computeCommentCount は Issue のコメント数だけを返す', () => {
    expect(computeCommentCount({ ...baseNode, comments: { totalCount: 3, nodes: [] } })).toBe(3);
  });

  it('computeCommentCount は PR の Issue コメントとレビューコメントを合算する', () => {
    expect(
      computeCommentCount({
        ...baseNode,
        __typename: 'PullRequest',
        comments: { totalCount: 4, nodes: [] },
        reviewThreads: {
          nodes: [{ comments: { totalCount: 2 } }, { comments: { totalCount: 3 } }],
        },
      }),
    ).toBe(9);
  });

  it('pickLatestCommentUrl は createdAt が最大のコメントの URL を返す', () => {
    const node: IssueOrPullRequestNode = {
      ...baseNode,
      comments: {
        totalCount: 3,
        nodes: [
          {
            body: '古い',
            url: 'https://github.com/octo/repo/issues/42#issuecomment-1',
            createdAt: '2026-03-20T10:00:00.000Z',
          },
          {
            body: '最新',
            url: 'https://github.com/octo/repo/issues/42#issuecomment-3',
            createdAt: '2026-03-22T10:00:00.000Z',
          },
          {
            body: '中間',
            url: 'https://github.com/octo/repo/issues/42#issuecomment-2',
            createdAt: '2026-03-21T10:00:00.000Z',
          },
        ],
      },
    };

    expect(pickLatestCommentUrl(node)).toBe('https://github.com/octo/repo/issues/42#issuecomment-3');
  });

  it('pickLatestCommentUrl は PR のレビューコメントも対象にする', () => {
    const node: IssueOrPullRequestNode = {
      ...baseNode,
      __typename: 'PullRequest',
      id: 'PR_1',
      comments: {
        totalCount: 1,
        nodes: [
          {
            body: 'issue コメント',
            url: 'https://github.com/octo/repo/pull/1#issuecomment-1',
            createdAt: '2026-03-20T10:00:00.000Z',
          },
        ],
      },
      reviewThreads: {
        nodes: [
          {
            comments: {
              totalCount: 2,
              nodes: [
                { url: 'https://github.com/octo/repo/pull/1#discussion_r1', createdAt: '2026-03-21T10:00:00.000Z' },
                { url: 'https://github.com/octo/repo/pull/1#discussion_r2', createdAt: '2026-03-23T10:00:00.000Z' },
              ],
            },
          },
        ],
      },
    };

    expect(pickLatestCommentUrl(node)).toBe('https://github.com/octo/repo/pull/1#discussion_r2');
  });

  it('pickLatestCommentUrl は Issue コメント 0 件でもレビューコメントの URL を返す', () => {
    const node: IssueOrPullRequestNode = {
      ...baseNode,
      __typename: 'PullRequest',
      id: 'PR_1',
      comments: { totalCount: 0, nodes: [] },
      reviewThreads: {
        nodes: [
          {
            comments: {
              totalCount: 1,
              nodes: [
                { url: 'https://github.com/octo/repo/pull/1#discussion_r1', createdAt: '2026-03-21T10:00:00.000Z' },
              ],
            },
          },
        ],
      },
    };

    expect(pickLatestCommentUrl(node)).toBe('https://github.com/octo/repo/pull/1#discussion_r1');
  });

  it('pickLatestCommentUrl は Issue コメントがレビューコメントより新しい場合は Issue コメントの URL を返す', () => {
    const node: IssueOrPullRequestNode = {
      ...baseNode,
      __typename: 'PullRequest',
      id: 'PR_1',
      comments: {
        totalCount: 1,
        nodes: [{ url: 'https://github.com/octo/repo/pull/1#issuecomment-1', createdAt: '2026-03-24T10:00:00.000Z' }],
      },
      reviewThreads: {
        nodes: [
          {
            comments: {
              totalCount: 1,
              nodes: [
                { url: 'https://github.com/octo/repo/pull/1#discussion_r1', createdAt: '2026-03-21T10:00:00.000Z' },
              ],
            },
          },
        ],
      },
    };

    expect(pickLatestCommentUrl(node)).toBe('https://github.com/octo/repo/pull/1#issuecomment-1');
  });

  it('pickLatestCommentUrl はコメント 0 件や URL 無しのとき undefined を返す', () => {
    expect(pickLatestCommentUrl({ ...baseNode, comments: { totalCount: 0, nodes: [] } })).toBeUndefined();
    expect(pickLatestCommentUrl({ ...baseNode, comments: null })).toBeUndefined();
    expect(
      pickLatestCommentUrl({
        ...baseNode,
        comments: { totalCount: 1, nodes: [{ body: 'URL 無し', createdAt: '2026-03-22T10:00:00.000Z' }] },
      }),
    ).toBeUndefined();
  });

  it('toStoredNotification は最新コメントの URL を latestCommentUrl へ設定する', () => {
    const stored = toStoredNotification(
      {
        ...baseNode,
        comments: {
          totalCount: 2,
          nodes: [
            {
              body: '最新',
              url: 'https://github.com/octo/repo/issues/42#issuecomment-2',
              createdAt: '2026-03-22T10:00:00.000Z',
            },
            {
              body: '古い',
              url: 'https://github.com/octo/repo/issues/42#issuecomment-1',
              createdAt: '2026-03-20T10:00:00.000Z',
            },
          ],
        },
      },
      ['mention'],
      '2026-03-21T10:06:00.000Z',
    );

    expect(stored?.latestCommentUrl).toBe('https://github.com/octo/repo/issues/42#issuecomment-2');
    expect(toStoredNotification(baseNode, ['mention'], '2026-03-21T10:06:00.000Z')?.latestCommentUrl).toBeUndefined();
  });

  it('toStoredNotification は reviewDecision から isApproved を確定させる', () => {
    const approved = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_1',
        reviewDecision: 'APPROVED',
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );
    const reviewRequired = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_2',
        reviewDecision: 'REVIEW_REQUIRED',
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );
    const noDecision = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_3',
        reviewDecision: null,
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );
    const issue = toStoredNotification(baseNode, ['new'], '2026-03-21T10:06:00.000Z');

    expect(approved?.isApproved).toBe(true);
    expect(reviewRequired?.isApproved).toBe(false);
    expect(noDecision?.isApproved).toBe(false);
    expect(issue).not.toHaveProperty('isApproved');
  });

  it('toStoredNotification は CHANGES_REQUESTED を isChangesRequested へ反映し approved と排他にする', () => {
    const changesRequested = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_1',
        reviewDecision: 'CHANGES_REQUESTED',
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );
    const approved = toStoredNotification(
      {
        ...baseNode,
        __typename: 'PullRequest',
        id: 'PR_2',
        reviewDecision: 'APPROVED',
      },
      ['new'],
      '2026-03-21T10:06:00.000Z',
    );
    const issue = toStoredNotification(baseNode, ['new'], '2026-03-21T10:06:00.000Z');

    expect(changesRequested?.isChangesRequested).toBe(true);
    expect(changesRequested?.isApproved).toBe(false);
    expect(approved?.isChangesRequested).toBe(false);
    expect(approved?.isApproved).toBe(true);
    expect(issue).not.toHaveProperty('isChangesRequested');
  });

  it('buildRepoQuery は repos が空のとき repo: プレフィックスを含まない', () => {
    const query = buildRepoQuery([], lastCheckedAt, 'pull_request');

    expect(query).not.toContain('repo:');
    expect(query).toBe(`is:pr is:open updated:>${lastCheckedAt}`);
  });

  it('getUpdatedPullRequestIds は id を持ち更新された PullRequest だけを返す', () => {
    const nodes = [
      {
        ...baseNode,
        __typename: 'PullRequest' as const,
        id: 'PR_UPDATED',
        createdAt: '2026-03-21T09:00:00.000Z',
        updatedAt: '2026-03-21T10:05:00.000Z',
      },
      {
        ...baseNode,
        __typename: 'PullRequest' as const,
        id: 'PR_NOT_UPDATED',
        createdAt: '2026-03-21T09:00:00.000Z',
        updatedAt: '2026-03-21T09:30:00.000Z',
      },
      {
        ...baseNode,
        __typename: 'Issue' as const,
        id: 'ISSUE_UPDATED',
        createdAt: '2026-03-21T09:00:00.000Z',
        updatedAt: '2026-03-21T10:05:00.000Z',
      },
      {
        ...baseNode,
        __typename: 'PullRequest' as const,
        id: undefined,
        createdAt: '2026-03-21T09:00:00.000Z',
        updatedAt: '2026-03-21T10:05:00.000Z',
      },
    ];

    expect(getUpdatedPullRequestIds(nodes, lastCheckedAt)).toEqual(['PR_UPDATED']);
  });

  it('toStoredNotification は repository が欠如する場合 null を返す', () => {
    const nodeWithoutRepository = {
      ...baseNode,
      repository: undefined as never,
    };

    expect(toStoredNotification(nodeWithoutRepository, ['new'], '2026-03-21T10:06:00.000Z')).toBeNull();
  });

  it('toStoredNotification は id 欠如時にフォールバック ID を生成する', () => {
    const nodeWithoutId = {
      ...baseNode,
      id: undefined,
    };

    const stored = toStoredNotification(nodeWithoutId, ['new'], '2026-03-21T10:06:00.000Z');

    expect(stored?.id).toBe('octo/repo#42');
    expect(stored?.sourceNodeId).toBe('octo/repo#42');
  });

  it.each(['hi @viewer2', 'hi @viewer-bot', 'hi @viewer_corp', 'mail me@viewer.example'])(
    'KG-08 「%s」は自分へのメンションにしない',
    (body) => {
      expect(hasMentionNotification({ ...baseNode, body }, lastCheckedAt, 'viewer')).toBe(false);
    },
  );

  it.each(['@viewer', '(@viewer)', 'cc @viewer, please', '@viewer2 @viewer'])(
    'KG-08 「%s」は自分へのメンションにする',
    (body) => {
      expect(hasMentionNotification({ ...baseNode, body }, lastCheckedAt, 'viewer')).toBe(true);
    },
  );

  it('hasMentionNotification は大文字小文字を区別せずメンションを検出する', () => {
    expect(hasMentionNotification({ ...baseNode, body: 'hello @VIEWER' }, lastCheckedAt, 'viewer')).toBe(true);
    expect(hasMentionNotification({ ...baseNode, body: 'hello @viewer' }, lastCheckedAt, 'VIEWER')).toBe(true);
  });

  it('hasMentionNotification は updatedAt 欠如時に createdAt へフォールバックする', () => {
    expect(
      hasMentionNotification(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          comments: {
            nodes: [
              {
                body: 'new @viewer',
                createdAt: '2026-03-21T10:06:00.000Z',
                updatedAt: null,
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(true);

    expect(
      hasMentionNotification(
        {
          ...baseNode,
          createdAt: '2026-03-21T09:55:00.000Z',
          comments: {
            nodes: [
              {
                body: 'old @viewer',
                createdAt: '2026-03-21T09:56:00.000Z',
                updatedAt: null,
              },
            ],
          },
        },
        lastCheckedAt,
        'viewer',
      ),
    ).toBe(false);
  });
});

describe('shared notification state helpers', () => {
  const existingNotifications: StoredNotification[] = [
    {
      id: 'ISSUE_1',
      kinds: ['new'],
      sourceNodeId: 'ISSUE_1',
      isPullRequest: false,
      owner: 'octo',
      repo: 'repo',
      number: 1,
      title: 'Issue 1',
      url: 'https://github.com/octo/repo/issues/1',
      detectedAt: '2026-03-21T10:00:00.000Z',
      isPresentInLatestResult: true,
    },
    {
      id: 'ISSUE_2',
      kinds: ['mention'],
      sourceNodeId: 'ISSUE_2',
      isPullRequest: false,
      owner: 'octo',
      repo: 'repo',
      number: 2,
      title: 'Issue 2',
      url: 'https://github.com/octo/repo/issues/2',
      detectedAt: '2026-03-21T10:00:00.000Z',
      isPresentInLatestResult: true,
    },
  ];

  it('既読追加は同じ ID を重複登録しない', () => {
    expect(markNotificationAsRead([], 'ISSUE_2')).toEqual(['ISSUE_2']);
    expect(markNotificationAsRead(['ISSUE_2'], 'ISSUE_2')).toEqual(['ISSUE_2']);
  });

  it('未読件数は notifications と readNotificationIds から再計算する', () => {
    expect(calculateUnreadCount(existingNotifications, [])).toBe(2);
    expect(calculateUnreadCount(existingNotifications, ['ISSUE_2'])).toBe(1);
  });

  it('filterNotificationsByDraftSetting は設定に応じてドラフト PR だけを除外する', () => {
    const notifications: StoredNotification[] = [
      existingNotifications[0],
      {
        ...existingNotifications[1],
        id: 'PR_DRAFT',
        isPullRequest: true,
        isDraft: true,
      },
      {
        ...existingNotifications[1],
        id: 'PR_READY',
        isPullRequest: true,
        isDraft: false,
      },
    ];

    expect(filterNotificationsByDraftSetting(notifications, true)).toEqual(notifications);
    expect(filterNotificationsByDraftSetting(notifications, false).map((notification) => notification.id)).toEqual([
      'ISSUE_1',
      'PR_READY',
    ]);
  });

  it('reconcileNotificationState は同じ item の kind を統合し、検知されなかった既読は残す', () => {
    const detectedNotifications: StoredNotification[] = [
      existingNotifications[0],
      {
        id: 'ISSUE_1',
        kinds: ['mention'],
        sourceNodeId: 'ISSUE_1',
        isPullRequest: false,
        owner: 'octo',
        repo: 'repo',
        number: 1,
        title: 'Issue 1',
        url: 'https://github.com/octo/repo/issues/1',
        detectedAt: '2026-03-21T10:05:00.000Z',
        isPresentInLatestResult: true,
      },
      {
        id: 'PR_3',
        kinds: ['thread'],
        sourceNodeId: 'PR_3',
        isPullRequest: true,
        owner: 'octo',
        repo: 'repo',
        number: 3,
        title: 'PR 3',
        url: 'https://github.com/octo/repo/pull/3',
        detectedAt: '2026-03-21T10:10:00.000Z',
        isPresentInLatestResult: true,
      },
    ];

    const reconciled = reconcileNotificationState(existingNotifications, ['ISSUE_2'], detectedNotifications);

    expect(reconciled.notifications.map((notification) => notification.id)).toEqual(['ISSUE_1', 'ISSUE_2', 'PR_3']);
    expect(reconciled.notifications[0]?.kinds).toEqual(['new', 'mention']);
    expect(reconciled.readNotificationIds).toEqual(['ISSUE_2']);
  });

  it('mergeStoredNotifications は updated を含む場合に new を除去する', () => {
    const merged = mergeStoredNotifications(existingNotifications[0]!, {
      ...existingNotifications[0]!,
      kinds: ['updated'],
      detectedAt: '2026-03-21T10:05:00.000Z',
    });

    expect(merged.kinds).toEqual(['updated']);
  });

  it('mergeStoredNotifications は updated がある場合も mention / assignee を残す', () => {
    const merged = mergeStoredNotifications(
      { ...existingNotifications[0]!, kinds: ['new', 'mention'] },
      { ...existingNotifications[0]!, kinds: ['updated', 'assignee'], detectedAt: '2026-03-21T10:05:00.000Z' },
    );

    expect(merged.kinds).toEqual(['updated', 'mention', 'assignee']);
  });

  it('mergeStoredNotifications は updated がなければ new を保持する', () => {
    const merged = mergeStoredNotifications(existingNotifications[0]!, {
      ...existingNotifications[0]!,
      kinds: ['mention'],
      detectedAt: '2026-03-21T10:05:00.000Z',
    });

    expect(merged.kinds).toEqual(['new', 'mention']);
  });

  it('KG-02 既読にした後の更新は、新しい未読の通知に置き換える', () => {
    const update: StoredNotification = {
      ...existingNotifications[0]!,
      kinds: ['updated'],
      detectedAt: '2026-03-21T10:05:00.000Z',
    };
    const reconciled = reconcileNotificationState(existingNotifications, ['ISSUE_1', 'ISSUE_2'], [update]);

    expect(reconciled.notifications[0]).toEqual(update);
    expect(reconciled.readNotificationIds).toEqual(['ISSUE_2']);
  });
});

describe('WATCH_NOTIFICATION_STATUS_QUERY 由来の approved 状態反映', () => {
  const basePr: StoredNotification = {
    id: 'PR_1',
    kinds: ['new'],
    sourceNodeId: 'PR_1',
    isPullRequest: true,
    owner: 'octo',
    repo: 'repo',
    number: 1,
    title: 'PR',
    url: 'https://github.com/octo/repo/pull/1',
    detectedAt: '2026-03-21T10:00:00.000Z',
    isPresentInLatestResult: true,
  };

  it('applyLatestResultStatus / removeClosedNotifications は latestCommentUrl を保持する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map([['PR_1', 9]]),
    };
    const notification: StoredNotification = {
      ...basePr,
      commentCount: 4,
      latestCommentUrl: 'https://github.com/octo/repo/pull/1#issuecomment-1',
    };

    expect(applyLatestResultStatus([notification], latestStatus)[0]?.latestCommentUrl).toBe(
      'https://github.com/octo/repo/pull/1#issuecomment-1',
    );
    expect(removeClosedNotifications([notification], latestStatus)[0]?.latestCommentUrl).toBe(
      'https://github.com/octo/repo/pull/1#issuecomment-1',
    );
  });

  it('applyLatestResultStatus は reviewDecision の未承認→承認を isApproved へ反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([['PR_1', true]]),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isApproved: false }], latestStatus);

    expect(updated?.isApproved).toBe(true);
    expect(updated?.isPresentInLatestResult).toBe(true);
  });

  it('applyLatestResultStatus は最新コメント数を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map([['PR_1', 9]]),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, commentCount: 4 }], latestStatus);

    expect(updated?.commentCount).toBe(9);
  });

  it('applyLatestResultStatus は reviewDecision の承認→取り消しを isApproved へ反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([['PR_1', false]]),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isApproved: true }], latestStatus);

    expect(updated?.isApproved).toBe(false);
  });

  it('applyLatestResultStatus は approved 対応表に無い通知の isApproved を変更しない', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isApproved: true }], latestStatus);

    expect(updated?.isApproved).toBe(true);
  });

  it('applyLatestResultStatus は reviewDecision の CHANGES_REQUESTED を isChangesRequested へ反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([['PR_1', false]]),
      isChangesRequestedByNodeId: new Map([['PR_1', true]]),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus(
      [{ ...basePr, isApproved: true, isChangesRequested: false }],
      latestStatus,
    );

    expect(updated?.isChangesRequested).toBe(true);
    expect(updated?.isApproved).toBe(false);
  });

  it('applyLatestResultStatus は changes requested 対応表に無い通知の isChangesRequested を変更しない', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isChangesRequested: true }], latestStatus);

    expect(updated?.isChangesRequested).toBe(true);
  });

  it('removeClosedNotifications は残す通知へ isChangesRequested の最新値を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([['PR_1', true]]),
      isChangesRequestedByNodeId: new Map([['PR_1', false]]),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const result = removeClosedNotifications(
      [{ ...basePr, isApproved: false, isChangesRequested: true }],
      latestStatus,
    );

    expect(result).toHaveLength(1);
    expect(result[0]?.isChangesRequested).toBe(false);
    expect(result[0]?.isApproved).toBe(true);
  });

  it('removeClosedNotifications は残す通知へ承認取り消しを反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([['PR_1', false]]),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const result = removeClosedNotifications([{ ...basePr, isApproved: true }], latestStatus);

    expect(result).toHaveLength(1);
    expect(result[0]?.isApproved).toBe(false);
  });

  it('removeClosedNotifications は残す通知へ最新コメント数を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map([['PR_1', 9]]),
    };

    const result = removeClosedNotifications([{ ...basePr, commentCount: 4 }], latestStatus);

    expect(result[0]?.commentCount).toBe(9);
  });

  it('removeClosedNotifications は close 済み通知を除外しつつ approved を最新化する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map([
        ['PR_1', true],
        ['PR_2', false],
      ]),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const result = removeClosedNotifications(
      [
        { ...basePr, isApproved: false },
        { ...basePr, id: 'PR_2', sourceNodeId: 'PR_2', isApproved: true },
      ],
      latestStatus,
    );

    expect(result.map((notification) => notification.id)).toEqual(['PR_1']);
    expect(result[0]?.isApproved).toBe(true);
  });

  it('applyLatestResultStatus は isDraft の解除を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map([['PR_1', false]]),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isDraft: true }], latestStatus);

    expect(updated?.isDraft).toBe(false);
  });

  it('applyLatestResultStatus は isDraft の付与を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map([['PR_1', true]]),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isDraft: false }], latestStatus);

    expect(updated?.isDraft).toBe(true);
  });

  it('applyLatestResultStatus は draft 対応表に無い通知の isDraft を変更しない', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map(),
      commentCountByNodeId: new Map(),
    };

    const [updated] = applyLatestResultStatus([{ ...basePr, isDraft: true }], latestStatus);

    expect(updated?.isDraft).toBe(true);
  });

  it('removeClosedNotifications は残す通知へ isDraft の最新値を反映する', () => {
    const latestStatus: LatestNotificationStatus = {
      unresolvedNodeIds: new Set<string>(),
      openNodeIds: new Set(['PR_1']),
      isApprovedByNodeId: new Map(),
      isChangesRequestedByNodeId: new Map(),
      isDraftByNodeId: new Map([['PR_1', false]]),
      commentCountByNodeId: new Map(),
    };

    const result = removeClosedNotifications([{ ...basePr, isDraft: true }], latestStatus);

    expect(result).toHaveLength(1);
    expect(result[0]?.isDraft).toBe(false);
  });
});

describe('通知種別の組み立て', () => {
  const lastCheckedAt = '2026-03-21T10:00:00.000Z';
  const detectedAt = '2026-03-21T10:10:00.000Z';

  const issueNode: IssueOrPullRequestNode = {
    __typename: 'Issue',
    id: 'ISSUE_1',
    number: 1,
    title: '新規 Issue',
    url: 'https://github.com/octo/repo/issues/1',
    createdAt: '2026-03-21T10:05:00.000Z',
    updatedAt: '2026-03-21T10:05:00.000Z',
    repository: { name: 'repo', owner: { login: 'octo' } },
    assignees: { nodes: [] },
    body: '',
    comments: { nodes: [] },
  };

  const pullRequestNode: IssueOrPullRequestNode = {
    __typename: 'PullRequest',
    id: 'PR_1',
    number: 2,
    title: '更新 PR',
    url: 'https://github.com/octo/repo/pull/2',
    createdAt: '2026-03-20T10:00:00.000Z',
    updatedAt: '2026-03-21T10:06:00.000Z',
    repository: { name: 'repo', owner: { login: 'octo' } },
    assignees: { nodes: [] },
    body: '',
    comments: { nodes: [] },
  };

  it('resolveNotificationKinds は updated がある場合に new を落とす', () => {
    expect(resolveNotificationKinds(['new', 'updated', 'mention'])).toEqual(['updated', 'mention']);
  });

  it('resolveNotificationKinds は updated が無い場合はそのまま返す', () => {
    expect(resolveNotificationKinds(['new', 'mention'])).toEqual(['new', 'mention']);
  });

  it('collectNotifications は検知した種別付きの通知を組み立てる', () => {
    const collected = collectNotifications([issueNode, pullRequestNode], lastCheckedAt, 'viewer', detectedAt);

    expect(collected).toHaveLength(2);
    expect(collected[0]?.id).toBe('ISSUE_1');
    expect(collected[0]?.kinds).toEqual(['new']);
    expect(collected[0]?.detectedAt).toBe(detectedAt);
    expect(collected[1]?.id).toBe('PR_1');
    expect(collected[1]?.kinds).toEqual(['updated']);
  });

  it('collectNotifications は repository が無い項目を除外する', () => {
    const collected = collectNotifications(
      [{ ...issueNode, repository: undefined as unknown as IssueOrPullRequestNode['repository'] }],
      lastCheckedAt,
      'viewer',
      detectedAt,
    );

    expect(collected).toEqual([]);
  });

  it('applyThreadNotificationKinds は該当 PR の通知へ thread を付与する', () => {
    const collected = collectNotifications([pullRequestNode], lastCheckedAt, 'viewer', detectedAt);
    const applied = applyThreadNotificationKinds(
      collected,
      [
        {
          __typename: 'PullRequest',
          id: 'PR_1',
          number: 2,
          title: '更新 PR',
          url: 'https://github.com/octo/repo/pull/2',
          repository: { name: 'repo', owner: { login: 'octo' } },
          reviewThreads: {
            nodes: [
              {
                id: 'THREAD_1',
                isResolved: false,
                comments: {
                  nodes: [
                    { body: '@viewer ping', createdAt: '2026-03-21T09:59:00.000Z' },
                    { body: 'follow up', createdAt: '2026-03-21T10:06:00.000Z' },
                  ],
                },
              },
            ],
          },
        },
      ],
      lastCheckedAt,
      'viewer',
    );

    expect(applied[0]?.kinds).toEqual(['updated', 'thread']);
    // 元の配列は変更しない
    expect(collected[0]?.kinds).toEqual(['updated']);
  });

  it('applyThreadNotificationKinds は条件を満たさない場合に通知を変更しない', () => {
    const collected = collectNotifications([pullRequestNode], lastCheckedAt, 'viewer', detectedAt);
    const applied = applyThreadNotificationKinds(
      collected,
      [
        {
          __typename: 'PullRequest',
          id: 'PR_1',
          number: 2,
          title: '更新 PR',
          url: 'https://github.com/octo/repo/pull/2',
          repository: { name: 'repo', owner: { login: 'octo' } },
          reviewThreads: {
            nodes: [
              {
                id: 'THREAD_1',
                isResolved: true,
                comments: {
                  nodes: [
                    { body: '@viewer ping', createdAt: '2026-03-21T09:59:00.000Z' },
                    { body: 'follow up', createdAt: '2026-03-21T10:06:00.000Z' },
                  ],
                },
              },
            ],
          },
        },
      ],
      lastCheckedAt,
      'viewer',
    );

    expect(applied[0]?.kinds).toEqual(['updated']);
  });
});
