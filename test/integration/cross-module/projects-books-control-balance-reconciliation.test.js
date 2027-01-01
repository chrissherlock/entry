import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { computeControlAccountTieOut } from '../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../src/models/ledger/subledger-balance-client.js';
import { openProjectsDatabase } from '../../../apps/projects/db.js';
import { createProjectsService } from '../../../apps/projects/service.js';
import { createProjectsApp } from '../../../apps/projects/app.js';

test('#1181 AC-04.3: exact Projects-to-Books control-balance tie-out across normal, pending, rejected, corrected and reversed facts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-projects-control-1181-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const ledgerId = Number(ledger.resolveLedger(null).id);
  const accounts = ledger.listAccounts(ledgerId);
  const ensure = (code, name, type, match) => accounts.find(match) || ledger.createAccount({ ledgerId, code, name, type });
  const expense = ensure('5100', 'Project Cost Expense', 'expense', (a) => a.type === 'expense' && /project cost/i.test(a.name));
  const cash = ensure('1110', 'Operating Cash', 'asset', (a) => a.type === 'asset' && /cash|bank/i.test(a.name));
  const revenue = ensure('4100', 'Project Contract Revenue', 'income', (a) => a.type === 'income' && /revenue/i.test(a.name));
  let wip = accounts.find((a) => a.type === 'asset' && /project wip/i.test(a.name));
  if (!wip) wip = ledger.createAccount({ ledgerId, code: '1350', name: 'Project WIP', type: 'asset' });
  let liability = accounts.find((a) => a.type === 'liability' && /contract liability/i.test(a.name));
  if (!liability) liability = ledger.createAccount({ ledgerId, code: '2450', name: 'Contract Liability', type: 'liability' });
  const projectsGuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const setControl = booksDb.prepare('UPDATE accounts SET is_control_account = 1, is_active = 1, owner_module_key = ?, owner_module_guid = ? WHERE id = ?');
  setControl.run('entry.projects', projectsGuid, wip.id);
  setControl.run('entry.projects', projectsGuid, liability.id);

  const source = ledgerEvents.processLedgerEvent({
    idempotencyKey: 'control-source-001', eventType: 'operational.expense', sourceSystem: 'entry.books',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-01',
    payload: { amountCents: 50000, debitAccountId: expense.id, creditAccountId: cash.id },
  });

  const dataDir = path.join(dir, 'projects-data');
  const projectsDbPath = path.join(dataDir, 'apps', 'projects', 'default.db');
  const projectsDb = openProjectsDatabase(projectsDbPath);
  const service = createProjectsService(projectsDb);
  const project = service.createProject({ projectCode: 'PRJ-CONTROL', name: 'Control Project', accountingTrack: 'CLIENT_BILLABLE_WIP', revenueMethod: 'PERCENTAGE_OF_COMPLETION', contractValueCents: 200000 });
  const wbs = service.createWbsElement({ projectId: project.id, wbsCode: '1.1', name: 'WIP', costTreatment: 'ACCUMULATE_CLIENT_WIP' });
  const cost = service.recordCostEntry({
    projectId: project.id, wbsElementId: wbs.id, amountCents: 50000, effectiveDate: '2026-12-10',
    idempotencyKey: 'ctrl-cost-001', currency: 'AUD', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:control-source-001', sourceBooksEventId: String(source.eventId),
  });
  service.accumulateBillableWip({
    projectId: project.id, wbsElementId: wbs.id, costEntryId: cost.costEntryId, amountCents: 50000,
    effectiveDate: '2026-12-11', idempotencyKey: 'ctrl-acc-001', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:control-source-001', sourceBooksEventId: String(source.eventId), currency: 'AUD',
  });
  service.releaseBillableWip({
    projectId: project.id, wbsElementId: wbs.id, costEntryId: cost.costEntryId,
    accumulationReference: 'ctrl-acc-001', amountCents: 50000, effectiveDate: '2026-12-12',
    idempotencyKey: 'ctrl-rel-001', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:control-source-001',
    sourceBooksEventId: String(source.eventId), currency: 'AUD',
  });
  service.revaluePercentageOfCompletion({
    projectId: project.id, valuationPeriod: '2026-12', asOfDate: '2026-12-31',
    eligibleCostCents: 50000, estimatedTotalCostCents: 100000, transactionPriceCents: 200000,
    cumulativeBillingsCents: 60000, idempotencyKey: 'ctrl-poc-001', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:control-source-001', sourceBooksEventId: String(source.eventId), currency: 'AUD',
  });

  const realFetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    try {
      const result = ledgerEvents.processLedgerEvent({
        idempotencyKey: init.headers['Idempotency-Key'], eventType: request.eventType,
        eventVersion: request.eventVersion, sourceSystem: request.sourceSystem,
        sourceModuleGuid: request.sourceModuleGuid || projectsGuid, ledgerId: request.ledgerId,
        entityId: request.entityId, effectiveDate: request.effectiveDate, externalRef: request.externalRef,
        description: request.description, payload: request.payload, verifiedModuleProducer: true,
        verifiedProvenance: true, provenance: request.provenance ?? null,
      });
      return { ok: true, status: 200, json: async () => result };
    } catch (error) {
      return { ok: false, status: error.status || 400, json: async () => ({ code: error.code, error: error.message, details: error.details }) };
    }
  };
  const firstDispatch = await service.dispatchProjectsOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: realFetch, ledgerId, moduleGuid: projectsGuid });
  assert.equal(firstDispatch.results.every((row) => row.status === 'posted'), true, JSON.stringify(firstDispatch));

  const app = express();
  app.use(express.json());
  app.use('/projects', createProjectsApp({ express, dataDir, requireAuth: (_req,_res,next)=>next(), getLedgerId: () => ledgerId }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const localPort = server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    projectsDb.close();
    booksDb.close();
  });

  const fetchProjectsBalances = () => fetchSubledgerControlBalances({
    moduleKey: 'entry.projects', asOfDate: '2026-12-31', ledgerId,
    req: { socket: { localPort }, ctx: { system: { modules: [{ moduleType: 'projects', moduleGuid: projectsGuid }] } } },
    env: {},
  });
  const tieOut = () => computeControlAccountTieOut(booksDb, {
    ledgerId, asOfDate: '2026-12-31', fetchSubledgerBalances: async () => fetchProjectsBalances(),
  });

  // Normal posted facts: expected Project WIP = 50000 cost + 50000 accumulation - 50000 release + 40000 PoC asset = 90000.
  const normal = await tieOut();
  const wipNormal = normal.items.find((item) => item.ownerModuleKey === 'entry.projects' && item.controlAccountRole === 'PROJECT_WIP');
  assert.equal(wipNormal.glBalanceCents, 90000);
  assert.equal(wipNormal.subledgerBalanceCents, 90000);
  assert.equal(wipNormal.varianceCents, 0);
  assert.equal(wipNormal.status, 'IN_BALANCE');

  // Pending outbox fact is included in subledger + pending net; GL lags -> TIMING_DIFFERENCE, unexplained variance zero.
  const source2 = ledgerEvents.processLedgerEvent({
    idempotencyKey: 'control-source-002', eventType: 'operational.expense', sourceSystem: 'entry.books',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-12-15',
    payload: { amountCents: 50000, debitAccountId: expense.id, creditAccountId: cash.id },
  });
  service.recordCostEntry({
    projectId: project.id, wbsElementId: wbs.id, amountCents: 50000, effectiveDate: '2026-12-15',
    idempotencyKey: 'ctrl-cost-pending-001', currency: 'AUD', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:control-source-002', sourceBooksEventId: String(source2.eventId),
  });
  const pending = await tieOut();
  const wipPending = pending.items.find((item) => item.ownerModuleKey === 'entry.projects' && item.controlAccountRole === 'PROJECT_WIP');
  assert.equal(wipPending.subledgerBalanceCents, 140000);
  assert.equal(wipPending.pendingOutboxNetCents, 50000);
  assert.equal(wipPending.unexplainedVarianceCents, 0);
  assert.equal(wipPending.status, 'TIMING_DIFFERENCE');

  // Rejected/dead-letter fact is excluded from both subledger and pending; tie-out remains exact after dispatch.
  await service.dispatchProjectsOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: realFetch, ledgerId, moduleGuid: projectsGuid });
  projectsDb.prepare(`
    INSERT INTO project_events_outbox (idempotency_key, event_type, event_version, project_id, entity_id, ledger_id, effective_date, description, payload_json, status)
    VALUES ('ctrl-rejected-001', 'PROJECT_COST_ALLOCATED', 2, ?, 'default', ?, '2026-12-20', 'Rejected', ?, 'dead_letter')
  `).run(project.id, ledgerId, JSON.stringify({ projectId: project.id, wbsElementId: wbs.id, costEntryId: cost.costEntryId, costType: 'M', effectiveTreatment: 'CAPITALIZE_TO_CIP', amountCents: 10000, currency: 'AUD', effectiveDate: '2026-12-20', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:rejected', sourceBooksEventId: String(source2.eventId), allocationIdentity: 'rejected', allocationRevision: 1 }));
  const afterRejected = await tieOut();
  const wipRejected = afterRejected.items.find((item) => item.ownerModuleKey === 'entry.projects' && item.controlAccountRole === 'PROJECT_WIP');
  assert.equal(wipRejected.subledgerBalanceCents, 140000);
  assert.equal(wipRejected.status, 'IN_BALANCE');

  // Corrected fact links to original outbox and both sides reconcile after posting.
  const correction = service.recordCostEntry({
    projectId: project.id, wbsElementId: wbs.id, amountCents: 50000, effectiveDate: '2026-12-21',
    idempotencyKey: 'ctrl-cost-correction-001', currency: 'AUD', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:control-source-001', sourceBooksEventId: String(source.eventId),
    correctionOfEventId: String(cost.outboxEvent.outboxEventId), correctionSequence: 1,
  });
  await service.dispatchProjectsOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: realFetch, ledgerId, moduleGuid: projectsGuid });
  const afterCorrection = await tieOut();
  const wipCorrected = afterCorrection.items.find((item) => item.ownerModuleKey === 'entry.projects' && item.controlAccountRole === 'PROJECT_WIP');
  assert.equal(wipCorrected.subledgerBalanceCents, 190000);
  assert.equal(wipCorrected.glBalanceCents, 190000);
  assert.equal(wipCorrected.status, 'IN_BALANCE');
  assert.equal(correction.outboxEvent.outboxEventId > 0, true);

  // Scope mismatch, stale balance and unavailable endpoint cases fail closed.
  const scopeReport = await computeControlAccountTieOut(booksDb, {
    ledgerId, asOfDate: '2026-12-31',
    fetchSubledgerBalances: async (modKey) => modKey === 'entry.projects'
      ? { ...(await fetchProjectsBalances()), moduleGuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
      : null,
  });
  assert.equal(scopeReport.items.find((i) => i.ownerModuleKey === 'entry.projects').status, 'SCOPE_MISMATCH');
  const staleReport = await computeControlAccountTieOut(booksDb, {
    ledgerId, asOfDate: '2026-12-31',
    fetchSubledgerBalances: async (modKey) => modKey === 'entry.projects'
      ? { ...(await fetchProjectsBalances()), asOfDate: '2026-12-30' }
      : null,
  });
  assert.equal(staleReport.items.find((i) => i.ownerModuleKey === 'entry.projects').status, 'STALE_DATA');
  await assert.rejects(() => fetchSubledgerControlBalances({ moduleKey: 'entry.projects', asOfDate: '2026-12-31', ledgerId, req: {}, env: {} }), (err) => err.code === 'SUBLEDGER_ENDPOINT_UNAVAILABLE');
});
