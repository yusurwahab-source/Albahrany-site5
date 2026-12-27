// A stand-in for the company brain Worker: the real code of _hq/ (sign-in check, permissions, the
// workspace routes) over an in-memory database, plus a scripted conversation that follows the chat
// contract (_hq/docs/streams/brain.md), so no model is called. Invented data only.
import { createServer } from 'node:http';
import hq, { streamRoutes, websiteIntake } from '../../_hq/src/index.js';
import { json, newId, nowIso, HttpError } from '../../_hq/src/lib/util.js';
import { routes as chatRoutes } from '../../_hq/src/api/chat.js';
import { saveMemory } from '../../_hq/src/lib/memory.js';
import { createTask } from '../../_hq/src/lib/tasks.js';
import { startRole, finishRole, listRoles } from '../../_hq/src/lib/roles.js';
import { runtimes } from '../../_hq/src/lib/exec/runtimes.js';
import { checkResearch } from '../../_hq/src/lib/research/index.js';
import { RECORD, PAGES } from '../../_hq/test/unit/research.fixtures.mjs';
import { makeDb } from '../../_hq/test/helpers.mjs';
import { TEAM, WS_AUD, JWKS } from './helpers.mjs';

export async function startHq({ owner, staff }) {
  const db = makeDb();
  const files = new Map();
  const env = { ENVIRONMENT: 'test', ACCESS_TEST_JWKS: JWKS, ACCESS_TEAM_DOMAIN: TEAM, HQ_ACCESS_AUD: WS_AUD, HQ_DB: db,
    HQ_FILES: { get: async (k) => (files.has(k) ? { body: files.get(k), arrayBuffer: async () => new TextEncoder().encode(files.get(k)).buffer } : null) } };
  const at = nowIso();
  await db.prepare("INSERT INTO users (id, name, email, role, created_at) VALUES ('usr_owner','نور',?,'owner',?), ('usr_staff','سالم',?,'staff',?)").bind(owner, at, staff, at).run();
  const get = (id) => db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  const people = { owner: await get('usr_owner'), staff: await get('usr_staff') };
  await saveMemory(db, people.staff, { title: 'أيام استلام المواد', body: 'يستلم المخزن المواد من الأحد إلى الأربعاء.' });
  await createTask(db, people.owner, { title: 'مراجعة جدول الكميات', dueAt: '2026-01-05T09:00:00Z' });
  await db.prepare("INSERT INTO documents (id, title, current_version_id, created_at) VALUES ('doc_1','ملخص','ver_1',?)").bind(at).run();
  await db.prepare("INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, mime, created_at) VALUES ('ver_1','doc_1','docs/1','ملخص المشروع.pdf','x',2048,'application/pdf',?)").bind(at).run();
  files.set('docs/1', '%PDF-test');

  // a runtime that keeps working until it is asked to stop
  let stopped = false;
  runtimes.mock = { networks: ['none'], secrets: [], async stop() { stopped = true; }, async close() {}, async artifacts() { return []; },
    async poll(ref, cursor) { return { state: stopped ? 'ended' : 'running', progress: [], usd: 0.35, cursor }; } };
  await db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, network, budget_usd, usd, deadline_at, ref, role, created_at)
      VALUES ('job_1', 'usr_owner', 'دراسة مشروع تجريبي بالكامل', 'running', 'mock', 'claude-haiku-5-5', '{"mode":"none"}', 2, 0.35, '2030-01-01T00:00:00Z', '{"id":"r1"}', 'cost_estimator', ?)`).bind(at).run();
  await db.prepare("INSERT INTO exec_progress (job_id, at, text) VALUES ('job_1', ?, 'قرأ جدول الكميات')").bind(at).run();
  await db.prepare("INSERT INTO exec_artifacts (id, job_id, remote_id, name, r2_key, bytes, sha256, created_at) VALUES ('art_1', 'job_1', 'r1', 'دراسة.docx', 'docs/2', 9, 'y', ?)").bind(at).run();
  files.set('docs/2', 'DOCX-test');
  await startRole(db, 'project_manager', { taskRef: 'msg_1' });
  await finishRole(db, 'project_manager', { taskRef: 'msg_1' });
  // research that came back: one fact whose words are on its page, one whose words are not
  await db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, network, budget_usd, deadline_at, created_at, finished_at, skills)
      VALUES ('job_r', 'usr_owner', 'بحث تجريبي', 'done', 'mock', 'claude-haiku-5-5', '{"mode":"open"}', 2, '2030-01-01T00:00:00Z', ?, ?, '[{"name":"research","version":1}]')`).bind(at, at).run();
  await db.prepare("INSERT INTO exec_artifacts (id, job_id, remote_id, name, r2_key, bytes, sha256, created_at) VALUES ('art_r', 'job_r', 'r2', 'research.json', 'docs/r', 9, 'z', ?)").bind(at).run();
  files.set('docs/r', JSON.stringify(RECORD));
  await checkResearch(env, { fetcher: async (url) => new Response(url.includes('climate') ? '<p>Nothing about winter here.</p>' : PAGES[url], { headers: { 'Content-Type': 'text/html' } }) });
  const state = { chats: [], uploads: [], tokens: [], intake: [], intakeDown: false, fail: null, delay: 0, real: false, db };
  const conversations = new Map();
  const seen = new Map();
  const mine = (user, id) => { const c = conversations.get(id); if (!c || c.user !== user.id) throw new HttpError(404, 'not_found'); return c; };
  const chat = async (request, e, user) => {
    const b = await request.json();
    if (seen.has(b.externalMessageId)) return json({ ...seen.get(b.externalMessageId), duplicate: true });
    state.chats.push({ user: user.id, ...b });
    const c = b.conversationId ? mine(user, b.conversationId) : { id: newId('cnv'), user: user.id, title: b.text.slice(0, 40), created_at: nowIso(), items: [] };
    conversations.set(c.id, c);
    c.items.push({ id: newId('msg'), direction: 'in', text: b.text, attachments: b.attachments || [], sources: [], files: [], pending: [], created_at: nowIso() });
    const out = { id: newId('msg'), direction: 'out', text: 'فهمت طلبك: ' + b.text, role: b.role ? { name: b.role, title: (await listRoles(db, user)).find((r) => r.name === b.role).definition.title_ar } : null, attachments: [], sources: [], files: [], pending: [], created_at: nowIso() };
    if (/سجل/.test(b.text)) Object.assign(out, { text: 'هل أسجّل المشروع الآن؟', pending: [{ kind: 'confirmation', id: 'pnd_1', title: 'تسجيل المشروع فقط، بلا أي عمل عليه', options: ['نعم', 'لا'] }] });
    if (/كل التغييرات/.test(b.text)) { const title = 'أسوي هذه التغييرات؟ ' + Array.from({ length: 8 }, (_, i) => `${i + 1}. أسجل مهمة متابعة توريد المعدات للمشروع التجريبي وأربطها بالملف supplier-offer-revision-${i}.pdf`).join('، '); Object.assign(out, { text: title + ' (نعم / لا)', pending: [{ kind: 'confirmation', id: 'pnd_2', title, options: ['نعم', 'لا'] }] }); }
    if (/ملخص/.test(b.text)) Object.assign(out, { text: '## الخلاصة\n- المشروع في مرحلة التسعير.\n- ينقصه جدول الكميات.\n<img src=x onerror=window.__xss=1>', sources: [{ kind: 'document', id: 'doc_1', title: 'ملخص المشروع' }], files: [{ versionId: 'ver_1', name: 'ملخص المشروع.pdf' }] });
    c.items.push(out);
    c.last_at = nowIso();
    const res = { conversationId: c.id, messageId: out.id, reply: out.text, sources: out.sources, files: out.files, pending: out.pending, role: out.role, cost: { usd: 0 } };
    seen.set(b.externalMessageId, res);
    if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
    if (state.fail === 'lost') { state.fail = null; return new Response('gateway', { status: 502 }); } // done, but the answer never arrives
    return json(res);
  };
  // first match wins, so the script answers before the real conversation routes; state.real lets those answer
  const script = [
    { method: 'POST', pattern: /^\/api\/chat$/, handler: chat },
    { method: 'POST', pattern: /^\/api\/chat\/attachments$/, handler: async (request, e, user) => {
      const name = new URL(request.url).searchParams.get('name'), bytes = new Uint8Array(await request.arrayBuffer());
      const ref = { r2Key: 'inbox/' + user.id + '/' + newId('f'), name, mime: request.headers.get('Content-Type') };
      state.uploads.push({ ...ref, size: bytes.length });
      return json(ref, 201);
    } },
    { method: 'GET', pattern: /^\/api\/chat\/conversations$/, handler: async (request, e, user) => json({ results: [...conversations.values()].filter((c) => c.user === user.id).map(({ id, title, created_at, last_at }) => ({ id, channel: 'workspace', title, created_at, last_at })) }) },
    { method: 'GET', pattern: /^\/api\/chat\/conversations\/(\w+)\/messages$/, handler: async (request, e, user, m) => json({ results: mine(user, m[1]).items }) },
  ];
  for (const r of script) {
    const real = chatRoutes.find((x) => x.method === r.method && String(x.pattern) === String(r.pattern)).handler, scripted = r.handler;
    r.handler = (...a) => (state.real ? real : scripted)(...a);
  }
  streamRoutes.unshift(...script);

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      if (req.url === '/__intake/requests') { // the entrance of the service binding HQ_INTAKE
        const body = Buffer.concat(chunks).toString();
        state.intake.push(JSON.parse(body));
        const r = state.intakeDown ? new Response('down', { status: 503 }) : await websiteIntake.fetch(new Request('https://hq.internal/requests', { method: 'POST', body }), env);
        res.writeHead(r.status);
        return res.end(await r.text());
      }
      state.tokens.push(req.headers);
      const r = await hq.fetch(new Request('http://hq.test' + req.url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + server.address().port, state, close: () => { server.close(); server.closeAllConnections(); } };
}
