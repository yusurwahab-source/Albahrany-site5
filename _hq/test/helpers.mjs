// A D1-shaped wrapper over Node's built-in SQLite, so the libraries run in unit tests exactly
// as they do in the Worker. Applies every migration in order.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a))); }
  async first() { return this.db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: r.changes } }; }
}
export function makeDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(MIG).sort()) raw.exec(readFileSync(join(MIG, f), 'utf8'));
  return { raw, prepare: (sql) => new Stmt(raw, sql), async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
export async function seedUsers(db) {
  const at = new Date().toISOString();
  const rows = [['usr_owner', 'Yusur', 'owner@example.test', '1001', 'owner'], ['usr_partner', 'Qaylan', 'partner@example.test', '1002', 'partner'], ['usr_staff', 'Mahmoud', 'staff@example.test', '1003', 'staff']];
  for (const r of rows) await db.prepare('INSERT INTO users (id, name, email, telegram_id, role, created_at) VALUES (?,?,?,?,?,?)').bind(...r, at).run();
  const get = (id) => db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  return { owner: await get('usr_owner'), partner: await get('usr_partner'), staff: await get('usr_staff') };
}
