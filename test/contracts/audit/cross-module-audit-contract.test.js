import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  CANONICAL_AUDIT_EVENT_TAXONOMY,
  MODULE_AUDIT_STORE_REGISTRY,
  normalizeCommonAuditEvent,
  verifyAuditChainIntegrity,
  adaptOutboxEvent,
  adaptTaxPeriodAudit,
  adaptLoanStatementAudit,
  createCrossStoreAuditTraverser,
} from '../../../src/models/shared/cross-module-audit-contract.js';
import { SUPPORTED_PROVENANCE_ACTOR_TYPES } from '../../../packages/shared-config/index.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { ensureLedgerEventsSchema } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../apps/receivables/service.js';
import { applyConfigPackage } from '../../../src/models/catalog/change-packages.js';

test('#1103 AC-01: canonical taxonomy, retention policies, and all 12 modules + Books + Catalog store registry are complete', () => {
  const expectedModules = [
    'entry.books', 'entry.catalog', 'entry.books.ar', 'entry.books.ap',
    'entry.lease', 'entry.loan', 'entry.treasury', 'entry.assets',
    'entry.projects', 'entry.investments', 'entry.stock', 'entry.pay', 'entry.tax',
  ];
  const registered = new Set(MODULE_AUDIT_STORE_REGISTRY.map((entry) => entry.moduleKey));
  for (const mod of expectedModules) {
    assert.ok(registered.has(mod), `Missing module ${mod} in MODULE_AUDIT_STORE_REGISTRY`);
  }
  for (const [cat, policy] of Object.entries(CANONICAL_AUDIT_EVENT_TAXONOMY)) {
    assert.ok(policy.retentionYears >= 7, `${cat} must retain at least 7 years`);
    assert.equal(policy.immutable, true);
  }
});

test('#1103 AC-02: common audit event supports every actor type and detects tampering via SHA-256 chain verification', () => {
  const chain = [];
  let prev = '';
  for (const actorType of SUPPORTED_PROVENANCE_ACTOR_TYPES) {
    const ev = normalizeCommonAuditEvent(
      {
        auditRecordId: `test_store:${actorType}`,
        moduleKey: 'entry.books',
        category: 'operational.mutation',
        action: `test.action.${actorType}`,
        outcome: 'success',
        tenantScope: { entityId: 'default', ledgerId: 1 },
        identities: {
          initiatingPrincipal: { id: `actor-${actorType}`, type: actorType, label: `Label ${actorType}` },
          technicalProducer: 'entry.books',
        },
        links: { sourceActionRef: `test.${actorType}` },
      },
      { previousDigest: prev }
    );
    chain.push(ev);
    prev = ev.integrity.digest;
  }

  assert.equal(verifyAuditChainIntegrity(chain).valid, true);

  // Tamper with one actor ID — integrity check MUST fail
  const tampered = chain.map((e, idx) =>
    idx === 1
      ? {
          ...e,
          identities: {
            ...e.identities,
            initiatingPrincipal: { ...e.identities.initiatingPrincipal, id: 'forged-actor' },
          },
        }
      : e
  );
  const res = verifyAuditChainIntegrity(tampered);
  assert.equal(res.valid, false);
  assert.equal(res.failures[0].reason, 'DIGEST_MISMATCH');
});

test('#1103 AC-03: lossless read-only adapters project module-owned records without mutating local stores', () => {
  const taxEv = adaptTaxPeriodAudit({ id: 7, ledger_id: 1, period_id: 22, to_status: 'LODGED', changed_by: 'tax_officer_1', changed_at: '2026-12-20T00:00:00Z' });
  assert.equal(taxEv.moduleKey, 'entry.tax');
  assert.equal(taxEv.identities.initiatingPrincipal.id, 'tax_officer_1');
  assert.equal(taxEv.links.sourceRecordRef, 'tax_periods:22');

  const loanEv = adaptLoanStatementAudit({ id: 3, ledger_id: 1, facility_id: 9, created_at: '2026-12-20T00:00:00Z' });
  assert.equal(loanEv.moduleKey, 'entry.loan');
  assert.equal(loanEv.identities.initiatingPrincipal.type, 'system');

  const outboxEv = adaptOutboxEvent(
    { id: 12, idempotency_key: 'ap-1', event_type: 'PAYABLES_INVOICE_POSTED', status: 'posted', ledger_id: 1, entity_id: 'default', ledger_event_id: 5, journal_entry_id: 99 },
    { moduleKey: 'entry.books.ap', tableName: 'payables_events_outbox' }
  );
  assert.equal(outboxEv.links.booksEventId, 5);
  assert.equal(outboxEv.links.booksJournalEntryId, 99);
});

