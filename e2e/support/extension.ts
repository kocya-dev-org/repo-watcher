import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { encryptPat } from '../../src/background/security';
import type { StoredNotification } from '../../src/shared/notifications';
import type { WatchTargetRepo } from '../../src/shared/repositories';
import type { RefreshWatchCycleResponse } from '../../src/shared/runtimeMessages';
import type { WatchTargetWorkflow, WorkflowRunResult } from '../../src/shared/workflows';
import type { FakeGithub } from './fakeGithub';

const DIST = resolve(import.meta.dirname, '../../dist');

/** テストで使う架空の PAT。 */
export const TEST_PAT = 'github_pat_E2eDummyToken0123456789';

export type SyncState = {
  repos: WatchTargetRepo[];
  workflows: WatchTargetWorkflow[];
  intervalMinutes: number;
  isWatchPaused: boolean;
  notifyDraftPr: boolean;
  autoRemoveClosed: boolean;
  notifyIssues: boolean;
  notifyAssignedIssuesOnly: boolean;
  autoRemoveExpired: boolean;
  expiredRetentionDays: number;
};

export type LocalState = {
  notifications: StoredNotification[];
  readNotificationIds: string[];
  workflowRuns: WorkflowRunResult[];
  badgeCount: number;
  lastCheckedAt: string | null;
  viewerLogin: string;
  viewerLoginPatKey: string;
  encryptedPat: unknown;
  patCurrentStartupAt: string;
  patPreviousStartupAt: string;
  latestReleaseVersion: string | null;
  latestReleaseCheckedAt: string;
};

/** Chromium に読み込んだ拡張を操作する。 */
export class Extension {
  private context!: BrowserContext;
  /** chrome.* を呼ぶためだけに開いておくページ。拡張の画面ではないので、状態に影響しない。 */
  private control!: Page;
  private origin!: string;

  constructor(
    private readonly userDataDir: string,
    readonly github: FakeGithub,
  ) {}

