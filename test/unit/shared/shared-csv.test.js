import test from 'node:test';
import assert from 'node:assert/strict';
import { CsvParseError, parseCsvRecords } from '../../../packages/shared-csv/index.js';

test('shared CSV tokenizer preserves quoted delimiters and escaped quotes', () => {
  const rows = parseCsvRecords('name,note\nAda,"said ""hello"", then left"');
  assert.deepEqual(rows[1].fields, ['Ada', 'said "hello", then left']);
});

test('shared CSV tokenizer preserves embedded newlines and physical line ranges', () => {
  const rows = parseCsvRecords('date,description,amount\n2026-01-01,"first line\nsecond line",100\n2026-01-02,other,200');
  assert.deepEqual(rows[1].fields, ['2026-01-01', 'first line\nsecond line', '100']);
  assert.equal(rows[1].startLine, 2);
  assert.equal(rows[1].endLine, 3);
  assert.equal(rows[2].startLine, 4);
});

test('shared CSV tokenizer accepts BOM, CRLF and trailing newline', () => {
  const rows = parseCsvRecords('\uFEFFa,b\r\n1,2\r\n');
  assert.deepEqual(rows.map((row) => row.fields), [['a', 'b'], ['1', '2']]);
});

test('shared CSV tokenizer rejects malformed quoting with structured diagnostics', () => {
  assert.throws(
    () => parseCsvRecords('a,b\n1,"unterminated'),
    (error) => error instanceof CsvParseError && error.code === 'CSV_UNTERMINATED_QUOTE' && error.details.recordNumber === 2
  );
  assert.throws(
    () => parseCsvRecords('a,b\n1,"quoted"x'),
    (error) => error instanceof CsvParseError && error.code === 'CSV_QUOTE_TRAILING_DATA'
  );
  assert.throws(
    () => parseCsvRecords('a,b\n1,2,3'),
    (error) => error instanceof CsvParseError && error.code === 'CSV_COLUMN_COUNT_MISMATCH' && error.details.actual === 3
  );
});

test('shared CSV tokenizer rejects NUL bytes and oversized input', () => {
  assert.throws(() => parseCsvRecords('a,b\n1,\0'), (error) => error.code === 'CSV_NUL_BYTE');
  assert.throws(() => parseCsvRecords('a,b\n1,2', { maxBytes: 3 }), (error) => error.code === 'CSV_TOO_LARGE');
});
