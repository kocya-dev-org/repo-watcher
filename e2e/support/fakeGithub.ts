import type { Route } from '@playwright/test';

export type FakeComment = {
  body: string;
  author?: string;
  createdAt: string;
  updatedAt?: string;
  url?: string;
};

export type FakeItem = {
  type: 'Issue' | 'PullRequest';
  id: string;
  /** `owner/name` */
  repo: string;
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  author: string;
  body: string;
  assignees: string[];
  comments: FakeComment[];
  threads: { isResolved: boolean; comments: FakeComment[] }[];
  isDraft: boolean;
  reviewDecision: string | null;
  closed: boolean;
};

export type FakeWorkflow = { id: number; name: string; path: string };
export type FakeRun = { conclusion: string | null; status: string; html_url: string };

/** 拡張が GitHub に送る要求の種類。 */
export type Operation =
  | 'GetViewer'
  | 'SearchPullRequests'
  | 'SearchIssues'
  | 'ReviewThreads'
  | 'Statuses'
  | 'Workflows'
  | 'Runs'
  | 'Release';

export type Call = {
  operation: Operation;
  path: string;
  authorization: string | undefined;
  variables: Record<string, unknown>;
};

type Reply = { status: number; json: unknown };
type Hold = { reached: () => void; released: Promise<void> };

/** 検索 1 回で返る最大件数(spec の SEARCH_LIMIT)。 */
const SEARCH_LIMIT = 100;

/**
 * 拡張が使う範囲だけを再現した GitHub。
 *
 * 検索条件は文字列のまま受け取り、spec の EX-A01 どおりに `items` から選ぶ。
 */
export class FakeGithub {
  viewer = 'kohei';
  items: FakeItem[] = [];
  /** キーは `owner/name`。登録のないリポジトリは 404 になる。 */
  workflows = new Map<string, FakeWorkflow[]>();
  /** キーは workflow ID。登録のないワークフローは実行なしになる。 */
  runs = new Map<number, FakeRun>();
  latestRelease: string | null = null;
  /** GitHub の時計が端末より進んでいる長さ(ミリ秒)。 */
  clockOffset = 0;
  readonly calls: Call[] = [];
  /** 想定していない要求。1 件でもあればテストを失敗させる。 */
  readonly unexpected: string[] = [];

  private readonly failures = new Map<Operation, Reply>();
  private readonly holds = new Map<Operation, Hold>();

  /** 項目を 1 件加える。省略した値には既定値が入る。 */
  add(item: Partial<FakeItem> & Pick<FakeItem, 'type' | 'id' | 'createdAt'>): FakeItem {
    const number = item.number ?? this.items.length + 1;
    const created: FakeItem = {
      repo: 'octo/alpha',
      title: `title of ${item.id}`,
      updatedAt: item.createdAt,
      author: 'someone',
      body: '',
      assignees: [],
      comments: [],
      threads: [],
      isDraft: false,
      reviewDecision: null,
      closed: false,
      ...item,
      number,
    };
    this.items.push(created);
    return created;
  }

  /** 項目を削除する。以後の `nodes(ids:)` では見つからない。 */
  delete(id: string) {
    this.items = this.items.filter((item) => item.id !== id);
  }

  callsOf(operation: Operation): Call[] {
    return this.calls.filter((call) => call.operation === operation);
  }

  /** 指定した要求を、解除するまで失敗させる。 */
  fail(operation: Operation, status: number, json: unknown = { message: 'error' }) {
    this.failures.set(operation, { status, json });
  }

  recover(operation: Operation) {
    this.failures.delete(operation);
  }

