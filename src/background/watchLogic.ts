import type { NotificationKind, StoredNotification } from '../shared/notifications';
import type { WatchTargetRepo } from '../shared/repositories';

export type WatchSearchTarget = 'pull_request' | 'issue';

/** 最新 API 結果から得た通知元 node の状態。 */
export type LatestNotificationStatus = {
  /** open 扱いの node ID 集合。 */
  openNodeIds: Set<string>;
  /** 権限不足などで open か close か分からなかった node ID 集合。 */
  unresolvedNodeIds: Set<string>;
  /** PullRequest node ID -> approved 状態の対応表。 */
  isApprovedByNodeId: Map<string, boolean>;
  /** PullRequest node ID -> changes requested 状態の対応表。 */
  isChangesRequestedByNodeId: Map<string, boolean>;
  /** PullRequest node ID -> draft 状態の対応表。 */
  isDraftByNodeId: Map<string, boolean>;
  /** Issue / PullRequest node ID -> コメント数の対応表。 */
  commentCountByNodeId: Map<string, number>;
};

type GithubActor = {
  login: string | null;
};

type GithubComment = {
  id?: string | null;
  body?: string | null;
  url?: string | null;
  author?: GithubActor | null;
  createdAt: string;
  updatedAt?: string | null;
};

type GithubAssigneeConnection = {
  nodes?: GithubActor[];
};

type GithubRepositoryRef = {
  name: string;
  owner?: GithubActor | null;
};

export type IssueOrPullRequestNode = {
  __typename: 'Issue' | 'PullRequest';
  id?: string | null;
  isDraft?: boolean | null;
  reviewDecision?: string | null;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  repository: GithubRepositoryRef;
  assignees?: GithubAssigneeConnection | null;
  body?: string | null;
  comments?: {
    totalCount?: number | null;
    nodes?: GithubComment[];
  } | null;
  reviewThreads?: {
    nodes?: {
      comments?: {
        totalCount?: number | null;
        nodes?: GithubComment[];
      } | null;
    }[];
  } | null;
};

export type ReviewThreadNode = {
  id: string;
  isResolved: boolean;
  comments?: {
    totalCount?: number | null;
    nodes?: GithubComment[];
  } | null;
};

export type PullRequestReviewThreadsNode = {
  __typename?: 'PullRequest';
  id?: string | null;
  number: number;
  title: string;
  url: string;
  repository: GithubRepositoryRef;
  reviewThreads?: {
    nodes?: ReviewThreadNode[];
  } | null;
};

/**
 * Issue / PullRequest のコメント総数を計算する。
 * PullRequest は Issue コメントとレビューコメントを合算する。
 * @param node 対象 node
 * @returns コメント総数
 */
export function computeCommentCount(node: IssueOrPullRequestNode): number {
  const issueCommentCount = node.comments?.totalCount ?? 0;
  if (node.__typename !== 'PullRequest') {
    return issueCommentCount;
  }

  const reviewCommentCount = (node.reviewThreads?.nodes ?? []).reduce(
    (total, thread) => total + (thread.comments?.totalCount ?? 0),
    0,
  );
  return issueCommentCount + reviewCommentCount;
}

/**
 * Issue / PullRequest のコメントのうち `createdAt` が最大のものの URL を返す。
 *
 * PullRequest は Issue コメントとレビューコメントをあわせて判定する。
 * 取得順に依存しないよう `createdAt` の最大値で判定する。
 * @param node 対象 node
 * @returns 最新コメントの URL、コメントが無い場合や URL が無い場合は undefined
 */
export function pickLatestCommentUrl(node: IssueOrPullRequestNode): string | undefined {
  const reviewComments = (node.reviewThreads?.nodes ?? []).flatMap((thread) => thread.comments?.nodes ?? []);
  const comments = [...(node.comments?.nodes ?? []), ...reviewComments];
  let latest: GithubComment | undefined;

  for (const comment of comments) {
    if (!latest || new Date(comment.createdAt).getTime() > new Date(latest.createdAt).getTime()) {
      latest = comment;
    }
  }

  return latest?.url ?? undefined;
}

/**
 * 2 つの日時を比較し、value が baseIso より後なら true を返す。
 * @param value 比較対象の日時
 * @param baseIso 基準日時
 * @returns value が基準日時より後かどうか
 */
function isDateAfter(value: string | null | undefined, baseIso: string): boolean {
  if (!value) {
    return false;
  }

  return new Date(value).getTime() > new Date(baseIso).getTime();
}

