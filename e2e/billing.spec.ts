import { expect, test, type Page } from '@playwright/test';

// Every run signs up a brand-new shop, so tests never depend on old data.
const uniqueMobile = () => `9${String(Date.now()).slice(-9)}`;

async function signup(page: Page) {
  const mobile = uniqueMobile();
  await page.goto('/signup');
  await page.getByLabel('Business name').fill('E2E Fashions');
  await page.getByLabel('Your name').fill('Test Owner');
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('Password').fill('password123');
  await page.getByLabel('First store name').fill('Main Store');
  await page.getByLabel('Store code').fill('E2E');
  await page.getByLabel('GSTIN (optional)').fill('29ABCDE1234F1Z5');
  await page.getByRole('button', { name: 'Create my shop' }).click();
  await expect(page.getByPlaceholder(/Scan barcode/)).toBeVisible();
  return mobile;
}

async function addProductWithStock(page: Page, name: string, mrp: string, qty: string) {
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('link', { name: 'Add product' }).click();
  await page.getByLabel('Product name').fill(name);
  await page.getByLabel('HSN code').fill('6211');
  await page.getByLabel('Sizes (comma separated)').fill('M, L');
  await page.getByLabel('MRP ₹').fill(mrp);
  await page.getByRole('button', { name: 'Make sizes and colours' }).click();
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const barcode = (await page.locator('td.mono').first().textContent())!.trim();

  await page.getByRole('link', { name: 'Purchases' }).click();
  await page.getByRole('link', { name: 'Receive goods' }).click();
  const finder = page.getByLabel('Find item');
  await finder.fill(barcode);
  await finder.press('Enter');
  await page.getByLabel('Quantity').fill(qty);
  await page.getByLabel('Cost').fill('400');
  await page.getByRole('button', { name: 'Add to stock' }).click();
  await expect(page.getByRole('heading', { name: 'Purchases' })).toBeVisible();
  return barcode;
}

test('owner sets up a shop, sells, takes a return and sees reports', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Cotton Kurta', '999', '5');

  await page.getByRole('link', { name: 'Billing' }).click();
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await scan.fill(barcode);
  await scan.press('Enter'); // second scan of same item bumps qty to 2
  await expect(page.getByLabel('Quantity of Cotton Kurta')).toHaveValue('2');
  await expect(page.locator('.totals .grand').last()).toHaveText('₹1,998.00');

  await page.getByLabel('Mobile', { exact: true }).fill('9123456789');
  await page.getByLabel('Name', { exact: true }).fill('Priya');
  await page.getByRole('button', { name: 'All Cash' }).click();
  await expect(page.getByText('Payment matches the bill.')).toBeVisible();
  await page.getByRole('button', { name: /Complete sale/ }).click();

  await expect(page.getByText('Sale complete. ₹1,998.00 collected.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Bill E2E\/\d{4}\/1/ })).toBeVisible();
  await expect(page.getByText('TAX INVOICE')).toBeVisible();

  await page.getByRole('button', { name: 'Return / exchange' }).click();
  await page.getByLabel('Return quantity for Cotton Kurta').selectOption('1');
  await page.getByLabel('Reason').fill('Size did not fit');
  await page.getByRole('button', { name: 'Confirm return' }).click();
  await expect(page.getByText(/E2E\/CN\d{4}\/1/)).toBeVisible();

  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.locator('.stat').filter({ hasText: 'Net sales' })).toContainText('₹999');
  await expect(page.locator('.stat').filter({ hasText: 'Bills' })).toContainText('1');

  await page.getByRole('link', { name: 'Stock' }).click();
  await expect(page.getByRole('row', { name: /Cotton Kurta M/ })).toContainText('4');
});

test('double-clicking "Complete sale" makes only one bill, and the cart survives a reload', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Linen Shirt', '1499', '3');
  await page.getByRole('link', { name: 'Billing' }).click();
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await expect(page.getByLabel('Quantity of Linen Shirt')).toHaveValue('1');

  await page.reload();
  await expect(page.getByLabel('Quantity of Linen Shirt')).toHaveValue('1');

  await page.getByRole('button', { name: 'All UPI' }).click();
  await page.getByRole('button', { name: /Complete sale/ }).dblclick();
  await expect(page.getByText(/Sale complete/)).toBeVisible();

  await page.getByRole('link', { name: 'Bills' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
});

test('billing blocks a sale with wrong payment and explains why', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Silk Saree', '5499', '1');
  await page.getByRole('link', { name: 'Billing' }).click();
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await page.getByLabel('Cash').fill('5000');
  await expect(page.getByText('₹499.00 still to collect')).toBeVisible();
  await expect(page.getByRole('button', { name: /Complete sale/ })).toBeDisabled();
  await scan.fill('NOPE-404');
  await scan.press('Enter');
  await expect(page.getByText(/NOPE-404: .*not found/)).toBeVisible();
});

test('billing screen fits a shop tablet @tablet', async ({ page }) => {
  await signup(page);
  await expect(page.getByRole('button', { name: /Complete sale/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});
