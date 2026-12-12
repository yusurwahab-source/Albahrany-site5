// Integration tests for Workspace V2 Phase 4 (brief D4, D5, D8), against the real worker running
// locally: memory records and versions, the approver list, the content scan, workspace-only
// storage, superseding, retiring, search, the project-deletion guard, and the one-way GitHub mirror.
// A small local server stands in for GitHub (GITHUB_TEST_BASE_URL, honoured only when
// ENVIRONMENT=test): it checks the App JWT against the App's public key, hands out an installation
// token, and keeps a tiny git repository in memory (refs, commits, trees, blob ids).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, verify, createHash } from 'node:crypto';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

const APPROVER = ADMIN;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\r?\n/g, '\\n');

// ------------------------------------------------------------------ GitHub stand-in
const blobSha = (s) => { const b = Buffer.from(s, 'utf8'); return createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + b.length + '\0'), b])).digest('hex'); };
const repo = { files: new Map(), trees: new Map(), commits: new Map(), head: null, calls: [], tokens: [], failNextPatch: null, lostNextPatch: false };
let n = 0;
const id = () => createHash('sha1').update(String(++n)).digest('hex');
function initRepo() {
  const t = id(); repo.trees.set(t, new Map([['README.md', blobSha('old readme')]]));
  const c = id(); repo.commits.set(c, { tree: t, parents: [], message: 'init' });
  repo.head = c;
}
const headTree = () => repo.trees.get(repo.commits.get(repo.head).tree);
const file = (path) => repo.files.get(headTree().get(path));
const commitsSinceInit = () => { let k = 0; for (let c = repo.head; repo.commits.get(c).parents.length; c = repo.commits.get(c).parents[0]) k++; return k; };
/** Edits a file directly "in GitHub" (to test the drift check). */
function editInGitHub(path, content) {
  const t = new Map(headTree()); const sha = blobSha(content); repo.files.set(sha, content); t.set(path, sha);
  const tid = id(); repo.trees.set(tid, t); const c = id(); repo.commits.set(c, { tree: tid, parents: [repo.head], message: 'web edit' }); repo.head = c;
}

let gh, w;
before(async () => {
  initRepo();
  gh = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const body = raw ? JSON.parse(raw) : null;
      const auth = req.headers.authorization || '';
      const url = new URL(req.url, 'http://x');
      repo.calls.push(req.method + ' ' + url.pathname);
      // App endpoints: a valid RS256 JWT signed by the App's key, issued by the App id
      if (url.pathname === '/repos/albahrany/memory-test/installation' || url.pathname.startsWith('/app/')) {
        const [h, p, s] = auth.replace(/^Bearer /, '').split('.');
        const okSig = s && verify('RSA-SHA256', Buffer.from(h + '.' + p), publicKey, Buffer.from(s, 'base64url'));
        const claims = okSig ? JSON.parse(Buffer.from(p, 'base64url')) : {};
        if (!okSig || claims.iss !== '424242' || claims.exp - claims.iat > 600) return send(401, { message: 'Bad credentials' });
        if (req.method === 'GET') return send(200, { id: 77 });
        if (req.method === 'POST' && url.pathname === '/app/installations/77/access_tokens') { repo.tokens.push(body); return send(201, { token: 'ghs_test_installation' }); }
        return send(404, { message: 'Not Found' });
      }
      if (auth !== 'token ghs_test_installation') return send(401, { message: 'Bad credentials' });
      const base = '/repos/albahrany/memory-test/git';
      let m;
      if (req.method === 'GET' && url.pathname === base + '/ref/heads/main') return send(200, { object: { sha: repo.head } });
      if (req.method === 'GET' && (m = url.pathname.match(/\/git\/commits\/(\w+)$/))) return send(200, { sha: m[1], tree: { sha: repo.commits.get(m[1]).tree } });
      if (req.method === 'GET' && (m = url.pathname.match(/\/git\/trees\/(\w+)$/))) {
        return send(200, { sha: m[1], tree: [...repo.trees.get(m[1])].map(([path, sha]) => ({ path, sha, type: 'blob', mode: '100644' })), truncated: false });
      }
      if (req.method === 'POST' && url.pathname === base + '/trees') {
        const t = new Map(repo.trees.get(body.base_tree));
        for (const e of body.tree) { const sha = blobSha(e.content); repo.files.set(sha, e.content); t.set(e.path, sha); }
        const tid = id(); repo.trees.set(tid, t); return send(201, { sha: tid });
      }
      if (req.method === 'POST' && url.pathname === base + '/commits') { const c = id(); repo.commits.set(c, { tree: body.tree, parents: body.parents, message: body.message }); return send(201, { sha: c }); }
      if (req.method === 'PATCH' && url.pathname === base + '/refs/heads/main') {
        if (repo.failNextPatch) { const st = repo.failNextPatch; repo.failNextPatch = null; editInGitHub('other.md', 'someone pushed'); return send(st, { message: 'Update is not a fast forward' }); }
        if (body.force !== false || repo.commits.get(body.sha).parents[0] !== repo.head) return send(422, { message: 'Update is not a fast forward' });
        repo.head = body.sha;
        if (repo.lostNextPatch) { repo.lostNextPatch = false; return send(502, { message: 'Bad gateway' }); } // written, but the answer is lost
        return send(200, { object: { sha: body.sha } });
      }
      return send(404, { message: 'Not Found' });
    });
  });
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  w = await startWorker({ scheduled: true, extraEnv: [
    'MEMORY_APPROVER_EMAILS=' + APPROVER + ', second-approver@example.com',
    "MEMORY_AUTHOR_NAMES='" + JSON.stringify({ [APPROVER]: 'Owner Name' }) + "'",
    'GITHUB_APP_ID=424242', "GITHUB_APP_PRIVATE_KEY='" + PEM + "'", 'MEMORY_REPO=albahrany/memory-test',
    'GITHUB_TEST_BASE_URL=http://127.0.0.1:' + gh.address().port,
  ] });
});
after(() => { if (w) w.stop(); if (gh) gh.close(); });

