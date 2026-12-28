import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    root: import.meta.dirname,
    environment: 'jsdom',
    include: ['replay/*.replay.{ts,tsx}'],
    setupFiles: ['../test/helpers/i18nSetup.ts'],
  },
});
