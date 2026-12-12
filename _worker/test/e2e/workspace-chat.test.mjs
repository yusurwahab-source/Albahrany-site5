// Browser test (Playwright + Chromium) of the workspace project chat at phone sizes:
// two employees talk, the other side sees new messages by polling, a message is starred and found
// in the saved list, an unsent draft survives a reload, and polling stops while the page is hidden.
// Screenshots go to .webdev-studio/chat/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/chat/';
let w, browser, pid;

async function phone(email, viewport) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }) },
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.polls = [];
  page.on('request', (r) => { if (/\/chat\?after=/.test(r.url())) page.polls.push(Date.now()); });
  return page;
}

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  browser = await chromium.launch();
  const r = await fetch(w.base + '/api/workspace/folders', {
    method: 'POST', body: JSON.stringify({ name: 'مشروع مستشفى الكرخ', parent_id: null }),
    headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  pid = (await r.json()).id;
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('two phones chat; the other side sees the message without reloading', async () => {
  const iphone = await phone(STAFF, { width: 390, height: 844 });
  const android = await phone(ADMIN, { width: 360, height: 800 });
  await iphone.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await android.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await iphone.locator('.msgs .empty').waitFor();
  assert.equal(await iphone.locator('.tabs a').count(), 4); // files, tasks, chat, assistant
  assert.match(await iphone.locator('.chat-note').innerText(), /7 أيام/);

  await iphone.locator('.composer textarea').fill('صباح الخير، وصلت المخططات المعدلة؟');
  await iphone.locator('.composer .send').click();
  await iphone.locator('.msg.mine:not(.pending)').waitFor();
  assert.equal(await iphone.locator('.composer textarea').inputValue(), '', 'box is cleared after sending');

  const t0 = Date.now();
  await android.locator('.msg:not(.mine) .text', { hasText: 'وصلت المخططات' }).waitFor({ timeout: 10000 });
  const seenAfter = Date.now() - t0;
  assert.ok(seenAfter < 6000, 'arrives within a poll or two (' + seenAfter + ' ms)');
  assert.equal(await android.locator('.msg:not(.mine) .from').innerText(), 'staff');

  await android.locator('.composer textarea').fill('نعم، رفعتها في مجلد المخططات.\nيرجى المراجعة قبل الخميس.');
  await android.locator('.composer .send').click();
  await iphone.locator('.msg:not(.mine) .text', { hasText: 'يرجى المراجعة' }).waitFor({ timeout: 10000 });

  // star on the iPhone; the Android sees the mark on its next poll
  await iphone.locator('.msg:not(.mine) .star').click();
  await iphone.locator('.msg.important').waitFor();
  await android.locator('.msg.important').waitFor({ timeout: 10000 });
  await iphone.screenshot({ path: SHOTS + 'iphone-390.png' });
  await android.screenshot({ path: SHOTS + 'android-360.png' });

  // saved list
  await iphone.locator('.saved-btn').click();
  await iphone.locator('dialog .saved-list li').waitFor();
  assert.equal(await iphone.locator('dialog .saved-list li').count(), 1);
  await iphone.screenshot({ path: SHOTS + 'iphone-saved.png' });
  await iphone.keyboard.press('Escape');

  // no horizontal scroll, the star is a real touch target, the composer sits at the bottom
  for (const p of [iphone, android]) {
    const m = await p.evaluate(() => {
      const s = document.querySelector('.msg .star').getBoundingClientRect();
      const c = document.querySelector('.composer').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, w: innerWidth, star: [s.width, s.height], composerBottom: c.bottom, h: innerHeight };
    });
    assert.equal(m.sw, m.w, 'no sideways scrolling');
    assert.ok(m.star[0] >= 44 && m.star[1] >= 44, 'star is at least 44px');
    assert.ok(Math.abs(m.composerBottom - m.h) < 2, 'composer is pinned to the bottom');
    assert.deepEqual(p.errors, []);
  }
  await iphone.context().close();
  await android.context().close();
});

test('an unsent draft survives a reload; a hidden page stops polling', async () => {
  const p = await phone(STAFF, { width: 390, height: 844 });
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg').first().waitFor();
  await p.locator('.composer textarea').fill('مسودة لم تُرسل بعد');
  await p.reload();
  await p.locator('.msg').first().waitFor();
  assert.equal(await p.locator('.composer textarea').inputValue(), 'مسودة لم تُرسل بعد');

  await p.waitForTimeout(7000);
  const visible = p.polls.length;
  assert.ok(visible >= 1 && visible <= 3, 'about one poll every 3 s while open (' + visible + ')');
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const n = p.polls.length;
  await p.waitForTimeout(8000);
  assert.equal(p.polls.length, n, 'no polls while hidden');
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await p.waitForTimeout(500);
  assert.equal(p.polls.length, n + 1, 'polls at once when visible again');

  // leaving the chat tab stops polling too
  await p.locator('.tabs a').first().click();
  const m = p.polls.length;
  await p.waitForTimeout(7000);
  assert.equal(p.polls.length, m, 'no polls on the files tab');
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('a send that fails offline stays on screen and goes out when back online', async () => {
  const p = await phone(STAFF, { width: 390, height: 844 });
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg').first().waitFor();
  await p.context().setOffline(true);
  await p.locator('.composer textarea').fill('رسالة أثناء انقطاع الشبكة');
  await p.locator('.composer .send').click();
  await p.locator('.msg.pending .when.err').waitFor();
  await p.screenshot({ path: SHOTS + 'iphone-offline.png' });
  await p.context().setOffline(false);
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await p.locator('.msg.mine:not(.pending) .text', { hasText: 'أثناء انقطاع' }).waitFor({ timeout: 10000 });
  const r = await fetch(w.base + '/api/workspace/projects/' + pid + '/chat', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: WS_AUD }) } });
  const all = (await r.json()).items.filter((m) => m.text === 'رسالة أثناء انقطاع الشبكة');
  assert.equal(all.length, 1, 'stored once');
  await p.context().close();
});
