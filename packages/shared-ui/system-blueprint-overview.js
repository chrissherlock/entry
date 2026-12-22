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

/**
 * Full "World Map" of EVERY permission mapped to EVERY screen tab, inline form/button,
 * or behind-the-scenes dropdown across all 12 workspaces + Tenant Settings & IAM.
 */
function buildPermissionToScreenWorldMapSvg(modules, capIndex, selectedCapKey, selectedMod) {
  const rowH = 30;
  const bandHeadH = 30;
  const bandGap = 14;
  const topPad = 54;
  const width = 1040;

  const highlightClosure = selectedCapKey ? computeClientClosure(selectedCapKey, capIndex) : null;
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
        const isLit = !highlightClosure || litTabs.has(t.id);
        const op = isLit ? '1' : '0.25';
        return `<g opacity="${op}">
          <rect x="400" y="${y - 12}" width="240" height="24" rx="6" fill="${litTabs.has(t.id) ? '#dcfce7' : '#ffffff'}" stroke="#0f4c3a" stroke-width="${litTabs.has(t.id) ? '2' : '1.1'}"/>
          <text x="412" y="${y + 4}" font-size="11" font-weight="700" fill="#0f4c3a">Tab: ${esc(t.label)}</text>
        </g>`;
      })
      .join('\n');

    const actNodes = actList
      .map((a) => {
        const y = actY.get(a.id);
        const isLit = !highlightClosure || litActs.has(a.id);
        const op = isLit ? '1' : '0.25';
        return `<g opacity="${op}">
          <rect x="704" y="${y - 12}" width="302" height="24" rx="6" fill="${litActs.has(a.id) ? '#dbeafe' : '#f8fafc'}" stroke="#2563eb" stroke-width="${litActs.has(a.id) ? '2' : '1.1'}"/>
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
    <text x="400" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">2. SCREEN TABS UNLOCKED</text>
    <text x="704" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">3. FORMS &amp; BUTTONS UNLOCKED</text>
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

      resultHtml = `<div style="margin-top:10px;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;font-size:var(--text-xs);">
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
    const worldMapSvg = buildPermissionToScreenWorldMapSvg(mods, capIndex, '', '');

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
    @media print { body { padding: 12px; } }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Entry.ERP — System Overview &amp; Permission-to-Screen World Map</h1>
      <div class="muted">Workspace: <strong>${esc(sysName)}</strong> · Every Permission Mapped to Every Screen Tab, Form &amp; Button</div>
    </div>
    <div class="muted">Generated: ${esc(generatedAt)}</div>
  </header>
  <h2>1. 12-Module System Architecture &amp; Event Flows</h2>
  <div class="svg-card">${archSvg}</div>
  <h2>2. Permission &rarr; Screen World Map (All ${esc(bp.summary?.totalCapabilities || 0)} Permissions)</h2>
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
    const worldMapSvg = buildPermissionToScreenWorldMapSvg(mods, capIndex, state.selectedCapKey, state.selectedMod);

    container.innerHTML = `<div class="v2-stack">
      <div class="v2-metrics-strip">
        <div class="v2-metric-cell">
          <div class="v2-metric-label">Workspaces</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${esc(mods.length)} <span class="v2-muted" style="font-size:var(--text-xs);font-weight:400;">(12 ERP + IAM)</span></div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-label">Screens &amp; Forms</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${esc(totalTabs)} tabs &middot; ${esc(totalActions)} actions</div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-label">Total Permissions</div>
          <div class="v2-metric-value" style="font-size:var(--text-base);">${esc(bp.summary?.totalCapabilities || 0)}</div>
        </div>
      </div>

      ${renderPermissionInspector(mods, capIndex)}

      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 8px;">
          <h3 style="margin:0;">1. Permission &rarr; Screen World Map (Every Permission Mapped to Every Screen)</h3>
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
        <h3 style="margin:8px 0 8px;">2. 12-Module System Architecture &amp; Event Flows</h3>
        <div class="v2-ptree-wrap">${archSvg}</div>
      </div>

      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-bp-export-html">Export World Map HTML</button>
        <button type="button" class="v2-btn v2-btn--primary" id="v2-bp-export-pdf">Print / Save PDF</button>
      </div>
    </div>`;

    container.querySelector('#v2-bp-cap-select')?.addEventListener('change', (e) => {
      state.selectedCapKey = e.target.value || '';
      render();
    });
    container.querySelector('#v2-bp-cap-clear')?.addEventListener('click', () => {
      state.selectedCapKey = '';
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
