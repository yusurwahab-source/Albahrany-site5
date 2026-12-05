// /api/admin/* — the dashboard's API. index.js has already verified the Cloudflare Access token
// (user.email) before any of this runs. Changes also need the X-AB-Admin header and a same-site
// Origin, so another site cannot make a logged-in browser change anything (CSRF).
import { json, nowIso, cleanLine, cleanText, slugify, validSlug } from '../lib/util.js';
import { sanitizeHtml, htmlToText } from '../lib/sanitize.js';
import { checkFile, imageSize, safeName, IMAGE_KINDS } from '../lib/files.js';
import { SERVICES, LANGS } from '../generated/site.js';
import { purgeRelatedCache } from '../lib/related-cache.js';

const STATUSES = ['new', 'review', 'progress', 'done', 'archived'];
const SERVICE_KEYS = SERVICES.map((s) => s.key);
const PAGE = 25;

async function audit(env, actor, action, target, detail = '') {
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(nowIso(), actor, action, String(target), String(detail).slice(0, 500)).run();
}

async function body(request) {
  try { return await request.json(); } catch (e) { return null; }
}

export function csrfOk(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  if (request.headers.get('X-AB-Admin') !== '1') return false;
  const origin = request.headers.get('Origin');
  if (origin) { try { if (new URL(origin).host !== new URL(request.url).host) return false; } catch (e) { return false; } }
  return true;
}

export async function handleAdminApi(request, env, user, path) {
  if (!csrfOk(request)) return json({ ok: false, error: 'csrf' }, 403);
  const res = await route(request, env, user, path);
  // any change to the articles: drop the cached "related articles" blocks so the public pages follow at once
  if (request.method !== 'GET' && request.method !== 'HEAD' && /^posts(\/|$)/.test(path) && res.ok) await purgeRelatedCache();
  return res;
}

async function route(request, env, user, path) {
  const m = request.method;
  let r;
  if (path === 'me' && m === 'GET') return json({ ok: true, email: user.email });
  if (path === 'summary' && m === 'GET') return summary(env);
  if (path === 'requests' && m === 'GET') return listRequests(env, new URL(request.url).searchParams);
  if ((r = path.match(/^requests\/(\d+)$/))) {
    if (m === 'GET') return getRequest(env, +r[1], user);
    if (m === 'PATCH') return patchRequest(env, +r[1], await body(request), user);
  }
  if ((r = path.match(/^requests\/(\d+)\/notes$/)) && m === 'POST') return addNote(env, +r[1], await body(request), user);
  if ((r = path.match(/^files\/(\d+)$/)) && m === 'GET') return downloadFile(env, +r[1], user);

  if (path === 'categories' && m === 'GET') return listCategories(env);
  if (path === 'categories' && m === 'POST') return saveCategory(env, null, await body(request), user);
  if ((r = path.match(/^categories\/(\d+)$/))) {
    if (m === 'PUT') return saveCategory(env, +r[1], await body(request), user);
    if (m === 'DELETE') return deleteCategory(env, +r[1], user);
  }
  if (path === 'posts' && m === 'GET') return listPosts(env);
  if (path === 'posts' && m === 'POST') return savePost(env, null, await body(request), user);
  if ((r = path.match(/^posts\/(\d+)$/))) {
    if (m === 'GET') return getPost(env, +r[1]);
    if (m === 'PUT') return savePost(env, +r[1], await body(request), user);
    if (m === 'DELETE') return deletePost(env, +r[1], new URL(request.url).searchParams.get('confirm'), user);
  }
  if ((r = path.match(/^posts\/(\d+)\/(ar|en|ku)\/(publish|unpublish)$/)) && m === 'POST') {
    return setPublished(env, +r[1], r[2], r[3] === 'publish', await body(request), user);
  }
  if ((r = path.match(/^posts\/(\d+)\/(ar|en|ku)$/)) && m === 'DELETE') return deleteTranslation(env, +r[1], r[2], user);
  if (path === 'media' && m === 'GET') return listMedia(env);
  if (path === 'media' && m === 'POST') return uploadMedia(request, env, user);
  if (path === 'sanitize' && m === 'POST') {
    const b = await body(request);
    return json({ ok: true, html: await sanitizeHtml(b && b.html) });
  }
  return json({ ok: false, error: 'not_found' }, 404);
}

