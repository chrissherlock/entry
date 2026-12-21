import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { extractTextFromReceiptBuffer, reconstructVisualRows } from '../../../src/models/ocr/ocr.js';
import { parseReceiptOcr } from '../../../src/models/ocr/receipt-parser.js';

function buildSyntheticColesReceiptPdf() {
  const receiptLines = [
    'COLES SUPERMARKETS',
    'Receipt #: CL-5510',
    'Date: 29/11/2026',
    'Hass Avocados 2pk        6.00',
    'A2 Full Cream Milk 2L    5.20',
    'TOTAL                   11.20',
  ];
  let contentStream = 'BT\n/F1 12 Tf\n';
  receiptLines.forEach((line, idx) => {
    const y = 740 - idx * 20;
    const escaped = line.replace(/([()\\])/g, '\\$1');
    contentStream += `1 0 0 1 50 ${y} Tm (${escaped}) Tj\n`;
  });
  contentStream += 'ET\n';

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function renderPdfToPngBuffer(pdfBuffer) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ocr-png-'));
  try {
    const pdfPath = path.join(tmpDir, 'receipt.pdf');
    const outPrefix = path.join(tmpDir, 'page');
    fs.writeFileSync(pdfPath, pdfBuffer);
    execFileSync('pdftoppm', ['-png', '-r', '250', '-singlefile', pdfPath, outPrefix], {
      timeout: 20000,
    });
    return fs.readFileSync(`${outPrefix}.png`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function createGroceryTestLedger(t) {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);
  const groceries = ledger.createAccount({ code: '5100', name: 'Groceries', type: 'expense' });
  const fruitVeg = ledger.createAccount({
    code: '5101',
    name: 'Fruit & Veg',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const dairy = ledger.createAccount({
    code: '5102',
    name: 'Dairy',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  return { ledger, fruitVeg, dairy };
}

test('receipt OCR parser extracts merchant, date, receipt number, itemized goods, and categorizes into sub-accounts and history', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const groceries = ledger.createAccount({ code: '5100', name: 'Groceries', type: 'expense' });
  const fruitVeg = ledger.createAccount({
    code: '5101',
    name: 'Fruit & Veg',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const dairy = ledger.createAccount({
    code: '5102',
    name: 'Dairy',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const sweets = ledger.createAccount({
    code: '5103',
    name: 'Sweets & Snacks',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const bakery = ledger.createAccount({
    code: '5104',
    name: 'Bakery',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const hardware = ledger.createAccount({ code: '5200', name: 'Home & Hardware', type: 'expense' });
  const customFerments = ledger.createAccount({
    code: '5105',
    name: 'Health Tonics',
    type: 'expense',
    parentAccountId: groceries.id,
  });

  // Record a past itemized purchase so ledger history learns a custom item -> sub-account mapping
  ledger.createItemizedExpense(
    {
      entryDate: '2026-05-01',
      merchant: 'Woolworths',
      description: 'Previous shop',
      paidFromAccountId: checking.id,
      items: [
        {
          itemName: 'Zingy Kefir Shot',
          accountId: customFerments.id,
          quantity: 1,
          unitPrice: '5.50',
        },
      ],
    },
    undefined,
    admin
  );

  const accounts = ledger.listAccounts();
  const history = ledger.getCategorizationHistory();

  // 1. Realistic Australian supermarket receipt with weighted multi-line produce, dairy, sweets, inline qty, and member saving
  const woolworthsText = [
    'TAX INVOICE',
    'WOOLWORTHS SUPERMARKETS',
    'ABN 88 000 014 675',
    '123 George St Sydney NSW 2000',
    'Receipt #: WW-90421',
    'Date: 04/07/2026 14:32',
    'BANANAS CAVENDISH',
    '  1.250 kg @ $4.00/kg     5.00',
    'FULL CREAM MILK 2L       $3.40',
    'TIM TAM ORIGINAL 200G     4.50 *',
    '2 x Sourdough Loaf       11.00',
    'ZINGY KEFIR SHOT          5.50',
    'MEMBER SAVING            -1.50',
    'SUBTOTAL                 27.90',
    'GST INCLUDED IN TOTAL     0.41',
    'TOTAL AUD                27.90',
    'EFTPOS DEBIT             27.90',
    'APPROVED',
  ].join('\n');

  const parsedAu = parseReceiptOcr({
    rawText: woolworthsText,
    accounts,
    history,
    dateFormat: 'DMY',
  });

  assert.equal(parsedAu.merchant, 'Woolworths');
  assert.equal(parsedAu.receiptDate, '2026-07-04'); // DMY -> 4 July 2026
  assert.equal(parsedAu.receiptNumber, 'WW-90421');
  assert.equal(parsedAu.detectedTotalCents, 2790);
  assert.equal(parsedAu.itemsSumCents, 2790);
  assert.equal(parsedAu.totalMatches, true);
  assert.equal(parsedAu.items.length, 6);

  // Verify itemization & automatic hierarchical sub-account classification
  const bananas = parsedAu.items[0];
  assert.match(bananas.itemName, /Bananas Cavendish/i);
  assert.equal(bananas.quantity, 1.25);
  assert.equal(bananas.unitPriceCents, 400);
  assert.equal(bananas.lineTotalCents, 500);
  assert.equal(bananas.suggestedAccountId, fruitVeg.id);

  const milk = parsedAu.items[1];
  assert.equal(milk.lineTotalCents, 340);
  assert.equal(milk.suggestedAccountId, dairy.id);

  const timtam = parsedAu.items[2];
  assert.equal(timtam.lineTotalCents, 450);
  assert.equal(timtam.suggestedAccountId, sweets.id);

  const bread = parsedAu.items[3];
  assert.equal(bread.itemName, 'Sourdough Loaf');
  assert.equal(bread.quantity, 2);
  assert.equal(bread.unitPriceCents, 550);
  assert.equal(bread.suggestedAccountId, bakery.id);

  // Learned from user's own past receipt history!
  const kefir = parsedAu.items[4];
  assert.equal(kefir.suggestedAccountId, customFerments.id);
  assert.match(kefir.matchReason, /past receipts/i);

  // Negative discount line preserved
  const discount = parsedAu.items[5];
  assert.equal(discount.lineTotalCents, -150);

  // 2. MDY date preference resolves ambiguous 04/07/2026 as April 7
  const parsedUs = parseReceiptOcr({
    rawText: woolworthsText,
    accounts,
    history,
    dateFormat: 'MDY',
  });
  assert.equal(parsedUs.receiptDate, '2026-04-07');

  // 3. Hardware store merchant categorization & independent local merchant header heuristic
  const bunningsParsed = parseReceiptOcr({
    rawText: [
      'TAX INVOICE',
      'BUNNINGS WAREHOUSE',
      '29 Nov 2026',
      'EXP 08/28',
      'Dulux Wash & Wear 4L    78.00',
      'TOTAL                   78.00',
    ].join('\n'),
    accounts,
    dateFormat: 'DMY',
  });
  assert.equal(bunningsParsed.merchant, 'Bunnings');
  assert.equal(bunningsParsed.receiptDate, '2026-11-29');
  assert.equal(bunningsParsed.merchantSuggestedAccountId, hardware.id);
  assert.equal(bunningsParsed.items[0].suggestedAccountId, hardware.id);

  // 4. 2D bounding-box visual row reconstruction pairs slightly misaligned item name + price
  const rows = reconstructVisualRows([
    { text: 'ORGANIC APPLES', x: 0.05, y: 0.20, width: 0.4, height: 0.03, page: 1, confidence: 0.98 },
    { text: '$6.20', x: 0.78, y: 0.205, width: 0.14, height: 0.03, page: 1, confidence: 0.99 },
    { text: 'GREEK YOGHURT', x: 0.05, y: 0.26, width: 0.38, height: 0.03, page: 1, confidence: 0.97 },
    { text: '$5.80', x: 0.78, y: 0.258, width: 0.14, height: 0.03, page: 1, confidence: 0.99 },
  ]);
  assert.equal(rows.length, 2);
  assert.match(rows[0].text, /^ORGANIC APPLES\s+\$6\.20$/);
  assert.match(rows[1].text, /^GREEK YOGHURT\s+\$5\.80$/);
});

test('PDF text-layer extraction reads a real PDF receipt and parses items accurately', async (t) => {
  const { ledger, fruitVeg, dairy } = createGroceryTestLedger(t);
  const pdfBuffer = buildSyntheticColesReceiptPdf();
  const ocr = await extractTextFromReceiptBuffer({
    buffer: pdfBuffer,
    mimeType: 'application/pdf',
    engine: 'pdftotext',
  });
  assert.equal(ocr.engine, 'pdftotext');
  assert.match(ocr.rawText, /COLES SUPERMARKETS/i);

  const parsed = parseReceiptOcr({
    rawText: ocr.rawText,
    rows: ocr.rows,
    accounts: ledger.listAccounts(),
    dateFormat: 'DMY',
  });

  assert.equal(parsed.merchant, 'Coles');
  assert.equal(parsed.receiptDate, '2026-11-29');
  assert.equal(parsed.receiptNumber, 'CL-5510');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].suggestedAccountId, fruitVeg.id);
  assert.equal(parsed.items[1].suggestedAccountId, dairy.id);
  assert.equal(parsed.totalMatches, true);
  assert.equal(parsed.detectedTotalCents, 1120);
});

test('Tesseract OCR extracts a raster PNG receipt image and parses items accurately', async (t) => {
  const { ledger, fruitVeg, dairy } = createGroceryTestLedger(t);
  const pngBuffer = renderPdfToPngBuffer(buildSyntheticColesReceiptPdf());

  const ocr = await extractTextFromReceiptBuffer({
    buffer: pngBuffer,
    mimeType: 'image/png',
    engine: 'tesseract',
  });
  assert.equal(ocr.engine, 'tesseract');
  assert.equal(ocr.engineLabel, 'Tesseract OCR');
  assert.equal(ocr.pages, 1);
  assert.ok(ocr.averageConfidence > 0.7, `Expected averageConfidence > 0.7, got ${ocr.averageConfidence}`);
  assert.match(ocr.rawText, /COLES SUPERMARKETS/i);

  const parsed = parseReceiptOcr({
    rawText: ocr.rawText,
    rows: ocr.rows,
    accounts: ledger.listAccounts(),
    dateFormat: 'DMY',
  });

  assert.equal(parsed.merchant, 'Coles');
  assert.equal(parsed.receiptDate, '2026-11-29');
  assert.equal(parsed.receiptNumber, 'CL-5510');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].suggestedAccountId, fruitVeg.id);
  assert.equal(parsed.items[1].suggestedAccountId, dairy.id);
  assert.equal(parsed.totalMatches, true);
  assert.equal(parsed.detectedTotalCents, 1120);
});

test('Tesseract OCR rasterizes a PDF via pdftoppm and parses items accurately', async (t) => {
  const { ledger, fruitVeg, dairy } = createGroceryTestLedger(t);
  const pdfBuffer = buildSyntheticColesReceiptPdf();

  const ocr = await extractTextFromReceiptBuffer({
    buffer: pdfBuffer,
    mimeType: 'application/pdf',
    engine: 'tesseract',
  });
  assert.equal(ocr.engine, 'tesseract');
  assert.equal(ocr.engineLabel, 'Tesseract OCR');
  assert.equal(ocr.pages, 1);
  assert.ok(ocr.averageConfidence > 0.7, `Expected averageConfidence > 0.7, got ${ocr.averageConfidence}`);
  assert.match(ocr.rawText, /COLES SUPERMARKETS/i);

  const parsed = parseReceiptOcr({
    rawText: ocr.rawText,
    rows: ocr.rows,
    accounts: ledger.listAccounts(),
    dateFormat: 'DMY',
  });

  assert.equal(parsed.merchant, 'Coles');
  assert.equal(parsed.receiptDate, '2026-11-29');
  assert.equal(parsed.receiptNumber, 'CL-5510');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].suggestedAccountId, fruitVeg.id);
  assert.equal(parsed.items[1].suggestedAccountId, dairy.id);
  assert.equal(parsed.totalMatches, true);
  assert.equal(parsed.detectedTotalCents, 1120);
});
