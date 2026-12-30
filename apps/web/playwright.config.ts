import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (Phase 10, ADR-0030): a real browser clicking through the real app.
 *
 *   browser (Playwright) → vite preview :4174 (the PRODUCTION build, with the production
 *   security headers incl. CSP) → /api proxy → API (E2E_API_URL, default :3001) → wms_test
 *
 * The API and its database are NOT started here: E2E tests change data, so they run only
 * against a disposable database that was just reset and seeded (CI: a fresh Postgres service;
 * locally: the throwaway test stack on wms_test, never wms_dev). See handbook 08.
 *
 * Required environment:
 *   E2E_PASSWORD   the seed users' password of THAT disposable database (never committed)
 * Optional:
 *   E2E_API_URL    where the API listens (default http://localhost:3001)
 *   E2E_BROWSER    'msedge' (default locally: uses the Edge installed on Windows, no download)
 *                  or 'chromium' (CI: `playwright install chromium` downloads it)
 *
 * Run: pnpm --filter @wms/web build && pnpm --filter @wms/web e2e
 */
const PORT = 4174;
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3001';
const BROWSER = process.env.E2E_BROWSER ?? (process.env.CI ? 'chromium' : 'msedge');

export default defineConfig({
  testDir: './e2e',
  // The demo flow is one story in order (receive → put away → ship); the other files are
  // independent but share one database, so files run one at a time.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-GB',
    timezoneId: 'Asia/Kolkata',
  },
  projects: [
    {
      name: BROWSER,
      use:
        BROWSER === 'msedge'
          ? { ...devices['Desktop Edge'], channel: 'msedge' }
          : { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    env: { VITE_API_PROXY_TARGET: API_URL },
    timeout: 60_000,
  },
});
