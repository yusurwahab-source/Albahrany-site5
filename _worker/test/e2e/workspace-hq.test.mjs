// Browser test (Playwright + Chromium) of the company brain inside the workspace, on a phone and a
// desktop: conversation, attachments, dictation, a lost answer, approvals, the team, settings, and people without
// access. The brain's own code stands behind it with a scripted conversation (hq-stand-in.mjs).
// Screenshots go to .webdev-studio/v2/e2e/ (git-ignored).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';
import { startHq } from '../hq-stand-in.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = '.webdev-studio/v2/e2e/';
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 860 };
let w, hq, stt, browser;

async function open(viewport, email = ADMIN) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: 2, isMobile: viewport.width < 768, hasTouch: viewport.width < 768, locale: 'ar-IQ', timezoneId: 'Asia/Baghdad', permissions: ['microphone'],
    extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }) },
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  return page;
}
const go = async (page, hash) => { await page.goto(w.base + '/workspace/#' + hash); await page.waitForLoadState('networkidle'); };
const shot = (page, name) => page.screenshot({ path: SHOTS + 'hq-' + name + '.png' });
const say = async (page, text) => { await page.getByLabel('رسالتك').fill(text); await page.getByRole('button', { name: 'إرسال', exact: true }).click(); };
const noOverflow = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  hq = await startHq({ owner: ADMIN, staff: STAFF });
  stt = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ text: 'شنو المهام المفتوحة', transcription_info: { language: 'ar', language_probability: 0.95 } })); }); });
  await new Promise((r) => stt.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['HQ_TEST_URL=' + hq.url, 'STT_TEST_URL=http://127.0.0.1:' + stt.address().port, 'HQ_DICTATION=1'] });
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
});
after(async () => { if (browser) await browser.close(); if (w) w.stop(); if (hq) hq.close(); if (stt) stt.close(); });

test('phone: from Home to a conversation, answered by a tap; it is still there after a reload', async () => {
  const page = await open(PHONE);
  await go(page, '/');
  assert.ok(await page.locator('#navBrain').isVisible());
  assert.ok(!(await page.locator('#navChats').isVisible()), '«المحادثات» moves to «المزيد»');
  // the team by job, on Home itself
  await page.locator('.hq-strip .hq-tile.on', { hasText: 'مقدر التكاليف' }).waitFor();
  await page.getByText('طلب واحد بانتظار موافقتك').waitFor();
  await shot(page, 'phone-home');
  await page.locator('a.ai-entry').click();
  await page.getByText('كيف أساعدك').waitFor();
  await noOverflow(page);
  await shot(page, 'phone-welcome');
  await say(page, 'سجل مشروع برج تجريبي');
  await page.getByRole('button', { name: 'نعم' }).click();
  await page.getByText('فهمت طلبك: نعم').waitFor();
  assert.equal(await page.locator('.hq-ask').count(), 0, 'an answered question offers no buttons');
  assert.equal(hq.state.chats[1].conversationId, hq.state.chats[1].conversationId && (await page.evaluate(() => localStorage.getItem('ab-hq-conv'))));
  await page.reload();
  await page.getByText('فهمت طلبك: نعم').waitFor();
  assert.deepEqual(page.errors, []);
});

test('desktop: a file with the message; sources and output shown; markup in an answer stays text', async () => {
  const page = await open(DESK);
  await go(page, '/brain');
  await page.getByRole('button', { name: 'محادثة جديدة' }).click();
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'مخطط الطابق.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await page.locator('.hq-tray li', { hasText: 'مخطط الطابق.png' }).waitFor();
  await say(page, 'اعطني ملخص عن المشروع');
  await page.getByText('المشروع في مرحلة التسعير').waitFor();
  assert.equal(hq.state.chats.at(-1).attachments[0].name, 'مخطط الطابق.png');
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('.hq-msg img').count(), 0);
  await page.getByText('المصادر (').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.hq-files a').click()]);
  assert.match(dl.url(), /hq\/files\/ver_1$/); // its Arabic name is checked in the integration test (headless Chromium under a C locale drops it)
  await shot(page, 'desktop-chat');
  await page.getByRole('button', { name: 'المحادثات السابقة' }).click();
  await page.locator('dialog .list button', { hasText: 'سجل مشروع برج' }).click();
  await page.getByText('فهمت طلبك: نعم').waitFor();
  assert.deepEqual(page.errors, []);
});

