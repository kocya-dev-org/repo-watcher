import { graphql } from '@octokit/graphql';

import {
  applyLatestResultStatus,
  applyThreadNotificationKinds,
  buildRepoQuery,
  collectNotifications,
  collectProcessedUpdates,
  computeCommentCount,
  excludeProcessedUpdates,
  getUpdatedPullRequestIds,
  removeClosedNotifications,
  resolveNextLastCheckedAt,
  toUtcIsoSeconds,
  type IssueOrPullRequestNode,
  type LatestNotificationStatus,
  type PullRequestReviewThreadsNode,
  type WatchSearchTarget,
} from './watchLogic';
import { buildPatCacheKey, sanitizeError } from './security';
import { createServerClock, type ServerClock } from './serverClock';
import { loadDecryptedPat } from '../shared/patStorage';
import {
  reconcileNotificationState,
  removeExpiredNotifications,
  type StoredNotification,
} from '../shared/notifications';
import { updateNotificationStore, withStoreLock } from '../shared/notificationStore';
import { getRepoKey, isValidRepo, type WatchTargetRepo } from '../shared/repositories';
import { loadLocalRuntimeStorage, saveLocalRuntimeStorage, type LocalRuntimeStorage } from '../shared/runtimeStorage';
import { MIN_INTERVAL_MINUTES } from '../shared/settings';
import { loadSyncSettings, type SyncSettings } from '../shared/syncSettings';
import { getWorkflowKey, type WorkflowRunResult } from '../shared/workflows';
import { fetchLatestWorkflowRun } from '../shared/githubWorkflows';
import {
  GET_VIEWER_QUERY,
  WATCH_ISSUES_AND_PRS_QUERY,
  WATCH_NOTIFICATION_STATUS_QUERY,
  WATCH_REVIEW_THREADS_QUERY,
} from './queries';
import { debugLog } from './logging';

/** PAT を設定済みの GitHub GraphQL クライアント。 */
type GithubGraphqlClient = ReturnType<typeof graphql.defaults>;

/** 1 件以上の要素を持つことが型で保証されたリポジトリ一覧。 */
type NonEmptyRepos = [WatchTargetRepo, ...WatchTargetRepo[]];

/**
 * 監視サイクルを実行できる状態まで検証済みの設定。
 *
 * この型を得られた時点で PAT と監視対象リポジトリが揃っていることが保証される。
 */
type WatchSettings = SyncSettings & {
  /** 空文字ではない PAT。 */
  pat: string;
  repos: NonEmptyRepos;
};

type RuntimeState = {
  viewerLogin: string | null;
  viewerLoginPatKey: string | null;
  lastCheckedAt: string | null;
};

export type WatchCycleResult =
  | {
      status: 'completed';
    }
  | {
      status: 'paused';
    }
  | {
      status: 'skipped';
      errorMessage: string;
    };

type NotificationStatusNode = {
  __typename?: 'Issue' | 'PullRequest';
  id?: string | null;
  closed?: boolean | null;
  isDraft?: boolean | null;
  reviewDecision?: string | null;
  comments?: { totalCount?: number | null } | null;
  reviewThreads?: {
    nodes?: { comments?: { totalCount?: number | null } | null }[];
  } | null;
};

export const WATCH_ALARM_NAME = 'repo-watcher-watch';

/** 通知元 node の状態をまとめて問い合わせるときの 1 リクエストあたり件数。 */
const NOTIFICATION_STATUS_CHUNK_SIZE = 50;

const INITIAL_RUNTIME_STATE: RuntimeState = {
  viewerLogin: null,
  viewerLoginPatKey: null,
  lastCheckedAt: null,
};

/**
 * モジュール内で共有するランタイム状態。
 *
 * 直接参照せず、必ず {@link getRuntimeState} / {@link updateRuntimeState} 経由で読み書きする。
 */
let runtimeState: RuntimeState = { ...INITIAL_RUNTIME_STATE };

/**
 * 現在のランタイム状態を読み取り専用で返す。
 * @returns ランタイム状態
 */
function getRuntimeState(): Readonly<RuntimeState> {
  return runtimeState;
}

