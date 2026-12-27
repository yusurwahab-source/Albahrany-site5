import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { makeRoutes } from '../../src/api/telegram.js';
import { runChannels } from '../../src/lib/channels/run.js';
import { HttpError } from '../../src/lib/util.js';

const TOKEN = '555:TEST-TOKEN', SECRET = 'hook_secret';
const GROUP = -100200;

/** Fake Telegram servers: records calls, serves files, fails on demand. */
function fakeTelegram() {
  const tg = { calls: [], files: {}, fail: [], nextId: 9000 };
  const ok = (result) => Response.json({ ok: true, result });
  tg.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/file/')) { tg.calls.push({ method: 'download' }); return new Response(tg.files[u.pathname.split('/').pop()].body); }
    if (u.pathname === '/dns-query') { tg.dnsAsked = u.searchParams.get('name'); return Response.json({ Answer: (tg.dns || []).map((data) => ({ type: 1, data })) }); }
    const method = u.pathname.split('/').pop();
    const body = init.body instanceof FormData ? Object.fromEntries(init.body) : JSON.parse(init.body);
    const f = tg.fail.findIndex((x) => x.method === method);
    tg.calls.push({ method, body, failed: f >= 0 });
    if (f >= 0) {
      const { network, ...e } = tg.fail.splice(f, 1)[0];
      if (network) throw new TypeError('connect failed ' + url);
      return Response.json({ ok: false, ...e }, { status: e.error_code });
    }
    if (method === 'getWebhookInfo') return ok(tg.info || { pending_update_count: 0 });
    if (method === 'getMe') return ok({ id: 555, is_bot: true, username: 'hq_test_bot' });
    if (method === 'getFile') return ok({ file_id: body.file_id, file_path: 'documents/' + body.file_id });
    return ok(method.startsWith('send') ? { message_id: tg.nextId++ } : true);
  };
  tg.sent = () => tg.calls.filter((c) => c.method === 'sendMessage' && !c.failed).map((c) => c.body);
  return tg;
}