test('an answer lost on the way: sending again does not run the request twice', async () => {
  const page = await open(PHONE);
  await go(page, '/brain');
  const n = hq.state.chats.length;
  hq.state.fail = 'lost';
  await say(page, 'أضف مهمة');
  await page.getByRole('button', { name: 'إعادة الإرسال' }).click();
  await page.getByText('فهمت طلبك: أضف مهمة').waitFor();
  assert.equal(hq.state.chats.length, n + 1);
  assert.equal(await page.locator('.msg.mine').count(), 1);
});

test('leaving while it works: the answer is there on return', async () => {
  const page = await open(PHONE);
  await go(page, '/brain');
  hq.state.delay = 1500;
  await say(page, 'سؤال طويل');
  await page.getByText('يعمل على طلبك').waitFor();
  await page.getByRole('link', { name: 'الأعمال' }).click();
  await page.getByText('بانتظار موافقتك').waitFor();
  await page.getByText('وصل رد عقل البحراني').waitFor();
  hq.state.delay = 0;
  await page.getByRole('link', { name: 'المحادثة' }).click();
  await page.getByText('فهمت طلبك: سؤال طويل').waitFor();
});

test('phone: no microphone while dictation is switched off, and sending still works', async () => {
  const page = await open(PHONE);
  await page.route('**/api/workspace/hq/me', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, json: { ...(await r.json()), dictation: false } }); });
  await go(page, '/brain');
  const send = page.getByRole('button', { name: 'إرسال', exact: true });
  await send.waitFor();
  assert.equal(await page.getByRole('button', { name: 'تسجيل رسالة صوتية' }).count(), 0);
  assert.equal(await page.getByText('سجّله بصوتك').count(), 0);
  await shot(page, 'phone-no-voice');
  await say(page, 'بدون صوت');
  await page.getByText('فهمت طلبك: بدون صوت').waitFor();
  assert.deepEqual(page.errors, []);
});

test('phone: a recording becomes text to check, and is not sent by itself', async () => {
  const page = await open(PHONE);
  await go(page, '/brain');
  const n = hq.state.chats.length;
  await page.getByRole('button', { name: 'تسجيل رسالة صوتية' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'إرسال الرسالة الصوتية' }).click();
  await page.getByText('راجع النص ثم أرسله').waitFor();
  assert.equal(await page.getByLabel('رسالتك').inputValue(), 'شنو المهام المفتوحة');
  assert.equal(hq.state.chats.length, n);
  await shot(page, 'phone-voice');
  assert.deepEqual(page.errors, []);
});

test('team: who works now, what one of them did, and the owner\'s switch', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/team');
  await page.locator('.hq-lamp.on').first().waitFor();
  await noOverflow(page);
  // every employee is on the page by job at once, nothing to open first
  const titles = (await (await page.request.get(w.base + '/api/workspace/hq/roles')).json()).roles.map((r) => r.title).sort();
  assert.deepEqual((await page.locator('.hq-dept .hq-tile .name').allInnerTexts()).sort(), titles);
  assert.equal(await page.locator('.hq-dept .hq-tile .name:visible').count(), titles.length);
  await page.screenshot({ path: SHOTS + 'hq-phone-team.png', fullPage: true });
  await page.getByRole('button', { name: /مدير المشاريع/ }).click();
  await page.getByText('أنجز طلبًا').waitFor();
  await page.getByText('لا يرى وضع الموقع').waitFor();
  assert.ok(await page.locator('.hq-waiting li').count() > 0, 'what is missing now is said on the card');
  await page.waitForTimeout(300);
  await shot(page, 'phone-team-member');
  await page.getByRole('switch', { name: /متاح للعمل/ }).click();
  await page.locator('.hq-steps', { hasText: 'أُوقف' }).waitFor();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: /مدير المشاريع.*موقوف/ }).waitFor();
  await page.getByRole('button', { name: /المدير التنفيذي/ }).click();
  await page.getByText(/يفهم الهدف/).waitFor();
  assert.equal(await page.getByRole('switch').count(), 0, 'the conversation itself cannot be switched off here');
  // a sample request goes into the message box and is not sent by itself; the orchestrator is the brain itself
  const sent = hq.state.chats.length;
  await page.getByRole('button', { name: /جرّب أن تطلب/ }).click();
  await page.getByLabel('رسالتك').waitFor();
  assert.equal(await page.getByLabel('رسالتك').inputValue(), 'شنو الفرق بين الضمان والصيانة');
  assert.equal(hq.state.chats.length, sent);
  const other = await open(DESK, STAFF);
  await go(other, '/brain/team');
  await other.getByRole('button', { name: /مدير المشاريع/ }).click();
  await other.getByText('أنجز طلبًا').waitFor();
  assert.equal(await other.getByRole('switch').count(), 0);
  await other.getByRole('button', { name: 'إغلاق' }).click();
  await other.screenshot({ path: SHOTS + 'hq-desktop-team.png', fullPage: true });
  assert.deepEqual(page.errors.concat(other.errors), []);
});

