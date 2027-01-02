import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureBusinessActionSchema,
  createBusinessAction,
  getBusinessAction,
  registerBusinessActionEvidence,
  resolveBusinessActionIdFromAuditRecord,
  buildBusinessActionReport,
  listBusinessActionReportAudits,
} from '../../../src/models/shared/business-action-lineage.js';
import { createModuleMutationAuditMiddleware } from '../../../src/models/shared/module-audit-adapter.js';

function setup() {
  const db = new DatabaseSync(':memory:');
  ensureBusinessActionSchema(db);
  return db;
}

test('#1127 AC-02/AC-04: Business Action ID is durable, distinct, supports child actions and resolves audit records', () => {
  const db = setup();
  try {
    const root = createBusinessAction(db, {
      actionKey: 'POST /payables/api/v1/invoices',
      title: 'Record supplier invoice',
      initiatingModule: 'entry.books.ap',
      initiatingPrincipal: { id: 'u-1', type: 'human', label: 'Alex Maker' },
      tenantId: 'tenant-a',
      entityId: 'entity-a',
      ledgerId: 1,
    });
    assert.match(root.action.businessActionId, /^ba_[0-9a-f-]{36}$/);
    assert.doesNotMatch(root.action.businessActionId, /[0-9]{13}/);
    const reused = createBusinessAction(db, { businessActionId: root.action.businessActionId, actionKey: 'ignored' });
    assert.equal(reused.created, false);
    const child = createBusinessAction(db, {
      parentBusinessActionId: root.action.businessActionId,
      actionKey: 'POST /loans/api/v1/tranches/1/hedges',
      title: 'Link hedge instrument',
      initiatingModule: 'entry.loan',
      initiatingPrincipal: { id: 'svc-loan', type: 'service', label: 'Loan Service' },
      tenantId: 'tenant-a',
      entityId: 'entity-a',
      ledgerId: 1,
    });
    assert.equal(child.action.rootBusinessActionId, root.action.businessActionId);
    assert.equal(child.action.parentBusinessActionId, root.action.businessActionId);
    const auditRef = 'module_audit_events:entry.books.ap:audit-1';
    registerBusinessActionEvidence(db, {
      businessActionId: root.action.businessActionId,
      moduleKey: 'entry.books.ap',
      evidenceType: 'module_audit',
      action: 'payables.invoice.create',
      outcome: 'success',
      actor: { id: 'u-1', type: 'human', label: 'Alex Maker' },
      summary: 'Supplier invoice INV-1 recorded',
      sourceAuditRef: auditRef,
      sourceRecordRef: 'payables_invoices:1',
      idempotencyKey: 'inv-1',
    });
    const duplicate = registerBusinessActionEvidence(db, {
      businessActionId: root.action.businessActionId,
      moduleKey: 'entry.books.ap',
      evidenceType: 'module_audit',
      action: 'payables.invoice.create',
      outcome: 'success',
      actor: { id: 'u-1', type: 'human', label: 'Alex Maker' },
      summary: 'Supplier invoice INV-1 recorded',
      sourceAuditRef: auditRef,
      sourceRecordRef: 'payables_invoices:1',
      idempotencyKey: 'inv-1',
    });
    assert.equal(duplicate.deduplicated, true);
    const resolved = resolveBusinessActionIdFromAuditRecord(db, auditRef);
    assert.equal(resolved.rootBusinessActionId, root.action.businessActionId);
    const modAudit = createModuleMutationAuditMiddleware({
      moduleKey: 'entry.loan',
      getDb: () => null,
    });
    assert.equal(typeof modAudit, 'function');
  } finally {
    db.close();
  }
});

