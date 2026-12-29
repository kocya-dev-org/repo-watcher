/**
 * spec/90-known-gaps.md に載せ、修正した問題が、再び起きないことを確かめる。
 *
 * 修正せずに仕様とした KG-04、KG-11 は、watch-cycle.e2e.ts でふつうのテストとして確かめる。KG-09 の機能は削除した。
 */
import { ago, notification, workflow, workflowRun } from './support/extension';
import { expect, notificationRow, notificationTitles, test } from './support/test';

const alpha = { owner: 'octo', name: 'alpha', color: '#112233' };
const beta = { owner: 'octo', name: 'beta', color: '#445566' };

test('KG-01 popup を開いただけでは、失敗ワークフローの分がバッジから消えない', async ({ extension }) => {
  await extension.setLocal({
    notifications: [notification('I1'), notification('I2')],
    workflowRuns: [workflowRun(1)],
    badgeCount: 3,
  });
  expect(await extension.badgeText()).toBe('3');
  await extension.openPopup();
  expect(await extension.badgeText()).toBe('3');
});

test('KG-02 既読にした後の更新を通知する', async ({ extension, github }) => {
  const item = github.add({ type: 'PullRequest', id: 'P1', createdAt: ago({ minutes: 30 }) });
  await extension.configure();
  await extension.refresh();
  const popup = await extension.openPopup();
  await notificationRow(popup, 'title of P1').getByRole('button', { name: 'Unread' }).click();
  await expect.poll(async () => (await extension.local()).readNotificationIds).toEqual(['P1']);
  await popup.close();

  await extension.setLocal({ lastCheckedAt: ago({ minutes: 20 }) });
  item.updatedAt = ago({ minutes: 1 });
  expect(await extension.refresh()).toEqual({ ok: true });
  expect(await extension.notificationIds()).toEqual(['P1']);
});

test('KG-03 検索の後、検知時刻が決まる前に起きた更新を、次のサイクルで通知する', async ({ extension, github }) => {
  await extension.configure({ workflows: [workflow(1)] });
  const runs = github.hold('Runs');
  const cycle = extension.refresh();
  await runs.reached;
  await expect.poll(() => github.callsOf('SearchIssues').length).toBe(1);
  await extension.settle();
  github.add({ type: 'Issue', id: 'I1', createdAt: ago({}) });
  // 応答を受け取る時刻が、更新より後の秒になるまで待つ
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  runs.release();
  expect(await cycle).toEqual({ ok: true });
  expect(await extension.refresh()).toEqual({ ok: true });
  expect(await extension.notificationIds()).toEqual(['I1']);
});

test('KG-05 取得できない項目があっても、サイクルが完了する', async ({ extension, github }) => {
  github.add({ type: 'Issue', id: 'gone', createdAt: ago({ minutes: 30 }) });
  await extension.configure();
  expect(await extension.refresh()).toEqual({ ok: true });
  github.delete('gone');
  const response = await extension.refresh();
  expect(github.callsOf('Statuses').at(-1)?.variables.nodeIds).toEqual(['gone']);
  expect(response).toEqual({ ok: true });
});

test('KG-06 ワークフローの取得に失敗しても、前回の結果を残す', async ({ extension, github }) => {
  await extension.configure({ workflows: [workflow(1)] }, { workflowRuns: [workflowRun(1)], badgeCount: 1 });
  github.fail('Runs', 404);
  expect(await extension.refresh()).toEqual({ ok: true });
  expect(github.callsOf('Runs')).toHaveLength(1);
  expect((await extension.local()).workflowRuns).toEqual([workflowRun(1)]);
});

for (const conclusion of [null, 'cancelled', 'skipped'] as const) {
  test(`KG-07 conclusion が ${conclusion} の実行を Failure と表示しない`, async ({ extension }) => {
    await extension.setLocal({ workflowRuns: [workflowRun(1, { conclusion })] });
    const popup = await extension.openPopup();
    await popup.getByRole('tab', { name: 'Workflows' }).click();
    await expect(popup.getByRole('link', { name: 'workflow 1' })).toBeVisible();
    expect(await popup.getByText('Failure', { exact: true }).count()).toBe(0);
  });
}

