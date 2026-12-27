import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureLegalEntityRegistrySchemaV1 } from '../../../src/models/erp/legal-entity-schema.js';
import { ensureLegalEntityAdminSchemaV1 } from '../../../src/models/erp/legal-entity-admin-schema.js';
import { createLegalEntityAdministrationService } from '../../../src/models/erp/legal-entity-admin.js';

function database() {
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
  return db;
}

function auditWriter(db) {
  return (actor, action, targetType, targetId, details) => {
    db.prepare(`
      INSERT INTO erp_audit_logs
        (actor_user_id,actor_username,action,target_type,target_id,details_json,created_at)
      VALUES (?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    `).run(Number(actor?.id) || null, String(actor?.username || 'test'), action,
      targetType, targetId, JSON.stringify(details));
  };
}

const actor = { id: 7, username: 'entity-maker', role: 'owner', activeDuty: 'operator', isDisabled: false, permissions: ['legal_entity.manage', 'legal_entity.owner.propose', 'legal_entity.owner.approve'] };
const principal = 'human:7';

test('administration schema is additive, empty and idempotent', () => {
  const db = database();
  try {
    assert.deepEqual(ensureLegalEntityAdminSchemaV1(db), { version: 1, applied: true });
    assert.deepEqual(ensureLegalEntityAdminSchemaV1(db), { version: 1, applied: false });
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entities').get().count), 0);
  } finally { db.close(); }
});

test('entity creation and descriptive metadata updates are append-only and versioned', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const created = service.createAccountingEntity({
      displayLabel: 'Primary operating entity',
      description: 'Non-identity operator label.',
      actorPrincipalRef: principal,
      actor,
      reason: 'Create canonical registry record.',
    });
    assert.match(created.accountingEntityRef, /^ae_[0-9a-f]{32}$/);
    assert.equal(created.displayLabel, 'Primary operating entity');
    assert.equal(created.metadataVersion, 1);

    const updated = service.updateDescriptiveMetadata({
      accountingEntityRef: created.accountingEntityRef,
      displayLabel: 'Operating entity',
      description: 'Updated operator label.',
      expectedVersion: 1,
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'entity-editor', role: 'owner', activeDuty: 'operator', isDisabled: false, permissions: ['legal_entity.manage'] },
      reason: 'Clarify internal display label.',
    });
    assert.equal(updated.displayLabel, 'Operating entity');
    assert.equal(updated.metadataVersion, 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count), 2);
    assert.throws(() => db.prepare('UPDATE accounting_entity_descriptive_metadata SET display_label = ?').run('rewrite'), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM accounting_entity_descriptive_metadata').run(), /cannot be deleted/i);
  } finally { db.close(); }
});

test('descriptive metadata updates reject stale versions without writing audit', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const created = service.createAccountingEntity({
      displayLabel: 'Entity',
      actorPrincipalRef: principal,
      actor,
      reason: 'Create.',
    });
    assert.throws(() => service.updateDescriptiveMetadata({
      accountingEntityRef: created.accountingEntityRef,
      displayLabel: 'Stale update',
      expectedVersion: 0,
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'owner-editor', role: 'owner', activeDuty: 'operator', isDisabled: false, permissions: ['legal_entity.manage'] },
      reason: 'Stale version.',
    }), (error) => error.code === 'ENTITY_METADATA_VERSION_CONFLICT');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count), 1);
  } finally { db.close(); }
});

test('entity and audit writes roll back together when durable audit persistence fails', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, {
      bookkeepingSystemRef: 'test-erp-guid',
      recordAudit() { throw new Error('synthetic audit persistence failure'); },
    });
    assert.throws(() => service.createAccountingEntity({
      displayLabel: 'Must not persist',
      actorPrincipalRef: principal,
      actor,
      reason: 'Failure injection.',
    }), /synthetic audit persistence failure/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entities').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_descriptive_metadata').get().count), 0);
  } finally { db.close(); }
});