/**
 * ランタイム状態を部分更新する。
 * @param patch 更新したい項目のみを持つオブジェクト
 */
function updateRuntimeState(patch: Partial<RuntimeState>) {
  runtimeState = { ...runtimeState, ...patch };
}

/**
 * ランタイム状態を初期値へ戻す。
 *
 * テスト間で状態が持ち越されるのを防ぐために利用する。
 */
export function resetRuntimeState() {
  runtimeState = { ...INITIAL_RUNTIME_STATE };
}

/**
 * GitHub GraphQL クライアントを生成する。
 *
 * 設定で保存された PAT を Authorization ヘッダーに設定して返す。
 * @param pat GitHub Personal Access Token
 * @param clock 応答から GitHub の時刻とのずれを測る時計。測らないなら省略する
 * @returns GraphQL クライアント
 */
function createGithubClient(pat: string, clock?: ServerClock): GithubGraphqlClient {
  return graphql.defaults({
    headers: {
      authorization: `bearer ${pat}`,
    },
    request: {
      fetch: async (url: string, init?: RequestInit) => {
        const response = await fetch(url, init);
        clock?.observe(response.headers.get('date'), Date.now());
        return response;
      },
    },
  });
}

/**
 * search(type: ISSUE) を実行し、PR / Issue ノード一覧を取得する。
 * @param client GraphQL クライアント
 * @param repoQuery search API 用クエリ
 * @param target 検索対象の種別
 * @returns 取得したノード一覧
 */
async function searchIssuesAndPullRequests(
  client: GithubGraphqlClient,
  repoQuery: string,
  target: WatchSearchTarget,
): Promise<IssueOrPullRequestNode[]> {
  const searchResult = await client<{
    search?: { issueCount?: number; nodes?: IssueOrPullRequestNode[] };
  }>(WATCH_ISSUES_AND_PRS_QUERY, {
    repoQuery,
  });
  debugLog('WatchIssuesAndPRs result', {
    target,
    repoQuery,
    issueCount: searchResult.search?.issueCount ?? 0,
    nodeCount: Array.isArray(searchResult.search?.nodes) ? searchResult.search.nodes.length : 0,
  });

  return (searchResult.search?.nodes ?? []) as IssueOrPullRequestNode[];
}

/**
 * `nodes(ids:)` を実行する。
 *
 * 削除された項目があると GitHub は `errors` を付けて応答し、クライアントは例外を投げる。
 * 項目ごとのエラーだけなら、取得できた分を使って続ける。
 * @param client GraphQL クライアント
 * @param query 実行するクエリ
 * @param variables クエリの変数
 * @returns 取得した項目 (取得できなければ null) と、存在しない以外の理由で一部または全部を取得できなかった位置とその理由の一覧
 */
async function queryNodes<T>(
  client: GithubGraphqlClient,
  query: string,
  variables: Record<string, string[]>,
): Promise<{ nodes: (T | null)[]; failures: { index: number; type?: string }[] }> {
  try {
    const result = await client<{ nodes?: (T | null)[] }>(query, variables);
    return { nodes: result.nodes ?? [], failures: [] };
  } catch (error) {
    const { data, errors } = (error ?? {}) as {
      data?: { nodes?: (T | null)[] | null } | null;
      errors?: { type?: string; path?: (string | number)[] }[];
    };
    const isPartial =
      Array.isArray(data?.nodes) &&
      Array.isArray(errors) &&
      errors.every(({ path }) => path?.[0] === 'nodes' && typeof path[1] === 'number');
    if (!isPartial) {
      throw error;
    }

    debugLog('nodes query partially failed', sanitizeError(error));
    const failures = errors
      .filter(({ type }) => type !== 'NOT_FOUND')
      .map(({ type, path }) => ({ index: path?.[1] as number, type }));
    return { nodes: data?.nodes ?? [], failures };
  }
}

/**
 * 外部例外をユーザー向けの短いエラーメッセージへ変換する。
 * @param error 捕捉した例外
 * @returns 表示用エラーメッセージ
 */
