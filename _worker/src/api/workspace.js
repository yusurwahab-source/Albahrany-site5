// /api/workspace/* — the staff workspace: project folders, files (private R2 bucket WS) and one
// checklist per project. index.js has already verified the workspace's Cloudflare Access token
// (user.email, user.admin) before any of this runs. Changes also need the X-AB-WS header and a
// same-site Origin, so another site cannot make a signed-in browser change anything (CSRF).
//
// Deleting a file only moves it to the trash; only the administrator restores it or deletes it for good.
import { json, nowIso, cleanLine } from '../lib/util.js';
import { safeName, extOf } from '../lib/files.js';
import { handleChat, CHAT_RETENTION_DAYS, VOICE, deleteProjectRecordings } from './workspace-chat.js';
import { handleAlerts } from './workspace-alerts.js';
import { handleOverview } from './workspace-overview.js';
import { handleFiles, applyIndex, readIndex, forgetStmt } from './workspace-files.js';
import { handleAgenda, agendaMeta } from './workspace-agenda.js';
import { handleMemory, memoryMeta } from './workspace-memory.js';
import { handleHq } from './workspace-hq.js';
import { handleDeals, dealsMeta } from './workspace-deals.js';
import { handleBrief, briefMeta } from './workspace-brief.js';
import { handleSuppliers, suppliersMeta } from './workspace-suppliers.js';
import { CATEGORIES, suggestCategory } from '../lib/file-index.js';

export const WS_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024 * 1024, // 2 GB per file
  singleMax: 20 * 1024 * 1024,          // up to this size a file is sent in one request
  partBytes: 20 * 1024 * 1024,          // larger files are sent in parts of this size (R2: equal parts, >= 5 MB)
  maxDepth: 12,                         // folder levels under a project
};

const TYPES = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', gif: 'image/gif',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  dwg: 'application/acad', dxf: 'application/dxf', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  txt: 'text/plain', csv: 'text/csv', mp4: 'video/mp4', mov: 'video/quicktime',
};
const typeOf = (name) => TYPES[extOf(name)] || 'application/octet-stream';

export function auditStmt(env, actor, action, target, detail = '') {
  return env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(nowIso(), actor, 'ws:' + action, String(target), String(detail).slice(0, 500));
}
export async function audit(env, actor, action, target, detail = '') {
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(nowIso(), actor, 'ws:' + action, String(target), String(detail).slice(0, 500)).run();
}
export async function body(request) { try { return await request.json(); } catch (e) { return null; } }
export const bad = (error, status = 400) => json({ ok: false, error }, status);

function csrfOk(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  if (request.headers.get('X-AB-WS') !== '1') return false;
  const origin = request.headers.get('Origin');
  if (origin) { try { if (new URL(origin).host !== new URL(request.url).host) return false; } catch (e) { return false; } }
  return true;
}

/** A folder or file name: one line, no path characters, not empty, not "." or "..". */
export function cleanName(v) {
  const n = safeName(cleanLine(v, 150));
  if (!n || n === 'file' && !String(v || '').trim() || /^\.+$/.test(n)) return '';
  return n;
}