// ------------------------------------------------------------------ requests
async function summary(env) {
  const rows = await env.DB.prepare('SELECT status, COUNT(*) n, SUM(read_at IS NULL) unread FROM requests GROUP BY status').all();
  const out = { total: 0, unread: 0, by: {} };
  for (const r of rows.results) { out.by[r.status] = r.n; out.total += r.n; out.unread += r.unread || 0; }
  return json({ ok: true, ...out });
}

async function listRequests(env, q) {
  const where = [], args = [];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '?' + args.length)); };
  const status = q.get('status');
  if (status && STATUSES.includes(status)) add('status = ?', status);
  else if (status !== 'all') where.push("status != 'archived'");
  if (q.get('type')) add('type = ?', q.get('type'));
  if (q.get('service') && SERVICE_KEYS.includes(q.get('service'))) add("EXISTS (SELECT 1 FROM json_each(requests.services) WHERE value = ?)", q.get('service'));
  if (q.get('unread') === '1') where.push('read_at IS NULL');
  const text = cleanLine(q.get('q'), 100);
  if (text) {
    const like = '%' + text.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    args.push(like);
    const i = '?' + args.length;
    where.push(`(ref LIKE ${i} ESCAPE '\\' OR name LIKE ${i} ESCAPE '\\' OR phone LIKE ${i} ESCAPE '\\' OR email LIKE ${i} ESCAPE '\\' OR title LIKE ${i} ESCAPE '\\' OR details LIKE ${i} ESCAPE '\\' OR location LIKE ${i} ESCAPE '\\')`);
  }
  const page = Math.max(1, Math.min(1000, parseInt(q.get('page') || '1', 10) || 1));
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = await env.DB.prepare(`SELECT COUNT(*) n FROM requests ${w}`).bind(...args).first();
  const rows = await env.DB.prepare(
    `SELECT id, ref, created_at, type, services, name, phone, title, location, status, read_at IS NULL AS unread, file_count, lang, page
     FROM requests ${w} ORDER BY created_at DESC, id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`
  ).bind(...args).all();
  return json({ ok: true, total: total.n, page, pages: Math.max(1, Math.ceil(total.n / PAGE)),
    items: rows.results.map((r) => ({ ...r, services: JSON.parse(r.services || '[]'), unread: !!r.unread })) });
}

async function getRequest(env, id, user) {
  const r = await env.DB.prepare('SELECT * FROM requests WHERE id = ?1').bind(id).first();
  if (!r) return json({ ok: false, error: 'not_found' }, 404);
  if (!r.read_at) await env.DB.prepare('UPDATE requests SET read_at = ?1 WHERE id = ?2 AND read_at IS NULL').bind(nowIso(), id).run();
  const files = await env.DB.prepare('SELECT id, name, type, size, created_at FROM request_files WHERE request_id = ?1 ORDER BY id').bind(id).all();
  const notes = await env.DB.prepare('SELECT id, author, body, created_at FROM request_notes WHERE request_id = ?1 ORDER BY id').bind(id).all();
  const history = await env.DB.prepare("SELECT at, actor, action, detail FROM audit_log WHERE target = ?1 ORDER BY id").bind('request:' + id).all();
  delete r.idem;
  return json({ ok: true, request: { ...r, services: JSON.parse(r.services || '[]') }, files: files.results, notes: notes.results, history: history.results });
}

async function patchRequest(env, id, b, user) {
  if (!b) return json({ ok: false, error: 'body' }, 400);
  const r = await env.DB.prepare('SELECT status FROM requests WHERE id = ?1').bind(id).first();
  if (!r) return json({ ok: false, error: 'not_found' }, 404);
  const now = nowIso();
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return json({ ok: false, error: 'status' }, 400);
    if (b.status !== r.status) {
      await env.DB.prepare('UPDATE requests SET status = ?1, updated_at = ?2 WHERE id = ?3').bind(b.status, now, id).run();
      await audit(env, user.email, 'status', 'request:' + id, r.status + ' → ' + b.status);
    }
  }
  if (b.unread === true) await env.DB.prepare('UPDATE requests SET read_at = NULL WHERE id = ?1').bind(id).run();
  return json({ ok: true });
}

