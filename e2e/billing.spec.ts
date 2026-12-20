import { expect, test, type Page } from '@playwright/test';

// Every run signs up a brand-new shop, so tests never depend on old data.
const uniqueMobile = () => `9${String(Date.now()).slice(-9)}`;

/** Opens a section from the sidebar (PC/tablet) or the bottom tabs / "More" sheet (phone). */
async function go(page: Page, name: string) {
  const link = page.getByRole('link', { name, exact: true }).first();
  if (!(await link.isVisible())) await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('link', { name, exact: true }).first().click();
}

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
  // The app opens on the dashboard (spec 6.0), then billing is one tab away.
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await go(page, 'Billing');
  await expect(page.getByPlaceholder(/Scan barcode/)).toBeVisible();
  return mobile;
}

async function addProductWithStock(page: Page, name: string, mrp: string, qty: string) {
  await go(page, 'Items (add / edit)');
  await page.getByRole('link', { name: 'Add product' }).click();
  await page.getByLabel('Product name').fill(name);
  await page.getByLabel('HSN code').fill('6211');
  await page.getByLabel('Sizes (comma separated)').fill('M, L');
  await page.getByLabel('MRP ₹').fill(mrp);
  await page.getByRole('button', { name: 'Make sizes and colours' }).click();
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  // Sell the M size: its barcode is in the row whose first cell is "M".
  const barcode = (await page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'M', exact: true }) }).locator('td.mono').textContent())!.trim();

  await go(page, 'Purchase');
  await page.getByRole('link', { name: 'Quick restock' }).click();
  const finder = page.getByLabel('Find item');
  await finder.fill(barcode);
  await finder.press('Enter');
  await page.getByLabel('Quantity').fill(qty);
  await page.getByLabel('Cost').fill('400');
  await page.getByRole('button', { name: 'Add to stock' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase' })).toBeVisible();
  return barcode;
}

test('owner sets up a shop, sells, takes a return and sees reports', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Cotton Kurta', '999', '5');

  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await scan.fill(barcode);
  await scan.press('Enter'); // second scan of same item bumps qty to 2
  await expect(page.getByLabel('Quantity of Cotton Kurta')).toHaveValue('2');
  await expect(page.locator('.to-pay .grand')).toHaveText('₹1,998.00');

  await page.getByLabel('Mobile', { exact: true }).fill('9123456789');
  await page.getByLabel('Customer name').fill('Priya');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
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

  await go(page, 'Reports & GSTR');
  await expect(page.locator('.stat').filter({ hasText: 'Net sales' })).toContainText('₹999');
  await expect(page.locator('.stat').filter({ hasText: 'Bills' })).toContainText('1');

  await go(page, 'Stock count');
  await expect(page.getByRole('row', { name: /Cotton Kurta M/ })).toContainText('4');
});

test('double-clicking "Complete sale" makes only one bill, and the cart survives a reload', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Linen Shirt', '1499', '3');
  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await expect(page.getByLabel('Quantity of Linen Shirt')).toHaveValue('1');

  await page.reload();
  await expect(page.getByLabel('Quantity of Linen Shirt')).toHaveValue('1');

  await page.getByRole('button', { name: 'UPI', exact: true }).click();
  await page.getByRole('button', { name: /Complete sale/ }).dblclick();
  await expect(page.getByText(/Sale complete/)).toBeVisible();

  await go(page, 'Sales register');
  await expect(page.locator('tbody tr')).toHaveCount(1);
});

test('billing blocks a sale with wrong payment and explains why', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Silk Saree', '5499', '1');
  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByLabel('Cash', { exact: true }).fill('5000');
  await expect(page.getByText('₹499.00 still to collect')).toBeVisible();
  await expect(page.getByRole('button', { name: /Complete sale/ })).toBeDisabled();
  await scan.fill('NOPE-404');
  await scan.press('Enter');
  await expect(page.getByText(/NOPE-404: .*not found/)).toBeVisible();
});