test('#1127 AC-03/AC-04/AC-05: report traverses module/Books/external evidence, filters restricted data and audits generation', () => {
  const db = setup();
  try {
    const root = createBusinessAction(db, {
      actionKey: 'POST /stock/api/v1/purchases',
      title: 'Receive stock and post supplier purchase',
      initiatingModule: 'entry.stock',
      initiatingPrincipal: { id: 'u-1', type: 'human', label: 'Alex Maker' },
      tenantId: 'tenant-a', entityId: 'entity-a', ledgerId: 1,
      initiatedAt: '2027-01-02T10:00:00.000Z',
    });
    const id = root.action.businessActionId;
    const audits = [];
    const add = (input) => {
      const out = registerBusinessActionEvidence(db, { businessActionId: id, ...input });
      if (input.sourceAuditRef) audits.push(input.sourceAuditRef);
      return out;
    };
    add({ moduleKey: 'entry.stock', evidenceType: 'module_audit', category: 'operational.mutation', action: 'stock.purchase.receive', outcome: 'success', occurredAt: '2027-01-02T10:00:01.000Z', actor: { id: 'u-1', type: 'human', label: 'Alex Maker' }, summary: 'Stock receipt recorded', sourceAuditRef: 'module_audit_events:entry.stock:11', sourceRecordRef: 'stock_receipts:1' });
    add({ moduleKey: 'entry.stock', evidenceType: 'delivery_attempt', category: 'integration.delivery', action: 'stock.outbox.dispatch', outcome: 'success', occurredAt: '2027-01-02T10:00:02.000Z', actor: { id: 'system:stock', type: 'system', label: 'Stock outbox' }, summary: 'Outbox event delivered', sourceAuditRef: 'stock_outbox:21', sourceRecordRef: 'stock_outbox:21' });
    add({ moduleKey: 'entry.books', evidenceType: 'ledger_posting', category: 'financial.posting', action: 'books.ledger_event.posted', outcome: 'success', occurredAt: '2027-01-02T10:00:03.000Z', actor: { id: 'system:books', type: 'system', label: 'Books receiver' }, summary: 'Journal posted for stock purchase', sourceAuditRef: 'ledger_events_inbox:31', sourceRecordRef: 'ledger_events_inbox:31', sourceEventRef: 'stock_outbox:21', idempotencyKey: 'stock-purchase-1', booksEventId: 31, booksJournalEntryId: 41, metadata: { amountCents: 125000 } });
    add({ moduleKey: 'entry.treasury', evidenceType: 'bank_confirmation', category: 'integration.delivery', action: 'treasury.bank.confirmation', outcome: 'success', occurredAt: '2027-01-02T10:00:04.000Z', actor: { id: 'u-2', type: 'human', label: 'Tess Treasurer' }, summary: 'Bank payment confirmed', sourceAuditRef: 'module_audit_events:entry.treasury:51', accessTier: 'banking', metadata: { accountNumber: 'SECRET-999' } });
    add({ moduleKey: 'external', evidenceType: 'external_confirmation', category: 'integration.delivery', action: 'supplier.acknowledge', outcome: 'success', occurredAt: '2027-01-02T10:00:05.000Z', actor: { id: 'external:supplier', type: 'external', label: 'Supplier' }, summary: 'Supplier acknowledged purchase order', sourceAuditRef: 'external:supplier:1', requiredCapability: null });

    const resolvedFromBooks = resolveBusinessActionIdFromAuditRecord(db, 'ledger_events_inbox:31');
    assert.equal(resolvedFromBooks.rootBusinessActionId, id);
    assert.equal(resolveBusinessActionIdFromAuditRecord(db, 'unknown:999'), null);

    const adminViewer = { id: 'admin', label: 'Admin', isAdmin: true };
    const report = buildBusinessActionReport(db, id, { viewer: adminViewer, generatedAt: '2027-01-02T10:01:00.000Z' });
    assert.equal(report.reportVersion, '1.0');
    assert.equal(report.businessActionId, id);
    assert.equal(report.heading.outcome, 'COMPLETED');
    assert.equal(report.completeness.status, 'COMPLETE');
    assert.equal(report.completeness.visibleEvidenceCount, 5);
    assert.equal(report.timeline.length, 5);
    assert.equal(report.timeline[0].moduleKey, 'entry.stock');
    assert.equal(report.timeline[2].identifiers.booksJournalEntryId, 41);
    assert.equal(report.moduleImpacts.some((m) => m.moduleKey === 'entry.books'), true);
    assert.equal(report.financialImpact.journals.length, 1);
    assert.equal(report.financialImpact.journals[0].journalEntryId, 41);
    assert.equal(report.financialImpact.journals[0].amountCents, 125000);
    assert.equal(report.externalOutcomes.length, 1);
    assert.match(report.summary.plainLanguage, /completed/i);

    const restrictedViewer = {
      id: 'auditor-1', label: 'Auditor', capabilities: ['books:journal:read', 'stock:item:read'], accessTiers: ['general'], permissions: ['audit.view'],
    };
    const restricted = buildBusinessActionReport(db, id, { viewer: restrictedViewer });
    assert.equal(restricted.completeness.status, 'RESTRICTED');
    assert.equal(restricted.completeness.restrictedEvidenceCount, 1);
    assert.equal(restricted.completeness.visibleEvidenceCount, 4);
    assert.equal(restricted.timeline.some((step) => step.moduleKey === 'entry.treasury'), false);
    assert.equal(JSON.stringify(restricted).includes('SECRET-999'), false);
    assert.match(restricted.completeness.notice, /restricted/i);

    assert.throws(() => buildBusinessActionReport(db, id, { viewer: { id: 'no-perm', permissions: [], capabilities: [] } }), (err) => err.status === 403 && err.code === 'ACTION_REPORT_FORBIDDEN');
    assert.equal(listBusinessActionReportAudits(db, id).length, 2);
  } finally {
    db.close();
  }
});

test('#1127 AC-04: report truthfully surfaces pending/failed/partial and correction outcomes', () => {
  const db = setup();
  try {
    const root = createBusinessAction(db, { actionKey: 'POST /test/action', initiatingPrincipal: { id: 'u-1', type: 'human', label: 'User' } });
    const id = root.action.businessActionId;
    registerBusinessActionEvidence(db, { businessActionId: id, moduleKey: 'entry.loans', action: 'loan.post', outcome: 'success', sourceAuditRef: 'a1', summary: 'Loan posted' });
    registerBusinessActionEvidence(db, { businessActionId: id, moduleKey: 'entry.books', action: 'books.post', outcome: 'pending', sourceAuditRef: 'a2', summary: 'Awaiting Books acknowledgement', metadata: { owner: 'outbox-worker' } });
    const partial = buildBusinessActionReport(db, id, { viewer: { isAdmin: true } });
    assert.equal(partial.heading.outcome, 'PARTIALLY_COMPLETED');
    assert.equal(partial.completeness.status, 'PARTIAL');
    assert.equal(partial.exceptionsAndOutstanding.length, 1);
    assert.equal(partial.exceptionsAndOutstanding[0].owner, 'outbox-worker');

    registerBusinessActionEvidence(db, { businessActionId: id, moduleKey: 'entry.books', action: 'books.reverse', outcome: 'success', sourceAuditRef: 'a3', summary: 'Journal reversed', booksJournalEntryId: 88 });
    const withCorrection = buildBusinessActionReport(db, id, { viewer: { isAdmin: true } });
    assert.equal(withCorrection.timeline.some((step) => step.action === 'books.reverse'), true);
    assert.equal(withCorrection.financialImpact.journals.some((j) => j.journalEntryId === 88), true);
  } finally {
    db.close();
  }
});