export function toErrorMessage(error: unknown): string {
  const sanitized = sanitizeError(error);
  if (sanitized && typeof sanitized === 'object' && 'message' in sanitized && typeof sanitized.message === 'string') {
    return sanitized.message;
  }

  return '更新に失敗しました。';
}

/**
 * 永続化されているランタイム状態をメモリへ読み戻す。
 * @param localState 監視サイクル冒頭で読み込んだ local storage の内容
 */
function hydrateRuntimeState(localState: LocalRuntimeStorage) {
  updateRuntimeState({
    lastCheckedAt: localState.lastCheckedAt,
    viewerLogin: localState.viewerLogin,
    viewerLoginPatKey: localState.viewerLoginPatKey,
  });
}

/**
 * 不足している設定項目をユーザー向けエラーメッセージへ整形する。
 * @param syncSettings sync storage から読んだ設定
 * @param pat 復号済み PAT
 * @returns 不足理由をつないだエラーメッセージ
 */
function getIncompleteSettingsError(syncSettings: SyncSettings, pat: string | null): string {
  const reasons: string[] = [];

  if (!pat) {
    reasons.push('PAT が未設定か読み出せません。');
  }
  if (syncSettings.repos.length === 0) {
    reasons.push('監視対象リポジトリが未設定です。');
  }

  return reasons.join(' ');
}

/**
 * sync 設定と復号済み PAT をまとめて読み込み、監視実行用の設定へ整形する。
 *
 * PAT と監視対象リポジトリの検証はこの関数に集約しており、`settings` が非 null なら
 * 呼び出し側は追加の検証をせずにそのまま利用できる。
 * @returns 検証済みの監視設定、または不足理由
 */
async function loadSettings(): Promise<{ settings: WatchSettings | null; errorMessage: string | null }> {
  const syncSettings = await loadSyncSettings();
  const pat = await loadDecryptedPat();

  if (!pat || syncSettings.repos.length === 0) {
    const errorMessage = getIncompleteSettingsError(syncSettings, pat);
    debugLog('load settings failed: incomplete settings', {
      pat: !!pat,
      reposCount: syncSettings.repos.length,
      errorMessage,
    });
    return {
      settings: null,
      errorMessage,
    };
  }

  const repoKeys = new Set(syncSettings.repos.filter(isValidRepo).map(({ owner, name }) => getRepoKey(owner, name)));
  return {
    settings: {
      ...syncSettings,
      repos: syncSettings.repos as NonEmptyRepos,
      workflows: syncSettings.workflows.filter(({ owner, name }) => repoKeys.has(getRepoKey(owner, name))),
      pat,
    },
    errorMessage: null,
  };
}

/**
 * 定期監視が一時停止中かどうかを返す。
 * @returns 一時停止中なら true
 */
export async function isScheduledWatchPaused(): Promise<boolean> {
  const syncSettings = await loadSyncSettings();
  return syncSettings.isWatchPaused;
}

/**
 * GitHub API から `viewer.login` を取得する。
 *
 * 一度取得した値は runtimeState と local storage にキャッシュし、以降はキャッシュを返す。
 * @param client GraphQL クライアント
 * @param pat GitHub Personal Access Token
 * @param localState 監視サイクル冒頭で読み込んだ local storage の内容
 * @returns ログイン中ユーザーのログイン ID
 */
async function ensureViewerLogin(
  client: GithubGraphqlClient,
  pat: string,
  localState: LocalRuntimeStorage,
): Promise<string> {
  const patCacheKey = await buildPatCacheKey(pat);
  const cachedViewerLogin = getRuntimeState().viewerLogin;
  if (cachedViewerLogin && getRuntimeState().viewerLoginPatKey === patCacheKey) {
    return cachedViewerLogin;
  }

  if (localState.viewerLogin && localState.viewerLoginPatKey === patCacheKey) {
    updateRuntimeState({
      viewerLogin: localState.viewerLogin,
      viewerLoginPatKey: localState.viewerLoginPatKey,
    });
    return localState.viewerLogin;
  }

  const result = await client<{ viewer: { login: string } }>(GET_VIEWER_QUERY);
  updateRuntimeState({
    viewerLogin: result.viewer.login,
    viewerLoginPatKey: patCacheKey,
  });
  await withStoreLock(async () => {
    // 問い合わせている間に PAT が削除または変更されていれば、残さない
    if ((await loadDecryptedPat()) === pat) {
      await saveLocalRuntimeStorage({ viewerLogin: result.viewer.login, viewerLoginPatKey: patCacheKey });
    }
  });
  return result.viewer.login;
}