test('KG-08 @kohei2 宛てを、@kohei へのメンションにしない', async ({ extension, github }) => {
  github.add({ type: 'Issue', id: 'I1', createdAt: ago({ minutes: 5 }), body: 'hi @kohei2' });
  await extension.configure();
  await extension.refresh();
  expect(await extension.notificationIds()).toEqual(['I1']);
  expect((await extension.local()).notifications?.[0].kinds).toEqual(['new']);
});

test('KG-10 Issue の通知設定を変えると、バッジをすぐに計算し直す', async ({ extension }) => {
  await extension.setSync({ notifyDraftPr: true, notifyIssues: true });
  await extension.settle();
  await extension.setLocal({ notifications: [notification('I1')], badgeCount: 1 });
  const options = await extension.openOptions();
  await options.getByLabel('Enable notifications for all issues').uncheck();
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.getByText('Saved', { exact: true })).toBeVisible();
  await extension.settle();
  expect(await extension.badgeText()).toBe('');
});

test('KG-12 監視から外したリポジトリの、ワークフロー設定を取り除く', async ({ extension }) => {
  await extension.setSync({ repos: [alpha, beta], workflows: [workflow(1), workflow(2, { name: 'beta' })] });
  const options = await extension.openOptions();
  await options.getByRole('button', { name: 'Repository settings' }).click();
  const dialog = options.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete' }).nth(1).click();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.getByText('Saved', { exact: true })).toBeVisible();
  const { repos, workflows } = await extension.sync();
  expect(repos).toEqual([alpha]);
  expect(workflows).toEqual([workflow(1)]);
});

test('KG-12 監視から外したリポジトリの通知を取り除く', async ({ extension, github }) => {
  github.add({ type: 'Issue', id: 'removed', repo: 'octo/beta', createdAt: ago({ minutes: 10 }) });
  await extension.configure({ repos: [alpha, beta] });
  await extension.refresh();
  expect(await extension.notificationIds()).toEqual(['removed']);
  await extension.setSync({ repos: [alpha] });
  expect(await extension.refresh()).toEqual({ ok: true });
  expect(await extension.notificationIds()).toEqual([]);
});

test('KG-13 設定を保存できなかったときに、成功と表示しない', async ({ extension }) => {
  await extension.setSync({ repos: [alpha] });
  const options = await extension.openOptions();
  await options.getByRole('button', { name: 'Repository settings' }).click();
  // sync の 1 項目の上限(8,192 バイト)を超える名前
  await options.getByLabel('Repository 1', { exact: true }).fill(`octo/${'x'.repeat(9_000)}`);
  await options.getByRole('dialog').getByRole('button', { name: 'OK' }).click();
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  const success = options.getByText('Saved', { exact: true });
  await expect(success.or(options.getByText('Failed to save'))).toBeVisible();
  const isSuccessShown = await success.isVisible();
  expect((await extension.sync()).repos).toEqual([alpha]);
  expect(isSuccessShown).toBe(false);
});

test('KG-14 popup を閉じると、既読の通知を取り除く', async ({ extension }) => {
  await extension.setLocal({ notifications: [notification('P1', { isPullRequest: true })], badgeCount: 1 });
  const popup = await extension.openPopup();
  await notificationRow(popup, 'title of P1').getByRole('button', { name: 'Unread' }).click();
  await expect.poll(async () => (await extension.local()).readNotificationIds).toEqual(['P1']);
  await popup.close();
  await expect.poll(() => extension.notificationIds()).toEqual([]);
});

