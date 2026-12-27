// Who is calling. Two identities are accepted: a Cloudflare Access token (workspace) and a
// Telegram numeric id delivered by our own bridge. Anything else is unknown and gets nothing.
// The token check follows the one used by the company website Worker (same Access team).

let jwksCache = { url: '', at: 0, keys: [] };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function loadKeys(env) {
  if (env.ENVIRONMENT === 'test' && env.ACCESS_TEST_JWKS) return JSON.parse(env.ACCESS_TEST_JWKS).keys;
  const url = 'https://' + env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs';
  if (jwksCache.url === url && Date.now() - jwksCache.at < 600000 && jwksCache.keys.length) return jwksCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error('certs ' + res.status);
  jwksCache = { url, at: Date.now(), keys: (await res.json()).keys || [] };
  return jwksCache.keys;
}

/** Verifies the Access token for this application; returns the e-mail or null. Fails closed. */
export async function accessEmail(request, env) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.HQ_ACCESS_AUD) return null;
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)) return null;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;
  let keys;
  try { keys = await loadKeys(env); } catch { return null; }
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
    if (!ok) return null;
  } catch { return null; }
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.HQ_ACCESS_AUD)) return null;
  if (payload.iss !== 'https://' + env.ACCESS_TEAM_DOMAIN) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) return null;
  return String(payload.email || '').toLowerCase() || null;
}

export async function userByEmail(db, email) {
  if (!email) return null;
  return db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').bind(String(email).toLowerCase()).first();
}
export async function userByTelegramId(db, telegramId) {
  if (telegramId === undefined || telegramId === null || telegramId === '') return null;
  return db.prepare('SELECT * FROM users WHERE telegram_id = ? AND active = 1').bind(String(telegramId)).first();
}

/** The user behind an HTTP request, or null. */
export async function userFromRequest(request, env) {
  return userByEmail(env.HQ_DB, await accessEmail(request, env));
}
