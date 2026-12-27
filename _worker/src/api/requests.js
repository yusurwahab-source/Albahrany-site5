// POST /api/requests — the public request form.
// The answer is 201 { ok, ref } only after the request (and every attachment) is stored.
// Anything else (422 field errors, 429 too many, 4xx/5xx) tells the page that nothing was saved,
// and the page then offers WhatsApp / e-mail as a hand-off.
import { json, nowIso, baghdadYear, cleanLine, cleanText, clientIp } from '../lib/util.js';
import { LIMITS, checkFile, safeName } from '../lib/files.js';
import { hit } from '../lib/ratelimit.js';
import { sendToHq } from '../lib/hq-intake.js';
import { SERVICES, REQUEST_TYPES, LANGS } from '../generated/site.js';

const SERVICE_KEYS = SERVICES.map((s) => s.key);
const TYPE_KEYS = REQUEST_TYPES.map((t) => t.key);

const FILE_MSG = {
  type: { ar: 'نوع ملف غير مقبول.', en: 'This file type is not accepted.', ku: 'ئەم جۆرە فایلە وەرناگیرێت.' },
  content: { ar: 'محتوى الملف لا يطابق نوعه.', en: 'The file’s content does not match its type.', ku: 'ناوەڕۆکی فایلەکە لەگەڵ جۆرەکەی ناگونجێت.' },
  size: { ar: 'حجم الملف أكبر من المسموح.', en: 'The file is larger than allowed.', ku: 'قەبارەی فایلەکە لە ڕێگەپێدراو گەورەترە.' },
  empty: { ar: 'الملف فارغ.', en: 'The file is empty.', ku: 'فایلەکە بەتاڵە.' },
  count: { ar: 'عدد الملفات أكثر من المسموح.', en: 'Too many files.', ku: 'ژمارەی فایلەکان زۆرە.' },
  total: { ar: 'مجموع أحجام الملفات أكبر من المسموح.', en: 'The files are too large in total.', ku: 'کۆی قەبارەی فایلەکان زۆرە.' },
};

export async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return env.ENVIRONMENT !== 'production'; // production must have it
  if (!token || token.length > 2048) return false;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET);
  body.append('response', token);
  body.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const d = await r.json();
    return !!d.success;
  } catch (e) { return false; }
}

function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // some browsers omit it on same-origin POST; Turnstile + rate limit still apply
  try { return new URL(origin).host === new URL(request.url).host; } catch (e) { return false; }
}

