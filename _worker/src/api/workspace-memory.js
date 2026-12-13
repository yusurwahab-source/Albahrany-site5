// /api/workspace/memory… — corporate memory (Workspace V2 Phase 4, brief D4–D6, D8).
//
// Every member reads every record and may propose new records and new versions; approvers (secret
// MEMORY_APPROVER_EMAILS, separate from the workspace administrators) approve, reject, retire and
// may save straight as approved. An approved version keeps answering until a newer one is approved.
// AI never approves. Approved records with storage 'github' are mirrored to GitHub after a content
// scan (lib/memory-sync.js); storage 'workspace' records stay in D1 and can be deleted for real.
import { acceptSuggestion, reopenSuggestion } from './workspace-suggest.js';
import { json, nowIso } from '../lib/util.js';
import { COMPANY_TYPES, PROJECT_TYPES, CERTAINTY, typeOk, areaFor, ulid, UID_RE, checkContent, searchText, terms, scan, pathFor } from '../lib/memory.js';
import { runMemorySync, syncPending } from '../lib/memory-sync.js';
import { configured } from '../lib/github.js';
import { audit, auditStmt, body, bad } from './workspace.js';

export function isApprover(env, email) {
  return String(env.MEMORY_APPROVER_EMAILS || '').split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean).includes(email);
}
export function memoryMeta(env, user) {
  return { company_types: COMPANY_TYPES.map(({ key, label }) => ({ key, label })), project_types: PROJECT_TYPES, certainty: CERTAINTY,
    approver: isApprover(env, user.email), mirror: configured(env) ? env.MEMORY_REPO : null };
}

const LIST_MAX = 200;
const SOURCE_RE = /^(manual|chat:\d+@\d{4}-\d{2}-\d{2}T[\d:.]+Z|file:\d+@\d{4}-\d{2}-\d{2}T[\d:.]+Z|event:\d+|ai:\d+)$/;

export async function handleMemory(request, env, user, path, ctx) {
  if (path !== 'memory' && !path.startsWith('memory/')) return null;
  const m = request.method;
  const approver = isApprover(env, user.email);
  const q = new URL(request.url).searchParams;
  const later = (p) => { if (ctx && ctx.waitUntil) ctx.waitUntil(p.catch((e) => console.error('memory sync', e && e.message))); };
  let r;
  if (path === 'memory' && m === 'GET') return list(env, q, approver);
  if (path === 'memory' && m === 'POST') return create(env, user, approver, await body(request), later);
  if (path === 'memory/queue' && m === 'GET') return queue(env, user, approver);
  if (path === 'memory/similar' && m === 'GET') return similar(env, q);
  if (path === 'memory/status' && m === 'GET') return approver ? status(env) : bad('approver_only', 403);
  if (path === 'memory/sync' && m === 'POST') {
    if (!approver) return bad('approver_only', 403);
    const res = await runMemorySync(env, { manual: true });
    await audit(env, user.email, 'mem-sync', '', res.ok ? JSON.stringify({ pushed: res.pushed, drift: res.drift, blocked: res.blocked || 0 }) : 'error ' + res.error);
    return res.ok ? json({ ok: true, ...res }) : bad(res.error, res.error === 'sync_busy' ? 409 : 502);
  }
  if ((r = path.match(/^memory\/([0-9A-Z]{26})$/))) {
    if (m === 'GET') return getRecord(env, r[1], approver, user.email);
    if (m === 'PATCH') return setStorage(env, user, approver, r[1], await body(request));
    if (m === 'DELETE') return deleteRecord(env, user, approver, r[1]);
  }
  if ((r = path.match(/^memory\/([0-9A-Z]{26})\/versions$/)) && m === 'POST') return addVersion(env, user, approver, r[1], await body(request), later);
  if ((r = path.match(/^memory\/([0-9A-Z]{26})\/versions\/(\d+)\/(approve|reject|submit)$/)) && m === 'POST') {
    const b = (await body(request)) || {};
    if (r[3] === 'submit') return submitDraft(env, user, r[1], +r[2]);
    if (!approver) return bad('approver_only', 403);
    return r[3] === 'approve' ? approve(env, user, r[1], +r[2], b, later) : reject(env, user, r[1], +r[2], b);
  }
  if ((r = path.match(/^memory\/([0-9A-Z]{26})\/(obsolete|resync)$/)) && m === 'POST') {
    if (!approver) return bad('approver_only', 403);
    return r[2] === 'obsolete' ? obsolete(env, user, r[1], later) : resync(env, user, r[1], (await body(request)) || {}, later);
  }
  return null;
}

