// The scheduled part of the channels. Each step stands alone: one failing never stops the others.
import { collectNotices } from './notices.js';
import { runBriefs } from './briefs.js';
import { processInbox } from './inbox.js';
import { flushOutbox } from './outbox.js';
import { ensureWebhook } from './link.js';

export async function runChannels(env, deps = {}, nowMs = Date.now()) {
  const steps = {
    webhook: () => ensureWebhook(env, deps, nowMs),
    notices: () => collectNotices(env, nowMs),
    briefs: () => runBriefs(env, nowMs),
    outbox: () => flushOutbox(env, deps, nowMs),              // before the inbox, whose replies can take minutes
    inbox: () => processInbox(env, deps, { leaseMs: 16 * 60e3, nowMs }),   // a scheduled run lives 15 minutes at most
  };
  for (const [name, step] of Object.entries(steps)) {
    try { await step(); } catch (e) { console.error('channels', name, String(e?.message || e)); }
  }
}
