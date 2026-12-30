#!/usr/bin/env node
/**
 * Design-Time Policy DAG Exporter (`tools/export-dag.js`, #1047).
 *
 * Deterministically exports Entry's canonical runtime permission graph
 * (`src/models/auth/permission-graph.js`) and SoD matrix
 * (`src/models/erp/sod-conflict-matrix.js`) into a terse, read-only
 * `devdocs/ui-dsl/policy/entry.dag` snapshot for AI context and CI verification.
 *
 * Zero browser runtime footprint: strictly dev/CI only.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPABILITY_REGISTRY,
  ACTION_IMPLIES,
  RESOURCES,
  ACCOUNT_ACCESS_TIERS,
  evaluateCapabilitySod,
  validatePermissionGraph,
} from '../src/models/auth/permission-graph.js';
import { SOD_CONFLICT_RULES } from '../src/models/erp/sod-conflict-matrix.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const DEFAULT_DAG_PATH = path.join(REPO_ROOT, 'devdocs', 'ui-dsl', 'policy', 'entry.dag');
export const DEFAULT_REGISTRY_PATH = path.join(REPO_ROOT, 'devdocs', 'ui-dsl', 'registry.json');

export function renderPolicyDag() {
  const validation = validatePermissionGraph();
  if (validation.errors.length > 0) {
    throw new Error(`Permission graph validation failed: ${validation.errors.join('; ')}`);
  }

  const lines = [
    '# AUTO-GENERATED READ-ONLY POLICY SNAPSHOT — DO NOT EDIT MANUALLY',
    '# Regenerate via: node tools/export-dag.js',
    '# Sources: src/models/auth/permission-graph.js, src/models/erp/sod-conflict-matrix.js',
    '@dag entry v1',
    '  planes: [pre-auth, tenant, catalog]',
    `  access-tiers: [${ACCOUNT_ACCESS_TIERS.join(', ')}]`,
    '  governance-modes: [DUAL_DUTY_MAKER_CHECKER, SINGLE_OWNER, TWO_PARTY_FOUR_EYES]',
    '  operating-arrangements: [SINGLE_OPERATOR, TWO_PERSON, PARTNERSHIP, OWNER_MANAGED_RESTRICTED_STAFF, EXTERNAL_REVIEW_SUPPORTED, STRUCTURED_TEAM]',
    '  conflict-dispositions: [PREVENTED, MITIGATED, ACCEPTED, UNCONTROLLED]',
  ];

  // Action entailment grammar
  lines.push('  action-implies:');
  for (const action of Object.keys(ACTION_IMPLIES).sort()) {
    lines.push(`    ${action}: [${ACTION_IMPLIES[action].join(', ')}]`);
  }

  // Foreign-key resource references
  lines.push('  resources:');
  for (const resKey of Object.keys(RESOURCES).sort()) {
    const refs = [...(RESOURCES[resKey]?.refs || [])].sort();
    lines.push(`    resource ${resKey} refs=[${refs.join(', ')}]`);
  }

  // Canonical capability nodes (sorted deterministically)
  lines.push('  nodes:');
  const sortedKeys = Object.keys(CAPABILITY_REGISTRY).sort();
  for (const key of sortedKeys) {
    const cap = CAPABILITY_REGISTRY[key];
    const reqs = [...(cap.requires || [])].sort();
    const slots = [...(cap.uiSlots || [])].sort();
    lines.push(
      `    node ${key} { module: ${cap.module}, kind: ${cap.kind}, role: ${cap.controlRole}, requires: [${reqs.join(', ')}], slots: [${slots.join(', ')}] }`
    );
  }

  // Identity-aware G_sod edges derived from evaluating all keys under DUAL_DUTY_MAKER_CHECKER
  const sodEval = evaluateCapabilitySod(sortedKeys, { governanceMode: 'DUAL_DUTY_MAKER_CHECKER' });
  const sortedEdges = [...sodEval.conflicts].sort((x, y) => `${x.a}|${x.b}`.localeCompare(`${y.a}|${y.b}`));
  lines.push('  sod (identity-aware, no SINGLE_OWNER bypass):');
  for (const edge of sortedEdges) {
    lines.push(`    edge ${edge.a} != ${edge.b}`);
  }

  // Matrix rules (including critical non-waivable catalogue)
  lines.push('  sod-matrix-rules:');
  for (const rule of [...SOD_CONFLICT_RULES].sort((a, b) => a.code.localeCompare(b.code))) {
    lines.push(`    rule ${rule.code} { severity: ${rule.severity}, waivable: ${rule.waivable}, modules: [${rule.modules.join(', ')}] }`);
  }

  return `${lines.join('\n')}\n`;
}

export function exportPolicyDag({ dagPath = DEFAULT_DAG_PATH, registryPath = DEFAULT_REGISTRY_PATH, updateRegistry = true } = {}) {
  const content = renderPolicyDag();
  const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');

  fs.mkdirSync(path.dirname(dagPath), { recursive: true });
  fs.writeFileSync(dagPath, content, 'utf8');

  if (updateRegistry) {
    let reg = {
      dslVersion: '2.0.0',
      dagFile: 'devdocs/ui-dsl/policy/entry.dag',
      dagSha256: sha256,
      screens: [],
    };
    if (fs.existsSync(registryPath)) {
      reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      reg.dagSha256 = sha256;
    }
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    fs.writeFileSync(registryPath, `${JSON.stringify(reg, null, 2)}\n`, 'utf8');
  }

  return { dagPath, sha256, byteLength: Buffer.byteLength(content, 'utf8') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const res = exportPolicyDag();
  process.stdout.write(`Exported ${res.dagPath} (${res.byteLength} bytes, sha256:${res.sha256})\n`);
}