test('billing screen fits the screen on PC and tablet @tablet', async ({ page }) => {
  await signup(page);
  await expect(page.getByRole('button', { name: /Complete sale/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  // The payment panel must sit fully on screen, never cut off at the right edge.
  const box = await page.locator('.billing-side').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('phone: bottom tabs, card cart and pay bar @phone', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Kids T-Shirt', '499', '2');
  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await expect(page.locator('.paybar')).toContainText('₹499.00');
  await page.locator('.paybar').getByRole('button', { name: 'Take payment' }).click();
  await page.getByRole('button', { name: 'UPI', exact: true }).click();
  await page.locator('.paybar').getByRole('button', { name: 'Complete sale' }).click();
  await expect(page.getByText(/Sale complete/)).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Reports & GSTR' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});

test('fabric by the metre, % discount and udhaar on khata, then collect it', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await signup(page);
  await go(page, 'Items (add / edit)');
  await page.getByRole('link', { name: 'Add product' }).click();
  await page.getByLabel('Product name').fill('Cambric cotton');
  await page.getByLabel('HSN code').fill('5208');
  await page.getByLabel("How it's sold").selectOption('m');
  await page.getByLabel('Sizes (comma separated)').fill('');
  await page.getByLabel('MRP ₹ per metre').fill('180');
  await page.getByRole('button', { name: 'Make sizes and colours' }).click();
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('heading', { name: 'Cambric cotton' })).toBeVisible();
  const barcode = (await page.locator('td.mono').first().textContent())!.trim();
  await go(page, 'Purchase');
  await page.getByRole('link', { name: 'Quick restock' }).click();
  await page.getByLabel('Find item').fill(barcode);
  await page.getByLabel('Find item').press('Enter');
  await page.getByLabel('Quantity').fill('60');
  await page.getByLabel('Cost').fill('95');
  await expect(page.getByText('Total cost: ₹5,700.00')).toBeVisible();
  await page.getByRole('button', { name: 'Add to stock' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase' })).toBeVisible();

  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await page.getByLabel('Metres', { exact: true }).fill('2.75');
  await page.getByLabel('Metres', { exact: true }).press('Enter');
  await expect(page.getByLabel('Metres of Cambric cotton')).toHaveValue('2.75');
  await expect(page.locator('.to-pay .grand')).toHaveText('₹495.00');
  await page.getByLabel('Discount % on Cambric cotton').fill('10');
  await page.getByLabel('Mobile', { exact: true }).click(); // blur: above max discount asks first
  // (the confirm dialog is accepted by the handler below)
  await expect(page.locator('.to-pay .grand')).toHaveText('₹446.00');

  await page.getByLabel('Mobile', { exact: true }).fill('9123456700');
  await page.getByLabel('Customer name').fill('Ramesh');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByLabel('Cash', { exact: true }).fill('200');
  await page.getByRole('button', { name: 'Rest on khata' }).click();
  await expect(page.getByText('Payment matches the bill.')).toBeVisible();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  await expect(page.getByText(/Sale complete/)).toBeVisible();
  await expect(page.getByText('Udhaar (on khata) ₹246.00')).toBeVisible();

  await go(page, 'Khata');
  await expect(page.locator('.stat').filter({ hasText: 'Total to collect' })).toContainText('₹246');
  await page.getByRole('button', { name: 'Receive payment' }).click();
  await page.getByLabel('Amount received ₹').fill('246');
  await page.getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText(/Nobody owes you anything/)).toBeVisible();
});

test('hold a bill, serve the next customer, resume it', async ({ page }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Dupatta', '600', '3');
  await go(page, 'Billing');
  const scan = page.getByPlaceholder(/Scan barcode/);
  await scan.fill(barcode);
  await scan.press('Enter');
  await page.getByRole('button', { name: 'Hold bill' }).click();
  await expect(page.getByText('Scan an item to start a bill')).toBeVisible();
  await page.getByRole('button', { name: 'Bills on hold (1)' }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByLabel('Quantity of Dupatta')).toHaveValue('1');
});

test('purchase bill from another-state supplier: IGST, 2% discount, matches ₹39,411, prices and labels', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await signup(page);
  await go(page, 'Purchase');
  await page.getByRole('link', { name: 'New purchase' }).click();

  await page.getByRole('button', { name: '+ New supplier' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Supplier name').fill('Surat Silk Mills');
  await dlg.getByLabel('State').selectOption('24');
  await dlg.getByLabel('GST rate on their goods').selectOption('500');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Other state → IGST')).toBeVisible();
  await page.getByLabel("Their bill no.").fill('SSM/881');

  const row = (n: number) => ({
    name: page.getByLabel('Item name').nth(n - 1),
    variant: page.getByLabel(`Size, colour or design, row ${n}`),
    hsn: page.getByLabel(`HSN, row ${n}`),
    qty: page.getByLabel(`Quantity, row ${n}`),
    rate: page.getByLabel(`Rate before GST, row ${n}`),
  });
  const fill = async (n: number, name: string, variant: string, hsn: string, qty: string, rate: string, metre = false) => {
    const r = row(n);
    await r.name.fill(name);
    await r.variant.fill(variant);
    if (metre) await page.getByRole('group', { name: `Sold by, row ${n}` }).getByRole('button', { name: 'Metre' }).click();
    await r.hsn.fill(hsn);
    await r.qty.fill(qty);
    await r.rate.fill(rate);
  };
  await fill(1, 'Rayon kurti', 'M Blue', '6204', '40', '500');
  await fill(2, 'Rayon kurti', 'L Blue', '6204', '30', '420');
  await fill(3, 'Cotton cambric', 'White', '5208', '60', '95', true);

  await page.getByRole('group', { name: 'Discount on this bill' }).getByRole('button', { name: 'Yes' }).click();
  await page.getByLabel('Discount % as on the bill').fill('2');
  await page.getByLabel('Total printed on their bill ₹').fill('39411');
  await expect(page.getByText("✓ Matches the supplier's bill")).toBeVisible();
  await expect(page.locator('dd.grand')).toHaveText('₹39,411.00');

  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('heading', { name: 'Add these to stock?' })).toBeVisible();
  await page.getByRole('button', { name: 'Yes, add to stock' }).click();

  await expect(page.getByRole('heading', { name: 'Set selling price & discount' })).toBeVisible();
  await page.getByLabel('Same markup on cost for all %').fill('50');
  await page.getByRole('button', { name: 'Apply to all' }).click();
  // Cost 490 (500 less 2%) + 50% = 735 before GST; 5% GST = 771.75 -> rounded up to ₹780.
  await expect(page.getByLabel('Selling price of Rayon kurti M Blue')).toHaveValue('780');
  await page.getByRole('button', { name: 'Save prices & print labels' }).click();

  // 40 + 30 pieces get a label each; the fabric roll gets one.
  await expect(page.getByRole('heading', { name: 'Print labels (barcode / QR)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print 71 labels' })).toBeVisible();

  await go(page, 'Purchase');
  await expect(page.getByRole('link', { name: 'P-1' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '70 pc + 60.00 m' })).toBeVisible();
});

test('no internet: the counter keeps billing, then the bill uploads by itself', async ({ page, context }) => {
  await signup(page);
  const barcode = await addProductWithStock(page, 'Offline Kurta', '850', '2');
  const catalog = page.waitForResponse((r) => r.url().includes('/api/variants/catalog') && r.ok());
  await go(page, 'Billing');
  await catalog;
  await page.evaluate(() => navigator.serviceWorker?.ready);

  await context.setOffline(true);
  // The app itself still opens with no internet.
  await page.reload();
  const scan = page.getByPlaceholder(/Scan barcode/);
  await expect(scan).toBeVisible();
  await expect(page.getByText('Offline: billing still works')).toBeVisible();

  await scan.fill(barcode);
  await scan.press('Enter');
  await expect(page.getByLabel('Quantity of Offline Kurta')).toHaveValue('1');
  await page.getByLabel('Mobile', { exact: true }).fill('9123400011');
  await page.getByLabel('Customer name').fill('Meena');
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  await expect(page.getByText('Sale complete. ₹850.00 collected.')).toBeVisible();
  await expect(page.getByText(/saved on this device/)).toBeVisible();
  await expect(page.getByText(/Provisional bill/)).toBeVisible();
  await expect(page.getByRole('link', { name: '1 bill to upload' })).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByRole('link', { name: '1 bill to upload' })).toBeHidden({ timeout: 15_000 });
  await go(page, 'Sales register');
  const row = page.getByRole('row').filter({ hasText: 'offline' });
  await expect(row).toContainText('₹850.00');
  await row.getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: /Bill E2E\/\d{4}\/1/ })).toBeVisible();
  await expect(page.getByText(/Offline ref: OFF-/)).toBeVisible();
  await expect(page.getByText('Meena')).toBeVisible();
});

test('stock by size and colour on the item page, and the owner downloads a backup', async ({ page }) => {
  await signup(page);
  await addProductWithStock(page, 'Grid Kurta', '700', '4');
  await go(page, 'Items (add / edit)');
  await page.getByRole('link', { name: 'Grid Kurta' }).first().click();
  const grid = page.getByRole('table', { name: 'Stock by size and colour' });
  await expect(grid).toBeVisible();
  await expect(grid.getByRole('row').nth(1)).toContainText('4 pc');
  await expect(grid.getByRole('row').nth(1)).toContainText('0 pc');

  await go(page, 'Settings');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download backup' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^retail-book-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await (await file.createReadStream()).toArray();
  const backup = JSON.parse(Buffer.concat(text as Buffer[]).toString('utf8'));
  expect(backup.products[0].name).toBe('Grid Kurta');
});
