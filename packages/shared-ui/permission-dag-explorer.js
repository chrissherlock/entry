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
    canViewFullDag: Boolean(capPayload.capabilities?.includes('settings:dag:read') || capPayload.isErpAdmin),
    tree: null,
    filterMode: 'granted', // 'all' | 'granted' | 'conflicts'
    viewMode: 'tree', // 'tree' | 'chart' | 'screens'
    chartScope: 'all', // 'all' | moduleKey (drill-down)
    selectedChartMod: '',
    selectedScreenMod: '',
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
      if (typeof data.canViewFullDag === 'boolean') {
        state.canViewFullDag = data.canViewFullDag;
      }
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

  function renderScreenDagChart() {
    if (state.loading) {
      return '<p class="v2-muted" role="status">Loading screen map&hellip;</p>';
    }
    if (state.error) {
      return `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">
        <strong>Could not load screen map:</strong> ${esc(state.error)}
      </div>`;
    }
    const tree = state.tree;
    if (!tree) return '<p class="v2-muted">No screen data available.</p>';

    // Build per-module screen model from the user's resolved UI slots
    const screenMods = (tree.modules || []).map((mod) => {
      const activeCaps = (mod.resources || [])
        .flatMap((r) => r.capabilities)
        .filter((c) => c.grantState !== 'none');
      const tabs = [];
      const actions = [];
      const seenT = new Set();
      const seenA = new Set();
      for (const c of activeCaps) {
        for (const s of c.uiSlots || []) {
          const id = String(s.id || '');
          const clean = String(s.label || '').replace(/^(Tab|Action):\s*/i, '');
          if (id.includes('.tab.') && !seenT.has(clean)) {
            seenT.add(clean);
            tabs.push({ id, label: clean, capKey: c.key });
          } else if (id.includes('.action.') && !seenA.has(clean)) {
            seenA.add(clean);
            actions.push({ id, label: clean, capKey: c.key, controlRole: c.controlRole });
          }
        }
      }
      return {
        key: mod.key,
        label: mod.label,
        visible: tabs.length > 0,
        tabs,
        actions,
      };
    });

    const visibleMods = screenMods.filter((m) => m.visible);
    const hiddenMods = screenMods.filter((m) => !m.visible);

    if (visibleMods.length === 0) {
      return `<div class="entry-control-evidence">
        <strong>Zero-Permission Screen Fallback:</strong> This user currently has no visible operational workspaces — signing in lands directly on the empty-access guidance screen (or Settings if Admin Duty is enabled).
      </div>`;
    }

    // Known cross-screen handoff journeys between visible workspaces
    const HANDOFF_EDGES = [
      { from: 'payables', to: 'treasury', label: 'Payment Batch → Bank Settlement' },
      { from: 'receivables', to: 'treasury', label: 'Customer Receipt → Bank Reconciliation' },
      { from: 'loans', to: 'treasury', label: 'Offset Account → Daily Cleared Balance' },
      { from: 'payroll', to: 'leases', label: 'Pay Run → Novated Deduction Ack' },
      { from: 'projects', to: 'assets', label: 'CapEx CIP → Commission Fixed Asset' },
      { from: 'payables', to: 'books', label: 'Approved Bill → Books Journal' },
      { from: 'receivables', to: 'books', label: 'Issued Invoice → Books Journal' },
      { from: 'treasury', to: 'books', label: 'Bank Transfer → Books Journal' },
    ];
    const visKeySet = new Set(visibleMods.map((m) => m.key));
    const activeHandoffs = HANDOFF_EDGES.filter((h) => visKeySet.has(h.from) && visKeySet.has(h.to));

    const selected = state.selectedScreenMod;
    const rowH = 66;
    const topPad = 58;
    const svgHeight = Math.max(380, topPad + visibleMods.length * rowH + 40);
    const svgWidth = 1040;

    // Column 1: Entry.ERP Shell & Overview
    const shellY = Math.round(svgHeight / 2) - 44;
    const overviewY = shellY + 86;

    // Column 2: Workspace Screens (with Tab pills)
    const modY = new Map();
    visibleMods.forEach((m, i) => {
      modY.set(m.key, topPad + i * rowH + 26);
    });

    // Shell -> Each visible workspace screen
    const shellPaths = visibleMods
      .map((m) => {
        const y2 = modY.get(m.key);
        const active = !selected || selected === m.key;
        return `<path d="M 218 ${shellY} C 266 ${shellY}, 272 ${y2}, 318 ${y2}" fill="none" stroke="#0f4c3a" stroke-width="${selected === m.key ? '2.4' : '1.5'}" opacity="${active ? '0.85' : '0.16'}" marker-end="url(#screen-arrow-green)"/>`;
      })
      .join('\n');

    // Workspace Screen -> Forms & Action Drawers (Column 3)
    const actionPaths = visibleMods
      .map((m) => {
        if (m.actions.length === 0) return '';
        const y = modY.get(m.key);
        const active = !selected || selected === m.key;
        return `<path d="M 632 ${y} L 692 ${y}" fill="none" stroke="#2563eb" stroke-width="${selected === m.key ? '2.4' : '1.6'}" opacity="${active ? '0.88' : '0.16'}" marker-end="url(#screen-arrow-blue)"/>`;
      })
      .join('\n');

    // Cross-screen handoff arcs along right edge of Column 2
    const handoffArcs = activeHandoffs
      .map((h, idx) => {
        const y1 = modY.get(h.from);
        const y2 = modY.get(h.to);
        if (y1 == null || y2 == null) return '';
        const active = !selected || selected === h.from || selected === h.to;
        const opacity = active ? '0.85' : '0.12';
        const midY = (y1 + y2) / 2;
        const bulgeX = 636 + ((idx % 3) + 1) * 14;
        return `<path d="M 632 ${y1} C ${bulgeX} ${midY}, ${bulgeX} ${midY}, 632 ${y2}" fill="none" stroke="#7c3aed" stroke-width="1.6" stroke-dasharray="4 3" opacity="${opacity}"><title>${esc(h.label)}</title></path>`;
      })
      .join('\n');

    const col1Svg = `<g>
      <rect x="24" y="${shellY - 26}" width="194" height="52" rx="10" fill="#0f4c3a"/>
      <text x="121" y="${shellY - 4}" text-anchor="middle" font-size="13" font-weight="700" fill="#ffffff">Entry.ERP Shell</text>
      <text x="121" y="${shellY + 13}" text-anchor="middle" font-size="11" fill="#d1fae5">Left Sidebar (${esc(visibleMods.length)} screens)</text>
      <line x1="121" y1="${shellY + 26}" x2="121" y2="${overviewY - 24}" stroke="#0f4c3a" stroke-width="1.6" marker-end="url(#screen-arrow-green)"/>
      <rect x="24" y="${overviewY - 22}" width="194" height="44" rx="8" fill="#ffffff" stroke="#0f4c3a" stroke-width="1.3"/>
      <text x="121" y="${overviewY - 3}" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Overview Screen</text>
      <text x="121" y="${overviewY + 12}" text-anchor="middle" font-size="10.5" fill="#475569">Home KPIs &amp; Attention</text>
    </g>`;

    const col2Svg = visibleMods
      .map((m) => {
        const y = modY.get(m.key);
        const isSel = selected === m.key;
        const tabSummary = m.tabs.map((t) => t.label).join(' · ');
        const trimmedTabs = tabSummary.length > 44 ? `${tabSummary.slice(0, 43)}…` : tabSummary;
        return `<g class="v2-pchart-node" data-screen-select="${esc(m.key)}" style="cursor:pointer;">
          <rect x="322" y="${y - 24}" width="310" height="48" rx="8" fill="${isSel ? '#eff6ff' : '#ffffff'}" stroke="${isSel ? '#1d4ed8' : '#0f4c3a'}" stroke-width="${isSel ? '2.2' : '1.3'}"/>
          <text x="336" y="${y - 5}" font-size="13" font-weight="700" fill="#0f172a">${esc(m.label)} Screen</text>
          <text x="336" y="${y + 13}" font-size="10.5" fill="#475569">Tabs: ${esc(trimmedTabs)}</text>
        </g>`;
      })
      .join('\n');

    const col3Svg = visibleMods
      .map((m) => {
        const y = modY.get(m.key);
        const isSel = selected === m.key;
        if (m.actions.length === 0) {
          return `<g class="v2-pchart-node" data-screen-select="${esc(m.key)}" style="cursor:pointer;">
            <rect x="696" y="${y - 22}" width="320" height="44" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="4 3"/>
            <text x="710" y="${y + 4}" font-size="11.5" fill="#64748b">Read-Only Screen (no create/approve forms)</text>
          </g>`;
        }
        const actSummary = m.actions.map((a) => a.label).join(' · ');
        const trimmedActs = actSummary.length > 46 ? `${actSummary.slice(0, 45)}…` : actSummary;
        return `<g class="v2-pchart-node" data-screen-select="${esc(m.key)}" style="cursor:pointer;">
          <rect x="696" y="${y - 24}" width="320" height="48" rx="8" fill="${isSel ? '#dbeafe' : '#f8fafc'}" stroke="#2563eb" stroke-width="${isSel ? '2.2' : '1.2'}"/>
          <text x="710" y="${y - 5}" font-size="12" font-weight="700" fill="#1e3a8a">${esc(m.actions.length)} Inline Form${m.actions.length === 1 ? '' : 's'} / Action${m.actions.length === 1 ? '' : 's'}</text>
          <text x="710" y="${y + 13}" font-size="10.5" fill="#475569">${esc(trimmedActs)}</text>
        </g>`;
      })
      .join('\n');

    const selMod = visibleMods.find((m) => m.key === selected);
    const detailPanelHtml = selMod
      ? `<div class="entry-control-evidence" style="margin-top:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
            <strong>${esc(selMod.label)} Screen Breakdown</strong>
            <div style="display:flex;gap:8px;">
              <button type="button" class="v2-btn v2-btn--secondary" data-chart-drill="${esc(selMod.key)}" data-switch-to-chart="true">View Permission DAG &rarr;</button>
              <button type="button" class="v2-btn v2-btn--ghost" id="v2-pscreen-clear-sel">Show All Screens</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;font-size:var(--text-xs);">
            <span class="v2-muted" style="font-weight:600;">Tabs:</span>
            ${selMod.tabs.map((t) => `<span class="v2-ptree-slot v2-ptree-slot--tab">${esc(t.label)}</span>`).join('')}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:var(--text-xs);">
            <span class="v2-muted" style="font-weight:600;">Forms &amp; Buttons:</span>
            ${selMod.actions.length ? selMod.actions.map((a) => `<span class="v2-ptree-slot v2-ptree-slot--action">${esc(a.label)}</span>`).join('') : '<span class="v2-muted">View only</span>'}
          </div>
        </div>`
      : '<p class="v2-muted" style="margin:8px 0 0;font-size:var(--text-xs);">Green arrows = Sidebar navigation · Blue arrows = Forms &amp; action buttons opened from each screen · Dashed purple arcs = Cross-workspace handoffs. Click any screen box to inspect its exact tabs and forms.</p>';

    const hiddenHtml =
      hiddenMods.length > 0
        ? `<div class="v2-muted" style="margin-top:8px;font-size:var(--text-xs);">
            <strong>Hidden from this user&rsquo;s sidebar (no dead doors):</strong> ${esc(hiddenMods.map((m) => m.label).join(', '))}
          </div>`
        : '';

    return `<div class="v2-pchart-wrap">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" role="img" aria-label="Entry.ERP Screen and Navigation Flow DAG" class="v2-pchart-svg">
        <defs>
          <marker id="screen-arrow-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#0f4c3a"/>
          </marker>
          <marker id="screen-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
          </marker>
        </defs>
        <rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" rx="10" fill="#f8fafc"/>
        <text x="24" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">1. SHELL &amp; SIDEBAR</text>
        <text x="322" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">2. REACHABLE SCREENS &amp; TABS</text>
        <text x="696" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">3. INLINE FORMS &amp; ACTION BUTTONS</text>
        ${shellPaths}
        ${handoffArcs}
        ${actionPaths}
        ${col1Svg}
        ${col2Svg}
        ${col3Svg}
      </svg>
      ${detailPanelHtml}
      ${hiddenHtml}
    </div>`;
  }

  function renderWorkspaceActionChart(mod, activeMods) {
    // Collect all active (direct + inherited) capabilities in this workspace
    const modCaps = (mod.resources || [])
      .flatMap((r) => r.capabilities.map((c) => ({ ...c, resourceLabel: r.label })))
      .filter((c) => c.grantState !== 'none');

    // Partition into Column 1 (Direct Write/Approve/Admin/Primary actions) and Column 2 (Same-module Read/Lookup prerequisites)
    const primaryCaps = modCaps.filter((c) => c.kind === 'write' || c.kind === 'approve' || c.kind === 'admin');
    const supportCaps = modCaps.filter((c) => c.kind === 'read' || c.kind === 'lookup');
    // If a user is Viewer-only (no write/approve/admin), put `read` in Column 1 and `lookup` in Column 2
    const col1 = primaryCaps.length > 0 ? primaryCaps : modCaps.filter((c) => c.kind === 'read');
    const col2 = primaryCaps.length > 0 ? supportCaps : modCaps.filter((c) => c.kind === 'lookup');

    // Column 3: Cross-workspace prerequisites referenced by any active capability in this workspace
    const crossMap = new Map();
    const intraEdges = [];
    const crossEdges = [];
    const sodEdges = [];
    const seenSod = new Set();

    const col1Keys = new Set(col1.map((c) => c.key));
    const col2Keys = new Set(col2.map((c) => c.key));

    for (const cap of modCaps) {
      for (const p of cap.prerequisites || []) {
        if (p.crossModule) {
          if (!crossMap.has(p.key)) {
            crossMap.set(p.key, {
              key: p.key,
              label: p.label,
              module: p.module,
              moduleLabel: p.moduleLabel,
            });
          }
          crossEdges.push({ from: cap.key, to: p.key });
        } else if (col1Keys.has(p.key) || col2Keys.has(p.key)) {
          intraEdges.push({ from: cap.key, to: p.key });
        }
      }
      for (const c of cap.conflicts || []) {
        const pairKey = [cap.key, c.withKey].sort().join('|');
        if (seenSod.has(pairKey)) continue;
        seenSod.add(pairKey);
        sodEdges.push({
          from: cap.key,
          to: c.withKey,
          toLabel: c.withLabel,
          toModule: c.withModule,
          toModuleLabel: c.withModuleLabel,
          sameMod: c.withModule === mod.key,
          severity: c.severity,
          reason: c.reason,
        });
      }
    }

    const col3 = [...crossMap.values()];
    const rowH = 56;
    const topPad = 58;
    const maxRows = Math.max(1, col1.length, col2.length, col3.length);
    const svgHeight = Math.max(340, topPad + maxRows * rowH + 44);
    const svgWidth = 1040;

    const pos = new Map();
    col1.forEach((c, i) => pos.set(c.key, { x: 42, y: topPad + i * rowH + 22, col: 1 }));
    col2.forEach((c, i) => pos.set(c.key, { x: 404, y: topPad + i * rowH + 22, col: 2 }));
    col3.forEach((c, i) => pos.set(c.key, { x: 756, y: topPad + i * rowH + 22, col: 3 }));

    const selected = state.selectedChartMod;

    // Draw intra-workspace dependency arrows
    const intraPaths = intraEdges
      .map((e) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        if (!p1 || !p2) return '';
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.88' : '0.15';
        const sw = selected && (selected === e.from || selected === e.to) ? '2.5' : '1.6';
        if (p1.col === p2.col) {
          // Same-column edge (e.g. Edit Bill -> Create Bill or Read -> Lookup)
          const rx = p1.x + 256;
          const midY = (p1.y + p2.y) / 2;
          return `<path d="M ${rx} ${p1.y} C ${rx + 36} ${midY}, ${rx + 36} ${midY}, ${rx} ${p2.y}" fill="none" stroke="#2563eb" stroke-width="${sw}" opacity="${opacity}" marker-end="url(#ptree-arrow-blue)"/>`;
        }
        const x1 = p1.x + 256;
        const x2 = p2.x - 4;
        const midX = (x1 + x2) / 2;
        return `<path d="M ${x1} ${p1.y} C ${midX} ${p1.y}, ${midX} ${p2.y}, ${x2} ${p2.y}" fill="none" stroke="#2563eb" stroke-width="${sw}" opacity="${opacity}" marker-end="url(#ptree-arrow-blue)"/>`;
      })
      .join('\n');

    // Draw cross-workspace dependency arrows (Col 1/2 -> Col 3)
    const crossPaths = crossEdges
      .map((e) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        if (!p1 || !p2) return '';
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.88' : '0.15';
        const sw = selected && (selected === e.from || selected === e.to) ? '2.5' : '1.6';
        const x1 = p1.x + 256;
        const x2 = p2.x - 4;
        const c1x = p1.col === 1 ? x1 + 90 : (x1 + x2) / 2;
        const c2x = (x1 + x2) / 2;
        return `<path d="M ${x1} ${p1.y} C ${c1x} ${p1.y}, ${c2x} ${p2.y}, ${x2} ${p2.y}" fill="none" stroke="#7c3aed" stroke-width="${sw}" opacity="${opacity}" marker-end="url(#ptree-arrow-purple)"/>`;
      })
      .join('\n');

    // Draw SoD conflict arcs between exact conflicting actions in Column 1
    const conflictArcs = sodEdges
      .filter((e) => e.sameMod && pos.has(e.from) && pos.has(e.to))
      .map((e, idx) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.92' : '0.15';
        const bulgeX = Math.max(8, 32 - (idx % 4) * 7);
        const midY = (p1.y + p2.y) / 2;
        return `<path d="M ${p1.x} ${p1.y} C ${bulgeX - 18} ${midY}, ${bulgeX - 18} ${midY}, ${p2.x} ${p2.y}" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="5 3" opacity="${opacity}"><title>${esc(e.reason)}</title></path>`;
      })
      .join('\n');

    const renderCapBox = (cap, x, y, styleType) => {
      const isSel = selected === cap.key;
      const ux = summarizeUiImpact(cap);
      const hasConflict = (cap.conflicts || []).length > 0;
      const stroke = isSel
        ? '#1d4ed8'
        : hasConflict
          ? '#d97706'
          : styleType === 'col1'
            ? '#0f4c3a'
            : '#2563eb';
      const fill = isSel ? '#eff6ff' : styleType === 'col1' ? '#ffffff' : '#f8fafc';
      const subText = ux.shortText.length > 36 ? `${ux.shortText.slice(0, 35)}…` : ux.shortText;
      return `<g class="v2-pchart-node" data-chart-select="${esc(cap.key)}" style="cursor:pointer;">
        <rect x="${x}" y="${y - 21}" width="256" height="42" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? '2.2' : '1.3'}"/>
        <text x="${x + 12}" y="${y - 4}" font-size="12" font-weight="700" fill="#0f172a">${esc(cap.label)}</text>
        <text x="${x + 12}" y="${y + 12}" font-size="10.5" fill="#475569">${esc(subText)}</text>
        ${hasConflict ? `<circle cx="${x + 244}" cy="${y - 10}" r="6" fill="#d97706"><title>Has SoD conflict</title></circle>` : ''}
      </g>`;
    };

    const col1Svg = col1.map((c) => renderCapBox(c, pos.get(c.key).x, pos.get(c.key).y, 'col1')).join('\n');
    const col2Svg = col2.map((c) => renderCapBox(c, pos.get(c.key).x, pos.get(c.key).y, 'col2')).join('\n');
    const col3Svg =
      col3.length > 0
        ? col3
            .map((l) => {
              const p = pos.get(l.key);
              const isSel = selected === l.key;
              return `<g class="v2-pchart-node" data-chart-select="${esc(l.key)}" style="cursor:pointer;">
                <rect x="${p.x}" y="${p.y - 21}" width="252" height="42" rx="21" fill="${isSel ? '#f3e8ff' : '#faf5ff'}" stroke="#7c3aed" stroke-width="${isSel ? '2.2' : '1.3'}"/>
                <text x="${p.x + 16}" y="${p.y - 4}" font-size="12" font-weight="700" fill="#5b21b6">${esc(l.label)}</text>
                <text x="${p.x + 16}" y="${p.y + 12}" font-size="10.5" fill="#475569">From ${esc(l.moduleLabel)}</text>
              </g>`;
            })
            .join('\n')
        : `<rect x="756" y="${topPad + 2}" width="252" height="52" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="4 3"/>
           <text x="882" y="${topPad + 26}" text-anchor="middle" font-size="12" font-weight="600" fill="#475569">No cross-workspace lookups</text>
           <text x="882" y="${topPad + 42}" text-anchor="middle" font-size="11" fill="#64748b">All dependencies stay in ${esc(mod.label)}</text>`;

    const crossSodNotes = sodEdges.filter((e) => !e.sameMod);
    const crossSodHtml =
      crossSodNotes.length > 0
        ? `<div class="entry-control-evidence entry-control-evidence--warning" style="margin-top:10px;font-size:var(--text-xs);">
            <strong>Cross-Workspace Conflicts Involving ${esc(mod.label)}:</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">
              ${crossSodNotes.map((e) => `<li>${esc(e.reason)}</li>`).join('')}
            </ul>
          </div>`
        : '';

    const selectedInfoHtml = selected
      ? `<div class="entry-control-evidence" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <span>Highlighting dependencies for <strong>${esc(
            modCaps.find((c) => c.key === selected)?.label || crossMap.get(selected)?.label || selected
          )}</strong>.</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="v2-btn v2-btn--secondary" id="v2-pchart-open-in-tree">Open in Tree View &rarr;</button>
            <button type="button" class="v2-btn v2-btn--ghost" id="v2-pchart-clear-sel">Show All Arrows</button>
          </div>
        </div>`
      : '<p class="v2-muted" style="margin:8px 0 0;font-size:var(--text-xs);">Blue arrows = same-workspace prerequisites · Purple arrows = cross-workspace dropdown lookups · Dashed amber arcs = SoD conflicts between actions. Click any box to isolate its arrows.</p>';

    return `<div class="v2-pchart-wrap">
      <div class="v2-pchart-bar">
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-pchart-back-all">&larr; All Workspaces</button>
        <label class="v2-ptree-filter-select">
          <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Chart Scope:</span>
          <select id="v2-pchart-scope-select" class="v2-input">
            <option value="all">All Workspaces (Overview)</option>
            ${state.canViewFullDag ? '<option value="full_dag">Full System DAG (All Actions &amp; Edges)</option>' : ''}
            ${activeMods.map((m) => `<option value="${esc(m.key)}" ${m.key === mod.key ? 'selected' : ''}>${esc(m.label)} (Action-Level DAG)</option>`).join('')}
          </select>
        </label>
      </div>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" role="img" aria-label="${esc(mod.label)} Action Dependency Chart" class="v2-pchart-svg">
        <defs>
          <marker id="ptree-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
          </marker>
          <marker id="ptree-arrow-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#7c3aed"/>
          </marker>
        </defs>
        <rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" rx="10" fill="#f8fafc"/>
        <text x="42" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">1. ${esc(mod.label.toUpperCase())} ACTIONS</text>
        <text x="404" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">2. SAME-WORKSPACE PREREQUISITES</text>
        <text x="756" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#5b21b6">3. CROSS-WORKSPACE LOOKUPS</text>
        ${conflictArcs}
        ${intraPaths}
        ${crossPaths}
        ${col1Svg}
        ${col2Svg}
        ${col3Svg}
      </svg>
      ${crossSodHtml}
      ${selectedInfoHtml}
    </div>`;
  }

  function renderFullSystemDagChart(activeMods) {
    if (!state.canViewFullDag) {
      return `<div class="entry-control-evidence entry-control-evidence--warning">
        <strong>Restricted View:</strong> Viewing the Full System DAG requires the <strong>View Full Permission DAG</strong> permission (enabled automatically for Business Owners and Super Admins).
      </div>`;
    }

    const rowH = 34;
    const modHeaderH = 30;
    const modGap = 16;
    const topPad = 56;
    const svgWidth = 1040;

    // Lay out every active workspace vertically with its active capabilities in 2 columns (Actions -> Prerequisites)
    const pos = new Map();
    const modBands = [];
    const allCaps = [];
    const intraEdges = [];
    const crossEdges = [];
    const sodEdges = [];
    const seenSod = new Set();

    let cursorY = topPad;
    for (const mod of activeMods) {
      const modCaps = (mod.resources || [])
        .flatMap((r) => r.capabilities)
        .filter((c) => c.grantState !== 'none');
      if (modCaps.length === 0) continue;

      const leftCaps = modCaps.filter((c) => c.kind === 'write' || c.kind === 'approve' || c.kind === 'admin');
      const rightCaps = modCaps.filter((c) => c.kind === 'read' || c.kind === 'lookup');
      const c1 = leftCaps.length > 0 ? leftCaps : rightCaps;
      const c2 = leftCaps.length > 0 ? rightCaps : [];
      const rows = Math.max(1, c1.length, c2.length);
      const bandTop = cursorY;
      const bandHeight = modHeaderH + rows * rowH + 12;

      modBands.push({ mod, top: bandTop, height: bandHeight });
      c1.forEach((cap, idx) => {
        pos.set(cap.key, { x: 46, y: bandTop + modHeaderH + idx * rowH + 16, col: 1, modKey: mod.key });
        allCaps.push({ cap, mod });
      });
      c2.forEach((cap, idx) => {
        pos.set(cap.key, { x: 410, y: bandTop + modHeaderH + idx * rowH + 16, col: 2, modKey: mod.key });
        allCaps.push({ cap, mod });
      });

      cursorY += bandHeight + modGap;
    }

    const svgHeight = Math.max(420, cursorY + 24);

    // Collect all edges across the entire system
    const allCapKeySet = new Set(pos.keys());
    for (const { cap } of allCaps) {
      for (const p of cap.prerequisites || []) {
        if (!allCapKeySet.has(p.key)) continue;
        if (p.crossModule) crossEdges.push({ from: cap.key, to: p.key });
        else intraEdges.push({ from: cap.key, to: p.key });
      }
      for (const c of cap.conflicts || []) {
        if (!allCapKeySet.has(c.withKey)) continue;
        const pairKey = [cap.key, c.withKey].sort().join('|');
        if (seenSod.has(pairKey)) continue;
        seenSod.add(pairKey);
        sodEdges.push({ from: cap.key, to: c.withKey, reason: c.reason });
      }
    }

    const selected = state.selectedChartMod;

    const bandSvg = modBands
      .map(
        (b) => `<g>
          <rect x="20" y="${b.top}" width="720" height="${b.height}" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
          <text x="34" y="${b.top + 20}" font-size="12" font-weight="700" fill="#0f4c3a">${esc(b.mod.label)}</text>
          <text x="726" y="${b.top + 20}" text-anchor="end" font-size="10.5" fill="#64748b">${esc(ROLE_LABELS[b.mod.operationalRole] || b.mod.operationalRole)}</text>
        </g>`
      )
      .join('\n');

    const intraSvg = intraEdges
      .map((e) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        if (!p1 || !p2) return '';
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.78' : '0.1';
        if (p1.col === p2.col) {
          const rx = p1.x + 250;
          const midY = (p1.y + p2.y) / 2;
          return `<path d="M ${rx} ${p1.y} C ${rx + 24} ${midY}, ${rx + 24} ${midY}, ${rx} ${p2.y}" fill="none" stroke="#2563eb" stroke-width="1.3" opacity="${opacity}" marker-end="url(#full-arrow-blue)"/>`;
        }
        const x1 = p1.x + 250;
        const x2 = p2.x - 4;
        const midX = (x1 + x2) / 2;
        return `<path d="M ${x1} ${p1.y} C ${midX} ${p1.y}, ${midX} ${p2.y}, ${x2} ${p2.y}" fill="none" stroke="#2563eb" stroke-width="1.3" opacity="${opacity}" marker-end="url(#full-arrow-blue)"/>`;
      })
      .join('\n');

    // Cross-workspace edges routed cleanly through the right-hand purple bus lane (x = 760..1010)
    const crossSvg = crossEdges
      .map((e, idx) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        if (!p1 || !p2) return '';
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.88' : '0.1';
        const sw = selected && active ? '2.4' : '1.5';
        const x1 = p1.x + 250;
        const x2 = p2.x + 250;
        const laneX = 768 + (idx % 12) * 18;
        return `<path d="M ${x1} ${p1.y} C ${laneX} ${p1.y}, ${laneX} ${p2.y}, ${x2} ${p2.y}" fill="none" stroke="#7c3aed" stroke-width="${sw}" opacity="${opacity}" marker-end="url(#full-arrow-purple)"/>`;
      })
      .join('\n');

    // SoD conflict arcs routed along the left-hand amber bus lane (x = 6..36)
    const sodSvg = sodEdges
      .map((e, idx) => {
        const p1 = pos.get(e.from);
        const p2 = pos.get(e.to);
        if (!p1 || !p2) return '';
        const active = !selected || selected === e.from || selected === e.to;
        const opacity = active ? '0.8' : '0.08';
        const laneX = 36 - (idx % 6) * 5;
        return `<path d="M ${p1.x} ${p1.y} C ${laneX - 16} ${p1.y}, ${laneX - 16} ${p2.y}, ${p2.x} ${p2.y}" fill="none" stroke="#d97706" stroke-width="1.4" stroke-dasharray="4 3" opacity="${opacity}"><title>${esc(e.reason)}</title></path>`;
      })
      .join('\n');

    const nodeSvg = allCaps
      .map(({ cap }) => {
        const p = pos.get(cap.key);
        const isSel = selected === cap.key;
        const hasConflict = (cap.conflicts || []).length > 0;
        const stroke = isSel ? '#1d4ed8' : hasConflict ? '#d97706' : p.col === 1 ? '#0f4c3a' : '#2563eb';
        const fill = isSel ? '#dbeafe' : p.col === 1 ? '#f8fafc' : '#eff6ff';
        const label = cap.label.length > 32 ? `${cap.label.slice(0, 31)}…` : cap.label;
        return `<g class="v2-pchart-node" data-chart-select="${esc(cap.key)}" style="cursor:pointer;">
          <rect x="${p.x}" y="${p.y - 12}" width="250" height="24" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? '2' : '1.1'}"/>
          <text x="${p.x + 10}" y="${p.y + 4}" font-size="11" font-weight="${p.col === 1 ? '600' : '500'}" fill="#0f172a">${esc(label)}</text>
        </g>`;
      })
      .join('\n');

    const selectedInfoHtml = selected
      ? `<div class="entry-control-evidence" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <span>Isolating all links for <strong>${esc(allCaps.find((x) => x.cap.key === selected)?.cap.label || selected)}</strong>.</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="v2-btn v2-btn--secondary" id="v2-pchart-open-in-tree">Open in Tree View &rarr;</button>
            <button type="button" class="v2-btn v2-btn--ghost" id="v2-pchart-clear-sel">Show All Links</button>
          </div>
        </div>`
      : `<p class="v2-muted" style="margin:8px 0 0;font-size:var(--text-xs);">Full System DAG (${esc(allCaps.length)} permissions · ${esc(intraEdges.length)} internal edges · ${esc(crossEdges.length)} cross-workspace lookup edges · ${esc(sodEdges.length)} SoD conflict edges). Click any permission pill to isolate its connections.</p>`;

    return `<div class="v2-pchart-wrap">
      <div class="v2-pchart-bar">
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-pchart-back-all">&larr; Overview</button>
        <label class="v2-ptree-filter-select">
          <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Chart Scope:</span>
          <select id="v2-pchart-scope-select" class="v2-input">
            <option value="all">All Workspaces (Cross-Workspace Overview)</option>
            <option value="full_dag" selected>Full System DAG (All Actions &amp; Edges)</option>
            ${activeMods.map((m) => `<option value="${esc(m.key)}">${esc(m.label)} (Action-Level DAG)</option>`).join('')}
          </select>
        </label>
      </div>
      <div style="max-height:680px;overflow:auto;border-radius:10px;border:1px solid var(--ux-border);">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" role="img" aria-label="Full System Permission and SoD DAG" class="v2-pchart-svg" style="border:none;">
          <defs>
            <marker id="full-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
            </marker>
            <marker id="full-arrow-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#7c3aed"/>
            </marker>
          </defs>
          <rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" fill="#f8fafc"/>
          <text x="46" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">ACTIONS &amp; CONTROLS</text>
          <text x="410" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">PREREQUISITE READS &amp; LOOKUPS</text>
          <text x="768" y="34" font-size="12" font-weight="700" letter-spacing="0.6" fill="#5b21b6">CROSS-WORKSPACE BUS</text>
          ${bandSvg}
          ${sodSvg}
          ${intraSvg}
          ${crossSvg}
          ${nodeSvg}
        </svg>
      </div>
      ${selectedInfoHtml}
    </div>`;
  }

  function renderDependencyChart() {
    if (state.loading) {
      return '<p class="v2-muted" role="status">Loading dependency chart&hellip;</p>';
    }
    if (state.error) {
      return `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">
        <strong>Could not load chart:</strong> ${esc(state.error)}
      </div>`;
    }
    const tree = state.tree;
    if (!tree) return '<p class="v2-muted">No permission data available.</p>';

    // Collect active workspaces (with at least 1 granted/inherited permission)
    const activeMods = (tree.modules || []).filter((m) => m.grantedCount + m.inheritedCount > 0);
    if (activeMods.length === 0) {
      return '<div class="entry-control-evidence">This user has no active workspace permissions to chart.</div>';
    }

    // Full System DAG (gated by settings:dag:read — enabled for Business Owners & Super Admins)
    if (state.chartScope === 'full_dag') {
      return renderFullSystemDagChart(activeMods);
    }

    // Drill-down view if a specific workspace is selected
    if (state.chartScope && state.chartScope !== 'all') {
      const targetMod = activeMods.find((m) => m.key === state.chartScope);
      if (targetMod) return renderWorkspaceActionChart(targetMod, activeMods);
    }

    // Collect cross-workspace auto-included dependencies (sourceMod -> targetLookup -> owningMod)
    const lookupMap = new Map();
    const depEdges = [];
    const crossDetailRows = [];
    const sodPairs = new Map();

    for (const mod of activeMods) {
      const modDeps = new Set();
      for (const res of mod.resources || []) {
        for (const cap of res.capabilities || []) {
          if (cap.grantState === 'none') continue;
          for (const p of cap.prerequisites || []) {
            if (p.crossModule) {
              if (!lookupMap.has(p.key)) {
                lookupMap.set(p.key, {
                  key: p.key,
                  label: p.label,
                  module: p.module,
                  moduleLabel: p.moduleLabel,
                  usedBy: new Set(),
                  usedByActions: [],
                });
              }
              lookupMap.get(p.key).usedBy.add(mod.key);
              lookupMap.get(p.key).usedByActions.push(`${mod.label}: ${cap.label}`);
              modDeps.add(p.key);
              crossDetailRows.push({
                fromModKey: mod.key,
                fromModLabel: mod.label,
                fromCapKey: cap.key,
                fromCapLabel: cap.label,
                toModKey: p.module,
                toModLabel: p.moduleLabel,
                toCapKey: p.key,
                toCapLabel: p.label,
              });
            }
          }
          for (const c of cap.conflicts || []) {
            const pairKey = [mod.key, c.withModule].sort().join('|');
            if (!sodPairs.has(pairKey)) {
              sodPairs.set(pairKey, {
                a: mod.key,
                b: c.withModule,
                sameMod: mod.key === c.withModule,
                severity: c.severity,
                count: 0,
              });
            }
            sodPairs.get(pairKey).count += 1;
          }
        }
      }
      for (const targetKey of modDeps) {
        depEdges.push({ fromMod: mod.key, toLookup: targetKey });
      }
    }

    const lookups = [...lookupMap.values()];
    const ownerModsMap = new Map();
    for (const l of lookups) {
      if (!ownerModsMap.has(l.module)) {
        ownerModsMap.set(l.module, { key: l.module, label: l.moduleLabel, lookups: [] });
      }
      ownerModsMap.get(l.module).lookups.push(l.key);
    }
    const ownerMods = [...ownerModsMap.values()];

    const rowH = 54;
    const topPad = 56;
    const leftCount = activeMods.length;
    const midCount = Math.max(1, lookups.length);
    const rightCount = Math.max(1, ownerMods.length);
    const svgHeight = Math.max(360, topPad + Math.max(leftCount, midCount, rightCount) * rowH + 40);
    const svgWidth = 1040;

    const modY = new Map();
    activeMods.forEach((m, i) => {
      modY.set(m.key, topPad + i * rowH + 20);
    });

    const lookupY = new Map();
    const midSpacing = lookups.length > 0 ? Math.max(rowH, Math.floor((svgHeight - topPad - 40) / lookups.length)) : rowH;
    lookups.forEach((l, i) => {
      lookupY.set(l.key, topPad + i * midSpacing + 24);
    });

    const ownerY = new Map();
    const rightSpacing = ownerMods.length > 0 ? Math.max(rowH, Math.floor((svgHeight - topPad - 40) / ownerMods.length)) : rowH;
    ownerMods.forEach((o, i) => {
      ownerY.set(o.key, topPad + i * rightSpacing + 24);
    });

    const selected = state.selectedChartMod;

    // Curved bezier arrows: Workspace (left) -> Auto-Included Lookup (centre)
    const depPaths = depEdges
      .map((e) => {
        const y1 = modY.get(e.fromMod);
        const y2 = lookupY.get(e.toLookup);
        if (y1 == null || y2 == null) return '';
        const lObj = lookupMap.get(e.toLookup);
        const isActive = !selected || selected === e.fromMod || selected === e.toLookup || selected === `owner:${lObj?.module}`;
        const opacity = isActive ? '0.88' : '0.15';
        const strokeW = selected && isActive ? '2.5' : '1.6';
        return `<path d="M 278 ${y1} C 350 ${y1}, 372 ${y2}, 422 ${y2}" fill="none" stroke="#2563eb" stroke-width="${strokeW}" opacity="${opacity}" marker-end="url(#ptree-arrow-blue)"/>`;
      })
      .join('\n');

    // Curved bezier arrows: Auto-Included Lookup (centre) -> Owning Workspace (right)
    const ownerPaths = lookups
      .map((l) => {
        const y1 = lookupY.get(l.key);
        const y2 = ownerY.get(l.module);
        if (y1 == null || y2 == null) return '';
        const isActive = !selected || selected === l.key || selected === `owner:${l.module}` || l.usedBy.has(selected);
        const opacity = isActive ? '0.88' : '0.15';
        const strokeW = selected && isActive ? '2.5' : '1.6';
        return `<path d="M 678 ${y1} C 730 ${y1}, 742 ${y2}, 788 ${y2}" fill="none" stroke="#7c3aed" stroke-width="${strokeW}" opacity="${opacity}" marker-end="url(#ptree-arrow-purple)"/>`;
      })
      .join('\n');

    // SoD Conflict arcs on left edge of workspace cards
    const conflictArcs = [...sodPairs.values()]
      .map((p) => {
        const y1 = modY.get(p.a);
        const y2 = modY.get(p.b);
        if (y1 == null || y2 == null) return '';
        const isActive = !selected || selected === p.a || selected === p.b;
        const opacity = isActive ? '0.92' : '0.18';
        if (p.sameMod) {
          return `<circle cx="18" cy="${y1}" r="6" fill="#d97706" opacity="${opacity}"><title>Maker/Checker conflict within ${esc(p.a)}</title></circle>`;
        }
        const midY = (y1 + y2) / 2;
        const bulge = Math.max(6, 20 - Math.min(14, Math.abs(y2 - y1) / 25));
        return `<path d="M 28 ${y1} C ${bulge - 20} ${midY}, ${bulge - 20} ${midY}, 28 ${y2}" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="5 3" opacity="${opacity}"/>`;
      })
      .join('\n');

    // Left Column: Workspace cards
    const modNodes = activeMods
      .map((m) => {
        const y = modY.get(m.key);
        const roleLabel = ROLE_LABELS[m.operationalRole] || m.operationalRole;
        const isSel = selected === m.key;
        const hasConflict = m.conflictCount > 0;
        const activeCaps = m.resources.flatMap((r) => r.capabilities).filter((c) => c.grantState !== 'none');
        const intraChains = activeCaps.reduce(
          (sum, c) => sum + (c.prerequisites || []).filter((p) => !p.crossModule).length,
          0
        );
        const stroke = isSel ? '#1d4ed8' : hasConflict ? '#d97706' : '#0f4c3a';
        const fill = isSel ? '#eff6ff' : '#ffffff';
        return `<g class="v2-pchart-node" data-chart-select="${esc(m.key)}" style="cursor:pointer;">
          <rect x="30" y="${y - 20}" width="246" height="40" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? '2.2' : '1.3'}"/>
          <text x="42" y="${y - 3}" font-size="13" font-weight="700" fill="#0f172a">${esc(m.label)}</text>
          <text x="42" y="${y + 13}" font-size="11" fill="#475569">${esc(roleLabel)} &middot; ${esc(intraChains)} internal ${intraChains === 1 ? 'chain' : 'chains'}</text>
          ${hasConflict ? `<rect x="218" y="${y - 12}" width="48" height="20" rx="10" fill="#fef3c7" stroke="#d97706" stroke-width="1"/><text x="242" y="${y + 2}" text-anchor="middle" font-size="10" font-weight="700" fill="#92400e">&#9888; ${esc(m.conflictCount)}</text>` : ''}
        </g>`;
      })
      .join('\n');

    // Centre Column: Shared Cross-Workspace Auto-Included Lookups
    const lookupNodes =
      lookups.length > 0
        ? lookups
            .map((l) => {
              const y = lookupY.get(l.key);
              const isSel = selected === l.key;
              return `<g class="v2-pchart-node" data-chart-select="${esc(l.key)}" style="cursor:pointer;">
                <rect x="426" y="${y - 20}" width="250" height="40" rx="20" fill="${isSel ? '#dbeafe' : '#f8fafc'}" stroke="#2563eb" stroke-width="${isSel ? '2.2' : '1.3'}"/>
                <text x="442" y="${y - 3}" font-size="12" font-weight="700" fill="#1e3a8a">${esc(l.label)}</text>
                <text x="442" y="${y + 12}" font-size="10.5" fill="#475569">Needed by ${esc(l.usedBy.size)} ${l.usedBy.size === 1 ? 'workspace' : 'workspaces'} (${esc(l.usedByActions.length)} ${l.usedByActions.length === 1 ? 'action' : 'actions'})</text>
              </g>`;
            })
            .join('\n')
        : `<rect x="426" y="${topPad + 10}" width="250" height="54" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="4 3"/>
           <text x="551" y="${topPad + 34}" text-anchor="middle" font-size="12" font-weight="600" fill="#475569">No cross-workspace lookups</text>
           <text x="551" y="${topPad + 50}" text-anchor="middle" font-size="11" fill="#64748b">All permissions are self-contained</text>`;

    // Right Column: Owning Workspaces (Providers of shared lookups)
    const ownerNodes =
      ownerMods.length > 0
        ? ownerMods
            .map((o) => {
              const y = ownerY.get(o.key);
              const selKey = `owner:${o.key}`;
              const isSel = selected === selKey;
              return `<g class="v2-pchart-node" data-chart-select="${esc(selKey)}" style="cursor:pointer;">
                <rect x="792" y="${y - 20}" width="224" height="40" rx="8" fill="${isSel ? '#f3e8ff' : '#faf5ff'}" stroke="#7c3aed" stroke-width="${isSel ? '2.2' : '1.3'}"/>
                <text x="806" y="${y - 3}" font-size="13" font-weight="700" fill="#5b21b6">${esc(o.label)}</text>
                <text x="806" y="${y + 12}" font-size="10.5" fill="#475569">Provides ${esc(o.lookups.length)} shared ${o.lookups.length === 1 ? 'lookup' : 'lookups'}</text>
              </g>`;
            })
            .join('\n')
        : `<rect x="792" y="${topPad + 10}" width="224" height="54" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="4 3"/>
           <text x="904" y="${topPad + 40}" text-anchor="middle" font-size="12" fill="#64748b">No shared providers</text>`;

    const filteredCrossRows = selected
      ? crossDetailRows.filter(
          (r) =>
            r.fromModKey === selected ||
            r.toCapKey === selected ||
            `owner:${r.toModKey}` === selected
        )
      : crossDetailRows;

    const crossTableHtml =
      filteredCrossRows.length > 0
        ? `<div class="v2-table-wrap" style="margin-top:12px;">
            <table class="v2-table">
              <thead>
                <tr>
                  <th scope="col">Workspace &amp; Action</th>
                  <th scope="col">Auto-Included Permission</th>
                  <th scope="col">Owned By Workspace</th>
                  <th scope="col">Inspect</th>
                </tr>
              </thead>
              <tbody>
                ${filteredCrossRows
                  .map(
                    (r) => `<tr>
                      <td><strong>${esc(r.fromModLabel)}</strong> &rsaquo; ${esc(r.fromCapLabel)}</td>
                      <td>${esc(r.toCapLabel)}</td>
                      <td><span class="v2-ptree-badge v2-ptree-badge--cross">${esc(r.toModLabel)}</span></td>
                      <td><button type="button" class="v2-ptree-jump" data-chart-drill="${esc(r.fromModKey)}">Action Chart &rarr;</button></td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
        : '';

    const selectedInfoHtml = selected
      ? `<div class="entry-control-evidence" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <span>Highlighting cross-workspace connections for <strong>${esc(
            activeMods.find((m) => m.key === selected)?.label ||
              lookupMap.get(selected)?.label ||
              ownerMods.find((o) => `owner:${o.key}` === selected)?.label ||
              selected
          )}</strong>.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${activeMods.some((m) => m.key === selected) ? `<button type="button" class="v2-btn v2-btn--primary" data-chart-drill="${esc(selected)}">Drill Into Action Chart &rarr;</button>` : ''}
            <button type="button" class="v2-btn v2-btn--secondary" id="v2-pchart-open-in-tree">Open in Tree View &rarr;</button>
            <button type="button" class="v2-btn v2-btn--ghost" id="v2-pchart-clear-sel">Show All Links</button>
          </div>
        </div>`
      : '<p class="v2-muted" style="margin:8px 0 0;font-size:var(--text-xs);">Blue arrows = workspace action requires dropdown lookup · Purple arrows = lookup is owned by that workspace · Dashed amber arcs = SoD conflicts. Click any box to filter the table below, or double-click a workspace for its full Action-Level DAG.</p>';

    return `<div class="v2-pchart-wrap">
      <div class="v2-pchart-bar">
        <label class="v2-ptree-filter-select">
          <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Chart Scope:</span>
          <select id="v2-pchart-scope-select" class="v2-input">
            <option value="all" selected>All Workspaces (Cross-Workspace Overview)</option>
            ${state.canViewFullDag ? '<option value="full_dag">Full System DAG (All Actions &amp; Edges)</option>' : ''}
            ${activeMods.map((m) => `<option value="${esc(m.key)}">${esc(m.label)} (Action-Level DAG)</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="entry-control-evidence" style="margin-bottom:10px;font-size:var(--text-xs);">
        <strong>Least-Privilege Design:</strong> Cross-workspace permissions are intentionally limited to read-only dropdown lookups so granting one workspace never exposes another. Double-click any workspace below (or select it in <strong>Chart Scope</strong>) to inspect its internal action chains.
      </div>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" role="img" aria-label="Cross-Workspace Permission Dependencies and Separation of Duties Chart" class="v2-pchart-svg">
        <defs>
          <marker id="ptree-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
          </marker>
          <marker id="ptree-arrow-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#7c3aed"/>
          </marker>
        </defs>
        <rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" rx="10" fill="#f8fafc"/>
        <text x="30" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">1. WORKSPACE USING PERMISSION</text>
        <text x="426" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">2. SHARED DROPDOWN PERMISSION</text>
        <text x="792" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#5b21b6">3. OWNING WORKSPACE</text>
        ${conflictArcs}
        ${depPaths}
        ${ownerPaths}
        ${modNodes}
        ${lookupNodes}
        ${ownerNodes}
      </svg>
      ${selectedInfoHtml}
      ${crossTableHtml}
    </div>`;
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

  function buildStandaloneReportHtml() {
    const tree = state.tree;
    if (!tree) return '';
    const userLabel = state.selectedUser
      ? `${state.selectedUser.displayName || state.selectedUser.username} (@${state.selectedUser.username})`
      : 'Current User';
    const sysName = capPayload.system?.name || 'Entry.ERP';
    const generatedAt = new Date().toLocaleString();
    const govLabel = formatGovLabel(tree.governanceMode);
    const s = tree.summary || { directCount: 0, inheritedCount: 0, effectiveCount: 0, conflictEdgeCount: 0 };

    const uniqueConflicts = [];
    const seenReasons = new Set();
    const conflictingModules = new Set();
    for (const mod of tree.modules || []) {
      for (const res of mod.resources || []) {
        for (const cap of res.capabilities || []) {
          for (const c of cap.conflicts || []) {
            conflictingModules.add(mod.label);
            if (c.withModuleLabel) conflictingModules.add(c.withModuleLabel);
            const k = `${c.severity}|${c.reason}`;
            if (!seenReasons.has(k)) {
              seenReasons.add(k);
              uniqueConflicts.push({
                ...c,
                sourceModuleLabel: mod.label,
                sourceCapLabel: cap.label,
              });
            }
          }
        }
      }
    }

    const activeUserCount = (state.users || []).filter((u) => u.hasOperationalDuty !== false).length || 1;
    const isSingleOwner = tree.governanceMode === 'SINGLE_OWNER';
    const isTwoParty = tree.governanceMode === 'TWO_PARTY_FOUR_EYES';
    const modListText = [...conflictingModules].join(', ');

    const adviceSteps = [];
    if (uniqueConflicts.length === 0) {
      adviceSteps.push(
        'No action required. This account currently complies with all Separation of Duties rules for the active governance mode.'
      );
    } else if (isSingleOwner) {
      adviceSteps.push(
        'Single Owner (Solo) mode is active, so these notices are advisory only and do not block day-to-day work.'
      );
      adviceSteps.push(
        'When you add a co-owner, bookkeeper, or team member, go to Settings → Organisation and switch to Two-Party (Four-Eyes) or Business (Maker / Checker), then split creating and approving roles between people.'
      );
    } else if (isTwoParty) {
      adviceSteps.push(
        'Two-Party (Co-Owner / Four-Eyes) mode is active: both co-owners can create and approve transactions, while Entry.ERP automatically blocks anyone from approving their own entry.'
      );
      adviceSteps.push(
        'Note on 3-way chains: separating Supplier Maintenance → Bill Entry → Payment Batch Release (or Employee Records → Pay Run → Bank Reconciliation) mathematically requires at least 3 distinct people (such as an external bookkeeper or accountant).'
      );
    } else {
      if (activeUserCount <= 1) {
        adviceSteps.push(
          'Option 1 (Operating Solo): Only 1 operational user is currently active. Go to Settings → Organisation and switch Governance Mode to Single Owner (Solo) to remove false Maker/Checker conflicts while keeping full audit trails.'
        );
        adviceSteps.push(
          'Option 2 (Adding a Team): Add a second user in Settings → People & Access → Users Directory, then assign Operator (Maker) to one person and Approver (Checker) to the other.'
        );
      } else if (activeUserCount === 2) {
        adviceSteps.push(
          'Option 1 (Co-Owner Four-Eyes): With 2 active operational users, go to Settings → Organisation and switch to Two-Party (Co-Owner / Four-Eyes) mode so either partner can prepare or approve while never approving their own entry.'
        );
        adviceSteps.push(
          `Option 2 (Split Roles Per Workspace): In Settings → People & Access → Users Directory → Roles & Grants, change this user’s role from Owner to either Operator (Maker) or Approver (Checker) across: ${modListText}.`
        );
      } else {
        adviceSteps.push(
          `Split Maker and Checker roles: Open Settings → People & Access → Users Directory → Roles & Grants and lower this user’s role from Owner to Operator (Maker) or Approver (Checker) in: ${modListText}.`
        );
        adviceSteps.push(
          'Separate high-risk cross-workspace duties: Keep Bank Statement Reconciliation (Entry.Treasury) separate from Supplier Bill Entry, Customer Receipts, and Payroll Preparation; keep Supplier/Employee master maintenance separate from Payment Release / Pay Run Approval.'
        );
      }
      adviceSteps.push(
        'Guided 1-Click Remediation: Open Settings → People & Access → SoD Diagnostic & Fixer inside Entry.ERP to apply recommended fixes automatically.'
      );
    }

    const conflictsTableHtml =
      uniqueConflicts.length > 0
        ? `<table>
            <thead>
              <tr>
                <th>Severity</th>
                <th>Conflicting Pair</th>
                <th>Why This Matters</th>
              </tr>
            </thead>
            <tbody>
              ${uniqueConflicts
                .map(
                  (c) => `<tr>
                    <td><span class="badge ${c.severity === 'BLOCKING' ? 'badge-warn' : ''}">${esc(c.severity === 'BLOCKING' ? 'Blocking' : 'Advisory')}</span></td>
                    <td><strong>${esc(c.sourceModuleLabel)}:</strong> ${esc(c.sourceCapLabel)}<br/><span class="muted">conflicts with</span> <strong>${esc(c.withModuleLabel)}:</strong> ${esc(c.withLabel)}</td>
                    <td>${esc(c.reason)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>`
        : '<div class="muted" style="margin-top:4px;">No Separation of Duties conflicts detected for this user.</div>';

    const moduleSections = (tree.modules || [])
      .map((mod) => {
        const activeCaps = mod.resources
          .flatMap((r) => r.capabilities.map((c) => ({ ...c, resourceLabel: r.label })))
          .filter((c) => c.grantState !== 'none');
        const roleLabel = ROLE_LABELS[mod.operationalRole] || mod.operationalRole;
        const modTabs = new Set();
        const modActions = new Set();
        for (const c of activeCaps) {
          for (const sl of c.uiSlots || []) {
            if (String(sl.id).includes('.tab.')) modTabs.add(sl.label);
            else if (String(sl.id).includes('.action.')) modActions.add(sl.label);
          }
        }
        const sidebarText =
          modTabs.size > 0
            ? `Shown in sidebar (${modTabs.size} ${modTabs.size === 1 ? 'tab' : 'tabs'}, ${modActions.size} ${modActions.size === 1 ? 'button' : 'buttons'})`
            : activeCaps.length > 0
              ? 'Hidden from sidebar (dropdown lookups only)'
              : 'Hidden from sidebar (no access)';

        const rowsHtml =
          activeCaps.length > 0
            ? activeCaps
                .map((cap) => {
                  const ux = summarizeUiImpact(cap);
                  const grantTxt = cap.grantState === 'direct' ? 'Direct' : 'Auto-Included';
                  const prereqTxt = (cap.prerequisites || [])
                    .map((p) => `${p.label}${p.crossModule ? ` (${p.moduleLabel})` : ''}`)
                    .join(', ');
                  const conflictTxt = (cap.conflicts || [])
                    .map((c) => `Conflicts with ${c.withLabel} (${c.withModuleLabel})`)
                    .join('; ');
                  return `<tr>
                    <td><strong>${esc(cap.resourceLabel)}</strong> &rsaquo; ${esc(cap.label)}</td>
                    <td><span class="badge badge-${esc(cap.grantState)}">${esc(grantTxt)}</span></td>
                    <td>${esc(ux.shortText)}</td>
                    <td>${esc(prereqTxt || '—')}</td>
                    <td>${conflictTxt ? `<span class="warn-text">${esc(conflictTxt)}</span>` : '—'}</td>
                  </tr>`;
                })
                .join('')
            : '<tr><td colspan="5" class="muted">No active permissions in this workspace.</td></tr>';

        return `<section class="mod-section">
          <div class="mod-head">
            <h3>${esc(mod.label)}</h3>
            <div class="mod-meta">
              <span class="badge">${esc(roleLabel)}${mod.domainRole ? ` (${esc(mod.domainRole)})` : ''}</span>
              <span class="muted">${esc(sidebarText)}</span>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>Area &amp; Action</th>
                <th>Source</th>
                <th>UI / UX Made Available</th>
                <th>Auto-Included Prerequisites</th>
                <th>SoD Warnings</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </section>`;
      })
      .join('');

    // Capture crisp vector SVGs (clearing temporary selection dimming for print/export)
    const prevSelChart = state.selectedChartMod;
    const prevSelScreen = state.selectedScreenMod;
    const prevScope = state.chartScope;
    state.selectedChartMod = '';
    state.selectedScreenMod = '';
    const extractSvg = (htmlStr) => {
      const m = String(htmlStr || '').match(/<svg[\s\S]*?<\/svg>/);
      return m ? m[0] : '';
    };
    const activeMods = (tree.modules || []).filter((m) => m.grantedCount + m.inheritedCount > 0);
    const screenMapSvg = extractSvg(renderScreenDagChart());
    state.chartScope = 'all';
    const overviewChartSvg = extractSvg(renderDependencyChart());
    const fullDagSvg = state.canViewFullDag && activeMods.length > 0 ? extractSvg(renderFullSystemDagChart(activeMods)) : '';
    state.selectedChartMod = prevSelChart;
    state.selectedScreenMod = prevSelScreen;
    state.chartScope = prevScope;

    const diagramsSectionHtml = `
      ${
        screenMapSvg
          ? `<section class="svg-section">
              <h2>Screen Map (Reachable Screens, Tabs &amp; Forms DAG)</h2>
              <div class="svg-card">${screenMapSvg}</div>
            </section>`
          : ''
      }
      ${
        overviewChartSvg
          ? `<section class="svg-section">
              <h2>Cross-Workspace Permission Dependencies</h2>
              <div class="svg-card">${overviewChartSvg}</div>
            </section>`
          : ''
      }
      ${
        fullDagSvg
          ? `<section class="svg-section">
              <h2>Full System Permission &amp; SoD DAG</h2>
              <div class="svg-card">${fullDagSvg}</div>
            </section>`
          : ''
      }
    `;

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Entry.ERP Effective Access Report — ${esc(userLabel)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 32px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; line-height: 1.45; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f4c3a; padding-bottom: 16px; margin-bottom: 20px; gap: 16px; flex-wrap: wrap; }
    h1 { margin: 0 0 4px; font-size: 22px; color: #0f172a; }
    h2 { font-size: 16px; margin: 22px 0 10px; color: #0f172a; }
    h3 { font-size: 14px; margin: 0; color: #0f172a; }
    .muted { color: #475569; font-size: 12px; }
    .kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px 14px; background: #f8fafc; }
    .kpi-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #475569; margin-bottom: 4px; }
    .kpi-val { font-size: 18px; font-weight: 700; color: #0f172a; }
    .sod-box { border: 1px solid #cbd5e1; border-left: 4px solid #0f4c3a; border-radius: 8px; padding: 12px 16px; background: #f8fafc; margin-bottom: 20px; }
    .sod-box.warn { border-left-color: #b45309; background: #fffbeb; border-color: #fcd34d; }
    .sod-box ul { margin: 6px 0 0; padding-left: 18px; font-size: 13px; }
    .mod-section { margin-bottom: 18px; page-break-inside: avoid; }
    .mod-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; background: #f1f5f9; border: 1px solid #cbd5e1; border-bottom: none; border-radius: 8px 8px 0 0; padding: 8px 12px; }
    .mod-meta { display: inline-flex; align-items: center; gap: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1; }
    th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    th { background: #f8fafc; font-weight: 700; color: #334155; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid #cbd5e1; background: #ffffff; }
    .badge-direct { background: #dcfce7; border-color: #16a34a; color: #166534; }
    .badge-inherited { background: #dbeafe; border-color: #2563eb; color: #1e40af; }
    .badge-warn { background: #fef3c7; border-color: #d97706; color: #92400e; }
    .warn-text { color: #92400e; font-weight: 600; }
    .advice-box { border: 1px solid #bfdbfe; border-left: 4px solid #1d4ed8; border-radius: 8px; padding: 12px 16px; background: #eff6ff; margin-bottom: 22px; page-break-inside: avoid; }
    .advice-box ol { margin: 8px 0 0; padding-left: 20px; font-size: 13px; }
    .advice-box li { margin-bottom: 6px; }
    .svg-section { margin-bottom: 22px; page-break-inside: avoid; }
    .svg-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px; background: #f8fafc; }
    .svg-card svg { width: 100%; height: auto; display: block; }
    .footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid #cbd5e1; font-size: 11px; color: #64748b; display: flex; justify-content: space-between; }
    @media print {
      body { padding: 12px; }
      .mod-section { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Entry.ERP — Effective Access &amp; Separation of Duties Report</h1>
      <div class="muted">Workspace: <strong>${esc(sysName)}</strong> &middot; User: <strong>${esc(userLabel)}</strong></div>
    </div>
    <div class="muted" style="text-align:right;">
      Generated: ${esc(generatedAt)}<br/>
      Governance: <strong>${esc(govLabel)}</strong>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi">
      <div class="kpi-label">Effective Permissions</div>
      <div class="kpi-val">${esc(s.effectiveCount)} <span class="muted">(${esc(s.directCount)} direct &middot; ${esc(s.inheritedCount)} auto-included)</span></div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Governance Mode</div>
      <div class="kpi-val">${esc(govLabel)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">SoD Warnings</div>
      <div class="kpi-val">${esc(uniqueConflicts.length === 0 ? 'None' : `${uniqueConflicts.length} ${tree.governanceMode === 'SINGLE_OWNER' ? 'advisory' : 'active'}`)}</div>
    </div>
  </section>

  <section class="sod-box ${uniqueConflicts.length ? 'warn' : ''}">
    <strong>${uniqueConflicts.length ? `Separation of Duties Conflicts (${uniqueConflicts.length} ${uniqueConflicts.length === 1 ? 'issue' : 'issues'})` : 'Separation of Duties Conflicts'}</strong>
    <div style="margin-top:8px;">${conflictsTableHtml}</div>
  </section>

  <section class="advice-box">
    <strong>How to Resolve These Issues (Recommended Actions)</strong>
    <ol>${adviceSteps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
  </section>

  ${diagramsSectionHtml}

  <h2>Workspace Access &amp; UI/UX Breakdown</h2>
  ${moduleSections}

  <footer class="footer">
    <span>Entry.ERP Authoritative Permission &amp; SoD Report</span>
    <span>Prepared for ${esc(userLabel)} on ${esc(generatedAt)}</span>
  </footer>
</body>
</html>`;
  }

  function downloadHtmlReport() {
    const html = buildStandaloneReportHtml();
    if (!html) return;
    const slug = String(state.selectedUser?.username || 'user').replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
    const dateStr = new Date().toISOString().slice(0, 10);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entry-erp-access-report-${slug}-${dateStr}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printPdfReport() {
    const html = buildStandaloneReportHtml();
    if (!html) return;
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (!win) {
      downloadHtmlReport();
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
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
          <div class="v2-metric-head">
            <div class="v2-metric-label">Governance Mode</div>
            <span class="v2-metric-icon ${govMode === 'SOD_DISABLED' ? 'v2-metric-icon--danger' : govMode === 'SINGLE_OWNER' ? 'v2-metric-icon--warn' : ''}" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(formatGovLabel(govMode))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">Active organisation approval posture</span>
            <a href="#settings:organisation" class="v2-metric-link">Organisation →</a>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Permissions</div>
            <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(summary.effectiveCount)}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(summary.directCount)} direct · ${esc(summary.inheritedCount)} auto-included</span>
            <a href="#settings:people" class="v2-metric-link">Roles &amp; Access →</a>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">SoD Warnings</div>
            <span class="v2-metric-icon ${summary.conflictEdgeCount > 0 ? 'v2-metric-icon--warn' : ''}" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${
            summary.conflictEdgeCount === 0
              ? 'None'
              : `${esc(summary.conflictEdgeCount)} ${govMode === 'SINGLE_OWNER' ? 'advisory' : 'active'}`
          }</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${summary.conflictEdgeCount === 0 ? 'No overlapping duties detected' : 'Overlapping duties in permission graph'}</span>
            <a href="#settings:people" class="v2-metric-link">SoD Diagnostic →</a>
          </div>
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

      <div class="v2-segmented-tabs" role="tablist" aria-label="Effective Access Views" style="margin-bottom:14px;">
        <button type="button" role="tab" class="v2-seg-tab" aria-selected="${state.viewMode === 'tree' ? 'true' : 'false'}" data-tree-view="tree">Tree View</button>
        <button type="button" role="tab" class="v2-seg-tab" aria-selected="${state.viewMode === 'chart' ? 'true' : 'false'}" data-tree-view="chart">Dependency Chart</button>
        <button type="button" role="tab" class="v2-seg-tab" aria-selected="${state.viewMode === 'screens' ? 'true' : 'false'}" data-tree-view="screens">Screen Map</button>
      </div>

      ${
        state.viewMode === 'tree'
          ? `<div class="v2-ptree-toolbar">
              <div class="v2-ptree-filters">
                <label class="v2-ptree-filter-select">
                  <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Show:</span>
                  <select id="v2-ptree-filter-select" class="v2-input" aria-label="Filter permissions">
                    <option value="granted" ${state.filterMode === 'granted' ? 'selected' : ''}>Granted Only</option>
                    <option value="conflicts" ${state.filterMode === 'conflicts' ? 'selected' : ''}>Conflicts Only${summary.conflictEdgeCount ? ` (${esc(summary.conflictEdgeCount)})` : ''}</option>
                    <option value="all" ${state.filterMode === 'all' ? 'selected' : ''}>All Permissions</option>
                  </select>
                </label>
                <input type="search" id="v2-ptree-search" class="v2-input" style="min-width:240px;" placeholder="Search workspaces, actions, or buttons&hellip;" value="${esc(state.search)}" aria-label="Search permissions" />
              </div>
              <div class="v2-ptree-toolbar-right">
                <button type="button" class="v2-btn v2-btn--ghost" id="v2-ptree-expand-all">Expand All</button>
                <button type="button" class="v2-btn v2-btn--ghost" id="v2-ptree-collapse-all">Collapse All</button>
              </div>
            </div>`
          : ''
      }

      <div class="v2-ptree-wrap">${state.viewMode === 'chart' ? renderDependencyChart() : state.viewMode === 'screens' ? renderScreenDagChart() : renderTreeBody()}</div>

      <div class="v2-wb-actions" style="margin-top:16px;justify-content:space-between;flex-wrap:wrap;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="v2-btn v2-btn--secondary" data-v2-goto-users="true">Edit User Roles &rarr;</button>
          <button type="button" class="v2-btn v2-btn--ghost" data-v2-goto-org="true">Change Governance Mode &rarr;</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ptree-export-html" ${!state.tree ? 'disabled' : ''}>Export HTML Report</button>
          <button type="button" class="v2-btn v2-btn--primary" id="v2-ptree-export-pdf" ${!state.tree ? 'disabled' : ''}>Print / Save PDF</button>
        </div>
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

    container.querySelectorAll('[data-tree-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-tree-view');
        state.viewMode = next === 'chart' || next === 'screens' ? next : 'tree';
        render();
      });
    });

    container.querySelectorAll('[data-screen-select]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-screen-select') || '';
        state.selectedScreenMod = state.selectedScreenMod === key ? '' : key;
        render();
      });
    });

    container.querySelector('#v2-pscreen-clear-sel')?.addEventListener('click', () => {
      state.selectedScreenMod = '';
      render();
    });

    container.querySelector('#v2-pchart-scope-select')?.addEventListener('change', (e) => {
      state.chartScope = e.target.value || 'all';
      state.selectedChartMod = '';
      render();
    });

    container.querySelector('#v2-pchart-back-all')?.addEventListener('click', () => {
      state.chartScope = 'all';
      state.selectedChartMod = '';
      render();
    });

    container.querySelectorAll('[data-chart-drill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('data-switch-to-chart') === 'true') {
          state.viewMode = 'chart';
        }
        state.chartScope = btn.getAttribute('data-chart-drill') || 'all';
        state.selectedChartMod = '';
        render();
      });
    });

    container.querySelectorAll('[data-chart-select]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-chart-select') || '';
        state.selectedChartMod = state.selectedChartMod === key ? '' : key;
        render();
      });
      el.addEventListener('dblclick', () => {
        const key = el.getAttribute('data-chart-select') || '';
        if (state.chartScope === 'all' && key && !key.includes(':')) {
          state.chartScope = key;
          state.selectedChartMod = '';
          render();
        }
      });
    });

    container.querySelector('#v2-pchart-clear-sel')?.addEventListener('click', () => {
      state.selectedChartMod = '';
      render();
    });

    container.querySelector('#v2-pchart-open-in-tree')?.addEventListener('click', () => {
      const target = state.selectedChartMod;
      state.viewMode = 'tree';
      if (target && target.includes(':')) {
        jumpToCapability(target);
      } else if (target) {
        state.expandedModules.add(target);
        const mod = state.tree?.modules?.find((m) => m.key === target);
        if (mod?.resources?.[0]) state.expandedResources.add(mod.resources[0].key);
        render();
      } else {
        render();
      }
    });

    container.querySelector('#v2-ptree-filter-select')?.addEventListener('change', (e) => {
      state.filterMode = e.target.value || 'granted';
      render();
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

    container.querySelector('#v2-ptree-export-html')?.addEventListener('click', downloadHtmlReport);
    container.querySelector('#v2-ptree-export-pdf')?.addEventListener('click', printPdfReport);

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
