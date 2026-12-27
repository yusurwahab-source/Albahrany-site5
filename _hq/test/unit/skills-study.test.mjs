// The study skill (T-023): comparisons, financial model, report and slides that agree with one record. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { sandbox, opts } from './skills.fixtures.mjs';
import { RECORD } from './research.fixtures.mjs';

const input = (values, ...from) => ({ values, from });
function study() {
  const r = structuredClone(RECORD);
  r.statements.push(
    { id: 'A2', section: 'النموذج', kind: 'assumption', text: 'الاستثمار 1200 أو 1000 أو 900، والوحدات 10، والسعر 100، والكلفة 50، والثابت 100', basis: 'أرقام مخترعة للاختبار' },
    { id: 'A3', section: 'النموذج', kind: 'assumption', text: 'الخصم 10% والنمو والضريبة ورأس المال العامل 0%', basis: 'أرقام مخترعة للاختبار' });
  r.comparisons = [{ title: 'المنافسون', columns: ['المعامل', 'السعر'], rows: [
    { name: 'Invented Maker', cells: [{ text: '5.2', from: ['F1'] }, null] }, { name: 'Other Maker', cells: [null, null] }] }];
  const same = (x, id) => input([x, x, x], id);
  r.model = { currency: 'USD', years: 5, inputs: {
    capex: input([1200, 1000, 900], 'A2'), units_first: same(10, 'A2'), units_max: same(10, 'A2'), price: same(100, 'A2'), unit_cost: same(50, 'A2'), fixed_cost: same(100, 'A2'),
    units_growth: same(0, 'A3'), working_capital: same(0, 'A3'), tax_rate: same(0, 'A3'), discount_rate: same(0.1, 'A3') } };
  return r;
}
function open(record) {
  const s = sandbox('study');
  writeFileSync(s.path('research.json'), JSON.stringify(record));
  mkdirSync(s.path('out'));
  const go = (what, ...more) => s.run('study.py', what, 'research.json', ...more);
  const deck = (...lines) => s.python(`from pptx import Presentation
p = Presentation()
for line in ${JSON.stringify(lines)}:
    p.slides.add_slide(p.slide_layouts[5]).shapes.title.text = line
p.save("out/presentation.pptx")`);
  return { ...s, go, deck };
}
const results = (s, file = 'out/model.xlsx') => JSON.parse(s.python(`import json, openpyxl
ws = openpyxl.load_workbook(${JSON.stringify(file)}, data_only=True).worksheets[0]
print(json.dumps([[ws.cell(row, c).value for c in (3, 4, 5)] for row in range(2, 6)]))`));
const near = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) < d, `${a} is not ${b}`);

test('the workbook gives the results worked out by hand', opts, () => {
  const s = open(study());
  s.ok(s.go('build', 'out'));
  const [npv, irr, payback, even] = results(s);
  near(npv[1], 516.31);                     // 400 a year for 5 years at 10%, less 1000
  near(irr[1], 0.2865, 0.0001);
  near(payback[1], 2.5);
  near(even[1], 2);
  assert.match(s.python('import openpyxl; print(openpyxl.load_workbook("out/model.xlsx").worksheets[0]["A7"].value)'), /المبرد/);   // what the workbook is about, on its first sheet
  near(npv[0], 316.31); near(payback[0], 3);
});

test('growth, capacity, tax and working capital: formulas and the separate calculation agree', opts, () => {
  const r = study();
  r.statements.push({ id: 'A4', section: 'النموذج', kind: 'assumption', text: 'النمو 50% والطاقة 20 والضريبة 15% ورأس المال العامل 25%', basis: 'مخترع' });
  Object.assign(r.model.inputs, { units_growth: input([0.5, 0.5, 0.5], 'A4'), units_max: input([20, 20, 20], 'A4'), tax_rate: input([0.15, 0.15, 0.15], 'A4'), working_capital: input([0.25, 0.25, 0.25], 'A4') });
  const s = open(r);
  s.ok(s.go('build', 'out'));
  s.deck('الخلاصة');
  s.ok(s.go('verify', 'out'));
  // by hand: units 10, 15, 20, 20, 20; tax on profit less 200 of depreciation; stock 250, 375, 500, 500, then returned
  const flows = JSON.parse(s.python(`import json, openpyxl
ws = openpyxl.load_workbook("out/model.xlsx", data_only=True).worksheets[3]
print(json.dumps([ws.cell(9, c).value for c in range(2, 8)]))`));
  assert.deepEqual(flows.map((x) => Math.round(x * 100) / 100), [-1000, 120, 457.5, 670, 795, 1295]);
});

