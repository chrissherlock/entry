/**
 * Native v2 Roles & Custom Capability Sets Manager (Admin Duty Only)
 * (`packages/shared-ui/v2-roles-manager.js`)
 *
 * Mounted inside Administration -> People & Access -> Roles & Permissions (`#settings:people`).
 * Displays:
 *   1. Custom Capability-Composed Roles (CRUD + live DAG prerequisite expansion + live SoD preview)
 *   2. Built-in Role Templates (`JOB_ROLE_TEMPLATES`) with expandable DAG capabilities
 *   3. Module Domain Roles (`MODULE_ROLE_CATALOG`) with exact resolved capabilities
 *
 * Pure ES module, zero inline event handlers, strict CSP compliance.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) return null;
  return res.json();
}

function computeClientClosure(selectedKeys, prereqMap) {
  const result = new Set(selectedKeys);
  const queue = [...selectedKeys];
  while (queue.length > 0) {
    const cur = queue.shift();
    const deps = prereqMap.get(cur) || [];
    for (const dep of deps) {
      if (!result.has(dep)) {
        result.add(dep);
        queue.push(dep);
      }
    }
  }
  return [...result].sort();
}

function computeClientSodConflicts(effectiveCaps, sodEdges) {
  const set = new Set(effectiveCaps);
  const conflicts = [];
  const seen = new Set();
  for (const edge of sodEdges || []) {
    if (set.has(edge.a) && set.has(edge.b)) {
      const key = `${edge.a}|${edge.b}|${edge.reason || ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        conflicts.push(edge);
      }
    }
  }
  return conflicts;
}

function titleCase(token) {
  return String(token || '')
    .split('_')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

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

function formatResourceLabel(resource, modKey = '') {
  if (modKey === 'treasury' && resource === 'account') return 'Bank Accounts';
  return RESOURCE_LABELS[resource] || titleCase(resource);
}

function formatActionLabel(action) {
  return ACTION_LABELS[action] || titleCase(action);
}

function formatCapabilityLabel(capKey, currentModKey = '', moduleLabelMap = null) {
  const [modKey = '', resource = '', action = ''] = String(capKey || '').split(':');
  if (!resource || !action) return String(capKey || '');
  const base = `${formatActionLabel(action)} ${formatResourceLabel(resource, modKey)}`;
  if (currentModKey && modKey && modKey !== currentModKey) {
    const modName = moduleLabelMap?.get(modKey) || titleCase(modKey);
    return `${modName}: ${base}`;
  }
  return base;
}

const MODULE_SORT_ORDER = Object.freeze([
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

function moduleOrderIndex(modKey) {
  const idx = MODULE_SORT_ORDER.indexOf(modKey);
  return idx === -1 ? MODULE_SORT_ORDER.length : idx;
}

function compareModuleKeys(a, b, moduleLabelMap = null) {
  const ia = moduleOrderIndex(a);
  const ib = moduleOrderIndex(b);
  if (ia !== ib) return ia - ib;
  const la = moduleLabelMap?.get(a) || a;
  const lb = moduleLabelMap?.get(b) || b;
  return la.localeCompare(lb);
}

const ACTION_SORT_ORDER = Object.freeze([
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

function sortActions(actions) {
  return [...actions].sort((a, b) => {
    const ia = ACTION_SORT_ORDER.indexOf(a);
    const ib = ACTION_SORT_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

function parseSodConflictSummary(conflict, moduleLabelMap) {
  const rawReason = String(conflict.reason || '').trim();
  const modA = String(conflict.a || '').split(':')[0];
  const modB = String(conflict.b || '').split(':')[0];
  const sameModule = Boolean(modA && modA === modB);
  const scope = sameModule
    ? (moduleLabelMap.get(modA) || titleCase(modA))
    : 'Cross-Module';

  let conflictType = rawReason;
  if (/create\/submit \(Maker\) and approve \(Checker\)/i.test(rawReason)) {
    conflictType = 'Maker + Checker';
  } else if (/create\/submit \(Maker\) and release payments \(Releaser\)/i.test(rawReason)) {
    conflictType = 'Maker + Releaser';
  } else if (/approve \(Checker\) and release payments \(Releaser\)/i.test(rawReason)) {
    conflictType = 'Checker + Releaser';
  } else {
    conflictType = rawReason
      .replace(/^Separation of Duties:\s*/i, '')
      .replace(/^this account can both\s+/i, 'Can both ')
      .replace(/\.$/, '');
  }

  return { scope, conflictType };
}

function buildActiveSubroleMap(capabilities, sodConflicts) {
  const byModRes = new Map();
  for (const capKey of capabilities || []) {
    const [mod = '', res = '', act = ''] = String(capKey || '').split(':');
    if (!mod || !res || !act) continue;
    const k = `${mod}:${res}`;
    if (!byModRes.has(k)) byModRes.set(k, { mod, res, actions: [] });
    byModRes.get(k).actions.push(act);
  }
  const result = new Map();
  for (const [k, { mod, res, actions }] of byModRes.entries()) {
    const sortedActs = sortActions(actions);
    const hasIntraSod = (sodConflicts || []).some((c) => {
      const [mA, rA] = String(c.a || '').split(':');
      const [mB, rB] = String(c.b || '').split(':');
      return mA === mod && rA === res && mB === mod && rB === res;
    });
    result.set(k, nameResourceSubrole(mod, res, sortedActs, hasIntraSod));
  }
  return result;
}

function formatConflictSubroleLabel(conflict, activeSubroleMap, moduleLabelMap, currentModKey = '') {
  const [mA = '', rA = ''] = String(conflict.a || '').split(':');
  const [mB = '', rB = ''] = String(conflict.b || '').split(':');
  const keyA = `${mA}:${rA}`;
  const keyB = `${mB}:${rB}`;
  const rawNameA = activeSubroleMap.get(keyA) || formatResourceLabel(rA, mA);
  const rawNameB = activeSubroleMap.get(keyB) || formatResourceLabel(rB, mB);
  const isCrossModule = Boolean(mA && mB && mA !== mB);

  const labelA = (isCrossModule || (currentModKey && mA !== currentModKey))
    ? `${moduleLabelMap.get(mA) || titleCase(mA)}: ${rawNameA}`
    : rawNameA;
  const labelB = (isCrossModule || (currentModKey && mB !== currentModKey))
    ? `${moduleLabelMap.get(mB) || titleCase(mB)}: ${rawNameB}`
    : rawNameB;

  if (keyA === keyB) {
    return { pairKey: keyA, label: labelA, sameSubrole: true };
  }
  const sorted = [
    { key: keyA, label: labelA },
    { key: keyB, label: labelB },
  ].sort((x, y) => x.label.localeCompare(y.label));
  return {
    pairKey: `${sorted[0].key}|${sorted[1].key}`,
    label: `${sorted[0].label} ↔ ${sorted[1].label}`,
    sameSubrole: false,
  };
}

