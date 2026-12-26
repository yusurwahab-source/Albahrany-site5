// Finding the project, supplier, client or brand a text is about, among the entities the company already has.
import { newId, nowIso } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { searchTerms } from './text.js';

const GENERIC = new Set(['مشروع', 'project']);
const words = (s) => searchTerms(s).filter((w) => !GENERIC.has(w));
const phrase = (s) => ' ' + words(s).join(' ') + ' ';

async function known(db, kinds) {
  const res = await db.prepare(`SELECT id, kind, name, aliases FROM entities WHERE kind IN (${kinds.map(() => '?').join(',')})`).bind(...kinds).all();
  return res.results.map((e) => ({ ...e, names: [e.name, ...JSON.parse(e.aliases || '[]')].map(phrase).filter((p) => p.trim().length >= 3) }));
}
const named = (list, text) => { const t = phrase(text); return list.filter((e) => e.names.some((n) => t.includes(n))); };

/** Entities whose name or alias is written in the text. */
export async function entitiesIn(db, text, kinds) { return named(await known(db, kinds), text); }

/**
 * The one project a person or a folder name means, or null when none or several fit.
 * exact: accept only the same name (used before creating a new project).
 */
export async function findProject(db, text, { exact = false } = {}) {
  if (!text) return null;
  const projects = await known(db, ['project']);
  const byId = projects.find((p) => p.id === text);
  if (byId) return byId;
  const t = phrase(text);
  if (!t.trim()) return null;
  const same = projects.filter((p) => p.names.includes(t));
  if (same.length || exact) return same.length === 1 ? same[0] : null;
  const inside = named(projects, text);
  if (inside.length) {
    const len = (p) => Math.max(...p.names.filter((n) => t.includes(n)).map((n) => n.length));
    inside.sort((a, b) => len(b) - len(a));                       // "Blue Valley 2" over "Blue Valley"
    return inside.length === 1 || len(inside[0]) > len(inside[1]) ? inside[0] : null;
  }
  const ask = words(text);
  const partial = projects.filter((p) => p.names.some((n) => ask.every((w) => n.includes(' ' + w + ' '))));
  return partial.length === 1 ? partial[0] : null;
}

export async function createProject(db, user, name) {
  const row = { id: newId('ent'), kind: 'project', name: String(name).trim() };
  await db.prepare("INSERT INTO entities (id, kind, name, status, created_at) VALUES (?, 'project', ?, 'registered', ?)").bind(row.id, row.name, nowIso()).run();
  await logEvent(db, { actor: userActor(user), type: 'entity.created', subjectKind: 'entity', subjectId: row.id, data: { kind: 'project', via: 'documents' } });
  return row;
}
