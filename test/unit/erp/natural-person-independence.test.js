import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeExternalReviewerAction,
  evaluateExternalReviewCompletion,
  evaluateExternalReviewerIndependence,
  evaluateNaturalPersonIndependence,
  resolveNaturalPersonId,
  validateExternalPartyContract,
  validateNaturalPersonBinding,
  validateNaturalPersonBindings,
} from '../../../src/models/erp/natural-person-independence.js';
import { evaluateAuthorityForAction } from '../../../src/models/erp/operating-arrangements.js';

const BINDINGS = [
  { naturalPersonId: 'person-alice', identityType: 'login', identityRef: 'alice.login' },
  { naturalPersonId: 'person-alice', identityType: 'service_principal', identityRef: 'payroll-bot' },
  { naturalPersonId: 'person-alice', identityType: 'api_token', identityRef: 'tok-alice-1' },
  { naturalPersonId: 'person-bob', identityType: 'login', identityRef: 'bob.login' },
  { naturalPersonId: 'person-bob', identityType: 'session', identityRef: 'sess-bob-9' },
];

function exampleDContract(overrides = {}) {
  return {
    externalPartyId: 'external-accountant-01',
    partyKind: 'external_accountant',
    accountableOrganisation: 'Northwind Accounting Pty Ltd',
    namedContact: 'Jane Accountant',
    engagementScope: ['payroll-change:review', 'payroll-clearing:reconcile', 'month-end:review'],
    independentReviewScope: ['payroll-change:review', 'payroll-clearing:reconcile', 'month-end:review'],
    minimumAccessBoundary: ['payroll-change:review', 'payroll-clearing:reconcile', 'month-end:review'],
    conflictDisclosures: [],
    reviewFrequencyOrTrigger: 'Monthly and on payroll-change exception',
    evidenceReturned: ['signed reconciliation pack', 'change-review checklist'],
    escalationRoute: 'Owner escalation via secure email within 1 business day',
    ...overrides,
  };
}

test('#1069 AC-01.1: multiple accounts, sessions, tokens and service principals collapse to one natural person', () => {
  assert.equal(resolveNaturalPersonId('login:alice.login', BINDINGS), 'person-alice');
  assert.equal(resolveNaturalPersonId({ identityType: 'service_principal', identityRef: 'payroll-bot' }, BINDINGS), 'person-alice');
  assert.equal(validateNaturalPersonBindings(BINDINGS).valid, true);

  const samePerson = evaluateNaturalPersonIndependence({
    actors: ['login:alice.login', 'service_principal:payroll-bot'],
    bindings: BINDINGS,
  });
  assert.equal(samePerson.independent, false);
  assert.equal(samePerson.code, 'SAME_NATURAL_PERSON');
  assert.deepEqual(samePerson.naturalPersonIds, ['person-alice', 'person-alice']);

  const distinct = evaluateNaturalPersonIndependence({
    actors: ['login:alice.login', 'session:sess-bob-9'],
    bindings: BINDINGS,
  });
  assert.equal(distinct.independent, true);
  assert.equal(distinct.code, 'DISTINCT_NATURAL_PERSONS');
  assert.equal(distinct.distinctPersonCount, 2);

  const shared = evaluateNaturalPersonIndependence({
    actors: ['login:alice.login', 'login:bob.login'],
    bindings: BINDINGS,
    sharedCredentialRefs: ['login:alice.login'],
  });
  assert.equal(shared.independent, false);
  assert.equal(shared.code, 'SHARED_CREDENTIAL_REJECTED');

  const sharedBinding = validateNaturalPersonBinding({
    naturalPersonId: 'person-x',
    identityType: 'user',
    identityRef: 'shared-admin',
    isSharedCredential: true,
  });
  assert.equal(sharedBinding.valid, false);

  const conflicting = validateNaturalPersonBindings([
    { naturalPersonId: 'person-a', identityType: 'login', identityRef: 'same-login' },
    { naturalPersonId: 'person-b', identityType: 'login', identityRef: 'same-login' },
  ]);
  assert.equal(conflicting.valid, false);
  assert.match(conflicting.errors[0], /binding conflict/i);

  const missing = evaluateNaturalPersonIndependence({
    actors: ['login:unmapped.login', 'login:bob.login'],
    bindings: BINDINGS,
  });
  assert.equal(missing.independent, false);
  assert.equal(missing.code, 'MISSING_NATURAL_PERSON_BINDING');
});