/**
 * 本文中に対象ユーザーへのメンションが含まれるか判定する。
 * @param text 判定対象の本文
 * @param viewerLogin ログイン名
 * @returns `@viewerLogin` がひとまとまりで現れる場合は true。`@viewerLogin2` などの別の名前は含めない
 */
function includesMention(text: string | null | undefined, viewerLogin: string): boolean {
  if (!text) {
    return false;
  }

  const escapedLogin = viewerLogin.replace(/[^A-Za-z0-9_-]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_-])@${escapedLogin}(?![A-Za-z0-9_-])`, 'i').test(text);
}

/**
 * 監視対象リポジトリと種別に応じて search API 用クエリを組み立てる。
 * @param repos 監視対象リポジトリ一覧
 * @param lastCheckedAt 前回監視時刻
 * @param target 検索対象の種別
 * @returns GitHub search API に渡すクエリ文字列
 */
export function buildRepoQuery(repos: WatchTargetRepo[], lastCheckedAt: string, target: WatchSearchTarget): string {
  const repoPart = repos.length === 0 ? '' : repos.map((repo) => `repo:${repo.owner}/${repo.name}`).join(' ');
  const statePart = target === 'pull_request' ? 'is:pr is:open' : 'is:issue state:open';
  const conditionPart = `updated:>${lastCheckedAt}`; // ここでは先頭の説明しか検知できない。追加コメントは対象外。

  return [repoPart, statePart, conditionPart].filter(Boolean).join(' ');
}

/**
 * 新規作成通知の候補かどうかを判定する。
 * @param node 判定対象の Issue / Pull Request
 * @param lastCheckedAt 前回監視時刻
 * @returns 作成日時が前回監視時刻より後なら true
 */
export function isNewNotificationCandidate(node: IssueOrPullRequestNode, lastCheckedAt: string): boolean {
  return isDateAfter(node.createdAt, lastCheckedAt);
}

/**
 * 既存項目が前回監視後に更新された通知候補かどうかを判定する。
 * @param node 判定対象の Issue / Pull Request
 * @param lastCheckedAt 前回監視時刻
 * @returns 作成済み項目が前回監視後に更新されていれば true
 */
export function isUpdatedNotificationCandidate(node: IssueOrPullRequestNode, lastCheckedAt: string): boolean {
  return !isDateAfter(node.createdAt, lastCheckedAt) && isDateAfter(node.updatedAt, lastCheckedAt);
}

/**
 * assignee に含まれる項目へ新規コメントが付いたか判定する。
 * @param node 判定対象の Issue / Pull Request
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @returns assignee 対象で新しいコメントがあれば true
 */
export function hasAssigneeCommentNotification(
  node: IssueOrPullRequestNode,
  lastCheckedAt: string,
  viewerLogin: string,
): boolean {
  const hasAssignee = node.assignees?.nodes?.some((assignee) => assignee.login === viewerLogin) ?? false;

  if (!hasAssignee) {
    return false;
  }

  return (
    node.comments?.nodes?.some((comment) => isDateAfter(comment.updatedAt ?? comment.createdAt, lastCheckedAt)) ?? false
  );
}

/**
 * 本文またはコメントに自分宛メンションが追加されたか判定する。
 * @param node 判定対象の Issue / Pull Request
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @returns 新しいメンションがあれば true
 */
export function hasMentionNotification(
  node: IssueOrPullRequestNode,
  lastCheckedAt: string,
  viewerLogin: string,
): boolean {
  const hasMentionInBody = includesMention(node.body, viewerLogin);
  const hasRecentBodyMention = hasMentionInBody && isDateAfter(node.createdAt, lastCheckedAt);
  const hasRecentCommentMention =
    node.comments?.nodes?.some(
      (comment) =>
        includesMention(comment.body, viewerLogin) &&
        isDateAfter(comment.updatedAt ?? comment.createdAt, lastCheckedAt),
    ) ?? false;

  return hasRecentBodyMention || hasRecentCommentMention;
}

/**
 * review thread 追加取得のために更新済み PR の node ID を抽出する。
 * @param nodes search API で取得した項目一覧
 * @param lastCheckedAt 前回監視時刻
 * @returns 更新済み Pull Request の node ID 一覧
 */
export function getUpdatedPullRequestIds(nodes: IssueOrPullRequestNode[], lastCheckedAt: string): string[] {
  return nodes
    .filter(
      (node) => node.__typename === 'PullRequest' && Boolean(node.id) && isDateAfter(node.updatedAt, lastCheckedAt),
    )
    .map((node) => node.id as string);
}

/**
 * 自分への過去メンションを含む未解決レビュー スレッドに新規コメントがあるか判定する。
 * @param pr reviewThreads を含む Pull Request
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @returns 条件を満たすスレッドが 1 つでもあれば true
 */
export function hasMentionThreadNotification(
  pr: PullRequestReviewThreadsNode,
  lastCheckedAt: string,
  viewerLogin: string,
): boolean {
  const threads = pr.reviewThreads?.nodes ?? [];

  return threads.some((thread) => {
    if (thread.isResolved) {
      return false;
    }

    const comments = thread.comments?.nodes ?? [];
    if (comments.length === 0) {
      return false;
    }

    const hadMentionBefore = comments.some(
      (comment) => !isDateAfter(comment.createdAt, lastCheckedAt) && includesMention(comment.body, viewerLogin),
    );
    const hasNewCommentAfter = comments.some((comment) => isDateAfter(comment.createdAt, lastCheckedAt));

    return hadMentionBefore && hasNewCommentAfter;
  });
}

/**
 * GraphQL ノードを popup / storage 共通の通知データへ正規化する。
 * @param node 通知元の Issue / Pull Request / review thread 付き PR
 * @param kinds 通知の種別一覧
 * @param detectedAt 検知時刻
 * @param viewerLogin ログイン名 (Issue の assignee 判定に使う)
 * @returns 保存用通知データ、生成できない場合は null
 */
export function toStoredNotification(
  node: IssueOrPullRequestNode | PullRequestReviewThreadsNode,
  kinds: NotificationKind[],
  detectedAt: string,
  viewerLogin?: string,
): StoredNotification | null {
  if (!node.repository) {
    return null;
  }

  const owner = node.repository.owner?.login ?? '';
  const repo = node.repository.name ?? '';
  const nodeId = node.id ?? `${owner}/${repo}#${node.number}`;

  return {
    id: nodeId,
    kinds: kinds,
    sourceNodeId: nodeId,
    isPullRequest: node.__typename === 'PullRequest',
    ...(node.__typename === 'PullRequest'
      ? {
          isDraft: Boolean((node as IssueOrPullRequestNode).isDraft),
          // 承認取り消しを反映するため true/false を必ず確定させる
          isApproved: (node as IssueOrPullRequestNode).reviewDecision === 'APPROVED',
          // approved と排他になるよう変更要求も true/false を必ず確定させる
          isChangesRequested: (node as IssueOrPullRequestNode).reviewDecision === 'CHANGES_REQUESTED',
        }
      : {
          isViewerAssignee:
            (node as IssueOrPullRequestNode).assignees?.nodes?.some((assignee) => assignee.login === viewerLogin) ??
            false,
        }),
    owner,
    repo,
    number: typeof node.number === 'number' ? node.number : 0,
    title: node.title ?? '',
    url: node.url ?? '',
    detectedAt,
    commentCount: computeCommentCount(node as IssueOrPullRequestNode),
    latestCommentUrl: pickLatestCommentUrl(node as IssueOrPullRequestNode),
    isPresentInLatestResult: true,
  };
}

