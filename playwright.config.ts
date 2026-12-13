import { defineConfig } from '@playwright/test'

const config = defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  timeout: 45000,
  use: {
    actionTimeout: 6000,
  },
})

export default config
