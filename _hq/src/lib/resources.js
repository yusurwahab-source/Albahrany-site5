// The resource manager (D-030..D-032). Before any work: does this need AI at all, how much, which
// model, which tools, and is there budget for it. Rules first; no model is called to decide.
import { newId, nowIso, HttpError } from './util.js';
import { logEvent, userActor } from './events.js';
import { getSetting } from './settings.js';
import { providers as builtIn } from './providers.js';

const has = (text, words) => words.some((w) => text.includes(w));
const TIERS = ['economy', 'balanced', 'strong'];

const RULES = {
  register: ['سجل', 'سجلي', 'احفظ', 'خزن', 'register', 'save this', 'file this'],
  quick: ['سريع', 'مختصر', 'باختصار', 'فكرة سريعة', 'quick', 'brief'],   // a summary is not here: it asks for a short answer, not for a shallow reading
  deep: ['بالكامل', 'بالتفصيل', 'دراسة جدوى', 'ادرس', 'دراسة شاملة', 'أفضل إمكانياتك', 'in depth', 'feasibility', 'full study'],
  quotation: ['عرض سعر', 'عرض أولي', 'quotation', 'proposal'],
  noInternet: ['لا تبحث بالإنترنت', 'بدون إنترنت', 'ملفاتنا فقط', 'no internet', 'our files only'],
  economy: ['اقتصادي', 'economy'],
  lookups: ['شنو المهام', 'شكد صرفنا', 'what tasks', 'how much did we spend'],
};

/**
 * Decide how to handle a request, from its text, the settings in force and what comes with it:
 * material: { files: [{ kind: 'picture'|'pdf'|'office'|'text'|'other', textStatus, unread }], technical, followUp: { level } }.
 * technical: an engineering or document role does the work. followUp: a short message that goes on with the answer before it.
 * plan.rule names the rule that decided, for the trace.
 */
export async function planWork(db, text, scope = {}, material = {}) {
  const t = String(text || '').toLowerCase();
  const files = material.files || [], reads = files.length > 0 || !!material.technical;
  const standard = (rule) => ({ rule, level: 'standard', needsAi: true, tier: 'balanced', review: 'none' });
  let plan;
  if (has(t, RULES.lookups)) plan = { rule: 'lookup', level: 'lightweight', needsAi: false, tier: null, review: 'none' };          // answered from the database
  else if (has(t, RULES.deep)) plan = { rule: 'deep', level: 'advanced', needsAi: true, tier: 'strong', review: 'second_pass' };
  else if (has(t, RULES.quotation)) plan = { rule: 'quotation', level: 'standard', needsAi: true, tier: 'balanced', review: 'human_approval' };
  // understanding material is never light work, however short the answer should be
  else if (material.followUp && ['standard', 'advanced'].includes(material.followUp.level)) plan = standard('follow_up');
  else if (has(t, RULES.quick) && !reads) plan = { rule: 'quick', level: 'lightweight', needsAi: true, tier: 'economy', review: 'none' };
  else if (has(t, RULES.register)) plan = { rule: 'register', level: 'register_only', needsAi: false, tier: null, review: 'none' }; // store, then wait
  else plan = standard(files.some((f) => f.kind === 'picture' || f.unread) ? 'file_picture' : files.length ? 'file_text' : material.technical ? 'technical' : 'standard');

  const mode = has(t, RULES.economy) ? 'economy' : await getSetting(db, 'quality.mode', scope, 'balanced');
  if (plan.tier) {
    let i = TIERS.indexOf(plan.tier);
    if (mode === 'economy') i = Math.max(0, i - 1);
    if (mode === 'maximum') i = Math.min(2, i + 1);
    plan.tier = TIERS[i];
  }
  const internet = (await getSetting(db, 'feature.internet_research', scope, true)) && !has(t, RULES.noInternet);
  const heavy = await getSetting(db, 'feature.heavy_tasks', scope, true);
  plan.tools = {
    internet: plan.needsAi && internet && plan.level !== 'lightweight',
    // deep research and the sandbox are never automatic: only for an advanced request, and only when switched on.
    // The brain widens the sandbox for a role whose own tools include start_heavy_job (brain/index.js, think()).
    deepResearch: plan.level === 'advanced' && internet && (await getSetting(db, 'feature.deep_research', scope, false)),
    sandbox: plan.level === 'advanced' && heavy,
  };
  return plan;
}