  /**
   * 指定した要求への応答を止める。
   * @returns 要求が届くと解決する `reached` と、応答を再開する `release`
   */
  hold(operation: Operation): { reached: Promise<void>; release: () => void } {
    let markReached = () => {};
    let release = () => {};
    const reached = new Promise<void>((resolve) => (markReached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.holds.set(operation, { reached: markReached, released });
    return {
      reached,
      release: () => {
        this.holds.delete(operation);
        release();
      },
    };
  }

  /** Playwright の route に渡す処理。 */
  readonly handle = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname + url.search;
    const body = request.method() === 'POST' ? (request.postDataJSON() as GraphqlBody) : null;
    const operation = this.identify(url, body);

    if (!operation) {
      this.unexpected.push(`${request.method()} ${path} ${body?.query ?? ''}`);
      await route.abort();
      return;
    }

    this.calls.push({
      operation,
      path,
      authorization: request.headers()['authorization'],
      variables: body?.variables ?? {},
    });
    // 応答の内容は、応答を返す時点ではなく要求が届いた時点の状態で決める
    const reply = this.failures.get(operation) ?? this.reply(operation, url, body);
    const hold = this.holds.get(operation);
    if (hold) {
      hold.reached();
      await hold.released;
    }
    // 待っている間にブラウザが閉じられた場合は、応答先がない
    const headers = { date: new Date(Date.now() + this.clockOffset).toUTCString() };
    await route.fulfill({ ...reply, headers }).catch(() => {});
  };

  private identify(url: URL, body: GraphqlBody | null): Operation | null {
    if (url.pathname === '/graphql' && body) {
      if (body.query.includes('query GetViewer')) return 'GetViewer';
      if (body.query.includes('query WatchReviewThreads')) return 'ReviewThreads';
      if (body.query.includes('query WatchNotificationStatuses')) return 'Statuses';
      if (body.query.includes('query WatchIssuesAndPRs')) {
        return / is:pr /.test(String(body.variables?.repoQuery)) ? 'SearchPullRequests' : 'SearchIssues';
      }
      return null;
    }
    if (url.pathname.endsWith('/releases/latest')) return 'Release';
    if (/\/actions\/workflows\/\d+\/runs$/.test(url.pathname)) return 'Runs';
    if (url.pathname.endsWith('/actions/workflows')) return 'Workflows';
    return null;
  }

  private reply(operation: Operation, url: URL, body: GraphqlBody | null): Reply {
    const variables = body?.variables ?? {};
    switch (operation) {
      case 'GetViewer':
        return ok({ data: { viewer: { login: this.viewer } } });
      case 'SearchPullRequests':
      case 'SearchIssues': {
        const hits = this.search(String(variables.repoQuery));
        // カーソルは、次に返す項目の位置
        const start = Number(variables.after ?? 0);
        const end = Math.min(start + SEARCH_LIMIT, hits.length);
        return ok({
          data: {
            search: {
              issueCount: hits.length,
              pageInfo: { hasNextPage: end < hits.length, endCursor: String(end) },
              nodes: hits.slice(start, end).map(toSearchNode),
            },
          },
        });
      }
      case 'ReviewThreads':
        return this.nodesReply(variables.prIds, toThreadsNode);
      case 'Statuses':
        return this.nodesReply(variables.nodeIds, toStatusNode);
      case 'Release':
        return this.latestRelease ? ok({ tag_name: this.latestRelease }) : notFound;
      case 'Workflows': {
        const [, , owner, name] = url.pathname.split('/').map(decodeURIComponent);
        const workflows = this.workflows.get(`${owner}/${name}`);
        return workflows ? ok({ total_count: workflows.length, workflows }) : notFound;
      }
      case 'Runs': {
        const run = this.runs.get(Number(url.pathname.split('/').at(-2)));
        return ok({ total_count: run ? 1 : 0, workflow_runs: run ? [run] : [] });
      }
    }
  }

  private search(query: string): FakeItem[] {
    const terms = query.split(' ');
    const repos = terms.filter((term) => term.startsWith('repo:')).map((term) => term.slice('repo:'.length));
    const type = terms.includes('is:pr') ? 'PullRequest' : 'Issue';
    const since = Date.parse(terms.find((term) => term.startsWith('updated:>'))?.slice('updated:>'.length) ?? '');
    return this.items.filter(
      (item) => item.type === type && repos.includes(item.repo) && !item.closed && Date.parse(item.updatedAt) > since,
    );
  }

  /** `nodes(ids:)` の応答。見つからない ID の位置には null を入れ、errors を付ける(EX-A05)。 */
  private nodesReply(ids: unknown, toNode: (item: FakeItem) => unknown): Reply {
    const errors: { type: string; path: (string | number)[]; message: string }[] = [];
    const nodes = (ids as string[]).map((id, index) => {
      const item = this.items.find((candidate) => candidate.id === id);
      if (item) return toNode(item);
      const message = `Could not resolve to a node with the global id of '${id}'`;
      errors.push({ type: 'NOT_FOUND', path: ['nodes', index], message });
      return null;
    });
    return ok({ data: { nodes }, ...(errors.length > 0 ? { errors } : {}) });
  }
}

type GraphqlBody = { query: string; variables?: Record<string, unknown> };

const ok = (json: unknown): Reply => ({ status: 200, json });
const notFound: Reply = { status: 404, json: { message: 'Not Found' } };

const itemUrl = (item: FakeItem) =>
  `https://github.com/${item.repo}/${item.type === 'Issue' ? 'issues' : 'pull'}/${item.number}`;

const toComments = (item: FakeItem, comments: FakeComment[]) => ({
  totalCount: comments.length,
  nodes: comments.map((comment, index) => ({
    id: `${item.id}-comment-${index}`,
    url: `${itemUrl(item)}#comment-${index}`,
    updatedAt: comment.createdAt,
    ...comment,
    author: { login: comment.author ?? 'someone' },
  })),
});

const toThreads = (item: FakeItem) => ({
  nodes: item.threads.map((thread, index) => ({
    id: `${item.id}-thread-${index}`,
    isResolved: thread.isResolved,
    comments: toComments(item, thread.comments),
  })),
});

const toSearchNode = (item: FakeItem) => {
  const [owner, name] = item.repo.split('/');
  return {
    __typename: item.type,
    id: item.id,
    number: item.number,
    title: item.title,
    url: itemUrl(item),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    repository: { name, owner: { login: owner } },
    author: { login: item.author },
    assignees: { nodes: item.assignees.map((login) => ({ login })) },
    body: item.body,
    comments: toComments(item, item.comments),
    ...(item.type === 'PullRequest'
      ? { isDraft: item.isDraft, reviewDecision: item.reviewDecision, reviewThreads: toThreads(item) }
      : {}),
  };
};

const toThreadsNode = (item: FakeItem) => ({
  __typename: item.type,
  id: item.id,
  reviewThreads: toThreads(item),
});

const toStatusNode = (item: FakeItem) => ({
  __typename: item.type,
  id: item.id,
  closed: item.closed,
  comments: { totalCount: item.comments.length },
  ...(item.type === 'PullRequest'
    ? { isDraft: item.isDraft, reviewDecision: item.reviewDecision, reviewThreads: toThreads(item) }
    : {}),
});
