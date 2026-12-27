import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureIdentityVerificationSchemaV1 } from '../../../src/models/erp/identity-verification-schema.js';
import { createIdentityVerificationService } from '../../../src/models/erp/identity-verification.js';

const SYSTEM = '11111111-1111-4111-8111-111111111111';
const OTHER_SYSTEM = '22222222-2222-4222-8222-222222222222';
const ROLE_SUPPORTS = 'urn:entry:evidence-role:SUPPORTS';
const PROFILE = 'urn:entry:jurisdiction-profile:AU:NSW';
const AUTHORITY = 'urn:entry:authority:AU:ASIC';
const CHANNEL = 'urn:entry:verification-channel:AU:ASIC-ORG-REGISTER';
const VERIFIER_RULE = 'urn:entry:verifier-eligibility:AU:PUBLIC-REGISTER-REVIEW';
const PREDICATE = 'test:predicate:LEGAL_BASIS';

function actor(id, permissions = []) {
  return {
    id, username: 'synthetic-' + id, role: 'reviewer', activeDuty: 'operator',
    isDisabled: false, permissions,
    identityContext: { tenantErpGuid: SYSTEM, principalType: 'human', principalId: String(id) },
  };
}
const maker = actor(7, ['identity.claim.create','identity.claim.correct','identity.evidence.register','identity.evidence.link']);
const verifier = actor(8, ['identity.verification.decide','identity.verification.resolve','identity.lifecycle.manage']);
const resolver = actor(9, ['identity.verification.resolve','identity.lifecycle.manage']);
const disputeReviewer = actor(10, ['identity.lifecycle.manage']);

