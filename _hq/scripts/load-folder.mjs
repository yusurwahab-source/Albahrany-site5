#!/usr/bin/env node
// Loads a folder from a person's computer into HQ, with that person's own sign-in. No dependencies (Node 20+).
//   node load-folder.mjs plan <folder> <workdir>          lists the files and writes map.json; sends nothing
//   node load-folder.mjs send <folder> <workdir> <url>    sends the files after map.json is confirmed
// The folder is only read. The lists hold real file names, so <workdir> stays on that computer and never goes into Git.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const READ_BYTES = 30 * 1024 * 1024;                         // above this HQ stores the file without reading it, and wants its checksum
const MAX_BYTES = 95 * 1024 * 1024;                          // the server's limit
const SIGN_IN = 'https://albahranygroup.com/workspace';      // HQ trusts the workspace's sign-in
const JUNK = /^(~\$|\.)|^(thumbs\.db|desktop\.ini)$|\.(tmp|lnk|crdownload)$/i;
const ROOT = '(files outside any folder)';

export const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
export const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2));

function scan(root) {
  const files = [];
  const skipped = [];
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix + e.name;
      if (JUNK.test(e.name)) { skipped.push({ path, why: 'temporary or system file' }); continue; }
      if (e.isDirectory()) { walk(join(dir, e.name), path + '/'); continue; }
      if (!e.isFile()) { skipped.push({ path, why: 'a link, not a file' }); continue; }
      const s = statSync(join(dir, e.name));
      if (!s.size) skipped.push({ path, why: 'empty' });
      else if (s.size > MAX_BYTES) skipped.push({ path, why: 'larger than 95 MB' });
      else files.push({ path, folder: prefix ? prefix.split('/')[0] : ROOT, size: s.size, modifiedAt: s.mtime.toISOString() });
    }
  };
  walk(root, '');
  return { files, skipped };
}

export function workdir(root, out) {
  const rel = relative(resolve(root), resolve(out));
  if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('the work folder must be outside the folder being loaded');
}

export function plan(root, out) {
  workdir(root, out);
  const found = scan(root);
  mkdirSync(out, { recursive: true });
  writeJson(join(out, 'plan.json'), found);
  const old = readJson(join(out, 'map.json'), { folders: {} }).folders;
  // The folder name is only a first suggestion. null means "belongs to no project".
  const folders = Object.fromEntries([...new Set(found.files.map((f) => f.folder))].map((f) => [f, f in old ? old[f] : f === ROOT ? null : f]));
  writeJson(join(out, 'map.json'), { confirmed: false, folders });
  return found;
}

export function accessToken() {
  try { return execFileSync('cloudflared', ['access', 'token', '-app=' + SIGN_IN], { encoding: 'utf8' }).trim(); }
  catch { throw new Error('please sign in first: cloudflared access login ' + SIGN_IN); }
}

export async function send(root, out, { url, fetch = globalThis.fetch, getToken = accessToken, log = console.log, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  workdir(root, out);
  const map = readJson(join(out, 'map.json'), {});
  if (map.confirmed !== true) throw new Error('map.json is not confirmed');
  const { files } = scan(root);
  const unknown = [...new Set(files.map((f) => f.folder))].filter((f) => !(f in map.folders));
  if (unknown.length) throw new Error('not in map.json: ' + unknown.join(', '));

  const doneFile = join(out, 'sent.json');
  const done = readJson(doneFile, {});
  let token = getToken();
  const result = { sent: 0, duplicates: 0, already: 0, failed: [] };

  const post = async (f) => {
    const target = new URL('/api/documents', url);
    const project = map.folders[f.folder];
    const query = { name: basename(f.path), path: f.path, modifiedAt: f.modifiedAt, ...(project ? { project, createProject: '1' } : {}) };
    for (const [k, v] of Object.entries(query)) target.searchParams.set(k, v);
    const body = readFileSync(join(root, f.path));
    if (body.length > READ_BYTES) target.searchParams.set('sha256', createHash('sha256').update(body).digest('hex'));
    for (let attempt = 0, renewed = false; ; attempt++) {
      let why;
      try {
        const res = await fetch(target, { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': token }, body });
        if (res.ok) return { data: await res.json() };
        if (res.status === 401) {
          if (renewed) throw Object.assign(new Error('HQ does not accept the sign-in; please sign in again'), { stop: true });
          renewed = true; token = getToken(); attempt--; continue;
        }
        why = res.status + ' ' + (await res.text()).slice(0, 200);
        if (res.status < 500 && res.status !== 429) return { why };
      } catch (e) { if (e.stop) throw e; why = String(e.message || e); }
      if (attempt >= 2) return { why };
      await wait(2000 * (attempt + 1));
    }
  };

  for (const [i, f] of files.entries()) {
    const stamp = f.size + '|' + f.modifiedAt;
    if (done[f.path]?.stamp === stamp) { result.already++; continue; }
    const { data, why } = await post(f);
    if (!data) { result.failed.push({ path: f.path, why }); log(`${i + 1}/${files.length} FAILED ${f.path}: ${why}`); continue; }
    result[data.duplicate ? 'duplicates' : 'sent']++;
    done[f.path] = { stamp, versionId: data.versionId, documentId: data.documentId, duplicate: data.duplicate, kind: data.kind, kindConfidence: data.kindConfidence, project: data.projectName, textStatus: data.textStatus, textNote: data.textNote };
    writeJson(doneFile, done);
    log(`${i + 1}/${files.length} ${data.duplicate ? 'duplicate' : data.textStatus} ${data.kind} ${f.path}`);
  }
  writeJson(join(out, 'result.json'), result);
  return result;
}

const count = (list, key) => list.reduce((m, x) => { const k = key(x); m[k] = (m[k] || 0) + 1; return m; }, {});

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, root, out, url] = process.argv.slice(2);
  try {
    if (cmd === 'plan' && root && out) {
      const p = plan(root, out);
      console.log(JSON.stringify({ files: p.files.length, megabytes: Math.round(p.files.reduce((n, f) => n + f.size, 0) / 1048576),
        perFolder: count(p.files, (f) => f.folder), perType: count(p.files, (f) => (f.path.match(/\.[^./]+$/)?.[0] || '(none)').toLowerCase()), skipped: p.skipped }, null, 2));
    } else if (cmd === 'send' && root && out && url) {
      const r = await send(root, out, { url });
      const all = Object.values(readJson(join(out, 'sent.json'), {}));
      console.log(JSON.stringify({ ...r, textStatus: count(all, (x) => x.textStatus), kinds: count(all, (x) => x.kind) }, null, 2));
      if (r.failed.length) process.exitCode = 1;
    } else throw new Error('usage: load-folder.mjs plan <folder> <workdir> | send <folder> <workdir> <url>');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
