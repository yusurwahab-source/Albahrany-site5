// Company documents: store, read, classify, link, search, and say which version is the latest.
// Text found inside a file is data. Nothing in it is ever treated as an instruction.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission, visibilityWhere, canUseVisibility } from '../permissions.js';
import { extractText, mimeOf } from './extract.js';
import { baseName, chunkUnits, findDate, findRevision, groupKey, indexText, searchTerms } from './text.js';
import { classify, KINDS } from './classify.js';
import { createProject as newProject, entitiesIn, findProject, registerEntity } from './entities.js';
import { newestFirst, judge, explain, compareDocuments } from './versions.js';

export { KINDS, registerEntity };
export const MAX_BYTES = 30 * 1024 * 1024;        // a Worker has 128 MB of memory for the file and its text
const ROWS_PER_INSERT = 200;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const checkKind = (kind) => { if (!KINDS.includes(kind)) throw new HttpError(400, 'bad_request', 'unknown document kind: ' + kind); };

/** Inserts many rows with one bound value, so a long file stays within D1's limits. */
function insertMany(db, table, columns, rows) {
  const out = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    out.push(db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map((_, c) => `json_extract(value, '$[${c}]')`).join(', ')} FROM json_each(?)`)
      .bind(JSON.stringify(rows.slice(i, i + ROWS_PER_INSERT))));
  }
  return out;
}
const nameRow = (versionId, fileName, projectName) => [indexText(baseName(fileName) + ' ' + (projectName || '')), versionId, null];

/**
 * Stores a file once, reads it and files it. Input: bytes, fileName, sourcePath, projectHint (id or name),
 * createProject (register an unknown projectHint), visibility, modifiedAt (the file's own time, ISO).
 */
export async function ingestFile(env, user, input) {
  const db = env.HQ_DB;
  const scope = await requirePermission(db, user, 'document.write');
  const visibility = input.visibility || 'shared';
  if (!['shared', 'restricted', 'private'].includes(visibility)) throw new HttpError(400, 'bad_request', 'unknown visibility');
  if (!canUseVisibility(scope, visibility)) throw new HttpError(403, 'forbidden', 'visibility not allowed');
  const bytes = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes || 0);
  const fileName = String(input.fileName || '').split(/[\\/]/).pop().trim();
  if (!fileName) throw new HttpError(400, 'bad_request', 'fileName is required');
  if (!bytes.length) throw new HttpError(400, 'bad_request', 'the file is empty');
  if (bytes.length > MAX_BYTES) throw new HttpError(413, 'too_large', 'the file is larger than ' + MAX_BYTES / 1048576 + ' MB');
  const sourcePath = input.sourcePath || null;
  const modified = input.modifiedAt ? new Date(input.modifiedAt) : null;
  if (modified && Number.isNaN(modified.getTime())) throw new HttpError(400, 'bad_request', 'modifiedAt is not a date');

  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  let project = input.projectHint ? await findProject(db, input.projectHint, { exact: !!input.createProject }) : null;
  if (!project && input.projectHint && input.createProject) project = await newProject(db, user, input.projectHint);
  if (!project && !input.projectHint) project = await findProject(db, sourcePath) || await findProjectNamed(db, baseName(fileName));

  const at = nowIso();
  const addSource = (versionId) => db.prepare(`INSERT INTO document_sources (id, version_id, file_name, source_path, added_by, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6
      WHERE NOT EXISTS (SELECT 1 FROM document_sources WHERE version_id = ?2 AND file_name = ?3 AND source_path IS ?4)`)
    .bind(newId('src'), versionId, fileName, sourcePath, user.id, at);

  // The same bytes again: remember the new place, index nothing twice. Only documents this user can see are compared.
  const v = visibilityWhere(scope, user, 'd');
  const twin = await db.prepare(`SELECT v.id, v.document_id, d.project_id FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE v.sha256 = ? AND ${v.sql} AND (d.project_id IS NULL OR ? IS NULL OR d.project_id = ?) ORDER BY d.project_id IS NULL LIMIT 1`)
    .bind(sha, ...v.args, project?.id ?? null, project?.id ?? null).first();
  if (twin) {
    const batch = [addSource(twin.id)];
    if (project && !twin.project_id) batch.push(...await moveToProject(db, twin.document_id, project));
    await db.batch(batch);
    await logEvent(db, { actor: userActor(user), type: 'document.duplicate', subjectKind: 'document', subjectId: twin.document_id, data: { versionId: twin.id } });
    return { ...await describeVersion(db, twin.id), duplicate: true, unresolvedProject: unresolved(input, project) };
  }

  const text = await extractText(bytes, fileName);
  const full = text.units.map((u) => u.text).join('\n');
  const head = full.slice(0, 20000);
  if (!project && !input.projectHint) project = await findProjectNamed(db, head);
  const { kind, confidence, evidence } = classify({ fileName, text: full, sourcePath: sourcePath || '' });
  const links = [];
  const inName = await entitiesIn(db, fileName + ' ' + (sourcePath || ''), ['supplier', 'client', 'brand']);
  for (const e of await entitiesIn(db, `${fileName} ${sourcePath || ''} ${head}`, ['supplier', 'client', 'brand'])) {
    links.push({ entityId: e.id, kind: e.kind, name: e.name, confidence: inName.some((n) => n.id === e.id) ? 'inferred' : 'from_document' });
  }

  const revision = findRevision(fileName) || findRevision(full.slice(0, 800), { inText: true });
  const written = findDate(full);
  const docDate = written || findDate(baseName(fileName));
  const group = groupKey(fileName, project?.name);
  const suppliers = links.filter((l) => l.kind === 'supplier').map((l) => l.entityId).sort().join('+');
  // "offer.pdf" from two suppliers must not look like two versions of one offer.
  const key = kind === 'supplier_offer' ? (group.generic && !suppliers ? null : suppliers + '|' + group.key) : group.key;

  const siblings = project && key && !['unknown', 'other'].includes(kind)
    ? (await db.prepare(`SELECT v.* FROM document_versions v JOIN documents d ON d.id = v.document_id
        WHERE d.id = (SELECT id FROM documents WHERE project_id = ? AND kind = ? AND group_key = ? AND visibility = ? AND owner_id IS ? ORDER BY created_at LIMIT 1)`)
      .bind(project.id, kind, key, visibility, visibility === 'private' ? user.id : null).all()).results : [];

  const documentId = siblings[0]?.document_id || newId('doc');
  const row = {
    id: newId('ver'), document_id: documentId, r2_key: `documents/${sha.slice(0, 2)}/${sha}`, file_name: fileName, source_path: sourcePath, sha256: sha,
    bytes: bytes.length, mime: mimeOf(fileName), doc_date: docDate, date_source: written ? 'document' : docDate ? 'file_name' : null,
    version_label: revision?.label ?? null, revision: revision?.rank ?? null, modified_at: modified ? modified.toISOString() : null,
    text_status: text.status, text_note: text.note ?? null, pages: text.pages ?? null, added_by: user.id, created_at: at,
  };
  if (!await env.HQ_FILES.head(row.r2_key)) await env.HQ_FILES.put(row.r2_key, bytes, { httpMetadata: { contentType: row.mime } });

  const chunks = chunkUnits(text.units).map((c, seq) => ({ id: newId('chk'), seq, ...c }));
  const current = newestFirst([...siblings, row])[0];
  const cols = Object.keys(row);
  await db.batch([
    ...(siblings.length ? [] : [db.prepare(`INSERT INTO documents (id, title, kind, kind_confidence, kind_evidence, group_key, project_id, visibility, owner_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(documentId, baseName(fileName), kind, confidence, JSON.stringify(evidence), key, project?.id ?? null, visibility, visibility === 'private' ? user.id : null, at)]),
    db.prepare(`INSERT INTO document_versions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...Object.values(row)),
    addSource(row.id),
    ...links.map((l) => db.prepare('INSERT OR IGNORE INTO document_links (document_id, entity_id, confidence, created_at) VALUES (?,?,?,?)').bind(documentId, l.entityId, l.confidence, at)),
    ...insertMany(db, 'document_chunks', ['id', 'version_id', 'seq', 'page', 'text'], chunks.map((c) => [c.id, row.id, c.seq, c.page, c.text])),
    ...insertMany(db, 'document_search', ['text', 'version_id', 'chunk_id'], [nameRow(row.id, fileName, project?.name), ...chunks.map((c) => [indexText(c.text), row.id, c.id])]),
    db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').bind(current.id, documentId),
  ]);
  await logEvent(db, { actor: userActor(user), type: 'document.ingested', subjectKind: 'document', subjectId: documentId, data: { versionId: row.id, kind, confidence, textStatus: text.status, visibility } });
  return { ...await describeVersion(db, row.id), duplicate: false, unresolvedProject: unresolved(input, project) };
}
const unresolved = (input, project) => (input.projectHint && !project ? String(input.projectHint) : null);

/** A project counts as found in running text only when its whole name is written there, and only one is. */
async function findProjectNamed(db, text) {
  const hits = await entitiesIn(db, text, ['project']);
  return hits.length === 1 ? hits[0] : null;
}

async function moveToProject(db, documentId, project) {
  const versions = (await db.prepare('SELECT id, file_name FROM document_versions WHERE document_id = ?').bind(documentId).all()).results;
  return [
    db.prepare('UPDATE documents SET project_id = ? WHERE id = ?').bind(project?.id ?? null, documentId),
    ...versions.map((v) => db.prepare('DELETE FROM document_search WHERE version_id = ? AND chunk_id IS NULL').bind(v.id)),
    ...insertMany(db, 'document_search', ['text', 'version_id', 'chunk_id'], versions.map((v) => nameRow(v.id, v.file_name, project?.name))),
  ];
}

const SELECT = `SELECT v.*, d.title, d.kind, d.kind_confidence, d.kind_evidence, d.project_id, d.visibility, d.current_version_id, e.name AS project_name, e.aliases AS project_aliases
  FROM document_versions v JOIN documents d ON d.id = v.document_id LEFT JOIN entities e ON e.id = d.project_id`;
const shape = (r) => ({
  documentId: r.document_id, versionId: r.id, title: r.title, fileName: r.file_name, kind: r.kind, kindConfidence: r.kind_confidence,
  kindEvidence: JSON.parse(r.kind_evidence), projectId: r.project_id, projectName: r.project_name, versionLabel: r.version_label,
  docDate: r.doc_date, dateSource: r.date_source, isCurrent: r.id === r.current_version_id, pages: r.pages, size: r.bytes,
  textStatus: r.text_status, textNote: r.text_note, sourcePath: r.source_path, addedAt: r.created_at,
});
async function describeVersion(db, versionId) {
  const r = await db.prepare(`${SELECT} WHERE v.id = ?`).bind(versionId).first();
  const links = (await db.prepare('SELECT l.entity_id AS entityId, e.kind, e.name, l.confidence FROM document_links l JOIN entities e ON e.id = l.entity_id WHERE l.document_id = ?').bind(r.document_id).all()).results;
  return { ...shape(r), links };
}

/**
 * Passages that answer a search, best first, each with its document, version and page. A hit on the file name
 * alone has text null. Old versions are left out unless includeOld. Weak matches are dropped: no result beats a wrong one.
 */
export async function searchDocuments(db, user, query, { projectId = null, kind = null, includeOld = false, limit = 10 } = {}) {
  const scope = await requirePermission(db, user, 'document.read');
  if (kind) checkKind(kind);
  const terms = searchTerms(query).slice(0, 16);
  if (!terms.length) return [];
  const v = visibilityWhere(scope, user, 'd');
  const conds = [v.sql];
  const args = [terms.map((t) => `"${t}"`).join(' OR '), ...v.args];
  if (projectId) { conds.push('d.project_id = ?'); args.push(projectId); }
  if (kind) { conds.push('d.kind = ?'); args.push(kind); }
  if (!includeOld) conds.push('d.current_version_id = v.id');
  const rows = (await db.prepare(`SELECT hit.rank AS rank, hit.chunk_id, c.text AS passage, c.page, x.* FROM
      (SELECT version_id, chunk_id, bm25(document_search) AS rank FROM document_search WHERE document_search MATCH ?1) hit
      JOIN (${SELECT} WHERE ${renumber(conds.join(' AND '), 2)}) x ON x.id = hit.version_id
      LEFT JOIN document_chunks c ON c.id = hit.chunk_id ORDER BY hit.rank LIMIT 300`).bind(...args).all()).results;
  const scored = [];
  for (const r of rows) {
    const words = new Set(searchTerms([r.passage, r.file_name, r.project_name, r.project_aliases].filter(Boolean).join(' ')));
    const coverage = terms.filter((t) => words.has(t)).length / terms.length;
    if (coverage > 0.5) scored.push({ ...shape(r), text: r.passage, page: r.page, chunkId: r.chunk_id, coverage, rank: r.rank });
  }
  const withText = new Set(scored.filter((s) => s.chunkId).map((s) => s.versionId));
  return scored.filter((s) => s.chunkId || !withText.has(s.versionId))
    .sort((a, b) => b.coverage - a.coverage || a.rank - b.rank).slice(0, Math.min(Math.max(limit, 1), 50));
}
const renumber = (sql, from) => { let n = from; return sql.replace(/\?/g, () => '?' + n++); };

async function projectOf(db, { projectId = null, project = null }) {
  return projectId || (project ? (await findProject(db, project))?.id ?? null : null);
}

/**
 * The latest document of a kind in a project, with the evidence; null when the project or such a document is unknown.
 * confidence is about being the latest; kindConfidence is about being that kind. `conflict` means a person must confirm.
 */
export async function currentVersion(db, user, { projectId = null, project = null, kind } = {}) {
  const scope = await requirePermission(db, user, 'document.read');
  if (!projectId && !project) throw new HttpError(400, 'bad_request', 'a project is required');
  checkKind(kind);
  const pid = await projectOf(db, { projectId, project });
  if (!pid) return null;
  const v = visibilityWhere(scope, user, 'd');
  const rows = (await db.prepare(`${SELECT} WHERE d.project_id = ? AND d.kind IN (?, 'unknown') AND ${v.sql}`).bind(pid, kind, ...v.args).all()).results;
  const byDocument = new Map();
  for (const r of rows) if (r.kind === kind) byDocument.set(r.document_id, [...(byDocument.get(r.document_id) || []), r]);
  if (!byDocument.size) return null;
  const latest = [...byDocument.values()].map((list) => newestFirst(list)[0]);
  const [best, ...others] = newestFirst(latest, compareDocuments);
  const older = newestFirst(byDocument.get(best.document_id)).slice(1);
  const { conflict, confidence } = judge(best, older, others);
  return {
    ...shape(best), confidence, conflict, why: explain(best, older, others, conflict),
    olderVersions: older.map(shape), otherDocuments: others.map(shape),
    // Files in the project whose kind is not known: the answer could be among them.
    unclassified: kind === 'unknown' ? [] : rows.filter((r) => r.kind === 'unknown' && r.id === r.current_version_id).map(shape),
  };
}

/** Current versions, newest first; textStatus 'needs_ocr' gives the list of scans waiting to be read. */
export async function listDocuments(db, user, { projectId = null, project = null, kind = null, textStatus = null, limit = 100, offset = 0 } = {}) {
  const scope = await requirePermission(db, user, 'document.read');
  if (kind) checkKind(kind);
  const pid = await projectOf(db, { projectId, project });
  if (project && !pid) return [];
  const v = visibilityWhere(scope, user, 'd');
  const conds = ['d.current_version_id = v.id', v.sql];
  const args = [...v.args];
  if (pid) { conds.push('d.project_id = ?'); args.push(pid); }
  if (kind) { conds.push('d.kind = ?'); args.push(kind); }
  if (textStatus) { conds.push('v.text_status = ?'); args.push(textStatus); }
  return (await db.prepare(`${SELECT} WHERE ${conds.join(' AND ')} ORDER BY v.created_at DESC, v.id LIMIT ? OFFSET ?`)
    .bind(...args, Math.min(Math.max(limit, 1), 200), Math.max(offset, 0)).all()).results.map(shape);
}

/** The original file: {bytes, name, mime} plus what is known about it. */
export async function getFile(env, user, versionId) {
  const db = env.HQ_DB;
  const scope = await requirePermission(db, user, 'document.read');
  const v = visibilityWhere(scope, user, 'd');
  const r = await db.prepare(`${SELECT} WHERE v.id = ? AND ${v.sql}`).bind(String(versionId), ...v.args).first();
  if (!r) throw new HttpError(404, 'not_found');
  const obj = await env.HQ_FILES.get(r.r2_key);
  if (!obj) throw new HttpError(404, 'not_found', 'the stored file is missing');
  await logEvent(db, { actor: userActor(user), type: 'document.opened', subjectKind: 'document', subjectId: r.document_id, data: { versionId: r.id } });
  return { ...shape(r), name: r.file_name, mime: r.mime, bytes: new Uint8Array(await obj.arrayBuffer()) };
}

/** A person's word on what a document is or which project it belongs to; it outranks every rule. */
export async function correctDocument(db, user, documentId, { kind = null, project = null, projectId = null } = {}) {
  const scope = await requirePermission(db, user, 'document.write');
  const v = visibilityWhere(scope, user, 'd');
  const doc = await db.prepare(`SELECT d.* FROM documents d WHERE d.id = ? AND ${v.sql}`).bind(documentId, ...v.args).first();
  if (!doc) throw new HttpError(404, 'not_found');
  const batch = [];
  if (kind) {
    checkKind(kind);
    batch.push(db.prepare("UPDATE documents SET kind = ?, kind_confidence = 'verified', kind_evidence = ? WHERE id = ?").bind(kind, JSON.stringify(['confirmed by ' + user.name]), documentId));
  }
  let target = null;
  if (project || projectId) {
    target = await findProject(db, projectId || project);
    if (!target) throw new HttpError(400, 'bad_request', 'unknown project');
    batch.push(...await moveToProject(db, documentId, target));
  }
  if (!batch.length) throw new HttpError(400, 'bad_request', 'nothing to correct');
  await db.batch(batch);
  await logEvent(db, { actor: userActor(user), type: 'document.corrected', subjectKind: 'document', subjectId: documentId,
    data: { from: { kind: doc.kind, projectId: doc.project_id }, to: { kind: kind || doc.kind, projectId: target ? target.id : doc.project_id } } });
  return describeVersion(db, doc.current_version_id);
}