test('descriptive metadata is separate from legal identity and protected/evidence values', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const created = service.createAccountingEntity({
      displayLabel: 'Internal label only',
      description: 'Not a legal name, identifier or trading name.',
      actorPrincipalRef: principal,
      actor,
      reason: 'Synthetic metadata fixture.',
    });
    const columns = new Set(db.prepare('PRAGMA table_info(accounting_entity_descriptive_metadata)').all().map((row) => row.name));
    for (const forbidden of [
      'legal_name', 'trading_name', 'identifier_value', 'protected_value_ref',
      'comparison_token', 'evidence_payload', 'storage_uri', 'claim_ref',
      'verification_decision_ref',
    ]) assert.equal(columns.has(forbidden), false);
    assert.equal(service.getAccountingEntity(created.accountingEntityRef).displayLabel, 'Internal label only');
  } finally { db.close(); }
});

test('owner proposals require independent maker-checker and fail closed without #630 runtime', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const entity = service.createAccountingEntity({
      displayLabel: 'Ownership candidate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic proposal target.',
    });
    const proposal = service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:synthetic:1',
      verificationDecisionRef: 'decision:synthetic:1',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Propose initial system owner.',
      requestId: 'req:synthetic:1',
    });
    assert.match(proposal.proposalRef, /^aop_[0-9a-f]{32}$/);
    assert.throws(() => service.decideOwnerProposal({
      proposalRef: proposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Self approval attempt.',
      resolveVerificationDecision: () => ({ valid: true }),
    }), (error) => error.code === 'OWNER_PROPOSAL_SELF_APPROVAL');
    assert.throws(() => service.decideOwnerProposal({
      proposalRef: proposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'checker', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Runtime is unavailable.',
    }), (error) => error.code === 'VERIFICATION_RUNTIME_UNAVAILABLE');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_accounting_entity').get().count), 0);
  } finally { db.close(); }
});

test('owner proposal approval validates exact supported claim and commits basis, owner history, projection and audit atomically', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const entity = service.createAccountingEntity({
      displayLabel: 'Verified ownership candidate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic proposal target.',
    });
    const proposal = service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:synthetic:2',
      verificationDecisionRef: 'decision:synthetic:2',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Propose initial system owner.',
      requestId: 'req:synthetic:2',
    });
    const basisRelationship = {
      accountingEntityRef: entity.accountingEntityRef,
      subjectKind: 'LEGAL_PERSON',
      subjectRef: 'subject:synthetic:company',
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
      claimRef: 'claim:synthetic:2',
      claimVersion: '1',
      verificationDecisionRef: 'decision:synthetic:2',
      validFrom: '2000-01-01T00:00:00.000Z',
      actorPrincipalRef: 'human:9',
      reason: 'Synthetic verified legal basis.',
    };
    let resolverInput = null;
    const result = service.decideOwnerProposal({
      proposalRef: proposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'independent-checker', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Independent approval.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: (refs) => {
        resolverInput = refs;
        return {
        valid: true,
        finding: 'SUPPORTED',
        ...refs,
        basisRelationship,
        evidenceRefs: [{
          evidenceDocumentRef: 'evidence:synthetic:1',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
      };
      },
    });
    assert.equal(resolverInput.actorPrincipalRef, 'human:8');
    assert.equal(resolverInput.actor.id, 8);
    assert.equal(resolverInput.purpose, 'LEGAL_ENTITY_OWNER_ASSIGNMENT');
    assert.equal(result.decision, 'APPROVED');
    assert.equal(db.prepare('SELECT accounting_entity_ref FROM bookkeeping_system_accounting_entity WHERE id = 1').get().accounting_entity_ref, entity.accountingEntityRef);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_basis_relationships').get().count), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_basis_evidence_refs').get().count), 1);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_audit_logs').get().count), 3);
    assert.equal(service.listOwnerProposals()[0].decision, 'APPROVED');
    assert.equal(service.getOwnershipDiagnostics().status, 'VALID');
    assert.equal(service.getOwnershipDiagnostics().accountingEntityRef, entity.accountingEntityRef);
  } finally { db.close(); }
});