test('talking to one employee: the message goes to them until the person returns to the brain', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/team');
  await page.locator('.hq-dept h2', { hasText: 'التجارية' }).waitFor();
  await page.getByRole('button', { name: /مقدر التكاليف/ }).first().click();
  await page.getByRole('button', { name: 'تحدث معه' }).click();
  await page.locator('.hq-who', { hasText: 'مقدر التكاليف' }).waitFor();
  await page.getByLabel('رسالتك').fill('قدر كلفة التبريد');
  await page.getByRole('button', { name: 'إرسال' }).click();
  await page.getByText('أجاب: مقدر التكاليف').waitFor();
  assert.equal(hq.state.chats.at(-1).role, 'cost_estimator');
  await noOverflow(page);
  await shot(page, 'phone-talk');
  await page.getByRole('button', { name: 'العودة إلى العقل' }).click();
  await page.getByLabel('رسالتك').fill('شكرا');
  await page.getByRole('button', { name: 'إرسال' }).click();
  await page.getByText('فهمت طلبك: شكرا').waitFor();
  assert.equal(hq.state.chats.at(-1).role, undefined);
  assert.deepEqual(page.errors, []);
});

test('a long confirmation fits the phone and is said once', async () => {
  const page = await open(PHONE);
  await go(page, '/brain');
  await page.getByLabel('رسالتك').fill('نفذ كل التغييرات');
  await page.getByRole('button', { name: 'إرسال' }).click();
  await page.getByRole('button', { name: 'نعم', exact: true }).waitFor();
  assert.equal(await page.getByText(/أسوي هذه التغييرات/).count(), 1);
  await noOverflow(page);
  assert.ok(await page.getByRole('button', { name: 'لا', exact: true }).isVisible());
  await shot(page, 'phone-long-confirm');
  assert.deepEqual(page.errors, []);
});

