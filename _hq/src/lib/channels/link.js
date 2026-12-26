// Who is behind a Telegram account, and the bot's own registration.
// A Telegram id is bound to a user only when its holder opens a one-time link made for that user.
import { nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission } from '../permissions.js';
import { telegram } from './telegram-api.js';

const LINK_LIFE_MS = 24 * 3600e3;
const CHECK_EVERY_MS = 10 * 60e3;
export const WEBHOOK_PATH = '/telegram/webhook';

async function sha256(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const getState = async (db, key) => (await db.prepare('SELECT value FROM channel_state WHERE key = ?').bind(key).first())?.value || null;
const setState = (db, key, value, nowMs = Date.now()) => db.prepare('INSERT INTO channel_state (key, value, updated_at) VALUES (?,?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, value, nowIso(nowMs)).run();

/** The bot's @name: a setting when given, else what Telegram told us. */
export const botName = async (env) => env.TELEGRAM_BOT_USERNAME || getState(env.HQ_DB, 'bot_username');

/** A personal link for one user. The newest link is the only valid one; the code is stored as a hash. */
export async function createLink(env, admin, userId, nowMs = Date.now()) {
  const db = env.HQ_DB;
  await requirePermission(db, admin, 'admin.users');
  const user = await db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').bind(String(userId || '')).first();
  if (!user) throw new HttpError(400, 'bad_request', 'unknown user');
  const name = await botName(env);
  if (!name) throw new HttpError(409, 'not_configured', 'the bot is not connected yet');
  const code = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const expiresAt = nowIso(nowMs + LINK_LIFE_MS);
  await db.batch([
    db.prepare('UPDATE telegram_links SET expires_at = ? WHERE user_id = ? AND used_at IS NULL AND expires_at > ?').bind(nowIso(nowMs), user.id, nowIso(nowMs)),
    db.prepare('INSERT INTO telegram_links (code_hash, user_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?)').bind(await sha256(code), user.id, admin.id, nowIso(nowMs), expiresAt),
  ]);
  await logEvent(db, { actor: userActor(admin), type: 'channel.link_created', subjectKind: 'user', subjectId: user.id });
  return { url: `https://t.me/${name}?start=${code}`, expiresAt };
}

/** Uses a link's code for a Telegram account. Returns the user it now belongs to, or null. */
export async function redeemLink(db, code, telegramId, nowMs = Date.now()) {
  if (await db.prepare('SELECT 1 FROM users WHERE telegram_id = ?').bind(telegramId).first()) return null;
  const hash = await sha256(code);
  const now = nowIso(nowMs);
  const link = await db.prepare(`SELECT u.* FROM telegram_links l JOIN users u ON u.id = l.user_id AND u.active = 1
      WHERE l.code_hash = ? AND l.used_at IS NULL AND l.expires_at > ?`).bind(hash, now).first();
  if (!link) return null;
  const claim = await db.prepare('UPDATE telegram_links SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').bind(now, hash, now).run();
  if (claim.meta.changes !== 1) return null;
  await db.prepare('UPDATE users SET telegram_id = ? WHERE id = ?').bind(telegramId, link.id).run();
  await logEvent(db, { actor: userActor(link), type: 'channel.telegram_linked', subjectKind: 'user', subjectId: link.id, data: { telegramId } });
  return { ...link, telegram_id: telegramId };
}

/** The IPv4 address of our own host, asked over HTTPS. */
async function hostAddress(host, fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl('https://cloudflare-dns.com/dns-query?type=A&name=' + encodeURIComponent(host), { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(10000) });
  const data = res.ok ? await res.json() : null;
  return data?.Answer?.find((a) => a.type === 1)?.data || null;
}

/** Telegram's own resolver sometimes cannot find a *.workers.dev name; then we hand it the address. */
async function setWebhook(tg, deps, url, secret) {
  const payload = { url, secret_token: secret, allowed_updates: ['message'] };
  try { await tg.call('setWebhook', payload); }
  catch (e) {
    if (!/resolve host/i.test(e.message)) throw e;
    const ip = await hostAddress(new URL(url).hostname, deps.fetch);
    if (!ip) throw e;
    await (deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))))(2000);   // Telegram takes one setWebhook a second
    await tg.call('setWebhook', { ...payload, ip_address: ip });
  }
}

/** True when Telegram reports a failed delivery since the last check (every 10 minutes at most). */
async function webhookBroken(db, tg, nowMs) {
  const last = Date.parse(await getState(db, 'webhook_checked') || 0);
  if (nowMs - last < CHECK_EVERY_MS) return false;
  const info = await tg.call('getWebhookInfo', {});
  await setState(db, 'webhook_checked', nowIso(nowMs), nowMs);
  return info.pending_update_count > 0 && (info.last_error_date || 0) * 1000 > last;
}

/**
 * Registers the webhook when the secrets are in place and the environment names its public address,
 * and again when one of them changes or deliveries fail. No address means this environment has no bot.
 */
export async function ensureWebhook(env, deps = {}, nowMs = Date.now()) {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, HQ_PUBLIC_URL: origin } = env;
  if (!token) return;
  const db = env.HQ_DB;
  const tg = telegram(env, deps.fetch);
  const tokenMark = await sha256('bot|' + token);
  if (await getState(db, 'bot_mark') !== tokenMark) {
    await setState(db, 'bot_username', (await tg.call('getMe', {})).username);
    await setState(db, 'bot_mark', tokenMark);
  }
  if (!secret || !origin) return;
  const url = origin.replace(/\/$/, '') + WEBHOOK_PATH;
  const mark = await sha256([url, token, secret].join('|'));
  if (await getState(db, 'webhook_mark') === mark && !await webhookBroken(db, tg, nowMs)) return;
  await setWebhook(tg, deps, url, secret);
  await setState(db, 'webhook_mark', mark);
  await setState(db, 'webhook_checked', nowIso(nowMs), nowMs);
  await logEvent(db, { type: 'channel.webhook_set', data: { url } });
}
