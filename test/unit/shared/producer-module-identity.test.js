import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertRegisteredBooksProducerGuid,
  resolveTrustedProducerModuleGuid,
} from '../../../src/models/shared/producer-module-identity.js';

const TENANT_GUID = '11111111-1111-4111-8111-111111111111';
const MODULE_GUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_GUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function catalogRequest({
  moduleType = 'assets',
  moduleGuid = MODULE_GUID,
  erpGuid = TENANT_GUID,
  identityTenantGuid = TENANT_GUID,
  status = 'active',
  modules = null,
  headers = {},
  body = {},
} = {}) {
  return {
    system: {
      erpGuid,
      modules: modules || [{
        moduleType,
        moduleGuid,
        erpGuid,
        status,
      }],
    },
    identityContext: { tenantErpGuid: identityTenantGuid },
    headers,
    body,
  };
}

test('#1303 AC-01.1: single-database mode preserves the empty producer GUID', () => {
  assert.equal(resolveTrustedProducerModuleGuid({}, 'assets', { catalogMode: false }), '');
  assert.equal(assertRegisteredBooksProducerGuid({}, 'assets', '', { catalogMode: false }), '');
});

test('#1303 AC-01.1: single-database mode rejects a caller-supplied module GUID', () => {
  assert.throws(
    () => resolveTrustedProducerModuleGuid({ headers: { 'x-module-guid': MODULE_GUID } }, 'assets', { catalogMode: false }),
    (error) => error.code === 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED'
  );
});

test('#1303 AC-01.2: Catalog mode resolves exactly one active tenant-owned module registration', () => {
  const req = catalogRequest({ moduleGuid: MODULE_GUID.toUpperCase() });
  assert.equal(resolveTrustedProducerModuleGuid(req, 'assets', { catalogMode: true }), MODULE_GUID);
  assert.equal(assertRegisteredBooksProducerGuid(req, 'assets', MODULE_GUID, { catalogMode: true }), MODULE_GUID);
});

test('#1303 AC-01.2: Catalog mode fails closed for missing, ambiguous, disabled and malformed registrations', () => {
  const cases = [
    { modules: [], code: 'PRODUCER_MODULE_IDENTITY_MISSING' },
    {
      modules: [
        { moduleType: 'assets', moduleGuid: MODULE_GUID, erpGuid: TENANT_GUID, status: 'active' },
        { moduleType: 'assets', moduleGuid: OTHER_GUID, erpGuid: TENANT_GUID, status: 'active' },
      ],
      code: 'PRODUCER_MODULE_IDENTITY_AMBIGUOUS',
    },
    { status: 'disabled', code: 'PRODUCER_MODULE_NOT_ACTIVE' },
    { moduleGuid: 'not-a-guid', code: 'PRODUCER_MODULE_GUID_INVALID' },
  ];
  for (const item of cases) {
    const req = catalogRequest(item);
    assert.throws(
      () => resolveTrustedProducerModuleGuid(req, 'assets', { catalogMode: true }),
      (error) => error.code === item.code
    );
  }
});

test('#1303 AC-01.2: Catalog mode rejects mismatched tenant identity and registration ownership', () => {
  assert.throws(
    () => resolveTrustedProducerModuleGuid(catalogRequest({ identityTenantGuid: OTHER_GUID }), 'assets', { catalogMode: true }),
    (error) => error.code === 'PRODUCER_MODULE_IDENTITY_UNAVAILABLE'
  );
  const wrongRegistrationTenant = catalogRequest();
  wrongRegistrationTenant.system.modules[0].erpGuid = OTHER_GUID;
  assert.throws(
    () => resolveTrustedProducerModuleGuid(wrongRegistrationTenant, 'assets', { catalogMode: true }),
    (error) => error.code === 'PRODUCER_MODULE_TENANT_MISMATCH'
  );
});

test('#1303 AC-01.2: caller-supplied header and body GUIDs cannot select or override Catalog identity', () => {
  for (const req of [
    catalogRequest({ headers: { 'x-module-guid': OTHER_GUID } }),
    catalogRequest({ body: { moduleGuid: OTHER_GUID } }),
    catalogRequest({ body: { sourceModuleGuid: OTHER_GUID } }),
  ]) {
    assert.throws(
      () => resolveTrustedProducerModuleGuid(req, 'assets', { catalogMode: true }),
      (error) => error.code === 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED'
    );
  }
});

test('#1303 AC-03.1: Books-side identity assertion requires the registered producer GUID', () => {
  const req = catalogRequest();
  assert.equal(assertRegisteredBooksProducerGuid(req, 'assets', MODULE_GUID, { catalogMode: true }), MODULE_GUID);
  assert.throws(
    () => assertRegisteredBooksProducerGuid(req, 'assets', OTHER_GUID, { catalogMode: true }),
    (error) => error.code === 'BOOKS_PRODUCER_MODULE_GUID_MISMATCH'
  );
});
