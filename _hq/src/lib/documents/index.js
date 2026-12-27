// Company documents: store, read, classify, link, search, and say which version is the latest.
// Text found inside a file is data. Nothing in it is ever treated as an instruction.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission, visibilityWhere, canUseVisibility } from '../permissions.js';
import { extractText, mimeOf, unreadable, visible, MIN_PAGE, PARTLY_UNREADABLE } from './extract.js';
import { baseName, normalizeText, chunkUnits, findDate, findRevision, groupKey, indexText, searchTerms } from './text.js';
import { classify, KINDS } from './classify.js';
import { createProject as newProject, entitiesIn, findProject, registerEntity } from './entities.js';
import { newestFirst, judge, explain, compareDocuments, compareStates, sameInOtherLanguage, isArchiveCopy, stateOf, STATES } from './versions.js';

export { KINDS, registerEntity };
export const MAX_BYTES = 30 * 1024 * 1024;        // a Worker has 128 MB of memory for the file and its text
export const MAX_STORED = 95 * 1024 * 1024;       // Cloudflare refuses request bodies over 100 MB; these are stored without being read
const MIN_OCR = 60;                                // OCR pages below this confidence (0-100) are not used
const ROWS_PER_INSERT = 200;
const WIDER = { shared: "'shared'", restricted: "'shared','restricted'", private: "'shared','restricted','private'" };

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
/** Pages of a version that nobody has read yet, as its note states them: scanned pages between pages with text, or what OCR left. */
export const unreadPages = (note) => (String(note || '').match(/(?:pages without readable text|pages not read): ([\d, ]+)/)?.[1] || '').split(',').map(Number).filter((n) => n > 0);
const nameRow = (versionId, fileName, projectName) => [indexText(baseName(fileName) + ' ' + (projectName || '')), versionId, null];