async function addNote(env, id, b, user) {
  const text = cleanText(b && b.body, 4000);
  if (!text) return json({ ok: false, error: 'empty' }, 400);
  const r = await env.DB.prepare('SELECT id FROM requests WHERE id = ?1').bind(id).first();
  if (!r) return json({ ok: false, error: 'not_found' }, 404);
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO request_notes (request_id, author, body, created_at) VALUES (?1, ?2, ?3, ?4)').bind(id, user.email, text, now),
    env.DB.prepare('UPDATE requests SET updated_at = ?1 WHERE id = ?2').bind(now, id),
  ]);
  await audit(env, user.email, 'note', 'request:' + id);
  return json({ ok: true });
}

async function downloadFile(env, id, user) {
  const f = await env.DB.prepare('SELECT * FROM request_files WHERE id = ?1').bind(id).first();
  if (!f) return json({ ok: false, error: 'not_found' }, 404);
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) return json({ ok: false, error: 'missing' }, 404);
  await audit(env, user.email, 'download', 'request:' + f.request_id, f.name);
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Length': String(f.size),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
}

// ------------------------------------------------------------------ categories
async function listCategories(env) {
  const rows = await env.DB.prepare('SELECT c.*, (SELECT COUNT(*) FROM posts p WHERE p.category_id = c.id) posts FROM categories c ORDER BY sort, id').all();
  return json({ ok: true, items: rows.results });
}
async function saveCategory(env, id, b, user) {
  if (!b) return json({ ok: false, error: 'body' }, 400);
  const name_ar = cleanLine(b.name_ar, 80), name_en = cleanLine(b.name_en, 80), name_ku = cleanLine(b.name_ku, 80);
  const slug = cleanLine(b.slug, 60).toLowerCase() || slugify(name_en);
  if (!name_ar || !validSlug(slug) || !/^[a-z0-9-]+$/.test(slug)) return json({ ok: false, error: 'invalid' }, 422);
  const sort = parseInt(b.sort, 10) || 0;
  try {
    if (id) await env.DB.prepare('UPDATE categories SET slug=?1, name_ar=?2, name_en=?3, name_ku=?4, sort=?5 WHERE id=?6').bind(slug, name_ar, name_en, name_ku, sort, id).run();
    else await env.DB.prepare('INSERT INTO categories (slug, name_ar, name_en, name_ku, sort) VALUES (?1,?2,?3,?4,?5)').bind(slug, name_ar, name_en, name_ku, sort).run();
  } catch (e) { return json({ ok: false, error: 'slug_taken' }, 409); }
  await audit(env, user.email, id ? 'category_edit' : 'category_add', 'category:' + slug);
  return json({ ok: true });
}
async function deleteCategory(env, id, user) {
  const n = await env.DB.prepare('SELECT COUNT(*) n FROM posts WHERE category_id = ?1').bind(id).first();
  if (n.n) return json({ ok: false, error: 'in_use' }, 409);
  await env.DB.prepare('DELETE FROM categories WHERE id = ?1').bind(id).run();
  await audit(env, user.email, 'category_delete', 'category:' + id);
  return json({ ok: true });
}

// ------------------------------------------------------------------ posts
async function listPosts(env) {
  const posts = await env.DB.prepare('SELECT p.id, p.category_id, p.services, p.cover_key, p.updated_at, c.name_ar category FROM posts p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.updated_at DESC').all();
  const tr = await env.DB.prepare('SELECT post_id, lang, slug, title, status, published_at, updated_at FROM post_translations').all();
  const by = {};
  for (const t of tr.results) (by[t.post_id] = by[t.post_id] || {})[t.lang] = t;
  return json({ ok: true, now: nowIso(), items: posts.results.map((p) => ({ ...p, services: JSON.parse(p.services || '[]'), translations: by[p.id] || {} })) });
}

async function getPost(env, id) {
  const p = await env.DB.prepare('SELECT * FROM posts WHERE id = ?1').bind(id).first();
  if (!p) return json({ ok: false, error: 'not_found' }, 404);
  const tr = await env.DB.prepare('SELECT * FROM post_translations WHERE post_id = ?1').bind(id).all();
  const translations = {};
  for (const t of tr.results) translations[t.lang] = t;
  return json({ ok: true, now: nowIso(), post: { ...p, services: JSON.parse(p.services || '[]'), translations } });
}

