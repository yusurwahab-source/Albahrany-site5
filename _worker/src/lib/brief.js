// A project's summary («ملخص المشروع»): the stage the project's files show and a short text. The
// site never writes it itself: it comes from the administrator or from the company's Claude
// project, which reads the files there. The text is plain: a line starting with "## " is a
// heading, a line starting with "- " is a list item, any other line is a paragraph.

export const STAGES = [
  { key: 'empty', label: 'لا ملفات بعد' },
  { key: 'pricing', label: 'دراسة وتسعير' },
  { key: 'offer', label: 'عرض مُعدّ للزبون' },
  { key: 'contract', label: 'مرحلة العقد' },
  { key: 'execution', label: 'تنفيذ' },
  { key: 'service', label: 'صيانة ومتابعة' },
  { key: 'closed', label: 'مغلق' },
];
const KEYS = new Set(STAGES.map((s) => s.key));
export const BODY_MAX = 6000;

/** { stage, body } or { error } for a summary sent to the API. */
export function readBrief(b) {
  const stage = String((b && b.stage) || '');
  if (!KEYS.has(stage)) return { error: 'stage' };
  const body = String((b && b.body) || '')
    .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!body || body.length > BODY_MAX) return { error: 'body' };
  return { stage, body };
}
