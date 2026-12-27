// Company memory. A statement is never edited or deleted: a correction adds a new record and
// marks the old one superseded, so "what is true now" and "what we used to believe" both stay.
import { newId, nowIso, HttpError } from './util.js';
import { logEvent, userActor } from './events.js';
import { requirePermission, visibilityWhere, canUseVisibility } from './permissions.js';

const TYPES = ['fact', 'decision', 'opinion', 'assumption', 'suggestion', 'procedure', 'lesson', 'note', 'preference'];

/** Turns free text into a safe FTS5 query: each word quoted, any word may match. */
export function ftsQuery(text) {
  const words = String(text || '').normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1).slice(0, 16);
  return words.map((w) => '"' + w.replace(/"/g, '') + '"').join(' OR ');
}

export async function saveMemory(db, user, input) {
  const scope = await requirePermission(db, user, 'memory.write');
  const type = TYPES.includes(input.type) ? input.type : 'note';
  const title = String(input.title || '').trim();
  const body = String(input.body || '').trim();
  if (!title || !body) throw new HttpError(400, 'bad_request', 'title and body are required');
  const visibility = input.visibility || 'shared';
  if (!canUseVisibility(scope, visibility)) throw new HttpError(403, 'forbidden', 'visibility not allowed');
  const id = newId('mem');
  const at = nowIso();
  // What a person states is recorded as theirs. Only an approver turns a shared record into "approved".
  const approver = (await requirePermissionSoft(db, user, 'memory.approve')) && input.approve === true;
  const ownerStated = user.role === 'owner' && input.sourceKind !== 'document';
  await db.prepare(`INSERT INTO memory_records (id, type, title, body, status, confidence, visibility, owner_id, entity_id,
      source_kind, source_ref, author_id, approved_by, approved_at, supersedes, valid_from, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, type, title, body, approver ? 'approved' : 'draft',
      input.confidence || (ownerStated ? 'owner_stated' : input.sourceKind === 'document' ? 'from_document' : 'unverified'),
      visibility, visibility === 'private' ? user.id : null, input.entityId || null,
      input.sourceKind || 'user_message', input.sourceRef || null, user.id,
      approver ? user.id : null, approver ? at : null, input.supersedes || null, input.validFrom || at, at, at).run();
  await logEvent(db, { actor: userActor(user), type: 'memory.saved', subjectKind: 'memory_record', subjectId: id, data: { type, visibility, status: approver ? 'approved' : 'draft' } });
  return getMemory(db, user, id);
}

async function requirePermissionSoft(db, user, action) {
  const row = await db.prepare('SELECT scope FROM permissions WHERE role = ? AND action = ?').bind(user.role, action).first();
  return !!row;
}

export async function getMemory(db, user, id) {
  const scope = await requirePermission(db, user, 'memory.read');
  const v = visibilityWhere(scope, user);
  return db.prepare(`SELECT * FROM memory_records WHERE id = ? AND ${v.sql}`).bind(id, ...v.args).first();
}

export async function approveMemory(db, user, id) {
  await requirePermission(db, user, 'memory.approve');
  const rec = await getMemory(db, user, id);
  if (!rec) throw new HttpError(404, 'not_found');
  if (rec.status !== 'draft') throw new HttpError(409, 'conflict', 'only a draft can be approved');
  const at = nowIso();
  await db.prepare("UPDATE memory_records SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").bind(user.id, at, at, id).run();
  await logEvent(db, { actor: userActor(user), type: 'memory.approved', subjectKind: 'memory_record', subjectId: id });
  return getMemory(db, user, id);
}

/** Replaces a record with a corrected one. The old one stays, marked superseded and linked. */
export async function correctMemory(db, user, oldId, input) {
  const old = await getMemory(db, user, oldId);
  if (!old) throw new HttpError(404, 'not_found');
  if (old.status === 'superseded') throw new HttpError(409, 'conflict', 'already superseded by ' + old.superseded_by);
  // an approved record is replaced only by someone who may approve; others propose a draft instead
  if (old.status === 'approved') await requirePermission(db, user, 'memory.approve');
  const fresh = await saveMemory(db, user, {
    type: old.type, title: input.title || old.title, body: input.body, visibility: old.visibility,
    entityId: old.entity_id, sourceKind: input.sourceKind || 'user_message', sourceRef: input.sourceRef || null,
    supersedes: oldId, approve: input.approve,
  });
  const at = nowIso();
  await db.prepare("UPDATE memory_records SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?").bind(fresh.id, at, oldId).run();
  await logEvent(db, { actor: userActor(user), type: 'memory.superseded', subjectKind: 'memory_record', subjectId: oldId, data: { by: fresh.id } });
  return fresh;
}

/** Search what is currently believed. Superseded and rejected records are left out unless history is asked for. */
export async function searchMemory(db, user, query, { includeHistory = false, type = null, limit = 10 } = {}) {
  const scope = await requirePermission(db, user, 'memory.read');
  const q = ftsQuery(query);
  if (!q) return [];
  const v = visibilityWhere(scope, user, 'm');
  const conds = [v.sql];
  const args = [q, ...v.args];
  if (!includeHistory) conds.push("m.status IN ('approved','draft')");
  if (type) { conds.push('m.type = ?'); args.push(type); }
  args.push(Math.min(Math.max(limit, 1), 50));
  const res = await db.prepare(`SELECT m.*, bm25(memory_fts) AS rank FROM memory_fts
      JOIN memory_records m ON m.rowid = memory_fts.rowid
      WHERE memory_fts MATCH ? AND ${conds.join(' AND ')} ORDER BY rank LIMIT ?`).bind(...args).all();
  return res.results || [];
}