test('a project that never pays back says so instead of showing an error', opts, () => {
  const r = study();
  r.statements.push({ id: 'A4', section: 'النموذج', kind: 'assumption', text: 'السعر 50', basis: 'مخترع' });
  r.model.inputs.price = input([50, 50, 50], 'A4');
  const s = open(r);
  s.ok(s.go('build', 'out'));
  const got = results(s);
  assert.deepEqual([got[1][1], got[2][1], got[3][1]], ['لا يوجد', 'لا يوجد', 'لا يوجد']);
  s.deck('الخلاصة');
  s.ok(s.go('verify', 'out'));
});

test('the report holds the comparison, what is not known, and the results', opts, () => {
  const s = open(study());
  s.ok(s.go('build', 'out'));
  const text = s.python(`import docx
for t in docx.Document("out/report.docx").tables:
    for r in t.rows: print(" | ".join(c.text for c in r.cells))`);
  for (const part of ['Invented Maker', '[F1]', 'غير متوفر', '516 USD', '28.6%', '2.5 سنة', '2.3 سنة']) assert.ok(text.includes(part), part + '\n' + text);
});

test('every comparison cell and model value has to rest on the record', opts, () => {
  const cases = [
    [(r) => { r.comparisons[0].rows[0].cells[0].text = '5.9'; }, '5.9'],
    [(r) => { r.comparisons[0].rows[0].cells[1] = { text: '900' }; }, 'السعر'],
    [(r) => { r.comparisons[0].rows[1].cells.pop(); }, 'Other Maker'],
    [(r) => { r.model.inputs.price.values[2] = 130; }, 'price: 130'],
    [(r) => { r.model.inputs.tax_rate = input([15, 15, 15], 'A3'); }, 'tax_rate'],
    [(r) => { delete r.model.inputs.fixed_cost; }, 'fixed_cost'],
    [(r) => { r.model.inputs.capex.from = ['X9']; }, 'capex'],
    [(r) => { r.statements[0].evidence = []; }, 'F1'],
  ];
  for (const [change, names] of cases) {
    const r = study();
    change(r);
    const got = open(r).go('check');
    assert.equal(got.status, 1, names);
    assert.ok(got.stdout.includes(names), names + '\n' + got.stdout + got.stderr);
  }
});

test('verify catches slides, inputs and formulas that do not agree with the record', opts, () => {
  const s = open(study());
  s.ok(s.go('build', 'out'));
  assert.match(s.go('verify', 'out').stdout, /presentation\.pptx is missing/);
  s.deck('صافي القيمة 516 USD', 'العائد 28.6% خلال 5 سنوات', 'استثمار 1,000 والمعامل 5.2');
  s.ok(s.go('verify', 'out'));
  s.deck('العائد 41%');
  assert.match(s.go('verify', 'out').stdout, /slide 1.*41/);
  s.deck('الخلاصة');
  s.python(`import openpyxl
from recalc import recalc
b = openpyxl.load_workbook("out/model.xlsx")
b.worksheets[3]["D9"] = 9999
b.worksheets[1]["D2"] = 700
b.save("out/model.xlsx")
recalc("out/model.xlsx", 90)`);
  const bad = s.go('verify', 'out').stdout;
  assert.match(bad, /npv of scenario 2/);
  assert.match(bad, /inputs of capex/);
});