export async function createRequest(request, env, ctx) {
  if (!sameOrigin(request)) return json({ ok: false, error: 'origin' }, 403);
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > LIMITS.maxTotalBytes + 1024 * 1024) return json({ ok: false, error: 'too_large' }, 413);
  const ct = request.headers.get('Content-Type') || '';
  if (!ct.startsWith('multipart/form-data')) return json({ ok: false, error: 'content_type' }, 415);

  const ip = clientIp(request);
  if (!(await hit(env, 'req-h', ip, 6, 3600)) || !(await hit(env, 'req-d', ip, 20, 86400))) {
    return json({ ok: false, error: 'rate' }, 429, { 'Retry-After': '3600' });
  }

  let form;
  try { form = await request.formData(); } catch (e) { return json({ ok: false, error: 'form' }, 400); }
  if (form.get('website')) return json({ ok: false, error: 'spam' }, 400);

  const lang = LANGS.includes(form.get('lang')) ? form.get('lang') : 'ar';
  const fields = {};
  const type = String(form.get('type') || '');
  if (!TYPE_KEYS.includes(type)) fields.type = 'invalid';
  const services = [...new Set(form.getAll('services').map(String))].filter((s) => SERVICE_KEYS.includes(s));
  if (!services.length) fields.services = 'required';
  const name = cleanLine(form.get('name'), 120);
  if (name.length < 2) fields.name = 'required';
  const phone = cleanLine(form.get('phone'), 40);
  if (!/^\+?\d{7,15}$/.test(phone.replace(/[\s()\-.]/g, ''))) fields.phone = 'invalid';
  const email = cleanLine(form.get('email'), 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fields.email = 'invalid';
  const location = cleanLine(form.get('location'), 160);
  const title = cleanLine(form.get('title'), 200);
  const details = cleanText(form.get('details'), 5000);
  if (details.length < 10) fields.details = 'required';
  const page = cleanLine(form.get('page'), 200).replace(/[^\w\-./]/g, '');
  const source = form.get('source') === 'dialog' ? 'dialog' : 'contact';
  const idem = /^[A-Za-z0-9-]{8,64}$/.test(String(form.get('idem') || '')) ? String(form.get('idem')) : null;

  // attachments
  const uploads = form.getAll('files').filter((f) => f && typeof f === 'object' && 'arrayBuffer' in f && f.size > 0);
  const checked = [];
  if (uploads.length > LIMITS.maxFiles) fields.files = FILE_MSG.count[lang];
  else {
    let total = 0;
    for (const f of uploads) {
      total += f.size;
      const r = await checkFile(f);
      if (r.error) { fields.files = FILE_MSG[r.error][lang] + ' (' + safeName(f.name) + ')'; break; }
      checked.push({ ...r, name: safeName(f.name) });
    }
    if (!fields.files && total > LIMITS.maxTotalBytes) fields.files = FILE_MSG.total[lang];
  }
  if (Object.keys(fields).length) return json({ ok: false, fields }, 422);

  if (!(await verifyTurnstile(env, String(form.get('cf-turnstile-response') || ''), ip))) {
    return json({ ok: false, error: 'challenge' }, 403);
  }

  // the same send arriving twice (a retry after a lost answer) gets the same reference
  if (idem) {
    const prev = await env.DB.prepare('SELECT ref FROM requests WHERE idem = ?1').bind(idem).first();
    if (prev) return json({ ok: true, ref: prev.ref }, 201);
  }

  const year = baghdadYear();
  const counter = await env.DB.prepare(
    "INSERT INTO counters (name, value) VALUES (?1, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value"
  ).bind('request-' + year).first();
  const ref = 'AB-' + year + '-' + String(counter.value).padStart(4, '0');
  const now = nowIso();

  // files first, into the private bucket; if the database write then fails, they are removed again
  const stored = [];
  try {
    for (const f of checked) {
      const key = 'requests/' + ref + '/' + crypto.randomUUID() + '.' + f.ext;
      await env.FILES.put(key, f.bytes, { httpMetadata: { contentType: f.type }, customMetadata: { ref, name: f.name } });
      stored.push({ key, name: f.name, type: f.type, size: f.bytes.byteLength });
    }
    const ins = await env.DB.prepare(
      `INSERT INTO requests (ref, idem, created_at, updated_at, type, services, name, phone, email, location, title, details, lang, page, source, file_count)
       VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) RETURNING id`
    ).bind(ref, idem, now, type, JSON.stringify(services), name, phone, email, location, title, details, lang, page, source, stored.length).first();
    if (stored.length) {
      await env.DB.batch(stored.map((s) => env.DB.prepare(
        'INSERT INTO request_files (request_id, r2_key, name, type, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
      ).bind(ins.id, s.key, s.name, s.type, s.size, now)));
    }
  } catch (e) {
    // a parallel retry with the same idempotency key won the race: answer with its reference
    if (idem && /UNIQUE/i.test(String(e && e.message))) {
      await Promise.all(stored.map((s) => env.FILES.delete(s.key)));
      const prev = await env.DB.prepare('SELECT ref FROM requests WHERE idem = ?1').bind(idem).first();
      if (prev) return json({ ok: true, ref: prev.ref }, 201);
    }
    await Promise.all(stored.map((s) => env.FILES.delete(s.key).catch(() => {})));
    await env.DB.prepare('DELETE FROM requests WHERE ref = ?1').bind(ref).run().catch(() => {});
    console.error('request not saved', ref, e && e.message);
    return json({ ok: false, error: 'storage' }, 500);
  }
  // after the answer, and without a part in it
  ctx.waitUntil(sendToHq(env, { ref, type, services, name, phone, email, location, title, details }).catch((e) => console.error('hq intake', ref, e && e.name)));
  return json({ ok: true, ref }, 201);
}
