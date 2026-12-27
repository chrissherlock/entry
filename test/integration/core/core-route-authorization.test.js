import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';
import { openCoreDatabase, createEntryCoreService } from '../../../src/models/core/index.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCoreRouter } from '../../../src/controllers/core.js';
import { createTrustedIdentityContext } from '../../../packages/shared-identity/index.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const POLICY = 'core-membership-policy-v1';

async function withCoreServer({
  principalType = 'human',
  principalId = '1',
  identityPrincipalId = principalId,
  tenantErpGuid = TENANT_A,
  identityTenantErpGuid = tenantErpGuid,
  systemErpGuid = null,
  isDisabled = false,
  userRole = 'owner',
  allSystemsAccess = false,
  trustedIdentity = true,
  genericServiceToken = false,
  missingIdentityContext = false,
  identityContextOverride = undefined,
  traceDiagnostics = false,
} = {}, fn) {
  const db = openCoreDatabase(':memory:');
  const coreService = createEntryCoreService(db);
  const app = express();
  const tracer = traceDiagnostics ? createRequestTracing() : null;
  app.use(express.json());
  app.use((req, _res, next) => {
    req.requestId = 'req-core-route-auth';
    if (genericServiceToken) {
      req.user = {
        id: null,
        username: 'service-token',
        role: 'service_token',
        principalType: 'service_token',
        isServiceToken: true,
        isIntegration: false,
      };
    } else if (principalType === 'human') {
      req.user = {
        id: Number(principalId),
        username: `user-${principalId}`,
        role: userRole,
        allSystemsAccess,
        isDisabled,
      };
    } else {
      req.user = {
        id: null,
        username: `integration-${principalId}`,
        role: 'integration',
        principalType: 'integration',
        isServiceToken: true,
        isIntegration: true,
        integrationId: Number(principalId),
        integrationIsDisabled: false,
      };
    }
    const identity = { tenantErpGuid: identityTenantErpGuid, principalType, principalId: identityPrincipalId };
    if (!missingIdentityContext) {
      req.identityContext = identityContextOverride !== undefined
        ? identityContextOverride
        : trustedIdentity ? createTrustedIdentityContext(identity) : identity;
    }
    if (systemErpGuid) req.system = { erpGuid: systemErpGuid };
    next();
  });
  if (tracer) app.use(tracer.middleware);
  app.use('/api/v1', createCoreRouter({ express, coreService }));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ baseUrl, db, coreService, tracer });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}

function createBook(db, {
  bookId,
  tenantErpGuid = TENANT_A,
  principalType = 'human',
  principalId = '1',
  roleKey = 'OWNER',
  canPrepare = roleKey === 'OWNER' || roleKey === 'PREPARER',
  canApprove = roleKey === 'OWNER',
  canReleaseFunds = roleKey === 'OWNER',
  membership = true,
} = {}) {
  const existingSystemBook = db.prepare(`
    SELECT book_id AS bookId
    FROM books
    WHERE tenant_erp_guid = ? AND system_book_id = book_id
    LIMIT 1
  `).get(tenantErpGuid);
  createCoreGovernanceService(db).createBook({
    bookId,
    name: `Test ${bookId}`,
    baseCurrency: 'AUD',
    tenantErpGuid,
    systemBookId: existingSystemBook?.bookId || bookId,
  });
  if (!membership) return;
  db.prepare(`
    INSERT INTO book_memberships (
      membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      membership_status, effective_from, effective_until, membership_version,
      capability_policy_version, created_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', NULL, NULL, 1, ?, ?)
  `).run(
    `mem-${bookId}-${principalType}-${principalId}`,
    bookId,
    tenantErpGuid,
    principalType,
    principalId,
    roleKey,
    canPrepare ? 1 : 0,
    canApprove ? 1 : 0,
    canReleaseFunds ? 1 : 0,
    POLICY,
    '2026-12-27T00:00:00.000Z'
  );
}

function createLegacyBookMembership(db, { bookId, actorId = '1' } = {}) {
  db.prepare(`
    INSERT INTO book_memberships (
      membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      membership_status, effective_from, effective_until, membership_version,
      capability_policy_version, created_at
    ) VALUES (?, ?, ?, NULL, NULL, NULL, 'OWNER', 1, 1, 1, 1, 'UNRESOLVED', NULL, NULL, 1, NULL, ?)
  `).run(`legacy-${bookId}`, bookId, actorId, '2026-12-27T00:00:00.000Z');
}