export async function handleWorkspaceApi(request, env, user, path, ctx) {
  if (!csrfOk(request)) return bad('csrf', 403);
  const m = request.method;
  let r;
  if (path === 'me' && m === 'GET') return json({ ok: true, email: user.email, admin: user.admin, limits: WS_LIMITS, chat_retention_days: CHAT_RETENTION_DAYS, voice: { max_ms: VOICE.maxMs, bitrate: VOICE.bitrate }, categories: CATEGORIES, event_categories: agendaMeta(), deal_steps: dealsMeta(), brief_stages: briefMeta(), suppliers: suppliersMeta(), memory: memoryMeta(env, user) });
  if (path === 'projects' && m === 'GET') return listProjects(env);
  if (path === 'folders' && m === 'POST') return createFolder(env, await body(request), user);
  if ((r = path.match(/^folders\/(\d+)$/))) {
    if (m === 'GET') return getFolder(env, +r[1]);
    if (m === 'PATCH') return renameFolder(env, +r[1], await body(request), user);
    if (m === 'DELETE') return deleteFolder(env, +r[1], user);
  }
  if ((r = path.match(/^folders\/(\d+)\/files$/)) && m === 'PUT') return uploadSmall(request, env, +r[1], user);
  if (path === 'folders-tree' && m === 'GET') return folderTree(env);
  if (path === 'search' && m === 'GET') return search(env, new URL(request.url).searchParams.get('q'));
  if (path === 'files/recent' && m === 'GET') return recentFiles(env, new URL(request.url).searchParams);

  if ((r = path.match(/^files\/(\d+)$/))) {
    if (m === 'GET' || m === 'HEAD') return download(request, env, +r[1], user);
    if (m === 'PATCH') return patchFile(env, +r[1], await body(request), user);
    if (m === 'DELETE') return trashFile(env, +r[1], user);
  }
  if ((r = path.match(/^files\/(\d+)\/(restore|purge)$/)) && m === 'POST') {
    if (!user.admin) return bad('admin_only', 403);
    return r[2] === 'restore' ? restoreFile(env, +r[1], user) : purgeFile(env, +r[1], user);
  }
  if (path === 'trash' && m === 'GET') return user.admin ? listTrash(env) : bad('admin_only', 403);
  if (path === 'export' && m === 'GET') return user.admin ? exportManifest(env, user) : bad('admin_only', 403);

  if (path === 'uploads' && m === 'POST') return startUpload(env, await body(request), user);
  if ((r = path.match(/^uploads\/([A-Za-z0-9._~-]{8,400})\/(\d{1,5})$/)) && m === 'PUT') return uploadPart(request, env, r[1], +r[2], user);
  if ((r = path.match(/^uploads\/([A-Za-z0-9._~-]{8,400})\/complete$/)) && m === 'POST') return completeUpload(env, r[1], await body(request), user);
  if ((r = path.match(/^uploads\/([A-Za-z0-9._~-]{8,400})$/)) && m === 'DELETE') return abortUpload(env, r[1], user);

  if ((r = path.match(/^projects\/(\d+)\/checklist$/))) {
    if (m === 'GET') return listChecklist(env, +r[1]);
    if (m === 'POST') return addItem(env, +r[1], await body(request), user);
  }
  if ((r = path.match(/^checklist\/(\d+)$/))) {
    if (m === 'PATCH') return patchItem(env, +r[1], await body(request), user);
    if (m === 'DELETE') return deleteItem(env, +r[1], user);
  }
  const files = await handleFiles(request, env, user, path);
  if (files) return files;
  const overview = await handleOverview(request, env, user, path);
  if (overview) return overview;
  const chat = await handleChat(request, env, user, path);
  if (chat) return chat;
  const hq = await handleHq(request, env, user, path);
  if (hq) return hq;
  const alerts = await handleAlerts(request, env, user, path);
  if (alerts) return alerts;
  if ((r = path.match(/^contacts(?:\/(\d+))?$/))) {
    return contacts(env, user, request, Number(r[1] || 0));
  }
  const deals = await handleDeals(request, env, user, path);
  if (deals) return deals;
  const brief = await handleBrief(request, env, user, path);
  if (brief) return brief;
  const suppliers = await handleSuppliers(request, env, user, path);
  if (suppliers) return suppliers;
  const agenda = await handleAgenda(request, env, user, path);
  if (agenda) return agenda;
  const memory = await handleMemory(request, env, user, path, ctx);
  if (memory) return memory;
  return bad('not_found', 404);
}

// ------------------------------------------------------------------ folders
export async function allFolders(env) {
  const rows = await env.DB.prepare('SELECT id, parent_id, name FROM ws_folders').all();
  const byId = new Map(rows.results.map((f) => [f.id, f]));
  const pathOf = (id) => {
    const out = [];
    for (let f = byId.get(id), n = 0; f && n < 50; f = byId.get(f.parent_id), n++) out.unshift({ id: f.id, name: f.name });
    return out;
  };
  return { rows: rows.results, byId, pathOf };
}
export async function folderById(env, id) {
  return env.DB.prepare('SELECT * FROM ws_folders WHERE id = ?1').bind(id).first();
}

async function listProjects(env) {
  const rows = await env.DB.prepare(`SELECT f.id, f.name, f.created_at,
      (SELECT COUNT(*) FROM ws_checklist c WHERE c.project_id = f.id AND c.done = 0) open,
      (SELECT COUNT(*) FROM ws_checklist c WHERE c.project_id = f.id) items
    FROM ws_folders f WHERE f.parent_id IS NULL ORDER BY f.name COLLATE NOCASE`).all();
  return json({ ok: true, projects: rows.results });
}

async function createFolder(env, b, user) {
  const name = cleanName(b && b.name);
  if (!name) return bad('name');
  const parent = b && b.parent_id != null ? +b.parent_id : null;
  if (parent !== null) {
    if (!(await folderById(env, parent))) return bad('not_found', 404);
    const { pathOf } = await allFolders(env);
    if (pathOf(parent).length > WS_LIMITS.maxDepth) return bad('depth');
  }
  const dup = await env.DB.prepare('SELECT id FROM ws_folders WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE').bind(parent, name).first();
  if (dup) return bad('exists', 409);
  let res;
  try {
    res = await env.DB.prepare('INSERT INTO ws_folders (parent_id, name, created_at, created_by) VALUES (?1, ?2, ?3, ?4)')
      .bind(parent, name, nowIso(), user.email).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return bad('exists', 409); // made by someone else a moment ago
    throw e;
  }
  const id = res.meta.last_row_id;
  await audit(env, user.email, parent === null ? 'project' : 'folder', 'folder:' + id, name);
  return json({ ok: true, id }, 201);
}

