import test from 'node:test';
import assert from 'node:assert/strict';
import {
  signCrossModuleEnvelope,
  verifyCrossModuleEnvelope,
} from '../../../packages/shared-config/index.js';
import {
  validateLiveLedgerEventContract,
} from '../../../src/models/shared/contract-schema-validator.js';

const TENANT_GUID = '11111111-2222-4333-8444-555555555555';
const SECRET = 'test-independent-version-domains-secret-0001';

test('#1265 AC-03.2: business-event v1 remains independently valid inside security-envelope v2', () => {
  const idempotencyKey = 'expense:independent-version:1';
  const securityEnvelope = signCrossModuleEnvelope({
    producerModule: 'entry.payables',
    producerGuid: 'mod-payables-1',
    recipientModule: 'entry.books',
    capability: 'books:ledger_events:post',
    idempotencyKey,
    tenantErpGuid: TENANT_GUID,
    ledgerId: 3,
    transport: 'async',
    ttlSeconds: 120,
    secret: SECRET,
  });

  const security = verifyCrossModuleEnvelope(securityEnvelope, {
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedProducerModule: 'entry.payables',
    expectedTenantErpGuid: TENANT_GUID,
    expectedLedgerId: 3,
    expectedIdempotencyKey: idempotencyKey,
    secret: SECRET,
  });
  assert.equal(security.valid, true);
  assert.equal(security.envelope.v, 2);

  const event = {
    eventVersion: 1,
    eventType: 'operational.expense',
    sourceSystem: 'entry.payables',
    idempotencyKey,
    ledgerId: 3,
    effectiveDate: '2026-12-31',
    payload: { amountCents: 12500, currency: 'AUD' },
  };
  const business = validateLiveLedgerEventContract(event);
  assert.equal(business.valid, true, business.errors.join('; '));
  assert.equal(business.schemaId, 'entry://schemas/books/ledger-event/operational.expense/v1');

  // Changing the business version does not change or invalidate the independently
  // verified v2 security envelope; it simply has no registered event schema.
  const unsupportedBusiness = validateLiveLedgerEventContract({ ...event, eventVersion: 2 });
  assert.equal(unsupportedBusiness.valid, false);
  assert.equal(verifyCrossModuleEnvelope(securityEnvelope, {
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedProducerModule: 'entry.payables',
    expectedTenantErpGuid: TENANT_GUID,
    expectedLedgerId: 3,
    expectedIdempotencyKey: idempotencyKey,
    secret: SECRET,
  }).valid, true);

  // An unsupported envelope wire version fails independently even though the
  // business event remains a supported v1 contract.
  assert.notEqual(verifyCrossModuleEnvelope(securityEnvelope.replace(/^v2\\./, 'v3.'), {
    expectedRecipientModule: 'entry.books',
    secret: SECRET,
  }).valid, true);
  assert.equal(validateLiveLedgerEventContract(event).valid, true);
});
