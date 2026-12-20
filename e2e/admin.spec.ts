import { expect, test } from '@playwright/test';
import { E2E_ADMIN_SETUP_KEY } from '../playwright.config';

// Admin console end to end: one-time setup with mobile and password, find a shop,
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
  await page.getByRole('link', { name: 'Create the admin account' }).click();
  await page.getByLabel('Setup key').fill(E2E_ADMIN_SETUP_KEY);
  await page.getByLabel('Your name').fill('Founder');
  await page.getByLabel('Mobile number').fill('9876543210');
  await page.getByLabel('Password', { exact: true }).fill('a-very-long-password');
  await page.getByLabel('Password again').fill('a-very-long-password');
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

  // Log out and back in with mobile + password.
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByLabel('Mobile number').fill('9876543210');
  await page.getByLabel('Password').fill('a-very-long-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  // Back on the page they were on.
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
  await shop.close();
});
