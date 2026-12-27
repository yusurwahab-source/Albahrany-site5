// T-033: research, creative and governance roles: who gets which request, and what each is told. Everything is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { roleFor } from '../../src/lib/brain/control.js';
import { TOOLS } from '../../src/lib/brain/tools.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled, listRoles } from '../../src/lib/roles.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
const CASES = {
  'سويلي بحث معمق عن عزل الأنابيب': 'deep_researcher', 'شنو فرص العمل الجديدة بمجال التبريد': 'business_developer', 'سوي دراسة جدوى لخط إنتاج': 'business_developer',
  'منو المنافسين بمجال المصاعد': 'market_intelligence', 'دورلي مناقصات جديدة': 'market_intelligence', 'أريد أتمتة متابعة الموردين': 'automation_engineer',
  'اكتبلي سكربت يرتب الملفات': 'software_developer', 'نحتاج مهارة جديدة للعقل': 'skills_developer',
  'سوي خطة تسويق للشهر الجاي': 'marketing_agent', 'اكتب منشور عن الصيانة': 'content_creator', 'اكتبلي مقال عن التبريد المركزي': 'content_creator',
  'صمم بوستر لقسم التكييف': 'graphic_designer', 'جهز عرض تقديمي عن الشركة': 'presentation_specialist',
  'شنو مخاطر هذا المشروع': 'risk_analyst', 'منو عنده صلاحيات على الملفات': 'security_reviewer', 'دقق الملف قبل ما أدزه': 'quality_assurance',
};
const OTHERS = {
  'جهز عرض سعر لبوستر': 'quotation_specialist', 'راجع العقد وشوف المخاطر': 'contract_reviewer', 'صمم نظام تكييف لقاعة': 'hvac_engineer', 'شنو يكول كود الحريق': null, 'لخص المناقصة': null,
  'شنو أسعار اليوم': null, 'المنشور وصل؟': null, 'السوق قريب من المكتب': null, 'عرض الشركة وصل': null, 'صلاحية العرض شكد': null, 'ذكرني بموعد المناقصة': 'executive_assistant',
};

test('each request goes to the role whose work it is, and near misses do not', () => {
  for (const [text, role] of Object.entries({ ...CASES, ...OTHERS })) assert.equal(roleFor(text), role, text);
});

test('every specialist role has a guide and names only tools that exist', async () => {
  const db = makeDb(), u = await seedUsers(db);
  for (const r of await listRoles(db, u.owner)) {
    if (['research', 'creative', 'governance'].includes(r.department)) assert.ok(r.definition.guide?.length > 80, r.name);
    for (const t of r.definition.tools) assert.ok(TOOLS[t], `${r.name}: ${t}`);
  }
});

test('each of these roles really works on its request, with its own guide, and can be switched off', async () => {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const roles = Object.fromEntries((await listRoles(db, u.owner)).map((r) => [r.name, r]));
  for (const [text, name] of Object.entries(CASES)) {
    await handleMessage(env, u.owner, { text }, scripted((q) => { assert.ok(q.system.includes(roles[name].definition.guide), name); return { reply: 'شنو التفاصيل؟', basis: 'chat' }; }));
    assert.ok(await db.prepare("SELECT 1 x FROM events WHERE type = 'role.finished' AND subject_id = ?").bind(name).first(), name);
  }
  await setRoleEnabled(db, u.owner, 'graphic_designer', false);
  const off = scripted(); const r = await handleMessage(env, u.owner, { text: 'صمم بوستر لقسم التكييف' }, off);
  assert.equal(off.calls.length, 0); assert.match(r.reply, /المصمم/);
});

test('content for the public is marked as a draft that a person has to approve; a question back is not', async () => {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const say = async (text, reply) => (await handleMessage(env, u.owner, { text }, scripted(reply))).reply;
  assert.match(await say('اكتب منشور عن الصيانة', { reply: 'الصيانة الدورية تحافظ على الجهاز.', basis: 'general' }), /مسودة محتوى.*موافقة/s);
  assert.doesNotMatch(await say('اكتب منشور عن الصيانة', { reply: 'لأي منصة؟', basis: 'chat' }), /مسودة محتوى/);
  assert.doesNotMatch(await say('شنو مخاطر هذا المشروع', { reply: 'التأخير بالتوريد خطر شائع.', basis: 'general' }), /مسودة محتوى/);
});