/** Body: { category_id, services, cover_key, review_notes, translations: { ar: {slug,title,excerpt,body_html,seo_title,seo_description,cover_alt}, ... } } */
async function savePost(env, id, b, user) {
  if (!b || typeof b !== 'object') return json({ ok: false, error: 'body' }, 400);
  const now = nowIso();
  const services = (Array.isArray(b.services) ? b.services : []).filter((s) => SERVICE_KEYS.includes(s));
  const category_id = b.category_id ? parseInt(b.category_id, 10) : null;
  if (category_id) {
    const c = await env.DB.prepare('SELECT id FROM categories WHERE id = ?1').bind(category_id).first();
    if (!c) return json({ ok: false, error: 'category' }, 422);
  }
  let cover_key = b.cover_key ? String(b.cover_key) : null;
  if (cover_key) {
    const mm = await env.DB.prepare('SELECT id FROM media WHERE r2_key = ?1').bind(cover_key).first();
    if (!mm) return json({ ok: false, error: 'cover' }, 422);
  }
  const review_notes = cleanText(b.review_notes, 4000);

  // clean every translation first; refuse the whole save if one is wrong
  const trs = {};
  const errors = {};
  for (const lang of LANGS) {
    const t = b.translations && b.translations[lang];
    if (!t) continue;
    const title = cleanLine(t.title, 160);
    const bodyHtml = await sanitizeHtml(t.body_html);
    if (!title && !htmlToText(bodyHtml)) continue; // an empty language is simply not stored
    let slug = cleanLine(t.slug, 80).toLowerCase() || slugify(title);
    slug = slug.replace(/\s+/g, '-');
    const e = [];
    if (!title) e.push('title');
    if (!validSlug(slug)) e.push('slug');
    if (e.length) { errors[lang] = e; continue; }
    trs[lang] = {
      slug, title, body_html: bodyHtml,
      excerpt: cleanText(t.excerpt, 400),
      seo_title: cleanLine(t.seo_title, 80),
      seo_description: cleanLine(t.seo_description, 200),
      cover_alt: cleanLine(t.cover_alt, 200),
    };
  }
  if (Object.keys(errors).length) return json({ ok: false, error: 'invalid', fields: errors }, 422);
  if (!Object.keys(trs).length) return json({ ok: false, error: 'empty' }, 422);
  for (const [lang, t] of Object.entries(trs)) {
    const clash = await env.DB.prepare('SELECT post_id FROM post_translations WHERE lang = ?1 AND slug = ?2 AND post_id != ?3').bind(lang, t.slug, id || 0).first();
    if (clash) return json({ ok: false, error: 'slug_taken', fields: { [lang]: ['slug'] } }, 409);
  }

  if (id) {
    const p = await env.DB.prepare('SELECT id FROM posts WHERE id = ?1').bind(id).first();
    if (!p) return json({ ok: false, error: 'not_found' }, 404);
    await env.DB.prepare('UPDATE posts SET category_id=?1, services=?2, cover_key=?3, review_notes=?4, updated_at=?5 WHERE id=?6')
      .bind(category_id, JSON.stringify(services), cover_key, review_notes, now, id).run();
  } else {
    const ins = await env.DB.prepare('INSERT INTO posts (category_id, services, cover_key, review_notes, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?5) RETURNING id')
      .bind(category_id, JSON.stringify(services), cover_key, review_notes, now).first();
    id = ins.id;
  }
  const stmts = Object.entries(trs).map(([lang, t]) => env.DB.prepare(
    `INSERT INTO post_translations (post_id, lang, slug, title, excerpt, body_html, seo_title, seo_description, cover_alt, updated_at)
     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
     ON CONFLICT(post_id, lang) DO UPDATE SET slug=excluded.slug, title=excluded.title, excerpt=excluded.excerpt, body_html=excluded.body_html,
       seo_title=excluded.seo_title, seo_description=excluded.seo_description, cover_alt=excluded.cover_alt, updated_at=excluded.updated_at`
  ).bind(id, lang, t.slug, t.title, t.excerpt, t.body_html, t.seo_title, t.seo_description, t.cover_alt, now));
  await env.DB.batch(stmts);
  await audit(env, user.email, 'post_save', 'post:' + id, Object.keys(trs).join(','));
  return getPost(env, id);
}