test('owner proposal decision and owner mutation roll back together when audit persistence fails', () => {
  const db = database();
  try {
    let shouldFail = false;
    const service = createLegalEntityAdministrationService(db, {
      bookkeepingSystemRef: 'test-erp-guid',
      recordAudit: (a, action, type, id, details) => {
        if (shouldFail && action.includes('proposal.approved')) throw new Error('synthetic audit failure');
        auditWriter(db)(a, action, type, id, details);
      },
    });
    const entity = service.createAccountingEntity({
      displayLabel: 'Rollback candidate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic rollback fixture.',
    });
    const proposal = service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:synthetic:3',
      verificationDecisionRef: 'decision:synthetic:3',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Propose.',
      requestId: 'req:synthetic:3',
    });
    const basisRelationship = {
      accountingEntityRef: entity.accountingEntityRef,
      subjectKind: 'LEGAL_PERSON', subjectRef: 'subject:synthetic:rollback',
      jurisdictionProfileRef: 'urn:entry:jurisdiction-profile:AU:NSW', profileVersion: '1',
      legalFormRef: 'urn:entry:legal-form:AU:COMPANY', legalFormVersion: '1',
      authorityRef: 'urn:entry:authority:AU:ASIC', authorityVersion: '1',
      verificationChannelRef: 'urn:entry:verification-channel:AU:ASIC-ORG-REGISTER', channelVersion: '1',
      verifierEligibilityRuleRef: 'urn:entry:verifier-rule:AU:COMPANY', ruleVersion: '1',
      claimRef: 'claim:synthetic:3', claimVersion: '1',
      verificationDecisionRef: 'decision:synthetic:3', validFrom: '2000-01-01T00:00:00.000Z',
      actorPrincipalRef: 'human:9', reason: 'Synthetic verified legal basis.',
    };
    shouldFail = true;
    assert.throws(() => service.decideOwnerProposal({
      proposalRef: proposal.proposalRef, decision: 'APPROVED',
      actorPrincipalRef: 'human:8', actor: { id: 8, username: 'checker', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Audit failure.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: (refs) => ({ valid: true, finding: 'SUPPORTED', ...refs, basisRelationship, evidenceRefs: [{ evidenceDocumentRef: 'evidence:synthetic:rollback', evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS', evidenceRoleVersion: '1' }] }),
    }), /synthetic audit failure/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_accounting_entity').get().count), 0);
    assert.equal(service.listOwnerProposals()[0].decision, null);
  } finally { db.close(); }
});

test('archived entities cannot be proposed as system owner and immutable IDs cannot be deleted', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const entity = service.createAccountingEntity({
      displayLabel: 'Archived candidate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic lifecycle fixture.',
    });
    db.prepare(`
      INSERT INTO accounting_entity_lifecycle_events
        (accounting_entity_ref,event_type,effective_at,actor_principal_ref,approver_principal_ref,reason)
      VALUES (?,'ARCHIVED','2000-01-01T00:00:00.000Z','human:7','human:8','Synthetic archive.')
    `).run(entity.accountingEntityRef);
    assert.throws(() => service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:archived:1',
      verificationDecisionRef: 'decision:archived:1',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Must reject archived entity.',
      requestId: 'req:archived:1',
    }), (error) => error.code === 'ACCOUNTING_ENTITY_NOT_ACTIVE');
    assert.throws(() => db.prepare('DELETE FROM accounting_entities WHERE accounting_entity_ref = ?').run(entity.accountingEntityRef), /cannot be deleted/i);
    assert.equal(service.getOwnershipDiagnostics().status, 'UNASSIGNED');
  } finally { db.close(); }
});

test('future-dated owner proposals are exposed as non-sensitive diagnostics and cannot be mistaken for current ownership', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const entity = service.createAccountingEntity({
      displayLabel: 'Future candidate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic future fixture.',
    });
    const proposal = service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2099-01-01T00:00:00.000Z',
      claimRef: 'claim:future:1',
      verificationDecisionRef: 'decision:future:1',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Future-dated proposal.',
      requestId: 'req:future:1',
    });
    const diagnostics = service.getOwnershipDiagnostics({ now: '2026-12-27T00:00:00.000Z' });
    assert.equal(diagnostics.status, 'UNASSIGNED');
    assert.equal(diagnostics.accountingEntityRef, null);
    assert.deepEqual(diagnostics.futureProposalRefs, [proposal.proposalRef]);
    assert.equal(Object.hasOwn(diagnostics, 'claimRef'), false);
    assert.equal(Object.hasOwn(diagnostics, 'verificationDecisionRef'), false);
  } finally { db.close(); }
});

