import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  OPERATING_ARRANGEMENTS,
  CANONICAL_RESPONSIBILITY_IDS,
  RESTRICTED_EMPLOYEE_FORBIDDEN_ACTIVITIES,
  validateOrganisationControlProfile,
  validateResponsibilityAssignment,
  evaluateAuthorityForAction,
  ensureOperatingArrangementsSchema,
} from '../../../src/models/erp/operating-arrangements.js';

test('#1068 AC-01.1: all 6 operating arrangements validate independently of governanceMode and headcount', () => {
  assert.equal(OPERATING_ARRANGEMENTS.length, 6);
  for (const arr of OPERATING_ARRANGEMENTS) {
    const res = validateOrganisationControlProfile({
      entityId: 'ent-1',
      operatingArrangement: arr,
      governanceMode: arr === 'SINGLE_OPERATOR' ? 'SINGLE_OWNER' : 'DUAL_DUTY_MAKER_CHECKER',
      responsibleNaturalPersons: ['person-1'],
      unavailableInternalSeparations: arr === 'SINGLE_OPERATOR' ? ['payment_preparation:payment_release_custody'] : [],
      assessmentDate: '2026-12-31T00:00:00Z',
      assessorId: 'owner-1',
      reviewTrigger: 'Annual or upon staffing change',
    });
    assert.equal(res.valid, true, `Expected ${arr} to validate: ${JSON.stringify(res.errors)}`);
    assert.equal(res.normalized.grantsImplicitPermissions, false);
    assert.equal(res.normalized.actsAsRoleTemplate, false);
  }

  // Reject implicit permission grant / role-template misuse and universal minimum employee count
  const badGrant = validateOrganisationControlProfile({
    operatingArrangement: 'PARTNERSHIP',
    governanceMode: 'TWO_PARTY_FOUR_EYES',
    responsibleNaturalPersons: ['p1', 'p2'],
    assessmentDate: '2026-12-31T00:00:00Z',
    assessorId: 'p1',
    reviewTrigger: 'Annual',
    grantsImplicitPermissions: true,
    minimumEmployeeCount: 5,
  });
  assert.equal(badGrant.valid, false);
  assert.ok(badGrant.errors.some((e) => /role templates/i.test(e)));
  assert.ok(badGrant.errors.some((e) => /minimum employee count/i.test(e)));
});

test('#1068 AC-01.2: 13 canonical responsibilities enforce restricted-employee boundaries, dual-partner thresholds, expiry, and deadlock suspension', () => {
  assert.equal(CANONICAL_RESPONSIBILITY_IDS.length, 13);

  // Scenario D: Restricted employees are objectively blocked from supplier-bank, approval, payment release, and reconciliation
  for (const forbidden of ['master_data_maintenance', 'business_authorisation', 'payment_release_custody', 'reconciliation', 'privileged_administration']) {
    assert.ok(RESTRICTED_EMPLOYEE_FORBIDDEN_ACTIVITIES.includes(forbidden));
    const bad = validateResponsibilityAssignment({
      activityId: forbidden,
      accountablePartyId: 'emp-restricted-1',
      isRestrictedEmployee: true,
      authorityType: 'individual',
    });
    assert.equal(bad.valid, false);
  }
  const okStaff = validateResponsibilityAssignment({
    activityId: 'initiation',
    accountablePartyId: 'emp-restricted-1',
    isRestrictedEmployee: true,
    authorityType: 'individual',
  });
  assert.equal(okStaff.valid, true);

  // Scenario C: Partnership dual-principal authority at/above $10,000 threshold, partner absence, and deadlock
  const partnerAssignments = [
    {
      activityId: 'payment_release_custody',
      entityId: 'ent-1',
      moduleKey: 'payables',
      accountablePartyId: 'partner-a',
      authorityType: 'individual',
      maxValueCents: 5000000,
      jointThresholdCents: 1000000, // $10,000+ requires 2 principals
      effectiveFrom: '2026-01-01T00:00:00Z',
      effectiveTo: '2026-12-31T23:59:59Z',
    },
    {
      activityId: 'payment_release_custody',
      entityId: 'ent-1',
      moduleKey: 'payables',
      accountablePartyId: 'partner-b',
      authorityType: 'individual',
      maxValueCents: 5000000,
      jointThresholdCents: 1000000,
      effectiveFrom: '2026-01-01T00:00:00Z',
      effectiveTo: '2026-12-31T23:59:59Z',
    },
  ];

  // Partner B absent -> single partner at $15,000 MUST NOT auto-fall back to single/self-approval
  const absentRes = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 1500000,
    asOfDate: '2026-06-15T00:00:00Z',
    initiatorPersonId: 'partner-a',
    approverPersonIds: ['partner-a'],
    assignments: partnerAssignments,
  });
  assert.equal(absentRes.allowed, false);
  assert.equal(absentRes.code, 'JOINT_AUTHORITY_REQUIRED');

  // Both partners approve -> allowed
  const jointOk = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 1500000,
    asOfDate: '2026-06-15T00:00:00Z',
    initiatorPersonId: 'staff-1',
    approverPersonIds: ['partner-a', 'partner-b'],
    assignments: partnerAssignments,
  });
  assert.equal(jointOk.allowed, true);
  assert.equal(jointOk.code, 'JOINT_AUTHORITY_SATISFIED');

  // Deadlock active -> suspended even with both partners listed
  const deadlocked = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 50000,
    asOfDate: '2026-06-15T00:00:00Z',
    approverPersonIds: ['partner-a', 'partner-b'],
    deadlockActive: true,
    assignments: partnerAssignments,
  });
  assert.equal(deadlocked.allowed, false);
  assert.equal(deadlocked.code, 'PARTNERSHIP_DEADLOCK_SUSPENDED');

  // Related-party conflict disqualifies partner-b -> joint authority fails
  const relatedConflict = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 1500000,
    asOfDate: '2026-06-15T00:00:00Z',
    approverPersonIds: ['partner-a', 'partner-b'],
    relatedPartyPersonIds: ['partner-b'],
    assignments: partnerAssignments,
  });
  assert.equal(relatedConflict.allowed, false);
  assert.equal(relatedConflict.code, 'JOINT_AUTHORITY_REQUIRED');

  // Expired delegation -> NEVER auto-falls back to self-approval
  const expiredRes = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 50000,
    asOfDate: '2027-02-01T00:00:00Z',
    approverPersonIds: ['partner-a'],
    assignments: partnerAssignments,
  });
  assert.equal(expiredRes.allowed, false);
  assert.equal(expiredRes.code, 'NO_ACTIVE_AUTHORITY_ASSIGNMENT');

  // SQLite schema initialization works cleanly
  const db = new DatabaseSync(':memory:');
  ensureOperatingArrangementsSchema(db);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(tables.includes('erp_operating_arrangements'));
  assert.ok(tables.includes('erp_responsibility_assignments'));
});
