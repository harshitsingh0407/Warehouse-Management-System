import { expect, test } from '@playwright/test';
import { password, USERS } from './support';

/**
 * Keyboard only: a person who can't use a mouse must be able to sign in, skip the navigation,
 * move between pages and know where they are. No mouse clicks in this file.
 */
test('sign in, skip link and page changes work with the keyboard alone', async ({ page }) => {
  await page.goto('/login');

  // The email field has focus on arrival; type, Tab, type, Enter.
  await page.keyboard.type(USERS.manager);
  await page.keyboard.press('Tab');
  await page.keyboard.type(password());
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);

  // The first Tab on a freshly loaded page reaches "Skip to main content"; Enter moves focus
  // into <main>. (A reload keeps the session: the refresh cookie signs us back in.)
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skip).toBeFocused();
  await skip.press('Enter');
  await expect(page.locator('main#main')).toBeFocused();

  // Follow a navigation link with the keyboard: focus lands on the new page's heading, so a
  // screen reader announces it, and the tab title follows.
  const stockLink = page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
    name: 'Inventory',
  });
  await stockLink.focus();
  await stockLink.press('Enter');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle(/· WMS$/);

  // Focus is always visible: the focused element draws an outline or ring.
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return 'none';
    const style = getComputedStyle(el);
    return `${style.outlineStyle} ${style.boxShadow}`;
  });
  expect(outline).not.toBe('none none');
});