test('the 3D office: the same states, a room, a person, and back to the list', async () => {
  const page = await open(PHONE);
  const asked = [];
  page.on('request', (q) => asked.push(new URL(q.url()).pathname));
  await go(page, '/brain/team');
  await page.locator('.hq-lamp.on').first().waitFor();
  assert.ok(!asked.includes('/workspace/hq-office.js'), 'the standard view does not load the office');
  await page.getByRole('button', { name: 'عرض ثلاثي الأبعاد' }).click();
  await page.getByText('يعمل الآن: مقدر التكاليف').waitFor();
  assert.equal(await page.locator('.hq-room').count(), 6);
  // in the whole office too, every employee's job is written at the desk
  const all = (await (await page.request.get(w.base + '/api/workspace/hq/roles')).json()).roles.length;
  assert.equal(await page.locator('.hq-name:visible').count(), all);
  assert.deepEqual(await page.locator('.hq-room.on').evaluateAll((l) => l.map((x) => x.dataset.room)), ['commercial']);
  await page.waitForTimeout(600);
  // something is really drawn: many colours, not an empty canvas
  const png = await page.locator('.hq-office canvas').screenshot();
  assert.ok(png.length > 15000, 'the picture is not empty: ' + png.length);
  await noOverflow(page);
  await shot(page, 'phone-office');
  await page.locator('.hq-board', { hasText: 'الأعمال الجارية' }).getByText('قرأ جدول الكميات').waitFor();
  await page.locator('.hq-board', { hasText: 'كلفة هذا الشهر' }).waitFor();
  await page.screenshot({ path: SHOTS + 'hq-phone-office-full.png', fullPage: true });
  // the canvas is not the whole office, only what is on the screen and a little more; it follows the page
  const last = page.locator('.hq-room').last();
  await last.evaluate((n) => n.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const [c, r] = [await page.locator('.hq-office canvas').boundingBox(), await last.boundingBox()];
  assert.ok(c.height <= PHONE.height + 600, 'canvas height ' + c.height);
  assert.ok(c.y <= Math.max(0, r.y - 20) && c.y + c.height >= r.y + r.height, 'the last room is on the canvas');
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.hq-room[data-room=engineering]').click();
  await page.getByRole('button', { name: 'كل الأقسام' }).waitFor();
  await page.waitForTimeout(900);
  await shot(page, 'phone-office-room');
  await page.locator('.hq-name', { hasText: 'مهندس التكييف' }).click();
  await page.getByText(/الأحمال واختيار المعدات/).waitFor();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.reload();
  await page.locator('.hq-room').first().waitFor();
  await page.getByRole('button', { name: 'عرض عادي' }).click();
  await page.locator('.hq-dept').first().waitFor();

  const desk = await open(DESK);
  await desk.addInitScript(() => localStorage.setItem('ab-hq-3d', '1'));
  await go(desk, '/brain/team');
  await desk.locator('.hq-room').first().waitFor();
  await desk.waitForTimeout(600);
  await shot(desk, 'desktop-office');
  await desk.locator('.hq-room[data-room=commercial]').click();
  await desk.locator('.hq-name.on', { hasText: 'مقدر التكاليف' }).waitFor();
  await desk.waitForTimeout(900);
  await shot(desk, 'desktop-office-room');
  // a tap on the figure itself, above its name
  const n = await desk.locator('.hq-name.on').boundingBox();
  await desk.mouse.click(n.x + n.width / 2, n.y - 70);
  await desk.locator('#dlgTitle', { hasText: 'مقدر التكاليف' }).waitFor();
  assert.deepEqual(page.errors.concat(desk.errors), []);
});

test('a comparison is a real table that scrolls by itself; hand-overs are shown from the records only', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/team');
  await page.locator('.hq-dept').first().waitFor();
  assert.equal(await page.getByText('تسليم العمل بين الموظفين').count(), 0, 'nothing handed over, nothing shown');
  const at = new Date().toISOString();
  await hq.state.db.prepare("INSERT INTO brain_delegations (id, message_id, from_role, role, goal, status, created_at, finished_at) VALUES ('dlg_1','m1','executive_orchestrator','document_controller','find_offers','done',?,?), ('dlg_2','m1','executive_orchestrator','quotation_specialist','compare_offers','failed',?,?)").bind(at, at, at, at).run();
  await page.reload();
  const list = page.locator('.hq-hand li');
  await list.first().waitFor();
  assert.equal(await list.count(), 2);
  await page.locator('.hq-hand li', { hasText: 'جدول المقارنة' }).getByText(/لم يكتمل/).waitFor();
  await page.locator('.hq-hand li', { hasText: 'إيجاد نسخ العروض' }).getByText(/اكتمل/).waitFor();
  await noOverflow(page);
  await shot(page, 'phone-handovers');
  await go(page, '/brain');
  await page.getByRole('button', { name: 'محادثة جديدة' }).click();
  await say(page, 'مقارنة\n| البند | عرضنا | عرض المورد |\n| --- | --- | --- |\n| السعر | 12,500 دولار | <b>10,000</b> دولار |\nفرق السعر مذكور');
  await page.locator('.hq-table tbody td').first().waitFor();
  assert.deepEqual(await page.locator('.hq-table').last().locator('thead th').allTextContents(), ['البند', 'عرضنا', 'عرض المورد']);
  assert.equal(await page.locator('.hq-table').last().locator('tbody td').last().textContent(), '<b>10,000</b> دولار', 'markup stays text');
  await noOverflow(page);
  await shot(page, 'phone-table');
  assert.deepEqual(page.errors, []);
});

