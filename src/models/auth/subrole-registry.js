/**
 * Canonical Backend Subrole Registry (`src/models/auth/subrole-registry.js`, ADR-0035)
 *
 * Single source of truth for Entry.ERP's Subrole-First Permission Architecture:
 * - Deterministically builds all 157 finite DAG-closed Resource Subroles across all
 *   13 modules and 30 resource groups directly from `CAPABILITY_REGISTRY`,
 *   `getDirectPrerequisites()`, and `buildSodEdges()`.
 * - Enforces the Zero Free-Standing Capabilities invariant (`validateSubroleRegistry()`):
 *   every capability in `CAPABILITY_REGISTRY` MUST be owned by at least one registered
 *   Subrole, every `requiresSubroles` edge MUST resolve cleanly, and the subrole
 *   prerequisite graph MUST be strictly acyclic.
 * - Compiles canonical subrole keys <-> DAG-closed capability sets and projects
 *   subrole-native SoD conflicts (`evaluateSubroleSod()`).
 */

import {
  CAPABILITY_REGISTRY,
  buildSodEdges,
  evaluateCapabilitySod,
  getDirectPrerequisites,
} from './permission-graph.js';
import { MODULE_ROLE_CATALOG } from '../erp/sod-conflict-matrix.js';

export const MODULE_SORT_ORDER = Object.freeze([
  'books',
  'treasury',
  'receivables',
  'payables',
  'payroll',
  'tax',
  'stock',
  'projects',
  'assets',
  'leases',
  'loans',
  'investments',
  'settings',
]);

export const ACTION_SORT_ORDER = Object.freeze([
  'lookup',
  'read',
  'read_policy',
  'create',
  'edit',
  'draft',
  'acknowledge_warning',
  'prepare_exception',
  'approve',
  'approve_override',
  'release',
  'void',
  'manage',
  'manage_policy',
]);

const ACTION_LABELS = Object.freeze({
  lookup: 'Look up',
  read: 'View',
  read_policy: 'View policy',
  create: 'Create',
  edit: 'Edit',
  draft: 'Draft',
  acknowledge_warning: 'Acknowledge warning',
  prepare_exception: 'Prepare exception',
  approve: 'Approve',
  approve_override: 'Approve override',
  release: 'Release',
  void: 'Void / Reverse',
  manage: 'Manage',
  manage_policy: 'Manage policy',
});

const RESOURCE_LABELS = Object.freeze({
  account: 'Accounts',
  tax_code: 'Tax Codes',
  journal: 'Journals',
  period: 'Accounting Periods',
  contract: 'Lease Contracts',
  facility: 'Loan Facilities',
  item: 'Inventory Items',
  location: 'Locations',
  movement: 'Stock Movements',
  outbox: 'Stock Outbox Events',
  remittance: 'Treasury Remittance Events',
  employee: 'Employees',
  run: 'Pay Runs',
  transfer: 'Bank Transfers',
  statement: 'Bank Statements',
  customer: 'Customers',
  invoice: 'Customer Invoices',
  receipt: 'Customer Receipts',
  credit_limit: 'Credit Limits',
  supplier: 'Suppliers',
  bill: 'Supplier Bills',
  batch: 'Payment Batches',
  return: 'Tax / BAS Returns',
  asset: 'Fixed Assets',
  project: 'Projects',
  entry: 'Project Entries',
  security: 'Securities',
  trade: 'Investment Trades',
  iam: 'Users & Access',
  dag: 'Permission Graph',
});

const RESOURCE_SINGULAR_LABELS = Object.freeze({
  account: 'Account',
  tax_code: 'Tax Code',
  journal: 'Journal',
  period: 'Period Close',
  contract: 'Lease Contract',
  facility: 'Loan Facility',
  item: 'Inventory Item',
  location: 'Location',
  movement: 'Stock Movement',
  outbox: 'Stock Outbox Event',
  remittance: 'Treasury Remittance Event',
  employee: 'Employee',
  run: 'Pay Run',
  transfer: 'Bank Transfer',
  statement: 'Bank Statement',
  customer: 'Customer',
  invoice: 'Customer Invoice',
  receipt: 'Customer Receipt',
  credit_limit: 'Credit Limit',
  supplier: 'Supplier',
  bill: 'Supplier Bill',
  batch: 'Payment Batch',
  return: 'Tax Return',
  asset: 'Fixed Asset',
  project: 'Project',
  entry: 'Project Entry',
  security: 'Security',
  trade: 'Investment Trade',
  iam: 'Access',
  dag: 'Permission Graph',
});

