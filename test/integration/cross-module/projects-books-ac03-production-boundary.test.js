import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openProjectsDatabase } from '../../../apps/projects/db.js';
import { createProjectsApp } from '../../../apps/projects/app.js';

function seedAccounts(ledger, ledgerId) {
  const existing = ledger.listAccounts(ledgerId);
  const ensure = (code, name, type, match) => existing.find(match) || ledger.createAccount({ ledgerId, code, name, type });
  const expense = ensure('5100', 'Project Cost Expense', 'expense', (a) => a.type === 'expense' && /project cost/i.test(a.name));
  const wip = ensure('1450', 'Contract Asset Billable WIP', 'asset', (a) => a.type === 'asset' && /contract asset|billable wip/i.test(a.name));
  const cip = ensure('1460', 'Project CIP Work In Progress', 'asset', (a) => a.type === 'asset' && /project cip|capital work/i.test(a.name));
  const liability = ensure('2450', 'Contract Liability Deferred Revenue', 'liability', (a) => a.type === 'liability' && /contract liability/i.test(a.name));
  const revenue = ensure('4100', 'Project Contract Revenue', 'income', (a) => a.type === 'income' && /revenue/i.test(a.name));
  const cash = ensure('1110', 'Operating Cash', 'asset', (a) => a.type === 'asset' && /cash|bank/i.test(a.name));
  return { expense, wip, cip, liability, revenue, cash };
}

