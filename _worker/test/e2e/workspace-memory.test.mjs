// Browser test (Playwright + Chromium) of Workspace V2 Phase 4 on a phone and a desktop: a staff
// member proposes a record with the form, the similar-records choice, the approver's queue and
// approval with the GitHub warning, the record page and its version history, the content scan, and
// saving a starred chat message to memory. No GitHub here: approved records simply wait to be mirrored.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid;

const call = (path, method = 'GET', body, email = ADMIN) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());

async function open(viewport, email = STAFF) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 1, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ', timezoneId: 'Asia/Baghdad',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }) },
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  return page;
}
const go = async (page, hash) => { await page.goto(w.base + '/workspace/#' + hash); await page.waitForLoadState('networkidle'); };
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 860 };

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker({ extraEnv: ['MEMORY_APPROVER_EMAILS=' + ADMIN] });
  browser = await chromium.launch();
  pid = (await call('folders', 'POST', { name: 'مشروع مستشفى الكرخ', parent_id: null })).id;
  await call('memory', 'POST', { scope: 'company', type: 'policy', title: 'سياسة صيانة المبردات', body: 'تُجرى صيانة المبرّدات المركزية كل ثلاثة أشهر، ويُسجَّل كل فحص.', tags: 'صيانة, تبريد', certainty: 'decision', approve: true });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('phone: a staff member proposes a record; it waits for approval', async () => {
  const page = await open(PHONE);
  await go(page, '/memory');
  await page.locator('h1', { hasText: 'ذاكرة الشركة' }).waitFor();
  await page.locator('.list a', { hasText: 'سياسة صيانة المبردات' }).waitFor();
  await page.screenshot({ path: SHOTS + 'memory-list-phone.png', fullPage: true });
  // reachable from «المزيد»
  await go(page, '/');
  await page.locator('#navMore').click();
  await page.getByRole('link', { name: 'ذاكرة الشركة' }).click();
  await page.locator('h1', { hasText: 'ذاكرة الشركة' }).waitFor();

  await page.getByRole('button', { name: 'إضافة معرفة' }).click();
  const dlg = page.locator('#dlg');
  await dlg.locator('select[name=scope]').selectOption('project');
  await dlg.locator('select[name=project]').selectOption(String(pid));
  await dlg.locator('select[name=type]').selectOption('decision');
  await dlg.locator('input[name=title]').fill('اعتماد مبرّد بسعة 300 طن');
  await dlg.locator('textarea[name=body]').fill('وافق المالك على مبرّد بسعة 300 طن للمبنى الرئيسي.');
  await dlg.locator('select[name=certainty]').selectOption('decision');
  assert.ok(await dlg.getByText('يحتفظ GitHub بكل نسخة سابقة').isVisible());
  await page.screenshot({ path: SHOTS + 'memory-form-phone.png' });
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('h1', { hasText: 'اعتماد مبرّد بسعة 300 طن' }).waitFor();
  assert.ok(await page.getByText('لم يُعتمد بعد').isVisible());
  assert.ok(await page.locator('.mem-wait').getByText('بانتظار الاعتماد').isVisible());
  assert.equal(await page.getByRole('button', { name: 'اعتماد' }).count(), 0, 'staff cannot approve');
  await page.screenshot({ path: SHOTS + 'memory-pending-phone.png', fullPage: true });
  assert.deepEqual(page.errors, []);
});

test('phone: a similar record offers «new version» instead of a duplicate', async () => {
  const page = await open(PHONE);
  await go(page, '/memory');
  await page.getByRole('button', { name: 'إضافة معرفة' }).click();
  const dlg = page.locator('#dlg');
  await dlg.locator('select[name=type]').selectOption('policy');
  await dlg.locator('input[name=title]').fill('صيانة المبردات الدورية');
  await dlg.locator('textarea[name=body]').fill('تُجرى صيانة المبرّدات المركزية كل شهرين بدل ثلاثة أشهر.');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await dlg.getByRole('heading', { name: 'سجلات مشابهة' }).waitFor();
  await page.screenshot({ path: SHOTS + 'memory-similar-phone.png' });
  await dlg.getByText('نسخة جديدة من:').click();
  await dlg.getByRole('button', { name: 'متابعة' }).click();
  await page.locator('h1', { hasText: 'سياسة صيانة المبردات' }).waitFor();
  // the approved text keeps answering; the edit waits
  assert.ok(await page.locator('.mem-body').getByText('كل ثلاثة أشهر').isVisible());
  assert.ok(await page.locator('.mem-wait').getByText('كل شهرين').isVisible());
  assert.deepEqual(page.errors, []);
});

