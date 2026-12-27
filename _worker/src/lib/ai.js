// Settings and spend of the workspace's own paid calls: speech to text for dictation (lib/transcribe.js).
// The company brain (_hq/) has its own model, key and budget.
//   AI_ENABLED             "0" switches it off at once
//   AI_MONTHLY_BUDGET_USD  default 10. Calls stop when this calendar month's spend would pass it.
export function aiConfig(env) {
  const n = parseFloat(env.AI_MONTHLY_BUDGET_USD);
  return { switchedOff: env.AI_ENABLED === '0', budgetMicros: Math.round((n >= 0 ? n : 10) * 1e6) };
}

/** Baghdad date (UTC+3, no daylight saving) as YYYY-MM-DD. */
export function baghdadDay(d = new Date()) { return new Date(d.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10); }
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);

export async function monthSpent(env, d = new Date()) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(cost_micros), 0) s, COUNT(*) n FROM ws_ai_usage WHERE month = ?1').bind(monthOf(d)).first();
  return { micros: r.s, calls: r.n };
}
export async function logUsage(env, row) {
  const at = new Date();
  await env.DB.prepare('INSERT INTO ws_ai_usage (at, month, day, kind, actor, model, input_tokens, output_tokens, cost_micros, outcome) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
    .bind(at.toISOString(), monthOf(at), baghdadDay(at), row.kind, row.actor, row.model, row.input || 0, row.output || 0, row.cost || 0, row.outcome).run();
}