async function setup(over = {}) {
  const db = makeDb(); const users = await seedUsers(db);
  const tg = fakeTelegram();
  const r2 = new Map();
  const env = { HQ_DB: db, ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_BOT_USERNAME: 'hq_test_bot',
    HQ_FILES: { puts: 0, async put(k, v) { this.puts++; r2.set(k, new Uint8Array(v)); }, async get(k) { return r2.has(k) ? { arrayBuffer: async () => r2.get(k).buffer } : null; } } };
  const brain = [];
  const deps = { fetch: tg.fetch, sleep: async () => {}, handleMessage: async (_e, user, m) => { brain.push({ user, ...m }); return { conversationId: m.conversationId, reply: 'رد: ' + m.text, sources: [], files: [], pending: [] }; }, ...over };
  const routes = makeRoutes(deps);
  const hook = routes.find((r) => r.pattern.test('/telegram/webhook'));
  assert.equal(hook.public, true);
  const post = async (update, secret = SECRET) => {
    const waits = [];
    const request = new Request('https://hq.test/telegram/webhook', { method: 'POST', body: JSON.stringify(update), headers: secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {} });
    const res = await hook.handler(request, env, null, [], { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    return res;
  };
  const row = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const rows = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  return { db, users, tg, env, r2, brain, deps, routes, post, row, rows };
}
let uid = 1;
const msg = (over = {}, from = 1001) => ({ update_id: uid++, message: { message_id: uid + 100, date: 1798300000, chat: { id: from, type: 'private' }, from: { id: from, is_bot: false, first_name: 'X' }, text: 'مرحبا', ...over } });
const groupMsg = (over = {}, from = 1001) => msg({ chat: { id: GROUP, type: 'supergroup', title: 'Test group' }, ...over }, from);
const at = (min) => Date.now() + min * 60e3;

test('webhook refuses a wrong, missing or unconfigured secret', async () => {
  const s = await setup();
  assert.equal((await s.post(msg(), 'nope')).status, 401);
  assert.equal((await s.post(msg(), null)).status, 401);
  delete s.env.TELEGRAM_WEBHOOK_SECRET;
  assert.equal((await s.post(msg(), 'undefined')).status, 401);
  assert.equal(s.brain.length, 0);
});

test('a private message reaches the brain with identity and the reply goes back to it', async () => {
  const s = await setup();
  const u = msg({ reply_to_message: { message_id: 7, from: { id: 555, is_bot: true }, text: 'سؤال سابق' } });
  assert.equal((await s.post(u)).status, 200);
  const [b] = s.brain;
  assert.equal(b.user.id, 'usr_owner'); assert.equal(b.channel, 'telegram_private');
  assert.equal(b.text, 'مرحبا'); assert.equal(b.externalId, '1001'); assert.equal(b.externalMessageId, String(u.message.message_id)); assert.equal(b.replyTo, '7');
  assert.deepEqual(b.envelope, { chatId: '1001', messageId: u.message.message_id, senderTelegramId: '1001', sentAt: new Date(1798300000e3).toISOString(), trust: 'internal', replyTo: { messageId: 7, fromBrain: true, text: 'سؤال سابق' } });
  const [out] = s.tg.sent();
  assert.equal(out.chat_id, '1001'); assert.equal(out.text, 'رد: مرحبا'); assert.equal(out.reply_parameters.message_id, u.message.message_id);
  const o = await s.row('SELECT * FROM channel_outbox');
  assert.equal(o.status, 'sent'); assert.equal(o.external_message_id, 9000);
  const i = await s.row('SELECT * FROM telegram_inbox');
  assert.equal(i.status, 'done'); assert.equal(i.payload, null);
});

test('a repeated delivery is processed once, even with a new update_id', async () => {
  const s = await setup(); const u = msg();
  await s.post(u); await s.post(u); await s.post({ ...u, update_id: 999999 });
  assert.equal(s.brain.length, 1); assert.equal(s.tg.sent().length, 1);
});

test('unknown and inactive senders are dropped, logged without their text, and get no answer', async () => {
  const s = await setup();
  await s.db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_staff'").run();
  await s.post(msg({ text: 'نص غريب' }, 4444)); await s.post(msg({}, 4444)); await s.post(msg({}, 1003));
  assert.equal(s.brain.length, 0); assert.equal(s.tg.calls.length, 0);
  const ev = await s.rows("SELECT data FROM events WHERE type = 'access.denied'");
  assert.equal(ev.length, 2);                              // one per sender per hour, not one per message
  assert.equal(JSON.parse(ev[0].data).telegramId, '4444');
  const inbox = await s.rows('SELECT * FROM telegram_inbox');
  assert.equal(inbox.length, 3); assert.ok(inbox.every((r) => r.status === 'dropped' && r.payload === null));
});

test('loop guard: bots, the channel itself and non-message updates never reach the brain', async () => {
  const s = await setup();
  await s.post(msg({ from: { id: 1001, is_bot: true } }));
  await s.post(msg({ sender_chat: { id: -5, type: 'channel' } }));
  await s.post({ update_id: 5, edited_message: msg().message });
  await s.post({ update_id: 6 });
  assert.equal(s.brain.length, 0); assert.equal(s.tg.calls.length, 0);
});

test('forwarded content is marked external', async () => {
  const s = await setup();
  await s.post(msg({ forward_origin: { type: 'user' } }));
  assert.equal(s.brain[0].envelope.trust, 'external');
});

test('what an inline bot wrote is not the sender\'s own word', async () => {
  const s = await setup();
  await s.post(msg({ via_bot: { id: 5, is_bot: true } }));
  assert.equal(s.brain[0].envelope.trust, 'external');
});

test('the quoted words of a message from another chat reach the brain, but not that chat\'s message id', async () => {
  const s = await setup();
  await s.post(msg({ text: 'شنو رأيك؟', external_reply: { origin: { type: 'user' }, message_id: 7 }, quote: { text: 'كلام من محادثة ثانية', position: 0 } }));
  assert.equal(s.brain[0].text, 'شنو رأيك؟'); assert.equal(s.brain[0].replyTo, undefined);
  assert.equal(s.brain[0].envelope.replyTo.text, 'كلام من محادثة ثانية'); assert.equal(s.brain[0].envelope.replyTo.fromBrain, false);
});

test('a group is silent until an administrator connects it, then answers only when addressed', async () => {
  const s = await setup();
  const ask = (from, text = '@HQ_test_bot شنو الجديد؟') => s.post(groupMsg({ text }, from));
  await ask(1002);
  assert.equal(s.brain.length, 0); assert.equal(s.tg.sent().length, 0);
  assert.equal((await s.rows("SELECT * FROM events WHERE type = 'notice.pending'")).length, 1);   // the owner is told
  await ask(1002);
  assert.equal((await s.rows("SELECT * FROM events WHERE type = 'notice.pending'")).length, 1);   // once
  await ask(1002, '/connect@hq_test_bot');
  assert.equal((await s.row('SELECT status FROM telegram_groups')).status, 'pending');            // a partner cannot
  await ask(1001, '/connect@hq_test_bot');
  assert.equal((await s.row('SELECT status FROM telegram_groups')).status, 'connected');
  await ask(1002);
  assert.equal(s.brain.length, 1);
  assert.equal(s.brain[0].text, 'شنو الجديد؟'); assert.equal(s.brain[0].channel, 'telegram_group'); assert.equal(s.brain[0].user.id, 'usr_partner');
  await ask(1002, 'حچي عادي بيناتنا');
  await ask(4444);
  await ask(1002, '@hq_test_bot_other هلو');
  assert.equal(s.brain.length, 1);
  await s.post(groupMsg({ text: 'اي كمل', reply_to_message: { message_id: 3, from: { id: 555, is_bot: true } } }, 1003));
  assert.equal(s.brain.length, 2);
  await ask(1001, '/disconnect@hq_test_bot');
  await ask(1001);
  assert.equal(s.brain.length, 2);
});

test('files are stored once in R2 and arrive with name, type and hash', async () => {
  const s = await setup();
  s.tg.files.F1 = { body: 'invented file' };
  const doc = { file_id: 'F1', file_unique_id: 'U1', file_name: 'sample.pdf', mime_type: 'application/pdf', file_size: 13 };
  await s.post(msg({ text: undefined, caption: 'شوف الملف', document: doc }));
  await s.post(msg({ text: undefined, document: doc }));
  await s.post(msg({ text: undefined, document: doc }, 1003));
  const [a] = s.brain[0].attachments;
  assert.equal(s.brain[0].text, 'شوف الملف');
  assert.equal(a.name, 'sample.pdf'); assert.equal(a.mime, 'application/pdf'); assert.equal(a.kind, 'document'); assert.equal(a.bytes, 13); assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.equal(new TextDecoder().decode(s.r2.get(a.r2Key)), 'invented file');
  assert.equal(s.brain[1].attachments[0].r2Key, a.r2Key);
  assert.match(a.r2Key, /^inbox\/usr_owner\//); assert.match(s.brain[2].attachments[0].r2Key, /^inbox\/usr_staff\//);   // the brain refuses other keys
  assert.equal(s.env.HQ_FILES.puts, 2);
});

test('the largest photo size is taken', async () => {
  const s = await setup();
  s.tg.files.big = { body: 'p' };
  await s.post(msg({ text: undefined, photo: [{ file_id: 'small', file_unique_id: 'us', width: 90, height: 90 }, { file_id: 'big', file_unique_id: 'ub', width: 900, height: 900 }] }));
  assert.equal(s.brain[0].attachments[0].kind, 'photo'); assert.equal(s.brain[0].attachments[0].mime, 'image/jpeg');
});

test('a voice note is answered once, and neither stored nor passed to the brain; its caption still is', async () => {
  const s = await setup();
  const voice = { file_id: 'V', file_unique_id: 'uv', mime_type: 'audio/ogg', duration: 3, file_size: 50e6 };
  await s.post(msg({ text: undefined, voice }));
  assert.equal(s.brain.length, 0); assert.equal(s.env.HQ_FILES.puts, 0);
  assert.equal(s.tg.sent().length, 1); assert.match(s.tg.sent()[0].text, /الرسائل الصوتية/);
  await s.post(msg({ text: undefined, caption: 'شوف هذا', voice }));
  assert.equal(s.brain.length, 1); assert.equal(s.brain[0].text, 'شوف هذا'); assert.deepEqual(s.brain[0].attachments, []);
  assert.match(s.tg.sent()[1].text, /الرسائل الصوتية/); assert.equal(s.env.HQ_FILES.puts, 0);
});

test('a file over the Telegram limit is explained instead of silently lost', async () => {
  const s = await setup();
  await s.post(msg({ text: undefined, document: { file_id: 'B', file_unique_id: 'B', file_name: 'big.zip', file_size: 21 * 1024 * 1024 } }));
  assert.equal(s.brain.length, 0);
  assert.match(s.tg.sent()[0].text, /big\.zip/);
  await s.post(msg({ text: undefined, caption: 'لخصه', document: { file_id: 'B', file_unique_id: 'B', file_name: 'big.zip', file_size: 21 * 1024 * 1024 } }));
  assert.equal(s.brain.length, 1);                          // the caption still gets through
  assert.equal(s.brain[0].attachmentErrors[0].name, 'big.zip');
});

test('an album becomes one brain message with all its files, whichever part arrives first', async () => {
  for (const reversed of [false, true]) {
    let release, waiting; const gate = new Promise((r) => { release = r; }), started = new Promise((r) => { waiting = r; });
    const s = await setup({ sleep: () => { waiting(); return gate; } });
    s.tg.files.A = { body: 'a' }; s.tg.files.B = { body: 'b' };
    const p = (id, caption) => msg({ text: undefined, caption, media_group_id: 'g1', photo: [{ file_id: id, file_unique_id: id, width: 9, height: 9 }] });
    const parts = [p('A', 'صور الموقع'), p('B')]; if (reversed) parts.reverse();
    const first = s.post(parts[0]); await started;          // the first part is waiting for the rest
    const second = s.post(parts[1]);
    while ((await s.row('SELECT COUNT(*) AS n FROM telegram_inbox')).n < 2) await new Promise((r) => setImmediate(r));
    release(); await Promise.all([first, second]);
    assert.equal(s.brain.length, 1); assert.equal(s.brain[0].text, 'صور الموقع'); assert.equal(s.brain[0].attachments.length, 2);
    assert.equal(s.tg.sent().length, 1);
    assert.equal((await s.rows("SELECT * FROM telegram_inbox WHERE status = 'done'")).length, 2);
  }
});

/** Posts the updates while the first is still being handled, each stored before the next arrives. */
async function duringFirst(updates) {
  let release; const gate = new Promise((r) => { release = r; });
  const order = []; let running = 0, peak = 0;
  const s = await setup({ handleMessage: async (_e, _u, m) => { peak = Math.max(peak, ++running); order.push(m.text); await gate; running--; return { reply: 'ok' }; } });
  const until = async (ready) => { while (!await ready()) await new Promise((r) => setImmediate(r)); };
  const posts = [];
  for (const [i, u] of updates.entries()) {
    posts.push(s.post(u));
    await until(async () => (await s.row('SELECT COUNT(*) AS n FROM telegram_inbox')).n === i + 1 && order.length > 0);
  }
  await Promise.all(posts.slice(1));                        // they leave their message to the run in progress
  release(); await posts[0];
  return { order, peak };
}

test('messages of one chat are handled in order, one at a time', async () => {
  assert.deepEqual(await duringFirst(['1', '2', '3'].map((text) => msg({ text }))), { order: ['1', '2', '3'], peak: 1 });
});

test('an older message that arrives late waits for the one being handled', async () => {
  const [older, newer] = [msg({ text: 'older' }), msg({ text: 'newer' })];
  assert.deepEqual(await duringFirst([newer, older]), { order: ['newer', 'older'], peak: 1 });
});

test('a failing brain is retried by the scheduler, then the sender is told', async () => {
  let fails = 1;
  const s = await setup({ handleMessage: async () => { if (fails-- > 0) throw new Error('boom'); return { reply: 'تم' }; } });
  await s.post(msg());
  assert.equal(s.tg.sent().length, 0);
  await runChannels(s.env, s.deps, at(5));
  assert.deepEqual(s.tg.sent().map((x) => x.text), ['تم']);
  fails = 99; await s.post(msg());
  for (const m of [10, 20, 30, 40, 50]) await runChannels(s.env, s.deps, at(m));
  assert.equal(99 - fails, 3);                              // three attempts, no endless loop
  assert.equal(s.tg.sent().length, 2);
  assert.equal((await s.rows("SELECT * FROM telegram_inbox WHERE status = 'failed' AND payload IS NULL")).length, 1);
  assert.equal((await s.rows("SELECT * FROM events WHERE type = 'channel.failed'")).length, 1);
});

test('a duplicate answer from the brain is not sent twice, but a reply lost in a crash still goes out', async () => {
  const s = await setup({ handleMessage: async () => ({ reply: 'جواب', duplicate: true }) });
  const u = msg(); await s.post(u);
  assert.equal(s.tg.sent().length, 1);                      // it never left before
  await s.db.prepare("UPDATE telegram_inbox SET status = 'received', payload = ?").bind(JSON.stringify(u.message)).run();
  await runChannels(s.env, s.deps, at(1));
  assert.equal(s.tg.sent().length, 1);
});

test('a question from the brain shows its options as numbers', async () => {
  const s = await setup({ handleMessage: async () => ({ reply: 'أكمل؟', pending: [{ kind: 'confirmation', id: 'p', title: 'تأكيد', options: ['نعم', 'لا'] }] }) });
  await s.post(msg());
  assert.equal(s.tg.sent()[0].text, 'أكمل؟\n\n1. نعم\n2. لا');
});

test('a refusal from the brain is not retried', async () => {
  let n = 0;
  const s = await setup({ handleMessage: async () => { n++; throw new HttpError(403, 'forbidden'); } });
  await s.post(msg()); await runChannels(s.env, s.deps, at(30));
  assert.equal(n, 1); assert.equal(s.tg.sent().length, 1);
});

test('a run that died half way is picked up after its lease; a live one is not', async () => {
  const s = await setup();
  const u = msg();
  await s.db.prepare("INSERT INTO telegram_inbox (chat_id, message_id, sender_id, user_id, status, payload, attempts, lease_until, received_at) VALUES ('1001', ?, '1001', 'usr_owner', 'processing', ?, 1, ?, ?)")
    .bind(u.message.message_id, JSON.stringify(u.message), new Date(at(2)).toISOString(), new Date().toISOString()).run();
  await runChannels(s.env, s.deps, at(1)); assert.equal(s.brain.length, 0);
  await runChannels(s.env, s.deps, at(3)); assert.equal(s.brain.length, 1);
});

test('a lease counts from when the message is taken, not from when the run began', async () => {
  const s = await setup({ handleMessage: async () => { await new Promise((r) => setTimeout(r, 60)); return { reply: 'ok' }; } });
  const leases = [];
  const inner = s.deps.handleMessage;
  s.deps.handleMessage = async (...a) => { leases.push((await s.row("SELECT lease_until FROM telegram_inbox WHERE status = 'processing'")).lease_until); return inner(...a); };
  await Promise.all([s.post(msg()), s.post(msg())]);
  assert.ok(Date.parse(leases[1]) - Date.parse(leases[0]) >= 50);
});

test('the webhook answers after a limit even when the brain is still working', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const s = await setup({ holdMs: 20, handleMessage: async () => { await gate; return { reply: 'ok' }; } });
  const hook = s.routes.find((r) => r.public); const waits = [];
  const res = await hook.handler(new Request('https://hq.test/telegram/webhook', { method: 'POST', body: JSON.stringify(msg()), headers: { 'X-Telegram-Bot-Api-Secret-Token': SECRET } }), s.env, null, [], { waitUntil: (p) => waits.push(p) });
  assert.equal(res.status, 200); assert.equal(s.tg.sent().length, 0);
  release(); await Promise.all(waits);
  assert.equal(s.tg.sent().length, 1);
});

test('without a brain wired in, messages wait instead of being lost', async () => {
  const s = await setup({ handleMessage: undefined });
  await s.post(msg());
  assert.equal((await s.row('SELECT status FROM telegram_inbox')).status, 'received');
  s.deps.handleMessage = async () => ({ reply: 'وصلت' });
  await runChannels(s.env, s.deps, at(1));
  assert.equal(s.tg.sent()[0].text, 'وصلت');
});

test('long replies are split under the limit without losing text; sources are listed', async () => {
  const long = Array.from({ length: 900 }, (_, i) => 'كلمة' + i).join(' ');
  const s = await setup({ handleMessage: async () => ({ reply: long, sources: [{ kind: 'document', id: 'd1', title: 'ملف تجريبي' }] }) });
  await s.post(msg());
  const parts = s.tg.sent().map((x) => x.text);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4096));
  assert.ok(parts.join(' ').startsWith(long)); assert.match(parts.at(-1), /المصادر:\n• ملف تجريبي/);
  assert.equal(s.tg.sent()[1].reply_parameters, undefined);
});

