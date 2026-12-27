// Hands a saved website request to the company brain (contract: _hq/docs/streams/brain.md, "Website requests").
// Without the binding HQ_INTAKE nothing happens. The request is already stored here when this runs,
// so whatever goes wrong is logged with the reference alone and never reaches the visitor.
import { REQUEST_TYPES } from '../generated/site.js';

const TRIES = 2, WAIT_MS = 10000;

function intake(env) {
  // local tests never use the binding: a stand-in server, or nothing
  if (env.ENVIRONMENT === 'test') return env.HQ_TEST_URL ? (init) => fetch(env.HQ_TEST_URL + '/__intake/requests', init) : null;
  return env.HQ_INTAKE ? (init) => env.HQ_INTAKE.fetch('https://hq.internal/requests', init) : null;
}

/** r: the cleaned fields of one saved request. Sending twice is safe: the brain keeps the first. */
export async function sendToHq(env, r) {
  const send = intake(env);
  if (!send) return;
  const type = REQUEST_TYPES.find((t) => t.key === r.type);
  const text = [type && 'نوع الطلب: ' + type.name.ar, r.title && 'العنوان: ' + r.title, r.location && 'الموقع: ' + r.location, r.details].filter(Boolean).join('\n');
  const body = JSON.stringify({ id: r.ref, services: r.services, name: r.name, contact: [r.phone, r.email].filter(Boolean).join(' · '), text });
  for (let i = 1; i <= TRIES; i++) {
    let why;
    try {
      const res = await send({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(WAIT_MS) });
      if (res.ok) return;
      why = res.status;
      if (res.status < 500) i = TRIES; // against the contract: the same content would be refused again
    } catch (e) { why = String(e && e.name); }
    console.error('hq intake', r.ref, why);
  }
}
