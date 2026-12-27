// The workspace's daily tidy-up (wrangler.jsonc "triggers", 03:00 UTC = 06:00 Baghdad): what was
// promised to disappear does, even when nobody opens the workspace. No AI call.
import { nowIso } from '../lib/util.js';
import { deleteExpiredRecordings } from './workspace-chat.js';
import { tidyCopies } from './workspace-files.js';

const DAY = 864e5;
const before = (iso, days) => new Date(Date.parse(iso) - days * DAY).toISOString();

export async function runTidy(env) {
  const t = nowIso();
  // voice recordings of expired messages first (the R2 lifecycle rule on chat-voice/ is the backstop)
  await deleteExpiredRecordings(env, t);
  await env.DB.batch([
    // ordinary chat messages past their 7 days (already hidden; the chat also deletes them on the next send)
    env.DB.prepare('DELETE FROM ws_chat WHERE expires_at IS NOT NULL AND expires_at <= ?1').bind(t),
    // reports of the assistant removed on 2026-12-27 keep the lifetimes they were written with
    env.DB.prepare('DELETE FROM ws_ai_reports WHERE expires_at IS NOT NULL AND expires_at <= ?1').bind(t),
    env.DB.prepare("DELETE FROM ws_ai_reports WHERE kind = 'daily' AND created_at < ?1").bind(before(t, 90)),
    env.DB.prepare('DELETE FROM ws_ai_usage WHERE at < ?1').bind(before(t, 400)),
    env.DB.prepare('DELETE FROM ws_ai_locks WHERE until < ?1').bind(Math.floor(Date.now() / 1000)),
    env.DB.prepare('DELETE FROM ws_locks WHERE until < ?1').bind(Date.now()),
  ]);
  await tidyCopies(env, t).catch((e) => console.error('copy cleanup', e && e.message));
}
