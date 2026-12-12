// Browser test (Playwright + Chromium) of Workspace V2 Phase 2 on a phone and a desktop: selecting
// files, the destination picker, name clashes, copying, the file card («متاح لست مها»), the
// classification of a batch being uploaded, and the Files list by category.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid, inbox, approved;

const call = (path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());
const upload = (folder, name) => fetch(w.base + '/api/workspace/folders/' + folder + '/files?name=' + encodeURIComponent(name), {
  method: 'PUT', body: new Uint8Array(32).fill(3), headers: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }), 'X-AB-WS': '1' },
}).then((r) => r.json());

async function open(viewport) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 1, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) },
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('dialog', (d) => d.accept()); // confirm()
  return page;
}
const go = async (page, hash) => { await page.goto(w.base + '/workspace/#' + hash); await page.waitForLoadState('networkidle'); };
const row = (page, name) => page.locator('.list li', { hasText: name });

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  pid = (await call('folders', 'POST', { name: 'مشروع برج المنصور', parent_id: null })).id;
  inbox = (await call('folders', 'POST', { name: 'وارد', parent_id: pid })).id;
  approved = (await call('folders', 'POST', { name: 'معتمد', parent_id: pid })).id;
  for (const n of ['عرض سعر المضخات.pdf', 'جدول الكميات.xlsx', 'IMG_2041.jpg']) await upload(inbox, n);
  await upload(approved, 'عرض سعر المضخات.pdf');
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('phone: long press selects, the bar moves two files, a clash is asked and kept both', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/f/' + inbox);
  // categories suggested from the names show on the rows
  assert.match(await row(page, 'جدول الكميات.xlsx').innerText(), /جداول الكميات/);
  // long press (touch) on the first file
  const box = await row(page, 'عرض سعر المضخات.pdf').boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); // a tap alone does not select
  await page.keyboard.press('Escape').catch(() => {});
  await go(page, '/f/' + inbox);
  await page.locator('.actions button', { hasText: 'تحديد ملفات' }).click();
  await row(page, 'عرض سعر المضخات.pdf').locator('input[type=checkbox]').check();
  await row(page, 'جدول الكميات.xlsx').locator('input[type=checkbox]').check();
  assert.match(await page.locator('#selCount').innerText(), /٢/);
  const bar = await page.locator('.sel-bar').boundingBox();
  assert.ok(bar.y + bar.height <= 844 - 60, 'the bar sits above the bottom navigation');
  await page.screenshot({ path: SHOTS + 'select-390.png' });
  await page.locator('.sel-bar button', { hasText: 'نقل' }).click();
  await page.locator('.pick-row', { hasText: 'معتمد' }).click();
  await page.screenshot({ path: SHOTS + 'picker-390.png' });
  await page.locator('#dlgActions button', { hasText: 'نقل هنا' }).click();
  await page.locator('#dlgTitle', { hasText: 'بالاسم نفسه' }).waitFor();
  await page.screenshot({ path: SHOTS + 'conflict-390.png' });
  await page.locator('#dlgActions button', { hasText: 'الاحتفاظ بالاثنين' }).click();
  await page.locator('.toast', { hasText: 'المنقولة' }).waitFor();
  const dest = (await call('folders/' + approved)).files.map((f) => f.name).sort();
  assert.deepEqual(dest, ['جدول الكميات.xlsx', 'عرض سعر المضخات (2).pdf', 'عرض سعر المضخات.pdf'].sort());
  assert.equal((await call('folders/' + inbox)).files.length, 1);
  assert.deepEqual(page.errors, []);
});

test('the file card: suggested category, description, approval for Maha', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/f/' + inbox);
  await row(page, 'IMG_2041.jpg').locator('button[aria-label^="خيارات الملف"]').click();
  await page.locator('#dlgActions button', { hasText: 'بطاقة الملف' }).click();
  assert.equal(await page.locator('#dlgBody select[name=category]').inputValue(), 'image');
  await page.locator('#dlgBody select[name=category]').selectOption('report');
  await page.locator('#dlgBody textarea[name=description]').fill('صور فحص الطابق الثالث');
  await page.locator('#dlgBody input[name=ai]').check();
  await page.screenshot({ path: SHOTS + 'card-390.png' });
  await page.locator('#dlgActions button', { hasText: 'حفظ' }).click();
  await page.locator('.toast', { hasText: 'بطاقة الملف' }).waitFor();
  const f = (await call('folders/' + inbox)).files.find((x) => x.name === 'IMG_2041.jpg');
  assert.deepEqual([f.category, f.description, f.ai_ok], ['report', 'صور فحص الطابق الثالث', 1]);
  await page.waitForLoadState('networkidle');
  assert.equal(await row(page, 'IMG_2041.jpg').locator('.ai-mark').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('desktop: copy a file to another project; the copy is not for Maha', async () => {
  const other = (await call('folders', 'POST', { name: 'مشروع مستشفى الكرخ', parent_id: null })).id;
  const page = await open({ width: 1280, height: 800 });
  await go(page, '/f/' + inbox);
  await row(page, 'IMG_2041.jpg').locator('button[aria-label^="خيارات الملف"]').click();
  await page.locator('#dlgActions button', { hasText: 'نسخ إلى مجلد' }).click();
  await page.locator('dialog input[type=search]').fill('الكرخ');
  assert.equal(await page.locator('.pick-list li:visible').count(), 1);
  await page.locator('.pick-row', { hasText: 'مشروع مستشفى الكرخ' }).click();
  await page.locator('#dlgActions button', { hasText: 'نسخ هنا' }).click();
  await page.locator('.toast', { hasText: 'نُسخ' }).waitFor();
  const copy = (await call('folders/' + other)).files[0];
  assert.deepEqual([copy.name, copy.category, copy.ai_ok], ['IMG_2041.jpg', 'report', 0]);
  await page.screenshot({ path: SHOTS + 'folder-1280.png' });
  assert.deepEqual(page.errors, []);
});

test('upload: one card for the batch while it uploads', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/f/' + approved);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.actions button', { hasText: 'رفع ملفات' }).click()]);
  await chooser.setFiles([
    { name: 'عقد التوريد.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(40, 1) },
    { name: 'ملحق.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(40, 2) },
  ]);
  await page.locator('.up-card button', { hasText: 'تصنيف هذه الملفات' }).click();
  await page.locator('#dlgBody select[name=category]').selectOption('contract');
  await page.locator('#dlgBody input[name=ai]').check();
  await page.locator('#dlgActions button', { hasText: 'حفظ' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#upList li.ok').length === 2);
  await page.waitForTimeout(800);
  const files = (await call('folders/' + approved)).files.filter((f) => /عقد التوريد|ملحق/.test(f.name));
  assert.equal(files.length, 2);
  for (const f of files) assert.deepEqual([f.category, f.ai_ok], ['contract', 1], f.name);
  assert.deepEqual(page.errors, []);
});

test('Files section lists by category and the files available to Maha', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/files');
  await page.locator('.view-pick').selectOption('approved');
  await page.locator('.by-index .list li', { hasText: 'عقد التوريد.pdf' }).waitFor();
  assert.equal(await page.locator('.by-index .list li', { hasText: 'جدول الكميات.xlsx' }).count(), 0);
  await page.locator('.view-pick').selectOption('boq');
  await page.locator('.by-index .list li', { hasText: 'جدول الكميات.xlsx' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  await page.screenshot({ path: SHOTS + 'files-390.png' });
  assert.deepEqual(page.errors, []);
});