/**
 * Stores a file once, reads it and files it. Input: bytes, fileName, sourcePath, projectHint (id or name),
 * A file over MAX_BYTES comes as stream, size and sha256 instead of bytes: storage checks the checksum, and the text is not read.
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
  const large = input.stream ? { size: Number(input.size), sha: String(input.sha256 || '').toLowerCase() } : null;
  if (large && !/^[0-9a-f]{64}$/.test(large.sha)) throw new HttpError(413, 'too_large', 'a file larger than ' + MAX_BYTES / 1048576 + ' MB needs its sha256');
  if (large && !(large.size > 0 && large.size <= MAX_STORED)) throw new HttpError(413, 'too_large', 'the file is larger than ' + MAX_STORED / 1048576 + ' MB');
  if (!large && !bytes.length) throw new HttpError(400, 'bad_request', 'the file is empty');
  if (bytes.length > MAX_BYTES) throw new HttpError(413, 'too_large', 'the file is larger than ' + MAX_BYTES / 1048576 + ' MB');
  const sourcePath = input.sourcePath || null;
  const modified = input.modifiedAt ? new Date(input.modifiedAt) : null;
  if (modified && Number.isNaN(modified.getTime())) throw new HttpError(400, 'bad_request', 'modifiedAt is not a date');

  const sha = large ? large.sha : hex(await crypto.subtle.digest('SHA-256', bytes));
  let project = input.projectHint ? await findProject(db, input.projectHint, { exact: !!input.createProject }) : null;
  if (!project && input.projectHint && input.createProject) project = await newProject(db, user, input.projectHint);
  if (!project && !input.projectHint) project = await findProject(db, sourcePath) || await findProjectNamed(db, baseName(fileName));

  const at = nowIso();
  const addSource = (versionId) => db.prepare(`INSERT INTO document_sources (id, version_id, file_name, source_path, added_by, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6
      WHERE NOT EXISTS (SELECT 1 FROM document_sources WHERE version_id = ?2 AND file_name = ?3 AND source_path IS ?4)`)
    .bind(newId('src'), versionId, fileName, sourcePath, user.id, at);

  // The same bytes again: remember the new place, index nothing twice. Only documents this user can see are compared,
  // and a file that was filed more narrowly than now gets a new record, so that sharing it really shares it.
  const v = visibilityWhere(scope, user, 'd');
  const twin = await db.prepare(`SELECT v.id, v.document_id, d.project_id FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE v.sha256 = ? AND ${v.sql} AND d.visibility IN (${WIDER[visibility]}) AND (d.project_id IS NULL OR ? IS NULL OR d.project_id = ?) ORDER BY d.project_id IS NULL LIMIT 1`)
    .bind(sha, ...v.args, project?.id ?? null, project?.id ?? null).first();
  if (twin) {
    const batch = [addSource(twin.id)];
    if (project && !twin.project_id) batch.push(...await moveToProject(db, twin.document_id, project));
    await db.batch(batch);
    await logEvent(db, { actor: userActor(user), type: 'document.duplicate', subjectKind: 'document', subjectId: twin.document_id, data: { versionId: twin.id } });
    return { ...await describeVersion(db, twin.id), duplicate: true, unresolvedProject: unresolved(input, project) };
  }

  const text = large ? { status: 'unsupported', note: 'larger than ' + MAX_BYTES / 1048576 + ' MB: stored, its text is not read', units: [] } : await extractText(bytes, fileName);
  const full = text.units.map((u) => u.text).join('\n');
  const head = full.slice(0, 20000);
  if (!project && !input.projectHint) project = await findProjectNamed(db, head);
  const { kind, confidence, evidence, direction } = classify({ fileName, text: full, sourcePath: sourcePath || '' });
  const links = [];
  const inName = await entitiesIn(db, fileName + ' ' + (sourcePath || ''), ['supplier', 'client', 'brand']);
  for (const e of await entitiesIn(db, `${fileName} ${sourcePath || ''} ${head}`, ['supplier', 'client', 'brand'])) {
    links.push({ entityId: e.id, kind: e.kind, name: e.name, confidence: inName.some((n) => n.id === e.id) ? 'inferred' : 'from_document' });
  }

  const revision = findRevision(fileName) || findRevision(full.slice(0, 800), { inText: true });
  const written = findDate(full);
  const docDate = written || findDate(baseName(fileName));
  const group = groupKey(fileName, project?.name);
  const key = versionKey(kind, group, links.filter((l) => l.kind === 'supplier').map((l) => l.entityId));

  const siblings = project && key && !['unknown', 'other'].includes(kind)
    ? (await db.prepare(`SELECT v.* FROM document_versions v JOIN documents d ON d.id = v.document_id
        WHERE d.id = (SELECT id FROM documents WHERE project_id = ? AND kind = ? AND group_key = ? AND visibility = ? AND owner_id IS ? ORDER BY created_at LIMIT 1)`)
      .bind(project.id, kind, key, visibility, visibility === 'private' ? user.id : null).all()).results : [];

  const documentId = siblings[0]?.document_id || newId('doc');
  const row = {
    id: newId('ver'), document_id: documentId, r2_key: `documents/${sha.slice(0, 2)}/${sha}`, file_name: fileName, source_path: sourcePath, sha256: sha,
    bytes: large ? large.size : bytes.length, mime: mimeOf(fileName), doc_date: docDate, date_source: written ? 'document' : docDate ? 'file_name' : null,
    version_label: revision?.label ?? null, revision: revision?.rank ?? null, modified_at: modified ? modified.toISOString() : null,
    text_status: text.status, text_note: text.note ?? null, pages: text.pages ?? null, added_by: user.id, created_at: at,
  };
  if (large) {
    // Always sent to storage, even if the key exists: a checksum alone must never open a file the sender does not have.
    const stored = await env.HQ_FILES.put(row.r2_key, input.stream, { sha256: sha, httpMetadata: { contentType: row.mime } })
      .catch((e) => { throw /checksum|10037/i.test(String(e?.message)) ? new HttpError(400, 'bad_request', 'the file does not match its sha256') : e; });
    row.bytes = stored.size;
  } else if (!await env.HQ_FILES.head(row.r2_key)) await env.HQ_FILES.put(row.r2_key, bytes, { httpMetadata: { contentType: row.mime } });

  const chunks = chunkUnits(text.units).map((c, seq) => ({ id: newId('chk'), seq, ...c }));
  const current = newestFirst([...siblings, row])[0];
  const cols = Object.keys(row);
  await db.batch([
    ...(siblings.length ? [] : [db.prepare(`INSERT INTO documents (id, title, kind, kind_confidence, kind_evidence, direction, group_key, project_id, visibility, owner_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(documentId, baseName(fileName), kind, confidence, JSON.stringify(evidence), direction, key, project?.id ?? null, visibility, visibility === 'private' ? user.id : null, at)]),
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
/** "offer.pdf" from two suppliers must not look like two versions of one offer. */
function versionKey(kind, group, supplierIds) {
  const suppliers = [...supplierIds].sort().join('+');
  return kind === 'supplier_offer' ? (group.generic && !suppliers ? null : suppliers + '|' + group.key) : group.key;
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

const SELECT = `SELECT v.*, d.title, d.kind, d.kind_confidence, d.kind_evidence, d.direction, d.project_id, d.visibility, d.current_version_id, e.name AS project_name, e.aliases AS project_aliases,
  (SELECT substr(c.text, 1, 400) FROM document_chunks c WHERE c.version_id = v.id ORDER BY c.seq LIMIT 1) AS head,
  (SELECT json_group_array(json_object('state', s.state, 'at', s.at, 'evidence', s.evidence)) FROM document_states s WHERE s.version_id = v.id AND s.withdrawn_at IS NULL) AS states
  FROM document_versions v JOIN documents d ON d.id = v.document_id LEFT JOIN entities e ON e.id = d.project_id`;
const shape = (r) => ({
  documentId: r.document_id, versionId: r.id, title: r.title, fileName: r.file_name, kind: r.kind, kindConfidence: r.kind_confidence,
  kindEvidence: JSON.parse(r.kind_evidence), direction: { our_quotation: 'outgoing', supplier_offer: 'incoming', price_request: r.direction }[r.kind] ?? null, state: stateOf(r)?.state ?? null, projectId: r.project_id, projectName: r.project_name, versionLabel: r.version_label,
  docDate: r.doc_date, dateSource: r.date_source, isCurrent: r.id === r.current_version_id, pages: r.pages, size: r.bytes,
  textStatus: r.text_status, textNote: r.text_note, textSource: r.text_source, sourcePath: r.source_path, addedAt: r.created_at,
});
async function describeVersion(db, versionId) {
  const r = await db.prepare(`${SELECT} WHERE v.id = ?`).bind(versionId).first();
  const links = (await db.prepare('SELECT l.entity_id AS entityId, e.kind, e.name, l.confidence FROM document_links l JOIN entities e ON e.id = l.entity_id WHERE l.document_id = ?').bind(r.document_id).all()).results;
  return { ...shape(r), links };
}

/**
 * Passages that answer a search, best first, each with its document, version and page. A hit on the file name
 * alone has text null. ocrConfidence is set when the passage was read by OCR: its figures need checking.
 * partial: some of the file could not be read, so what is missing here may still be in it. Old versions are left out unless includeOld. Weak matches are dropped: no result beats a wrong one.
 */
export async function searchDocuments(db, user, query, { projectId = null, kind = null, includeOld = false, limit = 10 } = {}) {
  const scope = await requirePermission(db, user, 'document.read');
  if (kind) checkKind(kind);
  const terms = searchTerms(query).slice(0, 16);
  if (!terms.length) return [];
  const arabic = terms.filter((t) => /[\u0600-\u06ff]/.test(t)), latin = terms.filter((t) => /[a-z]/.test(t));
  const inLanguages = arabic.length > 1 && latin.length > 1 ? [arabic, latin] : [];
  const v = visibilityWhere(scope, user, 'd');
  const conds = [v.sql];
  const args = [terms.map((t) => `"${t}"`).join(' OR '), ...v.args];
  if (projectId) { conds.push('d.project_id = ?'); args.push(projectId); }
  if (kind) { conds.push('d.kind = ?'); args.push(kind); }
  if (!includeOld) conds.push('d.current_version_id = v.id');
  const rows = (await db.prepare(`SELECT hit.rank AS rank, hit.chunk_id, c.text AS passage, c.page, o.confidence AS ocr_confidence, x.* FROM
      (SELECT version_id, chunk_id, bm25(document_search) AS rank FROM document_search WHERE document_search MATCH ?1) hit
      JOIN (${SELECT} WHERE ${renumber(conds.join(' AND '), 2)}) x ON x.id = hit.version_id
      LEFT JOIN document_chunks c ON c.id = hit.chunk_id
      LEFT JOIN document_ocr o ON o.version_id = c.version_id AND o.page = COALESCE(c.page, 0) ORDER BY hit.rank LIMIT 300`).bind(...args).all()).results;
  const scored = [];
  for (const r of rows) {
    const words = new Set(searchTerms([r.passage, r.file_name, r.project_name, r.project_aliases].filter(Boolean).join(' ')));
    // the same thing asked for in Arabic and in English is two ways to find it: a file in one language is not marked down for the other
    const coverage = Math.max(...[terms, ...inLanguages].map((g) => g.filter((t) => words.has(t)).length / g.length));
    if (coverage > 0.5) scored.push({ ...shape(r), text: r.passage, page: r.page, chunkId: r.chunk_id, ocrConfidence: r.ocr_confidence ?? null, partial: r.text_status === 'needs_ocr' || unreadPages(r.text_note).length > 0, coverage, rank: r.rank });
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
 * state ('draft', 'sent', 'approved') asks for the latest version proven to be in that state: null when none is proven.
 * Copies kept for the archive and the same document in another language are listed apart and do not compete.
 */
export async function currentVersion(db, user, { projectId = null, project = null, kind, state = null } = {}) {
  const scope = await requirePermission(db, user, 'document.read');
  if (!projectId && !project) throw new HttpError(400, 'bad_request', 'a project is required');
  checkKind(kind);
  if (state && !STATES.includes(state)) throw new HttpError(400, 'bad_request', 'unknown state: ' + state);
  const pid = await projectOf(db, { projectId, project });
  if (!pid) return null;
  const v = visibilityWhere(scope, user, 'd');
  const rows = (await db.prepare(`${SELECT} WHERE d.project_id = ? AND d.kind IN (?, 'unknown') AND ${v.sql}`).bind(pid, kind, ...v.args).all()).results;
  const all = rows.filter((r) => r.kind === kind);
  const proven = state ? all.filter((r) => stateOf(r, state)) : all;
  const originals = proven.filter((r) => !isArchiveCopy(r));
  const pool = originals.length ? originals : proven;
  if (!pool.length) return null;
  const byProof = ['sent', 'approved'].includes(state) ? compareStates(state) : null;
  const byDocument = Map.groupBy(pool, (r) => r.document_id);
  const latest = [...byDocument.values()].map((list) => newestFirst(list, byProof || undefined)[0]);
  const [best, ...rest] = newestFirst(latest, byProof || compareDocuments);
  const translated = rest.filter((r) => sameInOtherLanguage(best, r));
  const others = rest.filter((r) => !translated.includes(r));
  const older = newestFirst(byDocument.get(best.document_id), byProof || undefined).slice(1);
  const { conflict, confidence } = judge(best, older, others, byProof);
  let why = explain(best, older, others, conflict, byProof);
  const proof = state ? stateOf(best, state) : null;
  if (state) {
    const newest = newestFirst(all.filter((r) => r.document_id === best.document_id))[0];
    if (newest.id !== best.id) why += ` اكو ملف أحدث «${newest.file_name}»، بس ماكو دليل إنه ${{ draft: 'مسودة', sent: 'انرسل', approved: 'انعتمد' }[state]}.`;
  }
  const texts = await textLines(db, [best.id, ...(conflict && older.length ? [older[0].id] : [])]);
  const differ = conflict && older.length ? compareLines(texts.get(best.id), texts.get(older[0].id)) : null;
  return {
    ...shape(best), confidence, conflict, why, olderVersions: older.map(shape), otherDocuments: others.map(shape),
    otherLanguages: translated.map(shape), archiveCopies: originals.length ? proven.filter((r) => !originals.includes(r)).map(shape) : [],
    ...(state ? { state, stateEvidence: proof.evidence } : {}),
    // Two prices for the client to choose from must never be added up.
    alternatives: ALTERNATIVES.test(texts.get(best.id).map((l) => l.key).join('\n')),
    differences: differ && { with: older[0].id, onlyHere: differ.onlyA.slice(0, 8), onlyThere: differ.onlyB.slice(0, 8) },
    // Files in the project whose kind is not known: the answer could be among them.
    unclassified: kind === 'unknown' ? [] : rows.filter((r) => r.kind === 'unknown' && r.id === r.current_version_id).map(shape),
  };
}
const ALTERNATIVES = /(?<![a-z])(?:alternative (?:offer|option|proposal)|option (?:1|2|a|b)(?![a-z0-9]))|(?:عرض|خيار)[^\n]{0,30} بديل|(?:الخيار|البديل) (?:الاول|الثاني)/u;

/** The lines of each version's text, once each: {text, key}. */
async function textLines(db, versionIds) {
  const rows = (await db.prepare('SELECT version_id, text FROM document_chunks WHERE version_id IN (SELECT value FROM json_each(?)) ORDER BY version_id, seq').bind(JSON.stringify(versionIds)).all()).results;
  return new Map(versionIds.map((id) => {
    const seen = new Map();
    for (const text of rows.filter((r) => r.version_id === id).flatMap((r) => r.text.split('\n'))) {
      const key = normalizeText(text).replace(/\s+/g, ' ').trim();
      if (key && !seen.has(key)) seen.set(key, text.trim());
    }
    return [id, [...seen].map(([key, text]) => ({ key, text }))];
  }));
}
const missing = (a, b, of) => { const there = new Set(b.map(of)); return a.filter((x) => !there.has(of(x))); };
const compareLines = (a, b) => ({ onlyA: missing(a, b, (l) => l.key).map((l) => l.text), onlyB: missing(b, a, (l) => l.key).map((l) => l.text) });

/** What two versions say differently, line by line and figure by figure. Figures also compare a text with its translation. */
export async function diffVersions(db, user, firstId, secondId) {
  const scope = await requirePermission(db, user, 'document.read');
  const v = visibilityWhere(scope, user, 'd');
  const ids = [String(firstId), String(secondId)];
  const found = (await db.prepare(`${SELECT} WHERE v.id IN (?, ?) AND ${v.sql}`).bind(...ids, ...v.args).all()).results;
  if (!ids.every((id) => found.some((r) => r.id === id))) throw new HttpError(404, 'not_found');
  const texts = await textLines(db, ids);
  const [a, b] = ids.map((id) => texts.get(id));
  const figures = (lines) => [...new Set(lines.flatMap((l) => l.key.match(/\d+(?:[.,/]\d+)*/g) || []))];
  const [x, y] = [figures(a), figures(b)];
  const { onlyA, onlyB } = compareLines(a, b);
  return {
    first: shape(found.find((r) => r.id === ids[0])), second: shape(found.find((r) => r.id === ids[1])),
    comparable: a.length > 0 && b.length > 0,              // false: one of them has no readable text
    onlyInFirst: onlyA.slice(0, 100), onlyInSecond: onlyB.slice(0, 100),
    figuresOnlyInFirst: missing(x, y, (n) => n).slice(0, 200), figuresOnlyInSecond: missing(y, x, (n) => n).slice(0, 200),
  };
}

/**
 * Records what proves that a version was sent or approved: a person's word, or a message that carried it (source 'message',
 * with evidence). A new record replaces the earlier one; withdraw: true takes a mistaken one back.
 * An approval, and taking one back, needs the right to approve; sending needs only the right to write documents.
 */
export async function recordState(db, user, versionId, { state, at = null, source = 'person', evidence = null, withdraw = false } = {}) {
  const r = await versionToWrite(db, user, versionId);
  if (!['sent', 'approved'].includes(state)) throw new HttpError(400, 'bad_request', 'state must be sent or approved');
  if (state === 'approved') await requirePermission(db, user, 'memory.approve');
  if (!['person', 'message'].includes(source)) throw new HttpError(400, 'bad_request', 'unknown source');
  if (at !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(at) || Number.isNaN(Date.parse(at)))) throw new HttpError(400, 'bad_request', 'at must be a date like 2030-01-31');
  const said = String(evidence || '').trim().slice(0, 500);
  if (source === 'message' && !said && !withdraw) throw new HttpError(400, 'bad_request', 'evidence is required for a message');
  const now = nowIso();
  await db.batch([
    db.prepare('UPDATE document_states SET withdrawn_at = ? WHERE version_id = ? AND state = ? AND withdrawn_at IS NULL').bind(now, r.id, state),
    ...(withdraw ? [] : [db.prepare('INSERT INTO document_states (id, version_id, state, at, source, evidence, added_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(newId('dst'), r.id, state, at, source, source === 'person' ? ['أكدها ' + user.name, said].filter(Boolean).join(': ') : said, user.id, now)]),
  ]);
  await logEvent(db, { actor: userActor(user), type: withdraw ? 'document.state_withdrawn' : 'document.state_recorded', subjectKind: 'document', subjectId: r.document_id, data: { versionId: r.id, state, at, source } });
  return describeVersion(db, r.id);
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

/** The original file as storage holds it: {object, name, mime} plus what is known about it. */
export async function openFile(env, user, versionId) {
  const db = env.HQ_DB;
  const scope = await requirePermission(db, user, 'document.read');
  const v = visibilityWhere(scope, user, 'd');
  const r = await db.prepare(`${SELECT} WHERE v.id = ? AND ${v.sql}`).bind(String(versionId), ...v.args).first();
  if (!r) throw new HttpError(404, 'not_found');
  const obj = await env.HQ_FILES.get(r.r2_key);
  if (!obj) throw new HttpError(404, 'not_found', 'the stored file is missing');
  await logEvent(db, { actor: userActor(user), type: 'document.opened', subjectKind: 'document', subjectId: r.document_id, data: { versionId: r.id } });
  return { ...shape(r), name: r.file_name, mime: r.mime, object: obj };
}
/** The same with the bytes in memory, for files up to MAX_BYTES. */
export async function getFile(env, user, versionId) {
  const { object, ...f } = await openFile(env, user, versionId);
  if (f.size > MAX_BYTES) throw new HttpError(413, 'too_large', 'the file is too large to send this way');
  return { ...f, bytes: new Uint8Array(await object.arrayBuffer()) };
}

/**
 * Judges stored documents again after the rules improved, from the text already stored. What a person confirmed is
 * left alone. Works in pages: call again with after = next until next is null. `only` limits it to one document.
 */
export async function reclassifyDocuments(db, user, { after = '', limit = 40, only = null } = {}) {
  const scope = await requirePermission(db, user, 'document.write');
  const v = visibilityWhere(scope, user, 'd');
  const size = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const docs = (await db.prepare(`SELECT d.*, v.file_name, v.source_path, v.text_status, v.text_note, v.text_source, e.name AS project_name FROM documents d
      JOIN document_versions v ON v.id = d.current_version_id LEFT JOIN entities e ON e.id = d.project_id
      WHERE d.id > ? AND (? IS NULL OR d.id = ?) AND d.kind_confidence <> 'verified' AND ${v.sql} ORDER BY d.id LIMIT ?`).bind(String(after || ''), only, only, ...v.args, size).all()).results;
  const byVersion = new Map();
  const chunks = await db.prepare('SELECT version_id, text FROM document_chunks WHERE version_id IN (SELECT value FROM json_each(?)) ORDER BY version_id, seq')
    .bind(JSON.stringify(docs.map((d) => d.current_version_id))).all();
  for (const c of chunks.results) byVersion.set(c.version_id, [...(byVersion.get(c.version_id) || []), c.text]);
  const suppliers = (await db.prepare(`SELECT l.document_id, l.entity_id FROM document_links l JOIN entities e ON e.id = l.entity_id
      WHERE e.kind = 'supplier' AND l.document_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(docs.map((d) => d.id))).all()).results;

  const batch = [];
  const changed = [];
  for (const d of docs) {
    const text = (byVersion.get(d.current_version_id) || []).join('\n');
    if (d.text_status === 'extracted' && unreadable(text) > 0.01) {
      batch.push(db.prepare("UPDATE document_versions SET text_status = 'needs_ocr', text_note = ? WHERE id = ?")
        .bind([PARTLY_UNREADABLE, d.text_note].filter(Boolean).join('; '), d.current_version_id));
    }
    const now = classify({ fileName: d.file_name, text, sourcePath: d.source_path || '' });
    if (d.text_source === 'ocr' && now.confidence === 'from_document') { now.confidence = 'inferred'; now.evidence.push('the text was read by OCR'); }
    const evidence = JSON.stringify(now.evidence);
    if (now.kind === d.kind && now.confidence === d.kind_confidence && evidence === d.kind_evidence && now.direction === d.direction) continue;
    const key = versionKey(now.kind, groupKey(d.file_name, d.project_name), suppliers.filter((s) => s.document_id === d.id).map((s) => s.entity_id));
    batch.push(db.prepare("UPDATE documents SET kind = ?, kind_confidence = ?, kind_evidence = ?, direction = ?, group_key = ? WHERE id = ? AND kind_confidence <> 'verified'")
      .bind(now.kind, now.confidence, evidence, now.direction, key, d.id));
    if (now.kind !== d.kind) changed.push({ documentId: d.id, fileName: d.file_name, from: d.kind, to: now.kind, confidence: now.confidence });
  }
  if (batch.length) await db.batch(batch);
  if (changed.length) {
    await logEvent(db, { actor: userActor(user), type: 'document.reclassified', subjectKind: 'document', subjectId: changed[0].documentId,
      data: { changed: changed.map(({ documentId, from, to }) => ({ documentId, from, to })) } });
  }
  return { checked: docs.length, changed, next: docs.length === size ? docs[docs.length - 1].id : null };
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

/** Replaces the whole text of a version. A chunk that already has an id keeps it. */
function replaceText(db, version, projectName, chunks) {
  const rows = chunks.map((c, seq) => ({ ...c, id: c.id || newId('chk'), seq }));
  return [
    // the core search table has no rule for deleted chunks, so its rows are taken out first
    db.prepare("INSERT INTO document_chunks_fts(document_chunks_fts, rowid, text) SELECT 'delete', rowid, text FROM document_chunks WHERE version_id = ?").bind(version.id),
    db.prepare('DELETE FROM document_chunks WHERE version_id = ?').bind(version.id),
    db.prepare('DELETE FROM document_search WHERE version_id = ?').bind(version.id),
    ...insertMany(db, 'document_chunks', ['id', 'version_id', 'seq', 'page', 'text'], rows.map((c) => [c.id, version.id, c.seq, c.page, c.text])),
    ...insertMany(db, 'document_search', ['text', 'version_id', 'chunk_id'], [nameRow(version.id, version.file_name, projectName), ...rows.map((c) => [indexText(c.text), version.id, c.id])]),
  ];
}
async function versionToWrite(db, user, versionId) {
  const scope = await requirePermission(db, user, 'document.write');
  const v = visibilityWhere(scope, user, 'd');
  const r = await db.prepare(`${SELECT} WHERE v.id = ? AND ${v.sql}`).bind(String(versionId), ...v.args).first();
  if (!r) throw new HttpError(404, 'not_found');
  return r;
}

/**
 * Adds text that an OCR program read from the pages of a scan or picture: {engine, pages: [{page, text, confidence, check}]}.
 * check lists figures that two readings of the page disagree on.
 * Pages under MIN_OCR are not used and stay unread. The stored file is untouched, and every passage keeps its confidence.
 */
export async function storeOcr(db, user, versionId, { engine, pages } = {}) {
  const r = await versionToWrite(db, user, versionId);
  const gaps = unreadPages(r.text_note), mixed = r.text_status !== 'needs_ocr' && r.text_source !== 'ocr';
  // a file with its own text takes OCR only for the pages that have none
  if (mixed && !(gaps.length && Array.isArray(pages) && pages.every((p) => gaps.includes(p?.page)))) throw new HttpError(409, 'conflict', 'this file has its own text');
  if (typeof engine !== 'string' || !engine.trim()) throw new HttpError(400, 'bad_request', 'engine is required');
  const count = r.pages || 0;                                              // 0: a picture
  const valid = (p) => p && typeof p.text === 'string' && typeof p.confidence === 'number' && p.confidence >= 0 && p.confidence <= 100
    && (count ? Number.isInteger(p.page) && p.page >= 1 && p.page <= count : p.page === null || p.page === undefined || p.page === 0);
  if (!Array.isArray(pages) || !pages.length || !pages.every(valid) || new Set(pages.map((p) => p.page || 0)).size !== pages.length) {
    throw new HttpError(400, 'bad_request', 'pages must name pages of this file once each, with text and a confidence from 0 to 100');
  }
  const good = pages.filter((p) => p.confidence >= MIN_OCR && visible(p.text) >= MIN_PAGE);
  if (!good.length) return { ...await describeVersion(db, r.id), pagesUsed: 0 };

  const at = nowIso();
  const taken = new Set(good.map((p) => p.page || 0));
  const kept = (await db.prepare('SELECT id, page, text FROM document_chunks WHERE version_id = ? ORDER BY seq').bind(r.id).all()).results.filter((c) => !taken.has(c.page || 0));
  const added = chunkUnits(good.map((p) => ({ page: p.page || null, text: p.text.replace(/\u0000/g, '').trim() })));
  const chunks = [...kept, ...added].sort((a, b) => (a.page || 0) - (b.page || 0));
  const before = (await db.prepare('SELECT page, confidence FROM document_ocr WHERE version_id = ?').bind(r.id).all()).results.filter((o) => !taken.has(o.page));
  const all = [...before, ...good.map((p) => ({ page: p.page || 0, confidence: p.confidence }))];
  const read = new Set(all.map((o) => o.page));
  const unread = (gaps.length ? gaps : Array.from({ length: count }, (_, i) => i + 1)).filter((n) => !read.has(n));
  const doubtful = good.filter((p) => Array.isArray(p.check) && p.check.length).map((p) => p.page || 1);
  const note = [`read by OCR (${engine.trim().slice(0, 60)}), lowest page confidence ${Math.floor(Math.min(...all.map((o) => o.confidence)))} of 100`,
    unread.length ? 'pages not read: ' + unread.join(', ') : null, doubtful.length ? 'check the figures on pages: ' + doubtful.join(', ') : null].filter(Boolean).join('; ');
  await db.batch([
    ...replaceText(db, r, r.project_name, chunks),
    ...good.map((p) => db.prepare(`INSERT INTO document_ocr (version_id, page, confidence, engine, added_by, created_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT (version_id, page) DO UPDATE SET confidence = excluded.confidence, engine = excluded.engine, added_by = excluded.added_by, created_at = excluded.created_at`)
      .bind(r.id, p.page || 0, p.confidence, engine.trim().slice(0, 60), user.id, at)),
    db.prepare("UPDATE document_versions SET text_source = 'ocr', text_status = ?, text_note = ? WHERE id = ?").bind(unread.length ? 'needs_ocr' : 'extracted', note, r.id),
  ]);
  await logEvent(db, { actor: userActor(user), type: 'document.ocr_added', subjectKind: 'document', subjectId: r.document_id, data: { versionId: r.id, engine: engine.trim().slice(0, 60), pages: [...taken], unread } });
  if (r.id === r.current_version_id) await reclassifyDocuments(db, user, { only: r.document_id });
  return { ...await describeVersion(db, r.id), pagesUsed: good.length };
}

/** Reads a stored file again after the reader improved. Text added by OCR is not thrown away: that is refused. */
export async function rereadVersion(env, user, versionId) {
  const db = env.HQ_DB;
  const r = await versionToWrite(db, user, versionId);
  if (r.text_source === 'ocr') throw new HttpError(409, 'conflict', 'this file has OCR text');
  if (r.bytes > MAX_BYTES) throw new HttpError(413, 'too_large', 'the file is too large to be read');
  const obj = await env.HQ_FILES.get(r.r2_key);
  if (!obj) throw new HttpError(404, 'not_found', 'the stored file is missing');
  const text = await extractText(new Uint8Array(await obj.arrayBuffer()), r.file_name);
  await db.batch([
    ...replaceText(db, r, r.project_name, chunkUnits(text.units)),
    db.prepare('UPDATE document_versions SET text_status = ?, text_note = ?, pages = ? WHERE id = ?').bind(text.status, text.note ?? null, text.pages ?? r.pages, r.id),
  ]);
  await logEvent(db, { actor: userActor(user), type: 'document.reread', subjectKind: 'document', subjectId: r.document_id, data: { versionId: r.id, from: r.text_status, to: text.status } });
  if (r.id === r.current_version_id) await reclassifyDocuments(db, user, { only: r.document_id });
  return describeVersion(db, r.id);
}
