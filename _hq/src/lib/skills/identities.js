// Company identities for the company_docs skill: kept in our own storage, approved by the owner, and
// handed to a job as files. The same rule as in the skill: an identity holds the look only, never a
// client, price, date, signature or stamp.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission } from '../permissions.js';
import { sha256 } from '../exec/limits.js';

export const USES_IDENTITY = 'company_docs';
const MAX_PICTURE_BYTES = 3 * 1024 * 1024;
const NAME = /^[a-z][a-z0-9_]{1,40}$/;
const SIDES = ['top', 'bottom', 'left', 'right'];
const COLOURS = ['heading', 'table_head', 'table_head_text', 'line'];

const bad = (message) => new HttpError(400, 'bad_request', message);
const isText = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const isSize = (v, max) => typeof v === 'number' && v > 0 && v <= max;

function only(value, allowed, what) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(what + ' is missing or not an object');
  const extra = Object.keys(value).filter((k) => !allowed.includes(k));
  if (extra.length) throw bad(`${what} holds no such entry: ${extra.join(', ')}`);
}

function checkLook(look) {
  only(look, ['name', 'only_for', 'header', 'footer', 'margins_mm', 'colours', 'font'], 'an identity');
  if (!NAME.test(look.name || '') || look.name === 'neutral') throw bad('name: small Latin letters, digits and _, and not "neutral"');
  if (look.only_for !== undefined && !isText(look.only_for, 200)) throw bad('only_for must be a name');
  if (!isText(look.font, 60)) throw bad('font is missing');
  only(look.margins_mm, SIDES, 'margins_mm');
  if (SIDES.some((s) => !isSize(look.margins_mm[s], 100))) throw bad('margins_mm needs top, bottom, left and right');
  only(look.colours, COLOURS, 'colours');
  if (COLOURS.some((c) => !/^[0-9A-F]{6}$/.test(look.colours[c]))) throw bad('colours are written like 1F2937');
  for (const [part, keys] of [['header', ['image', 'width_mm']], ['footer', ['image', 'width_mm', 'lines']]]) {
    const block = look[part];
    if (block === undefined || block === null) continue;
    only(block, keys, part);
    if (block.image !== undefined && !(isText(block.image, 200) && isSize(block.width_mm, 210))) throw bad(part + ' needs the picture name and width_mm');
    if (block.lines !== undefined && !(Array.isArray(block.lines) && block.lines.length <= 5 && block.lines.every((l) => isText(l, 200)))) throw bad('footer lines: at most 5 short texts');
    if (block.image === undefined && block.lines === undefined) throw bad(part + ' is empty');
  }
}

