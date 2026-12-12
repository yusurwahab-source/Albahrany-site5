// Browser test (Playwright + Chromium) of file preview at phone size: a photo opens in the full-screen
// viewer and closes, a PDF opens in a new tab at the inline address, other files still download, and
// nothing is fetched before the employee asks. Screenshots go to .webdev-studio/preview/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, PDF, PNG, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/preview/';
let w, browser, pid;
const tok = () => token({ email: STAFF, aud: WS_AUD });

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  const H = { 'Cf-Access-Jwt-Assertion': tok(), 'X-AB-WS': '1' };
  const r = await fetch(w.base + '/api/workspace/folders', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'مشروع المعاينة', parent_id: null }) });
  pid = (await r.json()).id;
  for (const [name, body] of [['مخطط.pdf', PDF], ['صورة الموقع.png', PNG], ['جدول الكميات.xlsx', new Uint8Array([80, 75, 3, 4])]]) {
    await fetch(w.base + '/api/workspace/folders/' + pid + '/files?name=' + encodeURIComponent(name), { method: 'PUT', headers: H, body });
  }
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('phone: preview photos in place, PDFs in a new tab, others download', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': tok() } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const views = [];
  page.on('request', (r) => { if (/\?view=1/.test(r.url())) views.push(r.url()); });
  await page.goto(w.base + '/workspace/#/f/' + pid);
  await page.locator('.list .name', { hasText: 'صورة الموقع' }).waitFor();
  assert.deepEqual(views, [], 'no preview is loaded until asked');

  // photo: full-screen viewer with download and close
  await page.locator('.list a.main', { hasText: 'صورة الموقع' }).click();
  const viewer = page.locator('dialog.viewer[open]');
  await viewer.waitFor();
  await page.waitForFunction(() => { const i = document.querySelector('dialog.viewer img'); return i && i.complete && i.naturalWidth > 0; });
  assert.equal(views.length, 1);
  assert.match(await viewer.locator('a[download]').getAttribute('href'), /\/files\/\d+$/);
  const box = await viewer.boundingBox();
  assert.equal(Math.round(box.width), 390);
  await page.screenshot({ path: SHOTS + 'iphone-photo.png' });
  await viewer.locator('button', { hasText: 'إغلاق' }).click();
  assert.equal(await page.locator('dialog.viewer[open]').count(), 0);
  await page.waitForFunction(() => !document.querySelector('dialog.viewer img'), null, { timeout: 2000 }); // closed viewer is emptied

  // PDF: new tab at the inline address (the browser's own viewer)
  const pdfRow = page.locator('.list a.main', { hasText: 'مخطط' });
  assert.equal(await pdfRow.getAttribute('target'), '_blank');
  assert.match(await pdfRow.getAttribute('href'), /\/files\/\d+\?view=1$/);

  // spreadsheet: still a plain download
  const xls = page.locator('.list a.main', { hasText: 'جدول الكميات' });
  assert.equal(await xls.getAttribute('download'), 'جدول الكميات.xlsx');
  assert.doesNotMatch(await xls.getAttribute('href'), /view=1/);

  // the file menu offers "عرض" only for files that can be shown
  await page.locator('.list li', { hasText: 'صورة الموقع' }).locator('.icon-btn').click();
  await page.locator('#dlg[open]').waitFor();
  assert.equal(await page.locator('#dlgActions >> text=عرض').count(), 1);
  await page.locator('#dlgActions button', { hasText: 'عرض' }).click();
  await viewer.waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.list li', { hasText: 'جدول الكميات' }).locator('.icon-btn').click();
  await page.locator('#dlg[open]').waitFor();
  assert.equal(await page.locator('#dlgActions >> text=عرض').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});
