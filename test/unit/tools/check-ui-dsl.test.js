import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRoleUi } from '../../../tools/project-role-ui.js';
import {
  OPERATING_ARRANGEMENTS,
  REQUIRED_WORKFLOW_BASELINES,
  loadPermissionGraph,
  enumerateValidIdeals,
  verifyDownwardClosure,
  verifyLandingCoverage,
  verifySodDisjointness,
  verifyPersonIndependence,
  verifyConflictDisposition,
  verifyCompensatingControls,
  verifyRiskAcceptance,
  verifyExternalReviewer,
  verifyOperatingArrangements,
  verifyWorkflowConflictCoverage,
  verifyLookupBoundary,
  verifyPlaneIsolation,
  verifyDataScopeMasking,
  verifyProvenance,
  scanBannedPatterns,
} from '../../../tools/check-ui-dsl.js';

const PAYABLES_SCREEN_SPEC = {
  id: 'payables.workbench',
  version: '2.0.0',
  plane: 'tenant',
  module: 'payables',
  hasLedgerOrReportSlot: true,
  dataScopeStates: ['full', 'scoped', 'empty'],
  landingOrder: [
    { id: 'bills', binds: 'payables:bill:read' },
    { id: 'batches', binds: 'payables:batch:read' },
    { id: 'suppliers', binds: 'payables:supplier:read' },
    { id: 'config', binds: 'payables:config:manage' },
  ],
  actionBar: [
    { label: '+ New Bill', binds: 'payables:bill:create', lookups: ['payables:supplier:lookup'] },
    { label: 'Draft Pay Batch', binds: 'payables:batch:draft', lookups: ['payables:bill:lookup'] },
  ],
  queueStrip: [
    { label: 'Drafts', binds: 'payables:bill:read' },
    { label: 'Awaiting Approval', binds: 'payables:bill:approve' },
    { label: 'Ready to Release', binds: 'payables:batch:release' },
  ],
  tabs: [
    { id: 'bills', binds: 'payables:bill:read' },
    { id: 'batches', binds: 'payables:batch:read' },
    { id: 'suppliers', binds: 'payables:supplier:read' },
  ],
  navLinks: [{ href: '/v2/#books', targetPlane: 'tenant' }],
};

test('#1048 AC-01.1: projectRoleUi projects sparse Releaser deterministically with collapsed action-bar, Batches landing, and @omitted-proof', () => {
  const graph = loadPermissionGraph();
  const sparse = projectRoleUi(
    graph,
    {
      id: 'payables-releaser-sparse',
      plane: 'tenant',
      governance: 'DUAL_DUTY_MAKER_CHECKER',
      tiers: ['general'],
      grants: ['payables:batch:release'],
    },
    PAYABLES_SCREEN_SPEC
  );
  assert.equal(sparse.included, true);
  assert.equal(sparse.landing, 'batches');
  assert.equal(sparse.actionBar.length, 0);
  assert.deepEqual(sparse.tabs.map((t) => t.id), ['batches']);
  assert.ok(sparse.inferredGrants.includes('payables:batch:read'));
  assert.ok(sparse.inferredGrants.includes('payables:bill:lookup'));
  assert.equal(sparse.inferredGrants.includes('treasury:account:lookup'), false);
  assert.ok(sparse.rendered.includes('@omitted-proof'));
  assert.ok(sparse.rendered.includes('tab.bills: missing payables:bill:read'));
  assert.ok(sparse.rendered.includes('tab.suppliers: missing payables:supplier:read'));

  // Cross-plane isolation drops tenant screen for catalog role
  const catalogProj = projectRoleUi(
    graph,
    { id: 'catalog-admin', plane: 'catalog', grants: [] },
    PAYABLES_SCREEN_SPEC
  );
  assert.equal(catalogProj.included, false);
});

test('#1048 AC-01.1: core 10 verifier checks pass on valid specs and catch adversarial violations', () => {
  const graph = loadPermissionGraph();
  const ideals = enumerateValidIdeals(graph, 'payables');
  assert.ok(ideals.length > 0);
  assert.equal(verifyDownwardClosure(graph, PAYABLES_SCREEN_SPEC).ok, true);
  assert.equal(verifyLandingCoverage(graph, PAYABLES_SCREEN_SPEC).ok, true);
  assert.equal(verifyLookupBoundary(graph, PAYABLES_SCREEN_SPEC).ok, true);
  assert.equal(verifyPlaneIsolation(PAYABLES_SCREEN_SPEC).ok, true);
  assert.equal(verifyDataScopeMasking(PAYABLES_SCREEN_SPEC).ok, true);
  assert.equal(verifyProvenance().ok, true);
  assert.equal(scanBannedPatterns('<button class="btn">Save</button>').ok, true);

  // Adversarial violations
  assert.equal(
    verifyDownwardClosure(graph, {
      ...PAYABLES_SCREEN_SPEC,
      actionBar: [{ label: 'Bad', binds: 'payables:bill:read', lookups: ['treasury:account:lookup'] }],
    }).ok,
    false
  );
  assert.equal(
    verifyLookupBoundary(graph, {
      ...PAYABLES_SCREEN_SPEC,
      tabs: [{ id: 'suppliers', binds: 'payables:supplier:lookup' }],
    }).ok,
    false
  );
  assert.equal(
    verifyPlaneIsolation({
      ...PAYABLES_SCREEN_SPEC,
      navLinks: [{ href: '/systems.html', targetPlane: 'catalog' }],
    }).ok,
    false
  );
  assert.equal(
    verifyDataScopeMasking({ id: 'bad', hasLedgerOrReportSlot: true, dataScopeStates: ['full'] }).ok,
    false
  );
  const banned = scanBannedPatterns('color:#000000; font-size:1.2em; window.confirm("x"); <button onclick="x()">');
  assert.equal(banned.ok, false);
  assert.equal(banned.errors.length, 4);
});

