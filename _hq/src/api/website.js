// The way in for website requests: a named entrypoint, not a route. Only a Worker of this account that binds it
// (services: { service, entrypoint: "websiteIntake" }) can call it; the public address always goes to the default export.
// Contract: docs/streams/brain.md, "Website requests".
import { json, HttpError } from '../lib/util.js';
import { receiveRequest } from '../lib/brain/website.js';

const MAX = 64 * 1024;
export const websiteIntake = {
  async fetch(request, env) {
    try {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/requests') return json({ error: 'not_found' }, 404);
      const raw = await request.text();
      if (raw.length > MAX) throw new HttpError(400, 'bad_request', 'too large');
      let body = null;
      try { body = JSON.parse(raw); } catch { /* refused below */ }
      const r = await receiveRequest(env.HQ_DB, body);
      return json(r, r.created ? 201 : 200);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
      console.error('website intake', String(e?.message || e));
      return json({ error: 'server_error' }, 500);
    }
  },
};
