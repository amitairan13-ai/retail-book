import { expect, test } from '@playwright/test';
import { currentStep, totpCode } from '../server/src/admin/totp';
import { E2E_ADMIN_SETUP_KEY } from '../playwright.config';

// Admin console end to end: one-time setup with an authenticator code, find a shop,
// suspend it (its owner is locked out), reactivate it.
test('admin sets up the console, finds a shop and suspends it', async ({ page, browser }) => {
  const setup = await page.request.get('/api/admin/setup');
  test.skip(!(await setup.json()).setupOpen, 'Admin already set up in this database (run against a fresh database).');

  // A shop to manage.
  const mobile = `8${String(Date.now()).slice(-9)}`;
  const shopName = `Admin E2E Shop ${Date.now()}`;
  const shop = await browser.newContext();
  const shopPage = await shop.newPage();
  const signup = await shopPage.request.post('/api/auth/signup', {
    data: { businessName: shopName, ownerName: 'Shop Owner', mobile, password: 'password123', storeName: 'Main', storeCode: 'AE' },
  });
  expect(signup.status()).toBe(201);

  await page.goto('/admin');
  await page.getByRole('link', { name: 'Set up the admin account' }).click();
  await page.getByLabel('Setup key').fill(E2E_ADMIN_SETUP_KEY);
  await page.getByLabel('Your email').fill('founder@example.com');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();
  const secret = (await page.locator('.mono.break').textContent())!.trim();
  await page.getByLabel('Your name').fill('Founder');
  await page.getByLabel('Password', { exact: true }).fill('a-very-long-password');
  await page.getByLabel('Password again').fill('a-very-long-password');
  await page.getByLabel('6-digit code from the app').fill(totpCode(secret, currentStep()));
  await page.getByRole('button', { name: 'Create admin account' }).click();

  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.getByRole('link', { name: 'Shops', exact: true }).click();
  await page.getByLabel('Search shops').fill(shopName);
  await page.getByRole('link', { name: shopName }).click();
  await expect(page.getByRole('heading', { name: shopName })).toBeVisible();

  await page.getByRole('button', { name: 'Suspend shop' }).click();
  await page.getByLabel('Reason (kept in the audit log)').fill('E2E test');
  await page.getByRole('dialog').getByRole('button', { name: 'Suspend shop' }).click();
  await expect(page.getByText(/Nobody in this shop can log in/)).toBeVisible();

  const login = await shopPage.request.post('/api/auth/login', { data: { mobile, password: 'password123' } });
  expect(login.status()).toBe(403);

  await page.getByRole('button', { name: 'Reactivate shop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
  await expect(page.getByText(/Nobody in this shop can log in/)).toHaveCount(0);
  expect((await shopPage.request.post('/api/auth/login', { data: { mobile, password: 'password123' } })).status()).toBe(200);

  await page.getByRole('link', { name: 'System health' }).click();
  await expect(page.getByText('Database response')).toBeVisible();
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('cell', { name: 'Shop suspended' })).toBeVisible();
  await shop.close();
});