async function reqJson(baseUrl, method, path, { body = null, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: response.status,
    headers: response.headers,
    json: await response.json().catch(() => ({})),
  };
}

function assertSameDenialContract(actual, expected) {
  assert.equal(actual.status, expected.status);
  assert.deepEqual(actual.json, expected.json);
  for (const header of ['content-type', 'cache-control', 'vary', 'www-authenticate', 'idempotent-replayed']) {
    assert.equal(actual.headers.get(header), expected.headers.get(header), `header ${header}`);
  }
}

const partyPayload = {
  book_id: 'book-a',
  actor_id: '1',
  party_type: 'BANK_OR_LENDER',
  legal_name: 'Example Bank Pty Ltd',
  display_name: 'Example Bank',
  country_code: 'AU',
  roles: ['LENDER'],
};

const evidencePayload = {
  book_id: 'book-a',
  uploaded_by_actor_id: '1',
  doc_category: 'BANK_STATEMENT',
  title: 'Example bank statement',
  storage_uri: 's3://entry-evidence/book-a/statement.pdf',
  mime_type: 'application/pdf',
  file_size_bytes: 128,
  sha256_hex: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
};

test('Core party and evidence reads require active membership in the exact tenant-bound book', async () => {
  await withCoreServer({}, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    const seededParty = coreService.parties.upsertParty({
      bookId: 'book-a',
      partyType: 'BANK_OR_LENDER',
      legalName: 'Example Bank Pty Ltd',
      displayName: 'Example Bank',
      roles: ['LENDER'],
    });
    coreService.parties.addPartyPaymentRail({
      bookId: 'book-a',
      partyId: seededParty.partyId,
      railType: 'AU_BSB_ACCT',
      accountHolderName: 'Example Bank Pty Ltd',
      routingOrBsbCode: '000-000',
      accountNumberMasked: '••••1234',
      isDefault: true,
    });
    createBook(db, { bookId: 'book-b', principalId: '2' });
    createBook(db, { bookId: 'book-cross-tenant', tenantErpGuid: TENANT_B });
    createBook(db, { bookId: 'book-inactive' });
    db.prepare(`
      UPDATE book_memberships
      SET membership_status = 'SUSPENDED', is_active = 0, membership_version = membership_version + 1
      WHERE membership_id = ?
    `).run('mem-book-inactive-human-1');
    createBook(db, { bookId: 'book-ambiguous' });
    const partyReadBooks = [];
    const evidenceReadBooks = [];
    const originalPartyList = coreService.parties.listParties;
    const originalEvidenceList = coreService.referenceData.listEvidenceDocuments;
    coreService.parties.listParties = (bookId, ...args) => {
      partyReadBooks.push(bookId);
      return originalPartyList(bookId, ...args);
    };
    coreService.referenceData.listEvidenceDocuments = (bookId, ...args) => {
      evidenceReadBooks.push(bookId);
      return originalEvidenceList(bookId, ...args);
    };
    db.exec('DROP INDEX idx_core_memberships_typed_current_subject');
    db.prepare(`
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
        role_key, can_prepare, can_approve, can_release_funds, is_active,
        membership_status, effective_from, effective_until, membership_version,
        capability_policy_version, created_at
      ) VALUES (?, ?, NULL, ?, 'human', '1', 'OWNER', 1, 1, 1, 1, 'ACTIVE', NULL, NULL, 1, ?, ?)
    `).run('mem-book-ambiguous-duplicate', 'book-ambiguous', TENANT_A, POLICY, '2026-12-27T00:00:00.000Z');

    const allowedParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(allowedParties.status, 200);
    assert.equal(allowedParties.json.parties.length, 1);
    assert.deepEqual(allowedParties.json.parties[0].roles.map((role) => role.roleType), ['LENDER']);
    assert.equal(allowedParties.json.parties[0].paymentRails.length, 1);
    assert.deepEqual(partyReadBooks, ['book-a']);

    const deniedParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-b');
    const crossTenantParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-cross-tenant');
    const missingParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=missing-book');
    const inactiveParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-inactive');
    const ambiguousParties = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-ambiguous');
    assert.equal(deniedParties.status, 404);
    assertSameDenialContract(deniedParties, crossTenantParties);
    assertSameDenialContract(deniedParties, missingParties);
    assertSameDenialContract(deniedParties, inactiveParties);
    assertSameDenialContract(deniedParties, ambiguousParties);

    const allowedEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-a');
    assert.equal(allowedEvidence.status, 200);
    assert.deepEqual(allowedEvidence.json, { documents: [] });
    assert.deepEqual(evidenceReadBooks, ['book-a']);

    const deniedEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-b');
    const crossTenantEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-cross-tenant');
    const missingEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=missing-book');
    const inactiveEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-inactive');
    const ambiguousEvidence = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-ambiguous');
    assert.equal(deniedEvidence.status, 404);
    assertSameDenialContract(deniedEvidence, crossTenantEvidence);
    assertSameDenialContract(deniedEvidence, missingEvidence);
    assertSameDenialContract(deniedEvidence, inactiveEvidence);
    assertSameDenialContract(deniedEvidence, ambiguousEvidence);

    const deniedPartyPost = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: { ...partyPayload, book_id: 'book-b' },
      headers: { 'Idempotency-Key': 'non-enumeration-denied-party' },
    });
    const missingPartyPost = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: { ...partyPayload, book_id: 'missing-book' },
      headers: { 'Idempotency-Key': 'non-enumeration-missing-party' },
    });
    assertSameDenialContract(deniedPartyPost, missingPartyPost);

    const deniedEvidencePost = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: { ...evidencePayload, book_id: 'book-b' },
      headers: { 'Idempotency-Key': 'non-enumeration-denied-evidence' },
    });
    const missingEvidencePost = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: { ...evidencePayload, book_id: 'missing-book' },
      headers: { 'Idempotency-Key': 'non-enumeration-missing-evidence' },
    });
    assertSameDenialContract(deniedEvidencePost, missingEvidencePost);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 0);
  });

  await withCoreServer({ principalType: 'integration', principalId: '7' }, async ({ baseUrl, db }) => {
    createBook(db, {
      bookId: 'book-a',
      principalType: 'integration',
      principalId: '7',
      roleKey: 'VIEWER',
      canPrepare: false,
      canApprove: false,
      canReleaseFunds: false,
    });
    const deniedPartyPost = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'non-enumeration-viewer-party' },
    });
    const missingPartyPost = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: { ...partyPayload, book_id: 'missing-book' },
      headers: { 'Idempotency-Key': 'non-enumeration-viewer-party-missing' },
    });
    assertSameDenialContract(deniedPartyPost, missingPartyPost);

    const deniedEvidencePost = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'non-enumeration-viewer-evidence' },
    });
    const missingEvidencePost = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: { ...evidencePayload, book_id: 'missing-book' },
      headers: { 'Idempotency-Key': 'non-enumeration-viewer-evidence-missing' },
    });
    assertSameDenialContract(deniedEvidencePost, missingEvidencePost);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 0);
  });

});


