import { ago, notification, TEST_PAT, workflow } from './support/extension';
import { expect, test } from './support/test';

const alpha = { owner: 'octo', name: 'alpha', color: '#112233' };
const beta = { owner: 'octo', name: 'beta', color: '#445566' };

test.describe('設定の保存', () => {
  test('OP-T08 画面で変えた設定を保存し、開き直しても残る', async ({ extension }) => {
    const options = await extension.openOptions();
    await options.getByLabel('Notify about draft PRs').uncheck();
    await options.getByLabel('Automatically remove closed items').uncheck();
    await options.getByLabel('Only notify about issues assigned to me').check();
    await options.getByLabel('Days to keep notifications').fill('7');
    await options.getByLabel('Watch interval').fill('45');
    // OP-I01 保存を押すまでは何も書かない
    expect(await extension.sync()).toEqual({});

    await options.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(options.getByText('Saved', { exact: true })).toBeVisible();
    expect(await extension.sync()).toEqual({
      repos: [],
      workflows: [],
      intervalMinutes: 45,
      notifyDraftPr: false,
      autoRemoveClosed: false,
      notifyIssues: true,
      notifyAssignedIssuesOnly: true,
      autoRemoveExpired: true,
      expiredRetentionDays: 7,
    });
    await expect.poll(async () => (await extension.alarm())?.periodInMinutes).toBe(45);

    await options.reload();
    await expect(options.getByLabel('Watch interval')).toHaveValue('45');
    await expect(options.getByLabel('Notify about draft PRs')).not.toBeChecked();
  });

  test('OP-I02 Issue の通知を切ると、担当だけの設定も切れる', async ({ extension }) => {
    await extension.setSync({ notifyAssignedIssuesOnly: true });
    const options = await extension.openOptions();
    const assignedOnly = options.getByLabel('Only notify about issues assigned to me');
    await expect(assignedOnly).toBeChecked();
    await options.getByLabel('Enable notifications for all issues').uncheck();
    await expect(assignedOnly).not.toBeChecked();
    await expect(assignedOnly).toBeDisabled();
    await options.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(options.getByText('Saved', { exact: true })).toBeVisible();
    expect(await extension.sync()).toMatchObject({ notifyIssues: false, notifyAssignedIssuesOnly: false });
  });

  for (const { field, value } of [
    { field: 'Watch interval', value: '14' },
    { field: 'Watch interval', value: '15.5' },
    { field: 'Days to keep notifications', value: '-5' },
  ]) {
    test(`OP-T06 「${field}」が ${value} なら、入力検査で止まり保存しない`, async ({ extension }) => {
      const options = await extension.openOptions();
      const input = options.getByLabel(field);
      await input.fill(value);
      await options.getByRole('button', { name: 'Save', exact: true }).click();
      expect(await input.evaluate((element: HTMLInputElement) => element.validity.valid)).toBe(false);
      await extension.settle();
      expect(await extension.sync()).toEqual({});
    });
  }

  test('OP-T16 最新取得日時をリセットすると、通知は残り、日時だけが消える', async ({ extension }) => {
    await extension.setLocal({
      lastCheckedAt: ago({ hours: 1 }),
      notifications: [notification('I1')],
      badgeCount: 1,
    });
    const options = await extension.openOptions();
    await expect(options.getByLabel('lastCheckedAt')).toHaveText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    await options.getByRole('button', { name: 'Reset' }).click();
    await expect(options.getByLabel('lastCheckedAt')).toHaveText('Not set');
    expect((await extension.local()).lastCheckedAt).toBeNull();
    expect(await extension.notificationIds()).toEqual(['I1']);
    expect(await extension.badgeText()).toBe('1');
  });
});

