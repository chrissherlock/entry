import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTesseractTsv, reconstructVisualRows } from '../../../src/models/ocr/ocr.js';
import { parseReceiptOcr } from '../../../src/models/ocr/receipt-parser.js';

const TSV_HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';

test('parseTesseractTsv handles empty, header-only, and malformed inputs safely', () => {
  assert.deepEqual(parseTesseractTsv(''), []);
  assert.deepEqual(parseTesseractTsv(null), []);
  assert.deepEqual(parseTesseractTsv(TSV_HEADER), []);
  assert.deepEqual(
    parseTesseractTsv([
      TSV_HEADER,
      '1\t1\t0\t0\t0\t0\t0\t0\t1000\t2000\t-1\t',
      'short\trow',
      '4\t1\t1\t1\t1\t0\t50\t100\t200\t30\t-1\tignored-line-level',
      '5\t1\t1\t1\t1\t1\t50\t100\t200\t30\t-1\tnegative-conf-ignored',
      '5\t1\t1\t1\t1\t2\t50\t100\t200\t30\t92\t   ',
    ].join('\n')),
    []
  );
});

test('parseTesseractTsv normalizes coordinates against page dimensions, clamps confidence, and preserves page index', () => {
  const tsv = [
    TSV_HEADER,
    '1\t1\t0\t0\t0\t0\t0\t0\t2000\t1000\t-1\t',
    '5\t1\t1\t1\t1\t1\t200\t100\t400\t50\t96.5\tCOLES',
    '5\t1\t1\t1\t1\t2\t1500\t100\t200\t50\t120\t11.20',
  ].join('\n');

  const observations = parseTesseractTsv(tsv, 2);
  assert.equal(observations.length, 2);
  assert.deepEqual(observations[0], {
    text: 'COLES',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.05,
    confidence: 0.965,
    page: 2,
  });
  assert.deepEqual(observations[1], {
    text: '11.20',
    x: 0.75,
    y: 0.1,
    width: 0.1,
    height: 0.05,
    confidence: 1,
    page: 2,
  });
});

test('parseTesseractTsv -> reconstructVisualRows -> parseReceiptOcr preserves wide price columns and multi-page order', () => {
  const page1Tsv = [
    TSV_HEADER,
    '1\t1\t0\t0\t0\t0\t0\t0\t1000\t1000\t-1\t',
    '5\t1\t1\t1\t1\t1\t80\t100\t120\t22\t96\tCOLES',
    '5\t1\t1\t1\t1\t2\t210\t100\t240\t22\t95\tSUPERMARKETS',
    '5\t1\t1\t1\t2\t1\t80\t160\t100\t22\t94\tReceipt',
    '5\t1\t1\t1\t2\t2\t190\t160\t20\t22\t94\t#:',
    '5\t1\t1\t1\t2\t3\t220\t160\t120\t22\t95\tCL-8821',
    '5\t1\t1\t1\t3\t1\t80\t220\t70\t22\t96\tDate:',
    '5\t1\t1\t1\t3\t2\t160\t220\t150\t22\t96\t29/11/2026',
    '5\t1\t1\t1\t4\t1\t80\t300\t70\t22\t93\tHass',
    '5\t1\t1\t1\t4\t2\t160\t300\t140\t22\t92\tAvocados',
    '5\t1\t1\t1\t4\t3\t310\t300\t50\t22\t91\t2pk',
    '5\t1\t1\t1\t4\t4\t760\t300\t80\t22\t97\t6.00',
  ].join('\n');

  const page2Tsv = [
    TSV_HEADER,
    '1\t2\t0\t0\t0\t0\t0\t0\t1000\t1000\t-1\t',
    '5\t2\t1\t1\t1\t1\t80\t100\t40\t22\t95\tA2',
    '5\t2\t1\t1\t1\t2\t130\t100\t110\t22\t94\tMilk',
    '5\t2\t1\t1\t1\t3\t250\t100\t40\t22\t94\t2L',
    '5\t2\t1\t1\t1\t4\t760\t100\t80\t22\t98\t5.20',
    '5\t2\t1\t1\t2\t1\t80\t180\t100\t22\t99\tTOTAL',
    '5\t2\t1\t1\t2\t2\t750\t180\t90\t22\t99\t11.20',
  ].join('\n');

  const obs = [...parseTesseractTsv(page1Tsv, 1), ...parseTesseractTsv(page2Tsv, 2)];
  const rows = reconstructVisualRows(obs);
  assert.deepEqual(rows.map((r) => r.page), [1, 1, 1, 1, 2, 2]);
  assert.match(rows[3].text, /Hass Avocados 2pk\s{4}6\.00/);
  assert.match(rows[4].text, /A2 Milk 2L\s{4}5\.20/);

  const parsed = parseReceiptOcr({
    rawText: rows.map((r) => r.text).join('\n'),
    rows,
    accounts: [],
    dateFormat: 'DMY',
  });
  assert.equal(parsed.merchant, 'Coles');
  assert.equal(parsed.receiptDate, '2026-11-29');
  assert.equal(parsed.receiptNumber, 'CL-8821');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.detectedTotalCents, 1120);
  assert.equal(parsed.totalMatches, true);
});