function database(systemRef = SYSTEM) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE erp_metadata (id INTEGER PRIMARY KEY CHECK(id=1), erp_guid TEXT NOT NULL);');
  db.prepare('INSERT INTO erp_metadata (id,erp_guid) VALUES (1,?)').run(systemRef);
  db.exec("CREATE TABLE erp_audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT,actor_user_id INTEGER,actor_username TEXT NOT NULL,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,details_json TEXT NOT NULL,created_at TEXT NOT NULL);");
  return db;
}
function auditWriter(db) {
  return (who, action, type, target, details) => db.prepare(
    'INSERT INTO erp_audit_logs (actor_user_id,actor_username,action,target_type,target_id,details_json,created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(Number(who?.id) || null, String(who?.username || 'system'), action, type, target, JSON.stringify(details), new Date().toISOString());
}
function adapters(overrides = {}) {
  return {
    resolveSubject: (a) => ({ valid:true,systemRef:SYSTEM,subjectKind:a.subjectKind,subjectRef:a.subjectRef,validFrom:'2000-01-01T00:00:00.000Z' }),
    resolveClaimPredicate: (a) => ({ valid:true,systemRef:SYSTEM,predicateRef:a.predicateRef,predicateVersion:a.predicateVersion,allowedSubjectKinds:['LEGAL_PERSON'],allowedValueKinds:['REFERENCE'],requiresIdentifierAssignment:false,validFrom:'2000-01-01T00:00:00.000Z' }),
    resolveIdentifierAssignment: (a) => ({ valid:true,systemRef:SYSTEM,identifierAssignmentRef:a.identifierAssignmentRef,identifierTypeRef:a.identifierTypeRef,identifierTypeVersion:a.identifierTypeVersion }),
    resolveIdentifierType: (a) => ({ valid:true,systemRef:SYSTEM,identifierTypeRef:a.identifierTypeRef,identifierTypeVersion:a.identifierTypeVersion }),
    resolveJurisdictionProfile: (a) => ({ valid:true,systemRef:SYSTEM,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,legalFormRef:a.legalFormRef,legalFormVersion:a.legalFormVersion,validFrom:'2000-01-01T00:00:00.000Z' }),
    resolveAuthority: (a) => ({ valid:true,systemRef:SYSTEM,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,validFrom:'2000-01-01T00:00:00.000Z' }),
    resolveVerificationChannel: (a) => ({ valid:true,systemRef:SYSTEM,verificationChannelRef:a.verificationChannelRef,channelVersion:a.channelVersion,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,validFrom:'2000-01-01T00:00:00.000Z' }),
    resolveVerifierEligibility: (a) => ({ valid:true,eligible:true,systemRef:SYSTEM,verifierPrincipalRef:a.verifierPrincipalRef,verifierEligibilityRuleRef:a.verifierEligibilityRuleRef,verifierRuleVersion:a.verifierRuleVersion,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,verificationChannelRef:a.verificationChannelRef,channelVersion:a.channelVersion,makerVerifierMustDiffer:true,validFrom:'2000-01-01T00:00:00.000Z' }),
    ...overrides,
  };
}
function service(db, options = {}) {
  ensureIdentityVerificationSchemaV1(db,{systemRef:SYSTEM});
  return createIdentityVerificationService(db, {
    systemRef: SYSTEM, recordAudit: auditWriter(db), ...adapters(), ...options,
  });
}
function createClaim(svc, overrides = {}) {
  return svc.createClaim({
    subjectKind:'LEGAL_PERSON',subjectRef:'subject:legal-person:synthetic-1',
    predicateRef:PREDICATE,predicateVersion:'1',valueKind:'REFERENCE',
    valueRef:'basis:synthetic:1',valueVersion:'1',origin:'THIRD_PARTY_ASSERTED',
    assertedAt:'2026-01-01T00:00:00.000Z',actorPrincipalRef:'human:7',actor:maker,
    reasonCode:'SYNTHETIC_ASSERTION',reason:'Synthetic legal basis assertion.',
    requestRef:'request:claim:1',...overrides,
  });
}
function createEvidence(svc, overrides = {}) {
  return svc.registerEvidence({
    evidenceKind:'AUTHORITY_RESPONSE',sourceRecordRef:'source-record:synthetic-1',
    sourceAuthorityRef:AUTHORITY,sourceAuthorityVersion:'1',
    verificationChannelRef:CHANNEL,channelVersion:'1',
    acquisitionMethod:'OFFICIAL_PORTAL_RETRIEVAL',
    acquiredAt:'2026-01-02T00:00:00.000Z',acquiredByPrincipalRef:'human:7',
    submitterPrincipalRef:'human:6',actorPrincipalRef:'human:7',actor:maker,
    reasonCode:'SYNTHETIC_SOURCE',reason:'Synthetic authority source record.',
    requestRef:'request:evidence:1',...overrides,
  });
}
function createDecision(svc, claim, evidence, overrides = {}) {
  return svc.createVerificationDecision({
    claimRef:claim.claimRef,claimVersion:claim.version,
    evidenceRefs:[{evidenceDocumentRef:evidence.evidenceDocumentRef,evidenceRoleRef:ROLE_SUPPORTS,evidenceRoleVersion:'1'}],
    finding:'SUPPORTED',assessmentMethod:'INDEPENDENT_AUTHORITY_CONFIRMATION',
    jurisdictionProfileRef:PROFILE,profileVersion:'1',legalFormRef:'urn:entry:legal-form:COMPANY',legalFormVersion:'1',authorityRef:AUTHORITY,authorityVersion:'1',
    verificationChannelRef:CHANNEL,channelVersion:'1',verifierEligibilityRuleRef:VERIFIER_RULE,
    verifierRuleVersion:'1',effectiveFrom:'2026-01-03T00:00:00.000Z',effectiveTo:'2026-12-31T00:00:00.000Z',
    actorPrincipalRef:'human:8',actor:verifier,reasonCode:'SYNTHETIC_VERIFICATION',
    reason:'Synthetic independent authority review.',requestRef:'request:decision:1',...overrides,
  });
}

test('schema migration is explicit, system-bound, idempotent and rejects partial/foreign schemas', () => {
  const db = database();
  try {
    assert.deepEqual(ensureIdentityVerificationSchemaV1(db,{systemRef:SYSTEM}),{version:1,applied:true,systemRef:SYSTEM});
    assert.deepEqual(ensureIdentityVerificationSchemaV1(db,{systemRef:SYSTEM}),{version:1,applied:false,systemRef:SYSTEM});
    assert.throws(() => ensureIdentityVerificationSchemaV1(db,{systemRef:OTHER_SYSTEM}), (e) => e.code === 'ERP_IDENTITY_MISMATCH');
    assert.throws(() => db.prepare('UPDATE erp_identity_schema_migrations SET name=?').run('tampered'),/immutable/i);
    assert.throws(() => db.prepare('DELETE FROM erp_identity_schema_migrations').run(),/cannot be deleted/i);
  } finally { db.close(); }
  const partial = database();
  try {
    partial.exec('CREATE TABLE erp_identity_claims (claim_ref TEXT PRIMARY KEY);');
    assert.throws(() => ensureIdentityVerificationSchemaV1(partial,{systemRef:SYSTEM}),/Partial identity verification schema/i);
  } finally { partial.close(); }
});

test('typed claims are system-scoped, versioned, idempotent and immutable', () => {
  const db = database();
  try {
    const svc = service(db);
    const first = createClaim(svc);
    assert.match(first.claimRef,/^ic_[0-9a-f]{32}$/);
    assert.deepEqual(createClaim(svc),first);
    assert.throws(() => createClaim(svc,{valueRef:'basis:changed'}),(e) => e.code === 'IDENTITY_IDEMPOTENCY_CONFLICT');
    const corrected = svc.correctClaim({
      claimRef:first.claimRef,expectedVersion:1,valueKind:'REFERENCE',
      valueRef:'basis:synthetic:2',valueVersion:'1',assertedAt:'2026-01-04T00:00:00.000Z',
      actorPrincipalRef:'human:7',actor:maker,reasonCode:'CORRECTION',reason:'Synthetic corrected assertion.',
      requestRef:'request:claim:correction:1',
    });
    assert.equal(corrected.version,2);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_claim_versions').get().n),2);
    assert.throws(() => db.prepare("UPDATE erp_identity_claim_versions SET value_ref='rewrite'").run(),/append-only/i);
    assert.throws(() => db.prepare('DELETE FROM erp_identity_claim_versions').run(),/cannot be deleted/i);
    assert.throws(() => svc.correctClaim({claimRef:first.claimRef,expectedVersion:1,valueKind:'REFERENCE',valueRef:'basis:x',valueVersion:'1',assertedAt:'2026-01-05T00:00:00.000Z',actorPrincipalRef:'human:7',actor:maker,reasonCode:'STALE',reason:'Stale correction.',requestRef:'request:claim:stale'}),(e) => e.code === 'IDENTITY_CLAIM_VERSION_CONFLICT');
  } finally { db.close(); }
});

test('all accepted #628 subject kinds bind exact system-scoped references', () => {
  const db = database();
  try {
    const svc = service(db,{
      resolveClaimPredicate:(a) => ({
        valid:true,systemRef:SYSTEM,predicateRef:a.predicateRef,predicateVersion:a.predicateVersion,
        allowedSubjectKinds:['LEGAL_PERSON','LEGAL_ARRANGEMENT','ACCOUNTING_ENTITY','CAPACITY_RELATIONSHIP'],
        allowedValueKinds:['REFERENCE'],requiresIdentifierAssignment:false,
      }),
    });
    for (const kind of ['LEGAL_PERSON','LEGAL_ARRANGEMENT','ACCOUNTING_ENTITY','CAPACITY_RELATIONSHIP']) {
      const result = createClaim(svc,{
        subjectKind:kind,subjectRef:'subject:'+kind.toLowerCase()+':synthetic',
        valueRef:'basis:'+kind.toLowerCase()+':synthetic',
        requestRef:'request:subject:'+kind.toLowerCase(),
      });
      assert.ok(result.claimRef);
    }
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_claim_versions').get().n),4);
  } finally { db.close(); }
});

test('typed claim rejects unsupported subjects, predicates, raw values and missing #629 resolution', () => {
  const db = database();
  try {
    const svc = service(db);
    assert.throws(() => createClaim(svc,{subjectKind:'BOOK_PARTY'}),/Unsupported typed claim subject/i);
    assert.throws(() => createClaim(svc,{valueRef:'123456789'}),/opaque reference/i);
    assert.throws(() => createClaim(svc,{valueRef:'AB123456'}),/namespaced opaque reference/i);
    const inlineValue = service(db,{resolveClaimPredicate:(a) => ({valid:true,systemRef:SYSTEM,predicateRef:a.predicateRef,predicateVersion:a.predicateVersion,allowedSubjectKinds:['LEGAL_PERSON'],allowedValueKinds:['DATE']})});
    assert.throws(() => createClaim(inlineValue,{valueKind:'DATE',valueRef:'1980-01-01'}),(e) => e.code === 'IDENTITY_CLAIM_INLINE_VALUE_FORBIDDEN');
    const wrongPredicate = service(db,{resolveClaimPredicate:(a) => ({valid:true,systemRef:SYSTEM,predicateRef:a.predicateRef,predicateVersion:a.predicateVersion,allowedSubjectKinds:['LEGAL_ARRANGEMENT'],allowedValueKinds:['REFERENCE']})});
    assert.throws(() => createClaim(wrongPredicate),(e) => e.code === 'IDENTITY_CLAIM_SUBJECT_PREDICATE_MISMATCH');
    const identifierPredicate = service(db,{
      resolveClaimPredicate:(a) => ({valid:true,systemRef:SYSTEM,predicateRef:a.predicateRef,predicateVersion:a.predicateVersion,allowedSubjectKinds:['LEGAL_PERSON'],allowedValueKinds:['REFERENCE'],requiresIdentifierAssignment:true}),
      resolveIdentifierAssignment:undefined,
    });
    assert.throws(() => createClaim(identifierPredicate),(e) => e.code === 'IDENTITY_IDENTIFIER_ASSIGNMENT_REQUIRED');
  } finally { db.close(); }
});

test('evidence provenance separates submitter, acquirer, authority and channel; digest is not a decision', () => {
  const db = database();
  try {
    const svc = service(db), claim = createClaim(svc);
    const evidence = createEvidence(svc);
    const repeatedEvidence = createEvidence(service(db,{resolveAuthority:undefined}));
    assert.equal(repeatedEvidence.evidenceDocumentRef,evidence.evidenceDocumentRef);
    assert.equal(repeatedEvidence.recordedAt,evidence.recordedAt);
    assert.match(evidence.evidenceDocumentRef,/^ied_[0-9a-f]{32}$/);
    const row = db.prepare('SELECT * FROM erp_identity_evidence_documents').get();
    assert.equal(row.acquired_by_principal_ref,'human:7');
    assert.equal(row.submitter_principal_ref,'human:6');
    assert.equal(row.source_authority_ref,AUTHORITY);
    assert.equal(row.verification_channel_ref,CHANNEL);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_verification_decisions').get().n),0);
    const auditDetails = db.prepare('SELECT details_json FROM erp_audit_logs').all().map((row) => row.details_json).join(' ');
    assert.equal(auditDetails.includes('basis:synthetic:1'),false);
    assert.equal(auditDetails.includes('source-record:synthetic-1'),false);
    const link = svc.linkEvidence({
      claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:evidence.evidenceDocumentRef,
      evidenceRoleRef:ROLE_SUPPORTS,evidenceRoleVersion:'1',actorPrincipalRef:'human:7',
      actor:maker,reasonCode:'LINK',reason:'Synthetic evidence association.',requestRef:'request:link:1',
    });
    assert.ok(link.evidenceLinkRef);
    assert.throws(() => db.prepare("UPDATE erp_identity_evidence_documents SET reason='rewrite'").run(),/append-only/i);
    assert.throws(() => svc.linkEvidence({
      claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:evidence.evidenceDocumentRef,
      evidenceRoleRef:ROLE_SUPPORTS,actorPrincipalRef:'human:7',actor:maker,
      reasonCode:'DUPLICATE',reason:'Duplicate association.',requestRef:'request:link:duplicate',
    }),/UNIQUE constraint failed/i);
  } finally { db.close(); }
});

test('claimant-upload and customer-supplied evidence retain separate acquisition provenance for document review', () => {
  const db = database();
  try {
    const svc = service(db), claim = createClaim(svc);
    assert.throws(() => svc.registerEvidence({evidenceKind:'DOCUMENT',sourceRecordRef:'source-record:missing-authority',acquisitionMethod:'OFFICIAL_PORTAL_RETRIEVAL',acquiredAt:'2026-01-02T00:00:00.000Z',acquiredByPrincipalRef:'human:7',actorPrincipalRef:'human:7',actor:maker,reasonCode:'MISSING_AUTHORITY',reason:'Missing source authority.',requestRef:'request:evidence:missing-authority'}),(e) => e.code === 'IDENTITY_SOURCE_AUTHORITY_REQUIRED');
    const upload = svc.registerEvidence({
      evidenceKind:'DOCUMENT',sourceRecordRef:'source-record:claimant-upload',
      acquisitionMethod:'CLAIMANT_UPLOAD',acquiredAt:'2026-01-02T00:00:00.000Z',
      acquiredByPrincipalRef:'human:7',submitterPrincipalRef:'human:6',
      actorPrincipalRef:'human:7',actor:maker,reasonCode:'UPLOAD',reason:'Synthetic claimant upload.',
      requestRef:'request:evidence:upload',
    });
    const customer = svc.registerEvidence({
      evidenceKind:'DOCUMENT',sourceRecordRef:'source-record:customer-supplied',
      acquisitionMethod:'CUSTOMER_SUPPLIED',acquiredAt:'2026-01-02T01:00:00.000Z',
      acquiredByPrincipalRef:'human:7',submitterPrincipalRef:'human:6',
      actorPrincipalRef:'human:7',actor:maker,reasonCode:'CUSTOMER_SUPPLY',reason:'Synthetic customer supplied document.',
      requestRef:'request:evidence:customer',
    });
    for (const item of [upload,customer]) {
      svc.linkEvidence({
        claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:item.evidenceDocumentRef,
        evidenceRoleRef:'urn:entry:evidence-role:CONTEXTUAL',actorPrincipalRef:'human:7',actor:maker,
        reasonCode:'CONTEXT',reason:'Contextual synthetic evidence.',requestRef:'request:context:'+item.evidenceDocumentRef,
      });
    }
    const docs = db.prepare('SELECT acquisition_method,source_authority_ref,verification_channel_ref,submitter_principal_ref,acquired_by_principal_ref FROM erp_identity_evidence_documents ORDER BY acquired_at').all();
    assert.deepEqual(docs.map((d) => d.acquisition_method),['CLAIMANT_UPLOAD','CUSTOMER_SUPPLIED']);
    assert.ok(docs.every((d) => d.source_authority_ref === null && d.verification_channel_ref === null));
    assert.ok(docs.every((d) => d.submitter_principal_ref === 'human:6' && d.acquired_by_principal_ref === 'human:7'));
    const decision = svc.createVerificationDecision({
      claimRef:claim.claimRef,claimVersion:1,
      evidenceRefs:[
        {evidenceDocumentRef:upload.evidenceDocumentRef,evidenceRoleRef:'urn:entry:evidence-role:CONTEXTUAL',evidenceRoleVersion:'1'},
        {evidenceDocumentRef:customer.evidenceDocumentRef,evidenceRoleRef:'urn:entry:evidence-role:CONTEXTUAL',evidenceRoleVersion:'1'},
      ],
      finding:'INCONCLUSIVE',assessmentMethod:'DOCUMENT_REVIEW',
      jurisdictionProfileRef:PROFILE,profileVersion:'1',legalFormRef:'urn:entry:legal-form:COMPANY',legalFormVersion:'1',
      authorityRef:AUTHORITY,authorityVersion:'1',verificationChannelRef:CHANNEL,channelVersion:'1',
      verifierEligibilityRuleRef:VERIFIER_RULE,verifierRuleVersion:'1',
      effectiveFrom:'2026-01-03T00:00:00.000Z',actorPrincipalRef:'human:8',actor:verifier,
      reasonCode:'DOCUMENT_REVIEW',reason:'Synthetic document review is inconclusive.',
      requestRef:'request:decision:document-review',
    });
    assert.equal(decision.finding,'INCONCLUSIVE');
    assert.equal(decision.assuranceLevel,'DOCUMENT_REVIEWED');
  } finally { db.close(); }
});

test('decision requires exact linked evidence, profile, authority, channel and eligible independent verifier', () => {
  const db = database();
  try {
    const svc = service(db), claim = createClaim(svc), evidence = createEvidence(svc);
    assert.throws(() => createDecision(svc,claim,evidence,{evidenceRefs:[]}),(e) => e.code === 'IDENTITY_DECISION_EVIDENCE_REQUIRED');
    svc.linkEvidence({claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:evidence.evidenceDocumentRef,evidenceRoleRef:ROLE_SUPPORTS,actorPrincipalRef:'human:7',actor:maker,reasonCode:'LINK',reason:'Link synthetic evidence.',requestRef:'request:link:decision'});
    const decision = createDecision(svc,claim,evidence);
    assert.deepEqual(createDecision(service(db,{resolveJurisdictionProfile:undefined}),claim,evidence),decision);
    assert.equal(decision.finding,'SUPPORTED');
    assert.equal(decision.assuranceLevel,'INDEPENDENTLY_AUTHORITY_CONFIRMED');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_decision_evidence').get().n),1);
    assert.throws(() => db.prepare("UPDATE erp_identity_verification_decisions SET finding='NOT_SUPPORTED'").run(),/immutable/i);
    const superseding = createDecision(svc,claim,evidence,{supersedesDecisionRef:decision.verificationDecisionRef,requestRef:'request:decision:2'});
    assert.notEqual(superseding.verificationDecisionRef,decision.verificationDecisionRef);
    assert.equal(db.prepare("SELECT event_type FROM erp_identity_lifecycle_events WHERE target_kind='DECISION' AND target_ref=?").get(decision.verificationDecisionRef).event_type,'SUPERSEDED');
    assert.throws(() => svc.getCurrentDecision({claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,effectiveAt:'2026-01-04T00:00:00.000Z',actorPrincipalRef:'human:9',actor:resolver}),(e) => e.code === 'IDENTITY_DECISION_NOT_CURRENT');
    assert.equal(svc.getCurrentDecision({claimRef:claim.claimRef,verificationDecisionRef:superseding.verificationDecisionRef,effectiveAt:'2026-01-04T00:00:00.000Z',actorPrincipalRef:'human:9',actor:resolver}).valid,true);
    const sameMaker = service(db,{resolveVerifierEligibility:(a) => ({valid:true,eligible:true,systemRef:SYSTEM,verifierPrincipalRef:a.verifierPrincipalRef,verifierEligibilityRuleRef:a.verifierEligibilityRuleRef,verifierRuleVersion:a.verifierRuleVersion,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,verificationChannelRef:a.verificationChannelRef,channelVersion:a.channelVersion,makerVerifierMustDiffer:true})});
    const ineligible = service(db,{resolveVerifierEligibility:(a) => ({valid:true,eligible:false,systemRef:SYSTEM,verifierPrincipalRef:a.verifierPrincipalRef,verifierEligibilityRuleRef:a.verifierEligibilityRuleRef,verifierRuleVersion:a.verifierRuleVersion,jurisdictionProfileRef:a.jurisdictionProfileRef,profileVersion:a.profileVersion,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,verificationChannelRef:a.verificationChannelRef,channelVersion:a.channelVersion})});
    assert.throws(() => createDecision(ineligible,claim,evidence,{requestRef:'request:decision:ineligible'}),(e) => e.code === 'IDENTITY_VERIFIER_NOT_ELIGIBLE');
    const makerWithDecisionCapability = { ...maker, permissions:[...maker.permissions,'identity.verification.decide'] };
    assert.throws(() => createDecision(sameMaker,claim,evidence,{actorPrincipalRef:'human:7',actor:makerWithDecisionCapability,requestRef:'request:decision:same-maker'}),(e) => e.code === 'IDENTITY_VERIFIER_MAKER_CONFLICT');
  } finally { db.close(); }
});

test('official evidence acquisition rejects inactive authority, invalid channel, bad intervals and source conflicts', () => {
  const db = database();
  try {
    const expiredAuthority = service(db,{
      resolveAuthority:(a) => ({valid:true,systemRef:SYSTEM,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion,validTo:'2025-01-01T00:00:00.000Z'}),
    });
    assert.throws(() => createEvidence(expiredAuthority,{requestRef:'request:evidence:expired-authority'}),(e) => e.code === 'IDENTITY_REFERENCE_OUTSIDE_VALIDITY');
    const invalidChannel = service(db,{
      resolveVerificationChannel:(a) => ({valid:false,systemRef:SYSTEM,verificationChannelRef:a.verificationChannelRef,channelVersion:a.channelVersion,authorityRef:a.authorityRef,authorityVersion:a.authorityVersion}),
    });
    assert.throws(() => createEvidence(invalidChannel,{requestRef:'request:evidence:invalid-channel'}),(e) => e.code === 'IDENTITY_REFERENCE_NOT_ACCEPTABLE');
    const svc = service(db), claim = createClaim(svc);
    assert.throws(() => svc.registerEvidence({
      evidenceKind:'DOCUMENT',sourceRecordRef:'source-record:bad-interval',
      acquisitionMethod:'CUSTOMER_SUPPLIED',acquiredAt:'2026-01-02T00:00:00.000Z',
      sourceValidFrom:'2026-01-04T00:00:00.000Z',sourceValidTo:'2026-01-03T00:00:00.000Z',
      acquiredByPrincipalRef:'human:7',actorPrincipalRef:'human:7',actor:maker,
      reasonCode:'BAD_INTERVAL',reason:'Invalid synthetic source interval.',requestRef:'request:evidence:bad-interval',
    }),/sourceValidTo must be later/i);
    const conflicting = createEvidence(svc,{
      sourceAuthorityRef:'urn:entry:authority:AU:OTHER',verificationChannelRef:'urn:entry:verification-channel:AU:OTHER',
      requestRef:'request:evidence:conflicting-source',
    });
    svc.linkEvidence({
      claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:conflicting.evidenceDocumentRef,
      evidenceRoleRef:ROLE_SUPPORTS,actorPrincipalRef:'human:7',actor:maker,
      reasonCode:'LINK',reason:'Link synthetic conflicting source.',requestRef:'request:link:conflict',
    });
    assert.throws(() => createDecision(svc,claim,conflicting,{requestRef:'request:decision:conflict'}),(e) => e.code === 'IDENTITY_EVIDENCE_SOURCE_CONTEXT_MISMATCH');
  } finally { db.close(); }
});

test('current-reliance resolver returns exact #625 basis and fails closed for stale, expired, disputed or revoked state', () => {
  const db = database();
  try {
    const svc = service(db), claim = createClaim(svc), evidence = createEvidence(svc);
    svc.linkEvidence({claimRef:claim.claimRef,claimVersion:1,evidenceDocumentRef:evidence.evidenceDocumentRef,evidenceRoleRef:ROLE_SUPPORTS,actorPrincipalRef:'human:7',actor:maker,reasonCode:'LINK',reason:'Link synthetic evidence.',requestRef:'request:link:resolver'});
    const decision = createDecision(svc,claim,evidence);
    const result = svc.resolveForAccountingEntity({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      accountingEntityRef:'ae_synthetic_1',effectiveAt:'2026-01-04T00:00:00.000Z',
      actorPrincipalRef:'human:9',actor:resolver,
    });
    assert.equal(result.valid,true);
    assert.equal(result.basisRelationship.accountingEntityRef,'ae_synthetic_1');
    assert.equal(result.basisRelationship.subjectKind,'LEGAL_PERSON');
    assert.equal(result.basisRelationship.legalFormRef,'urn:entry:legal-form:COMPANY');
    assert.equal(result.basisRelationship.legalFormVersion,'1');
    assert.equal(result.evidenceRefs[0].evidenceDocumentRef,evidence.evidenceDocumentRef);
    const supersession = svc.resolveForAccountingEntity({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      accountingEntityRef:'ae_synthetic_1',relatedAccountingEntityRef:'ae_synthetic_2',
      effectiveAt:'2026-01-04T00:00:00.000Z',actorPrincipalRef:'human:9',actor:resolver,
    });
    assert.equal(supersession.relatedAccountingEntityRef,'ae_synthetic_2');
    assert.deepEqual(supersession.lineageRelationship,{predecessorAccountingEntityRef:'ae_synthetic_1',successorAccountingEntityRef:'ae_synthetic_2',relationshipTypeRef:'urn:entry:entity-lineage:SUCCESSOR',relationshipTypeVersion:'1'});
    assert.throws(() => svc.getCurrentDecision({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      effectiveAt:'2027-01-01T00:00:00.000Z',actorPrincipalRef:'human:9',actor:resolver,
    }),(e) => e.code === 'IDENTITY_DECISION_NOT_CURRENT' || e.code === 'IDENTITY_DECISION_OUTSIDE_VALIDITY');
    svc.recordLifecycleEvent({
      targetKind:'EVIDENCE',targetRef:evidence.evidenceDocumentRef,eventType:'DISPUTE_OPENED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-05T00:00:00.000Z',
      actorPrincipalRef:'human:8',actor:verifier,reasonCode:'SOURCE_CHALLENGE',reason:'Synthetic evidence dispute.',
      correlationRef:'request:evidence-dispute:open',
    });
    svc.recordLifecycleEvent({
      targetKind:'DECISION',targetRef:decision.verificationDecisionRef,eventType:'DISPUTE_OPENED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-05T00:00:00.000Z',
      actorPrincipalRef:'human:8',actor:verifier,reasonCode:'CHALLENGE',reason:'Synthetic decision dispute.',
      correlationRef:'request:dispute:open',
    });
    assert.throws(() => svc.resolveForAccountingEntity({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      accountingEntityRef:'ae_synthetic_1',effectiveAt:'2026-01-06T00:00:00.000Z',
      actorPrincipalRef:'human:9',actor:resolver,
    }),(e) => e.code === 'IDENTITY_DECISION_DISPUTED');
    assert.throws(() => svc.recordLifecycleEvent({
      targetKind:'DECISION',targetRef:decision.verificationDecisionRef,eventType:'DISPUTE_RESOLVED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-07T00:00:00.000Z',
      actorPrincipalRef:'human:8',actor:verifier,reasonCode:'SELF_RESOLVE',reason:'Attempted self-resolution.',
      correlationRef:'request:dispute:self-resolve',
    }),(e) => e.code === 'IDENTITY_DISPUTE_RESOLVER_NOT_INDEPENDENT');
    svc.recordLifecycleEvent({
      targetKind:'DECISION',targetRef:decision.verificationDecisionRef,eventType:'DISPUTE_RESOLVED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-07T00:00:00.000Z',
      actorPrincipalRef:'human:10',actor:disputeReviewer,reasonCode:'RESOLVED',reason:'Synthetic dispute resolution.',
      correlationRef:'request:dispute:resolve',
    });
    assert.throws(() => svc.resolveForAccountingEntity({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      accountingEntityRef:'ae_synthetic_1',effectiveAt:'2026-01-08T00:00:00.000Z',
      actorPrincipalRef:'human:9',actor:resolver,
    }),(e) => e.code === 'IDENTITY_DECISION_DISPUTED');
    svc.recordLifecycleEvent({
      targetKind:'EVIDENCE',targetRef:evidence.evidenceDocumentRef,eventType:'DISPUTE_RESOLVED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-08T00:00:00.000Z',
      actorPrincipalRef:'human:10',actor:disputeReviewer,reasonCode:'SOURCE_REVIEWED',reason:'Synthetic evidence dispute resolution.',
      correlationRef:'request:evidence-dispute:resolve',
    });
    assert.equal(svc.resolveForAccountingEntity({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      accountingEntityRef:'ae_synthetic_1',effectiveAt:'2026-01-08T00:00:00.000Z',
      actorPrincipalRef:'human:9',actor:resolver,
    }).valid,true);
    svc.recordLifecycleEvent({
      targetKind:'DECISION',targetRef:decision.verificationDecisionRef,eventType:'REVOKED',
      affectedPurpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-09T00:00:00.000Z',
      actorPrincipalRef:'human:8',actor:verifier,reasonCode:'REVOKED',reason:'Synthetic decision revocation.',
      correlationRef:'request:decision:revoke',
    });
    assert.throws(() => svc.getCurrentDecision({
      claimRef:claim.claimRef,verificationDecisionRef:decision.verificationDecisionRef,
      purpose:'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt:'2026-01-10T00:00:00.000Z',
      actorPrincipalRef:'human:9',actor:resolver,
    }),(e) => e.code === 'IDENTITY_DECISION_NOT_RELIABLE');
  } finally { db.close(); }
});

test('wrong tenant, generic admin, missing capability and unavailable #627 adapters fail closed', () => {
  const db = database();
  try {
    const svc = service(db);
    const wrongTenant = { ...maker, identityContext:{tenantErpGuid:OTHER_SYSTEM,principalType:'human'} };
    assert.throws(() => createClaim(svc,{actor:wrongTenant}),(e) => e.code === 'IDENTITY_GOVERNANCE_ACCESS_DENIED');
    const admin = { ...maker,role:'admin' };
    assert.throws(() => createClaim(svc,{actor:admin}),(e) => e.code === 'IDENTITY_GOVERNANCE_ACCESS_DENIED');
    const noPermission = { ...maker,permissions:[] };
    assert.throws(() => createClaim(svc,{actor:noPermission}),(e) => e.code === 'IDENTITY_GOVERNANCE_ACCESS_DENIED');
    const genericOperator = { ...maker,role:'operator',permissions:[] };
    assert.throws(() => createClaim(svc,{actor:genericOperator}),(e) => e.code === 'IDENTITY_GOVERNANCE_ACCESS_DENIED');
    assert.deepEqual(Object.keys(svc).sort(),['correctClaim','createClaim','createVerificationDecision','getCurrentDecision','linkEvidence','recordLifecycleEvent','registerEvidence','resolveForAccountingEntity'].sort());
    const unavailable = service(db,{resolveSubject:undefined});
    assert.throws(() => createClaim(unavailable),(e) => e.code === 'IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE');
    const wrongSystemReference = service(db,{resolveSubject:(a) => ({valid:true,systemRef:OTHER_SYSTEM,subjectKind:a.subjectKind,subjectRef:a.subjectRef})});
    assert.throws(() => createClaim(wrongSystemReference,{requestRef:'request:claim:wrong-system'}),(e) => e.code === 'IDENTITY_REFERENCE_NOT_ACCEPTABLE');
    assert.throws(() => createClaim(svc,{subjectRef:'https://example.invalid/raw-id'}),/namespaced opaque reference/i);
  } finally { db.close(); }
});

test('audit failure rolls back claim, idempotency and audit rows in the same ERP transaction', () => {
  const db = database();
  try {
    ensureIdentityVerificationSchemaV1(db,{systemRef:SYSTEM});
    const svc = createIdentityVerificationService(db,{
      systemRef:SYSTEM,recordAudit(){ throw new Error('synthetic audit write failure'); },...adapters(),
    });
    assert.throws(() => createClaim(svc),/synthetic audit write failure/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_claims').get().n),0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_claim_versions').get().n),0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_identity_idempotency').get().n),0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM erp_audit_logs').get().n),0);
  } finally { db.close(); }
});
