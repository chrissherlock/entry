import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openCoreDatabase, createEntryCoreService } from '../../../src/models/core/index.js';
import { createCoreRouter } from '../../../src/controllers/core.js';
import { createTrustedIdentityContext } from '../../../packages/shared-identity/index.js';

const TEST_TENANT_GUID = '11111111-1111-4111-8111-111111111111';

async function withCoreServer(fn) {
  const db = openCoreDatabase(':memory:');
  const coreService = createEntryCoreService(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.requestId = req.headers['x-request-id'] || 'req_core_int';
    req.user = { id: 1, username: 'alice', isDisabled: false };
    req.identityContext = createTrustedIdentityContext({
      tenantErpGuid: TEST_TENANT_GUID,
      principalType: 'human',
      principalId: '1',
    });
    next();
  });
  app.use('/api/v1', createCoreRouter({ express, coreService }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn({ baseUrl, coreService, db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}

async function reqJson(baseUrl, method, urlPath, { body = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, json };
}

test('entry.core HTTP integration: exercises all 6 spec acceptance tests end-to-end over /api/v1/core/*', async () => {
  await withCoreServer(async ({ baseUrl, coreService, db }) => {
    // Bootstrap book & memberships
    const bk = await reqJson(baseUrl, 'POST', '/api/v1/core/books', {
      body: { book_id: 'book_01', name: 'Entry Corp', base_currency: 'AUD', profile_mode: 'MULTI_USER_SOD' },
    });
    assert.equal(bk.status, 201);
    const bootstrappedOwner = db.prepare(`SELECT actor_id AS actorId, tenant_erp_guid AS tenantErpGuid, principal_type AS principalType, principal_id AS principalId, role_key AS roleKey, membership_status AS membershipStatus, is_active AS isActive FROM book_memberships WHERE book_id = ? AND principal_type IS NOT NULL`).get('book_01');
    assert.deepEqual({ ...bootstrappedOwner }, {
      actorId: null,
      tenantErpGuid: TEST_TENANT_GUID,
      principalType: 'human',
      principalId: '1',
      roleKey: 'OWNER',
      membershipStatus: 'ACTIVE',
      isActive: 1,
    });
    coreService.governance.upsertMembership({ bookId: 'book_01', actorId: 'usr_alice', roleKey: 'APPROVER', canPrepare: true, canApprove: true });
    coreService.governance.upsertSodPolicy({ bookId: 'book_01', actionScope: 'LOAN_ADJUSTMENT', enforceMakerChecker: true });

    // Test 1: SoD Enforcement over HTTP
    const authOk = await reqJson(baseUrl, 'POST', '/api/v1/core/context/authorize', {
      body: { book_id: 'book_01', actor_id: 'usr_alice', action_scope: 'LOAN_ADJUSTMENT', maker_actor_id: 'usr_bob', amount_cents: 2408 },
    });
    assert.equal(authOk.status, 200);
    assert.equal(authOk.json.authorized, true);

    const authBlocked = await reqJson(baseUrl, 'POST', '/api/v1/core/context/authorize', {
      body: { book_id: 'book_01', actor_id: 'usr_alice', action_scope: 'LOAN_ADJUSTMENT', maker_actor_id: 'usr_alice', amount_cents: 2408 },
    });
    assert.equal(authBlocked.status, 409);
    assert.equal(authBlocked.json.code, 'SOD_MAKER_CHECKER_VIOLATION');

    // Test 2 & Test 3: Universal Party Multi-Role Reuse + Idempotency Replay & Conflict Guard
    const partyPayload = {
      book_id: 'book_01',
      party_type: 'BANK_OR_LENDER',
      legal_name: 'Example Home Loans Pty Ltd',
      display_name: 'Example Bank',
      tax_identifier_type: 'ABN',
      tax_identifier_value: '12345678901',
      country_code: 'AU',
      roles: ['LENDER', 'SUPPLIER'],
    };
    const p1 = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-upsert-001' },
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.roles.length, 2);

    // Identical replay returns exact same partyId with Idempotent-Replayed: true
    const p2 = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-upsert-001' },
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.headers.get('idempotent-replayed'), 'true');
    assert.equal(p2.json.partyId, p1.json.partyId);

    // Mismatched payload with same key returns 422
    const pConflict = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: { ...partyPayload, display_name: 'Different Bank' },
      headers: { 'Idempotency-Key': 'party-upsert-001' },
    });
    assert.equal(pConflict.status, 422);
    assert.equal(pConflict.json.code, 'IDEMPOTENCY_PAYLOAD_MISMATCH');

    // Test 4: Evidence Vault Provenance
    const sha = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
    const ev = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      headers: { 'Idempotency-Key': 'evd-001' },
      body: {
        book_id: 'book_01',
        party_id: p1.json.partyId,
        doc_category: 'BANK_STATEMENT',
        title: 'Loan & Offset Statement Feb 2027',
        storage_uri: 's3://entry-evidence/book_01/2027/03/stmt_feb_2027.pdf',
        mime_type: 'application/pdf',
        file_size_bytes: 482910,
        sha256_hex: sha,
        document_date: '2027-03-01',
      },
    });
    assert.equal(ev.status, 201);
    assert.equal(ev.json.sha256Hex, sha);

    // Test 5: Exact Integer FX Conversion
    const fxRate = await reqJson(baseUrl, 'POST', '/api/v1/core/fx/rates', {
      body: {
        book_id: 'book_01',
        from_currency: 'USD',
        to_currency: 'AUD',
        rate_date: '2027-03-01',
        rate_scaled_int: 1523400,
        rate_scale: 1000000,
        source_label: 'RBA_DAILY',
        evidence_doc_id: ev.json.evidenceDocId,
      },
    });
    assert.equal(fxRate.status, 201);
    const fxConv = await reqJson(baseUrl, 'POST', '/api/v1/core/fx/convert', {
      body: { book_id: 'book_01', amount_cents: 10000, from_currency: 'USD', to_currency: 'AUD', conversion_date: '2027-03-02' },
    });
    assert.equal(fxConv.status, 200);
    assert.equal(fxConv.json.convertedCents, 15234);

    // Test 6: Baseline NEEDS_RESEARCH -> VERIFIED + Tamper-Evident Audit Chain Verification
    const bsl = await reqJson(baseUrl, 'POST', '/api/v1/core/baselines', {
      body: {
        book_id: 'book_01',
        target_module: 'entry.loan',
        target_entity_type: 'loan_principal',
        baseline_date: '2027-03-01',
        amount_cents: 45000000,
        currency_code: 'AUD',
        confidence_status: 'NEEDS_RESEARCH',
      },
    });
    assert.equal(bsl.status, 201);

    const openBefore = await reqJson(baseUrl, 'GET', '/api/v1/core/baselines/open?book_id=book_01');
    assert.equal(openBefore.json.items.length, 1);

    const verified = await reqJson(baseUrl, 'POST', `/api/v1/core/baselines/${bsl.json.baselineItemId}/verify`, {
      body: { book_id: 'book_01', evidence_doc_id: ev.json.evidenceDocId, verified_amount_cents: 44850000 },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.confidenceStatus, 'VERIFIED');

    const openAfter = await reqJson(baseUrl, 'GET', '/api/v1/core/baselines/open?book_id=book_01');
    assert.equal(openAfter.json.items.length, 0);

    const auditVerify = await reqJson(baseUrl, 'GET', '/api/v1/core/audit-log/verify?book_id=book_01');
    assert.equal(auditVerify.status, 200);
    assert.equal(auditVerify.json.valid, true);
    assert.equal(auditVerify.json.checkedCount, 2);
  });
});
