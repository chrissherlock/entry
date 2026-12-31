/**
 * Entry Parallel /v2/ Tenant Shell & Home Workbench Runtime
 * (`apps/shell/public/v2/v2-shell.js`)
 *
 * Driven strictly by GET /api/v1/me/capabilities and GET /api/v1/workbench/summary.
 * Zero hardcoded role names, zero inline event handlers, strict CSP compliance.
 */

import {
  MODULE_UI_MANIFESTS,
  getModuleDescription,
  getModuleDisplayLabel,
  getModuleTargetPath,
} from '/erp-shared/module-manifest.js';
import { renderPermissionDagExplorer } from '/erp-shared/permission-dag-explorer.js';
import { updatePreAuthEnvStrip } from '/erp-shared/auth-shell.js';
import { initPalette } from '/erp-shared/palettes.js';
import { mountCommandPalette } from '/erp-shared/v2-shell-primitives.js';
import { initTheme } from '/theme.js';
import { renderBooksWorkbench } from './workbenches/books-workbench.js';
import { openRecordTransactionDrawer } from './workbenches/record-transaction-drawer.js';
import { renderTreasuryWorkbench } from './workbenches/treasury-workbench.js';
import { renderPayablesWorkbench } from './workbenches/payables-workbench.js';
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

function bootTheme() {
  initPalette();
  initTheme({
    onToggle: async (nextTheme) => {
      try {
        await fetch('/api/v1/auth/me/profile', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ theme: nextTheme }),
        });
      } catch {
        // Theme is already persisted in localStorage via /theme.js
      }
    },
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

const NAV_ICON_PATHS = Object.freeze({
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  businessHome: '<path d="M3 21h18"/><path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M15 21V10a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v11"/><path d="M9 7h2"/><path d="M9 11h2"/><path d="M9 15h2"/><path d="M17 12h1"/><path d="M17 16h1"/>',
  books: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  treasury: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  payables: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 15h6"/>',
  receivables: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="M9 15h6"/>',
  stock: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>',
  payroll: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>',
  assets: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>',
  leases: '<path d="M5 17H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h14l4 4v4a2 2 0 0 1-2 2h-2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>',
  loans: '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/>',
  tax: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z"/><path d="M8 10h8"/><path d="M8 14h5"/>',
  projects: '<path d="M3 3h7v7H3z"/><path d="M14 3h7v7h-7z"/><path d="M14 14h7v7h-7z"/><path d="M3 14h7v7H3z"/>',
  investments: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  preferences: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
});