const tok = (email) => token({ email, aud: WS_AUD });
const call = async (path, method = 'GET', body, { email = STAFF } = {}) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok(email), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
};
const asApprover = { email: APPROVER };
const rows = (out) => JSON.parse(out)[0].results;
/** The sync runs after the response (waitUntil); this waits until the record reaches a final state. */
async function settled(uid, states = ['synced'], done = () => true) {
  for (let i = 0; i < 60; i++) {
    const r = (await call('memory/' + uid, 'GET', undefined, asApprover)).body.record;
    if (states.includes(r.sync_state) && done(r)) return r;
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error('sync did not settle for ' + uid);
}
const policy = (over = {}) => ({ scope: 'company', type: 'policy', title: 'سياسة الصيانة الدورية', body: 'تُجرى صيانة المبرّدات كل ثلاثة أشهر.', tags: 'صيانة, تبريد', certainty: 'decision', ...over });

test('a proposal waits for an approver; approval mirrors one file with display names only', async () => {
  const me = (await call('me')).body;
  assert.equal(me.memory.approver, false);
  assert.equal((await call('me', 'GET', undefined, asApprover)).body.memory.approver, true);
  assert.equal(me.memory.company_types.length, 9);

  const r = await call('memory', 'POST', policy());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'pending');
  const uid = r.body.uid;
  // not answering yet: no approved version
  assert.ok(!(await call('memory')).body.records.some((x) => x.uid === uid));
  assert.ok((await call('memory/queue')).body.pending.some((x) => x.uid === uid));
  // staff cannot approve
  assert.equal((await call('memory/' + uid + '/versions/1/approve', 'POST', {})).status, 403);
  // a staff member does not see mirror details
  assert.equal((await call('memory/' + uid)).body.record.sync_state, undefined);

  const a = await call('memory/' + uid + '/versions/1/approve', 'POST', {}, asApprover);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.sync, 'queued');
  const rec = await settled(uid);
  assert.equal(rec.path, 'company/policies/' + uid + '.md');
  const f = file('company/policies/' + uid + '.md');
  assert.ok(f, 'file mirrored');
  assert.ok(!/@example\.com/.test(f), 'no e-mail addresses in the file');
  assert.match(f, /\napproved_by: "Owner Name"\n/, 'a configured display name');
  assert.match(f, /\nauthor: "موظف-[0-9a-f]{6}"\n/, 'not derived from the address');
  assert.ok(!/\bstaff\b|\bowner\b/.test(f), 'no address local parts');
  assert.match(f, /\nstatus: active\n/);
  assert.equal(repo.commits.get(repo.head).message, 'memory: sync 1 records\n\n' + uid);
  assert.match(file('README.md'), /المرجع هو مساحة العمل/);
  // the installation token asked for this repository and contents only
  assert.deepEqual(repo.tokens.at(-1), { repositories: ['memory-test'], permissions: { contents: 'write', metadata: 'read' } });
  // the approved record answers and is found by search, with spelling variants
  assert.ok((await call('memory?q=' + encodeURIComponent('الصيانه الدوريّة'))).body.records.some((x) => x.uid === uid));
  assert.ok((await call('memory/similar?q=' + encodeURIComponent('صيانة دورية للمبردات'))).body.records.some((x) => x.uid === uid));
});

