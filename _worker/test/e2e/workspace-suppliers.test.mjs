// Browser test (Playwright + Chromium) of the supplier register on a phone. Invented data only.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid, fans;

const call = (email, path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  pid = (await call(ADMIN, 'folders', 'POST', { name: 'مستشفى تجريبي', parent_id: null })).id;
  fans = (await call(STAFF, 'suppliers', 'POST', { name: 'شركة النسيم التجريبية', supplies: 'مراوح ودكت وملحقات مجاري الهواء', tags: 'تكييف دكت', country: 'العراق', city: 'بغداد', person: 'أحمد التجريبي', phone: '+964 770 000 0000', email: 'sales@example.test', mark: 'good' })).id;
  await call(STAFF, 'suppliers/' + fans + '/log', 'POST', { kind: 'rfq', subject: 'ملحقات مجاري الهواء', on_date: '2026-01-10', project_id: pid, note: 'أُرسل طلب التسعير بالبريد' });
  await call(STAFF, 'suppliers/' + fans + '/log', 'POST', { kind: 'followup', subject: 'ملحقات مجاري الهواء', on_date: '2026-01-13', project_id: pid });
  const b = (await call(STAFF, 'suppliers', 'POST', { name: 'مصنع البوسفور التجريبي', supplies: 'دكت ومخارج هواء', tags: 'دكت تركيا', country: 'تركيا', city: 'إسطنبول', mark: 'new' })).id;
  await call(STAFF, 'suppliers/' + b + '/log', 'POST', { kind: 'rfq', subject: 'ملحقات مجاري الهواء', on_date: '2026-01-10', project_id: pid });
  await call(STAFF, 'suppliers/' + b + '/log', 'POST', { kind: 'offer', subject: 'ملحقات مجاري الهواء', on_date: '2026-01-12', project_id: pid });
  await call(STAFF, 'suppliers', 'POST', { name: 'معرض الرافدين التجريبي', supplies: 'مصاعد', tags: 'مصاعد', country: 'العراق' });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('the register lists suppliers with their state, opens a profile and records a message', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) } });
  const page = await ctx.newPage();
  await page.goto(w.base + '/workspace/#/suppliers');
  await page.locator('.sup-card').first().waitFor();
  assert.equal(await page.locator('.sup-card').count(), 3);
  // the one we wait on comes first, then the one that offered, then the one never contacted
  assert.deepEqual(await page.locator('.sup-card .sup-state').allTextContents(), ['ننتظر رده', 'أرسل عرضاً', 'لم نراسله بعد']);
  await page.screenshot({ path: SHOTS + 'suppliers-list.png' });
  await page.locator('input[type=search]').fill('مصاعد');
  assert.equal(await page.locator('.sup-card').count(), 1);
  await page.locator('input[type=search]').fill('');
  await page.locator('select[aria-label="المشروع"]').selectOption(String(pid));
  assert.equal(await page.locator('.sup-card').count(), 2);

  await page.locator('.sup-card').first().click();
  await page.locator('.sup-log li').first().waitFor();
  assert.equal(await page.locator('.sup-profile h1').textContent(), 'شركة النسيم التجريبية');
  assert.equal(await page.locator('.sup-log li').count(), 2);
  await page.screenshot({ path: SHOTS + 'supplier-profile.png' });

  await page.getByRole('button', { name: 'تسجيل مراسلة' }).click();
  await page.locator('dialog select[name=kind]').selectOption('offer');
  await page.locator('dialog input[name=subject]').fill('ملحقات مجاري الهواء');
  await page.locator('dialog select[name=project]').selectOption(String(pid));
  await page.locator('dialog').getByRole('button', { name: 'حفظ' }).click();
  await page.locator('.sup-log li').nth(2).waitFor();
  assert.equal(await page.locator('.sup-profile .sup-state').textContent(), 'أرسل عرضاً');
  // staff see no delete buttons
  assert.equal(await page.locator('.sup-log button').count(), 0);
  await ctx.close();
});
