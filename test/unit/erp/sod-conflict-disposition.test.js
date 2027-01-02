import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  CONFLICT_DISPOSITIONS,
  NON_WAIVABLE_CONFLICT_CATALOGUE,
  NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
  RESIDUAL_RISK_LEVELS,
  RESIDUAL_RISK_SCALE,
  RESIDUAL_RISK_SCALE_VERSION,
  getNonWaivableCatalogue,
  isNonWaivableConflict,
  validateResidualRiskRating,
  validateRiskAcceptanceRecord,
  evaluateRiskAcceptanceStatus,
  evaluateIdentityAwareSod,
  saveRiskAcceptance,
  revokeRiskAcceptance,
  supersedeRiskAcceptance,
  listRiskAcceptances,
} from '../../../src/models/erp/sod-conflict-disposition.js';

function makeBaseAcceptance(overrides = {}) {
  return {
    id: 'ra-001',
    conflictId: 'GSOD:payables:bill:approve|payables:bill:create',
    affectedNaturalPersonIds: ['person:owner-01'],
    activities: ['initiation', 'business_authorisation'],
    capabilities: ['payables:bill:create', 'payables:bill:approve'],
    scope: { entityId: 'ent-1', moduleKeys: ['payables'], maxValueCents: 500000 },
    rationale: 'Single-principal entity cannot separate bill creation and bill approval internally.',
    alternativesConsidered: ['Hiring a second approver (not feasible at current scale)', 'Monthly external accountant review'],
    residualRisk: {
      level: 'high',
      likelihood: 'Likely without independent reviewer.',
      impact: 'Material misstatement or unreviewed disbursement.',
    },
    accountableRiskOwnerId: 'person:owner-01',
    acceptanceBasis: 'Sole director legal authority under entity constitution.',
    evidence: 'board-minute-2027-01-01',
    startDate: '2027-01-01T00:00:00Z',
    endDate: '2027-03-31T00:00:00Z',
    reviewDate: '2027-02-15T00:00:00Z',
    revocationConditions: ['Hiring a second authorised principal', 'Material audit finding'],
    ...overrides,
  };
}

