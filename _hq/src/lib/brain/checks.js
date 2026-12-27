// What four digital employees can really check by themselves, from the records and by rule (T-033): who may do what and
// what was refused, work that repeats, how the skills do, and what puts a project at risk. No model, nothing is changed.
// LIMITS is what each of them cannot do: code puts it under their answers, so that nobody has to ask.
import { scopeFor, requirePermission, visibilityWhere } from '../permissions.js';
import { listTasks } from '../tasks.js';
import { contentWords } from './text.js';
import { projectList } from './projects.js';
import { waitingReview } from './depend.js';
import { sentOffers } from './alerts.js';
import { FEATURES, PROJECT_STATES } from './control.js';

const DAY = 864e5, IDLE_DAYS = 30, WINDOW = { security: 7, repeats: 60 }, REPEATED = 3, ALIKE = 0.75;
export const LIMITS = {
  security_reviewer: 'أشوف سجل النشاط داخل النظام بس. ما أكدر أغير صلاحيات، وما أشوف محاولات الدخول من خارج النظام ولا أفحص الشبكة أو الكود.',
  automation_engineer: 'أشوف بس الشغل المسجل كمهام وطلباتك إلي. أقترح الأتمتة وما أشغلها: التشغيل يحتاج تطوير وموافقة المالكة.',
  skills_developer: 'أشوف نتائج المهارات بالسجل، مو جودة الملفات اللي طلعت منها. ما أضيف مهارة ولا أعتمدها بنفسي.',
  risk_analyst: 'هذا من سجلاتنا بس. ما أشوف وضع الموقع ولا السوق ولا وضع الطرف الثاني المالي، فالقائمة مو تقييم كامل.',
};
const rows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
const count = (list, key) => [...list.reduce((m, x) => m.set(key(x), (m.get(key(x)) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
const private_ = (ctx) => { if (ctx.group) return false; ctx.visibility = 'restricted'; return true; };

/* ---------- security reviewer ---------- */
const DUTIES = { 'settings.write': 'الإعدادات', 'roles.write': 'الموظفين الرقميين', 'memory.approve': 'اعتماد معلومات الشركة', 'job.run': 'المهام الثقيلة المدفوعة', 'identity.write': 'ترويسة الشركة', 'admin.users': 'المستخدمين' };
const CHANGES = ['setting.changed', 'role.enabled', 'role.disabled', 'channel.telegram_linked', 'channel.link_created', 'channel.group_connected', 'channel.group_disconnected', 'identity.approved'];
/** Who may do what, what was refused, and what was changed. Names of private items are never part of it. */
export async function securityCheck(ctx, { days = WINDOW.security, nowMs = Date.now() } = {}) {
  await requirePermission(ctx.db, ctx.user, 'events.read');
  if (!private_(ctx)) return null;
  const since = new Date(nowMs - days * DAY).toISOString(), db = ctx.db;
  const people = await rows(db, 'SELECT id, name, role FROM users WHERE active = 1 ORDER BY rowid'), name = (id) => people.find((p) => p.id === id)?.name || (id ? 'شخص مو فعال' : 'شخص غير معروف');
  const may = await rows(db, 'SELECT role, action FROM permissions');
  const events = await rows(db, `SELECT at, actor_id, type, subject_id, data FROM events WHERE at >= ? AND type IN ('access.denied','model.refused',${CHANGES.map((c) => `'${c}'`).join(',')}) ORDER BY at DESC, rowid DESC`, since);
  const denied = events.filter((e) => e.type === 'access.denied');
  return {
    days,
    people: people.map((p) => ({ name: p.name, may_change: Object.keys(DUTIES).filter((a) => may.some((m) => m.role === p.role && m.action === a)).map((a) => DUTIES[a]) })),
    refused: count(denied, (e) => `${name(e.actor_id)}: ${JSON.parse(e.data).action || '?'}`).map(([what, times]) => ({ what, times })),
    not_sent_to_a_model: events.filter((e) => e.type === 'model.refused').length,
    changes: events.filter((e) => CHANGES.includes(e.type)).slice(0, 20).map((e) => ({ at: e.at.slice(0, 10), who: e.actor_id ? name(e.actor_id) : 'النظام', what: changed(e, name) })),
    groups_connected: (await rows(db, "SELECT 1 FROM telegram_groups WHERE status = 'connected'")).length,
  };
}
function changed(e, name) {
  const d = JSON.parse(e.data);
  if (e.type === 'setting.changed') return `${FEATURES.find((f) => f.key === e.subject_id)?.label || e.subject_id}: ${d.value === true ? 'تشغيل' : d.value === false ? 'إيقاف' : d.value}`;
  if (e.type.startsWith('role.')) return `${e.type === 'role.enabled' ? 'تشغيل' : 'إيقاف'} موظف رقمي: ${e.subject_id}`;
  if (e.type === 'channel.telegram_linked') return `انربط تلغرام ${name(e.subject_id)}`;
  if (e.type === 'channel.link_created') return `انعمل رابط تلغرام إلى ${name(e.subject_id)}`;
  if (e.type === 'identity.approved') return 'اعتماد ترويسة';
  return e.type === 'channel.group_connected' ? 'انربطت مجموعة تلغرام' : 'انفصلت مجموعة تلغرام';
}
export const securityText = (r) => [
  `منو يكدر يغير:\n${r.people.map((p) => `- ${p.name}: ${p.may_change.join('، ') || 'ما يغير شي من الإعدادات'}`).join('\n')}`,
  r.refused.length ? `محاولات انرفضت بآخر ${r.days} أيام:\n${r.refused.slice(0, 7).map((x) => `- ${x.what} (${x.times})`).join('\n')}` : `ماكو محاولة انرفضت بآخر ${r.days} أيام.`,
  r.changes.length ? `تغييرات بآخر ${r.days} أيام:\n${r.changes.slice(0, 10).map((c) => `- ${c.at}، ${c.who}: ${c.what}`).join('\n')}` : '',
  r.not_sent_to_a_model ? `مرات منعت بيها إرسال معلومات خاصة لمزود الذكاء: ${r.not_sent_to_a_model}` : '',
  `مجموعات تلغرام مربوطة: ${r.groups_connected}`,
].filter(Boolean).join('\n\n');

/* ---------- automation engineer ---------- */
const alike = (a, b) => { const n = [...a].filter((w) => b.has(w)).length; return n >= 2 && n / Math.max(a.size, b.size) >= ALIKE; };
/** Work done again and again: tasks with the same words, and what this person asked for in the same words. */
export async function repeatedWork(ctx, { nowMs = Date.now() } = {}) {
  const since = new Date(nowMs - WINDOW.repeats * DAY).toISOString(), scope = await requirePermission(ctx.db, ctx.user, 'task.read'), v = visibilityWhere(scope, ctx.user);
  const tasks = (await rows(ctx.db, `SELECT id, title AS text, visibility, created_at FROM tasks WHERE created_at >= ? AND status != 'cancelled' AND COALESCE(source_ref, '') NOT LIKE 'review:%' AND COALESCE(source_ref, '') NOT LIKE 'website:%' AND ${v.sql.replace('owner_id', 'requester_id')} ORDER BY created_at`, since, ...v.args)).filter((t) => !ctx.group || t.visibility === 'shared');
  const asked = ctx.group ? [] : await rows(ctx.db, "SELECT id, text, created_at FROM messages WHERE direction = 'in' AND trust = 'internal' AND sender_id = ? AND created_at >= ? AND id != ? AND length(text) < 200 ORDER BY created_at", ctx.user.id, since, ctx.messageId || '');
  const groups = (list) => {
    const out = [];
    for (const x of list) {
      const words = new Set(contentWords(x.text));
      const g = out.find((o) => alike(o.words, words));
      if (g) g.all.push(x); else if (words.size >= 2) out.push({ words, all: [x] });
    }
    // three times in one afternoon is one piece of work, not a habit
    return out.filter((g) => g.all.length >= REPEATED && new Set(g.all.map((x) => x.created_at.slice(0, 10))).size >= REPEATED).map((g) => {
      const first = Date.parse(g.all[0].created_at), last = Date.parse(g.all.at(-1).created_at);
      return { what: g.all.at(-1).text, times: g.all.length, every_days: Math.max(1, Math.round((last - first) / DAY / (g.all.length - 1))), last: g.all.at(-1).created_at.slice(0, 10), id: g.all.at(-1).id, hidden: g.all.some((x) => x.visibility && x.visibility !== 'shared') };
    }).sort((a, b) => b.times - a.times).slice(0, 10);
  };
  const r = { days: WINDOW.repeats, tasks: groups(tasks), requests: groups(asked) };
  if (r.requests.length || r.tasks.some((t) => t.hidden)) ctx.visibility = 'restricted';
  return r;
}
export const repeatedText = (r) => {
  const part = (title, list) => (list.length ? `${title}:\n${list.map((g) => `- ${g.what} (${g.times} مرات، تقريباً كل ${g.every_days} يوم، آخرها ${g.last})`).join('\n')}` : '');
  return [part('مهام تتكرر', r.tasks), part('طلبات تكررها إلي', r.requests)].filter(Boolean).join('\n\n') || `ما لكيت شغل يتكرر ${REPEATED} مرات أو أكثر بآخر ${r.days} يوم.`;
};

/* ---------- skills developer ---------- */
/** How each skill really did: runs, failures and cost of finished work, and the skills nobody has used. */
export async function skillsReview(ctx) {
  await requirePermission(ctx.db, ctx.user, 'job.read');
  const skills = await rows(ctx.db, "SELECT name, status, environment, current_version FROM skills WHERE status != 'retired' ORDER BY name");
  const jobs = await rows(ctx.db, "SELECT s.value ->> 'name' AS name, j.status, j.stop_reason, j.usd, j.finished_at FROM exec_jobs j, json_each(j.skills) s WHERE j.status IN ('done','failed','stopped') AND COALESCE(j.stop_reason, '') != 'cancelled'");
  const loads = new Map((await rows(ctx.db, "SELECT subject_id AS name, COUNT(*) AS n, MAX(at) AS last FROM events WHERE type = 'skill.used' GROUP BY subject_id")).map((e) => [e.name, e]));
  return { skills: skills.map((s) => {
    const mine = jobs.filter((j) => j.name === s.name), done = mine.filter((j) => j.status === 'done'), used = loads.get(s.name);
    const heavy = s.environment === 'heavy', runs = heavy ? mine.length : used?.n || 0;
    return { name: s.name, approved: s.status === 'approved', version: s.current_version, runs, ...(heavy ? { succeeded: done.length, not_finished: mine.length - done.length, average_usd: done.length ? Math.round((done.reduce((n, j) => n + j.usd, 0) / done.length) * 100) / 100 : null } : {}), last_used: (heavy ? mine.map((j) => j.finished_at).filter(Boolean).sort().pop() : used?.last)?.slice(0, 10) || null };
  }) };
}
export const skillsText = (r) => {
  const used = r.skills.filter((s) => s.runs), never = r.skills.filter((s) => !s.runs);
  return [
    used.length ? `مهارات انستخدمت:\n${used.map((s) => `- ${s.name} (نسخة ${s.version}${s.approved ? '' : '، تجريبية'}): ${s.runs} مرات${s.succeeded === undefined ? '' : `، نجحت ${s.succeeded}${s.not_finished ? `، ما كملت ${s.not_finished}` : ''}${s.average_usd === null ? '' : `، معدل الكلفة ${s.average_usd.toFixed(2)} دولار`}`}، آخرها ${s.last_used}`).join('\n')}` : 'ولا مهارة انستخدمت لحد الآن.',
    never.length ? `ما مجربة بشغل فعلي بعد: ${never.map((s) => `${s.name}${s.approved ? '' : ' (تجريبية)'}`).join('، ')}` : '',
  ].filter(Boolean).join('\n\n');
};

/* ---------- risk analyst ---------- */
/** What the records show against one project, the most serious first. Every line is something recorded, or something that is not. */
export async function projectRisks(ctx, projectId, { nowMs = Date.now() } = {}) {
  if (!projectId) return null;
  const only = { sharedOnly: ctx.group }, { projects, hidden } = await projectList(ctx.db, ctx.user, { projectId, ...only }), p = projects[0];
  if (!p) return null;
  const risks = [], add = (rank, text) => risks.push({ rank, text }), today = new Date(nowMs).toISOString();
  let narrow = hidden;
  if (await scopeFor(ctx.db, ctx.user, 'task.read')) {
    const tasks = (await listTasks(ctx.db, ctx.user)).filter((t) => t.project_id === projectId && (!ctx.group || t.visibility === 'shared')), late = tasks.filter((t) => t.due_at && t.due_at < today), nobody = tasks.filter((t) => !t.assignee_id);
    if (late.length) add(1, `${late.length} مهام متأخرة، أقدمها من ${late[0].due_at.slice(0, 10)}: ${late[0].title}`);
    if (nobody.length) add(3, `${nobody.length} مهام بدون شخص مسؤول، مثل: ${nobody[0].title}`);
  }
  if (p.files) {
    const mine = new Set((await rows(ctx.db, 'SELECT id FROM documents WHERE project_id = ? UNION SELECT id FROM tasks WHERE project_id = ?', projectId, projectId)).map((x) => x.id));
    for (const o of await sentOffers(ctx.db, ctx.user, { projectId, ...only })) { if (o.visibility !== 'shared') narrow = true; add(2, `عرض انرسل من ${Math.floor((nowMs - Date.parse(o.sent)) / DAY)} يوم وما مسجل عقد بعده: ${o.file_name}`); }
    const flagged = new Set((await rows(ctx.db, 'SELECT v.id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.project_id = ?', projectId)).map((x) => x.id));
    for (const f of await waitingReview(ctx.db, ctx.user, only)) if (mine.has(f.id) || flagged.has(f.id)) { if (f.visibility !== 'shared') narrow = true; add(1, `${f.title} مبني على شي تغير وبعده ما تراجع: ${f.because}`); }
    const missing = Object.entries({ spec: 'مواصفات', boq: 'جدول كميات', signed_contract: 'عقد موقع' }).filter(([k]) => !p.files[k]).map(([, ar]) => ar), unknown = p.files.unknown || 0;
    if (missing.length) add(3, `ما مسجل بالمشروع: ${missing.join('، ')}${unknown ? ` (بس أكو ${unknown} ملفات نوعها غير محدد، ممكن تكون منها)` : ''}`);
  }
  if ((p.state || 'open') === 'open' && nowMs - Date.parse(p.last_activity) >= IDLE_DAYS * DAY) add(2, `ماكو حركة مسجلة من ${p.last_activity}`);
  if (['done', 'cancelled', 'on_hold'].includes(p.state) && p.open_tasks) add(2, `المشروع مسجل ${PROJECT_STATES[p.state]} وبعده بيه ${p.open_tasks} مهام مفتوحة`);
  if (narrow) ctx.visibility = 'restricted';
  return { project: { id: p.id, name: p.name }, risks: risks.sort((a, b) => a.rank - b.rank).map((r) => r.text) };
}
export const risksText = (r) => (r.risks.length ? `شنو يبين بسجلات ${r.project.name}، الأهم أول:\n${r.risks.map((x) => '- ' + x).join('\n')}` : `ما لكيت بسجلات ${r.project.name} شي يدل على خطر.`);
