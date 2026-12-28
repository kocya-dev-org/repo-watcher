import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../../src/popup/App';
import { GatedBrowser, type Context } from './gatedChrome';
import { loadTraces } from './itf';

type GhItem = { state: 'absent' | 'open' | 'closed' | 'gone'; created: number; updated: number };
type Notif = { kinds: Set<string>; detectedAt: number };
type Snapshot = { notifs: Map<string, Notif>; readIds: Set<string>; runs: string; notifyIssues: boolean };
/** watch_replay.qnt の状態のうち、突き合わせに使うもの。 */
type State = {
  act: { name: string; node: string; ok: boolean };
  now: number;
  gh: Map<string, GhItem>;
  ghRun: string;
  notifyIssues: boolean;
  local: { notifs: Map<string, Notif>; readIds: Set<string>; badge: number; runs: string; lastChecked: number };
  badgeText: number;
  cycle: { stage: string; work: Map<string, Notif> };
  popup: { phase: string; view: Snapshot; waiting: boolean };
  restore: { phase: string };
};

type PendingRequest = {
  query: string;
  variables: { repoQuery?: string; nodeIds?: string[] };
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const network = vi.hoisted(() => ({ graphql: [] as PendingRequest[], rest: [] as ((ok: boolean) => void)[] }));

vi.mock('@octokit/graphql', () => ({
  graphql: {
    defaults: () => (query: string, variables: PendingRequest['variables']) => {
      // スレッドの検知はモデルで扱わない
      if (query.includes('WatchReviewThreads')) {
        return Promise.resolve({ nodes: [] });
      }
      return new Promise((resolve, reject) => network.graphql.push({ query, variables, resolve, reject }));
    },
  },
}));

vi.mock('../../src/shared/patStorage', () => ({
  loadDecryptedPat: async () => 'pat',
  rotateEncryptedPatForStartup: async () => {},
}));

vi.mock('../../src/background/security', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildPatCacheKey: async () => 'pat-hash',
}));

/** モデルの時刻 1 は 1 日。端末の時刻には 0.5 秒の端数を付け、秒への切り捨て(WC-D01)も確かめる。 */
const DAY = 24 * 60 * 60 * 1000;
const EPOCH = Date.UTC(2026, 0, 1);
/** モデルの RETENTION = 2 に端数の分を足す。 */
const RETENTION_DAYS = 2.5;

const toDate = (time: number) => new Date(EPOCH + time * DAY);
const toIso = (time: number) => toDate(time).toISOString().replace('.000Z', 'Z');
const toTime = (iso: string) => (new Date(iso).getTime() - EPOCH) / DAY;
const isPr = (id: string) => id.startsWith('P');

/**
 * 検索条件の文字列を読み、合う項目を返す模擬の GitHub(EX-A01)。
 * @param repoQuery 拡張が作った検索条件
 * @param state 応答する時点の GitHub の状態
 * @returns 検索結果の項目
 */
function searchGithub(repoQuery: string, state: State) {
  const since = /updated:>(\S+)/.exec(repoQuery)?.[1];
  if (!since || !repoQuery.includes('repo:octo/repo') || !/is:open|state:open/.test(repoQuery)) {
    throw new Error(`想定外の検索条件: ${repoQuery}`);
  }

  return [...state.gh]
    .filter(([id, item]) => repoQuery.includes('is:pr') === isPr(id) && item.state === 'open')
    .filter(([, item]) => toDate(item.updated) > new Date(since))
    .map(([id, item]) => ({
      __typename: isPr(id) ? 'PullRequest' : 'Issue',
      id,
      number: 1,
      title: id,
      url: `https://github.com/octo/repo/${id}`,
      createdAt: toIso(item.created),
      updatedAt: toIso(item.updated),
      repository: { name: 'repo', owner: { login: 'octo' } },
      assignees: { nodes: [] },
      comments: { totalCount: 0, nodes: [] },
    }));
}

/** トレースの遷移を、実際の background と popup のコードで 1 つずつ再生する。 */
class Replay {
  readonly browser = new GatedBrowser();
  private background!: Context;
  private popup: { context: Context; root: Root; container: HTMLElement } | null = null;