test('#1103 AC-04: cross-store traversal connects Receivables -> Outbox -> Books Inbox and Catalog Promotion -> Books Audit without diagnostic trace IDs', async () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  ensureLedgerEventsSchema(booksDb);
  const ledger = createLedger(booksDb);
  const arClearingAcc = ledger.createAccount({
    ledgerId: 1, code: '1195', name: 'AR Cash Clearing', type: 'asset',
    isControlAccount: true, ownerModuleKey: 'entry.books.ar', controlRole: 'ar_cash_clearing',
  });
  const arUnappliedAcc = ledger.createAccount({
    ledgerId: 1, code: '2195', name: 'AR Unapplied Customer Cash', type: 'liability',
    isControlAccount: true, ownerModuleKey: 'entry.books.ar', controlRole: 'ar_unapplied_cash',
  });
  createPostingRulesService(booksDb, ledger).upsertPostingRule({
    ledgerId: 1, moduleKey: 'entry.books.ar', eventType: 'ar_cash_received',
    description: 'AR cash receipt', debitAccountId: Number(arClearingAcc.id), creditAccountId: Number(arUnappliedAcc.id),
  });

  const seededUser = booksDb.prepare('SELECT id, username FROM users ORDER BY id ASC LIMIT 1').get();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: Number(seededUser.id), username: seededUser.username, role: 'operator', permissions: ['ledger.view'] };
    req.ctx = { db: booksDb, ledger };
    next();
  });
  app.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => booksDb, ledger, audit: null,
    requireAuth: (_req, _res, next) => next(),
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_u, lid) => Number(lid || 1),
  }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const arDb = openReceivablesDatabase(':memory:');
    const arSvc = createReceivablesService(arDb);
    const cust = arSvc.createCustomer({ ledgerId: 1, customerCode: 'C-TRAV', legalName: 'Traversal Co', paymentTermsDays: 30 });
    arSvc.recordReceipt({
      ledgerId: 1, customerId: cust.id, receiptDate: '2026-12-20', method: 'EFT',
      reference: 'TRAV-1', totalCents: 15000, entityId: 'default', requestId: 'req-trav-1',
      actor: { id: 'clerk-9', type: 'human', label: 'Clerk Nine' },
    });
    const dispatched = await arSvc.dispatchReceivablesOutbox({ erpBooksBaseUrl: baseUrl, ledgerId: 1, authHeaders: {} });
    assert.equal(dispatched.posted, 1);
    const outboxRow = arDb.prepare('SELECT * FROM ar_events_outbox ORDER BY id DESC LIMIT 1').get();

    // Traverse purely from journalEntryId across separate Receivables and Books SQLite stores
    const traverser = createCrossStoreAuditTraverser({
      booksDb,
      satelliteStores: [
        { db: arDb, moduleKey: 'entry.books.ar', outboxTable: 'ar_events_outbox', operationalAuditTable: 'ar_operational_audit' },
      ],
    });
    const trail = traverser.traverse({ ledgerId: 1, journalEntryId: outboxRow.journal_entry_id });
    assert.equal(trail.integrity.valid, true);
    const ids = trail.events.map((e) => e.auditRecordId);
    assert.ok(ids.some((id) => id.startsWith('ar_operational_audit:')), `Expected ar_operational_audit in ${JSON.stringify(ids)}`);
    assert.ok(ids.some((id) => id.startsWith('ar_events_outbox:')), `Expected ar_events_outbox in ${JSON.stringify(ids)}`);
    assert.ok(ids.some((id) => id.startsWith('ledger_events_inbox:')), `Expected ledger_events_inbox in ${JSON.stringify(ids)}`);
    for (const ev of trail.events) {
      assert.equal(ev.identities.initiatingPrincipal.id, 'clerk-9');
    }

    // Also verify Catalog Admin promotion traversal via promotionCorrelationId
    applyConfigPackage(
      { schemaVersion: 1, systemSettings: null, accounts: [], taxSettings: null, taxCodes: [], roles: [], departments: [], recurringTemplates: [], openingBalances: null },
      booksDb,
      {
        actorUsername: 'cat_admin',
        packageVersion: 'v2.0.0',
        migrationMeta: { packageId: 7, version: 'v2.0.0', stageTransition: 'TEST -> PROD', catalogActorId: 'cat-44', promotionCorrelationId: 'corr-xyz-99' },
      }
    );
    const promoTrail = traverser.traverse({ promotionCorrelationId: 'corr-xyz-99' });
    assert.equal(promoTrail.integrity.valid, true);
    assert.equal(promoTrail.events.length, 1);
    assert.equal(promoTrail.events[0].identities.initiatingPrincipal.id, 'cat-44');
    assert.equal(promoTrail.events[0].identities.initiatingPrincipal.type, 'catalog_admin');
  } finally {
    server.close();
  }
});
