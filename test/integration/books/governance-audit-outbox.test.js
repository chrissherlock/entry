import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import {
  GOVERNANCE_AUDIT_TARGET_KINDS,
  computeGovernanceEnvelopeHash,
} from '../../../src/models/erp/governance-audit-receiver.js';
import {
  buildGovernanceAuditEnvelope,
  recordGovernanceAuditIntentInTransaction,
  createErpGovernanceAuditDeliveryAdapter,
} from '../../../src/models/ledger/governance-audit-outbox.js';

function createBooksAndErpFixture(t) {
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erpStore = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => {
    try { booksDb.close(); } catch { /* ignore */ }
    try { erpStore.close(); } catch { /* ignore */ }
  });
  const account = ledger.createAccount(
    { code: '2120', name: 'PAYG Withholding Payable', type: 'liability' },
    1
  );
  return { booksDb, ledger, erpDb, erpStore, account };
}

test('#605 AC-02.1 & AC-02.2: Books migration v9 immutability, atomic updateAccount intent, rollback on intent fault, and fail-closed invalid adapter', (t) => {
  const { booksDb, ledger, erpStore, account } = createBooksAndErpFixture(t);

  // 1. Misconfigured erpStore (missing receiveBooksGovernanceAuditIntent) fails closed and rolls back
  assert.throws(
    () =>
      ledger.updateAccount(
        account.id,
        { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null },
        1,
        { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore: {} }
      ),
    (err) => err.code === 'GOVERNANCE_AUDIT_ADAPTER_REQUIRED'
  );
  const afterAdapterFail = ledger.listAccounts(1).find((a) => a.id === account.id);
  assert.equal(afterAdapterFail.isControlAccount, false);
  assert.equal(ledger.listGovernanceAuditOutbox().length, 0);

  // 2. Intent persistence failure rolls back UPDATE accounts atomically
  booksDb.exec(`
    CREATE TRIGGER trg_test_intent_fault
      BEFORE INSERT ON books_governance_audit_events
      BEGIN SELECT RAISE(ABORT, 'Injected intent persistence failure'); END;
  `);
  assert.throws(
    () =>
      ledger.updateAccount(
        account.id,
        { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null },
        1,
        { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore }
      ),
    /Injected intent persistence failure/
  );
  const afterIntentFail = ledger.listAccounts(1).find((a) => a.id === account.id);
  assert.equal(afterIntentFail.isControlAccount, false);
  assert.equal(ledger.listGovernanceAuditOutbox().length, 0);
  booksDb.exec(`DROP TRIGGER trg_test_intent_fault;`);

  // 3. Valid control-account mutation commits account + immutable event + pending outbox atomically
  const updated = ledger.updateAccount(
    account.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
    1,
    { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore, reason: 'Enable PAYG control account' }
  );
  assert.equal(updated.isControlAccount, true);
  assert.equal(updated.ownerModuleKey, 'entry.pay');
  assert.equal(updated.ownerModuleGuid, null);

  const outboxRows = ledger.listGovernanceAuditOutbox({ status: 'pending', ledgerId: 1 });
  assert.equal(outboxRows.length, 1);
  assert.equal(outboxRows[0].targetKind, GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION);
  assert.equal(outboxRows[0].eventType, 'books.control_account.configured');
  assert.equal(outboxRows[0].erpAuditLogId, null);
  assert.equal(outboxRows[0].erpReceiptRef, null);

  // 4. Immutability triggers protect events table and outbox core columns
  assert.throws(
    () => booksDb.prepare(`UPDATE books_governance_audit_events SET payload_hash = 'tampered'`).run(),
    /immutable/
  );
  assert.throws(
    () => booksDb.prepare(`DELETE FROM books_governance_audit_events`).run(),
    /cannot be deleted/
  );
  assert.throws(
    () => booksDb.prepare(`UPDATE books_governance_audit_outbox SET payload_json = '{}'`).run(),
    /immutable/
  );
  assert.throws(
    () => booksDb.prepare(`DELETE FROM books_governance_audit_outbox`).run(),
    /cannot be deleted/
  );
});

