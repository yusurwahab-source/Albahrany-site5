// "R2 was sent on ...": a person's own explicit words about one named version become the proof that it was sent
// or approved. Code finds the version; when more than one fits, the person chooses.
import { HttpError } from '../util.js';
import { scopeFor } from '../permissions.js';
import { findDate, findRevision } from '../documents/text.js';
import { norm } from './text.js';
import { asksLatest, findProject } from './control.js';
import { documentItem } from './tools.js';

const L = '(?<!\\p{L})', R = '(?!\\p{L})';
const VERBS = {
  sent: new RegExp(`${L}(?:انرسل(?:ت)?|ارسلنا(?:ه|ها)?|ارسلت(?:ه|ها)?|دزينا(?:ه|ها)?|دزيت(?:ه|ها)?|تم ارسال(?:ه|ها)?|(?:was|were|been) sent|(?:i|we) sent)${R}`, 'u'),
  approved: new RegExp(`${L}(?:انعتمد(?:ت)?|اعتمدنا(?:ه|ها)?|اعتمدت(?:ه|ها)?|معتمد(?:ه)?|تم اعتماد(?:ه|ها)?|(?:is|was|been) approved|(?:i|we) approved)${R}`, 'u'),
};
const THING = new RegExp(`${L}(?:ال|هال|لل|و|ب)*(?:عرض(?:نا)?|عقد(?:نا)?|ملحق|ملف|نسخه|مستند|مراجعه|quotation|offer|contract|annex|file|version|revision)${R}|\\.(?:pdf|docx?|xlsx?)${R}|(?<![a-z0-9])r(?:ev)?\\.? ?\\d`, 'u');
const NOT_A_STATEMENT = new RegExp(`${L}(?:هل|شنو|شكد|منو|وين|شوكت|متي|ليش|ياهو|لو|اذا|لازم|راح|رح|ممكن|يجب|اريد|نريد|لما|بعد ما|قبل ما|باجر|اكتب|جهز|دز|دزلي|انطيني|قارن|if|when|did|should|will|must)${R}|[؟?]`, 'u');
const NEGATED = new RegExp(`${L}(?:ما|مو|لم|مش|بعده|بعدها|not|never)(?: \\p{L}+)?\\s*$`, 'u');

/** { state, at, withdraw } when the text states that a document was sent or approved, else null. */
export function parseState(text, now = new Date(Date.now() + 3 * 3600e3)) {
  const t = norm(text);
  if (t.length > 200 || !THING.test(t) || NOT_A_STATEMENT.test(t) || asksLatest(text) && !/\.\w{3,4}/.test(t)) return null;
  const hits = Object.entries(VERBS).map(([state, re]) => ({ state, m: t.match(re) })).filter((h) => h.m);
  if (hits.length !== 1) return null;                                  // both at once: said in two messages, or left to the conversation
  const { state, m } = hits[0], after = t.slice(m.index + m[0].length);
  const day = (back) => new Date(now.getTime() - back * 864e5).toISOString().slice(0, 10);
  const at = /(?<!\p{L})(?:اليوم|today)(?!\p{L})/u.test(t) ? day(0) : /(?<!\p{L})(?:البارحه|امس|yesterday)(?!\p{L})/u.test(t) ? day(1) : findDate(after);
  return { state, at, future: !!at && at > day(0), withdraw: NEGATED.test(t.slice(0, m.index)) };
}

const KINDS = [['supplier_offer', /(?:عرض|عروض) (?:ال)?(?:مورد|مجهز)|supplier/], ['our_quotation', /عرض|quotation|offer/], ['annex', /ملحق|annex/], ['signed_contract', /عقد|contract/], ['draft_contract', /عقد|contract/]];
/** The versions the words can mean, narrowed by file name, then by "this file", kind, project, revision. */
export async function statedVersions(ctx, text, { state, withdraw }, lastFiles) {
  const t = norm(text), out = new Map();
  const add = async (list) => { for (const v of list) { const i = v && !out.has(v.versionId) && await documentItem(ctx, v); if (i) out.set(i.id, { ...i, state: v.state ?? null }); } };
  const written = await ctx.documents.searchDocuments(ctx.db, ctx.user, text, { includeOld: true, limit: 50 });
  await add(written.filter((v) => t.includes(norm(v.fileName)) || (norm(v.fileName).replace(/\.\w+$/, '').length > 5 && t.includes(norm(v.fileName).replace(/\.\w+$/, '')))));
  if (!out.size && /(?<!\p{L})(?:هذا|هاي|هذه|هال\p{L}+|this)(?!\p{L})/u.test(t) && lastFiles.length) await add(lastFiles.map((f) => ({ versionId: f.versionId, fileName: f.name })));
  const project = findProject(t, ctx.projects, ctx.conv.project_id).project?.id || ctx.conv.project_id;
  if (!out.size && project) {
    const supplier = KINDS[0][1].test(t);
    for (const [kind, re] of KINDS) {
      if (!re.test(t) || (supplier && kind === 'our_quotation')) continue;
      const v = await ctx.documents.currentVersion(ctx.db, ctx.user, { projectId: project, kind });
      if (v) await add([v, ...(v.olderVersions || []), ...(v.otherDocuments || []), ...(v.otherLanguages || [])]);
    }
  }
  const label = findRevision(t)?.rank;
  let list = [...out.values()];
  if (label != null) list = list.filter((i) => (findRevision(i.fileName)?.rank ?? findRevision(i.versionLabel || '')?.rank) === label);
  if (withdraw) {
    const proven = [];
    for (const i of list) if (await ctx.db.prepare('SELECT 1 FROM document_states WHERE version_id = ? AND state = ? AND withdrawn_at IS NULL').bind(i.id, state).first()) proven.push(i);
    return proven;
  }
  return list;
}

export async function mayState(ctx, state) {
  // approving stays with whoever may approve; saying that something was sent needs only the right to edit documents
  if (!(await scopeFor(ctx.db, ctx.user, 'document.write'))) return false;
  return state !== 'approved' || !!(await scopeFor(ctx.db, ctx.user, 'memory.approve'));
}
export async function saveState(ctx, versionId, { state, at, withdraw, words }) {
  if (!(await mayState(ctx, state))) throw new HttpError(403, 'forbidden');
  await ctx.documents.recordState(ctx.db, ctx.user, versionId, { state, at, withdraw, source: 'person', evidence: words });
}
export const stateWords = { sent: 'انرسل', approved: 'انعتمد' };
