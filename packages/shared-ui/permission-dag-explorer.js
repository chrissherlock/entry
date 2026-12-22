/**
 * Interactive Permission & Separation of Duties Tree Explorer (Admin Duty Only)
 * (`packages/shared-ui/permission-dag-explorer.js`)
 *
 * Projects the formal G_dep Prerequisite DAG and G_sod Undirected Conflict Graph
 * into an intuitive, accessible Module -> Resource -> Capability ARIA tree
 * inside Settings -> People & Access -> Effective Access.
 *
 * - Shared G_dep nodes (e.g. books:tax_code:lookup) appear as clearly badged
 *   prerequisite children with cross-module & "shared by N" indicators.
 * - Undirected G_sod conflicts appear as inline chips with one-click
 *   "Jump ->" navigation that expands and highlights the conflicting branch.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ROLE_LABELS = Object.freeze({
  none: 'No Access',
  viewer: 'Viewer',
  operator: 'Operator',
  approver: 'Approver',
  owner: 'Owner',
  admin: 'Admin Duty',
});

const CONTROL_ROLE_LABELS = Object.freeze({
  maker: 'Maker',
  checker: 'Checker',
  releaser: 'Releaser',
  custodian: 'Custodian',
  observer: 'Observer',
  reconciler: 'Reconciler',
  admin: 'Admin',
});

function formatGovLabel(mode) {
  if (mode === 'SINGLE_OWNER') return 'Single Owner (Solo)';
  if (mode === 'TWO_PARTY_FOUR_EYES') return 'Two-Party (Co-Owner / Four-Eyes)';
  return 'Business (Maker / Checker)';
}

function summarizeUiImpact(cap) {
  if (cap.backendOnly) {
    return {
      shortText: 'Dropdown menus only (no extra screens)',
      tabs: [],
      actions: [],
      isBackendOnly: true,
    };
  }
  const tabs = [];
  const actions = [];
  for (const slot of cap.uiSlots || []) {
    const id = String(slot.id || '');
    const clean = String(slot.label || '').replace(/^(Tab|Action):\s*/i, '');
    if (id.includes('.tab.')) tabs.push(clean);
    else if (id.includes('.action.')) actions.push(clean);
    else actions.push(clean);
  }
  const parts = [];
  if (tabs.length) parts.push(`Opens tab${tabs.length > 1 ? 's' : ''}: ${tabs.join(', ')}`);
  if (actions.length) parts.push(`Enables button${actions.length > 1 ? 's' : ''}: ${actions.join(', ')}`);
  return {
    shortText: parts.length ? parts.join(' · ') : 'No direct UI screen (internal access)',
    tabs,
    actions,
    isBackendOnly: false,
  };
}

