// Unit tests for corporate memory rules (Workspace V2 Phase 4): search text, content scan, paths,
// the mirrored Markdown file and git blob ids. No network, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { normalise, terms, scan, pathFor, recordFile, gitBlobSha, ulid, UID_RE, checkContent, typeOk, areaFor, readmeFile, searchText as searchTextOf } from '../../src/lib/memory.js';

test('search text folds Arabic spelling variants, tashkeel, tatweel and digits', () => {
  assert.equal(normalise('أَحْمَد  إدارة آلة مدرسة مستشفى'), 'احمد اداره اله مدرسه مستشفي');
  assert.equal(normalise('مـــشروع ٢٠٢٦ Chiller'), 'مشروع 2026 chiller');
  assert.deepEqual(terms('ما هو قرار الإدارة بخصوص المبرد؟ a'), ['ما', 'هو', 'قرار', 'الاداره', 'بخصوص', 'المبرد']);
});

test('the content scan finds e-mail addresses, phone numbers and secrets, and passes ordinary text', () => {
  const k = (t) => scan({ title: 'x', tags: '', body: t }).map((x) => x.key);
  assert.deepEqual(k('اعتمدت الإدارة مبرّدًا بسعة 300 طن لمشروع المستشفى في 2026.'), []);
  assert.deepEqual(k('راسل ali@example.com'), ['email']);
  assert.deepEqual(k('الهاتف 0770 123 4567'), ['phone']);
  assert.deepEqual(k('رقم المورد +964 770 123 4567'), ['phone']);
  assert.deepEqual(k('الهاتف ٠٧٧٠١٢٣٤٥٦٧'), ['phone']);
  assert.deepEqual(k('password: Hunter2!'), ['secret']);
  assert.deepEqual(k('كلمة السر: 1234abcd'), ['secret']);
  assert.deepEqual(k('key ghp_abcdefghijklmnopqrstuvwxyz0123'), ['key']);
  assert.deepEqual(k('-----BEGIN PRIVATE KEY-----'), ['key']);
  // a model number, a year range and a quantity are not phone numbers
  assert.deepEqual(k('موديل 30XA-1002، من 2024 إلى 2026، الكمية 12500 م²'), []);
});

test('repository paths hold only uids and never move', () => {
  const uid = ulid();
  assert.match(uid, UID_RE);
  assert.equal(pathFor({ scope: 'company', area: 'policies', uid }), 'company/policies/' + uid + '.md');
  assert.equal(pathFor({ scope: 'company', area: 'suppliers', uid }), 'suppliers/' + uid + '.md');
  assert.equal(pathFor({ scope: 'company', area: 'profile', uid }), 'company/profile.md');
  assert.equal(pathFor({ scope: 'project', area: 'project', project_uid: 'P' + uid.slice(1), uid }), 'projects/P' + uid.slice(1) + '/' + uid + '.md');
  assert.ok(typeOk('company', 'policy') && !typeOk('company', 'decision') && typeOk('project', 'decision'));
  assert.equal(areaFor('company', 'lesson'), 'lessons-learned');
});

test('content checks: title and body required, certainty from the list, tags cleaned', () => {
  assert.equal(checkContent({ title: ' ', body: 'x' }).error, 'title');
  assert.equal(checkContent({ title: 'x', body: '' }).error, 'body');
  assert.equal(checkContent({ title: 'x', body: 'y', certainty: 'maybe' }).error, 'certainty');
  assert.deepEqual(checkContent({ title: 'قرار', body: 'نص', tags: 'تبريد، مستشفى, تبريد' }), { title: 'قرار', body: 'نص', tags: 'تبريد, مستشفى', certainty: 'confirmed' });
});

