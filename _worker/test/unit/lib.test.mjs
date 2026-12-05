import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFile, extOf, safeName, imageSize } from '../../src/lib/files.js';
import { slugify, validSlug, cleanLine, cleanText, baghdadYear, esc } from '../../src/lib/util.js';
import { safeHref, safeImgSrc } from '../../src/lib/sanitize.js';
import { verifyTurnstile } from '../../src/api/requests.js';
import { PDF, PNG } from '../helpers.mjs';

const file = (name, bytes) => new File([bytes], name);

test('files are checked by content', async () => {
  assert.ok((await checkFile(file('a.pdf', PDF))).type === 'application/pdf');
  assert.equal((await checkFile(file('a.pdf', Buffer.from('hello')))).error, 'content');
  assert.equal((await checkFile(file('a.PNG', PNG))).ext, 'png');
  assert.equal((await checkFile(file('a.html', Buffer.from('<p>')))).error, 'type');
  assert.equal((await checkFile(file('a.pdf', Buffer.alloc(0)))).error, 'empty');
  assert.equal((await checkFile(file('drawing.dxf', Buffer.from('  0\r\nSECTION\r\n  2\r\nHEADER')))).ext, 'dxf');
  assert.equal((await checkFile(file('drawing.dwg', Buffer.from('AC1032....')))).ext, 'dwg');
  assert.equal((await checkFile(file('x.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0])))).ext, 'docx');
  assert.equal((await checkFile(file('x.png', PNG), ['jpg'])).error, 'type');
});

test('file names are made safe', () => {
  assert.equal(extOf('A.B.JPEG'), 'jpeg');
  assert.equal(safeName('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(safeName('a"b\\c‮gnp.exe'), 'a_b_c_gnp.exe');
  assert.ok(safeName('x'.repeat(300) + '.pdf').endsWith('.pdf'));
});

test('image size is read', () => { assert.deepEqual(imageSize(new Uint8Array(PNG)), { w: 1, h: 1 }); });

test('text helpers', () => {
  assert.equal(cleanLine('  a\n\tb‮ c ', 10), 'a b c');
  assert.equal(cleanText('a\r\n\r\n\r\n\r\n\r\nb', 100), 'a\n\n\nb');
  assert.equal(esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(slugify('Chillers in Iraq: A Guide!'), 'chillers-in-iraq-a-guide');
  assert.ok(validSlug('الشلرات-في-العراق'));
  assert.ok(!validSlug('a/b') && !validSlug('-a') && !validSlug('a--b'));
  assert.equal(baghdadYear(new Date('2026-12-31T22:00:00Z')), 2027);
});

test('links and images allowed in articles', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref(' JaVaScRiPt:alert(1)'), null);
  assert.equal(safeHref('data:text/html,x'), null);
  assert.equal(safeHref('//evil.example'), null);
  assert.equal(safeHref('/contact.html'), '/contact.html');
  assert.equal(safeHref('https://example.com/a'), 'https://example.com/a');
  assert.equal(safeImgSrc('/media/2026-12/a.png'), '/media/2026-12/a.png');
  assert.equal(safeImgSrc('/media/../x'), null);
  assert.equal(safeImgSrc('https://evil.example/a.png'), null);
});

test('Turnstile: production without a secret refuses everything (fails closed)', async () => {
  assert.equal(await verifyTurnstile({ ENVIRONMENT: 'production' }, 'token', '1.1.1.1'), false);
  assert.equal(await verifyTurnstile({ ENVIRONMENT: 'production', TURNSTILE_SECRET: 's' }, '', '1.1.1.1'), false);
});