// ------------------------------------------------------------------ reading
const LIST_COLS = `r.uid, r.scope, r.project_id, f.name AS project, r.type, r.status, r.storage, r.current_version, r.superseded_by, r.supersedes,
  r.updated_at, r.sync_state, r.sync_error, v.title, v.certainty, v.tags,
  (SELECT COUNT(*) FROM mem_versions p WHERE p.record_id = r.id AND p.status = 'pending') AS pending`;
const LIST_FROM = `FROM mem_records r JOIN mem_versions v ON v.record_id = r.id AND v.version = r.current_version LEFT JOIN ws_folders f ON f.id = r.project_id`;
const hideSync = (row, approver) => (approver ? row : { ...row, sync_state: undefined, sync_error: undefined });

/** Approved records (with a current version), filtered; ?q= searches the approved text (D6). */
async function list(env, q, approver) {
  const where = ['r.current_version IS NOT NULL'], args = [];
  const st = q.get('status') || 'active';
  if (st === 'active') where.push("r.status = 'active'"); else if (st === 'retired') where.push("r.status != 'active'");
  const scope = q.get('scope');
  if (scope === 'company') where.push("r.scope = 'company'");
  if (scope === 'project') {
    where.push("r.scope = 'project'");
    const pid = Number(q.get('project_id'));
    if (pid) { args.push(pid); where.push('r.project_id = ?' + args.length); }
  }
  const type = q.get('type');
  if (type) { args.push(type); where.push('r.type = ?' + args.length); }
  const ts = terms(q.get('q') || '');
  for (const t of ts) { args.push('%' + t.replace(/[%_\\]/g, '\\$&') + '%'); where.push("r.search_text LIKE ?" + args.length + " ESCAPE '\\'"); }
  const rows = await env.DB.prepare(`SELECT ${LIST_COLS} ${LIST_FROM} WHERE ${where.join(' AND ')} ORDER BY r.updated_at DESC LIMIT ${LIST_MAX}`).bind(...args).all();
  return json({ ok: true, records: rows.results.map((x) => hideSync(x, approver)) });
}

/** Versions waiting for approval (everyone sees them; approvers act), and the caller's own drafts. */
async function queue(env, user, approver) {
  const cols = `r.uid, r.scope, r.project_id, f.name AS project, r.storage, r.current_version, r.supersedes, v.version, v.title, v.type, v.certainty, v.status, v.author, v.created_at`;
  const from = `FROM mem_versions v JOIN mem_records r ON r.id = v.record_id LEFT JOIN ws_folders f ON f.id = r.project_id`;
  const [pending, mine] = await env.DB.batch([
    env.DB.prepare(`SELECT ${cols} ${from} WHERE v.status = 'pending' ORDER BY v.created_at LIMIT 100`),
    env.DB.prepare(`SELECT ${cols} ${from} WHERE v.author = ?1 AND v.status IN ('draft', 'rejected') ORDER BY v.created_at DESC LIMIT 50`).bind(user.email),
  ]);
  return json({ ok: true, approver, pending: pending.results, mine: mine.results });
}

/** Records like the given text, so the author can choose «new», «new version of …» or «supersede …». */
async function similar(env, q) {
  const ts = terms(q.get('q') || '');
  if (!ts.length) return json({ ok: true, records: [] });
  const args = ts.map((t) => '%' + t.replace(/[%_\\]/g, '\\$&') + '%');
  const any = args.map((_, i) => "r.search_text LIKE ?" + (i + 1) + " ESCAPE '\\'").join(' OR ');
  const rows = (await env.DB.prepare(`SELECT ${LIST_COLS}, r.search_text ${LIST_FROM} WHERE r.status = 'active' AND (${any}) LIMIT 100`).bind(...args).all()).results;
  // score: terms found in the title count double
  const scored = rows.map((x) => {
    const title = searchText({ title: x.title, tags: '', body: '' });
    const s = ts.reduce((n, t) => n + (title.includes(t) ? 2 : x.search_text.includes(t) ? 1 : 0), 0);
    return { ...x, search_text: undefined, score: s };
  }).filter((x) => x.score >= Math.min(3, 2 * ts.length)).sort((a, b) => b.score - a.score).slice(0, 5); // one shared title word is not enough
  return json({ ok: true, records: scored.map((x) => hideSync(x, false)) });
}