test('trusted principal must match the authenticated request and Catalog tenant', async () => {
  await withCoreServer({ principalId: '2', identityPrincipalId: '1' }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a', principalId: '1' });
    let reads = 0;
    const listParties = coreService.parties.listParties;
    coreService.parties.listParties = (...args) => {
      reads += 1;
      return listParties(...args);
    };
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(reads, 0);
  });

  await withCoreServer({ systemErpGuid: TENANT_B }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a', tenantErpGuid: TENANT_A });
    let reads = 0;
    const listParties = coreService.parties.listParties;
    coreService.parties.listParties = (...args) => {
      reads += 1;
      return listParties(...args);
    };
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(reads, 0);
  });
});

test('caller-supplied actor IDs cannot select another principal or mutate party/evidence without membership', async () => {
  await withCoreServer({
    principalId: '2',
    userRole: 'admin',
    allSystemsAccess: true,
  }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a', principalId: '1' });
    const seededParty = coreService.parties.upsertParty({
      bookId: 'book-a',
      partyType: 'BANK_OR_LENDER',
      legalName: 'Private Bank Pty Ltd',
      roles: ['LENDER'],
    });
    coreService.parties.addPartyPaymentRail({
      bookId: 'book-a',
      partyId: seededParty.partyId,
      railType: 'AU_BSB_ACCT',
      accountHolderName: 'Private Bank Pty Ltd',
      routingOrBsbCode: '111-111',
      accountNumberMasked: '••••5678',
    });
    let partyReadCalls = 0;
    let evidenceReadCalls = 0;
    const listParties = coreService.parties.listParties;
    const listEvidenceDocuments = coreService.referenceData.listEvidenceDocuments;
    coreService.parties.listParties = (...args) => {
      partyReadCalls += 1;
      return listParties(...args);
    };
    coreService.referenceData.listEvidenceDocuments = (...args) => {
      evidenceReadCalls += 1;
      return listEvidenceDocuments(...args);
    };

    const deniedPartyRead = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    const deniedEvidenceRead = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-a');
    assert.equal(deniedPartyRead.status, 404);
    assert.equal(deniedEvidenceRead.status, 404);
    assert.equal(partyReadCalls, 0);
    assert.equal(evidenceReadCalls, 0);

    const party = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'spoofed-party' },
    });
    const evidence = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'spoofed-evidence' },
    });

    assert.equal(party.status, 404);
    assert.equal(evidence.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM party_roles').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM party_payment_rails').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 0);
  });
});

