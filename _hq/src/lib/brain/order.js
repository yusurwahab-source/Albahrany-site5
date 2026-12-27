// Whether a new task, reminder or record is exactly what the person ordered in this message. Then it needs no second
// yes after a file was read: nothing in it can have come from the file. Anything else waits.
import { norm, words, numbers } from './text.js';

const L = '(?<!\\p{L})', R = '(?!\\p{L})';
const DO = '(?:و|ف)?(?:سوي\\p{L}*|سو|ضيف\\p{L}*|سجل\\p{L}*|انشي\\p{L}*|اعمل\\p{L}*|خلي\\p{L}*|كلف\\p{L}*|create|add|make)';
const ORDER = {
  create_task: (t) => new RegExp(L + DO + R, 'u').test(t) && /مهمه|مهام|(?<![a-z])tasks?(?![a-z])/u.test(t),
  create_reminder: (t) => new RegExp(`${L}(?:و|ف)?(?:ذكر(?:ني|نا|ه|ها)?|remind)${R}|${L}تذكير${R}`, 'u').test(t),
  save_memory: (t) => new RegExp(`${L}(?:و|ف)?(?:سجل(?:ها|ه|لي)?|احفظ(?:ها|ه|لي)?|save|note)${R}`, 'u').test(t) && !/مهمه|مهام/u.test(t),
};
const NOT_AN_ORDER = new RegExp(`[؟?]|${L}(?:و|ف)?(?:لا|ما|مو|بدون|ليش|هل|شنو|لو|اذا|not|never|don|without|if)${R}`, 'u');
const TIME = new RegExp(`\\d|${L}(?:ال|ب|و)*(?:يوم|باجر|غدا|بكره|عقب|ساعه|اسبوع|شهر|صبح|ظهر|عصر|مسا|ليل|سبت|احد|اثنين|ثلاثاء|اربعاء|خميس|جمعه|today|tomorrow|week|month|hour)`, 'u');
const LINK = new Set(['من', 'الي', 'علي', 'عن', 'في', 'مع', 'ويا', 'و', 'the', 'to', 'of', 'a', 'and', 'for', 'with']);
const MAX = 300;   // longer messages usually hold something pasted

/** The same word in another form: "يراجع" and "مراجعة", "اتصل" and "الاتصال". */
function root(w) {
  const bare = w.replace(/^(?:وال|بال|لل|ال)(?=.{3})/, ''), core = bare.replace(/[اويهتمىئء]/g, '');
  return /[a-z\d]/.test(w) || core.length < 2 ? bare : core;
}

export function ownOrder(ctx, tool, a) {
  const t = norm(ctx.asked || '');
  if (!Object.hasOwn(ORDER, tool) || !t || t.length > MAX || NOT_AN_ORDER.test(t) || !ORDER[tool](t)) return false;
  const said = new Set(words(t).map(root)), figures = new Set(numbers(t).map((n) => n.value));
  const mine = (s) => words(s || '').every((w) => LINK.has(w) || said.has(root(w))) && numbers(s || '').every((n) => figures.has(n.value));
  if (![a.title, a.details, a.body, a.text, a.assignee, a.person, a.project].every((s) => s == null || mine(String(s)))) return false;
  // "make a task of it" points at something else: what the task is about must be in the message
  if (!words(a.body || a.text || a.title || '').some((w) => !LINK.has(w) && !/^(?:ال)?(?:مهمه|مهام|تذكير|ملاحظه)$|^(?:task|reminder|note)$/.test(w))) return false;
  return !(a.due_at || a.follow_up_at) || TIME.test(t);
}
