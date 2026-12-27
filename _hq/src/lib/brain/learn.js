// Learning how to work (T-032). The owner teaches an instruction in their own words. It is tried on real earlier
// requests beside the version in use, nothing is changed during the trial, and it counts only after a yes. Every
// version is kept, so the last one can be taken back. An instruction is text for the model: permissions, approvals
// and the checks on an answer are code and cannot be taught away.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission } from '../permissions.js';
import { planWork } from '../resources.js';
import { languageOf } from './text.js';
import { requestLimits, REASONS } from './control.js';
import { dutyRoster } from './office.js';
import { PROFILES } from './profiles.js';
import { converse, figureBook } from './loop.js';

export const EVERYONE = 'executive_orchestrator';           // instructions kept under this role are for all work
const CASES = 2, MAX_LINE = 400, MAX_LINES = 12, DAY = 864e5, WINDOW = 30, REPEATED = 3;
const NOT_RUN = new Set([...Object.keys(REASONS)].filter((r) => r !== 'too_many_steps'));   // nothing was learned about the instruction
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
const active = (db, role) => db.prepare("SELECT * FROM role_instructions WHERE role = ? AND status = 'active'").bind(role).first();

/** The instructions in force for this work: those for everyone, then the employee's own. */
export async function instructionsFor(db, roleName) {
  const rows = await all(db, "SELECT role, lines FROM role_instructions WHERE status = 'active' AND role IN (?, ?)", EVERYONE, roleName || EVERYONE);
  return rows.sort((a, b) => (a.role === EVERYONE ? -1 : 1)).flatMap((r) => JSON.parse(r.lines));
}