test('#1069 AC-01.1: dual-principal authority check collapses same-person accounts and rejects shared credentials', () => {
  const assignments = [
    {
      activityId: 'payment_release_custody',
      entityId: 'ent-1',
      moduleKey: 'payables',
      accountablePartyId: 'person-alice',
      authorityType: 'individual',
      jointThresholdCents: 100000,
    },
    {
      activityId: 'payment_release_custody',
      entityId: 'ent-1',
      moduleKey: 'payables',
      accountablePartyId: 'person-bob',
      authorityType: 'individual',
      jointThresholdCents: 100000,
    },
  ];

  const sameNaturalPerson = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 200000,
    asOfDate: '2026-06-15T00:00:00Z',
    initiatorPersonId: 'login:alice.login',
    approverPersonIds: ['login:alice.login', 'service_principal:payroll-bot'],
    assignments,
    naturalPersonBindings: BINDINGS,
  });
  assert.equal(sameNaturalPerson.allowed, false);
  assert.equal(sameNaturalPerson.code, 'JOINT_AUTHORITY_REQUIRED');

  const twoRealPeople = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 200000,
    asOfDate: '2026-06-15T00:00:00Z',
    initiatorPersonId: 'api_token:tok-alice-1',
    approverPersonIds: ['login:alice.login', 'login:bob.login'],
    assignments,
    naturalPersonBindings: BINDINGS,
  });
  assert.equal(twoRealPeople.allowed, true);
  assert.equal(twoRealPeople.code, 'JOINT_AUTHORITY_SATISFIED');

  const sharedCredential = evaluateAuthorityForAction({
    activityId: 'payment_release_custody',
    entityId: 'ent-1',
    moduleKey: 'payables',
    amountCents: 200000,
    asOfDate: '2026-06-15T00:00:00Z',
    approverPersonIds: ['login:alice.login', 'login:bob.login'],
    assignments,
    naturalPersonBindings: BINDINGS,
    sharedCredentialRefs: ['login:bob.login'],
  });
  assert.equal(sharedCredential.allowed, false);
  assert.equal(sharedCredential.code, 'SHARED_CREDENTIAL_REJECTED');
});

test('#1069 AC-01.2: external reviewer contract enforces scope, minimum access, independence and completion evidence', () => {
  const contract = exampleDContract();
  const checked = validateExternalPartyContract(contract);
  assert.equal(checked.valid, true, JSON.stringify(checked.errors));

  // External accountant scoped to payroll-change review and clearing reconciliation may perform those reviews.
  assert.equal(authorizeExternalReviewerAction({ contract, action: 'payroll-change:review' }).allowed, true);
  assert.equal(authorizeExternalReviewerAction({ contract, action: 'payroll-clearing:reconcile' }).allowed, true);

  // They cannot approve payroll or release wages and cannot obtain authority accidentally through the boundary.
  const approve = authorizeExternalReviewerAction({ contract, action: 'payroll:approve' });
  assert.equal(approve.allowed, false);
  assert.equal(approve.code, 'EXTERNAL_REVIEWER_AUTHORITY_FORBIDDEN');
  const release = authorizeExternalReviewerAction({
    contract: exampleDContract({ minimumAccessBoundary: ['payroll-change:review', 'payroll:release'] }),
    action: 'payroll:release',
  });
  assert.equal(release.allowed, false);
  assert.equal(release.code, 'EXTERNAL_REVIEWER_AUTHORITY_FORBIDDEN');
  const bankSignatory = validateExternalPartyContract(exampleDContract({ grantsBankSignatory: true }));
  assert.equal(bankSignatory.valid, false);
  const businessApproval = validateExternalPartyContract(exampleDContract({ grantsBusinessApproval: true }));
  assert.equal(businessApproval.valid, false);
  const engagementOnly = validateExternalPartyContract(exampleDContract({ engagementAloneEstablishesIndependence: true }));
  assert.equal(engagementOnly.valid, false);

  const outsourced = exampleDContract({
    externalPartyId: 'payroll-processor-01',
    partyKind: 'payroll_provider',
    processedActivities: ['payroll-change:review'],
  });
  const selfReview = evaluateExternalReviewerIndependence({
    contract: outsourced,
    reviewActivity: 'payroll-change:review',
  });
  assert.equal(selfReview.independent, false);
  assert.equal(selfReview.code, 'OUTSOURCED_PROCESSING_SELF_REVIEW');

  const otherReview = evaluateExternalReviewerIndependence({
    contract: outsourced,
    reviewActivity: 'month-end:review',
  });
  assert.equal(otherReview.independent, true);

  const engagementOnlyCompletion = evaluateExternalReviewCompletion({ contract, evidence: null });
  assert.equal(engagementOnlyCompletion.completed, false);
  assert.equal(engagementOnlyCompletion.code, 'REVIEW_NOT_COMPLETED');

  const completed = evaluateExternalReviewCompletion({
    contract,
    evidence: {
      completed: true,
      completedAt: '2027-01-01T00:00:00Z',
      reviewerContact: 'Jane Accountant',
      evidenceReference: 'PO-review-2026-12',
      scope: ['payroll-change:review', 'payroll-clearing:reconcile'],
    },
  });
  assert.equal(completed.completed, true);
  assert.equal(completed.code, 'EXTERNAL_REVIEW_COMPLETED');

  const contactMismatch = evaluateExternalReviewCompletion({
    contract,
    evidence: {
      completed: true,
      completedAt: '2027-01-01T00:00:00Z',
      reviewerContact: 'Someone Else',
      evidenceReference: 'PO-review-2026-12',
      scope: ['payroll-change:review'],
    },
  });
  assert.equal(contactMismatch.completed, false);
  assert.equal(contactMismatch.code, 'REVIEWER_CONTACT_MISMATCH');
});
