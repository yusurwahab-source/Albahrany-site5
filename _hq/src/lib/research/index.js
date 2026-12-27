// Research that came back from the heavy lane (T-022): its record is kept here, and every quotation is
// looked up again on the page it names, by plain code and without a model. This proves that the page
// opens and contains those words, not that they were understood correctly.
import { HttpError, nowIso } from '../util.js';
import { logEvent } from '../events.js';
import { getSetting } from '../settings.js';
import { requirePermission, visibilityWhere } from '../permissions.js';
import { problems, finder, pageText, webAddress } from './record.js';

const RECORD_FILE = 'research.json';
const MAX_RECORD_BYTES = 500 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const REPORTS_PER_PASS = 2, SOURCES_PER_PASS = 8, NEW_PER_PASS = 5;
const TIMEOUT_MS = 10000, MAX_HOPS = 5, MAX_TRIES = 2;

/** For the scheduler: takes in finished research jobs and checks a few of their sources on each pass. */
export async function checkResearch(env, { fetcher = (...a) => fetch(...a) } = {}) {
  const db = env.HQ_DB;
  const fresh = await db.prepare(`SELECT j.id FROM exec_jobs j WHERE j.status IN ('done','stopped','failed') AND j.review_of IS NULL AND (j.skills LIKE '%"name":"research"%' OR j.skills LIKE '%"name":"study"%')
      AND NOT EXISTS (SELECT 1 FROM research_reports r WHERE r.job_id = j.id)
      AND (j.status = 'done' OR EXISTS (SELECT 1 FROM exec_artifacts a WHERE a.job_id = j.id AND a.name = ?)) ORDER BY j.finished_at LIMIT ?`).bind(RECORD_FILE, NEW_PER_PASS).all();
  for (const { id } of fresh.results || []) await take(env, id);
  const open = await db.prepare(`SELECT r.job_id, r.data, j.network, j.project_id, j.task_ref FROM research_reports r JOIN exec_jobs j ON j.id = r.job_id
      WHERE r.state = 'checking' ORDER BY r.updated_at LIMIT ?`).bind(REPORTS_PER_PASS).all();
  for (const row of open.results || []) {
    try { await checkOne(db, row, fetcher); } catch (e) { console.error('research', row.job_id, String(e?.message || e)); }
  }
}

async function take(env, jobId) {
  const db = env.HQ_DB;
  const a = await db.prepare('SELECT r2_key, bytes FROM exec_artifacts WHERE job_id = ? AND name = ? ORDER BY attempt DESC, rowid DESC LIMIT 1').bind(jobId, RECORD_FILE).first();
  let record = null, wrong;
  if (!a) wrong = [`the job left no ${RECORD_FILE}`];
  else if (a.bytes > MAX_RECORD_BYTES) wrong = [`${RECORD_FILE} is too large`];
  else {
    const o = await env.HQ_FILES.get(a.r2_key);
    if (!o) wrong = [`${RECORD_FILE} is missing from storage`];
    else {
      try { record = JSON.parse(new TextDecoder().decode(await o.arrayBuffer())); wrong = problems(record); }
      catch { wrong = [`${RECORD_FILE} is not valid JSON`]; }
    }
  }
  // the marks of our own check are ours alone: whatever the sandbox wrote in their place is dropped
  if (!wrong.length) for (const x of [...record.sources, ...record.statements, ...record.statements.flatMap((s) => s.evidence || [])]) { delete x.check; delete x.tries; }
  const state = wrong.length ? 'invalid' : 'checking';
  await db.prepare('INSERT OR IGNORE INTO research_reports (job_id, question, state, data, problems, updated_at) VALUES (?,?,?,?,?,?)')
    .bind(jobId, typeof record?.question === 'string' ? record.question.slice(0, 1000) : '', state, JSON.stringify(wrong.length ? {} : record), JSON.stringify(wrong.slice(0, 50)), nowIso()).run();
  if (wrong.length) await logEvent(db, { type: 'research.checked', subjectKind: 'job', subjectId: jobId, data: { state, problems: wrong.length } });
}

async function checkOne(db, row, fetcher) {
  const record = JSON.parse(row.data);
  const save = (state) => db.prepare('UPDATE research_reports SET state = ?, data = ?, updated_at = ? WHERE job_id = ?').bind(state, JSON.stringify(record), nowIso(), row.job_id).run();
  const finish = async (state) => {
    await save(state);
    await logEvent(db, { type: 'research.checked', subjectKind: 'job', subjectId: row.job_id, data: { state, ...count(record) } });
  };
  if (!(await getSetting(db, 'feature.internet_research', { projectId: row.project_id, taskId: row.task_ref }, true))) return finish('unchecked');

  const network = JSON.parse(row.network);
  for (const s of record.sources) if (!s.check && (s.tries || 0) >= MAX_TRIES) s.check = 'not_opened';
  const batch = record.sources.filter((s) => !s.check).slice(0, SOURCES_PER_PASS);
  for (const s of batch) s.tries = (s.tries || 0) + 1;
  if (batch.length) await save('checking');         // counted before the work, so a page that kills the Worker is not opened for ever
  await Promise.all(batch.map(async (s) => {
    const page = await open(s.url, network, fetcher);
    const says = page.check === 'opened' && finder(page.text);
    for (const e of record.statements.flatMap((x) => (x.kind === 'fact' ? x.evidence : []))) {
      if (e.source !== s.id || !says) continue;
      if (says(e.quote)) e.check = 'found';
      else if (!page.cut) e.check = 'missing';
    }
    s.check = page.check;
  }));
  if (record.sources.some((s) => !s.check)) return save('checking');
  for (const f of record.statements) {
    if (f.kind !== 'fact') continue;
    const seen = f.evidence.map((e) => e.check);
    f.check = seen.includes('found') ? 'quote_found' : seen.every((c) => c === 'missing') ? 'not_confirmed' : 'unchecked';
  }
  return finish('checked');
}

