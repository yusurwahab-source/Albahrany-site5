// Corporate memory (Workspace V2 Phase 4, docs/workspace-v2/concepts_brief.md D4–D6, D8): record
// types and areas, validation, search text, the content scan, and the Markdown file a record becomes
// in the GitHub mirror. No I/O here.

// Company types, each with its fixed repository folder. A record's area is fixed when it is created.
export const COMPANY_TYPES = [
  { key: 'profile', label: 'ملف الشركة', area: 'profile' },
  { key: 'organisation', label: 'التنظيم والهيكل', area: 'organisation' },
  { key: 'management_decision', label: 'قرار إداري', area: 'management-decisions' },
  { key: 'policy', label: 'سياسة', area: 'policies' },
  { key: 'process', label: 'إجراء عمل', area: 'business-processes' },
  { key: 'supplier', label: 'مورّد', area: 'suppliers' },
  { key: 'engineering', label: 'معرفة هندسية', area: 'engineering-knowledge' },
  { key: 'commercial', label: 'معرفة تجارية', area: 'commercial-knowledge' },
  { key: 'lesson', label: 'درس مستفاد', area: 'lessons-learned' },
];
export const PROJECT_TYPES = [
  { key: 'decision', label: 'قرار' },
  { key: 'specification', label: 'مواصفة أو معدّة' },
  { key: 'price', label: 'سعر أو عرض سعر' },
  { key: 'instruction', label: 'تعليمات' },
  { key: 'agreement', label: 'اتفاق' },
  { key: 'milestone', label: 'مرحلة أو تاريخ المشروع' },
  { key: 'problem', label: 'مشكلة وحلّها' },
  { key: 'open_issue', label: 'مسألة مفتوحة' },
];
export const CERTAINTY = [
  { key: 'confirmed', label: 'حقيقة مؤكدة' },
  { key: 'decision', label: 'قرار معتمد' },
  { key: 'suggestion', label: 'اقتراح' },
  { key: 'opinion', label: 'رأي' },
  { key: 'uncertain', label: 'غير مؤكد' },
];
const COMPANY = new Map(COMPANY_TYPES.map((t) => [t.key, t]));
const PROJECT = new Set(PROJECT_TYPES.map((t) => t.key));
const CERT = new Set(CERTAINTY.map((c) => c.key));
export const LIMITS = { title: 150, body: 8000, tags: 200 };

export function typeOk(scope, type) { return scope === 'company' ? COMPANY.has(type) : scope === 'project' && PROJECT.has(type); }
export function areaFor(scope, type) { return scope === 'company' ? COMPANY.get(type).area : 'project'; }

/** The repository path of a record. Paths hold only uids, never titles or project names. */
export function pathFor(r) {
  if (r.scope === 'project') return 'projects/' + r.project_uid + '/' + r.uid + '.md';
  if (r.area === 'profile') return 'company/profile.md';
  if (['management-decisions', 'policies', 'business-processes', 'organisation'].includes(r.area)) return 'company/' + r.area + '/' + r.uid + '.md';
  return r.area + '/' + r.uid + '.md';
}

// ------------------------------------------------------------------ ids
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A ULID: 48-bit time + 80 random bits, Crockford base 32 (sorts by creation time). */
export function ulid(ms = Date.now()) {
  let t = '', n = ms;
  for (let i = 0; i < 10; i++) { t = CROCKFORD[n % 32] + t; n = Math.floor(n / 32); }
  const r = crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (let i = 0; i < 16; i++) s += CROCKFORD[r[i] % 32];
  return t + s;
}
export const UID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

