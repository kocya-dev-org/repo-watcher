import { defineConfig } from '@playwright/test';

/** ビルド済みの拡張(dist/)を Chromium に読み込んで動かす E2E テストの設定。 */
export default defineConfig({
  testDir: './e2e',
  // Vitest の既定の対象(*.spec.ts、*.test.ts)に入らない名前にする
  testMatch: '**/*.e2e.ts',
  outputDir: './test-results',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : [['list']],
});
