import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createApp } from '../server.js';

const chrome = [
  process.env.BROWSER_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(candidate => candidate && existsSync(candidate));
if (!chrome) throw new Error('Set BROWSER_PATH to an installed Chrome or Edge executable.');

const { app, db } = createApp({ filename: ':memory:' });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--disable-gpu'] });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const failures = [];
  const password = randomBytes(24).toString('base64url');
  page.on('pageerror', error => failures.push(error.message));
  const q = selector => page.locator(selector);
  const button = name => page.getByRole('button', { name, exact: true });
  const check = (locator, expected) => locator.getByText(expected, { exact: true }).waitFor();
  const waitForText = (selector, expected) => page.waitForFunction(([selector, expected]) => document.querySelector(selector).textContent === expected, [selector, expected]);

  await page.goto('http://127.0.0.1:' + server.address().port);
  await button('Create an account').click();
  await q('#auth-form [name=name]').fill('Student Demo');
  await q('#auth-form [name=email]').fill('demo@example.test');
  await q('#auth-form [name=password]').fill(password);
  await button('Create account').click();
  await waitForText('#profile-name', 'Student Demo');
  await button('Add transaction').click();
  await q('#transaction-form [name=title]').fill('Campus lunch');
  await q('#transaction-form [name=category]').selectOption('Food & dining');
  await q('#transaction-form [name=amount]').fill('120.50');
  await q('#transaction-form [name=date]').fill('2025-11-15');
  await button('Save transaction').click();
  await check(q('#transaction-rows'), 'Campus lunch');
  await waitForText('#total-expense', '₹120.50');

  await button('Add transaction').click();
  await q('#transaction-form [name=title]').fill('Allowance');
  await q('#transaction-form [name=type]').selectOption('income');
  await q('#transaction-form [name=category]').selectOption('Allowance');
  await q('#transaction-form [name=amount]').fill('2500');
  await button('Save transaction').click();
  await waitForText('#total-balance', '₹2,379.50');

  await button('Set budget').click();
  await q('#budget-form [name=amount]').fill('100');
  await button('Save budget').click();
  await waitForText('#budget-remaining', '₹20.50 over budget');
  await button('Edit budget').click();
  await q('#budget-form [name=amount]').fill('250');
  await button('Save budget').click();
  await waitForText('#budget-remaining', '₹129.50 remaining');
  await page.waitForFunction(() => window.Chart?.getChart('spending-canvas')?.data.datasets[0].data[0] === 12050
    && window.Chart?.getChart('flow-canvas')?.data.datasets[0].data[0] === 250000);

  await q('#filter').selectOption('expense');
  assert.equal(await q('#transaction-rows tr').count(), 1);
  await q('#search').fill('missing');
  await waitForText('#history-empty', 'No transactions match your filters.');
  await q('#search').fill('lunch');
  await button('Edit Campus lunch').click();
  await q('#transaction-form [name=amount]').fill('100.25');
  await button('Save transaction').click();
  await waitForText('#total-expense', '₹100.25');

  if (process.env.LEDGER_SCREENSHOT) await page.screenshot({ path: process.env.LEDGER_SCREENSHOT, fullPage: true });
  await page.reload();
  await page.getByRole('heading', { name: 'Expense overview' }).waitFor();
  await q('#report-month').fill('2025-11');
  await waitForText('#total-expense', '₹100.25');
  await waitForText('#budget-remaining', '₹149.75 remaining');

  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= 360, null, { timeout: 5000 });
  if (process.env.LEDGER_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.LEDGER_MOBILE_SCREENSHOT, fullPage: true });
  await button('Delete Campus lunch').click();
  await button('Cancel').click();
  await check(q('#transaction-rows'), 'Campus lunch');
  await button('Delete Campus lunch').click();
  await q('#delete-form').getByRole('button', { name: 'Delete', exact: true }).click();
  await waitForText('#total-expense', '₹0.00');
  await button('Edit budget').click();
  await button('Remove budget').click();
  await button('Set budget').waitFor();

  await button('Sign out').click();
  await q('#auth-form [name=email]').fill('demo@example.test');
  await q('#auth-form [name=password]').fill(randomBytes(24).toString('base64url'));
  await button('Sign in').click();
  await waitForText('#auth-error', 'Email or password is incorrect.');
  await q('#auth-form [name=password]').fill(password);
  await button('Sign in').click();
  await page.getByRole('heading', { name: 'Expense overview' }).waitFor();
  assert.deepEqual(failures, []);
  console.log('Browser checks passed: registration, login, sign-out, transaction add/edit/delete, categories, totals, budget, search, filters, charts, reload and mobile layout.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  db.close();
}