/**
 * 検知した種別一覧から、実際に通知へ付与する種別を決定する。
 *
 * `new` は「前回監視以降に作成された」ことを表し、`updated` は「作成済み項目が更新された」ことを表す。
 * 両方が立つのは判定の境界ケースのみで、その場合はより新しい事象である `updated` を優先し、
 * 同一項目に「新規」と「更新」の 2 つのラベルが並ぶことを避ける。
 * @param kinds 検知した種別一覧
 * @returns 通知へ付与する種別一覧
 */
export function resolveNotificationKinds(kinds: NotificationKind[]): NotificationKind[] {
  if (!kinds.includes('updated')) {
    return kinds;
  }

  return kinds.filter((kind) => kind !== 'new');
}

/**
 * 検索結果の Issue / Pull Request から保存用通知一覧を組み立てる。
 *
 * 種別を 1 件も検知できなかった項目は結果に含めない。
 * @param nodes search API で取得した項目一覧
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @param detectedAt 検知時刻
 * @returns 種別付きの保存用通知一覧
 */
export function collectNotifications(
  nodes: IssueOrPullRequestNode[],
  lastCheckedAt: string,
  viewerLogin: string,
  detectedAt: string,
): StoredNotification[] {
  const collected: StoredNotification[] = [];

  for (const node of nodes) {
    const kinds: NotificationKind[] = [];
    if (isNewNotificationCandidate(node, lastCheckedAt)) {
      kinds.push('new');
    }
    if (isUpdatedNotificationCandidate(node, lastCheckedAt)) {
      kinds.push('updated');
    }
    if (hasMentionNotification(node, lastCheckedAt, viewerLogin)) {
      kinds.push('mention');
    }
    if (hasAssigneeCommentNotification(node, lastCheckedAt, viewerLogin)) {
      kinds.push('assignee');
    }

    const storedNotification = toStoredNotification(node, resolveNotificationKinds(kinds), detectedAt, viewerLogin);
    if (storedNotification) {
      collected.push(storedNotification);
    }
  }

  return collected;
}

/**
 * レビュースレッドの新規コメントを検知し、対応する通知へ `thread` 種別を付与する。
 * @param notifications 種別判定済みの通知一覧
 * @param pullRequests reviewThreads を含む Pull Request 一覧
 * @param lastCheckedAt 前回監視時刻
 * @param viewerLogin ログイン名
 * @returns `thread` 種別を反映した通知一覧
 */
export function applyThreadNotificationKinds(
  notifications: StoredNotification[],
  pullRequests: PullRequestReviewThreadsNode[],
  lastCheckedAt: string,
  viewerLogin: string,
): StoredNotification[] {
  const threadNodeIds = new Set(
    pullRequests
      .filter((pullRequest) => hasMentionThreadNotification(pullRequest, lastCheckedAt, viewerLogin))
      .map((pullRequest) => pullRequest.id)
      .filter((nodeId): nodeId is string => Boolean(nodeId)),
  );

  if (threadNodeIds.size === 0) {
    return notifications;
  }

  return notifications.map((notification) =>
    notification.sourceNodeId && threadNodeIds.has(notification.sourceNodeId)
      ? { ...notification, kinds: [...(notification.kinds ?? []), 'thread' as NotificationKind] }
      : notification,
  );
}

/**
 * 最新 API 結果に基づき、通知ごとの表示状態と approved 状態を更新する。
 * @param notifications 保存済み通知一覧
 * @param latestStatus 最新 API 結果に基づく open node ID 集合と approved 対応表
 * @returns 表示状態と approved 状態を反映した通知一覧
 */
export function applyLatestResultStatus(
  notifications: StoredNotification[],
  latestStatus: LatestNotificationStatus,
): StoredNotification[] {
  const {
    openNodeIds,
    unresolvedNodeIds,
    isApprovedByNodeId,
    isChangesRequestedByNodeId,
    isDraftByNodeId,
    commentCountByNodeId,
  } = latestStatus;
  return notifications.map((notification) => {
    const hasApprovedInfo = notification.sourceNodeId ? isApprovedByNodeId.has(notification.sourceNodeId) : false;
    const hasChangesRequestedInfo = notification.sourceNodeId
      ? isChangesRequestedByNodeId.has(notification.sourceNodeId)
      : false;
    const hasDraftInfo = notification.sourceNodeId ? isDraftByNodeId.has(notification.sourceNodeId) : false;
    const hasCommentCountInfo = notification.sourceNodeId ? commentCountByNodeId.has(notification.sourceNodeId) : false;
    return {
      ...notification,
      ...(unresolvedNodeIds.has(notification.sourceNodeId)
        ? {}
        : {
            isPresentInLatestResult: Boolean(notification.sourceNodeId) && openNodeIds.has(notification.sourceNodeId),
          }),
      ...(hasApprovedInfo ? { isApproved: isApprovedByNodeId.get(notification.sourceNodeId as string) } : {}),
      ...(hasChangesRequestedInfo
        ? { isChangesRequested: isChangesRequestedByNodeId.get(notification.sourceNodeId as string) }
        : {}),
      ...(hasDraftInfo ? { isDraft: isDraftByNodeId.get(notification.sourceNodeId as string) } : {}),
      ...(hasCommentCountInfo ? { commentCount: commentCountByNodeId.get(notification.sourceNodeId as string) } : {}),
    };
  });
}

/**
 * close 済みと判定できた通知を通知一覧から取り除く。
 *
 * 状態を確認できなかった通知と、`sourceNodeId` を持たない通知は除外対象にしない。
 * 残す通知には approved 対応表の値を反映する。
 * @param notifications 保存済み通知一覧
 * @param latestStatus 最新 API 結果に基づく open node ID 集合と approved 対応表
 * @returns close 済み通知を取り除き approved 状態を反映した通知一覧
 */