const CREDIT_LIMIT_SUBROLE_META = Object.freeze({
  '': { slug: 'none', label: 'No Access' },
  read_policy: { slug: 'policy_viewer', label: 'Credit Policy Viewer' },
  'read_policy|manage_policy': { slug: 'policy_administrator', label: 'Credit Policy Administrator' },
  'read_policy|acknowledge_warning': { slug: 'warning_acknowledger', label: 'Credit Warning Acknowledger' },
  'read_policy|prepare_exception': { slug: 'exception_preparer', label: 'Credit Exception Preparer' },
  'read_policy|acknowledge_warning|prepare_exception': { slug: 'warning_exception_preparer', label: 'Credit Warning & Exception Preparer' },
  'read_policy|approve_override': { slug: 'override_approver', label: 'Credit Override Approver' },
  'read_policy|acknowledge_warning|manage_policy': { slug: 'policy_admin_warning_sod', label: 'Credit Policy Admin + Warning Acknowledger (SoD)' },
  'read_policy|prepare_exception|manage_policy': { slug: 'policy_admin_exception_sod', label: 'Credit Policy Admin + Exception Preparer (SoD)' },
  'read_policy|acknowledge_warning|prepare_exception|manage_policy': { slug: 'policy_admin_warning_exception_sod', label: 'Credit Policy Admin + Warning & Exception Preparer (SoD)' },
  'read_policy|approve_override|manage_policy': { slug: 'policy_admin_override_sod', label: 'Credit Policy Admin + Override Approver (SoD)' },
  'read_policy|acknowledge_warning|approve_override': { slug: 'warning_self_overrider_sod', label: 'Credit Warning Self-Overrider (SoD)' },
  'read_policy|prepare_exception|approve_override': { slug: 'exception_self_approver_sod', label: 'Credit Exception Self-Approver (SoD)' },
  'read_policy|acknowledge_warning|prepare_exception|approve_override': { slug: 'warning_exception_override_sod', label: 'Credit Warning, Exception & Override Operator (SoD)' },
  'read_policy|acknowledge_warning|approve_override|manage_policy': { slug: 'policy_admin_warning_override_sod', label: 'Credit Policy Admin + Warning Self-Overrider (SoD)' },
  'read_policy|prepare_exception|approve_override|manage_policy': { slug: 'policy_admin_exception_override_sod', label: 'Credit Policy Admin + Exception Self-Approver (SoD)' },
  'read_policy|acknowledge_warning|prepare_exception|approve_override|manage_policy': { slug: 'full_operator_sod', label: 'Credit Limit Full Operator (SoD)' },
});