async function setPublished(env, id, lang, publish, b, user) {
  const t = await env.DB.prepare('SELECT id, title, body_html, published_at FROM post_translations WHERE post_id = ?1 AND lang = ?2').bind(id, lang).first();
  if (!t) return json({ ok: false, error: 'not_found' }, 404);
  const now = nowIso();
  if (publish) {
    if (!htmlToText(t.body_html)) return json({ ok: false, error: 'empty_body' }, 422);
    let at = now;
    if (b && b.at) {
      const d = new Date(b.at);
      if (isNaN(d)) return json({ ok: false, error: 'date' }, 422);
      at = d.toISOString();
    }
    await env.DB.prepare("UPDATE post_translations SET status='published', published_at=?1, updated_at=?2 WHERE id=?3").bind(at, now, t.id).run();
    await audit(env, user.email, at > now ? 'post_schedule' : 'post_publish', 'post:' + id, lang + ' ' + at);
  } else {
    await env.DB.prepare("UPDATE post_translations SET status='draft', updated_at=?1 WHERE id=?2").bind(now, t.id).run();
    await audit(env, user.email, 'post_unpublish', 'post:' + id, lang);
  }
  return getPost(env, id);
}

async function deleteTranslation(env, id, lang, user) {
  await env.DB.prepare('DELETE FROM post_translations WHERE post_id = ?1 AND lang = ?2').bind(id, lang).run();
  await audit(env, user.email, 'post_delete_lang', 'post:' + id, lang);
  return getPost(env, id);
}

async function deletePost(env, id, confirm, user) {
  if (confirm !== String(id)) return json({ ok: false, error: 'confirm' }, 400);
  const p = await env.DB.prepare('SELECT id FROM posts WHERE id = ?1').bind(id).first();
  if (!p) return json({ ok: false, error: 'not_found' }, 404);
  const titles = await env.DB.prepare('SELECT lang, title FROM post_translations WHERE post_id = ?1').bind(id).all();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM post_translations WHERE post_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM posts WHERE id = ?1').bind(id),
  ]);
  await audit(env, user.email, 'post_delete', 'post:' + id, titles.results.map((t) => t.lang + ': ' + t.title).join(' | '));
  return json({ ok: true });
}

// ------------------------------------------------------------------ media (public images for articles)
async function listMedia(env) {
  const rows = await env.DB.prepare('SELECT id, r2_key, name, type, size, width, height, alt_ar, alt_en, alt_ku, created_at FROM media ORDER BY id DESC LIMIT 200').all();
  return json({ ok: true, items: rows.results.map((r) => ({ ...r, url: '/media/' + r.r2_key })) });
}

async function uploadMedia(request, env, user) {
  let form;
  try { form = await request.formData(); } catch (e) { return json({ ok: false, error: 'form' }, 400); }
  const f = form.get('file');
  if (!f || typeof f !== 'object') return json({ ok: false, error: 'file' }, 400);
  const r = await checkFile(f, IMAGE_KINDS);
  if (r.error) return json({ ok: false, error: r.error }, 422);
  const size = imageSize(r.bytes);
  const key = new Date().toISOString().slice(0, 7) + '/' + crypto.randomUUID().slice(0, 12) + '.' + (r.ext === 'jpeg' ? 'jpg' : r.ext);
  await env.MEDIA.put(key, r.bytes, { httpMetadata: { contentType: r.type, cacheControl: 'public, max-age=31536000, immutable' } });
  const alt = (k) => cleanLine(form.get(k), 200);
  await env.DB.prepare('INSERT INTO media (r2_key, name, type, size, width, height, alt_ar, alt_en, alt_ku, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)')
    .bind(key, safeName(f.name), r.type, r.bytes.byteLength, size ? size.w : null, size ? size.h : null, alt('alt_ar'), alt('alt_en'), alt('alt_ku'), nowIso()).run();
  await audit(env, user.email, 'media_upload', 'media:' + key, safeName(f.name));
  return json({ ok: true, key, url: '/media/' + key, width: size && size.w, height: size && size.h }, 201);
}
