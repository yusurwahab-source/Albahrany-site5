// Requests from the website form (T-034). One request is one opportunity and one follow-up task; nothing starts by
// itself. What the visitor wrote is kept apart from our own records: the task carries only the reference and the service,
// the text is always shown as a visitor's words, and reading it marks the conversation like any outside text.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent } from '../events.js';
import { requirePermission } from '../permissions.js';
import { fold, norm } from './text.js';

/** The services of the website (_build/services.json); a test keeps the two the same. */
export const SERVICES = {
  hvac: 'التبريد والتكييف المركزي', fire: 'مكافحة الحرائق', bms: 'إدارة البنايات (BMS)', elevators: 'المصاعد والسلالم الكهربائية', refrigeration: 'التبريد الصناعي والتجاري',
  tab: 'الاختبار والموازنة والتشغيل', 'after-sales': 'ما بعد البيع والصيانة', energy: 'رفع كفاءة الطاقة', iaq: 'جودة الهواء الداخلي', trigen: 'التوليد الثلاثي', other: 'خدمة أخرى أو غير محددة',
};
const REF = /^AB-\d{4}-\d{4,8}$/, FOLLOW_UP_MS = 864e5, SHOWN = 10;
export const VISITOR_NOTE = '(هذا كلام زائر كتبه بالموقع، غير مؤكد)';
const HIDDEN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]|(?!\n)\p{Cc}/gu;

function text(v, max, field) {
  const s = typeof v === 'string' ? v.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(HIDDEN, '').trim().slice(0, max) : '';
  if (!s) throw new HttpError(400, 'bad_request', `${field} is required`);
  return s;
}
const line = (v, max, field) => text(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, max, field);

/** Stores a request once. { id, services, name, contact, text } -> { ref, created } */
export async function receiveRequest(db, input) {
  if (!input || typeof input !== 'object' || !REF.test(String(input.id)) || !Array.isArray(input.services)) throw new HttpError(400, 'bad_request', 'id and services are required');
  const ref = input.id, services = [...new Set(input.services.map((s) => (Object.hasOwn(SERVICES, s) ? s : 'other')))];
  if (!services.length) services.push('other');
  const name = line(input.name, 120, 'name'), contact = line(input.contact, 250, 'contact'), body = text(input.text, 5000, 'text');
  const now = Date.now(), at = nowIso(now), sourceRef = 'website:' + ref, taskId = newId('tsk'), id = newId('opp');
  const owner = await db.prepare("SELECT id FROM users WHERE role = 'owner' AND active = 1 ORDER BY rowid LIMIT 1").first();
  // both or neither, and only once: a repeated send finds them there
  const [made] = await db.batch([
    db.prepare("INSERT INTO opportunities (id, source, source_ref, services, name, contact, text, created_at) VALUES (?, 'website', ?, ?, ?, ?, ?, ?) ON CONFLICT (source, source_ref) DO NOTHING").bind(id, ref, JSON.stringify(services), name, contact, body, at),
    db.prepare(`INSERT INTO tasks (id, title, requester_id, follow_up_at, last_update_at, source_ref, visibility, created_at)
        SELECT ?, ?, ?, ?, ?, ?, 'shared', ? WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE source_ref = ?)`)
      .bind(taskId, `متابعة طلب من الموقع ${ref} (${services.map((s) => SERVICES[s]).join('، ')})`, owner?.id ?? null, nowIso(now + FOLLOW_UP_MS), at, sourceRef, at, sourceRef),
  ]);
  const created = made.meta.changes === 1;
  if (created) await logEvent(db, { type: 'opportunity.received', subjectKind: 'opportunity', subjectId: id, data: { ref, services, taskId } });
  return { ref, created };
}

/** Requests whose task is still open, newest first, or the one with this reference whatever its state. */
export async function websiteRequests(db, user, ref = null) {
  await requirePermission(db, user, 'task.read');
  const rows = (await db.prepare(`SELECT o.*, t.status, u.name AS assignee FROM opportunities o LEFT JOIN tasks t ON t.source_ref = 'website:' || o.source_ref LEFT JOIN users u ON u.id = t.assignee_id
      WHERE ${ref ? 'o.source_ref = ?' : "COALESCE(t.status, 'open') NOT IN ('done','cancelled') AND ? IS NULL"} ORDER BY o.created_at DESC, o.rowid DESC LIMIT 50`).bind(ref).all()).results || [];
  return rows.map((o) => ({ ref: o.source_ref, received: o.created_at.slice(0, 10), services: JSON.parse(o.services).map((s) => SERVICES[s]), name: o.name, contact: o.contact, text: o.text, status: o.status, assignee: o.assignee }));
}
export const requestItem = (r) => ({ kind: 'opportunity', id: r.ref, title: `طلب من الموقع ${r.ref}`, visibility: 'shared' });
const head = (r) => `${r.ref}، ${r.received}، ${r.services.join('، ')}${r.assignee ? ` (${r.assignee})` : ''}`;
export const listText = (rows) => (rows.length ? `طلبات الموقع المفتوحة (${rows.length}):\n${rows.slice(0, SHOWN).map((r) => `- ${head(r)}: ${r.name}`).join('\n')}${rows.length > SHOWN ? '\n- وغيرها' : ''}\n${VISITOR_NOTE}\nللتفاصيل اكتب: طلب ${rows[0].ref}` : 'ماكو طلبات مفتوحة من الموقع.');
export const oneText = (r) => `${head(r)}\nالاسم: ${r.name}\nالتواصل: ${r.contact}\n${r.text.split('\n').map((l) => '> ' + l).join('\n')}\n${VISITOR_NOTE}`;

const ASKS = /^(?:(?:شنو|شكو|اكو|هل|انطيني|اعرض|راجع|شوف|show|any|what are|the) )*(?:(?:ال)?طلبات (?:(?:ال)?جديده )?(?:من |مال )?(?:ال)?(?:موقع|ويب سايت)(?: (?:ال)?(?:جديده|مفتوحه))?|(?:new )?website requests)(?: (?:هسه|اليوم|عدنا|عندنا))*$/u;
const ONE = /^(?:(?:افتح|اعرض|شنو|انطيني|راجع|شوف|تفاصيل|show|open) )*(?:(?:ال)?طلب |request )?(ab \d{4} \d{4,8})$/u;
/** "Website requests" or "request AB-2030-0001" and nothing else: { ref } with ref null for the list. */
export function parseWebsite(t) {
  const f = norm(fold(t)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), one = f.match(ONE);
  return one ? { ref: one[1].toUpperCase().replaceAll(' ', '-') } : ASKS.test(f) ? { ref: null } : null;
}
