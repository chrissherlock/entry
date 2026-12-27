import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLegalEntityAdministrationRouter } from '../../../src/controllers/legal-entity-administration.js';
import { ensureLegalEntityRegistrySchemaV1 } from '../../../src/models/erp/legal-entity-schema.js';
import { createLegalEntityAdministrationService } from '../../../src/models/erp/legal-entity-admin.js';
import { DatabaseSync } from 'node:sqlite';

function makeService() {
  const db = new DatabaseSync(':memory:');
  ensureLegalEntityRegistrySchemaV1(db);
  db.exec(`
    CREATE TABLE erp_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
  const recordAudit = (actor, action, targetType, targetId, details) => {
    db.prepare(`
      INSERT INTO erp_audit_logs
        (actor_user_id,actor_username,action,target_type,target_id,details_json,created_at)
      VALUES (?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    `).run(Number(actor?.id) || null, String(actor?.username || 'test'), action,
      targetType, targetId, JSON.stringify(details));
  };
  const service = createLegalEntityAdministrationService(db, { recordAudit, bookkeepingSystemRef: 'test-erp-guid' });
  return { db, service };
}

async function withServer(role, activeDuty, run, options = {}) {
  const { db, service } = makeService();
  const app = express();
  app.use(express.json());
  app.use(createLegalEntityAdministrationRouter({
    express,
    requireAuth: (req, _res, next) => {
      const requestRole = String(req.headers['x-test-role'] || role);
      const id = requestRole === 'controller' ? 8 : 7;
      const permissions = requestRole === 'controller' && Array.isArray(options.controllerPermissions)
        ? options.controllerPermissions
        : undefined;
      req.user = {
        id,
        username: requestRole + '-user',
        role: requestRole,
        activeDuty,
        isDisabled: options.isDisabled ?? false,
        ...(permissions ? { permissions } : {}),
      };
      req.identityContext = {
        tenantErpGuid: options.tenantErpGuid || 'test-erp-guid',
        principalType: options.principalType || 'human',
        principalId: options.principalId || String(id),
      };
      req.requestId = 'req:http-test';
      next();
    },
    resolveErpStore: () => ({ legalEntityAdministration: service, resolveIdentityVerification: options.resolveIdentityVerification, hasPostedHistory: () => false }),
  }));
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    await run('http://127.0.0.1:' + address.port, db);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
}

test('operational owner can create and view non-identity entity metadata over the tenant API', async () => {
  await withServer('owner', 'operator', async (base) => {
    const created = await fetch(base + '/legal-entities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayLabel: 'Synthetic entity', description: 'Internal label only', reason: 'HTTP integration test.' }),
    });
    assert.equal(created.status, 201);
    const entity = await created.json();
    assert.match(entity.accountingEntityRef, /^ae_[0-9a-f]{32}$/);
    const listed = await fetch(base + '/legal-entities');
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).entities[0].displayLabel, 'Synthetic entity');
    const diagnostics = await fetch(base + '/legal-entities/ownership-diagnostics');
    assert.equal(diagnostics.status, 200);
    assert.equal((await diagnostics.json()).diagnostics.status, 'UNASSIGNED');
  });
});

test('generic Admin role and Admin Duty cannot use legal-entity operational permissions', async () => {
  await withServer('admin', 'operator', async (base) => {
    const response = await fetch(base + '/legal-entities');
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'LEGAL_ENTITY_OPERATIONAL_DUTY_REQUIRED');
  });
  await withServer('owner', 'admin', async (base) => {
    const response = await fetch(base + '/legal-entities');
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'LEGAL_ENTITY_OPERATIONAL_DUTY_REQUIRED');
  });
});

test('independent Controller checker cannot approve ownership until #630 verification runtime is connected', async () => {
  await withServer('owner', 'operator', async (base, db) => {
    const created = await fetch(base + '/legal-entities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayLabel: 'Proposal entity', reason: 'Synthetic HTTP proposal.' }),
    });
    const entity = await created.json();
    const proposalResponse = await fetch(base + '/legal-entities/owner-proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountingEntityRef: entity.accountingEntityRef,
        expectedOwnerVersion: 0,
        effectiveAt: '2000-01-01T00:00:00.000Z',
        claimRef: 'claim:http:1',
        verificationDecisionRef: 'decision:http:1',
        reason: 'Synthetic owner proposal.',
      }),
    });
    assert.equal(proposalResponse.status, 201);
    const proposal = await proposalResponse.json();
    const controllerResponse = await fetch(base + '/legal-entities/owner-proposals/' + proposal.proposalRef + '/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'controller' },
      body: JSON.stringify({ decision: 'APPROVED', reason: 'Checker approval.' }),
    });
    assert.equal(controllerResponse.status, 503);
    assert.equal((await controllerResponse.json()).code, 'VERIFICATION_RUNTIME_UNAVAILABLE');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
    const lifecycle = await fetch(base + '/legal-entities/' + entity.accountingEntityRef + '/lifecycle-proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventType: 'ARCHIVED',
        effectiveAt: '2000-01-01T00:00:00.000Z',
        claimRef: 'claim:http:lifecycle',
        verificationDecisionRef: 'decision:http:lifecycle',
        reason: 'Synthetic lifecycle request.',
      }),
    });
    assert.equal(lifecycle.status, 201);
    const lifecycleProposal = await lifecycle.json();
    const lifecycleDecision = await fetch(base + '/legal-entities/lifecycle-proposals/' + lifecycleProposal.lifecycleProposalRef + '/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'controller' },
      body: JSON.stringify({ decision: 'APPROVED', reason: 'Synthetic lifecycle checker.' }),
    });
    assert.equal(lifecycleDecision.status, 503);
    assert.equal((await lifecycleDecision.json()).code, 'VERIFICATION_RUNTIME_UNAVAILABLE');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_lifecycle_events').get().count), 0);
  });
});

test('disabled, integration and wrong-system principals cannot enumerate legal entities', async () => {
  await withServer('owner', 'operator', async (base) => {
    const response = await fetch(base + '/legal-entities');
    assert.equal(response.status, 401);
  }, { isDisabled: true });
  await withServer('owner', 'operator', async (base) => {
    const response = await fetch(base + '/legal-entities');
    assert.equal(response.status, 401);
  }, { principalType: 'integration', principalId: '44' });
  await withServer('owner', 'operator', async (base) => {
    const response = await fetch(base + '/legal-entities');
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'LEGAL_ENTITY_SYSTEM_IDENTITY_MISMATCH');
  }, { tenantErpGuid: 'other-system' });
});


test('tenant ERP store supplies the #1000 resolver with the authenticated checker context', async () => {
  let resolverCalls = 0;
  await withServer('owner', 'operator', async (base, db) => {
    const created = await fetch(base + '/legal-entities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayLabel: 'Unauthorised checker entity', reason: 'Synthetic missing-capability check.' }),
    });
    const entity = await created.json();
    const proposalResponse = await fetch(base + '/legal-entities/owner-proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountingEntityRef: entity.accountingEntityRef,
        expectedOwnerVersion: 0,
        effectiveAt: '2000-01-01T00:00:00.000Z',
        claimRef: 'claim:http:no-cap',
        verificationDecisionRef: 'decision:http:no-cap',
        reason: 'Synthetic resolver proposal without capability.',
      }),
    });
    assert.equal(proposalResponse.status, 201);
    const proposal = await proposalResponse.json();
    const denied = await fetch(base + '/legal-entities/owner-proposals/' + proposal.proposalRef + '/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'controller' },
      body: JSON.stringify({ decision: 'APPROVED', reason: 'Checker lacking resolve capability.' }),
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'LEGAL_ENTITY_PERMISSION_REQUIRED');
    assert.equal(resolverCalls, 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
  }, {
    resolveIdentityVerification: () => {
      resolverCalls += 1;
      throw new Error('Should not be called without identity.verification.resolve.');
    },
  });

  let resolverInput = null;
  await withServer('owner', 'operator', async (base, db) => {
    const created = await fetch(base + '/legal-entities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayLabel: 'Resolver entity', reason: 'Synthetic resolver wiring test.' }),
    });
    const entity = await created.json();
    const proposalResponse = await fetch(base + '/legal-entities/owner-proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountingEntityRef: entity.accountingEntityRef,
        expectedOwnerVersion: 0,
        effectiveAt: '2000-01-01T00:00:00.000Z',
        claimRef: 'claim:http:resolver',
        verificationDecisionRef: 'decision:http:resolver',
        reason: 'Synthetic resolver proposal.',
      }),
    });
    assert.equal(proposalResponse.status, 201);
    const proposal = await proposalResponse.json();
    const response = await fetch(base + '/legal-entities/owner-proposals/' + proposal.proposalRef + '/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'controller' },
      body: JSON.stringify({ decision: 'APPROVED', reason: 'Checker resolution attempt.' }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE');
    assert.equal(resolverInput.actorPrincipalRef, 'human:8');
    assert.equal(resolverInput.actor.identityContext.tenantErpGuid, 'test-erp-guid');
    assert.equal(resolverInput.purpose, 'LEGAL_ENTITY_OWNER_ASSIGNMENT');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
  }, {
    controllerPermissions: ['legal_entity.view', 'legal_entity.owner.approve', 'identity.verification.resolve'],
    resolveIdentityVerification: (input) => {
      resolverInput = input;
      const error = new Error('The owning #627/#629 reference resolvers are not configured.');
      error.status = 503;
      error.code = 'IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE';
      throw error;
    },
  });
});

test('AC-03.2 HTTP: legacy ownership review routes enforce Controller approval permission and fail closed', async () => {
  await withServer('owner', 'operator', async (base) => {
    const ownerDenied = await fetch(base + '/legal-entities/legacy-reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        legacyScopeRef: 'legacy:book:http-1',
        classification: 'CONFLICTING',
        disposition: 'BLOCKED_CONFLICT',
        reason: 'Owner cannot record legacy review.',
      }),
    });
    assert.equal(ownerDenied.status, 403);

    const created = await fetch(base + '/legal-entities/legacy-reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'controller' },
      body: JSON.stringify({
        legacyScopeRef: 'legacy:book:http-1',
        classification: 'CONFLICTING',
        disposition: 'BLOCKED_CONFLICT',
        reason: 'Conflicting legacy scope remains unassigned.',
      }),
    });
    assert.equal(created.status, 201);
    const review = await created.json();
    assert.equal(review.disposition, 'BLOCKED_CONFLICT');

    const listed = await fetch(base + '/legal-entities/legacy-reviews');
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).reviews.length, 1);
  });
});

