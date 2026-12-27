// Letters and e-mails: the brain writes drafts only. "The same CC" must come from a message that can be named.
import { clean, norm, addresses } from './text.js';
import { recentMessages } from './store.js';

const SAME_CC = /(?<!\p{L})(?:ب?نفس (?:ال)?(?:cc|سي سي|نسخه|مستلمين)|same cc)(?!\p{L})/u;
export const wantsSameCc = (text) => SAME_CC.test(norm(text));

function ccOf(text) {
  const lines = [...clean(text).matchAll(/^[ >*]*(?:cc|سي سي|نسخة إلى|نسخة الى)\s*[:：]\s*(.+)$/gimu)].map((m) => m[1].trim());
  return lines.length ? addresses(lines.join(' ')).length ? addresses(lines.join(' ')) : lines : [];
}
const nameOf = (text) => ((clean(text).match(/^[ >*]*(?:subject|الموضوع)\s*[:：]\s*(.+)$/imu) || [])[1] || clean(text).split('\n').find((l) => l.trim()) || '').trim().slice(0, 60);

/** Earlier messages of this conversation that carry a CC line, newest first, one for each different list. */
export async function ccSources(ctx, quoted) {
  if (quoted?.text) { const list = ccOf(quoted.text); if (list.length) return [{ name: nameOf(quoted.text), date: null, list, external: !quoted.fromBrain }]; }
  const seen = new Map();
  for (const m of (await recentMessages(ctx.db, ctx.conv, ctx.messageId, 50)).reverse()) {
    const list = ccOf(m.text || ''), key = [...list].sort().join(',');
    if (list.length && !seen.has(key)) seen.set(key, { name: nameOf(m.text), date: m.created_at.slice(0, 10), list, external: m.trust === 'external' });
  }
  return [...seen.values()];
}
export const ccLabel = (s) => `«${s.name}»${s.date ? ` (${s.date})` : ''}: ${s.list.join('، ')}`;
