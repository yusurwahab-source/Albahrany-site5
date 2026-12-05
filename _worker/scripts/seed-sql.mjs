// Writes SQL that loads the reviewed-later drafts (_worker/seed/drafts.json) as DRAFTS — nothing is published.
// Usage: node _worker/scripts/seed-sql.mjs > /tmp/drafts.sql && wrangler d1 execute albahrany-db --remote --file /tmp/drafts.sql
// Articles whose slug already exists are skipped, so running it twice changes nothing.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const drafts = JSON.parse(readFileSync(join(here, '..', 'seed', 'drafts.json'), 'utf8'));
const ALLOWED = new Set(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'blockquote']);
const q = (s) => "'" + String(s == null ? '' : s).replace(/'/g, "''") + "'";
const now = new Date().toISOString();

let sql = '';
for (const d of drafts) {
  // the same strict check the editor's sanitizer applies: only plain tags, no attributes
  for (const m of d.body_html.matchAll(/<\/?([a-zA-Z0-9]+)([^>]*)>/g)) {
    if (!ALLOWED.has(m[1].toLowerCase()) || m[2].trim()) throw new Error(d.slug + ': not allowed: ' + m[0]);
  }
  if (/<!--|javascript:|on\w+=/i.test(d.body_html)) throw new Error(d.slug + ': unsafe content');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug)) throw new Error('bad slug ' + d.slug);
  sql += `INSERT INTO posts (category_id, services, cover_key, created_at, updated_at, review_notes)
SELECT (SELECT id FROM categories WHERE slug = ${q(d.category)}), ${q(JSON.stringify(d.services || []))}, NULL, ${q(now)}, ${q(now)}, ${q(d.review_notes)}
WHERE NOT EXISTS (SELECT 1 FROM post_translations WHERE lang = 'ar' AND slug = ${q(d.slug)});
INSERT INTO post_translations (post_id, lang, slug, title, excerpt, body_html, seo_title, seo_description, status, updated_at)
SELECT last_insert_rowid(), 'ar', ${q(d.slug)}, ${q(d.title)}, ${q(d.excerpt)}, ${q(d.body_html)}, ${q(d.seo_title)}, ${q(d.seo_description)}, 'draft', ${q(now)}
WHERE NOT EXISTS (SELECT 1 FROM post_translations WHERE lang = 'ar' AND slug = ${q(d.slug)});
`;
}
process.stdout.write(sql);
console.error(drafts.length + ' drafts');
