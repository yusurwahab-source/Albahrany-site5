// The skills library in use (T-020, D-015). Whoever plans the work sees listSkills: a name and one
// line each. The skill itself is loaded only when a job names it, and never all of them together.
// Sources live in _hq/skills/ and are packed by skills/build.mjs.
import { HttpError } from '../util.js';
import { getSetting } from '../settings.js';
import { logEvent } from '../events.js';

const MAX_PER_JOB = 3;
const usable = (env, row) => row.status === 'approved' || env.ENVIRONMENT !== 'production';
const isOn = (db, name, scope) => getSetting(db, 'feature.skill_' + name, scope, true);

/** Heavy-lane skills that may be named in startJob: [{ name, description, status }]. scope = { projectId, taskId }. */
export async function listSkills(env, scope = {}) {
  const res = await env.HQ_DB.prepare("SELECT name, description, status FROM skills WHERE environment = 'heavy' AND status != 'retired' ORDER BY name").all();
  const out = [];
  for (const row of res.results || []) if (usable(env, row) && await isOn(env.HQ_DB, row.name, scope)) out.push({ ...row });
  return out;
}

/** Loads the named skills: [{ name, version, instructions, file }]. {package} in the instructions stands for the path of the file. */
export async function loadSkills(env, names, scope = {}) {
  const db = env.HQ_DB;
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string')) throw new HttpError(400, 'bad_request', 'skills must be a list of names');
  const wanted = [...new Set(names)];
  if (!wanted.length) return [];
  if (wanted.length > MAX_PER_JOB) throw new HttpError(400, 'bad_request', `at most ${MAX_PER_JOB} skills for one job`);
  const { PACKAGES } = await import('./packages.js');
  const out = [];
  for (const name of wanted) {
    const row = await db.prepare("SELECT status FROM skills WHERE name = ? AND environment = 'heavy' AND status != 'retired'").bind(name).first();
    if (!row || !Object.hasOwn(PACKAGES, name)) throw new HttpError(400, 'unknown_skill', 'no such skill: ' + name);
    if (!usable(env, row)) throw new HttpError(409, 'skill_not_approved', 'this skill is not approved yet: ' + name);
    if (!(await isOn(db, name, scope))) throw new HttpError(409, 'skill_off', 'this skill is switched off: ' + name);
    // the version that ships with this Worker, so that a rollback of the code stays consistent
    const { version, tgz } = PACKAGES[name];
    const v = await db.prepare('SELECT body FROM skill_versions WHERE skill = ? AND version = ?').bind(name, version).first();
    if (!v) throw new HttpError(500, 'skill_version_missing', `skill ${name} has no record for version ${version}`);
    out.push({
      name, version, instructions: v.body,
      file: { name: `skill-${name}.tgz`, mime: 'application/gzip', read: async () => Uint8Array.from(atob(tgz), (c) => c.charCodeAt(0)) },
    });
  }
  return out;
}

export async function logSkillUse(db, actor, jobId, skills) {
  for (const s of skills) await logEvent(db, { actor, type: 'skill.used', subjectKind: 'skill', subjectId: s.name, data: { version: s.version, jobId } });
}