  async launch() {
    if (!existsSync(resolve(DIST, 'manifest.json'))) {
      throw new Error('dist/ がありません。先に npm run build を実行してください。');
    }

    this.context = await chromium.launchPersistentContext(this.userDataDir, {
      channel: 'chromium',
      headless: true,
      env: { ...process.env, LANGUAGE: 'en_US' },
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        '--lang=en-US',
        // route の登録より先に出た要求も含めて、実際のネットワークには出さない
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--no-proxy-server',
      ],
    });
    await this.context.route('https://**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>external</title>' }),
    );
    await this.context.route('https://api.github.com/**', this.github.handle);

    const worker = this.context.serviceWorkers()[0] ?? (await this.context.waitForEvent('serviceworker'));
    this.origin = `chrome-extension://${new URL(worker.url()).host}`;
    this.control = this.context.pages()[0] ?? (await this.context.newPage());
    await this.control.goto(`${this.origin}/manifest.json`);
    // インストール時の処理(アラームの設定と最新版の確認)が終わるまで待つ
    await expect
      .poll(async () => (await this.alarm()) !== null && Boolean((await this.local()).latestReleaseCheckedAt))
      .toBe(true);
  }

  async close() {
    await this.context?.close();
  }

  /** 同じプロファイルでブラウザを起動し直す。`onStartup` は {@link dispatchStartup} で送る。 */
  async relaunch() {
    await this.close();
    await this.launch();
  }

  /**
   * ブラウザの起動イベントを background に送る。
   *
   * `--load-extension` で読み込んだ拡張には、起動し直しても Chromium が `onStartup` を送らないため、代わりに送る。
   */
  async dispatchStartup() {
    await this.context.serviceWorkers()[0].evaluate(() => {
      (chrome.runtime.onStartup as unknown as { dispatch: () => void }).dispatch();
    });
  }

  /** service worker を止め、イベントで起こし直す(WC-T17、WC-T02)。 */
  async restartServiceWorker() {
    const cdp = await this.context.newCDPSession(this.control);
    const statuses = new Map<string, string>();
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) statuses.set(version.versionId, version.runningStatus);
    });
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await expect.poll(() => [...statuses.values()]).toEqual(['stopped']);
    // 拡張が扱わないメッセージなので、起こすだけで何も始まらない
    await this.control.evaluate(() => chrome.runtime.sendMessage({ type: 'e2e-wake-up' }).catch(() => undefined));
    await expect.poll(() => [...statuses.values()]).toEqual(['running']);
    await cdp.detach();
  }

  // --- 状態の読み書き ---

  sync(): Promise<Partial<SyncState>> {
    return this.control.evaluate(() => chrome.storage.sync.get());
  }

  local(): Promise<Partial<LocalState>> {
    return this.control.evaluate(() => chrome.storage.local.get());
  }

  badgeText(): Promise<string> {
    return this.control.evaluate(() => chrome.action.getBadgeText({}));
  }

  alarm(): Promise<chrome.alarms.Alarm | null> {
    return this.control.evaluate(async () => (await chrome.alarms.get('repo-watcher-watch')) ?? null);
  }

  /** 通知の ID を並べ替えて返す。 */
  async notificationIds(): Promise<string[]> {
    return ((await this.local()).notifications ?? []).map((notification) => notification.id).sort();
  }

  async setSync(state: Partial<SyncState>) {
    await this.control.evaluate((items) => chrome.storage.sync.set(items), state);
  }

  /** `local` に書く。`badgeCount` を渡すと、アイコンのバッジも合わせる。 */
  async setLocal(state: Partial<LocalState>) {
    await this.control.evaluate(async (items) => {
      await chrome.storage.local.set(items);
      if (items.badgeCount !== undefined) {
        await chrome.action.setBadgeText({ text: items.badgeCount > 0 ? String(items.badgeCount) : '' });
      }
    }, state);
  }

  async removeLocal(keys: (keyof LocalState)[]) {
    await this.control.evaluate((names) => chrome.storage.local.remove(names), keys);
  }

  /** `local` の空きが `bytes` になるまで、拡張が使わないキーで埋める。 */
  async fillLocalUntil(bytes: number) {
    await this.control.evaluate(async (free) => {
      const key = 'e2eFiller';
      const used = await chrome.storage.local.getBytesInUse();
      const length = chrome.storage.local.QUOTA_BYTES - used - free - key.length - '""'.length;
      await chrome.storage.local.set({ [key]: 'x'.repeat(length) });
    }, bytes);
  }

  /** PAT と監視対象を設定済みにする。基準時刻は 1 時間前にする。 */
  async configure(sync: Partial<SyncState> = {}, local: Partial<LocalState> = {}) {
    const startupAt = '2026-01-01T00:00:00.000Z';
    await this.setSync({ repos: [{ owner: 'octo', name: 'alpha', color: '#0969da' }], ...sync });
    await this.setLocal({
      encryptedPat: await encryptPat(TEST_PAT, startupAt),
      patCurrentStartupAt: startupAt,
      lastCheckedAt: ago({ hours: 1 }),
      ...local,
    });
  }

  // --- 契機 ---

  /** popup の更新ボタンと同じ要求を送り、応答を返す(WC-T06)。 */
  refresh(): Promise<RefreshWatchCycleResponse> {
    return this.control.evaluate(() => chrome.runtime.sendMessage({ type: 'refresh-watch-cycle' }));
  }

  /**
   * 監視のアラームをすぐに発火させる(WC-T03)。
   *
   * 設定の変更によるアラームの作り直しが後から届くと消されるので、作り直しを待ってから呼ぶ。
   */
  async fireAlarm() {
    await this.control.evaluate(() =>
      chrome.alarms.create('repo-watcher-watch', { when: Date.now(), periodInMinutes: 45 }),
    );
  }

  // --- 画面 ---

  /** popup の HTML をタブで開き、最初の読み込みと後始末(NS-T02)が終わるまで待つ。 */
  async openPopup(): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(`${this.origin}/src/popup/index.html`);
    await expect(page.getByRole('heading', { name: 'Repo Watcher' })).toBeVisible();
    await expect(page.getByText('Loading...')).toBeHidden();
    await this.settle();
    return page;
  }

  /** 設定画面を開き、設定の読み込みが終わるまで待つ。 */
  async openOptions(): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(`${this.origin}/src/options/index.html`);
    const repos = (await this.sync()).repos ?? [];
    await expect(page.getByLabel('Watched repository list')).toHaveText(
      repos.map((repo) => `${repo.owner}/${repo.name}`).join('\n'),
    );
    await this.settle();
    return page;
  }

  /**
   * 操作で新しく開いたページの URL を返す。
   *
   * 新しいタブの最初の要求は route の適用より先に出ることがあり、その場合は名前解決の失敗になる。
   * どちらの場合も履歴には移動先が残るので、履歴から読む。
   */
  async openedUrl(action: () => Promise<void>): Promise<string> {
    const [page] = await Promise.all([this.context.waitForEvent('page'), action()]);
    let url = '';
    // 移動でプロセスが切り替わる間は履歴を読めず例外になるので、読めるまで接続からやり直す
    await expect(async () => {
      const cdp = await this.context.newCDPSession(page);
      try {
        const { entries, currentIndex } = await cdp.send('Page.getNavigationHistory');
        url = entries[currentIndex]?.url ?? '';
      } finally {
        await cdp.detach().catch(() => {});
      }
      expect(url).toMatch(/^(https|chrome-extension):/);
    }).toPass({ timeout: 5_000 });
    await page.close();
    return url;
  }

  /**
   * 終わりを外から観測できない処理が落ち着くまで待つ。
   *
   * 「変わらないこと」を確かめる前に使う。
   */
  async settle() {
    await this.control.waitForTimeout(300);
  }
}