async function getFolder(env, id) {
  const folder = await folderById(env, id);
  if (!folder) return bad('not_found', 404);
  const { pathOf } = await allFolders(env);
  const path = pathOf(id);
  const [folders, files] = await Promise.all([
    env.DB.prepare('SELECT id, name, created_at FROM ws_folders WHERE parent_id = ?1 ORDER BY name COLLATE NOCASE').bind(id).all(),
    env.DB.prepare(`SELECT ${FILE_COLS} FROM ws_files WHERE folder_id = ?1 AND deleted_at IS NULL ORDER BY name COLLATE NOCASE`).bind(id).all(),
  ]);
  return json({ ok: true, folder: { id: folder.id, name: folder.name, parent_id: folder.parent_id }, path, folders: folders.results, files: files.results.map(withSuggestion) });
}

async function renameFolder(env, id, b, user) {
  const folder = await folderById(env, id);
  if (!folder) return bad('not_found', 404);
  const name = cleanName(b && b.name);
  if (!name) return bad('name');
  const dup = await env.DB.prepare('SELECT id FROM ws_folders WHERE parent_id IS ?1 AND name = ?2 COLLATE NOCASE AND id != ?3').bind(folder.parent_id, name, id).first();
  if (dup) return bad('exists', 409);
  try {
    await env.DB.prepare('UPDATE ws_folders SET name = ?1 WHERE id = ?2').bind(name, id).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return bad('exists', 409);
    throw e;
  }
  await audit(env, user.email, 'rename-folder', 'folder:' + id, folder.name + ' -> ' + name);
  return json({ ok: true });
}

/** Only an empty folder can be deleted (no folders, no files, nothing in the trash from it).
 *  A project can only be deleted by the administrator; its checklist goes with it. */
async function deleteFolder(env, id, user) {
  const folder = await folderById(env, id);
  if (!folder) return bad('not_found', 404);
  if (folder.parent_id === null && !user.admin) return bad('admin_only', 403);
  const sub = await env.DB.prepare('SELECT COUNT(*) n FROM ws_folders WHERE parent_id = ?1').bind(id).first();
  const files = await env.DB.prepare('SELECT COUNT(*) n, SUM(deleted_at IS NOT NULL) trashed FROM ws_files WHERE folder_id = ?1').bind(id).first();
  const uploads = await env.DB.prepare('SELECT COUNT(*) n FROM ws_uploads WHERE folder_id = ?1').bind(id).first();
  if (sub.n || uploads.n) return bad('not_empty', 409);
  if (files.n) return bad(files.trashed === files.n ? 'trash_not_empty' : 'not_empty', 409);
  // important chat messages are kept until someone unmarks them: never delete them with a project
  // (and chat summaries an employee chose to keep, which are kept the same way)
  const saved = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM ws_chat WHERE project_id = ?1 AND expires_at IS NULL) + (SELECT COUNT(*) FROM ws_ai_reports WHERE project_id = ?1 AND kept_at IS NOT NULL) n').bind(id).first();
  if (saved.n) return bad('has_saved_messages', 409);
  // active agenda events keep the project: move or cancel them first. Cancelled ones lose the link in
  // the delete below (SQLite may give a new project the same id later, which would inherit them)
  const events = await env.DB.prepare("SELECT COUNT(*) n FROM ws_events WHERE project_id = ?1 AND status = 'active'").bind(id).first();
  if (events.n) return bad('has_events', 409);
  // corporate memory records keep the project too (V2 Phase 4): records mirrored to GitHub are never
  // deleted, so a project with memory stays
  const mem = await env.DB.prepare('SELECT COUNT(*) n FROM mem_records WHERE project_id = ?1').bind(id).first();
  if (mem.n) return bad('has_memory', 409);
  // transactions keep their project: staff close them, only the administrator deletes one
  const deals = await env.DB.prepare('SELECT COUNT(*) n FROM ws_deals WHERE project_id = ?1').bind(id).first();
  if (deals.n) return bad('has_deals', 409);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mem_projects WHERE project_id = ?1').bind(id),
    env.DB.prepare('UPDATE ws_events SET project_id = NULL WHERE project_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_chat WHERE project_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_ai_reports WHERE project_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_checklist WHERE project_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_project_briefs WHERE project_id = ?1').bind(id),
    env.DB.prepare('UPDATE ws_deals SET folder_id = NULL WHERE folder_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_chat_reads WHERE project_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_folders WHERE id = ?1').bind(id),
  ]);
  // its ordinary voice recordings (the lifecycle rule would also remove them within days)
  if (folder.parent_id === null) await deleteProjectRecordings(env, id).catch((e) => console.error('voice cleanup', e && e.message));
  await audit(env, user.email, 'delete-folder', 'folder:' + id, folder.name);
  return json({ ok: true });
}

