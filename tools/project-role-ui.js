#!/usr/bin/env node
/**
 * Design-Time Deterministic Role-to-UI Projection Engine (`tools/project-role-ui.js`, #1048).
 *
 * Implements `projectRoleUi(dag, roleInput, screenCatalog) -> <role>.ui`
 * per `docs/specs/entry-ux-dag-projection-dsl-spec.md` §6.2:
 *   1. Validate Plane Partition
 *   2. Compute Transitive Downward Closure (↓R)
 *   3. Evaluate Identity-Aware G_sod (Fail Closed; NO SINGLE_OWNER bypass)
 *   4. Enforce Closure Completeness & lookup vs. read Boundary
 *   5. Apply Orthogonal access_tier Masking Metadata
 *   6. Monotonic Slot Collapse & Closed-World Blueprint + @omitted-proof Materialization
 *
 * Zero browser runtime footprint: strictly dev/CI only.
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
} from '../src/models/auth/permission-graph.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const SUPPORTED_PLANES = Object.freeze(['pre-auth', 'tenant', 'catalog']);
export const VALID_DISPOSITIONS = Object.freeze(['PREVENTED', 'MITIGATED', 'ACCEPTED', 'UNCONTROLLED']);

/**
 * Pure deterministic projection function: `(dag, roleInput, uiCatalog) -> projection`.
 *
 * @param {object} dag - Loaded permission graph (`{ capabilities, dagSha256 }`)
 * @param {object} roleInput - `{ id, plane, governance, tiers, grants, personId, operatingArrangement, dispositions }`
 * @param {object} screenSpec - Parsed screen catalog entry (`{ id, version, plane, module, landingOrder, actionBar, queueStrip, tabs, drawers }`)
 */