test('when the first part of a reply waits, the next parts wait behind it', async () => {
  const s = await setup({ handleMessage: async () => ({ reply: 'أ'.repeat(4000) + ' ' + 'ب'.repeat(4000) }) });
  s.tg.fail.push({ method: 'sendMessage', error_code: 502, description: 'Bad Gateway' });
  await s.post(msg());
  assert.equal(s.tg.sent().length, 0);
  await runChannels(s.env, s.deps, at(5));
  assert.deepEqual(s.tg.sent().map((x) => x.text[0]), ['أ', 'ب']);
});

test('a file the sender has just sent is not sent back; other files in the reply are', async () => {
  const s = await setup({
    handleMessage: async (env, user, m) => {
      const db = env.HQ_DB;                                   // the brain files the attachment and names it in its result
      await db.prepare("INSERT INTO documents (id, title, visibility, created_at) VALUES ('d1', 'sample', 'shared', 'x')").run();
      await db.prepare("INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, created_at) VALUES ('own', 'd1', 'k', ?, ?, 1, 'x')").bind(m.attachments[0].name, m.attachments[0].sha256).run();
      return { reply: 'حفظت الملف', files: [{ versionId: 'own', name: m.attachments[0].name }, { versionId: 'other', name: 'offer.pdf' }] };
    },
    getFile: async () => ({ bytes: new TextEncoder().encode('pdf'), name: 'offer.pdf', mime: 'application/pdf' }),
  });
  s.tg.files.V = { body: 'v' };
  await s.post(msg({ text: undefined, document: { file_id: 'V', file_unique_id: 'uv', file_name: 'sample.pdf', mime_type: 'application/pdf' } }));
  assert.deepEqual((await s.rows("SELECT file FROM channel_outbox WHERE kind = 'file'")).map((r) => JSON.parse(r.file).versionId), ['other']);
  assert.match(s.tg.sent()[0].text, /حفظت الملف/);
});

