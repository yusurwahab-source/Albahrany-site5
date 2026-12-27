// Runs the packed document skills on synthetic files, the way the sandbox would: unpack, set up, use.
// Needs Python with the sandbox's libraries (openpyxl, python-docx, python-pptx, pypdf, lxml, pandas,
// Pillow), LibreOffice and Poppler; skipped where they are missing. SKILLS_PYTHON picks the interpreter;
// use a throwaway virtual environment, because the set-up installs the vendored package into it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PACKAGES } from '../../src/lib/skills/packages.js';

const PY = process.env.SKILLS_PYTHON;
const env = { ...process.env, PATH: (PY ? dirname(PY) + ':' : '') + process.env.PATH, PYTHONIOENCODING: 'utf-8' };
export const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 120000 });
const missing = !PY ? 'SKILLS_PYTHON is not set'
  : sh(PY, ['-c', 'import openpyxl, docx, pptx, pypdf, lxml, pandas, PIL']).status !== 0 ? 'Python libraries are missing'
  : ['soffice', 'pdftoppm', 'pdftotext'].find((t) => sh('sh', ['-c', 'command -v ' + t]).status !== 0);
export const opts = { skip: missing ? 'not run: ' + missing : false };

/** Unpacks one skill into a new folder and sets it up; returns helpers bound to an empty work folder. */
export function sandbox(skill) {
  const root = mkdtempSync(join(tmpdir(), 'hq-skill-'));
  const work = join(root, 'work');
  mkdirSync(work);
  writeFileSync(join(root, 's.tar'), gunzipSync(Buffer.from(PACKAGES[skill].tgz, 'base64')));
  assert.equal(sh('tar', ['-xf', join(root, 's.tar'), '-C', root]).status, 0);
  const home = join(root, skill);
  const set = sh('sh', [join(home, 'setup.sh')]);
  assert.equal(set.status, 0, set.stderr);
  const run = (script, ...args) => sh(PY, [join(home, 'scripts', script), ...args], work);
  const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  return {
    home, work, run, ok, path: (f) => join(work, f),
    python: (code) => { writeFileSync(join(work, 'make.py'), `import sys\nsys.path.insert(0, ${JSON.stringify(join(home, 'scripts'))})\n` + code); return ok(sh(PY, ['make.py'], work)); },
    pdf: (f) => { ok(run('office/soffice.py', '--headless', '--convert-to', 'pdf', f)); return ok(sh('pdftotext', ['-layout', f.replace(/\.\w+$/, '.pdf'), '-'], work)); },
  };
}
