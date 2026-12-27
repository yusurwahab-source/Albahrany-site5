// /api/workspace/files/* and folders/:id/move — Workspace V2 Phase 2 (docs/workspace-v2/concepts_brief.md
// D2 and D2b): the file index card for many files at once, moving many files, moving a folder, and
// copying a file. Moves change rows in D1 only: R2 objects, file ids, upload details and audit
// history stay as they are, and nothing is uploaded again. Nothing is ever overwritten: on a name
// clash the page chooses "keep both" (a numbered name) or "skip".
import { json, nowIso } from '../lib/util.js';
import { extOf } from '../lib/files.js';
import { cleanCategory, cleanDescription } from '../lib/file-index.js';
import { WS_LIMITS, auditStmt, audit, body, bad, allFolders, folderById, uniqueName, newKey, addFileRow } from './workspace.js';

// Up to 25 files per request: few statements per request (Workers Free counts D1 queries per
// invocation) and at most 100 bound values per statement (D1's limit).
const BATCH_MAX = 25;
const CONFLICT = new Set(['keep_both', 'skip']);

export async function handleFiles(request, env, user, path) {
  const m = request.method;
  let r;
  if (path === 'files/index' && m === 'POST') return indexMany(env, await body(request), user);
  if (path === 'files/move' && m === 'POST') return moveFiles(env, await body(request), user);
  if ((r = path.match(/^files\/(\d+)\/copy$/)) && m === 'POST') return copyFile(env, +r[1], await body(request), user);
  if ((r = path.match(/^folders\/(\d+)\/move$/)) && m === 'POST') return moveFolder(env, +r[1], await body(request), user);
  return null;
}

// ------------------------------------------------------------------ index card
/** Checks the index fields of a request: { category, description, ai_ok } with undefined = leave as
 *  is. Returns them cleaned, or { error }. */
export function readIndex(b) {
  const category = cleanCategory(b.category === 'auto' ? undefined : b.category);
  if (category === false) return { error: 'category' };
  const description = cleanDescription(b.description);
  if (description === false) return { error: 'description' };
  return { category, description, ai_ok: b.ai_ok };
}

/** Writes index fields to file rows (live ones, as loaded by the caller) in one D1 batch. Withdrawing
 *  the approval mark (ai_ok) also deletes the earlier assistant's cached reports that may mention the file. */
