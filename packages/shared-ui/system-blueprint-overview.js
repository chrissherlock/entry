/**
 * Tenant-Wide System Overview & Full Screen-to-Permission Blueprint
 * (`packages/shared-ui/system-blueprint-overview.js`)
 *
 * Mounted inside Settings -> Tenant Diagnostics -> System Overview & Blueprint.
 * Gated by `settings:dag:read` (auto-enabled for Business Owners & Super Admins).
 *
 * Renders:
 * 1. 12-Module System Architecture & Data-Flow Map (SVG)
 * 2. Complete Permission-to-Screen Blueprint DAG (unfiltered across all 12 workspaces + IAM)
 * 3. Export HTML Report & Print / Save PDF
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

  // Place 11 satellites cleanly on an outer ellipse around Entry.Books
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

function buildFullScreenPermissionDagSvg(modules, selectedMod) {
  const rowH = 66;
  const topPad = 56;
  const width = 1040;
  const height = Math.max(440, topPad + modules.length * rowH + 36);

  const modY = new Map();
  modules.forEach((m, i) => modY.set(m.key, topPad + i * rowH + 26));

  const rowsSvg = modules
    .map((m) => {
      const y = modY.get(m.key);
      const isSel = selectedMod === m.key;
      const caps = (m.resources || []).flatMap((r) => r.capabilities);
      const tabs = [];
      const actions = [];
      const seenT = new Set();
      const seenA = new Set();
      const crossLookups = new Set();

      for (const c of caps) {
        for (const s of c.uiSlots || []) {
          const id = String(s.id || '');
          const clean = String(s.label || '').replace(/^(Tab|Action):\s*/i, '');
          if (id.includes('.tab.') && !seenT.has(clean)) {
            seenT.add(clean);
            tabs.push({ label: clean, perm: c.label });
          } else if (id.includes('.action.') && !seenA.has(clean)) {
            seenA.add(clean);
            actions.push({ label: clean, perm: c.label });
          }
        }
        for (const p of c.prerequisites || []) {
          if (p.crossModule) crossLookups.add(`${p.label} (${p.moduleLabel})`);
        }
      }

      const active = !selectedMod || isSel;
      const op = active ? '1' : '0.28';
      const tabTxt = tabs.map((t) => t.label).join(' · ') || 'No standalone tabs';
      const actTxt = actions.map((a) => a.label).join(' · ') || 'Read-only / Admin';
      const trim = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

      return `<g class="v2-pchart-node" data-bp-select="${esc(m.key)}" opacity="${op}" style="cursor:pointer;">
        <!-- Col 1: Workspace & Permission Count -->
        <rect x="24" y="${y - 23}" width="218" height="46" rx="8" fill="${isSel ? '#eff6ff' : '#ffffff'}" stroke="${isSel ? '#1d4ed8' : '#0f4c3a'}" stroke-width="${isSel ? '2.2' : '1.3'}"/>
        <text x="36" y="${y - 4}" font-size="13" font-weight="700" fill="#0f172a">${esc(m.label)}</text>
        <text x="36" y="${y + 13}" font-size="10.5" fill="#475569">${esc(caps.length)} permissions · ${esc(crossLookups.size)} cross-lookups</text>

        <!-- Arrow 1 -> 2 -->
        <line x1="242" y1="${y}" x2="294" y2="${y}" stroke="#0f4c3a" stroke-width="1.6" marker-end="url(#bp-arrow-green)"/>

        <!-- Col 2: Screens & Tabs Unlocked by :read -->
        <rect x="298" y="${y - 23}" width="318" height="46" rx="8" fill="#ffffff" stroke="#0f4c3a" stroke-width="1.2"/>
        <text x="310" y="${y - 4}" font-size="11.5" font-weight="700" fill="#0f4c3a">${esc(tabs.length)} Screen Tab${tabs.length === 1 ? '' : 's'} (View Permissions)</text>
        <text x="310" y="${y + 13}" font-size="10.5" fill="#334155">${esc(trim(tabTxt, 46))}</text>

        <!-- Arrow 2 -> 3 -->
        <line x1="616" y1="${y}" x2="668" y2="${y}" stroke="#2563eb" stroke-width="1.6" marker-end="url(#bp-arrow-blue)"/>

        <!-- Col 3: Inline Forms & Action Buttons Unlocked by :create / :approve / :release -->
        <rect x="672" y="${y - 23}" width="344" height="46" rx="8" fill="#f8fafc" stroke="#2563eb" stroke-width="1.2"/>
        <text x="684" y="${y - 4}" font-size="11.5" font-weight="700" fill="#1e3a8a">${esc(actions.length)} Form / Action Button${actions.length === 1 ? '' : 's'} (Write / Approve)</text>
        <text x="684" y="${y + 13}" font-size="10.5" fill="#334155">${esc(trim(actTxt, 50))}</text>
      </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Full Permission-to-Screen Blueprint DAG" class="v2-pchart-svg">
    <defs>
      <marker id="bp-arrow-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#0f4c3a"/>
      </marker>
      <marker id="bp-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb"/>
      </marker>
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" rx="10" fill="#f8fafc"/>
    <text x="24" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">1. WORKSPACE</text>
    <text x="298" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#0f4c3a">2. SCREENS &amp; TABS (VIEW PERMISSIONS)</text>
    <text x="672" y="32" font-size="12" font-weight="700" letter-spacing="0.6" fill="#1e40af">3. FORMS &amp; BUTTONS (CREATE / APPROVE / RELEASE)</text>
    ${rowsSvg}
  </svg>`;
}

