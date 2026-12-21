import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:8080',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'go run .',
    cwd: '..',
    url: 'http://127.0.0.1:8080/healthz',
    reuseExistingServer: !!process.env.REUSE_SERVER,
  },
})
