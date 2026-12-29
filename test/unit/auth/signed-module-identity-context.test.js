import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  openIdentityDatabase,
  createSharedIdentity,
  createTrustedIdentityContext,
} from '../../../packages/shared-identity/index.js';
import { ensureLegalEntityRegistrySchemaV1 } from '../../../src/models/erp/legal-entity-schema.js';
import { createLegalEntityAdministrationService } from '../../../src/models/erp/legal-entity-admin.js';

const TENANT_GUID = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT_GUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function setupRegistryWithOwner() {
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
    `).run(Number(actor?.id) || null, String(actor?.username || 'test'), action, targetType, targetId, JSON.stringify(details));
  };
  const admin = createLegalEntityAdministrationService(db, { recordAudit, bookkeepingSystemRef: TENANT_GUID });
  const owner = { id: 7, username: 'owner', role: 'owner', activeDuty: 'operator', isDisabled: false };
  const controller = { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false };
  const entity = admin.createAccountingEntity({
    displayLabel: 'Acme Holdings Pty Ltd',
    actorPrincipalRef: 'human:7',
    actor: owner,
    reason: 'Create entity for #621 signed-context test.',
  });
  const proposal = admin.createOwnerProposal({
    accountingEntityRef: entity.accountingEntityRef,
    expectedOwnerVersion: 0,
    effectiveAt: '2025-01-01T00:00:00.000Z',
    claimRef: 'claim:621:1',
    verificationDecisionRef: 'decision:621:1',
    actorPrincipalRef: 'human:7',
    actor: owner,
    reason: 'Assign system owner.',
    requestId: 'req:621:1',
  });
  admin.decideOwnerProposal({
    proposalRef: proposal.proposalRef,
    decision: 'APPROVED',
    actorPrincipalRef: 'human:8',
    actor: controller,
    reason: 'Approve system owner.',
    hasPostedHistory: () => false,
    resolveVerificationDecision: (refs) => ({
      valid: true,
      finding: 'SUPPORTED',
      ...refs,
      evidenceRefs: [{
        evidenceDocumentRef: 'ev:621:1',
        evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
        evidenceRoleVersion: '1',
      }],
      basisRelationship: {
        accountingEntityRef: entity.accountingEntityRef,
        subjectKind: 'LEGAL_PERSON',
        subjectRef: 'subject:621:1',
        jurisdictionProfileRef: 'urn:entry:jurisdiction-profile:AU:NSW',
        profileVersion: '1',
        legalFormRef: 'urn:entry:legal-form:AU:COMPANY',
        legalFormVersion: '1',
        authorityRef: 'urn:entry:authority:AU:ASIC',
        authorityVersion: '1',
        verificationChannelRef: 'urn:entry:verification-channel:AU:ASIC-ORG-REGISTER',
        channelVersion: '1',
        verifierEligibilityRuleRef: 'urn:entry:verifier-rule:AU:COMPANY',
        ruleVersion: '1',
        claimRef: refs.claimRef,
        claimVersion: '1',
        verificationDecisionRef: refs.verificationDecisionRef,
        validFrom: '2025-01-01T00:00:00.000Z',
        validTo: null,
        actorPrincipalRef: 'human:9',
        reason: 'Synthetic basis.',
      },
    }),
  });
  return { db, admin, entity, owner, controller };
}

test('#621 AC-02/AC-03/AC-04: canonical signed accountingScope binds #620 owner and fails closed on forgery, placeholder, audience, tenant, ledger, or stale ownership', () => {
  const identityDb = openIdentityDatabase(':memory:');
  const { db: erpDb, admin, entity, owner, controller } = setupRegistryWithOwner();
  try {
    const shared = createSharedIdentity(identityDb, { signingSecret: 'test-secret-621' });
    const trustedIdentity = createTrustedIdentityContext({
      tenantErpGuid: TENANT_GUID,
      principalType: 'human',
      principalId: '7',
    });

    // Reject placeholder or non-canonical entityRef at issuance.
    assert.throws(() => shared.issueContextToken(
      { userId: 7, username: 'owner' },
      trustedIdentity,
      3600,
      {
        audience: 'erp.payroll',
        accountingScope: {
          version: 1,
          entityRef: 'default',
          ledgerRef: '1',
          ownershipAssignmentRef: 'own_1',
          ownershipVersion: 1,
        },
      },
    ), /canonical accounting-entity reference/);

    // Reject wildcard audience.
    assert.throws(() => shared.issueContextToken(
      { userId: 7, username: 'owner' },
      trustedIdentity,
      3600,
      { audience: '*' },
    ), /non-wildcard/);

    // Descriptive-only token (no accountingScope) must be rejected by verifyAccountingScopeToken.
    const descriptiveToken = shared.issueContextToken(
      { userId: 7, username: 'owner', activeEntityId: 'default', activeLedgerId: 1, roles: ['owner'] },
      trustedIdentity,
      3600,
      { audience: 'erp.payroll' },
    );
    assert.throws(() => shared.verifyAccountingScopeToken(descriptiveToken, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '1',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'ACCOUNTING_SCOPE_MISSING');

    // Issue canonical token from live #620 ownership resolution.
    const live = admin.resolveAuthoritativeLedgerOwner({ ledgerId: '1', bookkeepingSystemRef: TENANT_GUID });
    const canonicalScope = {
      version: 1,
      entityRef: live.accountingEntityRef,
      ledgerRef: '1',
      ownershipAssignmentRef: live.ownerEventRef,
      ownershipVersion: live.ownerVersion,
    };
    const token1 = shared.issueContextToken(
      { userId: 7, username: 'owner', activeEntityId: live.accountingEntityRef, activeLedgerId: 1, roles: ['owner'] },
      trustedIdentity,
      3600,
      { audience: 'erp.payroll', accountingScope: canonicalScope },
    );
    const token2 = shared.issueContextToken(
      { userId: 7, username: 'owner', activeEntityId: live.accountingEntityRef, activeLedgerId: 1, roles: ['owner'] },
      trustedIdentity,
      3600,
      { audience: 'erp.payroll', accountingScope: canonicalScope },
    );

    const verified1 = shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '1',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    });
    const verified2 = shared.verifyAccountingScopeToken(token2, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '1',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    });
    assert.equal(verified1.accountingScope.entityRef, entity.accountingEntityRef);
    assert.equal(verified1.accountingScope.ownershipVersion, 1);
    assert.notEqual(verified1.jti, verified2.jti, 'each issued token must carry a fresh jti');

    // Wrong tenant, wrong audience, wrong ledger, forged token, and missing live resolver all fail closed.
    assert.throws(() => shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: OTHER_TENANT_GUID,
      expectedAudience: 'erp.payroll',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'ACCOUNTING_SCOPE_TENANT_MISMATCH');

    assert.throws(() => shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.leasing',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'ACCOUNTING_SCOPE_AUDIENCE_MISMATCH');

    assert.throws(() => shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '2',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'ACCOUNTING_SCOPE_LEDGER_MISMATCH');

    assert.throws(() => shared.verifyAccountingScopeToken(token1 + 'tampered', {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'ACCOUNTING_SCOPE_TOKEN_INVALID');

    assert.throws(() => shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '1',
    }), (err) => err.code === 'ACCOUNTING_SCOPE_RESOLVER_UNAVAILABLE');

    // Revoking the entity owner invalidates previously signed token1 on live receiver revalidation.
    const archiveProposal = admin.createLifecycleProposal({
      accountingEntityRef: entity.accountingEntityRef,
      eventType: 'ARCHIVED',
      effectiveAt: '2025-02-01T00:00:00.000Z',
      claimRef: 'claim:621:archive',
      verificationDecisionRef: 'decision:621:archive',
      actorPrincipalRef: 'human:7',
      actor: owner,
      reason: 'Archive owner entity to test stale signed token rejection.',
      requestId: 'req:621:archive',
    });
    admin.decideLifecycleProposal({
      lifecycleProposalRef: archiveProposal.lifecycleProposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: controller,
      reason: 'Approve archive.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: (refs) => ({
        valid: true,
        finding: 'SUPPORTED',
        ...refs,
        evidenceRefs: [{
          evidenceDocumentRef: 'ev:621:archive',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
      }),
    });

    assert.throws(() => shared.verifyAccountingScopeToken(token1, {
      expectedTenantErpGuid: TENANT_GUID,
      expectedAudience: 'erp.payroll',
      expectedLedgerRef: '1',
      resolveAuthoritativeLedgerOwner: (input) => admin.resolveAuthoritativeLedgerOwner(input),
    }), (err) => err.code === 'LEDGER_OWNER_UNASSIGNED');
  } finally {
    identityDb.close();
    erpDb.close();
  }
});