test('expired legal-basis references are reported without exposing evidence or identifier values', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const first = service.createAccountingEntity({
      displayLabel: 'First owner',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Initial entity.',
    });
    const firstProposal = service.createOwnerProposal({
      accountingEntityRef: first.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:expired:first',
      verificationDecisionRef: 'decision:expired:first',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Initial proposal.',
      requestId: 'req:expired:first',
    });
    const makeResolver = (entityRef, claimRef, decisionRef, validTo) => (refs) => ({
      valid: true,
      finding: 'SUPPORTED',
      ...refs,
      evidenceRefs: [{
        evidenceDocumentRef: 'evidence:expired:' + entityRef,
        evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
        evidenceRoleVersion: '1',
      }],
      basisRelationship: {
        accountingEntityRef: entityRef,
        subjectKind: 'LEGAL_PERSON',
        subjectRef: 'subject:expired:' + entityRef,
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
        claimRef,
        claimVersion: '1',
        verificationDecisionRef: decisionRef,
        validFrom: '2000-01-01T00:00:00.000Z',
        validTo,
        actorPrincipalRef: 'human:9',
        reason: 'Synthetic basis.',
      },
    });
    service.decideOwnerProposal({
      proposalRef: firstProposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'checker', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Initial approval.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: makeResolver(first.accountingEntityRef, 'claim:expired:first', 'decision:expired:first', null),
    });
    const current = db.prepare('SELECT version,owner_event_ref AS ownerEventRef,accounting_entity_ref AS ownerRef FROM bookkeeping_system_accounting_entity WHERE id = 1').get();
    const second = service.createAccountingEntity({
      displayLabel: 'Replacement owner',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic correction target.',
    });
    const correction = service.createOwnerProposal({
      accountingEntityRef: second.accountingEntityRef,
      expectedOwnerVersion: Number(current.version),
      expectedOwnerEventRef: current.ownerEventRef,
      expectedOwnerRef: current.ownerRef,
      effectiveAt: '2001-01-01T00:00:00.000Z',
      claimRef: 'claim:expired:second',
      verificationDecisionRef: 'decision:expired:second',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic pre-posting correction.',
      requestId: 'req:expired:second',
    });
    service.decideOwnerProposal({
      proposalRef: correction.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'checker', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Independent correction approval.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: makeResolver(second.accountingEntityRef, 'claim:expired:second', 'decision:expired:second', '2002-01-01T00:00:00.000Z'),
    });
    const diagnostics = service.getOwnershipDiagnostics({ now: '2026-12-27T00:00:00.000Z' });
    assert.equal(diagnostics.status, 'EXPIRED');
    assert.equal(diagnostics.accountingEntityRef, second.accountingEntityRef);
    assert.equal(Object.hasOwn(diagnostics, 'evidenceDocumentRef'), false);
  } finally { db.close(); }
});

