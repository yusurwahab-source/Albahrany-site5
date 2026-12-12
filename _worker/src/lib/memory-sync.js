// The one-way GitHub mirror of approved memory records (Workspace V2 Phase 4, brief D5). D1 is the
// authority. One run: one lock, at most 50 records, one commit through the Git Data API (read the
// ref, the commit and the recursive tree; write one tree with inline contents, one commit, move the
// branch with force: false), then a drift check against the tree it read. Records are compared by
// git blob id, so a lost response never writes twice. About 8 subrequests whatever the record count.
import { recordFile, readmeFile, gitBlobSha, pathFor, scan, displayName, authorNames } from './memory.js';
import { repoClient, configured } from './github.js';
import { nowIso } from './util.js';

const BATCH = 50;
const MAX_ATTEMPTS = 12; // automatic retries (every five minutes); then «فشلت المزامنة» until someone retries
const BRANCH = 'main';
const LOCK = 'mem-sync';

async function takeLock(env) {
  const now = Date.now(), mine = now + 120000 + Math.floor(Math.random() * 1000);
  const r = await env.DB.prepare('INSERT INTO ws_locks (name, until) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE ws_locks.until < ?3')
    .bind(LOCK, mine, now).run();
  return r.meta.changes === 1 ? mine : 0;
}
const releaseLock = (env, mine) => env.DB.prepare('DELETE FROM ws_locks WHERE name = ?1 AND until = ?2').bind(LOCK, mine).run().catch(() => {});

const REC_COLS = `r.*, f.name AS project_name, v.version, v.title, v.body, v.tags, v.certainty, v.type AS v_type, v.author, v.decided_by, v.decided_at`;
const REC_FROM = `FROM mem_records r JOIN mem_versions v ON v.record_id = r.id AND v.version = r.current_version
  LEFT JOIN ws_folders f ON f.id = r.project_id`;
const asVersion = (x) => ({ version: x.version, title: x.title, body: x.body, tags: x.tags, certainty: x.certainty, type: x.v_type, author: x.author, decided_by: x.decided_by, decided_at: x.decided_at });

/** Is anything waiting? (one indexed query; the five-minute schedule calls this first) */
export async function syncPending(env, { manual = false } = {}) {
  if (!configured(env)) return false;
  const r = await env.DB.prepare(`SELECT 1 x FROM mem_records WHERE storage = 'github' AND (sync_state = 'queued'${manual ? " OR sync_state = 'failed'" : ''}) LIMIT 1`).first();
  return !!r;
}

/**
 * Runs one sync. Returns { ok, pushed, unchanged, drift, error? }. Never throws: failures are kept on
 * the records (attempts, last error) and shown to approvers.
 */
