import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { Extension } from './extension';
import { FakeGithub } from './fakeGithub';

/** テストごとに、空のプロファイルと拡張、模擬の GitHub を用意する。 */
export const test = base.extend<{ github: FakeGithub; extension: Extension }>({
  // 第 1 引数を分割代入で書くのは Playwright の決まり
  github: async ({}, use) => {
    await use(new FakeGithub());
  },
  extension: async ({ github }, use, testInfo) => {
    // testInfo.outputPath() はテスト名を含む長いパスになり、そこに置くと拡張の初期化が終わらなかった
    const userDataDir = await mkdtemp(join(tmpdir(), 'repo-watcher-e2e-'));
    const extension = new Extension(userDataDir, github);
    try {
      await extension.launch();
      await use(extension);
    } finally {
      await extension.close();
      await rm(userDataDir, { recursive: true, force: true });
    }
    if (github.unexpected.length > 0) {
      // knownGap() の後でも、模擬の不備は想定した失敗に含めない
      testInfo.expectedStatus = 'passed';
    }
    expect(github.unexpected, '模擬の GitHub が知らない要求').toEqual([]);
  },
});

/**
 * ここから後の検証が、既知の問題のために失敗することを宣言する。
 *
 * 準備が終わり、破れる性質を確かめる直前に呼ぶ。準備の失敗は、ふつうの失敗として報告される。
 * 問題が直ると「Expected to fail, but passed」で失敗するので、この呼び出しを消してふつうのテストにする。
 * @param id `spec/90-known-gaps.md` の番号
 */
export function knownGap(id: `KG-${string}`) {
  test.info().annotations.push({ type: 'known-gap', description: `spec/90-known-gaps.md#${id.toLowerCase()}` });
  test.fail(true, `${id} が直るまでは失敗する`);
}

/** popup に表示中の通知 1 件。 */
export function notificationRow(popup: Page, title: string): Locator {
  return popup.getByRole('listitem', { name: /^Repository color:/ }).filter({ hasText: title });
}

/** popup に表示中の通知のタイトルを、上から順に返す。 */
export function notificationTitles(popup: Page): Locator {
  return popup.getByRole('listitem', { name: /^Repository color:/ }).locator('a[href]:not([aria-label])');
}

export { expect };
