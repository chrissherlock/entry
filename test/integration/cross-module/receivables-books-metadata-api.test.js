import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { once } from 'node:events';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
} from '../../../packages/shared-config/index.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';
import { fetchReceivablesBooksMetadata } from '../../../apps/receivables/books-metadata-client.js';

const MODULE_GUID = '33333333-3333-4333-8333-333333333331';
const TENANT_GUID = '44444444-4444-4444-8444-444444444431';

function signedHeaders({
  idempotencyKey = 'metadata-1116',
  ledgerId = 7,
  recipientModule = 'entry.books',
  capability = 'books:metadata:read',
  moduleGuid = MODULE_GUID,
  tenantErpGuid = TENANT_GUID,
} = {}) {
  return {
    'Idempotency-Key': idempotencyKey,
    'X-Entry-Module-Auth': signModuleDispatchHeader({
      moduleKey: 'entry.books.ar', moduleGuid, idempotencyKey,
    }),
    [CROSS_MODULE_ENVELOPE_HEADER]: signCrossModuleEnvelope({
      producerModule: 'entry.books.ar',
      producerGuid: moduleGuid,
      recipientModule,
      capability,
      idempotencyKey,
      tenantErpGuid,
      ledgerId,
      transport: 'async',
    }),
    'X-Module-Guid': moduleGuid,
  };
}