async function getRecord(env, uid, approver, email) {
  const rec = await env.DB.prepare('SELECT r.*, f.name AS project FROM mem_records r LEFT JOIN ws_folders f ON f.id = r.project_id WHERE r.uid = ?1').bind(uid).first();
  if (!rec) return bad('not_found', 404);
  const versions = (await env.DB.prepare("SELECT version, title, body, tags, certainty, type, status, author, created_at, decided_by, decided_at, decision_note FROM mem_versions WHERE record_id = ?1 AND (status != 'draft' OR author = ?2) ORDER BY version DESC").bind(rec.id, email).all()).results; // a draft is its author's until submitted
  const source = await sourceInfo(env, rec.source_ref);
  const out = { ...rec, search_text: undefined, id: undefined, scan_ok_by: undefined, path: rec.storage === 'github' ? pathFor(rec) : null };
  if (!approver) Object.assign(out, { sync_state: undefined, sync_error: undefined, sync_blob: undefined, synced_blob: undefined, sync_attempts: undefined });
  const cur = versions.find((v) => v.version === rec.current_version);
  return json({ ok: true, record: out, versions, source, scan: approver && cur && rec.storage === 'github' ? scan(cur) : [] });
}

/** Where a record came from, and whether that source is still kept («المصدر لم يعد محفوظًا»). */
async function sourceInfo(env, ref) {
  let m;
  if ((m = /^chat:(\d+)@(.+)$/.exec(ref || ''))) {
    const c = await env.DB.prepare('SELECT project_id FROM ws_chat WHERE id = ?1 AND created_at = ?2 AND expires_at IS NULL').bind(+m[1], m[2]).first();
    return { kind: 'chat', kept: !!c, project_id: c ? c.project_id : null };
  }
  if ((m = /^file:(\d+)@(.+)$/.exec(ref || ''))) {
    const f = await env.DB.prepare('SELECT id, name FROM ws_files WHERE id = ?1 AND created_at = ?2 AND deleted_at IS NULL').bind(+m[1], m[2]).first();
    return { kind: 'file', kept: !!f, file_id: f ? f.id : null, name: f ? f.name : null };
  }
  if ((m = /^event:(\d+)$/.exec(ref || ''))) {
    const e = await env.DB.prepare('SELECT id, title FROM ws_events WHERE id = ?1').bind(+m[1]).first();
    return { kind: 'event', kept: !!e, title: e ? e.title : null };
  }
  if ((m = /^ai:(\d+)$/.exec(ref || ''))) {
    // from one of Maha's suggestions: kept while the saved message it came from is still saved
    const s = await env.DB.prepare(`SELECT c.id FROM ws_ai_suggestions s JOIN ws_chat c ON c.id = s.message_id AND c.created_at = s.message_at AND c.expires_at IS NULL
      WHERE s.id = ?1`).bind(+m[1]).first();
    return { kind: 'ai', kept: !!s, message_id: s ? s.id : null };
  }
  return { kind: 'manual', kept: true };
}

async function status(env) {
  const rows = (await env.DB.prepare("SELECT sync_state s, COUNT(*) n FROM mem_records WHERE storage = 'github' AND current_version IS NOT NULL GROUP BY sync_state").all()).results;
  return json({ ok: true, mirror: configured(env) ? env.MEMORY_REPO : null, counts: Object.fromEntries(rows.map((x) => [x.s, x.n])) });
}