/**
 * 通知元 node の open/closed と approved などの状態を取得する。
 *
 * 削除された項目は open に含めず、close した項目と同じように扱う。
 * @param client GraphQL クライアント
 * @param nodeIds 状態を確認する node ID 一覧
 * @returns 最新 API 結果に基づく open node ID 集合と approved などの対応表
 */
async function fetchLatestNotificationStatus(
  client: GithubGraphqlClient,
  nodeIds: string[],
): Promise<LatestNotificationStatus> {
  const status: LatestNotificationStatus = {
    openNodeIds: new Set(),
    unresolvedNodeIds: new Set(),
    isApprovedByNodeId: new Map(),
    isChangesRequestedByNodeId: new Map(),
    isDraftByNodeId: new Map(),
    commentCountByNodeId: new Map(),
  };

  for (let index = 0; index < nodeIds.length; index += NOTIFICATION_STATUS_CHUNK_SIZE) {
    const chunk = nodeIds.slice(index, index + NOTIFICATION_STATUS_CHUNK_SIZE);
    const { nodes, failures } = await queryNodes<NotificationStatusNode>(client, WATCH_NOTIFICATION_STATUS_QUERY, {
      nodeIds: chunk,
    });

    for (const [nodeIndex, node] of nodes.entries()) {
      // 一部の値だけを取得できなかった項目も、取得できた値と見分けられないので、前回の状態を残す
      if (failures.some(({ index: failedIndex }) => failedIndex === nodeIndex)) {
        status.unresolvedNodeIds.add(chunk[nodeIndex]);
        continue;
      }
      if (
        (node?.__typename !== 'Issue' && node?.__typename !== 'PullRequest') ||
        typeof node.id !== 'string' ||
        node.id.length === 0
      ) {
        continue;
      }
      if (node.closed === false) {
        status.openNodeIds.add(node.id);
      }
      if (node.__typename === 'PullRequest') {
        // 承認取り消しも反映するため true/false を必ず確定させる
        status.isApprovedByNodeId.set(node.id, node.reviewDecision === 'APPROVED');
        // approved と排他になるよう変更要求も true/false を必ず確定させる
        status.isChangesRequestedByNodeId.set(node.id, node.reviewDecision === 'CHANGES_REQUESTED');
        // ドラフト解除/付与も反映するため true/false を必ず確定させる
        status.isDraftByNodeId.set(node.id, node.isDraft === true);
      }
      status.commentCountByNodeId.set(node.id, computeCommentCount(node as IssueOrPullRequestNode));
    }
  }

  return status;
}

/**
 * 今日の0時の Date オブジェクトを返す。
 * @returns 今日の0時の Date
 */
const getTodayMidnight = () => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
};

/**
 * 監視の基準となる前回チェック時刻を求める。
 *
 * 初回実行など前回時刻が無い場合は今日の 0 時を基準にする。
 * @returns 秒精度の UTC ISO8601 文字列
 */
function resolveLastCheckedAt(): string {
  const { lastCheckedAt } = getRuntimeState();
  return lastCheckedAt ? toUtcIsoSeconds(new Date(lastCheckedAt)) : toUtcIsoSeconds(getTodayMidnight());
}

/**
 * 前回チェック時刻以降に更新された PR / Issue を検索して取得する。
 * @param client GraphQL クライアント
 * @param repos 監視対象リポジトリ一覧
 * @param lastCheckedAt 前回監視時刻
 * @returns PR と Issue を結合したノード一覧
 */
