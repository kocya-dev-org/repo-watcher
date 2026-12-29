import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createChromeMock, type ChromeMockController } from './helpers/chromeMock';
import { flushPromises } from './helpers/react';

const backgroundMocks = vi.hoisted(() => ({
  client: vi.fn(),
  graphqlDefaults: vi.fn(),
  loadDecryptedPat: vi.fn(),
  rotateEncryptedPatForStartup: vi.fn(async () => {}),
}));

vi.mock('@octokit/graphql', () => ({
  graphql: {
    defaults: backgroundMocks.graphqlDefaults,
  },
}));

vi.mock('../src/shared/patStorage', () => ({
  loadDecryptedPat: backgroundMocks.loadDecryptedPat,
  rotateEncryptedPatForStartup: backgroundMocks.rotateEncryptedPatForStartup,
}));

declare const global: typeof globalThis & { chrome: ChromeMockController['chrome'] };

async function importBackground() {
  await import('../src/background/index');
  await flushPromises();
}

async function waitForCondition(predicate: () => boolean, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error('Condition not met within timeout');
}

describe('background integration', () => {
  let chromeMock: ChromeMockController;

  beforeEach(() => {
    vi.resetModules();
    vi.useRealTimers();

    chromeMock = createChromeMock();
    global.chrome = chromeMock.chrome;

    backgroundMocks.client.mockReset();
    backgroundMocks.graphqlDefaults.mockReset();
    backgroundMocks.graphqlDefaults.mockReturnValue(backgroundMocks.client);
    backgroundMocks.loadDecryptedPat.mockReset();
    backgroundMocks.loadDecryptedPat.mockResolvedValue('github_pat_test_value');
    backgroundMocks.rotateEncryptedPatForStartup.mockClear();

    // background 読み込み時の最新リリース確認が実際の GitHub API を叩かないよう既定でスタブ化する
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
  });

  afterEach(() => {
    delete global.chrome;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('runWatchCycle が通知保存・badge 更新・lastCheckedAt 保存まで行う', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          if (variables?.repoQuery?.includes('is:pr')) {
            return {
              search: {
                nodes: [
                  {
                    __typename: 'PullRequest',
                    id: 'PR_2',
                    isDraft: true,
                    number: 2,
                    title: 'PR thread',
                    url: 'https://example.com/pulls/2',
                    createdAt: '2026-05-06T08:30:00.000Z',
                    updatedAt: '2026-05-06T09:20:00.000Z',
                    repository: { name: 'repo', owner: { login: 'octo' } },
                    author: { login: 'someone' },
                    assignees: { nodes: [] },
                    body: '',
                    comments: { totalCount: 4, nodes: [] },
                    reviewThreads: {
                      nodes: [
                        {
                          comments: {
                            totalCount: 2,
                            nodes: [
                              {
                                url: 'https://example.com/pulls/2#discussion_r1',
                                createdAt: '2026-05-06T09:00:00.000Z',
                              },
                              {
                                url: 'https://example.com/pulls/2#discussion_r2',
                                createdAt: '2026-05-06T09:20:00.000Z',
                              },
                            ],
                          },
                        },
                        {
                          comments: {
                            totalCount: 3,
                            nodes: [
                              {
                                url: 'https://example.com/pulls/2#discussion_r3',
                                createdAt: '2026-05-06T08:40:00.000Z',
                              },
                            ],
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            };
          }

          return {
            search: {
              nodes: [
                {
                  __typename: 'Issue',
                  id: 'ISSUE_1',
                  number: 1,
                  title: 'Issue 新規',
                  url: 'https://example.com/issues/1',
                  createdAt: '2026-05-06T09:10:00.000Z',
                  updatedAt: '2026-05-06T09:15:00.000Z',
                  repository: { name: 'repo', owner: { login: 'octo' } },
                  author: { login: 'someone' },
                  assignees: { nodes: [{ login: 'viewer' }] },
                  body: 'hello @viewer',
                  comments: {
                    totalCount: 1,
                    nodes: [
                      {
                        body: 'old comment',
                        url: 'https://example.com/issues/1#issuecomment-1',
                        author: { login: 'someone' },
                        createdAt: '2026-05-06T09:11:00.000Z',
                        updatedAt: '2026-05-06T09:11:00.000Z',
                      },
                      {
                        body: 'new comment',
                        url: 'https://example.com/issues/1#issuecomment-2',
                        author: { login: 'someone' },
                        createdAt: '2026-05-06T09:12:00.000Z',
                        updatedAt: '2026-05-06T09:12:00.000Z',
                      },
                    ],
                  },
                },
              ],
            },
          };
        }
        if (query.includes('WatchReviewThreads')) {
          return {
            nodes: [
              {
                __typename: 'PullRequest',
                id: 'PR_2',
                number: 2,
                title: 'PR thread',
                url: 'https://example.com/pulls/2',
                repository: { name: 'repo', owner: { login: 'octo' } },
                reviewThreads: {
                  nodes: [
                    {
                      id: 'THREAD_1',
                      isResolved: false,
                      comments: {
                        nodes: [
                          {
                            id: 'COMMENT_1',
                            body: '@viewer ping',
                            author: { login: 'someone' },
                            createdAt: '2026-05-06T08:50:00.000Z',
                          },
                          {
                            id: 'COMMENT_2',
                            body: 'follow up',
                            author: { login: 'someone' },
                            createdAt: '2026-05-06T09:25:00.000Z',
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        if (query.includes('WatchReviewThreads')) {
          return { nodes: [] };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: nodeId.startsWith('PR_') ? 'PullRequest' : 'Issue',
              id: nodeId,
              closed: false,
              ...(nodeId === 'PR_2' ? { isDraft: true } : {}),
              ...(nodeId === 'PR_2'
                ? {
                    comments: { totalCount: 4 },
                    reviewThreads: {
                      nodes: [{ comments: { totalCount: 2 } }, { comments: { totalCount: 3 } }],
                    },
                  }
                : { comments: { totalCount: 1 } }),
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(() => chromeMock.getLocalState().badgeCount === 2);

    const state = chromeMock.getLocalState();
    expect(state).toMatchObject({
      badgeCount: 2,
      readNotificationIds: [],
    });
    expect(new Date(state.lastCheckedAt as string).getTime()).toBeGreaterThan(
      new Date('2026-05-06T07:00:00.000Z').getTime(),
    );
    expect(state.lastCheckedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(state.notifications as Array<unknown>).toHaveLength(2);
    expect(state.notifications).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'PR_2', isDraft: true })]),
    );
    expect(state.notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'PR_2', commentCount: 9 }),
        expect.objectContaining({ id: 'ISSUE_1', commentCount: 1 }),
      ]),
    );
    const issueNotification = (state.notifications as Array<{ id: string; latestCommentUrl?: string }>).find(
      (notification) => notification.id === 'ISSUE_1',
    );
    const pullRequestNotification = (state.notifications as Array<{ id: string; latestCommentUrl?: string }>).find(
      (notification) => notification.id === 'PR_2',
    );
    expect(issueNotification?.latestCommentUrl).toBe('https://example.com/issues/1#issuecomment-2');
    expect(pullRequestNotification?.latestCommentUrl).toBe('https://example.com/pulls/2#discussion_r2');
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '2' });
    expect(
      backgroundMocks.client.mock.calls.some(
        ([query, variables]) =>
          (query as string).includes('WatchIssuesAndPRs') &&
          (variables as { repoQuery?: string } | undefined)?.repoQuery?.includes('is:pr is:open'),
      ),
    ).toBe(true);
    expect(
      backgroundMocks.client.mock.calls.some(
        ([query, variables]) =>
          (query as string).includes('WatchIssuesAndPRs') &&
          (variables as { repoQuery?: string } | undefined)?.repoQuery?.includes('is:issue state:open'),
      ),
    ).toBe(true);
    expect(backgroundMocks.client.mock.calls.some(([query]) => (query as string).includes('WatchReviewThreads'))).toBe(
      true,
    );
    expect(
      backgroundMocks.client.mock.calls.some(([query]) => (query as string).includes('WatchNotificationStatuses')),
    ).toBe(true);
  });

  it('notifyDraftPr が OFF のときドラフト PR を保存しつつ badge から除外する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      notifyDraftPr: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: variables?.repoQuery?.includes('is:pr')
                ? [
                    {
                      __typename: 'PullRequest',
                      id: 'PR_DRAFT',
                      isDraft: true,
                      number: 3,
                      title: 'Draft PR',
                      url: 'https://example.com/pulls/3',
                      createdAt: '2026-05-06T08:30:00.000Z',
                      updatedAt: '2026-05-06T08:30:00.000Z',
                      repository: { name: 'repo', owner: { login: 'octo' } },
                      assignees: { nodes: [] },
                      body: '',
                      comments: { nodes: [] },
                    },
                  ]
                : [],
            },
          };
        }
        if (query.includes('WatchReviewThreads')) {
          return { nodes: [] };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'PullRequest',
              id: nodeId,
              closed: false,
              isDraft: true,
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(() => chromeMock.getLocalState().notifications.length === 1);

    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 0,
      notifications: [expect.objectContaining({ id: 'PR_DRAFT', isDraft: true })],
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' });
  });

  it('manual refresh message で runWatchCycle を 1 回実行できる', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      workflows: [
        { owner: 'octo', name: 'repo', workflowId: 42, workflowName: 'CI', path: '.github/workflows/ci.yml' },
      ],
      intervalMinutes: 5,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/actions/workflows/42/runs')) {
          return {
            ok: true,
            json: async () => ({
              workflow_runs: [
                {
                  conclusion: 'failure',
                  status: 'completed',
                  html_url: 'https://github.com/octo/repo/actions/runs/99',
                },
              ],
            }),
          };
        }
        return { ok: false, status: 404 };
      }),
    );
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          if (variables?.repoQuery?.includes('is:pr')) {
            return {
              search: {
                nodes: [],
              },
            };
          }

          return {
            search: {
              nodes: [
                {
                  __typename: 'Issue',
                  id: 'ISSUE_10',
                  number: 10,
                  title: 'Issue manual refresh',
                  url: 'https://example.com/issues/10',
                  createdAt: '2026-05-06T09:10:00.000Z',
                  updatedAt: '2026-05-06T09:10:00.000Z',
                  repository: { name: 'repo', owner: { login: 'octo' } },
                  author: { login: 'someone' },
                  assignees: { nodes: [] },
                  body: '',
                  comments: { nodes: [] },
                },
              ],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'Issue',
              id: nodeId,
              closed: false,
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();

    const response = await new Promise<unknown>((resolve) => {
      chromeMock.chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }, resolve);
    });

    expect(response).toEqual({ ok: true });
    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 2,
      workflowRuns: [
        { workflowId: 42, conclusion: 'failure', htmlUrl: 'https://github.com/octo/repo/actions/runs/99' },
      ],
    });
  });

  it('既存項目の更新だけでは updated 通知を保存しない', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          if (variables?.repoQuery?.includes('is:pr')) {
            return {
              search: {
                nodes: [],
              },
            };
          }

          return {
            search: {
              nodes: [
                {
                  __typename: 'Issue',
                  id: 'ISSUE_20',
                  number: 20,
                  title: 'Issue updated item',
                  url: 'https://example.com/issues/20',
                  createdAt: '2026-05-06T06:30:00.000Z',
                  updatedAt: '2026-05-06T09:10:00.000Z',
                  repository: { name: 'repo', owner: { login: 'octo' } },
                  author: { login: 'someone' },
                  assignees: { nodes: [] },
                  body: '',
                  comments: { nodes: [] },
                },
              ],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'Issue',
              id: nodeId,
              closed: false,
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();

    const response = await new Promise<unknown>((resolve) => {
      chromeMock.chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }, resolve);
    });

    expect(response).toEqual({ ok: true });
    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 1,
      notifications: [
        expect.objectContaining({
          id: 'ISSUE_20',
          kinds: ['updated'],
        }),
      ],
    });
  });

  it('現在の API 結果にない通知は灰色表示用の状態として保存する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      autoRemoveClosed: false,
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [
        {
          id: 'ISSUE_1',
          kinds: ['new'],
          sourceNodeId: 'ISSUE_1',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'open issue',
          url: 'https://example.com/issues/1',
          detectedAt: '2026-05-06T07:30:00.000Z',
          isPresentInLatestResult: true,
        },
        {
          id: 'PR_2',
          kinds: ['mention'],
          sourceNodeId: 'PR_2',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'closed pr',
          url: 'https://example.com/pulls/2',
          detectedAt: '2026-05-06T07:40:00.000Z',
          isPresentInLatestResult: true,
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: [],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: [
              {
                __typename: 'Issue',
                id: 'ISSUE_1',
                closed: false,
              },
              {
                __typename: 'PullRequest',
                id: 'PR_2',
                closed: true,
              },
            ].filter((node) => (variables?.nodeIds ?? []).includes(node.id)),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(
      () =>
        Array.isArray(chromeMock.getLocalState().notifications) &&
        (
          chromeMock.getLocalState().notifications as Array<{
            id: string;
            isPresentInLatestResult?: boolean;
          }>
        ).some((notification) => notification.id === 'PR_2' && notification.isPresentInLatestResult === false),
    );

    expect(chromeMock.getLocalState().notifications).toMatchObject([
      {
        id: 'ISSUE_1',
        isPresentInLatestResult: true,
      },
      {
        id: 'PR_2',
        isPresentInLatestResult: false,
      },
    ]);
  });

  it('監視サイクルで PR のドラフト解除を保存済み通知の isDraft へ反映する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      autoRemoveClosed: false,
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [
        {
          id: 'PR_2',
          kinds: ['mention'],
          sourceNodeId: 'PR_2',
          isPullRequest: true,
          isDraft: true,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'draft pr',
          url: 'https://example.com/pulls/2',
          detectedAt: '2026-05-06T07:40:00.000Z',
          isPresentInLatestResult: true,
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: [],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: [
              {
                __typename: 'PullRequest',
                id: 'PR_2',
                closed: false,
                isDraft: false,
              },
            ].filter((node) => (variables?.nodeIds ?? []).includes(node.id)),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(
      () =>
        Array.isArray(chromeMock.getLocalState().notifications) &&
        (chromeMock.getLocalState().notifications as Array<{ id: string; isDraft?: boolean }>).some(
          (notification) => notification.id === 'PR_2' && notification.isDraft === false,
        ),
    );

    expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'PR_2', isDraft: false }]);
  });

  it('autoRemoveClosed が ON でも残す PR のドラフト付与を反映する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      autoRemoveClosed: true,
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [
        {
          id: 'PR_2',
          kinds: ['mention'],
          sourceNodeId: 'PR_2',
          isPullRequest: true,
          isDraft: false,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'pr',
          url: 'https://example.com/pulls/2',
          detectedAt: '2026-05-06T07:40:00.000Z',
          isPresentInLatestResult: true,
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: [],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: [
              {
                __typename: 'PullRequest',
                id: 'PR_2',
                closed: false,
                isDraft: true,
              },
            ].filter((node) => (variables?.nodeIds ?? []).includes(node.id)),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(
      () =>
        Array.isArray(chromeMock.getLocalState().notifications) &&
        (chromeMock.getLocalState().notifications as Array<{ id: string; isDraft?: boolean }>).some(
          (notification) => notification.id === 'PR_2' && notification.isDraft === true,
        ),
    );

    expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'PR_2', isDraft: true }]);
  });

  it('autoRemoveClosed が ON のとき close 済み通知を削除して badge を再計算する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      autoRemoveClosed: true,
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [
        {
          id: 'ISSUE_1',
          kinds: ['new'],
          sourceNodeId: 'ISSUE_1',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'open issue',
          url: 'https://example.com/issues/1',
          detectedAt: '2026-05-06T07:30:00.000Z',
          isPresentInLatestResult: true,
        },
        {
          id: 'PR_2',
          kinds: ['mention'],
          sourceNodeId: 'PR_2',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'closed pr',
          url: 'https://example.com/pulls/2',
          detectedAt: '2026-05-06T07:40:00.000Z',
          isPresentInLatestResult: true,
        },
        {
          id: 'ISSUE_3',
          kinds: ['new'],
          sourceNodeId: 'ISSUE_3',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 3,
          title: 'closed issue',
          url: 'https://example.com/issues/3',
          detectedAt: '2026-05-06T07:50:00.000Z',
          isPresentInLatestResult: true,
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: [],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: [
              { __typename: 'Issue', id: 'ISSUE_1', closed: false },
              { __typename: 'PullRequest', id: 'PR_2', closed: true },
              { __typename: 'Issue', id: 'ISSUE_3', closed: true },
            ].filter((node) => (variables?.nodeIds ?? []).includes(node.id)),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(() => chromeMock.getLocalState().badgeCount === 1);

    expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'ISSUE_1' }]);
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  function mockIssueSearch(issues: Array<{ id: string; number: number; assigneeLogins: string[] }>) {
    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          return {
            search: {
              nodes: variables?.repoQuery?.includes('is:issue')
                ? issues.map((issue) => ({
                    __typename: 'Issue',
                    id: issue.id,
                    number: issue.number,
                    title: `Issue ${issue.number}`,
                    url: `https://example.com/issues/${issue.number}`,
                    createdAt: '2026-05-06T08:30:00.000Z',
                    updatedAt: '2026-05-06T08:30:00.000Z',
                    repository: { name: 'repo', owner: { login: 'octo' } },
                    assignees: { nodes: issue.assigneeLogins.map((login) => ({ login })) },
                    body: '',
                    comments: { totalCount: 0, nodes: [] },
                  }))
                : [],
            },
          };
        }
        if (query.includes('WatchReviewThreads')) {
          return { nodes: [] };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'Issue',
              id: nodeId,
              closed: false,
              comments: { totalCount: 0 },
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );
  }

  it('notifyIssues が OFF のとき Issue を保存しつつ badge から除外する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      notifyIssues: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });
    mockIssueSearch([{ id: 'ISSUE_1', number: 1, assigneeLogins: ['viewer'] }]);

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(() => chromeMock.getLocalState().notifications.length === 1);

    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 0,
      notifications: [expect.objectContaining({ id: 'ISSUE_1', isViewerAssignee: true })],
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' });
  });

  it('notifyAssignedIssuesOnly が ON のとき assignee でない Issue を保存しつつ badge から除外する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      notifyIssues: true,
      notifyAssignedIssuesOnly: true,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });
    mockIssueSearch([
      { id: 'ISSUE_1', number: 1, assigneeLogins: ['viewer'] },
      { id: 'ISSUE_2', number: 2, assigneeLogins: ['someone'] },
    ]);

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(() => chromeMock.getLocalState().notifications.length === 2);

    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 1,
      notifications: expect.arrayContaining([
        expect.objectContaining({ id: 'ISSUE_1', isViewerAssignee: true }),
        expect.objectContaining({ id: 'ISSUE_2', isViewerAssignee: false }),
      ]),
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  it('manual refresh message は PAT が読めないとき失敗を返す', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
    });
    backgroundMocks.loadDecryptedPat.mockResolvedValueOnce(null);

    await importBackground();

    const response = await new Promise<unknown>((resolve) => {
      chromeMock.chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }, resolve);
    });

    expect(response).toEqual({
      ok: false,
      errorMessage: 'PAT が未設定か読み出せません。',
    });
  });

  it('関連する更新済み PR がなければ review thread クエリを実行しない', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          if (variables?.repoQuery?.includes('is:issue')) {
            return {
              search: {
                nodes: [],
              },
            };
          }

          return {
            search: {
              nodes: [
                {
                  __typename: 'PullRequest',
                  id: 'PR_1',
                  number: 1,
                  title: 'No notify',
                  url: 'https://example.com/pulls/1',
                  createdAt: '2026-05-06T06:10:00.000Z',
                  updatedAt: '2026-05-06T06:20:00.000Z',
                  repository: { name: 'repo', owner: { login: 'octo' } },
                  author: { login: 'someone' },
                  assignees: { nodes: [{ login: 'viewer' }] },
                  body: '@viewer',
                  comments: {
                    nodes: [
                      {
                        body: '@viewer',
                        author: { login: 'someone' },
                        createdAt: '2026-05-06T06:15:00.000Z',
                        updatedAt: '2026-05-06T06:15:00.000Z',
                      },
                    ],
                  },
                },
              ],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'PullRequest',
              id: nodeId,
              closed: false,
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await waitForCondition(
      () =>
        new Date(chromeMock.getLocalState().lastCheckedAt as string).getTime() >
        new Date('2026-05-06T07:00:00.000Z').getTime(),
    );

    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 0,
      notifications: [],
    });
    expect(backgroundMocks.client.mock.calls.some(([query]) => (query as string).includes('WatchReviewThreads'))).toBe(
      false,
    );
  });

  it('定期監視が一時停止中のとき、アラーム発火では API を呼ばずに終了する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      isWatchPaused: true,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    await importBackground();
    chromeMock.triggerAlarm('repo-watcher-watch');
    await flushPromises();

    expect(backgroundMocks.loadDecryptedPat).not.toHaveBeenCalled();
    expect(backgroundMocks.client).not.toHaveBeenCalled();
    expect(chromeMock.getLocalState()).toMatchObject({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });
  });

  it('定期監視が一時停止中でも手動更新は実行できる', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      isWatchPaused: true,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-06T07:00:00.000Z',
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    backgroundMocks.client.mockImplementation(
      async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
        if (query.includes('GetViewer')) {
          return { viewer: { login: 'viewer' } };
        }
        if (query.includes('WatchIssuesAndPRs')) {
          if (variables?.repoQuery?.includes('is:pr')) {
            return {
              search: {
                nodes: [],
              },
            };
          }

          return {
            search: {
              nodes: [
                {
                  __typename: 'Issue',
                  id: 'ISSUE_42',
                  number: 42,
                  title: 'paused manual refresh',
                  url: 'https://example.com/issues/42',
                  createdAt: '2026-05-06T09:10:00.000Z',
                  updatedAt: '2026-05-06T09:10:00.000Z',
                  repository: { name: 'repo', owner: { login: 'octo' } },
                  author: { login: 'someone' },
                  assignees: { nodes: [] },
                  body: '',
                  comments: { nodes: [] },
                },
              ],
            },
          };
        }
        if (query.includes('WatchNotificationStatuses')) {
          return {
            nodes: (variables?.nodeIds ?? []).map((nodeId) => ({
              __typename: 'Issue',
              id: nodeId,
              closed: false,
            })),
          };
        }

        throw new Error(`Unexpected query: ${query}`);
      },
    );

    await importBackground();

    const response = await new Promise<unknown>((resolve) => {
      chromeMock.chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }, resolve);
    });

    expect(response).toEqual({ ok: true });
    expect(backgroundMocks.client).toHaveBeenCalled();
    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 1,
    });
  });

  it('インストール時と sync 設定変更時にアラームを再設定する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 15,
      isWatchPaused: false,
    });

    await importBackground();

    chromeMock.triggerInstalled();
    await flushPromises();

    expect(chromeMock.chrome.alarms.clear).toHaveBeenCalledWith('repo-watcher-watch', expect.any(Function));
    expect(chromeMock.chrome.alarms.create).toHaveBeenCalledWith('repo-watcher-watch', {
      periodInMinutes: 15,
    });

    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 30,
      isWatchPaused: false,
    });
    chromeMock.triggerStorageChanged(
      {
        intervalMinutes: {
          oldValue: 15,
          newValue: 30,
        },
      },
      'sync',
    );
    await flushPromises();

    expect(chromeMock.chrome.alarms.create).toHaveBeenLastCalledWith('repo-watcher-watch', {
      periodInMinutes: 30,
    });
  });

  it('15 未満の監視間隔でもアラームは 15 分にクランプされる', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      intervalMinutes: 5,
      isWatchPaused: false,
    });

    await importBackground();

    chromeMock.triggerInstalled();
    await flushPromises();

    expect(chromeMock.chrome.alarms.create).toHaveBeenCalledWith('repo-watcher-watch', {
      periodInMinutes: 15,
    });
  });

  it('起動時に PAT rotation を実行し、badge を再計算して復元する', async () => {
    chromeMock.setSyncState({
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'ISSUE_1',
          kinds: ['new'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'Issue 1',
          url: 'https://example.com/issues/1',
          detectedAt: '2026-05-06T09:00:00.000Z',
        },
        {
          id: 'ISSUE_2',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'Issue 2',
          url: 'https://example.com/issues/2',
          detectedAt: '2026-05-06T09:05:00.000Z',
        },
      ],
      readNotificationIds: ['ISSUE_2'],
      badgeCount: 99,
    });

    await importBackground();
    chromeMock.triggerStartup();
    await flushPromises();

    expect(backgroundMocks.rotateEncryptedPatForStartup).toHaveBeenCalledTimes(1);
    expect(chromeMock.getLocalState()).toMatchObject({
      badgeCount: 1,
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenCalledWith({ text: '1' });
  });

  it('autoRemoveExpired が ON のとき読み込み時に期限切れ通知を削除して badge を再計算する', async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      notifyIssues: false,
      autoRemoveExpired: true,
      expiredRetentionDays: 30,
    });
    chromeMock.setLocalState({
      lastCheckedAt: daysAgo(1),
      notifications: [
        {
          id: 'ISSUE_EXPIRED',
          kinds: ['new'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'old issue',
          url: 'https://example.com/issues/1',
          detectedAt: daysAgo(40),
        },
        {
          id: 'PR_EXPIRED',
          kinds: ['mention'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'old pr',
          url: 'https://example.com/pulls/2',
          detectedAt: daysAgo(31),
        },
        {
          id: 'PR_FRESH',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 3,
          title: 'fresh pr',
          url: 'https://example.com/pulls/3',
          detectedAt: daysAgo(1),
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    await importBackground();
    await waitForCondition(
      () =>
        Array.isArray(chromeMock.getLocalState().notifications) &&
        (chromeMock.getLocalState().notifications as Array<unknown>).length === 1,
    );

    // issue 表示 OFF で溜まり続けていた Issue 通知も含めて期限切れ分は除去される
    expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'PR_FRESH' }]);
    expect(chromeMock.getLocalState()).toMatchObject({ badgeCount: 1 });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  it('autoRemoveExpired が OFF のとき期限切れ通知を削除しない', async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo' }],
      autoRemoveExpired: false,
    });
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'ISSUE_EXPIRED',
          kinds: ['new'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'old issue',
          url: 'https://example.com/issues/1',
          detectedAt: daysAgo(40),
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    await importBackground();
    await flushPromises();

    expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'ISSUE_EXPIRED' }]);
    expect(chromeMock.getLocalState()).toMatchObject({ badgeCount: 1 });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  it('最新リリース未確認のとき読み込み時に一度だけ取得して storage に保存する', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ tag_name: 'v9.9.9' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await importBackground();
    await waitForCondition(() => typeof chromeMock.getLocalState().latestReleaseCheckedAt === 'string');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/kocya-dev-org/repo-watcher/releases/latest',
      expect.anything(),
    );
    expect(chromeMock.getLocalState().latestReleaseVersion).toBe('9.9.9');
  });

  it('最新リリース確認済みのとき読み込み時に再取得しない', async () => {
    chromeMock.setLocalState({
      latestReleaseVersion: '9.9.9',
      latestReleaseCheckedAt: '2026-09-10T00:00:00.000Z',
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ tag_name: 'v9.9.9' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await importBackground();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('最新リリース取得に失敗しても起動処理は継続し結果を記録する', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('network failure');
    });
    vi.stubGlobal('fetch', fetchMock);

    await importBackground();
    await waitForCondition(() => typeof chromeMock.getLocalState().latestReleaseCheckedAt === 'string');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chromeMock.getLocalState().latestReleaseVersion).toBeNull();
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenCalled();
  });

  describe('サイクルの途中と前後の変更', () => {
    const DETECTED_AT = '2026-05-06T07:30:00.000Z';
    const stored = (id: string, repo = 'repo') => ({
      id,
      kinds: ['new'],
      sourceNodeId: id,
      isPullRequest: false,
      owner: 'octo',
      repo,
      number: 1,
      title: id,
      url: '',
      detectedAt: DETECTED_AT,
      isPresentInLatestResult: true,
    });
    const node = (id: string, updatedAt: string, repo = 'repo') => ({
      __typename: 'Issue',
      id,
      number: 1,
      title: id,
      url: '',
      createdAt: updatedAt,
      updatedAt,
      repository: { name: repo, owner: { login: 'octo' } },
    });
    const refresh = () =>
      new Promise<unknown>((resolve) => {
        chromeMock.chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }, resolve);
      });
    const notificationIds = () =>
      ((chromeMock.getLocalState().notifications ?? []) as { id: string }[]).map(({ id }) => id);

    /** Issue の検索結果と、状態の問い合わせへの応答を決める。 */
    function mockGithub(issues: unknown[], statuses: (nodeIds: string[]) => unknown = openStatuses) {
      backgroundMocks.client.mockImplementation(
        async (query: string, variables?: { repoQuery?: string; nodeIds?: string[] }) => {
          if (query.includes('GetViewer')) return { viewer: { login: 'viewer' } };
          if (query.includes('WatchIssuesAndPRs')) {
            return { search: { nodes: variables?.repoQuery?.includes('is:issue') ? issues : [] } };
          }
          return statuses(variables?.nodeIds ?? []);
        },
      );
    }
    const openStatuses = (nodeIds: string[]) => ({
      nodes: nodeIds.map((id) => ({ __typename: 'Issue', id, closed: false })),
    });

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      chromeMock.setSyncState({
        repos: ['repo', 'other'].map((name) => ({ owner: 'octo', name })),
        autoRemoveExpired: false,
      });
    });

    it('KG-05 存在しない項目を取り除き、権限などで取得できない項目は残して続ける', async () => {
      chromeMock.setLocalState({
        lastCheckedAt: '2026-05-06T07:00:00Z',
        notifications: [stored('GONE'), stored('FORBIDDEN'), stored('OPEN')],
      });
      mockGithub([], () => {
        throw Object.assign(new Error('partial'), {
          data: { nodes: [null, null, { __typename: 'Issue', id: 'OPEN', closed: false }] },
          errors: [
            { type: 'NOT_FOUND', path: ['nodes', 0] },
            { type: 'FORBIDDEN', path: ['nodes', 1] },
          ],
        });
      });
      await importBackground();

      expect(await refresh()).toEqual({ ok: true });
      expect(notificationIds()).toEqual(['FORBIDDEN', 'OPEN']);
    });

    /** 項目ごとのエラーを付けた応答を、クライアントが投げる例外として返す。 */
    const partialError = (nodes: unknown[], type: string, path: (string | number)[]) =>
      Object.assign(new Error('partial'), {
        data: { nodes },
        errors: type.split(' ').map((item) => ({ type: item, path })),
      });
    const pullRequest = {
      ...node('P1', '2026-05-06T08:00:00Z'),
      __typename: 'PullRequest',
      isDraft: false,
    };

    it('KG-05 一部の値だけを取得できない項目は、前回の状態を残す', async () => {
      chromeMock.setLocalState({
        lastCheckedAt: '2026-05-06T07:00:00Z',
        notifications: [{ ...stored('P1'), isPullRequest: true, isApproved: true }],
      });
      mockGithub([], () => {
        throw partialError(
          [{ __typename: 'PullRequest', id: 'P1', closed: false, isDraft: false, reviewDecision: null }],
          'SERVICE_UNAVAILABLE',
          ['nodes', 0, 'reviewDecision'],
        );
      });
      await importBackground();

      expect(await refresh()).toEqual({ ok: true });
      expect(chromeMock.getLocalState().notifications).toMatchObject([{ id: 'P1', isApproved: true }]);
    });

    it.each([
      ['SERVICE_UNAVAILABLE', false],
      // 同じ PR に複数のエラーがあるとき、後のエラーで一時的なエラーを隠さない
      ['SERVICE_UNAVAILABLE FORBIDDEN', false],
      ['FORBIDDEN', true],
      ['NOT_FOUND', true],
    ])('レビュースレッドを %s で取得できないとき、サイクルの成否は %s', async (type, ok) => {
      const lastCheckedAt = '2026-05-06T07:00:00Z';
      chromeMock.setLocalState({ lastCheckedAt });
      mockGithub([]);
      const respond = backgroundMocks.client.getMockImplementation();
      backgroundMocks.client.mockImplementation(async (query: string, variables?: { repoQuery?: string }) => {
        if (query.includes('WatchReviewThreads')) throw partialError([null], type, ['nodes', 0]);
        if (variables?.repoQuery?.includes('is:pr')) return { search: { nodes: [pullRequest] } };
        return respond?.(query, variables);
      });
      await importBackground();

      expect(await refresh()).toMatchObject({ ok });
      // 失敗したサイクルは基準時刻を進めず、次のサイクルで調べ直す
      expect(chromeMock.getLocalState().lastCheckedAt === lastCheckedAt).toBe(!ok);
    });

    it('KG-05 項目ごとではないエラーなら、サイクルを失敗とする', async () => {
      const lastCheckedAt = '2026-05-06T07:00:00Z';
      chromeMock.setLocalState({ lastCheckedAt, notifications: [stored('I1')] });
      mockGithub([], () => {
        throw Object.assign(new Error('rate limited'), { data: { nodes: null }, errors: [{ type: 'RATE_LIMITED' }] });
      });
      await importBackground();

      expect(await refresh()).toMatchObject({ ok: false });
      expect(chromeMock.getLocalState()).toMatchObject({ lastCheckedAt, notifications: [{ id: 'I1' }] });
    });

    it('KG-12 サイクルの途中で監視から外したリポジトリの通知を保存しない', async () => {
      chromeMock.setLocalState({ lastCheckedAt: '2026-05-06T07:00:00Z', notifications: [stored('OLD', 'other')] });
      mockGithub([node('NEW', '2026-05-06T08:00:00Z', 'Other'), node('KEPT', '2026-05-06T08:00:00Z')], (nodeIds) => {
        chromeMock.chrome.storage.sync.set({ repos: [{ owner: 'octo', name: 'repo' }] });
        return openStatuses(nodeIds);
      });
      await importBackground();

      expect(await refresh()).toEqual({ ok: true });
      expect(notificationIds()).toEqual(['KEPT']);
    });

    it('KG-12 監視から外したワークフローの結果を、すぐに取り除く', async () => {
      const workflows = [1, 2].map((workflowId) => ({ owner: 'octo', name: 'repo', workflowId }));
      const runs = workflows.map(({ workflowId }) => ({
        owner: 'octo',
        repo: 'repo',
        workflowId,
        conclusion: 'failure',
      }));
      chromeMock.setSyncState({ workflows, autoRemoveExpired: false });
      chromeMock.setLocalState({ workflowRuns: runs, badgeCount: 2 });
      await importBackground();

      chromeMock.chrome.storage.sync.set({ workflows: [workflows[1]] });
      await flushPromises();
      expect(chromeMock.getLocalState()).toMatchObject({ workflowRuns: [runs[1]], badgeCount: 1 });
    });

    it('KG-15 問い合わせている間に PAT が削除されたら、ログイン名を保存しない', async () => {
      mockGithub([]);
      backgroundMocks.loadDecryptedPat.mockResolvedValueOnce('github_pat_test_value').mockResolvedValue(null);
      await importBackground();

      expect(await refresh()).toEqual({ ok: true });
      expect(chromeMock.getLocalState().viewerLogin).toBeUndefined();
      expect(chromeMock.getLocalState().viewerLoginPatKey).toBeUndefined();
    });

    it('KG-03 続けて監視しても、既読にした同じ更新は再び通知しない', async () => {
      const updatedAt = new Date(Date.now() - 10_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      chromeMock.setLocalState({ lastCheckedAt: '2026-05-06T07:00:00Z' });
      mockGithub([node('I1', updatedAt)]);
      await importBackground();
      await refresh();
      expect(notificationIds()).toEqual(['I1']);

      chromeMock.setLocalState({ ...chromeMock.getLocalState(), notifications: [] });
      await refresh();
      expect(notificationIds()).toEqual([]);

      // 最終チェック日時をリセットすると、調べ直して通知する
      chromeMock.setLocalState({ ...chromeMock.getLocalState(), lastCheckedAt: null });
      await refresh();
      expect(notificationIds()).toEqual(
        // 今日の 0 時より前の更新なら、リセット後も範囲に入らない
        new Date(updatedAt) > new Date(new Date().setHours(0, 0, 0, 0)) ? ['I1'] : [],
      );
    });

    it('KG-14 最後の popup が閉じたときだけ、既読の通知を取り除く', async () => {
      chromeMock.setLocalState({ notifications: [stored('I1'), stored('I2')], readNotificationIds: ['I1'] });
      await importBackground();
      const [first, second] = [0, 1].map(() => chromeMock.chrome.runtime.connect({ name: 'popup' }));

      first.disconnect();
      await flushPromises();
      expect(notificationIds()).toEqual(['I1', 'I2']);

      second.disconnect();
      await flushPromises();
      expect(chromeMock.getLocalState()).toMatchObject({ notifications: [{ id: 'I2' }], readNotificationIds: [] });
    });
  });
});