// ------------------------------------------------------------------ writing
async function projectUid(env, pid) {
  const have = await env.DB.prepare('SELECT uid FROM mem_projects WHERE project_id = ?1').bind(pid).first();
  if (have) return have.uid;
  await env.DB.prepare('INSERT INTO mem_projects (project_id, uid) VALUES (?1, ?2) ON CONFLICT (project_id) DO NOTHING').bind(pid, ulid()).run();
  return (await env.DB.prepare('SELECT uid FROM mem_projects WHERE project_id = ?1').bind(pid).first()).uid;
}
async function projectName(env, rec) {
  if (rec.scope !== 'project' || !rec.project_id) return '';
  const p = await env.DB.prepare('SELECT name FROM ws_folders WHERE id = ?1').bind(rec.project_id).first();
  return p ? p.name : '';
}
const rowByUid = (env, uid) => env.DB.prepare('SELECT * FROM mem_records WHERE uid = ?1').bind(uid).first();
const scanBlock = (found) => json({ ok: false, error: 'scan', found }, 409);

async function create(env, user, approver, b, later) {
  if (!b || typeof b !== 'object') return bad('bad_body');
  const scope = b.scope === 'project' ? 'project' : b.scope === 'company' ? 'company' : null;
  if (!scope) return bad('scope');
  if (!typeOk(scope, b.type)) return bad('type');
  let pid = null, puid = null;
  if (scope === 'project') {
    pid = Number(b.project_id);
    const p = Number.isInteger(pid) && await env.DB.prepare('SELECT id FROM ws_folders WHERE id = ?1 AND parent_id IS NULL').bind(pid).first();
    if (!p) return bad('project');
  }
  const c = checkContent(b);
  if (c.error) return bad(c.error);
  const storage = b.storage === 'workspace' ? 'workspace' : 'github';
  const source = b.source_ref == null ? 'manual' : String(b.source_ref);
  if (!SOURCE_RE.test(source)) return bad('source');
  let supersedes = null;
  if (b.supersedes) {
    const old = UID_RE.test(String(b.supersedes)) && await rowByUid(env, String(b.supersedes));
    if (!old || old.status !== 'active' || old.current_version == null || old.type === 'profile' || b.type === 'profile') return bad('supersedes');
    supersedes = old.uid;
  }
  if (b.type === 'profile') {
    const p = await env.DB.prepare("SELECT uid FROM mem_records WHERE type = 'profile'").first();
    if (p) return json({ ok: false, error: 'profile_exists', uid: p.uid }, 409);
  }
  // from one of Maha's suggestions (brief D4): a person submits it, it stays «غير مؤكد», and an approver
  // approves it in a separate step: never approved in the same tap
  const sid = source.startsWith('ai:') ? +source.slice(3) : 0;
  if (sid) c.certainty = 'uncertain';
  const direct = approver && b.approve === true && !sid;
  if (direct && storage === 'github') {
    const found = scan({ ...c, project_name: scope === 'project' ? (await env.DB.prepare('SELECT name FROM ws_folders WHERE id = ?1').bind(pid).first()).name : '' });
    if (found.length && b.confirm_scan !== true) return scanBlock(found);
  }
  // only a pending memory suggestion, which is then marked accepted
  if (sid && !(await acceptSuggestion(env, sid, 'memory', user.email))) return bad('suggestion_used', 409);
  if (scope === 'project') puid = await projectUid(env, pid);
  const t = nowIso(), uid = ulid();
  const status = b.draft === true ? 'draft' : 'pending';
  let rec;
  try {
    rec = await env.DB.prepare(`INSERT INTO mem_records (uid, scope, project_id, project_uid, area, type, storage, supersedes, source_ref, original_author, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11) RETURNING id`)
      .bind(uid, scope, pid, puid, areaFor(scope, b.type), b.type, storage, supersedes, source, user.email, t).first();
  } catch (e) {
    if (sid) await reopenSuggestion(env, sid);
    if (b.type === 'profile' && /UNIQUE/i.test(String(e && e.message))) return json({ ok: false, error: 'profile_exists' }, 409); // created at the same moment
    throw e;
  }
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO mem_versions (record_id, version, title, body, tags, certainty, type, status, author, created_at)
      VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`).bind(rec.id, c.title, c.body, c.tags, c.certainty, b.type, status, user.email, t),
    auditStmt(env, user.email, 'mem-add', 'mem:' + uid, c.title),
  ]);
  if (direct) return approve(env, user, uid, 1, { confirm_scan: b.confirm_scan === true }, later, 201);
  return json({ ok: true, uid, version: 1, status }, 201);
}

async function addVersion(env, user, approver, uid, b, later) {
  if (!b || typeof b !== 'object') return bad('bad_body');
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  if (rec.status !== 'active') return bad('retired', 409);
  const c = checkContent(b);
  if (c.error) return bad(c.error);
  const type = b.type || rec.type;
  if (!typeOk(rec.scope, type) || (type === 'profile') !== (rec.type === 'profile')) return bad('type');
  const direct = approver && b.approve === true;
  if (direct && rec.storage === 'github') {
    const found = scan({ ...c, project_name: await projectName(env, rec) });
    if (found.length && b.confirm_scan !== true) return scanBlock(found);
  }
  const t = nowIso();
  let n;
  for (let i = 0; ; i++) {
    n = ((await env.DB.prepare('SELECT MAX(version) n FROM mem_versions WHERE record_id = ?1').bind(rec.id).first()).n || 0) + 1;
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO mem_versions (record_id, version, title, body, tags, certainty, type, status, author, created_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`).bind(rec.id, n, c.title, c.body, c.tags, c.certainty, type, b.draft === true ? 'draft' : 'pending', user.email, t),
        auditStmt(env, user.email, 'mem-version', 'mem:' + uid, 'v' + n),
      ]);
      break;
    } catch (e) {
      if (i || !/UNIQUE/i.test(String(e && e.message))) throw e; // someone added a version at the same moment: number again
    }
  }
  if (direct) return approve(env, user, uid, n, { confirm_scan: b.confirm_scan === true }, later, 201);
  return json({ ok: true, uid, version: n, status: b.draft === true ? 'draft' : 'pending' }, 201);
}