test('active read-only integration membership permits reads but not party or evidence writes', async () => {
  await withCoreServer({ principalType: 'integration', principalId: '7' }, async ({ baseUrl, db }) => {
    createBook(db, {
      bookId: 'book-a',
      principalType: 'integration',
      principalId: '7',
      roleKey: 'VIEWER',
      canPrepare: false,
      canApprove: false,
      canReleaseFunds: false,
    });

    const read = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    const evidenceRead = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-a');
    const party = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'integration-party' },
    });
    const evidence = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'integration-evidence' },
    });

    assert.equal(read.status, 200);
    assert.equal(evidenceRead.status, 200);
    assert.equal(party.status, 404);
    assert.equal(evidence.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 0);
  });
});

test('untrusted, disabled, generic-token and legacy-unresolved principals fail closed before protected access', async () => {
  await withCoreServer({ trustedIdentity: false }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    let reads = 0;
    const listParties = coreService.parties.listParties;
    coreService.parties.listParties = (...args) => {
      reads += 1;
      return listParties(...args);
    };
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(reads, 0);
  });

  await withCoreServer({ isDisabled: true }, async ({ baseUrl, db }) => {
    createBook(db, { bookId: 'book-a' });
    const response = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'disabled-human' },
    });
    assert.equal(response.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 0);
  });

  await withCoreServer({}, async ({ baseUrl, db }) => {
    createBook(db, { bookId: 'book-a', membership: false });
    createLegacyBookMembership(db, { bookId: 'book-a', actorId: '1' });
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.deepEqual(response.json, {
      error: 'Core book not found.',
      code: 'CORE_BOOK_NOT_FOUND',
      details: null,
      requestId: 'req-core-route-auth',
    });
  });


  await withCoreServer({ principalType: 'service_account', trustedIdentity: false }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    let reads = 0;
    const listParties = coreService.parties.listParties;
    coreService.parties.listParties = (...args) => {
      reads += 1;
      return listParties(...args);
    };
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(response.json.code, 'CORE_BOOK_NOT_FOUND');
    assert.equal(reads, 0);
  });

  await withCoreServer({ missingIdentityContext: true }, async ({ baseUrl, db }) => {
    createBook(db, { bookId: 'book-a' });
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(response.json.code, 'CORE_BOOK_NOT_FOUND');
  });

  await withCoreServer({ trustedIdentity: false, identityTenantErpGuid: 'not-a-tenant-guid' }, async ({ baseUrl, db }) => {
    createBook(db, { bookId: 'book-a' });
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(response.json.code, 'CORE_BOOK_NOT_FOUND');
  });

  await withCoreServer({ genericServiceToken: true }, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    let reads = 0;
    const listParties = coreService.parties.listParties;
    coreService.parties.listParties = (...args) => {
      reads += 1;
      return listParties(...args);
    };
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 403);
    assert.equal(response.json.code, 'CORE_PRINCIPAL_REQUIRED');
    assert.equal(reads, 0);
  });
});


test('authorization denials retain safe request-correlated trace diagnostics', async () => {
  await withCoreServer({ traceDiagnostics: true }, async ({ baseUrl, db, tracer }) => {
    createBook(db, { bookId: 'book-a', membership: false });
    const response = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(response.status, 404);
    assert.equal(response.json.code, 'CORE_BOOK_NOT_FOUND');
    const traceId = response.headers.get('x-trace-id');
    assert.ok(traceId);
    const trace = tracer.getTrace(traceId);
    assert.ok(trace);
    assert.equal(trace.requestId, 'req-core-route-auth');
    const denial = trace.events.find((event) => event.event === 'core.authorization.denied');
    assert.ok(denial);
    assert.equal(denial.reasonCode, 'CORE_MEMBERSHIP_NOT_ACTIVE');
    assert.equal(denial.method, 'GET');
    assert.equal(denial.route, '/core/parties');
    assert.equal(Object.hasOwn(denial, 'bookId'), false);
    assert.equal(Object.hasOwn(denial, 'tenantErpGuid'), false);
    assert.equal(Object.hasOwn(denial, 'principalId'), false);
    assert.equal(JSON.stringify(response.json).includes('book-a'), false);
  });
});

test('party and evidence idempotent replays re-authorize current membership before returning stored responses', async () => {
  await withCoreServer({}, async ({ baseUrl, db }) => {
    createBook(db, { bookId: 'book-a' });

    const firstParty = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-revocation-replay' },
    });
    assert.equal(firstParty.status, 201);

    db.prepare(`
      UPDATE book_memberships
      SET membership_status = 'REVOKED', is_active = 0, membership_version = membership_version + 1
      WHERE membership_id = ?
    `).run('mem-book-a-human-1');

    const deniedPartyReplay = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-revocation-replay' },
    });
    assert.equal(deniedPartyReplay.status, 404);
    assert.equal(deniedPartyReplay.headers.get('idempotent-replayed'), null);
    const deniedPartyReadAfterRevocation = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    assert.equal(deniedPartyReadAfterRevocation.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 1);

    createBook(db, { bookId: 'book-b' });
    const secondEvidencePayload = { ...evidencePayload, book_id: 'book-b' };
    const firstEvidence = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: secondEvidencePayload,
      headers: { 'Idempotency-Key': 'evidence-revocation-replay' },
    });
    assert.equal(firstEvidence.status, 201);
    assert.equal(firstEvidence.json.uploadedByActorId, 'user-1');

    db.prepare(`
      UPDATE book_memberships
      SET membership_status = 'REVOKED', is_active = 0, membership_version = membership_version + 1
      WHERE membership_id = ?
    `).run('mem-book-b-human-1');

    const deniedEvidenceReplay = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: secondEvidencePayload,
      headers: { 'Idempotency-Key': 'evidence-revocation-replay' },
    });
    assert.equal(deniedEvidenceReplay.status, 404);
    assert.equal(deniedEvidenceReplay.headers.get('idempotent-replayed'), null);
    const deniedEvidenceReadAfterRevocation = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-b');
    assert.equal(deniedEvidenceReadAfterRevocation.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 1);
  });
});