function navIcon(key) {
  const inner = NAV_ICON_PATHS[key] || NAV_ICON_PATHS.books;
  return `<svg class="v2-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

const ACCESS_MODE_LABELS = Object.freeze({
  direct_post: 'Full Access',
  checker_or_releaser: 'Approver & Full Access',
  maker_handoff: 'Contributor',
  read_only: 'Read-Only',
});

const ADMIN_NAV_ITEMS = Object.freeze([
  { id: 'organisation', label: 'Organisation', icon: 'businessHome' },
  { id: 'people', label: 'People & Access', icon: 'payroll' },
  { id: 'accounting', label: 'Accounting Configuration', icon: 'books' },
  { id: 'diagnostics', label: 'Tenant Diagnostics', icon: 'projects' },
  { id: 'preferences', label: 'My Preferences', icon: 'preferences' },
]);

function renderSidebar(capPayload, activeView = 'home', activeAdminSection = 'organisation') {
  const nav = document.getElementById('v2-sidebar-nav');
  if (!nav) return;

  const isAdminDuty = String(capPayload.activeDuty || '').toLowerCase() === 'admin';
  if (isAdminDuty) {
    nav.innerHTML = `<div class="v2-sidebar-group">
      <p class="v2-sidebar-group-title">Administration</p>
      ${ADMIN_NAV_ITEMS.map(
        (item) => `<a href="#settings:${esc(item.id)}" class="v2-nav-link" ${activeAdminSection === item.id ? 'aria-current="page"' : ''}>${navIcon(item.icon)}<span>${esc(item.label)}</span></a>`
      ).join('')}
    </div>`;
    return;
  }

  const bookProfile = capPayload.bookType === 'PERSONAL' ? 'SIMPLIFIED_PERSONAL' : 'FULL_ACCOUNTING';
  const groups = capPayload.ui?.sidebarGroups || [];

  const homeIconKey = capPayload.bookType === 'PERSONAL' ? 'home' : 'businessHome';
  const homeHtml = `<div class="v2-sidebar-group">
    <a href="/v2/" class="v2-nav-link" ${activeView === 'home' ? 'aria-current="page"' : ''}>${navIcon(homeIconKey)}<span>Overview</span></a>
  </div>`;

  const groupsHtml = groups
    .map(
      (group) => `<div class="v2-sidebar-group">
        <p class="v2-sidebar-group-title">${esc(group.label)}</p>
        ${group.modules
          .map((modKey) => {
            const label = getModuleDisplayLabel(modKey, bookProfile);
            const href = getModuleTargetPath(modKey, bookProfile, { preferV2: true });
            const isCurrent = activeView === modKey;
            return `<a href="${esc(href)}" class="v2-nav-link" data-v2-module="${esc(modKey)}" ${isCurrent ? 'aria-current="page"' : ''}>${navIcon(modKey)}<span>${esc(label)}</span></a>`;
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

  const bookProfile = capPayload.bookType === 'PERSONAL' ? 'SIMPLIFIED_PERSONAL' : 'FULL_ACCOUNTING';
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
      const label = getModuleDisplayLabel(ws.module, bookProfile);
      const desc = getModuleDescription(ws.module, bookProfile);
      const href = getModuleTargetPath(ws.module, bookProfile, { preferV2: true });
      const pillClass = ws.actionCount > 0 ? 'entry-status-pill--posted' : 'entry-status-pill--draft';
      const accessLabel = ACCESS_MODE_LABELS[ws.handoffMode] || 'Full Access';
      return `<tr>
        <td><a href="${esc(href)}" class="v2-workspace-link"><strong>${esc(label)}</strong></a><br/><span class="v2-muted">${esc(desc)}</span></td>
        <td><span class="entry-status-pill ${pillClass}">${esc(accessLabel)}</span></td>
        <td class="v2-action-cell"><a href="${esc(href)}" class="v2-btn v2-btn--ghost">Open &rarr;</a></td>
      </tr>`;
    })
    .join('');

  root.innerHTML = `${metricsHtml}
    ${attentionHtml}
    <section class="v2-card" aria-labelledby="v2-workspaces-heading">
      <div class="v2-card-header">
        <div>
          <h2 id="v2-workspaces-heading">Your Workspaces</h2>
          <p class="v2-muted">Jump into any workspace you have access to.</p>
        </div>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--primary" data-quick-tx="expense">+ Expense</button>
          <button type="button" class="v2-btn v2-btn--secondary" data-quick-tx="income">+ Income</button>
          <button type="button" class="v2-btn v2-btn--secondary" data-quick-tx="transfer">+ Transfer</button>
        </div>
      </div>
      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead><tr><th scope="col">Workspace</th><th scope="col">Your Access</th><th scope="col" class="v2-action-cell">Open</th></tr></thead>
          <tbody>${workspaceRows}</tbody>
        </table>
      </div>
    </section>`;

  root.querySelectorAll('[data-quick-tx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openRecordTransactionDrawer({
        currency: capPayload.system?.currency || 'AUD',
        initialMode: btn.getAttribute('data-quick-tx') || 'expense',
        onSaved: async () => {
          const freshSummary = await fetchJson('/api/v1/workbench/summary');
          if (freshSummary) renderHomeWorkbench(root, capPayload, freshSummary);
        },
      });
    });
  });
}

