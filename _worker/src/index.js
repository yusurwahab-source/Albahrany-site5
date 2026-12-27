// Albahrany Group website worker.
// Static pages, styles and images come from the repository (the ASSETS binding). This worker adds:
//   /api/requests            the public request form (D1 + private R2 bucket)
//   /admin/, /api/admin/*    the dashboard, only after the Cloudflare Access token is verified here
//   /workspace/, /api/workspace/*   the staff file workspace (its own Access application, verified here),
//                            with its AI assistant (/api/workspace/ai...; daily report on a schedule)
//   /blog/, /en/blog/, /ku/blog/   articles rendered from D1
//   /media/*                 article images (public R2 bucket)
//   /sitemap.xml             static pages + published articles
// and puts related articles into the service pages.
import { STATIC_URLS, PREFIX, LANGS, SERVICES, CSP } from './generated/site.js';
import { json, text, redirect, SECURITY_HEADERS } from './lib/util.js';
import { verifyAccess, verifyWorkspace } from './lib/auth.js';
import { relatedCacheKey, RELATED_TTL } from './lib/related-cache.js';
import { createRequest } from './api/requests.js';
import { handleAdminApi } from './api/admin.js';
import { handleWorkspaceApi } from './api/workspace.js';
import { runScheduled } from './api/workspace-ai.js';
import { runReminders } from './api/workspace-agenda.js';
import { runScheduledSync } from './api/workspace-memory.js';

const DAILY_CRON = '0 3 * * *';
import { renderList, findPost, renderPost, relatedForService, sitemap, htmlHeaders } from './blog/render.js';
import { ADMIN_FILES, WORKSPACE_FILES } from './generated/admin-assets.js';

const CANONICAL_HOST = 'albahranygroup.com';
const SERVICE_BY_PAGE = Object.fromEntries(SERVICES.filter((s) => s.page).map((s) => [s.page, s.key]));
const LANG_PREFIX = Object.fromEntries(LANGS.map((l) => [PREFIX[l].replace(/\/$/, ''), l])); // "" -> ar, "en" -> en, "ku" -> ku

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      console.error('unhandled', e && e.stack);
      return json({ ok: false, error: 'server' }, 500);
    }
  },
  // wrangler.jsonc "triggers": once a day (06:00 Baghdad), the workspace assistant's tidy-up and daily
  // report; every five minutes, agenda reminders to phones that turned notifications on
  async scheduled(controller, env, ctx) {
    if (controller.cron === DAILY_CRON) ctx.waitUntil(runScheduled(env).catch((e) => console.error('scheduled', e && e.stack)));
    else ctx.waitUntil(fiveMinutes(env, new Date(controller.scheduledTime || Date.now()).toISOString()));
  },
};

// Every five minutes: agenda reminders, then the memory mirror to GitHub (about 8 subrequests). The
// mirror waits for the next run when reminders went out, so the two stay inside the Free plan's
// subrequest limit.
async function fiveMinutes(env, t) {
  let sent = null;
  try { sent = await runReminders(env, t); } catch (e) { console.error('reminders', e && e.stack); return; } // pushes may have gone out
  if (sent && sent.reminders) return;
  try { await runScheduledSync(env); } catch (e) { console.error('memory sync', e && e.stack); }
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  // one address for the site: www and plain http go to https://albahranygroup.com
  if (env.ENVIRONMENT === 'production' && url.hostname === 'www.' + CANONICAL_HOST) {
    url.hostname = CANONICAL_HOST;
    return redirect(url.toString(), 301);
  }

  // ---------------- API
  if (path === '/api/requests') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, { Allow: 'POST' });
    return createRequest(request, env, ctx);
  }
  if (path.startsWith('/api/admin/')) {
    const user = await verifyAccess(request, env);
    if (!user) return json({ ok: false, error: 'unauthorized' }, 401);
    return handleAdminApi(request, env, user, path.slice('/api/admin/'.length));
  }
  if (path.startsWith('/api/workspace/')) {
    const why = {};
    const user = await verifyWorkspace(request, env, why);
    if (!user) { logRefusal(request, why); return json({ ok: false, error: 'unauthorized' }, 401); }
    return handleWorkspaceApi(request, env, user, path.slice('/api/workspace/'.length), ctx);
  }
  if (path.startsWith('/api/')) return json({ ok: false, error: 'not_found' }, 404);

  // ---------------- dashboard
  if (path === '/admin') return redirect('/admin/', 302);
  if (path.startsWith('/admin/')) {
    const user = await verifyAccess(request, env);
    if (!user) return text('Unauthorized', 401, { 'Cache-Control': 'no-store' });
    return serveAdmin(request, env, user, path);
  }

  // ---------------- staff workspace
  if (path === '/workspace') return redirect('/workspace/', 302);
  if (path.startsWith('/workspace/')) {
    const why = {};
    const user = await verifyWorkspace(request, env, why);
    if (!user) {
      logRefusal(request, why);
      // a page, never a bare word on a white screen: the visitor is told what happened and what to do
      return new Response(SIGNIN_PROBLEM_HTML, { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...SECURITY_HEADERS,
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });
    }
    // the workspace page may use the microphone (voice messages in the project chat); nothing else may
    const name = path === '/workspace/' ? 'index.html' : path.slice('/workspace/'.length);
    // a mangled link (e.g. a Markdown link pasted into WhatsApp: /workspace/](https://…)) opened as a
    // page goes to the workspace home, not a bare "Not found" on a white screen
    if (!Object.prototype.hasOwnProperty.call(WORKSPACE_FILES, name) && request.method === 'GET'
      && (request.headers.get('Accept') || '').includes('text/html')) return new Response(null, { status: 302, headers: { Location: '/workspace/', 'Cache-Control': 'no-store' } });
    return servePacked(WORKSPACE_FILES, name,
      { 'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()' });
  }

  // ---------------- public media and sitemap
  if (path.startsWith('/media/')) return serveMedia(request, env, path.slice('/media/'.length));
  if (path === '/sitemap.xml') {
    const xml = await sitemap(env, STATIC_URLS);
    return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' } });
  }

  // ---------------- blog
  const blog = path.match(/^\/(?:(en|ku)\/)?blog(\/.*)?$/);
  if (blog) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return text('Method not allowed', 405, { Allow: 'GET, HEAD' });
    return blogRoute(request, env, blog[1] || 'ar', blog[2] || '', url);
  }

  // ---------------- static site
  return staticPage(request, env, ctx, url);
}

