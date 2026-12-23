import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  assertBoundedTextInput,
  assertSafeZipEntry,
  buildSafeContentDisposition,
  canonicalizeCatalogRelativePath,
  deriveCatalogPathFingerprints,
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


test('Catalog path canonicalization normalizes separators, Unicode and case deterministically', () => {
  const canonical = canonicalizeCatalogRelativePath('Systems\\\\ACME/Books.db');
  assert.equal(canonical.canonicalRelativePath, 'Systems/ACME/Books.db');
  assert.equal(canonical.comparisonPath, 'systems/acme/books.db');
  assert.deepEqual(canonical.components, ['Systems', 'ACME', 'Books.db']);
  assert.equal(canonical.componentDepth, 3);

  const composed = canonicalizeCatalogRelativePath('systems/caf\\u00e9.db');
  const decomposed = canonicalizeCatalogRelativePath('SYSTEMS/cafe\\u0301.db');
  assert.equal(composed.comparisonPath, decomposed.comparisonPath);

  assert.equal(
    canonicalizeCatalogRelativePath('systems/\\uFF21cme.db').comparisonPath,
    canonicalizeCatalogRelativePath('systems/acme.db').comparisonPath,
    'NFKC compatibility forms must not create a second namespace identity',
  );
  assert.equal(
    canonicalizeCatalogRelativePath('systems/Straße.db').comparisonPath,
    canonicalizeCatalogRelativePath('systems/STRASSE.db').comparisonPath,
    'Unicode case expansions must be deterministic and locale-independent',
  );
});

test('Catalog path canonicalization rejects traversal, absolute paths and cross-platform aliases', () => {
  const invalidPaths = [
    '',
    '   ',
    '/absolute/path',
    '\\\\server\\share\\file.db',
    'C:\\\\data\\file.db',
    'a//b',
    'a/./b',
    'a/../b',
    'a/',
    './a',
    'a\\0b',
    'a\\nb',
    'a\\u202Eb',
    'name.',
    'name ',
    'CON',
    'con.txt',
    'NUL .txt',
    'COM1.db',
    'LPT\\u00b3.log',
    'a:b',
    'a\\uFF1Ab',
    'a\\uFF0Fb',
    '\\uD800',
  ];
  for (const candidate of invalidPaths) {
    assert.throws(
      () => canonicalizeCatalogRelativePath(candidate),
      undefined,
      `expected path to be rejected: ${JSON.stringify(candidate)}`,
    );
  }
});

test('Catalog path fingerprints derive keyed full-path and component-prefix HMACs internally', () => {
  const secret = 'a'.repeat(64);
  const fingerprints = deriveCatalogPathFingerprints('Systems\\\\ACME/Books.db', secret);
  assert.equal(fingerprints.canonicalRelativePath, 'Systems/ACME/Books.db');
  assert.equal(fingerprints.componentDepth, 3);
  assert.equal(fingerprints.prefixFingerprints.length, 3);
  assert.match(fingerprints.comparisonKey, /^[a-f0-9]{64}$/);
  assert.equal(fingerprints.prefixFingerprints[2], fingerprints.comparisonKey);
  assert.equal(
    deriveCatalogPathFingerprints('systems/acme/books.db', secret).comparisonKey,
    fingerprints.comparisonKey,
  );
  assert.notEqual(
    deriveCatalogPathFingerprints('systems/acme/books.db', 'b'.repeat(64)).comparisonKey,
    fingerprints.comparisonKey,
    'fingerprints must be keyed',
  );
  assert.throws(() => deriveCatalogPathFingerprints('systems/acme/books.db', 'short'), /32 bytes/i);
  assert.throws(() => deriveCatalogPathFingerprints('../outside.db', secret), /traversal/i);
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
