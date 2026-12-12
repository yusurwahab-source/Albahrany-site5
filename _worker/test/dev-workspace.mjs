// Local preview of the staff workspace: starts the worker with a fresh database and prints a
// test sign-in cookie for the browser (test keys only; never valid on Cloudflare).
//   node _worker/test/dev-workspace.mjs
import { writeFileSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from './helpers.mjs';

const w = await startWorker({ port: +process.env.PORT || 18999 });
const out = { base: w.base, owner: token({ email: ADMIN, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }),
  staff: token({ email: STAFF, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }) };
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out));
console.log('workspace preview at ' + w.base + '/workspace/  (set cookie CF_Authorization to a token from the output file)');
process.on('SIGINT', () => { w.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