async function fetchUpdatedIssuesAndPullRequests(
  client: GithubGraphqlClient,
  repos: WatchTargetRepo[],
  lastCheckedAt: string,
): Promise<IssueOrPullRequestNode[]> {
  const pullRequestQuery = buildRepoQuery(repos, lastCheckedAt, 'pull_request');
  const issueQuery = buildRepoQuery(repos, lastCheckedAt, 'issue');
  debugLog('watch cycle search queries', { pullRequestQuery, issueQuery });

  const [pullRequests, issues] = await Promise.all([
    searchIssuesAndPullRequests(client, pullRequestQuery, 'pull_request'),
    searchIssuesAndPullRequests(client, issueQuery, 'issue'),
  ]);

  return [...pullRequests, ...issues];
}

/**
 * 自分へのメンションを含む未解決レビュー スレッドの新規コメントを検知する。
 *
 * 一時的な理由で調べられない PR があれば、次のサイクルで調べ直せるよう例外を投げる。
 * 権限がない PR は、待っても調べられないので飛ばす。
 * @param client GraphQL クライアント
 * @param notifications 種別判定済みの通知一覧
 * @param issuesAndPrs 検索で取得した項目一覧
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @returns `thread` 種別を反映した通知一覧
 */
async function detectThreadNotifications(
  client: GithubGraphqlClient,
  notifications: StoredNotification[],
  issuesAndPrs: IssueOrPullRequestNode[],
  lastCheckedAt: string,
  viewerLogin: string,
): Promise<StoredNotification[]> {
  const updatedPullRequestIds = getUpdatedPullRequestIds(issuesAndPrs, lastCheckedAt);
  if (updatedPullRequestIds.length === 0) {
    return notifications;
  }

  const { nodes, failures } = await queryNodes<PullRequestReviewThreadsNode>(client, WATCH_REVIEW_THREADS_QUERY, {
    prIds: updatedPullRequestIds,
  });
  debugLog('WatchReviewThreads result', { nodes, failures });
  if (failures.some(({ type }) => type !== 'FORBIDDEN')) {
    throw new Error('レビュースレッドを取得できませんでした。');
  }

  const pullRequests = nodes.filter((node) => node !== null);
  return applyThreadNotificationKinds(notifications, pullRequests, lastCheckedAt, viewerLogin);
}

/** 監視サイクルが GitHub から取得した、保存する前の結果。 */
type WatchCycleOutcome = {
  detectedNotifications: StoredNotification[];
  /** 監視対象ワークフローごとの取得結果。キーは {@link getWorkflowKey}。 */
  workflowResults: Map<string, PromiseSettledResult<WorkflowRunResult | null>>;
  lastCheckedAt: string;
  processedUpdates: Record<string, string>;
};

/**
 * 検知した通知を保存済み状態と統合し、最新ステータスを反映して保存する。
 *
 * 通知と基準時刻は 1 回の書き込みで保存する。保存に失敗すれば基準時刻も進まないので、次のサイクルで検知し直す。
 * @param client GraphQL クライアント
 * @param settings サイクルの開始時に読んだ設定
 * @param outcome GitHub から取得した結果
 */
async function persistWatchCycle(
  client: GithubGraphqlClient,
  settings: WatchSettings,
  { detectedNotifications, workflowResults, lastCheckedAt, processedUpdates }: WatchCycleOutcome,
): Promise<void> {
  const { notifications: storedNotifications } = await loadLocalRuntimeStorage();
  const statusNodeIds = new Set(
    [...storedNotifications, ...detectedNotifications].map(({ sourceNodeId }) => sourceNodeId).filter(Boolean),
  );
  const latestStatus = await fetchLatestNotificationStatus(client, [...statusNodeIds]);

  // 通信している間に popup や設定画面が変えた状態を消さないよう、最新の状態と設定に対して統合する
  await updateNotificationStore((state, currentSettings) => {
    const reconciled = reconcileNotificationState(
      state.notifications,
      state.readNotificationIds,
      detectedNotifications,
    );
    const unresolvedNodeIds = new Set([
      ...latestStatus.unresolvedNodeIds,
      ...reconciled.notifications.map(({ sourceNodeId }) => sourceNodeId).filter((id) => id && !statusNodeIds.has(id)),
    ]);
    const notifications = (currentSettings.autoRemoveClosed ? removeClosedNotifications : applyLatestResultStatus)(
      reconciled.notifications,
      { ...latestStatus, unresolvedNodeIds },
    );
    const previousRuns = new Map(
      state.workflowRuns.map((run) => [getWorkflowKey(run.owner, run.repo, run.workflowId), run]),
    );
    const workflowRuns = settings.workflows.flatMap((workflow) => {
      const key = getWorkflowKey(workflow.owner, workflow.name, workflow.workflowId);
      const result = workflowResults.get(key);
      // 取得できなかったワークフローは前回の結果を残す
      const run = result?.status === 'fulfilled' ? result.value : previousRuns.get(key);
      return run ? [run] : [];
    });

    return {
      readNotificationIds: reconciled.readNotificationIds,
      ...excludeUnwatched({ notifications, workflowRuns }, settings, currentSettings),
      lastCheckedAt,
      processedUpdates,
    };
  });
}