async function folderTree(env) {
  const { rows, pathOf } = await allFolders(env);
  const out = rows.map((f) => { const p = pathOf(f.id); return { id: f.id, path: p.map((x) => x.name), ids: p.map((x) => x.id) }; });
  out.sort((a, b) => a.path.join('/').localeCompare(b.path.join('/'), 'ar'));
  return json({ ok: true, folders: out });
}

// The columns a file row carries to the page: its index card (brief D2b) included.
const FILE_COLS = 'id, folder_id, name, size, type, created_at, created_by, category, description, ai_ok';
/** An unclassified file also carries the category its name suggests, for the file card. */
const withSuggestion = (f) => (f.category ? f : { ...f, suggested: suggestCategory(f.name) });

/** The newest files (not in the trash) across all projects, for the Files screen; ?category=<key>
 *  (or "none" for unclassified) and ?approved=1 narrow it, and then up to 100 are listed. */
async function recentFiles(env, params) {
  const cat = params.get('category');
  const approved = params.get('approved') === '1';
  if (cat && cat !== 'none' && !CATEGORIES.some((c) => c.key === cat)) return bad('category');
  const where = ['deleted_at IS NULL'];
  if (cat === 'none') where.push('category IS NULL');
  else if (cat) where.push('category = ?1');
  if (approved) where.push('ai_ok = 1');
  const limit = cat || approved ? 100 : 20;
  const q = env.DB.prepare(`SELECT ${FILE_COLS} FROM ws_files WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`);
  const [rows, all] = await Promise.all([(cat && cat !== 'none' ? q.bind(cat) : q).all(), allFolders(env)]);
  return json({ ok: true, files: rows.results.map((f) => {
    const path = all.pathOf(f.folder_id);
    const top = path[0] || {};
    return { ...withSuggestion(f), project_id: top.id ?? null, project: top.name ?? '', path: path.map((x) => x.name) };
  }) });
}

async function search(env, q) {
  q = cleanLine(q, 80);
  if (q.length < 2) return bad('short');
  const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const [folders, files, all] = await Promise.all([
    env.DB.prepare("SELECT id, name, parent_id FROM ws_folders WHERE name LIKE ?1 ESCAPE '\\' ORDER BY name LIMIT 50").bind(like).all(),
    env.DB.prepare(`SELECT ${FILE_COLS} FROM ws_files WHERE deleted_at IS NULL AND (name LIKE ?1 ESCAPE '\\' OR description LIKE ?1 ESCAPE '\\') ORDER BY created_at DESC LIMIT 100`).bind(like).all(),
    allFolders(env),
  ]);
  return json({
    ok: true,
    folders: folders.results.map((f) => ({ ...f, path: all.pathOf(f.id).slice(0, -1).map((p) => p.name) })),
    files: files.results.map((f) => ({ ...f, path: all.pathOf(f.folder_id).map((p) => p.name) })),
  });
}

// ------------------------------------------------------------------ files
export async function uniqueName(env, folderId, name, exceptId = 0) {
  const ext = extOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 1; i < 1000; i++) {
    const n = i === 1 ? name : `${stem} (${i})${ext ? '.' + ext : ''}`;
    const dup = await env.DB.prepare('SELECT id FROM ws_files WHERE folder_id = ?1 AND deleted_at IS NULL AND name = ?2 COLLATE NOCASE AND id != ?3').bind(folderId, n, exceptId).first();
    if (!dup) return n;
  }
  return `${stem} (${Date.now()})${ext ? '.' + ext : ''}`;
}
/** The request body as a stream of known length, as R2 needs (fails if the body is shorter or longer). */
function sized(request, length) {
  const { readable, writable } = new FixedLengthStream(length);
  request.body.pipeTo(writable).catch(() => {});
  return readable;
}
export const newKey = () => 'files/' + new Date().toISOString().slice(0, 7) + '/' + crypto.randomUUID();

/** Adds the file row for an object already in R2. index = { category, description, ai_ok } from
 *  readIndex(): no category given = the one the name suggests; ai_ok is off unless asked for. */
