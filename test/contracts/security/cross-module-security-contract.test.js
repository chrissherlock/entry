import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openIdentityDatabase,
  createSharedIdentity,
  resolveIdentitySigningSecret,
} from '../../../packages/shared-identity/index.js';
import {
  assertCrossModuleKeyDomainSeparation,
  signCrossModuleEnvelope,
  verifyCrossModuleEnvelope,
  signModuleDispatchHeader,
  buildProvenanceEnvelopeFromActor,
} from '../../../packages/shared-config/index.js';
import {
  CROSS_MODULE_PRODUCER_GRANTS,
  isProducerAuthorizedForCapability,
  assertProducerGrant,
  evaluateCrossModuleAuthority,
  requireCrossModuleAuthority,
} from '../../../src/models/shared/cross-module-security.js';

const TENANT_GUID = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT_GUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const DISPATCH_SECRET = 'test-dispatch-secret-domain-b-0001';
const IDENTITY_SECRET = 'test-identity-secret-domain-a-0001';

test('#1104 AC-02.1: key-domain separation rejects missing or identical production secrets', () => {
  assert.throws(
    () => resolveIdentitySigningSecret({ signingSecret: '', nodeEnv: 'production' }),
    /ENTRY_IDENTITY_SECRET is required in production/
  );
  assert.throws(
    () => assertCrossModuleKeyDomainSeparation({ identitySecret: '', dispatchSecret: DISPATCH_SECRET, nodeEnv: 'production' }),
    /ENTRY_IDENTITY_SECRET is required in production/
  );
  assert.throws(
    () => assertCrossModuleKeyDomainSeparation({ identitySecret: IDENTITY_SECRET, dispatchSecret: '', nodeEnv: 'production' }),
    /ENTRY_INTERNAL_DISPATCH_SECRET is required in production/
  );
  assert.throws(
    () => assertCrossModuleKeyDomainSeparation({ identitySecret: IDENTITY_SECRET, dispatchSecret: IDENTITY_SECRET, nodeEnv: 'production' }),
    /distinct key material/
  );
  assert.deepEqual(
    assertCrossModuleKeyDomainSeparation({ identitySecret: IDENTITY_SECRET, dispatchSecret: DISPATCH_SECRET, nodeEnv: 'production' }),
    { separated: true, mode: 'production' }
  );
});

test('#1104 AC-02.2: erp2 verifyContextToken enforces exact audience and jti revocation', () => {
  const db = openIdentityDatabase(':memory:');
  try {
    const identity = createSharedIdentity(db, { signingSecret: IDENTITY_SECRET, nodeEnv: 'test' });
    const token = identity.issueContextToken(
      { userId: 7, username: 'chris', roles: ['owner'], duty: 'operator' },
      { tenantErpGuid: TENANT_GUID, principalType: 'human', principalId: '7' },
      300,
      { audience: 'entry.leasing' }
    );
    const verified = identity.verifyContextToken(token, { expectedAudience: 'entry.leasing' });
    assert.ok(verified);
    assert.equal(verified.audience, 'entry.leasing');

    // Wrong audience must fail closed
    assert.equal(identity.verifyContextToken(token, { expectedAudience: 'entry.books' }), null);

    // Token without audience fails when requireAudience is true
    const noAudToken = identity.issueContextToken(
      { userId: 7, username: 'chris', roles: ['owner'], duty: 'operator' },
      { tenantErpGuid: TENANT_GUID, principalType: 'human', principalId: '7' },
      300
    );
    assert.equal(identity.verifyContextToken(noAudToken, { requireAudience: true }), null);

    // Revoking jti fails closed immediately
    assert.equal(identity.revokeContextToken(verified.jti), true);
    assert.equal(identity.isContextTokenRevoked(verified.jti), true);
    assert.equal(identity.verifyContextToken(token, { expectedAudience: 'entry.leasing' }), null);
  } finally {
    db.close();
  }
});

test('#1104 AC-03.1: CROSS_MODULE_PRODUCER_GRANTS enforces least-privilege producer -> recipient -> capability triples', () => {
  assert.ok(Object.keys(CROSS_MODULE_PRODUCER_GRANTS).length >= 11);
  assert.equal(isProducerAuthorizedForCapability('entry.payables', 'entry.books', 'books:ledger_events:post'), true);
  assert.equal(isProducerAuthorizedForCapability('payables', 'books', 'books:ledger_events:post'), true);
  assert.equal(isProducerAuthorizedForCapability('entry.payables', 'entry.assets', 'assets:capital_purchase:handoff'), true);

  // Excessive or undeclared capability must be denied
  assert.equal(isProducerAuthorizedForCapability('entry.tax', 'entry.books', 'books:ledger_events:post'), false);
  assert.equal(isProducerAuthorizedForCapability('entry.stock', 'entry.treasury', 'treasury:payment_handoff:submit'), false);
  assert.throws(
    () => assertProducerGrant('entry.tax', 'entry.books', 'books:ledger_events:post'),
    (err) => err.status === 403 && err.code === 'PRODUCER_CAPABILITY_DENIED'
  );
});

