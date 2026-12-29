// The language switch, in a real browser with the real language files, then in the real app.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect, test, type BrowserContext } from '@playwright/test';

declare global {
  interface Window {
    I: typeof import('../web/src/i18n.js');
  }
}
const DIR = 'web/public/i18n';
let ENGINE = '';
let HINDI: Record<string, string> = {};
test.beforeAll(async () => {
  ENGINE = await readFile('web/src/i18n.js', 'utf8');
  HINDI = JSON.parse(await readFile(`${DIR}/hi.json`, 'utf8'));
});

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><body>
  <h1 id="h">Payments</h1><button id="b" title="Close"><span>✅</span> Save</button>
  <p id="p">101 pcs</p><p id="name">Payments wala</p><p id="due"></p>
  <input id="i" placeholder="Name"><textarea id="t" placeholder="Note">Cash</textarea>
  <select id="s"><option>Cash</option><option value="upi">Card</option></select>
  <article id="bill" translate="no">Total</article><div id="app"></div>
  <script type="module">import * as I from '/i18n.js'; window.I = I; I.init();</script></body></html>`;

/** A page that has only the language code and the real language files. */
async function open(context: BrowserContext, { offline = false } = {}) {
  await context.route('http://app.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/i18n.js') return route.fulfill({ contentType: 'text/javascript', body: ENGINE });
    if (pathname.startsWith('/i18n/'))
      return offline
        ? route.abort()
        : route.fulfill({ contentType: 'application/json', body: await readFile(`${DIR}/${pathname.slice(6)}`, 'utf8') });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  const page = await context.newPage();
  const faults: string[] = [];
  page.on('pageerror', (e) => faults.push(e.message));
  page.on('console', (m) => m.text().includes('[language]') && faults.push(m.text()));
  await page.goto('http://app.test/');
  await page.waitForFunction(() => window.I);
  return { page, faults };
}
const hi = (en: string) => HINDI[en]!;

test('language: words change, what people type and save does not, and English comes back exactly', async ({ browser }) => {
  const context = await browser.newContext();
  const { page, faults } = await open(context);
  const before = await page.evaluate(() => document.body.innerHTML);
  assert.equal(await page.evaluate(() => window.I.setLanguage('hi')), true);
  assert.equal(await page.textContent('#h'), hi('Payments'));
  assert.equal(await page.textContent('#b'), `✅ ${hi('Save')}`);
  assert.equal(await page.getAttribute('#b', 'title'), hi('Close'));
  assert.equal(await page.textContent('#p'), hi('{0#} pcs').replace('{0}', '101'));
  assert.equal(await page.textContent('#name'), 'Payments wala', 'a name is never half-translated');
  assert.equal(await page.textContent('#bill'), 'Total', 'bills stay in English');
  assert.equal(await page.getAttribute('#i', 'placeholder'), hi('Name'));
  assert.equal(await page.inputValue('#t'), 'Cash', 'typed words stay');
  assert.equal(await page.textContent('#s option'), hi('Cash'));
  assert.equal(await page.inputValue('#s'), 'Cash', 'the saved value stays in English');
  // Straight from one language to another, then home again.
  await page.evaluate(() => window.I.setLanguage('ta'));
  assert.notEqual(await page.textContent('#h'), hi('Payments'));
  await page.evaluate(() => window.I.setLanguage('en'));
  assert.equal((await page.evaluate(() => document.body.innerHTML)).replace('<option value="Cash">', '<option>'), before);
  assert.deepEqual(faults, []);
  await context.close();
});

test('language: new and changed words on the screen are translated, amounts untouched', async ({ browser }) => {
  const context = await browser.newContext();
  const { page, faults } = await open(context);
  await page.evaluate(() => window.I.setLanguage('hi'));
  const show = (html: string) =>
    page.evaluate(async (h) => {
      document.querySelector('#app')!.innerHTML = h;
      await new Promise((r) => setTimeout(r));
      return document.querySelector('#app')!.textContent;
    }, html);
  assert.equal(await show('<b>Cash</b>'), hi('Cash'));
  assert.equal(await show('<b>5 days</b>'), hi('{0#} days').replace('{0}', '5'));
  assert.equal(await show('<b>₹1,23,456.50</b>'), '₹1,23,456.50');
  assert.equal(await show('<b>&lt;img src=x onerror=alert(1)&gt;</b>'), '<img src=x onerror=alert(1)>');
  // A framework that edits one piece of a sentence keeps working.
  const steps = await page.evaluate(async () => {
    const due = document.querySelector('#due')!;
    const n = document.createTextNode('5');
    due.append(n, document.createTextNode(' days'));
    const seen: (string | null)[] = [];
    for (const v of ['6', '17']) {
      n.data = v;
      await new Promise((r) => setTimeout(r));
      seen.push(due.textContent);
    }
    return seen;
  });
  assert.deepEqual(steps, ['6', '17'].map((n) => hi('{0#} days').replace('{0}', n)));
  // A label that is read and written back is still known.
  await page.evaluate(() => {
    const b = document.querySelector('#h')!;
    const old = b.textContent;
    b.textContent = 'Total';
    b.textContent = old;
  });
  await page.evaluate(() => window.I.setLanguage('en'));
  assert.equal(await page.textContent('#h'), 'Payments');
  assert.deepEqual(faults, []);
  await context.close();
});

test('language: remembered after a reload; no internet or a bad choice leaves English', async ({ browser }) => {
  const context = await browser.newContext();
  const { page } = await open(context);
  await page.evaluate(() => window.I.setLanguage('gu'));
  await page.reload();
  await page.waitForFunction(() => document.documentElement.lang === 'gu');
  await page.evaluate(() => localStorage.setItem('app_lang', '../../secret'));
  await page.reload();
  await page.waitForFunction(() => window.I);
  assert.equal(await page.textContent('#h'), 'Payments');
  await context.close();

  const offline = await browser.newContext();
  const { page: p2 } = await open(offline, { offline: true });
  assert.equal(await p2.evaluate(() => window.I.setLanguage('hi')), false);
  assert.equal(await p2.textContent('#h'), 'Payments');
  assert.equal(await p2.evaluate(() => window.I.saved()), 'en');
  await offline.close();
});

for (const width of [390, 1280])
  test(`language in the app at ${width}px: chosen before sign-in, kept inside, changed back in Settings`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/signup');
    await page.getByLabel('Language').selectOption('hi');
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    const fill = (id: string, v: string) => page.getByLabel(HINDI[id] ?? id, { exact: true }).fill(v);
    await fill('Business name', 'Payments'); // a shop whose name is also a menu word
    await fill('Your name', 'Test Owner');
    await fill('Mobile number', `8${String(Date.now()).slice(-9)}`);
    await page.locator('input[type=password]').fill('password123');
    await page.getByLabel(/First store name/).fill('Main Store');
    await page.getByLabel(HINDI['Store code'] ?? 'Store code').fill('E2E');
    await page.locator('form button[type=submit]').click();
    await expect(page.getByRole('heading', { name: HINDI.Dashboard })).toBeVisible();
    await page.goto('/settings');
    // What was typed was saved exactly as typed.
    await expect(page.getByLabel(HINDI['Business name']!).first()).toHaveValue('Payments');
    // The shop's own name is never translated, even when it is also a menu word.
    if (width === 1280) await expect(page.locator('.brand-name')).toHaveText('Payments');
    // No sideways scrolling in any language.
    for (const code of ['mr', 'gu', 'ta', 'te', 'hi']) {
      await page.locator('.lang-pick select').first().selectOption(code);
      await expect(page.locator('html')).toHaveAttribute('lang', code);
      for (const path of ['/', '/billing', '/stock', '/settings']) {
        await page.goto(path);
        await expect(page.locator('html')).toHaveAttribute('lang', code);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${code} ${path}`).toBeLessThanOrEqual(0);
      }
    }
    await page.locator('.lang-pick select').first().selectOption('en');
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });
