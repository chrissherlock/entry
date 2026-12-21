/**
 * Shared Entry.ERP Unified Topbar & Portal Launcher (packages/shared-ui/erp-shell.js).
 *
 * Renders the exact Entry.Books `.topbar` chrome across every Entry.ERP module
 * (`/erp`, `/leases`, `/leasing`, `/loans`, `/stock`, `/payroll`) using `/styles.css` so
 * light/dark/auto themes, user identity stack, active system badge, Manual,
 * Settings cog, and Sign Out behave identically everywhere.
 */
import { applyTheme, initTheme } from '/theme.js';

initTheme();

const APP_BRANDS = {
  erp: { mark: '⊞', title: 'Entry.ERP', subtitle: 'Bookkeeping & business applications', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  entry: { mark: '⇄', title: 'Entry.Books', subtitle: 'Double-entry bookkeeping', manualPath: '/manual/02-getting-started-and-daily-bookkeeping.html' },
  leases: { mark: '📄', title: 'Entry.Lease', subtitle: 'Commercial, equipment & novated leasing', manualPath: '/manual/mod-leasing.html' },
  loans: { mark: '🏠', title: 'Entry.Loan', subtitle: 'Home loan & offset daily interest audit', manualPath: '/manual/mod-loans.html' },
  stock: { mark: '📦', title: 'Entry.Stock', subtitle: 'Perpetual inventory & costing', manualPath: '/manual/mod-stock.html' },
  payroll: { mark: '💼', title: 'Entry.Pay', subtitle: 'Payroll register & pay runs', manualPath: '/manual/mod-payroll.html' },
  leasing: { mark: '📄', title: 'Entry.Lease', subtitle: 'Commercial, equipment & novated leasing', manualPath: '/manual/mod-leasing.html' },
  treasury: { mark: '🏦', title: 'Entry.Treasury', subtitle: 'Cash balances, offsets & sinking funds', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  payables: { mark: '🧾', title: 'Entry.Payables', subtitle: 'Suppliers, POs, 3-way match & payment batches', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  receivables: { mark: '💳', title: 'Entry.Receivables', subtitle: 'Customer credit, invoicing & collections', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  tax: { mark: '🏛️', title: 'Entry.Tax', subtitle: 'Tax periods, workpapers & review packs', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  assets: { mark: '🏗️', title: 'Entry.Assets', subtitle: 'Fixed asset register, depreciation & disposals', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  projects: { mark: '📐', title: 'Entry.Projects', subtitle: 'WBS, job costing, WIP & profitability', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
  investments: { mark: '📈', title: 'Entry.Investments', subtitle: 'Equities, ETFs, 8dp tax lots & FIFO CGT', manualPath: '/manual/08-entry-erp-suite-and-apps.html' },
};

const APP_CARD_VISUALS = {
  entry: {
    accent: '#3b82f6',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  },
  leases: {
    accent: '#10b981',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  },
  loans: {
    accent: '#8b5cf6',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  },
  stock: {
    accent: '#f59e0b',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  },
  payroll: {
    accent: '#06b6d4',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  },
  treasury: {
    accent: '#0ea5e9',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21h18"/><path d="M3 10h18"/><path d="M5 6l7-3 7 3"/><path d="M4 10v11"/><path d="M20 10v11"/><path d="M8 14v3"/><path d="M12 14v3"/><path d="M16 14v3"/></svg>',
  },
  payables: {
    accent: '#f97316',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z"/><path d="M8 7h8"/><path d="M8 11h8"/><path d="M8 15h5"/></svg>',
  },
  receivables: {
    accent: '#0d9488',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/><path d="M7 15h4"/></svg>',
  },
  tax: {
    accent: '#6366f1',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="8" x2="17" y2="8"/><line x1="7" y1="12" x2="12" y2="12"/><line x1="7" y1="16" x2="14" y2="16"/></svg>',
  },
  assets: {
    accent: '#14b8a6',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>',
  },
  projects: {
    accent: '#ec4899',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  },
  investments: {
    accent: '#22c55e',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
  },
};

const ADMIN_SHIELD_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';

const MANUAL_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;

const SETTINGS_COG_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function fetchSessionAndApps() {
  const [meRes, appsRes] = await Promise.all([
    fetch('/api/v1/auth/me', { credentials: 'same-origin' }).catch(() => null),
    fetch('/api/v1/erp/apps', { credentials: 'same-origin' }).catch(() => null),
  ]);
  const me = meRes ? await meRes.json().catch(() => ({})) : {};
  const appsPayload = appsRes ? await appsRes.json().catch(() => ({})) : {};
  return {
    me,
    apps: appsPayload.apps || [],
    erpGuid: appsPayload.erpGuid || '',
    isErpAdmin: Boolean(appsPayload.isErpAdmin),
    activeDuty: appsPayload.activeDuty || me?.user?.activeDuty || 'operator',
    uiPreferences: appsPayload.uiPreferences || {
      uiProfile: 'FULL_ACCOUNTING',
      showAccountingDetails: true,
      source: 'system_default',
    },
  };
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

  const { me, uiPreferences } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);
  const user = me.user || null;
  const system = me.system || null;
  const currentUiProfile = uiPreferences?.uiProfile || 'FULL_ACCOUNTING';
  const nextUiProfile = currentUiProfile === 'SIMPLIFIED_PERSONAL' ? 'FULL_ACCOUNTING' : 'SIMPLIFIED_PERSONAL';
  const uiLensLabel = currentUiProfile === 'SIMPLIFIED_PERSONAL' ? 'Personal UI' : 'Full ERP UI';
  const uiLensTitle =
    currentUiProfile === 'SIMPLIFIED_PERSONAL'
      ? 'Switch your personal view to Full ERP UI (does not alter system data or other users)'
      : 'Switch your personal view to Personal Finances UI (does not alter system data or other users)';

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
                    <span class="tz-pill user-active-system-badge" title="Active ERP system (sign out to switch systems)">${escapeHtml(systemBadgeText)}</span>
                  </div>
                `
                : ''
            }
            ${
              isAuth
                ? `<button type="button" class="btn btn-ghost btn-sm" id="erp-ui-lens-toggle" data-next-profile="${escapeHtml(nextUiProfile)}" title="${escapeHtml(uiLensTitle)}">${escapeHtml(uiLensLabel)}</button>
                   <a href="/v2/" class="btn btn-ghost btn-sm" id="erp-try-v2-toggle" title="Open the new permission-composed Workbench shell">Try New Workspace</a>`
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

  const tryV2Toggle = host.querySelector('#erp-try-v2-toggle');
  tryV2Toggle?.addEventListener('click', async (event) => {
    event.preventDefault();
    try {
      await fetch('/api/v1/erp/ui-preferences', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({ uiVersion: '2.0' }),
      });
    } catch {
      // Fall through to navigation even if preference persistence fails
    }
    window.location.href = '/v2/';
  });

  const lensToggleBtn = host.querySelector('#erp-ui-lens-toggle');
  lensToggleBtn?.addEventListener('click', async () => {
    const targetProfile = lensToggleBtn.getAttribute('data-next-profile') || 'FULL_ACCOUNTING';
    lensToggleBtn.disabled = true;
    try {
      const res = await fetch('/api/v1/erp/ui-preferences', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          uiProfile: targetProfile,
          showAccountingDetails: targetProfile === 'FULL_ACCOUNTING',
        }),
      });
      if (res.ok) {
        const curPath = window.location.pathname || '';
        if (targetProfile === 'SIMPLIFIED_PERSONAL' && curPath.startsWith('/leasing')) {
          window.location.href = '/leases/';
        } else if (targetProfile === 'FULL_ACCOUNTING' && curPath.startsWith('/leases')) {
          window.location.href = '/leasing/';
        } else {
          window.location.reload();
        }
      } else {
        lensToggleBtn.disabled = false;
      }
    } catch {
      lensToggleBtn.disabled = false;
    }
  });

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

  // Gate raw diagnostic/outbox controls strictly to Admin Duty sessions.
  const diagnosticOnlyNodes = document.querySelectorAll('[data-admin-diagnostics-only]');
  for (const node of diagnosticOnlyNodes) {
    node.hidden = !isAdminDuty;
  }

  // Smart non-blocking Discovery & New-Module Calibration banner (skip on /onboarding itself)
  if (isAuth && window.location.pathname !== '/onboarding') {
    try {
      const obRes = await fetch('/api/v1/core/onboarding/status', { credentials: 'same-origin' }).catch(() => null);
      const ob = obRes && obRes.ok ? await obRes.json().catch(() => null) : null;
      if (ob) {
        const dismissKey = `entry_ob_banner_dismissed:${ob.bookId}:${ob.state}:${(ob.uncalibratedModules || []).join(',')}`;
        const isDismissed = sessionStorage.getItem(dismissKey) === '1';
        let bannerText = '';
        let bannerHref = '/onboarding';
        let bannerCta = 'Open Discovery Wizard →';

        const activeMod = activeAppKey === 'entry' ? 'books' : activeAppKey;
        if (ob.state === 'LIVE' && Array.isArray(ob.uncalibratedModules) && ob.uncalibratedModules.includes(activeMod)) {
          bannerText = `New module (${activeMod}) is enabled and ready for opening-balance calibration (or start cleanly from $0.00).`;
          bannerHref = `/onboarding?module=${encodeURIComponent(activeMod)}`;
          bannerCta = `Calibrate ${activeMod} →`;
        } else if (ob.state !== 'LIVE' && (ob.isEmptyBooks || ob.hasSession)) {
          bannerText = ob.hasSession
            ? `Discovery & Baseline Calibration is in progress (${ob.state}). Resume anytime to complete your opening baseline.`
            : 'New bookkeeping system detected — start the guided Discovery Phase to map your accounts and opening balances.';
          bannerCta = ob.hasSession ? 'Resume Discovery →' : 'Start Discovery →';
        } else if (ob.state === 'LIVE' && Number(ob.pendingRefinementsCount || 0) > 0 && activeAppKey === 'erp') {
          bannerText = `You have ${ob.pendingRefinementsCount} estimated opening anchor(s) waiting in your Refinement Queue.`;
          bannerCta = 'Review Refinements →';
        }

        if (bannerText && !isDismissed) {
          const banner = document.createElement('div');
          banner.id = 'erp-discovery-banner';
          banner.style.cssText =
            'background:var(--surface-2, #eef2ff);border-bottom:1px solid var(--border, #dbeafe);padding:8px 16px;font-size:13px;';
          banner.innerHTML = `<div class="container" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <span><strong>Discovery &amp; Calibration:</strong> ${escapeHtml(bannerText)}</span>
            <div style="display:flex;align-items:center;gap:8px;">
              <a href="${bannerHref}" class="btn btn-primary btn-sm">${escapeHtml(bannerCta)}</a>
              <button type="button" class="btn btn-ghost btn-sm" id="erp-discovery-dismiss-btn" aria-label="Dismiss banner">Dismiss</button>
            </div>
          </div>`;
          host.appendChild(banner);
          banner.querySelector('#erp-discovery-dismiss-btn')?.addEventListener('click', () => {
            sessionStorage.setItem(dismissKey, '1');
            banner.remove();
          });
        }
      }
    } catch {
      // non-fatal banner probe
    }
  }
}

async function initPortal() {
  const grid = document.getElementById('erp-apps-grid');
  if (!grid) return;

  await mountErpNav({ activeAppKey: 'erp', targetId: 'erp-nav-root' });

  const healthBadge = document.getElementById('erp-health-badge');
  const { me, apps, erpGuid, isErpAdmin, activeDuty } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);
  const isAdminDuty = isAuth && activeDuty === 'admin';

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

  const adminBannerCard =
    isAdminDuty && isErpAdmin
      ? `<article class="stat-card erp-app-card" role="listitem" style="--app-accent: #6366f1; grid-column:1 / -1; display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap;">
          <div style="display:flex;align-items:flex-start;gap:12px;">
            <span class="erp-app-icon">${ADMIN_SHIELD_SVG}</span>
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:16px;">Entry.ERP Administration</strong>
                <span class="badge badge-asset">Admin Duty</span>
                ${erpGuid ? `<span class="code muted" style="font-size:11px;">ERP:${escapeHtml(erpGuid.slice(0, 8))}</span>` : ''}
              </div>
              <p class="muted" style="margin:6px 0 0;font-size:13px;">Manage users, roles, per-module operational &amp; admin grants, global ERP settings, and audit logs for this ERP system.</p>
            </div>
          </div>
          <a href="/erp/settings" class="btn btn-primary btn-sm">Open ERP Administration &rarr;</a>
        </article>`
      : '';

  grid.innerHTML =
    adminBannerCard +
    apps
      .map((app) => {
        const vis = APP_CARD_VISUALS[app.key] || APP_CARD_VISUALS.entry;
        const isLive = app.status === 'active';
        const isAllowed = !isAuth || app.allowed !== false;
        const badgeClass = !isAllowed
          ? 'badge-expense'
          : isAdminDuty && app.isModuleAdmin
            ? 'badge-asset'
            : app.category === 'financial_core'
              ? 'badge-asset'
              : isLive
                ? 'badge-income'
                : 'badge-liability';
        const statusLabel = !isAllowed
          ? 'No Access'
          : isAdminDuty && app.isModuleAdmin
            ? 'Module Admin'
            : app.category === 'financial_core'
              ? 'Core Bookkeeping'
              : isLive
                ? 'Active'
                : 'Coming Soon';
        const appLabel = app.displayName || app.name;
        const actionLabel = isAdminDuty && app.isModuleAdmin ? `Configure ${appLabel} →` : `Open ${appLabel} →`;
        return `<article class="stat-card erp-app-card" role="listitem" style="--app-accent: ${vis.accent}; display:flex; flex-direction:column; justify-content:space-between; gap:14px; ${!isAllowed ? 'opacity:0.62;' : ''}">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:10px;">
                <span class="erp-app-icon">${vis.icon}</span>
                <strong style="font-size:16px;">${escapeHtml(appLabel)}</strong>
              </div>
              <span class="badge ${badgeClass}" style="white-space:nowrap;">${escapeHtml(statusLabel)}</span>
            </div>
            <p class="muted" style="margin:10px 0 0;font-size:13px;line-height:1.5;">${escapeHtml(app.subtitle)}</p>
          </div>
          <div>
            ${
              isAllowed
                ? `<a href="${escapeHtml(app.path)}" data-erp-app="${escapeHtml(app.key)}" class="btn ${isLive ? 'btn-primary' : 'btn-ghost'} btn-sm">
                    ${escapeHtml(actionLabel)}
                  </a>`
                : `<button type="button" class="btn btn-ghost btn-sm" disabled title="Ask an ERP Administrator to update your module grants in Entry.ERP Administration">
                    Access Restricted
                  </button>`
            }
          </div>
        </article>`;
      })
      .join('');
}

initPortal();
