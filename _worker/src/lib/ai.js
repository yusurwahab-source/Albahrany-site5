// The Claude API for the workspace assistant: one place for the model, the prices, the monthly
// budget, the daily limit per person and the error codes. The API key lives only in the Worker
// secret ANTHROPIC_API_KEY; it never reaches the browser, the repository or the logs.
//
// Settings (wrangler.jsonc "vars"; all optional):
//   AI_ENABLED             "0" switches the assistant off at once (alerts keep working: they use no AI)
//   AI_MODEL               default claude-haiku-5-5 (the smallest current model; good Arabic, very cheap)
//   AI_MONTHLY_BUDGET_USD  default 10. Calls stop when this calendar month's spend would pass it.
//   AI_USER_DAILY_LIMIT    default 40 calls per person per (Baghdad) day
import Anthropic from '@anthropic-ai/sdk';

export const DEFAULT_MODEL = 'claude-haiku-5-5';

// US dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// (checked 2026-12-12). Haiku 5.5 costs more for prompts over 100,000 tokens; ours stay far below.
const PRICES = {
  'claude-haiku-5-5': { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01, longFrom: 100000, longInput: 0.50, longOutput: 2.50, longCacheWrite: 0.625, longCacheRead: 0.05 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.10 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.20 },
};
// an unknown model is counted at the Opus price, so the budget can only be overestimated
const FALLBACK_PRICE = PRICES['claude-opus-5-5'];

/** Cost of one call in millionths of a US dollar (rounded up). */
export function costMicros(model, usage) {
  const p = PRICES[model] || FALLBACK_PRICE;
  const u = usage || {};
  const inTok = u.input_tokens || 0, outTok = u.output_tokens || 0;
  const cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0;
  const long = p.longFrom && inTok + cw + cr > p.longFrom;
  const usd = inTok * (long ? p.longInput : p.input) + outTok * (long ? p.longOutput : p.output)
    + cw * (long ? p.longCacheWrite : p.cacheWrite) + cr * (long ? p.longCacheRead : p.cacheRead);
  return Math.ceil(usd); // (tokens x USD per million) = millionths of a dollar
}

export function aiConfig(env) {
  const num = (v, d) => { const n = parseFloat(v); return n >= 0 ? n : d; };
  return {
    keySet: !!env.ANTHROPIC_API_KEY,
    switchedOff: env.AI_ENABLED === '0',
    model: env.AI_MODEL || DEFAULT_MODEL,
    budgetMicros: Math.round(num(env.AI_MONTHLY_BUDGET_USD, 10) * 1e6),
    userDailyLimit: Math.floor(num(env.AI_USER_DAILY_LIMIT, 40)),
  };
}

/** Baghdad date (UTC+3, no daylight saving) as YYYY-MM-DD. */
export function baghdadDay(d = new Date()) { return new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10); }
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);

export class AiError extends Error {
  constructor(code, status = 503) { super(code); this.code = code; this.status = status; }
}

export async function monthSpent(env, d = new Date()) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_micros), 0) s, COUNT(*) n FROM ws_ai_usage WHERE month = ?1').bind(monthOf(d)).first();
  return { micros: r.s, calls: r.n };
}
export async function userCallsToday(env, actor) {
  const r = await env.DB.prepare('SELECT COUNT(*) n FROM ws_ai_usage WHERE actor = ?1 AND day = ?2').bind(actor, baghdadDay()).first();
  return r.n;
}