test('files in a reply are sent as documents; a failure is explained', async () => {
  const s = await setup({
    handleMessage: async () => ({ reply: 'تفضل', files: [{ versionId: 'v1', name: 'offer.pdf' }, { versionId: 'v2', name: 'gone.pdf' }] }),
    getFile: async (_e, user, id) => { assert.equal(user.id, 'usr_owner'); if (id === 'v2') throw new HttpError(404, 'not_found'); return { bytes: new TextEncoder().encode('pdf'), name: 'offer.pdf', mime: 'application/pdf' }; },
  });
  await s.post(msg());
  const d = s.tg.calls.find((c) => c.method === 'sendDocument');
  assert.equal(d.body.document.name, 'offer.pdf'); assert.equal(await d.body.document.text(), 'pdf');
  assert.match(s.tg.sent().at(-1).text, /gone\.pdf/);
});

test('delivery: rate limit waits, network trouble retries, a blocked bot stops; the token never leaks', async () => {
  const s = await setup();
  s.tg.fail.push({ method: 'sendMessage', error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 120 } });
  await s.post(msg());
  await runChannels(s.env, s.deps, at(1)); assert.equal(s.tg.sent().length, 0);
  await runChannels(s.env, s.deps, at(3)); assert.equal(s.tg.sent().length, 1);
  s.tg.fail.push({ method: 'sendMessage', network: true });
  await s.post(msg({}, 1002));
  assert.ok(!(await s.row("SELECT error FROM channel_outbox WHERE chat_id = '1002'")).error.includes('TEST-TOKEN'));
  await runChannels(s.env, s.deps, at(5)); assert.equal(s.tg.sent().length, 2);
  s.tg.fail.push({ method: 'sendMessage', error_code: 403, description: 'Forbidden: bot was blocked by the user' });
  await s.post(msg({}, 1003));
  await runChannels(s.env, s.deps, at(60)); assert.equal(s.tg.sent().length, 2);
  assert.equal((await s.row("SELECT status FROM channel_outbox WHERE chat_id = '1003'")).status, 'failed');
});

