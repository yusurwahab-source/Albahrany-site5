// Measures the 3D office on a phone-sized screen with the processor slowed 1, 4 and 6 times, against the
// budget in _hq/docs/streams/workspace-ui.md. Run by hand: node _worker/test/measure/office-speed.mjs
// Not a test: times depend on the machine, and Chromium here draws without a graphics card.
import { createRequire } from 'node:module';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';
import { startHq } from '../hq-stand-in.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const hq = await startHq({ owner: ADMIN, staff: STAFF });
const w = await startWorker({ extraEnv: ['HQ_TEST_URL=' + hq.url] });
const browser = await chromium.launch();

/** Turns the office with 45 finger moves, one per picture; the time between pictures in ms. */
const turn = () => {
  const c = document.querySelector('.hq-office canvas');
  c.setPointerCapture = () => {};
  const send = (type, x) => c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 200, pointerId: 1, bubbles: true }));
  const next = () => new Promise((r) => requestAnimationFrame(r));
  return (async () => {
    const gaps = [];
    send('pointerdown', 200);
    let last = await next();
    for (let i = 0; i < 45; i++) { send('pointermove', 210 + i * 3); const now = await next(); gaps.push(now - last); last = now; }
    send('pointercancel', 0);
    gaps.sort((a, b) => a - b);
    return { median: Math.round(gaps[22]), p95: Math.round(gaps[42]), max: Math.round(gaps[44]) };
  })();
};

try {
  for (const slowed of [1, 4, 6]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-IQ',
      extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }) } });
    const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page);
    await cdp.send('Performance.enable');
    const memory = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      return +(metrics.find((m) => m.name === 'JSHeapUsedSize').value / 1048576).toFixed(2);
    };
    await page.goto(w.base + '/workspace/#/brain/team');
    await page.locator('.hq-lamp.on').first().waitFor();
    const list = await memory();
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slowed });
    const open = await page.evaluate(async () => {
      const from = performance.now();
      document.querySelectorAll('.hq-view button')[1].click();
      while (!document.querySelector('.hq-room')) await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return Math.round(performance.now() - from);
    });
    await page.waitForTimeout(1200);
    const whole = await page.evaluate(turn);
    const enter = await page.evaluate(async () => {
      const from = performance.now();
      document.querySelector('.hq-room[data-room=engineering]').click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return Math.round(performance.now() - from);
    });
    const room = await page.evaluate(turn);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const office = await memory();
    for (let i = 0; i < 10; i++) {
      await page.locator('.hq-view button').nth(0).click(); await page.locator('.hq-team').first().waitFor();
      await page.locator('.hq-view button').nth(1).click(); await page.locator('.hq-room').first().waitFor();
    }
    console.log(JSON.stringify({ slowed, open_ms: open, turn_ms: whole, enter_room_ms: enter, turn_room_ms: room, heap_mb: { list, office, after_10_switches: await memory() } }));
    await ctx.close();
  }
} finally { await browser.close(); w.stop(); hq.close(); }
process.exit(0);
