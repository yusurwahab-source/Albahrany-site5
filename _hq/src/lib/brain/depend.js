// What depends on what: an offer built on a specification, a contract built on the offer. Only a person states
// a link. Both ends decide who may see it.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission, scopeFor, canUseVisibility } from '../permissions.js';

const RANK = { shared: 0, restricted: 1, private: 2 };
export const keyOf = (kind, id) => `${kind}:${id}`;
/** Whose task it is to look at an item: the person who does the task, filed the current version, or stated the record. */
const NODES = {
  document: `SELECT d.id, d.title, d.visibility, d.owner_id, d.project_id, d.current_version_id AS ref, v.added_by AS responsible, 1 AS open FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id WHERE d.id`,
  memory_record: `SELECT id, title, visibility, owner_id, entity_id AS project_id, id AS ref, author_id AS responsible, status != 'rejected' AS open FROM memory_records WHERE id`,
  task: `SELECT id, title, visibility, CASE visibility WHEN 'private' THEN requester_id END AS owner_id, project_id, id AS ref, COALESCE(assignee_id, requester_id) AS responsible, status NOT IN ('done','cancelled') AS open FROM tasks WHERE id`,
};
/** Map of key to node for a list of { kind, id }. */
export async function loadNodes(db, refs) {
  const out = new Map();
  for (const kind of Object.keys(NODES)) {
    const ids = [...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id))];
    if (!ids.length) continue;
    for (const n of (await db.prepare(`${NODES[kind]} IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all()).results || []) out.set(keyOf(kind, n.id), { ...n, kind });
  }
  return out;
}
async function sight(db, user, sharedOnly) {
  const scopes = { document: await scopeFor(db, user, 'document.read'), memory_record: await scopeFor(db, user, 'memory.read'), task: await scopeFor(db, user, 'task.read') };
  return (n) => !!n && !!scopes[n.kind] && (n.visibility === 'shared' || !sharedOnly && (n.visibility === 'private' ? n.owner_id === user.id : canUseVisibility(scopes[n.kind], n.visibility)));
}

/** The approved version of a document that counts: the one approved last. */
export async function approvedVersion(db, documentId) {
  return (await db.prepare(`SELECT s.version_id AS id FROM document_states s JOIN document_versions v ON v.id = s.version_id
      WHERE v.document_id = ? AND s.state = 'approved' AND s.withdrawn_at IS NULL ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1`).bind(documentId).first())?.id || null;
}
const allLinks = async (db, before = '9999') => (await db.prepare('SELECT * FROM dependencies WHERE created_at <= ?').bind(before).all()).results || [];
function dependentsOf(links) {
  const map = new Map();
  for (const l of links) { const k = keyOf(l.on_kind, l.on_id); map.set(k, [...(map.get(k) || []), l]); }
  return map;
}

/** Records that `item` was built on `on`, or takes that back. versionId: the version of `on` that was meant. */
export async function linkItems(db, user, item, on, { versionId = null, remove = false, sharedOnly = false } = {}) {
  await requirePermission(db, user, 'memory.write');
  if (!NODES[item.kind] || !['document', 'memory_record'].includes(on.kind)) throw new HttpError(400, 'bad_request', 'only a document or a record can be depended on');
  const may = await sight(db, user, sharedOnly), nodes = await loadNodes(db, [item, on]);
  const a = nodes.get(keyOf(item.kind, item.id)), b = nodes.get(keyOf(on.kind, on.id));
  if (!may(a) || !may(b)) throw new HttpError(404, 'not_found', 'no such item');
  const where = [item.kind, item.id, on.kind, on.id];
  if (remove) {
    const gone = (await db.prepare('DELETE FROM dependencies WHERE item_kind = ? AND item_id = ? AND on_kind = ? AND on_id = ?').bind(...where).run()).meta.changes;
    if (!gone) throw new HttpError(404, 'not_found', 'these two are not linked');
  } else {
    if (a === b) throw new HttpError(400, 'bad_request', 'an item cannot depend on itself');
    const above = dependentsOf(await allLinks(db)), seen = new Set(), next = [keyOf(item.kind, item.id)];
    while (next.length) { const k = next.pop(); if (seen.has(k)) continue; seen.add(k); for (const l of above.get(k) || []) next.push(keyOf(l.item_kind, l.item_id)); }
    if (seen.has(keyOf(on.kind, on.id))) throw new HttpError(400, 'bad_request', 'this would make a circle: the second already depends on the first');
    const built = on.kind === 'document' ? versionId || await approvedVersion(db, on.id) || b.ref : null;
    await db.prepare(`INSERT INTO dependencies (id, item_kind, item_id, on_kind, on_id, on_version, added_by, created_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT (item_kind, item_id, on_kind, on_id) DO UPDATE SET on_version = excluded.on_version`).bind(newId('dep'), ...where, built, user.id, nowIso()).run();
  }
  await logEvent(db, { actor: userActor(user), type: remove ? 'dependency.removed' : 'dependency.stated', subjectKind: item.kind, subjectId: item.id, data: { on } });
  return { item: a, on: b };
}

/** What an item was built on, and everything that was built on it, near or far, as far as the person may see. */
export async function linksOf(db, user, item, { sharedOnly = false } = {}) {
  const links = await allLinks(db), may = await sight(db, user, sharedOnly);
  const nodes = await loadNodes(db, [item, ...links.flatMap((l) => [{ kind: l.item_kind, id: l.item_id }, { kind: l.on_kind, id: l.on_id }])]);
  if (!may(nodes.get(keyOf(item.kind, item.id)))) throw new HttpError(404, 'not_found', 'no such item');
  const above = dependentsOf(links), seen = new Set([keyOf(item.kind, item.id)]), next = [...seen], dependents = [];
  while (next.length) {
    const from = next.shift();
    for (const l of above.get(from) || []) {
      const k = keyOf(l.item_kind, l.item_id), n = nodes.get(k);
      if (seen.has(k) || !may(n)) continue;                                // what hangs on something hidden is not shown either
      seen.add(k); next.push(k); dependents.push({ ...n, through: from === keyOf(item.kind, item.id) ? null : nodes.get(from).title });
    }
  }
  return { depends_on: links.filter((l) => l.item_kind === item.kind && l.item_id === item.id).map((l) => nodes.get(keyOf(l.on_kind, l.on_id))).filter(may), dependents };
}

/**
 * Everything a change reaches. Each item is visited once, so a circle ends. The widest way counts: what is reached
 * over a private item is known only to that person, unless a shared way leads there too.
 */
export async function reached(db, source, start, at) {
  const above = dependentsOf(await allLinks(db, at)), found = new Set([keyOf(source.kind, source.id)]), next = [...start], refs = [source];
  while (next.length) {
    const l = next.pop(), k = keyOf(l.item_kind, l.item_id);
    if (found.has(k)) continue;
    found.add(k); refs.push({ kind: l.item_kind, id: l.item_id }); next.push(...(above.get(k) || []));
  }
  const nodes = await loadNodes(db, refs), origin = nodes.get(keyOf(source.kind, source.id));
  if (!origin) return [];
  const step = (l, from) => ({ link: l, from });
  const waiting = [[], [], []], done = new Set([keyOf(source.kind, source.id)]), out = [];
  const enter = (links, from) => { for (const l of links) { const n = nodes.get(keyOf(l.item_kind, l.item_id)); if (n) waiting[Math.max(from.rank, RANK[n.visibility])].push(step(l, from)); } };
  enter(start, { rank: RANK[origin.visibility], owner: origin.owner_id, node: null });
  for (let rank = waiting.findIndex((w) => w.length); rank >= 0; rank = waiting.findIndex((w) => w.length)) {
    const { link, from } = waiting[rank].shift(), k = keyOf(link.item_kind, link.item_id), node = nodes.get(k);
    if (done.has(k) || (from.owner && node.owner_id && from.owner !== node.owner_id)) continue;
    done.add(k);
    if (!node.open) continue;
    const here = { rank, owner: from.owner || node.owner_id || null, node };
    out.push({ node, via: from.node, visibility: Object.keys(RANK)[rank], owner: here.owner });
    enter(above.get(k) || [], here);
  }
  return out;
}

/** Items waiting for a review, each once with its latest reason. received: the person saw the notice or wrote on the task. */
export async function waitingReview(db, user, { sharedOnly = false } = {}) {
  const may = await sight(db, user, sharedOnly);
  const rows = (await db.prepare(`SELECT f.*, t.assignee_id, (t.last_update_at > t.created_at OR EXISTS (SELECT 1 FROM notices n WHERE n.task_id = f.task_id AND n.user_id = t.assignee_id AND n.read_at IS NOT NULL)) AS received
      FROM review_flags f LEFT JOIN tasks t ON t.id = f.task_id WHERE f.resolved_at IS NULL AND (t.id IS NULL OR t.status NOT IN ('done','cancelled')) ORDER BY f.created_at DESC, f.rowid DESC`).all()).results || [];
  const nodes = await loadNodes(db, rows.flatMap((f) => [{ kind: f.item_kind, id: f.item_id }, { kind: f.cause_kind, id: f.cause_id }]));
  // the way to an item may be narrower than its two ends
  const mayWay = (f) => may({ kind: f.item_kind, visibility: f.visibility, owner_id: f.owner_id });
  const out = new Map();
  for (const f of rows) {
    const k = keyOf(f.item_kind, f.item_id), n = nodes.get(k), cause = nodes.get(keyOf(f.cause_kind, f.cause_id));
    if (out.has(k) || !n?.open || !may(n) || !may(cause) || !mayWay(f)) continue;
    out.set(k, { id: n.ref, kind: n.kind, title: n.title, visibility: f.visibility, because: cause.title, what: f.what, since: f.created_at.slice(0, 10), assignee: f.assignee_id || null, received: !!f.received });
  }
  return [...out.values()];
}

/** Links whose source has moved on without a flag: built on an older version, or on a file that was never approved and has a newer one. */
export async function builtOnOlder(db, user, { sharedOnly = false } = {}) {
  const may = await sight(db, user, sharedOnly);
  const rows = (await db.prepare(`SELECT * FROM (SELECT l.*, COALESCE((SELECT s.version_id FROM document_states s JOIN document_versions v ON v.id = s.version_id WHERE v.document_id = d.id AND s.state = 'approved' AND s.withdrawn_at IS NULL ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1), d.current_version_id) AS counts
      FROM dependencies l JOIN documents d ON d.id = l.on_id WHERE l.on_kind = 'document') x
      WHERE counts != on_version AND NOT EXISTS (SELECT 1 FROM review_flags f WHERE f.item_kind = x.item_kind AND f.item_id = x.item_id AND f.cause_kind = 'document' AND f.cause_id = x.on_id AND f.resolved_at IS NULL)`).all()).results || [];
  const nodes = await loadNodes(db, rows.flatMap((l) => [{ kind: l.item_kind, id: l.item_id }, { kind: 'document', id: l.on_id }]));
  return rows.map((l) => [nodes.get(keyOf(l.item_kind, l.item_id)), nodes.get(keyOf('document', l.on_id))]).filter(([a, b]) => may(a) && a.open && may(b))
    .map(([a, b]) => ({ id: a.ref, kind: a.kind, title: a.title, visibility: RANK[a.visibility] > RANK[b.visibility] ? a.visibility : b.visibility, built_on: b.title }));
}
