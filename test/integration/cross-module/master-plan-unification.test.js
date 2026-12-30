import test from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { withTransaction } from '../../../packages/shared-runtime/index.js';
import { normalizeProvenanceEnvelope, signModuleDispatchHeader, signModuleProvenanceHeader } from '../../../packages/shared-config/index.js';
import { openIdentityDatabase, createSharedIdentity } from '../../../packages/shared-identity/index.js';
import { createStandaloneLeasingApp } from '../../../apps/leasing/app.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
test('Master Plan Verification: Shared Identity, Nested Tx Safety, Per-System Config/Provisioning/Diagnostics, and Standalone erp.leasing -> erp.books API Outbox', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-master-plan-'));
  const identitySecret = 'test-shared-identity-secret-2026';

  // 1. Verify nested withTransaction / SAVEPOINT safety on standalone leasing DB (zero ERR_SQLITE_ERROR)
  const txTestDb = openLeasingDatabase(':memory:');
  t.after(() => txTestDb.close());
  const nestedResult = withTransaction(txTestDb, () => {
    txTestDb.prepare("INSERT INTO lease_contracts (title, role, lease_type) VALUES ('Outer', 'LESSEE', 'finance')").run();
    withTransaction(txTestDb, () => {
      txTestDb.prepare("INSERT INTO lease_contracts (title, role, lease_type) VALUES ('Inner', 'LESSOR', 'operating')").run();
    });
    assert.throws(() => {
      withTransaction(txTestDb, () => {
        txTestDb.prepare("INSERT INTO lease_contracts (title, role, lease_type) VALUES ('RolledBack', 'LESSEE', 'finance')").run();
        throw new Error('forced inner rollback');
      });
    }, /forced inner rollback/);
    return txTestDb.prepare('SELECT COUNT(*) AS c FROM lease_contracts').get().c;
  });
  assert.equal(nestedResult, 2);

  // 2. Verify Shared Identity DB (Phase 2)
  const standaloneIdentityDb = openIdentityDatabase(path.join(tmpDir, 'shared-id-check.db'));
  t.after(() => standaloneIdentityDb.close());
  const standaloneIdentity = createSharedIdentity(standaloneIdentityDb, { signingSecret: identitySecret });
  const shUser = standaloneIdentity.upsertUser({
    username: 'sso.alice',
    displayName: 'Alice SSO',
    password: 'StrongPassword#2026!',
    roles: ['owner'],
    defaultEntityId: 'entity-au-01',
    defaultLedgerId: 1,
  });
  const localTenantGuid = '11111111-1111-4111-8111-111111111111';
  const authResult = standaloneIdentity.authenticate({
    username: 'sso.alice',
    password: 'StrongPassword#2026!',
    entityId: 'entity-au-01',
    ledgerId: 1,
    identityContext: {
      tenantErpGuid: localTenantGuid,
      principalType: 'human',
      principalId: String(shUser.userId),
    },
  });
  assert.ok(authResult && authResult.contextToken.startsWith('erp2.'));
  const verifiedClaims = standaloneIdentity.verifyContextToken(authResult.contextToken);
  assert.equal(verifiedClaims.userId, shUser.userId);
  assert.equal(verifiedClaims.tenantErpGuid, localTenantGuid);
  assert.equal(verifiedClaims.principalType, 'human');
  assert.equal(verifiedClaims.principalId, String(shUser.userId));
  assert.equal(verifiedClaims.activeEntityId, 'entity-au-01');
  assert.equal(verifiedClaims.activeLedgerId, 1);

  const legacyPayload = Buffer.from(JSON.stringify({
    userId: shUser.userId,
    username: 'sso.alice',
    activeEntityId: 'entity-au-01',
    activeLedgerId: 1,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString('base64url');
  const legacySignature = crypto
    .createHmac('sha256', identitySecret)
    .update(legacyPayload)
    .digest('base64url');
  const legacyToken = `erp1.${legacyPayload}.${legacySignature}`;
  assert.equal(standaloneIdentity.verifyContextToken(legacyToken), null);
  assert.throws(
    () => standaloneIdentity.authenticate({
      username: 'sso.alice',
      password: 'StrongPassword#2026!',
      entityId: 'entity-au-01',
      ledgerId: 1,
    }),
    /trusted tenant-bound principal identity context/
  );

  const switchedContext = standaloneIdentity.switchContext(authResult.sessionToken, {
    activeEntityId: 'entity-au-02',
    identityContext: {
      tenantErpGuid: localTenantGuid,
      principalType: 'human',
      principalId: String(shUser.userId),
    },
  });
  assert.ok(switchedContext.contextToken.startsWith('erp2.'));
  assert.equal(
    standaloneIdentity.verifyContextToken(switchedContext.contextToken).activeEntityId,
    'entity-au-02'
  );
  assert.throws(
    () => standaloneIdentity.switchContext(authResult.sessionToken, { activeEntityId: 'entity-au-03' }),
    /trusted tenant-bound principal identity context/
  );

  // A descriptive active-system slug can change without changing the
  // canonical tenant or typed principal identity carried by the token.
  const slugBefore = standaloneIdentity.verifyContextToken(authResult.contextToken);
  assert.equal(slugBefore.activeSystemSlug, 'default');
  const renamedSlugContext = standaloneIdentity.switchContext(authResult.sessionToken, {
    activeSystemSlug: 'renamed-descriptive-system',
    identityContext: {
      tenantErpGuid: localTenantGuid,
      principalType: 'human',
      principalId: String(shUser.userId),
    },
  });
  const slugAfter = standaloneIdentity.verifyContextToken(renamedSlugContext.contextToken);
  assert.equal(slugAfter.activeSystemSlug, 'renamed-descriptive-system');
  assert.equal(slugAfter.tenantErpGuid, slugBefore.tenantErpGuid);
  assert.equal(slugAfter.principalType, slugBefore.principalType);
  assert.equal(slugAfter.principalId, slugBefore.principalId);

  const integrationContextToken = standaloneIdentity.issueContextToken({
    userId: null,
    username: 'integration.billing',
    activeEntityId: 'entity-au-01',
    activeLedgerId: 1,
    roles: ['operator'],
  }, {
    tenantErpGuid: localTenantGuid,
    principalType: 'integration',
    principalId: '73',
  });
  const integrationClaims = standaloneIdentity.verifyContextToken(integrationContextToken);
  assert.equal(integrationClaims.principalType, 'integration');
  assert.equal(integrationClaims.principalId, '73');

  const nowSec = Math.floor(Date.now() / 1000);
  const validTokenPayload = {
    tokenVersion: 2,
    tenantErpGuid: localTenantGuid,
    principalType: 'human',
    principalId: String(shUser.userId),
    roles: ['operator'],
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const signPayload = (payload, version = 'erp2') => {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = crypto.createHmac('sha256', identitySecret).update(encoded).digest('base64url');
    return `${version}.${encoded}.${signature}`;
  };
  assert.ok(standaloneIdentity.verifyContextToken(signPayload(validTokenPayload)));
  assert.equal(standaloneIdentity.verifyContextToken(signPayload(validTokenPayload, 'erp3')), null);
  assert.equal(
    standaloneIdentity.verifyContextToken(signPayload({ ...validTokenPayload, exp: nowSec - 1 })),
    null,
    'expired tokens are rejected'
  );
  assert.equal(
    standaloneIdentity.verifyContextToken(signPayload({ ...validTokenPayload, tenantErpGuid: 'not-a-guid' })),
    null,
    'malformed tenant identity is rejected'
  );
  assert.equal(
    standaloneIdentity.verifyContextToken(signPayload({ ...validTokenPayload, principalType: 'service_token' })),
    null,
    'unsupported principal classes are rejected'
  );
  assert.equal(
    standaloneIdentity.verifyContextToken(signPayload({ ...validTokenPayload, principalId: '0' })),
    null,
    'non-positive principal IDs are rejected'
  );
  assert.equal(
    standaloneIdentity.verifyContextToken(signPayload({ ...validTokenPayload, exp: undefined })),
    null,
    'missing expiry is rejected'
  );

  const missingAndUnsupportedClaims = [
    [{ ...validTokenPayload, tenantErpGuid: undefined }, 'missing tenant identity is rejected'],
    [{ ...validTokenPayload, principalType: undefined }, 'missing principal type is rejected'],
    [{ ...validTokenPayload, principalId: undefined }, 'missing principal ID is rejected'],
    [{ ...validTokenPayload, iat: undefined }, 'missing issued-at claim is rejected'],
    [{ ...validTokenPayload, tokenVersion: 3 }, 'unsupported tokenVersion is rejected'],
    [{ ...validTokenPayload, iat: 'not-a-timestamp' }, 'malformed issued-at claim is rejected'],
    [{ ...validTokenPayload, exp: 'not-a-timestamp' }, 'malformed expiry claim is rejected'],
  ];
  for (const [payload, message] of missingAndUnsupportedClaims) {
    assert.equal(standaloneIdentity.verifyContextToken(signPayload(payload)), null, message);
  }
  const malformedJson = Buffer.from('{not-json').toString('base64url');
  const malformedJsonSignature = crypto.createHmac('sha256', identitySecret)
    .update(malformedJson)
    .digest('base64url');
  const malformedCompactTokens = [
    'erp2',
    'erp2.only-two-parts',
    'erp2..signature',
    'erp2.@@@.signature',
    `erp2.${malformedJson}.${malformedJsonSignature}`,
  ];
  for (const token of malformedCompactTokens) {
    assert.equal(standaloneIdentity.verifyContextToken(token), null, `malformed compact token is rejected: ${token}`);
  }
  const [integrationVersion, integrationEncoded, integrationSignature] = integrationContextToken.split('.');
  const changedSignature = `${integrationSignature[0] === 'A' ? 'B' : 'A'}${integrationSignature.slice(1)}`;
  assert.equal(
    standaloneIdentity.verifyContextToken(`${integrationVersion}.${integrationEncoded}.${changedSignature}`),
    null,
    'invalid signatures are rejected'
  );

  // 3. Spin up erp.books (Entry) server + a completely SEPARATE standalone erp.leasing Express server on its own port
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Unified ERP Books',
      slug: 'unified-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.erp',
        givenName: 'ERP',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.unified',
    givenName: 'Chris',
    familyName: 'Unified',
    password: 'OpsPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });

  const erpBooksApp = createApp(catalog, { erpDataDir: tmpDir, identitySecret });
  const erpBooksServer = erpBooksApp.listen(0);
  const erpBooksBase = `http://127.0.0.1:${erpBooksServer.address().port}`;

  // Standalone erp.leasing Express server with its OWN isolated leasing.sqlite DB!
  const standaloneLeasingDbPath = path.join(tmpDir, 'leasing.sqlite');
  const leasingApp = createStandaloneLeasingApp({
    dbPath: standaloneLeasingDbPath,
    erpBooksBaseUrl: erpBooksBase,
    verifyContextToken: (token) => erpBooksApp.erpApps.sharedIdentity.verifyContextToken(token),
    // The standalone receiver must resolve its tenant independently of token claims.
    // This test injects the Catalog authority just as a configured deployment must.
    resolveTenantErpGuid: () => sys.erpGuid,
    requireAuth: (_req, res) => res.status(401).json({ error: 'Shared identity token required' }),
  });
  const leasingServer = leasingApp.listen(0);
  const leasingBase = `http://127.0.0.1:${leasingServer.address().port}`;

  try {
    // Sign in to erp.books
    const loginRes = await fetch(`${erpBooksBase}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.unified',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // Obtain unified context envelope & signed context token (Phase 2)
    const ctxRes = await fetch(`${erpBooksBase}/api/v1/identity/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ activeEntityId: 'entity-au-hq', activeLedgerId: 1 }),
    });
    assert.equal(ctxRes.status, 200);
    const ctxBody = await ctxRes.json();
    assert.equal(ctxBody.context.activeEntityId, 'entity-au-hq');
    assert.ok(ctxBody.contextToken.startsWith('erp2.'));
    const contextClaims = erpBooksApp.erpApps.sharedIdentity.verifyContextToken(ctxBody.contextToken);
    assert.equal(contextClaims.tenantErpGuid, ctxBody.context.erpGuid);
    assert.equal(contextClaims.principalType, 'human');
    assert.equal(contextClaims.principalId, String(ctxBody.context.userId));

    // Replay this correctly signed tenant-A token against a separate
    // configured receiver that independently resolves tenant B.
    const otherTenantGuid = '22222222-2222-4222-8222-222222222222';
    assert.notEqual(otherTenantGuid, contextClaims.tenantErpGuid, 'replay receiver must resolve a distinct tenant GUID');
    const crossTenantReceiver = createStandaloneLeasingApp({
      inMemory: true,
      verifyContextToken: (token) => erpBooksApp.erpApps.sharedIdentity.verifyContextToken(token),
      resolveTenantErpGuid: () => otherTenantGuid,
    });
    const crossTenantReceiverServer = crossTenantReceiver.listen(0);
    try {
      const replay = await fetch(
        `http://127.0.0.1:${crossTenantReceiverServer.address().port}/api/v1/contracts`,
        { headers: { 'X-Entry-Identity': ctxBody.contextToken } }
      );
      assert.equal(replay.status, 401);
      assert.equal((await replay.json()).code, 'TENANT_IDENTITY_MISMATCH');
    } finally {
      crossTenantReceiverServer.close();
      crossTenantReceiver.closeAll?.();
    }

    // Mounted Leasing must re-run host authentication and accept only the
    // host-created trusted identity context, not the presence of req.user alone.
    const mountedLeasingRes = await fetch(`${erpBooksBase}/leasing/api/v1/contracts`, {
      headers: { Cookie: cookie },
    });
    assert.equal(mountedLeasingRes.status, 200);

    const getCtxRes = await fetch(`${erpBooksBase}/api/v1/identity/context`, {
      headers: { Cookie: cookie },
    });
    assert.equal(getCtxRes.status, 200);
    const getCtxBody = await getCtxRes.json();
    assert.ok(getCtxBody.contextToken.startsWith('erp2.'));
    const getContextClaims = erpBooksApp.erpApps.sharedIdentity.verifyContextToken(getCtxBody.contextToken);
    assert.equal(getContextClaims.tenantErpGuid, getCtxBody.identityContext.tenantErpGuid);
    assert.equal(getContextClaims.principalType, 'human');
    assert.equal(getContextClaims.principalId, String(getCtxBody.context.userId));

    // Verify Phase 3: Provisioning hook, /health, local /config, and Central Diagnostics
    const provRes = await fetch(`${erpBooksBase}/api/v1/erp/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ systemSlug: sys.slug }),
    });
    assert.equal(provRes.status, 201);
    const provBody = await provRes.json();
    // ADR-0011: five canonical satellites; /leases is a compatibility alias for /leasing.
    assert.deepEqual(
      provBody.initialized.map((entry) => entry.module).sort(),
      ['leasing', 'loans', 'payroll', 'receivables', 'stock']
    );

    for (const mod of ['leases', 'loans', 'stock', 'payroll', 'leasing', 'receivables']) {
      const hRes = await fetch(`${erpBooksBase}/${mod}/health`);
      assert.equal(hRes.status, 200);
      assert.equal((await hRes.json()).status, 'ok');
    }

    const cfgPut = await fetch(`${erpBooksBase}/stock/api/v1/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ defaultCostingMethod: 'fifo' }),
    });
    assert.equal(cfgPut.status, 200);
    assert.equal((await cfgPut.json()).config.defaultCostingMethod, 'fifo');

    const diagRes = await fetch(`${erpBooksBase}/api/v1/erp/diagnostics`, { headers: { Cookie: cookie } });
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.ok(diagBody.logging);
    assert.ok(['journald', 'files', 'console'].includes(diagBody.logging.destination));
    // ADR-0011: Entry.Books plus all eleven mounted ERP satellites (12 canonical modules total).
    assert.deepEqual(
      diagBody.modules.map((module) => module.key).sort(),
      [
        'assets',
        'entry',
        'entry.books.ar',
        'investments',
        'leases',
        'loans',
        'payables',
        'payroll',
        'projects',
        'stock',
        'tax',
        'treasury',
      ]
    );

    // Verify Phase 1 error contract: missing Idempotency-Key returns 400 + requestId + no file:/// leak
    const badEvtRes = await fetch(`${erpBooksBase}/api/v1/ledger-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ eventType: 'lease.commenced', payload: { amountCents: 1000 } }),
    });
    assert.equal(badEvtRes.status, 400);
    assert.ok(badEvtRes.headers.get('x-request-id'));
    const badEvtText = await badEvtRes.text();
    assert.doesNotMatch(badEvtText, /file:\/\/\//);

    // Verify Phase 4: Standalone erp.leasing Express server (on its own port!) authenticated via shared contextToken
    const lsgHealth = await fetch(`${leasingBase}/health`);
    assert.equal(lsgHealth.status, 200);
    assert.equal((await lsgHealth.json()).app, 'leasing');

    const lsgHeaders = {
      'Content-Type': 'application/json',
      'X-Entry-Identity': ctxBody.contextToken,
      'X-Entity-Id': 'entity-au-hq',
      'X-Ledger-Id': '1',
    };
    for (const legacyHeaders of [
      { ...lsgHeaders, 'X-Entry-Identity': legacyToken },
      { ...lsgHeaders, 'X-Entry-Identity': '', Authorization: `Bearer ${legacyToken}` },
    ]) {
      const rejectedLegacy = await fetch(`${leasingBase}/api/v1/contracts`, {
        headers: legacyHeaders,
      });
      assert.equal(rejectedLegacy.status, 401, 'correctly signed legacy tokens are rejected at the receiver');
    }

    const [contextTokenVersion, contextTokenPayload, contextTokenSignature] = ctxBody.contextToken.split('.');
    const tamperedContextSignature = `${contextTokenSignature[0] === 'A' ? 'B' : 'A'}${contextTokenSignature.slice(1)}`;
    const invalidReceiverTokens = [
      ['unsupported tokenVersion', signPayload({ ...contextClaims, tokenVersion: 3 })],
      ['expired signed token', signPayload({ ...contextClaims, exp: Math.floor(Date.now() / 1000) - 1 })],
      ['missing principal claim', signPayload({ ...contextClaims, principalId: undefined })],
      ['tampered signature', `${contextTokenVersion}.${contextTokenPayload}.${tamperedContextSignature}`],
      ['malformed compact token', 'erp2.not-a-compact-token'],
    ];
    for (const [description, token] of invalidReceiverTokens) {
      for (const headers of [
        { ...lsgHeaders, 'X-Entry-Identity': token },
        { ...lsgHeaders, 'X-Entry-Identity': '', Authorization: `Bearer ${token}` },
      ]) {
        const rejected = await fetch(`${leasingBase}/api/v1/contracts`, { headers });
        assert.equal(rejected.status, 401, `${description} must be rejected by the receiver`);
        assert.equal((await rejected.json()).code, 'INVALID_IDENTITY_TOKEN', `${description} must fail before authorisation`);
      }
    }

    // Create Master Lease contract in standalone erp.leasing
    const createContractRes = await fetch(`${leasingBase}/api/v1/contracts`, {
      method: 'POST',
      headers: lsgHeaders,
      body: JSON.stringify({
        title: 'Master Equipment Lease 2026',
        contractNumber: 'ML-2026-01',
        role: 'LESSEE',
        leaseType: 'finance',
        isMasterLease: true,
        counterpartyName: 'Macquarie Equipment Finance',
        primaryStartDate: '2026-01-01',
        maturityDate: '2029-01-01',
        purchaseOptionType: 'fixed_price',
        purchaseOptionCents: 500000,
      }),
    });
    assert.equal(createContractRes.status, 201);
    const { contract } = await createContractRes.json();
    assert.equal(contract.entityId, 'entity-au-hq');
    assert.ok(fs.existsSync(standaloneLeasingDbPath));

    // Add Asset, Schedule, and Casualty/Stipulated Loss Schedule
    assert.equal(
      (await fetch(`${leasingBase}/api/v1/contracts/${contract.id}/assets`, {
        method: 'POST',
        headers: lsgHeaders,
        body: JSON.stringify({
          assetTag: 'EQ-100',
          description: 'Commercial Espresso Machine',
          unitCostCents: 1500000,
          softCostsCents: 150000,
          location: 'Sydney HQ',
        }),
      })).status,
      201
    );
    assert.equal(
      (await fetch(`${leasingBase}/api/v1/contracts/${contract.id}/schedules`, {
        method: 'POST',
        headers: lsgHeaders,
        body: JSON.stringify({
          effectiveFrom: '2026-01-01',
          frequency: 'monthly',
          timing: 'advance',
          paymentStructure: 'level',
          amountCents: 55000,
        }),
      })).status,
      201
    );
    assert.equal(
      (await fetch(`${leasingBase}/api/v1/contracts/${contract.id}/loss-schedules`, {
        method: 'POST',
        headers: lsgHeaders,
        body: JSON.stringify({
          periodNumber: 12,
          effectiveDate: '2026-12-31',
          stipulatedLossValueCents: 1100000,
          terminationValueCents: 1050000,
          insuranceOffsetCents: 1000000,
        }),
      })).status,
      201
    );

    // Emit financial events into erp.leasing's local transactional outbox
    const idemCommence = 'idem-leasing-commence-001';
    const emit1 = await fetch(`${leasingBase}/api/v1/contracts/${contract.id}/events`, {
      method: 'POST',
      headers: { ...lsgHeaders, 'Idempotency-Key': idemCommence },
      body: JSON.stringify({
        eventType: 'lease.commenced',
        effectiveDate: '2026-01-01',
        amountCents: 1650000,
      }),
    });
    assert.equal(emit1.status, 201);

    const emit2 = await fetch(`${leasingBase}/api/v1/contracts/${contract.id}/events`, {
      method: 'POST',
      headers: lsgHeaders,
      body: JSON.stringify({
        eventType: 'lease.schedule_posted',
        effectiveDate: '2026-01-15',
        amountCents: 55000,
      }),
    });
    assert.equal(emit2.status, 201);

    // Dispatch outbox EXCLUSIVELY over HTTP to erp.books (/api/v1/ledger-events)
    const dispatchRes = await fetch(`${leasingBase}/api/v1/outbox/dispatch`, {
      method: 'POST',
      headers: { ...lsgHeaders, Cookie: cookie },
      body: JSON.stringify({ erpBooksBaseUrl: erpBooksBase }),
    });
    assert.equal(dispatchRes.status, 200);
    const firstDispatchBody = await dispatchRes.json();
    assert.equal(firstDispatchBody.processed, 1, 'the first contract event is dispatched before its successor');
    assert.equal(firstDispatchBody.posted, 1);
    assert.equal(firstDispatchBody.failed, 0);

    // The per-contract ordering rule deliberately exposes the next event only
    // after its predecessor has been acknowledged in the prior dispatch.
    const secondDispatchRes = await fetch(`${leasingBase}/api/v1/outbox/dispatch`, {
      method: 'POST',
      headers: { ...lsgHeaders, Cookie: cookie },
      body: JSON.stringify({ erpBooksBaseUrl: erpBooksBase }),
    });
    assert.equal(secondDispatchRes.status, 200);
    const secondDispatchBody = await secondDispatchRes.json();
    assert.equal(secondDispatchBody.processed, 1);
    assert.equal(secondDispatchBody.posted, 1);
    assert.equal(secondDispatchBody.failed, 0);
    const dispatchBody = {
      ...secondDispatchBody,
      processed: firstDispatchBody.processed + secondDispatchBody.processed,
      posted: firstDispatchBody.posted + secondDispatchBody.posted,
      results: [...firstDispatchBody.results, ...secondDispatchBody.results],
    };
    const jeId1 = dispatchBody.results[0].journalEntryId;
    assert.ok(jeId1 > 0);

    // Verify idempotent replay directly against erp.books does NOT create a duplicate journal entry.
    // Check the Books provenance query, then replay the exact immutable event stored
    // by Leasing. A hand-authored approximation can omit fields and must be rejected.
    const provTraceRes = await fetch(
      `${erpBooksBase}/api/v1/ledger-events/provenance?idempotencyKey=${encodeURIComponent(idemCommence)}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(provTraceRes.status, 200);
    const provTrace = await provTraceRes.json();

    const replayDb = openLeasingDatabase(standaloneLeasingDbPath);
    let originalOutboxEvent;
    try {
      originalOutboxEvent = replayDb.prepare(`
        SELECT event_type, entity_id, ledger_id, effective_date, external_ref,
               description, payload_json, initiating_provenance_json
        FROM outbox_events
        WHERE idempotency_key = ?
      `).get(idemCommence);
    } finally {
      replayDb.close();
    }
    assert.ok(originalOutboxEvent, 'Expected the original Leasing outbox event to remain durable');
    const originalProvenance = originalOutboxEvent.initiating_provenance_json
      ? normalizeProvenanceEnvelope(JSON.parse(originalOutboxEvent.initiating_provenance_json))
      : null;
    assert.ok(originalProvenance, 'The original Leasing event must carry initiating provenance');
    assert.equal(String(originalProvenance.initiatingActorId), String(provTrace.identities.initiatingPrincipal.id));
    assert.equal(originalProvenance.initiatingActorType, provTrace.identities.initiatingPrincipal.type);
    assert.equal(originalProvenance.initiatingActorLabel, provTrace.identities.initiatingPrincipal.label);

    const replayHeaders = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: cookie,
      'Idempotency-Key': idemCommence,
      'X-Entity-Id': originalOutboxEvent.entity_id,
      'X-Ledger-Id': String(originalOutboxEvent.ledger_id),
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'erp.leasing',
        moduleGuid: '',
        idempotencyKey: idemCommence,
      }),
      'X-Entry-Provenance-Auth': signModuleProvenanceHeader({
        moduleKey: 'erp.leasing',
        moduleGuid: '',
        idempotencyKey: idemCommence,
        provenance: originalProvenance,
      }),
    };
    const replayRes = await fetch(`${erpBooksBase}/api/v1/ledger-events`, {
      method: 'POST',
      headers: replayHeaders,
      body: JSON.stringify({
        eventType: originalOutboxEvent.event_type,
        sourceSystem: 'erp.leasing',
        entityId: originalOutboxEvent.entity_id,
        ledgerId: Number(originalOutboxEvent.ledger_id),
        effectiveDate: originalOutboxEvent.effective_date,
        externalRef: originalOutboxEvent.external_ref,
        description: originalOutboxEvent.description,
        payload: JSON.parse(originalOutboxEvent.payload_json),
        provenance: originalProvenance,
      }),
    });
    const replayBody = await replayRes.json();
    assert.ok(replayRes.status === 200 || replayRes.status === 201, `Expected 200/201 replay, got ${replayRes.status}: ${JSON.stringify(replayBody)}`);
    assert.equal(replayBody.journalEntryId, jeId1);

    // Verify journal entries exist in erp.books authoritative ledger
    const eventsListRes = await fetch(`${erpBooksBase}/api/v1/ledger-events?sourceSystem=erp.leasing`, {
      headers: { Cookie: cookie },
    });
    assert.equal(eventsListRes.status, 200);
    const eventsList = await eventsListRes.json();
    assert.equal(eventsList.events.length, 2);
  } finally {
    leasingServer.close();
    leasingApp.closeAll?.();
    erpBooksServer.close();
    erpBooksApp.erpApps?.leaseApp?.closeAll?.();
    erpBooksApp.erpApps?.loanApp?.closeAll?.();
    erpBooksApp.erpApps?.stockApp?.closeAll?.();
    erpBooksApp.erpApps?.payrollApp?.closeAll?.();
    erpBooksApp.erpApps?.leasingApp?.closeAll?.();
    erpBooksApp.erpApps?.closeIdentityDb?.();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AC-04.4: source erp2 tokens are rejected by clone/restore-as-new tenants while exact same-tenant recovery preserves identity', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-restore-identity-replay-'));
  const identitySecret = 'clone-restore-identity-replay-secret-2026';
  let catalog = null;
  let identityDb = null;

  async function requestSourceTokenAtTenant(tenantErpGuid, token) {
    const app = createStandaloneLeasingApp({
      inMemory: true,
      verifyContextToken: (value) => sharedIdentity.verifyContextToken(value),
      resolveTenantErpGuid: () => tenantErpGuid,
    });
    const server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const response = await fetch(`${baseUrl}/api/v1/contracts`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { status: response.status, body: await response.json() };
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      app.closeAll?.();
    }
  }

  let sharedIdentity = null;
  try {
    catalog = createCatalog(tmpDir, { skipAutoSeed: true });
    identityDb = openIdentityDatabase(path.join(tmpDir, 'shared-identity.db'));
    sharedIdentity = createSharedIdentity(identityDb, { signingSecret: identitySecret });

    const source = catalog.createSystem({
      name: 'AC-04.4 Source Tenant',
      environment: 'prod',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'source-admin',
        givenName: 'Source',
        familyName: 'Administrator',
        password: 'SourceTenantPassword123!',
        adminRole: 'admin',
      },
    }, 'admin');
    const sourceModules = source.modules.map((module) => ({
      moduleType: module.moduleType,
      moduleGuid: module.moduleGuid,
    }));
    const sourcePathGenerationId = source.pathGenerationId;
    const backup = catalog.backupSystemDatabase(source.id, 'admin');

    const identityUser = sharedIdentity.upsertUser({
      username: 'source-tenant-human',
      displayName: 'Source Tenant Human',
      password: 'StrongSharedPassword#2026!',
      roles: ['owner'],
    });
    const sourceAuth = sharedIdentity.authenticate({
      username: 'source-tenant-human',
      password: 'StrongSharedPassword#2026!',
      identityContext: {
        tenantErpGuid: source.erpGuid,
        principalType: 'human',
        principalId: String(identityUser.userId),
      },
    });
    assert.ok(sourceAuth?.contextToken.startsWith('erp2.'));
    assert.equal(
      sharedIdentity.verifyContextToken(sourceAuth.contextToken).tenantErpGuid,
      source.erpGuid
    );
    assert.equal(
      (await requestSourceTokenAtTenant(source.erpGuid, sourceAuth.contextToken)).status,
      200,
      'the source token must authenticate against its own active tenant before lifecycle operations'
    );

    const clone = catalog.cloneSystem(source.id, {
      name: 'AC-04.4 Clone-as-New',
      environment: 'dev',
      cloneMode: 'deidentified',
      devAdminUsername: 'clone-bootstrap',
      devPassword: 'FreshCloneBootstrapPassword123!',
    }, 'admin');
    assert.notEqual(clone.system.erpGuid, source.erpGuid);
    assert.notEqual(clone.system.pathGenerationId, sourcePathGenerationId);
    for (const sourceModule of sourceModules) {
      const cloneModule = clone.system.modules.find((module) => module.moduleType === sourceModule.moduleType);
      assert.ok(cloneModule, `clone-as-new must retain the ${sourceModule.moduleType} module type`);
      assert.notEqual(cloneModule.moduleGuid, sourceModule.moduleGuid);
    }
    const cloneReplay = await requestSourceTokenAtTenant(clone.system.erpGuid, sourceAuth.contextToken);
    assert.equal(cloneReplay.status, 401);
    assert.equal(cloneReplay.body.code, 'TENANT_IDENTITY_MISMATCH');

    const restored = catalog.restoreSystemFromZip(backup.buffer, {
      operation: 'restore_as_new',
      nameOverride: 'AC-04.4 Restore-as-New',
      bootstrapAdminUsername: 'restore-bootstrap',
      bootstrapAdminPassword: 'FreshRestoreBootstrapPassword123!',
    }, 'admin');
    assert.notEqual(restored.system.erpGuid, source.erpGuid);
    assert.notEqual(restored.system.pathGenerationId, sourcePathGenerationId);
    for (const sourceModule of sourceModules) {
      const restoredModule = restored.system.modules.find((module) => module.moduleType === sourceModule.moduleType);
      assert.ok(restoredModule, `restore-as-new must retain the ${sourceModule.moduleType} module type`);
      assert.notEqual(restoredModule.moduleGuid, sourceModule.moduleGuid);
    }
    const restoreReplay = await requestSourceTokenAtTenant(restored.system.erpGuid, sourceAuth.contextToken);
    assert.equal(restoreReplay.status, 401);
    assert.equal(restoreReplay.body.code, 'TENANT_IDENTITY_MISMATCH');

    const sameTenantRecovery = catalog.restoreSystemFromZip(backup.buffer, {
      operation: 'overwrite_same_tenant',
      overwriteSystemId: source.id,
    }, 'admin');
    assert.equal(sameTenantRecovery.system.erpGuid, source.erpGuid);
    assert.equal(sameTenantRecovery.system.pathGenerationId, sourcePathGenerationId);
    assert.deepEqual(
      sameTenantRecovery.system.modules.map((module) => ({
        moduleType: module.moduleType,
        moduleGuid: module.moduleGuid,
      })),
      sourceModules,
      'same-tenant recovery must preserve the exact module identity map'
    );
    assert.equal(
      catalog.catalogDb.prepare(
        "SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).get(source.erpGuid).count,
      1,
      'same-tenant recovery must preserve exactly one active owner for the source ERP identity'
    );
    const activeGeneration = catalog.pathReservations.read({
      generationId: sourcePathGenerationId,
      erpGuid: source.erpGuid,
    });
    assert.equal(activeGeneration.lifecycleState, 'active');
    assert.equal(
      catalog.pathReservations.readMutationClaim({ generationId: sourcePathGenerationId }).ownerId,
      null,
      'successful same-tenant recovery must release its exact generation mutation claim'
    );
    assert.equal(
      (await requestSourceTokenAtTenant(sameTenantRecovery.system.erpGuid, sourceAuth.contextToken)).status,
      200,
      'the source token remains tenant-bound and usable only for the exact same-tenant recovery identity'
    );
  } finally {
    await catalog?.closeAll();
    identityDb?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