test('the mirrored file has front matter with display names only, and its git blob id matches git', async () => {
  const r = { uid: '01JF0000000000000000000000', scope: 'project', project_uid: '01JF0000000000000000000001', area: 'project', status: 'active',
    source_ref: 'chat:12@2026-12-12T10:00:00.000Z', original_author: 'ali@example.com', created_at: '2026-12-12T10:00:00.000Z', project_name: 'مستشفى' };
  const v = { version: 2, title: 'قرار "المبرد"', body: 'اعتُمد مبرّد بسعة 300 طن.', tags: 'تبريد, مستشفى', certainty: 'decision', type: 'decision',
    author: 'sara@example.com', decided_by: 'boss@example.com', decided_at: '2026-12-13T08:00:00.000Z' };
  const f = await recordFile(r, v);
  assert.ok(!f.includes('@example.com'), 'no e-mail addresses');
  assert.ok(!f.includes('@2026'), 'the source keeps its kind and id only');
  assert.match(f, /^---\nuid: 01JF0000000000000000000000\ntitle: "قرار \\"المبرد\\""\n/);
  assert.match(f, /\nauthor: "sara"\n/);
  assert.match(f, /\napproved_by: "boss"\n/);
  assert.match(f, /\nsource: "chat:12"\n/);
  assert.match(f, /\ncontent_sha256: [0-9a-f]{64}\n---\n\n# قرار "المبرد"\n\nاعتُمد/);
  assert.match(f, /المشروع: مستشفى\n$/);
  const git = execFileSync('git', ['hash-object', '--stdin'], { input: Buffer.from(f, 'utf8') }).toString().trim();
  assert.equal(await gitBlobSha(f), git);
  const sup = await recordFile({ ...r, status: 'superseded', superseded_by: '01JF0000000000000000000009' }, v);
  assert.match(sup, /هذا السجل مستبدَل/);
  assert.match(readmeFile([{ uid: 'A', status: 'obsolete' }]), /`A` — ملغى/);
});

test('memory:rebuild restores records from the mirrored files (disaster recovery)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { DatabaseSync } = await import('node:sqlite');
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ab-mem-'));
  try {
    const a = { uid: ulid(), scope: 'company', area: 'policies', status: 'active', source_ref: 'manual', original_author: 'ali@example.com', created_at: '2026-12-10T09:00:00.000Z' };
    const b = { uid: ulid(), scope: 'project', area: 'project', project_uid: ulid(), status: 'superseded', superseded_by: a.uid, source_ref: 'event:4', original_author: 'sara@example.com', created_at: '2026-12-11T09:00:00.000Z', project_name: 'مستشفى' };
    const va = { version: 3, title: 'سياسة "أ"', body: 'سطر أول\n\n---\nليس فاصل مشروع', tags: 'أ, ب', certainty: 'decision', type: 'policy', author: 'ali@example.com', decided_by: 'boss@example.com', decided_at: '2026-12-12T08:00:00.000Z' };
    const vb = { version: 1, title: 'قرار ب', body: 'نص ب', tags: '', certainty: 'confirmed', type: 'decision', author: 'sara@example.com', decided_by: 'boss@example.com', decided_at: '2026-12-11T10:00:00.000Z' };
    const files = [[pathFor(a), await recordFile(a, va)], [pathFor(b), await recordFile(b, vb)], ['README.md', readmeFile([])]];
    for (const [p, c] of files) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
    const sql = execFileSync(process.execPath, [join(here, '..', '..', 'scripts', 'memory-rebuild.mjs'), dir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE ws_folders (id INTEGER PRIMARY KEY, name TEXT, parent_id INTEGER);");
    db.exec(readFileSync(join(here, '..', '..', 'migrations', '0010_workspace_memory.sql'), 'utf8'));
    db.exec(sql);
    db.exec(sql); // twice: nothing doubles
    const recs = db.prepare('SELECT * FROM mem_records ORDER BY created_at').all();
    assert.equal(recs.length, 2);
    assert.equal(recs[0].uid, a.uid);
    assert.equal(recs[0].current_version, 3);
    assert.equal(recs[0].original_author, 'ali');
    assert.equal(recs[0].synced_blob, await gitBlobSha(files[0][1]), 'counted as already mirrored');
    assert.equal(recs[1].status, 'superseded');
    assert.equal(recs[1].project_uid, b.project_uid);
    const vers = db.prepare('SELECT * FROM mem_versions ORDER BY record_id').all();
    assert.equal(vers.length, 2);
    assert.equal(vers[0].title, 'سياسة "أ"');
    assert.equal(vers[0].body, va.body, 'the body comes back exactly');
    assert.equal(vers[0].tags, 'أ, ب');
    assert.equal(vers[1].body, 'نص ب', 'the project footer is not part of the body');
    assert.equal(recs[0].search_text, searchTextOf(va));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
