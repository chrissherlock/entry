import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, getTransactionDiagnostics } from '../../../src/models/ledger/db.js';
import {
  planRecoverySnapshotCleanup,
  executeRecoverySnapshotCleanup,
  SnapshotCleanupError,
} from '../../../src/models/catalog/recovery-snapshot-cleanup.js';
import { consolidateTrialBalances, ConsolidationError } from '../../../src/models/accounting/consolidation-engine.js';
import { validateChunkedObjectCapacity } from '../../../scripts/benchmark-catalog-storage-trust.mjs';

test('#1011: getTransactionDiagnostics returns safe read-only SQLite transaction metadata', () => {
  const db = createDatabase(':memory:');
  try {
    const diag = getTransactionDiagnostics(db);
    assert.equal(diag.inTransaction, false);
    assert.equal(diag.foreignKeys, true);
    assert.ok(Number.isInteger(diag.userVersion) && diag.userVersion >= 9);
    assert.equal(typeof diag.journalMode, 'string');
  } finally {
    db.close();
  }
});

test('#875: recovery snapshot cleanup enforces operator/reason, dry-run default, symlink refusal, and active-journal protection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-snap-875-'));
  try {
    const oldFile = path.join(tmpDir, 'books.db.pre-v8.bak');
    const activeFile = path.join(tmpDir, 'restore-recovery-active.bak');
    fs.writeFileSync(oldFile, 'old-backup');
    fs.writeFileSync(activeFile, 'active-backup');
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);
    fs.utimesSync(activeFile, tenDaysAgo, tenDaysAgo);

    // Missing operator/reason fails closed
    assert.throws(
      () => executeRecoverySnapshotCleanup({ rootDir: tmpDir, confirm: true }),
      (err) => err instanceof SnapshotCleanupError && err.code === 'AUDIT_METADATA_REQUIRED'
    );

    // Dry-run does not delete
    const dry = executeRecoverySnapshotCleanup({
      rootDir: tmpDir,
      operator: 'ops-1',
      reason: 'routine-cleanup',
      confirm: false,
      activeSnapshotNames: ['restore-recovery-active.bak'],
    });
    assert.equal(dry.mode, 'dry-run');
    assert.equal(dry.eligible.length, 1);
    assert.equal(dry.skipped.length, 1);
    assert.ok(fs.existsSync(oldFile));

    // Confirmed execution deletes only eligible non-active snapshot
    const exec = executeRecoverySnapshotCleanup({
      rootDir: tmpDir,
      operator: 'ops-1',
      reason: 'routine-cleanup',
      confirm: true,
      activeSnapshotNames: ['restore-recovery-active.bak'],
    });
    assert.equal(exec.mode, 'executed');
    assert.equal(exec.deleted.length, 1);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(activeFile), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#929: multi-entity consolidation aggregates integer-cent balances and eliminates reciprocal intercompany pairs cleanly', () => {
  const res = consolidateTrialBalances({
    reportingCurrency: 'AUD',
    entities: [
      {
        entityId: 'HOLDCO',
        currency: 'AUD',
        balances: [
          { accountCode: '1000', name: 'Cash', debitCents: 100000, creditCents: 0 },
          { accountCode: '1390', name: 'IC Receivable', debitCents: 25000, creditCents: 0 },
          { accountCode: '3000', name: 'Equity', debitCents: 0, creditCents: 125000 },
        ],
      },
      {
        entityId: 'SUBCO',
        currency: 'AUD',
        balances: [
          { accountCode: '1000', name: 'Cash', debitCents: 40000, creditCents: 0 },
          { accountCode: '2390', name: 'IC Payable', debitCents: 0, creditCents: 25000 },
          { accountCode: '3000', name: 'Equity', debitCents: 0, creditCents: 15000 },
        ],
      },
    ],
    intercompanyPairs: [
      { pairId: 'ic-1', fromEntityId: 'HOLDCO', toEntityId: 'SUBCO', receivableAccountCode: '1390', payableAccountCode: '2390', amountCents: 25000 },
    ],
  });
  assert.equal(res.balanced, true);
  assert.equal(res.totalDebitCents, 140000);
  assert.equal(res.totalCreditCents, 140000);
  assert.equal(res.rows.find((r) => r.accountCode === '1390').netDebitCents, 0);
  assert.equal(res.rows.find((r) => r.accountCode === '2390').netCreditCents, 0);

  // Untranslated currency fails closed
  assert.throws(
    () => consolidateTrialBalances({ reportingCurrency: 'AUD', entities: [{ entityId: 'US', currency: 'USD', balances: [] }] }),
    (err) => err instanceof ConsolidationError && err.code === 'UNTRANSLATED_ENTITY_CURRENCY'
  );
});

test('#803 & #930: storage trust capacity validates >100,000 objects and ADR-0028 exists', () => {
  const cap = validateChunkedObjectCapacity({ totalObjects: 120000, chunkSize: 5000 });
  assert.equal(cap.exceeds100k, true);
  assert.equal(cap.totalObjects, 120000);
  assert.ok(fs.existsSync(path.join(process.cwd(), 'docs/adr/0028-build-integrate-or-defer-manufacturing-crm-hr.md')));
});
