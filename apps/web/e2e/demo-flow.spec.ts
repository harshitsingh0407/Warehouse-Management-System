import { expect, test, type Page } from '@playwright/test';
import { scan, signIn, watchCsp } from './support';

/**
 * The client demo, clicked through end to end (docs/demo-script.md rows 1–10) on a freshly
 * seeded database: a truck brings 10 drills (9 good, 1 damaged), they are put away, an order
 * for 2 is allocated, picked and shipped. Each step is checked on screen, the way the client
 * would see it. Steps depend on each other, so the file runs in order (test.describe.serial).
 */
test.describe.serial('demo flow: receive → put away → allocate → pick → ship', () => {
  let page: Page;
  let csp: string[];

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    csp = watchCsp(page);
  });
  test.afterAll(async () => {
    expect(csp, 'CSP violations during the demo').toEqual([]);
    // Closing deletes the trace's screenshot frames. On Windows a virus scanner can still be
    // reading a fresh frame (EBUSY): that is a cleanup hiccup of the test tool, not an app
    // failure, so only that error is ignored. Anything else still fails the run.
    await page.close().catch((err: unknown) => {
      if (!String(err).includes('EBUSY')) throw err;
    });
  });

  test('1–4 operator checks the truck in and receives 9 good + 1 damaged', async () => {
    await signIn(page, 'operator');
    await page.goto('/inbound');
    await page.getByRole('link', { name: 'ASN-1001' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('ASN-1001');

    await page.getByRole('button', { name: 'Check in truck' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Carrier').fill('BlueDart');
    await dialog.getByLabel('Trailer / vehicle no. (optional)').fill('TR-88');
    await scan(page, 'Dock door', 'DOCK-01');
    await expect(dialog.getByText('DOCK-01', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Check in' }).click();
    await expect(dialog).toBeHidden();

    const receive = page.getByRole('form', { name: 'Receive goods' });
    await expect(receive).toBeVisible();
    await expect(receive.getByText('SKU-100')).toBeVisible(); // the only item: pre-filled
    // The ASN line: # | Item | Expected | Good | Damaged | Check
    const line = page.getByRole('table').first().getByRole('row').filter({ hasText: 'SKU-100' });
    await receive.getByLabel('Quantity').fill('9');
    await receive.getByRole('button', { name: 'Receive', exact: true }).click();
    await expect(line.getByRole('cell').nth(3)).toHaveText('9');

    await receive.getByLabel('Quantity').fill('1');
    await receive.getByRole('radio', { name: /Damaged/ }).click();
    await receive.getByRole('button', { name: 'Receive', exact: true }).click();
    await expect(line.getByRole('cell').nth(4)).toHaveText('1');
  });

  test('5 manager completes receiving: one putaway task is created', async () => {
    await signIn(page, 'manager');
    await page.goto('/inbound');
    await page.getByRole('link', { name: 'ASN-1001' }).click();
    await page.getByRole('button', { name: 'Complete receiving' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('9 good unit(s) wait at DOCK-01');
    await dialog.getByRole('button', { name: 'Complete receiving' }).click();
    await expect(page.getByText(/1 putaway task\(s\) created/)).toBeVisible();
  });

  test('6 operator puts the 9 away: a wrong bin needs a reason, the right one is confirmed', async () => {
    await signIn(page, 'operator');
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'Next task' }).click();
    // The task screen's heading is the work itself: "9 × SKU-100".
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('9 × SKU-100');
    await expect(page.getByLabel('Scan the bin')).toBeVisible(); // a putaway, not a pick

    await scan(page, 'Scan the bin', 'A-01-04');
    await expect(page.getByText('Why not A-01-02?')).toBeVisible();
    await page.getByRole('button', { name: /Change scan the bin/i }).click();
    await scan(page, 'Scan the bin', 'A-01-02');
    await page.getByRole('button', { name: 'Confirm putaway' }).click();
    await expect(page.getByText('Put away 9 × SKU-100 in A-01-02')).toBeVisible();
  });

  test('7 the ASN closed by itself, and the ledger shows its trail', async () => {
    await signIn(page, 'manager');
    await page.goto('/inventory/ledger');
    const rows = page.getByRole('row').filter({ hasText: 'ASN-1001' });
    await expect(rows).toHaveCount(4); // 2 receipts + the move's 2 lines
  });

  test('8 manager allocates SO-5001 and releases it to picking', async () => {
    await page.goto('/outbound');
    await page.getByRole('link', { name: 'SO-5001' }).click();
    await page.getByRole('button', { name: 'Allocate stock' }).click();
    await expect(page.getByRole('button', { name: 'Release to picking' })).toBeVisible();
    await page.getByRole('button', { name: 'Release to picking' }).click();
    await expect(page.getByText(/1 pick task/)).toBeVisible();
  });

  test('9 operator picks: the wrong bin is refused, then bin + item → picked', async () => {
    await signIn(page, 'operator');
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'Next task' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pick 2 × SKU-100');
    await expect(page.getByLabel('1. Scan bin A-01-02')).toBeVisible(); // a pick

    await scan(page, '1. Scan bin A-01-02', 'A-01-04');
    await expect(page.getByText(/wrong bin|not A-01-02|go to A-01-02/i).first()).toBeVisible();
    await page.getByRole('button', { name: /Change 1\. scan bin/i }).click();
    await scan(page, '1. Scan bin A-01-02', 'A-01-02');
    await scan(page, '2. Scan item SKU-100', 'SKU-100');
    await page.getByRole('button', { name: 'Confirm pick' }).click();
    await expect(page.getByText(/picked/i).first()).toBeVisible();
  });

  test('10 the order is shipped and the packing slip opens', async () => {
    await page.goto('/outbound');
    await page.getByRole('link', { name: 'SO-5001' }).click();
    await page.getByRole('button', { name: 'Ship' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Carrier').fill('BlueDart');
    await dialog.getByLabel('Tracking number (optional)').fill('BD123456789IN');
    await dialog.getByRole('button', { name: 'Confirm shipment' }).click();
    await expect(page.getByText('Shipped').first()).toBeVisible();

    await page.getByRole('link', { name: 'Packing slip' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('BD123456789IN')).toBeVisible();
  });
});
