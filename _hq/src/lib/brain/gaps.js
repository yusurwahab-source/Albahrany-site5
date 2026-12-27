// What the company does not know yet, and what contradicts itself (T-018, D-018).
import { newId, nowIso } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { findRevision } from '../documents/text.js';
import { norm, numbers, contentWords } from './text.js';

/** Records a gap once, for one person or (askUserId null) for the owner. A question already known in any state is not opened again. */
export async function recordGap(db, user, { question, options = [], why = null, status = 'open', priority = 3, askUserId = null }) {
  const q = String(question || '').trim().slice(0, 300);
  if (!q) return null;
  const known = (await db.prepare('SELECT id, question, status FROM knowledge_gaps').all()).results.find((g) => norm(g.question) === norm(q));
  if (known) return { id: known.id, existed: true };
  const id = newId('gap');
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o).trim()).filter(Boolean).slice(0, 5);
  await db.prepare('INSERT INTO knowledge_gaps (id, question, options, why, priority, status, ask_user_id, asked_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, q, JSON.stringify(opts), why, priority, status, askUserId, status === 'asked' ? nowIso() : null, nowIso()).run();
  await logEvent(db, { actor: userActor(user), type: 'gap.opened', subjectKind: 'knowledge_gap', subjectId: id });
  return { id, existed: false };
}

const stem = (w) => w.replace(/^(?:وال|بال|لل|ال)(?=.{3})/, '');
/** Whether a text is about what a question asks: two of its words, or its only one. */
export function related(text, question) {
  const said = new Set(contentWords(text).map(stem)), asked = new Set(contentWords(question).map(stem));
  const common = [...asked].filter((w) => said.has(w)).length;
  return common >= Math.min(2, Math.max(1, asked.size));
}
/** The questions waiting for this person, most valuable first: also those asked once and left unanswered. */
export async function openGaps(db, user) {
  const mine = user.role === 'owner' ? '(ask_user_id = ? OR ask_user_id IS NULL)' : 'ask_user_id = ?';
  return ((await db.prepare(`SELECT * FROM knowledge_gaps WHERE status IN ('open','asked') AND ${mine} ORDER BY priority, created_at LIMIT 100`).bind(user.id).all()).results || []).map((g) => ({ ...g, options: JSON.parse(g.options) }));
}
/** The most valuable multiple-choice question about what this person is talking about, at most one a day. Gaps with no named person go to the owner. */
export async function nextGap(db, user, { before, about, nowMs = Date.now() }) {
  const mine = user.role === 'owner' ? '(ask_user_id = ? OR ask_user_id IS NULL)' : 'ask_user_id = ?';
  const last = await db.prepare(`SELECT MAX(asked_at) AS at FROM knowledge_gaps WHERE ${mine}`).bind(user.id).first();
  if (last.at && nowMs - Date.parse(last.at) < 20 * 3600e3) return null;
  const g = ((await db.prepare(`SELECT * FROM knowledge_gaps WHERE status = 'open' AND ${mine} AND created_at < ? AND json_array_length(options) >= 2 ORDER BY priority, created_at LIMIT 200`).bind(user.id, before).all()).results || []).find((x) => related(about, x.question));
  return g ? { ...g, options: JSON.parse(g.options) } : null;
}
export async function markAsked(db, user, id) {
  await db.prepare("UPDATE knowledge_gaps SET status = 'asked', asked_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await logEvent(db, { actor: userActor(user), type: 'gap.asked', subjectKind: 'knowledge_gap', subjectId: id });
}
export async function answerGap(db, user, id, answer, recordId) {
  await db.prepare('UPDATE knowledge_gaps SET status = ?, answer = ?, answered_record_id = ? WHERE id = ?').bind(recordId ? 'answered' : 'dropped', answer, recordId, id).run();
  await logEvent(db, { actor: userActor(user), type: recordId ? 'gap.answered' : 'gap.dropped', subjectKind: 'knowledge_gap', subjectId: id });
}

/** "<words> <number> <unit>" statements in a text, one sentence at a time. */
function claims(text) {
  const out = [];
  for (const sentence of String(text || '').split(/[؛;\n]+|[.،](?!\d)/)) {
    const list = numbers(sentence);
    for (const n of list) {
      const unit = (n.text.slice(n.end).match(/^\s*(\p{L}+|%|\$)/u) || [])[1];
      if (!unit) continue;
      const about = new Set(contentWords(sentence).filter((w) => w !== unit && w !== unit.replace(/^ال/, '')));
      if (about.size >= 2) out.push({ value: n.value, unit, about, all: new Set(list.map((x) => x.value)), sentence: sentence.trim() });
    }
  }
  return out;
}
/** Two texts that give different figures, in the same unit, for the same thing. Null when they agree. */
export function contradiction(a, b) {
  for (const x of claims(a)) for (const y of claims(b)) {
    if (x.unit !== y.unit || x.all.has(y.value) || y.all.has(x.value)) continue;
    const common = [...x.about].filter((w) => y.about.has(w)).length;
    if (common >= 2 && common / Math.min(x.about.size, y.about.size) >= 0.75) return { a: { figure: `${x.value} ${x.unit}`, sentence: x.sentence }, b: { figure: `${y.value} ${y.unit}`, sentence: y.sentence }, about: [...x.about].filter((w) => y.about.has(w)).join(' ') };
  }
  return null;
}
const REVISED = /(?<![a-z])(?:revised|updated|amended|corrected|superseded|old)(?![a-z])|(?<!\p{L})(?:ال)?(?:معدل|معدله|محدث|محدثه|منقح|منقحه|مصحح|مصححه|قديم|قديمه)(?!\p{L})/u;
const marked = (i) => [i.fileName, i.title, i.versionLabel].some((s) => s && (REVISED.test(norm(s).replace(/_/g, ' ')) || findRevision(s)));
/** Two files of one kind, one of them marked as revising: the company keeps both, so they may differ. */
const revises = (a, b) => a.kind === 'document' && b.kind === 'document' && (!a.projectName || !b.projectName || a.projectName === b.projectName) && (marked(a) || marked(b));
/** The first contradiction between things read in one turn. Versions of one document, or documents of different kinds (an offer and our quotation), may differ. */
export function conflictIn(items, matters = () => true) {
  const list = items.filter((i) => i.text && i.status !== 'superseded');
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.id === b.id || (a.documentId && a.documentId === b.documentId) || (a.docKind && b.docKind && a.docKind !== b.docKind) || revises(a, b) || !matters(a, b)) continue;
    const c = contradiction(a.text, b.text);
    if (c) return { ...c, itemA: a, itemB: b };
  }
  return null;
}