test('an edit waits as a new version while the approved one keeps answering', async () => {
  const uid = (await call('memory', 'POST', policy({ title: 'سياسة العروض', body: 'العرض صالح 30 يومًا.' }), )).body.uid;
  await call('memory/' + uid + '/versions/1/approve', 'POST', {}, asApprover);
  await settled(uid);
  const v2 = await call('memory/' + uid + '/versions', 'POST', { title: 'سياسة العروض', body: 'العرض صالح 45 يومًا.', certainty: 'decision' });
  assert.equal(v2.status, 201, JSON.stringify(v2.body));
  assert.equal(v2.body.version, 2);
  let g = (await call('memory/' + uid)).body;
  assert.equal(g.record.current_version, 1);
  assert.match(file('company/policies/' + uid + '.md'), /30 يومًا/);
  await call('memory/' + uid + '/versions/2/approve', 'POST', {}, asApprover);
  await settled(uid);
  g = (await call('memory/' + uid)).body;
  assert.equal(g.record.current_version, 2);
  assert.deepEqual(g.versions.map((v) => v.status), ['approved', 'approved']);
  assert.match(file('company/policies/' + uid + '.md'), /45 يومًا/);
  assert.match(file('company/policies/' + uid + '.md'), /\nversion: 2\n/);
  // an older pending version cannot be approved over a newer one
  await call('memory/' + uid + '/versions', 'POST', { title: 'x', body: 'y' });
  await call('memory/' + uid + '/versions', 'POST', { title: 'سياسة العروض', body: 'العرض صالح 60 يومًا.' });
  await call('memory/' + uid + '/versions/4/approve', 'POST', {}, asApprover);
  await settled(uid);
  g = (await call('memory/' + uid)).body;
  assert.equal(g.versions.find((v) => v.version === 3).status, 'rejected', 'overtaken by the newer approval');
  assert.equal((await call('memory/' + uid + '/versions/3/approve', 'POST', {}, asApprover)).status, 409);
});

test('the content scan blocks phone numbers and e-mail addresses until an approver confirms', async () => {
  const before = commitsSinceInit();
  const b = policy({ type: 'supplier', title: 'مورد المضخات', body: 'المورد: شركة الرافدين، الهاتف 0770 123 4567', approve: true });
  const r = await call('memory', 'POST', b, asApprover);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'scan');
  assert.deepEqual(r.body.found.map((x) => x.key), ['phone']);
  assert.equal(commitsSinceInit(), before, 'nothing written');
  // a staff proposal with the same text is accepted (nothing leaves the workspace before approval)…
  const p = await call('memory', 'POST', { ...b, approve: undefined });
  assert.equal(p.status, 201);
  // …and its approval is blocked the same way
  assert.equal((await call('memory/' + p.body.uid + '/versions/1/approve', 'POST', {}, asApprover)).status, 409);
  const ok = await call('memory', 'POST', { ...b, confirm_scan: true }, asApprover);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  await settled(ok.body.uid);
  assert.match(file('suppliers/' + ok.body.uid + '.md'), /0770 123 4567/);
  const audit = rows(w.sql("SELECT detail FROM audit_log WHERE action = 'ws:mem-approve' AND target = 'mem:" + ok.body.uid + "'"));
  assert.match(audit[0].detail, /scan-confirmed:phone/);
});