test('#1104 AC-03.2: unified v2 cross-module security envelope binds scope, provenance, expiry, and nonce across sync/async', () => {
  const provenance = buildProvenanceEnvelopeFromActor(
    { id: 7, username: 'chris' },
    { sourceActionRef: 'payables:bill:42:approve' }
  );
  const envHeader = signCrossModuleEnvelope({
    producerModule: 'entry.payables',
    producerGuid: 'mod-payables-1',
    recipientModule: 'entry.books',
    capability: 'books:ledger_events:post',
    idempotencyKey: 'idem-001',
    tenantErpGuid: TENANT_GUID,
    ledgerId: 3,
    transport: 'async',
    provenance,
    ttlSeconds: 120,
    secret: DISPATCH_SECRET,
  });

  const ok = verifyCrossModuleEnvelope(envHeader, {
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedProducerModule: 'entry.payables',
    expectedTenantErpGuid: TENANT_GUID,
    expectedLedgerId: 3,
    expectedIdempotencyKey: 'idem-001',
    secret: DISPATCH_SECRET,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.envelope.transport, 'async');
  assert.equal(ok.envelope.provenance.initiatingActorId, '7');

  // Key-domain isolation: signing with identity secret must fail dispatch verification
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, {
      expectedRecipientModule: 'entry.books',
      secret: IDENTITY_SECRET,
    }).code,
    'INVALID_ENVELOPE_SIGNATURE'
  );

  // Wrong audience, tenant, ledger, capability, expiry, and revocation all fail closed
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, { expectedRecipientModule: 'entry.treasury', secret: DISPATCH_SECRET }).code,
    'ENVELOPE_AUDIENCE_MISMATCH'
  );
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, { expectedTenantErpGuid: OTHER_TENANT_GUID, secret: DISPATCH_SECRET }).code,
    'ENVELOPE_TENANT_MISMATCH'
  );
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, { expectedLedgerId: 99, secret: DISPATCH_SECRET }).code,
    'ENVELOPE_LEDGER_MISMATCH'
  );
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, { nowMs: Date.now() + 300_000, secret: DISPATCH_SECRET }).code,
    'ENVELOPE_EXPIRED'
  );
  assert.equal(
    verifyCrossModuleEnvelope(envHeader, { isRevoked: (n) => n === ok.envelope.nonce, secret: DISPATCH_SECRET }).code,
    'ENVELOPE_REVOKED'
  );
});

test('#1104 AC-04.1 & AC-04.2: receiver PEP enforces grants fail-closed and emits #1103 audit allow/deny records without secrets', () => {
  const auditRecords = [];
  const provenance = buildProvenanceEnvelopeFromActor(
    { id: 12, username: 'alex' },
    { sourceActionRef: 'payables:bill:88:post' }
  );
  const validEnv = signCrossModuleEnvelope({
    producerModule: 'entry.payables',
    producerGuid: 'mod-ap-1',
    recipientModule: 'entry.books',
    capability: 'books:ledger_events:post',
    idempotencyKey: 'idem-pep-1',
    tenantErpGuid: TENANT_GUID,
    ledgerId: 1,
    transport: 'sync',
    provenance,
    secret: DISPATCH_SECRET,
  });

  const allowed = evaluateCrossModuleAuthority({
    envelopeHeader: validEnv,
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    producerModule: 'payables',
    idempotencyKey: 'idem-pep-1',
    tenantErpGuid: TENANT_GUID,
    ledgerId: 1,
    secret: DISPATCH_SECRET,
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    auditSink: (rec) => auditRecords.push(rec),
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.authVersion, 'v2');
  assert.equal(auditRecords[0].eventType, 'cross_module.authz.allowed');
  assert.equal(auditRecords[0].initiatingPrincipal.actorId, '12');
  assert.equal(auditRecords[0].governanceContext.governanceMode, 'DUAL_DUTY_MAKER_CHECKER');
  assert.ok(!JSON.stringify(auditRecords[0]).includes(DISPATCH_SECRET));

  // Excessive grant attempt (entry.tax trying to post ledger events) fails closed even with valid signature
  const taxEnv = signCrossModuleEnvelope({
    producerModule: 'entry.tax',
    recipientModule: 'entry.books',
    capability: 'books:ledger_events:post',
    idempotencyKey: 'idem-tax-1',
    tenantErpGuid: TENANT_GUID,
    ledgerId: 1,
    secret: DISPATCH_SECRET,
  });
  const denied = evaluateCrossModuleAuthority({
    envelopeHeader: taxEnv,
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    tenantErpGuid: TENANT_GUID,
    ledgerId: 1,
    secret: DISPATCH_SECRET,
    auditSink: (rec) => auditRecords.push(rec),
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'PRODUCER_CAPABILITY_DENIED');
  assert.equal(auditRecords[1].eventType, 'cross_module.authz.denied');

  // Transitional v1 auth also checks producer grant
  const v1Header = signModuleDispatchHeader({
    moduleKey: 'entry.stock',
    moduleGuid: 'mod-stock-1',
    idempotencyKey: 'idem-v1-1',
    secret: DISPATCH_SECRET,
  });
  const v1Allowed = evaluateCrossModuleAuthority({
    legacyModuleAuthHeader: v1Header,
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    producerModule: 'entry.stock',
    producerGuid: 'mod-stock-1',
    idempotencyKey: 'idem-v1-1',
    secret: DISPATCH_SECRET,
  });
  assert.equal(v1Allowed.allowed, true);
  assert.equal(v1Allowed.authVersion, 'v1');

  // Middleware wrapper rejects missing credentials with 403
  const mw = requireCrossModuleAuthority({
    recipientModule: 'entry.books',
    capability: 'books:ledger_events:post',
  });
  let statusCode = 0;
  let jsonBody = null;
  mw(
    { headers: {}, body: {} },
    {
      status(s) {
        statusCode = s;
        return { json(b) { jsonBody = b; } };
      },
    },
    () => {
      throw new Error('next() must not be called on denied request');
    }
  );
  assert.equal(statusCode, 403);
  assert.equal(jsonBody.code, 'CROSS_MODULE_AUTH_MISSING');
});
