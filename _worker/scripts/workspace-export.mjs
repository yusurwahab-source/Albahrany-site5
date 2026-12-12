// Full backup / export of the staff workspace to an ordinary folder on this computer:
//   <out>/files/<project>/<folder>/.../<file>   the original files, under their real names
//   <out>/trash/...                             files in the workspace trash (same layout)
//   <out>/checklists.md, <out>/checklists.csv   every project's checklist
//   <out>/important-messages.md, .csv            chat messages marked important (ordinary ones are temporary)
//   <out>/manifest.json                         folders, files (with their R2 keys) and checklists
// Needs a Wrangler login with access to the account (`npx wrangler login`). Nothing is changed online.
//
//   node _worker/scripts/workspace-export.mjs --out D:/backup/workspace-2026-12-12
//   node _worker/scripts/workspace-export.mjs --env staging --out ./ws-staging
//
// The output contains company files: keep it outside the repository.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WRANGLER = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const env = opt('env', '');
const out = resolve(opt('out', 'workspace-export-' + new Date().toISOString().slice(0, 10)));
const DB = env === 'staging' ? 'albahrany-db-staging' : 'albahrany-db';
const BUCKET = env === 'staging' ? 'albahrany-workspace-files-staging' : 'albahrany-workspace-files';
const envArgs = env ? ['--env', env] : [];

function wrangler(list, opts = {}) {
  return execFileSync(process.execPath, [WRANGLER, ...list], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}
function query(sql) {
  const res = JSON.parse(wrangler(['d1', 'execute', DB, '--remote', '--json', '--command', sql, ...envArgs]));
  return res[0].results;
}
/** A name that is safe as a file or folder name on Windows, macOS and Linux. */
function seg(name) {
  const s = String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  return (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) ? '_' + s : s) || '_';
}

console.log('exporting', DB, '+', BUCKET, '->', out);
const folders = query('SELECT id, parent_id, name, created_at, created_by FROM ws_folders');
const files = query('SELECT * FROM ws_files ORDER BY id');
const items = query('SELECT * FROM ws_checklist ORDER BY project_id, done, id');
const saved = query("SELECT c.id, c.project_id, c.author, c.text, c.created_at, c.important_by, c.important_at, c.audio_key, c.audio_type, c.audio_size, c.audio_ms, v.text AS transcript, v.uncertain AS transcript_uncertain FROM ws_chat c LEFT JOIN ws_voice_transcripts v ON v.message_id = c.id AND v.status = 'done' WHERE c.expires_at IS NULL ORDER BY c.project_id, c.id");

const byId = new Map(folders.map((f) => [f.id, f]));
const pathOf = (id) => { const p = []; for (let f = byId.get(id), n = 0; f && n < 50; f = byId.get(f.parent_id), n++) p.unshift(f.name); return p; };
mkdirSync(out, { recursive: true });
for (const f of folders) mkdirSync(join(out, 'files', ...pathOf(f.id).map(seg)), { recursive: true });

const used = new Set();
for (const f of files) {
  const dir = join(out, f.deleted_at ? 'trash' : 'files', ...pathOf(f.folder_id).map(seg));
  let target = join(dir, seg(f.name));
  if (used.has(target.toLowerCase())) target = join(dir, f.id + '-' + seg(f.name)); // two files may differ only by case
  used.add(target.toLowerCase());
  f.export_dir = dir;
  f.export_target = target;
  f.export_path = target.slice(out.length + 1).replace(/\\/g, '/');
}
// A re-run into the same folder only fetches what is missing. Since files and folders can be moved or
// renamed (Workspace V2), a re-run after such a change would leave the old copies beside the new
// ones, so it stops and asks for a new folder instead.
const oldManifest = join(out, 'manifest.json');
if (existsSync(oldManifest)) {
  const before = new Map(JSON.parse(readFileSync(oldManifest, 'utf8')).files.map((f) => [f.id, f.export_path]));
  const changed = files.filter((f) => before.has(f.id) && before.get(f.id) !== f.export_path);
  if (changed.length) {
    console.error(changed.length + ' file(s) were moved or renamed since the export in ' + out + ', e.g. ' + before.get(changed[0].id) + ' -> ' + changed[0].export_path);
    console.error('Export into a new folder (--out) so no stale copies are kept.');
    process.exit(2);
  }
}