/** 現在から指定した時間だけ前の時刻を、GitHub と同じ秒精度の ISO 8601 で返す。 */
export function ago({ days = 0, hours = 0, minutes = 0 }: { days?: number; hours?: number; minutes?: number }): string {
  const milliseconds = ((days * 24 + hours) * 60 + minutes) * 60_000;
  return new Date(Date.now() - milliseconds).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** 保存済みの通知を作る。既定は未読の Issue。 */
export function notification(id: string, patch: Partial<StoredNotification> = {}): StoredNotification {
  return {
    id,
    sourceNodeId: id,
    kinds: ['new'],
    isPullRequest: false,
    owner: 'octo',
    repo: 'alpha',
    number: 1,
    title: `title of ${id}`,
    url: `https://github.com/octo/alpha/issues/${id}`,
    detectedAt: ago({ minutes: 30 }),
    commentCount: 0,
    isPresentInLatestResult: true,
    ...patch,
  };
}

/** 監視対象のワークフローを作る。 */
export function workflow(workflowId: number, patch: Partial<WatchTargetWorkflow> = {}): WatchTargetWorkflow {
  return {
    owner: 'octo',
    name: 'alpha',
    workflowId,
    workflowName: `workflow ${workflowId}`,
    path: `.github/workflows/w${workflowId}.yml`,
    ...patch,
  };
}

/** 保存済みの実行結果を作る。 */
export function workflowRun(workflowId: number, patch: Partial<WorkflowRunResult> = {}): WorkflowRunResult {
  return {
    workflowId,
    workflowName: `workflow ${workflowId}`,
    conclusion: 'failure',
    status: 'completed',
    htmlUrl: `https://github.com/octo/alpha/actions/runs/${workflowId}`,
    workflowHtmlUrl: `https://github.com/octo/alpha/actions/workflows/w${workflowId}.yml`,
    owner: 'octo',
    repo: 'alpha',
    ...patch,
  };
}
