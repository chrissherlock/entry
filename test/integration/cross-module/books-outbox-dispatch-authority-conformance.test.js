import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAssetsApp } from '../../../apps/assets/app.js';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { createAssetsService } from '../../../apps/assets/service.js';
import { createInvestmentsApp } from '../../../apps/investments/app.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';
import { createProjectsApp } from '../../../apps/projects/app.js';
import { openProjectsDatabase } from '../../../apps/projects/db.js';
import { createProjectsService } from '../../../apps/projects/service.js';
import { createPayablesApp } from '../../../apps/payables/app.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';
import { createReceivablesApp } from '../../../apps/receivables/app.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../apps/receivables/service.js';
import { CAPABILITY_REGISTRY } from '../../../src/models/auth/permission-graph.js';
import { SUBROLE_REGISTRY } from '../../../src/models/auth/subrole-registry.js';
import {
  createOutboxAuthorityHarness,
  postJson,
  AUTHORITATIVE_MODULE_GUID,
  SPOOFED_MODULE_GUID,
} from '../../helpers/outbox-dispatch-authority.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
} from '../../../packages/shared-config/index.js';

const MODULES = [
  {
    name: 'assets',
    createApp: createAssetsApp,
    businessCapability: 'assets:asset:approve',
    sourceSystem: 'entry.assets',
    ledgerErrorCode: 'OUTBOX_LEDGER_CONTEXT_REQUIRED',
    seed(dataDir) {
      const db = openAssetsDatabase(path.join(dataDir, 'apps', 'assets', 'default.db'));
      try {
        createAssetsService(db).capitalizeAsset({
          bookId: 'default',
          assetCode: 'FA-CONF',
          name: 'Conformance Asset',
          acquisitionDate: '2027-01-01',
          costCents: 120000,
          ledgerId: 1,
        });
      } finally {
        db.close();
      }
    },
  },
  {
    name: 'investments',
    createApp: createInvestmentsApp,
    businessCapability: 'investments:trade:approve',
    sourceSystem: 'entry.investments',
    ledgerErrorCode: 'OUTBOX_LEDGER_CONTEXT_REQUIRED',
    seed(dataDir) {
      const db = openInvestmentsDatabase(path.join(dataDir, 'apps', 'investments', 'default.db'));
      try {
        const service = createInvestmentsService(db);
        const security = service.createSecurity({ ticker: 'VGS', name: 'Vanguard Global ETF', assetClass: 'ETF' });
        service.recordBuyTrade({
          securityId: security.id,
          units: '10',
          unitPrice: '100',
          feeCents: 1000,
          tradeDate: '2027-01-01',
          ledgerId: 1,
        });
      } finally {
        db.close();
      }
    },
  },
  {
    name: 'projects',
    createApp: createProjectsApp,
    businessCapability: 'projects:entry:approve',
    sourceSystem: 'entry.projects',
    ledgerErrorCode: 'OUTBOX_LEDGER_CONTEXT_REQUIRED',
    seed(dataDir) {
      const db = openProjectsDatabase(path.join(dataDir, 'apps', 'projects', 'default.db'));
      try {
        const service = createProjectsService(db);
        const project = service.createProject({
          projectCode: '26-CONF',
          name: 'Conformance Project',
          accountingTrack: 'INTERNAL_CAPEX',
          budgetTotalCents: 2000000,
        });
        const wbs = service.createWbsElement({
          projectId: project.id,
          wbsCode: '1.1',
          name: 'Conformance WBS',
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
          description: 'Conformance cost',
          effectiveDate: '2027-01-01',
          ledgerId: 1,
        });
      } finally {
        db.close();
      }
    },
  },
  {
    name: 'payables',
    createApp: createPayablesApp,
    businessCapability: 'payables:batch:release',
    sourceSystem: 'entry.books.ap',
    ledgerErrorCode: 'PAYABLES_LEDGER_CONTEXT_REQUIRED',
    seed(dataDir) {
      const db = openPayablesDatabase(path.join(dataDir, 'apps', 'payables', 'default.db'));
      try {
        const service = createPayablesService(db);
        const supplier = service.createSupplier({ legalName: 'Conformance Supplies Pty Ltd' });
        const po = service.createPurchaseOrder({
          supplierId: supplier.id,
          poNumber: 'PO-CONF',
          subtotalCents: 50000,
          taxCents: 5000,
        });
        service.captureAndMatchInvoice({
          supplierId: supplier.id,
          purchaseOrderId: po.id,
          invoiceNumber: 'INV-CONF',
          subtotalCents: 50000,
          taxCents: 5000,
          taxTreatment: 'TAX_EXCLUSIVE',
          ledgerId: 1,
        });
      } finally {
        db.close();
      }
    },
  },
  {
    name: 'receivables',
    createApp: createReceivablesApp,
    businessCapability: 'receivables:invoice:approve',
    sourceSystem: 'entry.books.ar',
    ledgerErrorCode: 'RECEIVABLES_LEDGER_CONTEXT_REQUIRED',
    seed(dataDir) {
      const db = openReceivablesDatabase(path.join(dataDir, 'apps', 'receivables', 'default.db'));
      try {
        const service = createReceivablesService(db);
        const customer = service.createCustomer({
          ledgerId: 1,
          customerCode: 'C-CONF',
          legalName: 'Conformance Customer Pty Ltd',
        });
        service.createInvoice({
          ledgerId: 1,
          customerId: customer.id,
          invoiceNumber: 'INV-CONF',
          issueDate: '2027-01-01',
          lines: [{ description: 'Conformance work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' }],
        });
      } finally {
        db.close();
      }
    },
  },
];