test('desktop: the approver sees the queue on Home, approves with the GitHub warning, and the scan stops a phone number', async () => {
  const page = await open(DESK, ADMIN);
  await go(page, '/');
  const home = page.locator('a.mem-home');
  await home.waitFor();
  assert.match(await home.innerText(), /بانتظار اعتمادك/);
  await home.click();
  await page.locator('.list a', { hasText: 'اعتماد مبرّد بسعة 300 طن' }).waitFor();
  assert.ok(await page.getByText('لم يُضبط الربط مع GitHub بعد').isVisible());
  await page.screenshot({ path: SHOTS + 'memory-queue-desktop.png', fullPage: true });
  await page.locator('.list a', { hasText: 'اعتماد مبرّد بسعة 300 طن' }).click();
  await page.getByRole('button', { name: 'اعتماد', exact: true }).click();
  const dlg = page.locator('#dlg');
  await dlg.getByText('يحتفظ GitHub بكل نسخة سابقة').waitFor();
  await dlg.getByRole('button', { name: 'اعتماد ونسخ إلى GitHub' }).click();
  await page.locator('.mem-versions').getByText('معتمد (السارية)').waitFor();
  assert.ok(await page.locator('.mem-facts').getByText('اعتمده').isVisible());
  await page.screenshot({ path: SHOTS + 'memory-record-desktop.png', fullPage: true });

  // a phone number in a direct approval: the scan asks first
  await go(page, '/memory');
  await page.getByRole('button', { name: 'إضافة معرفة' }).click();
  await dlg.locator('select[name=type]').selectOption('supplier');
  await dlg.locator('input[name=title]').fill('مورد صمامات الإطفاء');
  await dlg.locator('textarea[name=body]').fill('شركة النهرين، هاتف المبيعات 0770 123 4567');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await dlg.getByRole('button', { name: 'اعتماد ونسخ إلى GitHub' }).click();
  await dlg.getByRole('heading', { name: 'معلومات قد تكون حساسة' }).waitFor();
  assert.ok(await dlg.getByText('رقم هاتف').isVisible());
  await page.screenshot({ path: SHOTS + 'memory-scan-desktop.png' });
  await dlg.getByRole('button', { name: 'تراجع' }).click();
  // back to the form with the text kept
  assert.equal(await dlg.locator('input[name=title]').inputValue(), 'مورد صمامات الإطفاء');
  await dlg.getByText('في مساحة العمل فقط: لمعلومات').click();
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('h1', { hasText: 'مورد صمامات الإطفاء' }).waitFor();
  assert.ok(await page.getByText('في مساحة العمل فقط (يمكن حذفه نهائيًا)').isVisible());
  assert.deepEqual(page.errors, []);
});

test('phone: a starred chat message becomes a memory proposal with its source', async () => {
  const m = await call('projects/' + pid + '/chat', 'POST', { text: 'اتفقنا مع المورد على التسليم خلال 45 يومًا من الدفعة المقدمة.', cid: 'e2e-mem-1' }, STAFF);
  const id = m.item.id;
  await call('chat/' + id, 'PATCH', { important: true }, STAFF);
  const page = await open(PHONE);
  await go(page, '/f/' + pid + '/chat');
  await page.getByRole('button', { name: /الرسائل المحفوظة/ }).click();
  await page.getByRole('button', { name: 'حفظ في ذاكرة الشركة' }).click();
  const dlg = page.locator('#dlg');
  await dlg.locator('textarea[name=body]').waitFor();
  assert.match(await dlg.locator('textarea[name=body]').inputValue(), /45 يومًا/);
  assert.equal(await dlg.locator('select[name=project]').inputValue(), String(pid));
  await dlg.locator('select[name=type]').selectOption('agreement');
  await dlg.locator('input[name=title]').fill('مدة التسليم 45 يومًا');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('h1', { hasText: 'مدة التسليم 45 يومًا' }).waitFor();
  assert.ok(await page.getByRole('link', { name: 'من رسالة محفوظة في محادثة المشروع' }).isVisible());
  assert.deepEqual(page.errors, []);
});