async function submitDraft(env, user, uid, n) {
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  const r = await env.DB.prepare("UPDATE mem_versions SET status = 'pending' WHERE record_id = ?1 AND version = ?2 AND status = 'draft' AND author = ?3").bind(rec.id, n, user.email).run();
  if (!r.meta.changes) return bad('not_found', 404);
  await audit(env, user.email, 'mem-submit', 'mem:' + uid, 'v' + n);
  return json({ ok: true });
}

async function approve(env, user, uid, n, b, later, okStatus = 200) {
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  if (rec.status !== 'active') return bad('retired', 409);
  const v = await env.DB.prepare('SELECT * FROM mem_versions WHERE record_id = ?1 AND version = ?2').bind(rec.id, n).first();
  if (!v || !['pending', 'draft'].includes(v.status) || (v.status === 'draft' && v.author !== user.email)) return bad('not_pending', 409);
  if (rec.current_version != null && n < rec.current_version) return bad('older', 409);
  const found = rec.storage === 'github' ? scan({ ...v, project_name: await projectName(env, rec) }) : [];
  if (found.length && b.confirm_scan !== true) return scanBlock(found);
  const t = nowIso();
  const mirror = rec.storage === 'github';
  const stmts = [
    env.DB.prepare("UPDATE mem_versions SET status = 'approved', decided_by = ?1, decided_at = ?2 WHERE id = ?3 AND status IN ('pending', 'draft')").bind(user.email, t, v.id),
    // older versions still waiting were overtaken by this one
    env.DB.prepare("UPDATE mem_versions SET status = 'rejected', decided_by = ?1, decided_at = ?2, decision_note = 'حلّت محلها نسخة أحدث معتمدة' WHERE record_id = ?3 AND version < ?4 AND status = 'pending'").bind(user.email, t, rec.id, n),
    env.DB.prepare(`UPDATE mem_records SET current_version = ?1, type = ?2, search_text = ?3, updated_at = ?4,
        sync_state = ?5, sync_attempts = 0, sync_error = NULL, scan_ok_by = ?6, scan_ok_version = ?7
      WHERE id = ?8 AND (current_version IS NULL OR current_version < ?1)`) // two approvals at once never move it back
      .bind(n, v.type, searchText(v), t, mirror ? 'queued' : 'none', found.length ? user.email : null, found.length ? n : null, rec.id),
    auditStmt(env, user.email, 'mem-approve', 'mem:' + uid, 'v' + n + (found.length ? ' scan-confirmed:' + found.map((x) => x.key).join(',') : '')),
  ];
  // the first approval of a record that replaces another one retires the old one (in the same commit)
  if (rec.supersedes && rec.current_version == null) {
    stmts.push(env.DB.prepare(`UPDATE mem_records SET status = 'superseded', superseded_by = ?1, updated_at = ?2,
        sync_state = CASE WHEN storage = 'github' AND current_version IS NOT NULL THEN 'queued' ELSE sync_state END WHERE uid = ?3 AND status = 'active'`).bind(uid, t, rec.supersedes));
    stmts.push(env.DB.prepare(`UPDATE mem_versions SET status = 'rejected', decided_by = ?1, decided_at = ?2, decision_note = 'استُبدل السجل'
      WHERE record_id = (SELECT id FROM mem_records WHERE uid = ?3) AND status IN ('pending', 'draft')`).bind(user.email, t, rec.supersedes));
  }
  await env.DB.batch(stmts);
  if (mirror) later(runMemorySync(env));
  return json({ ok: true, uid, version: n, status: 'approved', sync: mirror ? 'queued' : 'none' }, okStatus);
}

