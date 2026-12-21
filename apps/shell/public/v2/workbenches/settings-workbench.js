/**
 * Canonical 5-Tab Tenant Settings & IAM Workbench (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/settings-workbench.js`)
 *
 * Implements Stage 5.2 Tenant Settings Split:
 * 1. My Preferences
 * 2. Organisation (Entity-Level SoD Governance Mode)
 * 3. People & Access (embeds Interactive Permission DAG Explorer + Service Principals)
 * 4. Accounting Configuration (Posting Rules & GL mappings)
 * 5. Tenant Diagnostics (Admin Duty / audit.view gated: 12-module health + request traces)
 *
 * Strict ADR-0005/0021/0022 boundary: NEVER exposes Platform Catalog Administration.
 */

import { renderPermissionDagExplorer } from '/erp-shared/permission-dag-explorer.js';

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

export async function renderSettingsWorkbench(root, capPayload) {
  const isAdmin =
    capPayload.isErpAdmin === true ||
    String(capPayload.activeDuty || '').toLowerCase() === 'admin';
  const tabs = [
    { id: 'preferences', label: 'My Preferences' },
    { id: 'organisation', label: 'Organisation' },
    { id: 'people', label: 'People & Access' },
    { id: 'accounting', label: 'Accounting Configuration' },
    ...(isAdmin ? [{ id: 'diagnostics', label: 'Tenant Diagnostics' }] : []),
  ];

  let activeTab = 'preferences';
  let diagData = null;

  const render = () => {
    let tabBody = '';
    if (activeTab === 'preferences') {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      const activeUiVersion = capPayload.uiVersion || '2.0';
      const activeUiCodename = capPayload.uiCodename || 'Daintree';
      const releases = Array.isArray(capPayload.supportedUiReleases) && capPayload.supportedUiReleases.length
        ? capPayload.supportedUiReleases
        : [
            { version: '1.0', codename: 'Kosciuszko', description: 'Classic multi-page Entry.ERP workspace' },
            { version: '2.0', codename: 'Daintree', description: 'Consolidated 16-screen Role-First Workbench' },
          ];
      tabBody = `<div class="v2-stack">
        <div class="v2-card-header">
          <div>
            <h3>Appearance &amp; Workspace Profile</h3>
            <p class="v2-muted">Active theme: <strong>${isDark ? 'Dark (AAA 7:1)' : 'Light (AAA 7:1)'}</strong> · UI Profile: <strong>${esc(capPayload.uiProfile || 'FULL_ACCOUNTING')}</strong></p>
          </div>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-settings-theme-btn">Switch to ${isDark ? 'Light' : 'Dark'} Theme</button>
        </div>
        <div class="v2-card-header">
          <div>
            <h3>Personal UI Version Preference</h3>
            <p class="v2-muted">Active for your account only: <strong>v${esc(activeUiVersion)} "${esc(activeUiCodename)}"</strong>. Switching does not affect other users on this system.</p>
          </div>
          <div class="v2-wb-actions" role="group" aria-label="Choose personal UI version">
            ${releases
              .map(
                (rel) => `<button type="button" class="v2-btn ${rel.version === activeUiVersion ? 'v2-btn--primary' : 'v2-btn--secondary'}" data-ui-version-pick="${esc(rel.version)}" aria-pressed="${rel.version === activeUiVersion ? 'true' : 'false'}">v${esc(rel.version)} ${esc(rel.codename)}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="entry-control-evidence">
          <strong>Signed in as:</strong> ${esc(capPayload.user?.displayName || capPayload.user?.username || 'User')} · Active Duty: <strong>${esc(capPayload.activeDuty || 'operational')}</strong>
        </div>
      </div>`;
    } else if (activeTab === 'organisation') {
      tabBody = `<div class="v2-stack">
        <div class="v2-metrics-strip">
          <div class="v2-metric-cell"><div class="v2-metric-label">System Name</div><div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.name || 'Entry.Books')}</div></div>
          <div class="v2-metric-cell"><div class="v2-metric-label">Currency</div><div class="v2-metric-value" style="font-size:var(--text-lg);">${esc(capPayload.system?.currency || 'AUD')}</div></div>
          <div class="v2-metric-cell"><div class="v2-metric-label">SoD Governance Mode</div><div class="v2-metric-value" style="font-size:var(--text-sm);">${esc(capPayload.governanceMode || 'DUAL_DUTY_MAKER_CHECKER')}</div></div>
        </div>
        <p class="v2-muted">Entity-level Separation of Duties mode governs whether a single owner may directly post (<code>SINGLE_OWNER</code>) or whether Maker/Checker/Releaser handoffs are enforced (<code>DUAL_DUTY_MAKER_CHECKER</code>).</p>
        <div><a href="/settings.html" class="v2-btn v2-btn--secondary">Manage Full Organisation Settings →</a></div>
      </div>`;
    } else if (activeTab === 'people') {
      tabBody = `<div class="v2-stack">
        <div class="entry-control-evidence">
          <strong>Scoped Service Principals &amp; Users:</strong> All human accounts and third-party Service Principals resolve through the same $G_{dep}$ / $G_{sod}$ capability graph. Service Principals can never hold ERP Admin Duty.
        </div>
        <div id="v2-settings-dag-mount"></div>
        <div><a href="/settings.html#users" class="v2-btn v2-btn--secondary">Manage Users &amp; Grants →</a></div>
      </div>`;
    } else if (activeTab === 'accounting') {
      tabBody = `<div class="v2-stack">
        <p class="v2-muted">Control-account mappings, posting rules, and account confidentiality tiers (<code>general</code>, <code>payroll</code>, <code>banking</code>, <code>executive</code>) are managed centrally here rather than inside operational satellite views.</p>
        <div class="v2-wb-actions">
          <a href="/settings.html#posting-rules" class="v2-btn v2-btn--primary">Open Posting Rules →</a>
          <a href="/v2/#books" class="v2-btn v2-btn--secondary">Inspect Chart of Accounts →</a>
        </div>
      </div>`;
    } else if (activeTab === 'diagnostics') {
      const modCards = Array.isArray(diagData?.modules)
        ? `<div class="v2-metrics-strip">${diagData.modules
            .map(
              (m) => `<div class="v2-metric-cell"><div class="v2-metric-label">${esc(m.name)}</div><div><span class="entry-status-pill entry-status-pill--posted">${esc(m.status)}</span></div></div>`
            )
            .join('')}</div>`
        : '<p class="v2-muted">Loading tenant module diagnostics&hellip;</p>';
      tabBody = `<div class="v2-stack">
        <div class="entry-control-evidence">
          <strong>Tenant Diagnostics (Admin Duty Only):</strong> Scoped strictly to this ERP tenant. Platform Catalog Administration remains isolated on <code>/systems</code>.
        </div>
        ${modCards}
        <div class="v2-wb-actions">
          <a href="/request-traces.html" class="v2-btn v2-btn--secondary">Open Tenant Request Traces →</a>
          <a href="/settings.html#audit" class="v2-btn v2-btn--ghost">Audit Trail →</a>
        </div>
      </div>`;
    }

    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>Settings &amp; Access</h1>
            <span class="entry-status-pill entry-status-pill--posted">v2.0 Daintree</span>
          </div>
          <p class="v2-muted">Personal preferences, organisation governance, interactive Permission DAG, accounting configuration &amp; tenant diagnostics.</p>
        </div>
        <div class="v2-wb-actions">
          <a href="/settings.html" class="v2-btn v2-btn--ghost">Open Classic Settings</a>
        </div>
      </section>
      <section class="v2-card">
        <div class="v2-segmented-tabs" role="tablist" aria-label="Tenant Settings Sections">
          ${tabs
            .map(
              (t) => `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === t.id ? 'true' : 'false'}" data-settings-tab="${esc(t.id)}">${esc(t.label)}</button>`
            )
            .join('')}
        </div>
        <div class="v2-tab-panel">${tabBody}</div>
      </section>`;

    root.querySelectorAll('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-settings-tab');
        if (activeTab === 'diagnostics' && !diagData) {
          fetchJson('/api/v1/erp/diagnostics').then((d) => {
            diagData = d;
            render();
          });
        }
        render();
      });
    });

    root.querySelectorAll('[data-ui-version-pick]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextVersion = btn.getAttribute('data-ui-version-pick');
        if (!nextVersion) return;
        btn.disabled = true;
        try {
          const res = await fetch('/api/v1/erp/ui-preferences', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'fetch',
            },
            credentials: 'same-origin',
            body: JSON.stringify({ uiVersion: nextVersion }),
          });
          if (res.ok) {
            const updated = await res.json();
            capPayload.uiVersion = updated.uiVersion;
            capPayload.uiCodename = updated.uiCodename;
            if (updated.uiVersion === '1.0') {
              window.location.assign('/erp');
              return;
            }
          }
        } finally {
          render();
        }
      });
    });

    document.getElementById('v2-settings-theme-btn')?.addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (isDark) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('entry_theme', 'light');
      } else {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('entry_theme', 'dark');
      }
      render();
    });

    if (activeTab === 'people') {
      const dagMount = document.getElementById('v2-settings-dag-mount');
      if (dagMount) {
        renderPermissionDagExplorer(dagMount, capPayload);
      }
    }
  };

  render();
}