test('lifecycle archive revokes current owner atomically and permits a later independently approved owner', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const makeVerification = (entityRef, claimRef, decisionRef, subjectSuffix) => (refs) => ({
      valid: true,
      finding: 'SUPPORTED',
      ...refs,
      evidenceRefs: [{
        evidenceDocumentRef: 'evidence:lifecycle:' + subjectSuffix,
        evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
        evidenceRoleVersion: '1',
      }],
      basisRelationship: {
        accountingEntityRef: entityRef,
        subjectKind: 'LEGAL_PERSON',
        subjectRef: 'subject:lifecycle:' + subjectSuffix,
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
        claimRef,
        claimVersion: '1',
        verificationDecisionRef: decisionRef,
        validFrom: '2000-01-01T00:00:00.000Z',
        actorPrincipalRef: 'human:9',
        reason: 'Synthetic verified basis.',
      },
    });
    const first = service.createAccountingEntity({
      displayLabel: 'Entity to archive',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Initial entity.',
    });
    const firstProposal = service.createOwnerProposal({
      accountingEntityRef: first.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2000-01-01T00:00:00.000Z',
      claimRef: 'claim:lifecycle:first',
      verificationDecisionRef: 'decision:lifecycle:first',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Initial owner proposal.',
      requestId: 'req:lifecycle:first',
    });
    service.decideOwnerProposal({
      proposalRef: firstProposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Approve initial owner.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: makeVerification(first.accountingEntityRef, 'claim:lifecycle:first', 'decision:lifecycle:first', 'first'),
    });
    const lifecycleProposal = service.createLifecycleProposal({
      accountingEntityRef: first.accountingEntityRef,
      eventType: 'ARCHIVED',
      effectiveAt: '2001-01-01T00:00:00.000Z',
      claimRef: 'claim:lifecycle:archive',
      verificationDecisionRef: 'decision:lifecycle:archive',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Entity ceased.',
      requestId: 'req:lifecycle:archive',
    });
    const lifecycleResult = service.decideLifecycleProposal({
      lifecycleProposalRef: lifecycleProposal.lifecycleProposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Approve archival.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: (refs) => ({
        valid: true,
        finding: 'SUPPORTED',
        ...refs,
        evidenceRefs: [{
          evidenceDocumentRef: 'evidence:lifecycle:archive',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
      }),
    });
    assert.ok(lifecycleResult.lifecycleEventRef);
    assert.ok(lifecycleResult.ownerRevocationEventRef);
    assert.equal(db.prepare('SELECT 1 FROM bookkeeping_system_accounting_entity WHERE id = 1').get(), undefined);
    assert.equal(db.prepare('SELECT event_type FROM bookkeeping_system_owner_history ORDER BY recorded_at DESC LIMIT 1').get().event_type, 'REVOCATION');

    const second = service.createAccountingEntity({
      displayLabel: 'Successor owner',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Create successor entity.',
    });
    const revocation = db.prepare('SELECT owner_event_ref AS ownerEventRef FROM bookkeeping_system_owner_history ORDER BY recorded_at DESC LIMIT 1').get();
    const secondProposal = service.createOwnerProposal({
      accountingEntityRef: second.accountingEntityRef,
      expectedOwnerVersion: 2,
      expectedOwnerEventRef: revocation.ownerEventRef,
      expectedOwnerRef: null,
      effectiveAt: '2002-01-01T00:00:00.000Z',
      claimRef: 'claim:lifecycle:second',
      verificationDecisionRef: 'decision:lifecycle:second',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Propose successor owner after revocation.',
      requestId: 'req:lifecycle:second',
    });
    service.decideOwnerProposal({
      proposalRef: secondProposal.proposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Approve successor owner.',
      hasPostedHistory: () => false,
      resolveVerificationDecision: makeVerification(second.accountingEntityRef, 'claim:lifecycle:second', 'decision:lifecycle:second', 'second'),
    });
    assert.equal(db.prepare('SELECT accounting_entity_ref FROM bookkeeping_system_accounting_entity WHERE id = 1').get().accounting_entity_ref, second.accountingEntityRef);
    assert.equal(Number(db.prepare('SELECT version FROM bookkeeping_system_accounting_entity WHERE id = 1').get().version), 3);

    const archivedEvent = db.prepare('SELECT lifecycle_event_ref AS ref FROM accounting_entity_lifecycle_events WHERE accounting_entity_ref = ? ORDER BY rowid DESC LIMIT 1').get(first.accountingEntityRef);
    const reactivate = service.createLifecycleProposal({
      accountingEntityRef: first.accountingEntityRef,
      eventType: 'REACTIVATED',
      expectedLifecycleEventRef: archivedEvent.ref,
      effectiveAt: '2002-06-01T00:00:00.000Z',
      claimRef: 'claim:lifecycle:reactivate',
      verificationDecisionRef: 'decision:lifecycle:reactivate',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic reactivation.',
      requestId: 'req:lifecycle:reactivate',
    });
    service.decideLifecycleProposal({
      lifecycleProposalRef: reactivate.lifecycleProposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Approve reactivation.',
      resolveVerificationDecision: (refs) => ({
        valid: true, finding: 'SUPPORTED', ...refs,
        evidenceRefs: [{
          evidenceDocumentRef: 'evidence:lifecycle:reactivate',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
      }),
    });
    const reactivatedEvent = db.prepare('SELECT lifecycle_event_ref AS ref FROM accounting_entity_lifecycle_events WHERE accounting_entity_ref = ? ORDER BY rowid DESC LIMIT 1').get(first.accountingEntityRef);
    const supersede = service.createLifecycleProposal({
      accountingEntityRef: first.accountingEntityRef,
      eventType: 'SUPERSEDED',
      relatedAccountingEntityRef: second.accountingEntityRef,
      expectedLifecycleEventRef: reactivatedEvent.ref,
      effectiveAt: '2003-01-01T00:00:00.000Z',
      claimRef: 'claim:lifecycle:supersede',
      verificationDecisionRef: 'decision:lifecycle:supersede',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic predecessor/successor relationship.',
      requestId: 'req:lifecycle:supersede',
    });
    const supersedeResult = service.decideLifecycleProposal({
      lifecycleProposalRef: supersede.lifecycleProposalRef,
      decision: 'APPROVED',
      actorPrincipalRef: 'human:8',
      actor: { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false },
      reason: 'Approve supersession.',
      resolveVerificationDecision: (refs) => ({
        valid: true, finding: 'SUPPORTED', ...refs,
        evidenceRefs: [{
          evidenceDocumentRef: 'evidence:lifecycle:supersede',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
        lineageRelationship: {
          predecessorAccountingEntityRef: first.accountingEntityRef,
          successorAccountingEntityRef: second.accountingEntityRef,
          relationshipTypeRef: 'urn:entry:entity-lineage:SUCCESSOR',
          relationshipTypeVersion: '1',
        },
      }),
    });
    assert.ok(supersedeResult.lineageRelationshipRef);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM accounting_entity_lineage').get().count), 1);
    assert.equal(service.getOwnershipDiagnostics().accountingEntityRef, second.accountingEntityRef);
  } finally { db.close(); }
});

test('AC-03.2: legacy ownership review enforces fail-closed dispositions for unassigned, conflicting, ambiguous, duplicate-looking, missing-evidence and rejected cases', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const controller = { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false };
    const candidate = service.createAccountingEntity({
      displayLabel: 'Candidate legal entity',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Synthetic legacy review candidate.',
    });

    // Owner (non-approver) and generic Admin cannot record legacy ownership reviews.
    const ownerOnly = { id: 7, username: 'owner-only', role: 'owner', activeDuty: 'operator', isDisabled: false };
    assert.throws(() => service.recordLegacyOwnershipReview({
      legacyScopeRef: 'legacy:book:books-1',
      classification: 'UNASSIGNED',
      disposition: 'REMAIN_UNASSIGNED',
      actorPrincipalRef: 'human:7',
      actor: ownerOnly,
      reason: 'Owner lacks approve capability.',
    }), (err) => err.code === 'LEGAL_ENTITY_SERVICE_AUTHORITY_DENIED');

    // Unassigned, conflicting, ambiguous, duplicate-looking, missing-evidence and rejected cases fail closed if marked READY_FOR_OWNER_PROPOSAL.
    for (const [classification, safeDisposition, mappingRef] of [
      ['UNASSIGNED', 'REMAIN_UNASSIGNED', null],
      ['CONFLICTING', 'BLOCKED_CONFLICT', null],
      ['AMBIGUOUS', 'REMAIN_UNASSIGNED', null],
      ['DUPLICATE_CANDIDATE', 'BLOCKED_CONFLICT', null],
      ['MISSING_EVIDENCE', 'NEEDS_INDEPENDENT_EVIDENCE', null],
      ['REJECTED_MAPPING', 'REJECTED', 'mapdec:legacy:rejected-1'],
    ]) {
      assert.throws(() => service.recordLegacyOwnershipReview({
        legacyScopeRef: 'legacy:book:' + classification.toLowerCase(),
        classification,
        disposition: 'READY_FOR_OWNER_PROPOSAL',
        candidateAccountingEntityRef: candidate.accountingEntityRef,
        claimRef: 'claim:legacy:1',
        verificationDecisionRef: 'decision:legacy:1',
        mappingDecisionRef: 'mapdec:legacy:1',
        actorPrincipalRef: 'human:8',
        actor: controller,
        reason: 'Must fail closed.',
      }), (err) => err.code === 'LEGACY_REVIEW_DISPOSITION_MISMATCH');

      const recorded = service.recordLegacyOwnershipReview({
        legacyScopeRef: 'legacy:book:' + classification.toLowerCase(),
        classification,
        disposition: safeDisposition,
        mappingDecisionRef: mappingRef,
        actorPrincipalRef: 'human:8',
        actor: controller,
        reason: 'Fail-closed legacy review disposition for ' + classification + '.',
      });
      assert.match(recorded.reviewRef, /^alr_[0-9a-f]{32}$/);
      assert.equal(recorded.classification, classification);
      assert.equal(recorded.disposition, safeDisposition);
    }

    // Reject inferred placeholder values such as "default" or system GUID.
    assert.throws(() => service.recordLegacyOwnershipReview({
      legacyScopeRef: 'legacy:book:placeholder',
      classification: 'EVIDENCE_BACKED_CANDIDATE',
      disposition: 'READY_FOR_OWNER_PROPOSAL',
      candidateAccountingEntityRef: candidate.accountingEntityRef,
      claimRef: 'default',
      verificationDecisionRef: 'decision:legacy:ok',
      mappingDecisionRef: 'mapdec:legacy:ok',
      actorPrincipalRef: 'human:8',
      actor: controller,
      reason: 'Inferred default placeholder must fail.',
    }), (err) => err.code === 'LEGACY_REVIEW_INFERRED_PLACEHOLDER_REJECTED');

    // Evidence-backed candidate fails closed without #1000 resolver (503) and on unsupported findings (409).
    assert.throws(() => service.recordLegacyOwnershipReview({
      legacyScopeRef: 'legacy:book:verified-1',
      classification: 'EVIDENCE_BACKED_CANDIDATE',
      disposition: 'READY_FOR_OWNER_PROPOSAL',
      candidateAccountingEntityRef: candidate.accountingEntityRef,
      claimRef: 'claim:legacy:ok',
      verificationDecisionRef: 'decision:legacy:ok',
      mappingDecisionRef: 'mapdec:legacy:ok',
      actorPrincipalRef: 'human:8',
      actor: controller,
      reason: 'No resolver supplied.',
    }), (err) => err.code === 'VERIFICATION_RUNTIME_UNAVAILABLE');

    assert.throws(() => service.recordLegacyOwnershipReview({
      legacyScopeRef: 'legacy:book:verified-1',
      classification: 'EVIDENCE_BACKED_CANDIDATE',
      disposition: 'READY_FOR_OWNER_PROPOSAL',
      candidateAccountingEntityRef: candidate.accountingEntityRef,
      claimRef: 'claim:legacy:ok',
      verificationDecisionRef: 'decision:legacy:ok',
      mappingDecisionRef: 'mapdec:legacy:ok',
      actorPrincipalRef: 'human:8',
      actor: controller,
      reason: 'Unsupported finding.',
      resolveVerificationDecision: (refs) => ({ ...refs, finding: 'INCONCLUSIVE', evidenceRefs: ['ev:1'] }),
    }), (err) => err.code === 'LEGACY_REVIEW_VERIFICATION_REJECTED');

    // Succeeds only with exact SUPPORTED decision from #1000 resolver; does not directly mutate owner history.
    const approved = service.recordLegacyOwnershipReview({
      legacyScopeRef: 'legacy:book:verified-1',
      classification: 'EVIDENCE_BACKED_CANDIDATE',
      disposition: 'READY_FOR_OWNER_PROPOSAL',
      candidateAccountingEntityRef: candidate.accountingEntityRef,
      claimRef: 'claim:legacy:ok',
      verificationDecisionRef: 'decision:legacy:ok',
      mappingDecisionRef: 'mapdec:legacy:ok',
      actorPrincipalRef: 'human:8',
      actor: controller,
      reason: 'Independent evidence and #626 mapping decision verified.',
      resolveVerificationDecision: (refs) => ({
        ...refs,
        finding: 'SUPPORTED',
        evidenceRefs: [{ evidenceDocumentRef: 'ev:legacy:1' }],
      }),
    });
    assert.equal(approved.disposition, 'READY_FOR_OWNER_PROPOSAL');
    assert.equal(service.listLegacyOwnershipReviews().length, 7);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count), 0);
    assert.equal(service.getOwnershipDiagnostics().legacyReviewCount, 7);

    // Review records are immutable (no UPDATE or DELETE).
    assert.throws(() => db.prepare("UPDATE legacy_ownership_review_records SET disposition='REJECTED'").run());
    assert.throws(() => db.prepare('DELETE FROM legacy_ownership_review_records').run());
  } finally { db.close(); }
});

