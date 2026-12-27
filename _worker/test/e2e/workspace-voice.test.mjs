// End-to-end test of voice messages in a real browser (Playwright, Chromium's fake microphone).
//   node --test _worker/test/e2e/workspace-voice.test.mjs
// Needs Playwright (`npm i --no-save playwright`); PW_CHANNEL=msedge uses the installed Edge instead
// of Playwright's Chromium. VOICE_WAV=<file.wav> feeds that recording to the fake microphone (else a tone).
// Screenshots go to .webdev-studio/voice/. The 60-second test takes about a minute.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/voice/';
let w, browser, pid;

async function phone(email, viewport = { width: 390, height: 844 }, init) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 2, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }) },
  });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.audio = [];
  page.uploads = [];
  page.on('request', (r) => {
    if (/\/chat\/\d+\/audio$/.test(r.url())) page.audio.push(r.url());
    if (/\/chat\/voice\?/.test(r.url())) page.uploads.push(r);
  });
  return page;
}
const api = (path) => fetch(w.base + '/api/workspace/' + path, { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1' } }).then((r) => r.json());
async function record(page, seconds) {
  await page.locator('.composer .mic').click();
  await page.locator('.rec-bar:not([hidden]) .rec-label', { hasText: 'جارٍ التسجيل (' }).waitFor();
  await page.waitForTimeout(seconds * 1000);
}

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  w = await startWorker();
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
  if (process.env.VOICE_WAV) args.push('--use-file-for-fake-audio-capture=' + process.env.VOICE_WAV);
  browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined, args });
  const r = await fetch(w.base + '/api/workspace/folders', {
    method: 'POST', body: JSON.stringify({ name: 'مشروع مستشفى الكرخ', parent_id: null }),
    headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  pid = (await r.json()).id;
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('record, send and play: the other phone plays it, loading it only on play', async () => {
  const iphone = await phone(STAFF);
  await iphone.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await iphone.locator('.msgs .empty').waitFor();
  // the microphone replaces the send button while the box is empty
  assert.ok(await iphone.locator('.composer .mic').isVisible());
  assert.ok(!(await iphone.locator('.composer .send').isVisible()));
  await iphone.locator('.composer textarea').fill('نص');
  assert.ok(await iphone.locator('.composer .send').isVisible());
  assert.ok(!(await iphone.locator('.composer .mic').isVisible()));
  await iphone.locator('.composer textarea').fill('');

  await record(iphone, 3);
  assert.ok(await iphone.locator('.rec-bar').isVisible());
  assert.ok(!(await iphone.locator('.composer textarea').isVisible()), 'the bar replaces the text box');
  assert.match(await iphone.locator('.rec-time').innerText(), /^[٠-٩]:[٠-٩]{2}$/);
  await iphone.screenshot({ path: SHOTS + 'recording-390.png' });
  await iphone.locator('.rec-send').click();
  await iphone.locator('.msg.mine:not(.pending) .voice').waitFor();
  assert.ok(await iphone.locator('.composer textarea').isVisible(), 'the text box is back');
  const up = iphone.uploads[0];
  assert.equal(iphone.uploads.length, 1);
  assert.match(up.headers()['content-type'], /^audio\/(webm|mp4)/);
  const item = (await (await up.response()).json()).item;
  assert.ok(item.audio_ms > 2500 && item.audio_ms < 3800, 'length ' + item.audio_ms);
  console.log('3 s recording:', item.audio_type, item.audio_size, 'bytes');

  const android = await phone(ADMIN, { width: 360, height: 800 });
  await android.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  const box = android.locator('.msg:not(.mine) .voice');
  await box.waitFor();
  assert.match(await box.locator('.vtime').innerText(), /^٠:٠[٣٤]$/);
  assert.equal(android.audio.length, 0, 'nothing downloaded before play');
  await box.locator('.play').click();
  await android.locator('.msg:not(.mine) .voice.on').waitFor({ timeout: 5000 });
  for (let i = 0; i < 30 && !android.audio.length; i++) await android.waitForTimeout(100); // the button shows it at once, the request follows
  assert.equal(android.audio.length >= 1, true);
  assert.equal(await box.locator('.play').getAttribute('aria-label'), 'إيقاف مؤقت');
  await android.waitForTimeout(1200);
  const pct = await box.locator('.vfill').evaluate((el) => parseFloat(el.style.inlineSize));
  assert.ok(pct > 5, 'progress moves (' + pct + '%)');
  await android.screenshot({ path: SHOTS + 'playing-360.png' });
  await box.locator('.play').click(); // pause
  await android.locator('.msg:not(.mine) .voice:not(.on)').waitFor();
  assert.deepEqual([...iphone.errors, ...android.errors], []);
  await iphone.context().close();
  await android.context().close();
});

test('cancel before sending stores nothing', async () => {
  const p = await phone(STAFF);
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg .voice').first().waitFor();
  const before = (await api('projects/' + pid + '/chat')).items.length;
  await record(p, 1);
  await p.locator('.rec-cancel').click();
  assert.ok(await p.locator('.composer .mic').isVisible());
  await p.waitForTimeout(500);
  assert.equal(p.uploads.length, 0);
  assert.equal((await api('projects/' + pid + '/chat')).items.length, before);
  // too short (an accidental tap) is not sent either
  await p.locator('.composer .mic').click();
  await p.locator('.rec-bar:not([hidden]) .rec-label', { hasText: 'جارٍ التسجيل (' }).waitFor();
  await p.locator('.rec-send').click();
  await p.locator('#toast:not([hidden])', { hasText: 'قصير جدًا' }).waitFor();
  assert.equal(p.uploads.length, 0);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('a refused microphone gives a clear message', async () => {
  const p = await phone(STAFF, undefined, () => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg .voice').first().waitFor();
  await p.locator('.composer .mic').click();
  await p.locator('#toast:not([hidden])', { hasText: 'لم يُسمح باستخدام الميكروفون' }).waitFor();
  assert.ok(await p.locator('.composer .mic').isVisible(), 'back to the normal box');
  assert.ok(await p.locator('.rec-bar').isHidden());
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('a lost answer and a lost connection never make a duplicate', async () => {
  const p = await phone(STAFF);
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg .voice').first().waitFor();
  const count = async () => (await api('projects/' + pid + '/chat')).items.filter((m) => m.audio_type).length;
  const n0 = await count();

  // 1) the server stores it, but the answer never reaches the phone: the retry gets the same message
  let first = true;
  await p.route('**/chat/voice?*', async (route) => {
    if (!first) return route.continue();
    first = false;
    await route.fetch(); // reaches the server and is stored
    await route.abort('connectionreset');
  });
  await record(p, 1.5);
  await p.locator('.rec-send').click();
  const failed = p.locator('.msg.pending .bubble.retry');
  await failed.waitFor();
  assert.match(await failed.innerText(), /لم تُرسل/);
  await p.screenshot({ path: SHOTS + 'failed-390.png' });
  await failed.click(); // retry
  await p.locator('.msg.pending').waitFor({ state: 'detached' });
  assert.equal(await count(), n0 + 1, 'stored once');
  assert.equal(new Set(p.uploads.map((r) => new URL(r.url()).searchParams.get('cid'))).size, 1, 'same id on the retry');
  await p.unroute('**/chat/voice?*');

  // 2) offline: it waits, and goes by itself when the connection is back
  await p.context().setOffline(true);
  await record(p, 1.5);
  await p.locator('.rec-send').click();
  await p.locator('.msg.pending .bubble.retry').waitFor();
  await p.context().setOffline(false);
  await p.locator('.msg.pending').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await count(), n0 + 2);
  assert.equal(await p.locator('.msg.mine .voice').count(), n0 + 2 - 0 - (await p.locator('.msg:not(.mine) .voice').count()));
  assert.deepEqual(p.errors.filter((e) => !/Failed to fetch|NetworkError/.test(e)), []);
  await p.context().close();
});

test('recording stops by itself at 60 seconds, then can be sent', { timeout: 120000 }, async () => {
  const p = await phone(STAFF, { width: 360, height: 800 });
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  await p.locator('.msg .voice').first().waitFor();
  await record(p, 0);
  await p.locator('.rec-label', { hasText: 'الحد الأقصى' }).waitFor({ timeout: 65000 });
  assert.equal(await p.locator('.rec-time').innerText(), '١:٠٠');
  await p.screenshot({ path: SHOTS + 'limit-360.png' });
  await p.waitForTimeout(2000);
  assert.equal(await p.locator('.rec-time').innerText(), '١:٠٠', 'the timer has stopped');
  await p.locator('.rec-send').click();
  const res = await (await p.waitForResponse((r) => /\/chat\/voice\?/.test(r.url()))).json();
  assert.equal(res.ok, true);
  assert.ok(res.item.audio_ms >= 59000 && res.item.audio_ms <= 60000, 'length ' + res.item.audio_ms);
  console.log('60 s recording:', res.item.audio_type, res.item.audio_size, 'bytes =', Math.round(res.item.audio_size / 1024), 'KB');
  await p.locator('.msg.mine:not(.pending) .voice .vtime', { hasText: '١:٠٠' }).waitFor();
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test('starred voice messages: kept, and playable from the saved list; desktop layout', async () => {
  const p = await phone(STAFF, { width: 1280, height: 800 });
  await p.goto(w.base + '/workspace/#/f/' + pid + '/chat');
  const msg = p.locator('.msg.mine', { has: p.locator('.voice') }).first();
  await msg.waitFor();
  await msg.locator('.star').click();
  await p.locator('.msg.important .voice').first().waitFor();
  await p.screenshot({ path: SHOTS + 'desktop-1280.png' });
  await p.locator('.saved-btn').click();
  const saved = p.locator('.saved-list .voice').first();
  await saved.waitFor();
  await saved.locator('.play').click();
  await p.locator('.saved-list .voice.on').waitFor({ timeout: 5000 });
  await p.screenshot({ path: SHOTS + 'saved-1280.png' });
  assert.deepEqual(p.errors, []);
  await p.context().close();
});
