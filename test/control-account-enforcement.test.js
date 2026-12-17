/**
 * Control Account Enforcement & Subledger Tie-Out Test Suite
 * (`test/control-account-enforcement.test.js`).
 *
 * Covers all 6 verification groups from the Control Account Enforcement
 * Implementation Plan (Phase 6):
 *   1. Migration & Backup (v1 -> v2, PRAGMA user_version, SHA-256 checksum, .pre-v2.bak, SCHEMA_NEWER_THAN_APP)
 *   2. Manual Posting Guard (403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN, DB unchanged)
 *   3. Subledger Ownership (Entry.Lease succeeds; mismatched module -> 403 CONTROL_ACCOUNT_OWNER_MISMATCH + dead-letter)
 *   4. Reversal Guard (403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN on manual void; compensating event succeeds)
 *   5. Override & Dual-Duty Governance (Operator blocked, Approver/Owner category+reason enforced, Admin Duty config)
 *   6. Subledger Tie-Out ($0.00 variance after normal outbox postings; exact variance after audited manual override)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { signModuleDispatchHeader } from '../packages/shared-config/index.js';
import {
  getSchemaVersion,
  listAppliedMigrations,
  runMigrations,
  SchemaVersionError,
} from '../src/models/shared/migrations.js';
import {
  applyControlAccountMigrationV2,
  CONTROL_ACCOUNT_ERROR_CODES,
  seedModuleControlAccounts,
} from '../src/models/ledger/control-accounts.js';
import { openLeasingDatabase } from '../apps/leasing/db.js';
import { createLeasingService } from '../apps/leasing/service.js';
import { createLeasingEnterpriseService } from '../apps/leasing/enterprise-service.js';
import { dispatchLeasingOutbox } from '../apps/leasing/outbox-dispatcher.js';

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function reqJson(baseUrl, method, urlPath, { headers = {}, body = null } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      ...headers,
    },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

test('Phase 6.1: books.db v1 -> v2 forward migration, pre-migration backup, DB integrity trigger, and forward-compatibility guard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ctrl-mig-'));
  const dbPath = path.join(tmpDir, 'books.db');
  try {
    // Create a minimal v1 books.db on disk
    const v1Db = new DatabaseSync(dbPath);
    v1Db.exec(`
      CREATE TABLE ledgers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE journal_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        entry_date TEXT NOT NULL,
        description TEXT NOT NULL
      );
      INSERT INTO ledgers (name) VALUES ('Default');
      INSERT INTO accounts (ledger_id, code, name, type, is_active) VALUES (1, '2450', 'Lease Liability', 'liability', 1);
      INSERT INTO accounts (ledger_id, code, name, type, is_active) VALUES (1, '1000', 'Cash', 'asset', 1);
      PRAGMA user_version = 1;
    `);
    v1Db.close();

    // Run v1 -> v2 migration
    const db = new DatabaseSync(dbPath);
    try {
      const res = runMigrations(db, {
        dbName: 'books',
        dbPath,
        appVersion: '1.1.0',
        minSupported: 1,
        migrations: [
          { version: 1, name: 'baseline_books_schema', up: () => {} },
          {
            version: 2,
            name: 'add_control_account_enforcement',
            up: (d) => applyControlAccountMigrationV2(d),
          },
        ],
      });

      assert.equal(res.migrated, true);
      assert.equal(getSchemaVersion(db), 2);
      assert.ok(res.backupPath && fs.existsSync(res.backupPath), 'Expected .pre-v2.bak backup file');

      const applied = listAppliedMigrations(db);
      const v2 = applied.find((m) => m.version === 2);
      assert.ok(v2, 'Expected v2 record in schema_migrations');
      assert.equal(v2.name, 'add_control_account_enforcement');
      assert.ok(v2.checksum && v2.checksum.length >= 16, 'Expected SHA-256 checksum');

      // Existing Lease Liability account was safely backfilled as an entry.lease control account
      const leaseAcc = db.prepare('SELECT is_control_account, owner_module_key FROM accounts WHERE code = ?').get('2450');
      assert.equal(Number(leaseAcc.is_control_account), 1);
      assert.equal(leaseAcc.owner_module_key, 'entry.lease');

      // DB trigger enforces CHECK (is_control_account = 0 OR owner_module_key IS NOT NULL)
      assert.throws(() => {
        db.prepare(
          'INSERT INTO accounts (ledger_id, code, name, type, is_active, is_control_account, owner_module_key) VALUES (1, ?, ?, ?, 1, 1, NULL)'
        ).run('2499', 'Orphan Control', 'liability');
      }, /owner_module_key/i);

      // Forward-compatibility guard rejects newer schema version
      db.exec('PRAGMA user_version = 99;');
      assert.throws(
        () =>
          runMigrations(db, {
            dbName: 'books',
            dbPath,
            appVersion: '1.1.0',
            minSupported: 1,
            migrations: [
              { version: 1, name: 'baseline_books_schema', up: () => {} },
              { version: 2, name: 'add_control_account_enforcement', up: () => {} },
            ],
          }),
        (err) => err instanceof SchemaVersionError && err.code === 'SCHEMA_NEWER_THAN_APP'
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 6.2-6.6: Full End-to-End Control Account Enforcement, Ownership, Reversal Guard, Override & Dual-Duty RBAC, and Subledger Tie-Out', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ctrl-e2e-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  const sys = catalog.createSystem({
    name: 'Default ERP',
    enabledModules: ['leases'],
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  const app = createApp(catalog, { dataDir: tmpDir });
  const srv = await startServer(app);

  try {
    // 1. Login as initialAdmin in Admin Duty (governance), then create an Owner (operational) & Bookkeeper (operator)
    const adminDutyLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'admin', password: 'AdminPassword123!', systemSlug: sys.slug, duty: 'admin' },
    });
    assert.equal(adminDutyLogin.status, 200);
    const adminDutyHeaders = { Cookie: adminDutyLogin.headers.get('set-cookie').split(';')[0] };

    const createOwnerRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/users', {
      headers: adminDutyHeaders,
      body: {
        username: 'owner_alice',
        displayName: 'Alice Owner',
        password: 'OwnerPassword123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    assert.equal(createOwnerRes.status, 201);

    const loginRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'owner_alice', password: 'OwnerPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const adminHeaders = { Cookie: adminCookie };

    // Get system context & seed Entry.Lease control accounts (1650 ROU Asset, 2450 Lease Liability, 1260 Novated Pool)
    const sysCtx = catalog.getSystemContext(sys.slug);
    const ledgerRow = sysCtx.db.prepare('SELECT id FROM ledgers ORDER BY id ASC LIMIT 1').get();
    const seeded = seedModuleControlAccounts(sysCtx.db, ledgerRow.id, 'entry.lease', {
      createMissing: true,
    });
    assert.ok(seeded.created >= 3, 'Expected ROU Asset, Lease Liability, and Novated Pool control accounts created');

    const accRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/accounts', { headers: adminHeaders });
    assert.equal(accRes.status, 200);
    const cashAcc = accRes.data.accounts.find((a) => a.code === '1000');
    const rouAcc = accRes.data.accounts.find((a) => a.code === '1650');
    const leaseLiabAcc = accRes.data.accounts.find((a) => a.code === '2450');
    assert.ok(cashAcc && rouAcc && leaseLiabAcc);
    assert.equal(rouAcc.isControlAccount, true);
    assert.equal(rouAcc.ownerModuleKey, 'entry.lease');
    assert.equal(leaseLiabAcc.isControlAccount, true);
    assert.equal(leaseLiabAcc.ownerModuleKey, 'entry.lease');

    // Create an Operator (bookkeeper) user using Admin Duty session to test RBAC & Dual-Duty separation
    const createOpRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/users', {
      headers: adminDutyHeaders,
      body: {
        username: 'op_jane',
        displayName: 'Jane Operator',
        password: 'OpPassword123!',
        role: 'bookkeeper',
        allLedgersAccess: true,
      },
    });
    assert.equal(createOpRes.status, 201);
    const opLoginRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'op_jane', password: 'OpPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    assert.equal(opLoginRes.status, 200);
    const opCookie = opLoginRes.headers.get('set-cookie').split(';')[0];
    const opHeaders = { Cookie: opCookie };

    // 2. Manual Posting Guard: MANUAL_UI post to control account without override -> 403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN
    const beforeCount = sysCtx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c;
    const manualBlockRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: adminHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Unauthorized manual lease liability adjustment',
        lines: [
          { accountId: rouAcc.id, debit: '1000.00', credit: '0' },
          { accountId: leaseLiabAcc.id, debit: '0', credit: '1000.00' },
        ],
      },
    });
    assert.equal(manualBlockRes.status, 403);
    assert.equal(manualBlockRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.MANUAL_POSTING_FORBIDDEN);
    assert.equal(manualBlockRes.data.details.ownerModuleKey, 'entry.lease');
    assert.ok(manualBlockRes.data.requestId);
    const afterBlockCount = sysCtx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c;
    assert.equal(afterBlockCount, beforeCount, 'books.db must remain unchanged after blocked manual post');

    // 3. Subledger Ownership:
    // 3a-0 (#76): Unsigned direct POST /api/v1/ledger-events spoofing sourceSystem: 'entry.lease' -> 403 MANUAL_POSTING_FORBIDDEN
    const spoofRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: { ...opHeaders, 'Idempotency-Key': 'lease-spoof-001' },
      body: {
        eventType: 'lease.commenced',
        sourceSystem: 'entry.lease',
        effectiveDate: '2026-12-08',
        description: 'Unsigned spoofing attempt by human bookkeeper',
        payload: {
          amountCents: 5000000,
          debitAccountId: rouAcc.id,
          creditAccountId: leaseLiabAcc.id,
        },
      },
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.MANUAL_POSTING_FORBIDDEN);

    // 3a. Mismatched module (entry.pay) posting to entry.lease control account -> 403 CONTROL_ACCOUNT_OWNER_MISMATCH
    const mismatchRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...adminHeaders,
        'Idempotency-Key': 'pay-mismatch-001',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.pay',
          idempotencyKey: 'pay-mismatch-001',
        }),
      },
      body: {
        eventType: 'operational.expense',
        sourceSystem: 'entry.pay',
        effectiveDate: '2026-12-08',
        description: 'Cross-module intrusion attempt',
        payload: {
          amountCents: 5000000,
          debitAccountId: rouAcc.id,
          creditAccountId: leaseLiabAcc.id,
        },
      },
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH);
    assert.equal(mismatchRes.data.details.nonRetryable, true);

    // 3b. Entry.Lease outbox dispatch posts cleanly to entry.lease control accounts
    const leasingCtx = app.erpApps.leasingApp.getLeasingContextForSlug(sys.slug);
    const contract = leasingCtx.service.createContract({
      contractNumber: 'LSE-2026-001',
      title: 'Fleet EV Lease',
      role: 'LESSEE',
      entityId: sys.slug,
      ledgerId: ledgerRow.id,
      commencementDate: '2026-12-01',
      endDate: '2029-12-01',
    });
    leasingCtx.service.transitionAndEmitEvent(contract.id, {
      nextStatus: 'active',
      eventType: 'lease.commenced',
      effectiveDate: '2026-12-01',
      amountCents: 5000000, // $50,000.00
      debitAccountId: rouAcc.id,
      creditAccountId: leaseLiabAcc.id,
      description: 'Commence Fleet EV Lease',
      extraPayload: { role: 'LESSEE' },
    });

    const dispatchRes = await dispatchLeasingOutbox(leasingCtx.leasingDb, {
      erpBooksBaseUrl: srv.baseUrl,
      authHeaders: adminHeaders,
    });
    assert.equal(dispatchRes.posted, 1);
    assert.equal(dispatchRes.failed, 0);
    const subledgerJournalId = dispatchRes.results[0].journalEntryId;
    assert.ok(subledgerJournalId > 0);

    // Verify dead-letter behavior in outbox dispatcher when module ownership mismatches
    const pinnedAccRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminDutyHeaders,
      body: {
        code: '1350',
        name: 'Inventory Asset (Stock Control)',
        type: 'asset',
        isControlAccount: true,
        ownerModuleKey: 'entry.stock',
      },
    });
    assert.equal(pinnedAccRes.status, 201);
    leasingCtx.service.transitionAndEmitEvent(contract.id, {
      eventType: 'lease.modified',
      effectiveDate: '2026-12-02',
      amountCents: 10000,
      debitAccountId: pinnedAccRes.data.account.id,
      creditAccountId: cashAcc.id,
      description: 'Cross-module bad target test',
    });
    const deadLetterDispatch = await dispatchLeasingOutbox(leasingCtx.leasingDb, {
      erpBooksBaseUrl: srv.baseUrl,
      authHeaders: adminHeaders,
    });
    assert.equal(deadLetterDispatch.results[0].status, 'dead_letter');
    assert.equal(deadLetterDispatch.results[0].code, CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH);

    // 4. Reversal Guard: manual void of SUBLEDGER_API control-account journal -> 403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN
    const voidBlockRes = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/v1/journal-entries/${subledgerJournalId}/void`,
      {
        headers: adminHeaders,
        body: { reason: 'Trying to manually void subledger entry' },
      }
    );
    assert.equal(voidBlockRes.status, 403);
    assert.equal(voidBlockRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.REVERSAL_FORBIDDEN);

    // Compensating event from Entry.Lease succeeds
    const compRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...adminHeaders,
        'Idempotency-Key': 'lease-comp-001',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.lease',
          idempotencyKey: 'lease-comp-001',
        }),
      },
      body: {
        eventType: 'lease.modified',
        sourceSystem: 'entry.lease',
        effectiveDate: '2026-12-03',
        description: 'Compensating adjustment from Entry.Lease',
        payload: {
          amountCents: 50000,
          debitAccountId: leaseLiabAcc.id,
          creditAccountId: rouAcc.id,
        },
      },
    });
    assert.equal(compRes.status, 201);
    // Reverse the compensating adjustment back so balance is $50,000.00 for tie-out verification
    const compBackRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...adminHeaders,
        'Idempotency-Key': 'lease-comp-002',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.lease',
          idempotencyKey: 'lease-comp-002',
        }),
      },
      body: {
        eventType: 'lease.modified',
        sourceSystem: 'entry.lease',
        effectiveDate: '2026-12-03',
        description: 'Restore lease liability balance',
        payload: {
          amountCents: 50000,
          debitAccountId: rouAcc.id,
          creditAccountId: leaseLiabAcc.id,
        },
      },
    });
    assert.equal(compBackRes.status, 201);

    // 5. Subledger Tie-Out BEFORE manual override: $0.00 variance (IN_BALANCE)
    const tieOutBeforeRes = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2026-12-08',
      { headers: adminHeaders }
    );
    assert.equal(tieOutBeforeRes.status, 200);
    const liabTieBefore = tieOutBeforeRes.data.items.find((i) => i.accountCode === '2450');
    assert.ok(liabTieBefore);
    assert.equal(liabTieBefore.glBalance, 50000);
    assert.equal(liabTieBefore.subledgerBalance, 50000);
    assert.equal(liabTieBefore.variance, 0);
    assert.equal(liabTieBefore.status, 'IN_BALANCE');

    // Direct Entry.Lease reconciliation endpoint returns standardized payload
    const leaseReconRes = await reqJson(
      srv.baseUrl,
      'GET',
      '/leasing/api/v1/reconciliation/control-balances?asOf=2026-12-08',
      { headers: adminHeaders }
    );
    assert.equal(leaseReconRes.status, 200);
    assert.equal(leaseReconRes.data.moduleKey, 'entry.lease');
    assert.equal(
      leaseReconRes.data.balances.find((b) => b.controlAccountRole === 'LEASE_LIABILITY').subledgerBalance,
      50000
    );

    // 6. Override & Dual-Duty Governance:
    // 6a. Operator (bookkeeper) is blocked from manual override -> 403 CONTROL_OVERRIDE_FORBIDDEN
    const opOverrideRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: opHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Operator override attempt',
        lines: [
          { accountId: rouAcc.id, debit: '250.00', credit: '0' },
          { accountId: leaseLiabAcc.id, debit: '0', credit: '250.00' },
        ],
        controlOverride: {
          enabled: true,
          category: 'AUDITOR_ADJUSTMENT',
          reason: 'Year-end external auditor adjustment #42',
        },
      },
    });
    assert.equal(opOverrideRes.status, 403);
    assert.equal(opOverrideRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_FORBIDDEN);

    // 6b. Admin/Owner without valid reason (<10 chars) -> 400 CONTROL_OVERRIDE_REASON_REQUIRED
    const shortReasonRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: adminHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Missing override reason',
        lines: [
          { accountId: rouAcc.id, debit: '250.00', credit: '0' },
          { accountId: leaseLiabAcc.id, debit: '0', credit: '250.00' },
        ],
        controlOverride: {
          enabled: true,
          category: 'AUDITOR_ADJUSTMENT',
          reason: 'short',
        },
      },
    });
    assert.equal(shortReasonRes.status, 400);
    assert.equal(shortReasonRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_REASON_REQUIRED);

    // 6c. Admin/Owner with valid category + reason succeeds & stamps immutable override metadata
    const validOverrideRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: adminHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Audited manual override adjustment',
        lines: [
          { accountId: rouAcc.id, debit: '250.00', credit: '0' },
          { accountId: leaseLiabAcc.id, debit: '0', credit: '250.00' },
        ],
        controlOverride: {
          enabled: true,
          category: 'AUDITOR_ADJUSTMENT',
          reason: 'External auditor year-end lease liability true-up per WP-401',
        },
      },
    });
    assert.equal(validOverrideRes.status, 201);
    assert.equal(validOverrideRes.data.entry.overrideCategory, 'AUDITOR_ADJUSTMENT');
    assert.equal(
      validOverrideRes.data.entry.overrideReason,
      'External auditor year-end lease liability true-up per WP-401'
    );
    assert.ok(validOverrideRes.data.entry.overrideAuthorizedAt);

    // Verify erp.db audit log recorded the override
    const erpLogs = sysCtx.erpStore.listErpAuditLogs({ limit: 20 });
    assert.ok(
      erpLogs.some((l) => l.action === 'books.control_account.override_posted'),
      'Expected books.control_account.override_posted in erp.db audit trail'
    );

    // 6d. Tie-Out AFTER manual override accurately flags exact $250.00 variance (OUT_OF_BALANCE) & override drill-down
    const tieOutAfterRes = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2026-12-08',
      { headers: adminHeaders }
    );
    assert.equal(tieOutAfterRes.status, 200);
    const liabTieAfter = tieOutAfterRes.data.items.find((i) => i.accountCode === '2450');
    assert.equal(liabTieAfter.glBalance, 50250);
    assert.equal(liabTieAfter.subledgerBalance, 50000);
    assert.equal(liabTieAfter.variance, 250);
    assert.equal(liabTieAfter.status, 'OUT_OF_BALANCE');
    assert.equal(liabTieAfter.overrideCount, 1);

    // 6e. Disabling allow_manual_override (via Admin Duty) blocks even Owner/Admin with 403 CONTROL_OVERRIDE_FORBIDDEN
    const lockOverrideRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${leaseLiabAcc.id}`, {
      headers: adminDutyHeaders,
      body: { allowManualOverride: false },
    });
    assert.equal(lockOverrideRes.status, 200);
    assert.equal(lockOverrideRes.data.account.allowManualOverride, false);

    const blockedLockedOverride = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: adminHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Blocked override when allow_manual_override=0',
        lines: [
          { accountId: rouAcc.id, debit: '10.00', credit: '0' },
          { accountId: leaseLiabAcc.id, debit: '0', credit: '10.00' },
        ],
        controlOverride: {
          enabled: true,
          category: 'AUDITOR_ADJUSTMENT',
          reason: 'Should be rejected because allow_manual_override is disabled',
        },
      },
    });
    assert.equal(blockedLockedOverride.status, 403);
    assert.equal(blockedLockedOverride.data.code, CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_FORBIDDEN);

    // 6f. Dual-Duty Admin config check: operational-duty user (even admin in operator duty, and bookkeeper) cannot toggle is_control_account
    const opDutyToggleRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${cashAcc.id}`, {
      headers: adminHeaders,
      body: { isControlAccount: true, ownerModuleKey: 'entry.lease' },
    });
    assert.equal(opDutyToggleRes.status, 403);
    assert.equal(opDutyToggleRes.data.code, 'ADMIN_DUTY_REQUIRED');

    const opToggleRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${cashAcc.id}`, {
      headers: opHeaders,
      body: { isControlAccount: true, ownerModuleKey: 'entry.lease' },
    });
    assert.equal(opToggleRes.status, 403);

    // 6g. Non-zero balance confirmation when enabling isControlAccount on an existing non-zero account (via Admin Duty)
    const revenueAcc = accRes.data.accounts.find((a) => a.type === 'income');
    assert.ok(revenueAcc);
    const nonZeroPostRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/journal-entries', {
      headers: adminHeaders,
      body: {
        entryDate: '2026-12-08',
        description: 'Seed cash balance for confirmation check',
        lines: [
          { accountId: cashAcc.id, debit: '100.00', credit: '0' },
          { accountId: revenueAcc.id, debit: '0', credit: '100.00' },
        ],
      },
    });
    assert.equal(nonZeroPostRes.status, 201);
    const unconfirmedToggleRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${cashAcc.id}`, {
      headers: adminDutyHeaders,
      body: { isControlAccount: true, ownerModuleKey: 'entry.pay' },
    });
    assert.equal(unconfirmedToggleRes.status, 409);
    assert.equal(unconfirmedToggleRes.data.code, 'CONTROL_ACCOUNT_CONFIRMATION_REQUIRED');
    const confirmedToggleRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${cashAcc.id}`, {
      headers: adminDutyHeaders,
      body: { isControlAccount: true, ownerModuleKey: 'entry.pay', confirmNonZeroBalance: true },
    });
    assert.equal(confirmedToggleRes.status, 200);
    assert.equal(confirmedToggleRes.data.account.isControlAccount, true);
    assert.equal(confirmedToggleRes.data.account.ownerModuleKey, 'entry.pay');
  } finally {
    await srv.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