/**
 * 監視対象から外されたリポジトリとワークフローの記録を取り除く。
 *
 * リポジトリの改名で通知の名前が設定と違うことがあるため、設定にないものをすべて除くのではなく、
 * 設定から外されたものだけを除く。
 * @param state 通知と実行結果
 * @param before 変更前の監視対象
 * @param after 変更後の監視対象
 * @returns 外された分を除いた通知と実行結果
 */
function excludeUnwatched(
  state: Pick<LocalRuntimeStorage, 'notifications' | 'workflowRuns'>,
  before: WatchTargets,
  after: WatchTargets,
): Pick<LocalRuntimeStorage, 'notifications' | 'workflowRuns'> {
  const removedRepoKeys = listRemovedKeys(before.repos, after.repos, (repo) => getRepoKey(repo.owner, repo.name));
  const removedWorkflowKeys = listRemovedKeys(before.workflows, after.workflows, (workflow) =>
    getWorkflowKey(workflow.owner, workflow.name, workflow.workflowId),
  );

  return {
    notifications: state.notifications.filter(({ owner, repo }) => !removedRepoKeys.has(getRepoKey(owner, repo))),
    workflowRuns: state.workflowRuns.filter(
      ({ owner, repo, workflowId }) =>
        !removedRepoKeys.has(getRepoKey(owner, repo)) &&
        !removedWorkflowKeys.has(getWorkflowKey(owner, repo, workflowId)),
    ),
  };
}

type WatchTargets = Pick<SyncSettings, 'repos' | 'workflows'>;

/**
 * 変更前にあり、変更後にないもののキーを返す。
 * @param before 変更前の一覧
 * @param after 変更後の一覧
 * @param toKey 比較用のキーを返す関数
 * @returns 取り除かれたもののキー
 */
function listRemovedKeys<T>(before: T[], after: T[], toKey: (item: T) => string): Set<string> {
  const remainingKeys = new Set(after.map(toKey));
  return new Set(before.map(toKey).filter((key) => !remainingKeys.has(key)));
}

/**
 * 設定の変更で監視対象から外されたものの記録を取り除き、バッジ数を新しい設定で計算し直す。
 * @param before 変更前の監視対象
 * @param after 変更後の監視対象
 */
export async function applySettingsChange(before: WatchTargets, after: WatchTargets): Promise<void> {
  await updateNotificationStore((state) => excludeUnwatched(state, before, after));
}

/**
 * 監視サイクル本体。
 *
 * 1. 設定読み込み
 * 2. PR / Issue の検索
 * 3. 新規作成または更新 / メンション / Assignee コメント / レビュースレッドコメントの検知
 * 4. 通知ストア、バッジ、`lastCheckedAt` の更新
 */