export async function logUsage(env, row) {
  const at = new Date();
  await env.DB.prepare('INSERT INTO ws_ai_usage (at, month, day, kind, actor, model, input_tokens, output_tokens, cost_micros, outcome) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
    .bind(at.toISOString(), monthOf(at), baghdadDay(at), row.kind, row.actor, row.model, row.input || 0, row.output || 0, row.cost || 0, row.outcome).run();
}

/** Every check that needs no API call. Throws AiError. */
export async function assertCanCall(env, { actor, estimateMicros = 0 }) {
  const cfg = aiConfig(env);
  if (cfg.switchedOff) throw new AiError('ai_off');
  if (!cfg.keySet) throw new AiError('ai_not_configured');
  if (actor !== 'schedule' && (await userCallsToday(env, actor)) >= cfg.userDailyLimit) throw new AiError('ai_limit', 429);
  const spent = await monthSpent(env);
  if (spent.micros + estimateMicros > cfg.budgetMicros) throw new AiError('budget', 429);
  return cfg;
}

/** Rough upper bound before a call: about 2 characters per token for Arabic text, plus the whole output allowance. */
export function estimateMicros(model, promptChars, maxTokens) {
  return costMicros(model, { input_tokens: Math.ceil(promptChars / 2) + 200, output_tokens: maxTokens });
}

/**
 * One request to Claude. `system` holds the fixed rules, `content` the records and the question.
 * Returns { text, truncated, model, costMicros }. Throws AiError with a code the page can explain.
 */
export async function askClaude(env, { kind, actor, system, content, maxTokens }) {
  // one call at a time per person (across all kinds and projects), so the daily limit and the budget,
  // which count calls already made, cannot be overrun by many requests sent at the same moment
  const userLock = actor === 'schedule' ? null : 'user:' + actor;
  const token = userLock ? await takeLock(env, userLock, LOCK_SECONDS) : 0;
  if (userLock && !token) throw new AiError('ai_user_busy', 429);
  try {
    return await callClaude(env, { kind, actor, system, content, maxTokens });
  } finally {
    if (userLock) await releaseLock(env, userLock, token);
  }
}

async function callClaude(env, { kind, actor, system, content, maxTokens }) {
  const cfg = aiConfig(env);
  const model = cfg.model;
  const estimate = estimateMicros(model, system.length + content.length, maxTokens);
  await assertCanCall(env, { actor, estimateMicros: estimate });

  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    // only the local test environment may point at a stand-in server
    baseURL: env.ENVIRONMENT === 'test' && env.AI_TEST_BASE_URL ? env.AI_TEST_BASE_URL : undefined,
    maxRetries: 1,
    timeout: 60 * 1000,
  });
  let res;
  try {
    res = await client.messages.create({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content }],
      // summaries and lookups over a few pages of records: low effort is enough and keeps answers quick
      output_config: { effort: 'low' },
    });
  } catch (e) {
    const code = errorCode(e);
    console.error('ai', kind, code, e && e.status); // never the request body, never the key
    // a request that timed out may still have been answered and billed: count the estimate
    const cost = e instanceof Anthropic.APIConnectionTimeoutError ? estimate : 0;
    await logUsage(env, { kind, actor, model, cost, outcome: code });
    throw new AiError(code, code === 'ai_busy' ? 429 : 503);
  }
  const cost = costMicros(model, res.usage);
  const outcome = res.stop_reason === 'refusal' ? 'refused' : 'ok';
  await logUsage(env, { kind, actor, model, input: (res.usage.input_tokens || 0) + (res.usage.cache_read_input_tokens || 0) + (res.usage.cache_creation_input_tokens || 0), output: res.usage.output_tokens, cost, outcome });
  if (outcome === 'refused') throw new AiError('refused', 422);
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text) throw new AiError('ai_empty', 502);
  return { text, truncated: res.stop_reason === 'max_tokens', model: res.model || model, costMicros: cost };
}

function errorCode(e) {
  if (!(e instanceof Anthropic.APIError)) return 'ai_unavailable';
  if (e instanceof Anthropic.APIConnectionError) return 'ai_unavailable'; // includes timeouts
  const s = e.status;
  // no credits left in the Console organization: 402 billing_error; older answers were a 400 with this text
  if (s === 402 || e.type === 'billing_error' || (s === 400 && /credit balance/i.test(e.message || ''))) return 'credits';
  if (s === 401 || s === 403) return 'ai_auth';
  if (s === 429 || s === 529) return 'ai_busy';
  if (s >= 500) return 'ai_unavailable';
  return 'ai_error';
}

/** How long a lock lasts: longer than the slowest call (60 s timeout, one retry) plus the database work. */
export const LOCK_SECONDS = 150;

/** A short lock in D1 (double taps, two people at once, the schedule). Returns a token (non-zero) if
 *  taken, 0 if someone else holds it. Pass the token to releaseLock. */
export async function takeLock(env, name, seconds = LOCK_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare('DELETE FROM ws_ai_locks WHERE name = ?1 AND until < ?2').bind(name, now).run();
  const until = now + seconds;
  const r = await env.DB.prepare('INSERT OR IGNORE INTO ws_ai_locks (name, until) VALUES (?1, ?2)').bind(name, until).run();
  return r.meta.changes === 1 ? until : 0;
}
/** Releases a lock only if it is still the one this request took (an expired lock may have a new holder). */
export async function releaseLock(env, name, token) {
  await env.DB.prepare('DELETE FROM ws_ai_locks WHERE name = ?1 AND until = ?2').bind(name, token).run();
}