async function blogRoute(request, env, lang, rest, url) {
  if (rest === '') return redirect(url.pathname + '/' + url.search, 301);
  const pageNo = url.searchParams.has('page') ? parseInt(url.searchParams.get('page'), 10) : 1;
  if (!(pageNo >= 1) || pageNo > 500) return notFound(request, env);
  let html = null;
  let m;
  if (rest === '/') html = await renderList(env, lang, { pageNo });
  else if ((m = rest.match(/^\/category\/([^/]+)\/?$/))) {
    if (!rest.endsWith('/')) return redirect(url.pathname + '/', 301);
    html = await renderList(env, lang, { categorySlug: safeDecode(m[1]), pageNo });
  } else if ((m = rest.match(/^\/([^/]+)\/?$/))) {
    if (!rest.endsWith('/')) return redirect(url.pathname + '/', 301);
    const tr = await findPost(env, lang, safeDecode(m[1]));
    if (tr) html = await renderPost(env, tr);
  }
  if (!html) return notFound(request, env);
  return new Response(request.method === 'HEAD' ? null : html, { headers: htmlHeaders() });
}

function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return ''; } }

async function notFound(request, env) {
  const r = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
  return new Response(r.body, { status: 404, headers: { ...htmlHeaders('no-store') } });
}

async function serveMedia(request, env, key) {
  if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes('..')) return notFound(request, env);
  const obj = await env.MEDIA.get(key);
  if (!obj) return notFound(request, env);
  const type = obj.httpMetadata && obj.httpMetadata.contentType;
  if (!/^image\/(jpeg|png|webp)$/.test(type || '')) return notFound(request, env);
  return new Response(obj.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: obj.httpEtag, 'X-Content-Type-Options': 'nosniff' } });
}

// ---------------------------------------------------------------- static pages
const REDIRECTS = new Set(['about', 'after-sales', 'building-management', 'central-cooling', 'contact', 'elevators-escalators', 'energy-efficiency',
  'fire-protection', 'indoor-air-quality', 'projects', 'refrigeration', 'services', 'testing-balancing-commissioning', 'tri-generation']);