test('KG-14 一時停止を切り替えても、既読にした通知が一覧に残る', async ({ extension }) => {
  await extension.setLocal({
    notifications: [notification('P1', { isPullRequest: true }), notification('P2', { isPullRequest: true })],
    badgeCount: 2,
  });
  const popup = await extension.openPopup();
  await notificationRow(popup, 'title of P1').getByRole('button', { name: 'Unread' }).click();
  await expect.poll(async () => (await extension.local()).readNotificationIds).toEqual(['P1']);
  await popup.getByRole('button', { name: 'Pause scheduled watch' }).click();
  await expect(popup.getByRole('button', { name: 'Resume scheduled watch' })).toBeVisible();
  await extension.settle();
  expect(await notificationTitles(popup).allTextContents()).toEqual(['title of P1', 'title of P2']);
});

test('KG-15 PAT を削除すると、ログイン名とハッシュも消える', async ({ extension }) => {
  await extension.configure();
  await extension.refresh();
  expect((await extension.local()).viewerLoginPatKey).toBeTruthy();
  const options = await extension.openOptions();
  options.once('dialog', (dialog) => void dialog.accept());
  await options.getByRole('button', { name: 'Delete saved PAT' }).click();
  await expect(options.getByText('Deleted the PAT')).toBeVisible();
  const { viewerLogin, viewerLoginPatKey } = await extension.local();
  expect([viewerLogin ?? null, viewerLoginPatKey ?? null]).toEqual([null, null]);
});

test('KG-16 設定の保存が、別の画面で変えた項目を上書きしない', async ({ extension }) => {
  const first = await extension.openOptions();
  const second = await extension.openOptions();
  await second.getByLabel('Watch interval').fill('60');
  await second.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await extension.sync()).intervalMinutes).toBe(60);

  await first.getByLabel('Notify about draft PRs').uncheck();
  await first.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await extension.sync()).notifyDraftPr).toBe(false);
  expect((await extension.sync()).intervalMinutes).toBe(60);
});

test('KG-17 自動削除が OFF でも、負の保持日数を保存しない', async ({ extension }) => {
  const options = await extension.openOptions();
  await options.getByLabel('Days to keep notifications').fill('-5');
  await options.getByLabel('Automatically remove expired notifications').uncheck();
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await extension.settle();
  const days = (await extension.sync()).expiredRetentionDays ?? 30;
  expect(days).toBeGreaterThanOrEqual(1);
});

for (const { title, rows } of [
  { title: 'URL', rows: ['https://github.com/octo/alpha'] },
  { title: '重複', rows: ['octo/alpha', 'octo/alpha'] },
]) {
  test(`KG-18 リポジトリの入力が${title}なら、そのまま保存しない`, async ({ extension }) => {
    const options = await extension.openOptions();
    await options.getByRole('button', { name: 'Repository settings' }).click();
    const dialog = options.getByRole('dialog');
    for (const [index, row] of rows.entries()) {
      await dialog.getByRole('button', { name: 'Add' }).click();
      await dialog.getByLabel(`Repository ${index + 1}`).fill(row);
    }
    await dialog.getByRole('button', { name: 'OK' }).click();
    await extension.settle();
    const listed = (await options.getByLabel('Watched repository list').innerText()).split('\n').filter(Boolean);
    expect(listed.every((name) => /^[^\s/]+\/[^\s/]+$/.test(name)) && new Set(listed).size === listed.length).toBe(
      true,
    );
  });
}

test('KG-19 一覧を取得できないリポジトリがあっても、ほかのリポジトリは設定できる', async ({ extension, github }) => {
  github.workflows.set('octo/alpha', [{ id: 1, name: 'CI', path: '.github/workflows/ci.yml' }]);
  // octo/beta は登録しないので 404 になる
  await extension.configure({ repos: [alpha, beta] });
  const options = await extension.openOptions();
  await options.getByRole('button', { name: 'Workflow settings' }).click();
  const dialog = options.getByRole('dialog');
  await expect(dialog.getByText('Loading workflows...')).toBeHidden();
  expect(github.callsOf('Workflows').length).toBeGreaterThanOrEqual(2);
  expect(await dialog.getByLabel('CI').count()).toBe(1);
});