function openDutySwitchDrawer(capPayload, targetDuty) {
  const isTargetAdmin = targetDuty === 'admin';
  const title = isTargetAdmin ? 'Switch to Admin Duty' : 'Switch to Operational Duty';
  const pwLabel = isTargetAdmin ? 'Admin Duty Password' : 'Operational Duty Password';
  const subtitle = isTargetAdmin
    ? 'Re-authenticate with your separate Admin Duty password to manage users, settings, and diagnostics.'
    : 'Re-authenticate with your Operational password to return to day-to-day bookkeeping.';

  const existing = document.getElementById('v2-duty-drawer-backdrop');
  if (existing) existing.remove();

  const prevFocused = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.id = 'v2-duty-drawer-backdrop';
  backdrop.className = 'v2-drawer-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'v2-duty-drawer-title');

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKeyDown);
    if (prevFocused && typeof prevFocused.focus === 'function') prevFocused.focus();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  backdrop.innerHTML = `<div class="v2-drawer" style="max-width:440px;">
    <div class="v2-drawer-header">
      <div>
        <h2 id="v2-duty-drawer-title" style="margin:0;font-size:var(--text-lg);">${esc(title)}</h2>
        <p class="v2-muted" style="margin:2px 0 0;">${esc(capPayload.system?.name || 'Entry.Books')} · ${esc(capPayload.user?.username || '')}</p>
      </div>
      <button type="button" class="v2-btn v2-btn--ghost" id="v2-duty-close-btn">Close</button>
    </div>
    <form id="v2-duty-form" class="v2-drawer-body" novalidate>
      <p class="v2-muted" style="margin:0;">${esc(subtitle)}</p>
      <div id="v2-duty-error" class="entry-control-evidence entry-control-evidence--danger" role="alert" hidden></div>
      <div class="v2-field">
        <label for="v2-duty-password">${esc(pwLabel)}</label>
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="v2-duty-password" class="v2-input" type="password" autocomplete="current-password" required />
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-duty-pw-toggle" aria-pressed="false">Show</button>
        </div>
      </div>
      <div class="v2-drawer-footer" style="padding:16px 0 0;margin-top:auto;">
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-duty-cancel-btn">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" id="v2-duty-submit-btn">${esc(title)}</button>
      </div>
    </form>
  </div>`;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('#v2-duty-close-btn')?.addEventListener('click', close);
  backdrop.querySelector('#v2-duty-cancel-btn')?.addEventListener('click', close);

  const pwInput = backdrop.querySelector('#v2-duty-password');
  const pwToggle = backdrop.querySelector('#v2-duty-pw-toggle');
  pwToggle?.addEventListener('click', () => {
    const nextVisible = pwInput.type === 'password';
    pwInput.type = nextVisible ? 'text' : 'password';
    pwToggle.textContent = nextVisible ? 'Hide' : 'Show';
    pwToggle.setAttribute('aria-pressed', nextVisible ? 'true' : 'false');
  });

  backdrop.querySelector('#v2-duty-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = backdrop.querySelector('#v2-duty-error');
    const submitBtn = backdrop.querySelector('#v2-duty-submit-btn');
    if (errEl) errEl.hidden = true;
    const password = pwInput?.value || '';
    if (!password) {
      if (errEl) {
        errEl.textContent = `Please enter your ${pwLabel.toLowerCase()}.`;
        errEl.hidden = false;
      }
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          username: capPayload.user?.username,
          password,
          duty: targetDuty,
          systemSlug: capPayload.system?.slug,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (errEl) {
          errEl.textContent = data.error || 'Authentication failed. Check your password and try again.';
          errEl.hidden = false;
        }
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
      close();
      window.location.reload();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Network error while switching duty.';
        errEl.hidden = false;
      }
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.body.appendChild(backdrop);
  pwInput?.focus();
}