test('without WebGL the team page says so and shows the list', async () => {
  const page = await open(PHONE);
  await page.addInitScript(() => { localStorage.setItem('ab-hq-3d', '1'); HTMLCanvasElement.prototype.getContext = () => null; });
  await go(page, '/brain/team');
  await page.getByText('هذا الجهاز لا يدعم العرض ثلاثي الأبعاد').waitFor();
  await page.locator('.hq-dept').first().waitFor();
  assert.deepEqual(page.errors, []);
});

test('a device too slow for the office goes back to the list once, then the person\'s choice stands', async () => {
  const page = await open(PHONE);
  await page.addInitScript(() => {
    localStorage.setItem('ab-hq-3d', '1');
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (...a) { const t = performance.now(); while (performance.now() - t < 60); return draw.apply(this, a); };
  });
  const drag = async () => {
    const b = await page.locator('.hq-office canvas').boundingBox();
    await page.evaluate(async ([x, y]) => {
      const c = document.querySelector('.hq-office canvas');
      c.setPointerCapture = () => {};
      const send = (type, dx) => c.dispatchEvent(new PointerEvent(type, { clientX: x + dx, clientY: y, pointerId: 1, bubbles: true }));
      send('pointerdown', 0);
      for (let i = 0; i < 16; i++) { send('pointermove', 12 + i * 4); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); }
      send('pointerup', 80);
    }, [b.x + 100, b.y + 100]);
  };
  await go(page, '/brain/team');
  await page.locator('.hq-room').first().waitFor();
  await drag();
  await page.getByText('العرض ثلاثي الأبعاد بطيء على هذا الجهاز').waitFor();
  await page.locator('.hq-dept').first().waitFor();
  await page.getByRole('button', { name: 'عرض ثلاثي الأبعاد' }).click();
  await page.locator('.hq-room').first().waitFor();
  await drag();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.hq-office').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('hostile words from outside stay words: roles, jobs, file names and research links', async () => {
  const evil = '<img src=x onerror=window.__xss=1>"\'>' + 'ط'.repeat(4000);
  const name = 'عرض\u202Efdp.exe';
  const page = await open(PHONE);
  await page.addInitScript(() => localStorage.setItem('ab-hq-3d', '1'));
  const change = (path, fn) => page.route('**/api/workspace/hq/' + path, async (route) => { const r = await route.fetch(); const d = await r.json(); fn(d); await route.fulfill({ response: r, json: d }); });
  await change('roles', (d) => {
    d.roles.forEach((r) => { if (r.name === 'cost_estimator') Object.assign(r, { title: evil, mission: evil, can: [evil], ask: evil }); });
    d.roles.push({ ...d.roles[0], name: '../../chat', title: evil, department: '__proto__', working: true, enabled: true }, { ...d.roles[0], name: 'x', title: 'constructor', department: 'constructor', enabled: false });
  });
  await change('summary', (d) => d.jobs.forEach((j) => Object.assign(j, { goal: evil, last_progress: evil, status: j.active ? j.status : 'done' })));
  await change('jobs/job_1', (d) => { Object.assign(d, { summary: evil + '\n[x](javascript:window.__xss=1)' }); d.artifacts = [{ id: 'art_1', name }]; });
  await change('research/job_r', (d) => { d.sources[0].url = 'https://maker.example.com@evil.example/x'; if (d.sources[1]) d.sources[1].url = 'javascript:window.__xss=1'; });
  await go(page, '/brain/team');
  await page.locator('.hq-room[data-room=other]').waitFor();
  await noOverflow(page);
  await page.locator('.hq-room[data-room=commercial]').click();
  await page.locator('.hq-name.on').waitFor();
  const [tag, box] = [await page.locator('.hq-name.on').boundingBox(), await page.locator('.hq-office').boundingBox()];
  assert.ok(tag.x >= box.x && tag.x + tag.width <= box.x + box.width, 'a long name stays inside the picture');
  await noOverflow(page);
  await page.locator('.hq-room-head + .hq-tiles button').first().click();
  await page.locator('dialog.sheet .hq-mission').waitFor();
  await noOverflow(page);
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await go(page, '/brain/work');
  await page.locator('.hq-now').first().waitFor();
  await noOverflow(page);
  await page.locator('li', { has: page.locator('.hq-now') }).locator('button').first().click();
  await page.locator('dialog .hq-files').waitFor();
  assert.match(await page.locator('dialog .hq-files').innerText(), /عرض_fdp\.exe/);
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await go(page, '/brain/r/job_r');
  await page.locator('.hq-site', { hasText: 'evil.example' }).last().waitFor(); // where the link really leads
  assert.equal(await page.locator('main a[href^="javascript" i]').count(), 0);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('img[src=x]').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('research: from the list to the statements, their marks and their sources', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/work');
  await page.getByRole('link', { name: /ما كفاءة المبرد التجريبي/ }).click();
  await page.getByText('الاقتباس موجود في المصدر', { exact: true }).waitFor();
  await page.getByText('الاقتباس غير موجود في المصدر', { exact: true }).waitFor();
  await page.getByText(/راجعها قبل الاعتماد عليها/).waitFor();
  await page.getByText('سعر الوحدة غير منشور').waitFor();
  await page.getByText('الاقتباس والمصدر').first().click();
  await page.getByText('a declared COP of 5.2').waitFor();
  const link = page.getByRole('link', { name: 'Test chiller data sheet' }).first();
  assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('rel')], ['https://maker.example.com/sheet', 'noopener noreferrer']);
  await noOverflow(page);
  await page.screenshot({ path: SHOTS + 'hq-phone-research.png', fullPage: true });
  await page.getByRole('button', { name: 'ملفات البحث وخطواته' }).click();
  await page.getByText('research.json').waitFor();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await go(page, '/brain/r/job_none');
  await page.getByText('هذا البحث غير موجود').waitFor();
  assert.deepEqual(page.errors, []);
});

