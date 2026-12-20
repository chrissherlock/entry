import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  assertBoundedTextInput,
  assertSafeZipEntry,
  buildSafeContentDisposition,
  neutralizeCsvCell,
  resolveSafePath,
  sanitizeFilename,
} from '../../../src/security/file-hardening.js';

test('Phase 10: sanitizeFilename and buildSafeContentDisposition block header and path injection', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('receipt\r\nX-Injected: 1.pdf'), 'receiptX-Injected_ 1.pdf');
  assert.equal(sanitizeFilename('...hidden'), 'hidden');
  assert.equal(sanitizeFilename('   ', 'fallback.txt'), 'fallback.txt');

  const header = buildSafeContentDisposition('invoice "Q4"\r\n.pdf', 'attachment');
  assert.ok(header.startsWith('attachment; filename="'));
  assert.equal(header.includes('\r'), false);
  assert.equal(header.includes('\n'), false);
});

test('Phase 10: resolveSafePath blocks path traversal, absolute paths, and null bytes', () => {
  const base = path.resolve('/tmp/entry-safe-root');
  const ok = resolveSafePath(base, 'attachments/2026/receipt.pdf');
  assert.equal(ok, path.join(base, 'attachments', '2026', 'receipt.pdf'));

  assert.throws(() => resolveSafePath(base, '../outside.txt'), /escapes/i);
  assert.throws(() => resolveSafePath(base, 'sub/../../outside.txt'), /escapes/i);
  assert.throws(() => resolveSafePath(base, '/etc/passwd'), /absolute/i);
  assert.throws(() => resolveSafePath(base, 'C:\\Windows\\win.ini'), /absolute/i);
  assert.throws(() => resolveSafePath(base, 'bad\0name.txt'), /null byte/i);
});

test('Phase 10: assertSafeZipEntry blocks zip-slip and zip-bomb archives', () => {
  const ok = assertSafeZipEntry({
    name: 'attachments/receipt.jpg',
    uncompressedSize: 4096,
    compressedSize: 2048,
    entryCount: 1,
    totalUncompressedBytes: 0,
  });
  assert.equal(ok.normalizedName, 'attachments/receipt.jpg');
  assert.equal(ok.nextTotalUncompressedBytes, 4096);

  // Zip-slip traversal & absolute paths
  assert.throws(() => assertSafeZipEntry({ name: '../evil.db' }), /traversal/i);
  assert.throws(() => assertSafeZipEntry({ name: '/etc/shadow' }), /absolute/i);
  assert.throws(() => assertSafeZipEntry({ name: 'a\\..\\..\\b' }), /traversal/i);

  // Zip-bomb: entry count, total size, and compression ratio
  assert.throws(
    () => assertSafeZipEntry({ name: 'ok.txt', entryCount: 1001 }, { maxEntries: 1000 }),
    /entry count/i
  );
  assert.throws(
    () =>
      assertSafeZipEntry(
        { name: 'huge.bin', uncompressedSize: 500, totalUncompressedBytes: 600 },
        { maxTotalUncompressedBytes: 1000 }
      ),
    /uncompressed size/i
  );
  assert.throws(
    () =>
      assertSafeZipEntry(
        { name: 'bomb.txt', uncompressedSize: 500_000, compressedSize: 100 },
        { maxCompressionRatio: 100 }
      ),
    /compression ratio/i
  );
});

test('Phase 10: neutralizeCsvCell mitigates formula injection while preserving negative numbers', () => {
  assert.equal(neutralizeCsvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(neutralizeCsvCell('+cmd|/C calc!A0'), "'+cmd|/C calc!A0");
  assert.equal(neutralizeCsvCell('-1+1'), "'-1+1");
  assert.equal(neutralizeCsvCell('@HYPERLINK("http://evil")'), "'@HYPERLINK(\"http://evil\")");
  assert.equal(neutralizeCsvCell('\t=1+1'), "'\t=1+1");

  // Safe values remain untouched
  assert.equal(neutralizeCsvCell('-42.50'), '-42.50');
  assert.equal(neutralizeCsvCell('1200.00'), '1200.00');
  assert.equal(neutralizeCsvCell('Office Supplies'), 'Office Supplies');
  assert.equal(neutralizeCsvCell(null), '');
});

test('Phase 10: assertBoundedTextInput enforces byte, line, and null-byte limits', () => {
  const ok = assertBoundedTextInput('a,b,c\n1,2,3\n', { maxBytes: 1024, maxLines: 10 });
  assert.equal(ok.lineCount, 3);

  assert.throws(
    () => assertBoundedTextInput('x'.repeat(200), { maxBytes: 100, label: 'CSV' }),
    /CSV exceeds maximum size/i
  );
  assert.throws(
    () => assertBoundedTextInput('a\nb\nc\nd', { maxLines: 3, label: 'Payroll CSV' }),
    /Payroll CSV exceeds maximum line limit/i
  );
  assert.throws(
    () => assertBoundedTextInput('bad\0csv', { label: 'CSV' }),
    /null bytes/i
  );
});