  async start(state: State) {
    this.browser.store.sync = {
      repos: [{ owner: 'octo', name: 'repo' }],
      workflows: [{ owner: 'octo', name: 'repo', workflowId: 1, workflowName: 'CI', path: '.github/workflows/ci.yml' }],
      notifyIssues: state.notifyIssues,
      expiredRetentionDays: RETENTION_DAYS,
    };
    this.browser.store.local = {
      lastCheckedAt: toIso(state.local.lastChecked),
      viewerLogin: 'viewer',
      viewerLoginPatKey: 'pat-hash',
      latestReleaseCheckedAt: toIso(0),
    };
    await this.startServiceWorker();
    // モデルの初期状態は、最初の起動処理が終わった後である
    await this.releaseBackground('restore', 'local.get');
    await this.releaseBackground('restore', 'sync.get');
  }

  private async startServiceWorker() {
    vi.resetModules();
    network.graphql.length = 0;
    network.rest.length = 0;
    this.background = this.browser.createContext('background');
    await this.browser.run(this.background, 'restore', () => import('../../src/background/index'));
  }

  private releaseBackground(flow: string, label: string, fail = false) {
    return this.browser.release(this.background, flow, label, fail);
  }

  private openedPopup() {
    if (!this.popup) {
      throw new Error('popup が開いていない');
    }
    return this.popup;
  }

  /** popup の先頭の操作と、それに続くバッジの変更を実行する。 */
  private async releasePopup(flow: string, label: string) {
    const { context } = this.openedPopup();
    await this.browser.release(context, flow, label);
    if (label.endsWith('.set')) {
      await this.browser.release(context, flow, 'badge');
    }
  }

  private async click(selector: string, flow: string) {
    const { context, container } = this.openedPopup();
    const element = container.querySelector<HTMLElement>(selector);
    if (!element) {
      throw new Error(`popup に ${selector} がない`);
    }
    await this.browser.run(context, flow, () => element.click());
  }

  private async selectTab(kind: 'pullRequest' | 'issue') {
    const tab = [...this.openedPopup().container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (element) => element.textContent === `popup_tabs_${kind}`,
    );
    if (!tab) {
      return false;
    }
    await this.browser.run(this.openedPopup().context, 'tab', () => tab.click());
    return true;
  }

  /** popup に表示されている通知と既読の状態を読む。 */
  private async readPopup(): Promise<Record<string, boolean>> {
    const shown: Record<string, boolean> = {};
    for (const kind of ['pullRequest', 'issue'] as const) {
      if (!(await this.selectTab(kind))) {
        continue;
      }
      for (const link of this.openedPopup().container.querySelectorAll('li a')) {
        shown[link.textContent ?? ''] = link.closest('li')?.querySelector('button')?.title === 'readState_read';
      }
    }
    return shown;
  }

  /** 手動更新を待っている popup に応答を届ける。 */
  private async deliverResponse(response: unknown) {
    const { context } = this.openedPopup();
    const request = this.browser.outbox.shift();
    await this.browser.run(context, 'reload', () => request?.callback(response));
  }

