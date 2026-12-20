import test from 'node:test';
import assert from 'node:assert/strict';
import { dateAfter } from '../../helpers/dates.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createTaxEngine } from '../../../src/models/finance/tax.js';

const FIXED_TAX_NOW = () => '2026-01-01T00:00:00.000Z';

function buildTaxSystem(db) {
  const ledger = createLedger(db);
  const tax = createTaxEngine(db, ledger, { now: FIXED_TAX_NOW });
  return { ledger, tax };
}

function setupLedgerAccounts(ledger) {
  const accounts = ledger.listAccounts(1);
  const cash = accounts.find((a) => a.type === 'asset');
  const revenue = accounts.find((a) => a.type === 'income');
  const expense = accounts.find((a) => a.type === 'expense');
  return { cash, revenue, expense };
}

test('#15 Tax Presets AU GST/BAS: inclusive/exclusive calculation, rounding, reversal, and BAS period totals', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const { ledger, tax } = buildTaxSystem(db);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };
    const { cash, revenue, expense } = setupLedgerAccounts(ledger);

    tax.applyJurisdictionPreset(1, { jurisdiction: 'AU' }, admin);
    const codes = tax.listTaxCodes(1);
    const gst = codes.find((c) => c.code === 'GST');
    assert.ok(gst && gst.rateBps === 1000);

    // AU-01: $110.00 GST-inclusive sale -> $100.00 net + $10.00 GST collected
    const sale1 = tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(0),
        description: 'AU-01 Taxable Sale',
        taxCodeId: gst.id,
        priceMode: 'inclusive',
        amount: '110.00',
        primaryAccountId: revenue.id,
        counterpartyAccountId: cash.id,
      },
      admin
    );
    assert.equal(sale1.breakdown.netCents, 10000);
    assert.equal(sale1.breakdown.taxCents, 1000);
    assert.equal(sale1.breakdown.grossCents, 11000);
    const saleTaxLine = db.prepare(
      'SELECT tax_code_version_id AS versionId, tax_rate_bps AS rateBps, tax_applies_to AS appliesTo, tax_is_recoverable AS isRecoverable, tax_report_category AS reportCategory FROM journal_lines WHERE entry_id = ? AND account_id = ?'
    ).get(sale1.entry.id, tax.getTaxConfig(1).settings.collectedAccountId);
    assert.ok(Number(saleTaxLine?.versionId) > 0, 'Tax control-account journal line must retain the effective tax-code version');
    assert.equal(Number(saleTaxLine.rateBps), 1000);
    assert.equal(saleTaxLine.appliesTo, 'both');
    assert.equal(Number(saleTaxLine.isRecoverable), 1);
    assert.equal(saleTaxLine.reportCategory, 'standard');

    // AU-02: $250.00 GST-exclusive purchase -> $250.00 net + $25.00 GST paid
    const purch1 = tax.createTaxedTransaction(
      1,
      {
        kind: 'expense',
        entryDate: dateAfter(1),
        description: 'AU-02 Taxable Purchase',
        taxCodeId: gst.id,
        priceMode: 'exclusive',
        amount: '250.00',
        primaryAccountId: expense.id,
        counterpartyAccountId: cash.id,
      },
      admin
    );
    assert.equal(purch1.breakdown.netCents, 25000);
    assert.equal(purch1.breakdown.taxCents, 2500);
    assert.equal(purch1.breakdown.grossCents, 27500);

    // AU-03: Rounding on $10.00 inclusive (10/110 = 0.9090 -> $0.91 GST) then voided -> net 0
    const saleRound = tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(2),
        description: 'AU-03 Rounding & Reversal',
        taxCodeId: gst.id,
        priceMode: 'inclusive',
        amount: '10.00',
        primaryAccountId: revenue.id,
        counterpartyAccountId: cash.id,
      },
      admin
    );
    assert.equal(saleRound.breakdown.taxCents, 91);
    assert.equal(saleRound.breakdown.netCents, 909);
    ledger.voidJournalEntry(saleRound.entry.id, 'Refunded sale', 1, admin, {
      reversalDate: dateAfter(3),
    });

    // Q1 BAS report: Collected = $10.00 (1000), Paid = $25.00 (2500), Net = -$15.00 refund (-1500)
    const bas = tax.generateTaxReturnReport(1, { startDate: dateAfter(0), endDate: dateAfter(3) });
    assert.equal(bas.summary.taxCollectedCents, 1000);
    assert.equal(bas.summary.taxPaidCents, 2500);
    assert.equal(bas.summary.netTaxPayableCents, -1500);
  } finally {
    db.close();
  }
});