test.describe('PAT', () => {
  test('OP-T09 CR-I06 入力した PAT を暗号化して保存し、監視に使う', async ({ extension, github }) => {
    await extension.setSync({ repos: [alpha] });
    const options = await extension.openOptions();
    await expect(options.getByText('Current status: PAT not configured')).toBeVisible();
    const input = options.getByPlaceholder('Enter a PAT');
    await input.fill(`  ${TEST_PAT} `);
    await options.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(options.getByText('Current status: PAT configured')).toBeVisible();
    await expect(options.locator('input[type=password]')).toHaveValue('');

    const { encryptedPat } = await extension.local();
    expect(encryptedPat).toBeTruthy();
    expect(JSON.stringify([await extension.sync(), await extension.local()])).not.toContain(TEST_PAT);

    expect(await extension.refresh()).toEqual({ ok: true });
    expect(github.callsOf('SearchIssues')[0].authorization).toBe(`bearer ${TEST_PAT}`);
  });

  test('OP-T12 OP-T14 確認でキャンセルすると残り、OK を選ぶと削除する', async ({ extension }) => {
    await extension.configure();
    const options = await extension.openOptions();
    const remove = options.getByRole('button', { name: 'Delete saved PAT' });

    options.once('dialog', (dialog) => void dialog.dismiss());
    await remove.click();
    await extension.settle();
    expect((await extension.local()).encryptedPat).toBeTruthy();

    options.once('dialog', (dialog) => void dialog.accept());
    await remove.click();
    await expect(options.getByText('Deleted the PAT')).toBeVisible();
    await expect(remove).toBeDisabled();
    expect((await extension.local()).encryptedPat).toBeNull();
    expect(await extension.refresh()).toMatchObject({ ok: false });
  });

  test('CR-T07 復号できない PAT は捨てて、未設定と表示する', async ({ extension }) => {
    await extension.configure({}, { patCurrentStartupAt: '2020-02-02T00:00:00.000Z' });
    const options = await extension.openOptions();
    await expect(options.getByText('Current status: PAT not configured')).toBeVisible();
    await expect.poll(async () => (await extension.local()).encryptedPat).toBeNull();
  });
});

test.describe('リポジトリ設定', () => {
  test('OP-T17 OP-T19 追加、変更、削除をして OK を押し、保存すると反映される', async ({ extension }) => {
    await extension.setSync({ repos: [alpha, beta] });
    const options = await extension.openOptions();
    await options.getByRole('button', { name: 'Repository settings' }).click();
    const dialog = options.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Delete' }).first().click();
    await dialog.getByLabel('Display color 1').fill('#abcdef');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await dialog.getByLabel('Repository 2').fill('  octo/gamma ');
    await dialog.getByLabel('Display color 2').fill('#010203');
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect(options.getByLabel('Watched repository list')).toHaveText('octo/beta\nocto/gamma');
    expect((await extension.sync()).repos).toEqual([alpha, beta]);

    await options.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(options.getByText('Saved', { exact: true })).toBeVisible();
    expect((await extension.sync()).repos).toEqual([
      { ...beta, color: '#abcdef' },
      { owner: 'octo', name: 'gamma', color: '#010203' },
    ]);
  });

  test('OP-T20 キャンセルすると、編集を捨てる', async ({ extension }) => {
    await extension.setSync({ repos: [alpha] });
    const options = await extension.openOptions();
    await options.getByRole('button', { name: 'Repository settings' }).click();
    await options.getByLabel('Repository 1', { exact: true }).fill('octo/changed');
    await options.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(options.getByLabel('Watched repository list')).toHaveText('octo/alpha');
  });
});

test.describe('ワークフロー設定', () => {
  test('OP-T22 OP-T25 一覧から選んで保存する。なくなったものは選択から外れる', async ({ extension, github }) => {
    github.workflows.set('octo/alpha', [
      { id: 1, name: 'CI', path: '.github/workflows/ci.yml' },
      { id: 2, name: 'Release', path: '.github/workflows/release.yml' },
    ]);
    github.workflows.set('octo/beta', []);
    await extension.configure({ repos: [alpha, beta], workflows: [workflow(1), workflow(99)] });
    const options = await extension.openOptions();
    await options.getByRole('button', { name: 'Workflow settings' }).click();
    const dialog = options.getByRole('dialog');
    await expect(dialog.getByLabel('CI')).toBeChecked();
    await expect(dialog.getByLabel('Release')).not.toBeChecked();
    await dialog.getByLabel('Release').check();
    await dialog.getByRole('button', { name: 'OK' }).click();
    await options.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(options.getByText('Saved', { exact: true })).toBeVisible();

    expect((await extension.sync()).workflows).toEqual([
      workflow(1),
      workflow(2, { workflowName: 'Release', path: '.github/workflows/release.yml' }),
    ]);
    expect(github.callsOf('Workflows')[0].authorization).toBe(`bearer ${TEST_PAT}`);
  });

  test('OP-T23 PAT がなければ、一覧の代わりに理由を表示する', async ({ extension, github }) => {
    await extension.setSync({ repos: [alpha] });
    const options = await extension.openOptions();
    await options.getByRole('button', { name: 'Workflow settings' }).click();
    const dialog = options.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toHaveText('Configure a PAT first.');
    await expect(dialog.getByRole('button', { name: 'OK' })).toBeDisabled();
    expect(github.callsOf('Workflows')).toHaveLength(0);
  });
});