async function reject(env, user, uid, n, b) {
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';
  const r = await env.DB.prepare("UPDATE mem_versions SET status = 'rejected', decided_by = ?1, decided_at = ?2, decision_note = ?3 WHERE record_id = ?4 AND version = ?5 AND status IN ('pending', 'draft')")
    .bind(user.email, nowIso(), note || null, rec.id, n).run();
  if (!r.meta.changes) return bad('not_pending', 409);
  await audit(env, user.email, 'mem-reject', 'mem:' + uid, 'v' + n);
  return json({ ok: true });
}

async function obsolete(env, user, uid, later) {
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  if (rec.status !== 'active') return bad('retired', 409);
  if (rec.type === 'profile') return bad('profile_fixed', 409); // one fixed file: give it a new version instead
  const t = nowIso();
  const mirrored = rec.storage === 'github' && rec.current_version != null;
  await env.DB.batch([
    env.DB.prepare(`UPDATE mem_records SET status = 'obsolete', obsolete_at = ?1, obsolete_by = ?2, updated_at = ?1,
      sync_state = CASE WHEN ?3 THEN 'queued' ELSE sync_state END WHERE id = ?4`).bind(t, user.email, mirrored ? 1 : 0, rec.id),
    env.DB.prepare("UPDATE mem_versions SET status = 'rejected', decided_by = ?1, decided_at = ?2, decision_note = 'أُلغي السجل' WHERE record_id = ?3 AND status IN ('pending', 'draft')").bind(user.email, t, rec.id),
    auditStmt(env, user.email, 'mem-obsolete', 'mem:' + uid),
  ]);
  if (mirrored) later(runMemorySync(env));
  return json({ ok: true });
}

async function resync(env, user, uid, b, later) {
  const rec = await rowByUid(env, uid);
  if (!rec || rec.storage !== 'github' || rec.current_version == null) return bad('not_found', 404);
  const v = await env.DB.prepare('SELECT title, body, tags FROM mem_versions WHERE record_id = ?1 AND version = ?2').bind(rec.id, rec.current_version).first();
  const found = scan({ ...v, project_name: await projectName(env, rec) });
  const confirmed = rec.scan_ok_version === rec.current_version;
  if (found.length && !confirmed && b.confirm_scan !== true) return scanBlock(found);
  await env.DB.batch([
    env.DB.prepare(`UPDATE mem_records SET sync_state = 'queued', sync_attempts = 0, sync_error = NULL, updated_at = ?1,
      scan_ok_by = CASE WHEN ?3 THEN ?4 ELSE scan_ok_by END, scan_ok_version = CASE WHEN ?3 THEN current_version ELSE scan_ok_version END WHERE id = ?2`)
      .bind(nowIso(), rec.id, found.length && !confirmed ? 1 : 0, user.email),
    auditStmt(env, user.email, 'mem-resync', 'mem:' + uid, found.length && !confirmed ? 'scan-confirmed:' + found.map((x) => x.key).join(',') : ''),
  ]);
  later(runMemorySync(env));
  return json({ ok: true });
}

