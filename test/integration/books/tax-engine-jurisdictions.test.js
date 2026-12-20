import test from 'node:test';
import assert from 'node:assert/strict';
import { dateAfter } from '../../helpers/dates.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { calculateTaxBreakdown, createTaxEngine } from '../../../src/models/finance/tax.js';

test('International Tax Engine supports Australian GST/BAS, UK VAT, US Sales Tax, Custom Codes, and Settlement', (t) => {
  // Exact integer-cent tax breakdown helper
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 11000, rateBps: 1000, priceMode: 'inclusive' }), {
    netCents: 10000,
    taxCents: 1000,
    grossCents: 11000,
    rateBps: 1000,
    priceMode: 'inclusive',
  });
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 10000, rateBps: 1000, priceMode: 'exclusive' }), {
    netCents: 10000,
    taxCents: 1000,
    grossCents: 11000,
    rateBps: 1000,
    priceMode: 'exclusive',
  });
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 10000, rateBps: 825, priceMode: 'exclusive' }), {
    netCents: 10000,
    taxCents: 825,
    grossCents: 10825,
    rateBps: 825,
    priceMode: 'exclusive',
  });

  // 1. Australia (AU) — 10% GST + ATO BAS + Settlement
  {
    const db = createDatabase(':memory:', { seedDefaultAdmin: true });
    t.after(() => db.close());
    const ledger = createLedger(db);
    const auth = createAuth(db);
    const tax = createTaxEngine(db, ledger, { now: () => '2026-01-01T00:00:00.000Z' });
    const admin = auth.listUsers()[0];

    const cfg = tax.applyJurisdictionPreset(undefined, {
      jurisdiction: 'AU',
      enable: true,
      taxIdNumber: '12 345 678 901',
    });
    assert.equal(cfg.settings.isTaxRegistered, true);
    assert.equal(cfg.settings.jurisdiction, 'AU');
    assert.equal(cfg.settings.taxLabel, 'GST');
    assert.ok(cfg.settings.collectedAccountId);
    assert.ok(cfg.settings.paidAccountId);

    const accounts = ledger.listAccounts();
    const cash = accounts.find((a) => a.code === '1000');
    const sales = accounts.find((a) => a.code === '4000');
    const expense = accounts.find((a) => a.code === '5000');
    const equipment = ledger.createAccount({
      code: '1510',
      name: 'Equipment',
      type: 'asset',
      subtype: 'ppe',
    });

    const gstCode = cfg.codes.find((c) => c.code === 'GST');
    const gstFree = cfg.codes.find((c) => c.code === 'GST_FREE');
    const gstCap = cfg.codes.find((c) => c.code === 'GST_CAP');

    // Sale $550 inclusive -> $500 revenue + $50 GST Collected
    const saleRes = tax.createTaxedTransaction(
      undefined,
      {
        mode: 'income',
        entryDate: dateAfter(0),
        description: 'Consulting invoice',
        amountCents: 55000,
        categoryAccountId: sales.id,
        settlementAccountId: cash.id,
        taxCodeId: gstCode.id,
        priceMode: 'inclusive',
      },
      admin
    );
    assert.equal(saleRes.breakdown.netCents, 50000);
    assert.equal(saleRes.breakdown.taxCents, 5000);

    // GST-Free export sale $200
    tax.createTaxedTransaction(
      undefined,
      {
        mode: 'income',
        entryDate: dateAfter(1),
        description: 'Export consulting',
        amountCents: 20000,
        categoryAccountId: sales.id,
        settlementAccountId: cash.id,
        taxCodeId: gstFree.id,
        priceMode: 'inclusive',
      },
      admin
    );

    // Non-capital expense $110 inclusive -> $100 expense + $10 GST Paid
    tax.createTaxedTransaction(
      undefined,
      {
        mode: 'expense',
        entryDate: dateAfter(2),
        description: 'Office supplies',
        amountCents: 11000,
        categoryAccountId: expense.id,
        settlementAccountId: cash.id,
        taxCodeId: gstCode.id,
        priceMode: 'inclusive',
      },
      admin
    );

    // Capital purchase $220 inclusive -> $200 equipment + $20 GST Paid
    tax.createTaxedTransaction(
      undefined,
      {
        mode: 'expense',
        entryDate: dateAfter(3),
        description: 'Laptop stand & dock',
        amountCents: 22000,
        categoryAccountId: equipment.id,
        settlementAccountId: cash.id,
        taxCodeId: gstCap.id,
        priceMode: 'inclusive',
      },
      admin
    );

    // Generate Q1 AU BAS (Jul-Sep 2026)
    const bas = tax.generateTaxReturnReport(undefined, {
      startDate: dateAfter(0),
      endDate: dateAfter(3),
    });
    const boxMap = Object.fromEntries(bas.boxes.map((b) => [b.box, b.amountCents]));
    assert.equal(boxMap['G1'], 75000); // $550 + $200 total sales
    assert.equal(boxMap['G10'], 22000); // $220 capital purchases
    assert.equal(boxMap['G11'], 11000); // $110 non-capital purchases
    assert.equal(boxMap['1A'], 5000); // $50 GST collected
    assert.equal(boxMap['1B'], 3000); // $10 + $20 GST credits
    assert.equal(bas.summary.netTaxPayableCents, 2000); // $20 net payable to ATO

    // Post BAS settlement -> clears 2200 & 2210 to $0.00
    const { entry: settleEntry } = tax.postTaxSettlement(
      undefined,
      {
        startDate: dateAfter(0),
        endDate: dateAfter(3),
        settlementDate: dateAfter(5),
        bankAccountId: cash.id,
      },
      admin
    );
    assert.ok(settleEntry.id);
    const updatedAccounts = ledger.getSummary().accounts;
    const gstCollAcc = updatedAccounts.find((a) => a.id === cfg.settings.collectedAccountId);
    const gstPaidAcc = updatedAccounts.find((a) => a.id === cfg.settings.paidAccountId);
    assert.equal(gstCollAcc.balanceCents, 0);
    assert.equal(gstPaidAcc.balanceCents, 0);

    // Custom Tax Code (12.5% Luxury / Custom)
    const customCfg = tax.createTaxCode(undefined, {
      code: 'LUXURY',
      name: 'Luxury Levy',
      ratePercent: 12.5,
      appliesTo: 'sales',
      isRecoverable: false,
      reportCategory: 'standard',
    });
    const customCode = customCfg.codes.find((c) => c.code === 'LUXURY');
    assert.equal(customCode.rateBps, 1250);
    const customTx = tax.createTaxedTransaction(
      undefined,
      {
        mode: 'income',
        entryDate: dateAfter(4),
        description: 'Specialty item',
        amountCents: 10000,
        categoryAccountId: sales.id,
        settlementAccountId: cash.id,
        taxCodeId: customCode.id,
        priceMode: 'exclusive',
      },
      admin
    );
    assert.equal(customTx.breakdown.taxCents, 1250);
    assert.equal(customTx.breakdown.grossCents, 11250);
  }

  // 2. United Kingdom (GB) — 20% / 5% HMRC VAT Return
  {
    const db = createDatabase(':memory:', { seedDefaultAdmin: true });
    t.after(() => db.close());
    const ledger = createLedger(db);
    const auth = createAuth(db);
    const tax = createTaxEngine(db, ledger, { now: () => '2026-01-01T00:00:00.000Z' });
    const admin = auth.listUsers()[0];

    const cfg = tax.applyJurisdictionPreset(undefined, { jurisdiction: 'GB', enable: true });
    const accounts = ledger.listAccounts();
    const cash = accounts.find((a) => a.code === '1000');
    const sales = accounts.find((a) => a.code === '4000');
    const expense = accounts.find((a) => a.code === '5000');
    const vat20 = cfg.codes.find((c) => c.code === 'VAT20');
    const vat5 = cfg.codes.find((c) => c.code === 'VAT5');

    // £120 inclusive @ 20% -> £100 net + £20 VAT
    tax.createTaxedTransaction(
      undefined,
      {
        mode: 'income',
        entryDate: dateAfter(0),
        description: 'UK client invoice',
        amountCents: 12000,
        categoryAccountId: sales.id,
        settlementAccountId: cash.id,
        taxCodeId: vat20.id,
        priceMode: 'inclusive',
      },
      admin
    );
    // £105 inclusive @ 5% -> £100 net + £5 VAT
    tax.createTaxedTransaction(
      undefined,
      {
        mode: 'expense',
        entryDate: dateAfter(1),
        description: 'Domestic energy',
        amountCents: 10500,
        categoryAccountId: expense.id,
        settlementAccountId: cash.id,
        taxCodeId: vat5.id,
        priceMode: 'inclusive',
      },
      admin
    );

    const vatReturn = tax.generateTaxReturnReport(undefined, {
      startDate: dateAfter(0),
      endDate: dateAfter(1),
    });
    const boxMap = Object.fromEntries(vatReturn.boxes.map((b) => [b.box, b.amountCents]));
    assert.equal(boxMap['Box 1'], 2000);
    assert.equal(boxMap['Box 4'], 500);
    assert.equal(boxMap['Box 5'], 1500);
    assert.equal(boxMap['Box 6'], 10000);
    assert.equal(boxMap['Box 7'], 10000);
  }

  // 3. United States (US) — 8.25% Exclusive Non-Recoverable Sales Tax
  {
    const db = createDatabase(':memory:', { seedDefaultAdmin: true });
    t.after(() => db.close());
    const ledger = createLedger(db);
    const auth = createAuth(db);
    const tax = createTaxEngine(db, ledger, { now: () => '2026-01-01T00:00:00.000Z' });
    const admin = auth.listUsers()[0];

    const cfg = tax.applyJurisdictionPreset(undefined, { jurisdiction: 'US', enable: true });
    assert.equal(cfg.settings.defaultPriceMode, 'exclusive');
    const accounts = ledger.listAccounts();
    const cash = accounts.find((a) => a.code === '1000');
    const sales = accounts.find((a) => a.code === '4000');
    const expense = accounts.find((a) => a.code === '5000');
    const salesTax = cfg.codes.find((c) => c.code === 'SALES_TAX');

    // Retail sale $100 exclusive @ 8.25% -> $108.25 cash, $100 sales, $8.25 Sales Tax Payable
    const saleRes = tax.createTaxedTransaction(
      undefined,
      {
        mode: 'income',
        entryDate: dateAfter(0),
        description: 'Retail order',
        amountCents: 10000,
        categoryAccountId: sales.id,
        settlementAccountId: cash.id,
        taxCodeId: salesTax.id,
        priceMode: 'exclusive',
      },
      admin
    );
    assert.equal(saleRes.breakdown.taxCents, 825);
    assert.equal(saleRes.entry.lines.length, 3);

    // Purchase $100 exclusive with non-recoverable US Use/Sales Tax -> full $108.25 stays in expense (no clearing split)
    const usPurchCfg = tax.createTaxCode(undefined, {
      code: 'US_PURCH_TAX',
      name: 'Non-Recoverable Purchase Sales Tax',
      ratePercent: 8.25,
      appliesTo: 'purchases',
      isRecoverable: false,
      reportCategory: 'standard',
    });
    const usPurchTax = usPurchCfg.codes.find((c) => c.code === 'US_PURCH_TAX');
    const expRes = tax.createTaxedTransaction(
      undefined,
      {
        mode: 'expense',
        entryDate: dateAfter(1),
        description: 'Store supplies',
        amountCents: 10000,
        categoryAccountId: expense.id,
        settlementAccountId: cash.id,
        taxCodeId: usPurchTax.id,
        priceMode: 'exclusive',
      },
      admin
    );
    assert.equal(expRes.entry.lines.length, 2);
    assert.equal(expRes.entry.lines[0].debitCents, 10825);

    const usReport = tax.generateTaxReturnReport(undefined, {
      startDate: dateAfter(0),
      endDate: dateAfter(1),
    });
    assert.equal(usReport.summary.taxCollectedCents, 825);
    assert.equal(usReport.summary.taxPaidCents, 0);
    assert.equal(usReport.summary.netTaxPayableCents, 825);
  }
});