test('a group that became a supergroup keeps its connection and its message', async () => {
  const s = await setup();
  await s.post(groupMsg({ text: '/connect@hq_test_bot' }));
  s.tg.fail.push({ method: 'sendMessage', error_code: 400, description: 'group upgraded', parameters: { migrate_to_chat_id: -100999 } });
  await s.post(groupMsg({ text: '@hq_test_bot هلو' }));
  await runChannels(s.env, s.deps, at(5));
  assert.equal(s.tg.sent().at(-1).chat_id, '-100999');
  assert.equal((await s.row("SELECT status FROM telegram_groups WHERE chat_id = '-100999'")).status, 'connected');
});

test('/start gets a greeting without the brain; an unsupported message is explained', async () => {
  const s = await setup();
  await s.post(msg({ text: '/start' })); await s.post(msg({ text: undefined, sticker: {} }));
  assert.equal(s.brain.length, 0); assert.equal(s.tg.sent().length, 2);
});

test('email archive: off by default, and a failing or hanging one changes nothing', async () => {
  const mails = [];
  const s = await setup({ archive: async (_e, m) => { mails.push(m); throw new Error('smtp down'); }, archiveTimeoutMs: 20 });
  await s.post(msg()); assert.equal(mails.length, 0);
  await s.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('feature.email_archive', 'true', '2026-01-01')").run();
  await s.post(msg());
  assert.equal(mails.length, 1); assert.equal(mails[0].text, 'مرحبا'); assert.equal(mails[0].reply, 'رد: مرحبا'); assert.equal(s.tg.sent().length, 2);
  assert.equal((await s.rows("SELECT * FROM events WHERE type = 'channel.archive_failed'")).length, 1);
  s.deps.archive = () => new Promise(() => {});
  await s.post(msg());
  assert.equal(s.tg.sent().length, 3);
  assert.equal((await s.rows("SELECT * FROM telegram_inbox WHERE status = 'done'")).length, 3);
});

