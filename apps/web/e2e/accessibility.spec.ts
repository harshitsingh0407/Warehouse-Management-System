import { expect, test } from '@playwright/test';
import { expectAccessible, signIn, watchCsp, type Who } from './support';

/**
 * Every screen, per role: no serious accessibility problems (axe, WCAG 2.1 AA), a real page
 * title from its heading, and nothing blocked by the production Content-Security-Policy.
 */
const PAGES: Record<Who, string[]> = {
  manager: [
    '/',
    '/master-data/warehouses',
    '/master-data/locations',
    '/master-data/items',
    '/master-data/partners',
    '/master-data/labels',
    '/inbound',
    '/outbound',
    '/tasks',
    '/inventory/stock',
    '/inventory/ledger',
    '/counts',
    '/scan',
    '/audit',
    '/members',
    '/account',
    '/status',
  ],
  operator: ['/ops', '/tasks', '/scan', '/inventory/stock'],
  viewer: ['/', '/inventory/stock', '/inventory/ledger', '/inbound'],
  admin: [],
};

test('the sign-in page is accessible', async ({ page }) => {
  const csp = watchCsp(page);
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await expect(page).toHaveTitle('Sign in · WMS');
  await expectAccessible(page, '/login');
  expect(csp).toEqual([]);
});

for (const who of ['manager', 'operator', 'viewer'] as const) {
  test(`every ${who} page is accessible and titled`, async ({ page }) => {
    const csp = watchCsp(page);
    await signIn(page, who);
    for (const path of PAGES[who]) {
      await page.goto(path);
      const h1 = page.getByRole('heading', { level: 1 }).first();
      await expect(h1, `${path} has a heading`).toBeVisible();
      // Wait for data: no "Loading…" left in the main area.
      await expect(page.locator('main').getByText('Loading…')).toHaveCount(0);
      const heading = (await h1.textContent())?.replace(/\s+/g, ' ').trim();
      await expect(page, `${path} title`).toHaveTitle(`${heading} · WMS`);
      await expectAccessible(page, `${path} as ${who}`);
    }
    expect(csp, 'CSP violations').toEqual([]);
  });
}
