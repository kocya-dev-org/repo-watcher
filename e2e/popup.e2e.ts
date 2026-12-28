import { ago, notification, workflowRun } from './support/extension';
import { expect, notificationRow, notificationTitles, test } from './support/test';

const pullRequest = (id: string, patch = {}) => notification(id, { isPullRequest: true, ...patch });

test.describe('popup の表示', () => {
  test('PU-D08 通知がなければ、タブを出さずにその旨を表示する', async ({ extension }) => {
    const popup = await extension.openPopup();
    await expect(popup.getByText('No notifications available.')).toBeVisible();
    await expect(popup.getByRole('tab')).toHaveCount(0);
  });

  test('PU-D03 PR と Issue をタブで分け、リポジトリごとに新しい順で並べる', async ({ extension }) => {
    await extension.setLocal({
      notifications: [
        pullRequest('old', { detectedAt: ago({ hours: 3 }) }),
        pullRequest('zeta', { repo: 'zeta' }),
        pullRequest('latest', { detectedAt: ago({ hours: 1 }) }),
        notification('issue'),
      ],
      badgeCount: 4,
    });
    const popup = await extension.openPopup();
    await expect(notificationTitles(popup)).toHaveText(['title of latest', 'title of old', 'title of zeta']);
    await expect(popup.locator('button[aria-expanded]')).toHaveText([/octo\/alpha/, /octo\/zeta/]);

    await popup.getByRole('tab', { name: 'Issue' }).click();
    await expect(notificationTitles(popup)).toHaveText(['title of issue']);
  });

  test('PU-T11 見出しを押すと、そのリポジトリだけを折りたたむ', async ({ extension }) => {
    await extension.setLocal({
      notifications: [pullRequest('a'), pullRequest('b', { repo: 'beta' })],
      badgeCount: 2,
    });
    const popup = await extension.openPopup();
    const heading = popup.getByRole('button', { name: /octo\/alpha/ });
    await heading.click();
    await expect(notificationTitles(popup)).toHaveText(['title of b']);
    await heading.click();
    await expect(notificationTitles(popup)).toHaveText(['title of a', 'title of b']);
  });

  test('PU-D09 状態に応じた印、色、コメント数を表示する', async ({ extension }) => {
    await extension.setSync({ repos: [{ owner: 'octo', name: 'alpha', color: '#ff0000' }] });
    await extension.setLocal({
      notifications: [
        pullRequest('draft', { isDraft: true, kinds: ['updated', 'mention'], commentCount: 120 }),
        pullRequest('approved', { isApproved: true }),
        pullRequest('changes', { isChangesRequested: true }),
        pullRequest('closed', { isPresentInLatestResult: false }),
        pullRequest('other', { repo: 'beta' }),
      ],
      badgeCount: 5,
    });
    const popup = await extension.openPopup();
    const draft = notificationRow(popup, 'title of draft');
    for (const label of ['Draft', 'Updated', 'Mention']) {
      await expect(draft.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(draft.getByLabel('Comment count:99')).toHaveText('99');
    await expect(draft).toHaveAccessibleName('Repository color:#ff0000');

    const approved = notificationRow(popup, 'title of approved');
    await expect(approved.getByText('Approved', { exact: true })).toBeVisible();
    await expect(approved.getByText('Draft', { exact: true })).toHaveCount(0);
    await expect(
      notificationRow(popup, 'title of changes').getByText('Changes requested', { exact: true }),
    ).toBeVisible();

    const transparent = 'rgba(0, 0, 0, 0)';
    await expect(approved).toHaveCSS('background-color', transparent);
    await expect(notificationRow(popup, 'title of closed')).not.toHaveCSS('background-color', transparent);
    await expect(notificationRow(popup, 'title of other')).toHaveAccessibleName('Repository color:#0969da');
  });

  test('NS-D05 設定で絞り込んだ通知は、表示とバッジから外れるが、保存は残る', async ({ extension }) => {
    await extension.setSync({ notifyDraftPr: false, notifyAssignedIssuesOnly: true });
    await extension.setLocal({
      notifications: [
        pullRequest('draft', { isDraft: true }),
        pullRequest('ready', { isDraft: false }),
        notification('mine', { isViewerAssignee: true }),
        notification('others', { isViewerAssignee: false }),
      ],
      badgeCount: 4,
    });
    const popup = await extension.openPopup();
    await expect(notificationTitles(popup)).toHaveText(['title of ready']);
    await popup.getByRole('tab', { name: 'Issue' }).click();
    await expect(notificationTitles(popup)).toHaveText(['title of mine']);
    expect(await extension.badgeText()).toBe('2');
    expect(await extension.notificationIds()).toEqual(['draft', 'mine', 'others', 'ready']);

    await extension.setSync({ notifyDraftPr: true, notifyAssignedIssuesOnly: false });
    await expect(notificationTitles(popup)).toHaveCount(2);
    await expect.poll(() => extension.badgeText()).toBe('4');
  });

  test('PU-T09 開いている間に Issue の通知を無効にすると、PR のタブに戻る', async ({ extension }) => {
    await extension.setLocal({ notifications: [pullRequest('pr'), notification('issue')], badgeCount: 2 });
    const popup = await extension.openPopup();
    await popup.getByRole('tab', { name: 'Issue' }).click();
    await extension.setSync({ notifyIssues: false });
    await expect(popup.getByRole('tab', { name: 'Issue' })).toHaveCount(0);
    await expect(popup.getByRole('tab', { name: 'Pull Request' })).toHaveAttribute('aria-selected', 'true');
    await expect(notificationTitles(popup)).toHaveText(['title of pr']);
  });

  test('PU-D04 WF-D03 ワークフローの結果を、リポジトリと名前の順に表示する', async ({ extension }) => {
    await extension.setLocal({
      workflowRuns: [workflowRun(2), workflowRun(1, { conclusion: 'success' })],
      badgeCount: 1,
    });
    const popup = await extension.openPopup();
    await popup.getByRole('tab', { name: 'Workflows' }).click();
    await expect(popup.getByRole('link')).toHaveText(['workflow 1', 'Success', 'workflow 2', 'Failure']);
    await expect(popup.getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
  });
});

test.describe('既読', () => {
  test('NS-T03 PU-T06 1 件を既読にすると、バッジが減り、開き直すまで一覧に残る', async ({ extension }) => {
    await extension.setLocal({ notifications: [pullRequest('a'), pullRequest('b')], badgeCount: 2 });
    const popup = await extension.openPopup();
    const row = notificationRow(popup, 'title of a');
    await row.getByRole('button', { name: 'Unread' }).click();
    await expect(row.getByRole('button', { name: 'Read', exact: true })).toBeVisible();
    await expect.poll(() => extension.badgeText()).toBe('1');
    expect((await extension.local()).readNotificationIds).toEqual(['a']);

    await row.getByRole('button', { name: 'Read', exact: true }).click();
    await expect.poll(() => extension.badgeText()).toBe('2');

    await row.getByRole('button', { name: 'Unread' }).click();
    await expect.poll(() => extension.badgeText()).toBe('1');
    await popup.close();

    const reopened = await extension.openPopup();
    await expect(notificationTitles(reopened)).toHaveText(['title of b']);
    expect(await extension.local()).toMatchObject({ readNotificationIds: [], badgeCount: 1 });
    expect(await extension.notificationIds()).toEqual(['b']);
  });

  test('NS-T04 PU-T07 一括切り替えは、選択中のタブと絞り込みの範囲だけに効く', async ({ extension }) => {
    await extension.setSync({
      repos: [
        { owner: 'octo', name: 'alpha' },
        { owner: 'octo', name: 'beta' },
      ],
    });
    await extension.setLocal({
      notifications: [pullRequest('a1'), pullRequest('a2'), pullRequest('b', { repo: 'beta' }), notification('issue')],
      badgeCount: 4,
    });
    const popup = await extension.openPopup();
    await popup.getByRole('button', { name: 'Menu' }).click();
    await popup.getByRole('button', { name: 'Repository', exact: true }).click();
    await popup.getByRole('button', { name: 'Repository:octo/alpha' }).click();
    await popup.keyboard.press('Escape');
    await expect(notificationTitles(popup)).toHaveCount(2);
    // PU-I03 絞り込みはバッジに影響しない
    expect(await extension.badgeText()).toBe('4');

    await notificationRow(popup, 'title of a1').getByRole('button', { name: 'Unread' }).click();
    await popup.getByRole('button', { name: 'Mark visible list as read' }).click();
    await expect.poll(async () => (await extension.local()).readNotificationIds?.toSorted()).toEqual(['a1', 'a2']);
    await expect.poll(() => extension.badgeText()).toBe('2');

    await popup.getByRole('button', { name: 'Mark all as unread' }).click();
    await expect(popup.getByRole('button', { name: 'Mark all as read' })).toBeVisible();
    await expect.poll(() => extension.badgeText()).toBe('4');
  });
});

test.describe('popup の操作', () => {
  test('PU-T12 更新ボタンで監視し、終わると結果を表示する', async ({ extension, github }) => {
    github.add({ type: 'PullRequest', id: 'P1', createdAt: ago({ minutes: 5 }) });
    await extension.configure();
    const popup = await extension.openPopup();
    const search = github.hold('SearchPullRequests');
    await popup.getByRole('button', { name: 'Update', exact: true }).click();
    await search.reached;
    await expect(popup.getByRole('button', { name: 'Updating...' })).toBeDisabled();
    search.release();

    await expect(notificationTitles(popup)).toHaveText(['title of P1']);
    await expect(popup.getByRole('button', { name: 'Update', exact: true })).toBeEnabled();
    expect(await extension.badgeText()).toBe('1');
  });

  test('PU-T12 更新に失敗すると理由を表示し、次に成功すると消す', async ({ extension, github }) => {
    const popup = await extension.openPopup();
    await popup.getByRole('button', { name: 'Update', exact: true }).click();
    const error = popup.getByText('監視対象リポジトリが未設定です。');
    await expect(error).toBeVisible();

    github.add({ type: 'PullRequest', id: 'P1', createdAt: ago({ minutes: 5 }) });
    await extension.configure();
    await popup.getByRole('button', { name: 'Update', exact: true }).click();
    // エラーの文は更新を始めた時点で消えるので、結果が出てから確かめる
    await expect(notificationTitles(popup)).toHaveText(['title of P1']);
    await expect(error).toBeHidden();
  });

  test('PU-T13 一時停止と再開を切り替える', async ({ extension }) => {
    const popup = await extension.openPopup();
    await popup.getByRole('button', { name: 'Pause scheduled watch' }).click();
    await expect.poll(async () => (await extension.sync()).isWatchPaused).toBe(true);
    await popup.getByRole('button', { name: 'Resume scheduled watch' }).click();
    await expect.poll(async () => (await extension.sync()).isWatchPaused).toBe(false);
  });

  test('PU-T14 リンクは対応するページを開き、既読にはしない', async ({ extension }) => {
    const url = 'https://github.com/octo/alpha/pull/7';
    await extension.setLocal({
      notifications: [pullRequest('pr', { url, commentCount: 3, latestCommentUrl: `${url}#issuecomment-1` })],
      badgeCount: 1,
    });
    const popup = await extension.openPopup();
    const row = notificationRow(popup, 'title of pr');
    expect(await extension.openedUrl(() => row.getByRole('link', { name: 'title of pr' }).click())).toBe(url);
    expect(await extension.openedUrl(() => row.getByRole('link', { name: 'Comment count:3' }).click())).toBe(
      `${url}#issuecomment-1`,
    );
    await expect(row.getByRole('button', { name: 'Unread' })).toBeVisible();
    expect(await extension.badgeText()).toBe('1');

    await popup.getByRole('button', { name: 'Menu' }).click();
    expect(await extension.openedUrl(() => popup.getByRole('button', { name: 'Open Settings' }).click())).toMatch(
      /\/src\/options\/index\.html$/,
    );
  });

  test('PU-T02 新しい版があるときだけ、ウェブストアへの案内を出す', async ({ extension }) => {
    const label = 'A newer version is available. Open the Chrome Web Store.';
    await extension.setLocal({ latestReleaseVersion: '0.0.1' });
    const current = await extension.openPopup();
    await current.getByRole('button', { name: 'Menu' }).click();
    await expect(current.getByRole('button', { name: 'Help' })).toBeVisible();
    await expect(current.getByRole('button', { name: label })).toHaveCount(0);

    await extension.setLocal({ latestReleaseVersion: '99.0.0' });
    const outdated = await extension.openPopup();
    await outdated.getByRole('button', { name: 'Menu' }).click();
    expect(await extension.openedUrl(() => outdated.getByRole('button', { name: label }).click())).toMatch(
      /^https:\/\/chromewebstore\.google\.com\//,
    );
  });
});
