// The research skill (T-022): every fact with its source and quote, facts apart from inferences and assumptions. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandbox, sh, opts } from './skills.fixtures.mjs';
import { RECORD, BROKEN, broken } from './research.fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../../skills/research/scripts/research.py', import.meta.url));
const py = { skip: spawnSync('python3', ['--version']).status !== 0 ? 'not run: python3 is missing' : false };
function check(record) {
  const f = join(mkdtempSync(join(tmpdir(), 'hq-research-')), 'research.json');
  writeFileSync(f, JSON.stringify(record));
  return spawnSync('python3', ['-B', SCRIPT, 'check', f], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
}

test('a complete record passes and says how much of it is fact', py, () => {
  const r = check(RECORD);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /2 facts, 1 inferences, 1 assumptions, 2 sources/);
});

for (const [what, change, names] of BROKEN) test('refused in the sandbox: ' + what, py, () => {
  const r = check(broken(change));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(names), r.stdout);
});

test('the Word report shows sources, dates and what is not a fact', opts, () => {
  const s = sandbox('research');
  writeFileSync(s.path('research.json'), JSON.stringify(RECORD));
  s.ok(s.run('research.py', 'report', 'research.json', 'report.docx'));
  const text = s.python(`import docx
d = docx.Document("report.docx")
print("\\n".join(p.text for p in d.paragraphs))
for t in d.tables:
    for r in t.rows: print(" | ".join(c.text for c in r.cells))`);
  for (const part of [RECORD.question, RECORD.answer, '[S1]', 'استنتاج', 'افتراض', 'غير منشور', 'https://maker.example.com/sheet', '2025-03', 'غير مذكور']) assert.ok(text.includes(part), part);
  assert.ok(text.includes('\u200e-15\u200e'));                           // otherwise Arabic text shows it as 15-
  assert.ok(s.pdf('report.docx').length > 100);
});

test('a record with problems makes no report', opts, () => {
  const s = sandbox('research');
  writeFileSync(s.path('research.json'), JSON.stringify(broken(BROKEN[0][1])));
  assert.equal(s.run('research.py', 'report', 'research.json', 'report.docx').status, 1);
  assert.notEqual(sh('test', ['-e', s.path('report.docx')]).status, 0);
});