async function runWatchCycle(): Promise<WatchCycleResult> {
  const { settings, errorMessage } = await loadSettings();
  if (!settings) {
    debugLog('watch cycle skipped: settings are incomplete');
    return {
      status: 'skipped',
      errorMessage: errorMessage ?? '設定が不足しているため更新できません。',
    };
  }

  // 通信前の状態で足りる用途 (lastCheckedAt / viewer キャッシュ) は冒頭の 1 回だけ読み込む
  const localState = await loadLocalRuntimeStorage();
  hydrateRuntimeState(localState);

  const client = createGithubClient(settings.pat);
  const lastCheckedAt = resolveLastCheckedAt();
  const viewerLogin = await ensureViewerLogin(client, settings.pat, localState);
  debugLog('watch cycle started', {
    repoCount: settings.repos.length,
    lastCheckedAt,
    viewerLogin,
  });

  // 検索の後に起きた更新を次のサイクルで拾えるよう、通信の前に測る
  const searchStartedAt = Date.now();
  // 測った後に端末の時計が直されると、ずれは古くなる。検索の応答だけで測る
  const clock = createServerClock();
  const searchClient = createGithubClient(settings.pat, clock);
  const [searchedNodes, workflowResults] = await Promise.all([
    fetchUpdatedIssuesAndPullRequests(searchClient, settings.repos, lastCheckedAt),
    Promise.allSettled(settings.workflows.map((workflow) => fetchLatestWorkflowRun(workflow, settings.pat))),
  ]);
  for (const result of workflowResults) {
    if (result.status === 'rejected') {
      debugLog('workflow run fetch failed', { message: toErrorMessage(result.reason) });
    }
  }
  const searchedAt = clock.toServerTime(searchStartedAt);
  const nextLastCheckedAt = resolveNextLastCheckedAt(lastCheckedAt, searchedAt);

  // 基準時刻をリセットした後は、反映済みの更新も含めて調べ直す
  const issuesAndPrs = localState.lastCheckedAt
    ? excludeProcessedUpdates(searchedNodes, localState.processedUpdates)
    : searchedNodes;
  const detectedAt = toUtcIsoSeconds(new Date());
  const collectedNotifications = collectNotifications(issuesAndPrs, lastCheckedAt, viewerLogin, detectedAt);
  const notificationsWithThreads = await detectThreadNotifications(
    client,
    collectedNotifications,
    issuesAndPrs,
    lastCheckedAt,
    viewerLogin,
  );
  // 更新属性がないものは除外
  const detectedNotifications = notificationsWithThreads.filter(
    (notification) => (notification.kinds?.length ?? 0) > 0,
  );

  await persistWatchCycle(client, settings, {
    detectedNotifications,
    workflowResults: new Map(
      settings.workflows.map((workflow, index) => [
        getWorkflowKey(workflow.owner, workflow.name, workflow.workflowId),
        workflowResults[index],
      ]),
    ),
    lastCheckedAt: nextLastCheckedAt,
    processedUpdates: collectProcessedUpdates(searchedNodes, nextLastCheckedAt, searchedAt),
  });

  debugLog('watch cycle completed', { detectedAt, nextLastCheckedAt });
  return {
    status: 'completed',
  };
}

/** 実行中の監視サイクル。多重起動を避けるため runWatchCycleOnce からのみ更新する。 */
let runningWatchCycle: Promise<WatchCycleResult> | null = null;

/**
 * 同時実行を避けながら監視サイクルを 1 回だけ走らせる。
 * @returns 実行中または完了した監視サイクルの Promise
 */
export function runWatchCycleOnce(): Promise<WatchCycleResult> {
  if (!runningWatchCycle) {
    runningWatchCycle = runWatchCycle().finally(() => {
      runningWatchCycle = null;
    });
  }

  return runningWatchCycle;
}

/**
 * 設定された監視間隔でアラームを再設定する。
 *
 * sync storage の設定を読み込み、`chrome.alarms` に周期アラームを登録し直す。
 */
export function setupAlarms() {
  loadSyncSettings().then((settings) => {
    const periodInMinutes = Math.max(MIN_INTERVAL_MINUTES, settings.intervalMinutes);

    chrome.alarms.clear(WATCH_ALARM_NAME, () => {
      chrome.alarms.create(WATCH_ALARM_NAME, {
        periodInMinutes,
      });
    });
  });
}

/**
 * 起動時にストレージ上のバッジ数を復元する。
 *
 * 拡張機能の読み込み時だけ期限切れ通知を取り除き、滞留を防ぐ。
 */
export async function restoreBadge(): Promise<void> {
  await updateNotificationStore((state, settings) => ({
    notifications: settings.autoRemoveExpired
      ? removeExpiredNotifications(state.notifications, new Date(), settings.expiredRetentionDays)
      : state.notifications,
  }));
}