function renderSodConflictsPanel(sodConflicts, moduleLabelMap, { defaultOpen = false, capabilities = [] } = {}) {
  if (!Array.isArray(sodConflicts) || sodConflicts.length === 0) return '';

  const activeSubroleMap = buildActiveSubroleMap(capabilities, sodConflicts);

  // Group by scope -> conflicting subrole (or subrole pair) -> { reasons, permissionPairs }
  const byScope = new Map();
  let uniqueSubroleConflictCount = 0;
  for (const c of sodConflicts) {
    const { scope, conflictType } = parseSodConflictSummary(c, moduleLabelMap);
    const { pairKey, label, sameSubrole } = formatConflictSubroleLabel(c, activeSubroleMap, moduleLabelMap);
    if (!byScope.has(scope)) byScope.set(scope, new Map());
    const subroleMap = byScope.get(scope);
    if (!subroleMap.has(pairKey)) {
      subroleMap.set(pairKey, { label, sameSubrole, reasons: new Set(), permPairs: new Set() });
      uniqueSubroleConflictCount += 1;
    }
    const entry = subroleMap.get(pairKey);
    entry.reasons.add(conflictType);
    if (c.a && c.b) {
      entry.permPairs.add(`${formatCapabilityLabel(c.a)} ↔ ${formatCapabilityLabel(c.b)}`);
    }
  }

  const labelToModKey = new Map();
  for (const [k, v] of (moduleLabelMap || new Map()).entries()) labelToModKey.set(v, k);

  const sortedScopes = [...byScope.entries()].sort((a, b) => {
    if (a[0] === 'Cross-Module') return 1;
    if (b[0] === 'Cross-Module') return -1;
    const modA = labelToModKey.get(a[0]) || a[0].toLowerCase();
    const modB = labelToModKey.get(b[0]) || b[0].toLowerCase();
    return compareModuleKeys(modA, modB, moduleLabelMap);
  });

  const rowsHtml = sortedScopes
    .map(([scope, subroleMap], scopeIdx) => {
      const entries = [...subroleMap.values()];
      return entries
        .map((entry, idx) => {
          const isFirst = idx === 0;
          const borderTop = isFirst && scopeIdx > 0
            ? 'border-top:1px solid var(--ux-border-strong);'
            : 'border-top:1px solid var(--ux-border);';
          const reasonText = [...entry.reasons].join(' · ');
          const pairs = [...entry.permPairs];
          const detailHtml = pairs.length > 0
            ? `<details style="margin-top:4px;">
                <summary style="cursor:pointer;font-size:11px;color:var(--ux-text-secondary);user-select:none;">Permission details (${esc(pairs.length)})</summary>
                <div style="margin-top:3px;padding-left:10px;border-left:2px solid var(--ux-border);color:var(--ux-text-secondary);font-size:11px;">
                  ${pairs.map((p) => `<div style="padding:1px 0;">${esc(p)}</div>`).join('')}
                </div>
              </details>`
            : '';
          return `<tr>
            <td style="${borderTop}padding:7px 12px 7px 0;font-weight:600;white-space:nowrap;width:155px;vertical-align:top;">${isFirst ? esc(scope) : ''}</td>
            <td style="${borderTop}padding:7px 12px;font-weight:500;color:var(--ux-text-primary);vertical-align:top;">${esc(entry.label)}</td>
            <td style="${borderTop}padding:7px 0 7px 12px;color:var(--ux-text-secondary);vertical-align:top;">
              <div>${esc(reasonText)}</div>
              ${detailHtml}
            </td>
          </tr>`;
        })
        .join('');
    })
    .join('');

  return `<details ${defaultOpen ? 'open' : ''} style="margin-top:12px;border:1px solid var(--ux-border);border-left:3px solid var(--ux-warning,#d97706);border-radius:8px;background:var(--ux-surface);padding:10px 14px;">
    <summary style="cursor:pointer;font-weight:600;font-size:var(--text-xs);">
      ${esc(uniqueSubroleConflictCount)} Separation of Duties conflict${uniqueSubroleConflictCount === 1 ? '' : 's'}${defaultOpen ? '' : ' — click to review'}
    </summary>
    <div style="margin-top:10px;overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
        <thead>
          <tr>
            <th scope="col" style="text-align:left;padding:4px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Scope</th>
            <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Conflicting Subrole(s)</th>
            <th scope="col" style="text-align:left;padding:4px 0 6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Why It Conflicts</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  </details>`;
}

function sortResourcesTopologically(resources, modKey, prereqMap) {
  const resSet = new Set(resources);
  const deps = new Map(resources.map((r) => [r, new Set()]));
  const dependents = new Map(resources.map((r) => [r, new Set()]));

  if (prereqMap) {
    for (const [capKey, prereqs] of prereqMap.entries()) {
      const [cMod, cRes] = String(capKey).split(':');
      if (cMod !== modKey || !resSet.has(cRes)) continue;
      for (const p of prereqs || []) {
        const [pMod, pRes] = String(p).split(':');
        if (pMod === modKey && pRes !== cRes && resSet.has(pRes)) {
          deps.get(cRes).add(pRes);
          dependents.get(pRes).add(cRes);
        }
      }
    }
  }

  const labelOf = (r) => formatResourceLabel(r, modKey);
  const inDegree = new Map(resources.map((r) => [r, deps.get(r).size]));
  const ready = resources
    .filter((r) => inDegree.get(r) === 0)
    .sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  const ordered = [];

  while (ready.length > 0) {
    const cur = ready.shift();
    ordered.push(cur);
    const nextReady = [];
    for (const dep of dependents.get(cur) || []) {
      const next = inDegree.get(dep) - 1;
      inDegree.set(dep, next);
      if (next === 0) nextReady.push(dep);
    }
    if (nextReady.length > 0) {
      ready.push(...nextReady);
      ready.sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
    }
  }

  if (ordered.length < resources.length) {
    const remaining = resources
      .filter((r) => !ordered.includes(r))
      .sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
    ordered.push(...remaining);
  }
  return ordered;
}

