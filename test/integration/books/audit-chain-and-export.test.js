import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createReports } from '../../../src/models/finance/reports.js';
import {
  sealAuditLogChain,
  verifyAuditLogChain,
  buildAuditorExportBundle,
} from '../../../src/models/ledger/audit-chain.js';

test('Tamper-Evident Audit Hash Chain seals rows, verifies intact chain, and mathematically detects out-of-band SQLite tampering', () => {
  const db = createDatabase(':memory:');
  try {
    db.prepare(
      `INSERT INTO audit_logs (actor_username, actor_role, action, target_type, target_id, details_json, created_at)
       VALUES ('chris', 'admin', 'account.create', 'account', '1000', '{"code":"1000"}', '2026-08-01T00:00:00Z'),
              ('chris', 'owner', 'journal.create', 'journal_entry', '1', '{"amount":500}', '2026-08-02T00:00:00Z')`
    ).run();

    const sealed = sealAuditLogChain(db);
    assert.equal(sealed.totalRows, 2);
    assert.equal(sealed.newlySealedCount, 2);

    const ok = verifyAuditLogChain(db);
    assert.equal(ok.valid, true);
    assert.equal(ok.checkedCount, 2);

    // Out-of-band tampering on row 1 must break verification immediately
    db.prepare("UPDATE audit_logs SET details_json = '{\"code\":\"9999\"}' WHERE id = 1").run();
    const tampered = verifyAuditLogChain(db);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.brokenAtId, 1);
    assert.match(tampered.reason, /tampering/i);
  } finally {
    db.close();
  }
});

test('One-Click Auditor Export Bundle includes verified audit chain, CoA, Trial Balance, and SHA-256 bundleHash', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  const reports = createReports(db, ledger);
  try {
    const bundle = buildAuditorExportBundle(db, ledger, reports, 1, { asOfDate: '2026-08-31' });
    assert.equal(bundle.auditChainVerification.valid, true);
    assert.ok(Array.isArray(bundle.chartOfAccounts) && bundle.chartOfAccounts.length > 0);
    assert.ok(bundle.trialBalance);
    assert.equal(bundle.bundleHash.length, 64);
  } finally {
    db.close();
  }
});
