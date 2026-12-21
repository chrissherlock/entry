import test from 'node:test';
import assert from 'node:assert/strict';
import { dateAfter } from '../../helpers/dates.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createTaxEngine } from '../../../src/models/finance/tax.js';
import {
  computeBasWorksheet,
  lodgeBasSnapshot,
  listBasSnapshots,
  recordBasAdjustment,
  listBasAdjustments,
} from '../../../src/models/finance/bas-snapshots.js';

test('Cash-Basis vs. Accrual BAS Worksheet & Immutable SHA-256 Lodged BAS Snapshots', () => {
  const periodStart = dateAfter(0);
  const periodEnd = dateAfter(0);
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const taxSvc = createTaxEngine(db, ledger, { now: () => '2026-01-01T00:00:00.000Z' });
    taxSvc.applyJurisdictionPreset(1, { jurisdiction: 'AU' });
    const cfg = taxSvc.getTaxConfig(1);
    const gstSale = cfg.codes.find((c) => c.code === 'GST');
    const accounts = ledger.listAccounts(1);
    const cashAcc = accounts.find((a) => a.type === 'asset');
    const revAcc = accounts.find((a) => a.type === 'income');

    taxSvc.createTaxedTransaction(
      1,
      {
        entryDate: periodStart,
        description: 'Cash consulting sale',
        counterpartyAccountId: cashAcc.id,
        categoryAccountId: revAcc.id,
        taxCodeId: gstSale.id,
        amount: 1100,
        priceMode: 'inclusive',
        kind: 'income',
      },
      null
    );

    const cashWs = computeBasWorksheet(db, taxSvc, 1, {
      startDate: periodStart,
      endDate: periodEnd,
      basis: 'CASH',
    });
    assert.equal(cashWs.basis, 'CASH');
    assert.equal(cashWs.label1aGstCollectedCents, 10_000);
    assert.equal(cashWs.netGstPayableCents, 10_000);

    // Lodge & freeze immutable snapshot
    const snap = lodgeBasSnapshot(db, taxSvc, 1, {
      startDate: periodStart,
      endDate: periodEnd,
      basis: 'CASH',
      actor: { username: 'chris' },
    });
    assert.equal(snap.hashValid, true);
    assert.equal(snap.snapshotHash.length, 64);

    // SQLite immutability triggers must block out-of-band UPDATE and DELETE
    assert.throws(
      () => db.prepare('UPDATE bas_lodged_snapshots SET net_gst_payable_cents = 0 WHERE id = ?').run(snap.id),
      /immutable/i
    );
    assert.throws(
      () => db.prepare('DELETE FROM bas_lodged_snapshots WHERE id = ?').run(snap.id),
      /cannot be deleted/i
    );

    // Record a post-lodgement adjustment without mutating the snapshot
    const adj = recordBasAdjustment(
      db,
      1,
      snap.id,
      {
        sourceTransactionId: 'JE-999',
        adjustmentPeriodStart: dateAfter(1),
        adjustmentPeriodEnd: dateAfter(90),
        delta1aCents: 2_500,
        delta1bCents: 500,
        reason: 'Late supplier invoice discovered after Q1 lodgement',
      },
      { username: 'chris' }
    );
    assert.equal(adj.netDeltaPayableCents, 2_000);
    assert.equal(adj.mutatesLodgedSnapshot, false);

    // Verify the persisted adjustment retains the complete audit/provenance fields,
    // not merely the derived net amount and row count.
    assert.equal(adj.originalSnapshotHash, snap.snapshotHash);
    assert.equal(adj.sourceTransactionId, 'JE-999');
    assert.equal(adj.delta1aCents, 2_500);
    assert.equal(adj.delta1bCents, 500);
    assert.equal(adj.actorId, 'chris');
    assert.equal(adj.reason, 'Late supplier invoice discovered after Q1 lodgement');

    const snaps = listBasSnapshots(db, 1);
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].adjustmentCount, 1);
    assert.equal(snaps[0].hashValid, true);
    const storedAdjustments = listBasAdjustments(db, 1, snap.id);
    assert.equal(storedAdjustments.length, 1);
    assert.equal(storedAdjustments[0].originalSnapshotHash, snap.snapshotHash);
    assert.equal(storedAdjustments[0].sourceTransactionId, 'JE-999');
    assert.equal(storedAdjustments[0].delta1aCents, 2_500);
    assert.equal(storedAdjustments[0].delta1bCents, 500);
    assert.equal(storedAdjustments[0].actorId, 'chris');
    assert.equal(storedAdjustments[0].reason, 'Late supplier invoice discovered after Q1 lodgement');
  } finally {
    db?.close();
  }
});