/** Keeps a new version beside the one in use. Returns { version } or { problem } in the person's words. */
export async function propose(ctx, role, line) {
  await requirePermission(ctx.db, ctx.user, 'roles.write');
  if (line.length > MAX_LINE) return { problem: `التعليمة طويلة. اختصرها إلى أقل من ${MAX_LINE} حرف.` };
  const now = await active(ctx.db, role), lines = now ? JSON.parse(now.lines) : [];
  if (lines.includes(line)) return { problem: 'هاي التعليمة موجودة وأشتغل بيها.' };
  if (lines.length >= MAX_LINES) return { problem: `وصلت التعليمات ${MAX_LINES}، وأكثر من هذا تضيع. رجع وحدة قديمة أول.` };
  const version = (await ctx.db.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM role_instructions WHERE role = ?').bind(role).first()).v;
  await ctx.db.prepare("INSERT INTO role_instructions (role, version, lines, base_version, status, proposed_by, created_at) VALUES (?,?,?,?,'proposed',?,?)")
    .bind(role, version, JSON.stringify([...lines, line]), now?.version || 0, ctx.user.id, nowIso()).run();
  await logEvent(ctx.db, { actor: userActor(ctx.user), type: 'instruction.proposed', subjectKind: 'role', subjectId: role, data: { version } });
  return { version };
}

/** This person's own last requests that the employee answered with the model, then the sample request of the role. */
async function cases(ctx, role) {
  const rows = await all(ctx.db, `SELECT i.text, o.meta, c.project_id FROM messages o JOIN messages i ON i.id = o.reply_to JOIN conversations c ON c.id = o.conversation_id
      WHERE i.sender_id = ? AND i.trust = 'internal' AND i.attachments = '[]' AND length(i.text) BETWEEN 8 AND 500 AND c.channel != 'telegram_group'
        AND json_extract(o.meta, '$.level') IS NOT NULL AND json_extract(o.meta, '$.basis') IN ('company','general','unknown') AND (? = '${EVERYONE}' OR json_extract(o.meta, '$.role.name') = ?)
      ORDER BY o.rowid DESC LIMIT 20`, ctx.user.id, role, role);
  const list = rows.map((r) => ({ text: r.text, projectId: r.project_id, visibility: JSON.parse(r.meta).visibility || 'shared', as: JSON.parse(r.meta).role?.name || null }));
  if (PROFILES[role]?.ask) list.push({ text: PROFILES[role].ask, projectId: null, visibility: 'shared', as: role });
  return list.filter((c, i) => list.findIndex((x) => x.text === c.text) === i).slice(0, CASES);
}

/** One earlier request, answered with these instructions. Tools that write or send are not offered. */
async function answerWith(ctx, c, role, learned, registry) {
  const sub = { ...ctx, ...figureBook(), conv: { ...ctx.conv, project_id: c.projectId }, asked: c.text, limits: requestLimits(c.text), learned, dry: true,
    evidence: new Map(), done: [], waiting: [], visibility: c.visibility, tainted: false, carried: false, personal: false, usd: 0, skills: [], heavySkills: [], identities: [],
    countedProjects: false, visitor: false, list: null, states: null, shown: null, worked: null, subtracted: false, replyIn: languageOf(c.text) || 'ar' };
  sub.duty = dutyRoster(sub);
  sub.support(c.text);
  const p = await planWork(ctx.db, c.text, { projectId: c.projectId });
  const plan = { ...p, level: p.needsAi ? p.level : 'lightweight', needsAi: true, tier: p.tier || 'economy', tools: { internet: false, deepResearch: false, sandbox: false } };
  const r = await converse(sub, plan, [], c.text, { registry, extraTools: {}, role: role === EVERYONE && c.as === EVERYONE ? null : await sub.duty.find(c.as || role) });
  await sub.duty.end(r.failed ? 'stopped' : 'done');
  return { reply: r.reply || null, failed: r.failed || null, basis: r.basis || null, usd: sub.usd, visibility: sub.visibility, personal: sub.personal, tainted: sub.tainted };
}
const good = (r) => !r.failed && r.basis !== 'unknown';

/** Old and new side by side. { problem } when nothing could be learned or the new one is worse, else { shown }. */
export async function trial(ctx, role, version, registry) {
  await requirePermission(ctx.db, ctx.user, 'roles.write');
  const v = await ctx.db.prepare("SELECT * FROM role_instructions WHERE role = ? AND version = ? AND status = 'proposed'").bind(role, version).first();
  if (!v) throw new HttpError(409, 'gone', 'هاي التعليمة ما عادت تنتظر تجربة');
  const general = role === EVERYONE ? [] : await instructionsFor(ctx.db, EVERYONE), now = await active(ctx.db, role);
  const list = await cases(ctx, role);
  const runs = await Promise.all(list.map(async (c) => {
    // an instruction for everyone is tried together with the employee's own, as it will be used
    const own = role === EVERYONE && c.as && c.as !== EVERYONE ? JSON.parse((await active(ctx.db, c.as))?.lines || '[]') : [];
    const [old, fresh] = await Promise.all([now ? JSON.parse(now.lines) : [], JSON.parse(v.lines)].map((lines) => answerWith(ctx, c, role, [...general, ...lines, ...own], registry)));
    return { text: c.text, old, fresh };
  }));
  const both = runs.flatMap((r) => [r.old, r.fresh]);
  ctx.usd += both.reduce((n, r) => n + r.usd, 0);
  if (both.some((r) => r.visibility !== 'shared')) ctx.visibility = 'restricted';
  if (both.some((r) => r.personal)) ctx.personal = true;
  if (both.some((r) => r.tainted)) ctx.tainted = true;
  const stopped = both.find((r) => NOT_RUN.has(r.failed))?.failed;
  const worse = runs.filter((r) => good(r.old) && !good(r.fresh)).length, better = runs.filter((r) => !good(r.old) && good(r.fresh)).length;
  const none = !runs.some((r) => good(r.fresh)), status = stopped || worse || none ? 'rejected' : 'tested';
  // outcomes only: the answers may hold what other people should not read, and they are in this conversation anyway
  const result = { cases: runs.length, worse, better, stopped: stopped || null, runs: runs.map((r) => [r.old, r.fresh].map((x) => ({ basis: x.basis, failed: x.failed, usd: x.usd }))) };
  await ctx.db.prepare('UPDATE role_instructions SET status = ?, eval_result = ? WHERE role = ? AND version = ?').bind(status, JSON.stringify(result), role, version).run();
  await logEvent(ctx.db, { actor: userActor(ctx.user), type: 'instruction.tested', subjectKind: 'role', subjectId: role, data: { version, worse, better, stopped: stopped || null } });
  if (stopped) return { problem: `ما كملت التجربة: ${REASONS[stopped]} ما تغير شي. اكتب التعليمة مرة ثانية لما تنحل.` };
  if (worse) return { problem: `ما أنصح بيها، فما طبقتها: ${worse} من ${runs.length} طلبات جان إلها جواب وصارت بدون جواب ويا التعليمة. جرب صياغة ثانية.` };
  if (none) return { problem: 'ولا طلب من طلبات التجربة طلع إله جواب، فما أكدر أحكم عليها وما طبقتها. اسأل الموظف سؤال من شغله، وبعدين اكتبها مرة ثانية.' };
  const cut = (r) => (r.failed ? 'ما طلع جواب مقبول' : r.reply.length > 600 ? r.reply.slice(0, 600) + '…' : r.reply);
  return { shown: runs.map((r) => `الطلب: ${r.text}\n\nقبل:\n${cut(r.old)}\n\nبعد:\n${cut(r.fresh)}`).join('\n\n———\n\n') };
}

/** After the yes. Refused when another version was approved since the trial. */
export async function apply(ctx, role, version) {
  await requirePermission(ctx.db, ctx.user, 'roles.write');
  const v = await ctx.db.prepare("SELECT * FROM role_instructions WHERE role = ? AND version = ? AND status = 'tested'").bind(role, version).first();
  if (!v || ((await active(ctx.db, role))?.version || 0) !== v.base_version) return false;
  const at = nowIso(), set = 'UPDATE role_instructions SET status = ?, decided_by = ?, decided_at = ? WHERE role = ? AND version = ? AND status = ?';
  await ctx.db.batch([
    ctx.db.prepare("UPDATE role_instructions SET status = 'replaced' WHERE role = ? AND version = ? AND status = 'active'").bind(role, v.base_version),
    ctx.db.prepare(set).bind('active', ctx.user.id, at, role, version, 'tested'),
  ]);
  await logEvent(ctx.db, { actor: userActor(ctx.user), type: 'instruction.applied', subjectKind: 'role', subjectId: role, data: { version, before: v.base_version } });
  return true;
}
export const refuse = (ctx, role, version) => ctx.db.prepare("UPDATE role_instructions SET status = 'rejected', decided_by = ?, decided_at = ? WHERE role = ? AND version = ? AND status IN ('proposed','tested')").bind(ctx.user.id, nowIso(), role, version).run();

/** Back to the version this one was made from. Returns { dropped, left } or null when nothing was taught. */
export async function takeBack(ctx, role) {
  await requirePermission(ctx.db, ctx.user, 'roles.write');
  const v = await active(ctx.db, role);
  if (!v) return null;
  const before = await ctx.db.prepare('SELECT lines FROM role_instructions WHERE role = ? AND version = ?').bind(role, v.base_version).first();
  await ctx.db.batch([
    ctx.db.prepare("UPDATE role_instructions SET status = 'rolled_back' WHERE role = ? AND version = ? AND status = 'active'").bind(role, v.version),
    ctx.db.prepare("UPDATE role_instructions SET status = 'active' WHERE role = ? AND version = ? AND status = 'replaced'").bind(role, v.base_version),
  ]);
  await logEvent(ctx.db, { actor: userActor(ctx.user), type: 'instruction.rolled_back', subjectKind: 'role', subjectId: role, data: { version: v.version, to: v.base_version } });
  const left = before ? JSON.parse(before.lines) : [];
  return { dropped: JSON.parse(v.lines).filter((l) => !left.includes(l)), left };
}

/** "Your answer is wrong": kept with the answer it is about. False when the last thing here was not an answer. */
export async function noteCorrection(ctx, text, before) {
  const meta = JSON.parse(before?.meta || '{}');
  if (!['company', 'general', 'unknown', 'action'].includes(meta.basis)) return false;
  await ctx.db.prepare("INSERT INTO lessons (id, kind, text, ref, created_at, owner_id, role) VALUES (?, 'correction', ?, ?, ?, ?, ?)").bind(newId('les'), text.slice(0, 500), before.id, nowIso(), ctx.user.id, meta.role?.name || null).run();
  return true;
}

/** How the brain did in the last month: outcomes, corrections and failures, by rule. Words only of the person asking. */
export async function selfReview(ctx, nowMs = Date.now()) {
  await requirePermission(ctx.db, ctx.user, 'events.read');
  const since = nowIso(nowMs - WINDOW * DAY), names = new Map((await all(ctx.db, 'SELECT name, definition FROM roles_registry')).map((r) => [r.name, JSON.parse(r.definition).title_ar]));
  const handled = (await all(ctx.db, "SELECT data FROM events WHERE type = 'brain.handled' AND at >= ?", since)).map((e) => JSON.parse(e.data)).filter((d) => d.level !== 'rule');
  const failed = new Map(); for (const d of handled) if (d.failed) failed.set(d.failed, (failed.get(d.failed) || 0) + 1);
  const fixed = await all(ctx.db, "SELECT role, COUNT(*) AS n FROM lessons WHERE kind = 'correction' AND created_at >= ? GROUP BY role ORDER BY n DESC", since);
  return {
    answered: handled.filter((d) => !d.failed && d.basis !== 'unknown').length, notFound: handled.filter((d) => !d.failed && d.basis === 'unknown').length,
    failed: [...failed].sort((a, b) => b[1] - a[1]), corrected: fixed.reduce((n, r) => n + r.n, 0),
    often: fixed.filter((r) => r.role && r.n >= REPEATED).map((r) => ({ title: names.get(r.role), times: r.n })),
    mine: await all(ctx.db, "SELECT text, role FROM lessons WHERE kind = 'correction' AND owner_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 5", ctx.user.id, since),
    taught: (await all(ctx.db, "SELECT role, lines FROM role_instructions WHERE status = 'active' ORDER BY role")).map((r) => ({ title: r.role === EVERYONE ? 'لكل الشغل' : names.get(r.role), lines: JSON.parse(r.lines) })),
  };
}
const WHY = { too_many_steps: 'أخذ خطوات أكثر من الحد', unsupported: 'الجواب ما اجتاز التدقيق' };
export const selfReviewText = (r) => [
  `آخر ${WINDOW} يوم:\n- جاوبت: ${r.answered}\n- ما لكيت الجواب: ${r.notFound}\n- ما كملت: ${r.failed.reduce((n, [, x]) => n + x, 0)}\n- صححتوا جوابي: ${r.corrected}`,
  r.failed.length ? `ليش ما كملت:\n${r.failed.slice(0, 5).map(([why, n]) => `- ${WHY[why] || REASONS[why] || why} (${n})`).join('\n')}` : '',
  r.mine.length ? `آخر تصحيحاتك:\n${r.mine.map((x) => `- ${x.text}`).join('\n')}` : '',
  r.often.map((o) => `${o.title} انصحح ${o.times} مرات. إذا السبب نفسه، علمه مرة وحدة: «علم ${o.title}: ...»`).join('\n'),
  r.taught.length ? `التعليمات اللي أشتغل بيها:\n${r.taught.map((t) => `${t.title}:\n${t.lines.map((l) => `- ${l}`).join('\n')}`).join('\n')}` : 'ما علمتوني تعليمات بعد. مثال: «تعلم: ابدأ الجواب بالخلاصة».',
].filter(Boolean).join('\n\n');