test('#1048 AC-01.2: 7 identity-aware SoD verifier functions enforce §§5.3.1-5.3.8 and §7.3 A-E fixtures', () => {
  const graph = loadPermissionGraph();

  // No SINGLE_OWNER conflict bypass
  assert.equal(
    verifySodDisjointness(graph, {
      id: 'solo-without-disposition',
      governance: 'SINGLE_OWNER',
      grants: ['payables:bill:create', 'payables:bill:approve'],
    }).ok,
    false
  );

  // Person independence rejects same-person multi-account & shared credentials
  assert.equal(
    verifyPersonIndependence([
      { naturalPersonId: 'person:owner-01', activities: ['payment:prepare'] },
      { naturalPersonId: 'person:owner-01', activities: ['payment:approve'], claimsIndependentFromPersonId: 'person:owner-01' },
    ]).ok,
    false
  );
  assert.equal(
    verifyPersonIndependence([{ naturalPersonId: 'person:shared', sharedCredential: true }]).ok,
    false
  );

  // Conflict disposition blocks non-waivable waivers and green "SoD compliant" on MITIGATED/ACCEPTED
  assert.equal(
    verifyConflictDisposition([{ id: 'SOD-CRIT-01', nonWaivable: true, disposition: 'ACCEPTED' }]).ok,
    false
  );
  assert.equal(
    verifyConflictDisposition([{ id: 'c1', disposition: 'MITIGATED', uiBadge: 'green-sod-compliant' }]).ok,
    false
  );
  assert.equal(
    verifyConflictDisposition([{ id: 'c1', disposition: 'MITIGATED', uiBadge: 'amber-mitigated' }]).ok,
    true
  );

  // Compensating controls reject detective retroactive prevention, expired controls, and same-person reviewer
  const future = '2027-06-01T00:00:00Z';
  const past = '2026-01-01T00:00:00Z';
  const validCtrl = {
    id: 'control:monthly-independent-bank-reconciliation',
    version: '1.0.0',
    type: 'detective',
    performerPersonId: 'person:reviewer-01',
    reviewerPersonId: 'person:partner-review-01',
    scope: 'treasury:bank-reconciliation',
    frequency: 'monthly',
    evidenceRef: 'bank-statement-2026-12.pdf',
    expiresAt: future,
    conflictDisposition: 'MITIGATED',
  };
  assert.equal(verifyCompensatingControls([validCtrl], '2026-12-30T00:00:00Z').ok, true);
  assert.equal(verifyCompensatingControls([{ ...validCtrl, claimsRetroactivePrevention: true }], '2026-12-30T00:00:00Z').ok, false);
  assert.equal(verifyCompensatingControls([{ ...validCtrl, expiresAt: past }], '2026-12-30T00:00:00Z').ok, false);

  // Risk acceptance: rejects self-approval, permits distinct sole-operator accountable-owner acknowledgement
  assert.equal(
    verifyRiskAcceptance([
      {
        conflictId: 'c1',
        residualRisk: 'moderate',
        rationale: 'Sole operator with monthly external recon',
        scope: 'entity:1',
        expiresAt: future,
        reviewDate: '2027-03-01',
        conflictedPersonId: 'person:owner-01',
        approverPersonId: 'person:owner-01',
        kind: 'accountable_owner_acknowledgement',
        representsIndependentApproval: false,
        noIndependentApproverRecorded: true,
      },
    ], '2026-12-30T00:00:00Z').ok,
    true
  );
  assert.equal(
    verifyRiskAcceptance([
      {
        conflictId: 'c1',
        residualRisk: 'moderate',
        rationale: 'Self-approved',
        scope: 'entity:1',
        expiresAt: future,
        reviewDate: '2027-03-01',
        conflictedPersonId: 'person:owner-01',
        approverPersonId: 'person:owner-01',
        representsIndependentApproval: true,
      },
    ], '2026-12-30T00:00:00Z').ok,
    false
  );

  // External reviewer: engagement != completed review, outsourced processing != independent review, no auto bank-signatory
  assert.equal(verifyExternalReviewer([{ partyId: 'ext-1', scope: 'recon', frequency: 'monthly', engagementOnly: true, claimsCompletedReview: true }]).ok, false);
  assert.equal(verifyExternalReviewer([{ partyId: 'ext-1', scope: 'payroll', frequency: 'monthly', performsSameOutsourcedProcessing: true, claimsIndependentReview: true }]).ok, false);
  assert.equal(verifyExternalReviewer([{ partyId: 'ext-1', scope: 'recon', frequency: 'monthly', grantsBankSignatoryAuthority: true }]).ok, false);
  assert.equal(verifyExternalReviewer([{ partyId: 'ext-1', scope: 'recon', frequency: 'monthly' }]).ok, true);

  // Operating arrangements (all 6) & Workflow baselines (all 10)
  assert.equal(
    verifyOperatingArrangements(OPERATING_ARRANGEMENTS.map((a) => ({ id: a, operatingArrangement: a }))).ok,
    true
  );
  assert.equal(
    verifyOperatingArrangements([{ id: 'bad', operatingArrangement: 'SINGLE_OPERATOR', enforcesUniversalMinimumHeadcount: true }]).ok,
    false
  );
  assert.equal(verifyWorkflowConflictCoverage(REQUIRED_WORKFLOW_BASELINES).ok, true);
  assert.equal(verifyWorkflowConflictCoverage(['payables']).ok, false);
});