const linkFor = async (s, userId, by = s.users.owner) => {
  const r = s.routes.find((x) => x.pattern.test('/api/telegram/link'));
  return (await r.handler(new Request('https://hq.test/api/telegram/link', { method: 'POST', body: JSON.stringify({ userId }) }), s.env, by)).json();
};
const unlinkAll = (s) => s.db.prepare('UPDATE users SET telegram_id = NULL').run();

test('a personal link binds one Telegram account to its user, once', async () => {
  const s = await setup(); await unlinkAll(s);
  await runChannels(s.env, s.deps);                         // learns the bot's name
  const { url } = await linkFor(s, 'usr_partner');
  const code = url.match(/^https:\/\/t\.me\/hq_test_bot\?start=([\w-]{20,64})$/)[1];
  assert.equal(JSON.stringify(await s.rows('SELECT * FROM telegram_links')).includes(code), false);
  await s.post(msg({ text: '/start ' + code }, 7001));
  assert.equal((await s.row("SELECT telegram_id FROM users WHERE id = 'usr_partner'")).telegram_id, '7001');
  assert.equal(s.tg.sent().length, 1); assert.equal(s.brain.length, 0);
  await s.post(msg({ text: 'هلو' }, 7001));
  assert.equal(s.brain[0].user.id, 'usr_partner');
  await s.post(msg({ text: '/start ' + code }, 7002));      // the same link again, from someone else
  await s.post(msg({ text: 'هلو' }, 7002));
  assert.equal(s.brain.length, 1);
  assert.equal((await s.rows("SELECT * FROM events WHERE type = 'channel.telegram_linked'")).length, 1);
});

