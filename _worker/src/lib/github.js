// GitHub access for the memory mirror (Workspace V2 Phase 4, brief D5): a GitHub App installed only on
// the memory repositories. The Worker signs a short JWT with the App's private key (secret
// GITHUB_APP_PRIVATE_KEY, PKCS#8 PEM) and exchanges it for a one-hour installation token limited to
// one repository and to contents. No personal token; the browser never sees any GitHub credential.

const API = 'https://api.github.com';
export function apiBase(env) {
  return env.ENVIRONMENT === 'test' && env.GITHUB_TEST_BASE_URL ? env.GITHUB_TEST_BASE_URL : API; // local stand-in (tests only)
}
export function configured(env) { return !!(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.MEMORY_REPO); }

export class GitHubError extends Error {
  constructor(code, status, detail) { super(code); this.code = code; this.status = status; this.detail = detail; }
}

const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let keyCache = null;
async function appKey(env) {
  const pem = env.GITHUB_APP_PRIVATE_KEY;
  if (keyCache && keyCache.pem === pem) return keyCache.key;
  // PKCS#8 only ("BEGIN PRIVATE KEY"); GitHub's download is PKCS#1 and is converted once (DEPLOY.md)
  const b64 = pem.replace(/\\n/g, '\n').replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  keyCache = { pem, key };
  return key;
}
async function appJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  // GitHub requires RS256 for App JWTs; issued 60 s in the past for clock drift, valid 9 minutes
  const data = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID) });
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await appKey(env), new TextEncoder().encode(data));
  return data + '.' + b64u(new Uint8Array(sig));
}

async function call(env, method, path, token, body, auth = 'token') {
  const r = await fetch(apiBase(env) + path, {
    method,
    headers: {
      Authorization: (auth === 'bearer' ? 'Bearer ' : 'token ') + token,
      Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'albahrany-workspace',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  if (!r.ok) throw new GitHubError('github_' + r.status, r.status, data && data.message ? String(data.message).slice(0, 200) : '');
  return data;
}

/** A client for the memory repository (env.MEMORY_REPO, "owner/name"): 2 subrequests to set up. */
export async function repoClient(env) {
  if (!configured(env)) throw new GitHubError('github_off', 503);
  const repo = env.MEMORY_REPO;
  const jwt = await appJwt(env);
  const inst = await call(env, 'GET', '/repos/' + repo + '/installation', jwt, null, 'bearer');
  const tok = await call(env, 'POST', '/app/installations/' + inst.id + '/access_tokens', jwt,
    { repositories: [repo.split('/')[1]], permissions: { contents: 'write', metadata: 'read' } }, 'bearer');
  const t = tok.token;
  return {
    repo,
    get: (path) => call(env, 'GET', '/repos/' + repo + path, t),
    post: (path, body) => call(env, 'POST', '/repos/' + repo + path, t, body),
    patch: (path, body) => call(env, 'PATCH', '/repos/' + repo + path, t, body),
  };
}
