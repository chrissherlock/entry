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

function renderSodConflictsPanel(sodConflicts, moduleLabelMap, { defaultOpen = false } = {}) {
  if (!Array.isArray(sodConflicts) || sodConflicts.length === 0) return '';

  // Group by scope -> conflictType -> unique human-readable pairs
  const byScope = new Map();
  let uniqueConflictCount = 0;
  for (const c of sodConflicts) {
    const { scope, conflictType } = parseSodConflictSummary(c, moduleLabelMap);
    if (!byScope.has(scope)) byScope.set(scope, new Map());
    const typeMap = byScope.get(scope);
    if (!typeMap.has(conflictType)) {
      typeMap.set(conflictType, new Set());
      uniqueConflictCount += 1;
    }
    if (c.a && c.b) {
      typeMap.get(conflictType).add(`${formatCapabilityLabel(c.a)} ↔ ${formatCapabilityLabel(c.b)}`);
    }
  }

  const sortedScopes = [...byScope.entries()].sort((a, b) => {
    if (a[0] === 'Cross-Module') return 1;
    if (b[0] === 'Cross-Module') return -1;
    return a[0].localeCompare(b[0]);
  });

  const rowsHtml = sortedScopes
    .map(([scope, typeMap], scopeIdx) => {
      const entries = [...typeMap.entries()];
      return entries
        .map(([conflictType, pairs], idx) => {
          const isFirst = idx === 0;
          const borderTop = isFirst && scopeIdx > 0
            ? 'border-top:1px solid var(--ux-border-strong);'
            : 'border-top:1px solid var(--ux-border);';
          const pairsHtml = [...pairs]
            .map((p) => `<div style="padding:1px 0;">${esc(p)}</div>`)
            .join('');
          return `<tr>
            <td style="${borderTop}padding:6px 12px 6px 0;font-weight:600;white-space:nowrap;width:170px;vertical-align:top;">${isFirst ? esc(scope) : ''}</td>
            <td style="${borderTop}padding:6px 12px;color:var(--ux-text-secondary);width:200px;vertical-align:top;">${esc(conflictType)}</td>
            <td style="${borderTop}padding:6px 0 6px 12px;vertical-align:top;">${pairsHtml}</td>
          </tr>`;
        })
        .join('');
    })
    .join('');

  return `<details ${defaultOpen ? 'open' : ''} style="margin-top:12px;border:1px solid var(--ux-border);border-left:3px solid var(--ux-warning,#d97706);border-radius:8px;background:var(--ux-surface);padding:10px 14px;">
    <summary style="cursor:pointer;font-weight:600;font-size:var(--text-xs);">
      ${esc(uniqueConflictCount)} Separation of Duties conflict${uniqueConflictCount === 1 ? '' : 's'} (${esc(sodConflicts.length)} permission pair${sodConflicts.length === 1 ? '' : 's'})${defaultOpen ? '' : ' — click to review'}
    </summary>
    <div style="margin-top:10px;overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
        <thead>
          <tr>
            <th scope="col" style="text-align:left;padding:4px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Scope</th>
            <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Conflict</th>
            <th scope="col" style="text-align:left;padding:4px 0 6px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Conflicting Permissions</th>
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
    .sort((a, b) => (moduleLabelMap.get(a[0]) || a[0]).localeCompare(moduleLabelMap.get(b[0]) || b[0]))
    .map(([modKey, resMap], modIdx) => {
      const modLabel = moduleLabelMap.get(modKey) || titleCase(modKey);
      const orderedNames = sortResourcesTopologically([...resMap.keys()], modKey, prereqMap);
      const resources = orderedNames.map((name) => [name, resMap.get(name)]);
      return resources
        .map(([res, actions], resIdx) => {
          const isFirst = resIdx === 0;
          const borderTop = isFirst && modIdx > 0 ? 'border-top:1px solid var(--ux-border-strong);' : 'border-top:1px solid var(--ux-border);';
          const actionText = sortActions(actions).map(formatActionLabel).join(' · ');
          return `<tr>
            <td style="${borderTop}padding:6px 12px 6px 0;font-weight:600;white-space:nowrap;width:190px;vertical-align:top;">${isFirst ? esc(modLabel) : ''}</td>
            <td style="${borderTop}padding:6px 12px;color:var(--ux-text-secondary);white-space:nowrap;width:165px;vertical-align:top;">${esc(formatResourceLabel(res, modKey))}</td>
            <td style="${borderTop}padding:6px 0 6px 12px;font-size:var(--text-sm);vertical-align:top;">${esc(actionText)}</td>
          </tr>`;
        })
        .join('');
    })
    .join('');

  const sodNote = renderSodConflictsPanel(sodConflicts, moduleLabelMap);

  return `<div style="padding:4px 0 6px;">
    ${
      rowsHtml
        ? `<table style="width:100%;border-collapse:collapse;font-size:var(--text-xs);">
            <thead>
              <tr>
                <th scope="col" style="text-align:left;padding:4px 12px 6px 0;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Module</th>
                <th scope="col" style="text-align:left;padding:4px 12px 6px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ux-text-secondary);">Resource</th>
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

export async function renderV2RolesManager(container, capPayload = {}) {
  if (!container) return;

  let payload = null;
  let loadError = '';
  let statusMsg = '';
  let statusIsErr = false;
  let filterText = '';
  let expandedRoleKey = null;
  let editorMode = null; // null | 'create' | 'edit'
  let editingRoleId = null;
  let draftName = '';
  let draftDesc = '';
  let draftSelected = new Set();
  let busy = false;

  const prereqMap = new Map();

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
  }

  function openCreateEditor() {
    editorMode = 'create';
    editingRoleId = null;
    draftName = '';
    draftDesc = '';
    draftSelected = new Set();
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
    statusMsg = '';
    statusIsErr = false;
    render();
  }

  function closeEditor() {
    editorMode = null;
    editingRoleId = null;
    draftSelected = new Set();
    render();
  }

  function renderEditor() {
    const moduleLabelMap = new Map(
      (payload?.capabilityCatalog || []).map((m) => [m.module, m.label])
    );
    const effective = computeClientClosure([...draftSelected], prereqMap);
    const conflicts = computeClientSodConflicts(effective, payload?.sodEdges || []);
    const conflictingCapKeys = new Set();
    for (const c of conflicts) {
      if (c.a) conflictingCapKeys.add(c.a);
      if (c.b) conflictingCapKeys.add(c.b);
    }

    const modulePickersHtml = (payload?.capabilityCatalog || [])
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
            const sortedCaps = [...caps].sort((a, b) => {
              const ia = ACTION_SORT_ORDER.indexOf(a.action);
              const ib = ACTION_SORT_ORDER.indexOf(b.action);
              if (ia !== -1 && ib !== -1) return ia - ib;
              return a.action.localeCompare(b.action);
            });
            const externalReqGroups = new Map();
            const checkboxesHtml = sortedCaps
              .map((cap) => {
                const prereqs = prereqMap.get(cap.key) || [];
                const missingPrereqs = prereqs.filter((p) => !draftSelected.has(p));
                const isChecked = draftSelected.has(cap.key);
                const isLocked = !isChecked && missingPrereqs.length > 0;
                const tooltip = isLocked
                  ? `Requires: ${missingPrereqs.map((p) => formatCapabilityLabel(p, mod.module, moduleLabelMap)).join(', ')}`
                  : formatCapabilityLabel(cap.key);

                if (isLocked) {
                  const externalMissing = missingPrereqs.filter((p) => {
                    const [pMod, pRes] = String(p).split(':');
                    return pMod !== mod.module || pRes !== resource;
                  });
                  if (externalMissing.length > 0) {
                    const groupKey = externalMissing.join('|');
                    if (!externalReqGroups.has(groupKey)) {
                      externalReqGroups.set(groupKey, { actions: [], prereqs: externalMissing });
                    }
                    externalReqGroups.get(groupKey).actions.push(formatActionLabel(cap.action));
                  }
                }

                const isInConflict = isChecked && conflictingCapKeys.has(cap.key);
                return `<label title="${esc(tooltip)}" style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 0;cursor:${isLocked ? 'not-allowed' : 'pointer'};opacity:${isLocked ? '0.45' : '1'};font-size:var(--text-sm);white-space:nowrap;${isInConflict ? 'color:var(--ux-warning-text,#92400e);font-weight:600;' : ''}">
                  <input type="checkbox" data-cap-toggle="${esc(cap.key)}" ${isChecked ? 'checked' : ''} ${isLocked ? 'disabled' : ''} />
                  <span>${esc(formatActionLabel(cap.action))}</span>
                </label>`;
              })
              .join('');

            const externalHintHtml = externalReqGroups.size > 0
              ? `<div style="margin-top:2px;font-size:12px;color:var(--ux-text-secondary);line-height:1.45;">${[...externalReqGroups.values()]
                  .map(({ actions, prereqs }) => {
                    const verb = actions.length === 1 ? 'requires' : 'require';
                    const linksHtml = prereqs
                      .map((p) => `<button type="button" data-grant-prereq="${esc(p)}" style="background:none;border:none;padding:0;font:inherit;color:var(--ux-accent,#2563eb);text-decoration:underline;cursor:pointer;">${esc(formatCapabilityLabel(p, mod.module, moduleLabelMap))}</button>`)
                      .join(' + ');
                    return `<span>${esc(actions.join(', '))} ${verb} ${linksHtml}</span>`;
                  })
                  .join(' <span style="opacity:0.5;">·</span> ')}</div>`
              : '';

            const rowCapSet = new Set(sortedCaps.map((c) => c.key));
            const rowConflicts = conflicts.filter((c) => rowCapSet.has(c.a) || rowCapSet.has(c.b));
            let rowConflictHtml = '';
            if (rowConflicts.length > 0) {
              const grouped = new Map();
              for (const c of rowConflicts) {
                const { conflictType } = parseSodConflictSummary(c, moduleLabelMap);
                if (!grouped.has(conflictType)) grouped.set(conflictType, new Set());
                grouped.get(conflictType).add(
                  `${formatCapabilityLabel(c.a, mod.module, moduleLabelMap)} ↔ ${formatCapabilityLabel(c.b, mod.module, moduleLabelMap)}`
                );
              }
              const itemsHtml = [...grouped.entries()]
                .map(([type, pairs]) => `<div><strong>SoD conflict (${esc(type)}):</strong> ${esc([...pairs].join(', '))}</div>`)
                .join('');
              rowConflictHtml = `<div data-row-sod-conflict="true" style="margin-top:4px;padding:2px 0 2px 8px;border-left:2px solid var(--ux-warning,#d97706);font-size:12px;color:var(--ux-warning-text,#92400e);line-height:1.45;">${itemsHtml}</div>`;
            }

            const borderTop = idx > 0 ? 'border-top:1px solid var(--ux-border);' : '';
            return `<tr>
              <td style="${borderTop}padding:6px 14px 6px 0;font-weight:600;font-size:var(--text-xs);color:var(--ux-text-secondary);white-space:nowrap;width:165px;vertical-align:top;">${esc(formatResourceLabel(resource, mod.module))}</td>
              <td style="${borderTop}padding:4px 0 6px;vertical-align:top;">
                <div style="display:flex;flex-wrap:wrap;gap:2px 10px;align-items:center;">${checkboxesHtml}</div>
                ${externalHintHtml}
                ${rowConflictHtml}
              </td>
            </tr>`;
          })
          .join('');
        return `<fieldset style="border:1px solid var(--ux-border);border-radius:8px;padding:8px 14px;margin:0;">
          <legend style="font-weight:600;font-size:var(--text-xs);padding:0 6px;">${esc(mod.label)}</legend>
          <table style="width:100%;border-collapse:collapse;">
            <tbody>${resourceRowsHtml}</tbody>
          </table>
        </fieldset>`;
      })
      .join('');

    const sodPreviewHtml = conflicts.length > 0
      ? renderSodConflictsPanel(conflicts, moduleLabelMap, { defaultOpen: true })
      : effective.length > 0
        ? '<div class="entry-control-evidence" role="status"><strong>SoD Clean:</strong> No separation-of-duties conflicts detected in this permission set.</div>'
        : '';

    return `<form id="v2-custom-role-form" class="v2-card" style="border-color:var(--ux-accent);margin-bottom:16px;">
      <div class="v2-card-header" style="margin-bottom:12px;">
        <div>
          <h3>${editorMode === 'edit' ? 'Edit Custom Role' : 'Create Custom Role'}</h3>
          <p class="v2-muted">Tick prerequisite permissions (e.g. Look up → View → Create / Manage) to unlock dependent actions. Unticking a prerequisite automatically clears permissions that depend on it.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-role-cancel-btn">Cancel</button>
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
      <div class="entry-control-evidence" style="margin-bottom:12px;">
        <strong>Selected:</strong> ${esc(draftSelected.size)} permission${draftSelected.size === 1 ? '' : 's'}
      </div>
      ${sodPreviewHtml}
      <div class="v2-stack" style="gap:10px;margin:12px 0 16px;">
        ${modulePickersHtml}
      </div>
      <div class="v2-wb-actions">
        <button type="submit" class="v2-btn v2-btn--primary" id="v2-role-save-btn" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : editorMode === 'edit' ? 'Save Changes' : 'Create Role'}</button>
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-role-clear-btn">Clear Selection</button>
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
    const domainRoles = (payload.domainRoles || []).filter((r) => {
      if (!q) return true;
      return `${r.moduleLabel} ${r.label} ${r.key} ${(r.capabilities || []).join(' ')}`.toLowerCase().includes(q);
    });

    const moduleLabelMap = new Map(
      (payload.capabilityCatalog || []).map((m) => [m.module, m.label])
    );

    const customRowsHtml = customRoles.length === 0
      ? '<tr><td colspan="5" class="v2-muted">No custom roles created yet. Click <strong>+ New Custom Role</strong> to compose one from the Permission DAG.</td></tr>'
      : customRoles
          .map((role) => {
            const isExpanded = expandedRoleKey === `custom:${role.id}`;
            const detailRow = isExpanded
              ? `<tr><td colspan="5" style="background:var(--ux-bg-subtle,transparent);padding:12px 14px;">${renderGroupedCapabilitiesPanel(role.effectiveCapabilities, moduleLabelMap, role.sodConflicts, prereqMap)}</td></tr>`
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
            <button type="button" class="v2-btn v2-btn--ghost" data-expand-role="builtin:${esc(role.key)}">${isExpanded ? 'Hide' : 'Inspect'}</button>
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
            <strong>${esc(dr.label)}</strong> <span class="v2-mono v2-muted">(${esc(dr.key)})</span>
          </td>
          <td>${esc(dr.moduleLabel)}</td>
          <td>${esc((dr.capabilities || []).length)} capabilities</td>
          <td>${sodBadge(dr.sodConflicts)}</td>
          <td class="v2-action-cell">
            <button type="button" class="v2-btn v2-btn--ghost" data-expand-role="${esc(key)}">${isExpanded ? 'Hide' : 'Inspect'}</button>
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
        <h4 style="margin:8px 0;">Specialized Module Domain Roles (${esc(domainRoles.length)})</h4>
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
    container.querySelector('#v2-role-clear-btn')?.addEventListener('click', () => {
      draftSelected = new Set();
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

    container.querySelectorAll('[data-cap-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const capKey = cb.getAttribute('data-cap-toggle');
        if (cb.checked) {
          draftSelected.add(capKey);
        } else {
          draftSelected.delete(capKey);
          // Cascade-uncheck any selected permission whose prerequisites are no longer satisfied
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
            capabilities: [...draftSelected],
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
