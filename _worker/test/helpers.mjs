// Starts the worker locally (wrangler dev) with a fresh database, and makes Access tokens for tests.
import { spawn, execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WRANGLER = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const WIN = process.platform === 'win32';
export const TEAM = 'albahrany-test.cloudflareaccess.com';
export const AUD = 'test-aud-0123456789';
export const ADMIN = 'owner@example.com';
export const WS_AUD = 'test-ws-aud-9876543210';
export const STAFF = 'staff@example.com';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' });
const KID = 'test-kid-1';
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
export function token({ email = ADMIN, aud = AUD, iss = 'https://' + TEAM, exp = Math.floor(Date.now() / 1000) + 600, kid = KID, key = privateKey, alg = 'RS256' } = {}) {
  const head = b64({ alg, kid, typ: 'JWT' });
  const body = b64({ email, aud: [aud], iss, exp, iat: Math.floor(Date.now() / 1000), nbf: Math.floor(Date.now() / 1000) - 5, sub: 'x' });
  const sig = sign('RSA-SHA256', Buffer.from(head + '.' + body), key).toString('base64url');
  return head + '.' + body + '.' + sig;
}
export const otherKey = other.privateKey;
/** The test sign-in keys, for a stand-in of another Worker that verifies the same tokens. */
export const JWKS = JSON.stringify({ keys: [{ ...jwk, kid: KID, alg: 'RS256', use: 'sig' }] });

/** extraEnv: more NAME=value lines for the worker; scheduled: allow /__scheduled (the daily cron) in tests. */
export async function startWorker({ port: fixedPort, extraEnv = [], scheduled = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ab-worker-'));
  const envFile = join(dir, 'test.env');
  writeFileSync(envFile, [
    'ENVIRONMENT=test',
    'ACCESS_TEAM_DOMAIN=' + TEAM,
    'ACCESS_AUD=' + AUD,
    'WORKSPACE_AUD=' + WS_AUD,
    'ADMIN_EMAILS=' + ADMIN + ', second@example.com',
    'WORKSPACE_ADMIN_EMAILS=' + ADMIN + ', wsadmin@example.com',
    'HASH_SALT=test-salt',
    "ACCESS_TEST_JWKS='" + JWKS + "'",
    ...extraEnv,
  ].join('\n') + '\n');
  // Run Wrangler's own script with this Node, so it also works on Windows (no npx shell shim needed).
  execFileSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'albahrany-db', '--local', '--persist-to', join(dir, 'state')], { cwd: ROOT, stdio: 'ignore' });
  const port = fixedPort || 18000 + Math.floor(Math.random() * 1000);
  const proc = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', join(dir, 'state'), '--env-file', envFile,
    '--show-interactive-dev-session=false', '--local', ...(scheduled ? ['--test-scheduled'] : [])], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: !WIN, windowsHide: true });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(base + '/robots.txt'); if (r.ok) break; } catch (e) { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
    if (i === 89) throw new Error('worker did not start\n' + log);
  }
  return {
    base, dir, log: () => log,
    /** Runs SQL on the worker's local database (to set up states that take long to reach). */
    sql(command) {
      return execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'albahrany-db', '--local', '--persist-to', join(dir, 'state'), '--json', '--command', command],
        { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    },
    /** Puts a file into the worker's local workspace bucket (WS). */
    r2put(key, file) {
      const args = [WRANGLER, 'r2', 'object', 'put', 'albahrany-workspace-files/' + key, '--file', file, '--local', '--persist-to', join(dir, 'state')];
      for (let i = 0; ; i++) {
        try { execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return; } catch (e) {
          if (i === 2) throw new Error('r2 put failed: ' + String(e.stderr || e.message).slice(-400));
        }
      }
    },
    stop() {
      try {
        // Windows has no process groups: end the whole process tree instead.
        if (WIN) execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-proc.pid, 'SIGTERM');
      } catch (e) { /* gone */ }
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { /* files still locked; temp dir */ }
    },
  };
}

// small valid files
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export function requestForm(over = {}, files = []) {
  const fd = new FormData();
  const v = { type: 'study', name: 'Test Client', phone: '+964 770 000 0000', email: 'client@example.com', location: 'Baghdad', title: 'Hospital lifts',
    details: 'We need two hospital lifts for a new 6-floor building.', lang: 'en', page: '/en/elevators-escalators.html', source: 'dialog',
    idem: 'idem-' + Math.random().toString(36).slice(2), ...over };
  for (const [k, val] of Object.entries(v)) if (val !== null && k !== 'services') fd.append(k, val);
  for (const s of over.services || ['elevators', 'hvac']) fd.append('services', s);
  for (const f of files) fd.append('files', new Blob([f.bytes], { type: f.type || 'application/octet-stream' }), f.name);
  return fd;
}
