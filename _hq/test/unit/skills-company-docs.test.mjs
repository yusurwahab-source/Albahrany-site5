// Company documents: identity apart from content, computed totals, "change the price only". Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandbox, sh, opts } from './skills.fixtures.mjs';

// ---- prices: plain Python, no libraries ------------------------------------------------------
const QUOTE = fileURLToPath(new URL('../../skills/company_docs/scripts/quote.py', import.meta.url));
const py = { skip: spawnSync('python3', ['--version']).status !== 0 ? 'not run: python3 is missing' : false };
const OFFER = {
  number: 'X-01', client: 'Project A', currency: 'USD', scope: ['supply', 'installation'], warranty: '12 months',
  items: [
    { no: '1', model: 'TEST-50/A', description: 'وحدة', unit: 'TR', qty: '156', unit_price: '800', origin: 'invented' },
    { no: '2', model: 'TEST-20/B', description: 'unit', unit: 'pcs', qty: '3', unit_price: '33.35' },
  ],
  extras: [{ label: 'transport', amount: '400' }],
  payments: [{ label: 'first', percent: '50' }, { label: 'second', percent: '40' }, { label: 'last', percent: '10' }],
};
function quote(offer, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-quote-'));
  const [from, to] = [join(dir, 'offer.json'), join(dir, 'new.json')];
  writeFileSync(from, JSON.stringify(offer));
  const r = spawnSync('python3', ['-B', QUOTE, args[0], from, ...args.slice(1), ...(args[0] === 'reprice' ? [to] : [])], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  return { ...r, out: r.status === 0 ? JSON.parse(r.stdout) : null, offer: r.status === 0 && args[0] === 'reprice' ? JSON.parse(readFileSync(to)) : null };
}

test('totals: lines, extras and payments add up exactly', py, () => {
  const t = quote(OFFER, 'totals').out;
  assert.deepEqual(t.lines, { 1: '124800.00', 2: '100.05' });
  assert.equal(t.total, '125300.05');
  assert.deepEqual(t.payments.map((p) => p.amount), ['62650.03', '50120.02', '12530.00']);
});

test('a missing price is reported and never counted as zero', py, () => {
  const o = structuredClone(OFFER);
  o.items[1].unit_price = null;
  const t = quote(o, 'totals').out;
  assert.deepEqual([t.total, t.known_subtotal, t.missing, t.lines[2], t.payments], [null, '125200.00', ['2'], null, []]);
});

test('"change the price only" keeps models, quantities, scope and terms, and lists every figure that changed', py, () => {
  const r = quote(OFFER, 'reprice', '{"1": "810"}');
  const expected = structuredClone(OFFER);
  expected.items[0].unit_price = '810';
  assert.deepEqual(r.offer, expected);
  assert.deepEqual(r.out, [
    { what: 'item 1: unit price', old: '800', new: '810' },
    { what: 'item 1: line total', old: '124800.00', new: '126360.00' },
    { what: 'total', old: '125300.05', new: '126860.05' },
    { what: 'payment: first', old: '62650.03', new: '63430.03' },
    { what: 'payment: second', old: '50120.02', new: '50744.02' },
    { what: 'payment: last', old: '12530.00', new: '12686.00' },
  ]);
});

test('unclear price data is refused: unknown item, unknown currency, payments not 100%, repeated numbers', py, () => {
  assert.match(quote(OFFER, 'reprice', '{"9": "1"}').stderr, /no such item: 9/);
  assert.match(quote({ ...OFFER, currency: 'dollar' }, 'totals').stderr, /currency/);
  assert.match(quote({ ...OFFER, payments: OFFER.payments.slice(1) }, 'totals').stderr, /50%, not 100%/);
  assert.match(quote({ ...OFFER, items: [OFFER.items[0], OFFER.items[0]] }, 'totals').stderr, /same number/);
});

// ---- the Word documents -----------------------------------------------------------------------
const MAKE = (lang, identity) => `
import json
from letterhead import *
from rtl import ltr
from PIL import Image
Image.new("RGB", (1820, 200), "navy").save("head.png")
base = json.load(open(${JSON.stringify('IDENTITIES')} + "/neutral.json"))
base.update(name="sample", header={"image": "head.png", "width_mm": 170}, footer={"lines": ["SAMPLE FOOTER"]})
base["margins_mm"]["top"] = 40
json.dump(base, open("sample.json", "w"))
ar = ${lang === 'ar' ? 'True' : 'False'}
d = new_document(load_identity(${JSON.stringify(identity)}), ${JSON.stringify(lang)})
heading(d, "الأسعار" if ar else "Prices")
rows = [[n, ("وحدة " + ltr("50 kW")) if ar else "Unit 50 kW", "TEST-%d" % n, "1,000.00"] for n in range(1, 41)] + [["", "المجموع" if ar else "TOTAL", "", "40,000.00"]]
table(d, ["ت", "الوصف", "الموديل", "المجموع"] if ar else ["No", "Description", "Model", "Amount"], rows, [10, 90, 35, 35], numeric=[0, 3], total_row=True)
signatures(d, ["الطرف الأول", "الطرف الثاني"] if ar else ["First party", "Second party"])
finish(d, "a.docx")
`;
const pages = (s) => s.pdf('a.docx').split('\f').slice(0, -1);

for (const lang of ['ar', 'en']) {
  test(`letterhead, footer and table header are on every page (${lang}), and the total is never alone`, opts, () => {
    const s = sandbox('company_docs');
    s.python(MAKE(lang, 'sample.json').replace('IDENTITIES', join(s.home, 'identities')));
    const p = pages(s);
    assert.equal(p.length, 2);
    for (const page of p) { assert.match(page, /SAMPLE FOOTER/); assert.match(page, lang === 'ar' ? /الموديل/ : /Description/); }
    assert.match(p[1], /40,000\.00/);
    assert.match(p[1], /TEST-40/);
    const images = s.ok(sh('pdfimages', ['-list', 'a.pdf'], s.work)).trim().split('\n').slice(2);
    assert.deepEqual(images.map((l) => l.trim().split(/\s+/)[0]), ['1', '2']);        // the letterhead, once a page, and no other picture
    const docx = sandbox('docx');
    assert.match(docx.ok(docx.run('office/validate.py', s.path('a.docx'))), /PASSED/);
  });
}

test('the neutral version carries no identity at all', opts, () => {
  const s = sandbox('company_docs');
  s.python(MAKE('en', 'neutral').replace('IDENTITIES', join(s.home, 'identities')));
  const text = pages(s).join('');
  assert.doesNotMatch(text, /SAMPLE|bahrany/i);
  assert.equal(s.ok(sh('pdfimages', ['-list', 'a.pdf'], s.work)).trim().split('\n').length, 2);
});

test('an identity with document content, a draft, a stranger\'s variant or a picture from elsewhere is refused', opts, () => {
  const s = sandbox('company_docs');
  const out = s.python(`
import json
from letterhead import load_identity
base = json.load(open(${JSON.stringify(join(s.home, 'identities'))} + "/neutral.json"))
def tried(change, **kw):
    json.dump({**base, **change}, open("i.json", "w"))
    try: load_identity("i.json", **kw); print("loaded")
    except ValueError as e: print(e)
for key in ("client", "price", "signature", "stamp", "date"): tried({key: "x"})
tried({"status": "draft"}); tried({"status": "draft"}, allow_draft=True)
tried({"only_for": "Project B"}); tried({"only_for": "Project B"}, used_for="Project B")
tried({"header": {"image": "../outside.png", "width_mm": 10}})
`).trim().split('\n');
  assert.ok(out.slice(0, 5).every((l) => l.startsWith('an identity holds no document content')));
  assert.match(out[5], /not approved/);
  assert.equal(out[6], 'loaded');
  assert.match(out[7], /only for Project B/);
  assert.equal(out[8], 'loaded');
  assert.match(out[9], /beside the identity file/);
});
