// Browser test (Playwright + Chromium) of a project's transactions («المعاملات») on a phone: a new
// transaction, steps recorded from the page, the follow-up date and closing. Invented data only.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid, sub;

const call = (email, path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  pid = (await call(ADMIN, 'folders', 'POST', { name: 'بناية تجريبية', parent_id: null })).id;
  sub = (await call(ADMIN, 'folders', 'POST', { name: 'المصعد', parent_id: pid })).id;
  await call(ADMIN, 'folders', 'POST', { name: 'التكييف', parent_id: pid });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('a transaction is added, followed step by step and closed from the phone', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(w.base + '/workspace/#/f/' + pid);
  await page.getByRole('link', { name: 'المعاملات' }).click();
  await page.getByText('لا معاملات بعد').waitFor();

  // new transaction, linked to the project's folder
  await page.getByRole('button', { name: 'معاملة جديدة' }).click();
  await page.locator('#dlg input[name=title]').fill('المصعد');
  await page.locator('#dlg input[name=ref]').fill('T-100');
  await page.locator('#dlg select[name=folder]').selectOption(String(sub));
  await page.locator('#dlg').getByRole('button', { name: 'حفظ' }).click();
  const card = page.locator('.deal').filter({ hasText: 'المصعد' }).first();
  await card.waitFor();
  assert.equal((await card.locator('.deal-stage').textContent()).trim(), 'جديدة');
  assert.equal(await card.locator('.deal-steps .done').count(), 0); // nothing is assumed to have happened

  // record two steps; the stage follows the furthest one
  const record = async (label, fill) => {
    await card.getByRole('button', { name: new RegExp('^' + label) }).click();
    await fill();
    await page.locator('#dlg').getByRole('button', { name: /تسجيل الخطوة|حفظ التعديل/ }).click();
    await card.locator('.deal-steps .done').filter({ hasText: label }).waitFor();
  };
  await record('عرض المورد', async () => { await page.locator('#dlg input[name=on_date]').fill('2026-12-02'); });
  await record('عرض البحراني', async () => {
    await page.locator('#dlg input[name=on_date]').fill('2026-12-07');
    await page.locator('#dlg input[name=by_name]').fill('موظف تجريبي');
  });
  assert.equal((await card.locator('.deal-stage').textContent()).trim(), 'عرض');
  assert.equal(await card.locator('.deal-steps .done').count(), 2);
  assert.match(await card.textContent(), /موظف تجريبي/);

  // the steps are this transaction's own: add one with a responsible person and a tag, rename one, remove one
  await card.getByRole('button', { name: 'إضافة مرحلة' }).click();
  await page.locator('#dlg input[name=label]').fill('زيارة الموقع');
  await page.locator('#dlg input[name=owner]').fill('سارة التجريبية');
  await page.locator('#dlg input[name=tags]').fill('عاجل');
  await page.locator('#dlg').getByRole('button', { name: 'حفظ' }).click();
  const added = card.locator('.deal-steps li').filter({ hasText: 'زيارة الموقع' });
  await added.waitFor();
  assert.match(await added.textContent(), /المسؤول: سارة التجريبية/);
  assert.equal((await added.locator('.deal-tag').textContent()).trim(), '#عاجل');
  await card.getByRole('button', { name: 'تعديل المرحلة استلام طلب الزبون' }).click();
  await page.locator('#dlg input[name=label]').fill('اتصال الزبون');
  await page.locator('#dlg').getByRole('button', { name: 'حفظ' }).click();
  await card.locator('.deal-steps li').filter({ hasText: 'اتصال الزبون' }).waitFor();
  await card.getByRole('button', { name: 'تعديل المرحلة تسعير شركة المجموعة' }).click();
  await page.locator('#dlg').getByRole('button', { name: 'حذف المرحلة' }).click();
  await card.locator('.deal-steps li').filter({ hasText: 'تسعير شركة المجموعة' }).waitFor({ state: 'detached' });
  assert.equal(await card.locator('.deal-steps li').count(), 13);

  // follow-up date
  await card.getByRole('button', { name: 'حدّد موعدًا' }).click();
  await page.locator('#dlg input[name=follow_up]').fill('2099-01-15');
  await page.locator('#dlg').getByRole('button', { name: 'حفظ' }).click();
  await card.getByRole('button', { name: 'تغيير' }).waitFor();
  assert.doesNotMatch(await card.locator('.deal-next').textContent(), /غير محددة/);
  await card.getByRole('link', { name: /ملفات المعاملة/ }).waitFor();

  // nothing wider than the phone
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.screenshot({ path: SHOTS + 'deals-phone.png', fullPage: true });

  // close: steps can no longer be changed, and it can be reopened
  await card.getByRole('button', { name: /تعديل المعاملة/ }).click();
  await page.locator('#dlg').getByRole('button', { name: 'إغلاق المعاملة' }).click();
  await page.locator('.deal.closed').waitFor();
  assert.ok(await page.locator('.deal.closed .deal-steps button').first().isDisabled());
  assert.equal(await page.locator('.deal.closed .step-edit, .deal.closed .deal-add').count(), 0);
  const [d] = (await call(STAFF, 'projects/' + pid + '/deals')).deals;
  assert.ok(d.closed_at);
  assert.equal(d.stage, 'عرض');
  assert.deepEqual(errors, []);
  await ctx.close();
});
