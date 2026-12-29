import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import OptionsApp from '../src/options/optionsApp';
import { createChromeMock, type ChromeMockController } from './helpers/chromeMock';
import { flushPromises, renderReact } from './helpers/react';

const patStorageMocks = vi.hoisted(() => ({
  saveEncryptedPat: vi.fn(async (_pat: string) => {}),
  clearEncryptedPat: vi.fn(async () => {}),
  hasEncryptedPat: vi.fn(async () => false),
  hasReadablePat: vi.fn(async () => false),
  loadDecryptedPat: vi.fn(async () => 'github_pat_test'),
}));

vi.mock('../src/shared/patStorage', () => ({
  saveEncryptedPat: patStorageMocks.saveEncryptedPat,
  clearEncryptedPat: patStorageMocks.clearEncryptedPat,
  hasEncryptedPat: patStorageMocks.hasEncryptedPat,
  hasReadablePat: patStorageMocks.hasReadablePat,
  loadDecryptedPat: patStorageMocks.loadDecryptedPat,
}));

declare const global: typeof globalThis & { chrome: ChromeMockController['chrome'] };

function findButton(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text));
}

function formatLocalDateTime(value: string) {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('/') +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

async function setTextValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('options App', () => {
  let chromeMock: ChromeMockController;

  beforeEach(() => {
    chromeMock = createChromeMock();
    global.chrome = chromeMock.chrome;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    patStorageMocks.saveEncryptedPat.mockClear();
    patStorageMocks.clearEncryptedPat.mockClear();
    patStorageMocks.hasEncryptedPat.mockReset();
    patStorageMocks.hasReadablePat.mockReset();
    patStorageMocks.loadDecryptedPat.mockReset();
    patStorageMocks.loadDecryptedPat.mockResolvedValue('github_pat_test');
    patStorageMocks.hasEncryptedPat.mockResolvedValue(false);
    patStorageMocks.hasReadablePat.mockResolvedValue(false);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
    Reflect.deleteProperty(global, 'chrome');
  });

  it('sync storage の内容と PAT 状態を初期表示する', async () => {
    const expectedLastCheckedAt = formatLocalDateTime('2026-05-17T01:02:03Z');
    patStorageMocks.hasReadablePat.mockResolvedValue(true);
    chromeMock.setSyncState({
      repos: [
        { owner: 'octo', name: 'repo1' },
        { owner: 'hubot', name: 'repo2' },
      ],
      intervalMinutes: 15,
      notifyDraftPr: false,
    });
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-17T01:02:03Z',
    });

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const passwordInput = view.container.querySelector('input[type="password"]') as HTMLInputElement;
    const repoList = view.container.querySelector('[aria-label="監視対象リポジトリ一覧"]') as HTMLElement;
    const numberInput = view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement;

    expect(view.container.textContent).toContain('現在の状態: PAT 設定済み');
    expect(passwordInput.placeholder).toContain('変更する場合のみ新しい PAT を入力');
    expect(repoList.textContent).toBe('octo/repo1\nhubot/repo2');
    expect(numberInput.value).toBe('15');
    const draftCheckbox = view.container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(draftCheckbox.checked).toBe(false);
    expect(view.container.textContent).toContain('通知設定');
    expect(view.container.textContent).toContain('ドラフトPRを通知対象に含める');
    expect(view.container.textContent).toContain('Closeされた項目を自動的に削除する');
    expect(view.container.textContent).toContain(
      '通知内容の最新取得日時を表示します。リセットすると、次回更新時に当日00:00:00からの通知内容を取得します。',
    );
    expect(view.container.textContent).toContain(expectedLastCheckedAt);

    await view.unmount();
  });

  it('最終チェック日をリセットできる', async () => {
    const expectedLastCheckedAt = formatLocalDateTime('2026-05-17T01:02:03Z');
    chromeMock.setLocalState({
      lastCheckedAt: '2026-05-17T01:02:03Z',
    });

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const button = findButton(view.container, 'リセット');
    expect(button).toBeTruthy();
    expect(view.container.textContent).toContain(expectedLastCheckedAt);

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.storage.local.set).toHaveBeenCalledWith({ lastCheckedAt: null }, expect.any(Function));
    expect(view.container.textContent).toContain('未設定');

    await view.unmount();
  });

  it('リポジトリ設定ダイアログの変更を保存でき、キャンセルは反映しない', async () => {
    patStorageMocks.hasReadablePat.mockResolvedValue(false);

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const settingsButton = findButton(view.container, 'リポジトリ設定');
    expect(settingsButton).toBeTruthy();

    await act(async () => {
      settingsButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeTruthy();

    const addButton = findButton(view.container, '追加');
    await act(async () => {
      addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const repoInputs = view.container.querySelectorAll(
      '[role="dialog"] input[type="text"]',
    ) as NodeListOf<HTMLInputElement>;
    const colorInputs = view.container.querySelectorAll(
      '[role="dialog"] input[type="color"]',
    ) as NodeListOf<HTMLInputElement>;
    expect(repoInputs).toHaveLength(3);
    expect(colorInputs).toHaveLength(3);
    colorInputs.forEach((input) => {
      expect(input.value).toMatch(/^#[0-9a-f]{6}$/);
    });

    await setTextValue(repoInputs[0], 'octo');
    expect(repoInputs[0].value).toBe('octo');
    await setTextValue(repoInputs[0], 'octo/repo1');
    await setTextValue(repoInputs[1], 'partial');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(colorInputs[0], '#ff0000');
      colorInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      colorInputs[0].dispatchEvent(new Event('change', { bubbles: true }));
    });
    const deleteButtons = Array.from(view.container.querySelectorAll('[role="dialog"] button')).filter((button) =>
      button.textContent?.includes('削除'),
    );
    await act(async () => {
      deleteButtons[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.container.querySelectorAll('[role="dialog"] input[type="text"]')).toHaveLength(2);

    const okButton = findButton(view.container, 'OK');
    await act(async () => {
      okButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(view.container.textContent).toContain('octo/repo1');

    await act(async () => {
      settingsButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const cancelButton = findButton(view.container, 'キャンセル');
    const dialogRepoInput = view.container.querySelector('[role="dialog"] input[type="text"]') as HTMLInputElement;
    await setTextValue(dialogRepoInput, 'changed/repo');
    await act(async () => {
      cancelButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.container.textContent).toContain('octo/repo1');
    expect(view.container.textContent).not.toContain('changed/repo');

    const passwordInput = view.container.querySelector('input[type="password"]') as HTMLInputElement;
    const numberInput = view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement;
    const form = view.container.querySelector('form') as HTMLFormElement;

    await setTextValue(passwordInput, 'github_pat_new_value');
    await setTextValue(numberInput, '30');

    patStorageMocks.hasReadablePat.mockResolvedValue(true);

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.storage.sync.set).toHaveBeenCalledWith(
      // KG-16 変えた項目だけを書く
      { repos: [{ owner: 'octo', name: 'repo1', color: '#ff0000' }], intervalMinutes: 30 },
      expect.any(Function),
    );
    expect(patStorageMocks.saveEncryptedPat).toHaveBeenCalledWith('github_pat_new_value');
    expect(passwordInput.value).toBe('');
    expect(view.container.textContent).toContain('保存しました');
    expect(view.container.textContent).toContain('現在の状態: PAT 設定済み');

    await view.unmount();
  });

  it('ワークフローを REST API から選択し、設定として保存できる', async () => {
    chromeMock.setSyncState({
      repos: [
        { owner: 'octo', name: 'repo' },
        { owner: 'octo', name: 'repo2' },
      ],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const secondRepo = String(input).includes('/repos/octo/repo2/');
        return {
          ok: true,
          json: async () => ({
            workflows: [
              {
                id: secondRepo ? 43 : 42,
                name: secondRepo ? 'Deploy' : 'CI',
                path: secondRepo ? '.github/workflows/deploy.yml' : '.github/workflows/ci.yml',
              },
            ],
          }),
        };
      }),
    );
    const view = await renderReact(<OptionsApp />);
    await flushPromises();
    await act(async () => {
      findButton(view.container, 'ワークフロー設定')?.click();
    });
    await flushPromises();
    const checkbox = view.container.querySelector('[role="dialog"] input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    const dialogPanel = dialog.firstElementChild as HTMLElement;
    expect(dialog.style.alignItems).toBe('flex-start');
    expect(dialog.style.justifyContent).toBe('center');
    expect(dialog.style.paddingTop).toBe('140px');
    expect(dialogPanel.style.maxHeight).toBe('680px');
    expect(dialogPanel.style.overflowY).toBe('auto');
    await act(async () => {
      checkbox.click();
    });
    expect(checkbox.checked).toBe(true);

    const repositoryHeader = findButton(view.container, 'octo/repo');
    expect(repositoryHeader?.getAttribute('aria-expanded')).toBe('true');
    const workflowListId = repositoryHeader?.getAttribute('aria-controls');
    const workflowList = Array.from(view.container.querySelectorAll('[id]')).find(
      (element) => element.id === workflowListId,
    ) as HTMLElement;
    await act(async () => {
      repositoryHeader?.click();
    });
    expect(repositoryHeader?.getAttribute('aria-expanded')).toBe('false');
    expect(workflowList.querySelector('label')).toBeNull();
    const secondRepositoryHeader = findButton(view.container, 'octo/repo2');
    const secondWorkflowListId = secondRepositoryHeader?.getAttribute('aria-controls');
    const secondWorkflowList = Array.from(view.container.querySelectorAll('[id]')).find(
      (element) => element.id === secondWorkflowListId,
    ) as HTMLElement;
    expect(secondRepositoryHeader?.getAttribute('aria-expanded')).toBe('true');
    expect(secondWorkflowList.querySelector('label')?.textContent).toContain('Deploy');

    await act(async () => {
      repositoryHeader?.click();
    });
    expect(repositoryHeader?.getAttribute('aria-expanded')).toBe('true');
    expect((workflowList.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);

    await act(async () => {
      repositoryHeader?.click();
    });
    expect(workflowList.querySelector('label')).toBeNull();
    await act(async () => {
      findButton(view.container, 'OK')?.click();
    });
    await act(async () => {
      (view.container.querySelector('form') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await flushPromises();
    expect(chromeMock.getSyncState().workflows).toEqual([
      {
        owner: 'octo',
        name: 'repo',
        workflowId: 42,
        workflowName: 'CI',
        path: '.github/workflows/ci.yml',
      },
    ]);
    await view.unmount();
  });

  it('notifyIssues が OFF のとき assignee 限定チェックボックスを disabled にして false へリセットする', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo1' }],
      notifyIssues: true,
      notifyAssignedIssuesOnly: true,
    });

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const findCheckbox = (labelText: string) =>
      Array.from(view.container.querySelectorAll('label'))
        .find((label) => label.textContent?.includes(labelText))
        ?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const notifyIssuesCheckbox = findCheckbox('全てのissueの通知を有効にする');
    const assignedOnlyCheckbox = findCheckbox('自分がassigneeに設定されたissueだけを通知する');

    expect(notifyIssuesCheckbox.checked).toBe(true);
    expect(assignedOnlyCheckbox.checked).toBe(true);
    expect(assignedOnlyCheckbox.disabled).toBe(false);

    await act(async () => {
      notifyIssuesCheckbox.click();
    });

    expect(notifyIssuesCheckbox.checked).toBe(false);
    expect(assignedOnlyCheckbox.disabled).toBe(true);
    expect(assignedOnlyCheckbox.checked).toBe(false);

    const form = view.container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.storage.sync.set).toHaveBeenCalledWith(
      expect.objectContaining({ notifyIssues: false, notifyAssignedIssuesOnly: false }),
      expect.any(Function),
    );

    await view.unmount();
  });

  it('15 未満の監視間隔は保存時に 15 へクランプする', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo1' }],
      intervalMinutes: 30,
      notifyDraftPr: true,
      autoRemoveClosed: true,
    });

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const numberInput = view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement;
    const form = view.container.querySelector('form') as HTMLFormElement;

    await setTextValue(numberInput, '5');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.storage.sync.set).toHaveBeenCalledWith(
      expect.objectContaining({ intervalMinutes: 15 }),
      expect.any(Function),
    );
    expect(numberInput.value).toBe('15');

    await view.unmount();
  });

  it('期限切れ通知の自動削除設定を表示して保存できる', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'repo1' }],
      autoRemoveExpired: true,
      expiredRetentionDays: 45,
    });

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const autoRemoveCheckbox = Array.from(view.container.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('一定期間経過した通知を自動的に削除する'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const retentionInput = view.container.querySelector('input[aria-label="通知を保持する日数"]') as HTMLInputElement;

    expect(autoRemoveCheckbox).toBeTruthy();
    expect(retentionInput).toBeTruthy();
    expect(autoRemoveCheckbox.checked).toBe(true);
    expect(retentionInput.value).toBe('45');
    expect(retentionInput.disabled).toBe(false);

    await act(async () => {
      autoRemoveCheckbox.click();
    });

    expect(autoRemoveCheckbox.checked).toBe(false);
    expect(retentionInput.disabled).toBe(true);

    await act(async () => {
      autoRemoveCheckbox.click();
    });
    await setTextValue(retentionInput, '60');

    const form = view.container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.storage.sync.set).toHaveBeenCalledWith({ expiredRetentionDays: 60 }, expect.any(Function));

    await view.unmount();
  });

  it('保存済み PAT を削除できる', async () => {
    patStorageMocks.hasEncryptedPat.mockResolvedValue(true);
    patStorageMocks.hasReadablePat.mockResolvedValue(true);

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const button = findButton(view.container, '保存済み PAT を削除');
    expect(button).toBeTruthy();

    patStorageMocks.hasEncryptedPat.mockResolvedValue(false);
    patStorageMocks.hasReadablePat.mockResolvedValue(false);

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(window.confirm).toHaveBeenCalledWith('PAT を削除しますがよろしいですか？');
    expect(patStorageMocks.clearEncryptedPat).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain('PAT を削除しました');
    expect(view.container.textContent).toContain('現在の状態: PAT 未設定');

    await view.unmount();
  });

  it('保存済み PAT の削除をキャンセルすると何も変更しない', async () => {
    patStorageMocks.hasEncryptedPat.mockResolvedValue(true);
    patStorageMocks.hasReadablePat.mockResolvedValue(true);
    vi.mocked(window.confirm).mockReturnValue(false);

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const button = findButton(view.container, '保存済み PAT を削除');
    expect(button).toBeTruthy();

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(window.confirm).toHaveBeenCalledWith('PAT を削除しますがよろしいですか？');
    expect(patStorageMocks.clearEncryptedPat).not.toHaveBeenCalled();
    expect(view.container.textContent).not.toContain('PAT を削除しました');
    expect(view.container.textContent).toContain('現在の状態: PAT 設定済み');

    await view.unmount();
  });

  it('PAT 保存に失敗した場合はエラーメッセージを表示する', async () => {
    patStorageMocks.saveEncryptedPat.mockRejectedValueOnce(new Error('save failed'));

    const view = await renderReact(<OptionsApp />);
    await flushPromises();

    const passwordInput = view.container.querySelector('input[type="password"]') as HTMLInputElement;
    const form = view.container.querySelector('form') as HTMLFormElement;

    await setTextValue(passwordInput, 'github_pat_error');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('保存に失敗しました');

    await view.unmount();
  });

  async function submit(container: HTMLElement) {
    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushPromises();
  }

  async function click(container: HTMLElement, text: string) {
    await act(async () => findButton(container, text)?.click());
    await flushPromises();
  }

  it('KG-13 設定を保存できなければ、失敗を表示する', async () => {
    const view = await renderReact(<OptionsApp />);
    await setTextValue(view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement, '30');
    chromeMock.failNextSet('sync');
    await submit(view.container);

    expect(view.container.textContent).toContain('保存に失敗しました');
    expect(view.container.textContent).not.toContain('保存しました');
    await view.unmount();
  });

  it('KG-16 設定を読み込むまでは保存できない', async () => {
    chromeMock.setSyncState({ repos: [{ owner: 'octo', name: 'repo' }] });
    chromeMock.chrome.storage.sync.get.mockImplementationOnce(() => {});
    const view = await renderReact(<OptionsApp />);

    expect(view.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    await submit(view.container);
    expect(chromeMock.chrome.storage.sync.set).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('KG-16 別の画面で変わった項目を残し、保存後に表示へ反映する', async () => {
    const view = await renderReact(<OptionsApp />);
    chromeMock.setSyncState({ expiredRetentionDays: 7 });
    await setTextValue(view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement, '30');
    await submit(view.container);

    expect(chromeMock.getSyncState()).toEqual({ expiredRetentionDays: 7, intervalMinutes: 30 });
    expect(view.container.querySelector<HTMLInputElement>('input[aria-label="通知を保持する日数"]')?.value).toBe('7');
    await view.unmount();
  });

  it('設定を読み込めなければ失敗を知らせ、再試行できる', async () => {
    chromeMock.setSyncState({ intervalMinutes: 45 });
    chromeMock.chrome.storage.sync.get.mockImplementationOnce(() => {
      throw new Error('storage error');
    });
    const view = await renderReact(<OptionsApp />);
    await flushPromises();
    const submitButton = () => view.container.querySelector<HTMLButtonElement>('button[type="submit"]');

    expect(view.container.textContent).toContain('設定の読み込みに失敗しました');
    expect(submitButton()?.disabled).toBe(true);

    await click(view.container, '再試行');
    expect(view.container.textContent).not.toContain('設定の読み込みに失敗しました');
    expect(submitButton()?.disabled).toBe(false);
    expect(view.container.querySelector<HTMLInputElement>('input[aria-label="監視間隔"]')?.value).toBe('45');
    await view.unmount();
  });

  it('ほかの画面の変更と合わさっても、Issue の通知が無効なら担当だけの設定を残さない', async () => {
    const view = await renderReact(<OptionsApp />);
    chromeMock.setSyncState({ notifyAssignedIssuesOnly: true });
    const notifyIssues = Array.from(view.container.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('全てのissueの通知を有効にする'))
      ?.querySelector('input');
    await act(async () => notifyIssues?.click());
    await submit(view.container);

    expect(chromeMock.getSyncState()).toEqual({ notifyIssues: false, notifyAssignedIssuesOnly: false });
    await view.unmount();
  });

  it('保存を待つ間の編集を残し、次の保存で書き込む', async () => {
    const view = await renderReact(<OptionsApp />);
    const interval = view.container.querySelector('input[aria-label="監視間隔"]') as HTMLInputElement;
    const retention = view.container.querySelector('input[aria-label="通知を保持する日数"]') as HTMLInputElement;
    await setTextValue(interval, '30');

    let finishSaving = () => {};
    chromeMock.chrome.storage.sync.set.mockImplementationOnce((_items: unknown, callback: () => void) => {
      finishSaving = callback;
    });
    await submit(view.container);
    await setTextValue(retention, '7');
    await act(async () => finishSaving());
    await flushPromises();
    expect(retention.value).toBe('7');

    await submit(view.container);
    expect(chromeMock.getSyncState()).toMatchObject({ expiredRetentionDays: 7 });
    await view.unmount();
  });

  it('リポジトリ名の大文字と小文字が変わっても、選択中のワークフローを選択中と表示する', async () => {
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'Repo' }],
      workflows: [{ owner: 'octo', name: 'repo', workflowId: 1, workflowName: 'CI', path: '.github/workflows/ci.yml' }],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ workflows: [{ id: 1, name: 'CI', path: '.github/workflows/ci.yml' }] }),
      })),
    );
    const view = await renderReact(<OptionsApp />);
    await click(view.container, 'ワークフロー設定');

    expect(view.container.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')?.checked).toBe(
      true,
    );
    vi.unstubAllGlobals();
    await view.unmount();
  });

  it('KG-18 形式の違うリポジトリと重複を知らせ、直すまで確定しない', async () => {
    const view = await renderReact(<OptionsApp />);
    await click(view.container, 'リポジトリ設定');
    const inputs = () => view.container.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="text"]');
    const rows = ['octo/repo', 'https://github.com/octo/repo', 'Octo/Repo', 'octo/a b', ''];
    for (const [index, row] of rows.entries()) {
      await click(view.container, '追加');
      await setTextValue(inputs()[index], row);
    }
    await click(view.container, 'OK');

    const alert = view.container.querySelector('[role="dialog"] [role="alert"]');
    expect(Array.from(alert?.children ?? [], (item) => item.textContent)).toEqual([
      'owner/repo の形式で入力してください: https://github.com/octo/repo',
      '重複しています: Octo/Repo',
      'owner/repo の形式で入力してください: octo/a b',
    ]);

    for (const index of [1, 2, 3]) {
      await setTextValue(inputs()[index], '');
    }
    await click(view.container, 'OK');
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    expect(view.container.querySelector('[aria-label="監視対象リポジトリ一覧"]')?.textContent).toBe('octo/repo');
    await view.unmount();
  });

  it('KG-19 一覧を取得できないリポジトリの選択を残し、ほかのリポジトリを設定できる', async () => {
    const workflow = (name: string, workflowId: number) => ({
      owner: 'octo',
      name,
      workflowId,
      workflowName: `workflow ${workflowId}`,
      path: `.github/workflows/${workflowId}.yml`,
    });
    chromeMock.setSyncState({
      repos: [
        { owner: 'octo', name: 'ok' },
        { owner: 'octo', name: 'failing' },
      ],
      workflows: [workflow('failing', 9), workflow('ok', 8)],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/failing/')
          ? { ok: false, status: 404 }
          : {
              ok: true,
              json: async () => ({ workflows: [{ id: 1, name: 'workflow 1', path: '.github/workflows/1.yml' }] }),
            },
      ),
    );
    const view = await renderReact(<OptionsApp />);
    await click(view.container, 'ワークフロー設定');

    const dialog = view.container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await act(async () => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
    await click(view.container, 'OK');
    await submit(view.container);

    // 取得できた ok から消えていた 8 は外れ、確かめられない failing の 9 は残る
    expect(chromeMock.getSyncState().workflows).toEqual([workflow('failing', 9), workflow('ok', 1)]);
    vi.unstubAllGlobals();
    await view.unmount();
  });
});