async function createMetadataFixture() {
  const taxSnapshot = (code, effectiveDate) => {
    if (code === 'GST') {
      if (effectiveDate < '2026-07-01') return null;
      return {
        taxCodeId: 10, versionId: effectiveDate >= '2027-01-01' ? 2 : 1,
        code: 'GST', effectiveFrom: effectiveDate >= '2027-01-01' ? '2027-01-01' : '2026-07-01',
        rateBps: effectiveDate >= '2027-01-01' ? 1200 : 1000,
        appliesTo: 'sales', isRecoverable: false, reportCategory: 'standard', isActive: true,
      };
    }
    if (code === 'GST_FREE') {
      return {
        taxCodeId: 11, versionId: 1, code: 'GST_FREE', effectiveFrom: '2020-01-01',
        rateBps: 0, appliesTo: 'both', isRecoverable: true, reportCategory: 'tax_free', isActive: true,
      };
    }
    return null;
  };
  const ledger = {
    resolveLedger(id) {
      if (Number(id) === 7) return { id: 7, currency: 'AUD' };
      const error = new Error('Ledger not found');
      error.status = 404;
      error.code = 'LEDGER_NOT_FOUND';
      throw error;
    },
  };
  const tax = { getTaxCodeVersion: (ledgerId, code, date) => taxSnapshot(String(code).toUpperCase(), date) };
  const sharedDb = {};
  const router = createLedgerEventsRouter({
    resolveDb: () => sharedDb,
    ledger,
    tax,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'receivables.metadata' };
      req.identityContext = { tenantErpGuid: TENANT_GUID };
      req.ctx = { db: sharedDb, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, close: async () => new Promise((resolve) => server.close(resolve)) };
}

async function postMetadata(base, body, headers = signedHeaders()) {
  const res = await fetch(`${base}/api/v1/module-metadata/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers, ...(body.headers || {}) },
    body: JSON.stringify(body.payload || body),
  });
  return { status: res.status, body: await res.json() };
}

test('#1031 AC-08.1: published Books metadata API validates producer authority, scope, effective dates and unknown codes', async (t) => {
  const fixture = await createMetadataFixture();
  t.after(fixture.close);
  const base = fixture.base;

  const valid = await postMetadata(base, {
    ledgerId: 7,
    entityId: 'entity-31',
    effectiveDate: '2027-01-05',
    taxCodes: ['GST', 'GST_FREE', 'UNKNOWN'],
  });
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(valid.body.ledgerId, 7);
  assert.equal(valid.body.entityId, 'entity-31');
  assert.equal(valid.body.functionalCurrency, 'AUD');
  assert.equal(valid.body.taxVersions.GST.versionId, 2);
  assert.equal(valid.body.taxVersions.GST.rateBps, 1200);
  assert.equal(valid.body.taxVersions.GST_FREE.rateBps, 0);
  assert.equal(valid.body.taxVersions.UNKNOWN, null);

  const beforeEffective = await postMetadata(base, {
    ledgerId: 7, entityId: 'entity-31', effectiveDate: '2026-06-30', taxCodes: ['GST'],
  });
  assert.equal(beforeEffective.status, 200, JSON.stringify(beforeEffective.body));
  assert.equal(beforeEffective.body.taxVersions.GST, null);
  const atEffective = await postMetadata(base, {
    ledgerId: 7, entityId: 'entity-31', effectiveDate: '2026-07-01', taxCodes: ['GST'],
  });
  assert.equal(atEffective.body.taxVersions.GST.versionId, 1);

  const badHmac = await postMetadata(base, { ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-01-05', taxCodes: [] }, {
    ...signedHeaders(),
    'X-Entry-Module-Auth': 'tampered',
  });
  assert.equal(badHmac.status, 403);
  assert.equal(badHmac.body.code, 'UNTRUSTED_RECEIVABLES_PRODUCER');

  const wrongAudience = await postMetadata(base, { ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-01-05', taxCodes: [] },
    signedHeaders({ recipientModule: 'entry.stock' }));
  assert.equal(wrongAudience.status, 403);

  const wrongCapability = await postMetadata(base, { ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-01-05', taxCodes: [] },
    signedHeaders({ capability: 'books:ledger_events:post' }));
  assert.equal(wrongCapability.status, 403);

  const wrongLedger = await postMetadata(base, { ledgerId: 8, entityId: 'entity-31', effectiveDate: '2027-01-05', taxCodes: [] });
  assert.equal(wrongLedger.status, 403);
  assert.equal(wrongLedger.body.code, 'BOOKS_METADATA_SCOPE_FORBIDDEN');

  const wrongEntity = await postMetadata(base, {
    ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-01-05', taxCodes: [], headers: { 'x-entity-id': 'other-entity' },
  });
  assert.equal(wrongEntity.status, 403);
  assert.equal(wrongEntity.body.code, 'BOOKS_METADATA_SCOPE_FORBIDDEN');

  const missingEntity = await postMetadata(base, { ledgerId: 7, entityId: '', effectiveDate: '2027-01-05', taxCodes: [] });
  assert.equal(missingEntity.status, 400);
  const invalidDate = await postMetadata(base, { ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-13-40', taxCodes: ['GST'] });
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.body.code, 'INVALID_TAX_EFFECTIVE_DATE');
});

test('#1031 AC-08.1: Receivables metadata client signs scoped requests and fails closed on unavailable or malformed Books responses', async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true, status: 200,
      json: async () => ({
        ledgerId: 7, entityId: 'entity-31', effectiveDate: '2027-01-05',
        functionalCurrency: 'AUD',
        taxVersions: {
          GST: {
            taxCodeId: 10, versionId: 2, code: 'GST', effectiveFrom: '2027-01-01',
            rateBps: 1200, appliesTo: 'sales', isRecoverable: false,
            reportCategory: 'standard', isActive: true,
          },
        },
      }),
    };
  };
  const result = await fetchReceivablesBooksMetadata({
    booksBaseUrl: 'http://127.0.0.1:4010',
    ledgerId: 7,
    entityId: 'entity-31',
    effectiveDate: '2027-01-05',
    taxCodes: ['GST'],
    moduleGuid: MODULE_GUID,
    tenantErpGuid: TENANT_GUID,
    fetchImpl,
    idempotencyKey: 'metadata-client-1116',
  });
  assert.equal(result.functionalCurrency, 'AUD');
  assert.equal(result.taxVersions.GST.versionId, 2);
  const headers = Object.fromEntries(Object.entries(captured.init.headers).map(([key, value]) => [key.toLowerCase(), value]));
  assert.equal(captured.url, 'http://127.0.0.1:4010/api/v1/module-metadata/resolve');
  assert.equal(headers['x-module-guid'], MODULE_GUID);
  assert.equal(headers['idempotency-key'], 'metadata-client-1116');
  assert.equal(verifyModuleDispatchHeader(headers['x-entry-module-auth'], {
    moduleKey: 'entry.books.ar', moduleGuid: MODULE_GUID, idempotencyKey: 'metadata-client-1116',
  }), true);
  const envelope = verifyCrossModuleEnvelope(headers[CROSS_MODULE_ENVELOPE_HEADER.toLowerCase()], {
    expectedProducerModule: 'entry.books.ar',
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:metadata:read',
    expectedLedgerId: 7,
    expectedIdempotencyKey: 'metadata-client-1116',
  });
  assert.equal(envelope.valid, true);

  await assert.rejects(
    () => fetchReceivablesBooksMetadata({
      booksBaseUrl: 'http://127.0.0.1:4010', ledgerId: 7, entityId: 'entity-31',
      effectiveDate: '2027-01-05', taxCodes: ['GST'], moduleGuid: MODULE_GUID,
      tenantErpGuid: TENANT_GUID, idempotencyKey: 'metadata-down-1116',
      fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); },
    }),
    (error) => error.code === 'BOOKS_METADATA_UNAVAILABLE' && error.status === 503
  );
  await assert.rejects(
    () => fetchReceivablesBooksMetadata({
      booksBaseUrl: 'http://127.0.0.1:4010', ledgerId: 7, entityId: 'entity-31',
      effectiveDate: '2027-01-05', taxCodes: ['GST'], moduleGuid: MODULE_GUID,
      tenantErpGuid: TENANT_GUID, idempotencyKey: 'metadata-bad-json-1116',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }),
    }),
    (error) => error.code === 'BOOKS_METADATA_INVALID' && error.status === 503
  );
  await assert.rejects(
    () => fetchReceivablesBooksMetadata({
      booksBaseUrl: 'http://127.0.0.1:4010', ledgerId: 7, entityId: 'entity-31',
      effectiveDate: '2027-01-05', taxCodes: ['GST'], moduleGuid: MODULE_GUID,
      tenantErpGuid: TENANT_GUID, idempotencyKey: 'metadata-bad-shape-1116',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ functionalCurrency: 'AUD', taxVersions: { GST: { taxCodeId: 'bad' } } }) }),
    }),
    (error) => error.code === 'BOOKS_METADATA_INVALID' && error.status === 503
  );
});

test('#1031 AC-08.1: Receivables runtime composition has no direct Books ledger/tax model injection', () => {
  const appSource = fs.readFileSync('apps/receivables/app.js', 'utf8');
  const mainSource = fs.readFileSync('src/app.js', 'utf8');
  assert.equal(appSource.includes('resolveEntryLedger'), false);
  assert.equal(appSource.includes('resolveEntryTax'), false);
  assert.equal(appSource.includes('resolveLedger('), false);
  assert.equal(appSource.includes('.getTaxCodeVersion('), false);
  assert.match(appSource, /fetchReceivablesBooksMetadata/);
  assert.equal(mainSource.includes('delete receivablesAppOpts.resolveEntryLedger;'), true);
  assert.equal(mainSource.includes('delete receivablesAppOpts.resolveEntryTax;'), true);
});