async function staticPage(request, env, ctx, url) {
  let path = url.pathname;
  // older addresses without ".html" (GitHub Pages answered them too)
  const m = path.match(/^\/(?:(en|ku)\/)?([a-z-]+)\/?$/);
  if (m && REDIRECTS.has(m[2])) return redirect('/' + (m[1] ? m[1] + '/' : '') + m[2] + '.html' + url.search, 301);
  if (path === '/index.html' || path === '/en/index.html' || path === '/ku/index.html') return redirect(path.replace(/index\.html$/, '') + url.search, 301);
  if (path === '/en' || path === '/ku') return redirect(path + '/' + url.search, 301);

  // the folder pages are stored as index.html
  const assetUrl = new URL(url);
  if (path === '/' || path === '/en/' || path === '/ku/') assetUrl.pathname = path + 'index.html';
  const res = await env.ASSETS.fetch(new Request(assetUrl, request));
  const type = res.headers.get('Content-Type') || '';
  if (!type.includes('text/html')) return res;

  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  headers.set('Content-Security-Policy', CSP);
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'public, max-age=300');
  let out = new Response(res.body, { status: res.status, headers });

  // related articles on the service pages
  const pm = path.match(/^\/(?:(en|ku)\/)?([a-z-]+\.html)$/);
  const service = pm && SERVICE_BY_PAGE[pm[2]];
  if (service && res.status === 200 && env.DB) {
    const lang = pm[1] || 'ar';
    let fragment = '';
    try { fragment = await cachedRelated(env, ctx, lang, service); } catch (e) { console.error('related', e && e.message); }
    if (fragment) {
      out = new HTMLRewriter().on('[data-related-posts]', {
        element(el) {
          el.removeAttribute('hidden');
          el.setAttribute('aria-labelledby', 'relatedPostsTitle');
          el.setInnerContent('<div class="wrap">' + fragment + '</div>', { html: true });
        },
      }).transform(out);
    }
  }
  return out;
}

async function cachedRelated(env, ctx, lang, service) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = relatedCacheKey(lang, service);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit.text();
  }
  const html = await relatedForService(env, lang, service);
  if (cache) ctx.waitUntil(cache.put(key, new Response(html, { headers: { 'Cache-Control': 'public, max-age=' + RELATED_TTL } })));
  return html;
}

// ---------------------------------------------------------------- dashboard files and previews
async function serveAdmin(request, env, user, path) {
  const noStore = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...SECURITY_HEADERS };
  const pv = path.match(/^\/admin\/preview\/(\d+)\/(ar|en|ku)\/?$/);
  if (pv) {
    const tr = await env.DB.prepare('SELECT t.*, p.category_id, p.services, p.cover_key FROM post_translations t JOIN posts p ON p.id = t.post_id WHERE t.post_id = ?1 AND t.lang = ?2')
      .bind(+pv[1], pv[2]).first();
    if (!tr) return text('Not found', 404, noStore);
    const html = await renderPost(env, tr, { preview: true });
    return new Response(html, { headers: { ...htmlHeaders('no-store'), 'X-Robots-Tag': 'noindex, nofollow' } });
  }
  return servePacked(ADMIN_FILES, path === '/admin/' ? 'index.html' : path.slice('/admin/'.length));
}

/** A dashboard or workspace file packed into the worker (served only after the Access check). */
// Why a workspace request was refused (which check, where the token came from, host, path); never
// the token or anything from it, so the log stays useful without holding sign-in data.
function logRefusal(request, why) {
  const u = new URL(request.url);
  console.warn('workspace-refused', JSON.stringify({ reason: why.reason || 'unknown', source: why.source || '', host: u.hostname, path: u.pathname }));
}

const SIGNIN_PROBLEM_HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>تعذّر الدخول — مساحة العمل</title>
<style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#F4F6F8;color:#0A1F31;line-height:1.7}
main{max-width:30rem;margin:12vh auto 0;padding:1.5rem;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(10,31,49,.08)}
h1{font-size:1.25rem;margin:0 0 .75rem}p{margin:0 0 1rem}a{display:inline-block;margin-block-start:.5rem;margin-inline-end:.5rem;padding:.6rem 1rem;border-radius:8px;background:#0A1F31;color:#fff;text-decoration:none}
a.light{background:#E3E8ED;color:#0A1F31}</style></head>
<body><main><h1>تعذّر التحقق من تسجيل الدخول</h1>
<p>وصلت إلى مساحة العمل، لكن جلسة الدخول غير صالحة أو انتهت. سجّل الخروج ثم ادخل من جديد بالبريد الإلكتروني نفسه.</p>
<p>إن تكرر ذلك، أرسل لقطة شاشة لهذه الصفحة إلى مسؤول مساحة العمل.</p>
<a href="/cdn-cgi/access/logout">تسجيل الخروج ثم الدخول من جديد</a><a class="light" href="/workspace/">إعادة المحاولة</a>
</main></body></html>`;

function servePacked(files, name, extra = {}) {
  const noStore = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...SECURITY_HEADERS, ...extra };
  const f = Object.prototype.hasOwnProperty.call(files, name) ? files[name] : null;
  if (!f) return text('Not found', 404, noStore);
  return new Response(f.body, { headers: { 'Content-Type': f.type, ...noStore, 'Content-Security-Policy': f.csp || "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'" } });
}
