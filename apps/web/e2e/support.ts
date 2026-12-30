import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Shared helpers for the E2E tests. Users are the demo seed users (apps/api/src/db/seed);
 * their password comes from E2E_PASSWORD and is never written in a test file.
 */
export const USERS = {
  admin: 'admin@acme.example.com',
  manager: 'manager@acme.example.com',
  operator: 'operator@acme.example.com',
  viewer: 'viewer@acme.example.com',
} as const;
export type Who = keyof typeof USERS;

export function password(): string {
  const value = process.env.E2E_PASSWORD;
  if (!value) {
    throw new Error(
      'Set E2E_PASSWORD to the seed password of the disposable test database (see handbook 08).',
    );
  }
  return value;
}

/** Sign in through the real login form, like a person would. */
export async function signIn(page: Page, who: Who): Promise<void> {
  // Start signed out: no refresh cookie, and the page load drops the in-memory access token.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who]);
  await page.getByLabel('Password').fill(password());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Type a code into a scan field and press Enter (what a scanner or a person does). */
export async function scan(page: Page, label: string | RegExp, code: string): Promise<void> {
  const field = page.getByLabel(label);
  await field.fill(code);
  await field.press('Enter');
}

/**
 * Accessibility check with axe-core: WCAG 2.1 A + AA rules. Fails on "serious" and "critical"
 * findings and lists them; "moderate" and "minor" ones are reported but don't fail the build.
 */
export async function expectAccessible(page: Page, context: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  const describe = (vs: typeof results.violations) =>
    vs
      .map(
        (v) =>
          `  [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}×: ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(' '))
            .join(' | ')})`,
      )
      .join('\n');
  const minor = results.violations.filter((v) => !blocking.includes(v));
  if (minor.length > 0) {
    test.info().annotations.push({
      type: 'axe (not blocking)',
      description: `${context}:\n${describe(minor)}`,
    });
  }
  // Compare the readable summary (not the raw objects), so a failure says what and where.
  expect(describe(blocking), `axe found serious problems on ${context}`).toBe('');
}

/**
 * Collect Content-Security-Policy violations: if the production CSP blocks something the app
 * needs (a script, a style, an API call), the browser reports it here.
 */
export function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) {
      violations.push(msg.text());
    }
  });
  return violations;
}
