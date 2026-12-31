/**
 * Tenant-Wide System Overview, Permission-to-Screen World Map & Full Blueprint
 * (`packages/shared-ui/system-blueprint-overview.js`)
 *
 * Mounted inside Settings -> Tenant Diagnostics -> System Overview & Blueprint.
 * Gated by `settings:dag:read` (auto-enabled for Business Owners & Super Admins).
 *
 * Renders:
 * 1. Interactive "Pick a Permission -> See Every Screen It Unlocks" Inspector
 *    (full transitive cascade: direct UI, auto-unlocked sidebar/tabs, dropdowns & SoD conflicts)
 * 2. 12-Module System Architecture & Event Flows Map (SVG)
 * 3. Complete Permission -> Screen World Map (every permission mapped to every tab/form/dropdown)
 * 4. Export Blueprint HTML & Print / Save PDF
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ARCH_FLOWS = Object.freeze([
  { from: 'payables', to: 'books', label: 'Supplier bills & approvals (Outbox)' },
  { from: 'receivables', to: 'books', label: 'Customer invoices & credits (Outbox)' },
  { from: 'treasury', to: 'books', label: 'Bank transfers & reconciliation (Outbox)' },
  { from: 'leases', to: 'books', label: 'AASB 16 ROU & lease schedules (Outbox)' },
  { from: 'loans', to: 'books', label: 'Loan interest & repayments (Outbox)' },
  { from: 'payroll', to: 'books', label: 'Wages, PAYG & Super journals' },
  { from: 'stock', to: 'books', label: 'Inventory & COGS movements (Outbox)' },
  { from: 'assets', to: 'books', label: 'Capitalisation, depreciation & disposal (Outbox)' },
  { from: 'projects', to: 'books', label: 'Job costing & PoC revenue (Outbox)' },
  { from: 'investments', to: 'books', label: 'Trades, dividends & CGT (Outbox)' },
  { from: 'books', to: 'tax', label: 'Authoritative GL balances (Read-Only)' },
  { from: 'treasury', to: 'loans', label: 'Daily cleared offset balances' },
  { from: 'payroll', to: 'leases', label: 'Signed novated deduction acks' },
  { from: 'projects', to: 'assets', label: 'Commission completed CapEx CIP' },
  { from: 'payables', to: 'assets', label: 'Capital purchase hand-off (Outbox, #1183)' },
]);

function indexBlueprintCapabilities(modules) {
  const byKey = new Map();
  for (const mod of modules || []) {
    for (const res of mod.resources || []) {
      for (const cap of res.capabilities || []) {
        byKey.set(cap.key, {
          ...cap,
          moduleKey: mod.key,
          moduleLabel: mod.label,
          resourceLabel: res.label,
        });
      }
    }
  }
  return byKey;
}

function computeClientClosure(startKey, capIndex) {
  const visited = new Set();
  const stack = [startKey];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    const cap = capIndex.get(cur);
    if (!cap) continue;
    for (const p of cap.prerequisites || []) {
      if (!visited.has(p.key)) stack.push(p.key);
    }
  }
  return visited;
}

function buildArchitectureSvg(modules, selectedMod) {
  const width = 1040;
  const height = 430;
  const cx = 520;
  const cy = 215;

  const satOrder = [
    'payables',
    'receivables',
    'treasury',
    'loans',
    'leases',
    'payroll',
    'stock',
    'assets',
    'projects',
    'investments',
    'tax',
  ];
  const modMap = new Map(modules.map((m) => [m.key, m]));
  const coords = new Map();
  coords.set('books', { x: cx, y: cy });

  const rx = 400;
  const ry = 162;
  satOrder.forEach((key, idx) => {
    const angle = (-Math.PI / 2) + (idx * 2 * Math.PI) / satOrder.length;
    coords.set(key, {
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
    });
  });

  const edgeSvg = ARCH_FLOWS.map((f) => {
    const p1 = coords.get(f.from);
    const p2 = coords.get(f.to);
    if (!p1 || !p2) return '';
    const isBooksEdge = f.from === 'books' || f.to === 'books';
    const active = !selectedMod || selectedMod === f.from || selectedMod === f.to;
    const opacity = active ? (isBooksEdge ? '0.68' : '0.9') : '0.12';
    const color = isBooksEdge ? '#0f4c3a' : '#7c3aed';
    const dash = isBooksEdge ? '' : 'stroke-dasharray="5 3"';
    return `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="${color}" stroke-width="${selectedMod && active ? '2.4' : '1.5'}" ${dash} opacity="${opacity}"><title>${esc(f.label)}</title></line>`;
  }).join('\n');

  const nodeSvg = ['books', ...satOrder]
    .map((key) => {
      const p = coords.get(key);
      const m = modMap.get(key);
      if (!p || !m) return '';
      const isCore = key === 'books';
      const isSel = selectedMod === key;
      const w = isCore ? 176 : 148;
      const h = isCore ? 56 : 42;
      const fill = isCore ? '#0f4c3a' : isSel ? '#eff6ff' : '#ffffff';
      const stroke = isCore ? '#0f4c3a' : isSel ? '#1d4ed8' : '#cbd5e1';
      const textFill = isCore ? '#ffffff' : '#0f172a';
      const subFill = isCore ? '#d1fae5' : '#475569';
      return `<g class="v2-pchart-node" data-bp-select="${esc(key)}" style="cursor:pointer;">
        <rect x="${p.x - w / 2}" y="${p.y - h / 2}" width="${w}" height="${h}" rx="${isCore ? '12' : '8'}" fill="${fill}" stroke="${stroke}" stroke-width="${isSel ? '2.4' : '1.4'}"/>
        <text x="${p.x}" y="${p.y - 3}" text-anchor="middle" font-size="${isCore ? '14' : '12'}" font-weight="700" fill="${textFill}">${esc(m.label)}</text>
        <text x="${p.x}" y="${p.y + 13}" text-anchor="middle" font-size="10" fill="${subFill}">${isCore ? 'Authoritative GL Core' : `${esc(m.totalCount)} permissions`}</text>
      </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Entry.ERP 12-Module System Architecture Map" class="v2-pchart-svg">
    <rect x="0" y="0" width="${width}" height="${height}" rx="10" fill="#f8fafc"/>
    <text x="20" y="28" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">ENTRY.ERP 12-MODULE ARCHITECTURE &amp; EVENT FLOWS</text>
    <text x="1020" y="28" text-anchor="end" font-size="11" fill="#475569">Green = Books GL Outbox/Read · Dashed Purple = Peer Subledger Flow</text>
    ${edgeSvg}
    ${nodeSvg}
  </svg>`;
}

function computeReverseHolders(targetKey, capIndex) {
  // Returns all capabilities whose transitive closure includes targetKey
  const holders = [];
  for (const [k, cap] of capIndex.entries()) {
    if (k === targetKey) continue;
    const cl = computeClientClosure(k, capIndex);
    if (cl.has(targetKey)) holders.push(cap);
  }
  return holders;
}

function inferRolesForCapability(cap) {
  if (!cap) return [];
  if (cap.moduleKey === 'settings') {
    if (cap.key === 'settings:dag:read') return ['Business Owner', 'Super Admin / Admin Duty'];
    return ['Super Admin / Admin Duty'];
  }
  const roles = [];
  if (cap.kind === 'read' || cap.kind === 'lookup') roles.push('Viewer');
  if (cap.kind === 'read' || cap.kind === 'lookup' || (cap.kind === 'write' && cap.controlRole !== 'checker' && cap.controlRole !== 'releaser')) {
    roles.push('Operator (Maker)');
  }
  if (cap.kind === 'read' || cap.kind === 'lookup' || cap.kind === 'approve' || cap.controlRole === 'checker') {
    roles.push('Approver (Checker)');
  }
  roles.push('Owner');
  return [...new Set(roles)];
}

const ROLE_COLUMNS = Object.freeze([
  { id: 'viewer', label: 'Viewer', short: 'Read-only observer' },
  { id: 'operator', label: 'Operator (Maker)', short: 'Create & submit' },
  { id: 'approver', label: 'Approver (Checker)', short: 'Review & approve' },
  { id: 'owner', label: 'Owner', short: 'Full workspace + Full DAG' },
  { id: 'admin', label: 'Admin Duty', short: 'IAM, Settings & Diagnostics' },
]);

function capIncludedInRole(cap, roleId) {
  if (!cap || !roleId) return false;
  if (roleId === 'admin') {
    return cap.moduleKey === 'settings';
  }
  if (cap.moduleKey === 'settings') {
    return roleId === 'owner' && cap.key === 'settings:dag:read';
  }
  if (roleId === 'viewer') return cap.kind === 'read' || cap.kind === 'lookup';
  if (roleId === 'operator') {
    return (
      cap.kind === 'read' ||
      cap.kind === 'lookup' ||
      (cap.kind === 'write' && cap.controlRole !== 'checker' && cap.controlRole !== 'releaser')
    );
  }
  if (roleId === 'approver') {
    return cap.kind === 'read' || cap.kind === 'lookup' || cap.kind === 'approve' || cap.controlRole === 'checker';
  }
  if (roleId === 'owner') return true;
  return false;
}

function buildRoleAccessMatrixHtml(modules, selectedRole, selectedCellKey) {
  const headerCells = ROLE_COLUMNS.map((r) => {
    const isSel = selectedRole === r.id;
    return `<th scope="col" class="v2-matrix-th ${isSel ? 'is-selected' : ''}">
      <button type="button" class="v2-matrix-col-btn" data-bp-role="${esc(r.id)}" title="Click to highlight every screen ${esc(r.label)} can access in the World Map">
        <span class="v2-matrix-col-title">${esc(r.label)}</span>
        <span class="v2-matrix-col-sub">${esc(r.short)}</span>
      </button>
    </th>`;
  }).join('');

  const bodyRows = modules
    .map((mod) => {
      const caps = (mod.resources || []).flatMap((r) =>
        r.capabilities.map((c) => ({ ...c, moduleKey: mod.key }))
      );
      const cells = ROLE_COLUMNS.map((role) => {
        const cellKey = `${mod.key}|${role.id}`;
        const isCellSel = selectedCellKey === cellKey;
        const isColSel = selectedRole === role.id;
        const matched = caps.filter((c) => capIncludedInRole(c, role.id));
        const tabs = new Set(
          matched.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.tab.')).map((s) => s.id))
        ).size;
        const acts = new Set(
          matched.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.action.')).map((s) => s.id))
        ).size;

        let levelClass = 'v2-mcell--none';
        let levelHead = '—';
        let levelSub = 'No access';

        if (role.id === 'admin' && mod.key !== 'settings') {
          levelClass = 'v2-mcell--sod';
          levelHead = '— Blocked';
          levelSub = 'Admin SoD';
        } else if (role.id === 'admin' && mod.key === 'settings') {
          levelClass = 'v2-mcell--admin';
          levelHead = '★ Admin';
          levelSub = `${tabs} tabs · ${acts} action`;
        } else if (tabs > 0 && acts > 0) {
          if (role.id === 'owner') {
            levelClass = 'v2-mcell--full';
            levelHead = '● Full';
          } else if (role.id === 'approver') {
            levelClass = 'v2-mcell--approve';
            levelHead = '◆ Approve';
          } else {
            levelClass = 'v2-mcell--create';
            levelHead = '▲ Create';
          }
          levelSub = `${tabs} ${tabs === 1 ? 'tab' : 'tabs'} · ${acts} ${acts === 1 ? 'btn' : 'btns'}`;
        } else if (tabs > 0) {
          levelClass = 'v2-mcell--view';
          levelHead = '○ View';
          levelSub = `${tabs} ${tabs === 1 ? 'tab' : 'tabs'}`;
        } else if (acts > 0) {
          levelClass = 'v2-mcell--approve';
          levelHead = '◆ Action';
          levelSub = `${acts} ${acts === 1 ? 'action' : 'actions'}`;
        }

        return `<td class="v2-matrix-td ${isColSel ? 'is-col-selected' : ''}">
          <button type="button" class="v2-mcell ${levelClass} ${isCellSel ? 'is-active' : ''}" data-bp-cell="${esc(cellKey)}" aria-pressed="${isCellSel ? 'true' : 'false'}" title="Click to inspect &amp; export ${esc(mod.label)} access for ${esc(role.label)}">
            <span class="v2-mcell-head">${esc(levelHead)}</span>
            <span class="v2-mcell-sub">${esc(levelSub)}</span>
          </button>
        </td>`;
      }).join('');

      return `<tr>
        <th scope="row" class="v2-matrix-row-th">${esc(mod.label)}</th>
        ${cells}
      </tr>`;
    })
    .join('');

  return `<div class="v2-matrix-wrap">
    <table class="v2-matrix-table">
      <thead>
        <tr>
          <th scope="col" class="v2-matrix-corner">Workspace</th>
          ${headerCells}
        </tr>
      </thead>
      <tbody>${bodyRows}</tbody>
    </table>
  </div>`;
}

/**
 * Full "World Map" of EVERY permission mapped to EVERY screen tab, inline form/button,
 * or behind-the-scenes dropdown across all 12 workspaces + Tenant Settings & IAM.
 */
