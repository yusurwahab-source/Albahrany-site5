// Browser test (Playwright + Chromium) of Workspace V2 Phase 5 on a phone and a desktop: Maha's answer
// turns the record and file references into links, and a suggestion from a saved message opens a
// pre-filled agenda form that the person saves. A local server stands in for the Claude API.
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
let w, browser, mock, pid, uid, fileId, msgId;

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
const day = (n) => new Date(Date.now() + 3 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  mock = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const text = /Propose/.test(body.system)
        ? JSON.stringify({ events: [{ message_id: msgId, title: 'اجتماع مع المالك في الموقع', category: 'meeting', date: day(3), time: '10:00' }], memory: [] })
        : `## الإجابة\n- المواصفة الحالية: ثلاث مضخات عاملة وواحدة احتياط [سجل:${uid}].\n- عرض السعر موجود [ملف:${fileId}].`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['MEMORY_APPROVER_EMAILS=' + ADMIN, 'ANTHROPIC_API_KEY=test-key-not-real', 'AI_TEST_BASE_URL=http://127.0.0.1:' + mock.address().port] });
  browser = await chromium.launch();
  pid = (await call('folders', 'POST', { name: 'مشروع مستشفى النور', parent_id: null })).id;
  uid = (await call('memory', 'POST', { scope: 'project', project_id: pid, type: 'specification', title: 'مواصفة مضخات المياه المبردة', body: 'ثلاث مضخات عاملة وواحدة احتياط.', certainty: 'decision', storage: 'github', approve: true, confirm_scan: true })).uid;
  w.sql(`INSERT INTO ws_files (folder_id, name, size, type, r2_key, created_at, created_by, category, ai_ok, ai_ok_by, ai_ok_at)
    VALUES (${pid}, 'عرض سعر المضخات.pdf', 100, 'application/pdf', 'test/e2e-a', '${new Date().toISOString()}', '${STAFF}', 'quotation', 1, '${STAFF}', '${new Date().toISOString()}')`);
  fileId = JSON.parse(w.sql('SELECT id FROM ws_files'))[0].results[0].id;
  msgId = (await call('projects/' + pid + '/chat', 'POST', { text: 'الاجتماع مع المالك في الموقع يوم الخميس الساعة 10' }, STAFF)).item.id;
  await call('chat/' + msgId, 'PATCH', { important: true }, STAFF);
  const run = await call('ai/suggestions/run', 'POST', {});
  assert.equal(run.created, 1, JSON.stringify(run));
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); if (mock) mock.close(); });

test('desktop: Maha\'s answer links to the memory record and the original file', async () => {
  const page = await open(DESK);
  await go(page, '/f/' + pid + '/ai');
  await page.locator('textarea[name=q]').fill('ما مواصفة المضخات وأين عرض السعر؟');
  await page.getByRole('button', { name: 'اسأل ست مها' }).click();
  const rec = page.locator('.ai-answer a.ai-ref', { hasText: 'مواصفة مضخات المياه المبردة' });
  await rec.waitFor();
  assert.equal(await rec.getAttribute('href'), '#/memory/r/' + uid);
  const file = page.locator('.ai-answer a.ai-ref', { hasText: 'عرض سعر المضخات.pdf' });
  assert.match(await file.getAttribute('href'), new RegExp('files/' + fileId + '\\?view=1$'));
  assert.ok(!(await page.locator('.ai-answer').innerText()).includes('[سجل:'), 'no raw reference text left');
  await page.screenshot({ path: SHOTS + 'maha-answer-desktop.png', fullPage: true });
  await rec.click();
  await page.locator('h1', { hasText: 'مواصفة مضخات المياه المبردة' }).waitFor();
  assert.deepEqual(page.errors, []);
});

test('phone: a suggestion opens a pre-filled agenda form; saved, it leaves the list', async () => {
  const page = await open(PHONE);
  await go(page, '/ai');
  const row = page.locator('.suggestions li', { hasText: 'اجتماع مع المالك في الموقع' });
  await row.waitFor();
  await page.screenshot({ path: SHOTS + 'maha-suggestions-phone.png', fullPage: true });
  await row.getByRole('button', { name: 'مراجعة وإضافة' }).click();
  const dlg = page.locator('#dlg');
  assert.equal(await dlg.locator('input[name=title]').inputValue(), 'اجتماع مع المالك في الموقع');
  assert.equal(await dlg.locator('input[name=date]').inputValue(), day(3));
  assert.equal(await dlg.locator('input[name=start]').inputValue(), '10:00');
  assert.equal(await dlg.locator('select[name=project]').inputValue(), String(pid));
  await dlg.getByRole('button', { name: 'إضافة إلى الأجندة' }).click();
  await page.locator('.toast', { hasText: 'أُضيف الموعد' }).waitFor();
  const ev = JSON.parse(w.sql("SELECT source FROM ws_events WHERE title = 'اجتماع مع المالك في الموقع'"))[0].results;
  assert.equal(ev.length, 1);
  assert.match(ev[0].source, /^ai:\d+$/);
  await go(page, '/ai');
  await page.locator('h2', { hasText: 'تقرير اليوم' }).waitFor();
  assert.equal(await page.locator('.suggestions li').count(), 0);
  assert.deepEqual(page.errors, []);
});
