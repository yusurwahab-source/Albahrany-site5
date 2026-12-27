// Shared company agenda (Workspace V2 Phase 3, docs/workspace-v2/concepts_brief.md D3): event
// categories, validation, Baghdad dates and the Web Push sender (VAPID, payload-less).
//
// The company zone is Asia/Baghdad, UTC+3 all year (Iraq has no daylight saving). Timed events are
// stored as UTC instants; all-day events as Baghdad calendar dates with an exclusive end. Every
// event also gets a UTC span (span_start, span_end) for range queries.

export const EVENT_CATEGORIES = [
  { key: 'meeting', label: 'اجتماع' },
  { key: 'appointment', label: 'موعد' },
  { key: 'site_visit', label: 'زيارة موقع' },
  { key: 'deadline', label: 'موعد نهائي لمشروع' },
  { key: 'quotation', label: 'تسليم عرض سعر' },
  { key: 'supplier', label: 'متابعة مورّد' },
  { key: 'delivery', label: 'توريد أو تسليم' },
  { key: 'payment', label: 'دفعة' },
  { key: 'other', label: 'أخرى' },
];
const CAT_KEYS = new Set(EVENT_CATEGORIES.map((c) => c.key));
// categories where a date that has passed matters: staff confirm whether it was met (workspace-alerts.js)
export const DEADLINE_CATS = new Set(['deadline', 'quotation', 'delivery', 'payment']);
// reminder choices, in minutes before the start; all-day events: the day before only
export const REMIND_TIMED = [0, 10, 30, 60, 120, 1440];
export const REMIND_ALL_DAY = [1440];
export const BAGHDAD_OFFSET_MS = 3 * 3600 * 1000;
const MAX_TIMED_MS = 14 * 86400000; // a timed event lasts at most 14 days
const MAX_ALL_DAY_DAYS = 60;
// no event is longer than this: range queries use it as a lower bound so they read only recent rows
export const LONGEST_EVENT_MS = (MAX_ALL_DAY_DAYS + 1) * 86400000;
// a reminder stays open until the event ends, but at most one day after it starts
export const REMINDER_OPEN_MS = 86400000;
const DEFAULT_LENGTH_MS = 3600000; // a timed event with no end counts as one hour (reminders, ranges)
export const LIMITS = { title: 120, location: 120, description: 1000 };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date YYYY-MM-DD, or null. */
export function cleanDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s ? s : null;
}
/** An ISO instant (any offset) as UTC ISO, or null. Only full date-times are accepted. */
export function cleanInstant(s) {
  if (typeof s !== 'string' || s.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return isNaN(t) ? null : new Date(t).toISOString();
}
/** 00:00 Baghdad time on a calendar date, as a UTC ISO instant. */
export function baghdadMidnight(date) { return new Date(Date.parse(date + 'T00:00:00Z') - BAGHDAD_OFFSET_MS).toISOString(); }
export function addDays(date, n) { return new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }

function text(v, max) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') return false;
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s.length > max) return false;
  return s || null;
}

/**
 * Checks an event body (create: every field; edit: merged with the stored event first).
 * Returns { ok: true, row } with the columns to store, or { error }.
 */