describe('AC-01.1 — Identity-aware G_sod conflict detection, 4-state dispositions & non-waivable catalogue (#1070)', () => {
  it('exposes exact 4 dispositions and versioned non-waivable catalogue (never inferred from UI labels)', () => {
    assert.deepEqual(CONFLICT_DISPOSITIONS, ['PREVENTED', 'MITIGATED', 'ACCEPTED', 'UNCONTROLLED']);
    const catalogue = getNonWaivableCatalogue();
    assert.equal(catalogue.version, NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION);
    assert.ok(catalogue.entries.length >= 4);
    assert.equal(isNonWaivableConflict({ ruleCode: 'SOD-CRIT-01' }), true);
    assert.equal(isNonWaivableConflict({ ruleCode: 'SOD-CRIT-02' }), true);
    assert.equal(isNonWaivableConflict({ ruleCode: 'SOD-CRIT-03' }), true);
    assert.equal(
      isNonWaivableConflict({ capabilities: ['settings:iam:manage', 'payables:batch:release'] }),
      true
    );
    // Arbitrary UI label / title string must never be used to infer non-waivability
    assert.equal(
      isNonWaivableConflict({ conflictId: 'CRITICAL-UI-LABEL-ONLY', ruleCode: 'SOD-HIGH-01' }),
      false
    );
  });

  it('detects all G_sod conflicts across ALL governance modes with zero SINGLE_OWNER bypass', () => {
    for (const governanceMode of ['SINGLE_OWNER', 'TWO_PARTY_FOUR_EYES', 'DUAL_DUTY_MAKER_CHECKER', 'SOD_DISABLED']) {
      const result = evaluateIdentityAwareSod({
        governanceMode,
        operatingArrangement: governanceMode === 'SINGLE_OWNER' ? 'SINGLE_OPERATOR' : 'STRUCTURED_TEAM',
        actorGrants: [
          {
            actorId: 'user:owner-main',
            naturalPersonId: 'person:owner-01',
            capabilities: ['payables:bill:create', 'payables:bill:approve'],
          },
        ],
        nowIso: '2027-01-15T00:00:00Z',
      });

      assert.ok(
        result.conflicts.length > 0,
        `${governanceMode} must emit exact G_sod conflict witnesses (zero bypass)`
      );
      const hit = result.conflicts.find(
        (c) => c.conflictId === 'GSOD:payables:bill:approve|payables:bill:create'
      );
      assert.ok(hit, `Expected G_sod bill create/approve conflict under ${governanceMode}`);
      assert.equal(hit.disposition, 'UNCONTROLLED');
      assert.equal(result.selfReviewIsIndependent, false);
    }
  });

  it('collapses multiple accounts, logins, sessions, API tokens & service principals to one natural person', () => {
    const bindings = [
      { naturalPersonId: 'person:alice', identityType: 'login', identityRef: 'alice-primary' },
      { naturalPersonId: 'person:alice', identityType: 'api_token', identityRef: 'tok-alice-ci' },
      { naturalPersonId: 'person:alice', identityType: 'service_principal', identityRef: 'sp-alice-bot' },
    ];
    const result = evaluateIdentityAwareSod({
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      operatingArrangement: 'STRUCTURED_TEAM',
      naturalPersonBindings: bindings,
      actorGrants: [
        { actorId: 'alice-primary', identityType: 'login', capabilities: ['payables:bill:create'] },
        { actorId: 'tok-alice-ci', identityType: 'api_token', capabilities: ['payables:bill:approve'] },
        { actorId: 'sp-alice-bot', identityType: 'service_principal', capabilities: ['treasury:statement:manage'] },
      ],
      nowIso: '2027-01-15T00:00:00Z',
    });

    assert.equal(result.byNaturalPerson.length, 1);
    assert.equal(result.byNaturalPerson[0].naturalPersonId, 'person:alice');
    assert.equal(result.blocked, true);
    assert.ok(
      result.conflicts.some((c) => c.conflictId === 'GSOD:payables:bill:approve|payables:bill:create'),
      'Cross-identity maker+checker for the same natural person must be detected'
    );
    assert.ok(
      result.conflicts.some((c) => c.conflictId === 'GSOD:payables:bill:create|treasury:statement:manage'),
      'Cross-identity payables+reconciler for the same natural person must be detected'
    );
  });

  it('evaluates organisation-wide grant aggregates across distinct natural persons as PREVENTED (STRUCTURED_TEAM & PARTNERSHIP)', () => {
    const bindings = [
      { naturalPersonId: 'person:partner-a', identityType: 'user', identityRef: 'u-partner-a' },
      { naturalPersonId: 'person:partner-b', identityType: 'user', identityRef: 'u-partner-b' },
      { naturalPersonId: 'person:reconciler-c', identityType: 'user', identityRef: 'u-reconciler-c' },
    ];

    for (const arrangement of ['STRUCTURED_TEAM', 'PARTNERSHIP']) {
      const result = evaluateIdentityAwareSod({
        governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
        operatingArrangement: arrangement,
        naturalPersonBindings: bindings,
        actorGrants: [
          { actorId: 'u-partner-a', identityType: 'user', capabilities: ['payables:supplier:manage', 'payables:bill:create'] },
          { actorId: 'u-partner-b', identityType: 'user', capabilities: ['payables:bill:approve', 'payables:batch:release'] },
          { actorId: 'u-reconciler-c', identityType: 'user', capabilities: ['treasury:statement:manage'] },
        ],
        nowIso: '2027-01-15T00:00:00Z',
      });

      assert.equal(result.blocked, false);
      assert.equal(result.conflicts.length, 0);
      assert.ok(result.preventedConflicts.length >= 2);
      const supplierVsRelease = result.preventedConflicts.find(
        (c) => c.conflictId === 'GSOD:payables:batch:release|payables:supplier:manage'
      );
      assert.ok(supplierVsRelease);
      assert.equal(supplierVsRelease.disposition, 'PREVENTED');
      assert.equal(supplierVsRelease.segregated, true);
    }
  });

  it('resolves MITIGATED only when compensating control is active, independent, in-scope, and evidenced; fails closed otherwise', () => {
    const conflictId = 'GSOD:payables:bill:approve|payables:bill:create';
    const baseInput = {
      governanceMode: 'SINGLE_OWNER',
      operatingArrangement: 'SINGLE_OPERATOR',
      actorGrants: [
        { actorId: 'owner-1', naturalPersonId: 'person:owner-01', capabilities: ['payables:bill:create', 'payables:bill:approve'] },
      ],
      nowIso: '2027-01-15T00:00:00Z',
    };

    const mitigated = evaluateIdentityAwareSod({
      ...baseInput,
      compensatingControls: [
        {
          id: 'ctrl-ext-recon-01',
          conflictIds: [conflictId],
          naturalPersonIds: ['person:owner-01'],
          status: 'active',
          evidencePresent: true,
          scopeCoversExposure: true,
          reviewerIndependent: true,
          overdue: false,
          effectiveFrom: '2027-01-01T00:00:00Z',
          expiresAt: '2027-06-01T00:00:00Z',
        },
      ],
    });
    const hitMitigated = mitigated.conflicts.find((c) => c.conflictId === conflictId);
    assert.equal(hitMitigated.disposition, 'MITIGATED');
    assert.equal(hitMitigated.segregated, false);

    // Missing evidence or overdue control must fail closed to UNCONTROLLED
    const unmitigated = evaluateIdentityAwareSod({
      ...baseInput,
      compensatingControls: [
        {
          id: 'ctrl-ext-recon-01',
          conflictIds: [conflictId],
          naturalPersonIds: ['person:owner-01'],
          status: 'active',
          evidencePresent: false,
          scopeCoversExposure: true,
          reviewerIndependent: true,
          overdue: true,
          effectiveFrom: '2027-01-01T00:00:00Z',
          expiresAt: '2027-06-01T00:00:00Z',
        },
      ],
    });
    const hitUncontrolled = unmitigated.conflicts.find((c) => c.conflictId === conflictId);
    assert.equal(hitUncontrolled.disposition, 'UNCONTROLLED');
  });

  it('hard-blocks critical non-waivable conflicts regardless of governance mode, size, partnership agreement, or risk acceptance', () => {
    for (const governanceMode of ['SINGLE_OWNER', 'TWO_PARTY_FOUR_EYES', 'DUAL_DUTY_MAKER_CHECKER', 'SOD_DISABLED']) {
      // NW-004: IAM manage + operational release
      const result = evaluateIdentityAwareSod({
        governanceMode,
        operatingArrangement: 'SINGLE_OPERATOR',
        actorGrants: [
          {
            actorId: 'owner-admin',
            naturalPersonId: 'person:owner-01',
            capabilities: ['settings:iam:manage', 'payables:batch:release'],
          },
        ],
        riskAcceptances: [
          makeBaseAcceptance({
            conflictId: 'SOD-CRIT-04',
            ruleCode: 'SOD-CRIT-04',
            capabilities: ['settings:iam:manage', 'payables:batch:release'],
          }),
        ],
        nowIso: '2027-01-15T00:00:00Z',
      });

      assert.equal(result.blocked, true, `NW-004 must stay blocked under ${governanceMode}`);
      assert.equal(result.blockingCode, 'NON_WAIVABLE_CONFLICT_BLOCKED');
      assert.ok(result.summary.nonWaivable >= 1);
      const nwConflict = result.conflicts.find((c) => c.ruleCode === 'SOD-CRIT-04');
      assert.ok(nwConflict);
      assert.equal(nwConflict.disposition, 'UNCONTROLLED');
      assert.equal(nwConflict.nonWaivable, true);
    }

    // NW-003: Shared credential bypass
    const sharedRes = evaluateIdentityAwareSod({
      governanceMode: 'SINGLE_OWNER',
      sharedCredentialRefs: ['shared-accounts-login'],
      actorGrants: [
        { actorId: 'shared-accounts-login', capabilities: ['payables:bill:create'] },
      ],
      nowIso: '2027-01-15T00:00:00Z',
    });
    assert.equal(sharedRes.blocked, true);
    assert.equal(sharedRes.blockingCode, 'NON_WAIVABLE_CONFLICT_BLOCKED');

    // NW-002: Same-module admin + approver/owner
    const modAdminRes = evaluateIdentityAwareSod({
      governanceMode: 'SINGLE_OWNER',
      actorGrants: [
        {
          actorId: 'owner-1',
          naturalPersonId: 'person:owner-01',
          moduleGrants: {
            books: { operationalRole: 'owner', domainRole: '', isModuleAdmin: true },
          },
        },
      ],
      nowIso: '2027-01-15T00:00:00Z',
    });
    assert.equal(modAdminRes.blocked, true);
    assert.equal(modAdminRes.blockingCode, 'NON_WAIVABLE_CONFLICT_BLOCKED');
  });

  it('fails closed on unknown governanceMode or unbound actor identity', () => {
    const badMode = evaluateIdentityAwareSod({ governanceMode: 'BOGUS_MODE' });
    assert.equal(badMode.blocked, true);
    assert.equal(badMode.blockingCode, 'GOVERNANCE_MODE_INVALID');

    const unbound = evaluateIdentityAwareSod({
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      naturalPersonBindings: [
        { naturalPersonId: 'person:alice', identityType: 'user', identityRef: 'u-alice' },
      ],
      actorGrants: [
        { actorId: 'u-mystery', identityType: 'user', capabilities: ['payables:bill:create'] },
      ],
    });
    assert.equal(unbound.blocked, true);
    assert.equal(unbound.blockingCode, 'MISSING_NATURAL_PERSON_BINDING');
  });
});