/** The enabled model for a tier whose provider may receive data of this visibility. Falls back to the nearest tier. */
export async function pickModel(db, tier, { visibility = 'shared' } = {}) {
  const res = await db.prepare(`SELECT m.*, p.data_policy FROM models m JOIN providers p ON p.name = m.provider
      WHERE m.enabled = 1 AND p.enabled = 1 AND p.data_policy != 'none'`).all();
  const allowed = (res.results || []).filter((m) => visibility === 'shared' || m.data_policy === 'all');
  const want = TIERS.indexOf(tier);
  allowed.sort((a, b) => Math.abs(TIERS.indexOf(a.tier) - want) - Math.abs(TIERS.indexOf(b.tier) - want) || a.input_usd_mtok - b.input_usd_mtok);
  return allowed[0] || null;
}

export async function spend(db, { projectId = null, taskRef = null, nowMs = Date.now() } = {}) {
  const month = nowIso(nowMs).slice(0, 7);
  const one = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()).s;
  // Money that running heavy jobs may still spend is counted as spent, so a chat call cannot use it.
  const held = (where) => `SELECT COALESCE(SUM(MAX(budget_usd - usd, 0)), 0) s FROM exec_jobs WHERE status IN ('queued','running','stopping') ${where}`;
  const spentMonth = await one("SELECT COALESCE(SUM(usd), 0) s FROM costs WHERE substr(at, 1, 7) = ?", month);
  const reserved = await one(held(''));
  return {
    // month, project and task are what the limits compare: spent plus reserved.
    // To tell a person what was spent, use `spent`, and show `reserved` beside it.
    month: spentMonth + reserved, spent: spentMonth, reserved,
    project: projectId ? await one('SELECT COALESCE(SUM(usd), 0) s FROM costs WHERE project_id = ?', projectId) + await one(held('AND project_id = ?'), projectId) : 0,
    task: taskRef ? await one('SELECT COALESCE(SUM(usd), 0) s FROM costs WHERE task_ref = ?', taskRef) + await one(held('AND task_ref = ?'), taskRef) : 0,
  };
}

/** Is there room for a call expected to cost estimateUsd? Returns { ok, reason, alert }. */
export async function checkBudget(db, estimateUsd, scope = {}) {
  const s = await spend(db, scope);
  const monthly = await getSetting(db, 'budget.monthly_usd', {}, 0);
  if (!(monthly > 0)) return { ok: false, reason: 'no_budget_set' };
  if (s.month + estimateUsd > monthly) return { ok: false, reason: 'monthly_budget_reached' };
  if (scope.projectId) {
    const pb = await getSetting(db, 'budget.project_usd', { projectId: scope.projectId }, null);
    if (pb !== null && s.project + estimateUsd > pb) return { ok: false, reason: 'project_budget_reached' };
  }
  if (scope.taskRef) {
    const tb = await getSetting(db, 'budget.task_usd', { projectId: scope.projectId, taskId: scope.taskRef }, null);
    if (tb !== null && s.task + estimateUsd > tb) return { ok: false, reason: 'task_budget_reached' };
  }
  const ratio = await getSetting(db, 'budget.alert_ratio', {}, 0.8);
  return { ok: true, alert: s.month + estimateUsd >= monthly * ratio };
}