test('#1181 AC-03: mounted Projects producer and Books receiver enforce the approved cost/WIP/PoC production boundary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-projects-books-ac03-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const accounts = seedAccounts(ledger, ledgerId);

  // Authoritative source cost already recognised in Books (no Project fact seeded directly into receiver).
  const source = ledgerEvents.processLedgerEvent({
    idempotencyKey: 'source-cost-001',
    eventType: 'operational.expense',
    sourceSystem: 'entry.books',
    verifiedModuleProducer: true,
    ledgerId,
    entityId: 'default',
    effectiveDate: '2026-12-01',
    externalRef: 'source-cost-001',
    description: 'Authoritative source project cost',
    payload: { amountCents: 50000, debitAccountId: accounts.expense.id, creditAccountId: accounts.cash.id },
  });

  const dataDir = path.join(dir, 'projects-data');
  const projectsDb = openProjectsDatabase(path.join(dataDir, 'apps', 'projects', 'default.db'));
  const app = express();
  app.use(express.json());
  app.use('/projects', createProjectsApp({
    express,
    dataDir,
    requireAuth: (req, _res, next) => { req.user = { username: 'projects.operator' }; next(); },
    getLedgerId: () => ledgerId,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/projects/api/v1`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    projectsDb.close();
    booksDb.close();
  });

  const call = async (method, requestPath, body, idemKey = null) => {
    const headers = { 'Content-Type': 'application/json' };
    if (idemKey) headers['Idempotency-Key'] = idemKey;
    const res = await fetch(`${base}${requestPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };

  const project = await call('POST', '/projects', { projectCode: 'PRJ-1181', name: 'AC03 Project', accountingTrack: 'CLIENT_BILLABLE_WIP', revenueMethod: 'PERCENTAGE_OF_COMPLETION', contractValueCents: 200000 });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const projectId = project.body.project.id;
  const wbs = await call('POST', `/projects/${projectId}/wbs`, { wbsCode: '1.1', name: 'AC03 WIP', costTreatment: 'ACCUMULATE_CLIENT_WIP' });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const wbsId = wbs.body.wbs.id;

  const costBody = {
    wbsElementId: wbsId, amountCents: 50000, costType: 'M', effectiveDate: '2026-12-10',
    currency: 'AUD', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:source-cost-001',
    sourceBooksEventId: String(source.eventId), description: 'Allocated source cost',
  };
  const cost = await call('POST', `/projects/${projectId}/costs`, costBody, 'cost-op-001');
  assert.equal(cost.status, 201, JSON.stringify(cost.body));
  assert.equal(cost.body.outboxEvent.outboxEventId > 0, true);
  const costReplay = await call('POST', `/projects/${projectId}/costs`, costBody, 'cost-op-001');
  assert.equal(costReplay.status, 201);
  assert.equal(costReplay.body.idempotentReplay, true);
  assert.equal(costReplay.body.costEntryId, cost.body.costEntryId);
  const costConflict = await call('POST', `/projects/${projectId}/costs`, { ...costBody, amountCents: 50001 }, 'cost-op-001');
  assert.equal(costConflict.status, 409);
  assert.equal(costConflict.body.code, 'PROJECT_COST_IDEMPOTENCY_CONFLICT');

  const wip = await call('POST', `/projects/${projectId}/wip/accumulate`, {
    wbsElementId: wbsId, costEntryId: cost.body.costEntryId, amountCents: 50000, effectiveDate: '2026-12-11',
    sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:source-cost-001',
    sourceBooksEventId: String(source.eventId), currency: 'AUD',
  }, 'wip-acc-001');
  assert.equal(wip.status, 201, JSON.stringify(wip.body));
  const release = await call('POST', `/projects/${projectId}/wip/release`, {
    wbsElementId: wbsId, costEntryId: cost.body.costEntryId, accumulationReference: 'wip-acc-001',
    amountCents: 50000, effectiveDate: '2026-12-12', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:source-cost-001', sourceBooksEventId: String(source.eventId), currency: 'AUD',
  }, 'wip-rel-001');
  assert.equal(release.status, 201, JSON.stringify(release.body));
  const poc = await call('POST', `/projects/${projectId}/poc/revalue`, {
    valuationPeriod: '2026-12', asOfDate: '2026-12-31', eligibleCostCents: 50000,
    estimatedTotalCostCents: 100000, transactionPriceCents: 200000, cumulativeBillingsCents: 60000,
    currency: 'AUD', sourceModuleKey: 'entry.books', sourceRecordRef: 'project:PRJ-1181',
    sourceBooksEventId: String(source.eventId),
  }, 'poc-op-001');
  assert.equal(poc.status, 201, JSON.stringify(poc.body));

  // Dispatch all queued Projects facts through the real outbox adapter to the Books receiver service.
  const realFetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    try {
      const result = ledgerEvents.processLedgerEvent({
        idempotencyKey: init.headers['Idempotency-Key'],
        eventType: request.eventType,
        eventVersion: request.eventVersion,
        sourceSystem: request.sourceSystem,
        ledgerId: request.ledgerId,
        entityId: request.entityId,
        effectiveDate: request.effectiveDate,
        externalRef: request.externalRef,
        description: request.description,
        payload: request.payload,
        verifiedModuleProducer: true,
        verifiedProvenance: true,
        provenance: request.provenance ?? null,
      });
      return { ok: true, status: 200, json: async () => result };
    } catch (error) {
      return { ok: false, status: error.status || 400, json: async () => ({ code: error.code, error: error.message, details: error.details }) };
    }
  };
  const service = (await import('../../../apps/projects/service.js')).createProjectsService(projectsDb);
  const dispatched = await service.dispatchProjectsOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: realFetch, ledgerId, moduleGuid: 'projects-guid-1181' });
  assert.equal(dispatched.results.every((r) => r.status === 'posted'), true, JSON.stringify(dispatched));

  // Every accepted Projects outbox fact is durably acknowledged with Books event + journal identity.
  const posted = projectsDb.prepare("SELECT idempotency_key, status, journal_entry_id, ledger_event_id, event_type, event_version FROM project_events_outbox ORDER BY id").all();
  assert.equal(posted.length, 4);
  for (const row of posted) {
    assert.equal(row.status, 'posted');
    assert.ok(Number(row.journal_entry_id) > 0);
    assert.ok(Number(row.ledger_event_id) > 0);
  }
  const costRow = posted.find((row) => row.event_type === 'PROJECT_COST_ALLOCATED');
  assert.equal(Number(costRow.event_version), 2);

  const inbox = booksDb.prepare('SELECT event_type, COUNT(*) AS c FROM ledger_events_inbox GROUP BY event_type ORDER BY event_type').all();
  assert.ok(inbox.some((row) => row.event_type === 'PROJECT_COST_ALLOCATED' && row.c === 1));
  assert.ok(inbox.some((row) => row.event_type === 'PROJECT_BILLABLE_WIP_ACCUMULATED' && row.c === 1));
  assert.ok(inbox.some((row) => row.event_type === 'PROJECT_BILLABLE_WIP_RELEASED' && row.c === 1));
  assert.ok(inbox.some((row) => row.event_type === 'PROJECT_POC_REVALUED' && row.c === 1));

  // Ineligible cost is rejected for billable WIP accumulation; over-release fails closed.
  const abnormal = await call('POST', `/projects/${projectId}/costs`, {
    ...costBody, amountCents: 50000, isAbnormalRework: true,
  }, 'cost-op-abnormal-001');
  assert.equal(abnormal.status, 201, JSON.stringify(abnormal.body));
  const ineligible = await call('POST', `/projects/${projectId}/wip/accumulate`, {
    wbsElementId: wbsId, costEntryId: abnormal.body.costEntryId, amountCents: 50000, effectiveDate: '2026-12-11',
    sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:source-cost-001',
    sourceBooksEventId: String(source.eventId), currency: 'AUD',
  }, 'wip-acc-ineligible-001');
  assert.equal(ineligible.status, 422);
  assert.equal(ineligible.body.code, 'WIP_ACCUMULATION_INELIGIBLE');
  const overRelease = await call('POST', `/projects/${projectId}/wip/release`, {
    wbsElementId: wbsId, costEntryId: cost.body.costEntryId, accumulationReference: 'wip-acc-001',
    amountCents: 50001, effectiveDate: '2026-12-12', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:source-cost-001', sourceBooksEventId: String(source.eventId), currency: 'AUD',
  }, 'wip-rel-over-001');
  assert.equal(overRelease.status, 422);
  assert.equal(overRelease.body.code, 'WIP_RELEASE_EXCEEDS_ACCUMULATED');

  // Correction linkage must target an accepted outbox fact and carry a positive sequence.
  const badCorrection = await call('POST', `/projects/${projectId}/costs`, {
    ...costBody, correctionOfEventId: 'missing-event-999', correctionSequence: 1,
  }, 'cost-op-bad-corr-001');
  assert.equal(badCorrection.status, 404);
  assert.equal(badCorrection.body.code, 'CORRECTION_ORIGINAL_NOT_FOUND');
  const correction = await call('POST', `/projects/${projectId}/costs`, {
    ...costBody, correctionOfEventId: String(cost.body.outboxEvent.outboxEventId), correctionSequence: 1,
  }, 'cost-op-correction-001');
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  const correctionOutbox = projectsDb.prepare('SELECT payload_json FROM project_events_outbox WHERE idempotency_key = ?').get('cost-op-correction-001');
  const correctionPayload = JSON.parse(correctionOutbox.payload_json);
  assert.equal(correctionPayload.originalEventId, String(cost.body.outboxEvent.outboxEventId));
  assert.equal(correctionPayload.correctionSequence, 1);

  // Books rejects invalid schema shapes/currency and period restrictions.
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'cost-bad-currency-1181', eventType: 'PROJECT_COST_ALLOCATED', eventVersion: 2,
    sourceSystem: 'entry.projects', verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10',
    payload: {
      projectId, wbsElementId: wbsId, costEntryId: cost.body.costEntryId, costType: 'M',
      effectiveTreatment: 'ACCUMULATE_CLIENT_WIP', amountCents: 50000, currency: 'aud',
      effectiveDate: '2026-12-10', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:source-cost-001',
      sourceBooksEventId: String(source.eventId), allocationIdentity: 'cost-op-001', allocationRevision: 1,
    },
  }), (err) => err.code === 'EVENT_SCHEMA_VALIDATION_FAILED');
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'poc-bad-period-1181', eventType: 'PROJECT_POC_REVALUED', sourceSystem: 'entry.projects',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-31',
    payload: {
      projectId, valuationPeriod: '2026-11', asOfDate: '2026-12-31', measurementMethod: 'COST_TO_COST',
      eligibleCostCents: 50000, estimatedTotalCostCents: 100000, transactionPriceCents: 200000,
      cumulativeEarnedRevenueCents: 100000, cumulativeBillingsCents: 60000,
      contractAssetCents: 40000, contractLiabilityCents: 0, amountCents: 40000,
      currency: 'AUD', effectiveDate: '2026-12-31', valuationRevision: 2, operationIdentity: 'poc-bad-period',
    },
  }), (err) => err.code === 'INVALID_PROJECT_POC_PERIOD');

  // Books rejects wrong producer scope and retired umbrella WIP recognition.
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'wrong-scope-001', eventType: 'PROJECT_COST_ALLOCATED', eventVersion: 2,
    sourceSystem: 'entry.assets', verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10',
    payload: { ...costBody, currency: 'AUD' },
  }), (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER');

  // Reusing a Books idempotency key with a different payload fails closed without a duplicate journal.
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'cost-op-001', eventType: 'PROJECT_COST_ALLOCATED', eventVersion: 2,
    sourceSystem: 'entry.projects', verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10',
    payload: {
      projectId, wbsElementId: wbsId, costEntryId: cost.body.costEntryId, costType: 'M',
      effectiveTreatment: 'ACCUMULATE_CLIENT_WIP', amountCents: 50001, currency: 'AUD',
      effectiveDate: '2026-12-10', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:source-cost-001',
      sourceBooksEventId: String(source.eventId), allocationIdentity: 'cost-op-001', allocationRevision: 1,
    },
  }), (err) => err.status === 409);
  const beforeCount = Number(booksDb.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c);
  const genericReplayFirst = ledgerEvents.processLedgerEvent({
    idempotencyKey: 'generic-replay-1181', eventType: 'operational.expense', sourceSystem: 'entry.books',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10', payload: { amountCents: 1000, debitAccountId: accounts.expense.id, creditAccountId: accounts.cash.id },
  });
  const genericReplaySecond = ledgerEvents.processLedgerEvent({
    idempotencyKey: 'generic-replay-1181', eventType: 'operational.expense', sourceSystem: 'entry.books',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10', payload: { amountCents: 1000, debitAccountId: accounts.expense.id, creditAccountId: accounts.cash.id },
  });
  assert.equal(genericReplaySecond.idempotentReplay, true);
  assert.equal(genericReplaySecond.journalEntryId, genericReplayFirst.journalEntryId);
  assert.equal(Number(booksDb.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c), beforeCount + 1);

  // Retired umbrella WIP recognition is rejected fail-closed.
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'wip-retired-1181', eventType: 'PROJECT_WIP_RECOGNIZED', sourceSystem: 'entry.projects',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-10', payload: { amountCents: 1000 },
  }), (err) => err.code === 'PROJECT_EVENT_TYPE_RETIRED');
});