test('a wrong, expired or group-posted link binds nobody', async () => {
  const s = await setup(); await unlinkAll(s); await runChannels(s.env, s.deps);
  const code = (await linkFor(s, 'usr_staff')).url.split('=')[1];
  await s.post(msg({ text: '/start ' + 'x'.repeat(32) }, 7001));
  await s.post(groupMsg({ text: '/start ' + code }, 7001));
  await s.post(msg({ text: '/start ' + code, forward_origin: { type: 'user' } }, 7001));
  await s.db.prepare("UPDATE telegram_links SET expires_at = '2020-01-01T00:00:00.000Z'").run();
  await s.post(msg({ text: '/start ' + code }, 7001));
  assert.equal((await s.rows('SELECT * FROM users WHERE telegram_id IS NOT NULL')).length, 0);
  assert.equal(s.tg.sent().length, 0);
});

test('a new link replaces the old one, and a linked Telegram account cannot take a second user', async () => {
  const s = await setup(); await runChannels(s.env, s.deps);
  const old = (await linkFor(s, 'usr_partner')).url.split('=')[1];
  const code = (await linkFor(s, 'usr_partner')).url.split('=')[1];
  await s.post(msg({ text: '/start ' + old }, 7001));
  assert.equal((await s.row("SELECT telegram_id FROM users WHERE id = 'usr_partner'")).telegram_id, '1002');
  await s.post(msg({ text: '/start ' + code }, 1003));      // already Mahmoud's account
  assert.equal((await s.row("SELECT telegram_id FROM users WHERE id = 'usr_partner'")).telegram_id, '1002');
  await s.post(msg({ text: '/start ' + code }, 7001));      // the partner's new phone account
  assert.equal((await s.row("SELECT telegram_id FROM users WHERE id = 'usr_partner'")).telegram_id, '7001');
});

