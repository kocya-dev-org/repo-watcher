import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import App from '../src/popup/App';
import { getMessage } from '../src/shared/i18n';
import { getHelpUrl, getWebStoreUrl } from '../src/shared/linkUrls';
import type { StoredNotification } from '../src/shared/notifications';
import { createChromeMock, type ChromeMockController } from './helpers/chromeMock';
import { flushPromises, renderReact } from './helpers/react';

declare const global: typeof globalThis & { chrome: ChromeMockController['chrome'] };

function findClickableItem(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll('li[aria-label^="リポジトリ色:"]')).find((item) =>
    item.textContent?.includes(text),
  );
}

function findLinkByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll('a')).find((link) => link.textContent?.includes(text));
}

function findButton(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text));
}

function findTab(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll('button[role="tab"]')).find((button) => button.textContent === text);
}

function findButtonByAriaLabel(container: HTMLElement, label: string) {
  return container.querySelector(`button[aria-label="${label}"]`);
}

function t(messageName: string, substitutions?: string | string[]) {
  return getMessage(messageName, substitutions);
}

describe('popup App', () => {
  let chromeMock: ChromeMockController;

  beforeEach(() => {
    chromeMock = createChromeMock();
    global.chrome = chromeMock.chrome;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    delete global.chrome;
  });

  it('通知を PR / Issue タブで切り替えて表示し、既定では PR タブを選択する', async () => {
    const notifications: StoredNotification[] = [
      {
        id: 'PR_1',
        kinds: ['new', 'mention'],
        isPullRequest: true,
        owner: 'octo',
        repo: 'repo',
        number: 10,
        title: 'PR 通知',
        url: 'https://example.com/pr/10',
        detectedAt: '2026-05-06T08:00:00.000Z',
      },
      {
        id: 'mention:ISSUE_1',
        isPullRequest: false,
        owner: 'octo',
        repo: 'repo',
        number: 11,
        title: 'Issue メンション',
        url: 'https://example.com/issues/11',
        detectedAt: '2026-05-06T07:00:00.000Z',
      },
      {
        id: 'assignee:ISSUE_2',
        isPullRequest: false,
        owner: 'octo',
        repo: 'repo',
        number: 12,
        title: '担当通知',
        url: 'https://example.com/issues/12',
        detectedAt: '2026-05-06T06:00:00.000Z',
      },
    ];

    chromeMock.setLocalState({
      notifications,
      readNotificationIds: [],
      badgeCount: 2,
    });
    chromeMock.setSyncState({
      repos: [],
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const pullRequestTab = findTab(view.container, t('popup.tabs.pullRequest'));
    const issueTab = findTab(view.container, t('popup.tabs.issue'));
    expect(pullRequestTab).toBeTruthy();
    expect(issueTab).toBeTruthy();
    expect(pullRequestTab?.getAttribute('aria-selected')).toBe('true');
    expect(issueTab?.getAttribute('aria-selected')).toBe('false');
    expect(view.container.textContent).toContain('PR 通知');
    expect(view.container.textContent).not.toContain('Issue メンション');
    expect(view.container.textContent).not.toContain('担当通知');
    expect(view.container.textContent).toContain('新規');
    expect(view.container.textContent).toContain('メンション');
    expect(view.container.querySelectorAll('[title="既読"]')).toHaveLength(0);
    expect(view.container.querySelectorAll('[title="未読"]')).toHaveLength(1);

    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(pullRequestTab?.getAttribute('aria-selected')).toBe('false');
    expect(issueTab?.getAttribute('aria-selected')).toBe('true');
    expect(view.container.textContent).toContain('Issue メンション');
    expect(view.container.textContent).toContain('担当通知');
    expect(view.container.textContent).toContain('メンション');
    expect(view.container.querySelectorAll('[title="未読"]')).toHaveLength(2);

    await view.unmount();
  });

  it('ワークフロータブでリポジトリごとに実行結果とリンクを表示する', async () => {
    chromeMock.setLocalState({
      workflowRuns: [
        {
          workflowId: 42,
          workflowName: 'CI',
          conclusion: 'failure',
          status: 'completed',
          htmlUrl: 'https://github.com/octo/repo/actions/runs/99',
          workflowHtmlUrl: 'https://github.com/octo/repo/actions/workflows/ci.yml',
          owner: 'octo',
          repo: 'repo',
        },
      ],
      notifications: [],
      readNotificationIds: [],
      badgeCount: 1,
    });
    const view = await renderReact(<App />);
    await flushPromises();
    await act(async () => {
      findTab(view.container, 'Workflows')?.click();
    });
    await flushPromises();
    expect(view.container.textContent).toContain('octo/repo');
    expect(view.container.textContent).toContain('CI');
    const workflowLink = findLinkByText(view.container, 'CI');
    expect(workflowLink?.getAttribute('href')).toBe('https://github.com/octo/repo/actions/workflows/ci.yml');
    expect(workflowLink?.getAttribute('target')).toBe('_blank');
    const resultLink = findLinkByText(view.container, 'Failure');
    expect(resultLink?.getAttribute('href')).toBe('https://github.com/octo/repo/actions/runs/99');
    await view.unmount();
  });

  it('表示対象のワークフローがなくなるとタブを隠し、PR タブへ戻る', async () => {
    chromeMock.setLocalState({
      workflowRuns: [
        {
          workflowId: 42,
          workflowName: 'CI',
          conclusion: 'failure',
          status: 'completed',
          htmlUrl: 'https://github.com/octo/repo/actions/runs/99',
          workflowHtmlUrl: 'https://github.com/octo/repo/actions/workflows/ci.yml',
          owner: 'octo',
          repo: 'repo',
        },
      ],
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    const view = await renderReact(<App />);
    await flushPromises();
    await act(async () => {
      findTab(view.container, 'Workflows')?.click();
    });
    await flushPromises();
    expect(findTab(view.container, 'Workflows')?.getAttribute('aria-selected')).toBe('true');

    chromeMock.setLocalState({
      workflowRuns: [],
      notifications: chromeMock.getLocalState().notifications,
      readNotificationIds: [],
      badgeCount: 0,
    });
    chromeMock.chrome.runtime.sendMessage.mockImplementationOnce(
      (_message: unknown, callback?: (response: unknown) => void) => callback?.({ ok: true }),
    );
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>(`button[title="${t('popup.refresh.idle')}"]`)?.click();
    });
    await flushPromises();

    expect(findTab(view.container, 'Workflows')).toBeUndefined();
    expect(findTab(view.container, t('popup.tabs.pullRequest'))?.getAttribute('aria-selected')).toBe('true');
    await view.unmount();
  });

  it('notifyIssues が OFF のとき Issue タブを表示せず PR タブを選択する', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'ISSUE_1',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'Issue 通知',
          url: 'https://example.com/issues/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });
    chromeMock.setSyncState({ notifyIssues: false });

    const view = await renderReact(<App />);
    await flushPromises();

    const pullRequestTab = findTab(view.container, t('popup.tabs.pullRequest'));
    expect(pullRequestTab).toBeTruthy();
    expect(findTab(view.container, t('popup.tabs.issue'))).toBeUndefined();
    expect(pullRequestTab?.getAttribute('aria-selected')).toBe('true');
    expect(view.container.textContent).toContain('PR 通知');
    expect(view.container.textContent).not.toContain('Issue 通知');

    await view.unmount();
  });

  it('ヘッダーのタイトル左側に拡張アイコンを表示する', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const heading = view.container.querySelector('h1');
    expect(heading?.textContent).toBe('Repo Watcher');

    const icon = heading?.parentElement?.querySelector('img');
    expect(icon).toBeTruthy();
    expect(icon?.getAttribute('src')).toBe('chrome-extension://test/icon48.png');
    expect(icon?.getAttribute('width')).toBe('32');
    expect(icon?.getAttribute('height')).toBe('32');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');

    await view.unmount();
  });

  it('ドラフト PR 通知設定が OFF のとき一覧と badge からドラフト PR を除外する', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_DRAFT',
          isPullRequest: true,
          isDraft: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'ドラフト PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_READY',
          isPullRequest: true,
          isDraft: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: '通常 PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });
    chromeMock.setSyncState({ notifyDraftPr: false });

    const view = await renderReact(<App />);
    await flushPromises();

    expect(view.container.textContent).not.toContain('ドラフト PR');
    expect(view.container.textContent).toContain('通常 PR');
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });

    await view.unmount();
  });

  it('既読/未読アイコンのクリックで既読状態と badge だけを切り替える', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'ISSUE_1',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'Issue メンション',
          url: 'https://example.com/issues/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const prItem = findClickableItem(view.container, 'PR 通知');
    expect(prItem).toBeTruthy();

    const unreadIcon = prItem?.querySelector('button[title="未読"]');
    expect(unreadIcon).toBeTruthy();

    await act(async () => {
      unreadIcon?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.tabs.create).not.toHaveBeenCalled();
    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: ['PR_1'],
      badgeCount: 1,
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
    expect(view.container.querySelectorAll('[title="既読"]')).toHaveLength(1);

    const readIcon = prItem?.querySelector('button[title="既読"]');
    expect(readIcon).toBeTruthy();

    await act(async () => {
      readIcon?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: [],
      badgeCount: 2,
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '2' });
    expect(view.container.querySelectorAll('[title="未読"]')).toHaveLength(1);

    await view.unmount();
  });

  it('全既読/未読アイコンは一覧の状態に応じて変化し、クリックで表示中一覧を一括切り替えする', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知 1',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['mention'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'PR 通知 2',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
        {
          id: 'ISSUE_1',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 12,
          title: 'Issue 通知',
          url: 'https://example.com/issues/12',
          detectedAt: '2026-05-06T06:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const bulkToggleButton = () =>
      findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllRead')) ??
      findButtonByAriaLabel(view.container, t('popup.bulkRead.markVisibleRead')) ??
      findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllUnread'));

    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllRead'))).toBeTruthy();

    await act(async () => {
      bulkToggleButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: ['PR_1', 'PR_2'],
      badgeCount: 1,
    });
    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllUnread'))).toBeTruthy();

    await act(async () => {
      bulkToggleButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: [],
      badgeCount: 3,
    });
    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllRead'))).toBeTruthy();

    const prItem = findClickableItem(view.container, 'PR 通知 1');
    const unreadIcon = prItem?.querySelector('button[title="未読"]');
    expect(unreadIcon).toBeTruthy();

    await act(async () => {
      unreadIcon?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markVisibleRead'))).toBeTruthy();

    await act(async () => {
      bulkToggleButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: ['PR_1', 'PR_2'],
      badgeCount: 1,
    });
    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllUnread'))).toBeTruthy();

    const issueTab = findTab(view.container, t('popup.tabs.issue'));
    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllRead'))).toBeTruthy();

    await view.unmount();
  });

  it('タイトルを別タブ用のリンクとして表示し、項目自体のクリックでは遷移しない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const contentLink = findLinkByText(view.container, 'PR 通知');
    expect(contentLink).toBeTruthy();
    expect(contentLink?.getAttribute('href')).toBe('https://example.com/pr/10');
    expect(contentLink?.getAttribute('target')).toBe('_blank');

    await act(async () => {
      findClickableItem(view.container, '新規PR 通知')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.tabs.create).not.toHaveBeenCalled();
    expect(chromeMock.getLocalState()).toMatchObject({
      readNotificationIds: [],
      badgeCount: 1,
    });
    expect(view.container.querySelectorAll('[title="未読"]')).toHaveLength(1);

    await view.unmount();
  });

  it('通知項目の左端に設定済みリポジトリの色で縦ラインを描画する', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'colored',
          number: 10,
          title: '色付き PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'plain',
          number: 11,
          title: 'デフォルト色 PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });
    chromeMock.setSyncState({
      repos: [{ owner: 'octo', name: 'colored', color: '#ff0000' }],
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const coloredItem = findClickableItem(view.container, '色付き PR');
    const plainItem = findClickableItem(view.container, 'デフォルト色 PR');
    expect(coloredItem?.style.borderLeftWidth).toBe('3px');
    expect(coloredItem?.style.borderLeftStyle).toBe('solid');
    expect(coloredItem?.style.borderLeftColor).toBe('rgb(255, 0, 0)');
    expect(coloredItem?.style.borderRadius).toBe('0');
    expect(coloredItem?.getAttribute('aria-label')).toBe('リポジトリ色:#ff0000');
    expect(plainItem?.style.borderLeftWidth).toBe('3px');
    expect(plainItem?.style.borderLeftColor).toBe('rgb(9, 105, 218)');
    expect(plainItem?.getAttribute('aria-label')).toBe('リポジトリ色:#0969da');

    await view.unmount();
  });

  it('承認済み PR には緑ラベルを表示し、未承認では表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          isApproved: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: '承認済み PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['new'],
          isPullRequest: true,
          isApproved: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: '未承認 PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
        {
          id: 'PR_3',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 12,
          title: '未指定 PR',
          url: 'https://example.com/pr/12',
          detectedAt: '2026-05-06T06:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const findApprovedLabel = (title: string) => {
      const item = findClickableItem(view.container, title);

      return Array.from(item?.querySelectorAll('span') ?? []).find(
        (span) => (span as HTMLElement).style.backgroundColor === 'rgb(26, 127, 55)',
      ) as HTMLElement | undefined;
    };

    const approvedLabel = findApprovedLabel('承認済み PR');
    expect(approvedLabel).toBeTruthy();
    expect(approvedLabel?.style.borderRadius).toBe('10px');
    expect(approvedLabel?.style.fontSize).toBe('10px');
    expect(findApprovedLabel('未承認 PR')).toBeUndefined();
    expect(findApprovedLabel('未指定 PR')).toBeUndefined();

    await view.unmount();
  });

  it('変更要求 PR には赤ラベルを表示し、承認済み/未指定では表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          isChangesRequested: true,
          isApproved: false,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: '変更要求 PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['new'],
          isPullRequest: true,
          isChangesRequested: false,
          isApproved: true,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: '承認済み PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
        {
          id: 'PR_3',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 12,
          title: '未指定 PR',
          url: 'https://example.com/pr/12',
          detectedAt: '2026-05-06T06:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const findChangesRequestedLabel = (title: string) => {
      const item = findClickableItem(view.container, title);

      return Array.from(item?.querySelectorAll('span') ?? []).find(
        (span) => (span as HTMLElement).style.backgroundColor === 'rgb(207, 34, 46)',
      ) as HTMLElement | undefined;
    };

    const changesRequestedLabel = findChangesRequestedLabel('変更要求 PR');
    expect(changesRequestedLabel).toBeTruthy();
    expect(changesRequestedLabel?.style.borderRadius).toBe('10px');
    expect(changesRequestedLabel?.style.fontSize).toBe('10px');
    expect(findChangesRequestedLabel('承認済み PR')).toBeUndefined();
    expect(findChangesRequestedLabel('未指定 PR')).toBeUndefined();

    await view.unmount();
  });

  it('ドラフト PR には「ドラフト」ラベルを表示し、非ドラフト PR には表示しない', async () => {
    chromeMock.setSyncState({ notifyDraftPr: true });
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          isDraft: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'ドラフト PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['new'],
          isPullRequest: true,
          isDraft: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: '通常 PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const findDraftLabel = (title: string) => {
      const item = findClickableItem(view.container, title);

      return Array.from(item?.querySelectorAll('span') ?? []).find(
        (span) => (span as HTMLElement).style.backgroundColor === 'rgb(36, 41, 47)',
      ) as HTMLElement | undefined;
    };

    const draftLabel = findDraftLabel('ドラフト PR');
    expect(draftLabel).toBeTruthy();
    expect(draftLabel?.textContent).toBe('ドラフト');
    expect(draftLabel?.style.color).toBe('rgb(255, 255, 255)');
    expect(draftLabel?.style.borderRadius).toBe('10px');
    expect(draftLabel?.style.fontSize).toBe('10px');
    expect(findDraftLabel('通常 PR')).toBeUndefined();

    await view.unmount();
  });

  it('最新の API 結果にない通知は薄いグレー背景で表示する', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          sourceNodeId: 'PR_1',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: '残っている PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
          isPresentInLatestResult: true,
        },
        {
          id: 'PR_2',
          kinds: ['mention'],
          sourceNodeId: 'PR_2',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'close 済み PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
          isPresentInLatestResult: false,
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    expect(findClickableItem(view.container, '残っている PR')?.style.backgroundColor).toBe('transparent');
    expect(findClickableItem(view.container, 'close 済み PR')?.style.backgroundColor).toBe('rgb(246, 248, 250)');

    await view.unmount();
  });

  it('既読にしても閉じるまで通知を残し、閉じたことは background との接続で知らせる', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'ISSUE_1',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'Issue メンション',
          url: 'https://example.com/issues/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const prItem = findClickableItem(view.container, 'PR 通知');
    const unreadIcon = prItem?.querySelector('button[title="未読"]');
    expect(unreadIcon).toBeTruthy();

    await act(async () => {
      unreadIcon?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const { disconnect } = vi.mocked(chromeMock.chrome.runtime.connect).mock.results[0].value;
    const disconnectSpy = vi.fn(disconnect);
    vi.mocked(chromeMock.chrome.runtime.connect).mock.results[0].value.disconnect = disconnectSpy;
    await view.unmount();

    expect(chromeMock.chrome.runtime.connect).toHaveBeenCalledWith({ name: 'popup' });
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    const { notifications, readNotificationIds, badgeCount } = chromeMock.getLocalState();
    expect((notifications as { id: string }[]).map(({ id }) => id)).toEqual(['PR_1', 'ISSUE_1']);
    expect(readNotificationIds).toEqual(['PR_1']);
    expect(badgeCount).toBe(1);
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  it('popup を開いた時点で既読の Issue 通知は一覧から除去して再表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          sourceNodeId: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'ISSUE_1',
          sourceNodeId: 'ISSUE_1',
          kinds: ['mention'],
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 11,
          title: 'Issue メンション',
          url: 'https://example.com/issues/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
      ],
      readNotificationIds: ['ISSUE_1'],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    expect(findClickableItem(view.container, 'PR 通知')).toBeTruthy();
    expect(view.container.textContent).not.toContain('Issue メンション');
    expect(chromeMock.getLocalState()).toMatchObject({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 10,
          title: 'PR 通知',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });
    expect(chromeMock.chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });

    await view.unmount();
  });

  it('読み込み中・空状態・メニュー表示を扱える', async () => {
    let localCallback: ((items: unknown) => void) | null = null;
    chromeMock.chrome.storage.local.get.mockImplementation((query: unknown, callback: (items: unknown) => void) => {
      if (typeof query === 'object' && query !== null && 'notifications' in query) {
        localCallback = callback;
        return;
      }
      callback(query);
    });
    chromeMock.setSyncState({
      repos: [],
    });

    const view = await renderReact(<App />);

    expect(view.container.textContent).toContain(t('popup.loading'));

    await act(async () => {
      localCallback?.({
        notifications: [
          {
            id: 'mention:ISSUE_1',
            isPullRequest: false,
            owner: 'octo',
            repo: 'repo',
            number: 11,
            title: 'Issue メンション',
            url: 'https://example.com/issues/11',
            detectedAt: '2026-05-06T07:00:00.000Z',
          },
        ],
        readNotificationIds: [],
        badgeCount: 1,
      });
    });
    await flushPromises();

    expect(view.container.textContent).toContain(t('popup.empty.tab'));

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    expect(menuButton).toBeTruthy();

    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain(t('popup.version.label', '1.0.0'));
    expect(view.container.textContent).toContain(t('popup.menu.repository'));

    const menuPopover = view.container.querySelector('#menu-popover');
    expect(menuPopover?.getAttribute('data-popover-open')).toBe('true');

    const openOptionsButton = findButton(view.container, t('popup.menu.openSettings'));
    await act(async () => {
      openOptionsButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(chromeMock.chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
    expect(menuPopover?.getAttribute('data-popover-open')).toBeNull();

    await view.unmount();
  });

  it('メニューの外側をクリックすると閉じる', async () => {
    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const menuPopover = view.container.querySelector('#menu-popover');
    expect(menuPopover?.getAttribute('data-popover-open')).toBe('true');

    // jsdom は Popover API の light-dismiss を実装していないため、テスト用モックで再現する。
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(menuPopover?.getAttribute('data-popover-open')).toBeNull();

    await view.unmount();
  });

  it('Help ボタンを押すとヘルプ URL を新規タブで開いてメニューを閉じる', async () => {
    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const menuPopover = view.container.querySelector('#menu-popover');
    expect(menuPopover?.getAttribute('data-popover-open')).toBe('true');

    const helpButton = findButton(view.container, t('popup.menu.help'));
    await act(async () => {
      helpButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(chromeMock.chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chromeMock.chrome.tabs.create).toHaveBeenCalledWith({ url: getHelpUrl() });
    expect(menuPopover?.getAttribute('data-popover-open')).toBeNull();

    await view.unmount();
  });

  it('新しいバージョンがあるときバージョン横に NEW ラベルを表示し、クリックで Chrome ウェブストアを開く', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
      latestReleaseVersion: '9.9.9',
      latestReleaseCheckedAt: '2026-09-10T00:00:00.000Z',
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const menuPopover = view.container.querySelector('#menu-popover');
    expect(menuPopover?.getAttribute('data-popover-open')).toBe('true');

    const newLabel = findButton(view.container, t('popup.update.newLabel'));
    expect(newLabel).toBeTruthy();
    expect(newLabel?.getAttribute('aria-label')).toBe(t('popup.update.newLabelAriaLabel'));
    // 通知種別ラベルと同じアクセント色で描画される
    expect(newLabel?.style.backgroundColor).toBe('rgb(9, 105, 218)');

    await act(async () => {
      newLabel?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(chromeMock.chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chromeMock.chrome.tabs.create).toHaveBeenCalledWith({ url: getWebStoreUrl() });
    expect(menuPopover?.getAttribute('data-popover-open')).toBeNull();

    await view.unmount();
  });

  it('確認済みの最新バージョンが現行以下なら NEW ラベルを表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
      latestReleaseVersion: '0.9.9',
      latestReleaseCheckedAt: '2026-09-10T00:00:00.000Z',
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain(t('popup.version.label', '1.0.0'));
    expect(findButton(view.container, t('popup.update.newLabel'))).toBeUndefined();

    await view.unmount();
  });

  it('最新リリース未確認のとき NEW ラベルを表示しない', async () => {
    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(findButton(view.container, t('popup.update.newLabel'))).toBeUndefined();

    await view.unmount();
  });

  it('新しいバージョンがあるときメニューアイコンに青いドットを表示する', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
      latestReleaseVersion: '9.9.9',
      latestReleaseCheckedAt: '2026-09-10T00:00:00.000Z',
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    const badgeDot = menuButton?.querySelector('.MuiBadge-badge');
    expect(badgeDot).toBeTruthy();
    expect(badgeDot?.classList.contains('MuiBadge-invisible')).toBe(false);
    // NEW ラベルと同じアクセント色で描画される
    expect(getComputedStyle(badgeDot as Element).backgroundColor).toBe('rgb(9, 105, 218)');

    await view.unmount();
  });

  it('確認済みの最新バージョンが現行以下ならメニューアイコンのドットを表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
      latestReleaseVersion: '0.9.9',
      latestReleaseCheckedAt: '2026-09-10T00:00:00.000Z',
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    const badgeDot = menuButton?.querySelector('.MuiBadge-badge');
    expect(badgeDot).toBeTruthy();
    expect(badgeDot?.classList.contains('MuiBadge-invisible')).toBe(true);

    await view.unmount();
  });

  it('最新リリース未確認のときメニューアイコンのドットを表示しない', async () => {
    const view = await renderReact(<App />);
    await flushPromises();

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    const badgeDot = menuButton?.querySelector('.MuiBadge-badge');
    expect(badgeDot).toBeTruthy();
    expect(badgeDot?.classList.contains('MuiBadge-invisible')).toBe(true);

    await view.unmount();
  });

  it('updated 通知も一覧に表示できる', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'updated:ISSUE_20',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo',
          number: 20,
          title: '更新通知',
          url: 'https://example.com/issues/20',
          detectedAt: '2026-05-06T09:10:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });
    chromeMock.setSyncState({
      repos: [],
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const issueTab = findTab(view.container, 'Issue');
    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('更新通知');
    expect(view.container.textContent).toContain('更新');

    await view.unmount();
  });

  it('更新ボタン押下で background に message を送り、最新状態を再読込する', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });
    chromeMock.chrome.runtime.sendMessage.mockImplementationOnce(
      (_message: unknown, callback?: (response: unknown) => void) => {
        chromeMock.setLocalState({
          notifications: [
            {
              id: 'ISSUE_99',
              kinds: ['new'],
              isPullRequest: false,
              owner: 'octo',
              repo: 'repo',
              number: 99,
              title: '更新後の通知',
              url: 'https://example.com/issues/99',
              detectedAt: '2026-05-06T10:00:00.000Z',
            },
          ],
          readNotificationIds: [],
          badgeCount: 1,
        });
        callback?.({ ok: true });
      },
    );

    const view = await renderReact(<App />);
    await flushPromises();

    expect(findButtonByAriaLabel(view.container, t('popup.watch.pause'))).toBeTruthy();
    expect(findButtonByAriaLabel(view.container, t('popup.refresh.idle'))).toBeTruthy();
    expect(findButtonByAriaLabel(view.container, t('popup.bulkRead.markAllRead'))).toBeTruthy();
    expect(findButtonByAriaLabel(view.container, t('popup.menu'))).toBeTruthy();

    const refreshButton = findButtonByAriaLabel(view.container, t('popup.refresh.idle'));
    expect(refreshButton).toBeTruthy();

    await act(async () => {
      refreshButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'refresh-watch-cycle' },
      expect.any(Function),
    );
    expect(view.container.textContent).toContain(t('popup.empty.tab'));

    const issueTab = findTab(view.container, 'Issue');
    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('更新後の通知');

    await view.unmount();
  });

  it('定期監視の一時停止/再開ボタンは保存済み状態に応じて表示を切り替え、押下で永続状態を反転する', async () => {
    chromeMock.setLocalState({
      notifications: [],
      readNotificationIds: [],
      badgeCount: 0,
    });
    chromeMock.setSyncState({
      repos: [],
      isWatchPaused: true,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const resumeButton = findButtonByAriaLabel(view.container, t('popup.watch.resume'));
    expect(resumeButton).toBeTruthy();

    await act(async () => {
      resumeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getSyncState()).toMatchObject({
      isWatchPaused: false,
    });
    expect(findButtonByAriaLabel(view.container, t('popup.watch.pause'))).toBeTruthy();

    const pauseButton = findButtonByAriaLabel(view.container, t('popup.watch.pause'));
    await act(async () => {
      pauseButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.getSyncState()).toMatchObject({
      isWatchPaused: true,
    });
    expect(findButtonByAriaLabel(view.container, t('popup.watch.resume'))).toBeTruthy();

    await view.unmount();
  });

  it('メニュー内の Repository サブメニューで設定済みリポジトリを切り替えて一覧を絞り込む', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo-a',
          number: 10,
          title: 'repo-a の PR',
          url: 'https://example.com/pr/10',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_2',
          kinds: ['new'],
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo-b',
          number: 11,
          title: 'repo-b の PR',
          url: 'https://example.com/pr/11',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
        {
          id: 'mention:ISSUE_1',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo-a',
          number: 12,
          title: 'repo-a の Issue',
          url: 'https://example.com/issues/12',
          detectedAt: '2026-05-06T06:00:00.000Z',
        },
        {
          id: 'mention:ISSUE_2',
          isPullRequest: false,
          owner: 'octo',
          repo: 'repo-b',
          number: 13,
          title: 'repo-b の Issue',
          url: 'https://example.com/issues/13',
          detectedAt: '2026-05-06T05:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 4,
    });
    chromeMock.setSyncState({
      repos: [
        { owner: 'octo', name: 'repo-a' },
        { owner: 'octo', name: 'repo-b' },
        { owner: 'octo', name: 'repo-c' },
      ],
    });

    const view = await renderReact(<App />);
    await flushPromises();

    expect(view.container.textContent).toContain('repo-a の PR');
    expect(view.container.textContent).toContain('repo-b の PR');

    const menuButton = findButtonByAriaLabel(view.container, t('popup.menu'));
    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const repositoryButton = findButtonByAriaLabel(view.container, t('popup.menu.repository'));
    expect(repositoryButton).toBeTruthy();

    await act(async () => {
      repositoryButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('octo/repo-a');
    expect(view.container.textContent).toContain('octo/repo-b');
    expect(view.container.textContent).toContain('octo/repo-c');

    const repoAOption = findButtonByAriaLabel(view.container, t('popup.repository.itemAriaLabel', 'octo/repo-a'));
    expect(repoAOption).toBeTruthy();

    await act(async () => {
      repoAOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(chromeMock.chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain('repo-a の PR');
    expect(view.container.textContent).not.toContain('repo-b の PR');

    const issueTab = findTab(view.container, 'Issue');
    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('repo-a の Issue');
    expect(view.container.textContent).not.toContain('repo-b の Issue');

    await act(async () => {
      menuButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const reopenedRepositoryButton = findButtonByAriaLabel(view.container, t('popup.menu.repository'));
    await act(async () => {
      reopenedRepositoryButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    const repoBOption = findButtonByAriaLabel(view.container, t('popup.repository.itemAriaLabel', 'octo/repo-b'));
    expect(repoBOption).toBeTruthy();

    await act(async () => {
      repoBOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('repo-a の Issue');
    expect(view.container.textContent).toContain('repo-b の Issue');

    const selectedRepoAOption = findButtonByAriaLabel(
      view.container,
      t('popup.repository.itemAriaLabel', 'octo/repo-a'),
    );
    expect(selectedRepoAOption).toBeTruthy();

    await act(async () => {
      selectedRepoAOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).not.toContain('repo-a の Issue');
    expect(view.container.textContent).toContain('repo-b の Issue');

    const selectedRepoBOption = findButtonByAriaLabel(
      view.container,
      t('popup.repository.itemAriaLabel', 'octo/repo-b'),
    );
    expect(selectedRepoBOption).toBeTruthy();

    await act(async () => {
      selectedRepoBOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain('repo-a の Issue');
    expect(view.container.textContent).toContain('repo-b の Issue');

    await view.unmount();
  });

  it('通知をリポジトリごとにまとめ、見出しのクリックで展開と折りたたみを切り替える', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_Z',
          isPullRequest: true,
          owner: 'z-owner',
          repo: 'repo',
          number: 1,
          title: '古い通知',
          url: 'https://example.com/pr/1',
          detectedAt: '2026-05-06T07:00:00.000Z',
        },
        {
          id: 'PR_A',
          isPullRequest: true,
          owner: 'a-owner',
          repo: 'repo',
          number: 2,
          title: '先に表示する通知',
          url: 'https://example.com/pr/2',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
        {
          id: 'PR_A_OLD',
          isPullRequest: true,
          owner: 'a-owner',
          repo: 'repo',
          number: 3,
          title: '後に表示する通知',
          url: 'https://example.com/pr/3',
          detectedAt: '2026-05-06T06:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 3,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const groupButtons = () => Array.from(view.container.querySelectorAll('button[aria-expanded]'));
    expect(groupButtons().map((button) => button.textContent?.replace('▲', '').replace('▼', '').trim())).toEqual([
      'a-owner/repo',
      'z-owner/repo',
    ]);
    expect(groupButtons().every((button) => button.getAttribute('aria-expanded') === 'true')).toBe(true);

    const notificationLinks = () => Array.from(view.container.querySelectorAll('li[aria-label^="リポジトリ色:"] a'));
    expect(notificationLinks().map((link) => link.textContent)).toEqual([
      '先に表示する通知',
      '後に表示する通知',
      '古い通知',
    ]);

    await act(async () => {
      groupButtons()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(groupButtons()[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.textContent).not.toContain('先に表示する通知');
    expect(view.container.textContent).not.toContain('後に表示する通知');
    expect(view.container.textContent).toContain('古い通知');

    await view.unmount();
  });

  it('コメントがある通知はチャットアイコンを最新コメントへのリンクとして表示する', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'コメントあり PR',
          url: 'https://example.com/pr/1',
          detectedAt: '2026-05-06T08:00:00.000Z',
          commentCount: 3,
          latestCommentUrl: 'https://example.com/pr/1#issuecomment-3',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const commentLink = view.container.querySelector<HTMLAnchorElement>('a[aria-label="コメント数:3"]');
    expect(commentLink).toBeTruthy();
    expect(commentLink?.getAttribute('href')).toBe('https://example.com/pr/1#issuecomment-3');
    expect(commentLink?.getAttribute('target')).toBe('_blank');
    expect(commentLink?.style.color).toBe('rgb(36, 41, 47)');
    expect(commentLink?.style.cursor).toBe('pointer');
    expect(commentLink?.title).toBe('最新コメントを開く');

    await view.unmount();
  });

  it('コメント 0 件や最新コメント URL が無い通知はチャットアイコンをリンクにしない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'コメント無し PR',
          url: 'https://example.com/pr/1',
          detectedAt: '2026-05-06T08:00:00.000Z',
          commentCount: 0,
          latestCommentUrl: 'https://example.com/pr/1#issuecomment-1',
        },
        {
          id: 'PR_2',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 2,
          title: 'URL 無し PR',
          url: 'https://example.com/pr/2',
          detectedAt: '2026-05-06T07:00:00.000Z',
          commentCount: 5,
        },
      ],
      readNotificationIds: [],
      badgeCount: 2,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    expect(view.container.querySelector('a[aria-label^="コメント数:"]')).toBeNull();

    const zeroComment = view.container.querySelector<HTMLElement>('span[aria-label="コメント数:0"]');
    const missingUrl = view.container.querySelector<HTMLElement>('span[aria-label="コメント数:5"]');
    expect(zeroComment).toBeTruthy();
    expect(missingUrl).toBeTruthy();
    expect(zeroComment?.style.color).toBe('rgb(110, 119, 129)');
    expect(missingUrl?.style.color).toBe('rgb(110, 119, 129)');

    await view.unmount();
  });

  it('表示対象の通知がないタブではリポジトリ見出しを表示しない', async () => {
    chromeMock.setLocalState({
      notifications: [
        {
          id: 'PR_1',
          isPullRequest: true,
          owner: 'octo',
          repo: 'repo',
          number: 1,
          title: 'PR 通知',
          url: 'https://example.com/pr/1',
          detectedAt: '2026-05-06T08:00:00.000Z',
        },
      ],
      readNotificationIds: [],
      badgeCount: 1,
    });

    const view = await renderReact(<App />);
    await flushPromises();

    const issueTab = findTab(view.container, 'Issue');
    await act(async () => {
      issueTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushPromises();

    expect(view.container.textContent).toContain(t('popup.empty.tab'));
    expect(view.container.querySelectorAll('button[aria-expanded]')).toHaveLength(0);
    expect(view.container.textContent).not.toContain('octo/repo');

    await view.unmount();
  });

  const pullRequest = (id: string) => ({
    id,
    kinds: ['new'],
    sourceNodeId: id,
    isPullRequest: true,
    owner: 'octo',
    repo: 'repo',
    number: 1,
    title: `title of ${id}`,
    url: `https://example.com/pr/${id}`,
    detectedAt: '2026-05-06T08:00:00.000Z',
  });

  it('KG-21 監視で消えた通知を既読にしても、既読 ID を残さない', async () => {
    chromeMock.setLocalState({ notifications: [pullRequest('P1'), pullRequest('P2')], badgeCount: 2 });
    const view = await renderReact(<App />);

    chromeMock.setLocalState({ notifications: [pullRequest('P2'), pullRequest('P3')], badgeCount: 2 });
    for (const title of ['title of P1', 'title of P2']) {
      await act(async () => {
        findClickableItem(view.container, title)?.querySelector<HTMLButtonElement>('button[title="未読"]')?.click();
      });
      await flushPromises();
    }

    // popup の写しにない P3 も、バッジに数える
    expect(chromeMock.getLocalState()).toMatchObject({ readNotificationIds: ['P2'], badgeCount: 1 });
    await view.unmount();
  });

  it('既読を保存できなければ、表示を戻して失敗を知らせる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chromeMock.setLocalState({ notifications: [pullRequest('P1')], badgeCount: 1 });
    const view = await renderReact(<App />);

    chromeMock.failNextSet('local');
    await act(async () => {
      findClickableItem(view.container, 'title of P1')
        ?.querySelector<HTMLButtonElement>('button[title="未読"]')
        ?.click();
    });
    await flushPromises();

    expect(view.container.textContent).toContain(t('popup.refresh.errorFallback'));
    expect(findClickableItem(view.container, 'title of P1')?.querySelector('button[title="未読"]')).toBeTruthy();
    await view.unmount();
  });

  it('既読を保存できなくても、続けて切り替えたほかの通知の表示は残す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chromeMock.setLocalState({ notifications: [pullRequest('P1'), pullRequest('P2')], badgeCount: 2 });
    const view = await renderReact(<App />);
    const unreadButton = (title: string) =>
      findClickableItem(view.container, title)?.querySelector<HTMLButtonElement>('button[title="未読"]');

    chromeMock.failNextSet('local');
    await act(async () => {
      unreadButton('title of P1')?.click();
      unreadButton('title of P2')?.click();
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({ readNotificationIds: ['P2'] });
    expect(unreadButton('title of P1')).toBeTruthy();
    expect(unreadButton('title of P2')).toBeFalsy();
    await view.unmount();
  });

  it('既読を保存できなくても、同じ通知を含む一括操作の結果は表示に残す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chromeMock.setLocalState({
      notifications: [pullRequest('P1'), pullRequest('P2'), pullRequest('P3')],
      badgeCount: 3,
    });
    const view = await renderReact(<App />);
    const unreadButtons = () => view.container.querySelectorAll('button[title="未読"]');

    chromeMock.failNextSet('local');
    act(() => {
      findClickableItem(view.container, 'title of P1')
        ?.querySelector<HTMLButtonElement>('button[title="未読"]')
        ?.click();
    });
    await act(async () => {
      findButtonByAriaLabel(view.container, t('popup.bulkRead.markVisibleRead'))?.click();
    });
    await flushPromises();

    expect(chromeMock.getLocalState()).toMatchObject({ readNotificationIds: ['P1', 'P2', 'P3'] });
    expect(unreadButtons()).toHaveLength(0);
    await view.unmount();
  });

  it('既読の通知を取り除いた結果を保存できなくても、一覧を表示する', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chromeMock.setLocalState({
      notifications: [pullRequest('P1'), pullRequest('P2')],
      readNotificationIds: ['P1'],
      badgeCount: 1,
    });
    chromeMock.failNextSet('local');
    const view = await renderReact(<App />);

    expect(findClickableItem(view.container, 'title of P1')).toBeFalsy();
    expect(findClickableItem(view.container, 'title of P2')).toBeTruthy();
    await view.unmount();
  });

  it.each([
    ['failure', 'workflows.resultFailure'],
    ['timed_out', 'workflows.resultFailure'],
    ['success', 'workflows.resultSuccess'],
    [null, 'workflows.resultInProgress'],
    ['cancelled', 'workflows.resultCancelled'],
    ['skipped', 'workflows.resultSkipped'],
    ['neutral', 'workflows.resultOther'],
    ['stale', 'workflows.resultOther'],
  ])('KG-07 conclusion が %s の実行に対応する結果を表示する', async (conclusion, labelKey) => {
    const htmlUrl = 'https://github.com/octo/repo/actions/runs/1';
    chromeMock.setLocalState({
      workflowRuns: [
        {
          workflowId: 1,
          workflowName: 'CI',
          conclusion,
          status: '',
          htmlUrl,
          workflowHtmlUrl: '',
          owner: 'o',
          repo: 'r',
        },
      ],
    });
    const view = await renderReact(<App />);
    await act(async () => findTab(view.container, 'Workflows')?.click());

    expect(view.container.querySelector(`a[href="${htmlUrl}"]`)?.textContent).toBe(t(labelKey));
    await view.unmount();
  });
});
