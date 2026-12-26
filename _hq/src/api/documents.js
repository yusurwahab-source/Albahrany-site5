// HTTP routes for documents. An upload is the raw file as the request body; one over 30 MB also needs sha256=.
import { json } from '../lib/util.js';
import { ingestFile, searchDocuments, currentVersion, openFile, listDocuments, correctDocument, reclassifyDocuments, storeOcr, rereadVersion, recordState, diffVersions, registerEntity, MAX_BYTES } from '../lib/documents/index.js';

const params = (request) => {
  const p = new URL(request.url).searchParams;
  const q = (name) => p.get(name) || null;
  q.number = (name, fallback) => { const n = parseInt(p.get(name), 10); return Number.isFinite(n) ? n : fallback; };
  return q;
};

async function upload(request, env, user) {
  const q = params(request);
  const size = Number(request.headers.get('Content-Length'));
  const body = size > MAX_BYTES ? { stream: request.body, size, sha256: q('sha256') } : { bytes: new Uint8Array(await request.arrayBuffer()) };
  return json(await ingestFile(env, user, {
    ...body, fileName: q('name'), sourcePath: q('path'), projectHint: q('project'),
    createProject: q('createProject') === '1', visibility: q('visibility'), modifiedAt: q('modifiedAt'),
  }), 201);
}
async function list(request, env, user) {
  const q = params(request);
  return json({ results: await listDocuments(env.HQ_DB, user, { project: q('project'), projectId: q('projectId'), kind: q('kind'), textStatus: q('status'), limit: q.number('limit', 100), offset: q.number('offset', 0) }) });
}
async function search(request, env, user) {
  const q = params(request);
  return json({ results: await searchDocuments(env.HQ_DB, user, q('q'), { projectId: q('projectId'), kind: q('kind'), includeOld: q('history') === '1', limit: q.number('limit', 10) }) });
}
async function current(request, env, user) {
  const q = params(request);
  return json({ result: await currentVersion(env.HQ_DB, user, { project: q('project'), projectId: q('projectId'), kind: q('kind'), state: q('state') }) });
}
async function differences(request, env, user, match) {
  return json(await diffVersions(env.HQ_DB, user, match[1], params(request)('with')));
}
// Whoever calls this is the person who confirms, so the source is never taken from the request.
async function setState(request, env, user, match) {
  const { state, at, evidence, withdraw } = await request.json().catch(() => ({}));
  return json(await recordState(env.HQ_DB, user, match[1], { state, at, evidence, withdraw: withdraw === true }));
}
async function download(request, env, user, match) {
  const f = await openFile(env, user, match[1]);
  const name = encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(f.object.body, { headers: {
    'Content-Type': f.mime, 'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
  } });
}
async function correct(request, env, user, match) {
  return json(await correctDocument(env.HQ_DB, user, match[1], await request.json().catch(() => ({}))));
}

async function reclassify(request, env, user) {
  return json(await reclassifyDocuments(env.HQ_DB, user, await request.json().catch(() => ({}))));
}

async function addOcr(request, env, user, match) {
  return json(await storeOcr(env.HQ_DB, user, match[1], await request.json().catch(() => ({}))));
}
async function reread(request, env, user, match) {
  return json(await rereadVersion(env, user, match[1]));
}

async function register(request, env, user) {
  return json(await registerEntity(env.HQ_DB, user, await request.json().catch(() => ({}))), 201);
}

export const routes = () => [
  { method: 'POST', pattern: /^\/api\/documents$/, handler: upload },
  { method: 'GET', pattern: /^\/api\/documents$/, handler: list },
  { method: 'GET', pattern: /^\/api\/documents\/search$/, handler: search },
  { method: 'GET', pattern: /^\/api\/documents\/current$/, handler: current },
  { method: 'GET', pattern: /^\/api\/documents\/versions\/(\w+)\/file$/, handler: download },
  { method: 'POST', pattern: /^\/api\/documents\/entities$/, handler: register },
  { method: 'POST', pattern: /^\/api\/documents\/versions\/(\w+)\/ocr$/, handler: addOcr },
  { method: 'POST', pattern: /^\/api\/documents\/versions\/(\w+)\/reread$/, handler: reread },
  { method: 'GET', pattern: /^\/api\/documents\/versions\/(\w+)\/differences$/, handler: differences },
  { method: 'POST', pattern: /^\/api\/documents\/versions\/(\w+)\/state$/, handler: setState },
  { method: 'POST', pattern: /^\/api\/documents\/reclassify$/, handler: reclassify },
  { method: 'POST', pattern: /^\/api\/documents\/(doc_\w+)$/, handler: correct },
];
