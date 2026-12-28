// Browser test (Playwright + Chromium) of the project summary button on a phone. Invented data only.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid, bare;

const call = (email, path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  pid = (await call(ADMIN, 'folders', 'POST', { name: 'بناية تجريبية', parent_id: null })).id;
  bare = (await call(ADMIN, 'folders', 'POST', { name: 'مشروع بلا ملخص', parent_id: null })).id;
  await call(ADMIN, 'projects/' + pid + '/brief', 'PUT', { stage: 'offer', body: 'مشروع تجريبي من ثلاثة أعمال.\n\n## الموجود\n- عرض تجريبي للمصعد\n- مخطط واحد\n\n## الناقص\n- لا عقد موقّع\n\n## الخطوة القادمة\n- متابعة الزبون' });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('the summary button shows the stage and opens the text; a project without one shows no button', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) } });
  const page = await ctx.newPage();
  await page.goto(w.base + '/workspace/#/f/' + pid);
  const btn = page.locator('.brief-btn');
  await btn.waitFor();
  assert.match(await btn.textContent(), /ملخص المشروع/);
  assert.match(await btn.textContent(), /عرض مُعدّ للزبون/);
  await page.screenshot({ path: SHOTS + 'brief-button.png' });
  await btn.click();
  await page.locator('.brief-body h3').first().waitFor();
  assert.deepEqual(await page.locator('.brief-body h3').allTextContents(), ['الموجود', 'الناقص', 'الخطوة القادمة']);
  assert.equal(await page.locator('.brief-body li').count(), 4);
  await page.screenshot({ path: SHOTS + 'brief-sheet.png' });
  await page.goto(w.base + '/workspace/#/f/' + bare);
  await page.locator('nav.tabs').waitFor();
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.brief-btn').count(), 0);
  await ctx.close();
});
