// Browser test (Playwright + Chromium) of Workspace V2 Phase 3 on a phone and a desktop: reminders
// on Home and the once-only reminder bar, adding an event with the form (Baghdad time), the
// upcoming, day and month views, cancelling and restoring, and the phone-notifications sheet.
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

const call = (path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());
const bgd = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);
const today = bgd(Date.now()), tomorrow = bgd(Date.now() + 86400000);

async function open(viewport) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 1, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ', timezoneId: 'Asia/Baghdad',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) },
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  return page;
}
const go = async (page, hash) => { await page.goto(w.base + '/workspace/#' + hash); await page.waitForLoadState('networkidle'); };

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  pid = (await call('folders', 'POST', { name: 'مشروع برج المنصور', parent_id: null })).id;
  // a meeting in 30 minutes with a one-hour reminder: its reminder is open now
  const start = new Date(Math.ceil((Date.now() + 30 * 60000) / 60000) * 60000).toISOString();
  await call('agenda', 'POST', { title: 'اجتماع التنسيق', category: 'meeting', project_id: pid, start_at: start, remind_minutes: 60, location: 'المكتب الرئيسي' });
  await call('agenda', 'POST', { title: 'تسليم عرض سعر المضخات', category: 'quotation', all_day: true, start_date: today });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('phone: Home shows the open reminder once in a bar and today\'s events', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/');
  const bar = page.locator('#remBar');
  await bar.waitFor();
  assert.match(await bar.innerText(), /اجتماع التنسيق/);
  assert.match(await page.locator('main').innerText(), /تذكيرات الآن[\s\S]*اجتماع التنسيق[\s\S]*اليوم في الأجندة[\s\S]*تسليم عرض سعر المضخات/);
  await page.screenshot({ path: SHOTS + 'agenda-home-390.png', fullPage: true });
  await bar.locator('button[aria-label="إغلاق التذكير"]').click();
  assert.equal(await bar.isVisible(), false);
  await page.reload();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#remBar').count(), 0, 'shown once only');
  assert.deepEqual(page.errors, []);
});

test('phone: add an event with the form; it is stored in Baghdad time and shows in upcoming, day and month', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/agenda');
  await page.locator('button', { hasText: 'موعد جديد' }).click();
  const dlg = page.locator('#dlg');
  await dlg.locator('input[name=title]').fill('زيارة موقع البرج');
  await dlg.locator('select[name=category]').selectOption('site_visit');
  await dlg.locator('select[name=project]').selectOption(String(pid));
  await dlg.locator('input[name=date]').fill(tomorrow);
  await dlg.locator('input[name=start]').fill('09:00');
  await dlg.locator('input[name=end]').fill('10:30');
  await dlg.locator('select[name=remind]').selectOption('1440');
  await page.screenshot({ path: SHOTS + 'agenda-form-390.png' });
  await dlg.locator('button', { hasText: 'إضافة إلى الأجندة' }).click();
  await page.locator('.toast', { hasText: 'أُضيف' }).waitFor();
  await page.locator('.ag-list button', { hasText: 'زيارة موقع البرج' }).waitFor();
  assert.match(await page.locator('main').innerText(), /غدًا[\s\S]*زيارة موقع البرج/);
  const ev = (await call('agenda/upcoming')).events.find((e) => e.title === 'زيارة موقع البرج');
  assert.equal(ev.start_at, new Date(Date.parse(tomorrow + 'T06:00:00Z')).toISOString()); // 09:00 Baghdad
  assert.equal(ev.end_at, new Date(Date.parse(tomorrow + 'T07:30:00Z')).toISOString());
  assert.equal(ev.project_id, pid);
  await page.screenshot({ path: SHOTS + 'agenda-upcoming-390.png', fullPage: true });
  // month: tomorrow has an event
  await go(page, '/agenda/month/' + tomorrow);
  await page.locator('.ag-month').waitFor();
  await page.screenshot({ path: SHOTS + 'agenda-month-390.png', fullPage: true });
  assert.equal(await page.locator('.ag-cell.has[href="#/agenda/day/' + tomorrow + '"]').count(), 1, await page.locator('.ag-month').innerHTML());
  await page.screenshot({ path: SHOTS + 'agenda-month-390.png', fullPage: true });
  // the filter by type hides it
  await page.locator('select[aria-label="نوع الموعد"]').selectOption('payment');
  assert.equal(await page.locator('.ag-cell.has[href="#/agenda/day/' + tomorrow + '"]').count(), 0);
  await page.locator('select[aria-label="نوع الموعد"]').selectOption('');
  assert.deepEqual(page.errors, []);
});

test('phone: cancel an event (it stays, struck through) and restore it', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/agenda/day/' + tomorrow);
  await page.locator('.ag-list button', { hasText: 'زيارة موقع البرج' }).click();
  await page.screenshot({ path: SHOTS + 'agenda-event-390.png' });
  await page.locator('#dlg button', { hasText: 'إلغاء الموعد' }).click();
  await page.locator('#dlg button.danger', { hasText: 'إلغاء الموعد' }).click();
  await page.locator('.toast', { hasText: 'أُلغي' }).waitFor();
  await page.waitForLoadState('networkidle');
  const li = page.locator('.ag-list li.cancelled', { hasText: 'زيارة موقع البرج' });
  await li.waitFor();
  assert.match(await li.innerText(), /ملغى/);
  await li.locator('button').click();
  await page.locator('#dlg button', { hasText: 'استعادة الموعد' }).click();
  await page.locator('.toast', { hasText: 'استُعيد' }).waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('.ag-list li.cancelled').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('phone: the notifications sheet says when the workspace has no keys; desktop month shows titles', async () => {
  const page = await open({ width: 390, height: 844 });
  await go(page, '/');
  await page.locator('#navMore').click();
  await page.locator('.more-list button', { hasText: 'تنبيهات الهاتف' }).click();
  await page.locator('.push-state', { hasText: 'غير مفعّلة في مساحة العمل' }).waitFor();
  await page.screenshot({ path: SHOTS + 'agenda-push-390.png' });
  const desk = await open({ width: 1280, height: 860 });
  await go(desk, '/agenda/month/' + tomorrow);
  assert.ok(await desk.locator('.ag-chip', { hasText: 'زيارة موقع البرج' }).isVisible());
  await desk.screenshot({ path: SHOTS + 'agenda-month-1280.png', fullPage: true });
  assert.deepEqual(page.errors.concat(desk.errors), []);
});
