// HTTP routes for documents. Call before anything reads the request body: an upload is the raw file.
import { json, HttpError } from '../lib/util.js';
import { ingestFile, searchDocuments, currentVersion, getFile, listDocuments, correctDocument, MAX_BYTES } from '../lib/documents/index.js';

/** Returns a Response, or null when the path is not ours. */
export async function routes(request, env, user) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;
  if (p !== '/api/documents' && !p.startsWith('/api/documents/')) return null;
  const db = env.HQ_DB;
  const q = (name) => url.searchParams.get(name) || null;
  const num = (name, fallback) => { const n = parseInt(q(name), 10); return Number.isFinite(n) ? n : fallback; };

  if (p === '/api/documents' && m === 'POST') {
    if (Number(request.headers.get('Content-Length')) > MAX_BYTES) throw new HttpError(413, 'too_large');
    const bytes = new Uint8Array(await request.arrayBuffer());
    return json(await ingestFile(env, user, {
      bytes, fileName: q('name'), sourcePath: q('path'), projectHint: q('project'), createProject: q('createProject') === '1',
      visibility: q('visibility'), modifiedAt: q('modifiedAt'),
    }), 201);
  }
  if (p === '/api/documents' && m === 'GET') {
    return json({ results: await listDocuments(db, user, { project: q('project'), kind: q('kind'), textStatus: q('status'), limit: num('limit', 100), offset: num('offset', 0) }) });
  }
  if (p === '/api/documents/search' && m === 'GET') {
    return json({ results: await searchDocuments(db, user, q('q'), { projectId: q('projectId'), kind: q('kind'), includeOld: q('history') === '1', limit: num('limit', 10) }) });
  }
  if (p === '/api/documents/current' && m === 'GET') {
    return json({ result: await currentVersion(db, user, { project: q('project'), projectId: q('projectId'), kind: q('kind') }) });
  }
  let mm = p.match(/^\/api\/documents\/versions\/(\w+)\/file$/);
  if (mm && m === 'GET') {
    const f = await getFile(env, user, mm[1]);
    const name = encodeURIComponent(f.fileName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return new Response(f.body, { headers: {
      'Content-Type': f.mime, 'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    } });
  }
  mm = p.match(/^\/api\/documents\/(\w+)$/);
  if (mm && m === 'POST') return json(await correctDocument(db, user, mm[1], await request.json().catch(() => ({}))));
  return json({ error: 'not_found' }, 404);
}
