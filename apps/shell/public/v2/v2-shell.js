/**
 * Entry Parallel /v2/ Tenant Shell & Home Workbench Runtime
 * (`apps/shell/public/v2/v2-shell.js`)
 *
 * Driven strictly by GET /api/v1/me/capabilities and GET /api/v1/workbench/summary.
 * Zero hardcoded role names, zero inline event handlers, strict CSP compliance.
 */

import {
  MODULE_UI_MANIFESTS,
  getModuleDisplayLabel,
  getModuleTargetPath,
} from '/erp-shared/module-manifest.js';
import { openDrawer } from '/erp-shared/drawer.js';
import { renderPermissionDagExplorer } from '/erp-shared/permission-dag-explorer.js';
import { updatePreAuthEnvStrip } from '/erp-shared/auth-shell.js';
import { renderBooksWorkbench } from './workbenches/books-workbench.js';
import { renderTreasuryWorkbench } from './workbenches/treasury-workbench.js';
import {
  SATELLITE_WORKBENCH_SPECS,
  renderSatelliteWorkbench,
} from './workbenches/satellite-workbench.js';
import { renderSettingsWorkbench } from './workbenches/settings-workbench.js';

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
  if (res.status === 401) {
    window.location.assign('/?reason=session_expired');
    return null;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function initTheme() {
  const saved = localStorage.getItem('entry_theme');
  if (saved === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  document.getElementById('v2-theme-toggle')?.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('entry_theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('entry_theme', 'dark');
    }
  });
}

function initUserMenu() {
  const btn = document.getElementById('v2-user-menu-btn');
  const menu = document.getElementById('v2-user-menu');
  if (!btn || !menu) return;

  btn.addEventListener('click', () => {
    const nextOpen = menu.hidden;
    menu.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  });

  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) {
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  });

  document.getElementById('v2-classic-toggle')?.addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      await fetch('/api/v1/erp/ui-preferences', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({ uiVersion: '1.0' }),
      });
    } catch {
      // Fall through to navigation
    }
    window.location.assign('/erp');
  });

  document.getElementById('v2-signout-btn')?.addEventListener('click', async () => {
    try {
      await fetch('/api/v1/auth/logout', {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch' },
        credentials: 'same-origin',
      });
    } finally {
      window.location.assign('/');
    }
  });
}

function renderSidebar(capPayload, activeView = 'home') {
  const nav = document.getElementById('v2-sidebar-nav');
  if (!nav) return;

  const uiProfile = capPayload.uiProfile || 'FULL_ACCOUNTING';
  const groups = capPayload.ui?.sidebarGroups || [];

  const homeHtml = `<div class="v2-sidebar-group">
    <a href="/v2/" class="v2-nav-link" ${activeView === 'home' ? 'aria-current="page"' : ''}>Home Workbench</a>
  </div>`;

  const groupsHtml = groups
    .map(
      (group) => `<div class="v2-sidebar-group">
        <p class="v2-sidebar-group-title">${esc(group.label)}</p>
        ${group.modules
          .map((modKey) => {
            const label = getModuleDisplayLabel(modKey, uiProfile);
            const href = getModuleTargetPath(modKey, uiProfile, { preferV2: true });
            const isCurrent = activeView === modKey;
            return `<a href="${esc(href)}" class="v2-nav-link" data-v2-module="${esc(modKey)}" ${isCurrent ? 'aria-current="page"' : ''}>${esc(label)}</a>`;
          })
          .join('')}
      </div>`
    )
    .join('');

  nav.innerHTML = homeHtml + groupsHtml;
}

