// Disaster recovery for corporate memory (Workspace V2 Phase 4, brief D5): rebuilds the memory
// tables from a checkout of the private memory repository, so the repository stands on its own.
//
//   npm run memory:rebuild -- <path to the memory repository checkout> [> rebuild.sql]
//
// Writes SQL to stdout (nothing is changed by this script). Review it, then apply it with
//   npx wrangler d1 execute albahrany-db --remote --file rebuild.sql
// Records already in the database (same uid) are left alone (INSERT OR IGNORE). The current
// approved version of each record is restored; earlier versions are in the repository's git history.
// The repository holds display names, not e-mail addresses, so authors come back as names. Project
// records come back with their project uid; where the workspace no longer has that project, the
// project name (from the file) is listed at the end so an administrator can link it again.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

const root = process.argv[2];
if (!root) { console.error('usage: npm run memory:rebuild -- <memory repository checkout>'); process.exit(2); }

const UID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const sqlStr = (v) => (v == null || v === '' ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
const blobSha = (s) => { const b = Buffer.from(s, 'utf8'); return createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + b.length + '\0'), b])).digest('hex'); };
// the same folding as src/lib/memory.js normalise()
const normalise = (s) => String(s || '').replace(/[ً-ٰٟۖ-ۭـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0)).toLowerCase().replace(/\s+/g, ' ').trim();

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else if (name.endsWith('.md') && name !== 'README.md') out.push(p);
  }
  return out;
}
function value(raw) {
  const v = raw.trim();
  if (v.startsWith('"')) return JSON.parse(v);
  if (v.startsWith('[')) return JSON.parse(v);
  return v;
}
function parse(text) {
  const m = /^---\n([\s\S]*?)\n---\n\n# [^\n]*\n\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) fm[line.slice(0, i).trim()] = value(line.slice(i + 1)); }
  let body = m[2].replace(/^> \*\*هذا السجل (مستبدَل|ملغى)\*\*[^\n]*\n\n/, '');
  let project = null;
  const pm = /\n\n---\nالمشروع: ([^\n]*)\n$/.exec(body);
  if (pm) { project = pm[1]; body = body.slice(0, pm.index); } else body = body.replace(/\n$/, '');
  return { fm, body, project };
}

// (no BEGIN/COMMIT: D1 runs a --file in one batch and refuses explicit transactions)
const out = ['-- memory rebuild from ' + root.replace(/'/g, '') + ' at ' + new Date().toISOString()];
const projects = new Map();
let count = 0, skipped = 0;
for (const p of walk(root)) {
  const text = readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); // Git for Windows may check files out with CRLF
  const r = parse(text);
  const rel = relative(root, p).split(sep).join('/');
  if (!r || !UID.test(String(r.fm.uid || ''))) { console.error('skipped (not a memory record): ' + rel); skipped++; continue; }
  const f = r.fm, tags = Array.isArray(f.tags) ? f.tags.join(', ') : '';
  const approved = f.approved ? f.approved + 'T00:00:00.000Z' : null, created = f.created ? f.created + 'T00:00:00.000Z' : approved;
  if (f.scope === 'project' && f.project_uid) projects.set(f.project_uid, r.project);
  const search = normalise([f.title, tags, r.body].join(' \n '));
  out.push(`INSERT OR IGNORE INTO mem_records (uid, scope, project_id, project_uid, area, type, storage, status, current_version, supersedes, superseded_by, obsolete_at,
  source_ref, original_author, search_text, created_at, updated_at, sync_state, sync_blob, synced_blob, synced_at)
VALUES (${sqlStr(f.uid)}, ${sqlStr(f.scope)}, ${f.scope === 'project' ? `(SELECT project_id FROM mem_projects WHERE uid = ${sqlStr(f.project_uid)})` : 'NULL'}, ${sqlStr(f.project_uid)},
  ${sqlStr(f.area)}, ${sqlStr(f.type)}, 'github', ${sqlStr(f.status || 'active')}, ${Number(f.version) || 1}, ${sqlStr(f.supersedes)}, ${sqlStr(f.superseded_by)},
  ${f.obsolete ? sqlStr(f.obsolete + 'T00:00:00.000Z') : 'NULL'}, ${sqlStr(f.source || 'manual')}, ${sqlStr(f.original_author || f.author)}, ${sqlStr(search)},
  ${sqlStr(created)}, ${sqlStr(approved)}, 'synced', '${blobSha(text)}', '${blobSha(text)}', ${sqlStr(new Date().toISOString())});`);
  out.push(`INSERT OR IGNORE INTO mem_versions (record_id, version, title, body, tags, certainty, type, status, author, created_at, decided_by, decided_at, decision_note)
SELECT id, ${Number(f.version) || 1}, ${sqlStr(f.title)}, ${sqlStr(r.body)}, '${tags.replace(/'/g, "''")}', ${sqlStr(f.certainty || 'confirmed')}, ${sqlStr(f.type)}, 'approved',
  ${sqlStr(f.author)}, ${sqlStr(approved)}, ${sqlStr(f.approved_by)}, ${sqlStr(approved)}, 'أُعيد من مستودع الذاكرة'
FROM mem_records WHERE uid = ${sqlStr(f.uid)} AND NOT EXISTS (SELECT 1 FROM mem_versions v WHERE v.record_id = mem_records.id);`);
  count++;
}
process.stdout.write(out.join('\n') + '\n');
console.error(`${count} records, ${skipped} skipped.`);
if (projects.size) {
  console.error('Project records: link each project uid to a workspace project if the workspace lost it:');
  for (const [uid, name] of projects) console.error(`  ${uid}  ${name || ''}   →  INSERT INTO mem_projects (project_id, uid) VALUES (<project id>, '${uid}');  then  UPDATE mem_records SET project_id = <project id> WHERE project_uid = '${uid}';`);
}