test('#15 Tax Presets UK VAT & US Sales Tax: dated vectors and effective-date rate-change immutability', () => {
  let dbUk = null;
  let dbUs = null;
  try {
    dbUk = createDatabase(':memory:', { seedDefaultAdmin: true });
    dbUs = createDatabase(':memory:', { seedDefaultAdmin: true });
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };

    // UK VAT (20% inclusive + 5% exclusive)
    const uk = buildTaxSystem(dbUk);
    const ukAcc = setupLedgerAccounts(uk.ledger);
    uk.tax.applyJurisdictionPreset(1, { jurisdiction: 'GB' }, admin);
    const ukCodes = uk.tax.listTaxCodes(1);
    const std20 = ukCodes.find((c) => c.rateBps === 2000);
    const red5 = ukCodes.find((c) => c.rateBps === 500);
    assert.ok(std20 && red5);

    const ukSale1 = uk.tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(0),
        description: 'UK-01 Standard 20% inclusive',
        taxCodeId: std20.id,
        priceMode: 'inclusive',
        amount: '120.00',
        primaryAccountId: ukAcc.revenue.id,
        counterpartyAccountId: ukAcc.cash.id,
      },
      admin
    );
    assert.equal(ukSale1.breakdown.netCents, 10000);
    assert.equal(ukSale1.breakdown.taxCents, 2000);

    const ukSale2 = uk.tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(1),
        description: 'UK-02 Reduced 5% exclusive',
        taxCodeId: red5.id,
        priceMode: 'exclusive',
        amount: '200.00',
        primaryAccountId: ukAcc.revenue.id,
        counterpartyAccountId: ukAcc.cash.id,
      },
      admin
    );
    assert.equal(ukSale2.breakdown.taxCents, 1000);
    assert.equal(ukSale2.breakdown.grossCents, 21000);

    // US Sales Tax (8.25% exclusive) + EFF-01 rate-change immutability
    const us = buildTaxSystem(dbUs);
    const usAcc = setupLedgerAccounts(us.ledger);
    us.tax.applyJurisdictionPreset(1, { jurisdiction: 'US' }, admin);
    const createdCfg = us.tax.createTaxCode(
      1,
      {
        code: 'TX825',
        name: 'Texas Sales Tax 8.25%',
        ratePercent: 8.25,
        appliesTo: 'sales',
        isRecoverable: false,
      },
      admin
    );
    const stateCode = createdCfg.codes.find((c) => c.code === 'TX825');
    assert.ok(stateCode && stateCode.rateBps === 825);
    assert.equal(us.tax.getTaxCodeVersion(1, 'TX825', dateAfter(-1)), null,
      'A newly configured tax code must not be treated as historically effective before its first version');
    assert.equal(us.tax.getTaxConfig(1, dateAfter(-1)).codes.find((code) => code.code === 'TX825').isActive, false,
      'Tax configuration must not fall back to the mutable current policy before the first effective version');
    assert.equal(us.tax.getTaxCodeVersion(1, 'TX825', dateAfter(0)).rateBps, 825);

    const usQ1 = us.tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(0),
        description: 'US-01 Q1 sale at 8.25%',
        taxCodeId: stateCode.id,
        priceMode: 'exclusive',
        amount: '100.00',
        primaryAccountId: usAcc.revenue.id,
        counterpartyAccountId: usAcc.cash.id,
      },
      admin
    );
    assert.equal(usQ1.breakdown.taxCents, 825);
    assert.equal(usQ1.taxCode.rateBps, 825, 'Transaction result must report the effective historical rate it actually applied');

    // Update rate for Q2 to 10.00%
    us.tax.updateTaxCode(1, stateCode.id, { ratePercent: 10 }, admin);
    const taxHistory = us.tax.listTaxCodeVersions(1, stateCode.id);
    assert.equal(taxHistory.length, 2);
    assert.equal(taxHistory[0].effectiveFrom, dateAfter(1));
    assert.equal(taxHistory[0].rateBps, 1000);
    assert.equal(us.tax.getTaxCodeVersion(1, 'TX825', dateAfter(0)).rateBps, 825);
    assert.equal(us.tax.getTaxCodeVersion(1, 'TX825', dateAfter(1)).rateBps, 1000);
    assert.equal(us.tax.getTaxConfig(1, dateAfter(0)).codes.find((code) => code.code === 'TX825').rateBps, 825);
    assert.equal(us.tax.getTaxConfig(1, dateAfter(1)).codes.find((code) => code.code === 'TX825').rateBps, 1000);
    assert.equal(taxHistory[1].effectiveFrom, dateAfter(0));
    assert.equal(taxHistory[1].rateBps, 825);
    assert.throws(
      () => dbUs.prepare('DELETE FROM tax_code_versions WHERE id = ?').run(taxHistory[1].versionId),
      /immutable/i
    );
    assert.throws(
      () => dbUs.prepare('UPDATE tax_code_versions SET rate_bps = 1 WHERE id = ?').run(taxHistory[1].versionId),
      /immutable/i
    );

    const usQ2 = us.tax.createTaxedTransaction(
      1,
      {
        kind: 'income',
        entryDate: dateAfter(2),
        description: 'EFF-01 Q2 sale at 10.00%',
        taxCodeId: stateCode.id,
        priceMode: 'exclusive',
        amount: '100.00',
        primaryAccountId: usAcc.revenue.id,
        counterpartyAccountId: usAcc.cash.id,
      },
      admin
    );
    assert.equal(usQ2.breakdown.taxCents, 1000);

    // Historical Q1 return MUST still reflect original 8.25% ($8.25), NOT 10.00%
    const q1Report = us.tax.generateTaxReturnReport(1, { startDate: dateAfter(0), endDate: dateAfter(0) });
    const q2Report = us.tax.generateTaxReturnReport(1, { startDate: dateAfter(1), endDate: dateAfter(2) });
    assert.equal(q1Report.summary.taxCollectedCents, 825);
    assert.equal(q2Report.summary.taxCollectedCents, 1000);
  } finally {
    try {
      dbUk?.close();
    } finally {
      dbUs?.close();
    }
  }
});