export function checkEvent(b, projectIds) {
  const title = text(b.title, LIMITS.title);
  if (!title) return { error: 'title' };
  const category = b.category == null ? 'other' : b.category;
  if (!CAT_KEYS.has(category)) return { error: 'category' };
  let projectId = null;
  if (b.project_id != null && b.project_id !== '') {
    projectId = Number(b.project_id);
    if (!Number.isInteger(projectId) || !projectIds.has(projectId)) return { error: 'project' };
  }
  const location = text(b.location ?? null, LIMITS.location);
  const description = text(b.description ?? null, LIMITS.description);
  if (location === false || description === false) return { error: 'too_long' };
  const allDay = b.all_day === true || b.all_day === 1;
  let remind = b.remind_minutes == null || b.remind_minutes === '' ? null : Number(b.remind_minutes);
  const row = { title, category, project_id: projectId, location, description, all_day: allDay ? 1 : 0 };
  if (allDay) {
    const s = cleanDate(b.start_date), e = b.end_date == null ? (s && addDays(s, 1)) : cleanDate(b.end_date);
    if (!s || !e) return { error: 'date' };
    const days = (Date.parse(e) - Date.parse(s)) / 86400000;
    if (days < 1 || days > MAX_ALL_DAY_DAYS) return { error: 'range' };
    if (remind !== null && !REMIND_ALL_DAY.includes(remind)) return { error: 'remind' };
    Object.assign(row, { start_at: null, end_at: null, start_date: s, end_date: e, span_start: baghdadMidnight(s), span_end: baghdadMidnight(e) });
  } else {
    const s = cleanInstant(b.start_at), e = b.end_at == null || b.end_at === '' ? null : cleanInstant(b.end_at);
    if (!s || (b.end_at != null && b.end_at !== '' && !e)) return { error: 'date' };
    if (e && (Date.parse(e) <= Date.parse(s) || Date.parse(e) - Date.parse(s) > MAX_TIMED_MS)) return { error: 'range' };
    if (remind !== null && !REMIND_TIMED.includes(remind)) return { error: 'remind' };
    Object.assign(row, { start_at: s, end_at: e, start_date: null, end_date: null, span_start: s,
      span_end: e || new Date(Date.parse(s) + DEFAULT_LENGTH_MS).toISOString() });
  }
  row.remind_minutes = remind;
  row.remind_at = remind === null ? null : new Date(Date.parse(row.span_start) - remind * 60000).toISOString();
  // phones: an all-day reminder buzzes at 08:00 Baghdad the day before, not at midnight
  row.push_at = remind === null ? null : allDay ? new Date(Date.parse(row.remind_at) + 8 * 3600000).toISOString() : row.remind_at;
  return { ok: true, row };
}

// ------------------------------------------------------------------ Web Push (VAPID, RFC 8292)
// Only the push services of the browsers staff use; the Worker never posts anywhere else.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
export function cleanEndpoint(s, env) {
  if (typeof s !== 'string' || s.length > 1000) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  const testHost = env && env.ENVIRONMENT === 'test' && env.PUSH_TEST_ORIGIN; // local stand-in push service (tests only)
  if (testHost && u.origin === testHost) return u.href;
  return u.protocol === 'https:' && !u.username && !u.password && !u.port && PUSH_HOSTS.test(u.hostname) ? u.href : null;
}

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uDecode = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/** The VAPID key pair from the secret VAPID_PRIVATE_JWK (an EC P-256 JWK with d, x, y), or null. */
let keyCache = null;
export async function vapidKeys(env) {
  const raw = env.VAPID_PRIVATE_JWK;
  if (!raw) return null;
  if (keyCache && keyCache.raw === raw) return keyCache;
  let jwk;
  try { jwk = JSON.parse(raw); } catch (e) { return null; }
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const pub = new Uint8Array(65);
  pub[0] = 4; pub.set(b64uDecode(jwk.x), 1); pub.set(b64uDecode(jwk.y), 33);
  keyCache = { raw, key, publicKey: b64u(pub) };
  return keyCache;
}

async function vapidHeader(keys, endpoint, subject) {
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const aud = new URL(endpoint).origin;
  const data = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.key, new TextEncoder().encode(data));
  return 'vapid t=' + data + '.' + b64u(sig) + ', k=' + keys.publicKey;
}

/**
 * Sends an empty push to each subscription (one subrequest each). Returns per row { id, ok, gone }:
 * gone = the push service says the subscription no longer exists (404/410).
 */
export async function sendPushes(env, subs) {
  const keys = await vapidKeys(env);
  if (!keys) return subs.map((s) => ({ id: s.id, ok: false, gone: false, error: 'no_keys' }));
  const subject = env.VAPID_SUBJECT || 'https://albahranygroup.com';
  const signed = new Map(); // one signature per push service per run (CPU)
  const auth = (endpoint) => {
    const o = new URL(endpoint).origin;
    if (!signed.has(o)) signed.set(o, vapidHeader(keys, endpoint, subject));
    return signed.get(o);
  };
  return Promise.all(subs.map(async (s) => {
    try {
      const r = await fetch(s.endpoint, { method: 'POST', headers: { Authorization: await auth(s.endpoint), TTL: '3600', Urgency: 'high', 'Content-Length': '0' } });
      return { id: s.id, ok: r.status >= 200 && r.status < 300, gone: r.status === 404 || r.status === 410, status: r.status };
    } catch (e) {
      return { id: s.id, ok: false, gone: false, error: 'network' };
    }
  }));
}