export async function addFileRow(env, folderId, name, size, type, key, user, index = {}, action = 'upload') {
  const t = nowIso();
  const ok = index.ai_ok ? 1 : 0;
  for (let attempt = 0; ; attempt++) {
    name = await uniqueName(env, folderId, name);
    const category = index.category !== undefined ? index.category : suggestCategory(name);
    try {
      const res = await env.DB.prepare(`INSERT INTO ws_files (folder_id, name, size, type, r2_key, created_at, created_by, category, description, ai_ok, ai_ok_by, ai_ok_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`)
        .bind(folderId, name, size, type, key, t, user.email, category, index.description ?? null, ok, ok ? user.email : null, ok ? t : null).run();
      const id = res.meta.last_row_id;
      await audit(env, user.email, action, 'file:' + id, name + (ok ? ' (ai_ok)' : ''));
      return { id, name, category };
    } catch (e) {
      // another upload took the same name a moment ago (unique index): pick the next free name once
      if (attempt || !/UNIQUE/i.test(String(e && e.message))) throw e;
    }
  }
}

/** A file up to WS_LIMITS.singleMax, sent as the raw request body; the name is in ?name=. */
async function uploadSmall(request, env, folderId, user) {
  if (!(await folderById(env, folderId))) return bad('not_found', 404);
  const params = new URL(request.url).searchParams;
  const name = cleanName(params.get('name'));
  if (!name) return bad('name');
  const index = readIndex({ category: params.get('category') ?? undefined, description: params.get('description') ?? undefined, ai_ok: params.get('ai_ok') === '1' });
  if (index.error) return bad(index.error);
  const size = +request.headers.get('Content-Length');
  if (!(size > 0)) return bad('empty');
  if (size > WS_LIMITS.singleMax) return bad('size', 413);
  const key = newKey();
  const type = typeOf(name);
  const obj = await env.WS.put(key, sized(request, size), { httpMetadata: { contentType: type }, customMetadata: { name: encodeURIComponent(name), by: user.email } });
  if (!obj || obj.size !== size) { await env.WS.delete(key).catch(() => {}); return bad('incomplete'); }
  try {
    const f = await addFileRow(env, folderId, name, obj.size, type, key, user, index);
    return json({ ok: true, ...f }, 201);
  } catch (e) {
    await env.WS.delete(key).catch(() => {});
    throw e;
  }
}

async function startUpload(env, b, user) {
  const folderId = b && +b.folder_id;
  if (!folderId || !(await folderById(env, folderId))) return bad('not_found', 404);
  const name = cleanName(b.name);
  if (!name) return bad('name');
  const size = +b.size;
  if (!(size > WS_LIMITS.singleMax)) return bad('size');
  if (size > WS_LIMITS.maxFileBytes) return bad('too_large', 413);
  const key = newKey();
  const type = typeOf(name);
  const up = await env.WS.createMultipartUpload(key, { httpMetadata: { contentType: type }, customMetadata: { name: encodeURIComponent(name), by: user.email } });
  await env.DB.prepare('INSERT INTO ws_uploads (id, r2_key, folder_id, name, size, type, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(up.uploadId, key, folderId, name, size, type, nowIso(), user.email).run();
  return json({ ok: true, uploadId: up.uploadId, partBytes: WS_LIMITS.partBytes, parts: Math.ceil(size / WS_LIMITS.partBytes) }, 201);
}

async function pending(env, id, user) {
  const u = await env.DB.prepare('SELECT * FROM ws_uploads WHERE id = ?1').bind(id).first();
  return u && (u.created_by === user.email || user.admin) ? u : null;
}

async function uploadPart(request, env, id, n, user) {
  const u = await pending(env, id, user);
  if (!u) return bad('not_found', 404);
  const parts = Math.ceil(u.size / WS_LIMITS.partBytes);
  if (n < 1 || n > parts) return bad('part');
  const expected = n < parts ? WS_LIMITS.partBytes : u.size - WS_LIMITS.partBytes * (parts - 1);
  if (+request.headers.get('Content-Length') !== expected) return bad('part_size');
  const part = await env.WS.resumeMultipartUpload(u.r2_key, u.id).uploadPart(n, sized(request, expected));
  return json({ ok: true, partNumber: part.partNumber, etag: part.etag });
}

async function completeUpload(env, id, b, user) {
  const u = await pending(env, id, user);
  if (!u) return bad('not_found', 404);
  const index = readIndex({ category: b && b.category, description: b && b.description, ai_ok: !!(b && b.ai_ok) });
  if (index.error) return bad(index.error);
  const parts = Array.isArray(b && b.parts) ? b.parts : [];
  const count = Math.ceil(u.size / WS_LIMITS.partBytes);
  const list = parts.map((p) => ({ partNumber: +p.partNumber, etag: String(p.etag || '') }))
    .filter((p) => p.partNumber >= 1 && p.partNumber <= count && p.etag).sort((a, b2) => a.partNumber - b2.partNumber);
  if (list.length !== count || list.some((p, i) => p.partNumber !== i + 1)) return bad('parts');
  const obj = await env.WS.resumeMultipartUpload(u.r2_key, u.id).complete(list);
  await env.DB.prepare('DELETE FROM ws_uploads WHERE id = ?1').bind(id).run();
  if (!obj || obj.size !== u.size) { await env.WS.delete(u.r2_key).catch(() => {}); return bad('incomplete'); }
  if (!(await folderById(env, u.folder_id))) { await env.WS.delete(u.r2_key).catch(() => {}); return bad('not_found', 404); }
  const f = await addFileRow(env, u.folder_id, u.name, obj.size, u.type, u.r2_key, user, index);
  return json({ ok: true, ...f }, 201);
}

async function abortUpload(env, id, user) {
  const u = await pending(env, id, user);
  if (!u) return json({ ok: true });
  try { await env.WS.resumeMultipartUpload(u.r2_key, u.id).abort(); } catch (e) { /* already gone */ }
  await env.DB.prepare('DELETE FROM ws_uploads WHERE id = ?1').bind(id).run();
  return json({ ok: true });
}

// Types the browser may show in place (?view=1). The type comes from the file name, never from the
// uploader; anything else is always sent as a download. HTML, SVG and Office files are never inline.
const VIEW_TYPES = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};