test('KG-20 サイクルの途中で付けた既読を失わない', async ({ extension, github }) => {
  github.add({ type: 'PullRequest', id: 'P1', createdAt: ago({ days: 1 }) });
  await extension.configure({}, { notifications: [notification('P1', { isPullRequest: true })], badgeCount: 1 });
  const popup = await extension.openPopup();
  const statuses = github.hold('Statuses');
  const cycle = extension.refresh();
  await statuses.reached;
  await notificationRow(popup, 'title of P1').getByRole('button', { name: 'Unread' }).click();
  await expect.poll(async () => (await extension.local()).readNotificationIds).toEqual(['P1']);
  statuses.release();
  expect(await cycle).toEqual({ ok: true });
  const { notifications = [], readNotificationIds = [] } = await extension.local();
  const unread = notifications.filter(({ id }) => !readNotificationIds.includes(id)).map(({ id }) => id);
  expect(unread).toEqual([]);
});

test('KG-21 期限切れで消えた通知の、既読 ID を残さない', async ({ extension }) => {
  await extension.setLocal({
    notifications: [notification('I1', { detectedAt: ago({ days: 31 }) })],
    readNotificationIds: ['I1'],
  });
  await extension.restartServiceWorker();
  await expect.poll(() => extension.notificationIds()).toEqual([]);
  await extension.settle();
  expect((await extension.local()).readNotificationIds).toEqual([]);
});

test('KG-22 通知を保存できなかったサイクルは、基準時刻を進めない', async ({ extension, github }) => {
  await extension.configure();
  // ログイン名などを先に保存させ、次のサイクルで大きくなるのが通知だけになるようにする
  expect(await extension.refresh()).toEqual({ ok: true });
  const lastCheckedAt = ago({ hours: 1 });
  await extension.setLocal({ lastCheckedAt });
  github.add({ type: 'Issue', id: 'I1', createdAt: ago({ minutes: 10 }), title: 'x'.repeat(1_000) });
  await extension.fillLocalUntil(200);
  await extension.refresh();
  expect(await extension.notificationIds()).toEqual([]);
  expect((await extension.local()).lastCheckedAt).toBe(lastCheckedAt);
});

test('KG-03 端末の時計が進んでいても、GitHub の時計で次の基準時刻を決める', async ({ extension, github }) => {
  github.clockOffset = -3_600_000;
  await extension.configure({}, { lastCheckedAt: ago({ hours: 5 }) });
  await extension.refresh();
  const { lastCheckedAt } = await extension.local();
  expect(Date.parse(lastCheckedAt!)).toBeLessThan(Date.parse(ago({ hours: 1 })));
  expect(Date.parse(lastCheckedAt!)).toBeGreaterThan(Date.parse(ago({ hours: 1, minutes: 3 })));
});

test('KG-14 service worker が起き直した後に閉じても、既読の通知を取り除く', async ({ extension }) => {
  await extension.setLocal({ notifications: [notification('P1', { isPullRequest: true })], badgeCount: 1 });
  const popup = await extension.openPopup();
  await extension.restartServiceWorker();
  await notificationRow(popup, 'title of P1').getByRole('button', { name: 'Unread' }).click();
  await expect.poll(async () => (await extension.local()).readNotificationIds).toEqual(['P1']);
  // popup は 1 秒後につなぎ直す
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await popup.close();
  await expect.poll(() => extension.notificationIds()).toEqual([]);
});

test('KG-23 サイクルの保存中に popup を開いても、新しい通知が消えない', async ({ extension, github }) => {
  for (let index = 0; index < 20; index += 1) {
    github.add({ type: 'PullRequest', id: `P${index}`, createdAt: ago({ minutes: 10 }) });
  }
  await extension.configure({}, { notifications: [notification('old')], readNotificationIds: ['old'], badgeCount: 0 });
  const statuses = github.hold('Statuses');
  const cycle = extension.refresh();
  await statuses.reached;
  const popups = [extension.openPopup(), extension.openPopup()];
  statuses.release();
  expect(await cycle).toEqual({ ok: true });
  await Promise.all(popups);
  await extension.settle();
  expect((await extension.notificationIds()).filter((id) => id.startsWith('P'))).toHaveLength(20);
  expect(await extension.badgeText()).toBe('20');
});