test('workspace-only records never reach GitHub and can be deleted for real; mirrored ones cannot', async () => {
  const calls = repo.calls.length;
  const r = await call('memory', 'POST', policy({ type: 'organisation', title: 'أرقام هواتف المهندسين', body: 'م. علي 0770 111 2222', storage: 'workspace', approve: true }), asApprover);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.sync, 'none');
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(repo.calls.length, calls, 'no GitHub call');
  assert.equal((await call('memory/' + r.body.uid, 'DELETE')).status, 403, 'staff cannot delete an approved record');
  assert.equal((await call('memory/' + r.body.uid, 'DELETE', undefined, asApprover)).status, 200);
  assert.equal(rows(w.sql("SELECT COUNT(*) n FROM mem_versions v JOIN mem_records r ON r.id = v.record_id WHERE r.uid = '" + r.body.uid + "'"))[0].n, 0);
  assert.equal((await call('memory/' + r.body.uid)).status, 404);
  // a mirrored record is kept: it can only be retired
  const g = (await call('memory?q=' + encodeURIComponent('سياسة الصيانة'))).body.records[0];
  const d = await call('memory/' + g.uid, 'DELETE', undefined, asApprover);
  assert.equal(d.status, 403);
  assert.equal(d.body.error, 'mirrored_keep');
  assert.equal((await call('memory/' + g.uid, 'PATCH', { storage: 'workspace' }, asApprover)).body.error, 'already_mirrored');
  // the author may withdraw a proposal that was never approved
  const mine = await call('memory', 'POST', policy({ title: 'اقتراح سحبته' }));
  assert.equal((await call('memory/' + mine.body.uid, 'DELETE')).status, 200);
});

test('superseding retires the old record in the same commit; retiring updates its file', async () => {
  const old = (await call('memory', 'POST', policy({ type: 'management_decision', title: 'قرار الدوام', body: 'الدوام من 8 إلى 4.', approve: true }), asApprover)).body.uid;
  await settled(old);
  const neu = await call('memory', 'POST', policy({ type: 'management_decision', title: 'قرار الدوام الجديد', body: 'الدوام من 8 إلى 3.', supersedes: old }));
  assert.equal(neu.status, 201, JSON.stringify(neu.body));
  const before = commitsSinceInit();
  await call('memory/' + neu.body.uid + '/versions/1/approve', 'POST', {}, asApprover);
  await settled(neu.body.uid);
  await settled(old);
  assert.ok(commitsSinceInit() - before <= 2);
  const msg = repo.commits.get(repo.head).message;
  assert.ok(msg.includes(neu.body.uid));
  const of = file('company/management-decisions/' + old + '.md');
  assert.match(of, /\nstatus: superseded\n/);
  assert.match(of, new RegExp('\\nsuperseded_by: ' + neu.body.uid + '\\n'));
  assert.match(of, /هذا السجل مستبدَل/);
  assert.match(file('README.md'), new RegExp(old));
  assert.ok(!(await call('memory')).body.records.some((x) => x.uid === old), 'superseded records are history only');
  assert.ok((await call('memory?status=retired')).body.records.some((x) => x.uid === old));
  // retire the new one
  assert.equal((await call('memory/' + neu.body.uid + '/obsolete', 'POST', {})).status, 403);
  assert.equal((await call('memory/' + neu.body.uid + '/obsolete', 'POST', {}, asApprover)).status, 200);
  await settled(neu.body.uid);
  assert.match(file('company/management-decisions/' + neu.body.uid + '.md'), /\nstatus: obsolete\n/);
  assert.equal((await call('memory/' + neu.body.uid + '/versions', 'POST', { title: 'x', body: 'y' })).body.error, 'retired');
});

