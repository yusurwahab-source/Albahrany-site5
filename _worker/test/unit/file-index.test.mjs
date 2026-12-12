import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestCategory, cleanCategory, cleanDescription, CATEGORIES } from '../../src/lib/file-index.js';

test('category from the file name, Arabic and English', () => {
  const cases = {
    'عرض سعر مكيفات برج المنصور.pdf': 'quotation',
    'Quotation_Chiller_2026.pdf': 'quotation',
    'RFQ-123.docx': 'quotation',
    'جدول الكميات - المرحلة الثانية.xlsx': 'boq',
    'BOQ rev2.xlsx': 'boq',
    'فاتورة رقم 55.pdf': 'invoice',
    'Invoice-0012.pdf': 'invoice',
    'عقد صيانة المصاعد.pdf': 'contract',
    'Service Agreement.pdf': 'contract',
    'مواصفات مضخة الحريق.pdf': 'spec',
    'Pump datasheet.pdf': 'spec',
    'كتالوج Carrier.pdf': 'catalogue',
    'Daikin brochure.pdf': 'catalogue',
    'مخطط الطابق الثالث.pdf': 'drawing',
    'HVAC layout L3.pdf': 'drawing',
    'site.dwg': 'drawing',
    'تقرير الفحص الشهري.docx': 'report',
    'Commissioning report.pdf': 'report',
    'كتاب إلى الاستشاري.pdf': 'letter',
    'RFI-07 response.pdf': 'letter',
    'IMG_2041.HEIC': 'image',
    'photo.jpg': 'image',
  };
  for (const [name, key] of Object.entries(cases)) assert.equal(suggestCategory(name), key, name);
});

test('no suggestion when nothing matches; Latin words must stand alone', () => {
  assert.equal(suggestCategory('ملاحظات.txt'), null);
  assert.equal(suggestCategory('explanation.pdf'), null); // contains "plan"
  assert.equal(suggestCategory('import.csv'), null); // contains "po"
  assert.equal(suggestCategory(''), null);
});

test('index fields are checked', () => {
  assert.equal(CATEGORIES.length, 11);
  assert.equal(cleanCategory(undefined), undefined);
  assert.equal(cleanCategory(''), null);
  assert.equal(cleanCategory('invoice'), 'invoice');
  assert.equal(cleanCategory('invoices'), false);
  assert.equal(cleanDescription('  عرض   نهائي\n'), 'عرض نهائي');
  assert.equal(cleanDescription(''), null);
  assert.equal(cleanDescription('x'.repeat(301)), false);
});