export async function runMemorySync(env, { manual = false } = {}) {
  if (!configured(env)) return { ok: false, error: 'github_off' };
  const lock = await takeLock(env);
  if (!lock) return { ok: false, error: 'sync_busy' };
  let rows = [];
  try {
    const states = manual ? "('queued', 'failed')" : "('queued')";
    rows = (await env.DB.prepare(`SELECT ${REC_COLS} ${REC_FROM} WHERE r.storage = 'github' AND r.sync_state IN ${states}
      ORDER BY r.updated_at LIMIT ${BATCH}`).all()).results;
    if (!rows.length) return { ok: true, pushed: 0, unchanged: 0, drift: 0 };
    // last guard: content with unconfirmed scan matches is never mirrored
    const blocked = rows.filter((x) => scan(x).length && x.scan_ok_version !== x.version);
    rows = rows.filter((x) => !blocked.includes(x));
    if (blocked.length) {
      await env.DB.prepare(`UPDATE mem_records SET sync_state = 'blocked', sync_error = 'scan' WHERE id IN (${blocked.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...blocked.map((x) => x.id)).run();
    }
    const files = [];
    const names = authorNames(env);
    const who = (e) => displayName(e, names, env.HASH_SALT);
    for (const x of rows) {
      const content = await recordFile(x, asVersion(x), who);
      files.push({ row: x, path: pathFor(x), content, blob: await gitBlobSha(content) });
    }
    const retired = (await env.DB.prepare(`SELECT uid, status, superseded_by FROM mem_records WHERE storage = 'github' AND status != 'active'
      AND current_version IS NOT NULL ORDER BY uid`).all()).results;
    const readme = readmeFile(retired);
    files.push({ row: null, path: 'README.md', content: readme, blob: await gitBlobSha(readme) });

    const gh = await repoClient(env);
    let pushed = 0, tree = null, truncated = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ref = await gh.get('/git/ref/heads/' + BRANCH);
      const head = ref.object.sha;
      const commit = await gh.get('/git/commits/' + head);
      const t = await gh.get('/git/trees/' + commit.tree.sha + '?recursive=1');
      truncated = !!t.truncated;
      tree = new Map(t.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
      const changed = files.filter((f) => tree.get(f.path) !== f.blob);
      if (!changed.length) break;
      const uids = changed.filter((f) => f.row).map((f) => f.row.uid);
      const nt = await gh.post('/git/trees', { base_tree: commit.tree.sha, tree: changed.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })) });
      const nc = await gh.post('/git/commits', { message: 'memory: sync ' + uids.length + ' records' + (uids.length ? '\n\n' + uids.join('\n') : ''), tree: nt.sha, parents: [head] });
      try {
        await gh.patch('/git/refs/heads/' + BRANCH, { sha: nc.sha, force: false });
        pushed = uids.length;
        break;
      } catch (e) {
        if (attempt === 0 && (e.status === 422 || e.status === 409)) continue; // the branch moved: read it again, once
        throw e;
      }
    }
    // mark what was written (unless the record changed again meanwhile: then it stays queued)
    const t = nowIso();
    const marks = files.filter((f) => f.row).map((f) => env.DB.prepare(`UPDATE mem_records SET sync_state = 'synced', synced_blob = ?1, sync_blob = ?1,
      synced_at = ?2, sync_attempts = 0, sync_error = NULL WHERE id = ?3 AND updated_at = ?4`).bind(f.blob, t, f.row.id, f.row.updated_at));
    // drift: a mirrored file that is missing or differs from what was last written
    const just = new Set(files.filter((f) => f.row).map((f) => f.row.id));
    const synced = (await env.DB.prepare(`SELECT id, uid, scope, area, project_uid, synced_blob FROM mem_records
      WHERE storage = 'github' AND sync_state = 'synced' AND synced_blob IS NOT NULL`).all()).results;
    // a truncated tree (very large repository) lists only part of the files: no drift verdicts then
    const drifted = truncated ? [] : synced.filter((x) => !just.has(x.id) && tree.get(pathFor(x)) !== x.synced_blob);
    for (const x of drifted) marks.push(env.DB.prepare("UPDATE mem_records SET sync_state = 'drift', sync_error = ?1 WHERE id = ?2")
      .bind(tree.has(pathFor(x)) ? 'changed' : 'missing', x.id));
    for (let i = 0; i < marks.length; i += 40) await env.DB.batch(marks.slice(i, i + 40));
    return { ok: true, pushed, unchanged: files.length - 1 - pushed, drift: drifted.length, blocked: blocked.length };
  } catch (e) {
    const code = String((e && e.code) || 'sync_error').slice(0, 40);
    console.error('memory sync', code, e && (e.detail || e.message));
    if (rows.length) {
      await env.DB.prepare(`UPDATE mem_records SET sync_attempts = sync_attempts + 1, sync_error = ?1,
          sync_state = CASE WHEN sync_attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END
        WHERE id IN (${rows.map((_, i) => '?' + (i + 2)).join(',')}) AND sync_state IN ('queued', 'failed')`).bind(code, ...rows.map((x) => x.id)).run();
    }
    return { ok: false, error: code };
  } finally {
    await releaseLock(env, lock);
  }
}
