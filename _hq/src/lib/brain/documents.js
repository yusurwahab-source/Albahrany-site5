// The one place where the brain meets the documents library (stream A).
import { requirePermission, visibilityWhere } from '../permissions.js';
import { unreadPages } from '../documents/index.js';
export { ingestFile, searchDocuments, currentVersion, recordState, getFile, storeOcr, listDocuments } from '../documents/index.js';

const PART_CHARS = 28000;   // as JSON, so that a part always fits whole in one tool result (loop.js, RESULT_CHARS)
const sizeOf = (r) => JSON.stringify(r.text).length + 90;
/** The stored text of one file in order, from passage number `from`. next is where the following part starts, or null. */
export async function readDocument(db, user, versionId, { from = 0 } = {}) {
  const v = visibilityWhere(await requirePermission(db, user, 'document.read'), user, 'd');
  const doc = await db.prepare(`SELECT v.id, v.text_status, v.text_note, v.pages FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ? AND ${v.sql}`).bind(String(versionId), ...v.args).first();
  if (!doc) return null;
  const rows = (await db.prepare(`SELECT c.id, c.text, c.page, o.confidence FROM document_chunks c LEFT JOIN document_ocr o ON o.version_id = c.version_id AND o.page = COALESCE(c.page, 0)
      WHERE c.version_id = ? ORDER BY c.seq LIMIT 200 OFFSET ?`).bind(doc.id, from).all()).results || [];
  let n = 0;
  for (let size = 0; n < rows.length && (n === 0 || size + sizeOf(rows[n]) <= PART_CHARS); n++) size += sizeOf(rows[n]);
  const more = n < rows.length || rows.length === 200;
  return { versionId: doc.id, textStatus: doc.text_status, partial: doc.text_status === 'needs_ocr' || unreadPages(doc.text_note).length > 0, pages: doc.pages,
    // 0 stands for a picture, which has no pages
    unread: unreadPages(doc.text_note).length ? unreadPages(doc.text_note) : doc.text_status !== 'needs_ocr' || rows.length || from ? [] : doc.pages ? Array.from({ length: doc.pages }, (_, i) => i + 1) : [0], next: more ? from + n : null,
    passages: rows.slice(0, n).map((r) => ({ chunkId: r.id, page: r.page ?? null, text: r.text, ocrConfidence: r.confidence ?? null })) };
}

/** How many documents this person may see, how many files with their older versions, and the newest names. */
export async function holdings(db, user, { projectId = null, sharedOnly = false, limit = 20 } = {}) {
  const v = visibilityWhere(await requirePermission(db, user, 'document.read'), user, 'd');
  const where = `${v.sql}${sharedOnly ? " AND d.visibility = 'shared'" : ''}${projectId ? ' AND d.project_id = ?' : ''}`, args = [...v.args, ...(projectId ? [projectId] : [])];
  const n = await db.prepare(`SELECT COUNT(DISTINCT d.id) AS documents, COUNT(v.id) AS files, COUNT(DISTINCT CASE WHEN d.visibility != 'shared' THEN d.id END) AS hidden FROM documents d JOIN document_versions v ON v.document_id = d.id WHERE ${where}`).bind(...args).first();
  const names = (await db.prepare(`SELECT v.file_name FROM documents d JOIN document_versions v ON v.id = d.current_version_id WHERE ${where} ORDER BY v.created_at DESC, v.id LIMIT ?`).bind(...args, limit).all()).results || [];
  return { ...n, names: names.map((r) => r.file_name) };
}

/** Which of these versions this person may see now. */
export async function stillVisible(db, user, versionIds) {
  const v = visibilityWhere(await requirePermission(db, user, 'document.read'), user, 'd'), ids = versionIds.slice(-50);
  return new Set(((await db.prepare(`SELECT v.id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id IN (${ids.map(() => '?').join(',')}) AND ${v.sql}`).bind(...ids, ...v.args).all()).results || []).map((r) => r.id));
}