// ------------------------------------------------------------------ text
function clean(v, max, multiline) {
  if (typeof v !== 'string') return null;
  let s = v.replace(/\r\n?/g, '\n').replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '').trim();
  if (multiline) s = s.replace(/\n{4,}/g, '\n\n\n');
  return s && s.length <= max ? s : null;
}
export function cleanTags(v) {
  if (v == null || v === '') return '';
  const list = (Array.isArray(v) ? v : String(v).split(/[,،]/)).map((t) => String(t).replace(/[\u0000-\u001F]/g, '').trim()).filter(Boolean);
  const out = [...new Set(list)].slice(0, 12).join(', ');
  return out.length <= LIMITS.tags ? out : null;
}
/** Checks the content of a version. Returns { title, body, tags, certainty } or { error }. */
export function checkContent(b) {
  const title = clean(b.title, LIMITS.title, false);
  if (!title) return { error: 'title' };
  const body = clean(b.body, LIMITS.body, true);
  if (!body) return { error: 'body' };
  const tags = cleanTags(b.tags);
  if (tags === null) return { error: 'tags' };
  const certainty = b.certainty || 'confirmed';
  if (!CERT.has(certainty)) return { error: 'certainty' };
  return { title, body, tags, certainty };
}

/** Search text (D6): tashkeel and tatweel removed, alef/teh marbuta/alef maqsura folded, Latin lower case,
 *  Arabic-Indic digits as ASCII. Also used to normalise questions. */
export function normalise(s) {
  return String(s || '')
    .replace(/[ً-ٰٟۖ-ۭـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .toLowerCase().replace(/\s+/g, ' ').trim();
}
export function searchText(v) { return normalise([v.title, v.tags, v.body].join(' \n ')); }
/** Search terms of a query: words of 2+ characters, at most 8. */
export function terms(q) { return [...new Set(normalise(q).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))].slice(0, 8); }

// ------------------------------------------------------------------ content scan (D8)
// Before mirroring, the title, tags and body are checked for secret-like strings, e-mail addresses
// and phone numbers. A match blocks mirroring until an approver edits the record or confirms it.
const SCAN = [
  { key: 'email', label: 'بريد إلكتروني', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { key: 'phone', label: 'رقم هاتف', re: /(?:\+|00)\d[\d\s().-]{7,}\d|\b0?7[3-9]\d[\s.-]?\d{3}[\s.-]?\d{4}\b|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/ },
  { key: 'secret', label: 'كلمة سر أو مفتاح', re: /(?:password|passwd|pwd|secret|api[_ -]?key|token|كلمة\s*(?:ال)?(?:سر|مرور|السر|المرور)|الرمز\s*السري)\s*[:=：]\s*\S+/i },
  { key: 'key', label: 'مفتاح أو رمز دخول', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,})\b|\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9])/ },
];
/** The kinds of sensitive content found, e.g. [{ key: 'email', label: 'بريد إلكتروني' }]. */
export function scan(v) {
  // the project name is written into the mirrored file too (D5), so it is scanned with the rest
  const text = [v.title, v.tags, v.body, v.project_name || ''].join('\n').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  return SCAN.filter((s) => s.re.test(text)).map(({ key, label }) => ({ key, label }));
}

// ------------------------------------------------------------------ the Markdown file
const q = (s) => JSON.stringify(s == null ? '' : String(s)); // JSON strings are valid YAML scalars
export const person = (email) => String(email || '').split('@')[0];
/**
 * The display name written to GitHub for an address (D5: display names only, never addresses).
 * names: { email: 'name' } from the secret MEMORY_AUTHOR_NAMES; anyone not listed becomes
 * «موظف-xxxxxx» (6 hex digits of a salted hash), which does not reveal the address.
 */
