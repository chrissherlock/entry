/**
 * Shared Entry.ERP Unified Topbar & Portal Launcher (packages/shared-ui/erp-shell.js).
 *
 * Renders the exact Entry.Books `.topbar` chrome across every Entry.ERP module
 * (`/erp`, `/leases`, `/loans`, `/stock`, `/payroll`) using `/styles.css` so
 * light/dark/auto themes, user identity stack, active system badge, Manual,
 * Settings cog, and Sign Out behave identically everywhere.
 */
import { applyTheme, initTheme } from '/theme.js';

initTheme();

const APP_BRANDS = {
  erp: { mark: '⊞', title: 'Entry.ERP', subtitle: 'Bookkeeping & business applications', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  entry: { mark: '⇄', title: 'Entry.Books', subtitle: 'Double-entry bookkeeping', manualPath: '/manual/02-getting-started-and-daily-bookkeeping.html' },
  leases: { mark: '🚗', title: 'Entry.Lease', subtitle: 'Salary-packaged novated leases & tax savings', manualPath: '/manual/mod-leases.html' },
  loans: { mark: '🏠', title: 'Entry.Loan', subtitle: 'Home loan & offset daily interest audit', manualPath: '/manual/mod-loans.html' },
  stock: { mark: '📦', title: 'Entry.Stock', subtitle: 'Perpetual inventory & costing', manualPath: '/manual/mod-stock.html' },
  payroll: { mark: '💼', title: 'Entry.Pay', subtitle: 'Payroll register & pay runs', manualPath: '/manual/mod-payroll.html' },
  leasing: { mark: '📄', title: 'erp.leasing', subtitle: 'Commercial & equipment leasing', manualPath: '/manual/mod-leasing.html' },
};

const MANUAL_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;

const SETTINGS_COG_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function fetchSessionAndApps() {
  const [meRes, appsRes] = await Promise.all([
    fetch('/api/v1/auth/me', { credentials: 'same-origin' }).catch(() => null),
    fetch('/api/v1/erp/apps', { credentials: 'same-origin' }).catch(() => null),
  ]);
  const me = meRes ? await meRes.json().catch(() => ({})) : {};
  const appsPayload = appsRes ? await appsRes.json().catch(() => ({})) : {};
  return { me, apps: appsPayload.apps || [] };
}

function renderEnvPill(system) {
  const env = String(system?.environment || '').toLowerCase();
  if (!env) return '';
  const label = env === 'prod' ? 'PROD' : env === 'test' ? 'TEST' : env === 'dev' ? 'DEV' : env.toUpperCase();
  const cls =
    env === 'prod'
      ? 'env-pill env-prod'
      : env === 'test'
        ? 'env-pill env-test'
        : env === 'dev'
          ? 'env-pill env-dev'
          : env === 'tutorial'
            ? 'env-pill env-tutorial'
            : 'env-pill';
  return `<span class="${cls}">${escapeHtml(label)}</span>`;
}

export async function mountErpNav({
  activeAppKey = 'erp',
  targetId = 'erp-nav-root',
  mark,
  title,
  subtitle,
} = {}) {
  const host = document.getElementById(targetId);
  if (!host) return;

  const brand = APP_BRANDS[activeAppKey] || APP_BRANDS.erp;
  const brandMark = mark || brand.mark;
  const brandTitle = title || brand.title;
  const brandSubtitle = subtitle || brand.subtitle;

  const { me } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);
  const user = me.user || null;
  const system = me.system || null;

  if (user?.theme) {
    applyTheme(user.theme, { persist: false, timezone: user.timezone });
  }

  const dutyLabel = user?.activeDuty === 'admin' ? 'Admin Duty' : 'Operator';
  const systemBadgeText = system?.name
    ? `${system.name}${system.currency ? ` (${system.currency})` : ''}`
    : '';

  host.innerHTML = `
    <header class="topbar">
      <div class="container topbar-inner">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">${escapeHtml(brandMark)}</span>
          <div>
            <h1>${escapeHtml(brandTitle)}</h1>
            <p class="subtitle">${escapeHtml(brandSubtitle)}</p>
          </div>
        </div>
        <div class="topbar-controls">
          <div class="user-menu">
            ${
              isAuth
                ? `
                  <div class="user-identity-stack">
                    <a href="/settings#my-settings" class="user-profile-link" title="Open My Settings">
                      <span class="user-name">${escapeHtml(user.formattedName || user.displayName || user.username)}</span>
                      ${renderEnvPill(system)}
                      <span class="badge badge-asset">${escapeHtml(dutyLabel)}</span>
                      ${user.timezone ? `<span class="tz-pill">${escapeHtml(user.timezone)}</span>` : ''}
                      <span class="user-profile-chevron" aria-hidden="true">&#9662;</span>
                    </a>
                    <span class="tz-pill user-active-system-badge" title="Active bookkeeping system (sign out to switch systems)">${escapeHtml(systemBadgeText)}</span>
                  </div>
                `
                : ''
            }
            ${
              activeAppKey === 'erp'
                ? `<a href="/" class="btn btn-primary btn-sm">Entry.Books &rarr;</a>`
                : `<a href="/erp" class="btn btn-ghost btn-sm" title="Open Entry.ERP App Launcher">⊞ Entry.ERP</a>`
            }
            <a href="${escapeHtml(brand.manualPath || '/manual/')}" class="icon-btn" aria-label="User Manual — ${escapeHtml(brandTitle)}" title="User Manual — ${escapeHtml(brandTitle)}">
              ${MANUAL_ICON_SVG}
            </a>
            <button type="button" class="icon-btn" data-theme-toggle aria-label="Switch Theme" title="Switch Theme"></button>
            ${
              isAuth
                ? `
                  <a href="/settings#my-settings" class="icon-btn" aria-label="My Settings" title="My Settings">
                    ${SETTINGS_COG_SVG}
                  </a>
                  <button type="button" class="btn btn-ghost btn-sm" id="erp-nav-signout">Sign Out</button>
                `
                : `<a href="/" class="btn btn-primary btn-sm">Sign In</a>`
            }
          </div>
        </div>
      </div>
    </header>
  `;

  initTheme({ timezone: user?.timezone });

  const signOutBtn = host.querySelector('#erp-nav-signout');
  signOutBtn?.addEventListener('click', async () => {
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

async function initPortal() {
  const grid = document.getElementById('erp-apps-grid');
  if (!grid) return;

  await mountErpNav({ activeAppKey: 'erp', targetId: 'erp-nav-root' });

  const healthBadge = document.getElementById('erp-health-badge');
  const { me, apps } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);

  try {
    const readyRes = await fetch('/readyz');
    const ready = await readyRes.json().catch(() => ({}));
    if (healthBadge) {
      healthBadge.textContent = ready.status === 'ready' || readyRes.ok ? 'All Systems Ready' : 'Degraded';
    }
  } catch {
    if (healthBadge) healthBadge.textContent = 'Offline';
  }

  if (!apps.length) {
    grid.innerHTML = '<p class="muted">Unable to load Entry.ERP applications.</p>';
    return;
  }

  grid.innerHTML = apps
    .map((app) => {
      const isLive = app.status === 'active';
      const isAllowed = !isAuth || app.allowed !== false;
      const badgeClass = !isAllowed
        ? 'badge-expense'
        : app.category === 'financial_core'
          ? 'badge-asset'
          : isLive
            ? 'badge-income'
            : 'badge-liability';
      const statusLabel = !isAllowed
        ? 'No Access'
        : app.category === 'financial_core'
          ? 'Core Bookkeeping'
          : isLive
            ? 'Active'
            : 'Coming Soon';
      return `<article class="stat-card" role="listitem" style="${!isAllowed ? 'opacity:0.65;' : ''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>${escapeHtml(app.name)}</strong>
          <span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span>
        </div>
        <p class="muted" style="margin:8px 0 12px;font-size:13px;">${escapeHtml(app.subtitle)}</p>
        ${
          isAllowed
            ? `<a href="${escapeHtml(app.path)}" class="btn ${isLive ? 'btn-primary' : 'btn-ghost'} btn-sm">
                Open ${escapeHtml(app.name)} &rarr;
              </a>`
            : `<button type="button" class="btn btn-ghost btn-sm" disabled title="Ask a System Administrator to grant access in Settings → Users">
                Access Restricted
              </button>`
        }
      </article>`;
    })
    .join('');

  initWorkspaceHubSidebar();
}

function initWorkspaceHubSidebar() {
  const feedbackEl = document.getElementById('hub-feedback');
  const panels = {
    apps: document.getElementById('hub-panel-apps'),
    config: document.getElementById('hub-panel-config'),
    diagnostics: document.getElementById('hub-panel-diagnostics'),
  };
  const navBtns = {
    apps: document.getElementById('hub-nav-apps'),
    config: document.getElementById('hub-nav-config'),
    diagnostics: document.getElementById('hub-nav-diagnostics'),
  };
  if (!panels.apps) return;

  function showHubMsg(msg, isErr = false) {
    if (!feedbackEl) return;
    feedbackEl.textContent = msg;
    feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
  }

  function showPanel(key) {
    for (const [k, el] of Object.entries(panels)) {
      el?.classList.toggle('hidden', k !== key);
      navBtns[k]?.classList.toggle('btn-primary', k === key);
      navBtns[k]?.classList.toggle('btn-ghost', k !== key);
    }
    if (key === 'config') loadModuleConfig();
    if (key === 'diagnostics') loadDiagnostics();
  }

  navBtns.apps?.addEventListener('click', () => showPanel('apps'));
  navBtns.config?.addEventListener('click', () => showPanel('config'));
  navBtns.diagnostics?.addEventListener('click', () => showPanel('diagnostics'));

  const entityInput = document.getElementById('hub-entity-input');
  if (entityInput) {
    try { entityInput.value = localStorage.getItem('entry.activeEntityId') || 'default'; } catch { /* ignore */ }
  }
  document.getElementById('hub-save-context-btn')?.addEventListener('click', async () => {
    const activeEntityId = entityInput?.value?.trim() || 'default';
    try {
      localStorage.setItem('entry.activeEntityId', activeEntityId);
      const res = await fetch('/api/v1/identity/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        credentials: 'same-origin',
        body: JSON.stringify({ activeEntityId }),
      });
      if (!res.ok) throw new Error('Sign in first to update active context.');
      showHubMsg(`Active entity context set to "${activeEntityId}".`);
    } catch (err) {
      showHubMsg(err.message, true);
    }
  });

  document.getElementById('hub-provision-btn')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/v1/erp/provision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        credentials: 'same-origin',
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Provisioning failed.');
      showHubMsg(`Initialized ${(data.initialized || []).length} module workspaces for "${data.systemSlug}".`);
    } catch (err) {
      showHubMsg(err.message, true);
    }
  });

  const modSelect = document.getElementById('hub-config-module-select');
  const cfgArea = document.getElementById('hub-config-json');
  async function loadModuleConfig() {
    if (!modSelect || !cfgArea) return;
    try {
      const res = await fetch(`/${modSelect.value}/api/v1/config`, { credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to load module configuration.');
      cfgArea.value = JSON.stringify(data.config || {}, null, 2);
    } catch (err) {
      cfgArea.value = '';
      showHubMsg(err.message, true);
    }
  }
  modSelect?.addEventListener('change', loadModuleConfig);

  document.getElementById('hub-config-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(cfgArea.value || '{}');
      const res = await fetch(`/${modSelect.value}/api/v1/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        credentials: 'same-origin',
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save configuration.');
      cfgArea.value = JSON.stringify(data.config || {}, null, 2);
      showHubMsg(`Saved configuration for ${modSelect.value}.`);
    } catch (err) {
      showHubMsg(err.message, true);
    }
  });

  let lastDiagnostics = null;
  async function loadDiagnostics(reqId = '') {
    try {
      const qs = reqId ? `?requestId=${encodeURIComponent(reqId)}` : '';
      const res = await fetch(`/api/v1/erp/diagnostics${qs}`, { credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to load diagnostics.');
      lastDiagnostics = data;
      const logsEl = document.getElementById('hub-diag-logs');
      if (logsEl) {
        logsEl.innerHTML = `Server logs: <code>${escapeHtml(data.logLocations?.errorLog)}</code> · <code>${escapeHtml(data.logLocations?.outputLog)}</code>`;
      }
      const modsEl = document.getElementById('hub-diag-modules');
      if (modsEl) {
        modsEl.innerHTML = (data.modules || [])
          .map(
            (m) => `<article class="stat-card"><strong>${escapeHtml(m.name)}</strong><div style="margin-top:6px;"><span class="badge badge-income">${escapeHtml(m.status)}</span></div></article>`
          )
          .join('');
      }
      const tbody = document.getElementById('hub-diag-errors-tbody');
      if (tbody) {
        const errs = data.recentErrors || [];
        tbody.innerHTML = errs.length
          ? errs
              .map(
                (err) => `<tr><td>${escapeHtml(err.timestamp)}</td><td><code>${escapeHtml(err.requestId)}</code></td><td>${escapeHtml(err.event)}</td><td>${escapeHtml(err.message)}</td></tr>`
              )
              .join('')
          : '<tr><td colspan="4" class="muted">No matching recent errors.</td></tr>';
      }
    } catch (err) {
      showHubMsg(err.message, true);
    }
  }

  document.getElementById('hub-diag-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    loadDiagnostics(document.getElementById('hub-diag-reqid')?.value?.trim() || '');
  });

  document.getElementById('hub-export-diag-btn')?.addEventListener('click', () => {
    if (!lastDiagnostics) return;
    const blob = new Blob([JSON.stringify(lastDiagnostics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entry-erp-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

initPortal();