test('a website request among the sources is marked as a visitor\'s words', async () => {
  const page = await open(PHONE);
  await page.route('**/api/workspace/hq/chat', async (route) => { const r = await route.fetch(), d = await r.json(); d.sources = [{ kind: 'opportunity', id: 'AB-2026-0001', title: 'طلب من الموقع AB-2026-0001' }, { kind: 'document', id: 'doc_1', title: 'ملف' }]; await route.fulfill({ response: r, json: d }); });
  await go(page, '/brain');
  await page.getByRole('button', { name: 'محادثة جديدة' }).click();
  await say(page, 'شنو طلبات الموقع');
  await page.getByText('المصادر (').click();
  await page.locator('.hq-sources li', { hasText: 'AB-2026-0001' }).getByText('كلام زائر، غير مؤكد').waitFor();
  assert.equal(await page.locator('.hq-sources .tag').count(), 1);
  assert.deepEqual(page.errors, []);
});

test('the system page names the backup and says plainly what is wrong with it', async () => {
  const page = await open(PHONE);
  const at = new Date(Date.now() - 3 * 864e5).toISOString();
  let backup;
  await page.route('**/api/workspace/hq/system', async (route) => { const r = await route.fetch(), d = await r.json(); d.parts = d.parts.filter((p) => p.key !== 'backup').concat({ key: 'backup', ...backup }); await route.fulfill({ response: r, json: d }); });
  for (const [state, text] of [[{ state: 'off', why: 'no_backup', last_at: null }, /^النسخ الاحتياطي\s*لا توجد نسخة احتياطية بعد$/], [{ state: 'problem', why: 'backup_failed', last_at: null }, /فشلت آخر نسخة احتياطية · لا نسخة كاملة بعد/],
    [{ state: 'problem', why: 'backup_late', last_at: at }, /لا نسخة كاملة منذ أكثر من يومين · آخر نسخة كاملة: /], [{ state: 'ok', last_at: at }, /جاهز · آخر نسخة كاملة: /]]) {
    backup = state;
    await go(page, '/brain/team');
    await go(page, '/brain/system');
    const row = page.locator('.hq-row', { hasText: 'النسخ الاحتياطي' });
    await row.waitFor();
    assert.match((await row.innerText()).trim(), text);
  }
  assert.deepEqual(page.errors, []);
});

