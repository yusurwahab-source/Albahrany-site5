// Local preview of the staff workspace: starts the worker with a fresh database and prints a
// test sign-in cookie for the browser (test keys only; never valid on Cloudflare).
//   node _worker/test/dev-workspace.mjs [tokens.json] [--mock-ai]
// --mock-ai adds demo projects and a local stand-in for the Claude API that returns fixed sample
// Arabic text, so the assistant screens can be seen without a key and without any cost.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from './helpers.mjs';

const mockAi = process.argv.includes('--mock-ai');
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));

const SAMPLES = {
  daily: '## الخلاصة\n- (نص تجريبي محلي) مشروعان مسجلان، وفي أحدهما مهمة بانتظار مخططات.\n## المشاريع النشطة\n- مستشفى الكرخ: مهمتان مضافتان ورسالة محفوظة.\n## ما أُنجز مؤخرًا\nلا شيء مسجّل\n## المهام غير المكتملة\n- مستشفى الكرخ: مهمتان، منها «بانتظار المخططات المعدلة من الاستشاري».\n## النشاط الأخير\n- رسالتان في محادثة مستشفى الكرخ خلال الأيام السبعة الماضية.\n## الرسائل المهمة المحفوظة\n- اعتماد مضخات الحريق من المورد الأول.\n## مشاريع تحتاج متابعة\n- برج المنصور: لا توجد قائمة مهام.\n## اقتراحات المساعد\n- اقتراح: التواصل مع الاستشاري بشأن المخططات المعدلة.\n- اقتراح: إنشاء قائمة مهام لبرج المنصور.',
  project: '## الوضع الحالي\n- (نص تجريبي محلي) في المشروع مهمتان مفتوحتان ولا ملفات بعد.\n## ما أُنجز\nلا شيء مسجّل\n## المهام والتعليمات المفتوحة\n- تركيب وحدات التبريد في الطابق الثالث.\n- بانتظار المخططات المعدلة من الاستشاري.\n## نشاط الملفات الأخير\nلا شيء مسجّل\n## القرارات المحفوظة\n- اعتماد مضخات الحريق من المورد الأول.\n## معلومات ناقصة\n- المخططات المعدلة من الاستشاري.\n## تعارضات محتملة\nلا يظهر تعارض في السجلات\n## الخطوات التالية المقترحة\n- اقتراح: متابعة المخططات مع الاستشاري.',
  chat: '## القرارات\n- (نص تجريبي محلي) اعتماد مضخات الحريق من المورد الأول.\n## الإجراءات المتفق عليها\nلا شيء في المحادثة المتاحة\n## أسئلة مفتوحة\n- هل وصلت المخططات المعدلة؟\n## تعليمات مهمة\nلا شيء في المحادثة المتاحة',
  ask: '(نص تجريبي محلي) يحتاج مشروع «برج المنصور» إلى متابعة لأنه بلا قائمة مهام، و«مستشفى الكرخ» فيه مهمة بانتظار المخططات.\nغير مسجّل: مواعيد التسليم.',
};

const extraEnv = [];
if (mockAi) {
  const mock = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const kind = /daily report/.test(body.system) ? 'daily' : /single project/.test(body.system) ? 'project' : /project chat/.test(body.system) ? 'chat' : 'ask';
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_dev', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: SAMPLES[kind] }],
          stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 2500, output_tokens: 500 } }));
      }, 1200);
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  extraEnv.push('ANTHROPIC_API_KEY=dev-placeholder', 'AI_TEST_BASE_URL=http://127.0.0.1:' + mock.address().port);
}

const w = await startWorker({ port: +process.env.PORT || (mockAi ? 18998 : 18999), extraEnv });
const out = { base: w.base, owner: token({ email: ADMIN, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }),
  staff: token({ email: STAFF, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }) };

if (mockAi) {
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
