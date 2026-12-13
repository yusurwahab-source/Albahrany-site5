// What Maha may use to answer one question (brief D6, D2b, D7): a small, relevant selection instead of
// every record. No embeddings and no extra AI call: normalised Arabic words matched with LIKE in D1,
// scored here.
//   memory  approved records (active, or superseded and marked so), in the scope asked about
//   files   cards (name, category, description, folder, date, uploader) of files marked
//           «ملف معتمد — متاح لست مها» only: ai_ok = 1 is part of the SQL, never filtered later
//   agenda  events for the period the question names (or around today), and deadlines just passed
import { normalise } from './memory.js';
import { CATEGORIES } from './file-index.js';
import { EVENT_CATEGORIES } from './agenda.js';

export const MAX_RECORDS = 8;
export const MAX_RECORD_CHARS = 8000;   // about 4,000 tokens by the code's 2-characters-per-token rule
export const MAX_FILES = 8;
export const MAX_EVENTS = 40;
const BODY_CHARS = 1500;
const DAY = 864e5;
const BAGHDAD_MS = 3 * 3600e3;
// categories where a date that has passed matters («فات تاريخه»): staff confirm whether it was met
export const DEADLINE_CATS = new Set(['deadline', 'quotation', 'delivery', 'payment']);
const CAT_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]));
const EV_LABEL = Object.fromEntries(EVENT_CATEGORIES.map((c) => [c.key, c.label]));

// question words and fillers that say nothing about the subject (normalised spelling)
const STOP = new Set(('ما ماذا متي اين كيف كم لماذا هل من هو هي هم في علي عن الي من مع او ام ثم كل بعض اي التي الذي الذين '
  + 'هذا هذه ذلك تلك هناك لدينا عندنا عندي لدي اريد اعطني اعطيني ابي بدي اعرف معرفه قل قولي اذكر اكتب لي لنا يا ست مها '
  + 'لا لم لن قد كان كانت يكون تكون شي شيء اكو شنو شلون وين منو ليش هسه بس حول بخصوص بشان يخص المتعلقه المتعلق '
  + 'يقول تقول يقولون رابط رابطه الشركه شركه المشروع مشروع موجود موجوده يوجد توجد the a an of to in on for is are what which who').split(' '));

/** Light stemming: strips a leading article or conjunction and a common plural or feminine ending, so
 *  «المضخات», «مضخة» and «مضخات» all search for «مضخ». Applied to the question only; LIKE '%term%'
 *  then finds every form in the records. */
export function stem(w) {
  let s = w;
  for (const p of ['وبال', 'وال', 'بال', 'كال', 'فال', 'لل', 'ال']) if (s.startsWith(p) && s.length - p.length >= 3) { s = s.slice(p.length); break; }
  if (/^[وبلف]/.test(s) && s.length >= 5 && !s.startsWith('لل')) s = s.slice(1);
  for (const e of ['ات', 'ون', 'ين', 'ه', 'ي']) if (s.endsWith(e) && s.length - e.length >= 3) { s = s.slice(0, -e.length); break; }
  return s;
}

/** The search terms of a question: normalised, without fillers, stemmed, at most 10. */
export function queryTerms(q) {
  const words = normalise(q).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !STOP.has(w));
  return [...new Set(words.map(stem).filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 10);
}

const likeArg = (t) => '%' + t.replace(/[\\%_]/g, (c) => '\\' + c) + '%';

/** Field-weighted score: a term in the title counts 3, in the tags 2, in the body 1. */
function scoreText(fields, terms) {
  let score = 0, hits = 0;
  for (const t of terms) {
    let best = 0;
    for (const [text, w] of fields) if (text && text.includes(t)) best = Math.max(best, w);
    if (best) { score += best; hits++; }
  }
  return { score, hits };
}
/** Enough to be worth sending: a strong match (title, tags or name), or several terms. */
const relevant = (s, n) => s.hits > 0 && (s.score >= 2 || n === 1) && (n < 3 || s.hits >= 2 || s.score >= 3);

