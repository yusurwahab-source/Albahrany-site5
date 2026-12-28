// What happened at each attempt of a request, in codes and counts (migrations/0210). Nothing that was said, read or
// thought goes in here: a value that is not one of the known words is left out, not shortened.
import { newId, nowIso } from '../util.js';

export const CODES = ['JSON_INVALID', 'OUTPUT_TRUNCATED', 'SOURCE_MISSING', 'FACT_CONFLICT', 'UNSUPPORTED_NUMBER', 'IMAGE_NOT_READ', 'TOOL_UNAVAILABLE', 'TOOL_FAILED', 'BUDGET_BLOCKED',
  'PROVIDER_ERROR', 'PROVIDER_REFUSED', 'NO_PROVIDER', 'TOO_MANY_STEPS', 'ACTION_NOT_DONE', 'WRONG_LANGUAGE', 'NOT_DELIVERED'];
const READ = ['text', 'ocr', 'vision', 'partial', 'unread'];
const word = (v) => (/^[\w.:-]{1,64}$/.test(String(v ?? '')) ? String(v) : null);
const count = (v) => (Number.isFinite(v) ? Math.round(v) : null);

/** The code for the reason a model call could not be made or finished. */
export function codeOf(reason) {
  if (/budget/.test(reason)) return 'BUDGET_BLOCKED';
  if (/no_allowed_provider|no_provider|provider_not_configured/.test(reason)) return 'NO_PROVIDER';
  if (/refused/.test(reason)) return 'PROVIDER_REFUSED';
  return 'PROVIDER_ERROR';
}

export function tracer(db, env, requestId) {
  const base = {}, release = word(env.RELEASE?.id);
  let seq = 0;
  return {
    /** What is the same for every attempt that follows: rule, level, role. */
    about(more) { Object.assign(base, more); },
    async add(step, a = {}) {
      const r = { ...base, ...a };
      // a trace that cannot be written must not cost the person their answer
      try {
        await db.prepare(`INSERT INTO brain_attempts (id, at, request_id, seq, release, step, rule, level, model, role, tool, read_state, passages, matches, ms, usd, stop_reason, code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(newId('att'), nowIso(), requestId, ++seq, release, step, word(r.rule), word(r.level), word(r.model), word(r.role), word(r.tool), READ.includes(r.readState) ? r.readState : null, count(r.passages), count(r.matches), count(r.ms),
            Number.isFinite(r.usd) ? r.usd : null, word(r.stopReason), CODES.includes(r.code) ? r.code : null).run();
      } catch (e) { console.error('trace failed', e && e.message); }
    },
  };
}