function renderGroupedCapabilitiesPanel(capabilities, moduleLabelMap, sodConflicts = [], prereqMap = null) {
  const byModule = new Map();
  for (const capKey of capabilities || []) {
    const [modKey = 'other', resource = 'general', action = ''] = String(capKey).split(':');
    if (!byModule.has(modKey)) byModule.set(modKey, new Map());
    const resMap = byModule.get(modKey);
    if (!resMap.has(resource)) resMap.set(resource, []);
    resMap.get(resource).push(action);
  }

  const rowsHtml = [...byModule.entries()]
    .sort((a, b) => compareModuleKeys(a[0], b[0], moduleLabelMap))
    .map(([modKey, resMap], modIdx) => {
      const modLabel = moduleLabelMap.get(modKey) || titleCase(modKey);
      const orderedNames = sortResourcesTopologically([...resMap.keys()], modKey, prereqMap);
      const resources = orderedNames.map((name) => [name, resMap.get(name)]);
      return resources
        .map(([res, actions], resIdx) => {
          const isFirst = resIdx === 0;
          const borderTop = isFirst && modIdx > 0 ? 'border-top:1px solid var(--ux-border-strong);' : 'border-top:1px solid var(--ux-border);';
          const sortedActs = sortActions(actions);
          const actionText = sortedActs.map(formatActionLabel).join(' · ');
          const hasIntraSod = (sodConflicts || []).some((c) => {
            const [mA, rA] = String(c.a || '').split(':');
            const [mB, rB] = String(c.b || '').split(':');
            return mA === modKey && rA === res && mB === modKey && rB === res;
          });
          const subroleName = nameResourceSubrole(modKey, res, sortedActs, hasIntraSod);
          const subroleStyle = hasIntraSod
            ? 'color:var(--ux-warning-text,#92400e);font-weight:600;'
            : 'color:var(--ux-text-primary);font-weight:500;';
          return `<tr>
            <td style="${borderTop}padding:6px 12px 6px 0;font-weight:600;white-space:nowrap;width:170px;vertical-align:top;">${isFirst ? esc(modLabel) : ''}</td>
            <td style="${borderTop}padding:6px 12px;color:var(--ux-text-secondary);white-space:nowrap;width:155px;vertical-align:top;">${esc(formatResourceLabel(res, modKey))}</td>
            <td style="${borderTop}padding:6px 12px;${subroleStyle}vertical-align:top;">${esc(subroleName)}</td>
            <td style="${borderTop}padding:6px 0 6px 12px;color:var(--ux-text-secondary);vertical-align:top;">${esc(actionText)}</td>
          </tr>`;
        })
        .join('');
    })
    .join('');

  const sodNote = renderSodConflictsPanel(sodConflicts, moduleLabelMap, { capabilities });

  return `<div style="padding:4px 0 6px;">
    ${
      rowsHtml
        ? `<table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
            <thead>
              <tr>
                <th scope="col" style="text-align:left;padding:4px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Module</th>
                <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Resource</th>
                <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Subrole</th>
                <th scope="col" style="text-align:left;padding:4px 0 6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Permissions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>`
        : '<p class="v2-muted">No capabilities assigned.</p>'
    }
    ${sodNote}
  </div>`;
}

function formatModuleSummary(modules, moduleLabelMap) {
  const list = Array.isArray(modules) ? modules : [];
  if (list.length === 0) return '—';
  if (list.length >= 10) return `All ${list.length} modules`;
  if (list.length <= 3) return list.map((m) => moduleLabelMap.get(m) || titleCase(m)).join(', ');
  const firstTwo = list.slice(0, 2).map((m) => moduleLabelMap.get(m) || titleCase(m)).join(', ');
  return `${firstTwo} +${list.length - 2} more`;
}

function sodBadge(conflicts) {
  const count = Array.isArray(conflicts) ? conflicts.length : 0;
  if (count === 0) {
    return '<span class="entry-status-pill entry-status-pill--posted">SoD Clean</span>';
  }
  return `<span class="entry-status-pill entry-status-pill--awaiting">${esc(count)} SoD Conflict${count === 1 ? '' : 's'}</span>`;
}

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

function formatSingularResourceLabel(resource, modKey = '') {
  if (modKey === 'treasury' && resource === 'account') return 'Bank Account';
  return RESOURCE_SINGULAR_LABELS[resource] || titleCase(resource);
}

const CREDIT_LIMIT_SUBROLE_NAMES = Object.freeze({
  '': 'No Access',
  read_policy: 'Credit Policy Viewer',
  'read_policy|manage_policy': 'Credit Policy Administrator',
  'read_policy|acknowledge_warning': 'Credit Warning Acknowledger',
  'read_policy|prepare_exception': 'Credit Exception Preparer',
  'read_policy|acknowledge_warning|prepare_exception': 'Credit Warning & Exception Preparer',
  'read_policy|approve_override': 'Credit Override Approver',
  'read_policy|acknowledge_warning|manage_policy': 'Credit Policy Admin + Warning Acknowledger (SoD)',
  'read_policy|prepare_exception|manage_policy': 'Credit Policy Admin + Exception Preparer (SoD)',
  'read_policy|acknowledge_warning|prepare_exception|manage_policy': 'Credit Policy Admin + Warning & Exception Preparer (SoD)',
  'read_policy|approve_override|manage_policy': 'Credit Policy Admin + Override Approver (SoD)',
  'read_policy|acknowledge_warning|approve_override': 'Credit Warning Self-Overrider (SoD)',
  'read_policy|prepare_exception|approve_override': 'Credit Exception Self-Approver (SoD)',
  'read_policy|acknowledge_warning|prepare_exception|approve_override': 'Credit Warning, Exception & Override Operator (SoD)',
  'read_policy|acknowledge_warning|approve_override|manage_policy': 'Credit Policy Admin + Warning Self-Overrider (SoD)',
  'read_policy|prepare_exception|approve_override|manage_policy': 'Credit Policy Admin + Exception Self-Approver (SoD)',
  'read_policy|acknowledge_warning|prepare_exception|approve_override|manage_policy': 'Credit Limit Full Operator (SoD)',
});

function nameResourceSubrole(modKey, resource, sortedActions, hasIntraSod) {
  const sig = sortedActions.join('|');
  if (!sig) return 'No Access';
  if (modKey === 'receivables' && resource === 'credit_limit') {
    return CREDIT_LIMIT_SUBROLE_NAMES[sig] || `Credit Limit (${sortedActions.map(formatActionLabel).join(', ')})`;
  }
  if (modKey === 'books' && resource === 'account' && sig === 'lookup|read|manage') {
    return 'Chart of Accounts Administrator';
  }
  if (modKey === 'books' && resource === 'period' && sig === 'manage') {
    return 'Period Close Administrator';
  }
  if (modKey === 'treasury' && resource === 'statement' && sig === 'lookup|read|manage') {
    return 'Bank Statement Reconciler';
  }
  if (modKey === 'payroll' && resource === 'employee' && sig === 'lookup|read|manage') {
    return 'Employee Payroll Administrator';
  }
  if (modKey === 'settings' && resource === 'dag' && sig === 'read') {
    return 'Permission Graph Auditor';
  }

  const singular = formatSingularResourceLabel(resource, modKey);
  if (sig === 'lookup') return `${singular} Lookup`;
  if (sig === 'lookup|read' || sig === 'read') return `${singular} Viewer`;
  if (sig === 'lookup|read|manage' || sig === 'read|manage') return `${singular} Administrator`;
  if (sig === 'lookup|read|create') {
    if (resource === 'receipt' || resource === 'movement') return `${singular} Recorder`;
    return `${singular} Preparer`;
  }
  if (sig === 'lookup|read|create|edit') return `${singular} Preparer & Editor`;
  if (sig === 'lookup|read|draft') return `${singular} Drafter`;
  if (sig === 'lookup|read|approve') return `${singular} Approver`;
  if (sig === 'lookup|read|release') return `${singular} Releaser`;
  if (sig === 'lookup|read|void') return `${singular} Reverser`;
  if (sig === 'lookup|read|approve|void') return `${singular} Approver & Reverser`;
  if (sig === 'lookup|read|create|approve') return `${singular} Self-Approver (SoD)`;
  if (sig === 'lookup|read|create|void') return `${singular} Self-Reverser (SoD)`;
  if (sig === 'lookup|read|create|release' || sig === 'lookup|read|draft|release') {
    return `${singular} Self-Releaser (SoD)`;
  }
  if (sig === 'lookup|read|create|edit|approve' || sig === 'lookup|read|create|approve|void') {
    return `${singular} Full Operator (SoD)`;
  }
  return `${singular} (${sortedActions.map(formatActionLabel).join(', ')})${hasIntraSod ? ' (SoD)' : ''}`;
}

function buildResourceSubroles(modKey, resource, caps, prereqMap, sodEdges) {
  const keyIndex = new Map(caps.map((c, i) => [c.key, i]));
  const intraMasks = caps.map((c) => {
    let mask = 0;
    for (const p of prereqMap.get(c.key) || []) {
      if (keyIndex.has(p)) mask |= 1 << keyIndex.get(p);
    }
    return mask;
  });
  const intraSodEdges = (sodEdges || []).filter((e) => keyIndex.has(e.a) && keyIndex.has(e.b));
  const subroles = [];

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
    const selectedKeys = selectedCaps.map((c) => c.key).sort();
    const selectedSet = new Set(selectedKeys);
    const sortedActions = sortActions(selectedCaps.map((c) => c.action));
    const extPrereqs = [
      ...new Set(
        selectedCaps.flatMap((c) => (prereqMap.get(c.key) || []).filter((p) => !keyIndex.has(p)))
      ),
    ].sort();
    const intraConflicts = intraSodEdges.filter((e) => selectedSet.has(e.a) && selectedSet.has(e.b));
    const hasIntraSod = intraConflicts.length > 0;

    subroles.push({
      id: sortedActions.join('|') || 'none',
      name: nameResourceSubrole(modKey, resource, sortedActions, hasIntraSod),
      actions: sortedActions,
      capabilities: selectedKeys,
      extPrereqs,
      intraConflicts,
      hasIntraSod,
    });
  }

  // Sort: No Access first, then SoD-clean by capability count + action order, then SoD-flagged
  subroles.sort((a, b) => {
    if (a.capabilities.length === 0) return -1;
    if (b.capabilities.length === 0) return 1;
    if (a.hasIntraSod !== b.hasIntraSod) return a.hasIntraSod ? 1 : -1;
    if (a.capabilities.length !== b.capabilities.length) return a.capabilities.length - b.capabilities.length;
    return a.name.localeCompare(b.name);
  });

  return subroles;
}

function formatPrereqSubroleLabel(capKey, currentModKey, moduleLabelMap) {
  const [pMod = '', pRes = '', pAct = ''] = String(capKey || '').split(':');
  let subroleName = formatCapabilityLabel(capKey);
  if (pAct === 'lookup') subroleName = `${formatSingularResourceLabel(pRes, pMod)} Lookup`;
  else if (pAct === 'read') subroleName = `${formatSingularResourceLabel(pRes, pMod)} Viewer`;
  else if (pAct === 'create') {
    const verb = pRes === 'receipt' || pRes === 'movement' ? 'Recorder' : 'Preparer';
    subroleName = `${formatSingularResourceLabel(pRes, pMod)} ${verb}`;
  }
  if (currentModKey && pMod && pMod !== currentModKey) {
    const modName = moduleLabelMap?.get(pMod) || titleCase(pMod);
    return `${modName}: ${subroleName}`;
  }
  return subroleName;
}

export async function renderV2RolesManager(container, capPayload = {}) {
  if (!container) return;

  let payload = null;
  let loadError = '';
  let statusMsg = '';
  let statusIsErr = false;
  let filterText = '';
  let domainModuleFilter = '';
  let expandedRoleKey = null;
  let editorMode = null; // null | 'create' | 'edit'
  let editingRoleId = null;
  let draftName = '';
  let draftDesc = '';
  let draftSelected = new Set();
  let draftAccessTiers = new Set(['general']);
  let draftFieldScopes = new Set();
  let showConflictingSubroles = false;
  let busy = false;

  const prereqMap = new Map();
  const resourceSubroleIndex = new Map(); // `${mod}:${resource}` -> subrole[]

  function rebuildSubroleIndex() {
    resourceSubroleIndex.clear();
    if (Array.isArray(payload?.subroleCatalog) && payload.subroleCatalog.length > 0) {
      for (const mod of payload.subroleCatalog) {
        for (const resGroup of mod.resources || []) {
          const list = (resGroup.subroles || []).map((sr) => ({
            key: sr.key,
            id: (sr.actions || []).join('|') || 'none',
            name: sr.label,
            actions: sr.actions || [],
            capabilities: sr.capabilities || [],
            extPrereqs: sr.extPrereqCaps || [],
            requiresSubroles: sr.requiresSubroles || [],
            intraConflicts: sr.intraConflicts || [],
            hasIntraSod: Boolean(sr.hasIntraSod),
          }));
          resourceSubroleIndex.set(`${mod.module}:${resGroup.resource}`, list);
        }
      }
      return;
    }
    for (const mod of payload?.capabilityCatalog || []) {
      const byRes = new Map();
      for (const cap of mod.capabilities || []) {
        if (!byRes.has(cap.resource)) byRes.set(cap.resource, []);
        byRes.get(cap.resource).push(cap);
      }
      for (const [res, caps] of byRes.entries()) {
        resourceSubroleIndex.set(
          `${mod.module}:${res}`,
          buildResourceSubroles(mod.module, res, caps, prereqMap, payload?.sodEdges || [])
        );
      }
    }
  }

  async function loadRoles() {
    loadError = '';
    const data = await fetchJson('/api/v1/erp/roles');
    if (!data) {
      loadError = 'Could not load roles catalogue. Ensure you are signed in under Admin Duty.';
      return;
    }
    payload = data;
    prereqMap.clear();
    for (const mod of payload.capabilityCatalog || []) {
      for (const cap of mod.capabilities || []) {
        prereqMap.set(cap.key, Array.isArray(cap.prerequisites) ? cap.prerequisites : []);
      }
    }
    rebuildSubroleIndex();
  }

  function openCreateEditor() {
    editorMode = 'create';
    editingRoleId = null;
    draftName = '';
    draftDesc = '';
    draftSelected = new Set();
    draftAccessTiers = new Set(['general']);
    draftFieldScopes = new Set();
    showConflictingSubroles = payload?.governanceMode === 'SINGLE_OWNER' || payload?.governanceMode === 'SOD_DISABLED';
    statusMsg = '';
    statusIsErr = false;
    render();
  }

  function openEditEditor(role) {
    editorMode = 'edit';
    editingRoleId = role.id;
    draftName = role.name || '';
    draftDesc = role.description || '';
    draftSelected = new Set(role.effectiveCapabilities || role.capabilities || []);
    draftAccessTiers = new Set(['general', ...(role.accessTiers || [])]);
    draftFieldScopes = new Set(role.fieldScopes || []);
    const existingConflicts = computeClientSodConflicts([...draftSelected], payload?.sodEdges || []);
    showConflictingSubroles = payload?.governanceMode === 'SINGLE_OWNER' || existingConflicts.length > 0;
    statusMsg = '';
    statusIsErr = false;
    render();
  }

  function closeEditor() {
    editorMode = null;
    editingRoleId = null;
    draftSelected = new Set();
    draftAccessTiers = new Set(['general']);
    draftFieldScopes = new Set();
    render();
  }

  function renderEditor() {
    const moduleLabelMap = new Map(
      (payload?.capabilityCatalog || []).map((m) => [m.module, m.label])
    );
    const effective = computeClientClosure([...draftSelected], prereqMap);
    const conflicts = computeClientSodConflicts(effective, payload?.sodEdges || []);
    const activeSubroleMap = buildActiveSubroleMap(effective, conflicts);

    const isSingleOwner = payload?.governanceMode === 'SINGLE_OWNER';
    const isSodDisabled = payload?.governanceMode === 'SOD_DISABLED';
    const hiddenSodSubroleCount = [...resourceSubroleIndex.values()]
      .flat()
      .filter((sr) => sr.hasIntraSod).length;

    const modulePickersHtml = [...(payload?.capabilityCatalog || [])]
      .sort((a, b) => compareModuleKeys(a.module, b.module, moduleLabelMap))
      .map((mod) => {
        const byResource = new Map();
        for (const cap of mod.capabilities || []) {
          if (!byResource.has(cap.resource)) byResource.set(cap.resource, []);
          byResource.get(cap.resource).push(cap);
        }
        const orderedResourceNames = sortResourcesTopologically([...byResource.keys()], mod.module, prereqMap);
        const resourceRowsHtml = orderedResourceNames
          .map((resource, idx) => {
            const caps = byResource.get(resource);
            const rowKey = `${mod.module}:${resource}`;
            const allSubroles = resourceSubroleIndex.get(rowKey) || [];
            const selectedInRow = caps
              .filter((c) => draftSelected.has(c.key))
              .map((c) => c.action);
            const currentSig = sortActions(selectedInRow).join('|') || 'none';
            const currentSubrole = allSubroles.find((sr) => sr.id === currentSig) || allSubroles[0];

            const visibleSubroles = allSubroles.filter(
              (sr) => showConflictingSubroles || !sr.hasIntraSod || sr.id === currentSubrole?.id
            );

            const lockedGroups = new Map();
            const optionsHtml = visibleSubroles
              .map((sr) => {
                const missingExt = sr.extPrereqs.filter((p) => !draftSelected.has(p));
                const isSelected = sr.id === currentSubrole?.id;
                const isLocked = !isSelected && missingExt.length > 0;
                if (isLocked) {
                  const gKey = missingExt.join('|');
                  if (!lockedGroups.has(gKey)) lockedGroups.set(gKey, { names: [], prereqs: missingExt });
                  lockedGroups.get(gKey).names.push(sr.name);
                }
                const optLabel = isLocked ? `${sr.name} (locked)` : sr.name;
                return `<option value="${esc(sr.id)}" ${isSelected ? 'selected' : ''} ${isLocked ? 'disabled' : ''}>${esc(optLabel)}</option>`;
              })
              .join('');

            const permsSummaryHtml = currentSubrole && currentSubrole.actions.length > 0
              ? `<span style="font-size:12px;color:var(--ux-text-secondary);">Permissions: <strong style="color:var(--ux-text-primary);font-weight:500;">${esc(currentSubrole.actions.map(formatActionLabel).join(' · '))}</strong></span>`
              : '<span style="font-size:12px;color:var(--ux-text-secondary);opacity:0.75;">No permissions</span>';

            const lockedHintHtml = lockedGroups.size > 0
              ? `<div data-locked-subrole-hint="true" style="margin-top:4px;font-size:12px;color:var(--ux-text-secondary);line-height:1.45;">${[...lockedGroups.values()]
                  .map(({ names, prereqs }) => {
                    const verb = names.length === 1 ? 'requires' : 'require';
                    const linksHtml = prereqs
                      .map((p) => `<button type="button" data-grant-prereq="${esc(p)}" style="background:none;border:none;padding:0;font:inherit;color:var(--ux-accent,#2563eb);text-decoration:underline;cursor:pointer;">${esc(formatPrereqSubroleLabel(p, mod.module, moduleLabelMap))}</button>`)
                      .join(' + ');
                    return `<span>Unavailable: <em>${esc(names.join(', '))}</em> ${verb} ${linksHtml}</span>`;
                  })
                  .join(' <span style="opacity:0.5;">·</span> ')}</div>`
              : '';

            const rowCapSet = new Set(caps.map((c) => c.key));
            const rowConflicts = conflicts.filter((c) => rowCapSet.has(c.a) || rowCapSet.has(c.b));
            let rowConflictHtml = '';
            if (rowConflicts.length > 0) {
              const grouped = new Map();
              for (const c of rowConflicts) {
                const { conflictType } = parseSodConflictSummary(c, moduleLabelMap);
                const { pairKey, label } = formatConflictSubroleLabel(c, activeSubroleMap, moduleLabelMap, mod.module);
                if (!grouped.has(pairKey)) grouped.set(pairKey, { label, reasons: new Set(), permPairs: new Set() });
                const entry = grouped.get(pairKey);
                entry.reasons.add(conflictType);
                entry.permPairs.add(
                  `${formatCapabilityLabel(c.a, mod.module, moduleLabelMap)} ↔ ${formatCapabilityLabel(c.b, mod.module, moduleLabelMap)}`
                );
              }
              const itemsHtml = [...grouped.values()]
                .map(({ label, reasons, permPairs }) => {
                  const pairs = [...permPairs];
                  return `<div>
                    <strong>SoD conflict:</strong> ${esc(label)} — ${esc([...reasons].join(' · '))}
                    <details style="margin-top:2px;">
                      <summary style="cursor:pointer;font-size:11px;color:var(--ux-text-secondary);user-select:none;">Permission details (${esc(pairs.length)})</summary>
                      <div style="margin-top:2px;padding-left:8px;border-left:2px solid var(--ux-border);color:var(--ux-text-secondary);font-size:11px;">
                        ${pairs.map((p) => `<div>${esc(p)}</div>`).join('')}
                      </div>
                    </details>
                  </div>`;
                })
                .join('');
              rowConflictHtml = `<div data-row-sod-conflict="true" style="margin-top:4px;padding:2px 0 2px 8px;border-left:2px solid var(--ux-warning,#d97706);font-size:12px;color:var(--ux-warning-text,#92400e);line-height:1.45;">${itemsHtml}</div>`;
            }

            const borderTop = idx > 0 ? 'border-top:1px solid var(--ux-border);' : '';
            const selectBorder = rowConflicts.length > 0 ? 'border-color:var(--ux-warning,#d97706);' : '';
            return `<tr>
              <td style="${borderTop}padding:13px 16px 10px 0;font-weight:600;font-size:var(--text-sm);color:var(--ux-text-primary);white-space:nowrap;width:185px;vertical-align:top;line-height:1.3;">${esc(formatResourceLabel(resource, mod.module))}</td>
              <td style="${borderTop}padding:8px 0 10px;vertical-align:top;">
                <select class="v2-input" data-subrole-select="${esc(rowKey)}" aria-label="${esc(`${mod.label} ${formatResourceLabel(resource, mod.module)} subrole`)}" style="display:block;width:320px;max-width:100%;min-height:36px;padding:6px 32px 6px 10px;font-size:var(--text-sm);${selectBorder}">
                  ${optionsHtml}
                </select>
                <div style="margin-top:4px;">${permsSummaryHtml}</div>
                ${lockedHintHtml}
                ${rowConflictHtml}
              </td>
            </tr>`;
          })
          .join('');
        return `<fieldset style="border:1px solid var(--ux-border);border-radius:8px;padding:10px 16px 8px;margin:0;">
          <legend style="font-weight:700;font-size:var(--text-sm);color:var(--ux-text-primary);padding:0 8px;">${esc(mod.label)}</legend>
          <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
            <colgroup>
              <col style="width:185px;" />
              <col />
            </colgroup>
            <tbody>${resourceRowsHtml}</tbody>
          </table>
        </fieldset>`;
      })
      .join('');

    const sodPreviewHtml = conflicts.length > 0
      ? renderSodConflictsPanel(conflicts, moduleLabelMap, { defaultOpen: true, capabilities: effective })
      : effective.length > 0
        ? '<div class="entry-control-evidence" role="status"><strong>SoD Clean:</strong> No separation-of-duties conflicts detected in this permission set.</div>'
        : '';

    const govLabel = isSodDisabled
      ? 'SoD Disabled (Deliberate Override — Not Recommended)'
      : isSingleOwner
        ? 'Single-Operator / Sole Trader'
        : 'Structured Team (Dual-Duty Maker/Checker)';
    const sodFilterNote = isSodDisabled
      ? 'Warning: SoD is deliberately turned off. Combined subroles are shown, but every overlap remains flagged in diagnostics and audit logs.'
      : isSingleOwner
        ? 'Sole-operator organisations may enable combined subroles; conflicts are still recorded with residual-risk warnings.'
        : showConflictingSubroles
          ? `Showing all ${hiddenSodSubroleCount} combined subroles with SoD conflicts. Only use with documented compensating controls or small-organisation waivers.`
          : `Hiding ${hiddenSodSubroleCount} subroles that combine conflicting duties within a resource. Enable for sole-trader or documented-waiver roles.`;

    const accountTiersCatalog = payload?.accountAccessTiers || [];
    const fieldGroupsCatalog = payload?.sensitiveFieldGroups || [];

    const accountTierChecksHtml = accountTiersCatalog
      .map((t) => {
        const isDefault = Boolean(t.isDefault || t.key === 'general');
        const isChecked = isDefault || draftAccessTiers.has(t.key);
        return `<label title="${esc(t.description || '')}" style="display:inline-flex;align-items:center;gap:6px;padding:4px 14px 4px 0;cursor:${isDefault ? 'default' : 'pointer'};font-size:var(--text-sm);white-space:nowrap;">
          <input type="checkbox" data-access-tier-toggle="${esc(t.key)}" ${isChecked ? 'checked' : ''} ${isDefault ? 'disabled' : ''} />
          <span>${esc(t.label)}${isDefault ? ' (default)' : ''}</span>
        </label>`;
      })
      .join('');

    const fieldScopeRowsHtml = fieldGroupsCatalog
      .map((fg, idx) => {
        const isChecked = draftFieldScopes.has(fg.key);
        const borderTop = idx > 0 ? 'border-top:1px solid var(--ux-border);' : '';
        return `<tr>
          <td style="${borderTop}padding:6px 14px 6px 0;width:240px;vertical-align:top;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--text-sm);font-weight:500;">
              <input type="checkbox" data-field-scope-toggle="${esc(fg.key)}" ${isChecked ? 'checked' : ''} />
              <span>${esc(fg.label)}</span>
            </label>
          </td>
          <td style="${borderTop}padding:7px 0;font-size:var(--text-xs);color:var(--ux-text-secondary);vertical-align:top;">${esc(fg.description)}</td>
        </tr>`;
      })
      .join('');

    const dataAccessSectionHtml = (accountTiersCatalog.length > 0 || fieldGroupsCatalog.length > 0)
      ? `<fieldset style="border:1px solid var(--ux-border);border-radius:8px;padding:10px 16px 8px;margin:12px 0;">
          <legend style="font-weight:700;font-size:var(--text-sm);color:var(--ux-text-primary);padding:0 8px;">Data Access &amp; Sensitive Field Groups</legend>
          <p class="v2-muted" style="margin:0 0 8px;font-size:var(--text-xs);">Controls which confidential GL accounts and sensitive fields this role may view (independent of module actions; restricted lines appear as balanced masked contra lines).</p>
          <table style="width:100%;border-collapse:collapse;">
            <tbody>
              <tr>
                <td style="padding:6px 16px 10px 0;font-weight:600;font-size:var(--text-sm);color:var(--ux-text-primary);white-space:nowrap;width:185px;vertical-align:top;">Account Tiers</td>
                <td style="padding:4px 0 10px;vertical-align:top;">
                  <div style="display:flex;flex-wrap:wrap;gap:2px 8px;align-items:center;">${accountTierChecksHtml}</div>
                </td>
              </tr>
              <tr>
                <td style="border-top:1px solid var(--ux-border);padding:8px 16px 6px 0;font-weight:600;font-size:var(--text-sm);color:var(--ux-text-primary);white-space:nowrap;width:185px;vertical-align:top;">Sensitive Fields</td>
                <td style="border-top:1px solid var(--ux-border);padding:2px 0 4px;vertical-align:top;">
                  <table style="width:100%;border-collapse:collapse;"><tbody>${fieldScopeRowsHtml}</tbody></table>
                </td>
              </tr>
            </tbody>
          </table>
        </fieldset>`
      : '';

    return `<form id="v2-custom-role-form" class="v2-card" style="border-color:var(--ux-accent);margin-bottom:16px;">
      <div class="v2-card-header" style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:nowrap;">
        <div style="flex:1;min-width:0;">
          <h3 style="margin:0 0 4px;">${editorMode === 'edit' ? 'Edit Custom Role' : 'Create Custom Role'}</h3>
          <p class="v2-muted" style="margin:0;">Choose a named subrole for each resource. Subroles that depend on another resource in the same module stay locked until their prerequisite subroles are selected.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-role-cancel-btn" style="flex-shrink:0;">Cancel</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:12px;">
        <label class="v2-stack" style="gap:4px;">
          <span style="font-weight:600;font-size:var(--text-sm);">Role Name</span>
          <input id="v2-role-name" class="v2-input" type="text" maxlength="80" required placeholder="e.g. Supplier Coordinator" value="${esc(draftName)}" />
        </label>
        <label class="v2-stack" style="gap:4px;">
          <span style="font-weight:600;font-size:var(--text-sm);">Description</span>
          <input id="v2-role-desc" class="v2-input" type="text" maxlength="300" placeholder="Optional scope description" value="${esc(draftDesc)}" />
        </label>
      </div>
      <div class="entry-control-evidence" style="margin-bottom:12px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;">
        <div>
          <strong>Selected:</strong> ${esc(draftSelected.size)} permission${draftSelected.size === 1 ? '' : 's'}
          <span style="margin-left:10px;color:var(--ux-text-secondary);font-size:12px;">Governance: <strong>${esc(govLabel)}</strong></span>
        </div>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--text-xs);font-weight:600;">
          <input type="checkbox" id="v2-role-show-sod" ${showConflictingSubroles ? 'checked' : ''} />
          <span>Show subroles with SoD conflicts</span>
        </label>
        <div style="flex-basis:100%;font-size:12px;color:var(--ux-text-secondary);">${esc(sodFilterNote)}</div>
      </div>
      ${sodPreviewHtml}
      ${dataAccessSectionHtml}
      <div class="v2-stack" style="gap:10px;margin:12px 0 16px;">
        ${modulePickersHtml}
      </div>
      <div class="v2-wb-actions">
        <button type="submit" class="v2-btn v2-btn--primary" id="v2-role-save-btn" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : editorMode === 'edit' ? 'Save Changes' : 'Create Role'}</button>
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-role-clear-btn">Clear Selection</button>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-role-cancel-bottom-btn">Cancel</button>
      </div>
    </form>`;
  }

  function render() {
    if (loadError) {
      container.innerHTML = `<div class="entry-control-evidence entry-control-evidence--danger">${esc(loadError)}</div>`;
      return;
    }
    if (!payload) {
      container.innerHTML = '<p class="v2-muted">Loading Roles &amp; Permissions&hellip;</p>';
      return;
    }

    const q = filterText.trim().toLowerCase();
    const customRoles = (payload.customRoles || []).filter((r) => {
      if (!q) return true;
      return `${r.name} ${r.description} ${(r.effectiveCapabilities || []).join(' ')}`.toLowerCase().includes(q);
    });
    const builtInRoles = (payload.builtInRoles || []).filter((r) => {
      if (!q) return true;
      return `${r.name} ${r.description} ${(r.capabilities || []).join(' ')}`.toLowerCase().includes(q);
    });
    const domainRoleModuleCounts = new Map();
    for (const dr of payload.domainRoles || []) {
      domainRoleModuleCounts.set(dr.module, (domainRoleModuleCounts.get(dr.module) || 0) + 1);
    }
    const domainModuleOptionsHtml = [...domainRoleModuleCounts.entries()]
      .sort((a, b) => compareModuleKeys(a[0], b[0]))
      .map(([modKey, count]) => {
        const label = (payload.capabilityCatalog || []).find((m) => m.module === modKey)?.label || titleCase(modKey);
        return `<option value="${esc(modKey)}" ${domainModuleFilter === modKey ? 'selected' : ''}>${esc(label)} (${esc(count)})</option>`;
      })
      .join('');

    const domainRoles = (payload.domainRoles || [])
      .filter((r) => {
        if (domainModuleFilter && r.module !== domainModuleFilter) return false;
        if (!q) return true;
        return `${r.moduleLabel} ${r.label} ${r.key} ${(r.capabilities || []).join(' ')}`.toLowerCase().includes(q);
      })
      .sort((a, b) => compareModuleKeys(a.module, b.module) || a.label.localeCompare(b.label));

    const moduleLabelMap = new Map(
      (payload.capabilityCatalog || []).map((m) => [m.module, m.label])
    );

    const tierLabelMap = new Map((payload.accountAccessTiers || []).map((t) => [t.key, t.label]));
    const scopeLabelMap = new Map((payload.sensitiveFieldGroups || []).map((g) => [g.key, g.label]));

    const customRowsHtml = customRoles.length === 0
      ? '<tr><td colspan="5" class="v2-muted">No custom roles created yet. Click <strong>+ New Custom Role</strong> to compose one from the Permission DAG.</td></tr>'
      : customRoles
          .map((role) => {
            const isExpanded = expandedRoleKey === `custom:${role.id}`;
            const tierLabels = (role.accessTiers || ['general']).map((k) => tierLabelMap.get(k) || titleCase(k)).join(', ');
            const scopeLabels = (role.fieldScopes || []).length > 0
              ? (role.fieldScopes || []).map((k) => scopeLabelMap.get(k) || k).join(', ')
              : 'None';
            const dataScopeSummary = `<div style="margin-bottom:10px;font-size:var(--text-xs);color:var(--ux-text-secondary);">
              <strong>Account Tiers:</strong> ${esc(tierLabels)} · <strong>Sensitive Field Groups:</strong> ${esc(scopeLabels)}
            </div>`;
            const detailRow = isExpanded
              ? `<tr><td colspan="5" style="background:var(--ux-bg-subtle,transparent);padding:12px 14px;">${dataScopeSummary}${renderGroupedCapabilitiesPanel(role.effectiveCapabilities, moduleLabelMap, role.sodConflicts, prereqMap)}</td></tr>`
              : '';
            return `<tr>
              <td>
                <strong>${esc(role.name)}</strong>
                ${role.description ? `<br/><span class="v2-muted">${esc(role.description)}</span>` : ''}
              </td>
              <td>${esc(formatModuleSummary(role.modules, moduleLabelMap))}</td>
              <td>${esc((role.effectiveCapabilities || []).length)} capabilities</td>
              <td>${sodBadge(role.sodConflicts)}</td>
              <td class="v2-action-cell">
                <div class="v2-wb-actions" style="justify-content:flex-end;">
                  <button type="button" class="v2-btn v2-btn--ghost" data-expand-role="custom:${esc(role.id)}">${isExpanded ? 'Hide' : 'Inspect'}</button>
                  <button type="button" class="v2-btn v2-btn--secondary" data-edit-role="${esc(role.id)}">Edit</button>
                  <button type="button" class="v2-btn v2-btn--ghost" data-delete-role="${esc(role.id)}">Delete</button>
                </div>
              </td>
            </tr>${detailRow}`;
          })
          .join('');

    const builtInRowsHtml = builtInRoles
      .map((role) => {
        const isExpanded = expandedRoleKey === `builtin:${role.key}`;
        const detailRow = isExpanded
          ? `<tr><td colspan="5" style="background:var(--ux-bg-subtle,transparent);padding:12px 14px;">${renderGroupedCapabilitiesPanel(role.capabilities, moduleLabelMap, role.sodConflicts, prereqMap)}</td></tr>`
          : '';
        return `<tr>
          <td>
            <strong>${esc(role.name)}</strong>
            ${role.description ? `<br/><span class="v2-muted">${esc(role.description)}</span>` : ''}
          </td>
          <td>${esc(formatModuleSummary(role.modules, moduleLabelMap))}</td>
          <td>${esc((role.capabilities || []).length)} capabilities</td>
          <td>${sodBadge(role.sodConflicts)}</td>
          <td class="v2-action-cell">
            <button type="button" class="v2-btn v2-btn--secondary" data-expand-role="builtin:${esc(role.key)}">${isExpanded ? 'Hide' : 'Inspect'}</button>
          </td>
        </tr>${detailRow}`;
      })
      .join('');

    const domainRowsHtml = domainRoles
      .map((dr) => {
        const key = `domain:${dr.module}:${dr.key}`;
        const isExpanded = expandedRoleKey === key;
        const detailRow = isExpanded
          ? `<tr><td colspan="5" style="background:var(--ux-bg-subtle,transparent);padding:12px 14px;">${renderGroupedCapabilitiesPanel(dr.capabilities, moduleLabelMap, dr.sodConflicts, prereqMap)}</td></tr>`
          : '';
        return `<tr>
          <td>
            <strong>${esc(dr.label)}</strong>
          </td>
          <td>${esc(dr.moduleLabel)}</td>
          <td>${esc((dr.capabilities || []).length)} capabilities</td>
          <td>${sodBadge(dr.sodConflicts)}</td>
          <td class="v2-action-cell">
            <button type="button" class="v2-btn v2-btn--secondary" data-expand-role="${esc(key)}">${isExpanded ? 'Hide' : 'Inspect'}</button>
          </td>
        </tr>${detailRow}`;
      })
      .join('');

    container.innerHTML = `<div class="v2-stack" id="v2-roles-manager">
      <div class="v2-card-header" style="margin-bottom:4px;">
        <div>
          <h3>Roles &amp; Custom Capability Sets</h3>
          <p class="v2-muted">Inspect built-in role templates, specialized module domain roles, or compose custom roles directly from the Permission DAG.</p>
        </div>
        <div class="v2-wb-actions">
          ${
            payload.supportsCustomRoles
              ? '<button type="button" class="v2-btn v2-btn--primary" id="v2-new-custom-role-btn">+ New Custom Role</button>'
              : ''
          }
        </div>
      </div>
      ${
        statusMsg
          ? `<div class="entry-control-evidence ${statusIsErr ? 'entry-control-evidence--danger' : ''}" role="status">${esc(statusMsg)}</div>`
          : ''
      }
      ${editorMode ? renderEditor() : ''}
      <div class="v2-toolbar">
        <label class="v2-sr-only" for="v2-roles-filter">Filter roles</label>
        <input id="v2-roles-filter" class="v2-input" type="search" placeholder="Filter roles or capabilities…" value="${esc(filterText)}" />
      </div>
      <div>
        <h4 style="margin:0 0 8px;">Custom Roles (${esc(customRoles.length)})</h4>
        <div class="v2-table-wrap">
          <table class="v2-table">
            <thead><tr><th scope="col">Role</th><th scope="col">Scope</th><th scope="col">Permissions</th><th scope="col">SoD Status</th><th scope="col" class="v2-action-cell">Actions</th></tr></thead>
            <tbody>${customRowsHtml}</tbody>
          </table>
        </div>
      </div>
      <div>
        <h4 style="margin:8px 0;">Built-in Role Templates (${esc(builtInRoles.length)})</h4>
        <div class="v2-table-wrap">
          <table class="v2-table">
            <thead><tr><th scope="col">Role Template</th><th scope="col">Modules</th><th scope="col">Permissions</th><th scope="col">SoD Status</th><th scope="col" class="v2-action-cell">Details</th></tr></thead>
            <tbody>${builtInRowsHtml}</tbody>
          </table>
        </div>
      </div>
      <div>
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;margin:8px 0;">
          <h4 style="margin:0;">Specialized Module Domain Roles (${esc(domainRoles.length)})</h4>
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:var(--text-xs);color:var(--ux-text-secondary);">
            <span>Module</span>
            <select id="v2-domain-module-filter" class="v2-input" aria-label="Filter specialized module domain roles by module" style="width:210px;min-height:32px;padding:4px 30px 4px 8px;font-size:var(--text-xs);">
              <option value="" ${domainModuleFilter === '' ? 'selected' : ''}>All modules (${esc((payload.domainRoles || []).length)})</option>
              ${domainModuleOptionsHtml}
            </select>
          </label>
        </div>
        <div class="v2-table-wrap">
          <table class="v2-table">
            <thead><tr><th scope="col">Domain Role</th><th scope="col">Module</th><th scope="col">Permissions</th><th scope="col">SoD Status</th><th scope="col" class="v2-action-cell">Details</th></tr></thead>
            <tbody>${domainRowsHtml}</tbody>
          </table>
        </div>
      </div>
    </div>`;

    container.querySelector('#v2-new-custom-role-btn')?.addEventListener('click', openCreateEditor);
    container.querySelector('#v2-role-cancel-btn')?.addEventListener('click', closeEditor);
    container.querySelector('#v2-role-cancel-bottom-btn')?.addEventListener('click', closeEditor);
    container.querySelector('#v2-role-clear-btn')?.addEventListener('click', () => {
      draftSelected = new Set();
      draftAccessTiers = new Set(['general']);
      draftFieldScopes = new Set();
      render();
    });

    const filterInput = container.querySelector('#v2-roles-filter');
    if (filterInput) {
      filterInput.addEventListener('input', (e) => {
        filterText = e.target.value;
        render();
        const next = container.querySelector('#v2-roles-filter');
        if (next) {
          next.focus();
          next.setSelectionRange(filterText.length, filterText.length);
        }
      });
    }

    const domainModSelect = container.querySelector('#v2-domain-module-filter');
    if (domainModSelect) {
      domainModSelect.addEventListener('change', (e) => {
        domainModuleFilter = e.target.value;
        render();
      });
    }

    container.querySelectorAll('[data-expand-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-expand-role');
        expandedRoleKey = expandedRoleKey === key ? null : key;
        render();
      });
    });

    container.querySelectorAll('[data-edit-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-role'));
        const role = (payload.customRoles || []).find((r) => Number(r.id) === id);
        if (role) openEditEditor(role);
      });
    });

    container.querySelectorAll('[data-delete-role]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-delete-role'));
        busy = true;
        statusMsg = '';
        statusIsErr = false;
        render();
        try {
          const res = await fetch(`/api/v1/erp/roles/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { 'X-Requested-With': 'fetch' },
            credentials: 'same-origin',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            statusMsg = data.error || `Failed to delete role (HTTP ${res.status}).`;
            statusIsErr = true;
          } else {
            statusMsg = `Deleted custom role "${data.name || id}".`;
            statusIsErr = false;
            await loadRoles();
          }
        } catch (err) {
          statusMsg = err.message || 'Network error deleting role.';
          statusIsErr = true;
        } finally {
          busy = false;
          render();
        }
      });
    });

    const nameEl = container.querySelector('#v2-role-name');
    if (nameEl) nameEl.addEventListener('input', (e) => { draftName = e.target.value; });
    const descEl = container.querySelector('#v2-role-desc');
    if (descEl) descEl.addEventListener('input', (e) => { draftDesc = e.target.value; });

    const showSodEl = container.querySelector('#v2-role-show-sod');
    if (showSodEl) {
      showSodEl.addEventListener('change', (e) => {
        showConflictingSubroles = Boolean(e.target.checked);
        render();
      });
    }

    container.querySelectorAll('[data-access-tier-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const tierKey = cb.getAttribute('data-access-tier-toggle');
        if (!tierKey || tierKey === 'general') return;
        if (cb.checked) draftAccessTiers.add(tierKey);
        else draftAccessTiers.delete(tierKey);
      });
    });

    container.querySelectorAll('[data-field-scope-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const scopeKey = cb.getAttribute('data-field-scope-toggle');
        if (!scopeKey) return;
        if (cb.checked) draftFieldScopes.add(scopeKey);
        else draftFieldScopes.delete(scopeKey);
      });
    });

    container.querySelectorAll('[data-grant-prereq]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prereqKey = btn.getAttribute('data-grant-prereq');
        if (!prereqKey) return;
        for (const dep of computeClientClosure([prereqKey], prereqMap)) {
          draftSelected.add(dep);
        }
        render();
      });
    });

    container.querySelectorAll('[data-subrole-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const rowKey = sel.getAttribute('data-subrole-select');
        const subroleId = sel.value;
        const subroles = resourceSubroleIndex.get(rowKey) || [];
        const chosen = subroles.find((sr) => sr.id === subroleId);
        if (!chosen) return;

        // Replace this resource's capabilities with the chosen subrole's capabilities
        const prefix = `${rowKey}:`;
        for (const existing of [...draftSelected]) {
          if (existing.startsWith(prefix)) draftSelected.delete(existing);
        }
        for (const capKey of chosen.capabilities) {
          draftSelected.add(capKey);
        }

        // Cascade-remove any capability in other rows whose prerequisites are no longer met
        let removed = true;
        while (removed) {
          removed = false;
          for (const selectedKey of [...draftSelected]) {
            const deps = prereqMap.get(selectedKey) || [];
            if (deps.some((d) => !draftSelected.has(d))) {
              draftSelected.delete(selectedKey);
              removed = true;
            }
          }
        }
        render();
      });
    });

    container.querySelector('#v2-custom-role-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (draftSelected.size === 0) {
        statusMsg = 'Select at least one capability before saving.';
        statusIsErr = true;
        render();
        return;
      }
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const url = editorMode === 'edit'
          ? `/api/v1/erp/roles/${encodeURIComponent(editingRoleId)}`
          : '/api/v1/erp/roles';
        const method = editorMode === 'edit' ? 'PATCH' : 'POST';
        const selectedSubroles = [];
        for (const [rowKey, list] of resourceSubroleIndex.entries()) {
          const prefix = `${rowKey}:`;
          const selectedInRow = [...draftSelected]
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length));
          if (selectedInRow.length === 0) continue;
          const sig = sortActions(selectedInRow).join('|');
          const matched = list.find((sr) => sr.id === sig);
          if (matched?.key) selectedSubroles.push(matched.key);
        }

        const res = await fetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            name: draftName.trim(),
            description: draftDesc.trim(),
            ...(selectedSubroles.length > 0 ? { subroles: selectedSubroles } : {}),
            capabilities: [...draftSelected],
            accessTiers: [...draftAccessTiers],
            fieldScopes: [...draftFieldScopes],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          statusMsg = data.error || `Failed to save custom role (HTTP ${res.status}).`;
          statusIsErr = true;
        } else {
          statusMsg = editorMode === 'edit'
            ? `Updated custom role "${data.role?.name || draftName}".`
            : `Created custom role "${data.role?.name || draftName}".`;
          statusIsErr = false;
          editorMode = null;
          editingRoleId = null;
          draftSelected = new Set();
          await loadRoles();
        }
      } catch (err) {
        statusMsg = err.message || 'Network error saving custom role.';
        statusIsErr = true;
      } finally {
        busy = false;
        render();
      }
    });
  }

  container.innerHTML = '<p class="v2-muted">Loading Roles &amp; Permissions&hellip;</p>';
  await loadRoles();
  render();
}