test('#1108 AC-04.1: each module owns exactly one dedicated outbox release capability and releaser subrole', () => {
  for (const mod of MODULES) {
    const releaseCapability = `${mod.name}:outbox:release`;
    const releaseSubrole = `${mod.name}:outbox:releaser`;
    const node = CAPABILITY_REGISTRY[releaseCapability];
    assert.ok(node, `${releaseCapability} must be registered`);
    assert.equal(node.kind, 'approve', `${releaseCapability} kind must be approve`);
    assert.equal(node.controlRole, 'releaser', `${releaseCapability} control role must be releaser`);
    assert.equal(node.backendOnly, true, `${releaseCapability} must be API-only`);
    assert.deepEqual(node.sodConflicts, [], `${releaseCapability} must not inherit business SoD edges`);

    const subrole = SUBROLE_REGISTRY[releaseSubrole];
    assert.ok(subrole, `${releaseSubrole} must be generated`);
    assert.deepEqual(
      [...subrole.capabilities].sort(),
      [`${mod.name}:outbox:lookup`, `${mod.name}:outbox:read`, releaseCapability].sort(),
      `${releaseSubrole} must be limited to outbox inspection and release`
    );
    const otherOwners = Object.entries(SUBROLE_REGISTRY)
      .filter(([key, value]) => key !== releaseSubrole && value.capabilities.includes(releaseCapability))
      .map(([key]) => key);
    assert.deepEqual(otherOwners, [], `${releaseCapability} must not be inherited by any other subrole`);
    assert.ok(
      !SUBROLE_REGISTRY[releaseSubrole].capabilities.includes(mod.businessCapability),
      `${releaseSubrole} must not grant ${mod.businessCapability}`
    );
  }
});

for (const mod of MODULES) {
  test(`#1108 AC-04.1: ${mod.name} mounted dispatch enforces the shared outbox authority semantics`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-${mod.name}-1108-conformance-`));
    const harness = await createOutboxAuthorityHarness({
      createApp: mod.createApp,
      moduleType: mod.name,
      dataDir,
    });
    t.after(() => harness.close());

    mod.seed(dataDir);
    const releaser = [`${mod.name}:outbox:release`];

    harness.setState({ authenticated: false, capabilities: [], ledgerId: 1 });
    assert.equal((await postJson(harness.dispatchUrl)).status, 401, 'unauthenticated must be rejected');

    harness.setState({ authenticated: true, capabilities: [mod.businessCapability], ledgerId: 1 });
    const businessOnly = await postJson(harness.dispatchUrl);
    assert.equal(businessOnly.status, 403, 'business authority alone must not release Books events');
    assert.equal(businessOnly.data.code, 'MISSING_SUBROLE');

    harness.setState({ capabilities: releaser, ledgerId: null });
    const noLedger = await postJson(harness.dispatchUrl);
    assert.equal(noLedger.status, 403, 'missing ledger scope must be rejected');
    assert.equal(noLedger.data.code, mod.ledgerErrorCode);

    harness.setState({ capabilities: releaser, ledgerId: 1 });
    const grant = await postJson(harness.dispatchUrl, {
      headers: { 'X-Module-Guid': SPOOFED_MODULE_GUID, Authorization: 'Bearer conformance-token' },
      body: { moduleGuid: SPOOFED_MODULE_GUID },
    });
    assert.equal(grant.status, 403, 'caller-supplied GUID must never substitute for the registered identity');
    assert.equal(grant.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');
    assert.equal(harness.booksRequests.length, 0, 'denied requests must not reach Books');

    const dispatched = await postJson(harness.dispatchUrl, {
      headers: { Authorization: 'Bearer conformance-token' },
    });
    assert.equal(dispatched.status, 200, 'authorised releaser must dispatch');
    assert.equal(harness.booksRequests.length, 1, 'exactly one pending event must be delivered');

    const delivery = harness.booksRequests[0];
    assert.equal(delivery.headers['x-module-guid'], AUTHORITATIVE_MODULE_GUID);
    assert.equal(delivery.body.sourceModuleGuid, AUTHORITATIVE_MODULE_GUID);
    assert.equal(delivery.body.sourceSystem, mod.sourceSystem);
    assert.equal(delivery.headers.authorization, 'Bearer conformance-token');
    assert.equal(verifyModuleDispatchHeader(delivery.headers['x-entry-module-auth'], {
      moduleKey: mod.sourceSystem,
      moduleGuid: AUTHORITATIVE_MODULE_GUID,
      idempotencyKey: delivery.headers['idempotency-key'],
    }), true);
    const envelope = verifyCrossModuleEnvelope(
      delivery.headers[CROSS_MODULE_ENVELOPE_HEADER.toLowerCase()],
      {
        expectedProducerModule: mod.sourceSystem,
        expectedRecipientModule: 'entry.books',
        expectedCapability: 'books:ledger_events:post',
        expectedLedgerId: 1,
        expectedIdempotencyKey: delivery.headers['idempotency-key'],
      }
    );
    assert.equal(envelope.valid, true, `expected valid v2 security envelope: ${envelope.reason}`);

    harness.setState({ capabilities: [], ledgerId: 1 });
    assert.equal((await postJson(harness.dispatchUrl)).status, 403, 'revoked grant must fail closed');
    assert.equal(harness.booksRequests.length, 1, 'revoked caller must not deliver');
  });
}