test('Wave 0.5 tax: inclusive/exclusive half-cent boundaries use deterministic cent rounding', (t) => {
  // Exclusive: 5 cents × 10% = exactly 0.5 cent, rounded up to 1 cent.
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 5, rateBps: 1000, priceMode: 'exclusive' }), {
    netCents: 5,
    taxCents: 1,
    grossCents: 6,
    rateBps: 1000,
    priceMode: 'exclusive',
  });
  // Inclusive: 5 × 10 / 110 = 0.4545... cent, rounded to 0; 55 cents yields exactly 5 GST cents.
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 5, rateBps: 1000, priceMode: 'inclusive' }), {
    netCents: 5,
    taxCents: 0,
    grossCents: 5,
    rateBps: 1000,
    priceMode: 'inclusive',
  });
  assert.deepEqual(calculateTaxBreakdown({ amountCents: 55, rateBps: 1000, priceMode: 'inclusive' }), {
    netCents: 50,
    taxCents: 5,
    grossCents: 55,
    rateBps: 1000,
    priceMode: 'inclusive',
  });
  // A second exact half-cent exclusive case proves ties round away from zero for positive amounts.
  assert.equal(calculateTaxBreakdown({ amountCents: 55, rateBps: 1000, priceMode: 'exclusive' }).taxCents, 6);
});