/** Storage can move to GitHub at any time; back to the workspace only while nothing was ever mirrored. */
async function setStorage(env, user, approver, uid, b) {
  if (!approver) return bad('approver_only', 403);
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  const to = b && b.storage;
  if (to !== 'github' && to !== 'workspace') return bad('storage');
  if (to === rec.storage) return json({ ok: true });
  // back to the workspace only while nothing can have reached GitHub (a queued or failed push may have)
  if (to === 'workspace' && (rec.synced_at || !['none', 'blocked'].includes(rec.sync_state))) return bad('already_mirrored', 409);
  // the checks are repeated in the statement: an approval and its sync may run at the same moment
  const r = to === 'workspace'
    ? await env.DB.prepare(`UPDATE mem_records SET storage = 'workspace', sync_state = 'none', updated_at = ?1
        WHERE id = ?2 AND storage = 'github' AND synced_at IS NULL AND sync_state IN ('none', 'blocked')`).bind(nowIso(), rec.id).run()
    : await env.DB.prepare(`UPDATE mem_records SET storage = 'github', updated_at = ?1,
        sync_state = CASE WHEN current_version IS NOT NULL AND status = 'active' THEN 'queued' ELSE 'none' END
        WHERE id = ?2 AND storage = 'workspace'`).bind(nowIso(), rec.id).run();
  if (!r.meta.changes) return bad(to === 'workspace' ? 'already_mirrored' : 'storage', 409);
  await audit(env, user.email, 'mem-storage', 'mem:' + uid, to);
  const now = await env.DB.prepare('SELECT sync_state FROM mem_records WHERE id = ?1').bind(rec.id).first();
  return json({ ok: true, sync: now.sync_state });
}

/** Real deletion: a workspace-only record (approvers), or a record never approved (its author too). */
async function deleteRecord(env, user, approver, uid) {
  const rec = await rowByUid(env, uid);
  if (!rec) return bad('not_found', 404);
  const neverApproved = rec.current_version == null && !rec.synced_at;
  const allowed = (approver && (rec.storage === 'workspace' && !rec.synced_at || neverApproved)) || (neverApproved && rec.original_author === user.email);
  if (!allowed) return bad(rec.storage === 'github' && !neverApproved ? 'mirrored_keep' : 'approver_only', 403);
  // the checks again in the statement (an approval may land at the same moment): nothing that may
  // have reached GitHub is deleted
  const gone = await env.DB.prepare(`DELETE FROM mem_records WHERE id = ?1 AND synced_at IS NULL AND (
      (storage = 'workspace' AND ?2 = 1) OR (current_version IS NULL AND sync_state IN ('none', 'blocked')))`).bind(rec.id, approver ? 1 : 0).run();
  if (!gone.meta.changes) return bad('mem_changed', 409);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mem_versions WHERE record_id = ?1').bind(rec.id),
    // deleted for real: the titles in the activity log go too (who did what, and when, stays)
    env.DB.prepare("UPDATE audit_log SET detail = '' WHERE target = ?1").bind('mem:' + uid),
    // the record it replaced is current again (otherwise it would point at a record that is gone)
    env.DB.prepare(`UPDATE mem_records SET status = 'active', superseded_by = NULL, updated_at = ?3,
        sync_state = CASE WHEN storage = 'github' AND synced_at IS NOT NULL THEN 'queued' ELSE sync_state END
      WHERE uid = ?1 AND superseded_by = ?2 AND status = 'superseded'`).bind(rec.supersedes || '', uid, nowIso()),
    auditStmt(env, user.email, 'mem-delete', 'mem:' + uid),
  ]);
  return json({ ok: true });
}

/** Five-minute schedule: mirrors what approvals queued (and retries failures) when nothing else ran. */
export async function runScheduledSync(env) {
  if (!(await syncPending(env))) return null;
  const res = await runMemorySync(env);
  // logged when it did something (runs with nothing to do are not, so the log stays readable)
  if (!res.ok || res.pushed || res.drift || res.blocked) await audit(env, 'schedule', 'mem-sync', '', res.ok ? JSON.stringify({ pushed: res.pushed, drift: res.drift, blocked: res.blocked || 0 }) : 'error ' + res.error);
  return res;
}