export function renderSystemBlueprintOverview(container) {
  if (!container) return;

  const state = {
    loading: true,
    error: '',
    data: null,
    selectedMod: '',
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

  function buildExportHtml() {
    const bp = state.data?.blueprint;
    if (!bp) return '';
    const mods = bp.modules || [];
    const sysName = state.data?.system?.name || 'Entry.ERP';
    const generatedAt = new Date().toLocaleString();
    const archSvg = buildArchitectureSvg(mods, '');
    const screenDagSvg = buildFullScreenPermissionDagSvg(mods, '');

    const tableRows = mods
      .map((m) => {
        const caps = (m.resources || []).flatMap((r) => r.capabilities);
        const tabs = [...new Set(caps.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.tab.')).map((s) => s.label.replace(/^Tab:\s*/i, ''))))];
        const acts = [...new Set(caps.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.action.')).map((s) => s.label.replace(/^Action:\s*/i, ''))))];
        const cross = [...new Set(caps.flatMap((c) => (c.prerequisites || []).filter((p) => p.crossModule).map((p) => `${p.label} (${p.moduleLabel})`)))];
        return `<tr>
          <td><strong>${esc(m.label)}</strong></td>
          <td>${esc(tabs.join(', ') || '—')}</td>
          <td>${esc(acts.join(', ') || '—')}</td>
          <td>${esc(cross.join(', ') || 'Self-contained')}</td>
        </tr>`;
      })
      .join('');

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Entry.ERP System Overview &amp; Full Screen Blueprint</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    h2 { font-size: 16px; margin: 22px 0 10px; }
    .muted { color: #475569; font-size: 12px; }
    .header { border-bottom: 2px solid #0f4c3a; padding-bottom: 14px; margin-bottom: 18px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .svg-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px; background: #f8fafc; margin-bottom: 18px; page-break-inside: avoid; }
    .svg-card svg { width: 100%; height: auto; display: block; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1; }
    th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    th { background: #f8fafc; font-weight: 700; }
    @media print { body { padding: 12px; } }
  </style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Entry.ERP — System Overview &amp; Full Screen Blueprint</h1>
      <div class="muted">Workspace: <strong>${esc(sysName)}</strong> · Complete 12-Module Architecture &amp; Permission-to-Screen Map</div>
    </div>
    <div class="muted">Generated: ${esc(generatedAt)}</div>
  </header>
  <h2>1. 12-Module System Architecture &amp; Event Flows</h2>
  <div class="svg-card">${archSvg}</div>
  <h2>2. Full Permission-to-Screen Blueprint DAG</h2>
  <div class="svg-card">${screenDagSvg}</div>
  <h2>3. Workspace Screen &amp; Cross-Lookup Reference</h2>
  <table>
    <thead>
      <tr>
        <th>Workspace</th>
        <th>Screen Tabs</th>
        <th>Forms &amp; Action Buttons</th>
        <th>Cross-Workspace Lookups</th>
      </tr>
    </thead>
    <tbody>${tableRows}</tbody>
  </table>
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
    a.download = `entry-erp-system-blueprint-${dateStr}.html`;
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
      container.innerHTML = '<p class="v2-muted" role="status">Loading whole-system overview &amp; screen blueprint&hellip;</p>';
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
    const totalTabs = new Set(
      mods.flatMap((m) => m.resources.flatMap((r) => r.capabilities.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.tab.')).map((s) => s.id))))
    ).size;
    const totalActions = new Set(
      mods.flatMap((m) => m.resources.flatMap((r) => r.capabilities.flatMap((c) => (c.uiSlots || []).filter((s) => String(s.id).includes('.action.')).map((s) => s.id))))
    ).size;

    const archSvg = buildArchitectureSvg(mods, state.selectedMod);
    const screenDagSvg = buildFullScreenPermissionDagSvg(mods, state.selectedMod);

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

      <div class="entry-control-evidence" style="font-size:var(--text-xs);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
        <span><strong>Whole-System Blueprint:</strong> Shows the complete Entry.ERP architecture and every screen/tab/form unlocked by permissions across all workspaces (independent of any single user&rsquo;s current role). Click any workspace to highlight it.</span>
        ${state.selectedMod ? '<button type="button" class="v2-btn v2-btn--ghost" id="v2-bp-clear">Show All Workspaces</button>' : ''}
      </div>

      <div>
        <h3 style="margin:4px 0 8px;">1. 12-Module System Architecture &amp; Event Flows</h3>
        <div class="v2-ptree-wrap">${archSvg}</div>
      </div>

      <div>
        <h3 style="margin:8px 0 8px;">2. Full Permission-to-Screen Blueprint DAG</h3>
        <div class="v2-ptree-wrap">${screenDagSvg}</div>
      </div>

      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-bp-export-html">Export Blueprint HTML</button>
        <button type="button" class="v2-btn v2-btn--primary" id="v2-bp-export-pdf">Print / Save PDF</button>
      </div>
    </div>`;

    container.querySelectorAll('[data-bp-select]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-bp-select') || '';
        state.selectedMod = state.selectedMod === key ? '' : key;
        render();
      });
    });
    container.querySelector('#v2-bp-clear')?.addEventListener('click', () => {
      state.selectedMod = '';
      render();
    });
    container.querySelector('#v2-bp-export-html')?.addEventListener('click', downloadHtml);
    container.querySelector('#v2-bp-export-pdf')?.addEventListener('click', printPdf);
  }

  load();
}