function pictureType(b) {
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return { ext: 'png', mime: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  throw bad('a picture must be PNG or JPEG');
}

/** Stores a new draft version. look = the identity JSON without a status; pictures = [{ name, bytes }], named as in the JSON. */
export async function saveIdentity(env, user, look, pictures = []) {
  const db = env.HQ_DB;
  await requirePermission(db, user, 'identity.write');
  checkLook(look);
  const definition = structuredClone(look);
  const parts = ['header', 'footer'].filter((p) => look[p] && look[p].image);
  if (!Array.isArray(pictures) || pictures.some((p) => !p || !parts.some((x) => look[x].image === p.name))) throw bad('a picture that the identity does not use');
  const files = [];
  for (const part of parts) {
    const p = pictures.find((x) => x.name === look[part].image);
    if (!p || !(p.bytes instanceof Uint8Array)) throw bad('the picture is missing: ' + look[part].image);
    if (p.bytes.length > MAX_PICTURE_BYTES) throw bad('a picture is larger than 3 MB');
    const { ext, mime } = pictureType(p.bytes);
    const name = `${look.name}-${part}.${ext}`;
    definition[part].image = name;
    const sha = await sha256(p.bytes);
    files.push({ content: p.bytes, record: { name, mime, bytes: p.bytes.length, sha256: sha, r2_key: `identities/${look.name}/${sha}.${ext}` } });
  }
  for (const f of files) await env.HQ_FILES.put(f.record.r2_key, f.content, { httpMetadata: { contentType: f.record.mime } });
  const id = newId('idn');
  await db.prepare(`INSERT INTO document_identities (id, name, version, definition, pictures, created_by, created_at)
      SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ? FROM document_identities WHERE name = ?`)
    .bind(id, look.name, JSON.stringify(definition), JSON.stringify(files.map((f) => f.record)), user.id, nowIso(), look.name).run();
  await logEvent(db, { actor: userActor(user), type: 'identity.saved', subjectKind: 'identity', subjectId: id, data: { name: look.name } });
  return view(await find(db, id));
}

/** The owner's yes. Retires the version before it; the first general identity becomes the usual one. */
export async function approveIdentity(env, user, id) {
  const db = env.HQ_DB;
  await requirePermission(db, user, 'identity.write');
  const row = await find(db, id);
  if (!row) throw new HttpError(404, 'not_found', 'identity not found');
  if (row.status !== 'draft') throw new HttpError(409, 'not_a_draft', 'only a draft can be approved');
  const special = !!JSON.parse(row.definition).only_for;
  await db.batch([
    db.prepare("UPDATE document_identities SET status = 'retired', usual = 0 WHERE name = ? AND status = 'approved'").bind(row.name),
    db.prepare(`UPDATE document_identities SET status = 'approved', approved_by = ?, approved_at = ?,
        usual = CASE WHEN ? OR EXISTS (SELECT 1 FROM document_identities WHERE usual = 1) THEN 0 ELSE 1 END WHERE id = ? AND status = 'draft'`)
      .bind(user.id, nowIso(), special ? 1 : 0, id),
  ]);
  await logEvent(db, { actor: userActor(user), type: 'identity.approved', subjectKind: 'identity', subjectId: id, data: { name: row.name, version: row.version } });
  return view(await find(db, id));
}

export async function listIdentities(env, user) {
  await requirePermission(env.HQ_DB, user, 'identity.read');
  return (await env.HQ_DB.prepare('SELECT * FROM document_identities ORDER BY name, version').all()).results.map(view);
}

/**
 * The files of the identity a job uses, in the form startJob sends. name: an approved identity, 'neutral'
 * for none, or empty for the usual one. Without an approved identity the skill falls back to neutral.
 */
export async function identityFiles(env, skillNames, name) {
  if (!skillNames.includes(USES_IDENTITY)) {
    if (name) throw bad(`an identity is only used with the ${USES_IDENTITY} skill`);
    return [];
  }
  if (name === 'neutral') return [];
  const row = name
    ? await env.HQ_DB.prepare("SELECT * FROM document_identities WHERE name = ? AND status = 'approved'").bind(String(name)).first()
    : await env.HQ_DB.prepare("SELECT * FROM document_identities WHERE usual = 1 AND status = 'approved'").first();
  if (!row) {
    if (name) throw new HttpError(400, 'unknown_identity', 'no approved identity with this name');
    return [];
  }
  const json = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(row.definition), status: 'approved' }));
  return [
    { name: row.name + '.json', mime: 'application/json', bytes: json.length, sha256: await sha256(json), versionId: null, read: async () => json },
    ...JSON.parse(row.pictures).map((p) => ({
      name: p.name, mime: p.mime, bytes: p.bytes, sha256: p.sha256, versionId: null, r2Key: p.r2_key,
      async read() {
        const o = await env.HQ_FILES.get(p.r2_key);
        const bytes = o && new Uint8Array(await o.arrayBuffer());
        if (!bytes || await sha256(bytes) !== p.sha256) throw new Error('a letterhead picture is missing or was changed in storage');
        return bytes;
      },
    })),
  ];
}

const find = (db, id) => db.prepare('SELECT * FROM document_identities WHERE id = ?').bind(id).first();
const view = (r) => ({
  id: r.id, name: r.name, version: r.version, status: r.status, usual: !!r.usual, onlyFor: JSON.parse(r.definition).only_for || null,
  pictures: JSON.parse(r.pictures).map(({ name, bytes }) => ({ name, bytes })), createdAt: r.created_at, approvedAt: r.approved_at,
});
