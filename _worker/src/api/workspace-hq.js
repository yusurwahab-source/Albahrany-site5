// /api/workspace/hq/* — the workspace's door to the company brain (ALBAHRANY AI HQ, `_hq/`), a separate
// Worker with its own database. This file only carries requests: it holds no rule, no memory and no AI.
//
// Identity: the caller's own Access token (already verified by index.js) is passed on, and the brain
// verifies it again and decides who the person is and what they may see. There is no shared password.
// Without the service binding HQ (production until the owner approves it) the feature stays hidden.
import { json } from '../lib/util.js';
import { accessToken } from '../lib/auth.js';
import { transcribeRecording } from '../lib/transcribe.js';
import { inspectAudio } from '../lib/audio.js';
import { safeName } from '../lib/files.js';

const MAX_ATTACHMENT = 25 * 1024 * 1024, MAX_BODY = 1024 * 1024;
const MAX_VOICE = 1024 * 1024, MAX_VOICE_MS = 61000;
const ID = '([A-Za-z0-9_-]{1,80})';

// the only requests that are passed on: [method, workspace path, path on the brain]
const ROUTES = [
  ['POST', /^chat$/, () => '/api/chat'],
  ['POST', /^attachments$/, () => '/api/chat/attachments'],
  ['GET', /^conversations$/, () => '/api/chat/conversations'],
  ['GET', new RegExp('^conversations/' + ID + '/messages$'), (m) => '/api/chat/conversations/' + m[1] + '/messages'],
  ['GET', /^summary$/, () => '/api/workspace/summary'],
  ['POST', new RegExp('^approvals/' + ID + '$'), (m) => '/api/workspace/approvals/' + m[1]],
  ['POST', new RegExp('^jobs/' + ID + '/cancel$'), (m) => '/api/jobs/' + m[1] + '/cancel'],
  ['GET', new RegExp('^jobs/' + ID + '$'), (m) => '/api/jobs/' + m[1]],
  ['GET', new RegExp('^files/job/' + ID + '$'), (m) => '/api/jobs/files/' + m[1]],
  ['GET', /^research$/, () => '/api/research'],
  ['GET', new RegExp('^research/' + ID + '$'), (m) => '/api/research/' + m[1]],
  ['GET', /^roles$/, () => '/api/workspace/roles'],
  ['GET', new RegExp('^roles/' + ID + '$'), (m) => '/api/workspace/roles/' + m[1]],
  ['POST', new RegExp('^roles/' + ID + '$'), (m) => '/api/workspace/roles/' + m[1]],
  ['GET', /^system$/, () => '/api/workspace/system'],
  ['GET', /^skills$/, () => '/api/skills'],
  ['GET', /^settings$/, () => '/api/workspace/settings'],
  ['POST', /^settings$/, () => '/api/workspace/settings'],
  ['GET', new RegExp('^files/' + ID + '$'), (m) => '/api/documents/versions/' + m[1] + '/file'],
  ['POST', new RegExp('^tasks/' + ID + '/updates$'), (m) => '/api/tasks/' + m[1] + '/updates'],
];
/** Dictation is switched off (owner decision D-049) unless the site sets HQ_DICTATION to "1". */
const dictation = (env) => env.HQ_DICTATION === '1';
const bad = (error, status) => json({ ok: false, error }, status);

export async function handleHq(request, env, user, path) {
  if (!path.startsWith('hq/')) return null;
  const sub = path.slice(3);
  const on = !!hqFetcher(env);
  if (sub === 'me' && request.method === 'GET') {
    if (!on) return json({ ok: true, available: false });
    const res = await call(request, env, '/api/me');
    if (!res) return bad('hq_unavailable', 502);
    if (res.status === 401) return json({ ok: true, available: false });
    if (!res.ok) return bad('hq_unavailable', 502);
    const me = await res.json();
    return json({ ok: true, available: true, name: me.name, role: me.role, dictation: dictation(env) });
  }
  if (!on) return bad('hq_off', 404);
  if (sub === 'voice' && request.method === 'POST') return dictation(env) ? voice(request, env, user) : bad('stt_off', 404);

  for (const [method, pattern, target] of ROUTES) {
    const m = method === request.method && sub.match(pattern);
    if (!m) continue;
    if (request.body) {
      // the brain reads a body whole, so its size is known and limited before anything is passed on
      const size = request.headers.get('Content-Length');
      if (size === null) return bad('no_size', 411);
      if (Number(size) > (sub === 'attachments' ? MAX_ATTACHMENT : MAX_BODY)) return bad('hq_file_size', 413);
    }
    const search = sub === 'attachments' ? '?name=' + encodeURIComponent(new URL(request.url).searchParams.get('name') || 'file') : '';
    const res = await call(request, env, target(m) + search);
    if (!res) return bad('hq_unavailable', 502);
    return sub.startsWith('files/') && res.ok ? file(res) : answer(res);
  }
  return bad('not_found', 404);
}

function hqFetcher(env) {
  if (env.HQ) return (url, init) => env.HQ.fetch(url, init);
  // the local test environment may point at a stand-in server instead of the service binding
  if (env.ENVIRONMENT === 'test' && env.HQ_TEST_URL) return (url, init) => fetch(env.HQ_TEST_URL + url.slice('https://hq.internal'.length), init);
  return null;
}

/** Passes the request on with the caller's token and nothing else of theirs; null when the brain cannot be reached. */
async function call(request, env, target) {
  const headers = { 'Cf-Access-Jwt-Assertion': accessToken(request), Accept: 'application/json' };
  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET') {
    headers['Content-Type'] = request.headers.get('Content-Type') || 'application/octet-stream';
    init.body = request.body;
  }
  try { return await hqFetcher(env)('https://hq.internal' + target, init); } catch (e) {
    console.error('hq', target.split('?')[0], e && String(e.message).slice(0, 120));
    return null;
  }
}

async function answer(res) {
  const d = await res.json().catch(() => null);
  if (res.ok && d) return json({ ...d, ok: true }, res.status);
  // 401 here means "not a user of the brain"; the workspace session itself is fine
  if (res.status === 401) return bad('hq_no_access', 403);
  return bad((d && typeof d.error === 'string' && d.error) || 'hq_unavailable', res.status >= 400 && res.status < 500 ? res.status : 502);
}

function file(res) {
  // a name may come from a sandbox or a sender: direction marks could make "x.exe" read as "x.pdf"
  let name = 'file';
  try { name = safeName(decodeURIComponent((res.headers.get('Content-Disposition') || '').split("filename*=UTF-8''")[1] || 'file')); } catch (e) { /* not a name we can read */ }
  return new Response(res.body, { headers: {
    'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  } });
}

/** A recording dictated to the brain -> its text, for the person to check before sending. Nothing is stored. */
async function voice(request, env, user) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_VOICE) return bad('voice_size', 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_VOICE) return bad('voice_size', 413);
  const info = inspectAudio(bytes);
  if (!info) return bad('voice_format', 415);
  const ms = info.ms || Math.min(MAX_VOICE_MS, Number(new URL(request.url).searchParams.get('ms')) || 60000);
  if (ms > MAX_VOICE_MS) return bad('voice_long', 413);
  const r = await transcribeRecording(env, { bytes, type: info.type, ms, actor: user.email });
  return r.error ? bad(r.error, r.status) : json({ ok: true, text: r.text, uncertain: r.uncertain });
}