function mayOpen(url, network) {
  if (!webAddress(url)) return false;
  if (network.mode === 'open') return true;
  const host = new URL(url).hostname;
  return network.mode === 'hosts' && network.hosts.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h));
}

/** { check: 'opened' | 'unreadable' | 'not_opened', text, cut }. Each redirect has to pass the same rule as the address itself. */
async function open(address, network, fetcher) {
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let url = address, res;
    for (let hop = 0; ; hop++) {
      if (hop > MAX_HOPS || !mayOpen(url, network)) return { check: 'not_opened' };
      res = await fetcher(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; source-check)', Accept: 'text/html,text/plain' } });
      const to = res.status >= 300 && res.status < 400 && res.headers.get('Location');
      if (!to) break;
      await res.body?.cancel();
      url = new URL(to, url).href;
    }
    const type = (res.headers.get('Content-Type') || '').toLowerCase();
    if (!res.ok || !/^(text\/(html|plain)|application\/xhtml\+xml)/.test(type)) {
      await res.body?.cancel();
      return { check: res.ok ? 'unreadable' : 'not_opened' };
    }
    const { bytes, cut } = await readUpTo(res.body, MAX_PAGE_BYTES);
    const raw = decoder(type).decode(bytes);
    const text = type.startsWith('text/plain') ? raw : pageText(raw);
    if (raw.length > 5000 && text.replace(/\s+/g, ' ').length < 500) return { check: 'unreadable' };   // a page that draws itself with scripts
    return { check: 'opened', text, cut };
  } catch { return { check: 'not_opened' }; }
}

function decoder(type) {
  try { return new TextDecoder(/charset="?([\w-]+)/.exec(type)?.[1] || 'utf-8'); } catch { return new TextDecoder(); }
}
async function readUpTo(body, max) {
  const parts = [];
  let size = 0, cut = false;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size >= max) { cut = true; await reader.cancel(); break; }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return { bytes, cut };
}

// ---- reading --------------------------------------------------------------------------------

function count(record) {
  const all = record.statements || [];
  const facts = all.filter((s) => s.kind === 'fact');
  const quoteFound = facts.filter((s) => s.check === 'quote_found').length, notConfirmed = facts.filter((s) => s.check === 'not_confirmed').length;
  return {
    facts: facts.length, quoteFound, notConfirmed, unchecked: facts.length - quoteFound - notConfirmed,
    inferences: all.filter((s) => s.kind === 'inference').length, assumptions: all.filter((s) => s.kind === 'assumption').length, sources: (record.sources || []).length,
  };
}
const brief = (r) => ({ jobId: r.job_id, question: r.question, state: r.state, counts: count(JSON.parse(r.data)), projectId: r.project_id, visibility: r.visibility, startedBy: r.owner_id, finishedAt: r.finished_at });

async function rows(env, user, where, ...args) {
  const scope = await requirePermission(env.HQ_DB, user, 'job.read');
  const v = visibilityWhere(scope, user, 'j');
  return (await env.HQ_DB.prepare(`SELECT r.*, j.project_id, j.visibility, j.owner_id, j.finished_at FROM research_reports r JOIN exec_jobs j ON j.id = r.job_id
      WHERE ${v.sql} ${where} ORDER BY j.finished_at DESC LIMIT 100`).bind(...v.args, ...args).all()).results || [];
}
/** The research centre's list, newest first. As private as each job. */
export const listResearch = async (env, user) => (await rows(env, user, '')).map(brief);

/** One piece of research with its statements and sources, each with the result of our check. */
export async function getResearch(env, user, jobId) {
  const [r] = await rows(env, user, 'AND r.job_id = ?', jobId);
  if (!r) throw new HttpError(404, 'not_found', 'research not found');
  const d = JSON.parse(r.data);
  return {
    ...brief(r), problems: JSON.parse(r.problems), answer: d.answer ?? null, asOf: d.as_of ?? null, gaps: d.gaps || [],
    sources: (d.sources || []).map(({ id, title, publisher, url, published, accessed, check }) => ({ id, title, publisher, url, published, accessed, check })),
    statements: (d.statements || []).map(({ id, section, kind, text, evidence, from, basis, check }) => ({ id, section, kind, text, evidence, from, basis, check })),
  };
}
