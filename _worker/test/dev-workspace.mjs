// Local preview of the staff workspace: starts the worker with a fresh database and prints a
// test sign-in cookie for the browser (test keys only; never valid on Cloudflare).
//   node _worker/test/dev-workspace.mjs [tokens.json] [--demo]
// --demo adds demo projects, tasks and messages.
import { writeFileSync } from 'node:fs';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from './helpers.mjs';

const demo = process.argv.includes('--demo');
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));

const w = await startWorker({ port: +process.env.PORT || 18999 });
const out = { base: w.base, owner: token({ email: ADMIN, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }),
  staff: token({ email: STAFF, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }) };

if (demo) {
  const api = (path, body) => fetch(w.base + '/api/workspace/' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': out.owner, 'X-AB-WS': '1', 'Content-Type': 'application/json' } }).then((r) => r.json());
  const a = (await api('folders', { name: 'مستشفى الكرخ', parent_id: null })).id;
  await api('folders', { name: 'برج المنصور', parent_id: null });
  await api('projects/' + a + '/checklist', { text: 'تركيب وحدات التبريد في الطابق الثالث' });
  await api('projects/' + a + '/checklist', { text: 'بانتظار المخططات المعدلة من الاستشاري' });
  const m = (await api('projects/' + a + '/chat', { text: 'قرار: اعتماد مضخات الحريق من المورد الأول' })).item;
  await fetch(w.base + '/api/workspace/chat/' + m.id, { method: 'PATCH', body: JSON.stringify({ important: true }), headers: { 'Cf-Access-Jwt-Assertion': out.owner, 'X-AB-WS': '1', 'Content-Type': 'application/json' } });
  await api('projects/' + a + '/chat', { text: 'هل وصلت المخططات المعدلة؟' });
}

if (file) writeFileSync(file, JSON.stringify(out));
console.log('workspace preview at ' + w.base + '/workspace/  (set cookie CF_Authorization to a token from the output file)');
process.on('SIGINT', () => { w.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
