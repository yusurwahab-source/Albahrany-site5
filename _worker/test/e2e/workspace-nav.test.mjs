// Browser test (Playwright + Chromium) of the Workspace V2 shell: the bottom bar on phones, the rail
// on wider screens, links kept from before the assistant left, the drawings on Home, unread badges and read markers, and the
// chat composer, which the bar must never cover. Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, pid;

const call = (email, path, method = 'GET', body) => fetch(w.base + '/api/workspace/' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
}).then((r) => r.json());
const cid = () => 'c' + Math.random().toString(36).slice(2, 14);

async function open(email, viewport) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 1, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ',
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }) },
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
  pid = (await call(ADMIN, 'folders', 'POST', { name: 'مشروع مستشفى الكرخ', parent_id: null })).id;
  await call(STAFF, 'projects/' + pid + '/checklist', 'POST', { text: 'تركيب وحدات التبريد' });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); });

test('phone: bottom bar has five items, no sideways scroll on any section', async () => {
  const page = await open(ADMIN, { width: 390, height: 844 });
  for (const hash of ['/', '/projects', '/files', '/tasks', '/chats', '/contacts']) {
    await go(page, hash);
    const visible = await page.locator('#nav > a:visible, #nav > button:visible').count();
    assert.equal(visible, 5, 'items in the bar on ' + hash);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(wide <= 390, 'no sideways scroll on ' + hash + ' (' + wide + ')');
  }
  await go(page, '/');
  assert.equal(await page.locator('#nav a[aria-current="page"]').getAttribute('data-sec'), 'home');
  // the bar: Home, Projects, Agenda, Conversations, «المزيد» (for people the brain does not know)
  assert.deepEqual(await page.locator('#nav > a:visible').evaluateAll((l) => l.map((a) => a.getAttribute('data-sec'))), ['home', 'projects', 'agenda', 'chats']);
  await page.screenshot({ path: SHOTS + 'home-390.png' });
  // «المزيد» opens Files and Tasks (and, for the administrator, trash and export)
  await page.click('#navMore');
  await page.locator('.more-list a[href="#/tasks"]').click();
  await page.waitForSelector('#navMore[aria-current="page"]');
  assert.match(page.url(), /#\/tasks$/);
  await page.getByText('تركيب وحدات التبريد').waitFor();
  assert.deepEqual(page.errors, []);
});

test('desktop: the rail shows every section with its label', async () => {
  const page = await open(STAFF, { width: 1280, height: 800 });
  await go(page, '/projects');
  for (const sec of ['home', 'projects', 'files', 'tasks', 'chats', 'contacts']) {
    assert.ok(await page.locator('#nav a[data-sec="' + sec + '"] .lbl').isVisible(), sec);
  }
  assert.ok(!(await page.locator('#navMore').isVisible()));
  // the rail is on the inline-start side: the right in Arabic
  const box = await page.locator('#nav').boundingBox();
  assert.ok(box.x > 1000, 'rail on the right (' + box.x + ')');
  await page.screenshot({ path: SHOTS + 'projects-1280.png' });
  assert.deepEqual(page.errors, []);
});

test('the old assistant is nowhere; its old links open Home and the project\'s tasks', async () => {
  const page = await open(STAFF, { width: 390, height: 844 });
  await go(page, '/ai');
  await page.locator('.hero h1').waitFor();
  assert.equal(await page.getByText('ست مها').count(), 0);
  await go(page, '/f/' + pid + '/ai');
  assert.match(await page.locator('.tabs a[aria-current="page"]').textContent(), /المهام/);
  // files, tasks, transactions and chat: no tab for an assistant
  assert.deepEqual((await page.locator('.tabs a').allTextContents()).map((t) => t.replace(/\d+$/, '').trim()), ['الملفات', 'المهام', 'المعاملات', 'المحادثة']);
  assert.equal(await page.locator('#nav a[aria-current="page"]').getAttribute('data-sec'), 'projects');
  assert.deepEqual(page.errors, []);
});

test('Home: every project is a building with its name; what needs a look is listed', async () => {
  const id = (await call(ADMIN, 'folders', 'POST', { name: 'مشروع برج البنايات', parent_id: null })).id;
  for (const text of ['بانتظار رد المورد', 'فحص اللوحات', 'تسليم الموقع']) await call(STAFF, 'projects/' + id + '/checklist', 'POST', { text });
  const items = (await call(STAFF, 'projects/' + id + '/checklist')).items;
  await call(STAFF, 'checklist/' + items.find((i) => i.text === 'فحص اللوحات').id, 'PATCH', { done: true });
  const page = await open(STAFF, { width: 390, height: 844 });
  await go(page, '/');
  const house = page.locator('.street a', { hasText: 'مشروع برج البنايات' });
  assert.match(await house.textContent(), /مفتوحة: ٢ من ٣/);
  assert.equal(await house.locator('.bl-crane').count(), 1, 'a crane while tasks are open');
  const lit = await house.locator('.bl-lit').count(), dark = await house.locator('.bl-win').count();
  assert.ok(lit > 0 && lit < dark, 'a third of the windows are lit: ' + lit + ' of ' + (lit + dark));
  await page.locator('.alerts .alert.waiting', { hasText: 'بانتظار رد المورد' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await house.click();
  await page.locator('.alerts .alert.waiting', { hasText: 'بانتظار رد المورد' }).waitFor();
  assert.match(page.url(), new RegExp('#/f/' + id + '/tasks$'));
  assert.deepEqual(page.errors, []);
});

test('unread badge appears, and clears after the chat is opened', async () => {
  await call(STAFF, 'projects/' + pid + '/chat', 'POST', { text: 'وصلت المضخات إلى الموقع', cid: cid() });
  await call(STAFF, 'projects/' + pid + '/chat', 'POST', { text: 'أرسلت الصور', cid: cid() });
  const page = await open(ADMIN, { width: 390, height: 844 });
  await go(page, '/');
  assert.equal((await page.locator('#chatsBadge').textContent()).trim(), '٢');
  assert.match(await page.locator('#chatsSr').textContent(), /رسالتان غير مقروءتين/);
  // the count shows on Conversations itself, which is in the bar for people the brain does not know
  assert.ok(await page.locator('#chatsBadge').isVisible());
  assert.ok(!(await page.locator('#moreBadge').isVisible()));
  assert.ok(await page.locator('.stat.hot').isVisible());
  await page.locator('a[href="#/f/' + pid + '/chat"]').first().click();
  await page.locator('.composer').waitFor();
  await page.locator('.msgs', { hasText: 'أرسلت الصور' }).waitFor();
  // the chat tab: the bar steps aside, the composer is at the bottom of the screen
  assert.ok(!(await page.locator('#nav').isVisible()));
  const composer = await page.locator('.composer').boundingBox();
  assert.ok(composer.y + composer.height <= 844 + 1, 'composer inside the screen');
  await page.screenshot({ path: SHOTS + 'chat-390.png' });
  await page.waitForTimeout(1500); // the read marker is sent shortly after the messages show
  await go(page, '/chats');
  assert.ok(await page.locator('#chatsBadge').isHidden());
  assert.ok(await page.locator('#moreBadge').isHidden());
  assert.equal(await page.locator('#navChats').getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('.chats .badge').count(), 0);
  // the other person's own messages never count as unread for them
  const staff = await open(STAFF, { width: 390, height: 844 });
  await go(staff, '/chats');
  assert.ok(await staff.locator('#chatsBadge').isHidden());
  assert.deepEqual(page.errors, []);
});

test('tablet: icon rail, no bottom bar, project tabs fit', async () => {
  const page = await open(STAFF, { width: 768, height: 1024 });
  await go(page, '/f/' + pid);
  const box = await page.locator('#nav').boundingBox();
  assert.ok(box.width < 120, 'narrow rail (' + box.width + ')');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 768));
  await page.screenshot({ path: SHOTS + 'project-768.png' });
  assert.deepEqual(page.errors, []);
});

test('tasks: the text opens the project, only the box completes it, and «تراجع» undoes it', async () => {
  const p2 = (await call(ADMIN, 'folders', 'POST', { name: 'مشروع برج المنصور', parent_id: null })).id;
  const id = (await call(STAFF, 'projects/' + p2 + '/checklist', 'POST', { text: 'تقديم عرض السعر' })).id;
  const page = await open(STAFF, { width: 390, height: 844 });
  await go(page, '/tasks');
  const row = page.locator('li', { hasText: 'تقديم عرض السعر' });
  await row.locator('input[type="checkbox"]').check();
  await row.locator('.undo').waitFor();
  assert.ok(await row.evaluate((el) => el.classList.contains('done')));
  await row.locator('.undo').click();
  await page.waitForFunction(() => !document.querySelector('.undo:not([hidden])'));
  const items = (await call(STAFF, 'projects/' + p2 + '/checklist')).items;
  assert.equal(items.find((i) => i.id === id).done, 0);
  // tapping the text does not complete it: it opens the project's list
  await row.locator('a.main').click();
  await page.waitForURL(/#\/f\/\d+\/tasks$/);
  assert.equal((await call(STAFF, 'projects/' + p2 + '/checklist')).items.find((i) => i.id === id).done, 0);
  assert.deepEqual(page.errors, []);
});
