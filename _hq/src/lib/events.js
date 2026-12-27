// Append-only activity log. Every read-sensitive or state-changing action writes one row.
import { newId, nowIso } from './util.js';

export async function logEvent(db, { actor, type, subjectKind = null, subjectId = null, data = {} }) {
  const a = actor || { kind: 'system', id: null };
  await db.prepare('INSERT INTO events (id, at, actor_kind, actor_id, type, subject_kind, subject_id, data) VALUES (?,?,?,?,?,?,?,?)')
    .bind(newId('evt'), nowIso(), a.kind, a.id, type, subjectKind, subjectId, JSON.stringify(data)).run();
}
export const userActor = (user) => ({ kind: 'user', id: user.id });
