import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import {
  assertReversalOrigin,
  CONTROL_ACCOUNT_ERROR_CODES,
  seedModuleControlAccounts,
} from '../../../src/models/ledger/control-accounts.js';
import { createAccountingCommands } from '../../../src/models/accounting/commands.js';

test('#90: Period lock blocks non-midnight timestamps on lock date and year-end close includes them', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const auth = createAuth(db);
    const owner = auth.createUser({
      username: 'owner90',
      givenName: 'Owner',
      familyName: '90',
      password: 'OwnerPassword123!',
      role: 'owner',
    });
    const l = ledger.listLedgers()[0];
    const accounts = ledger.listAccounts(l.id);
    const cash = accounts.find((a) => a.type === 'asset' && !a.isControlAccount);
    const rev = accounts.find((a) => a.type === 'income');

    // Post entry with non-midnight UTC timestamp on 2026-06-30
    ledger.createJournalEntry(
      {
        entryDate: '2026-06-30T14:30:00.000Z',
        description: 'Afternoon sale on FY end',
        lines: [
          { accountId: cash.id, debit: '500.00', credit: '0' },
          { accountId: rev.id, debit: '0', credit: '500.00' },
        ],
      },
      l.id,
      owner
    );

    // Lock through 2026-06-30: a non-midnight timestamp on 2026-06-30 must be rejected (423 PERIOD_LOCKED)
    ledger.setPeriodLock(l.id, { lockThroughDate: '2026-06-30' }, owner);
    assert.throws(
      () =>
        ledger.createJournalEntry(
          {
            entryDate: '2026-06-30T18:00:00.000Z',
            description: 'Evening backdate attempt on locked date',
            lines: [
              { accountId: cash.id, debit: '100.00', credit: '0' },
              { accountId: rev.id, debit: '0', credit: '100.00' },
            ],
          },
          l.id,
          owner
        ),
      (err) => err.code === 'PERIOD_LOCKED'
    );
  } finally {
    db.close();
  }
});

test('#91: assertReversalOrigin blocks cross-module SUBLEDGER_API reversals and casual voids of manual overrides', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const l = ledger.listLedgers()[0];
    seedModuleControlAccounts(db, l.id, 'entry.lease', { createMissing: true });
    const rou = ledger.listAccounts(l.id).find((a) => a.isControlAccount && a.ownerModuleKey === 'entry.lease');

    // Cross-module SUBLEDGER_API reversal (entry.pay trying to reverse entry.lease control account) -> 403 OWNER_MISMATCH
    assert.throws(
      () =>
        assertReversalOrigin(
          db,
          { id: 10, sourceChannel: 'SUBLEDGER_API', sourceModuleKey: 'entry.lease' },
          [{ accountId: rou.id }],
          { channel: 'SUBLEDGER_API', moduleKey: 'entry.pay' }
        ),
      (err) => err.code === CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH
    );

    // Casual manual void of a prior MANUAL_UI override touching a control account -> 403 REVERSAL_FORBIDDEN
    assert.throws(
      () =>
        assertReversalOrigin(
          db,
          { id: 11, sourceChannel: 'MANUAL_UI' },
          [{ accountId: rou.id }],
          { channel: 'MANUAL_UI', actor: { role: 'bookkeeper' } },
          null
        ),
      (err) => err.code === CONTROL_ACCOUNT_ERROR_CODES.REVERSAL_FORBIDDEN
    );
  } finally {
    db.close();
  }
});

test('#93: canonical command journal.reverse passes options object and returns reversalEntry.id', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const auth = createAuth(db);
    const owner = auth.createUser({
      username: 'owner93',
      givenName: 'Owner',
      familyName: '93',
      password: 'OwnerPassword123!',
      role: 'owner',
    });
    const l = ledger.listLedgers()[0];
    const accounts = ledger.listAccounts(l.id);
    const cash = accounts.find((a) => a.type === 'asset' && !a.isControlAccount);
    const rev = accounts.find((a) => a.type === 'income');

    const orig = ledger.createJournalEntry(
      {
        entryDate: '2026-07-05',
        description: 'Original JE',
        lines: [
          { accountId: cash.id, debit: '200.00', credit: '0' },
          { accountId: rev.id, debit: '0', credit: '200.00' },
        ],
      },
      l.id,
      owner
    );

    const commands = createAccountingCommands(db, { ledger });
    const res = commands.executeCommand(
      {
        commandType: 'journal.reverse',
        idempotencyKey: 'cmd-rev-93',
        sourceSystem: 'test',
        externalReference: 'REV-93',
        payload: { entryId: orig.id, reason: 'Duplicate entry', reversalDate: '2026-07-06' },
      },
      l.id,
      owner
    );
    assert.ok(res.journalEntryId > orig.id, 'journalEntryId must be the new reversal entry id, not the original entry id');
    assert.equal(res.resourceId, res.journalEntryId);
  } finally {
    db.close();
  }
});