export function projectRoleUi(dag, roleInput, screenSpec) {
  if (!roleInput || typeof roleInput !== 'object') throw new Error('roleInput is required.');
  if (!screenSpec || typeof screenSpec !== 'object') throw new Error('screenSpec is required.');

  const capabilities = dag?.capabilities || CAPABILITY_REGISTRY;
  const rolePlane = String(roleInput.plane || 'tenant').trim();
  const screenPlane = String(screenSpec.plane || 'tenant').trim();
  if (!SUPPORTED_PLANES.includes(rolePlane)) {
    throw new Error(`Unsupported role plane "${rolePlane}".`);
  }
  if (!SUPPORTED_PLANES.includes(screenPlane)) {
    throw new Error(`Unsupported screen plane "${screenPlane}".`);
  }

  // Step 1: Hard Plane Partition
  if (rolePlane !== screenPlane) {
    return {
      roleId: roleInput.id,
      screenId: screenSpec.id,
      included: false,
      omittedProof: [`screen.${screenSpec.id}: excluded (plane mismatch: ${screenPlane} != ${rolePlane})`],
      rendered: null,
    };
  }

  // Step 2: Transitive Downward Closure (↓R)
  const explicitGrants = [...new Set((roleInput.grants || []).filter(Boolean))];
  for (const key of explicitGrants) {
    if (!capabilities[key]) {
      throw new Error(`Unknown capability "${key}" in role "${roleInput.id}".`);
    }
  }
  const closure = computeTransitiveClosure(explicitGrants);
  const closureSet = new Set(closure);
  const inferredGrants = closure.filter((k) => !explicitGrants.includes(k));

  // Step 3: Identity-Aware G_sod Evaluation (NO SINGLE_OWNER conflict bypass)
  const governanceMode = String(roleInput.governance || 'DUAL_DUTY_MAKER_CHECKER');
  const sodEval = evaluateCapabilitySod(closure, { governanceMode: 'DUAL_DUTY_MAKER_CHECKER' });
  const dispositions = roleInput.dispositions || {};
  const evaluatedConflicts = sodEval.conflicts.map((edge) => {
    const pairKey = `${edge.a}|${edge.b}`;
    const disp = dispositions[pairKey] || (governanceMode === 'DUAL_DUTY_MAKER_CHECKER' ? 'UNCONTROLLED' : 'UNCONTROLLED');
    if (!VALID_DISPOSITIONS.includes(disp)) {
      throw new Error(`Invalid conflict disposition "${disp}" for ${pairKey}.`);
    }
    return { a: edge.a, b: edge.b, reason: edge.reason, disposition: disp };
  });

  // Step 4: Enforce Closure Completeness & Strict lookup vs. read Boundary
  const omittedProof = [];
  const permittedTabs = [];
  for (const tab of screenSpec.tabs || []) {
    const def = capabilities[tab.binds];
    if (def && def.kind === 'lookup') {
      throw new Error(`Lookup boundary violation: management tab "${tab.id}" cannot bind to lookup capability "${tab.binds}".`);
    }
    if (closureSet.has(tab.binds)) {
      permittedTabs.push(tab);
    } else {
      omittedProof.push(`tab.${tab.id}: missing ${tab.binds}`);
    }
  }

  const permittedActions = [];
  for (const act of screenSpec.actionBar || []) {
    if (closureSet.has(act.binds)) {
      for (const lookupKey of act.lookups || []) {
        if (!closureSet.has(lookupKey)) {
          throw new Error(`Downward-closure violation: action "${act.label}" (${act.binds}) uses lookup "${lookupKey}" outside ↓R.`);
        }
      }
      permittedActions.push(act);
    } else {
      omittedProof.push(`action.${act.label}: missing ${act.binds}`);
    }
  }

  const permittedQueues = [];
  for (const q of screenSpec.queueStrip || []) {
    if (closureSet.has(q.binds)) {
      permittedQueues.push(q);
    } else {
      omittedProof.push(`queue.${q.label}: missing ${q.binds}`);
    }
  }

  // Step 5: Orthogonal access_tier Masking
  const tiers = [...new Set((roleInput.tiers || ['general']).filter((t) => ACCOUNT_ACCESS_TIERS.includes(t)))];
  if (!tiers.includes('general')) tiers.unshift('general');
  const maskedTiers = ACCOUNT_ACCESS_TIERS.filter((t) => !tiers.includes(t));

  // Step 6: Monotonic Slot Collapse & Landing Resolution
  const landingOrder = screenSpec.landingOrder || permittedTabs.map((t) => ({ id: t.id, binds: t.binds }));
  const landing = landingOrder.find((entry) => closureSet.has(entry.binds)) || null;
  if (permittedActions.length === 0) omittedProof.push('action-bar: collapsed (0 create/write grants)');
  if (maskedTiers.length > 0) omittedProof.push(`access_tier.masked: [${maskedTiers.join(', ')}] rendered via balanced contra rollup`);

  const blueprintLines = [
    `@ui ${roleInput.id}`,
    `  source-dag:  entry.dag@sha256:${dag?.dagSha256 || 'runtime'}`,
    `  source-ui:   ${screenSpec.id}@${screenSpec.version || '2.0.0'}`,
    `  plane:       ${rolePlane}`,
    `  governance:  ${governanceMode}`,
    `  arrangement: ${roleInput.operatingArrangement || 'STRUCTURED_TEAM'}`,
    `  access-tier: [${tiers.join(', ')}]`,
    '  @resolved-closure',
    `    explicit:  [${explicitGrants.join(', ')}]`,
    `    inferred:  [${inferredGrants.join(', ')}]`,
    `    conflicts: ${evaluatedConflicts.length} (${evaluatedConflicts.map((c) => `${c.a}<->${c.b}:${c.disposition}`).join('; ') || '0 conflicts'})`,
    '  @nav',
    `    landing:   ${landing ? `/${screenSpec.module}/#tab=${landing.id}` : 'EMPTY_ROLE_FALLBACK'}`,
    `  @screen ${screenSpec.id}`,
    `    action-bar:  ${permittedActions.length ? `[${permittedActions.map((a) => a.label).join(', ')}]` : 'COLLAPSED'}`,
    `    queue-strip: ${permittedQueues.length ? `[${permittedQueues.map((q) => q.label).join(', ')}]` : 'COLLAPSED'}`,
    `    tabs:        ${permittedTabs.length ? `[${permittedTabs.map((t) => t.id).join(', ')}]` : 'NONE'}`,
    '  @omitted-proof  # design-time audit only; never rendered in production UI',
    ...omittedProof.map((line) => `    - ${line}`),
  ];

  return {
    roleId: roleInput.id,
    screenId: screenSpec.id,
    included: true,
    explicitGrants,
    inferredGrants,
    closure,
    conflicts: evaluatedConflicts,
    tiers,
    maskedTiers,
    landing: landing ? landing.id : null,
    actionBar: permittedActions,
    queueStrip: permittedQueues,
    tabs: permittedTabs,
    omittedProof,
    rendered: `${blueprintLines.join('\n')}\n`,
  };
}

export function writeRoleProjection(outDir, projection) {
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `${projection.roleId}.ui`);
  fs.writeFileSync(outPath, projection.rendered || '', 'utf8');
  const sha256 = crypto.createHash('sha256').update(projection.rendered || '', 'utf8').digest('hex');
  return { outPath, sha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const outDir = path.join(REPO_ROOT, 'devdocs', 'ui-dsl', 'out');
  process.stdout.write(`project-role-ui ready (output directory: ${outDir})\n`);
}