let n = 0, bytes = 0, failed = [];
for (const f of files) {
  const dir = f.export_dir, target = f.export_target;
  delete f.export_dir; delete f.export_target;
  mkdirSync(dir, { recursive: true });
  if (existsSync(target) && statSync(target).size === f.size) { n++; bytes += f.size; continue; } // already there (re-run)
  try {
    wrangler(['r2', 'object', 'get', BUCKET + '/' + f.r2_key, '--remote', '--file', target, ...envArgs]);
    n++; bytes += f.size;
    process.stdout.write('\r' + n + '/' + files.length + ' files');
  } catch (e) {
    failed.push(f.export_path);
    console.error('\nfailed:', f.export_path, String(e.stderr || e.message).split('\n')[0]);
  }
}

// important voice messages: their recordings, linked from important-messages.md / .csv
let voices = 0;
for (const s of saved.filter((m) => m.audio_key)) {
  const dir = join(out, 'voice', seg(pathOf(s.project_id)[0] || String(s.project_id)));
  mkdirSync(dir, { recursive: true });
  const target = join(dir, s.created_at.slice(0, 10) + '-' + s.id + (s.audio_type === 'audio/mp4' ? '.m4a' : '.webm'));
  s.export_path = target.slice(out.length + 1).replace(/\\/g, '/');
  if (existsSync(target) && statSync(target).size === s.audio_size) { voices++; continue; } // already there (re-run)
  try {
    wrangler(['r2', 'object', 'get', BUCKET + '/' + s.audio_key, '--remote', '--file', target, ...envArgs]);
    voices++;
  } catch (e) {
    failed.push(s.export_path);
    console.error('\nfailed:', s.export_path, String(e.stderr || e.message).split('\n')[0]);
  }
}
// a voice message: its recording, plus the assistant's automatic transcript when there is one
const said = (s) => (s.audio_key ? '[رسالة صوتية، ' + Math.round(s.audio_ms / 1000) + ' ث] ' + s.export_path
  + (s.transcript ? ' — تفريغ آلي' + (s.transcript_uncertain ? ' (غير مؤكد)' : '') + ': ' + s.transcript : '') : s.text);

const projects = folders.filter((f) => f.parent_id === null).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
let md = '# قوائم المهام — Project checklists\n\nExported ' + new Date().toISOString() + '\n';
const csv = [['project', 'task', 'done', 'created_at', 'created_by', 'updated_at', 'updated_by']];
for (const p of projects) {
  const list = items.filter((i) => i.project_id === p.id);
  md += '\n## ' + p.name + '\n\n' + (list.length ? list.map((i) => '- [' + (i.done ? 'x' : ' ') + '] ' + i.text).join('\n') : '_(empty)_') + '\n';
  for (const i of list) csv.push([p.name, i.text, i.done ? 'yes' : 'no', i.created_at, i.created_by, i.updated_at, i.updated_by]);
}
const cell = (v) => '"' + String(v).replace(/"/g, '""') + '"';
writeFileSync(join(out, 'checklists.md'), md);
writeFileSync(join(out, 'checklists.csv'), '\ufeff' + csv.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'); // BOM: Excel reads Arabic
let smd = '# الرسائل المحفوظة — Important chat messages\n\nExported ' + new Date().toISOString() + '\n';
const scsv = [['project', 'author', 'sent_at', 'message', 'marked_by', 'marked_at']];
for (const p of projects) {
  const list = saved.filter((s) => s.project_id === p.id);
  if (!list.length) continue;
  smd += '\n## ' + p.name + '\n\n' + list.map((s) => '- **' + s.author + '** (' + s.created_at + '): ' + said(s).replace(/\n/g, '\n  ')).join('\n') + '\n';
  for (const s of list) scsv.push([p.name, s.author, s.created_at, said(s), s.important_by || '', s.important_at || '']);
}
writeFileSync(join(out, 'important-messages.md'), smd);
writeFileSync(join(out, 'important-messages.csv'), '\ufeff' + scsv.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n');
writeFileSync(join(out, 'manifest.json'), JSON.stringify({
  format: 'albahrany-workspace-export/1', exported_at: new Date().toISOString(), database: DB, bucket: BUCKET,
  folders: folders.map((f) => ({ ...f, path: pathOf(f.id) })),
  files: files.map((f) => ({ ...f, path: pathOf(f.folder_id) })),
  checklists: items,
  important_messages: saved,
}, null, 1));
console.log('\ndone: ' + n + ' files, ' + (bytes / 1048576).toFixed(1) + ' MB, ' + items.length + ' checklist items, ' + saved.length + ' important messages (' + voices + ' voice) -> ' + out);
if (failed.length) { console.error(failed.length + ' file(s) failed; run the same command again to retry only those.'); process.exitCode = 1; }
