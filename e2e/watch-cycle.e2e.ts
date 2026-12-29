import { ago, notification, TEST_PAT, workflow, workflowRun } from './support/extension';
import { expect, test } from './support/test';

test.describe('監視サイクル', () => {
  test('WC-T01 インストールすると、15 分間隔のアラームだけができ、監視は始まらない', async ({ extension, github }) => {
    expect((await extension.alarm())?.periodInMinutes).toBe(15);
    expect(github.calls.filter((call) => call.operation !== 'Release')).toEqual([]);
    expect((await extension.local()).lastCheckedAt).toBeUndefined();
  });

  test('WC-T04 監視間隔を変えると、アラームを作り直す', async ({ extension }) => {
    await extension.setSync({ intervalMinutes: 45 });
    await expect.poll(async () => (await extension.alarm())?.periodInMinutes).toBe(45);
  });

  test('WC-I09 設定が足りないと、GitHub と通信せずに理由を返す', async ({ extension, github }) => {
    expect(await extension.refresh()).toEqual({
      ok: false,
      errorMessage: 'PAT が未設定か読み出せません。 監視対象リポジトリが未設定です。',
    });
    expect(github.calls.filter((call) => call.operation !== 'Release')).toEqual([]);
  });

  test('DT-D12 DT-D13 検知した項目に、理由に応じた種別を付ける', async ({ extension, github }) => {
    const old = ago({ days: 3 });
    const recent = ago({ minutes: 10 });
    github.add({ type: 'Issue', id: 'new', createdAt: recent });
    github.add({ type: 'Issue', id: 'updated', createdAt: old, updatedAt: recent });
    github.add({ type: 'Issue', id: 'mention-body', createdAt: recent, body: 'cc @Kohei' });
    github.add({
      type: 'Issue',
      id: 'mention-comment',
      createdAt: old,
      updatedAt: recent,
      comments: [{ body: '@kohei please', createdAt: recent }],
    });
    github.add({
      type: 'Issue',
      id: 'assignee',
      createdAt: old,
      updatedAt: recent,
      assignees: ['kohei'],
      comments: [{ body: 'done', createdAt: recent }],
    });
    github.add({ type: 'PullRequest', id: 'pr-new', createdAt: recent });
    const thread = [
      { body: '@kohei why?', createdAt: old },
      { body: 'because', createdAt: recent },
    ];
    github.add({
      type: 'PullRequest',
      id: 'pr-thread',
      createdAt: old,
      updatedAt: recent,
      threads: [{ isResolved: false, comments: thread }],
    });
    github.add({
      type: 'PullRequest',
      id: 'pr-resolved',
      createdAt: old,
      updatedAt: recent,
      threads: [{ isResolved: true, comments: thread }],
    });
    // 検知されないもの
    github.add({ type: 'Issue', id: 'stale', createdAt: old });
    github.add({ type: 'Issue', id: 'closed', createdAt: recent, closed: true });
    github.add({ type: 'Issue', id: 'other-repo', createdAt: recent, repo: 'octo/unwatched' });
    await extension.configure();

    expect(await extension.refresh()).toEqual({ ok: true });

    const { notifications = [], badgeCount } = await extension.local();
    expect(Object.fromEntries(notifications.map(({ id, kinds }) => [id, kinds]))).toEqual({
      new: ['new'],
      updated: ['updated'],
      'mention-body': ['new', 'mention'],
      'mention-comment': ['updated', 'mention'],
      assignee: ['updated', 'assignee'],
      'pr-new': ['new'],
      'pr-thread': ['updated', 'thread'],
      'pr-resolved': ['updated'],
    });
    expect(badgeCount).toBe(8);
    expect(await extension.badgeText()).toBe('8');
  });

  test('DT-D03 CR-D07 監視対象と基準時刻を検索条件にし、PAT を bearer で送る', async ({ extension, github }) => {
    const lastCheckedAt = ago({ hours: 2 });
    await extension.configure(
      {
        repos: [
          { owner: 'octo', name: 'alpha' },
          { owner: 'octo', name: 'beta' },
        ],
        workflows: [workflow(1)],
      },
      { lastCheckedAt },
    );
    await extension.refresh();

    expect(github.callsOf('SearchPullRequests').map((call) => call.variables.repoQuery)).toEqual([
      `repo:octo/alpha repo:octo/beta is:pr is:open updated:>${lastCheckedAt}`,
    ]);
    expect(github.callsOf('SearchIssues').map((call) => call.variables.repoQuery)).toEqual([
      `repo:octo/alpha repo:octo/beta is:issue state:open updated:>${lastCheckedAt}`,
    ]);
    const cycleCalls = github.calls.filter((call) => call.operation !== 'Release');
    expect(new Set(cycleCalls.map((call) => call.authorization))).toEqual(new Set([`bearer ${TEST_PAT}`]));
    expect(github.callsOf('Release').map((call) => call.authorization)).not.toContain(`bearer ${TEST_PAT}`);
  });

  test('WC-T03 WC-T15 アラームで監視し、次のサイクルは前回の検索より前から調べる', async ({ extension, github }) => {
    github.add({ type: 'Issue', id: 'I1', createdAt: ago({ minutes: 10 }) });
    await extension.configure({ intervalMinutes: 45 });
    await expect.poll(async () => (await extension.alarm())?.periodInMinutes).toBe(45);
    const before = (await extension.local()).lastCheckedAt;

    await extension.fireAlarm();
    await expect.poll(async () => (await extension.local()).lastCheckedAt).not.toBe(before);
    const { lastCheckedAt } = await extension.local();
    expect(lastCheckedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(await extension.notificationIds()).toEqual(['I1']);

    await extension.refresh();
    expect(github.callsOf('SearchIssues').at(-1)?.variables.repoQuery).toContain(`updated:>${lastCheckedAt}`);
    expect(await extension.notificationIds()).toEqual(['I1']);
  });

  test('WC-I08 一時停止中は、アラームでは監視せず、手動更新では監視する', async ({ extension, github }) => {
    await extension.configure({ isWatchPaused: true, intervalMinutes: 45 });
    await expect.poll(async () => (await extension.alarm())?.periodInMinutes).toBe(45);
    const { scheduledTime } = (await extension.alarm())!;

    await extension.fireAlarm();
    // 発火すると、次の予定時刻が 1 周期後に変わる
    await expect.poll(async () => (await extension.alarm())!.scheduledTime).toBeGreaterThan(scheduledTime);
    await extension.settle();
    expect(github.callsOf('SearchIssues')).toHaveLength(0);

    expect(await extension.refresh()).toEqual({ ok: true });
    expect(github.callsOf('SearchIssues')).toHaveLength(1);
  });

  test('WC-I01 実行中に更新を求めると、新しく始めずに同じサイクルの結果を返す', async ({ extension, github }) => {
    await extension.configure();
    const search = github.hold('SearchIssues');
    const first = extension.refresh();
    await search.reached;
    const second = extension.refresh();
    await extension.settle();
    search.release();

    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }]);
    expect(github.callsOf('SearchIssues')).toHaveLength(1);
  });

  test('WC-T08 同じ PAT を使う間は、ログイン名を問い合わせ直さない', async ({ extension, github }) => {
    await extension.configure();
    await extension.refresh();
    await extension.refresh();
    expect(github.callsOf('GetViewer')).toHaveLength(1);
    expect((await extension.local()).viewerLogin).toBe('kohei');
  });

  for (const operation of ['GetViewer', 'SearchIssues', 'ReviewThreads', 'Statuses'] as const) {
    test(`WC-I02 ${operation} に失敗したサイクルは、監視結果と基準時刻を変えない`, async ({ extension, github }) => {
      github.add({ type: 'PullRequest', id: 'P1', createdAt: ago({ minutes: 10 }) });
      const kept = {
        notifications: [notification('I0')],
        readNotificationIds: [],
        workflowRuns: [workflowRun(1)],
        badgeCount: 2,
        lastCheckedAt: ago({ hours: 1 }),
      };
      await extension.configure({}, kept);
      github.fail(operation, 500);

      expect(await extension.refresh()).toMatchObject({ ok: false });
      expect(await extension.local()).toMatchObject(kept);
      expect(await extension.badgeText()).toBe('2');

      github.add({ type: 'Issue', id: 'I0', createdAt: ago({ days: 1 }) });
      github.recover(operation);
      expect(await extension.refresh()).toEqual({ ok: true });
      expect(await extension.notificationIds()).toEqual(['I0', 'P1']);
    });
  }

  test('CR-D08 エラーの文に含まれるトークンを伏せる', async ({ extension, github }) => {
    await extension.configure();
    github.fail('SearchIssues', 200, { errors: [{ message: `bad credentials: ${TEST_PAT}` }] });
    const response = await extension.refresh();
    expect(JSON.stringify(response)).toContain('[REDACTED]');
    expect(JSON.stringify(response)).not.toContain(TEST_PAT);
  });

  test('NS-D08 未読の項目が更新されると、1 件のまま種別と最新の状態を統合する', async ({ extension, github }) => {
    github.add({
      type: 'PullRequest',
      id: 'P1',
      createdAt: ago({ days: 1 }),
      updatedAt: ago({ minutes: 5 }),
      title: 'renamed',
      reviewDecision: 'APPROVED',
      comments: [{ body: '@kohei', createdAt: ago({ minutes: 5 }) }],
    });
    await extension.configure({}, { notifications: [notification('P1', { isPullRequest: true })], badgeCount: 1 });
    await extension.refresh();

    const { notifications = [] } = await extension.local();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ id: 'P1', title: 'renamed', isApproved: true, commentCount: 1 });
    expect([...(notifications[0].kinds ?? [])].sort()).toEqual(['mention', 'updated']);
  });

  test('NS-D11 close した項目を取り除く。自動削除が OFF なら印を付けて残す', async ({ extension, github }) => {
    github.add({ type: 'Issue', id: 'open', createdAt: ago({ days: 1 }) });
    github.add({ type: 'Issue', id: 'closed', createdAt: ago({ days: 1 }), closed: true });
    const notifications = [notification('open'), notification('closed')];

    await extension.configure({ autoRemoveClosed: false }, { notifications, badgeCount: 2 });
    await extension.refresh();
    expect(
      (await extension.local()).notifications?.map(({ id, isPresentInLatestResult }) => [id, isPresentInLatestResult]),
    ).toEqual([
      ['open', true],
      ['closed', false],
    ]);
    expect(await extension.badgeText()).toBe('2');

    await extension.setSync({ autoRemoveClosed: true });
    await extension.refresh();
    expect(await extension.notificationIds()).toEqual(['open']);
    expect(await extension.badgeText()).toBe('1');
  });

  test('WC-T12 通知元の状態は 50 件ずつ問い合わせる', async ({ extension, github }) => {
    const ids = Array.from({ length: 60 }, (_, index) => `I${index}`);
    for (const id of ids) github.add({ type: 'Issue', id, createdAt: ago({ days: 1 }) });
    await extension.configure({}, { notifications: ids.map((id) => notification(id)), badgeCount: 60 });
    await extension.refresh();
    expect(github.callsOf('Statuses').map((call) => (call.variables.nodeIds as string[]).length)).toEqual([50, 10]);
    expect(await extension.badgeText()).toBe('60');
  });

  test('WF-D02 WF-D05 失敗したワークフローをバッジに加え、設定の順に保存する', async ({ extension, github }) => {
    github.runs.set(2, { conclusion: 'failure', status: 'completed', html_url: 'https://github.com/run/2' });
    github.runs.set(1, { conclusion: 'success', status: 'completed', html_url: 'https://github.com/run/1' });
    // 3 には実行がない
    await extension.configure({ workflows: [workflow(3), workflow(2), workflow(1)] });
    await extension.refresh();

    const { workflowRuns = [], badgeCount } = await extension.local();
    expect(workflowRuns.map(({ workflowId, conclusion }) => [workflowId, conclusion])).toEqual([
      [2, 'failure'],
      [1, 'success'],
    ]);
    expect(workflowRuns[0].workflowHtmlUrl).toBe('https://github.com/octo/alpha/actions/workflows/w2.yml');
    expect(badgeCount).toBe(1);
  });

  test('KG-04 1 回の検索で 100 件を超えた分は取得しない(仕様)', async ({ extension, github }) => {
    for (let index = 0; index < 130; index += 1) {
      github.add({ type: 'Issue', id: `I${index}`, createdAt: ago({ minutes: 10 }) });
    }
    await extension.configure();
    expect(await extension.refresh()).toEqual({ ok: true });
    expect(github.callsOf('SearchIssues')).toHaveLength(1);
    expect(await extension.notificationIds()).toHaveLength(100);
  });

  test('KG-11 自分の操作も、ほかの人の操作と同じように通知する(仕様)', async ({ extension, github }) => {
    github.add({ type: 'Issue', id: 'mine', author: 'kohei', createdAt: ago({ minutes: 5 }) });
    await extension.configure();
    await extension.refresh();
    expect(await extension.notificationIds()).toEqual(['mine']);
  });
});