function titleCase(token) {
  return String(token || '')
    .split('_')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

export function sortActions(actions) {
  return [...actions].sort((a, b) => {
    const ia = ACTION_SORT_ORDER.indexOf(a);
    const ib = ACTION_SORT_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

const OUTBOX_RESOURCE_LABELS = Object.freeze({
  assets: Object.freeze({ plural: 'Asset Outbox Events', singular: 'Asset Outbox Event' }),
  investments: Object.freeze({ plural: 'Investment Outbox Events', singular: 'Investment Outbox Event' }),
  projects: Object.freeze({ plural: 'Project Outbox Events', singular: 'Project Outbox Event' }),
  payables: Object.freeze({ plural: 'Payables Outbox Events', singular: 'Payables Outbox Event' }),
  receivables: Object.freeze({ plural: 'Receivables Outbox Events', singular: 'Receivables Outbox Event' }),
  treasury: Object.freeze({ plural: 'Treasury Outbox Events', singular: 'Treasury Outbox Event' }),
});

export function formatResourceLabel(resource, modKey = '') {
  if (modKey === 'treasury' && resource === 'account') return 'Bank Accounts';
  if (resource === 'outbox' && OUTBOX_RESOURCE_LABELS[modKey]) return OUTBOX_RESOURCE_LABELS[modKey].plural;
  return RESOURCE_LABELS[resource] || titleCase(resource);
}

function formatSingularResourceLabel(resource, modKey = '') {
  if (modKey === 'treasury' && resource === 'account') return 'Bank Account';
  if (resource === 'outbox' && OUTBOX_RESOURCE_LABELS[modKey]) return OUTBOX_RESOURCE_LABELS[modKey].singular;
  return RESOURCE_SINGULAR_LABELS[resource] || titleCase(resource);
}

function formatActionLabel(action) {
  return ACTION_LABELS[action] || titleCase(action);
}

function deriveSubroleMeta(modKey, resource, sortedActions, hasIntraSod) {
  const sig = sortedActions.join('|');
  if (!sig) return { slug: 'none', label: 'No Access' };
  if (modKey === 'receivables' && resource === 'credit_limit' && CREDIT_LIMIT_SUBROLE_META[sig]) {
    return CREDIT_LIMIT_SUBROLE_META[sig];
  }
  if (modKey === 'books' && resource === 'account' && sig === 'lookup|read|manage') {
    return { slug: 'administrator', label: 'Chart of Accounts Administrator' };
  }
  if (modKey === 'books' && resource === 'period' && sig === 'manage') {
    return { slug: 'administrator', label: 'Period Close Administrator' };
  }
  if (modKey === 'treasury' && resource === 'statement' && sig === 'lookup|read|manage') {
    return { slug: 'reconciler', label: 'Bank Statement Reconciler' };
  }
  if (modKey === 'payroll' && resource === 'employee' && sig === 'lookup|read|manage') {
    return { slug: 'administrator', label: 'Employee Payroll Administrator' };
  }
  if (modKey === 'settings' && resource === 'dag' && sig === 'read') {
    return { slug: 'auditor', label: 'Permission Graph Auditor' };
  }

  const singular = formatSingularResourceLabel(resource, modKey);
  if (sig === 'lookup') return { slug: 'lookup', label: `${singular} Lookup` };
  if (sig === 'lookup|read' || sig === 'read') return { slug: 'viewer', label: `${singular} Viewer` };
  if (sig === 'lookup|read|manage' || sig === 'read|manage') return { slug: 'administrator', label: `${singular} Administrator` };
  if (sig === 'lookup|read|create') {
    const isRec = resource === 'receipt' || resource === 'movement';
    return { slug: isRec ? 'recorder' : 'preparer', label: `${singular} ${isRec ? 'Recorder' : 'Preparer'}` };
  }
  if (sig === 'lookup|read|create|edit') return { slug: 'preparer_editor', label: `${singular} Preparer & Editor` };
  if (sig === 'lookup|read|draft') return { slug: 'drafter', label: `${singular} Drafter` };
  if (sig === 'lookup|read|approve') return { slug: 'approver', label: `${singular} Approver` };
  if (sig === 'lookup|read|release') return { slug: 'releaser', label: `${singular} Releaser` };
  if (sig === 'lookup|read|void') return { slug: 'reverser', label: `${singular} Reverser` };
  if (sig === 'lookup|read|approve|void') return { slug: 'approver_reverser', label: `${singular} Approver & Reverser` };
  if (sig === 'lookup|read|create|approve') return { slug: 'self_approver_sod', label: `${singular} Self-Approver (SoD)` };
  if (sig === 'lookup|read|create|void') return { slug: 'self_reverser_sod', label: `${singular} Self-Reverser (SoD)` };
  if (sig === 'lookup|read|create|release' || sig === 'lookup|read|draft|release') {
    return { slug: 'self_releaser_sod', label: `${singular} Self-Releaser (SoD)` };
  }
  if (sig === 'lookup|read|create|edit|approve' || sig === 'lookup|read|create|approve|void') {
    return { slug: 'full_operator_sod', label: `${singular} Full Operator (SoD)` };
  }
  const fallbackSlug = sortedActions.join('_') + (hasIntraSod ? '_sod' : '');
  return {
    slug: fallbackSlug,
    label: `${singular} (${sortedActions.map(formatActionLabel).join(', ')})${hasIntraSod ? ' (SoD)' : ''}`,
  };
}

function getModuleLabel(modKey) {
  if (modKey === 'settings') return 'Settings / IAM';
  return MODULE_ROLE_CATALOG[modKey]?.label || titleCase(modKey);
}

function buildCanonicalSubroles() {
  const sodEdges = buildSodEdges();
  const byModRes = new Map();

  for (const cap of Object.values(CAPABILITY_REGISTRY)) {
    const modRes = `${cap.module}:${cap.resource}`;
    if (!byModRes.has(modRes)) {
      byModRes.set(modRes, { module: cap.module, resource: cap.resource, caps: [] });
    }
    byModRes.get(modRes).caps.push({ ...cap, prereqs: getDirectPrerequisites(cap.key) });
  }

  const registry = {};
  const byResource = new Map(); // `${mod}:${res}` -> subrole[]
  const minSubroleForCapability = new Map(); // capKey -> smallest subrole key containing capKey

  for (const [modRes, { module: modKey, resource, caps }] of byModRes.entries()) {
    const keyIndex = new Map(caps.map((c, i) => [c.key, i]));
    const intraMasks = caps.map((c) => {
      let mask = 0;
      for (const p of c.prereqs) {
        if (keyIndex.has(p)) mask |= 1 << keyIndex.get(p);
      }
      return mask;
    });
    const intraSodEdges = sodEdges.filter((e) => keyIndex.has(e.a) && keyIndex.has(e.b));
    const list = [];

    for (let mask = 0; mask < (1 << caps.length); mask += 1) {
      let ok = true;
      for (let i = 0; i < caps.length; i += 1) {
        if ((mask & (1 << i)) !== 0 && (mask & intraMasks[i]) !== intraMasks[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      const selectedCaps = caps.filter((_, i) => (mask & (1 << i)) !== 0);
      const capKeys = selectedCaps.map((c) => c.key).sort();
      const capSet = new Set(capKeys);
      const sortedActions = sortActions(selectedCaps.map((c) => c.action));
      const extPrereqCaps = [
        ...new Set(selectedCaps.flatMap((c) => c.prereqs.filter((p) => !keyIndex.has(p)))),
      ].sort();
      const intraConflicts = intraSodEdges.filter((e) => capSet.has(e.a) && capSet.has(e.b));
      const hasIntraSod = intraConflicts.length > 0;
      const { slug, label } = deriveSubroleMeta(modKey, resource, sortedActions, hasIntraSod);
      const key = `${modKey}:${resource}:${slug}`;

      const entry = {
        key,
        slug,
        label,
        module: modKey,
        moduleLabel: getModuleLabel(modKey),
        resource,
        resourceLabel: formatResourceLabel(resource, modKey),
        actions: Object.freeze(sortedActions),
        capabilities: Object.freeze(capKeys),
        extPrereqCaps: Object.freeze(extPrereqCaps),
        requiresSubroles: [],
        hasIntraSod,
        intraConflicts: Object.freeze(intraConflicts),
        isAdminPlane: modKey === 'settings',
      };
      list.push(entry);
    }

    list.sort((a, b) => {
      if (a.capabilities.length === 0) return -1;
      if (b.capabilities.length === 0) return 1;
      if (a.hasIntraSod !== b.hasIntraSod) return a.hasIntraSod ? 1 : -1;
      if (a.capabilities.length !== b.capabilities.length) return a.capabilities.length - b.capabilities.length;
      return a.label.localeCompare(b.label);
    });

    // Map each capability to its minimal (smallest SoD-clean) owning subrole
    for (const cap of caps) {
      const candidates = list.filter((sr) => sr.capabilities.includes(cap.key));
      candidates.sort((a, b) => {
        if (a.hasIntraSod !== b.hasIntraSod) return a.hasIntraSod ? 1 : -1;
        return a.capabilities.length - b.capabilities.length;
      });
      if (candidates[0]) minSubroleForCapability.set(cap.key, candidates[0].key);
    }

    byResource.set(modRes, list);
  }

  // Second pass: resolve `requiresSubroles` from `extPrereqCaps` and freeze
  for (const list of byResource.values()) {
    for (const sr of list) {
      const reqSubroles = [
        ...new Set(sr.extPrereqCaps.map((capKey) => minSubroleForCapability.get(capKey)).filter(Boolean)),
      ].sort();
      sr.requiresSubroles = Object.freeze(reqSubroles);
      registry[sr.key] = Object.freeze(sr);
    }
  }

  // Build module-grouped catalog in canonical MODULE_SORT_ORDER
  const byModule = new Map();
  for (const [modRes, list] of byResource.entries()) {
    const [modKey, resource] = modRes.split(':');
    if (!byModule.has(modKey)) byModule.set(modKey, []);
    byModule.get(modKey).push({
      resource,
      resourceLabel: formatResourceLabel(resource, modKey),
      subroles: Object.freeze(list.map((sr) => registry[sr.key])),
    });
  }

  // Topological sort of resources inside each module
  const catalog = [...byModule.entries()]
    .sort((a, b) => {
      const ia = MODULE_SORT_ORDER.indexOf(a[0]);
      const ib = MODULE_SORT_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    })
    .map(([modKey, resourceGroups]) => {
      const resSet = new Set(resourceGroups.map((g) => g.resource));
      const deps = new Map(resourceGroups.map((g) => [g.resource, new Set()]));
      const dependents = new Map(resourceGroups.map((g) => [g.resource, new Set()]));
      for (const g of resourceGroups) {
        for (const sr of g.subroles) {
          for (const reqKey of sr.requiresSubroles) {
            const req = registry[reqKey];
            if (req && req.module === modKey && req.resource !== g.resource && resSet.has(req.resource)) {
              deps.get(g.resource).add(req.resource);
              dependents.get(req.resource).add(g.resource);
            }
          }
        }
      }
      const byResName = new Map(resourceGroups.map((g) => [g.resource, g]));
      const inDeg = new Map(resourceGroups.map((g) => [g.resource, deps.get(g.resource).size]));
      const ready = resourceGroups
        .filter((g) => inDeg.get(g.resource) === 0)
        .map((g) => g.resource)
        .sort((a, b) => byResName.get(a).resourceLabel.localeCompare(byResName.get(b).resourceLabel));
      const ordered = [];
      while (ready.length > 0) {
        const cur = ready.shift();
        ordered.push(byResName.get(cur));
        const nextReady = [];
        for (const dep of dependents.get(cur) || []) {
          const n = inDeg.get(dep) - 1;
          inDeg.set(dep, n);
          if (n === 0) nextReady.push(dep);
        }
        if (nextReady.length > 0) {
          ready.push(...nextReady);
          ready.sort((a, b) => byResName.get(a).resourceLabel.localeCompare(byResName.get(b).resourceLabel));
        }
      }
      if (ordered.length < resourceGroups.length) {
        for (const g of resourceGroups) {
          if (!ordered.includes(g)) ordered.push(g);
        }
      }
      return Object.freeze({
        module: modKey,
        label: getModuleLabel(modKey),
        resources: Object.freeze(ordered.map((g) => Object.freeze(g))),
      });
    });

  return {
    registry: Object.freeze(registry),
    catalog: Object.freeze(catalog),
    minSubroleForCapability: Object.freeze(Object.fromEntries(minSubroleForCapability.entries())),
  };
}

const BUILT = buildCanonicalSubroles();
export const SUBROLE_REGISTRY = BUILT.registry;
export const SUBROLE_CATALOG = BUILT.catalog;
export const MIN_SUBROLE_FOR_CAPABILITY = BUILT.minSubroleForCapability;

/**
 * Given a list of capability keys, resolves the canonical active Subrole key for
 * every `(module, resource)` touched.
 */
export function resolveSubrolesFromCapabilities(capabilities = []) {
  const byModRes = new Map();
  for (const capKey of capabilities || []) {
    const meta = CAPABILITY_REGISTRY[capKey];
    if (!meta) continue;
    const modRes = `${meta.module}:${meta.resource}`;
    if (!byModRes.has(modRes)) byModRes.set(modRes, { mod: meta.module, res: meta.resource, actions: [] });
    byModRes.get(modRes).actions.push(meta.action);
  }

  const subroleKeys = [];
  for (const { mod, res, actions } of byModRes.values()) {
    const sortedActs = sortActions([...new Set(actions)]);
    const sig = sortedActs.join('|');
    const match = Object.values(SUBROLE_REGISTRY).find(
      (sr) => sr.module === mod && sr.resource === res && sr.actions.join('|') === sig
    );
    if (match && match.capabilities.length > 0) {
      subroleKeys.push(match.key);
    }
  }
  return subroleKeys.sort();
}

/**
 * Compiles canonical Subrole keys into a sorted, deduplicated capability list,
 * enforcing fail-closed validation:
 * - Unknown subrole keys -> INVALID_SUBROLE
 * - Admin-plane (`settings:*`) subroles on operational roles -> INVALID_SUBROLE
 * - Missing cross-row / cross-module prerequisite subroles -> MISSING_SUBROLE_PREREQUISITES
 */
export function compileSubrolesToCapabilities(subroleKeys = [], { allowAdminPlane = false } = {}) {
  if (!Array.isArray(subroleKeys)) {
    const err = new Error('subroles must be an array of canonical subrole keys.');
    err.status = 400;
    err.code = 'INVALID_SUBROLE';
    throw err;
  }

  const activeSubroles = [];
  const capSet = new Set();
  const seenResources = new Map();

  for (const raw of subroleKeys) {
    const key = String(raw || '').trim();
    const sr = SUBROLE_REGISTRY[key];
    if (!sr) {
      const err = new Error(`Unknown subrole "${key}".`);
      err.status = 400;
      err.code = 'INVALID_SUBROLE';
      throw err;
    }
    if (!allowAdminPlane && sr.isAdminPlane) {
      const err = new Error(`Admin-plane subrole "${key}" cannot be assigned to an operational role.`);
      err.status = 400;
      err.code = 'INVALID_SUBROLE';
      throw err;
    }
    if (sr.capabilities.length === 0) continue; // ignore `:none`
    const modRes = `${sr.module}:${sr.resource}`;
    if (seenResources.has(modRes) && seenResources.get(modRes) !== key) {
      const err = new Error(
        `Conflicting subroles "${seenResources.get(modRes)}" and "${key}" both target resource "${modRes}".`
      );
      err.status = 400;
      err.code = 'DUPLICATE_RESOURCE_SUBROLE';
      throw err;
    }
    seenResources.set(modRes, key);
    activeSubroles.push(sr);
    for (const c of sr.capabilities) capSet.add(c);
  }

  // Verify every cross-row / cross-module prerequisite capability is satisfied
  const missing = [];
  for (const sr of activeSubroles) {
    const missingPrereqSubroles = [];
    for (const reqCap of sr.extPrereqCaps) {
      if (!capSet.has(reqCap)) {
        const reqSubroleKey = MIN_SUBROLE_FOR_CAPABILITY[reqCap] || reqCap;
        if (!missingPrereqSubroles.includes(reqSubroleKey)) {
          missingPrereqSubroles.push(reqSubroleKey);
        }
      }
    }
    if (missingPrereqSubroles.length > 0) {
      missing.push({ subrole: sr.key, missingPrerequisites: missingPrereqSubroles });
    }
  }

  if (missing.length > 0) {
    const summary = missing
      .map((m) => `${m.subrole} requires ${m.missingPrerequisites.join(', ')}`)
      .join('; ');
    const err = new Error(`Missing required prerequisite subrole(s): ${summary}.`);
    err.status = 400;
    err.code = 'MISSING_SUBROLE_PREREQUISITES';
    err.details = { missing };
    throw err;
  }

  return {
    subroles: activeSubroles.map((sr) => sr.key).sort(),
    capabilities: [...capSet].sort(),
  };
}

/**
 * Evaluates capability-level SoD and projects conflicts into clean Subrole-level
 * conflict records (`scope`, `subroles`, `reason`, `permissionPairs`).
 */
export function evaluateSubroleSod(capabilities = [], { governanceMode = 'DUAL_DUTY_MAKER_CHECKER' } = {}) {
  const sod = evaluateCapabilitySod(capabilities, { governanceMode });
  const activeSubroles = resolveSubrolesFromCapabilities(sod.closure);
  const subroleByModRes = new Map();
  for (const srKey of activeSubroles) {
    const sr = SUBROLE_REGISTRY[srKey];
    if (sr) subroleByModRes.set(`${sr.module}:${sr.resource}`, sr);
  }

  const grouped = new Map();
  for (const c of sod.conflicts) {
    const [mA = '', rA = ''] = String(c.a || '').split(':');
    const [mB = '', rB = ''] = String(c.b || '').split(':');
    const srA = subroleByModRes.get(`${mA}:${rA}`);
    const srB = subroleByModRes.get(`${mB}:${rB}`);
    const sameMod = Boolean(mA && mA === mB);
    const scope = sameMod ? getModuleLabel(mA) : 'Cross-Module';
    const keyA = srA ? srA.key : `${mA}:${rA}`;
    const keyB = srB ? srB.key : `${mB}:${rB}`;
    const pairKey = keyA <= keyB ? `${scope}|${keyA}|${keyB}` : `${scope}|${keyB}|${keyA}`;

    if (!grouped.has(pairKey)) {
      const subroles = keyA === keyB
        ? [{ key: keyA, label: srA?.label || formatResourceLabel(rA, mA), module: mA }]
        : [
            { key: keyA, label: srA?.label || formatResourceLabel(rA, mA), module: mA },
            { key: keyB, label: srB?.label || formatResourceLabel(rB, mB), module: mB },
          ].sort((x, y) => x.label.localeCompare(y.label));
      grouped.set(pairKey, {
        scope,
        subroles,
        reasons: new Set(),
        permissionPairs: new Set(),
      });
    }
    const entry = grouped.get(pairKey);
    const rawReason = String(c.reason || '').trim();
    let reason = rawReason;
    if (/create\/submit \(Maker\) and approve \(Checker\)/i.test(rawReason)) reason = 'Maker + Checker';
    else if (/create\/submit \(Maker\) and release payments \(Releaser\)/i.test(rawReason)) reason = 'Maker + Releaser';
    else if (/approve \(Checker\) and release payments \(Releaser\)/i.test(rawReason)) reason = 'Checker + Releaser';
    else reason = rawReason.replace(/^Separation of Duties:\s*/i, '').replace(/^this account can both\s+/i, 'Can both ').replace(/\.$/, '');
    entry.reasons.add(reason);
    entry.permissionPairs.add(`${c.a} ↔ ${c.b}`);
  }

  const subroleConflicts = [...grouped.values()].map((e) => ({
    scope: e.scope,
    subroles: e.subroles,
    reasons: [...e.reasons],
    permissionPairs: [...e.permissionPairs],
  }));

  return {
    ...sod,
    subroles: activeSubroles,
    subroleConflicts,
  };
}

/**
 * CI Invariant Verifier (ADR-0035):
 * 1. Every capability in `CAPABILITY_REGISTRY` is owned by at least one registered Subrole (zero orphan capabilities).
 * 2. Every `requiresSubroles` reference resolves to an existing Subrole key.
 * 3. The Subrole prerequisite graph is strictly acyclic (Kahn's algorithm).
 */
export function validateSubroleRegistry() {
  const errors = [];
  const coveredCaps = new Set();

  for (const sr of Object.values(SUBROLE_REGISTRY)) {
    for (const c of sr.capabilities) {
      if (!CAPABILITY_REGISTRY[c]) {
        errors.push(`Subrole "${sr.key}" references unknown capability "${c}".`);
      }
      coveredCaps.add(c);
    }
    for (const req of sr.requiresSubroles) {
      if (!SUBROLE_REGISTRY[req]) {
        errors.push(`Subrole "${sr.key}" has dangling requiresSubroles reference "${req}".`);
      } else if (SUBROLE_REGISTRY[req].module !== sr.module) {
        errors.push(
          `Subrole "${sr.key}" has cross-module prerequisite "${req}" violating ADR-0036 module-scoped permission isolation.`
        );
      }
    }
  }

  for (const capKey of Object.keys(CAPABILITY_REGISTRY)) {
    if (!coveredCaps.has(capKey)) {
      errors.push(`Orphan free-standing capability "${capKey}" is not owned by any Subrole.`);
    }
  }

  // Kahn acyclicity check on Subrole requiresSubroles graph
  const keys = Object.keys(SUBROLE_REGISTRY);
  const inDeg = new Map(keys.map((k) => [k, 0]));
  const adj = new Map(keys.map((k) => [k, []]));
  for (const sr of Object.values(SUBROLE_REGISTRY)) {
    for (const req of sr.requiresSubroles) {
      if (adj.has(req)) {
        adj.get(req).push(sr.key);
        inDeg.set(sr.key, (inDeg.get(sr.key) || 0) + 1);
      }
    }
  }
  const queue = keys.filter((k) => inDeg.get(k) === 0);
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift();
    visited += 1;
    for (const next of adj.get(cur) || []) {
      const deg = inDeg.get(next) - 1;
      inDeg.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  if (visited !== keys.length) {
    errors.push(`Cycle detected in Subrole requiresSubroles graph (${visited}/${keys.length} visited).`);
  }

  return {
    ok: errors.length === 0,
    subroleCount: keys.length,
    activeSubroleCount: keys.filter((k) => SUBROLE_REGISTRY[k].capabilities.length > 0).length,
    coveredCapabilityCount: coveredCaps.size,
    errors,
  };
}
