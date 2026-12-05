// Browser test (Playwright + Chromium): visitor sends a request from the dialog; the administrator sees it,
// changes its status, then writes and publishes an article in the visual editor.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorker, token, PDF } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let w, browser;
before(async () => { w = await startWorker(); browser = await chromium.launch(); });
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

let ref;
test('visitor: request dialog on a service page, with a file, gets a reference number', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(w.base + '/en/elevators-escalators.html');
  await page.click('main a.btn-primary[href*="contact.html"]');
  const dlg = page.locator('dialog.req-dialog');
  await dlg.waitFor({ state: 'visible' });
  // the page's service is already ticked
  assert.equal(await dlg.locator('input[name="services"][value="elevators"]').isChecked(), true);
  await dlg.locator('#rqType').selectOption('quote');
  await dlg.locator('input[name="services"][value="fire"]').check();
  await dlg.locator('#rqName').fill('E2E Client');
  await dlg.locator('#rqPhone').fill('07700000000');
  await dlg.locator('#rqDetails').fill('Two passenger lifts for a 5-floor office building.');
  const dir = mkdtempSync(join(tmpdir(), 'ab-e2e-'));
  writeFileSync(join(dir, 'plan.pdf'), PDF);
  await dlg.locator('#rqFiles').setInputFiles(join(dir, 'plan.pdf'));
  await dlg.locator('#rqSubmit').click();
  const refEl = dlg.locator('#rqRef');
  await refEl.waitFor({ state: 'visible', timeout: 20000 });
  ref = (await refEl.textContent()).trim();
  assert.match(ref, /^AB-\d{4}-\d{4}$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('administrator: finds the request, opens it, changes status, adds a note', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token() }, viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(w.base + '/admin/#requests');
  await page.locator('table.list').waitFor();
  await page.locator('tr.click', { hasText: ref }).click();
  const detail = page.locator('section.detail');
  await detail.waitFor();
  assert.match(await detail.textContent(), /E2E Client/);
  assert.match(await detail.textContent(), /plan\.pdf/);
  await detail.locator('select').selectOption('progress');
  await detail.getByRole('button', { name: 'حفظ الحالة' }).click();
  await page.locator('#toast', { hasText: 'تم حفظ الحالة' }).waitFor();
  await detail.locator('textarea').fill('<img src=x onerror=alert(1)> called');
  await page.getByRole('button', { name: 'إضافة ملاحظة' }).click();
  await page.locator('.notes li', { hasText: 'called' }).waitFor();
  assert.equal(await page.locator('.notes img').count(), 0, 'notes are shown as text');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('administrator: writes an article with the visual editor, pastes formatted text, publishes it', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token() }, viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(w.base + '/admin/#blog/new');
  const panel = page.locator('.panel:not([hidden])');
  await panel.locator('.ed-content').waitFor();
  await panel.locator('input[type=text]').first().fill('دليل اختيار المصاعد');
  await panel.locator('input[dir=ltr]').first().fill('lift-guide');
  // a paste like ChatGPT's: headings, bold, a list and inline styles
  await panel.locator('.ed-content').click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<h1 style="color:red">عنوان</h1><p>نص <b>عريض</b> <span style="font-size:30px" class="x">ملوّن</span></p><ul><li>أولاً</li><li>ثانياً</li></ul><script>alert(1)</script>');
    dt.setData('text/plain', 'عنوان');
    document.querySelector('.panel:not([hidden]) .ed-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.getByRole('button', { name: 'نشر الآن' }).first().click();
  await page.locator('#toast', { hasText: 'نُشر المقال' }).waitFor({ timeout: 15000 });
  const r = await fetch(w.base + '/blog/lift-guide/');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /<h2>عنوان<\/h2>/);
  assert.match(html, /<strong>عريض<\/strong>/);
  assert.match(html, /<li><p>أولاً<\/p><\/li>|<li>أولاً<\/li>/);
  assert.ok(!html.includes('font-size:30px') && !html.includes('alert(1)'));
  assert.deepEqual(errors, []);

  // the public article page renders without errors
  const pub = await browser.newPage();
  const pubErrors = [];
  pub.on('pageerror', (e) => pubErrors.push(e.message));
  pub.on('console', (m) => { if (m.type() === 'error') pubErrors.push(m.text()); });
  await pub.goto(w.base + '/blog/lift-guide/');
  assert.equal(await pub.locator('h1').textContent(), 'دليل اختيار المصاعد');
  await pub.screenshot({ path: join(w.dir, '..', 'ab-article.png'), fullPage: true });
  assert.deepEqual(pubErrors, []);
  await ctx.close();
});