// ------------------------------------------------------------------ memory
export async function searchMemory(env, terms, projectId) {
  if (!terms.length) return [];
  const likes = terms.map((_, i) => `r.search_text LIKE ?${i + 2} ESCAPE '\\'`).join(' OR ');
  const rows = (await env.DB.prepare(`SELECT r.uid, r.scope, r.project_id, r.type, r.status, r.current_version, r.supersedes, r.superseded_by,
        v.title, v.body, v.tags, v.certainty, v.decided_at, f.name AS project
      FROM mem_records r JOIN mem_versions v ON v.record_id = r.id AND v.version = r.current_version
      LEFT JOIN ws_folders f ON f.id = r.project_id
      WHERE r.current_version IS NOT NULL AND r.status IN ('active', 'superseded')
        AND r.storage = 'github' -- «في مساحة العمل فقط» is for personal or deletable knowledge: it never leaves D1, not even to Maha
        AND (?1 IS NULL OR r.scope = 'company' OR r.project_id = ?1) AND (${likes})
      LIMIT 80`).bind(projectId == null ? null : projectId, ...terms.map(likeArg)).all()).results;
  const scored = [];
  for (const r of rows) {
    const s = scoreText([[normalise(r.title), 3], [normalise(r.tags), 2], [normalise(r.body), 1], [normalise(r.project), 1]], terms);
    if (!relevant(s, terms.length)) continue;
    const bonus = (r.status === 'active' ? 0.5 : 0) + (projectId != null && r.project_id === projectId ? 1 : 0);
    scored.push({ ...r, score: s.score + bonus });
  }
  scored.sort((a, b) => b.score - a.score || (a.decided_at < b.decided_at ? 1 : -1));
  const out = [];
  let chars = 0;
  for (const r of scored) {
    if (out.length >= MAX_RECORDS) break;
    const body = r.body.length > BODY_CHARS ? r.body.slice(0, BODY_CHARS - 1) + '…' : r.body;
    const size = r.title.length + body.length + (r.tags || '').length + 120;
    if (out.length && chars + size > MAX_RECORD_CHARS) break;
    chars += size;
    out.push({ ...r, body });
  }
  return out;
}

// ------------------------------------------------------------------ files (approved only)
export async function searchFiles(env, terms, projectId) {
  if (!terms.length) return [];
  const [folders, files] = (await env.DB.batch([
    env.DB.prepare('SELECT id, parent_id, name FROM ws_folders'),
    // the only files Maha may see; the card, never the contents
    env.DB.prepare('SELECT id, folder_id, name, category, description, created_at, created_by FROM ws_files WHERE deleted_at IS NULL AND ai_ok = 1 ORDER BY id DESC LIMIT 1000'),
  ])).map((r) => r.results);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain = (id) => { const out = []; let f = byId.get(id); for (let n = 0; f && n < 50; n++) { out.unshift(f); f = f.parent_id === null ? null : byId.get(f.parent_id); } return out; };
  const scored = [];
  for (const f of files) {
    const path = chain(f.folder_id);
    const root = path[0];
    if (!root || (projectId != null && root.id !== projectId)) continue;
    const pathText = path.map((x) => x.name).join(' / ');
    const s = scoreText([[normalise(f.name), 3], [normalise(f.description), 2], [normalise(CAT_LABEL[f.category] || ''), 1], [normalise(pathText), 1]], terms);
    if (!relevant(s, terms.length)) continue;
    scored.push({ ...f, path: pathText, project_id: root.id, score: s.score });
  }
  scored.sort((a, b) => b.score - a.score || b.id - a.id);
  return scored.slice(0, MAX_FILES);
}

// ------------------------------------------------------------------ agenda
const bdDay = (ms) => new Date(ms + BAGHDAD_MS).toISOString().slice(0, 10);
const bdMidnight = (day) => Date.parse(day + 'T00:00:00Z') - BAGHDAD_MS;