export function renderPermissionDagExplorer(container, capPayload, { onOpenUsers, onOpenOrg } = {}) {
  if (!container || !capPayload) return;

  const state = {
    loading: true,
    error: '',
    users: [],
    selectedUserId: capPayload.user?.id || null,
    selectedUser: capPayload.user || null,
    tree: null,
    filterMode: 'granted', // 'all' | 'granted' | 'conflicts'
    search: '',
    expandedModules: new Set(),
    expandedResources: new Set(),
    expandedCaps: new Set(),
    highlightedCapKey: '',
  };

  async function loadTree(userId) {
    state.loading = true;
    state.error = '';
    render();
    try {
      const qs = userId ? `?userId=${encodeURIComponent(String(userId))}` : '';
      const res = await fetch(`/api/v1/erp/permission-tree${qs}`, { credentials: 'same-origin' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Could not load permission tree (HTTP ${res.status}).`);
      }
      const data = await res.json();
      state.users = Array.isArray(data.users) ? data.users : [];
      state.selectedUser = data.selectedUser || null;
      state.selectedUserId = data.selectedUser?.id || userId || null;
      state.tree = data.tree || null;
      state.loading = false;

      // Auto-expand the first module that has conflicts (or first granted module) for immediate utility
      if (state.expandedModules.size === 0 && state.tree?.modules?.length) {
        const firstConflict = state.tree.modules.find((m) => m.conflictCount > 0);
        const firstGranted = state.tree.modules.find((m) => m.grantedCount > 0 || m.inheritedCount > 0);
        const initial = firstConflict || firstGranted || state.tree.modules[0];
        if (initial) {
          state.expandedModules.add(initial.key);
          const firstRes = initial.resources.find((r) => r.conflictCount > 0) || initial.resources[0];
          if (firstRes) state.expandedResources.add(firstRes.key);
        }
      }
    } catch (err) {
      state.loading = false;
      state.error = err.message || 'Could not load permission tree.';
    }
    render();
  }

  function matchesFilter(cap, mod, res) {
    if (state.filterMode === 'granted' && cap.grantState === 'none') return false;
    if (state.filterMode === 'conflicts' && (!cap.conflicts || cap.conflicts.length === 0)) return false;
    const q = state.search.trim().toLowerCase();
    if (!q) return true;
    const haystack = [
      mod.label,
      mod.key,
      res.label,
      cap.label,
      cap.key,
      cap.controlRole,
      ...(cap.uiSlots || []).map((s) => `${s.id} ${s.label}`),
      ...(cap.prerequisites || []).map((p) => `${p.key} ${p.label} ${p.moduleLabel}`),
      ...(cap.conflicts || []).map((c) => `${c.withKey} ${c.withLabel} ${c.reason}`),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  }

  function jumpToCapability(targetCapKey) {
    if (!state.tree || !targetCapKey) return;
    // Ensure node is visible under current filter
    if (state.filterMode === 'conflicts') {
      const targetMod = state.tree.modules.find((m) =>
        m.resources.some((r) => r.capabilities.some((c) => c.key === targetCapKey))
      );
      const targetCap = targetMod?.resources
        .flatMap((r) => r.capabilities)
        .find((c) => c.key === targetCapKey);
      if (targetCap && targetCap.conflicts.length === 0) {
        state.filterMode = 'all';
      }
    } else if (state.filterMode === 'granted') {
      const targetCap = state.tree.modules
        .flatMap((m) => m.resources)
        .flatMap((r) => r.capabilities)
        .find((c) => c.key === targetCapKey);
      if (targetCap && targetCap.grantState === 'none') {
        state.filterMode = 'all';
      }
    }

    for (const mod of state.tree.modules) {
      for (const res of mod.resources) {
        for (const cap of res.capabilities) {
          if (cap.key === targetCapKey) {
            state.expandedModules.add(mod.key);
            state.expandedResources.add(res.key);
            state.expandedCaps.add(cap.key);
            state.highlightedCapKey = targetCapKey;
            render();
            requestAnimationFrame(() => {
              const el = container.querySelector(`[data-tree-cap="${CSS.escape(targetCapKey)}"]`);
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.focus();
              }
            });
            return;
          }
        }
      }
    }
  }

  function renderTreeBody() {
    if (state.loading) {
      return '<p class="v2-muted" role="status">Loading interactive permission tree&hellip;</p>';
    }
    if (state.error) {
      return `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">
        <strong>Could not load permission tree:</strong> ${esc(state.error)}
      </div>`;
    }
    if (!state.tree) {
      return '<p class="v2-muted">No permission data available.</p>';
    }

    const qActive = state.search.trim().length > 0;
    const filteredModules = state.tree.modules
      .map((mod) => {
        const resources = mod.resources
          .map((res) => {
            const capabilities = res.capabilities.filter((cap) => matchesFilter(cap, mod, res));
            return { ...res, capabilities };
          })
          .filter((res) => res.capabilities.length > 0);
        return { ...mod, resources };
      })
      .filter((mod) => mod.resources.length > 0);

    if (filteredModules.length === 0) {
      return `<div class="entry-control-evidence">
        No permissions match the current filter.
        ${state.filterMode !== 'all' ? '<button type="button" class="v2-btn v2-btn--ghost" data-tree-filter="all" style="margin-left:8px;">Show All Capabilities</button>' : ''}
      </div>`;
    }

    const itemsHtml = filteredModules
      .map((mod) => {
        const modExpanded = qActive || state.expandedModules.has(mod.key);
        const roleLabel = ROLE_LABELS[mod.operationalRole] || mod.operationalRole;
        const modPillClass =
          mod.operationalRole === 'none'
            ? 'entry-status-pill--draft'
            : mod.conflictCount > 0 && state.tree.governanceMode === 'DUAL_DUTY_MAKER_CHECKER'
              ? 'entry-status-pill--pending'
              : 'entry-status-pill--posted';

        const resHtml = modExpanded
          ? `<ul role="group" class="v2-ptree-group">
              ${mod.resources
                .map((res) => {
                  const resExpanded = qActive || state.expandedResources.has(res.key);
                  const capHtml = resExpanded
                    ? `<ul role="group" class="v2-ptree-group">
                        ${res.capabilities
                          .map((cap) => {
                            const hasDetails =
                              (cap.prerequisites && cap.prerequisites.length > 0) ||
                              (cap.conflicts && cap.conflicts.length > 0) ||
                              (cap.uiSlots && cap.uiSlots.length > 0);
                            const capExpanded = qActive || state.expandedCaps.has(cap.key);
                            const isHighlighted = state.highlightedCapKey === cap.key;
                            const grantBadge =
                              cap.grantState === 'direct'
                                ? '<span class="v2-ptree-badge v2-ptree-badge--direct">Direct</span>'
                                : cap.grantState === 'inherited'
                                  ? '<span class="v2-ptree-badge v2-ptree-badge--inherited" title="Automatically included because another permission needs it">Auto-Included</span>'
                                  : '<span class="v2-ptree-badge v2-ptree-badge--none">Not Granted</span>';
                            const controlBadge = `<span class="v2-ptree-badge v2-ptree-badge--role">${esc(
                              CONTROL_ROLE_LABELS[cap.controlRole] || cap.controlRole
                            )}</span>`;
                            const sharedBadge =
                              cap.sharedByCount > 1
                                ? `<span class="v2-ptree-badge v2-ptree-badge--shared" title="Needed by ${esc(cap.sharedByCount)} different actions across workspaces">Used by ${esc(cap.sharedByCount)} actions</span>`
                                : '';
                            const conflictCountBadge =
                              cap.conflicts.length > 0
                                ? `<span class="v2-ptree-badge v2-ptree-badge--conflict">&#9888; ${esc(cap.conflicts.length)} ${cap.conflicts.length === 1 ? 'conflict' : 'conflicts'}</span>`
                                : '';

                            const uiImpact = summarizeUiImpact(cap);
                            let detailsHtml = '';
                            if (hasDetails && capExpanded) {
                              const slotsHtml = uiImpact.isBackendOnly
                                ? `<div class="v2-ptree-ux-box">
                                    <div class="v2-ptree-ux-title">What changes in the UI:</div>
                                    <div class="v2-muted">Populates dropdown lists behind the scenes so forms don&rsquo;t break. Does <strong>not</strong> add any tabs, pages, or sidebar items.</div>
                                  </div>`
                                : `<div class="v2-ptree-ux-box">
                                    <div class="v2-ptree-ux-title">What this makes available in the UI:</div>
                                    <div class="v2-ptree-ux-chips">
                                      ${uiImpact.tabs.map((t) => `<span class="v2-ptree-slot v2-ptree-slot--tab">Tab: ${esc(t)}</span>`).join('')}
                                      ${uiImpact.actions.map((a) => `<span class="v2-ptree-slot v2-ptree-slot--action">Button / Form: ${esc(a)}</span>`).join('')}
                                      ${!uiImpact.tabs.length && !uiImpact.actions.length ? '<span class="v2-muted">No standalone screen or button.</span>' : ''}
                                    </div>
                                  </div>`;

                              const prereqHtml =
                                cap.prerequisites.length > 0
                                  ? `<div class="v2-ptree-subblock">
                                      <div class="v2-ptree-subhead">Automatically includes (so forms and menus work properly):</div>
                                      <ul class="v2-ptree-sublist">
                                        ${cap.prerequisites
                                          .map(
                                            (p) => `<li>
                                              <span class="v2-ptree-arrow">&#8627;</span>
                                              <strong>${esc(p.label)}</strong>
                                              ${
                                                p.crossModule
                                                  ? `<span class="v2-ptree-badge v2-ptree-badge--cross">${esc(p.moduleLabel)}</span>`
                                                  : '<span class="v2-muted">(same workspace)</span>'
                                              }
                                              ${
                                                p.sharedByCount > 1
                                                  ? `<span class="v2-muted">&middot; also used by ${esc(p.sharedByCount - 1)} other ${p.sharedByCount - 1 === 1 ? 'action' : 'actions'}</span>`
                                                  : ''
                                              }
                                              <button type="button" class="v2-ptree-jump" data-tree-jump="${esc(p.key)}">View &rarr;</button>
                                            </li>`
                                          )
                                          .join('')}
                                      </ul>
                                    </div>`
                                  : '';

                              const conflictsHtml =
                                cap.conflicts.length > 0
                                  ? `<div class="v2-ptree-subblock v2-ptree-subblock--conflict">
                                      <div class="v2-ptree-subhead">Separation of Duties Warnings:</div>
                                      <ul class="v2-ptree-sublist">
                                        ${cap.conflicts
                                          .map(
                                            (c) => `<li>
                                              <span class="v2-ptree-conflict-chip">${
                                                c.severity === 'BLOCKING' ? 'Blocking' : 'Advisory'
                                              }</span>
                                              Conflicts with <strong>${esc(c.withLabel)}</strong>
                                              <span class="v2-muted">(${esc(c.withModuleLabel)})</span>
                                              <button type="button" class="v2-ptree-jump" data-tree-jump="${esc(c.withKey)}">View conflict &rarr;</button>
                                              <div class="v2-muted" style="font-size:var(--text-xs);margin-top:2px;">${esc(c.reason)}</div>
                                            </li>`
                                          )
                                          .join('')}
                                      </ul>
                                    </div>`
                                  : '';

                              detailsHtml = `<div class="v2-ptree-details" role="group">
                                ${slotsHtml}
                                ${prereqHtml}
                                ${conflictsHtml}
                              </div>`;
                            }

                            return `<li role="treeitem" aria-expanded="${hasDetails ? (capExpanded ? 'true' : 'false') : 'false'}" class="v2-ptree-item v2-ptree-item--cap ${isHighlighted ? 'v2-ptree-item--highlight' : ''}">
                              <button type="button" class="v2-ptree-row" data-tree-cap="${esc(cap.key)}" data-toggle-cap="${esc(cap.key)}" ${hasDetails ? '' : 'aria-disabled="false"'}>
                                <span class="v2-ptree-twist" aria-hidden="true">${hasDetails ? (capExpanded ? '&#9662;' : '&#9656;') : '&bull;'}</span>
                                <span class="v2-ptree-label-col">
                                  <span class="v2-ptree-label">${esc(cap.label)}</span>
                                  <span class="v2-ptree-ux-inline ${uiImpact.isBackendOnly ? 'v2-ptree-ux-inline--muted' : ''}">${esc(uiImpact.shortText)}</span>
                                </span>
                                <span class="v2-ptree-badges">${grantBadge}${controlBadge}${sharedBadge}${conflictCountBadge}</span>
                              </button>
                              ${detailsHtml}
                            </li>`;
                          })
                          .join('')}
                      </ul>`
                    : '';

                  return `<li role="treeitem" aria-expanded="${resExpanded ? 'true' : 'false'}" class="v2-ptree-item v2-ptree-item--res">
                    <button type="button" class="v2-ptree-row" data-toggle-res="${esc(res.key)}">
                      <span class="v2-ptree-twist" aria-hidden="true">${resExpanded ? '&#9662;' : '&#9656;'}</span>
                      <span class="v2-ptree-label">${esc(res.label)}</span>
                      <span class="v2-ptree-badges">
                        <span class="v2-muted" style="font-size:var(--text-xs);">${esc(res.grantedCount)}/${esc(res.capabilities.length)} active</span>
                        ${
                          res.conflictCount > 0
                            ? `<span class="v2-ptree-badge v2-ptree-badge--conflict">&#9888; ${esc(res.conflictCount)}</span>`
                            : ''
                        }
                      </span>
                    </button>
                    ${capHtml}
                  </li>`;
                })
                .join('')}
            </ul>`
          : '';

        // Summarize module-level UI visibility (tabs + buttons unlocked by active capabilities)
        const modActiveCaps = mod.resources.flatMap((r) => r.capabilities).filter((c) => c.grantState !== 'none');
        const modTabs = new Set();
        const modActions = new Set();
        for (const c of modActiveCaps) {
          for (const s of c.uiSlots || []) {
            if (String(s.id).includes('.tab.')) modTabs.add(s.label);
            else if (String(s.id).includes('.action.')) modActions.add(s.label);
          }
        }
        const modUxSummary =
          modTabs.size > 0
            ? `Shown in sidebar · ${modTabs.size} ${modTabs.size === 1 ? 'tab' : 'tabs'} · ${modActions.size} ${modActions.size === 1 ? 'button' : 'buttons'}`
            : modActiveCaps.length > 0
              ? 'Hidden from sidebar · dropdown lookups only'
              : 'Hidden from sidebar';

        return `<li role="treeitem" aria-expanded="${modExpanded ? 'true' : 'false'}" class="v2-ptree-item v2-ptree-item--mod">
          <button type="button" class="v2-ptree-row v2-ptree-row--mod" data-toggle-mod="${esc(mod.key)}">
            <span class="v2-ptree-twist" aria-hidden="true">${modExpanded ? '&#9662;' : '&#9656;'}</span>
            <span class="v2-ptree-label-col">
              <span class="v2-ptree-label"><strong>${esc(mod.label)}</strong></span>
              <span class="v2-ptree-ux-inline ${modTabs.size === 0 ? 'v2-ptree-ux-inline--muted' : ''}">${esc(modUxSummary)}</span>
            </span>
            <span class="v2-ptree-badges">
              <span class="entry-status-pill ${modPillClass}">${esc(roleLabel)}${mod.domainRole ? ` (${esc(mod.domainRole)})` : ''}</span>
              <span class="v2-muted" style="font-size:var(--text-xs);">${esc(mod.grantedCount + mod.inheritedCount)}/${esc(mod.totalCount)}</span>
              ${
                mod.conflictCount > 0
                  ? `<span class="v2-ptree-badge v2-ptree-badge--conflict">&#9888; ${esc(mod.conflictCount)} ${mod.conflictCount === 1 ? 'conflict' : 'conflicts'}</span>`
                  : ''
              }
            </span>
          </button>
          ${resHtml}
        </li>`;
      })
      .join('');

    return `<ul role="tree" aria-label="Effective Permissions and Separation of Duties Tree" class="v2-ptree">
      ${itemsHtml}
    </ul>`;
  }

  function render() {
    const summary = state.tree?.summary || {
      directCount: (capPayload.capabilities || []).length,
      inheritedCount: 0,
      effectiveCount: (capPayload.capabilities || []).length,
      conflictEdgeCount: (capPayload.sodConflicts || []).length,
    };
    const govMode = state.tree?.governanceMode || capPayload.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const isAdminSession = String(capPayload.activeDuty || '').toLowerCase() === 'admin';

    const userSelectHtml =
      state.users.length > 0
        ? `<label class="v2-ptree-user-picker">
            <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Inspect User:</span>
            <select id="v2-ptree-user-select" class="v2-input" style="min-width:200px;">
              ${state.users
                .map(
                  (u) => `<option value="${esc(u.id)}" ${Number(u.id) === Number(state.selectedUserId) ? 'selected' : ''}>${esc(u.displayName)} (@${esc(u.username)})${u.hasAdminDuty ? ' · Admin' : ''}</option>`
                )
                .join('')}
            </select>
          </label>`
        : '';

    container.innerHTML = `<section class="v2-card" aria-labelledby="dag-explorer-title">
      <div class="v2-card-header" style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
        <div>
          <h2 id="dag-explorer-title">Effective Access &amp; Permission Tree</h2>
          <p class="v2-muted">See exactly what this person can view, create, and approve in every workspace — including extra permissions automatically included so forms work properly, and any Separation of Duties warnings.</p>
        </div>
        ${userSelectHtml}
      </div>

      <div class="v2-metrics-strip" style="margin-bottom:16px;">
        <div class="v2-metric-cell">
          <div class="v2-metric-label">Governance Mode</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${esc(formatGovLabel(govMode))}</div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-label">Effective Permissions</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${esc(summary.effectiveCount)} <span class="v2-muted" style="font-size:var(--text-xs);font-weight:400;">(${esc(summary.directCount)} direct &middot; ${esc(summary.inheritedCount)} auto-included)</span></div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-label">SoD Warnings</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${
            summary.conflictEdgeCount === 0
              ? 'None'
              : `${esc(summary.conflictEdgeCount)} ${govMode === 'SINGLE_OWNER' ? 'advisory' : 'active'}`
          }</div>
        </div>
      </div>

      <div class="entry-control-evidence" style="margin-bottom:14px;">
        <strong>How to read this tree:</strong> Click any workspace below to expand its areas and individual actions.
        <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:var(--text-xs);align-items:center;">
          <span><span class="v2-ptree-badge v2-ptree-badge--direct">Direct</span> Granted by this person&rsquo;s assigned role.</span>
          <span><span class="v2-ptree-badge v2-ptree-badge--inherited">Auto-Included</span> Added automatically so dropdowns and forms work (without opening extra workspaces).</span>
          <span><span class="v2-ptree-badge v2-ptree-badge--conflict">&#9888; Conflict</span> Two actions that shouldn&rsquo;t belong to the same person under Maker / Checker rules.</span>
        </div>
      </div>

      ${
        isAdminSession
          ? '<div class="entry-control-evidence" style="margin-bottom:14px;"><strong>Admin Duty Isolation:</strong> Day-to-day workspaces stay hidden while signed in under Admin Duty. This tree previews what the selected person can do when signed in as an Operator.</div>'
          : ''
      }

      <div class="v2-ptree-toolbar">
        <div class="v2-ptree-filters" role="group" aria-label="Filter permissions">
          <button type="button" class="v2-btn ${state.filterMode === 'granted' ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-tree-filter="granted">Granted Only</button>
          <button type="button" class="v2-btn ${state.filterMode === 'conflicts' ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-tree-filter="conflicts">Conflicts Only${summary.conflictEdgeCount ? ` (${esc(summary.conflictEdgeCount)})` : ''}</button>
          <button type="button" class="v2-btn ${state.filterMode === 'all' ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-tree-filter="all">All Permissions</button>
        </div>
        <div class="v2-ptree-toolbar-right">
          <input type="search" id="v2-ptree-search" class="v2-input" placeholder="Search workspaces, actions, or buttons&hellip;" value="${esc(state.search)}" aria-label="Search permissions" />
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ptree-expand-all">Expand All</button>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ptree-collapse-all">Collapse All</button>
        </div>
      </div>

      <div class="v2-ptree-wrap">${renderTreeBody()}</div>

      <div class="v2-wb-actions" style="margin-top:16px;">
        <button type="button" class="v2-btn v2-btn--secondary" data-v2-goto-users="true">Edit User Roles &rarr;</button>
        <button type="button" class="v2-btn v2-btn--ghost" data-v2-goto-org="true">Change Governance Mode &rarr;</button>
      </div>
    </section>`;

    bindEvents();
  }

  function bindEvents() {
    container.querySelector('#v2-ptree-user-select')?.addEventListener('change', (e) => {
      state.expandedModules.clear();
      state.expandedResources.clear();
      state.expandedCaps.clear();
      state.highlightedCapKey = '';
      loadTree(e.target.value);
    });

    container.querySelectorAll('[data-tree-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filterMode = btn.getAttribute('data-tree-filter') || 'granted';
        render();
      });
    });

    const searchInput = container.querySelector('#v2-ptree-search');
    searchInput?.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      state.search = e.target.value;
      render();
      const restored = container.querySelector('#v2-ptree-search');
      if (restored) {
        restored.focus();
        if (typeof pos === 'number') restored.setSelectionRange(pos, pos);
      }
    });

    container.querySelector('#v2-ptree-expand-all')?.addEventListener('click', () => {
      if (!state.tree) return;
      for (const mod of state.tree.modules) {
        state.expandedModules.add(mod.key);
        for (const res of mod.resources) {
          state.expandedResources.add(res.key);
          for (const cap of res.capabilities) {
            state.expandedCaps.add(cap.key);
          }
        }
      }
      render();
    });

    container.querySelector('#v2-ptree-collapse-all')?.addEventListener('click', () => {
      state.expandedModules.clear();
      state.expandedResources.clear();
      state.expandedCaps.clear();
      state.highlightedCapKey = '';
      render();
    });

    container.querySelectorAll('[data-toggle-mod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-toggle-mod');
        if (state.expandedModules.has(key)) state.expandedModules.delete(key);
        else state.expandedModules.add(key);
        render();
      });
    });

    container.querySelectorAll('[data-toggle-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-toggle-res');
        if (state.expandedResources.has(key)) state.expandedResources.delete(key);
        else state.expandedResources.add(key);
        render();
      });
    });

    container.querySelectorAll('[data-toggle-cap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-toggle-cap');
        if (state.expandedCaps.has(key)) state.expandedCaps.delete(key);
        else state.expandedCaps.add(key);
        render();
      });
    });

    container.querySelectorAll('[data-tree-jump]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToCapability(btn.getAttribute('data-tree-jump'));
      });
    });

    container.querySelectorAll('[data-v2-goto-users]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof onOpenUsers === 'function') onOpenUsers();
      });
    });

    container.querySelectorAll('[data-v2-goto-org]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof onOpenOrg === 'function') onOpenOrg();
      });
    });

    // Keyboard navigation for ARIA tree rows
    const rows = [...container.querySelectorAll('.v2-ptree-row')];
    rows.forEach((row, idx) => {
      row.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' && rows[idx + 1]) {
          e.preventDefault();
          rows[idx + 1].focus();
        } else if (e.key === 'ArrowUp' && rows[idx - 1]) {
          e.preventDefault();
          rows[idx - 1].focus();
        } else if (e.key === 'ArrowRight') {
          const item = row.closest('[role="treeitem"]');
          if (item && item.getAttribute('aria-expanded') === 'false') {
            e.preventDefault();
            row.click();
          }
        } else if (e.key === 'ArrowLeft') {
          const item = row.closest('[role="treeitem"]');
          if (item && item.getAttribute('aria-expanded') === 'true') {
            e.preventDefault();
            row.click();
          }
        }
      });
    });
  }

  loadTree(state.selectedUserId);
}