test.describe('service worker とブラウザの起動', () => {
  test('WC-T02 起き直すと、期限切れの通知を取り除き、バッジを計算し直す', async ({ extension }) => {
    await extension.setLocal({
      notifications: [notification('fresh'), notification('expired', { detectedAt: ago({ days: 31 }) })],
      workflowRuns: [workflowRun(1)],
      badgeCount: 0,
    });
    await extension.restartServiceWorker();
    await expect.poll(() => extension.badgeText()).toBe('2');
    expect(await extension.notificationIds()).toEqual(['fresh']);
    expect((await extension.local()).badgeCount).toBe(2);
  });

  test('WC-T02 自動削除が OFF なら、期限切れの通知も残す', async ({ extension }) => {
    await extension.setSync({ autoRemoveExpired: false });
    await extension.setLocal({
      notifications: [notification('expired', { detectedAt: ago({ days: 31 }) })],
      badgeCount: 0,
    });
    await extension.restartServiceWorker();
    await expect.poll(() => extension.badgeText()).toBe('1');
    expect(await extension.notificationIds()).toEqual(['expired']);
  });

  test('WC-T17 サイクルの途中で止まっても、次の更新で同じ範囲を調べ直す', async ({ extension, github }) => {
    github.add({ type: 'Issue', id: 'I1', createdAt: ago({ minutes: 10 }) });
    await extension.configure();
    const { lastCheckedAt } = await extension.local();
    const statuses = github.hold('Statuses');
    const interrupted = extension.refresh().catch(() => undefined);
    await statuses.reached;
    await extension.restartServiceWorker();
    statuses.release();
    await interrupted;
    expect((await extension.local()).lastCheckedAt).toBe(lastCheckedAt);

    expect(await extension.refresh()).toEqual({ ok: true });
    expect(await extension.notificationIds()).toEqual(['I1']);
  });

  test('CR-T09 ブラウザを起動し直すと PAT を暗号化し直し、続けて使える', async ({ extension }) => {
    await extension.configure();
    const before = await extension.local();
    await extension.relaunch();
    await extension.dispatchStartup();

    await expect.poll(async () => (await extension.local()).patPreviousStartupAt).toBe(before.patCurrentStartupAt);
    const after = await extension.local();
    expect(after.patCurrentStartupAt).not.toBe(before.patCurrentStartupAt);
    expect(after.encryptedPat).not.toEqual(before.encryptedPat);
    expect(await extension.refresh()).toEqual({ ok: true });
  });

  test('EX-T01 KG-09 最新版の確認が済んでいなければ確認し、済んでいれば確認しない(仕様)', async ({
    extension,
    github,
  }) => {
    github.latestRelease = 'v99.0.0';
    await extension.removeLocal(['latestReleaseVersion', 'latestReleaseCheckedAt']);
    await extension.restartServiceWorker();
    await expect.poll(async () => (await extension.local()).latestReleaseVersion).toBe('99.0.0');

    const count = github.callsOf('Release').length;
    await extension.restartServiceWorker();
    await extension.settle();
    expect(github.callsOf('Release')).toHaveLength(count);
  });
});