  async step(previous: State, state: State) {
    const { name, node, ok } = state.act;
    vi.setSystemTime(EPOCH + state.now * DAY + 500);

    switch (name) {
      case 'tick':
      case 'ghCreate':
      case 'ghUpdate':
      case 'ghClose':
      case 'ghDelete':
      case 'ghWorkflow':
        return;
      case 'alarm':
        await this.browser.run(this.background, 'cycle', () =>
          this.background.alarmListeners.forEach((listener) => listener({ name: 'repo-watcher-watch' })),
        );
        // 一時停止の確認
        await this.releaseBackground('cycle', 'sync.get');
        return;
      case 'cycleSettings':
        await this.releaseBackground('cycle', 'sync.get');
        return;
      case 'cycleBaseline':
        await this.releaseBackground('cycle', 'local.get');
        return;
      case 'cycleSearch': {
        const requests = network.graphql.splice(0);
        expect(requests).toHaveLength(2);
        await this.browser.run(this.background, 'cycle', () =>
          requests.forEach(({ variables, resolve }) =>
            resolve({ search: { nodes: searchGithub(variables.repoQuery ?? '', state) } }),
          ),
        );
        return;
      }
      case 'cycleRuns': {
        const requests = network.rest.splice(0);
        expect(requests).toHaveLength(1);
        currentRun = state.ghRun;
        await this.browser.run(this.background, 'cycle', () => requests[0](ok));
        return;
      }
      case 'cycleMerge':
        await this.releaseBackground('cycle', 'local.get');
        return;
      case 'cycleStatus':
      case 'cycleStatusGone': {
        const requests = network.graphql.splice(0);
        // 通知がなければ、状態を問い合わせない
        expect(requests).toHaveLength(previous.cycle.work.size > 0 ? 1 : 0);
        await this.browser.run(this.background, 'cycle', () =>
          requests.forEach(({ variables, resolve }) =>
            resolve({
              nodes: (variables.nodeIds ?? []).map((id) =>
                state.gh.get(id)?.state === 'gone'
                  ? null
                  : { __typename: isPr(id) ? 'PullRequest' : 'Issue', id, closed: state.gh.get(id)?.state !== 'open' },
              ),
            }),
          ),
        );
        break;
      }
      case 'cycleFail': {
        const requests = network.graphql.splice(0);
        network.rest.length = 0;
        await this.browser.run(this.background, 'cycle', () =>
          requests.forEach(({ reject }) => reject(new Error('network'))),
        );
        break;
      }
      case 'cycleSave':
        await this.releaseBackground('cycle', 'local.set', !ok);
        return;
      case 'cycleCommit':
        await this.releaseBackground('cycle', 'local.set');
        break;
      case 'swRestart':
        this.browser.kill(this.background);
        await this.startServiceWorker();
        if (previous.popup.waiting) {
          await this.deliverResponse(undefined);
        }
        return;
      case 'restoreRead':
        await this.releaseBackground('restore', 'local.get');
        await this.releaseBackground('restore', 'sync.get');
        return;
      case 'restoreWrite':
        await this.releaseBackground('restore', 'local.set');
        return;
      case 'popupOpen': {
        const container = document.createElement('div');
        const context = this.browser.createContext('popup');
        this.popup = { context, container, root: createRoot(container) };
        document.body.appendChild(container);
        await this.browser.run(context, 'reload', () => this.popup?.root.render(<App />));
        return;
      }
      case 'popupClose': {
        // ページごと破棄されるので、後始末が何をしても保存領域には届かない(EX-A14)
        const { context, root, container } = this.openedPopup();
        this.browser.kill(context);
        await this.browser.run(context, 'close', () => root.unmount());
        container.remove();
        this.popup = null;
        this.browser.outbox.length = 0;
        return;
      }
      case 'popupRead':
        await this.releasePopup('reload', 'local.get');
        await this.releasePopup('reload', 'sync.get');
        return;
      case 'popupApply':
        // 後始末の書き込みより前に、反映の書き込みがあれば実行する
        if (this.openedPopup().context.pending.filter((op) => op.label === 'local.set').length > 1) {
          await this.releasePopup('reload', 'local.set');
        }
        return;
      case 'popupCleanup':
        await this.releasePopup('reload', 'local.set');
        return;
      case 'popupToggle': {
        await this.selectTab(isPr(node) ? 'pullRequest' : 'issue');
        const link = [...this.openedPopup().container.querySelectorAll('li a')].find(
          (item) => item.textContent === node,
        );
        const button = link?.closest('li')?.querySelector('button');
        await this.browser.run(this.openedPopup().context, 'toggle', () => button?.click());
        await this.releasePopup('toggle', 'local.set');
        return;
      }
      case 'popupRefresh': {
        await this.click('button[aria-label="popup_refresh_idle"]', 'refresh');
        const request = this.browser.outbox[0];
        await this.browser.run(this.background, 'cycle', () =>
          this.background.messageListeners.forEach((listener) =>
            listener(request.message, {}, (response) => void (this.response = { response })),
          ),
        );
        return;
      }
      case 'toggleNotifyIssues':
        await this.browser.writeSync({ notifyIssues: state.notifyIssues });
        return;
      default:
        throw new Error(`再生できない遷移: ${name}`);
    }

    // サイクルが終わった。待っている popup があれば応答が返る
    if (state.cycle.stage === 'idle' && this.response) {
      const { response } = this.response;
      this.response = null;
      if (previous.popup.waiting) {
        expect(response).toMatchObject({ ok: name === 'cycleCommit' });
        await this.deliverResponse(response);
      }
    }
  }