function initSidebarResizer() {
  const sidebar = document.getElementById('v2-sidebar');
  const resizer = document.getElementById('v2-sidebar-resizer');
  if (!sidebar || !resizer) return;

  const MIN_W = 200;
  const MAX_W = 420;
  const DEFAULT_W = 256;
  const STORAGE_KEY = 'entry.v2.sidebarWidth';

  const applyWidth = (px, persist = true) => {
    const clamped = Math.max(MIN_W, Math.min(MAX_W, Math.round(px)));
    sidebar.style.width = `${clamped}px`;
    sidebar.style.flexBasis = `${clamped}px`;
    resizer.setAttribute('aria-valuenow', String(clamped));
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, String(clamped));
      } catch {
        // ignore storage restrictions
      }
    }
  };

  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= MIN_W && saved <= MAX_W) {
      applyWidth(saved, false);
    }
  } catch {
    // ignore
  }

  let dragging = false;
  resizer.addEventListener('pointerdown', (e) => {
    dragging = true;
    resizer.classList.add('is-resizing');
    resizer.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });

  resizer.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const rect = sidebar.getBoundingClientRect();
    applyWidth(e.clientX - rect.left, true);
  });

  const stopDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('is-resizing');
    try {
      resizer.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };
  resizer.addEventListener('pointerup', stopDrag);
  resizer.addEventListener('pointercancel', stopDrag);

  resizer.addEventListener('dblclick', () => applyWidth(DEFAULT_W, true));

  resizer.addEventListener('keydown', (e) => {
    const cur = sidebar.getBoundingClientRect().width || DEFAULT_W;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      applyWidth(cur + 16, true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applyWidth(cur - 16, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      applyWidth(DEFAULT_W, true);
    }
  });

  // Collapsible Sidebar Toggle + Live Responsive Viewport Adaptation (#1204)
  const toggleBtn = document.getElementById('v2-sidebar-toggle');
  const bodyEl = sidebar.closest('.v2-body');
  const COLLAPSED_KEY = 'entry.v2.sidebarCollapsed';
  if (toggleBtn && bodyEl) {
    const compactMql = window.matchMedia('(max-width: 960px)');
    let desktopCollapsedPref = false;
    try {
      desktopCollapsedPref = localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      desktopCollapsedPref = false;
    }

    // Create CSP-safe overlay backdrop for compact/mobile navigation drawer
    let backdrop = document.getElementById('v2-sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'v2-sidebar-backdrop';
      backdrop.className = 'v2-sidebar-backdrop';
      backdrop.hidden = true;
      bodyEl.insertBefore(backdrop, sidebar);
    }

    const setCollapsed = (collapsed, persist = true) => {
      const isCompact = compactMql.matches;
      bodyEl.classList.toggle('v2-body--compact', isCompact);
      bodyEl.classList.toggle('v2-body--sidebar-collapsed', collapsed);
      sidebar.hidden = collapsed;
      resizer.hidden = isCompact || collapsed;
      backdrop.hidden = !isCompact || collapsed;
      toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      const label = collapsed ? 'Show navigation sidebar' : 'Hide navigation sidebar';
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.setAttribute('title', `${label} (Ctrl+\\ / ⌘\\)`);
      if (persist && !isCompact) {
        desktopCollapsedPref = collapsed;
        try {
          localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
        } catch {
          // ignore storage restrictions
        }
      }
    };

    const syncUserMenuCompactMode = () => {
      const btn = document.getElementById('v2-user-menu-btn');
      const label = document.getElementById('v2-user-label');
      const topbar = document.querySelector('.v2-topbar');
      if (!btn || !label || !topbar) return;

      // Measure natural full text width once per display-name value
      let fullWidth = Number(label.dataset.fullWidth || 0);
      if (!fullWidth) {
        const wasIconOnly = btn.classList.contains('v2-user-menu-btn--icon-only');
        if (wasIconOnly) btn.classList.remove('v2-user-menu-btn--icon-only');
        fullWidth = label.scrollWidth;
        if (fullWidth > 0) label.dataset.fullWidth = String(fullWidth);
        if (wasIconOnly) btn.classList.add('v2-user-menu-btn--icon-only');
      }
      if (!fullWidth) return;

      const topbarWidth = topbar.clientWidth || window.innerWidth;
      const brandRegion = topbar.querySelector('.v2-topbar-region--brand');
      const helpBtn = document.getElementById('v2-help-btn');
      const themeBtn = topbar.querySelector('[data-theme-toggle]');
      const brandW = brandRegion ? brandRegion.getBoundingClientRect().width : 0;
      const helpW = helpBtn && getComputedStyle(helpBtn).display !== 'none'
        ? helpBtn.getBoundingClientRect().width + 8
        : 0;
      const themeW = themeBtn ? themeBtn.getBoundingClientRect().width + 8 : 0;
      const availableByRow = topbarWidth - brandW - helpW - themeW - 68;
      const cssMaxW = parseFloat(getComputedStyle(label).maxWidth);
      const effectiveAvailable = Number.isFinite(cssMaxW)
        ? Math.min(availableByRow, cssMaxW)
        : availableByRow;

      btn.classList.toggle('v2-user-menu-btn--icon-only', effectiveAvailable < fullWidth * 0.5);
    };

    window.__v2SyncUserMenuCompactMode = syncUserMenuCompactMode;

    const syncResponsiveViewport = () => {
      const width = document.documentElement.clientWidth || window.innerWidth;
      const band = width <= 520 ? 'phone' : width <= 960 ? 'tablet' : width <= 1120 ? 'compact' : 'desktop';
      document.documentElement.dataset.v2ViewportBand = band;

      if (compactMql.matches) {
        // Crossing into or starting in compact mode: auto-collapse into toggleable drawer
        setCollapsed(true, false);
      } else {
        // Crossing back to desktop: close mobile overlay backdrop & restore desktop preference
        setCollapsed(desktopCollapsedPref, false);
      }

      document.querySelectorAll('.v2-table-wrap').forEach((wrap) => {
        wrap.dataset.scrollable = wrap.scrollWidth > wrap.clientWidth + 2 ? 'true' : 'false';
      });
      syncUserMenuCompactMode();
    };

    syncResponsiveViewport();

    if (typeof compactMql.addEventListener === 'function') {
      compactMql.addEventListener('change', syncResponsiveViewport);
    } else if (typeof compactMql.addListener === 'function') {
      compactMql.addListener(syncResponsiveViewport);
    }

    window.addEventListener('orientationchange', syncResponsiveViewport);

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        const width = document.documentElement.clientWidth || window.innerWidth;
        const band = width <= 520 ? 'phone' : width <= 960 ? 'tablet' : width <= 1120 ? 'compact' : 'desktop';
        document.documentElement.dataset.v2ViewportBand = band;
        document.querySelectorAll('.v2-table-wrap').forEach((wrap) => {
          wrap.dataset.scrollable = wrap.scrollWidth > wrap.clientWidth + 2 ? 'true' : 'false';
        });
        syncUserMenuCompactMode();
      });
      ro.observe(document.documentElement);
    }

    toggleBtn.addEventListener('click', () => {
      const next = !bodyEl.classList.contains('v2-body--sidebar-collapsed');
      setCollapsed(next, true);
    });

    backdrop.addEventListener('click', () => {
      setCollapsed(true, false);
      toggleBtn.focus();
    });

    sidebar.addEventListener('click', (e) => {
      if (compactMql.matches && e.target?.closest?.('a, button.v2-nav-link')) {
        setCollapsed(true, false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && compactMql.matches && !sidebar.hidden) {
        setCollapsed(true, false);
        toggleBtn.focus();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        const next = !bodyEl.classList.contains('v2-body--sidebar-collapsed');
        setCollapsed(next, true);
      }
    });
  }
}