test('#605 AC-03.1, AC-03.2 & AC-04.2: shared outbox dispatches to receiveBooksGovernanceAuditIntent, persists receipt/auditLogId, and preserves ADR-0006 compatibility', async (t) => {
  const { ledger, erpStore, account } = createBooksAndErpFixture(t);

  ledger.updateAccount(
    account.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
    1,
    { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore, reason: 'Enable PAYG control' }
  );

  // Pending visibility before dispatch
  assert.equal(ledger.getGovernanceAuditOutboxSummary({ ledgerId: 1 }).pending, 1);

  const dispatchRes = await ledger.dispatchGovernanceAuditOutbox({ erpStore, ledgerId: 1 });
  assert.equal(dispatchRes.processed, 1);
  assert.equal(dispatchRes.posted, 1);
  assert.equal(dispatchRes.failed, 0);
  assert.equal(dispatchRes.deadLettered, 0);

  const summary = ledger.getGovernanceAuditOutboxSummary({ ledgerId: 1 });
  assert.equal(summary.posted, 1);
  assert.equal(summary.pending, 0);

  const [postedRow] = ledger.listGovernanceAuditOutbox({ status: 'posted', ledgerId: 1 });
  assert.ok(postedRow.erpReceiptRef.startsWith('gar_'));
  assert.ok(postedRow.erpAuditLogId > 0);

  // ADR-0006 audit reader compatibility
  const erpLogs = erpStore.listErpAuditLogs(10);
  const auditRow = erpLogs.find((l) => l.id === postedRow.erpAuditLogId);
  assert.ok(auditRow);
  assert.equal(auditRow.action, 'books.control_account.configured');
  assert.equal(auditRow.targetType, 'account');
  assert.equal(auditRow.targetId, String(account.id));
  assert.equal(auditRow.details.targetKind, 'ACCOUNT_CONTROL_CONFIGURATION');
  assert.equal(auditRow.details.roleId, undefined);
  assert.equal(auditRow.details.after.isControlAccount, true);
  assert.equal(auditRow.details.after.ownerModuleKey, 'entry.pay');
  assert.equal(auditRow.details.after.ownerModuleGuid, null);
});

