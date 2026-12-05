// Fixed-window rate limits kept in D1 (no extra service). The key never holds a raw IP address:
// it is a salted hash, so the table cannot be used to track visitors.
import { sha256Hex } from './util.js';

export async function hit(env, bucket, id, limit, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  const win = Math.floor(now / windowSec);
  const key = bucket + ':' + (await sha256Hex((env.HASH_SALT || 'albahrany') + '|' + id)).slice(0, 32) + ':' + win;
  const row = await env.DB.prepare(
    'INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count'
  ).bind(key, (win + 1) * windowSec).first();
  // now and then, drop expired windows
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM rate_limits WHERE expires_at < ?1').bind(now).run();
  return row.count <= limit;
}
