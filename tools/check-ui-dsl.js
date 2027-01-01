#!/usr/bin/env node
/**
 * Design-Time & CI Formal UI-DSL Verifier (`tools/check-ui-dsl.js`, #1048).
 *
 * Enforces all Six Formal Mathematical Laws and all 17 Verification Functions
 * in `docs/specs/entry-ux-dag-projection-dsl-spec.md` §6.4 & §8.4, including
 * identity-aware SoD, operating arrangements, compensating controls, risk
 * acceptance / sole-operator accountable-owner acknowledgement, external
 * reviewers, 10 workflow baselines, provenance SHA-256, and static ban scans.
 *
 * Wired to `npm run lint:ui-dsl`. Zero browser runtime footprint.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPABILITY_REGISTRY,
  ACCOUNT_ACCESS_TIERS,
  computeTransitiveClosure,
  evaluateCapabilitySod,
  validatePermissionGraph,
} from '../src/models/auth/permission-graph.js';
import { SOD_CONFLICT_RULES } from '../src/models/erp/sod-conflict-matrix.js';
import { DEFAULT_DAG_PATH, DEFAULT_REGISTRY_PATH, renderPolicyDag } from './export-dag.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const OPERATING_ARRANGEMENTS = Object.freeze([
  'SINGLE_OPERATOR',
  'TWO_PERSON',
  'PARTNERSHIP',
  'OWNER_MANAGED_RESTRICTED_STAFF',
  'EXTERNAL_REVIEW_SUPPORTED',
  'STRUCTURED_TEAM',
]);

export const CONFLICT_DISPOSITIONS = Object.freeze([
  'PREVENTED',
  'MITIGATED',
  'ACCEPTED',
  'UNCONTROLLED',
]);

export const RESIDUAL_RISK_LEVELS = Object.freeze(['low', 'moderate', 'high', 'critical']);

export const REQUIRED_WORKFLOW_BASELINES = Object.freeze([
  'payables',
  'payroll',
  'treasury',
  'receivables',
  'books_close',
  'procurement_stock',
  'assets',
  'privileged_admin',
  'tax',
  'cross_module',
]);

// 1. loadPermissionGraph
export function loadPermissionGraph() {
  const check = validatePermissionGraph();
  if (check.errors.length > 0) {
    throw new Error(`Invalid permission graph: ${check.errors.join('; ')}`);
  }
  return {
    capabilities: CAPABILITY_REGISTRY,
    sodRules: SOD_CONFLICT_RULES,
    accessTiers: ACCOUNT_ACCESS_TIERS,
  };
}

// 2. enumerateValidIdeals (no SINGLE_OWNER conflict bypass)
export function enumerateValidIdeals(graph, moduleKey) {
  const modCaps = Object.values(graph.capabilities)
    .filter((c) => c.module === moduleKey && c.kind !== 'lookup' && c.backendOnly !== true)
    .map((c) => c.key)
    .sort();
  const ideals = [];
  const seen = new Set();

  for (const key of modCaps) {
    const closure = computeTransitiveClosure([key]);
    const sig = closure.join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    const sod = evaluateCapabilitySod(closure, { governanceMode: 'DUAL_DUTY_MAKER_CHECKER' });
    ideals.push({
      seed: [key],
      closure,
      sodConflicts: sod.conflicts,
      isStrictlyIndependent: sod.conflicts.length === 0,
    });
  }
  return ideals;
}

// 3. verifyDownwardClosure
export function verifyDownwardClosure(graph, screenSpec) {
  const errors = [];
  for (const action of screenSpec.actionBar || []) {
    if (!graph.capabilities[action.binds]) {
      errors.push(`Unknown action capability "${action.binds}".`);
      continue;
    }
    const closure = new Set(computeTransitiveClosure([action.binds]));
    for (const lookup of action.lookups || []) {
      if (!closure.has(lookup)) {
        errors.push(`Action "${action.label}" (${action.binds}) binds lookup "${lookup}" outside ↓u.`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// 4. verifyLandingCoverage
export function verifyLandingCoverage(graph, screenSpec) {
  const errors = [];
  const landing = screenSpec.landingOrder || [];
  const ideals = enumerateValidIdeals(graph, screenSpec.module).filter((i) => i.isStrictlyIndependent);
  for (const ideal of ideals) {
    const set = new Set(ideal.closure);
    const hasLanding = landing.some((entry) => set.has(entry.binds));
    if (!hasLanding) {
      errors.push(`Valid ideal [${ideal.seed.join(', ')}] has no permitted landing entry in screen "${screenSpec.id}".`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 5. verifySodDisjointness (no SINGLE_OWNER bypass)
export function verifySodDisjointness(graph, roleSpec) {
  const errors = [];
  const closure = computeTransitiveClosure(roleSpec.grants || []);
  const sod = evaluateCapabilitySod(closure, { governanceMode: 'DUAL_DUTY_MAKER_CHECKER' });
  const dispositions = roleSpec.dispositions || {};

  for (const conflict of sod.conflicts) {
    const pairKey = `${conflict.a}|${conflict.b}`;
    if (roleSpec.strictIndependent === true) {
      errors.push(`Strict role "${roleSpec.id}" contains conflicting pair ${pairKey}.`);
    } else if (!dispositions[pairKey]) {
      errors.push(`Conflict ${pairKey} on role "${roleSpec.id}" (mode ${roleSpec.governance}) lacks an explicit disposition (no SINGLE_OWNER bypass).`);
    }
  }
  return { ok: errors.length === 0, errors, conflicts: sod.conflicts };
}

// 6. verifyPersonIndependence
export function verifyPersonIndependence(assignments = []) {
  const errors = [];
  const byNaturalPerson = new Map();
  for (const item of assignments) {
    if (!item || !item.naturalPersonId) {
      errors.push('Assignment is missing stable naturalPersonId.');
      continue;
    }
    if (item.sharedCredential === true) {
      errors.push(`Shared credentials cannot be used as independence evidence for "${item.naturalPersonId}".`);
    }
    if (!byNaturalPerson.has(item.naturalPersonId)) byNaturalPerson.set(item.naturalPersonId, new Set());
    for (const act of item.activities || []) byNaturalPerson.get(item.naturalPersonId).add(act);
  }
  for (const item of assignments) {
    if (item.claimsIndependentFromPersonId && item.claimsIndependentFromPersonId === item.naturalPersonId) {
      errors.push(`Accounts/principals controlled by same natural person "${item.naturalPersonId}" cannot be marked independent.`);
    }
  }
  return { ok: errors.length === 0, errors, naturalPersonCount: byNaturalPerson.size };
}

// 7. verifyConflictDisposition
export function verifyConflictDisposition(conflicts = []) {
  const errors = [];
  for (const c of conflicts) {
    if (!CONFLICT_DISPOSITIONS.includes(c.disposition)) {
      errors.push(`Conflict "${c.id}" has invalid disposition "${c.disposition}".`);
    }
    if (c.nonWaivable === true && c.disposition !== 'PREVENTED' && c.disposition !== 'UNCONTROLLED') {
      errors.push(`Critical/non-waivable conflict "${c.id}" cannot have disposition "${c.disposition}".`);
    }
    if ((c.disposition === 'MITIGATED' || c.disposition === 'ACCEPTED') && c.uiBadge === 'green-sod-compliant') {
      errors.push(`Conflict "${c.id}" (${c.disposition}) must never be rendered as green "SoD compliant".`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 8. verifyCompensatingControls
export function verifyCompensatingControls(controls = [], nowIso = new Date().toISOString()) {
  const errors = [];
  const nowMs = Date.parse(nowIso);
  for (const ctrl of controls) {
    for (const reqField of ['id', 'version', 'type', 'performerPersonId', 'reviewerPersonId', 'scope', 'frequency', 'evidenceRef', 'expiresAt']) {
      if (!ctrl[reqField]) errors.push(`Compensating control "${ctrl.id || 'unknown'}" is missing required field "${reqField}".`);
    }
    if (!['preventive', 'detective', 'corrective'].includes(ctrl.type)) {
      errors.push(`Compensating control "${ctrl.id}" has invalid type "${ctrl.type}".`);
    }
    if (ctrl.type === 'detective' && ctrl.claimsRetroactivePrevention === true) {
      errors.push(`Detective control "${ctrl.id}" cannot claim retroactive prevention.`);
    }
    if (ctrl.performerPersonId && ctrl.reviewerPersonId && ctrl.performerPersonId === ctrl.reviewerPersonId && ctrl.requiresIndependentReviewer !== false) {
      errors.push(`Compensating control "${ctrl.id}" performer and reviewer cannot be the same natural person.`);
    }
    const expMs = Date.parse(ctrl.expiresAt || '');
    if (Number.isFinite(expMs) && expMs <= nowMs && ctrl.conflictDisposition === 'MITIGATED') {
      errors.push(`Expired compensating control "${ctrl.id}" must revert conflict disposition to UNCONTROLLED.`);
    }
    if ((ctrl.failed === true || ctrl.evidenceMissing === true) && ctrl.conflictDisposition === 'MITIGATED') {
      errors.push(`Failed/unverified compensating control "${ctrl.id}" must revert conflict disposition to UNCONTROLLED.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 9. verifyRiskAcceptance
export function verifyRiskAcceptance(acceptances = [], nowIso = new Date().toISOString()) {
  const errors = [];
  const nowMs = Date.parse(nowIso);
  for (const acc of acceptances) {
    if (acc.nonWaivable === true) {
      errors.push(`Critical/non-waivable conflict "${acc.conflictId}" cannot be accepted or owner-acknowledged.`);
    }
    if (!RESIDUAL_RISK_LEVELS.includes(acc.residualRisk)) {
      errors.push(`Acceptance "${acc.conflictId}" must use documented residual-risk scale (${RESIDUAL_RISK_LEVELS.join('|')}).`);
    }
    if (!acc.rationale || !acc.scope || !acc.expiresAt || !acc.reviewDate) {
      errors.push(`Acceptance "${acc.conflictId}" requires rationale, bounded scope, expiresAt, and reviewDate.`);
    }
    const expMs = Date.parse(acc.expiresAt || '');
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      errors.push(`Expired acceptance "${acc.conflictId}" must revert conflict to UNCONTROLLED.`);
    }
    if (acc.approverPersonId === acc.conflictedPersonId) {
      if (acc.kind !== 'accountable_owner_acknowledgement' || acc.representsIndependentApproval === true) {
        errors.push(`Conflicted person "${acc.conflictedPersonId}" cannot self-approve "${acc.conflictId}" as an independent approver.`);
      }
      if (acc.noIndependentApproverRecorded !== true) {
        errors.push(`Sole-operator accountable-owner acknowledgement "${acc.conflictId}" must explicitly record that no independent approver was available.`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// 10. verifyExternalReviewer
export function verifyExternalReviewer(reviewers = []) {
  const errors = [];
  for (const rev of reviewers) {
    if (!rev.partyId || !rev.scope || !rev.frequency) {
      errors.push(`External reviewer "${rev.partyId || 'unknown'}" requires partyId, scope, and frequency.`);
    }
    if (rev.engagementOnly === true && rev.claimsCompletedReview === true) {
      errors.push(`External reviewer "${rev.partyId}" engagement alone is not proof of completed independent review.`);
    }
    if (rev.performsSameOutsourcedProcessing === true && rev.claimsIndependentReview === true) {
      errors.push(`External reviewer "${rev.partyId}" cannot claim independent review over its own outsourced processing.`);
    }
    if (rev.grantsBusinessApprovalAuthority === true || rev.grantsBankSignatoryAuthority === true) {
      errors.push(`External reviewer "${rev.partyId}" must not automatically receive business approval or bank-signatory authority.`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 11. verifyOperatingArrangements
export function verifyOperatingArrangements(fixtures = []) {
  const errors = [];
  const covered = new Set();
  for (const fx of fixtures) {
    if (!OPERATING_ARRANGEMENTS.includes(fx.operatingArrangement)) {
      errors.push(`Unknown operating arrangement "${fx.operatingArrangement}".`);
      continue;
    }
    covered.add(fx.operatingArrangement);
    if (fx.enforcesUniversalMinimumHeadcount === true) {
      errors.push(`Fixture "${fx.id}" must not impose a universal minimum employee count.`);
    }
  }
  for (const arr of OPERATING_ARRANGEMENTS) {
    if (!covered.has(arr)) errors.push(`Missing operating-arrangement fixture coverage for "${arr}".`);
  }
  return { ok: errors.length === 0, errors };
}

// 12. verifyWorkflowConflictCoverage
export function verifyWorkflowConflictCoverage(coveredWorkflows = []) {
  const set = new Set(coveredWorkflows);
  const errors = [];
  for (const wf of REQUIRED_WORKFLOW_BASELINES) {
    if (!set.has(wf)) errors.push(`Missing SoD workflow conflict coverage for "${wf}".`);
  }
  return { ok: errors.length === 0, errors };
}

// 13. verifyLookupBoundary
export function verifyLookupBoundary(graph, screenSpec) {
  const errors = [];
  for (const tab of screenSpec.tabs || []) {
    const cap = graph.capabilities[tab.binds];
    if (cap && cap.kind === 'lookup') {
      errors.push(`Management tab "${tab.id}" illegally binds to lookup capability "${tab.binds}".`);
    }
  }
  for (const col of screenSpec.sensitiveColumns || []) {
    const cap = graph.capabilities[col.binds];
    if (cap && cap.kind === 'lookup') {
      errors.push(`Sensitive column "${col.id}" illegally binds to lookup capability "${col.binds}".`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 14. verifyPlaneIsolation
export function verifyPlaneIsolation(screenSpec) {
  const errors = [];
  const plane = screenSpec.plane;
  for (const link of screenSpec.navLinks || []) {
    if (link.targetPlane && link.targetPlane !== plane) {
      errors.push(`Plane isolation violation on "${screenSpec.id}": "${plane}" links to "${link.targetPlane}" (${link.href}).`);
    }
  }
  return { ok: errors.length === 0, errors };
}

// 15. verifyDataScopeMasking
export function verifyDataScopeMasking(screenSpec) {
  const errors = [];
  if (screenSpec.hasLedgerOrReportSlot) {
    const states = new Set(screenSpec.dataScopeStates || []);
    for (const reqState of ['full', 'scoped', 'empty']) {
      if (!states.has(reqState)) {
        errors.push(`Screen "${screenSpec.id}" ledger/report slot missing required access_tier state "${reqState}".`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// 16. verifyProvenance
export function verifyProvenance({ registryPath = DEFAULT_REGISTRY_PATH, repoRoot = REPO_ROOT } = {}) {
  const errors = [];
  if (!fs.existsSync(registryPath)) {
    return { ok: false, errors: [`Missing UI-DSL registry at ${registryPath}`] };
  }
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  const expectedDag = renderPolicyDag();
  const actualDagSha = crypto.createHash('sha256').update(expectedDag, 'utf8').digest('hex');
  if (registry.dagSha256 !== actualDagSha) {
    errors.push(`entry.dag SHA-256 mismatch: registry has ${registry.dagSha256}, runtime graph produces ${actualDagSha}. Run node tools/export-dag.js.`);
  }
  if (fs.existsSync(DEFAULT_DAG_PATH)) {
    const diskDag = fs.readFileSync(DEFAULT_DAG_PATH, 'utf8');
    if (diskDag !== expectedDag) {
      errors.push('devdocs/ui-dsl/policy/entry.dag is out of date. Run node tools/export-dag.js.');
    }
  } else {
    errors.push('devdocs/ui-dsl/policy/entry.dag does not exist.');
  }

  for (const screen of registry.screens || []) {
    const specAbs = path.join(repoRoot, screen.specFile);
    if (!fs.existsSync(specAbs)) {
      errors.push(`Registry specFile missing: ${screen.specFile}`);
      continue;
    }
    const specSha = crypto.createHash('sha256').update(fs.readFileSync(specAbs, 'utf8'), 'utf8').digest('hex');
    if (specSha !== screen.specSha256) {
      errors.push(`Spec SHA-256 drift on ${screen.specFile}: registry=${screen.specSha256}, disk=${specSha}.`);
    }
    for (const outRel of screen.outputFiles || []) {
      const outAbs = path.join(repoRoot, outRel);
      if (!fs.existsSync(outAbs)) continue;
      const head = fs.readFileSync(outAbs, 'utf8').slice(0, 400);
      const expectedStamp = `@ui-dsl-source ${screen.specFile}@${screen.version} sha256:${specSha}`;
      if (!head.includes(expectedStamp)) {
        errors.push(`Missing or stale provenance header in ${outRel}; expected "${expectedStamp}".`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// 17. scanBannedPatterns
export function scanBannedPatterns(content, filename = 'output.html') {
  const errors = [];
  const text = String(content || '');
  if (/#000000\b/i.test(text)) errors.push(`${filename}: banned pure black #000000 detected.`);
  if (/font-size\s*:\s*[0-9.]+em\b/i.test(text)) errors.push(`${filename}: banned em font-size detected (use px or rem).`);
  if (/\bwindow\.(confirm|alert)\s*\(/.test(text)) errors.push(`${filename}: banned window.confirm/alert detected.`);
  if (/\bon(click|change|input|submit)\s*=/i.test(text)) errors.push(`${filename}: banned inline HTML event handler detected.`);
  return { ok: errors.length === 0, errors };
}

// 18. verifyModuleWireframes — validates GitHub-safe SVG wireframes under docs/specs/**/wireframes/
export function verifyModuleWireframes(repoRoot = REPO_ROOT) {
  const errors = [];
  const wireframeRoots = [
    path.join(repoRoot, 'docs', 'specs', 'wireframes'),
    path.join(repoRoot, 'docs', 'specs', 'modules', 'wireframes'),
  ];
  const svgFiles = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.svg')) svgFiles.push(full);
    }
  }
  for (const root of wireframeRoots) walk(root);

  for (const svgPath of svgFiles) {
    const rel = path.relative(repoRoot, svgPath);
    const src = fs.readFileSync(svgPath, 'utf8');
    if (!/<svg\b[^>]*viewBox="0 0 1200 720"/.test(src)) {
      errors.push(`${rel}: missing canonical viewBox="0 0 1200 720".`);
    }
    if (!/<title\b[^>]*>[\s\S]*?<\/title>/i.test(src)) {
      errors.push(`${rel}: missing accessibility <title> element.`);
    }
    if (!/<desc\b[^>]*>[\s\S]*?<\/desc>/i.test(src)) {
      errors.push(`${rel}: missing accessibility <desc> element.`);
    }
    if (/<script\b/i.test(src)) {
      errors.push(`${rel}: forbidden <script> element in SVG wireframe.`);
    }
    if (/<foreignObject\b/i.test(src)) {
      errors.push(`${rel}: forbidden <foreignObject> element in SVG wireframe.`);
    }
    if (/@import\s+url\(|https?:\/\/fonts\./i.test(src)) {
      errors.push(`${rel}: forbidden external font URL in SVG wireframe.`);
    }
  }
  return { ok: errors.length === 0, checked: svgFiles.length, errors };
}

export function runCliCheck() {
  loadPermissionGraph();
  const prov = verifyProvenance();
  const wf = verifyModuleWireframes();
  const allErrors = [...prov.errors, ...wf.errors];
  if (allErrors.length > 0) {
    for (const err of allErrors) process.stderr.write(`FAIL: ${err}\n`);
    process.exitCode = 1;
    return { ok: false, errors: allErrors };
  }
  process.stdout.write(`UI-DSL verifier: permission graph, provenance, and ${wf.checked} SVG wireframe checks passed.\n`);
  return { ok: true, errors: [], wireframesChecked: wf.checked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCliCheck();
}
