import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { seedModuleControlAccounts } from '../../../src/models/ledger/control-accounts.js';

test('LEASE_NOVATED_OPENING_RECORDED posts exact opening balances to Lease control accounts and Opening Balance Equity', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const ledgerId = ledger.listLedgers()[0].id;
    seedModuleControlAccounts(db, ledgerId, 'entry.lease', { createMissing: true });
    const accounts = ledger.listAccounts(ledgerId);
    const leaseAssets = accounts.filter((account) =>
      account.type === 'asset' && account.isControlAccount && account.ownerModuleKey === 'entry.lease' && account.isActive
    );
    const openingEquity = accounts.find((account) =>
      account.type === 'equity' && !account.isControlAccount && account.isActive
    );
    assert.ok(leaseAssets.length >= 2, 'Lease control-account seed must provide distinct asset accounts');
    assert.ok(openingEquity, 'the default ledger must have a non-control equity account');
    const [residualAccount, poolAccount] = leaseAssets;

    const events = createLedgerEventsService(db, ledger);
    const event = {
      idempotencyKey: 'novated-opening-profile-42-deed-7-2026-12-01',
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      verifiedModuleProducer: true,
      entityId: 'default',
      ledgerId,
      effectiveDate: '2026-12-01',
      externalRef: 'NOV-OPEN-42-7',
      description: 'Mid-term Novated opening balances',
      payload: {
        openingResidualSavingsCents: 125050,
        openingPackagingPoolCents: 87525,
        residualSavingsAccountId: residualAccount.id,
        packagingPoolAccountId: poolAccount.id,
        openingBalanceEquityAccountId: openingEquity.id,
      },
    };
    const posted = events.processLedgerEvent(event);
    assert.equal(posted.status, 'posted');
    assert.ok(posted.journalEntryId > 0);

    const lines = db.prepare(
      'SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ? ORDER BY id'
    ).all(posted.journalEntryId);
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.map((line) => Number(line.account_id)), [
      residualAccount.id, poolAccount.id, openingEquity.id,
    ]);
    assert.equal(Number(lines[0].debit), 1250.50);
    assert.equal(Number(lines[1].debit), 875.25);
    assert.equal(Number(lines[2].credit), 2125.75);
    assert.equal(lines.reduce((sum, line) => sum + Math.round(Number(line.debit) * 100), 0), 212575);
    assert.equal(lines.reduce((sum, line) => sum + Math.round(Number(line.credit) * 100), 0), 212575);

    const replay = events.processLedgerEvent(event);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, posted.journalEntryId);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 1);
  } finally {
    db.close();
  }
});

test('Novated opening balance event rejects invalid amounts and non-Lease control accounts', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const ledgerId = ledger.listLedgers()[0].id;
    seedModuleControlAccounts(db, ledgerId, 'entry.lease', { createMissing: true });
    const accounts = ledger.listAccounts(ledgerId);
    const leaseAsset = accounts.find((account) =>
      account.type === 'asset' && account.isControlAccount && account.ownerModuleKey === 'entry.lease' && account.isActive
    );
    const ordinaryAsset = accounts.find((account) =>
      account.type === 'asset' && !account.isControlAccount && account.isActive
    );
    const equity = accounts.find((account) =>
      account.type === 'equity' && !account.isControlAccount && account.isActive
    );
    const events = createLedgerEventsService(db, ledger);
    const base = {
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      verifiedModuleProducer: true,
      ledgerId,
      effectiveDate: '2026-12-01',
      payload: {
        openingResidualSavingsCents: 10000,
        openingPackagingPoolCents: 0,
        residualSavingsAccountId: leaseAsset.id,
        openingBalanceEquityAccountId: equity.id,
      },
    };
    assert.throws(
      () => events.processLedgerEvent({ ...base, idempotencyKey: 'novated-opening-negative', payload: { ...base.payload, openingResidualSavingsCents: -1 } }),
      (error) => error.code === 'INVALID_NOVATED_OPENING_BALANCES'
    );
    assert.throws(
      () => events.processLedgerEvent({ ...base, idempotencyKey: 'novated-opening-wrong-owner', payload: { ...base.payload, residualSavingsAccountId: ordinaryAsset.id } }),
      (error) => error.code === 'NOVATED_OPENING_CONTROL_ACCOUNT_REQUIRED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
  } finally {
    db.close();
  }
});