export async function applyIndex(env, files, index, user) {
  if (!files.length) return { changed: 0 };
  const ids = files.map((f) => f.id);
  const marks = ids.map((_, i) => '?' + (i + 1)).join(',');
  const n = ids.length;
  const stmts = [];
  const sets = [], vals = [];
  if (index.category !== undefined) { sets.push(`category = ?${n + 1 + vals.length}`); vals.push(index.category); }
  if (index.description !== undefined) { sets.push(`description = ?${n + 1 + vals.length}`); vals.push(index.description); }
  if (sets.length) stmts.push(env.DB.prepare(`UPDATE ws_files SET ${sets.join(', ')} WHERE deleted_at IS NULL AND id IN (${marks})`).bind(...ids, ...vals));
  const t = nowIso();
  let flipped = [];
  if (index.ai_ok !== undefined) {
    const on = index.ai_ok ? 1 : 0;
    flipped = files.filter((f) => (f.ai_ok ? 1 : 0) !== on);
    if (flipped.length) {
      const fids = flipped.map((f) => f.id);
      stmts.push(env.DB.prepare(`UPDATE ws_files SET ai_ok = ?${fids.length + 1}, ai_ok_by = ?${fids.length + 2}, ai_ok_at = ?${fids.length + 3}
        WHERE deleted_at IS NULL AND id IN (${fids.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...fids, on, user.email, t));
      stmts.push(auditMany(env, user.email, on ? 'ai-on' : 'ai-off', flipped.map((f) => ['file:' + f.id, f.name])));
      if (!on) stmts.push(forgetStmt(env, flipped));
    }
  }
  if (sets.length) stmts.push(auditStmt(env, user.email, 'index', 'files:' + ids.join(','), JSON.stringify({ category: index.category, description: index.description !== undefined })));
  if (stmts.length) await env.DB.batch(stmts);
  return { changed: n, ai_changed: flipped.length };
}

/** One statement that deletes every cached daily and project report (not ones someone chose to keep)
 *  made since the earliest of these files became available to the assistant: those are the only
 *  ones that can mention them, whatever the report says, whichever project the file was in then, and
 *  under whatever name. A report still being written when approval is withdrawn is not stored
 *  (insertReport in workspace-ai.js checks for that). */
export function forgetStmt(env, files) {
  const since = files.map((f) => f.ai_ok_at || f.created_at).sort()[0];
  return env.DB.prepare("DELETE FROM ws_ai_reports WHERE kind IN ('daily', 'project') AND kept_at IS NULL AND created_at >= ?1").bind(since);
}
/** One audit statement for many rows of the same action: rows = [[target, detail], …]. */
export function auditMany(env, actor, action, rows) {
  const vals = rows.map((_, i) => `(?1, ?2, ?3, ?${4 + i * 2}, ?${5 + i * 2})`).join(', ');
  return env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES ' + vals)
    .bind(nowIso(), actor, 'ws:' + action, ...rows.flatMap(([t, d]) => [String(t), String(d).slice(0, 500)]));
}

function cleanIds(v) {
  if (!Array.isArray(v) || !v.length || v.length > BATCH_MAX) return null;
  const ids = [...new Set(v.map(Number))];
  return ids.every((x) => Number.isSafeInteger(x) && x > 0) ? ids : null;
}
async function liveFiles(env, ids) {
  const rows = await env.DB.prepare(`SELECT * FROM ws_files WHERE deleted_at IS NULL AND id IN (${ids.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...ids).all();
  return rows.results.length === ids.length ? rows.results : null;
}

/** POST files/index { ids, category?, description?, ai_ok? }: one card for many files. */
async function indexMany(env, b, user) {
  const ids = cleanIds(b && b.ids);
  if (!ids) return bad('ids');
  const index = readIndex({ category: b.category, description: b.description, ai_ok: 'ai_ok' in b ? !!b.ai_ok : undefined });
  if (index.error) return bad(index.error);
  if (index.category === undefined && index.description === undefined && index.ai_ok === undefined) return bad('nothing');
  const files = await liveFiles(env, ids);
  if (!files) return bad('not_found', 404);
  return json({ ok: true, ...(await applyIndex(env, files, index, user)) });
}

// ------------------------------------------------------------------ names
const low = (s) => String(s).toLowerCase();
/** "name (2).ext", "name (3).ext"… the first one not in taken (lower-case names). */
function freeName(name, taken) {
  const ext = extOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 2; i < 1000; i++) {
    const n = `${stem} (${i})${ext ? '.' + ext : ''}`;
    if (!taken.has(low(n))) return n;
  }
  return `${stem} (${Date.now()})${ext ? '.' + ext : ''}`;
}
function readConflict(b) {
  const c = b && b.on_conflict;
  if (c == null) return null;
  return CONFLICT.has(c) ? c : false;
}

// ------------------------------------------------------------------ move files
/** POST files/move { ids, folder_id, on_conflict? }. Without on_conflict, any clash stops the whole
 *  move with 409 { conflicts: [names] }, so the page can ask. All or nothing, in one D1 batch. */
async function moveFiles(env, b, user) {
  const ids = cleanIds(b && b.ids);
  if (!ids) return bad('ids');
  const dest = +(b && b.folder_id);
  if (!dest || !(await folderById(env, dest))) return bad('not_found', 404);
  const onc = readConflict(b);
  if (onc === false) return bad('on_conflict');
  const files = await liveFiles(env, ids);
  if (!files) return bad('not_found', 404);
  const there = await env.DB.prepare('SELECT name FROM ws_files WHERE folder_id = ?1 AND deleted_at IS NULL').bind(dest).all();
  const taken = new Set(there.results.map((r) => low(r.name)));
  const plan = [], conflicts = [];
  let skipped = 0;
  for (const id of ids) {
    const f = files.find((x) => x.id === id);
    if (f.folder_id === dest) continue; // already there
    let name = f.name;
    if (taken.has(low(name))) {
      if (!onc) { conflicts.push(name); continue; }
      if (onc === 'skip') { skipped++; continue; }
      name = freeName(name, taken);
    }
    taken.add(low(name));
    plan.push({ f, name });
  }
  if (conflicts.length) return json({ ok: false, error: 'exists', conflicts }, 409);
  let moved = 0;
  if (plan.length) {
    // one UPDATE for the whole selection (new names by id) and one audit statement; all or nothing.
    // The unique index on live names stops a racing upload of the same name.
    const n = plan.length;
    const cases = plan.map((_, i) => `WHEN ?${2 + i * 2} THEN ?${3 + i * 2}`).join(' ');
    const idMarks = plan.map((_, i) => '?' + (2 + i * 2)).join(',');
    const upd = env.DB.prepare(`UPDATE ws_files SET folder_id = ?1, name = CASE id ${cases} END WHERE deleted_at IS NULL AND id IN (${idMarks})`)
      .bind(dest, ...plan.flatMap((p) => [p.f.id, p.name]));
    const log = auditMany(env, user.email, 'move', plan.map((p) => ['file:' + p.f.id, p.f.name + ' -> ' + p.name + ' @folder:' + dest]));
    try {
      const res = await env.DB.batch([upd, log]);
      moved = res[0].meta.changes;
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) return bad('changed', 409); // someone added the same name just now: nothing moved
      throw e;
    }
    if (moved !== n) console.error('move: expected', n, 'moved', moved);
  }
  return json({ ok: true, moved, skipped, renamed: plan.filter((p) => p.name !== p.f.name).length });
}

// ------------------------------------------------------------------ move a folder
/** One lock for all folder moves (a row in ws_locks, like ws_ai_locks), so two crossing moves are made
 *  one after the other and cannot build a loop. */
/** Resolves to this holder's token (its expiry, made unique), or 0 when the lock stays busy. */
async function takeTreeLock(env) {
  for (let i = 0; i < 5; i++) {
    const now = Math.floor(Date.now() / 1000);
    const mine = (now + 20) * 1000 + Math.floor(Math.random() * 1000); // expiry in ms, with a random tail
    const r = await env.DB.prepare('INSERT INTO ws_locks (name, until) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE ws_locks.until < ?3')
      .bind('tree', mine, now * 1000).run();
    if (r.meta.changes === 1) return mine;
    await new Promise((res) => setTimeout(res, 150 * (i + 1)));
  }
  return 0;
}
/** Releases the lock only if it is still this holder's (a move slower than 20 s may have lost it). */
const releaseTreeLock = (env, mine) => env.DB.prepare("DELETE FROM ws_locks WHERE name = 'tree' AND until = ?1").bind(mine).run().catch(() => {});

/** POST folders/:id/move { parent_id, on_conflict? }: a folder (never a project) into another folder or
 *  project. Checked on the server while the lock is held: not into itself or one of its own folders,
 *  never to the top level (that would make it a project), and no deeper than the depth limit. */
async function moveFolder(env, id, b, user) {
  const folder = await folderById(env, id);
  if (!folder) return bad('not_found', 404);
  if (folder.parent_id === null) return bad('is_project', 409);
  const dest = b && b.parent_id != null ? +b.parent_id : null;
  if (!dest) return bad('to_top');
  const onc = readConflict(b);
  if (onc === false) return bad('on_conflict');
  if (dest === folder.parent_id) return json({ ok: true, moved: 0 });
  const lock = await takeTreeLock(env);
  if (!lock) return bad('tree_busy', 409);
  try {
    const all = await allFolders(env);
    const now = all.byId.get(id);
    if (!now) return bad('not_found', 404);
    if (!all.byId.get(dest)) return bad('not_found', 404);
    const destPath = all.pathOf(dest);
    if (destPath.some((p) => p.id === id)) return bad('into_itself', 409);
    // levels in the moved folder's subtree, itself included
    const kids = new Map();
    for (const f of all.rows) if (f.parent_id !== null) (kids.get(f.parent_id) || kids.set(f.parent_id, []).get(f.parent_id)).push(f.id);
    const height = (fid, n = 0) => (n > 50 ? 1 : 1 + Math.max(0, ...(kids.get(fid) || []).map((c) => height(c, n + 1))));
    // a new folder may be made under a path of up to maxDepth folders (createFolder), so the deepest
    // folder after the move may sit at maxDepth + 1
    if (destPath.length + height(id) > WS_LIMITS.maxDepth + 1) return bad('depth', 409);
    const siblings = all.rows.filter((f) => f.parent_id === dest);
    let name = now.name;
    const taken = new Set(siblings.map((f) => low(f.name)));
    if (taken.has(low(name))) {
      if (!onc) return json({ ok: false, error: 'exists', conflicts: [name] }, 409);
      if (onc === 'skip') return json({ ok: true, moved: 0, skipped: 1 });
      for (let i = 2; taken.has(low(name)); i++) name = `${now.name} (${i})`;
    }
    let res;
    try {
      res = await env.DB.batch([
        env.DB.prepare('UPDATE ws_folders SET parent_id = ?1, name = ?2 WHERE id = ?3 AND parent_id = ?4').bind(dest, name, id, now.parent_id),
        auditStmt(env, user.email, 'move-folder', 'folder:' + id, now.name + ' -> ' + name + ' @folder:' + dest),
      ]);
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) return bad('changed', 409); // a folder of that name was made there just now
      throw e;
    }
    if (res[0].meta.changes !== 1) return bad('changed', 409);
    return json({ ok: true, moved: 1, name });
  } finally {
    await releaseTreeLock(env, lock);
  }
}

// ------------------------------------------------------------------ copy a file
/** POST files/:id/copy { folder_id, on_conflict? }: a new R2 object streamed from the original and a
 *  new file row. One file per request (the page sends them one by one, like uploads). The new key is
 *  recorded in ws_copies first, so the daily tidy-up removes it if the copy never finishes. The copy
 *  keeps the category and description but starts not available to the assistant. */
async function copyFile(env, id, b, user) {
  const f = await env.DB.prepare('SELECT * FROM ws_files WHERE id = ?1 AND deleted_at IS NULL').bind(id).first();
  if (!f) return bad('not_found', 404);
  const dest = +(b && b.folder_id);
  if (!dest || !(await folderById(env, dest))) return bad('not_found', 404);
  const onc = readConflict(b);
  if (onc === false) return bad('on_conflict');
  let name = f.name;
  const clash = await env.DB.prepare('SELECT id FROM ws_files WHERE folder_id = ?1 AND deleted_at IS NULL AND name = ?2 COLLATE NOCASE').bind(dest, name).first();
  if (clash) {
    if (!onc) return json({ ok: false, error: 'exists', conflicts: [name] }, 409);
    if (onc === 'skip') return json({ ok: true, skipped: 1 });
    name = await uniqueName(env, dest, name);
  }
  const src = await env.WS.get(f.r2_key);
  if (!src) return bad('missing', 404);
  const key = newKey();
  await env.DB.prepare('INSERT INTO ws_copies (r2_key, created_at, created_by) VALUES (?1, ?2, ?3)').bind(key, nowIso(), user.email).run();
  let row = null;
  try {
    const { readable, writable } = new FixedLengthStream(src.size);
    src.body.pipeTo(writable).catch(() => {});
    const obj = await env.WS.put(key, readable, { httpMetadata: src.httpMetadata, customMetadata: { name: encodeURIComponent(name), by: user.email } });
    if (!obj || obj.size !== src.size) throw new Error('incomplete copy');
    row = await addFileRow(env, dest, name, obj.size, f.type, key, user, { category: f.category, description: f.description, ai_ok: false }, 'copy');
    await env.DB.prepare('DELETE FROM ws_copies WHERE r2_key = ?1').bind(key).run();
    return json({ ok: true, ...row, from: f.id }, 201);
  } catch (e) {
    if (row) return json({ ok: true, ...row, from: f.id }, 201); // the file row exists; the tidy-up keeps its object
    await env.WS.delete(key).catch(() => {});
    await env.DB.prepare('DELETE FROM ws_copies WHERE r2_key = ?1').bind(key).run().catch(() => {});
    console.error('copy', e && e.message);
    return bad('copy_failed', 500);
  }
}

/** Daily: objects of copies that never finished (older than a day, no file row) are deleted. */
export async function tidyCopies(env, t) {
  const old = await env.DB.prepare('SELECT r2_key FROM ws_copies WHERE created_at < ?1 LIMIT 10').bind(new Date(Date.parse(t) - 86400000).toISOString()).all();
  for (const { r2_key: key } of old.results) {
    const used = await env.DB.prepare('SELECT id FROM ws_files WHERE r2_key = ?1').bind(key).first();
    if (!used) await env.WS.delete(key).catch(() => {});
    await env.DB.prepare('DELETE FROM ws_copies WHERE r2_key = ?1').bind(key).run();
  }
  if (old.results.length) await audit(env, 'schedule', 'copy-tidy', 'ws_copies', String(old.results.length));
}