function buildPermissionToScreenWorldMapSvg(modules, capIndex, selectedCapKey, selectedMod, selectedSlotId, selectedRole) {
  const rowH = 30;
  const bandHeadH = 30;
  const bandGap = 14;
  const topPad = 54;
  const width = 1040;

  let highlightClosure = selectedCapKey ? computeClientClosure(selectedCapKey, capIndex) : null;
  if (!highlightClosure && selectedRole) {
    highlightClosure = new Set();
    for (const [k, cap] of capIndex.entries()) {
      if (capIncludedInRole(cap, selectedRole)) {
        for (const dep of computeClientClosure(k, capIndex)) highlightClosure.add(dep);
      }
    }
  }
  if (!highlightClosure && selectedSlotId) {
    highlightClosure = new Set();
    for (const [k, cap] of capIndex.entries()) {
      const hasSlot = (cap.uiSlots || []).some((s) => s.id === selectedSlotId);
      if (hasSlot) {
        highlightClosure.add(k);
        // Also highlight permissions that pull this slot in transitively, plus this cap's own prerequisites
        for (const dep of computeClientClosure(k, capIndex)) highlightClosure.add(dep);
        for (const h of computeReverseHolders(k, capIndex)) highlightClosure.add(h.key);
      }
    }
  }
  const filteredMods = selectedMod ? modules.filter((m) => m.key === selectedMod) : modules;

  let cursorY = topPad;
  const bandSvgs = [];

  for (const mod of filteredMods) {
    const caps = (mod.resources || []).flatMap((r) => r.capabilities);
    if (caps.length === 0) continue;

    // Collect distinct tabs and actions in this module for Columns 2 & 3
    const tabList = [];
    const actList = [];
    const seenT = new Set();
    const seenA = new Set();
    for (const c of caps) {
      for (const s of c.uiSlots || []) {
        const id = String(s.id || '');
        const clean = String(s.label || '').replace(/^(Tab|Action):\s*/i, '');
        if (id.includes('.tab.') && !seenT.has(id)) {
          seenT.add(id);
          tabList.push({ id, label: clean });
        } else if (id.includes('.action.') && !seenA.has(id)) {
          seenA.add(id);
          actList.push({ id, label: clean });
        }
      }
    }

    const rows = Math.max(1, caps.length, tabList.length, actList.length);
    const bandTop = cursorY;
    const bandH = bandHeadH + rows * rowH + 10;

    const capY = new Map();
    caps.forEach((c, i) => capY.set(c.key, bandTop + bandHeadH + i * rowH + 14));

    const tabY = new Map();
    const tabStep = tabList.length > 0 ? Math.max(rowH, Math.floor((rows * rowH) / tabList.length)) : rowH;
    tabList.forEach((t, i) => tabY.set(t.id, bandTop + bandHeadH + i * tabStep + 14));

    const actY = new Map();
    const actStep = actList.length > 0 ? Math.max(rowH, Math.floor((rows * rowH) / actList.length)) : rowH;
    actList.forEach((a, i) => actY.set(a.id, bandTop + bandHeadH + i * actStep + 14));

    // Arrows: Permission (Col 1) -> Tab (Col 2) or Form/Button (Col 3)
    const edges = [];
    const litTabs = new Set();
    const litActs = new Set();

    for (const c of caps) {
      const y1 = capY.get(c.key);
      const isLit = !highlightClosure || highlightClosure.has(c.key);
      const op = isLit ? '0.85' : '0.12';
      const sw = highlightClosure && highlightClosure.has(c.key) ? '2.2' : '1.3';
      for (const s of c.uiSlots || []) {
        const id = String(s.id || '');
        if (tabY.has(id)) {
          const y2 = tabY.get(id);
          if (highlightClosure && highlightClosure.has(c.key)) litTabs.add(id);
          edges.push(
            `<path d="M 304 ${y1} C 350 ${y1}, 356 ${y2}, 396 ${y2}" fill="none" stroke="#0f4c3a" stroke-width="${sw}" opacity="${op}" marker-end="url(#wm-arrow-green)"/>`
          );
        } else if (actY.has(id)) {
          const y2 = actY.get(id);
          if (highlightClosure && highlightClosure.has(c.key)) litActs.add(id);
          edges.push(
            `<path d="M 304 ${y1} C 460 ${y1}, 580 ${y2}, 700 ${y2}" fill="none" stroke="#2563eb" stroke-width="${sw}" opacity="${op}" marker-end="url(#wm-arrow-blue)"/>`
          );
        }
      }
    }

    const capNodes = caps
      .map((c) => {
        const y = capY.get(c.key);
        const isDirectSel = selectedCapKey === c.key;
        const isInClosure = highlightClosure && highlightClosure.has(c.key);
        const op = !highlightClosure || isInClosure ? '1' : '0.28';
        const stroke = isDirectSel ? '#1d4ed8' : isInClosure ? '#0f4c3a' : c.backendOnly ? '#94a3b8' : '#cbd5e1';
        const fill = isDirectSel ? '#dbeafe' : isInClosure ? '#ecfdf5' : c.backendOnly ? '#f8fafc' : '#ffffff';
        const lbl = c.label.length > 34 ? `${c.label.slice(0, 33)}…` : c.label;
        return `<g class="v2-pchart-node" data-wm-cap="${esc(c.key)}" opacity="${op}" style="cursor:pointer;">
          <rect x="34" y="${y - 11}" width="270" height="22" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="${isDirectSel ? '2' : '1'}"/>
          <text x="44" y="${y + 4}" font-size="11" font-weight="${isDirectSel || !c.backendOnly ? '600' : '400'}" fill="#0f172a">${esc(lbl)}</text>
          ${c.backendOnly ? `<text x="296" y="${y + 3}" text-anchor="end" font-size="9.5" fill="#64748b">dropdown</text>` : ''}
        </g>`;
      })
      .join('\n');

    const tabNodes = tabList
      .map((t) => {
        const y = tabY.get(t.id);
        const isSelSlot = selectedSlotId === t.id;
        const isLit = !highlightClosure || litTabs.has(t.id) || isSelSlot;
        const op = isLit ? '1' : '0.25';
        return `<g class="v2-pchart-node" data-wm-slot="${esc(t.id)}" opacity="${op}" style="cursor:pointer;">
          <rect x="400" y="${y - 12}" width="240" height="24" rx="6" fill="${isSelSlot || litTabs.has(t.id) ? '#dcfce7' : '#ffffff'}" stroke="${isSelSlot ? '#15803d' : '#0f4c3a'}" stroke-width="${isSelSlot ? '2.4' : litTabs.has(t.id) ? '2' : '1.1'}"/>
          <text x="412" y="${y + 4}" font-size="11" font-weight="700" fill="#0f4c3a">Tab: ${esc(t.label)}</text>
        </g>`;
      })
      .join('\n');

    const actNodes = actList
      .map((a) => {
        const y = actY.get(a.id);
        const isSelSlot = selectedSlotId === a.id;
        const isLit = !highlightClosure || litActs.has(a.id) || isSelSlot;
        const op = isLit ? '1' : '0.25';
        return `<g class="v2-pchart-node" data-wm-slot="${esc(a.id)}" opacity="${op}" style="cursor:pointer;">
          <rect x="704" y="${y - 12}" width="302" height="24" rx="6" fill="${isSelSlot || litActs.has(a.id) ? '#dbeafe' : '#f8fafc'}" stroke="${isSelSlot ? '#1d4ed8' : '#2563eb'}" stroke-width="${isSelSlot ? '2.4' : litActs.has(a.id) ? '2' : '1.1'}"/>
          <text x="716" y="${y + 4}" font-size="11" font-weight="700" fill="#1e3a8a">Form / Button: ${esc(a.label)}</text>
        </g>`;
      })
      .join('\n');

    bandSvgs.push(`<g>
      <rect x="18" y="${bandTop}" width="1004" height="${bandH}" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
      <text x="34" y="${bandTop + 20}" font-size="12" font-weight="700" fill="#0f4c3a">${esc(mod.label)}</text>
      <text x="1006" y="${bandTop + 20}" text-anchor="end" font-size="10.5" fill="#64748b">${esc(caps.length)} permissions · ${esc(tabList.length)} tabs · ${esc(actList.length)} forms/buttons</text>
      ${edges.join('\n')}
      ${capNodes}
      ${tabNodes}
      ${actNodes}
    </g>`);

    cursorY += bandH + bandGap;
  }

  const height = Math.max(360, cursorY + 18);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Complete Permission to Screen World Map" class="v2-pchart-svg" style="border:none;">
    <defs>
      <marker id="wm-arrow-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#0f4c3a"/>
      </marker>
      <marker id="wm-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
      </marker>
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="#f8fafc"/>
    <text x="34" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f172a">1. EVERY PERMISSION (CLICK TO INSPECT)</text>
    <text x="400" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">2. SCREEN TABS (CLICK TO INSPECT)</text>
    <text x="704" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">3. FORMS &amp; BUTTONS (CLICK TO INSPECT)</text>
    ${bandSvgs.join('\n')}
  </svg>`;
}

export function renderSystemBlueprintOverview(container) {
  if (!container) return;

  const state = {
    loading: true,
    error: '',
    data: null,
    selectedMod: '',
    selectedCapKey: '',
    selectedSlotId: '',
    selectedRole: '',
    selectedCellKey: '',
  };

  async function load() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const res = await fetch('/api/v1/erp/system-blueprint', { credentials: 'same-origin' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load system blueprint (HTTP ${res.status}).`);
      state.data = body;
      state.loading = false;
    } catch (err) {
      state.loading = false;
      state.error = err.message || 'Could not load system blueprint.';
    }
    render();
  }

  function getCellReportContext(modules, capIndex) {
    if (!state.selectedCellKey) return null;
    const [modKey, roleId] = state.selectedCellKey.split('|');
    const mod = modules.find((m) => m.key === modKey);
    const role = ROLE_COLUMNS.find((r) => r.id === roleId);
    if (!mod || !role) return null;

    const modCaps = (mod.resources || []).flatMap((r) =>
      r.capabilities.map((c) => ({ ...c, moduleKey: mod.key, moduleLabel: mod.label, resourceLabel: r.label }))
    );
    const granted = modCaps.filter((c) => capIncludedInRole(c, roleId));
    const tabs = [];
    const actions = [];
    const dropdowns = [];
    const seenT = new Set();
    const seenA = new Set();
    const seenD = new Set();

    for (const c of granted) {
      for (const s of c.uiSlots || []) {
        const clean = String(s.label || '').replace(/^(Tab|Action):\s*/i, '');
        if (String(s.id).includes('.tab.') && !seenT.has(clean)) {
          seenT.add(clean);
          tabs.push(clean);
        } else if (String(s.id).includes('.action.') && !seenA.has(clean)) {
          seenA.add(clean);
          actions.push({ label: clean, perm: c.label });
        }
      }
      const closure = computeClientClosure(c.key, capIndex);
      for (const k of closure) {
        const dep = capIndex.get(k);
        if (dep && dep.backendOnly && !seenD.has(dep.key)) {
          seenD.add(dep.key);
          const cleanDep = String(dep.label || '').replace(/\s*\(Dropdown Lookup\)\s*$/i, '').trim();
          dropdowns.push(dep.moduleKey === mod.key ? cleanDep : `${cleanDep} (${dep.moduleLabel})`);
        }
      }
    }

    return { mod, role, granted, tabs, actions, dropdowns };
  }

  function buildCellReportHtml(ctx) {
    const sysName = state.data?.system?.name || 'Entry.ERP';
    const generatedAt = new Date().toLocaleString();
    const isAdminBlocked = ctx.role.id === 'admin' && ctx.mod.key !== 'settings';

    const permRows =
      ctx.granted.length > 0
        ? ctx.granted
            .map((c) => {
              const uiTxt = c.backendOnly
                ? 'Dropdown lookup only'
                : (c.uiSlots || []).map((s) => s.label).join(', ') || 'Internal access';
              return `<tr>
                <td><strong>${esc(c.resourceLabel)}</strong> &rsaquo; ${esc(c.label)}</td>
                <td>${esc(c.controlRole)}</td>
                <td>${esc(uiTxt)}</td>
              </tr>`;
            })
            .join('')
        : `<tr><td colspan="3" class="muted">${
            isAdminBlocked
              ? 'Blocked by Three-Tier Separation of Duties: Admin Duty sessions cannot access operational workspaces.'
              : 'This role has no permissions in this workspace.'
          }</td></tr>`;

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Entry.ERP Role Access Report — ${esc(ctx.mod.label)} × ${esc(ctx.role.label)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 20px; }
    h2 { font-size: 15px; margin: 20px 0 8px; }
    .muted { color: #475569; font-size: 12px; }
    .header { border-bottom: 2px solid #0f4c3a; padding-bottom: 12px; margin-bottom: 18px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
    .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; font-size: 13px; }
    .box-label { font-size: 11px; font-weight: 700; text-transform: uppercase; color: #475569; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1; }
    th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #e2e8f0; }
    th { background: #f8fafc; font-weight: 700; }
    @media print { body { padding: 12px; } }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Role Access Report: ${esc(ctx.mod.label)} &times; ${esc(ctx.role.label)}</h1>
      <div class="muted">Workspace: <strong>${esc(sysName)}</strong> &middot; Role: <strong>${esc(ctx.role.label)}</strong> (${esc(ctx.role.short)})</div>
    </div>
    <div class="muted">Generated: ${esc(generatedAt)}</div>
  </header>
  <div class="grid">
    <div class="box"><div class="box-label">Screen Tabs Shown</div>${esc(ctx.tabs.join(', ') || 'None (Hidden)')}</div>
    <div class="box"><div class="box-label">Forms &amp; Buttons Enabled</div>${esc(ctx.actions.map((a) => a.label).join(', ') || 'None')}</div>
    <div class="box"><div class="box-label">Auto-Included Dropdowns</div>${esc(ctx.dropdowns.join(', ') || 'None')}</div>
  </div>
  <h2>Included Permissions (${esc(ctx.granted.length)})</h2>
  <table>
    <thead><tr><th>Area &amp; Permission</th><th>Control Role</th><th>UI Surface Unlocked</th></tr></thead>
    <tbody>${permRows}</tbody>
  </table>
</body>
</html>`;
  }

  let activeModalCleanup = null;

  function closeCellModal({ restoreFocus = true, clearSelection = true } = {}) {
    if (typeof activeModalCleanup === 'function') {
      const cleanup = activeModalCleanup;
      activeModalCleanup = null;
      cleanup({ restoreFocus });
    } else {
      document.getElementById('v2-bp-cell-modal-backdrop')?.remove();
    }
    if (clearSelection) {
      state.selectedCellKey = '';
      container.querySelectorAll('[data-bp-cell]').forEach((btn) => {
        btn.classList.remove('is-active');
        btn.setAttribute('aria-pressed', 'false');
      });
    }
  }

  function openCellModal(modules, capIndex, triggerEl) {
    closeCellModal({ restoreFocus: false, clearSelection: false });
    const ctx = getCellReportContext(modules, capIndex);
    if (!ctx) return;

    const isAdminBlocked = ctx.role.id === 'admin' && ctx.mod.key !== 'settings';
    const subtitleText = isAdminBlocked
      ? 'Blocked by Three-Tier Separation of Duties: Admin Duty sessions cannot open operational workspaces.'
      : `${ctx.granted.length} permissions active · ${ctx.tabs.length} screen ${ctx.tabs.length === 1 ? 'tab' : 'tabs'} · ${ctx.actions.length} form/action ${ctx.actions.length === 1 ? 'button' : 'buttons'}`;

    const permRowsHtml =
      ctx.granted.length > 0
        ? `<div class="v2-modal-table-wrap">
            <table class="v2-table">
              <thead>
                <tr>
                  <th scope="col">Area &amp; Permission</th>
                  <th scope="col">Control Role</th>
                  <th scope="col">UI Surface Unlocked</th>
                </tr>
              </thead>
              <tbody>
                ${ctx.granted
                  .map((c) => {
                    const uiTxt = c.backendOnly
                      ? 'Dropdown lookup only'
                      : (c.uiSlots || []).map((s) => s.label).join(', ') || 'Internal access';
                    const roleTxt = c.controlRole
                      ? `${c.controlRole.charAt(0).toUpperCase()}${c.controlRole.slice(1)}`
                      : '—';
                    return `<tr>
                      <td><strong>${esc(c.resourceLabel)}</strong> &rsaquo; ${esc(c.label)}</td>
                      <td>${esc(roleTxt)}</td>
                      <td style="font-size:var(--text-xs);">${esc(uiTxt)}</td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`
        : `<div class="entry-control-evidence ${isAdminBlocked ? 'entry-control-evidence--warning' : ''}" style="font-size:var(--text-xs);">
            ${
              isAdminBlocked
                ? 'Blocked by Three-Tier Separation of Duties: Admin Duty sessions are restricted to IAM, Settings & Diagnostics and cannot open operational workspaces.'
                : 'This role has no permissions in this workspace.'
            }
          </div>`;

    const backdrop = document.createElement('div');
    backdrop.id = 'v2-bp-cell-modal-backdrop';
    backdrop.className = 'v2-modal-backdrop';
    backdrop.innerHTML = `<div class="v2-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-bp-cell-modal-title" aria-describedby="v2-bp-cell-modal-desc" tabindex="-1">
      <div class="v2-modal-header">
        <div>
          <h3 id="v2-bp-cell-modal-title" class="v2-modal-title">${esc(ctx.mod.label)} &times; ${esc(ctx.role.label)}</h3>
          <p id="v2-bp-cell-modal-desc" class="v2-modal-subtitle">${esc(subtitleText)}</p>
        </div>
        <button type="button" class="v2-modal-close" id="v2-bp-cell-modal-x" aria-label="Close role access report">&times;</button>
      </div>
      <div class="v2-modal-body">
        ${
          isAdminBlocked
            ? ''
            : `<div class="v2-balanced-card-grid" style="font-size:var(--text-xs);">
                <div class="v2-ptree-ux-box">
                  <div class="v2-ptree-ux-title">Screen Tabs Shown</div>
                  <div>${esc(ctx.tabs.join(', ') || 'None (Hidden from sidebar)')}</div>
                </div>
                <div class="v2-ptree-ux-box">
                  <div class="v2-ptree-ux-title">Forms &amp; Buttons Enabled</div>
                  <div>${esc(ctx.actions.map((a) => a.label).join(', ') || 'View only (no create/approve buttons)')}</div>
                </div>
                <div class="v2-ptree-ux-box">
                  <div class="v2-ptree-ux-title">Auto-Included Dropdown Lookups</div>
                  <div>${esc(ctx.dropdowns.join(', ') || 'None')}</div>
                </div>
              </div>`
        }
        <div>
          <h4 style="margin:0 0 8px;font-size:var(--text-sm);">Included Permissions (${esc(ctx.granted.length)})</h4>
          ${permRowsHtml}
        </div>
      </div>
      <div class="v2-modal-footer">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-bp-cell-export-html">Export Cell HTML</button>
        <button type="button" class="v2-btn v2-btn--primary" id="v2-bp-cell-export-pdf">Print / Save Cell PDF</button>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-bp-cell-clear">Close</button>
      </div>
    </div>`;

    document.body.appendChild(backdrop);

    const dialog = backdrop.querySelector('.v2-modal-dialog');
    const getFocusable = () =>
      Array.from(
        dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      );

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCellModal({ restoreFocus: true });
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusable();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const onHashChange = () => closeCellModal({ restoreFocus: false });

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('hashchange', onHashChange);

    activeModalCleanup = ({ restoreFocus }) => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('hashchange', onHashChange);
      backdrop.remove();
      if (restoreFocus && triggerEl && typeof triggerEl.focus === 'function' && triggerEl.isConnected) {
        triggerEl.focus();
      }
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeCellModal({ restoreFocus: true });
    });
    backdrop.querySelector('#v2-bp-cell-modal-x')?.addEventListener('click', () => {
      closeCellModal({ restoreFocus: true });
    });
    backdrop.querySelector('#v2-bp-cell-clear')?.addEventListener('click', () => {
      closeCellModal({ restoreFocus: true });
    });
    backdrop.querySelector('#v2-bp-cell-export-html')?.addEventListener('click', () => {
      const html = buildCellReportHtml(ctx);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `entry-erp-${ctx.mod.key}-${ctx.role.id}-access.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    backdrop.querySelector('#v2-bp-cell-export-pdf')?.addEventListener('click', () => {
      const html = buildCellReportHtml(ctx);
      const win = window.open('', '_blank', 'noopener,noreferrer');
      if (!win) return;
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus();
      setTimeout(() => win.print(), 250);
    });

    backdrop.querySelector('#v2-bp-cell-modal-x')?.focus();
  }

  function renderSlotInspector(capIndex) {
    if (!state.selectedSlotId) return '';
    const directCaps = [...capIndex.values()].filter((c) =>
      (c.uiSlots || []).some((s) => s.id === state.selectedSlotId)
    );
    if (directCaps.length === 0) return '';

    const primaryCap = directCaps[0];
    const slotMeta = (primaryCap.uiSlots || []).find((s) => s.id === state.selectedSlotId);
    const isTab = String(state.selectedSlotId).includes('.tab.');
    const slotTitle = slotMeta?.label || state.selectedSlotId;

    // Permissions that automatically grant this screen/button via prerequisites
    const impliedBy = [];
    const seenImplied = new Set(directCaps.map((c) => c.key));
    for (const dc of directCaps) {
      for (const h of computeReverseHolders(dc.key, capIndex)) {
        if (!seenImplied.has(h.key)) {
          seenImplied.add(h.key);
          impliedBy.push(h);
        }
      }
    }

    // Dropdown lookups & prerequisites needed for this screen/button to work
    const prereqLookups = [];
    const seenPrereq = new Set();
    const conflicts = [];
    const seenConflict = new Set();
    const roles = new Set();

    for (const dc of directCaps) {
      for (const r of inferRolesForCapability(dc)) roles.add(r);
      const cl = computeClientClosure(dc.key, capIndex);
      for (const k of cl) {
        const c = capIndex.get(k);
        if (c && c.backendOnly && !seenPrereq.has(c.key)) {
          seenPrereq.add(c.key);
          prereqLookups.push(`${c.label} (${c.moduleLabel})`);
        }
      }
      for (const conf of dc.conflicts || []) {
        const ck = `${conf.withKey}|${conf.reason}`;
        if (!seenConflict.has(ck)) {
          seenConflict.add(ck);
          conflicts.push(`${conf.withLabel} (${conf.withModuleLabel})`);
        }
      }
    }

    return `<section class="v2-card" style="border-color:var(--ux-accent);margin-bottom:4px;" aria-live="polite">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <span class="v2-ptree-badge ${isTab ? 'v2-ptree-badge--direct' : 'v2-ptree-badge--inherited'}">${isTab ? 'Screen Tab' : 'Inline Form / Action Button'}</span>
          <h3 style="margin:6px 0 2px;">${esc(primaryCap.moduleLabel)} &rsaquo; ${esc(slotTitle)}</h3>
          <p class="v2-muted" style="margin:0;font-size:var(--text-xs);">
            ${
              isTab
                ? 'Appears in the workspace tab bar whenever a user holds the required View permission (or any create/approve action that depends on it).'
                : 'Appears in the workspace action bar / row controls when a user holds the required action permission.'
            }
          </p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-bp-slot-clear">Close Inspector</button>
      </div>
      <div class="v2-balanced-card-grid" style="font-size:var(--text-xs);">
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Unlocked By Permission(s)</div>
          <div class="v2-ptree-ux-chips">
            ${directCaps.map((c) => `<button type="button" class="v2-ptree-jump" data-wm-cap="${esc(c.key)}">${esc(c.label)} (Direct)</button>`).join('')}
            ${impliedBy.map((c) => `<button type="button" class="v2-ptree-jump" data-wm-cap="${esc(c.key)}">${esc(c.label)} (Auto-includes)</button>`).join('')}
          </div>
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Standard Roles With Access</div>
          <div class="v2-ptree-ux-chips">
            ${[...roles].map((r) => `<span class="v2-ptree-badge v2-ptree-badge--role">${esc(r)}</span>`).join('')}
          </div>
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Dropdown Lookups Needed</div>
          ${
            prereqLookups.length
              ? `<div class="v2-ptree-ux-chips">${prereqLookups.map((d) => `<span class="v2-ptree-slot">${esc(d)}</span>`).join('')}</div>`
              : '<div class="v2-muted">No extra dropdown lookups required</div>'
          }
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Separation of Duties Rules</div>
          ${
            conflicts.length
              ? `<div class="v2-ptree-ux-chips">${conflicts.map((n) => `<span class="v2-ptree-badge v2-ptree-badge--conflict">Conflicts with ${esc(n)}</span>`).join('')}</div>`
              : '<div class="v2-muted">No Maker/Checker conflicts on this screen</div>'
          }
        </div>
      </div>
    </section>`;
  }

  function renderPermissionInspector(modules, capIndex) {
    const optionsHtml = modules
      .map((mod) => {
        const caps = (mod.resources || []).flatMap((r) => r.capabilities);
        return `<optgroup label="${esc(mod.label)}">
          ${caps
            .map(
              (c) => `<option value="${esc(c.key)}" ${state.selectedCapKey === c.key ? 'selected' : ''}>${esc(c.label)}${c.backendOnly ? ' (Dropdown Lookup)' : ''}</option>`
            )
            .join('')}
        </optgroup>`;
      })
      .join('');

    let resultHtml = `<p class="v2-muted" style="margin:8px 0 0;font-size:var(--text-xs);">Pick any permission above (or click any permission box in the World Map below) to see every sidebar item, screen tab, button, and dropdown menu it unlocks.</p>`;

    if (state.selectedCapKey && capIndex.has(state.selectedCapKey)) {
      const chosen = capIndex.get(state.selectedCapKey);
      const closure = computeClientClosure(state.selectedCapKey, capIndex);

      const directSlots = (chosen.uiSlots || []).map((s) => s.label);
      const unlockedWorkspaces = new Set();
      const autoTabs = [];
      const autoDropdowns = [];
      const seenTabs = new Set();

      for (const k of closure) {
        const c = capIndex.get(k);
        if (!c) continue;
        for (const s of c.uiSlots || []) {
          if (String(s.id).includes('.tab.')) {
            unlockedWorkspaces.add(c.moduleLabel);
            const tabLabel = `${c.moduleLabel} › ${s.label.replace(/^Tab:\s*/i, '')}`;
            if (!seenTabs.has(tabLabel)) {
              seenTabs.add(tabLabel);
              autoTabs.push({ label: tabLabel, isDirect: k === chosen.key });
            }
          }
        }
        if (c.backendOnly) {
          autoDropdowns.push(`${c.label} (${c.moduleLabel})`);
        }
      }

      const conflictNotes = (chosen.conflicts || []).map((c) => `${c.withLabel} (${c.withModuleLabel})`);

      resultHtml = `<div class="v2-balanced-card-grid" style="margin-top:10px;font-size:var(--text-xs);">
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Directly Enables</div>
          ${
            chosen.backendOnly
              ? '<div class="v2-muted">Dropdown lookup only (no screens or buttons)</div>'
              : directSlots.length
                ? `<div class="v2-ptree-ux-chips">${directSlots.map((s) => `<span class="v2-ptree-slot v2-ptree-slot--action">${esc(s)}</span>`).join('')}</div>`
                : '<div class="v2-muted">Internal access only</div>'
          }
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Sidebar &amp; Screen Tabs Unlocked</div>
          ${
            autoTabs.length
              ? `<div class="v2-ptree-ux-chips">${autoTabs.map((t) => `<span class="v2-ptree-slot v2-ptree-slot--tab">${esc(t.label)}${t.isDirect ? '' : ' (auto)'}</span>`).join('')}</div>`
              : '<div class="v2-muted">No workspaces or tabs added to sidebar</div>'
          }
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Dropdown Lookups Enabled</div>
          ${
            autoDropdowns.length
              ? `<div class="v2-ptree-ux-chips">${autoDropdowns.map((d) => `<span class="v2-ptree-slot">${esc(d)}</span>`).join('')}</div>`
              : '<div class="v2-muted">None</div>'
          }
        </div>
        <div class="v2-ptree-ux-box">
          <div class="v2-ptree-ux-title">Conflicts With (Maker / Checker)</div>
          ${
            conflictNotes.length
              ? `<div class="v2-ptree-ux-chips">${conflictNotes.map((n) => `<span class="v2-ptree-badge v2-ptree-badge--conflict">${esc(n)}</span>`).join('')}</div>`
              : '<div class="v2-muted">No SoD conflicts</div>'
          }
        </div>
      </div>`;
    }

    return `<section class="entry-control-evidence" style="padding:14px 16px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <label class="v2-ptree-filter-select" style="flex:1 1 320px;">
          <strong style="white-space:nowrap;">Inspect Any Permission:</strong>
          <select id="v2-bp-cap-select" class="v2-input" style="min-width:260px;flex:1 1 260px;">
            <option value="">— Choose a permission to see every screen it unlocks —</option>
            ${optionsHtml}
          </select>
        </label>
        ${state.selectedCapKey ? '<button type="button" class="v2-btn v2-btn--ghost" id="v2-bp-cap-clear">Clear Selection</button>' : ''}
      </div>
      ${resultHtml}
    </section>`;
  }

  function buildExportHtml() {
    const bp = state.data?.blueprint;
    if (!bp) return '';
    const mods = bp.modules || [];
    const capIndex = indexBlueprintCapabilities(mods);
    const sysName = state.data?.system?.name || 'Entry.ERP';
    const generatedAt = new Date().toLocaleString();
    const archSvg = buildArchitectureSvg(mods, '');
    const worldMapSvg = buildPermissionToScreenWorldMapSvg(mods, capIndex, '', '', '', '');
    const roleMatrixHtml = buildRoleAccessMatrixHtml(mods, '', '');

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Entry.ERP System Overview &amp; Permission-to-Screen World Map</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    h2 { font-size: 16px; margin: 22px 0 10px; }
    .muted { color: #475569; font-size: 12px; }
    .header { border-bottom: 2px solid #0f4c3a; padding-bottom: 14px; margin-bottom: 18px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .svg-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px; background: #f8fafc; margin-bottom: 18px; }
    .svg-card svg { width: 100%; height: auto; display: block; }
    .v2-matrix-table { width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1; margin-bottom: 18px; }
    .v2-matrix-table th, .v2-matrix-table td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: center; }
    .v2-matrix-row-th, .v2-matrix-corner { text-align: left !important; background: #f8fafc; font-weight: 700; }
    .v2-matrix-col-btn, .v2-mcell { border: none; background: transparent; width: 100%; display: flex; flex-direction: column; align-items: center; font: inherit; color: inherit; padding: 2px; }
    .v2-matrix-col-title, .v2-mcell-head { font-weight: 700; }
    .v2-matrix-col-sub, .v2-mcell-sub { font-size: 10px; color: #475569; }
    .v2-mcell--full { background: #dcfce7; }
    .v2-mcell--create { background: #ecfdf5; }
    .v2-mcell--approve { background: #dbeafe; }
    .v2-mcell--view { background: #f1f5f9; }
    .v2-mcell--admin { background: #f3e8ff; }
    .v2-mcell--sod { background: #f8fafc; color: #64748b; }
    @media print { body { padding: 12px; } }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Entry.ERP — System Overview &amp; Permission-to-Screen World Map</h1>
      <div class="muted">Workspace: <strong>${esc(sysName)}</strong> · Role Access Matrix &amp; Every Permission Mapped to Every Screen</div>
    </div>
    <div class="muted">Generated: ${esc(generatedAt)}</div>
  </header>
  <h2>1. Role Access Matrix (What Each Role Can Access)</h2>
  ${roleMatrixHtml}
  <h2>2. 12-Module System Architecture &amp; Event Flows</h2>
  <div class="svg-card">${archSvg}</div>
  <h2>3. Permission &rarr; Screen World Map (All ${esc(bp.summary?.totalCapabilities || 0)} Permissions)</h2>
  <div class="svg-card">${worldMapSvg}</div>
</body>
</html>`;
  }

  function downloadHtml() {
    const html = buildExportHtml();
    if (!html) return;
    const dateStr = new Date().toISOString().slice(0, 10);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entry-erp-world-map-${dateStr}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function printPdf() {
    const html = buildExportHtml();
    if (!html) return;
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (!win) {
      downloadHtml();
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  }

  function render() {
    if (state.loading) {
      container.innerHTML = '<p class="v2-muted" role="status">Loading whole-system overview &amp; world map&hellip;</p>';
      return;
    }
    if (state.error) {
      container.innerHTML = `<div class="entry-control-evidence entry-control-evidence--warning" role="alert">${esc(state.error)}</div>`;
      return;
    }
    const bp = state.data?.blueprint;
    if (!bp) {
      container.innerHTML = '<p class="v2-muted">No system blueprint available.</p>';
      return;
    }

    const mods = bp.modules || [];
    const capIndex = indexBlueprintCapabilities(mods);
    const totalTabs = new Set(
      mods.flatMap((m) => m.resources.flatMap((r) => r.capabilities.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.tab.')).map((s) => s.id))))
    ).size;
    const totalActions = new Set(
      mods.flatMap((m) => m.resources.flatMap((r) => r.capabilities.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.action.')).map((s) => s.id))))
    ).size;

    const archSvg = buildArchitectureSvg(mods, state.selectedMod);
    const worldMapSvg = buildPermissionToScreenWorldMapSvg(mods, capIndex, state.selectedCapKey, state.selectedMod, state.selectedSlotId, state.selectedRole);
    const roleMatrixHtml = buildRoleAccessMatrixHtml(mods, state.selectedRole, state.selectedCellKey);
    const selectedRoleObj = ROLE_COLUMNS.find((r) => r.id === state.selectedRole);

    const subroleCatalog = Array.isArray(state.data?.subroleCatalog) ? state.data.subroleCatalog : [];
    const totalSubroles = Number(state.data?.subroleSummary?.totalSubroles || 0) ||
      subroleCatalog.reduce((sum, m) => sum + (m.resources || []).reduce((rSum, r) => rSum + (r.subroles?.length || 0), 0), 0);
    const totalResources = Number(state.data?.subroleSummary?.totalResources || 0) ||
      subroleCatalog.reduce((sum, m) => sum + (m.resources?.length || 0), 0);
    const interModulePickers = state.data?.interModulePickers && typeof state.data.interModulePickers === 'object'
      ? Object.entries(state.data.interModulePickers)
      : [];

    const filteredSubroleModules = state.selectedMod
      ? subroleCatalog.filter((m) => m.moduleKey === state.selectedMod)
      : subroleCatalog;

    const subroleCatalogHtml = filteredSubroleModules.length > 0
      ? `<div class="v2-table-wrap">
          <table class="v2-table">
            <thead>
              <tr>
                <th scope="col">Workspace</th>
                <th scope="col">Resource</th>
                <th scope="col">Named Subroles (ADR-0035)</th>
                <th scope="col">SoD Posture</th>
              </tr>
            </thead>
            <tbody>
              ${filteredSubroleModules
                .flatMap((mod) =>
                  (mod.resources || []).map((res) => {
                    const subs = res.subroles || [];
                    const conflictCount = subs.filter((s) => Array.isArray(s.internalSodConflicts) && s.internalSodConflicts.length > 0).length;
                    const subNames = subs
                      .map((s) => `<strong>${esc(s.label || s.name || s.key)}</strong> <span class="v2-muted">(${(s.capabilities || []).length})</span>`)
                      .join(' &middot; ');
                    const tone = conflictCount > 0 ? 'entry-wf-status--warning' : 'entry-wf-status--success';
                    const sodText = conflictCount > 0 ? `${conflictCount} combined-duty` : 'All SoD clean';
                    return `<tr>
                      <td><strong>${esc(mod.moduleLabel || mod.label || mod.moduleKey)}</strong></td>
                      <td>${esc(res.resourceLabel || res.label || res.resourceKey)}</td>
                      <td style="font-size:var(--text-xs);line-height:1.5;">${subNames || '—'}</td>
                      <td><span class="entry-wf-status ${tone}"><span class="entry-wf-status-dot" aria-hidden="true"></span><span>${esc(sodText)}</span></span></td>
                    </tr>`;
                  }),
                )
                .join('')}
            </tbody>
          </table>
        </div>`
      : '<p class="v2-muted">No subroles registered for this workspace filter.</p>';

    const interModulePickersHtml = interModulePickers.length > 0
      ? `<div class="v2-table-wrap" style="margin-top:12px;">
          <table class="v2-table">
            <thead>
              <tr>
                <th scope="col">Consumer Module</th>
                <th scope="col">Target Provider</th>
                <th scope="col">Reference Picker (ADR-0036 Inter-Module Trust)</th>
                <th scope="col">Purpose</th>
              </tr>
            </thead>
            <tbody>
              ${interModulePickers
                .map(([key, picker]) => `<tr>
                  <td><strong>${esc(picker.consumerModule || '—')}</strong></td>
                  <td>${esc(picker.targetModule || '—')}</td>
                  <td class="v2-mono" style="font-size:var(--text-xs);">${esc(key)}</td>
                  <td style="font-size:var(--text-xs);">${esc(picker.description || picker.label || 'Read-only signed reference lookup')}</td>
                </tr>`)
                .join('')}
            </tbody>
          </table>
        </div>`
      : '';

    container.innerHTML = `<div class="v2-stack">
      <div class="v2-metrics-strip">
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Workspaces</div>
            <span class="v2-metric-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(mods.length)}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">12 ERP modules + IAM · 0 cross-module perm edges</span>
            <a href="#v2-bp-arch-heading" class="v2-metric-link">Architecture &amp; Trust →</a>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Named Subroles</div>
            <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(totalSubroles)}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">Across ${esc(totalResources)} resources · ${esc(bp.summary?.totalCapabilities || 0)} permissions</span>
            <a href="#v2-bp-subroles-heading" class="v2-metric-link">Subrole Catalogue →</a>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Screens &amp; Trust</div>
            <span class="v2-metric-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
            </span>
          </div>
          <div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(totalTabs)} tabs · ${esc(totalActions)} actions</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(interModulePickers.length)} ADR-0036 inter-module pickers</span>
            <a href="#v2-bp-worldmap-heading" class="v2-metric-link">World Map →</a>
          </div>
        </div>
      </div>

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 8px;">
          <div>
            <h3 id="v2-bp-matrix-heading" style="margin:0;">1. Role Access Matrix (What Each Role Can Access)</h3>
            <p class="v2-muted" style="margin:2px 0 0;font-size:var(--text-xs);">Click any <strong>cell</strong> to inspect &amp; export a focused Role &times; Workspace report, or click a <strong>role column header</strong> to highlight that role on the World Map.</p>
          </div>
          ${
            selectedRoleObj
              ? `<button type="button" class="v2-btn v2-btn--ghost" id="v2-bp-role-clear">Clear ${esc(selectedRoleObj.label)} Lens</button>`
              : ''
          }
        </div>
        ${roleMatrixHtml}
      </div>

      ${renderPermissionInspector(mods, capIndex)}
      ${renderSlotInspector(capIndex)}

      <div>
        <h3 id="v2-bp-subroles-heading" style="margin:8px 0 4px;">2. Named Subroles Catalogue (ADR-0035 — First-Class Resource Authorities)</h3>
        <p class="v2-muted" style="margin:0 0 8px;font-size:var(--text-xs);">Every permission belongs to a named resource subrole. Prerequisites are strictly intra-module (ADR-0036); cross-module dropdowns use signed inter-module trust pickers below.</p>
        ${subroleCatalogHtml}
      </div>

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 8px;">
          <h3 id="v2-bp-worldmap-heading" style="margin:0;">3. Permission &rarr; Screen World Map${selectedRoleObj ? ` (Highlighting: ${esc(selectedRoleObj.label)})` : ' (Every Permission Mapped to Every Screen)'}</h3>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <label class="v2-ptree-filter-select">
              <span class="v2-muted" style="font-size:var(--text-xs);font-weight:600;">Filter Workspace:</span>
              <select id="v2-bp-mod-filter" class="v2-input">
                <option value="">All ${esc(mods.length)} Workspaces</option>
                ${mods.map((m) => `<option value="${esc(m.key)}" ${state.selectedMod === m.key ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
              </select>
            </label>
          </div>
        </div>
        <div style="max-height:660px;overflow:auto;border-radius:10px;border:1px solid var(--ux-border);background:#f8fafc;">
          ${worldMapSvg}
        </div>
      </div>

      <div>
        <h3 id="v2-bp-arch-heading" style="margin:8px 0 8px;">4. 12-Module System Architecture, Outbox Flows &amp; Inter-Module Trust Pickers (ADR-0036)</h3>
        <div class="v2-ptree-wrap">${archSvg}</div>
        ${interModulePickersHtml}
      </div>

      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-bp-export-html">Export World Map HTML</button>
        <button type="button" class="v2-btn v2-btn--primary" id="v2-bp-export-pdf">Print / Save PDF</button>
      </div>
    </div>`;

    container.querySelectorAll('[data-bp-cell]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-bp-cell') || '';
        if (state.selectedCellKey === key) {
          closeCellModal({ restoreFocus: true });
          return;
        }
        state.selectedCellKey = key;
        container.querySelectorAll('[data-bp-cell]').forEach((other) => {
          const active = other.getAttribute('data-bp-cell') === key;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        openCellModal(mods, capIndex, btn);
      });
    });
    container.querySelectorAll('[data-bp-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const roleId = btn.getAttribute('data-bp-role') || '';
        state.selectedRole = state.selectedRole === roleId ? '' : roleId;
        state.selectedCapKey = '';
        state.selectedSlotId = '';
        render();
      });
    });
    container.querySelector('#v2-bp-role-clear')?.addEventListener('click', () => {
      state.selectedRole = '';
      render();
    });
    container.querySelector('#v2-bp-cap-select')?.addEventListener('change', (e) => {
      state.selectedCapKey = e.target.value || '';
      state.selectedSlotId = '';
      state.selectedRole = '';
      render();
    });
    container.querySelector('#v2-bp-cap-clear')?.addEventListener('click', () => {
      state.selectedCapKey = '';
      render();
    });
    container.querySelector('#v2-bp-slot-clear')?.addEventListener('click', () => {
      state.selectedSlotId = '';
      render();
    });
    container.querySelector('#v2-bp-mod-filter')?.addEventListener('change', (e) => {
      state.selectedMod = e.target.value || '';
      render();
    });
    container.querySelectorAll('[data-wm-cap]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-wm-cap') || '';
        state.selectedCapKey = state.selectedCapKey === key ? '' : key;
        state.selectedSlotId = '';
        state.selectedRole = '';
        render();
      });
    });
    container.querySelectorAll('[data-wm-slot]').forEach((el) => {
      el.addEventListener('click', () => {
        const slotId = el.getAttribute('data-wm-slot') || '';
        state.selectedSlotId = state.selectedSlotId === slotId ? '' : slotId;
        state.selectedCapKey = '';
        state.selectedRole = '';
        render();
      });
    });
    container.querySelectorAll('[data-bp-select]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-bp-select') || '';
        state.selectedMod = state.selectedMod === key ? '' : key;
        render();
      });
    });
    container.querySelector('#v2-bp-export-html')?.addEventListener('click', downloadHtml);
    container.querySelector('#v2-bp-export-pdf')?.addEventListener('click', printPdf);
  }

  load();
}