export function removeClosedNotifications(
  notifications: StoredNotification[],
  latestStatus: LatestNotificationStatus,
): StoredNotification[] {
  const {
    openNodeIds,
    unresolvedNodeIds,
    isApprovedByNodeId,
    isChangesRequestedByNodeId,
    isDraftByNodeId,
    commentCountByNodeId,
  } = latestStatus;
  return notifications
    .filter(({ sourceNodeId }) => !sourceNodeId || openNodeIds.has(sourceNodeId) || unresolvedNodeIds.has(sourceNodeId))
    .map((notification) => {
      const hasApprovedInfo = notification.sourceNodeId ? isApprovedByNodeId.has(notification.sourceNodeId) : false;
      const hasChangesRequestedInfo = notification.sourceNodeId
        ? isChangesRequestedByNodeId.has(notification.sourceNodeId)
        : false;
      const hasDraftInfo = notification.sourceNodeId ? isDraftByNodeId.has(notification.sourceNodeId) : false;
      const hasCommentCountInfo = notification.sourceNodeId
        ? commentCountByNodeId.has(notification.sourceNodeId)
        : false;
      if (!hasApprovedInfo && !hasChangesRequestedInfo && !hasDraftInfo && !hasCommentCountInfo) {
        return notification;
      }
      return {
        ...notification,
        ...(hasApprovedInfo ? { isApproved: isApprovedByNodeId.get(notification.sourceNodeId as string) } : {}),
        ...(hasChangesRequestedInfo
          ? { isChangesRequested: isChangesRequestedByNodeId.get(notification.sourceNodeId as string) }
          : {}),
        ...(hasDraftInfo ? { isDraft: isDraftByNodeId.get(notification.sourceNodeId as string) } : {}),
        ...(hasCommentCountInfo ? { commentCount: commentCountByNodeId.get(notification.sourceNodeId as string) } : {}),
      };
    });
}

/** 続けて行う検索の範囲を重ねる長さ (ミリ秒)。更新が GitHub の検索に反映されるまでの遅れを吸収する。 */
const SEARCH_OVERLAP_MS = 60_000;

/**
 * Date を秒精度の UTC ISO8601 文字列へ変換する。
 * @param value 変換対象の日時
 * @returns ミリ秒を除いた UTC 文字列
 */
export function toUtcIsoSeconds(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * 次の監視サイクルで使う検索の基準時刻を決める。
 *
 * 検索より後に起きた更新が次の検索から漏れないよう、検索した時刻より前にする。
 * @param lastCheckedAt 今回の検索の基準時刻
 * @param searchedAt 検索を送った時刻 (GitHub の時計、ミリ秒)
 * @returns 秒精度の UTC ISO8601 文字列
 */
export function resolveNextLastCheckedAt(lastCheckedAt: string, searchedAt: number): string {
  const next = searchedAt - SEARCH_OVERLAP_MS;
  const current = new Date(lastCheckedAt).getTime();
  // 基準時刻は戻さない。ただし、時計のずれで未来になっている場合は正しい時刻へ直す
  return toUtcIsoSeconds(new Date(current <= searchedAt ? Math.max(current, next) : next));
}

/**
 * 前回のサイクルで通知へ反映済みの更新を検索結果から取り除く。
 * @param nodes search API で取得した項目一覧
 * @param processedUpdates 反映済みの更新 (node ID -> updatedAt)
 * @returns まだ反映していない更新がある項目一覧
 */
export function excludeProcessedUpdates(
  nodes: IssueOrPullRequestNode[],
  processedUpdates: Record<string, string>,
): IssueOrPullRequestNode[] {
  return nodes.filter((node) => !node.id || processedUpdates[node.id] !== node.updatedAt);
}

/**
 * 次の検索にもう一度現れる更新を、反映済みとして記録する。
 *
 * 更新時刻は秒精度なので、検索と同じ秒の更新は、その後に起きた更新と区別できない。
 * 漏らさないことを優先し、記録に含めない。
 * @param nodes search API で取得した項目一覧
 * @param nextLastCheckedAt 次の検索の基準時刻
 * @param searchedAt 検索を送った時刻 (GitHub の時計、ミリ秒)
 * @returns 反映済みの更新 (node ID -> updatedAt)
 */
export function collectProcessedUpdates(
  nodes: IssueOrPullRequestNode[],
  nextLastCheckedAt: string,
  searchedAt: number,
): Record<string, string> {
  const searchedSecond = Math.floor(searchedAt / 1000) * 1000;
  return Object.fromEntries(
    nodes
      .filter((node) => isDateAfter(node.updatedAt, nextLastCheckedAt) && Date.parse(node.updatedAt) < searchedSecond)
      .flatMap((node) => (node.id ? [[node.id, node.updatedAt]] : [])),
  );
}
