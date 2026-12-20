import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import {
  CONTROL_ACCOUNT_ERROR_CODES,
  seedModuleControlAccounts,
} from '../../../src/models/ledger/control-accounts.js';

test('#77: saveOpeningBalances preserves immutability via reversal entries and enforces control-account guards', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const defaultLedger = ledger.listLedgers()[0];
    const accounts = ledger.listAccounts(defaultLedger.id);
    const cash = accounts.find((a) => a.type === 'asset' && !a.isControlAccount);
    assert.ok(cash);

    const auth = createAuth(db);
    const ownerActor = auth.createUser({
      username: 'owner_test',
      givenName: 'Owner',
      familyName: 'Test',
      password: 'OwnerPassword123!',
      role: 'owner',
    });

    // 1. Save initial opening balances
    const first = ledger.saveOpeningBalances(
      {
        entryDate: '2026-07-01',
        description: 'Initial Opening',
        balances: [{ accountId: cash.id, amount: '1000.00' }],
      },
      defaultLedger.id,
      ownerActor
    );
    assert.ok(first.entry?.id > 0);
    const firstId = first.entry.id;

    // 2. Re-save opening balances: prior entry must be REVERSED (voided_by_entry_id set), NOT hard-deleted
    const second = ledger.saveOpeningBalances(
      {
        entryDate: '2026-07-01',
        description: 'Updated Opening',
        balances: [{ accountId: cash.id, amount: '2500.00' }],
      },
      defaultLedger.id,
      ownerActor
    );
    assert.ok(second.entry?.id > firstId);
    const priorRow = db.prepare('SELECT id, voided_by_entry_id FROM journal_entries WHERE id = ?').get(firstId);
    assert.ok(priorRow, 'Prior opening journal entry must NOT be hard-deleted');
    assert.ok(priorRow.voided_by_entry_id > 0, 'Prior opening journal entry must link to its reversal');

    // Verify net balance of cash is strictly $2,500.00 (250000 cents)
    const cashAfter = ledger.listAccounts(defaultLedger.id).find((a) => a.id === cash.id);
    assert.equal(cashAfter.balanceCents, 250000);

    // 3. Seed control account and verify both saveOpeningBalances & createItemizedExpense block casual writes
    seedModuleControlAccounts(db, defaultLedger.id, 'entry.lease', { createMissing: true });
    const rou = ledger.listAccounts(defaultLedger.id).find((a) => a.isControlAccount && a.ownerModuleKey === 'entry.lease');
    assert.ok(rou);

    assert.throws(
      () =>
        ledger.saveOpeningBalances(
          {
            entryDate: '2026-07-01',
            balances: [{ accountId: rou.id, amount: '5000.00' }],
          },
          defaultLedger.id,
          ownerActor
        ),
      (err) => err.code === CONTROL_ACCOUNT_ERROR_CODES.MANUAL_POSTING_FORBIDDEN
    );

    assert.throws(
      () =>
        ledger.createItemizedExpense(
          {
            entryDate: '2026-07-05',
            paidFromAccountId: cash.id,
            merchant: 'Test Vendor',
            items: [{ itemName: 'Unauthorized Control Line', accountId: rou.id, amount: '100.00' }],
          },
          defaultLedger.id,
          ownerActor
        ),
      (err) => err.code === CONTROL_ACCOUNT_ERROR_CODES.MANUAL_POSTING_FORBIDDEN
    );
  } finally {
    db.close();
  }
});