/** The period a question names, as Baghdad days [from, to). Default: a week back to two weeks ahead. */
export function periodOf(question, t) {
  const q = normalise(question);
  const today = bdMidnight(bdDay(Date.parse(t)));
  const span = (a, b, label) => ({ from: today + a * DAY, to: today + b * DAY, label });
  // whole words only (with an optional و/ب/ل/ف before), so «بغداد» is not «غدا» and «الخامس» not «امس»
  const has = (alt) => new RegExp('(?<!\\p{L})[وبلف]?(?:' + alt + ')(?!\\p{L})', 'u').test(q);
  const WEEK = 'الاسبوع|اسبوع', MONTH = 'الشهر|شهر', NEXT = ' (?:القادم|الجاي|المقبل|الياي)';
  if (has('(?:' + WEEK + ')' + NEXT)) return span(7, 14, 'الأسبوع القادم');
  if (has('(?:' + MONTH + ')' + NEXT)) {
    const [y, m] = bdDay(Date.parse(t)).split('-').map(Number);
    const first = (yy, mm) => bdMidnight(new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 10));
    return { from: first(y, m + 1), to: first(y, m + 2), label: 'الشهر القادم' };
  }
  if (has('باجر|بكره|بكرا|غدا|الغد')) return span(1, 2, 'غدًا');
  if (has('البارحه|امس|الامس|البارح')) return span(-1, 0, 'أمس');
  if (has('اليوم|هسه|الان') && !has(WEEK + '|' + MONTH)) return span(0, 1, 'اليوم');
  if (has(WEEK)) return span(0, 7, 'الأيام السبعة القادمة');
  if (has(MONTH)) return span(0, 30, 'الثلاثون يومًا القادمة');
  return span(-7, 14, 'من أسبوع مضى إلى أسبوعين قادمين');
}

/** Active agenda events in [from, to), the project asked about (and company-wide ones) or all. */
export async function agendaRows(env, { from, to, projectId, limit = MAX_EVENTS, categories = null }) {
  return (await env.DB.prepare(`SELECT e.id, e.title, e.category, e.project_id, e.all_day, e.start_at, e.end_at, e.start_date, e.end_date, e.location, e.span_start, e.span_end, f.name AS project
      FROM ws_events e LEFT JOIN ws_folders f ON f.id = e.project_id
      WHERE e.status = 'active' AND e.span_end > ?1 AND e.span_start < ?2 AND (?3 IS NULL OR e.project_id = ?3 OR e.project_id IS NULL)
        AND (?5 IS NULL OR e.category IN (SELECT value FROM json_each(?5)))
      ORDER BY e.span_start LIMIT ?4`).bind(new Date(from).toISOString(), new Date(to).toISOString(), projectId == null ? null : projectId, limit,
      categories ? JSON.stringify([...categories]) : null).all()).results;
}

/** One event as a line of text for the model (Baghdad time). */
export function eventLine(e, t, safe) {
  const bd = (iso) => new Date(Date.parse(iso) + BAGHDAD_MS).toISOString().slice(0, 16).replace('T', ' ');
  const when = e.all_day
    ? (e.end_date && Date.parse(e.end_date) - Date.parse(e.start_date) > DAY ? `${e.start_date} → ${new Date(Date.parse(e.end_date) - DAY).toISOString().slice(0, 10)} (all day)` : `${e.start_date} (all day)`)
    : bd(e.start_at) + (e.end_at ? ' → ' + bd(e.end_at).slice(11) : '');
  const passed = DEADLINE_CATS.has(e.category) && e.span_end <= t ? ' — its date has passed' : '';
  return `- ${when} · ${EV_LABEL[e.category] || e.category} · ${safe(e.title, 120)}${e.project ? ' · project: ' + safe(e.project, 120) : ' · company-wide'}${e.location ? ' · at ' + safe(e.location, 80) : ''}${passed}`;
}
