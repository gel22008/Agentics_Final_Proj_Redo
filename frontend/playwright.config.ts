import { defineConfig } from '@playwright/test';
import path from 'node:path';

const python = process.env.CODEMAFIA_PYTHON ?? 'python3';
const pythonCommand = process.platform === 'win32'
  ? `"${python}"`
  : `'${python.replace(/'/g, "'\\''")}'`;

/*
 * Cross-browser QA (CM-14-GA-2): CI runs Chromium. Locally, pick another engine or an
 * installed browser, and optionally phone width, without editing this file:
 *   PW_BROWSER=firefox | webkit    (after `npx playwright install firefox webkit`)
 *   PW_CHANNEL=msedge | chrome     (uses the Edge/Chrome already installed)
 *   PW_VIEWPORT=360x740            (phone-width layout)
 */
const browserName = (process.env.PW_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit';
const channel = process.env.PW_CHANNEL || undefined;
const [viewportWidth, viewportHeight] = (process.env.PW_VIEWPORT ?? '').split('x').map(Number);
const viewport = viewportWidth && viewportHeight ? { width: viewportWidth, height: viewportHeight } : undefined;

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://127.0.0.1:15173',
    browserName,
    channel,
    ...(viewport ? { viewport } : {}),
    // Player credentials are sensitive even in test runs; don't record traces/video.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: [
    {
      command: `${pythonCommand} -m uvicorn backend.app.main:create_app --factory --host 127.0.0.1 --port 18000`,
      cwd: path.resolve(process.cwd(), '..'),
      url: 'http://127.0.0.1:18000/health',
      // Short phase windows (sabotage, challenge, discussion, voting, results) so a full round fits in a test.
      // CHALLENGE is 45 s so the challenge QA spec can absorb a 15 s wrong-answer penalty and a reload.
      env: { CODEMAFIA_CORS_ORIGINS: 'http://127.0.0.1:15173', CODEMAFIA_PHASE_SECONDS: '4,45,3,20,3' },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 15173 --strictPort',
      url: 'http://127.0.0.1:15173',
      env: {
        VITE_USE_MOCK_API: 'false',
        VITE_MOCK_BOTS: 'false',
        VITE_API_URL: 'http://127.0.0.1:18000',
      },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
  ],
});