// A cache write costs 1.25 times the input price. Reads are counted at 0.1 of it, which is at or above every model's real rate, so the budget errs on the careful side.
const usd = (m, inTok, outTok, cacheTok = 0, cacheWriteTok = 0) => ((inTok + cacheWriteTok * 1.25) * m.input_usd_mtok + outTok * m.output_usd_mtok + cacheTok * m.input_usd_mtok * 0.1) / 1e6;

const IMAGE_TOKENS = 5000, PDF_PAGE_TOKENS = 5000;    // at or above what one full-size picture or one PDF page costs
/** Characters and picture tokens of the messages: the bytes of a picture are not text. */
function sizeOf(messages) {
  let chars = 0, media = 0;
  for (const m of messages) for (const b of Array.isArray(m.content) ? m.content : [m.content]) {
    if (b?.type === 'image') media += IMAGE_TOKENS; else if (b?.type === 'document') media += PDF_PAGE_TOKENS * (b.pages || 10); else chars += typeof b === 'string' ? b.length : JSON.stringify(b).length;
  }
  return { chars, media };
}

/** One model call under the plan, the data policy and the budgets. Records the real cost. */
export async function runModel(env, user, { plan, system = '', messages, maxTokens = 1024, cacheChars = 0, cacheTail = false, tools = null, visibility = 'shared', projectId = null, taskRef = null, skill = null, background = false }, registry = builtIn) {
  const db = env.HQ_DB;
  if (!plan.needsAi) throw new HttpError(400, 'bad_request', 'this request does not need a model');
  // the pause stops scheduled and background work only; a person talking to the brain is still answered
  if (background && await getSetting(db, 'work.background_paused', { projectId, taskId: taskRef }, false)) throw new HttpError(409, 'paused', 'work is paused');
  const model = await pickModel(db, plan.tier, { visibility });
  if (!model) {
    await logEvent(db, { actor: userActor(user), type: 'model.refused', data: { reason: 'no_allowed_provider', visibility } });
    throw new HttpError(409, 'no_allowed_provider', 'no enabled provider may receive this data');
  }
  const size = sizeOf(messages);
  const inputEstimate = Math.ceil((system.length + size.chars + (tools ? JSON.stringify(tools).length : 0)) / 3) + size.media;
  const estimate = usd(model, inputEstimate, maxTokens);
  const budget = await checkBudget(db, estimate, { projectId, taskRef });
  if (!budget.ok) {
    await logEvent(db, { actor: userActor(user), type: 'budget.stopped', data: { reason: budget.reason, estimate, model: model.id } });
    throw new HttpError(402, budget.reason, 'stopped by the budget: ' + budget.reason);
  }
  const adapter = registry[model.provider];
  if (!adapter) throw new HttpError(500, 'provider_missing', model.provider);
  const out = await adapter.complete({ model: model.id, system, messages: messages.map(sendable), maxTokens, cacheChars, cacheTail, ...(tools ? { tools } : {}), ...(plan.effort ? { effort: plan.effort } : {}) }, env);
  const cost = usd(model, out.inputTokens, out.outputTokens, out.cacheReadTokens, out.cacheWriteTokens || 0);
  await db.prepare(`INSERT INTO costs (id, at, kind, provider, model, input_tokens, output_tokens, cache_read_tokens, usd, user_id, task_ref, skill, project_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(newId('cst'), nowIso(), 'model', model.provider, model.id, out.inputTokens + (out.cacheWriteTokens || 0), out.outputTokens, out.cacheReadTokens, cost, user.id, taskRef, skill, projectId).run();
  if (budget.alert) await logEvent(db, { type: 'budget.alert', data: await spend(db).then((x) => ({ month: x.month, spent: x.spent, reserved: x.reserved })) });
  return { text: out.text, model: model.id, provider: model.provider, usd: cost, stopReason: out.stopReason || null, ...(out.toolCalls ? { toolCalls: out.toolCalls, content: out.content } : {}) };
}
/** `pages` on a document block is for our own estimate only. */
const sendable = (m) => (Array.isArray(m.content) ? { ...m, content: m.content.map(({ pages, ...b }) => b) } : m);
