import { expect, test } from '@playwright/test';
import { signIn } from './support';

/**
 * What a person sees when things go wrong (Phase 10). Playwright intercepts the browser's API
 * calls to simulate failures that are hard to cause on purpose: the server is busy, or gone.
 */
test.beforeEach(async ({ page }) => {
  await signIn(page, 'manager');
});

test('a busy server: plain words, the reference to quote, and a working "Try again"', async ({
  page,
}) => {
  let fail = true;
  await page.route('**/api/v1/inventory/balances**', async (route) => {
    if (!fail) return route.continue();
    await route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      headers: { 'Retry-After': '1', 'X-Request-Id': 'e2e-req-503' },
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Service unavailable',
        status: 503,
        code: 'DATABASE_TIMEOUT',
        detail: 'The database took too long to answer. Nothing was saved; try again.',
        requestId: 'e2e-req-503',
      }),
    });
  });
  // No automatic retries for this check: we want to see the panel.
  await page.goto('/inventory/stock');
  const panel = page.getByRole('alert').filter({ hasText: 'The server is busy' });
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText('Nothing was saved');
  await expect(panel).toContainText('e2e-req-503');

  fail = false;
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('table')).toBeVisible();
});

test('the API is unreachable: a banner, and it clears itself when the API is back', async ({
  page,
}) => {
  await page.goto('/inventory/stock');
  await expect(page.getByRole('table')).toBeVisible();

  // Every API call now fails at the network level (as when the server is down).
  await page.route('**/api/v1/**', (route) => route.abort('connectionrefused'));
  await page.getByRole('link', { name: 'Ledger' }).click();
  const banner = page.getByRole('status').filter({ hasText: "Can't reach the WMS server" });
  await expect(banner).toBeVisible({ timeout: 30_000 });

  // The server is back: the banner's health check notices within a few seconds.
  await page.unroute('**/api/v1/**');
  await expect(banner).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole('table')).toBeVisible();
});

test('a page that does not exist shows the not-found page, titled', async ({ page }) => {
  await page.goto('/no-such-page');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page).not.toHaveTitle('WMS');
});
