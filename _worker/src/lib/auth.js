// Cloudflare Access: every admin request is checked here, on the server, whatever the URL.
// Access puts a signed token (JWT) in the Cf-Access-Jwt-Assertion header. We verify its RS256
// signature against the team's public keys, its audience (the Access application's AUD tag),
// its issuer and its time limits, and then check the e-mail against ADMIN_EMAILS.
// Anything missing or wrong is refused ("fail closed"), so a direct request that did not pass
// through Access (another host name, a preview URL) never reaches the dashboard.

let jwksCache = { url: '', at: 0, keys: [] };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64urlJson(s) { return JSON.parse(new TextDecoder().decode(b64urlToBytes(s))); }

async function loadKeys(env) {
  if (env.ENVIRONMENT === 'test' && env.ACCESS_TEST_JWKS) return JSON.parse(env.ACCESS_TEST_JWKS).keys;
  const url = 'https://' + env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs';
  if (jwksCache.url === url && Date.now() - jwksCache.at < 10 * 60 * 1000 && jwksCache.keys.length) return jwksCache.keys;
  const res = await fetch(url, { cf: { cacheTtl: 600 } });
  if (!res.ok) throw new Error('certs ' + res.status);
  const body = await res.json();
  jwksCache = { url, at: Date.now(), keys: body.keys || [] };
  return jwksCache.keys;
}

function adminList(env, name = 'ADMIN_EMAILS') {
  return String(env[name] || '').split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}

function readCookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : '';
}

/** Checks the Access token for one Access application (its AUD tag); returns the e-mail, or null. */
async function verifyToken(request, env, audTag) {
  if (!env.ACCESS_TEAM_DOMAIN || !audTag) return null; // not configured: nobody gets in
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)) return null;
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || readCookie(request, 'CF_Authorization');
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch (e) { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;

  let keys;
  try { keys = await loadKeys(env); } catch (e) { return null; }
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  let ok = false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]),
      new TextEncoder().encode(parts[0] + '.' + parts[1]));
  } catch (e) { return null; }
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(audTag)) return null;
  if (payload.iss !== 'https://' + env.ACCESS_TEAM_DOMAIN) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) return null;
  const email = String(payload.email || '').toLowerCase();
  return email || null;
}

/** Returns { email } for a verified administrator, or null. */
export async function verifyAccess(request, env) {
  if (!adminList(env).length) return null;
  const email = await verifyToken(request, env, env.ACCESS_AUD);
  if (!email || !adminList(env).includes(email)) return null;
  return { email };
}

/** Staff workspace: its own Access application (WORKSPACE_AUD) whose policy lists the employees.
 *  Access issues a token for that audience only to someone the policy admits, so a verified token is
 *  the permission, and adding or removing an employee is done in that one policy.
 *  Returns { email, admin } or null; admin = in WORKSPACE_ADMIN_EMAILS, the workspace's own list,
 *  separate from the site dashboard's ADMIN_EMAILS (trash, permanent delete, project delete, export). */
export async function verifyWorkspace(request, env) {
  const email = await verifyToken(request, env, env.WORKSPACE_AUD);
  if (!email) return null;
  return { email, admin: adminList(env, 'WORKSPACE_ADMIN_EMAILS').includes(email) };
}