test('#605 AC-03 & AC-04.1: handles ERP outage, dead-letter exhaustion + safe replay, crash after ERP commit (idempotent retry), invalid receipt, 409 hash conflict, and stale worker fencing', async (t) => {
  const { booksDb, ledger, erpStore, account } = createBooksAndErpFixture(t);

  // --- Scenario A: ERP outage -> retry -> dead_letter -> safe replay -> posted ---
  ledger.updateAccount(
    account.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null },
    1,
    { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore }
  );

  let nowMs = Date.parse('2026-12-28T01:00:00.000Z');
  const failingErp = {
    receiveBooksGovernanceAuditIntent() {
      throw new Error('ERP database temporarily locked');
    },
  };

  // Attempt 1 -> failed with nextRetryAt
  const attempt1 = await ledger.dispatchGovernanceAuditOutbox({
    erpStore: failingErp,
    maxAttempts: 2,
    nowProvider: () => new Date(nowMs),
    randomProvider: () => 0,
  });
  assert.equal(attempt1.failed, 1);
  assert.equal(ledger.getGovernanceAuditOutboxSummary().failed, 1);

  // Advance past backoff; Attempt 2 -> dead_letter
  nowMs += 60_000;
  const attempt2 = await ledger.dispatchGovernanceAuditOutbox({
    erpStore: failingErp,
    maxAttempts: 2,
    nowProvider: () => new Date(nowMs),
    randomProvider: () => 0,
  });
  assert.equal(attempt2.deadLettered, 1);
  const [deadRow] = ledger.listGovernanceAuditOutbox({ status: 'dead_letter' });
  assert.ok(deadRow);
  assert.equal(deadRow.erpAuditLogId, null);

  // Safe replay re-queues without mutating payload; healthy ERP posts it
  const replayed = ledger.replayDeadLetterGovernanceAuditIntent(deadRow.sourceEventId);
  assert.equal(replayed.status, 'pending');
  assert.equal(replayed.replayCount, 1);
  const recovered = await ledger.dispatchGovernanceAuditOutbox({
    erpStore,
    nowProvider: () => new Date(nowMs + 1000),
  });
  assert.equal(recovered.posted, 1);

  // --- Scenario B: Crash after ERP commit / before Books ack -> idempotent replay recovers same auditLogId ---
  ledger.updateAccount(
    account.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', allowManualOverride: false },
    1,
    { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore }
  );
  let crashedOnce = false;
  const crashAfterCommitAdapter = {
    ...createErpGovernanceAuditDeliveryAdapter({ erpStore }),
    async deliver(ctx) {
      const receipt = erpStore.receiveBooksGovernanceAuditIntent(ctx.payload);
      if (!crashedOnce) {
        crashedOnce = true;
        throw new Error('Simulated worker crash after ERP commit before Books ack');
      }
      return { ok: true, status: 200, body: receipt };
    },
  };
  const crashRun = await ledger.dispatchGovernanceAuditOutbox({
    deliveryAdapter: crashAfterCommitAdapter,
    nowProvider: () => new Date(nowMs + 2000),
    randomProvider: () => 0,
  });
  assert.equal(crashRun.failed, 1);
  const erpReceiptsAfterCrash = erpStore.listGovernanceAuditReceipts(20);
  const retryRun = await ledger.dispatchGovernanceAuditOutbox({
    deliveryAdapter: crashAfterCommitAdapter,
    nowProvider: () => new Date(nowMs + 120_000),
  });
  assert.equal(retryRun.posted, 1);
  assert.equal(retryRun.results[0].idempotentReplay, true);
  // Zero duplicate ERP receipts created on retry
  assert.equal(erpStore.listGovernanceAuditReceipts(20).length, erpReceiptsAfterCrash.length);

  // --- Scenario C: Invalid ERP receipt is rejected (never marks posted) ---
  const badReceiptEnv = buildGovernanceAuditEnvelope({
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
    sourceEventId: 'gov_bad_receipt_evt',
    ledgerId: 1,
    accountId: account.id,
    before: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
    after: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
  });
  recordGovernanceAuditIntentInTransaction(booksDb, { ledgerId: 1, accountId: account.id, envelope: badReceiptEnv });
  const badReceiptAdapter = {
    ...createErpGovernanceAuditDeliveryAdapter({ erpStore }),
    async deliver() {
      return { ok: true, status: 200, body: { ok: true } };
    },
  };
  const badReceiptRun = await ledger.dispatchGovernanceAuditOutbox({
    deliveryAdapter: badReceiptAdapter,
    maxAttempts: 1,
    nowProvider: () => new Date(nowMs + 200_000),
  });
  assert.equal(badReceiptRun.posted, 0);
  assert.equal(badReceiptRun.deadLettered, 1);
  assert.equal(badReceiptRun.results[0].code, 'INVALID_ERP_GOVERNANCE_RECEIPT');
  // Resolve badReceiptEnv via real ERP so aggregate ordering unblocks subsequent tests
  ledger.replayDeadLetterGovernanceAuditIntent('gov_bad_receipt_evt');
  await ledger.dispatchGovernanceAuditOutbox({ erpStore, nowProvider: () => new Date(nowMs + 210_000) });

  // --- Scenario D: 409 GOVERNANCE_AUDIT_HASH_CONFLICT dead-letters immediately & quarantines in ERP ---
  const conflictingId = 'gov_conflict_605';
  const erpSeedEnv = buildGovernanceAuditEnvelope({
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
    sourceEventId: conflictingId,
    ledgerId: 1,
    accountId: account.id,
    reason: 'Original ERP event',
    before: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
    after: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
  });
  erpStore.receiveBooksGovernanceAuditIntent(erpSeedEnv);

  const booksConflictEnv = buildGovernanceAuditEnvelope({
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
    sourceEventId: conflictingId,
    ledgerId: 1,
    accountId: account.id,
    reason: 'Different payload with colliding sourceEventId',
    before: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
    after: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
  });
  assert.notEqual(computeGovernanceEnvelopeHash(erpSeedEnv), computeGovernanceEnvelopeHash(booksConflictEnv));
  recordGovernanceAuditIntentInTransaction(booksDb, { ledgerId: 1, accountId: account.id, envelope: booksConflictEnv });

  const conflictRun = await ledger.dispatchGovernanceAuditOutbox({
    erpStore,
    maxAttempts: 5,
    nowProvider: () => new Date(nowMs + 220_000),
  });
  assert.equal(conflictRun.deadLettered, 1);
  assert.equal(conflictRun.results[0].code, 'GOVERNANCE_AUDIT_HASH_CONFLICT');
  assert.ok(erpStore.listGovernanceAuditQuarantine(10).some((q) => q.sourceEventId === conflictingId));

  // --- Scenario E: Stale worker fencing (claim_lost) on a fresh account ---
  const account2 = ledger.createAccount({ code: '2125', name: 'Superannuation Payable', type: 'liability' }, 1);
  ledger.updateAccount(
    account2.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null },
    1,
    { actor: { id: 1, username: 'admin', role: 'admin' }, erpStore }
  );

  let releaseWorkerA;
  const workerAPaused = new Promise((resolve) => { releaseWorkerA = resolve; });
  let workerAClaimed;
  const workerAStarted = new Promise((resolve) => { workerAClaimed = resolve; });

  const slowAdapterA = {
    ...createErpGovernanceAuditDeliveryAdapter({ erpStore }),
    async deliver(ctx) {
      workerAClaimed();
      await workerAPaused;
      return { ok: true, status: 200, body: erpStore.receiveBooksGovernanceAuditIntent(ctx.payload) };
    },
  };

  const t0 = nowMs + 300_000;
  const runAPromise = ledger.dispatchGovernanceAuditOutbox({
    deliveryAdapter: slowAdapterA,
    leaseTtlSeconds: 5,
    nowProvider: () => new Date(t0),
  });
  await workerAStarted;

  // Lease expires (t0 + 10s); Worker B steals lease and posts cleanly
  const runB = await ledger.dispatchGovernanceAuditOutbox({
    erpStore,
    leaseTtlSeconds: 60,
    nowProvider: () => new Date(t0 + 10_000),
  });
  assert.equal(runB.posted, 1);

  // Resume stale Worker A -> fenced as claim_lost
  releaseWorkerA();
  const runA = await runAPromise;
  assert.equal(runA.results[0].status, 'claim_lost');
});