test('loss of prepare capability is effective on the next request', async () => {
  await withCoreServer({}, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    const calls = { party: 0, evidence: 0 };
    const upsertParty = coreService.parties.upsertParty.bind(coreService.parties);
    const registerEvidence = coreService.referenceData.registerEvidenceDocument.bind(coreService.referenceData);
    coreService.parties.upsertParty = (...args) => { calls.party += 1; return upsertParty(...args); };
    coreService.referenceData.registerEvidenceDocument = (...args) => { calls.evidence += 1; return registerEvidence(...args); };
    const firstParty = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-capability-loss' },
    });
    assert.equal(firstParty.status, 201);
    const firstEvidence = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'evidence-capability-loss' },
    });
    assert.equal(firstEvidence.status, 201);

    db.prepare(`
      UPDATE book_memberships
      SET can_prepare = 0, membership_version = membership_version + 1
      WHERE membership_id = ?
    `).run('mem-book-a-human-1');

    const deniedPartyWrite = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-capability-loss-new-key' },
    });
    const deniedEvidenceWrite = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'evidence-capability-loss-new-key' },
    });
    assert.equal(deniedPartyWrite.status, 404);
    assert.equal(deniedEvidenceWrite.status, 404);

    const partyRead = await reqJson(baseUrl, 'GET', '/api/v1/core/parties?book_id=book-a');
    const evidenceRead = await reqJson(baseUrl, 'GET', '/api/v1/core/evidence?book_id=book-a');
    assert.equal(partyRead.status, 200);
    assert.equal(evidenceRead.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 1);
    assert.deepEqual(calls, { party: 1, evidence: 1 });
  });
});


test('party and evidence replays are denied after prepare capability loss', async () => {
  await withCoreServer({}, async ({ baseUrl, db, coreService }) => {
    createBook(db, { bookId: 'book-a' });
    const calls = { party: 0, evidence: 0 };
    const upsertParty = coreService.parties.upsertParty.bind(coreService.parties);
    const registerEvidence = coreService.referenceData.registerEvidenceDocument.bind(coreService.referenceData);
    coreService.parties.upsertParty = (...args) => { calls.party += 1; return upsertParty(...args); };
    coreService.referenceData.registerEvidenceDocument = (...args) => { calls.evidence += 1; return registerEvidence(...args); };
    const firstParty = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-capability-replay' },
    });
    assert.equal(firstParty.status, 201);
    const firstEvidence = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'evidence-capability-replay' },
    });
    assert.equal(firstEvidence.status, 201);

    db.prepare(`
      UPDATE book_memberships
      SET can_prepare = 0, membership_version = membership_version + 1
      WHERE membership_id = ?
    `).run('mem-book-a-human-1');

    const partyReplay = await reqJson(baseUrl, 'POST', '/api/v1/core/parties', {
      body: partyPayload,
      headers: { 'Idempotency-Key': 'party-capability-replay' },
    });
    const evidenceReplay = await reqJson(baseUrl, 'POST', '/api/v1/core/evidence', {
      body: evidencePayload,
      headers: { 'Idempotency-Key': 'evidence-capability-replay' },
    });
    assert.equal(partyReplay.status, 404);
    assert.equal(evidenceReplay.status, 404);
    assert.equal(partyReplay.json.code, 'CORE_BOOK_NOT_FOUND');
    assert.equal(evidenceReplay.json.code, 'CORE_BOOK_NOT_FOUND');
    assert.equal(partyReplay.headers.get('idempotent-replayed'), null);
    assert.equal(evidenceReplay.headers.get('idempotent-replayed'), null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM parties').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM evidence_documents').get().count, 1);
    assert.deepEqual(calls, { party: 1, evidence: 1 });
  });
});

test('configured Core data directory persists book membership across router instances', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-route-persistence-'));
  const identityContext = createTrustedIdentityContext({
    tenantErpGuid: TENANT_A,
    principalType: 'human',
    principalId: '1',
  });
  async function startRouter() {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.requestId = 'req-core-route-persistence';
      req.user = { id: 1, username: 'user-1', isDisabled: false };
      req.identityContext = identityContext;
      next();
    });
    const router = createCoreRouter({ express, dataDir });
    app.use('/api/v1', router);
    const server = await new Promise((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    return {
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      async close() {
        await new Promise((resolve) => server.close(resolve));
        router.closeAll();
      },
    };
  }

  try {
    const first = await startRouter();
    const created = await reqJson(first.baseUrl, 'POST', '/api/v1/core/books', {
      body: { book_id: 'persistent-book', name: 'Persistent Core Book' },
    });
    assert.equal(created.status, 201);
    await first.close();
    assert.equal(fs.existsSync(path.join(dataDir, 'core.db')), true);

    const second = await startRouter();
    const read = await reqJson(second.baseUrl, 'GET', '/api/v1/core/parties?book_id=persistent-book');
    assert.equal(read.status, 200);
    assert.deepEqual(read.json, { parties: [] });
    await second.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