  private response: { response: unknown } | null = null;

  /** 実装の状態がモデルの状態と一致することを確かめる。 */
  async check(state: State) {
    const local = this.browser.store.local as {
      notifications?: { id: string; sourceNodeId: string; kinds: string[]; detectedAt: string }[];
      readNotificationIds?: string[];
      badgeCount?: number;
      workflowRuns?: { conclusion: string }[];
      lastCheckedAt: string;
    };
    const notifications = local.notifications ?? [];

    expect({
      notifs: Object.fromEntries(
        notifications.map((item) => [item.id, { kinds: [...item.kinds].sort(), detectedAt: toTime(item.detectedAt) }]),
      ),
      readIds: [...(local.readNotificationIds ?? [])].sort(),
      badge: local.badgeCount ?? 0,
      runs: local.workflowRuns?.[0]?.conclusion ?? 'none',
      lastChecked: toTime(local.lastCheckedAt),
      badgeText: this.browser.badgeText,
    }).toEqual({
      notifs: Object.fromEntries(
        [...state.local.notifs].map(([id, item]) => [
          id,
          { kinds: [...item.kinds].sort(), detectedAt: item.detectedAt },
        ]),
      ),
      readIds: [...state.local.readIds].sort(),
      badge: state.local.badge,
      runs: state.local.runs,
      lastChecked: state.local.lastChecked,
      badgeText: state.badgeText > 0 ? String(state.badgeText) : '',
    });
    // ST-I01 と ST-I02。モデルは対応表で表すため、列の重複は実装の側で確かめる
    expect(new Set(notifications.map((item) => item.id)).size).toBe(notifications.length);
    expect(notifications.every((item) => item.id === item.sourceNodeId)).toBe(true);

    // 進行中でない処理に、余分な操作が残っていないこと
    const flows = this.background.pending.map((op) => op.flow);
    if (state.cycle.stage === 'idle') {
      expect(flows).not.toContain('cycle');
    }
    if (state.restore.phase === 'idle') {
      expect(flows).not.toContain('restore');
    }

    if (state.popup.phase === 'loaded') {
      expect(this.openedPopup().context.pending).toEqual([]);
      const { notifs, readIds, notifyIssues } = state.popup.view;
      const visible = [...notifs.keys()].filter((id) => isPr(id) || notifyIssues);
      expect(await this.readPopup()).toEqual(Object.fromEntries(visible.map((id) => [id, readIds.has(id)])));
    }
  }

  async stop() {
    if (this.popup) {
      const { context, root } = this.popup;
      this.browser.kill(context);
      await this.browser.run(context, 'close', () => root.unmount());
    }
  }
}

/** 次に返すワークフローの結果。 */
let currentRun = 'success';

describe('watch.qnt のトレースを拡張のコードで再生する', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: EPOCH });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise((resolve) =>
          network.rest.push((ok) =>
            resolve({
              ok,
              status: ok ? 200 : 404,
              json: async () => ({ workflow_runs: [{ conclusion: currentRun, status: 'completed', html_url: '' }] }),
            }),
          ),
        ),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it.each(loadTraces<State>('watch'))('$name', async ({ states }) => {
    const replay = new Replay();
    await replay.start(states[0]);
    await replay.check(states[0]);

    for (let index = 1; index < states.length; index += 1) {
      try {
        await replay.step(states[index - 1], states[index]);
        await replay.check(states[index]);
      } catch (error) {
        const history = states
          .slice(1, index + 1)
          .map(({ act: { name, node, ok } }) => `${name}${node && `(${node})`}${ok ? '' : ' 失敗'}`);
        throw new Error(`${index} 番目の遷移でモデルと実装が食い違った: ${history.join(' → ')}`, { cause: error });
      }
    }
    await replay.stop();
  });
});