export async function displayName(email, names, salt) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return '';
  if (names && typeof names[e] === 'string' && names[e].trim()) return names[e].trim().slice(0, 60);
  return 'موظف-' + (await sha256((salt || '') + '|' + e)).slice(0, 6);
}
export function authorNames(env) {
  try {
    const m = JSON.parse(env.MEMORY_AUTHOR_NAMES || '{}');
    return Object.fromEntries(Object.entries(m).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  } catch (e) { return {}; }
}
const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

export async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Git's blob id of a text file (SHA-1 of "blob <bytes>\0<content>"): compared with the repository tree. */
export async function gitBlobSha(content) {
  const bytes = new TextEncoder().encode(content);
  const head = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  const d = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The file for a record: YAML front matter (no e-mail addresses: display names only) and the body.
 * r: the record row (with project_name for project records); v: its approved version.
 */
export async function recordFile(r, v, who = async (e) => person(e)) {
  const contentSha = await sha256(v.title + '\n' + v.body);
  const tags = v.tags ? v.tags.split(',').map((t) => t.trim()).filter(Boolean) : [];
  const fm = [
    '---',
    'uid: ' + r.uid,
    'title: ' + q(v.title),
    'scope: ' + r.scope,
    r.scope === 'project' ? 'project_uid: ' + r.project_uid : null,
    'area: ' + r.area,
    'type: ' + v.type,
    'tags: [' + tags.map(q).join(', ') + ']',
    'certainty: ' + v.certainty,
    'status: ' + r.status,
    'version: ' + v.version,
    'supersedes: ' + (r.supersedes || ''),
    'superseded_by: ' + (r.superseded_by || ''),
    'source: ' + q(String(r.source_ref || 'manual').replace(/@.*$/, '')),
    'author: ' + q(await who(v.author)),
    'original_author: ' + q(await who(r.original_author)),
    'approved_by: ' + q(await who(v.decided_by)),
    'created: ' + day(r.created_at),
    'approved: ' + day(v.decided_at),
    r.obsolete_at ? 'obsolete: ' + day(r.obsolete_at) : null,
    'content_sha256: ' + contentSha,
    '---',
  ].filter((x) => x !== null);
  const notice = r.status === 'superseded' ? '> **هذا السجل مستبدَل** بالسجل ' + r.superseded_by + '. يبقى هنا للتاريخ فقط.\n\n'
    : r.status === 'obsolete' ? '> **هذا السجل ملغى** (لم يعد ساريًا). يبقى هنا للتاريخ فقط.\n\n' : '';
  const project = r.scope === 'project' ? '\n\n---\nالمشروع: ' + (r.project_name || '') + '\n' : '\n';
  return fm.join('\n') + '\n\n# ' + v.title + '\n\n' + notice + v.body + project;
}

/** README.md: purpose, rules and the list of superseded and obsolete records. */
export function readmeFile(retired) {
  const lines = [
    '# ذاكرة مجموعة البحراني (Albahrany Group company memory)',
    '',
    'نسخة مقروءة من السجلات المعتمدة في «ذاكرة الشركة» في مساحة العمل. **المرجع هو مساحة العمل**: كل تعديل يُكتب هناك ويُعتمد هناك، ثم يُنسخ إلى هنا تلقائيًا. التعديلات المباشرة في هذا المستودع لا تُستورد، وتظهر في مساحة العمل كـ«تعديل خارج مساحة العمل».',
    '',
    'A read-only mirror of approved records in the workspace\'s company memory. **The workspace is the authority**: edit and approve there; direct edits here are not imported and are flagged as drift.',
    '',
    '- كل سجل ملف واحد باسم معرّفه (uid)؛ لا تتغير المسارات أبدًا. / One file per record, named by its uid; paths never change.',
    '- لا عناوين بريد إلكتروني ولا كلمات سر ولا تسجيلات صوتية ولا محادثات كاملة. / No e-mail addresses, secrets, recordings or chat logs.',
    '- **تنبيه:** يحتفظ GitHub بكل نسخة سابقة من كل ملف حتى بعد حذفه. ما يحتاج إلى حذف حقيقي يبقى في مساحة العمل فقط. / GitHub keeps every past version, even after a file is deleted; anything that may need real deletion stays in the workspace only.',
    '- إعادة البناء من هذا المستودع: `npm run memory:rebuild -- <checkout>` في مستودع الموقع. / Rebuild: `npm run memory:rebuild -- <checkout>` in the site repository.',
    '',
    '## سجلات مستبدلة أو ملغاة / Superseded or obsolete records',
    '',
  ];
  if (!retired.length) lines.push('لا يوجد. / None.');
  for (const r of retired) lines.push('- `' + r.uid + '` — ' + (r.status === 'superseded' ? 'مستبدَل بـ `' + r.superseded_by + '`' : 'ملغى'));
  return lines.join('\n') + '\n';
}
