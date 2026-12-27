// HTTP side of the channels: the Telegram webhook and the notices list.
// Wiring (index.js): streamRoutes.push(...makeRoutes({ handleMessage, getFile, archive })).
import { json } from '../lib/util.js';
import { acceptUpdate, processInbox } from '../lib/channels/inbox.js';
import { flushOutbox } from '../lib/channels/outbox.js';
import { listNotices, markNoticeRead } from '../lib/channels/notices.js';
import { createLink } from '../lib/channels/link.js';

// Workers stop background work 30 s after the response, so the request is held open while the brain
// works. That gives about 80 s; after the lease the scheduler takes over.
const HOLD_MS = 50e3;
const WEBHOOK_LEASE_MS = 90e3;

async function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const digest = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function makeRoutes(deps = {}) {
  return [
    { method: 'POST', pattern: /^\/telegram\/webhook$/, public: true, async handler(request, env, _user, _match, ctx) {
      if (!await sameSecret(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.TELEGRAM_WEBHOOK_SECRET)) return json({ error: 'unauthorized' }, 401);
      const update = await request.json().catch(() => null);
      const chatId = await acceptUpdate(env, update);           // stored before we answer; an error here makes Telegram send it again
      if (chatId) {
        const work = (async () => { await flushOutbox(env, deps); await processInbox(env, deps, { chatId, leaseMs: WEBHOOK_LEASE_MS }); })()
          .catch((e) => console.error('telegram webhook', String(e?.message || e)));
        if (!ctx) await work;
        else {
          ctx.waitUntil(work);
          let timer;
          await Promise.race([work, new Promise((r) => { timer = setTimeout(r, deps.holdMs ?? HOLD_MS); })]);
          clearTimeout(timer);
        }
      }
      return json({ ok: true });
    } },
    { method: 'POST', pattern: /^\/api\/telegram\/link$/, async handler(request, env, user) {
      const body = await request.json().catch(() => ({}));
      return json(await createLink(env, user, body.userId), 201);
    } },
    { method: 'GET', pattern: /^\/api\/notices$/, async handler(request, env, user) {
      return json({ results: await listNotices(env.HQ_DB, user, { unread: new URL(request.url).searchParams.get('unread') === '1' }) });
    } },
    { method: 'POST', pattern: /^\/api\/notices\/(\w+)\/read$/, async handler(request, env, user, match) {
      const ok = await markNoticeRead(env.HQ_DB, user, match[1]);
      return json({ ok }, ok ? 200 : 404);
    } },
  ];
}
