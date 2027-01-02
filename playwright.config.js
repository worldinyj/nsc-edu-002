// 실제 브라우저 E2E(Playwright). 브라우저 다운로드가 되는 환경(GitHub Actions 등)에서 실행한다.
// 로컬: npx playwright install chromium && npm run test:e2e
import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.E2E_PORT || 3107);
process.env.E2E_TEACHER_KEY ||= randomBytes(24).toString('base64url');

export default defineConfig({
  testDir: 'e2e',
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'e2e-report' }]],
  outputDir: 'e2e-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // iOS Safari와 같은 엔진(WebKit), Firefox 엔진에서도 같은 수업을 돌린다(실기기 대체는 아님)
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command: 'node server/index.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      TEACHER_KEY: process.env.E2E_TEACHER_KEY,
      STORAGE_MODE: 'memory',
      RELEASE_PROFILE: 'preview',
      CONTENT_DIR: 'content/synthetic',
    },
  },
});
