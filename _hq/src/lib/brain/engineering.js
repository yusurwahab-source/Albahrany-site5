// Engineering work: which earlier projects are like this one, and a preliminary equipment list. The model proposes,
// code checks: a line stands on a source that was read, or it is called an assumption, and no figure is made up.
import { HttpError } from '../util.js';
import { numbers, isMoney } from './text.js';

const bad = (m) => new HttpError(400, 'bad_request', m);
const MAX_KEYWORDS = 8, MAX_PROJECTS = 5, MAX_LINES = 60;

/** Projects whose current files speak of the same things, most matches first. find(keyword) returns document items. */
export async function similarProjects(keywords, find, { except = null } = {}) {
  const words = [...new Set((Array.isArray(keywords) ? keywords : []).map((k) => String(k).trim()).filter(Boolean))].slice(0, MAX_KEYWORDS);
  if (!words.length) throw bad('keywords must be a list of short phrases');
  const projects = new Map(), noProject = new Map(), hit = new Set();
  for (const word of words) for (const item of await find(word)) {
    if (item.projectName && item.projectName === except) continue;
    hit.add(word);
    if (!item.projectName) { noProject.set(item.id, item); continue; }
    if (!projects.has(item.projectName)) projects.set(item.projectName, new Map());
    const found = projects.get(item.projectName);
    if (!found.has(word)) found.set(word, item);                           // the best passage for each keyword is enough
  }
  const list = [...projects].map(([project, found]) => ({ project, matched: [...found.keys()], missing: words.filter((w) => !found.has(w)), items: [...found.values()] })).sort((a, b) => b.matched.length - a.matched.length);
  return { projects: list.slice(0, MAX_PROJECTS), more: Math.max(0, list.length - MAX_PROJECTS), found_nowhere: words.filter((w) => !hit.has(w)), withoutProject: [...noProject.values()].slice(0, 5) };
}

const values = (s) => new Set(numbers(s).map((n) => n.value));
/** The list as text, or an error that names the line to correct. */
export function equipmentList(ctx, { title, lines, to_confirm: open }) {
  if (!Array.isArray(lines) || !lines.length || lines.length > MAX_LINES) throw bad(`lines must be a list of 1 to ${MAX_LINES}`);
  const asked = values(ctx.asked || ''), sources = [];
  const rows = lines.map((l, i) => {
    const item = String(l?.item || '').trim(), spec = String(l?.spec || '').trim(), unit = String(l?.unit || '').trim(), qty = l?.quantity ?? null, name = `line ${i + 1} (${item})`;
    if (!item) throw bad(`line ${i + 1} has no item`);
    if (qty !== null && !(typeof qty === 'number' && qty > 0)) throw bad(`${name}: quantity must be a number, or left out when it is not known`);
    const written = [item, spec, unit].join(' ');
    if (numbers(written).some(isMoney)) throw bad(`${name}: a price does not belong in an equipment list`);
    const source = l.source ? ctx.evidence.get(String(l.source)) : null, assumption = String(l.assumption || '').trim();
    if (l.source && !source?.text) throw bad(`${name}: the source must be the id of something read in this turn`);
    if (!source && !assumption) throw bad(`${name}: give the source it comes from, or say what is assumed`);
    const read = values(source?.text || ''), known = (n) => read.has(n) || asked.has(n) || ctx.worked?.has(n) || (!source && ctx.figures().has(n));
    const made = [...values(`${written} ${assumption}`), ...(qty === null ? [] : [String(qty)])].filter((n) => !known(n));
    if (made.length) throw bad(`${name}: ${made.join(', ')} is not in its source, nor given by the user, nor calculated. Leave it out or correct it`);
    if (source && !sources.includes(source)) sources.push(source);
    const from = [qty !== null && !read.has(String(qty)) && asked.has(String(qty)) ? 'الكمية من كلامك' : '', source ? `${source.fileName || source.title}${source.page ? ` ص${source.page}` : ''}${source.projectName ? `، مشروع ${source.projectName}` : ''}` : '', assumption ? `فرضية: ${assumption}` : ''].filter(Boolean).join('، ');
    return `${i + 1}. ${[item, spec, qty === null ? 'الكمية غير معروفة' : `${qty} ${unit}`.trim()].filter(Boolean).join('، ')} [${from}]`;
  });
  const confirm = (Array.isArray(open) ? open : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  const strange = [...values(confirm.join(' '))].filter((n) => !ctx.figures().has(n) && !asked.has(n));
  if (strange.length) throw bad(`to_confirm: nobody gave ${strange.join(', ')}`);
  return { text: [`قائمة معدات أولية${title ? `: ${String(title).trim().slice(0, 100)}` : ''}`, ...rows, ...(confirm.length ? ['لازم يتأكد:', ...confirm.map((c) => '- ' + c)] : [])].join('\n'), sources };
}
export const DRAFT_NOTE = '(مسودة هندسية، لازم يراجعها المهندس المسؤول قبل أي اعتماد أو تنفيذ)';