test('work: approve, stop a long task, finish a task', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/work');
  await page.getByText('أيام استلام المواد').first().waitFor();
  await page.getByText('٠٫٣٥ دولار').or(page.getByText('٠,٣٥ دولار')).waitFor();
  await page.locator('.hq-now', { hasText: 'قرأ جدول الكميات' }).waitFor();
  await noOverflow(page);
  await page.screenshot({ path: SHOTS + 'hq-phone-work.png', fullPage: true });
  await page.getByRole('button', { name: 'موافقة' }).click();
  await page.getByText('لا شيء ينتظر موافقتك').waitFor();
  await page.getByText('دراسة مشروع تجريبي بالكامل').click();
  await page.locator('.hq-steps', { hasText: 'قرأ جدول الكميات' }).waitFor();
  await page.getByText('دراسة.docx').waitFor();
  await shot(page, 'phone-job');
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: 'إيقاف' }).click();
  await page.locator('.list li', { hasText: 'دراسة مشروع' }).getByText(/يتوقف|توقف|لم يكتمل/).waitFor();
  await page.getByLabel('إنجاز: مراجعة جدول الكميات').check();
  await page.getByText('لا مهام مفتوحة').waitFor();
  assert.equal((await hq.state.db.prepare("SELECT status FROM tasks").first()).status, 'done');
  assert.deepEqual(page.errors, []);
});

test('settings: the owner changes them, others only look', async () => {
  const page = await open(PHONE);
  await go(page, '/brain/settings');
  await page.getByText('لم تُحدد ميزانية بعد').waitFor();
  await page.getByLabel('الميزانية الشهرية بالدولار').fill('15');
  await page.getByRole('button', { name: 'حفظ' }).click();
  await page.locator('.hq-cost', { hasText: '١٥' }).waitFor();
  await page.getByText('اقتصادي').click();
  await page.getByRole('switch', { name: 'الأعمال الثقيلة' }).click();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: SHOTS + 'hq-phone-settings.png', fullPage: true });
  await page.reload();
  assert.equal(await page.getByRole('radio', { name: 'اقتصادي' }).isChecked(), true);
  assert.equal(await page.getByRole('switch', { name: 'الأعمال الثقيلة' }).isChecked(), false);
  const other = await open(DESK, STAFF);
  await go(other, '/brain/settings');
  await other.getByText('يغيّر هذه الإعدادات صاحب الشركة فقط').waitFor();
  assert.ok(await other.getByLabel('الميزانية الشهرية بالدولار').isDisabled());
  assert.ok(await other.getByRole('switch', { name: 'الأتمتة' }).isDisabled());
  await shot(other, 'desktop-settings-staff');
  assert.deepEqual(page.errors.concat(other.errors), []);
});

test('costs, skills and system state on one page', async () => {
  const at = new Date().toISOString(), add = (id, kind, usd, ref) => hq.state.db.prepare("INSERT INTO costs (id, at, kind, provider, model, usd, user_id, task_ref) VALUES (?,?,?,'anthropic','claude-haiku-5-5',?,'usr_owner',?)").bind(id, at, kind, usd, ref).run();
  await add('cst_a', 'sandbox', 1.4, null); await add('cst_b', 'model', 0.004, null);
  for (const [size, name] of [[PHONE, 'phone'], [DESK, 'desktop']]) {
    const page = await open(size);
    await go(page, '/brain/settings');
    await page.getByRole('link', { name: /الكلفة والمهارات وحالة النظام/ }).click();
    await page.locator('.hq-bars li', { hasText: 'أعمال أخرى' }).getByText('أقل من سنت').waitFor();
    await page.getByText('لم يُربط بعد').first().waitFor();
    const skill = page.locator('.hq-skill', { hasText: 'مستندات وورد' });
    await skill.getByText('مجرّبة ببيانات وهمية فقط').waitFor();
    await skill.locator('summary').click();
    await skill.getByText('ما لم يُجرّب').waitFor();
    await skill.getByText('آخر فحص بمحتوى مخترع').waitFor();
    await page.getByText('لم تُستخدم أي مهارة في عمل فعلي بعد').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: SHOTS + 'hq-' + name + '-system.png', fullPage: true });
    assert.deepEqual(page.errors, []);
  }
});

test('someone the brain does not know sees the workspace exactly as before', async () => {
  const page = await open(PHONE, 'colleague@example.com');
  await go(page, '/');
  assert.ok(!(await page.locator('#navBrain').isVisible()));
  assert.ok(await page.locator('#navChats').isVisible());
  assert.equal(await page.locator('.hq-strip').count(), 0);
  assert.equal(await page.locator('a.ai-entry').count(), 0);
  await go(page, '/brain');
  await page.getByText('حسابك غير مضاف').waitFor();
});