async function boot() {
  bootTheme();
  initSidebarResizer();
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
      const envTone = env === 'prod' ? 'v2-topbar-tag--prod' : env === 'dev' ? 'v2-topbar-tag--dev' : 'v2-topbar-tag--test';
      envBadge.className = `v2-topbar-tag ${envTone}`;
    }
    updatePreAuthEnvStrip(document.getElementById('v2-env-strip'), env, capPayload.system?.name || '');

    const isCurrentlyAdmin = String(capPayload.activeDuty || '').toLowerCase() === 'admin';
    const menuSettingsLink = document.getElementById('v2-menu-settings');
    if (menuSettingsLink) {
      menuSettingsLink.textContent = isCurrentlyAdmin ? 'Settings & IAM' : 'My Preferences';
      menuSettingsLink.addEventListener('click', () => {
        const menu = document.getElementById('v2-user-menu');
        const btn = document.getElementById('v2-user-menu-btn');
        if (menu) menu.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
      });
    }

    const dutyBadge = document.getElementById('v2-duty-badge');
    if (dutyBadge) {
      const canSwitchToAdmin = !isCurrentlyAdmin && Boolean(capPayload.user?.hasAdminDuty);
      const canSwitchToOperator = isCurrentlyAdmin && Boolean(capPayload.user?.hasOperationalDuty);
      const canSwitch = canSwitchToAdmin || canSwitchToOperator;
      dutyBadge.textContent = (isCurrentlyAdmin ? 'Admin Duty' : 'Operator') + (canSwitch ? ' ⇄' : '');
      const dutyTone = isCurrentlyAdmin ? 'v2-topbar-tag--admin' : 'v2-topbar-tag--operator';
      dutyBadge.className = `v2-topbar-tag ${dutyTone}${canSwitch ? ' v2-topbar-tag--interactive' : ''}`;
      dutyBadge.disabled = !canSwitch;
      dutyBadge.style.cursor = canSwitch ? 'pointer' : 'default';
      if (canSwitch) {
        const targetDuty = canSwitchToAdmin ? 'admin' : 'operator';
        dutyBadge.title = canSwitchToAdmin
          ? 'Click to switch to Admin Duty'
          : 'Click to switch to Operational Duty';
        dutyBadge.addEventListener('click', () => openDutySwitchDrawer(capPayload, targetDuty));
      } else {
        dutyBadge.title = 'Active sign-in duty';
      }
    }

    const viewBadge = document.getElementById('v2-view-indicator');
    if (viewBadge) {
      const isPersonalBook = capPayload.bookType === 'PERSONAL';
      if (isCurrentlyAdmin || !isPersonalBook) {
        viewBadge.hidden = true;
      } else {
        viewBadge.hidden = false;
        const isRegular = capPayload.uiProfile === 'SIMPLIFIED_PERSONAL';
        const nextProfile = isRegular ? 'FULL_ACCOUNTING' : 'SIMPLIFIED_PERSONAL';
        viewBadge.textContent = isRegular ? 'Regular View ⇄' : 'Accountant View ⇄';
        viewBadge.style.border = 'none';
        viewBadge.style.cursor = 'pointer';
        viewBadge.title = isRegular
          ? 'Currently in Regular View — click to switch to Accountant View'
          : 'Currently in Accountant View — click to switch to Regular View';
        viewBadge.addEventListener('click', async () => {
          viewBadge.disabled = true;
          try {
            const res = await fetch('/api/v1/erp/ui-preferences', {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'fetch',
              },
              credentials: 'same-origin',
              body: JSON.stringify({
                uiProfile: nextProfile,
                showAccountingDetails: nextProfile === 'FULL_ACCOUNTING',
              }),
            });
            if (res.ok) {
              window.location.reload();
              return;
            }
          } catch {
            // ignore
          }
          viewBadge.disabled = false;
        });
      }
    }
    const userLabel = document.getElementById('v2-user-label');
    const userMenuBtn = document.getElementById('v2-user-menu-btn');
    if (userLabel) {
      const displayName = capPayload.user?.displayName || capPayload.user?.username || 'Account';
      userLabel.textContent = displayName;
      delete userLabel.dataset.fullWidth;
      if (userMenuBtn) {
        userMenuBtn.setAttribute('aria-label', `${displayName} — Account menu`);
        userMenuBtn.title = displayName;
      }
      if (typeof window.__v2SyncUserMenuCompactMode === 'function') {
        window.__v2SyncUserMenuCompactMode();
      }
    }

    // Populate compact/mobile workspace context & duty switchers in the sidebar drawer & account menu
    const syncCompactContextSlots = () => {
      const sysText = document.getElementById('v2-system-name')?.textContent || '';
      const envEl = document.getElementById('v2-env-badge');
      const dutyEl = document.getElementById('v2-duty-badge');
      const viewEl = document.getElementById('v2-view-indicator');
      const slots = [
        document.getElementById('v2-sidebar-context'),
        document.getElementById('v2-menu-context'),
      ].filter(Boolean);

      slots.forEach((slot) => {
        slot.textContent = '';
        const head = document.createElement('div');
        head.className = 'v2-sidebar-context-head';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'v2-sidebar-context-name';
        nameSpan.textContent = sysText;
        head.appendChild(nameSpan);

        if (envEl) {
          const envClone = document.createElement('span');
          envClone.className = envEl.className;
          envClone.textContent = envEl.textContent;
          head.appendChild(envClone);
        }
        slot.appendChild(head);

        const actions = document.createElement('div');
        actions.className = 'v2-sidebar-context-actions';
        if (dutyEl && !dutyEl.hidden) {
          const dutyBtn = document.createElement('button');
          dutyBtn.type = 'button';
          dutyBtn.className = dutyEl.className;
          dutyBtn.textContent = dutyEl.textContent;
          dutyBtn.title = dutyEl.title;
          dutyBtn.addEventListener('click', () => dutyEl.click());
          actions.appendChild(dutyBtn);
        }
        if (viewEl && !viewEl.hidden) {
          const viewBtn = document.createElement('button');
          viewBtn.type = 'button';
          viewBtn.className = viewEl.className;
          viewBtn.textContent = viewEl.textContent;
          viewBtn.title = viewEl.title;
          viewBtn.addEventListener('click', () => viewEl.click());
          actions.appendChild(viewBtn);
        }
        if (actions.childElementCount > 0) {
          slot.appendChild(actions);
        }
      });
    };
    syncCompactContextSlots();

    const renderRoute = () => {
      const hash = String(window.location.hash || '').replace(/^#/, '').toLowerCase();
      if (isCurrentlyAdmin) {
        const adminSection = hash.startsWith('settings:')
          ? hash.slice('settings:'.length)
          : hash === 'dag'
            ? 'people'
            : 'organisation';
        renderSidebar(capPayload, 'settings', adminSection);
        renderSettingsWorkbench(root, capPayload, adminSection);
        return;
      }

      const activeView = hash || 'home';
      renderSidebar(capPayload, activeView);
      if (activeView === 'settings' || activeView.startsWith('settings:')) {
        renderSettingsWorkbench(root, capPayload, 'preferences');
      } else if (activeView === 'books') {
        renderBooksWorkbench(root, capPayload);
      } else if (activeView === 'treasury') {
        renderTreasuryWorkbench(root, capPayload);
      } else if (activeView === 'payables') {
        renderPayablesWorkbench(root, capPayload);
      } else if (SATELLITE_WORKBENCH_SPECS[activeView]) {
        renderSatelliteWorkbench(root, capPayload, activeView);
      } else {
        renderHomeWorkbench(root, capPayload, summaryPayload);
      }
    };

    window.addEventListener('hashchange', renderRoute);
    mountCommandPalette({
      getEntries: () =>
        Object.entries(MODULE_UI_MANIFESTS || {}).map(([key, mod]) => ({
          label: getModuleDisplayLabel(key, mod),
          module: key,
          category: 'Workbench',
          href: `#${key}`,
          requiredCapability: mod?.entryCapability || null,
          accessTier: mod?.accessTier || 'general',
          keywords: [key, getModuleDescription(key, mod)],
        })),
      getCapabilities: () => capPayload.effectiveCapabilities || capPayload.capabilities || [],
      getAccessTiers: () => capPayload.accessTiers || ['general'],
      onNavigate: (href) => {
        window.location.hash = href;
      },
    });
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