describe('AC-01.2 — 4-level residual-risk scale, bounded risk acceptance, sole-operator acknowledgement & expiry reversion (#1070)', () => {
  it('enforces documented 4-level residual-risk scale and rejects numeric-only scores without defined criteria', () => {
    assert.deepEqual(RESIDUAL_RISK_LEVELS, ['low', 'moderate', 'high', 'critical']);
    assert.equal(RESIDUAL_RISK_SCALE_VERSION, '1.0.0');
    assert.ok(RESIDUAL_RISK_SCALE.high.likelihoodCriteria.length > 10);
    assert.ok(RESIDUAL_RISK_SCALE.high.impactCriteria.length > 10);

    for (const bad of [7, '85', { score: 8 }, { numericScore: 95 }]) {
      const check = validateResidualRiskRating(bad);
      assert.equal(check.valid, false);
      assert.equal(check.code, 'NUMERIC_ONLY_RISK_SCORE_REJECTED');
    }

    const ok = validateResidualRiskRating({ level: 'moderate' });
    assert.equal(ok.valid, true);
    assert.equal(ok.normalized.level, 'moderate');
    assert.equal(ok.normalized.maxReviewIntervalDays, 180);

    // Critical residual risk cannot be accepted
    const critRes = validateRiskAcceptanceRecord(
      makeBaseAcceptance({ residualRisk: { level: 'critical' } }),
      { operatingArrangement: 'SINGLE_OPERATOR', principals: ['person:owner-01'] }
    );
    assert.equal(critRes.valid, false);
    assert.equal(critRes.code, 'CRITICAL_RESIDUAL_RISK_FORBIDDEN');
  });

  it('Scenario A (Sole operator): records distinct ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT and never claims independence or SoD compliance', () => {
    const validAck = validateRiskAcceptanceRecord(makeBaseAcceptance(), {
      operatingArrangement: 'SINGLE_OPERATOR',
      principals: ['person:owner-01'],
    });
    assert.equal(validAck.valid, true);
    assert.equal(validAck.normalized.acceptanceKind, 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT');
    assert.equal(validAck.normalized.noIndependentApproverAvailable, true);
    assert.equal(validAck.normalized.isIndependentApproval, false);
    assert.equal(validAck.normalized.isIndependentReview, false);
    assert.equal(validAck.normalized.claimsSodCompliance, false);
    assert.equal(validAck.normalized.externalGovernanceReviewRequired, true);

    // Rejects claiming independent approval, independent review, or SoD compliance
    const fakeIndep = validateRiskAcceptanceRecord(
      makeBaseAcceptance({ isIndependentApproval: true }),
      { operatingArrangement: 'SINGLE_OPERATOR', principals: ['person:owner-01'] }
    );
    assert.equal(fakeIndep.valid, false);
    assert.equal(fakeIndep.code, 'OWNER_ACKNOWLEDGEMENT_CANNOT_CLAIM_INDEPENDENCE');

    const fakeSod = validateRiskAcceptanceRecord(
      makeBaseAcceptance({ claimsSodCompliance: true }),
      { operatingArrangement: 'SINGLE_OPERATOR', principals: ['person:owner-01'] }
    );
    assert.equal(fakeSod.valid, false);

    // Integrates into evaluateIdentityAwareSod as ACCEPTED with distinct owner-acknowledgement metadata
    const evalRes = evaluateIdentityAwareSod({
      governanceMode: 'SINGLE_OWNER',
      operatingArrangement: 'SINGLE_OPERATOR',
      principals: ['person:owner-01'],
      actorGrants: [
        { actorId: 'owner-1', naturalPersonId: 'person:owner-01', capabilities: ['payables:bill:create', 'payables:bill:approve'] },
      ],
      riskAcceptances: [makeBaseAcceptance()],
      nowIso: '2027-01-15T00:00:00Z',
    });
    const hit = evalRes.conflicts.find((c) => c.conflictId === 'GSOD:payables:bill:approve|payables:bill:create');
    assert.equal(hit.disposition, 'ACCEPTED');
    assert.equal(hit.acceptance.acceptanceKind, 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT');
    assert.equal(hit.acceptance.noIndependentApproverAvailable, true);
    assert.equal(hit.acceptance.isIndependentApproval, false);
    assert.equal(hit.acceptance.claimsSodCompliance, false);
  });

  it('Scenario B (Multi-principal entity): blocks conflicted beneficiary self-approval and allows unconflicted principal approval', () => {
    const context = {
      operatingArrangement: 'TWO_PERSON',
      principals: ['person:partner-a', 'person:partner-b'],
    };

    // Self-approval by conflicted beneficiary must be rejected
    const selfApproved = validateRiskAcceptanceRecord(
      makeBaseAcceptance({
        affectedNaturalPersonIds: ['person:partner-a'],
        accountableRiskOwnerId: 'person:partner-a',
        approverPersonId: 'person:partner-a',
      }),
      context
    );
    assert.equal(selfApproved.valid, false);
    assert.equal(selfApproved.code, 'CONFLICTED_BENEFICIARY_SELF_APPROVAL_FORBIDDEN');

    // Related-party beneficiary cannot approve either
    const relatedParty = validateRiskAcceptanceRecord(
      makeBaseAcceptance({
        affectedNaturalPersonIds: ['person:employee-1'],
        accountableRiskOwnerId: 'person:partner-a',
        approverPersonId: 'person:partner-b',
      }),
      { ...context, relatedPartyPersonIds: ['person:partner-b'] }
    );
    assert.equal(relatedParty.valid, false);
    assert.equal(relatedParty.code, 'CONFLICTED_BENEFICIARY_SELF_APPROVAL_FORBIDDEN');

    // Unconflicted co-principal approval succeeds as INDEPENDENT_APPROVAL (still not SoD compliance)
    const independent = validateRiskAcceptanceRecord(
      makeBaseAcceptance({
        affectedNaturalPersonIds: ['person:partner-a'],
        accountableRiskOwnerId: 'person:partner-a',
        approverPersonId: 'person:partner-b',
      }),
      context
    );
    assert.equal(independent.valid, true);
    assert.equal(independent.normalized.acceptanceKind, 'INDEPENDENT_APPROVAL');
    assert.equal(independent.normalized.isIndependentApproval, true);
    assert.equal(independent.normalized.claimsSodCompliance, false);
  });

  it('Scenario C (Partnership all-principals-conflicted & deadlock): exposes UNRESOLVED_GOVERNANCE_ESCALATION without inventing an approver', () => {
    const allConflicted = validateRiskAcceptanceRecord(
      makeBaseAcceptance({
        affectedNaturalPersonIds: ['person:partner-a'],
        accountableRiskOwnerId: 'person:partner-a',
        approverPersonId: 'person:partner-b',
      }),
      {
        operatingArrangement: 'PARTNERSHIP',
        principals: ['person:partner-a', 'person:partner-b'],
        relatedPartyPersonIds: ['person:partner-b'],
      }
    );
    assert.equal(allConflicted.valid, false);
    assert.equal(allConflicted.code, 'UNRESOLVED_GOVERNANCE_ESCALATION');
    assert.equal(allConflicted.escalationRequired, true);
    assert.equal(allConflicted.escalationReason, 'ALL_PRINCIPALS_CONFLICTED');
    assert.equal(allConflicted.disposition, 'UNCONTROLLED');

    const deadlock = validateRiskAcceptanceRecord(
      makeBaseAcceptance({
        affectedNaturalPersonIds: ['person:partner-a'],
        accountableRiskOwnerId: 'person:partner-a',
        approverPersonId: 'person:partner-b',
      }),
      {
        operatingArrangement: 'PARTNERSHIP',
        principals: ['person:partner-a', 'person:partner-b'],
        deadlockActive: true,
      }
    );
    assert.equal(deadlock.valid, false);
    assert.equal(deadlock.code, 'UNRESOLVED_GOVERNANCE_ESCALATION');
    assert.equal(deadlock.escalationRequired, true);
    assert.equal(deadlock.escalationReason, 'PRINCIPAL_DEADLOCK');
    assert.equal(deadlock.disposition, 'UNCONTROLLED');

    // End-to-end disposition remains UNCONTROLLED with explicit escalation
    const evalDeadlock = evaluateIdentityAwareSod({
      governanceMode: 'TWO_PARTY_FOUR_EYES',
      operatingArrangement: 'PARTNERSHIP',
      principals: ['person:partner-a', 'person:partner-b'],
      deadlockActive: true,
      actorGrants: [
        { actorId: 'partner-a', naturalPersonId: 'person:partner-a', capabilities: ['payables:bill:create', 'payables:bill:approve'] },
      ],
      riskAcceptances: [
        makeBaseAcceptance({
          affectedNaturalPersonIds: ['person:partner-a'],
          accountableRiskOwnerId: 'person:partner-a',
          approverPersonId: 'person:partner-b',
        }),
      ],
      nowIso: '2027-01-15T00:00:00Z',
    });
    const hit = evalDeadlock.conflicts.find((c) => c.conflictId === 'GSOD:payables:bill:approve|payables:bill:create');
    assert.equal(hit.disposition, 'UNCONTROLLED');
    assert.equal(hit.escalation.code, 'UNRESOLVED_GOVERNANCE_ESCALATION');
    assert.equal(hit.escalation.reason, 'PRINCIPAL_DEADLOCK');
  });

  it('automatically reverts expired, revoked, or superseded acceptances to UNCONTROLLED (including SQLite persistence)', () => {
    const db = new DatabaseSync(':memory:');
    const saved = saveRiskAcceptance(db, makeBaseAcceptance(), {
      operatingArrangement: 'SINGLE_OPERATOR',
      principals: ['person:owner-01'],
    });
    assert.equal(listRiskAcceptances(db).length, 1);

    // Active before endDate
    assert.equal(evaluateRiskAcceptanceStatus(saved, '2027-02-01T00:00:00Z').active, true);

    // Past endDate => EXPIRED -> UNCONTROLLED
    const expiredStatus = evaluateRiskAcceptanceStatus(saved, '2027-04-01T00:00:00Z');
    assert.equal(expiredStatus.active, false);
    assert.equal(expiredStatus.status, 'EXPIRED');
    assert.equal(expiredStatus.revertedDisposition, 'UNCONTROLLED');

    const evalExpired = evaluateIdentityAwareSod({
      governanceMode: 'SINGLE_OWNER',
      operatingArrangement: 'SINGLE_OPERATOR',
      principals: ['person:owner-01'],
      actorGrants: [
        { actorId: 'owner-1', naturalPersonId: 'person:owner-01', capabilities: ['payables:bill:create', 'payables:bill:approve'] },
      ],
      riskAcceptances: listRiskAcceptances(db),
      nowIso: '2027-04-01T00:00:00Z',
    });
    const hitExpired = evalExpired.conflicts.find((c) => c.conflictId === 'GSOD:payables:bill:approve|payables:bill:create');
    assert.equal(hitExpired.disposition, 'UNCONTROLLED');

    // Revoked => REVOKED -> UNCONTROLLED
    const revoked = revokeRiskAcceptance(db, saved.id, '2027-01-20T00:00:00Z');
    const revokedStatus = evaluateRiskAcceptanceStatus(revoked, '2027-02-01T00:00:00Z');
    assert.equal(revokedStatus.active, false);
    assert.equal(revokedStatus.status, 'REVOKED');
    assert.equal(revokedStatus.revertedDisposition, 'UNCONTROLLED');

    // Superseded => SUPERSEDED -> UNCONTROLLED
    const saved2 = saveRiskAcceptance(db, makeBaseAcceptance({ id: 'ra-002' }), {
      operatingArrangement: 'SINGLE_OPERATOR',
      principals: ['person:owner-01'],
    });
    const superseded = supersedeRiskAcceptance(db, saved2.id, 'ra-003');
    const supStatus = evaluateRiskAcceptanceStatus(superseded, '2027-02-01T00:00:00Z');
    assert.equal(supStatus.active, false);
    assert.equal(supStatus.status, 'SUPERSEDED');
    assert.equal(supStatus.revertedDisposition, 'UNCONTROLLED');

    db.close();
  });

  it('keeps non-waivable catalogue entries immutable and rejects accepting them even via saveRiskAcceptance', () => {
    assert.ok(Object.isFrozen(NON_WAIVABLE_CONFLICT_CATALOGUE));
    const db = new DatabaseSync(':memory:');
    assert.throws(
      () =>
        saveRiskAcceptance(
          db,
          makeBaseAcceptance({
            conflictId: 'SOD-CRIT-01',
            ruleCode: 'SOD-CRIT-01',
          }),
          { operatingArrangement: 'SINGLE_OPERATOR', principals: ['person:owner-01'] }
        ),
      (err) => err.code === 'NON_WAIVABLE_CONFLICT_FORBIDDEN'
    );
    db.close();
  });
});