function renderHomeWorkbench(root, capPayload, summaryPayload) {
  if (summaryPayload.zeroPermissionFallback) {
    root.innerHTML = `<section class="v2-card" role="status">
      <h1>No workspace access assigned yet</h1>
      <p class="v2-muted">Your account is signed in, but no module permissions have been assigned yet. Contact your ERP Administrator to configure your per-module grants.</p>
    </section>`;
    return;
  }

  const uiProfile = capPayload.uiProfile || 'FULL_ACCOUNTING';
  const metricsHtml = (summaryPayload.headlineMetrics || []).length
    ? `<section class="v2-metrics-strip" aria-label="Headline Metrics">
        ${summaryPayload.headlineMetrics
          .map(
            (m) => `<div class="v2-metric-cell">
              <div class="v2-metric-label">${esc(m.label)}</div>
              <div class="v2-metric-value">${esc(m.value)}</div>
            </div>`
          )
          .join('')}
      </section>`
    : '';

  const attentionHtml = (summaryPayload.needsAttention || []).length
    ? `<section class="v2-card" aria-labelledby="v2-attention-heading">
        <div class="v2-card-header">
          <div>
            <h2 id="v2-attention-heading">Needs Attention</h2>
            <p class="v2-muted">Actionable items filtered by your effective capabilities.</p>
          </div>
        </div>
        <div class="v2-stack">
          ${summaryPayload.needsAttention
            .map(
              (item) => `<div class="entry-control-evidence">
                <strong>${esc(item.title)}</strong>
                ${item.actionHref ? ` · <a href="${esc(item.actionHref)}">Open →</a>` : ''}
              </div>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  const workspaceRows = (summaryPayload.workspaces || [])
    .map((ws) => {
      const label = getModuleDisplayLabel(ws.module, uiProfile);
      const desc = MODULE_UI_MANIFESTS[ws.module]?.description || '';
      const href = getModuleTargetPath(ws.module, uiProfile, { preferV2: true });
      const pillClass = ws.actionCount > 0 ? 'entry-status-pill--posted' : 'entry-status-pill--draft';
      return `<tr>
        <td><strong>${esc(label)}</strong><br/><span class="v2-muted">${esc(desc)}</span></td>
        <td><span class="entry-status-pill ${pillClass}">${esc(ws.handoffMode)}</span></td>
        <td><a href="${esc(href)}" class="v2-btn v2-btn--secondary">Open →</a></td>
      </tr>`;
    })
    .join('');

  root.innerHTML = `${metricsHtml}
    ${attentionHtml}
    <section class="v2-card" aria-labelledby="v2-workspaces-heading">
      <div class="v2-card-header">
        <div>
          <h2 id="v2-workspaces-heading">Your Workspaces</h2>
          <p class="v2-muted">Composed directly from <code>GET /api/v1/me/capabilities</code>.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-preview-drawer-btn">Preview Review-Before-Commit Drawer</button>
      </div>
      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead><tr><th scope="col">Workspace</th><th scope="col">Mode</th><th scope="col">Action</th></tr></thead>
          <tbody>${workspaceRows}</tbody>
        </table>
      </div>
    </section>`;

  document.getElementById('v2-preview-drawer-btn')?.addEventListener('click', () => {
    openDrawer({
      title: 'Review Before Commit (Preview)',
      subtitle: 'Example consequential accounting action preview',
      controlEvidence: [
        { severity: 'info', text: '3-Way Match Verified (PO + Receipt + Bill)' },
        { severity: 'warning', text: 'Reversibility: Immutable once posted (requires reversing journal).' },
      ],
      journalLines: [
        { accountName: 'Cloud Infrastructure Expense', debitCents: 290909, creditCents: 0 },
        { accountName: 'GST Paid', debitCents: 29091, creditCents: 0 },
        { accountName: 'Accounts Payable (Control)', debitCents: 0, creditCents: 320000 },
      ],
      currency: capPayload.system?.currency || 'AUD',
      reversibility: 'Posting creates an immutable Entry.Books journal.',
      confirmLabel: 'Confirm & Post',
      onConfirm: () => {
        const live = document.getElementById('v2-status-live');
        if (live) live.textContent = 'Preview drawer confirmed (no live ledger mutation performed).';
      },
    });
  });
}

async function boot() {
  initTheme();
  initUserMenu();

  const root = document.getElementById('v2-content-root');
  try {
    const [capPayload, summaryPayload] = await Promise.all([
      fetchJson('/api/v1/me/capabilities'),
      fetchJson('/api/v1/workbench/summary'),
    ]);
    if (!capPayload || !summaryPayload) return;

    // Populate Slim Top Context Bar
    const sysName = document.getElementById('v2-system-name');
    if (sysName) {
      sysName.textContent = `${capPayload.system?.name || 'Entry.Books'} (${capPayload.system?.currency || 'AUD'})`;
    }
    const env = String(capPayload.system?.environment || 'prod').toLowerCase();
    const envBadge = document.getElementById('v2-env-badge');
    if (envBadge) {
      envBadge.textContent = env.toUpperCase();
      envBadge.className = `entry-status-pill ${env === 'prod' ? 'entry-status-pill--posted' : 'entry-status-pill--awaiting'}`;
    }
    updatePreAuthEnvStrip(document.getElementById('v2-env-strip'), env, capPayload.system?.name || '');

    const viewBadge = document.getElementById('v2-view-indicator');
    if (viewBadge) {
      viewBadge.textContent = capPayload.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'Personal View' : 'Business View';
    }
    const userLabel = document.getElementById('v2-user-label');
    if (userLabel) {
      userLabel.textContent = capPayload.user?.displayName || capPayload.user?.username || 'Account';
    }

    const renderRoute = () => {
      const hash = String(window.location.hash || '').replace(/^#/, '').toLowerCase();
      const activeView = hash || 'home';
      renderSidebar(capPayload, activeView);
      const dagLink = document.getElementById('v2-nav-dag');
      if (dagLink) {
        if (activeView === 'dag') dagLink.setAttribute('aria-current', 'page');
        else dagLink.removeAttribute('aria-current');
      }
      if (activeView === 'dag') {
        renderPermissionDagExplorer(root, capPayload);
      } else if (activeView === 'settings') {
        renderSettingsWorkbench(root, capPayload);
      } else if (activeView === 'books') {
        renderBooksWorkbench(root, capPayload);
      } else if (activeView === 'treasury') {
        renderTreasuryWorkbench(root, capPayload);
      } else if (SATELLITE_WORKBENCH_SPECS[activeView]) {
        renderSatelliteWorkbench(root, capPayload, activeView);
      } else {
        renderHomeWorkbench(root, capPayload, summaryPayload);
      }
    };

    window.addEventListener('hashchange', renderRoute);
    renderRoute();
  } catch (err) {
    if (root) {
      root.innerHTML = `<section class="v2-card" role="alert">
        <h1>Unable to load workspace</h1>
        <p class="v2-muted">${esc(err.message)}</p>
      </section>`;
    }
  }
}

boot();
