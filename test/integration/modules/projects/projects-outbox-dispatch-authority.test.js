import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectsApp } from '../../../../apps/projects/app.js';
import { openProjectsDatabase } from '../../../../apps/projects/db.js';
import { createProjectsService } from '../../../../apps/projects/service.js';
import {
  createOutboxAuthorityHarness,
  postJson,
  AUTHORITATIVE_MODULE_GUID,
  SPOOFED_MODULE_GUID,
} from '../../../helpers/outbox-dispatch-authority.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
} from '../../../../packages/shared-config/index.js';

const RELEASER = ['projects:outbox:release'];

test('#1108 AC-03.3: Projects dispatch rejects unauthenticated, unentitled, revoked and wrong-ledger callers', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-projects-1108-'));
  const harness = await createOutboxAuthorityHarness({
    createApp: createProjectsApp,
    moduleType: 'projects',
    dataDir,
  });
  t.after(() => harness.close());

  harness.setState({ authenticated: false });
  const unauth = await postJson(harness.dispatchUrl);
  assert.equal(unauth.status, 401, 'unauthenticated caller must be rejected');

  harness.setState({ authenticated: true, capabilities: ['projects:entry:approve'], ledgerId: 1 });
  const unentitled = await postJson(harness.dispatchUrl);
  assert.equal(unentitled.status, 403, 'project entry approver without outbox release must be rejected');
  assert.equal(unentitled.data.code, 'MISSING_SUBROLE');

  harness.setState({ capabilities: RELEASER, ledgerId: 1 });
  const granted = await postJson(harness.dispatchUrl);
  assert.equal(granted.status, 200, 'granted releaser with valid ledger must be allowed');

  harness.setState({ capabilities: [], ledgerId: 1 });
  const revoked = await postJson(harness.dispatchUrl);
  assert.equal(revoked.status, 403, 'revoked outbox release grant must fail closed');

  harness.setState({ capabilities: RELEASER, ledgerId: null });
  const missingLedger = await postJson(harness.dispatchUrl);
  assert.equal(missingLedger.status, 403, 'missing ledger context must be rejected');
  assert.equal(missingLedger.data.code, 'OUTBOX_LEDGER_CONTEXT_REQUIRED');

  assert.equal(harness.booksRequests.length, 0, 'rejected callers must not deliver to Books');
});

test('#1108 AC-03.3: Projects dispatch rejects caller-supplied module GUID substitution', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-projects-1108-spoof-'));
  const harness = await createOutboxAuthorityHarness({
    createApp: createProjectsApp,
    moduleType: 'projects',
    dataDir,
    initial: { capabilities: RELEASER, ledgerId: 1 },
  });
  t.after(() => harness.close());

  const headerSpoof = await postJson(harness.dispatchUrl, {
    headers: { 'X-Module-Guid': SPOOFED_MODULE_GUID },
  });
  assert.equal(headerSpoof.status, 403, 'spoofed X-Module-Guid must be rejected');
  assert.equal(headerSpoof.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');

  const bodySpoof = await postJson(harness.dispatchUrl, {
    body: { moduleGuid: SPOOFED_MODULE_GUID },
  });
  assert.equal(bodySpoof.status, 403, 'spoofed body moduleGuid must be rejected');
  assert.equal(bodySpoof.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');

  assert.equal(harness.booksRequests.length, 0, 'spoofed identity must not deliver to Books');
});

test('#1108 AC-03.3: authorised Projects releaser dispatches with server-derived GUID, valid HMAC, envelope and principal', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-projects-1108-ok-'));
  const harness = await createOutboxAuthorityHarness({
    createApp: createProjectsApp,
    moduleType: 'projects',
    dataDir,
    initial: { capabilities: RELEASER, ledgerId: 1 },
  });
  t.after(() => harness.close());

  const dbPath = path.join(dataDir, 'apps', 'projects', 'default.db');
  const db = openProjectsDatabase(dbPath);
  try {
    const service = createProjectsService(db);
    const project = service.createProject({
      projectCode: '26-1108',
      name: 'Authority Project',
      accountingTrack: 'INTERNAL_CAPEX',
      budgetTotalCents: 2000000,
    });
    const wbs = service.createWbsElement({
      projectId: project.id,
      wbsCode: '1.1',
      name: 'Authority WBS',
      costTreatment: 'EXPENSE_IMMEDIATE',
      capitalizationGateStatus: 'RESEARCH_EXPENSE',
      baselineBudgetCents: 2000000,
    });
    service.approveCapitalizationGate({
      wbsElementId: wbs.id,
      attestedBy: 'test.attester',
      notes: 'Approved for CapEx',
    });
    service.recordCostEntry({
      projectId: project.id,
      wbsElementId: wbs.id,
      costType: 'S',
      amountCents: 1200000,
      description: 'Authority cost',
      effectiveDate: '2027-01-01',
      ledgerId: 1,
    });
  } finally {
    db.close();
  }

  const res = await postJson(harness.dispatchUrl, {
    headers: { Authorization: 'Bearer projects-releaser-token' },
  });
  assert.equal(res.status, 200, 'authorised releaser must dispatch successfully');
  assert.equal(harness.booksRequests.length, 1, 'one pending Books event must be delivered');

  const delivery = harness.booksRequests[0];
  assert.equal(delivery.headers['x-module-guid'], AUTHORITATIVE_MODULE_GUID, 'server-derived module GUID must be sent');
  assert.equal(delivery.body.sourceModuleGuid, AUTHORITATIVE_MODULE_GUID);
  assert.equal(delivery.body.sourceSystem, 'entry.projects');
  assert.equal(delivery.headers.authorization, 'Bearer projects-releaser-token', 'initiating principal must be forwarded');

  const hmacValid = verifyModuleDispatchHeader(delivery.headers['x-entry-module-auth'], {
    moduleKey: 'entry.projects',
    moduleGuid: AUTHORITATIVE_MODULE_GUID,
    idempotencyKey: delivery.headers['idempotency-key'],
  });
  assert.equal(hmacValid, true, 'HMAC must bind the authoritative module GUID');

  const envelopeHeader = delivery.headers[CROSS_MODULE_ENVELOPE_HEADER.toLowerCase()];
  assert.ok(envelopeHeader, 'v2 X-Entry-Security-Envelope header must be attached');
  const envelopeCheck = verifyCrossModuleEnvelope(envelopeHeader, {
    expectedProducerModule: 'entry.projects',
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedLedgerId: 1,
    expectedIdempotencyKey: delivery.headers['idempotency-key'],
  });
  assert.equal(envelopeCheck.valid, true, `expected valid v2 security envelope: ${envelopeCheck.reason}`);
  assert.equal(envelopeCheck.envelope.producerGuid, AUTHORITATIVE_MODULE_GUID);
});