test('only an administrator makes links, and only for active users', async () => {
  const s = await setup(); await runChannels(s.env, s.deps);
  await assert.rejects(() => linkFor(s, 'usr_staff', s.users.staff), /not allowed/);
  await assert.rejects(() => linkFor(s, 'usr_ghost'), /unknown user/);
});

test('the webhook registers itself once when the secrets and the public address exist', async () => {
  const s = await setup();
  const sets = () => s.tg.calls.filter((c) => c.method === 'setWebhook');
  await runChannels(s.env, s.deps); assert.equal(sets().length, 0);              // no public address: stay off
  s.env.HQ_PUBLIC_URL = 'https://hq.test';
  s.tg.fail.push({ method: 'setWebhook', error_code: 500, description: 'x' });
  await runChannels(s.env, s.deps); await runChannels(s.env, s.deps); await runChannels(s.env, s.deps);
  assert.equal(sets().length, 2);                                                // one failure, one success
  assert.equal(sets()[1].body.url, 'https://hq.test/telegram/webhook'); assert.equal(sets()[1].body.secret_token, SECRET);
  s.env.TELEGRAM_WEBHOOK_SECRET = 'changed'; await runChannels(s.env, s.deps);
  assert.equal(sets().length, 3);
  assert.equal(JSON.stringify(await s.rows('SELECT * FROM channel_state')).includes('TEST-TOKEN'), false);
});

test('the bot name is learned from Telegram, so mentions work without a setting', async () => {
  const s = await setup(); delete s.env.TELEGRAM_BOT_USERNAME;
  await runChannels(s.env, s.deps);
  await s.post(groupMsg({ text: '/connect@hq_test_bot' })); await s.post(groupMsg({ text: '@hq_test_bot هلو' }));
  assert.equal(s.brain[0].text, 'هلو');
});

const NO_HOST = { method: 'setWebhook', error_code: 400, description: 'Bad Request: bad webhook: Failed to resolve host: Temporary failure in name resolution' };

test('when Telegram cannot resolve our address, the webhook is registered with its IP', async () => {
  const waits = [];                                         // Telegram answers 429 to a second setWebhook within a second
  const s = await setup({ sleep: async (ms) => { waits.push(ms); } }); s.env.HQ_PUBLIC_URL = 'https://hq.test';
  s.tg.dns = ['192.0.2.7'];
  s.tg.fail.push(NO_HOST);
  await runChannels(s.env, s.deps);
  const sets = s.tg.calls.filter((c) => c.method === 'setWebhook');
  assert.equal(sets.length, 2); assert.equal(sets[0].body.ip_address, undefined); assert.equal(sets[1].body.ip_address, '192.0.2.7');
  assert.equal(s.tg.dnsAsked, 'hq.test'); assert.ok(waits[0] > 1000);
});

test('a registered webhook is checked now and then, and registered again when deliveries fail', async () => {
  const s = await setup(); s.env.HQ_PUBLIC_URL = 'https://hq.test';
  const count = (m) => s.tg.calls.filter((c) => c.method === m).length;
  await runChannels(s.env, s.deps, at(0)); await runChannels(s.env, s.deps, at(1));
  assert.equal(count('getWebhookInfo'), 0);
  await runChannels(s.env, s.deps, at(11)); await runChannels(s.env, s.deps, at(12));
  assert.equal(count('getWebhookInfo'), 1); assert.equal(count('setWebhook'), 1);         // healthy: left alone
  s.tg.info = { pending_update_count: 2, last_error_date: Math.floor(at(20) / 1000), last_error_message: 'Connection timed out' };
  await runChannels(s.env, s.deps, at(23));
  assert.equal(count('setWebhook'), 2);
});
