// Small shared helpers. No dependencies.
export function newId(prefix) {
  const b = crypto.getRandomValues(new Uint8Array(12));
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return prefix + '_' + s;
}
export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
export class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

/** What people see of a job: the first line of its goal. The lines after it are the instructions for the sandbox. */
export const jobTitle = (goal) => String(goal || '').trim().split('\n')[0].slice(0, 200);