test('AC-04.1 (#620): resolveAuthoritativeLedgerOwner returns verified entity and fails closed for unassigned, cross-system, stale-session, expired, and archived states', () => {
  const db = database();
  try {
    const service = createLegalEntityAdministrationService(db, { recordAudit: auditWriter(db), bookkeepingSystemRef: 'test-erp-guid' });
    const controller = { id: 8, username: 'controller', role: 'controller', activeDuty: 'operator', isDisabled: false };

    // Unassigned ledger fails closed.
    assert.throws(
      () => service.resolveAuthoritativeLedgerOwner({ ledgerId: 'books-main' }),
      (err) => err.code === 'LEDGER_OWNER_UNASSIGNED',
    );

    // Cross-system request fails closed.
    assert.throws(
      () => service.resolveAuthoritativeLedgerOwner({ ledgerId: 'books-main', bookkeepingSystemRef: 'other-erp-guid' }),
      (err) => err.code === 'LEGAL_ENTITY_SYSTEM_IDENTITY_MISMATCH',
    );

    const entity = service.createAccountingEntity({
      displayLabel: 'Authoritative Owner Entity',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Create entity for resolver test.',
    });
    const proposal = service.createOwnerProposal({
      accountingEntityRef: entity.accountingEntityRef,
      expectedOwnerVersion: 0,
      effectiveAt: '2025-01-01T00:00:00.000Z',
      claimRef: 'claim:resolver:1',
      verificationDecisionRef: 'decision:resolver:1',
      actorPrincipalRef: 'human:7',
      actor,
      reason: 'Propose system owner.',
      requestId: 'req:resolver:1',
    });
    service.decideOwnerProposal({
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
          evidenceDocumentRef: 'evidence:resolver:1',
          evidenceRoleRef: 'urn:entry:evidence-role:SUPPORTS',
          evidenceRoleVersion: '1',
        }],
        basisRelationship: {
          accountingEntityRef: entity.accountingEntityRef,
          subjectKind: 'LEGAL_PERSON',
          subjectRef: 'subject:resolver:1',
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
          validTo: '2026-06-01T00:00:00.000Z',
          actorPrincipalRef: 'human:9',
          reason: 'Synthetic resolver basis.',
        },
      }),
    });

    // Active valid ledger resolves exact canonical accountingEntityRef.
    const resolved = service.resolveAuthoritativeLedgerOwner({
      ledgerId: 'books-main',
      expectedOwnerVersion: 1,
      now: '2025-06-01T00:00:00.000Z',
    });
    assert.equal(resolved.accountingEntityRef, entity.accountingEntityRef);
    assert.equal(resolved.ledgerId, 'books-main');
    assert.equal(resolved.ownerVersion, 1);

    // Stale session owner version fails closed.
    assert.throws(
      () => service.resolveAuthoritativeLedgerOwner({
        ledgerId: 'books-main',
        expectedOwnerVersion: 0,
        now: '2025-06-01T00:00:00.000Z',
      }),
      (err) => err.code === 'LEDGER_OWNER_STALE_SESSION',
    );

    // Expired legal basis fails closed.
    assert.throws(
      () => service.resolveAuthoritativeLedgerOwner({
        ledgerId: 'books-main',
        now: '2026-12-01T00:00:00.000Z',
      }),
      (err) => err.code === 'LEDGER_OWNER_BASIS_EXPIRED',
    );
  } finally { db.close(); }
});