/** Download, or with ?view=1 show in the browser when the type is in VIEW_TYPES. Same private address
 *  and access check either way; Range requests let PDF viewers and videos load only the part they need. */
async function download(request, env, id, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1').bind(id).first();
  if (!f || (f.deleted_at && !user.admin)) return bad('not_found', 404);
  const ranged = request.headers.has('Range');
  const obj = await env.WS.get(f.r2_key, ranged ? { range: request.headers } : undefined);
  if (!obj) return bad('missing', 404);
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const viewType = new URL(request.url).searchParams.get('view') === '1' ? VIEW_TYPES[extOf(f.name)] : undefined;
  const headers = {
    'Content-Type': viewType || 'application/octet-stream',
    'Content-Disposition': `${viewType ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Accept-Ranges': 'bytes',
    ETag: obj.httpEtag,
    'X-Content-Type-Options': 'nosniff',
    // the browser's PDF viewer does not run inside a sandbox; PDF scripts cannot reach this page
    'Content-Security-Policy': viewType === 'application/pdf' ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'" : "default-src 'none'; sandbox",
    // a preview may stay in this browser's private cache for an hour, so reopening it costs nothing
    'Cache-Control': viewType ? 'private, max-age=3600' : 'private, no-store',
  };
  let status = 200;
  if (ranged && obj.range && 'offset' in obj.range) {
    const start = obj.range.offset || 0;
    const len = obj.range.length != null ? obj.range.length : f.size - start;
    headers['Content-Range'] = `bytes ${start}-${start + len - 1}/${f.size}`;
    headers['Content-Length'] = String(len);
    status = 206;
  } else headers['Content-Length'] = String(f.size);
  if (request.method === 'HEAD') return new Response(null, { status, headers });
  if (!ranged || /^bytes=0-/.test(request.headers.get('Range'))) await audit(env, user.email, viewType ? 'view' : 'download', 'file:' + id, f.name);
  return new Response(obj.body, { status, headers });
}

async function patchFile(env, id, b, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1 AND deleted_at IS NULL').bind(id).first();
  if (!f) return bad('not_found', 404);
  // the index card (category, description, approval) can change on its own or with a rename
  if (b && ('category' in b || 'description' in b || 'ai_ok' in b)) {
    const index = readIndex({ category: b.category, description: b.description, ai_ok: 'ai_ok' in b ? !!b.ai_ok : undefined });
    if (index.error) return bad(index.error);
    await applyIndex(env, [f], index, user);
    if (b.name == null && b.folder_id == null) return json({ ok: true, name: f.name });
  }
  let name = f.name, folderId = f.folder_id;
  if (b && b.name != null) {
    name = cleanName(b.name);
    if (!name) return bad('name');
    // keep the file type: if the new name drops the extension, add it back
    const ext = extOf(f.name);
    if (ext && extOf(name) !== ext) name += '.' + ext;
  }
  if (b && b.folder_id != null) {
    folderId = +b.folder_id;
    if (!(await folderById(env, folderId))) return bad('not_found', 404);
  }
  if (name === f.name && folderId === f.folder_id) return json({ ok: true, name });
  const dup = await env.DB.prepare('SELECT id FROM ws_files WHERE folder_id = ?1 AND deleted_at IS NULL AND name = ?2 COLLATE NOCASE AND id != ?3').bind(folderId, name, id).first();
  if (dup) return bad('exists', 409);
  await env.DB.prepare('UPDATE ws_files SET name = ?1, folder_id = ?2 WHERE id = ?3').bind(name, folderId, id).run();
  await audit(env, user.email, folderId !== f.folder_id ? 'move' : 'rename', 'file:' + id, f.name + ' -> ' + name + (folderId !== f.folder_id ? ' @folder:' + folderId : ''));
  return json({ ok: true, name });
}

async function trashFile(env, id, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1 AND deleted_at IS NULL').bind(id).first();
  if (!f) return bad('not_found', 404);
  const t = nowIso();
  if (f.ai_ok) {
    // a deleted file leaves the assistant too: approval is withdrawn (a restored file starts unapproved)
    // and cached reports that may mention it are deleted
    await env.DB.batch([
      env.DB.prepare('UPDATE ws_files SET deleted_at = ?1, deleted_by = ?2, ai_ok = 0, ai_ok_by = ?2, ai_ok_at = ?1 WHERE id = ?3').bind(t, user.email, id),
      forgetStmt(env, [f]),
    ]);
  } else {
    await env.DB.prepare('UPDATE ws_files SET deleted_at = ?1, deleted_by = ?2 WHERE id = ?3').bind(t, user.email, id).run();
  }
  await audit(env, user.email, 'trash', 'file:' + id, f.name);
  return json({ ok: true });
}

async function restoreFile(env, id, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1 AND deleted_at IS NOT NULL').bind(id).first();
  if (!f) return bad('not_found', 404);
  let name;
  for (let attempt = 0; ; attempt++) {
    name = await uniqueName(env, f.folder_id, f.name, id);
    try {
      await env.DB.prepare('UPDATE ws_files SET deleted_at = NULL, deleted_by = NULL, name = ?1 WHERE id = ?2').bind(name, id).run();
      break;
    } catch (e) {
      if (attempt || !/UNIQUE/i.test(String(e && e.message))) throw e; // the name was taken a moment ago: once more
    }
  }
  await audit(env, user.email, 'restore', 'file:' + id, name);
  return json({ ok: true });
}

async function purgeFile(env, id, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1 AND deleted_at IS NOT NULL').bind(id).first();
  if (!f) return bad('not_in_trash', 404);
  await env.WS.delete(f.r2_key);
  await env.DB.prepare('DELETE FROM ws_files WHERE id = ?1').bind(id).run();
  await audit(env, user.email, 'purge', 'file:' + id, f.name);
  return json({ ok: true });
}

async function listTrash(env) {
  const [rows, all] = await Promise.all([
    env.DB.prepare('SELECT id, name, size, folder_id, deleted_at, deleted_by FROM ws_files WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 500').all(),
    allFolders(env),
  ]);
  return json({ ok: true, files: rows.results.map((f) => ({ ...f, path: all.pathOf(f.folder_id).map((p) => p.name) })) });
}

/** Everything except the file contents, for backup and for moving to another system later. */
async function exportManifest(env, user) {
  const [all, files, items, saved, events, memRecords, memVersions, memProjects, deals, dealSteps, briefs, supplierRows, supplierLog] = await Promise.all([
    allFolders(env),
    env.DB.prepare('SELECT * FROM ws_files ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM ws_checklist ORDER BY project_id, id').all(),
    // only important chat messages are exported; ordinary ones are temporary by design
    // (a voice message has empty text and its recording under audio_key in the same bucket; a starred
    // one may also have its automatic transcript, from the assistant)
    env.DB.prepare("SELECT c.id, c.project_id, c.author, c.text, c.created_at, c.important_by, c.important_at, c.audio_key, c.audio_type, c.audio_size, c.audio_ms, v.text AS transcript, v.uncertain AS transcript_uncertain FROM ws_chat c LEFT JOIN ws_voice_transcripts v ON v.message_id = c.id AND v.status = 'done' WHERE c.expires_at IS NULL ORDER BY c.project_id, c.id").all(),
    // the agenda, cancelled events included (V2 Phase 3); phone notification addresses are not exported
    env.DB.prepare('SELECT * FROM ws_events ORDER BY span_start, id').all(),
    // corporate memory, every record and version, mirrored or not (V2 Phase 4)
    env.DB.prepare('SELECT * FROM mem_records ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM mem_versions ORDER BY record_id, version').all(),
    env.DB.prepare('SELECT * FROM mem_projects ORDER BY project_id').all(),
    // transactions and the steps people recorded
    env.DB.prepare('SELECT * FROM ws_deals ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM ws_deal_items ORDER BY deal_id, pos, id').all(),
    env.DB.prepare('SELECT * FROM ws_project_briefs ORDER BY project_id').all(),
    env.DB.prepare('SELECT * FROM ws_suppliers ORDER BY id').all(),
    env.DB.prepare('SELECT * FROM ws_supplier_log ORDER BY supplier_id, on_date, id').all(),
  ]);
  await audit(env, user.email, 'export', 'workspace');
  const manifest = {
    format: 'albahrany-workspace-export/1',
    exported_at: nowIso(),
    bucket: 'R2 bucket bound as WS (see wrangler.jsonc); each file is stored under its r2_key',
    folders: all.rows.map((f) => ({ ...f, path: all.pathOf(f.id).map((p) => p.name) })),
    files: files.results.map((f) => ({ ...f, path: all.pathOf(f.folder_id).map((p) => p.name) })),
    checklists: items.results,
    deals: deals.results,
    deal_steps: dealSteps.results,
    project_briefs: briefs.results,
    suppliers: supplierRows.results,
    supplier_log: supplierLog.results,
    important_messages: saved.results,
    agenda: events.results,
    memory: { records: memRecords.results, versions: memVersions.results, projects: memProjects.results },
  };
  return new Response(JSON.stringify(manifest, null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="workspace-${nowIso().slice(0, 10)}.json"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

// ------------------------------------------------------------------ checklist (one per project)
async function project(env, id) {
  const f = await folderById(env, id);
  return f && f.parent_id === null ? f : null;
}

async function listChecklist(env, projectId) {
  if (!(await project(env, projectId))) return bad('not_found', 404);
  const rows = await env.DB.prepare('SELECT id, text, done, updated_at, updated_by FROM ws_checklist WHERE project_id = ?1 ORDER BY done, id').bind(projectId).all();
  return json({ ok: true, items: rows.results });
}

async function addItem(env, projectId, b, user) {
  if (!(await project(env, projectId))) return bad('not_found', 404);
  const text = cleanLine(b && b.text, 500);
  if (!text) return bad('text');
  const now = nowIso();
  const res = await env.DB.prepare('INSERT INTO ws_checklist (project_id, text, done, created_at, created_by, updated_at, updated_by) VALUES (?1, ?2, 0, ?3, ?4, ?3, ?4)')
    .bind(projectId, text, now, user.email).run();
  return json({ ok: true, id: res.meta.last_row_id }, 201);
}

async function patchItem(env, id, b, user) {
  const it = await env.DB.prepare('SELECT * FROM ws_checklist WHERE id = ?1').bind(id).first();
  if (!it) return bad('not_found', 404);
  let text = it.text, done = it.done;
  if (b && b.text != null) { text = cleanLine(b.text, 500); if (!text) return bad('text'); }
  if (b && b.done != null) done = b.done ? 1 : 0;
  await env.DB.prepare('UPDATE ws_checklist SET text = ?1, done = ?2, updated_at = ?3, updated_by = ?4 WHERE id = ?5').bind(text, done, nowIso(), user.email, id).run();
  return json({ ok: true });
}

async function deleteItem(env, id, user) {
  const it = await env.DB.prepare('SELECT * FROM ws_checklist WHERE id = ?1').bind(id).first();
  if (!it) return bad('not_found', 404);
  await env.DB.prepare('DELETE FROM ws_checklist WHERE id = ?1').bind(id).run();
  await audit(env, user.email, 'checklist-delete', 'project:' + it.project_id, it.text);
  return json({ ok: true });
}

async function contacts(env, user, request, id) {
  const db = env.DB;
  const method = request.method;
  if (!id && method === 'GET') {
    const { results } = await db.prepare('SELECT * FROM ws_contacts ORDER BY name COLLATE NOCASE,id').all();
    return json({ ok: true, contacts: results.map(c => ({ ...c, projects: JSON.parse(c.projects) })) });
  }
  let stmt;
  if (id && method === 'DELETE') {
    stmt = db.prepare('DELETE FROM ws_contacts WHERE id=?').bind(id);
  } else if (method === (id ? 'PATCH' : 'POST')) {
    const b = await body(request);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('invalid');
    const fields = [b.name ?? '', b.phone ?? '', b.email ?? '', b.note ?? ''];
    if (fields.some((v,i) => typeof v !== 'string' || v.length > [160,64,320,2000][i])) return bad('invalid');
    const ids = b.projects ?? [];
    if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)) return bad('invalid');
    const projects = JSON.stringify([...new Set(ids)]);
    if (ids.length && await db.prepare('SELECT 1 FROM json_each(?) j LEFT JOIN ws_folders f ON f.id=j.value WHERE f.id IS NULL OR f.parent_id IS NOT NULL LIMIT 1').bind(projects).first()) return bad('invalid');
    const values = [...fields.map(v => v.trim()), projects];
    stmt = id ? db.prepare('UPDATE ws_contacts SET name=?,phone=?,email=?,note=?,projects=? WHERE id=?').bind(...values,id)
      : db.prepare('INSERT INTO ws_contacts(name,phone,email,note,projects) VALUES(?,?,?,?,?)').bind(...values);
  } else return bad('method',405);
  const [result] = await db.batch([stmt, auditStmt(env,user.email,'contact.'+method.toLowerCase(),String(id || 'new'))]);
  if (!result.meta.changes) return bad('not_found',404);
  return json({ ok:true, id:id || result.meta.last_row_id });
}