test('the mirror is idempotent, retries a moved branch once, and flags edits made in GitHub', async () => {
  // a lost answer after the branch moved: the record stays queued, the next run writes nothing new
  repo.lostNextPatch = true;
  const uid = (await call('memory', 'POST', policy({ type: 'lesson', title: 'درس العزل', body: 'افحص العزل قبل التسليم.', approve: true }), asApprover)).body.uid;
  const r1 = await settled(uid, ['queued', 'failed'], (r) => r.sync_attempts > 0);
  assert.equal(r1.sync_attempts, 1);
  assert.ok(file('lessons-learned/' + uid + '.md'), 'the commit did land');
  const before = commitsSinceInit();
  const s = await call('memory/sync', 'POST', {}, asApprover);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.pushed, 0);
  assert.equal(commitsSinceInit(), before, 'no second write');
  assert.equal((await settled(uid)).sync_state, 'synced');

  // someone pushed to the branch meanwhile: one retry on the new head
  repo.failNextPatch = 422;
  const u2 = (await call('memory', 'POST', policy({ type: 'engineering', title: 'ضغط الاختبار', body: 'اختبار الأنابيب بضغط 1.5 مرة.', approve: true }), asApprover)).body.uid;
  await settled(u2);
  assert.ok(file('other.md'), 'the other push is kept');
  assert.ok(file('engineering-knowledge/' + u2 + '.md'));

  // a file edited directly in GitHub is flagged, not imported
  editInGitHub('lessons-learned/' + uid + '.md', 'changed on github');
  const u3 = (await call('memory', 'POST', policy({ type: 'commercial', title: 'شروط الدفع', body: 'دفعة مقدمة 30٪.', approve: true }), asApprover)).body.uid;
  await settled(u3);
  const d = await settled(uid, ['drift']);
  assert.equal(d.sync_error, 'changed');
  assert.equal((await call('memory/status', 'GET', undefined, asApprover)).body.counts.drift, 1);
  assert.equal((await call('memory/status')).status, 403);
  // the approver re-pushes the workspace version
  assert.equal((await call('memory/' + uid + '/resync', 'POST', {}, asApprover)).status, 200);
  await settled(uid);
  assert.match(file('lessons-learned/' + uid + '.md'), /افحص العزل/);
});

test('the five-minute schedule mirrors queued records; project records use a stable project uid', async () => {
  const pid = (await call('folders', 'POST', { name: 'مشروع الذاكرة', parent_id: null }, asApprover)).body.id;
  const r = await call('memory', 'POST', { scope: 'project', project_id: pid, type: 'decision', title: 'اعتماد المبرد', body: 'اعتُمد مبرد 300 طن.', certainty: 'decision' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await call('memory', 'POST', { scope: 'project', project_id: pid, type: 'policy', title: 'x', body: 'y' })).body.error, 'type');
  // approve in the database only (no request, so no run after the response), then run the schedule
  w.sql(`UPDATE mem_versions SET status = 'approved', decided_by = '${APPROVER}', decided_at = '2026-12-12T10:00:00.000Z' WHERE record_id = (SELECT id FROM mem_records WHERE uid = '${r.body.uid}')`);
  w.sql(`UPDATE mem_records SET current_version = 1, sync_state = 'queued', search_text = 'x' WHERE uid = '${r.body.uid}'`);
  const s = await fetch(w.base + '/__scheduled?cron=' + encodeURIComponent('*/5 * * * *'));
  assert.equal(s.status, 200);
  const rec = await settled(r.body.uid);
  const puid = rows(w.sql('SELECT uid FROM mem_projects WHERE project_id = ' + pid))[0].uid;
  assert.equal(rec.path, 'projects/' + puid + '/' + r.body.uid + '.md');
  const f = file(rec.path);
  assert.match(f, /المشروع: مشروع الذاكرة\n$/);
  assert.ok(!rec.path.includes('مشروع'), 'the path never holds the project name');
  // a project with memory records cannot be deleted
  const del = await call('folders/' + pid, 'DELETE', undefined, asApprover);
  assert.equal(del.status, 409);
  assert.equal(del.body.error, 'has_memory');
  // the export carries the memory tables
  const ex = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': tok(ADMIN), 'X-AB-WS': '1' } });
  assert.equal(ex.status, 200);
  const j = await ex.json();
  assert.ok(j.memory.records.some((x) => x.uid === r.body.uid));
  assert.ok(j.memory.versions.length > 0);
});

test('the company profile is one fixed file, edited only by new versions', async () => {
  const p = await call('memory', 'POST', policy({ type: 'profile', title: 'ملف الشركة', body: 'مجموعة البحراني: تبريد مركزي وأنظمة إطفاء.', approve: true }), asApprover);
  assert.equal(p.status, 201, JSON.stringify(p.body));
  await settled(p.body.uid);
  assert.ok(file('company/profile.md'));
  assert.equal((await call('memory', 'POST', policy({ type: 'profile', title: 'ثاني', body: 'x' }))).body.error, 'profile_exists');
  assert.equal((await call('memory/' + p.body.uid + '/obsolete', 'POST', {}, asApprover)).body.error, 'profile_fixed');
});
