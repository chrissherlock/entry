import {
  COUNTRY_PRESETS,
  getCountryPreset,
  SUPPORTED_CURRENCIES,
  SUPPORTED_LOCALES,
} from '/regional.js';
import { buildTimezoneOptionsHtml, formatDateInZone, formatDateTimeInZone } from '/time.js';
import { initTheme } from '/theme.js';
import { initA11y } from '/a11y.js';

const els = {
  pageView: document.getElementById('systems-page-view'),
  userName: document.getElementById('sys-user-name'),
  logoutBtn: document.getElementById('sys-logout-btn'),
  feedback: document.getElementById('sys-feedback'),
  tabs: document.querySelectorAll('[data-cat-tab]'),
  panels: {
    systems: document.getElementById('panel-cat-systems'),
    inventory: document.getElementById('panel-cat-inventory'),
    audit: document.getElementById('panel-cat-audit'),
    pipelines: document.getElementById('panel-cat-pipelines'),
    admins: document.getElementById('panel-cat-admins'),
    defaults: document.getElementById('panel-cat-defaults'),
    diagnostics: document.getElementById('panel-cat-diagnostics'),
  },
  // Pipelines & Promotions tab
  pipeOpenWizardBtn: document.getElementById('pipe-open-wizard-btn'),
  pipeWizDialog: document.getElementById('sys-pipeline-wizard-dialog'),
  pipeWizForm: document.getElementById('sys-pipeline-wizard-form'),
  pipeWizModeBtns: document.querySelectorAll('[data-pipe-wiz-mode]'),
  pipeWizFromProd: document.getElementById('pipe-wiz-from-prod'),
  pipeWizFromScratch: document.getElementById('pipe-wiz-from-scratch'),
  pipeWizLinkExisting: document.getElementById('pipe-wiz-link-existing'),
  pwProdSource: document.getElementById('pw-prod-source'),
  pwFromProdName: document.getElementById('pw-from-prod-name'),
  pwCloneMode: document.getElementById('pw-clone-mode'),
  pwSandboxPass: document.getElementById('pw-sandbox-pass'),
  pwScratchName: document.getElementById('pw-scratch-name'),
  pwScratchCurrency: document.getElementById('pw-scratch-currency'),
  pwScratchMethod: document.getElementById('pw-scratch-method'),
  pwScratchAdminUser: document.getElementById('pw-scratch-admin-user'),
  pwScratchProdPass: document.getElementById('pw-scratch-prod-pass'),
  pwScratchSandboxPass: document.getElementById('pw-scratch-sandbox-pass'),
  pipeWizCloseX: document.getElementById('pipe-wiz-close-x'),
  pipeWizCancel: document.getElementById('pipe-wiz-cancel'),
  pipeWizSubmit: document.getElementById('pipe-wiz-submit'),
  pipeName: document.getElementById('pipe-name'),
  pipeDev: document.getElementById('pipe-dev'),
  pipeTest: document.getElementById('pipe-test'),
  pipeProd: document.getElementById('pipe-prod'),
  pipelinesList: document.getElementById('pipelines-list'),
  pkgOpenCreateBtn: document.getElementById('pkg-open-create-btn'),
  pkgCreateDialog: document.getElementById('sys-pkg-create-dialog'),
  pkgCreateCloseX: document.getElementById('pkg-create-close-x'),
  pkgCreateCancel: document.getElementById('pkg-create-cancel'),
  pkgCreateSubmit: document.getElementById('pkg-create-submit'),
  pkgForm: document.getElementById('pkg-create-form'),
  pkgSourceSystem: document.getElementById('pkg-source-system'),
  pkgVersion: document.getElementById('pkg-version'),
  pkgTitle: document.getElementById('pkg-title'),
  pkgIncludeOb: document.getElementById('pkg-include-ob'),
  pkgImportFile: document.getElementById('pkg-import-file'),
  pkgTbody: document.getElementById('pkg-table-tbody'),
  promoTbody: document.getElementById('promo-history-tbody'),
  // Clone modal
  cloneDialog: document.getElementById('sys-clone-dialog'),
  cloneForm: document.getElementById('sys-clone-form'),
  cloneSourceId: document.getElementById('sys-clone-source-id'),
  cloneSourceInfo: document.getElementById('sys-clone-source-info'),
  cloneName: document.getElementById('sys-clone-name'),
  cloneEnv: document.getElementById('sys-clone-env'),
  cloneMode: document.getElementById('sys-clone-mode'),
  clonePassword: document.getElementById('sys-clone-password'),
  cloneSubmit: document.getElementById('sys-clone-submit'),
  cloneCancel: document.getElementById('sys-clone-cancel'),
  cloneCancelX: document.getElementById('sys-clone-cancel-x'),
  // Diff & Promote modal
  diffDialog: document.getElementById('sys-diff-dialog'),
  diffHeading: document.getElementById('sys-diff-heading'),
  diffTarget: document.getElementById('sys-diff-target'),
  diffRefreshBtn: document.getElementById('sys-diff-refresh-btn'),
  diffOutput: document.getElementById('sys-diff-output'),
  diffClose: document.getElementById('sys-diff-close'),
  diffCloseX: document.getElementById('sys-diff-close-x'),
  diffPromoteBtn: document.getElementById('sys-diff-promote-btn'),
  filterBtns: document.querySelectorAll('[data-sys-filter]'),
  searchInput: document.getElementById('sys-search-input'),
  countLabel: document.getElementById('sys-count-label'),
  resetTutorialsBtn: document.getElementById('sys-reset-tutorials-btn'),
  tbody: document.getElementById('sys-table-tbody'),
  // Restore from .zip
  restoreForm: document.getElementById('sys-restore-form'),
  restoreFile: document.getElementById('sys-restore-file'),
  restoreTarget: document.getElementById('sys-restore-target'),
  restoreNameWrap: document.getElementById('sys-restore-name-wrap'),
  restoreName: document.getElementById('sys-restore-name'),
  restoreBtn: document.getElementById('sys-restore-btn'),
  // Admins tab
  createAdminForm: document.getElementById('cat-create-admin-form'),
  newUsername: document.getElementById('cat-new-username'),
  newDisplay: document.getElementById('cat-new-display'),
  newPassword: document.getElementById('cat-new-password'),
  adminsTbody: document.getElementById('cat-admins-tbody'),
  passwordForm: document.getElementById('cat-password-form'),
  curPass: document.getElementById('cat-cur-pass'),
  newPass: document.getElementById('cat-new-pass'),
  confirmPass: document.getElementById('cat-confirm-pass'),
  // Defaults tab
  defaultsForm: document.getElementById('cat-defaults-form'),
  forcedResetScreen: document.getElementById('forced-password-reset-screen'),
  forcedPasswordForm: document.getElementById('forced-cat-password-form'),
  forcedCurPass: document.getElementById('forced-cat-cur-pass'),
  forcedNewPass: document.getElementById('forced-cat-new-pass'),
  forcedConfirmPass: document.getElementById('forced-cat-confirm-pass'),
  country: document.getElementById('cat-country'),
  timezone: document.getElementById('cat-timezone'),
  locale: document.getElementById('cat-locale'),
  currency: document.getElementById('cat-currency'),
  dateFormat: document.getElementById('cat-date-format'),
  timeFormat: document.getElementById('cat-time-format'),
};

let catalogUser = null;
let catalogSettings = null;
let allSystems = [];
let allAdmins = [];
let allPipelines = [];
let allPackages = [];
let allPromotions = [];
let activeDiffPkgId = null;
let statusFilter = 'all';
let searchQuery = '';
let feedbackTimer = null;
let inventorySearchTimer = null;

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function preferredScrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
}

function showFeedback(message, type = 'ok') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
  els.feedback.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'nearest' });
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    els.feedback.classList.add('hidden');
  }, 6000);
}

async function api(url, options = {}) {
  const { skipAuthRedirect = false, ...fetchOptions } = options;
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(fetchOptions.headers || {}) },
    ...fetchOptions,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !skipAuthRedirect) {
    window.location.replace('/?mode=systems');
    throw new Error(data.error || 'Catalog Administrator authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function activateTab(tabName) {
  for (const btn of els.tabs) {
    const active = btn.dataset.catTab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const [name, panel] of Object.entries(els.panels)) {
    panel?.classList.toggle('hidden', name !== tabName);
  }
}

async function loadCatalogDatabaseInventory() {
  const tbody = document.getElementById('catalog-inventory-tbody');
  const summary = document.getElementById('catalog-inventory-summary');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="muted">Loading database inventory…</td></tr>';
  const params = new URLSearchParams();
  const search = document.getElementById('catalog-inventory-search')?.value.trim();
  const environment = document.getElementById('catalog-inventory-environment')?.value;
  const archived = document.getElementById('catalog-inventory-archived')?.value || 'all';
  if (search) params.set('search', search);
  if (environment) params.set('environment', environment);
  if (archived !== 'all') params.set('archived', archived);
  try {
    const data = await api(`/api/v1/catalog/database-inventory?${params.toString()}`);
    const rows = (data.systems || []).flatMap((system) =>
      (system.databases || []).map((database) => ({ system, database }))
    );
    if (summary) summary.textContent =
      `${data.totalSystems} ERP systems · ${data.totalDatabases} registered databases`;
    tbody.innerHTML = rows.length ? rows.map(({ system, database }) => `<tr>
      <td><strong>${escapeHtml(system.name)}</strong><div class="muted code">${escapeHtml(system.slug)}</div>${system.isArchived ? '<span class="badge badge-liability">Archived</span>' : ''}${system.isTutorial ? '<span class="badge badge-system">Tutorial</span>' : ''}</td>
      <td>${escapeHtml(String(system.environment || 'prod').toUpperCase())}${system.isDefault ? ' · Default' : ''}</td>
      <td><strong>${escapeHtml(database.name)}</strong><div class="muted code">${escapeHtml(database.kind === 'module' ? database.module : database.kind)}</div></td>
      <td><span class="badge ${database.enabled ? 'badge-income' : 'badge-liability'}">${database.enabled ? 'Enabled' : 'Disabled'}</span><div class="muted">${escapeHtml(database.status)}</div>${database.authoritative ? '<span class="muted"> · Accounting authority</span>' : ''}</td>
      <td class="num">${formatBytes(database.sizeBytes)}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="empty-state">No databases match these filters.</td></tr>';
  } catch (err) {
    if (summary) summary.textContent = 'Database inventory could not be loaded.';
    tbody.innerHTML = `<tr><td colspan="5" class="empty-state">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function loadCatalogReadTokens() {
  const tbody = document.getElementById('catalog-read-token-tbody');
  if (!tbody) return;
  try {
    const data = await api('/api/v1/catalog/read-tokens');
    const credentials = data.credentials || [];
    tbody.innerHTML = credentials.length ? credentials.map((item) => {
      const expired = Date.parse(item.expiresAt) <= Date.now();
      const status = item.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active';
      return `<tr>
        <td><strong>${escapeHtml(item.name)}</strong><div class="muted code">#${item.id}</div></td>
        <td><code>${escapeHtml(item.scope)}</code></td>
        <td>${escapeHtml(formatDateTimeInZone(item.createdAt, catalogSettings))}</td>
        <td>${escapeHtml(formatDateTimeInZone(item.expiresAt, catalogSettings))}</td>
        <td>${item.lastUsedAt ? escapeHtml(formatDateTimeInZone(item.lastUsedAt, catalogSettings)) : 'Never'}</td>
        <td><span class="badge ${status === 'Active' ? 'badge-income' : 'badge-liability'}">${status}</span></td>
        <td>${status === 'Active' ? `<button type="button" class="btn btn-ghost btn-sm" data-revoke-catalog-token="${item.id}">Revoke</button>` : ''}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="7" class="empty-state">No catalog read tokens have been created.</td></tr>';
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">${escapeHtml(err.message)}</td></tr>`;
  }
}

let catalogAuditCursor = null;

function catalogAuditQuery(includeCursor = true) {
  const params = new URLSearchParams();
  const actor = document.getElementById('catalog-audit-actor')?.value.trim();
  const action = document.getElementById('catalog-audit-action')?.value.trim();
  const outcome = document.getElementById('catalog-audit-outcome')?.value;
  if (actor) params.set('actor', actor);
  if (action) params.set('action', action);
  if (outcome) params.set('outcome', outcome);
  params.set('limit', '100');
  if (includeCursor && catalogAuditCursor) params.set('cursor', catalogAuditCursor);
  return params;
}

async function loadCatalogAuditEvents(older = false) {
  const tbody = document.getElementById('catalog-audit-tbody');
  const status = document.getElementById('catalog-audit-status');
  if (!tbody) return;
  if (!older) {
    catalogAuditCursor = null;
    tbody.innerHTML = '<tr><td colspan="7" class="muted">Loading audit events…</td></tr>';
  }
  try {
    const params = catalogAuditQuery(older);
    const data = await api(`/api/v1/catalog/audit-events?${params.toString()}`);
    const events = data.events || [];
    const rows = events.map((event) => `<tr>
      <td>${escapeHtml(formatDateTimeInZone(event.occurredAt, catalogSettings))}</td>
      <td><strong>${escapeHtml(event.actor)}</strong><div class="muted">${escapeHtml(event.authMethod)}</div></td>
      <td><code>${escapeHtml(event.action)}</code></td>
      <td>${escapeHtml([event.targetType, event.targetId].filter(Boolean).join(': ') || '—')}</td>
      <td><span class="badge ${event.outcome === 'success' ? 'badge-income' : 'badge-liability'}">${escapeHtml(event.outcome)}</span>${event.reasonCode ? `<div class="muted">${escapeHtml(event.reasonCode)}</div>` : ''}</td>
      <td><code>${escapeHtml(event.requestId || '—')}</code></td>
      <td><details><summary>View</summary><pre>${escapeHtml(JSON.stringify({ sourceIp: event.sourceIp, userAgent: event.userAgent, reasonCode: event.reasonCode, details: event.details }, null, 2))}</pre></details></td>
    </tr>`).join('');
    if (older) tbody.insertAdjacentHTML('beforeend', rows);
    else tbody.innerHTML = rows || '<tr><td colspan="7" class="empty-state">No audit events match these filters.</td></tr>';
    catalogAuditCursor = data.nextCursor;
    const more = document.getElementById('catalog-audit-more');
    if (more) more.disabled = !catalogAuditCursor;
    if (status) status.textContent = `${older ? 'Loaded older events. ' : ''}${events.length} events returned · newest first`;
  } catch (err) {
    if (status) status.textContent = 'Audit events could not be loaded.';
    if (!older) tbody.innerHTML = `<tr><td colspan="7" class="empty-state">${escapeHtml(err.message)}</td></tr>`;
  }
}

document.getElementById('catalog-audit-search')?.addEventListener('click', () => loadCatalogAuditEvents());
document.getElementById('catalog-audit-more')?.addEventListener('click', () => loadCatalogAuditEvents(true));
document.getElementById('catalog-audit-verify')?.addEventListener('click', async () => {
  const status = document.getElementById('catalog-audit-status');
  try {
    const result = await api('/api/v1/catalog/audit-events/integrity');
    if (status) status.textContent = result.valid
      ? `Integrity verified · ${result.eventCount} events · head ${result.headHash}`
      : `INTEGRITY FAILURE at event ${result.eventId}: ${result.reason}`;
  } catch (err) {
    if (status) status.textContent = `Integrity check failed: ${err.message}`;
  }
});
document.getElementById('catalog-audit-export')?.addEventListener('click', () => {
  const params = catalogAuditQuery(false);
  params.delete('limit');
  window.location.assign(`/api/v1/catalog/audit-events/export?${params.toString()}`);
});

document.getElementById('catalog-inventory-refresh')?.addEventListener('click', loadCatalogDatabaseInventory);
document.getElementById('catalog-inventory-search')?.addEventListener('input', () => {
  clearTimeout(inventorySearchTimer);
  inventorySearchTimer = setTimeout(loadCatalogDatabaseInventory, 250);
});
document.getElementById('catalog-inventory-environment')?.addEventListener('change', loadCatalogDatabaseInventory);
document.getElementById('catalog-inventory-archived')?.addEventListener('change', loadCatalogDatabaseInventory);
document.querySelector('[data-cat-tab="inventory"]')?.addEventListener('click', () => {
  loadCatalogDatabaseInventory();
  loadCatalogReadTokens();
});
document.querySelector('[data-cat-tab="audit"]')?.addEventListener('click', () => {
  loadCatalogAuditEvents();
});

document.getElementById('catalog-read-token-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('catalog-read-token-name')?.value.trim();
  const expiresInDays = Number(document.getElementById('catalog-read-token-expiry')?.value || 90);
  try {
    const result = await api('/api/v1/catalog/read-tokens', {
      method: 'POST',
      body: JSON.stringify({ name, expiresInDays }),
    });
    const secretBox = document.getElementById('catalog-read-token-secret');
    const secretValue = document.getElementById('catalog-read-token-value');
    if (secretValue) secretValue.textContent = result.token;
    secretBox?.classList.remove('hidden');
    event.target.reset();
    await loadCatalogReadTokens();
    showFeedback('Read-only catalog token created. Copy the secret now; it cannot be retrieved later.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

document.getElementById('catalog-read-token-copy')?.addEventListener('click', async () => {
  const value = document.getElementById('catalog-read-token-value')?.textContent || '';
  try {
    await navigator.clipboard.writeText(value);
    showFeedback('Catalog read token copied.', 'ok');
  } catch {
    showFeedback('Clipboard access was unavailable. Select and copy the token manually.', 'err');
  }
});

document.getElementById('catalog-read-token-tbody')?.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-revoke-catalog-token]');
  if (!button) return;
  const id = Number(button.dataset.revokeCatalogToken);
  if (!window.confirm('Revoke this catalog read token immediately? Existing clients using it will be denied.')) return;
  try {
    await api(`/api/v1/catalog/read-tokens/${id}`, { method: 'DELETE' });
    await loadCatalogReadTokens();
    showFeedback('Catalog read token revoked.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

function renderSystemsTable() {
  const activeCount = allSystems.filter((s) => !s.isArchived).length;
  const totalCount = allSystems.length;

  const filtered = allSystems.filter((s) => {
    if (statusFilter === 'active' && s.isArchived) return false;
    if (statusFilter === 'archived' && !s.isArchived) return false;
    if (searchQuery) {
      const hay = `${s.name} ${s.slug} ${s.currency} ${s.dbFilename}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  if (els.countLabel) {
    els.countLabel.textContent = `${activeCount} active · ${totalCount - activeCount} archived`;
  }

  if (!filtered.length) {
    els.tbody.innerHTML =
      '<tr><td colspan="4" class="empty-state">No matching bookkeeping systems found.</td></tr>';
    return;
  }

  const formatShortFyDate = (iso) => {
    if (!iso) return '';
    const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return formatDateInZone(iso, catalogSettings);
    return new Intl.DateTimeFormat('en-AU', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d);
  };

  els.tbody.innerHTML = filtered
    .map((s) => {
      const fy =
        s.fiscalYearStart && s.fiscalYearEnd
          ? `${formatShortFyDate(s.fiscalYearStart)} – ${formatShortFyDate(s.fiscalYearEnd)}`
          : 'No fiscal year set';
      const statusBadge = s.isArchived
        ? '<span class="badge badge-liability">Archived</span>'
        : '<span class="badge badge-income">Active</span>';
      const env = s.isTutorial ? 'tutorial' : String(s.environment || 'prod').toLowerCase();
      const envLabel =
        env === 'tutorial' ? 'TUTORIAL' : env === 'dev' ? 'DEV' : env === 'test' ? 'TEST' : 'PROD';
      const envPill = `<span class="env-pill env-${env}">${envLabel}</span>`;
      const defaultTag = s.isDefault
        ? ' <span class="badge badge-income" title="Pre-selected in Sign-In dropdown">★ Default</span>'
        : '';
      const pipeTag = s.pipelineName
        ? ` <span class="badge badge-system" title="Linked Pipeline">${escapeHtml(s.pipelineName)}</span>`
        : '';
      const entryCount = Number(s.entryCount || 0);
      const userCount = Number(s.userCount || 0);
      const methodLabel =
        (s.accountingMethod || 'accrual').charAt(0).toUpperCase() +
        (s.accountingMethod || 'accrual').slice(1);

      const backupLink = `<a href="/api/v1/catalog/systems/${s.id}/backup" class="btn btn-ghost btn-sm" title="Download full .zip backup (SQLite DB + attachments)">Backup</a>`;

      const missingEnvsLabel =
        s.environment === 'dev'
          ? 'TEST &amp; PROD'
          : s.environment === 'test'
            ? 'DEV &amp; PROD'
            : 'DEV &amp; TEST';
      const setupPipelineItem =
        !s.isArchived && !s.isTutorial && !s.pipelineId
          ? `<button type="button" class="sys-menu-item" data-setup-dev-test="${s.id}">&#9889; Set Up ${missingEnvsLabel}&hellip;</button>`
          : '';
      const defaultItem =
        !s.isArchived && !s.isDefault
          ? `<button type="button" class="sys-menu-item" data-set-default="${s.id}">&#9733; Set as Default System</button>`
          : '';
      const cloneItem = !s.isArchived
        ? `<button type="button" class="sys-menu-item" data-open-clone="${s.id}">Clone for DEV / TEST&hellip;</button>`
        : '';
      const envRow =
        !s.isArchived && !s.isTutorial
          ? `
            <div class="sys-menu-env-row">
              <label for="env-sel-${s.id}">Environment</label>
              <select id="env-sel-${s.id}" data-env-select="${s.id}" aria-label="Environment for ${escapeHtml(s.name)}">
                <option value="prod" ${s.environment === 'prod' ? 'selected' : ''}>PROD (Live)</option>
                <option value="test" ${s.environment === 'test' ? 'selected' : ''}>TEST (UAT)</option>
                <option value="dev" ${s.environment === 'dev' ? 'selected' : ''}>DEV (Sandbox)</option>
              </select>
            </div>
          `
          : '';
      const tutItem = `<button type="button" class="sys-menu-item" data-toggle-tutorial="${s.id}" data-next-tutorial="${s.isTutorial ? 'false' : 'true'}">${s.isTutorial ? 'Unmark as Tutorial System' : 'Mark as Tutorial System'}</button>`;
      const resetTutItem = s.isTutorial
        ? `<button type="button" class="sys-menu-item" data-reset-tutorial-system="${s.id}" data-system-name="${escapeHtml(s.name)}">Reset Tutorial System</button>`
        : '';
      const archiveItem = s.isArchived
        ? `<button type="button" class="sys-menu-item" data-archive-system="${s.id}" data-next-archived="false">Restore System</button>`
        : `<button type="button" class="sys-menu-item" data-archive-system="${s.id}" data-next-archived="true">Archive System</button>`;
      const deleteItem = `<button type="button" class="sys-menu-item sys-menu-item-danger" data-delete-system="${s.id}" data-system-name="${escapeHtml(s.name)}" data-db-file="${escapeHtml(s.dbFilename)}" data-entry-count="${entryCount}">Delete System&hellip;</button>`;

      const erpGuidShort = s.erpGuid ? s.erpGuid.slice(0, 8) : '';
      const activeModules = Array.isArray(s.modules) && s.modules.length
        ? s.modules.filter((m) => m.status === 'active').map((m) => m.displayName.replace(/^Entry\./, ''))
        : ['Books', ...(s.enabledModules || []).map((k) => ({
            leases: 'Lease',
            loans: 'Loan',
            stock: 'Stock',
            payroll: 'Pay',
            treasury: 'Treasury',
            payables: 'Payables',
            receivables: 'Receivables',
            tax: 'Tax',
            assets: 'Assets',
            projects: 'Projects',
            investments: 'Investments',
          }[k] || k))];
      const moduleChips = activeModules
        .map((label) => `<span class="badge badge-system" style="font-size:11px;padding:1px 6px;">${escapeHtml(label)}</span>`)
        .join(' ');
      return `
        <tr class="${s.isArchived ? 'row-disabled' : ''}">
          <td>
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <strong>${escapeHtml(s.name)}</strong>
              ${envPill}${defaultTag}${pipeTag}
              ${erpGuidShort ? `<span class="code muted" style="font-size:11px;" title="ERP GUID: ${escapeHtml(s.erpGuid)}">ERP:${escapeHtml(erpGuidShort)}</span>` : ''}
            </div>
            <div class="user-cell-username">
              <span class="code">${escapeHtml(s.dbFilename)}</span> (${escapeHtml(formatBytes(s.dbSizeBytes))}) &middot; ${userCount} user${userCount === 1 ? '' : 's'} &middot; ${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}
            </div>
            <div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
              <span class="muted" style="font-size:11px;">Modules:</span> ${moduleChips}
            </div>
          </td>
          <td style="white-space: nowrap;">
            <div><span class="code">${escapeHtml(s.currency || 'AUD')}</span> <span class="muted">&middot; ${escapeHtml(methodLabel)}</span></div>
            <div class="user-cell-username code">${escapeHtml(fy)}</div>
          </td>
          <td>${statusBadge}</td>
          <td class="num" style="white-space: nowrap;">
            <div class="row-actions" style="justify-content: flex-end;">
              <button type="button" class="btn btn-ghost btn-sm" data-manage-modules="${s.id}" title="Inspect &amp; provision module SQLite databases for this ERP">Modules</button>
              ${backupLink}
              <details class="sys-manage-menu">
                <summary class="btn btn-ghost btn-sm">Manage &#9662;</summary>
                <div class="sys-manage-panel" role="menu">
                  ${setupPipelineItem}
                  ${defaultItem}
                  ${cloneItem}
                  <button type="button" class="sys-menu-item" role="menuitem" data-manage-modules="${s.id}">Manage Modules&hellip;</button>
                  ${setupPipelineItem || defaultItem || cloneItem ? '<div class="sys-menu-divider"></div>' : ''}
                  ${envRow}
                  ${tutItem}
                  ${resetTutItem}
                  <div class="sys-menu-divider"></div>
                  ${archiveItem}
                  ${deleteItem}
                </div>
              </details>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  if (els.restoreTarget) {
    const prev = els.restoreTarget.value;
    els.restoreTarget.innerHTML = [
      '<option value="">Restore as a new system (recommended)</option>',
      ...allSystems.map(
        (s) =>
          `<option value="${s.id}">Overwrite existing: ${escapeHtml(s.name)} (${escapeHtml(s.dbFilename)})</option>`
      ),
    ].join('');
    if (prev && allSystems.some((s) => String(s.id) === String(prev))) {
      els.restoreTarget.value = prev;
    }
    if (els.restoreNameWrap) {
      els.restoreNameWrap.classList.toggle('hidden', Boolean(els.restoreTarget.value));
    }
  }
}

function renderAdminsTable() {
  if (!els.adminsTbody) return;
  els.adminsTbody.innerHTML = allAdmins
    .map((a) => {
      const isSelf = a.id === catalogUser?.id;
      const selfTag = isSelf ? ' <span class="badge badge-system">You</span>' : '';
      const statusBadge = a.isDisabled
        ? '<span class="badge badge-expense">Disabled</span>'
        : '<span class="badge badge-income">Active</span>';
      const toggleBtn = a.isDisabled
        ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-admin="${a.id}" data-next-disabled="false">Enable</button>`
        : `<button type="button" class="btn-danger-sm" data-toggle-admin="${a.id}" data-next-disabled="true" ${isSelf ? 'disabled title="Cannot disable your own account"' : ''}>Disable</button>`;
      return `
        <tr class="${a.isDisabled ? 'row-disabled' : ''}">
          <td>
            <div class="user-cell-name">${escapeHtml(a.displayName)}${selfTag}</div>
            <div class="user-cell-username">${escapeHtml(a.username)}</div>
          </td>
          <td>${statusBadge}</td>
          <td class="code">${escapeHtml(formatDateTimeInZone(a.createdAt, catalogSettings))}</td>
          <td class="num">
            <div class="row-actions" style="justify-content: flex-end;">
              <button type="button" class="btn btn-ghost btn-sm" data-edit-admin="${a.id}">Edit</button>
              ${toggleBtn}
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function populateDefaultsForm() {
  if (!catalogSettings) return;
  els.country.innerHTML = Object.values(COUNTRY_PRESETS)
    .map(
      (c) =>
        `<option value="${c.code}" ${c.code === catalogSettings.country ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');
  els.timezone.innerHTML = buildTimezoneOptionsHtml(catalogSettings.timezone || 'Australia/Sydney');
  els.locale.innerHTML = SUPPORTED_LOCALES.map(
    (l) =>
      `<option value="${l.code}" ${l.code === catalogSettings.locale ? 'selected' : ''}>${escapeHtml(l.label)}</option>`
  ).join('');
  els.currency.innerHTML = SUPPORTED_CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${c.code === catalogSettings.defaultCurrency ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
  ).join('');
  els.dateFormat.value = catalogSettings.dateFormat || 'DMY';
  els.timeFormat.value = catalogSettings.timeFormat || '24h';
}

for (const btn of els.tabs) {
  btn.addEventListener('click', () => activateTab(btn.dataset.catTab));
}

for (const btn of els.filterBtns) {
  btn.addEventListener('click', () => {
    statusFilter = btn.dataset.sysFilter || 'all';
    for (const b of els.filterBtns) {
      b.classList.toggle('active', b === btn);
    }
    renderSystemsTable();
  });
}

els.searchInput?.addEventListener('input', () => {
  searchQuery = els.searchInput.value.trim().toLowerCase();
  renderSystemsTable();
});

els.resetTutorialsBtn?.addEventListener('click', async () => {
  if (
    !window.confirm(
      'Delete all databases marked as Tutorial Systems so you can restart the tutorial from Step 0.1? Your real Production, Testing, and Development bookkeeping systems will NOT be touched.'
    )
  ) {
    return;
  }
  els.resetTutorialsBtn.disabled = true;
  try {
    const res = await api('/api/v1/catalog/tutorial/reset', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ signOut: false }),
    });
    const data = await api('/api/v1/catalog/systems');
    allSystems = data.systems || allSystems;
    allPipelines = data.pipelines || allPipelines;
    renderSystemsTable();
    renderPipelinesPanel();
    showFeedback(
      res.deletedCount > 0
        ? `Committed reset for ${res.deletedCount} tutorial system${res.deletedCount === 1 ? '' : 's'} (${(res.deletedNames || []).join(', ')}); storage cleanup is pending.`
        : 'No tutorial databases were found to reset.',
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.resetTutorialsBtn.disabled = false;
  }
});

els.tbody?.addEventListener('change', async (e) => {
  const envSel = e.target.closest('select[data-env-select]');
  if (!envSel) return;
  const id = Number(envSel.dataset.envSelect);
  const environment = envSel.value;
  try {
    const data = await api(`/api/v1/catalog/systems/${id}/environment`, {
      method: 'PATCH',
      body: JSON.stringify({ environment }),
    });
    allSystems = data.systems || allSystems;
    allPipelines = data.pipelines || allPipelines;
    renderSystemsTable();
    renderPipelinesPanel();
    showFeedback(`Set "${data.system.name}" environment to ${environment.toUpperCase()}.`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
    renderSystemsTable();
  }
});

els.tbody?.addEventListener('click', async (e) => {
  const clickedMenuBtn = e.target.closest('.sys-menu-item');
  if (clickedMenuBtn) {
    clickedMenuBtn.closest('details.sys-manage-menu')?.removeAttribute('open');
  }

  const manageModulesBtn = e.target.closest('button[data-manage-modules]');
  if (manageModulesBtn) {
    openManageModulesModal(Number(manageModulesBtn.dataset.manageModules));
    return;
  }

  const setupDevTestBtn = e.target.closest('button[data-setup-dev-test]');
  if (setupDevTestBtn) {
    openPipelineWizard({ mode: 'from_prod', prodSystemId: Number(setupDevTestBtn.dataset.setupDevTest) });
    return;
  }

  const defBtn = e.target.closest('button[data-set-default]');
  if (defBtn) {
    const id = Number(defBtn.dataset.setDefault);
    try {
      const data = await api('/api/v1/catalog/default-system', {
        method: 'PATCH',
        body: JSON.stringify({ systemId: id }),
      });
      allSystems = data.systems || allSystems;
      renderSystemsTable();
      showFeedback('Updated default Sign-In bookkeeping system.', 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const cloneBtn = e.target.closest('button[data-open-clone]');
  if (cloneBtn) {
    const id = Number(cloneBtn.dataset.openClone);
    const sys = allSystems.find((s) => Number(s.id) === id);
    if (sys && els.cloneDialog) {
      els.cloneSourceId.value = String(sys.id);
      const clonePipeInput = document.getElementById('sys-clone-pipeline-id');
      if (clonePipeInput) clonePipeInput.value = '';
      els.cloneSourceInfo.textContent = `Source: ${sys.name} (${(sys.environment || 'prod').toUpperCase()} · ${sys.dbFilename})`;
      els.cloneEnv.value = 'dev';
      els.cloneMode.value = 'deidentified';
      els.cloneName.value = `${sys.name} (DEV)`;
      const cloneDisableCb = document.getElementById('sys-clone-disable-until-confirmed');
      if (cloneDisableCb) cloneDisableCb.checked = false;
      loadMigrationUsersChecklist(
        sys.id,
        document.getElementById('sys-clone-users-list'),
        syncClonePasswordFieldVisibility
      );
      els.cloneDialog.showModal();
    }
    return;
  }

  const resetTutBtn = e.target.closest('button[data-reset-tutorial-system]');
  if (resetTutBtn) {
    const id = Number(resetTutBtn.dataset.resetTutorialSystem);
    const name = resetTutBtn.dataset.systemName || 'this tutorial system';
    if (
      !window.confirm(
        `Reset "${name}" back to its initial state? This deletes the tutorial database so you can restart cleanly from Step 0.1. Your other systems will NOT be touched.`
      )
    ) {
      return;
    }
    try {
      await api('/api/v1/catalog/tutorial/reset', {
        method: 'POST',
        body: JSON.stringify({ systemId: id }),
      });
      const data = await api('/api/v1/catalog/systems');
      allSystems = data.systems || allSystems;
      allPipelines = data.pipelines || allPipelines;
      renderSystemsTable();
      renderPipelinesPanel();
      showFeedback(`Reset tutorial system "${name}" back to initial state.`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const tutBtn = e.target.closest('button[data-toggle-tutorial]');
  if (tutBtn) {
    const id = Number(tutBtn.dataset.toggleTutorial);
    const nextTutorial = tutBtn.dataset.nextTutorial === 'true';
    try {
      const data = await api(`/api/v1/catalog/systems/${id}/tutorial`, {
        method: 'PATCH',
        body: JSON.stringify({ isTutorial: nextTutorial }),
      });
      allSystems = data.systems || allSystems;
      renderSystemsTable();
      showFeedback(
        nextTutorial
          ? `Marked "${data.system.name}" as a Tutorial System.`
          : `Unmarked "${data.system.name}" as a Tutorial System.`,
        'ok'
      );
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const archiveBtn = e.target.closest('button[data-archive-system]');
  if (archiveBtn) {
    const id = Number(archiveBtn.dataset.archiveSystem);
    const nextArchived = archiveBtn.dataset.nextArchived === 'true';
    try {
      const data = await api(`/api/v1/catalog/systems/${id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ isArchived: nextArchived }),
      });
      allSystems = data.systems || allSystems;
      renderSystemsTable();
      showFeedback(
        nextArchived
          ? `Archived "${data.system.name}". It is hidden from login until restored.`
          : `Restored "${data.system.name}".`,
        'ok'
      );
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const delBtn = e.target.closest('button[data-delete-system]');
  if (delBtn) {
    const id = Number(delBtn.dataset.deleteSystem);
    const name = delBtn.dataset.systemName || `System #${id}`;
    const dbFile = delBtn.dataset.dbFile || '';
    const entryCount = Number(delBtn.dataset.entryCount || 0);
    const target = allSystems.find((system) => Number(system.id) === id);
    const archived = target?.isArchived === true;
    const msg = `Permanently delete bookkeeping system "${name}" and schedule cleanup of its tenant storage (${dbFile}, ${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'})? This cannot be undone.${archived ? ' This system is archived; confirm its archived state.' : ''} (Tip: click Backup first!)`;
    if (!window.confirm(msg)) return;
    try {
      const data = await api(`/api/v1/catalog/systems/${id}`, {
        method: 'DELETE',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ confirmArchived: archived }),
      });
      allSystems = data.systems || allSystems.filter((s) => Number(s.id) !== id);
      renderSystemsTable();
      showFeedback(`Deletion intent for "${name}" committed. Tenant cleanup is pending (operation ${data.operationId}).`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

els.createAdminForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/v1/catalog/admins', {
      method: 'POST',
      body: JSON.stringify({
        username: els.newUsername.value.trim(),
        displayName: els.newDisplay.value.trim(),
        password: els.newPassword.value,
      }),
    });
    allAdmins = data.admins || allAdmins;
    els.createAdminForm.reset();
    renderAdminsTable();
    showFeedback(`Added Catalog Administrator "${data.admin.username}".`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.adminsTbody?.addEventListener('click', async (e) => {
  const editBtn = e.target.closest('button[data-edit-admin]');
  if (editBtn) {
    const id = Number(editBtn.dataset.editAdmin);
    const target = allAdmins.find((a) => Number(a.id) === id);
    if (target) openEditCatalogAdminModal(target);
    return;
  }

  const btn = e.target.closest('button[data-toggle-admin]');
  if (!btn) return;
  const id = Number(btn.dataset.toggleAdmin);
  const nextDisabled = btn.dataset.nextDisabled === 'true';
  try {
    const data = await api(`/api/v1/catalog/admins/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDisabled: nextDisabled }),
    });
    allAdmins = data.admins || allAdmins;
    renderAdminsTable();
    showFeedback(
      nextDisabled
        ? `Disabled Catalog Admin "${data.admin.username}".`
        : `Re-enabled Catalog Admin "${data.admin.username}".`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.passwordForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (els.newPass.value !== els.confirmPass.value) {
    showFeedback('New password and confirmation do not match.', 'err');
    return;
  }
  try {
    await api('/api/v1/catalog/me/password', {
      method: 'POST',
      skipAuthRedirect: true,
      body: JSON.stringify({
        currentPassword: els.curPass.value,
        newPassword: els.newPass.value,
      }),
    });
    els.passwordForm.reset();
    if (catalogUser) {
      catalogUser.hasDefaultPassword = false;
    }
    revealPasswordResetScreen();
    showFeedback('Catalog Administrator password updated.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.country?.addEventListener('change', () => {
  const preset = getCountryPreset(els.country.value);
  els.timezone.value = preset.timezone;
  els.locale.value = preset.locale;
  els.currency.value = preset.defaultCurrency;
  els.dateFormat.value = preset.dateFormat;
  els.timeFormat.value = preset.timeFormat;
});

els.defaultsForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/v1/catalog/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        country: els.country.value,
        timezone: els.timezone.value,
        locale: els.locale.value,
        defaultCurrency: els.currency.value,
        dateFormat: els.dateFormat.value,
        timeFormat: els.timeFormat.value,
      }),
    });
    catalogSettings = data.settings;
    showFeedback('Global defaults saved for all newly created systems.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

function syncRestoreBootstrapFields() {
  const isOverwrite = Boolean(els.restoreTarget?.value);
  const wrap = document.getElementById('sys-restore-bootstrap-wrap');
  const username = document.getElementById('sys-restore-bootstrap-username');
  const password = document.getElementById('sys-restore-bootstrap-password');
  els.restoreNameWrap?.classList.toggle('hidden', isOverwrite);
  wrap?.classList.toggle('hidden', isOverwrite);
  if (username) username.required = !isOverwrite;
  if (password) password.required = !isOverwrite;
}
els.restoreTarget?.addEventListener('change', syncRestoreBootstrapFields);
syncRestoreBootstrapFields();

els.restoreForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = els.restoreFile?.files?.[0];
  if (!file) {
    showFeedback('Select a .zip backup file to restore.', 'err');
    return;
  }
  const overwriteId = els.restoreTarget?.value || '';
  const nameOverride = els.restoreName?.value.trim() || '';
  const bootstrapAdminUsername = document.getElementById('sys-restore-bootstrap-username')?.value.trim() || '';
  const bootstrapAdminPassword = document.getElementById('sys-restore-bootstrap-password')?.value || '';
  if (!overwriteId && (bootstrapAdminUsername.length < 3 || bootstrapAdminUsername.length > 80 || /\\s/.test(bootstrapAdminUsername))) {
    showFeedback('Bootstrap administrator username must be 3–80 characters with no spaces.', 'err');
    return;
  }
  if (!overwriteId && (bootstrapAdminPassword.length < 8 || bootstrapAdminPassword.length > 128)) {
    showFeedback('Bootstrap administrator password must be 8–128 characters long.', 'err');
    return;
  }
  if (overwriteId) {
    const targetSys = allSystems.find((s) => String(s.id) === String(overwriteId));
    const confirmed = window.confirm(
      `Overwrite "${targetSys?.name || 'selected system'}" with "${file.name}"?\n\nA safety .pre-restore.bak copy of its current database will be kept on disk.`
    );
    if (!confirmed) return;
  }

  const reasonInput = window.prompt('Reason for this restore (10–500 characters):');
  if (reasonInput === null) return;
  const operationReason = reasonInput.trim();
  if (operationReason.length < 10 || operationReason.length > 500) {
    showFeedback('Enter a restore reason between 10 and 500 characters.', 'err');
    return;
  }

  const params = new URLSearchParams();
  if (overwriteId) {
    params.set('operation', 'overwrite_same_tenant');
    params.set('overwriteSystemId', overwriteId);
  } else {
    params.set('operation', 'restore_as_new');
    if (nameOverride) params.set('name', nameOverride);
  }

  if (els.restoreBtn) {
    els.restoreBtn.disabled = true;
    els.restoreBtn.textContent = 'Restoring...';
  }
  try {
    const buf = await file.arrayBuffer();
    const url = `/api/v1/catalog/systems/restore${params.toString() ? `?${params.toString()}` : ''}`;
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/zip',
        'X-Operation-Reason': operationReason,
        ...(overwriteId ? {} : {
          'X-Bootstrap-Username': bootstrapAdminUsername,
          'X-Bootstrap-Password': bootstrapAdminPassword,
        }),
      },
      body: buf,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Restore failed (${res.status})`);
    }
    allSystems = data.systems || allSystems;
    els.restoreForm.reset();
    syncRestoreBootstrapFields();
    renderSystemsTable();
    const attText =
      data.attachmentsRestored > 0
        ? ` + ${data.attachmentsRestored} attachment${data.attachmentsRestored === 1 ? '' : 's'}`
        : '';
    showFeedback(
      `${data.mode === 'overwrite' ? 'Overwrote' : 'Restored'} "${data.system.name}" (${data.system.dbFilename}${attText}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    if (els.restoreBtn) {
      els.restoreBtn.disabled = false;
      els.restoreBtn.textContent = 'Restore from .zip';
    }
  }
});

els.logoutBtn?.addEventListener('click', async () => {
  try {
    await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: 'ENTRY_AUTH_CHANGED' }, window.location.origin);
      } catch {
        // ignore
      }
    }
    window.location.replace('/');
  }
});

function renderPipelinesPanel() {
  const activeSystems = allSystems.filter((s) => !s.isArchived && !s.isTutorial);
  const buildOpts = (selectedEnv) => [
    '<option value="">— None —</option>',
    ...activeSystems.map(
      (s) =>
        `<option value="${s.id}">[${(s.environment || 'prod').toUpperCase()}] ${escapeHtml(s.name)}</option>`
    ),
  ].join('');

  if (els.pipeDev) els.pipeDev.innerHTML = buildOpts('dev');
  if (els.pipeTest) els.pipeTest.innerHTML = buildOpts('test');
  if (els.pipeProd) els.pipeProd.innerHTML = buildOpts('prod');
  if (els.pkgSourceSystem) {
    els.pkgSourceSystem.innerHTML = activeSystems.length
      ? activeSystems
          .map(
            (s) =>
              `<option value="${s.id}">[${(s.environment || 'prod').toUpperCase()}] ${escapeHtml(s.name)}${s.pipelineName ? ` · Pipeline: ${escapeHtml(s.pipelineName)}` : ''}</option>`
          )
          .join('')
      : '<option value="">No active bookkeeping systems yet</option>';
  }
  if (els.pkgCreateSubmit) {
    els.pkgCreateSubmit.disabled = activeSystems.length === 0;
  }

  if (els.pipelinesList) {
    if (!allPipelines.length) {
      els.pipelinesList.innerHTML = `
        <div class="empty-state" style="padding: 24px 16px; border: 1.5px dashed var(--border); border-radius: 10px;">
          <p style="margin: 0 0 10px 0;"><strong>No DEV &rarr; TEST &rarr; PROD pipelines yet.</strong></p>
          <p class="muted" style="margin: 0 0 14px 0; font-size: 13px;">
            Automatically spin up de-identified <strong>DEV</strong> and <strong>TEST</strong> sandboxes from your Production books, or create a brand-new 3-stage pipeline from scratch in one click.
          </p>
          <button type="button" class="btn btn-primary btn-sm" data-open-pipe-wizard="1">
            + Set Up Pipeline (DEV &rarr; TEST &rarr; PROD)
          </button>
        </div>
      `;
    } else {
      els.pipelinesList.innerHTML = allPipelines
        .map((p) => {
          const renderStage = (label, key, sys) => {
            let emptyAction = '<div class="user-cell-username">Not created yet</div>';
            if (!sys && key === 'prod' && (p.stages?.test || p.stages?.dev)) {
              const srcForProd = p.stages?.test || p.stages?.dev;
              const srcLabel = p.stages?.test ? 'TEST' : 'DEV';
              emptyAction = `<button type="button" class="btn btn-primary btn-sm" style="margin-top: 6px;" data-pipe-create-stage="prod" data-pipe-id="${p.id}" data-pipe-name="${escapeHtml(p.name)}" data-source-id="${srcForProd.id}">+ Create PROD from ${srcLabel}&hellip;</button>`;
            } else if (!sys && key === 'test' && (p.stages?.dev || p.stages?.prod)) {
              const srcForTest = p.stages?.dev || p.stages?.prod;
              const srcLabel = p.stages?.dev ? 'DEV' : 'PROD';
              emptyAction = `<button type="button" class="btn btn-ghost btn-sm" style="margin-top: 6px;" data-pipe-create-stage="test" data-pipe-id="${p.id}" data-pipe-name="${escapeHtml(p.name)}" data-source-id="${srcForTest.id}">+ Create TEST from ${srcLabel}&hellip;</button>`;
            } else if (!sys && key === 'dev' && (p.stages?.test || p.stages?.prod)) {
              const srcForDev = p.stages?.prod || p.stages?.test;
              const srcLabel = p.stages?.prod ? 'PROD' : 'TEST';
              emptyAction = `<button type="button" class="btn btn-ghost btn-sm" style="margin-top: 6px;" data-pipe-create-stage="dev" data-pipe-id="${p.id}" data-pipe-name="${escapeHtml(p.name)}" data-source-id="${srcForDev.id}">+ Create DEV from ${srcLabel}&hellip;</button>`;
            }
            return `
            <div class="pipeline-stage-card stage-${key}">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span class="env-pill env-${key}">${label}</span>
              </div>
              <div style="margin-top:8px; font-weight:600;">${sys ? escapeHtml(sys.name) : '<span class="muted">Not created yet</span>'}</div>
              ${sys ? `<div class="user-cell-username">${escapeHtml(sys.dbFilename)}</div>` : emptyAction}
            </div>
          `;
          };
          const defaultSourceSys = p.stages?.dev || p.stages?.test || p.stages?.prod;
          const packageBtn = defaultSourceSys
            ? `<button type="button" class="btn btn-primary btn-sm" data-pipe-package-dev="${defaultSourceSys.id}" data-pipe-id="${p.id}">Package Changes&hellip;</button>`
            : `<button type="button" class="btn btn-ghost btn-sm" disabled title="Assign at least one system to this pipeline first">No Linked Systems</button>`;
          return `
            <div style="border:1px solid var(--border); border-radius:10px; padding:12px; margin-bottom:12px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong>${escapeHtml(p.name)}</strong>
                <div class="row-actions">
                  ${packageBtn}
                  <button type="button" class="btn-danger-sm" data-delete-pipeline="${p.id}">Remove Pipeline</button>
                </div>
              </div>
              <div class="pipeline-stage-grid">
                ${renderStage('DEV', 'dev', p.stages?.dev)}
                ${renderStage('TEST / UAT', 'test', p.stages?.test)}
                ${renderStage('PROD', 'prod', p.stages?.prod)}
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  if (els.pkgTbody) {
    if (!allPackages.length) {
      els.pkgTbody.innerHTML =
        '<tr><td colspan="4" class="empty-state">No signed releases packaged yet. Click <strong>Package Changes from DEV&hellip;</strong> on a pipeline above to create your first release.</td></tr>';
    } else {
      els.pkgTbody.innerHTML = allPackages
        .map((pkg) => {
          const pipe = pkg.pipelineId
            ? allPipelines.find((p) => Number(p.id) === Number(pkg.pipelineId))
            : null;
          const pipeLabel = pipe ? ` · Pipeline: ${escapeHtml(pipe.name)}` : '';

          const step1Cls = 'is-done';
          const step2Cls =
            pkg.status === 'verified_test' || pkg.status === 'applied_prod'
              ? 'is-done'
              : pkg.status === 'applied_test'
                ? 'is-current'
                : '';
          const step3Cls = pkg.status === 'applied_prod' ? 'is-done' : '';

          const step2Text =
            pkg.status === 'verified_test' || pkg.status === 'applied_prod'
              ? '2. Verified in TEST ✓'
              : pkg.status === 'applied_test'
                ? '2. In TEST (Verify)'
                : '2. TEST';
          const step3Text = pkg.status === 'applied_prod' ? '3. Live in PROD ✓' : '3. PROD';

          const stepperHtml = `
            <div class="release-stepper" aria-label="Promotion progress">
              <span class="release-step ${step1Cls}">1. DEV ✓</span>
              <span class="release-arrow" aria-hidden="true">&rarr;</span>
              <span class="release-step ${step2Cls}">${step2Text}</span>
              <span class="release-arrow" aria-hidden="true">&rarr;</span>
              <span class="release-step ${step3Cls}">${step3Text}</span>
            </div>
          `;

          const srcSys = pkg.sourceSystemId
            ? allSystems.find((s) => Number(s.id) === Number(pkg.sourceSystemId))
            : null;
          const srcEnv = (srcSys?.environment || 'dev').toLowerCase();

          let nextActionHtml = '';
          if (srcEnv === 'prod') {
            nextActionHtml = `
              <button type="button" class="btn btn-primary btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="test">&larr; Back-Sync to TEST</button>
              <button type="button" class="btn btn-ghost btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="dev">&larr; Back-Sync to DEV</button>
            `;
          } else if (srcEnv === 'test') {
            if (pkg.status === 'verified_test') {
              nextActionHtml = `
                <button type="button" class="btn btn-primary btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="prod">Promote to PROD &rarr;</button>
                <button type="button" class="btn btn-ghost btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="dev">&larr; Back-Sync to DEV</button>
              `;
            } else {
              nextActionHtml = `
                <button type="button" class="btn btn-primary btn-sm" data-pkg-verify="${pkg.id}">Verify in TEST &#10003;</button>
                <button type="button" class="btn btn-ghost btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="dev">&larr; Back-Sync to DEV</button>
              `;
            }
          } else if (pkg.status === 'draft') {
            nextActionHtml = `<button type="button" class="btn btn-primary btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="test">Promote to TEST &rarr;</button>`;
          } else if (pkg.status === 'applied_test') {
            nextActionHtml = `
              <button type="button" class="btn btn-primary btn-sm" data-pkg-verify="${pkg.id}">Verify in TEST &#10003;</button>
              <button type="button" class="btn btn-ghost btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="dev">&larr; Back-Sync to DEV</button>
            `;
          } else if (pkg.status === 'verified_test') {
            nextActionHtml = `<button type="button" class="btn btn-primary btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="prod">Promote to PROD &rarr;</button>`;
          } else {
            nextActionHtml = `
              <button type="button" class="btn btn-ghost btn-sm" data-pkg-diff="${pkg.id}" data-preferred-env="test">Back-Sync / Diff</button>
            `;
          }

          return `
            <tr>
              <td>
                <strong>${escapeHtml(pkg.version)}</strong> — ${escapeHtml(pkg.title)}
                <div class="user-cell-username">From ${escapeHtml(pkg.sourceSystemName || 'Imported')}${pipeLabel} · ${escapeHtml(formatDateTimeInZone(pkg.createdAt, catalogSettings))}</div>
              </td>
              <td>
                <span class="badge badge-income" title="Verified SHA-256 + HMAC signature">Signed &#10003;</span>
                <div class="user-cell-username code" title="Full SHA-256: ${escapeHtml(pkg.sha256Checksum)}">${escapeHtml((pkg.sha256Checksum || '').slice(0, 14))}&hellip;</div>
              </td>
              <td>${stepperHtml}</td>
              <td class="num" style="white-space: nowrap;">
                <div class="row-actions" style="justify-content: flex-end;">
                  ${nextActionHtml}
                  <a href="/api/v1/catalog/packages/${pkg.id}/export" class="btn btn-ghost btn-sm">Export JSON</a>
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }
  }

  if (els.promoTbody) {
    if (!allPromotions.length) {
      els.promoTbody.innerHTML =
        '<tr><td colspan="5" class="empty-state">No promotions recorded yet.</td></tr>';
    } else {
      els.promoTbody.innerHTML = allPromotions
        .map((h) => {
          const s = h.diffSummary || {};
          const env = String(h.targetEnvironment || 'test').toLowerCase();
          const bName = String(h.backupPath || '').split('/').pop() || '—';
          return `
            <tr>
              <td class="code">${escapeHtml(formatDateTimeInZone(h.appliedAt, catalogSettings))}</td>
              <td><strong>${escapeHtml(h.packageVersion || `#${h.packageId}`)}</strong> ${escapeHtml(h.packageTitle || '')}</td>
              <td>${escapeHtml(h.targetSystemName)} <span class="env-pill env-${env}">${env.toUpperCase()}</span></td>
              <td class="code">+${Number(s.added || 0)} added · ~${Number(s.modified || 0)} modified · ${Number(s.archived || 0)} archived</td>
              <td class="code">${escapeHtml(bName)}</td>
            </tr>
          `;
        })
        .join('');
    }
  }
}

els.cloneEnv?.addEventListener('change', () => {
  const id = Number(els.cloneSourceId?.value);
  const sys = allSystems.find((s) => Number(s.id) === id);
  if (sys && els.cloneName) {
    els.cloneName.value = `${sys.name} (${els.cloneEnv.value.toUpperCase()})`;
  }
});

function confirmUnmaskedClone({ sourceLabel, targetSummary }) {
  const dialog = document.getElementById('sys-unmasked-confirm-dialog');
  const sourceEl = document.getElementById('unmasked-confirm-source');
  const targetEl = document.getElementById('unmasked-confirm-target');
  const checkbox = document.getElementById('unmasked-confirm-checkbox');
  const proceedBtn = document.getElementById('unmasked-confirm-proceed');
  const cancelBtn = document.getElementById('unmasked-confirm-cancel');
  const closeX = document.getElementById('unmasked-confirm-close-x');

  if (!dialog || !checkbox || !proceedBtn) {
    return Promise.resolve(
      window.confirm(
        `Copy UNMASKED data (NOT de-identified) from ${sourceLabel} to ${targetSummary}? This action will be permanently audited.`
      )
    );
  }

  if (sourceEl) sourceEl.textContent = sourceLabel || '—';
  if (targetEl) targetEl.textContent = targetSummary || '—';
  checkbox.checked = false;
  proceedBtn.disabled = true;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      checkbox.removeEventListener('change', onCheck);
      proceedBtn.removeEventListener('click', onProceed);
      cancelBtn?.removeEventListener('click', onCancel);
      closeX?.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
      resolve(confirmed);
    };
    const onCheck = () => {
      proceedBtn.disabled = !checkbox.checked;
    };
    const onProceed = () => finish(true);
    const onCancel = (ev) => {
      if (ev?.type === 'cancel') ev.preventDefault();
      finish(false);
    };

    checkbox.addEventListener('change', onCheck);
    proceedBtn.addEventListener('click', onProceed);
    cancelBtn?.addEventListener('click', onCancel);
    closeX?.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
  });
}

els.cloneCancel?.addEventListener('click', () => els.cloneDialog?.close());
els.cloneCancelX?.addEventListener('click', () => els.cloneDialog?.close());

async function loadMigrationUsersChecklist(systemId, containerEl, onAfterRender = null) {
  if (!containerEl) return;
  if (!systemId) {
    containerEl.innerHTML = '<span class="muted" style="font-size: 13px;">Select a source system to load its users…</span>';
    if (onAfterRender) onAfterRender();
    return;
  }
  containerEl.innerHTML = '<span class="muted" style="font-size: 13px;">Loading users…</span>';
  try {
    const data = await api(`/api/v1/catalog/systems/${encodeURIComponent(systemId)}/users`);
    const list = data.users || [];
    if (!list.length) {
      containerEl.innerHTML = '<span class="muted" style="font-size: 13px;">No users found in source system.</span>';
    } else {
      containerEl.innerHTML = list
        .map((u) => {
          const duties = [];
          if (u.hasOperationalDuty) duties.push(`Op: ${u.operationalRoleName || u.operationalRole}`);
          if (u.hasAdminDuty) duties.push(`Admin: ${u.adminRoleName || u.adminRole || u.role}`);
          const checked = !u.isDisabled ? 'checked' : '';
          const statusNote = u.isDisabled ? ' <span class="badge badge-expense">Disabled</span>' : '';
          return `
            <label class="system-access-item" style="align-items: flex-start;">
              <input type="checkbox" name="migrateUserId" value="${u.id}" ${checked} />
              <span>
                <strong>${escapeHtml(u.displayName)}</strong>
                <span class="code muted">@${escapeHtml(u.username)}</span>${statusNote}
                <div class="muted" style="font-size: 11.5px;">${escapeHtml(duties.join(' · ') || u.role)}</div>
              </span>
            </label>
          `;
        })
        .join('');
    }
  } catch (err) {
    containerEl.innerHTML = `<span class="muted" style="font-size: 13px;">Could not load users: ${escapeHtml(err.message)}</span>`;
  }
  if (onAfterRender) onAfterRender();
}

function getSelectedMigrationUserIds(containerEl) {
  if (!containerEl) return [];
  return [...containerEl.querySelectorAll('input[name="migrateUserId"]:checked')].map((el) => Number(el.value));
}

function syncClonePasswordFieldVisibility() {
  const mode = els.cloneMode?.value || 'deidentified';
  const pwModeSel = document.getElementById('sys-clone-user-pw-mode');
  const pwWrap = document.getElementById('sys-clone-password-wrap');
  const pwLabel = document.getElementById('sys-clone-password-label');
  const disableCb = document.getElementById('sys-clone-disable-until-confirmed');
  const listEl = document.getElementById('sys-clone-users-list');
  const selectedIds = getSelectedMigrationUserIds(listEl);

  if (pwModeSel && mode === 'deidentified') {
    pwModeSel.value = 'temp_password_force_change';
  }
  const pwMode = pwModeSel?.value || 'preserve_force_change';
  const needsPassword =
    mode === 'deidentified' ||
    pwMode === 'temp_password_force_change' ||
    (mode === 'structure_only' && (selectedIds.length === 0 || Boolean(disableCb?.checked)));

  pwWrap?.classList.toggle('hidden', !needsPassword);
  if (els.clonePassword) els.clonePassword.required = needsPassword;
  if (pwLabel) {
    pwLabel.textContent =
      selectedIds.length === 0 && mode === 'structure_only'
        ? 'Initial System Admin (Admin Duty) Password (min 8 chars)'
        : 'Temporary Onboarding Password (min 8 chars — prompted to change on first sign-in)';
  }
}

document.getElementById('sys-clone-users-all')?.addEventListener('click', () => {
  document.querySelectorAll('#sys-clone-users-list input[name="migrateUserId"]').forEach((c) => { c.checked = true; });
  syncClonePasswordFieldVisibility();
});
document.getElementById('sys-clone-users-none')?.addEventListener('click', () => {
  document.querySelectorAll('#sys-clone-users-list input[name="migrateUserId"]').forEach((c) => { c.checked = false; });
  syncClonePasswordFieldVisibility();
});
document.getElementById('sys-clone-users-list')?.addEventListener('change', syncClonePasswordFieldVisibility);
document.getElementById('sys-clone-user-pw-mode')?.addEventListener('change', syncClonePasswordFieldVisibility);
document.getElementById('sys-clone-disable-until-confirmed')?.addEventListener('change', syncClonePasswordFieldVisibility);
els.cloneMode?.addEventListener('change', syncClonePasswordFieldVisibility);

els.cloneForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const sourceId = Number(els.cloneSourceId.value);
  if (!sourceId) return;
  const cloneMode = els.cloneMode.value;
  const selectedUserIds = getSelectedMigrationUserIds(document.getElementById('sys-clone-users-list'));
  const userPasswordMode = document.getElementById('sys-clone-user-pw-mode')?.value || 'preserve_force_change';
  const disableMigratedUntilConfirmed = Boolean(document.getElementById('sys-clone-disable-until-confirmed')?.checked);
  let confirmUnmaskedData = false;
  if (cloneMode === 'full_unmasked') {
    const src = allSystems.find((s) => Number(s.id) === sourceId);
    const sourceLabel = src
      ? `${src.name} (${(src.environment || 'prod').toUpperCase()})`
      : `System #${sourceId}`;
    const targetSummary = `${els.cloneName.value.trim() || 'Cloned System'} (${(els.cloneEnv.value || 'dev').toUpperCase()})`;
    confirmUnmaskedData = await confirmUnmaskedClone({ sourceLabel, targetSummary });
    if (!confirmUnmaskedData) return;
  }
  const reasonInput = window.prompt('Reason for this clone (10–500 characters):');
  if (reasonInput === null) return;
  const operationReason = reasonInput.trim();
  if (operationReason.length < 10 || operationReason.length > 500) {
    showFeedback('Enter a clone reason between 10 and 500 characters.', 'err');
    return;
  }
  els.cloneSubmit.disabled = true;
  els.cloneSubmit.textContent = 'Cloning…';
  const clonePipeVal = document.getElementById('sys-clone-pipeline-id')?.value || '';
  try {
    const data = await api(`/api/v1/catalog/systems/${sourceId}/clone`, {
      method: 'POST',
      body: JSON.stringify({
        name: els.cloneName.value.trim(),
        environment: els.cloneEnv.value,
        cloneMode,
        reason: operationReason,
        confirmUnmaskedData,
        selectedUserIds,
        userPasswordMode,
        disableMigratedUntilConfirmed,
        pipelineId: clonePipeVal ? Number(clonePipeVal) : undefined,
        devPassword: els.clonePassword.value,
      }),
    });
    allSystems = data.systems || allSystems;
    allPipelines = data.pipelines || allPipelines;
    renderSystemsTable();
    renderPipelinesPanel();
    els.cloneDialog.close();
    const s = data.deidentifySummary;
    const detail =
      cloneMode === 'full_unmasked'
        ? ' Full unmasked data copied (NOT de-identified; recorded in audit trail).'
        : s
          ? ` Scrubbed ${s.contactsScrubbed} contacts, ${s.usersScrubbed} users, stripped ${s.attachmentsStripped} attachments.`
          : ' Structure-only clone ready.';
    showFeedback(`Created "${data.system.name}" (${data.system.environment.toUpperCase()}).${detail}`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.cloneSubmit.disabled = false;
    els.cloneSubmit.textContent = 'Create Clone';
  }
});

let activePipeWizMode = 'from_prod';

function getSelectedPipelineTargetEnvs(sourceEnv) {
  const result = [];
  for (const key of ['dev', 'test', 'prod']) {
    if (key === sourceEnv) continue;
    const cb = document.getElementById(`pw-stage-${key}`);
    if (cb && cb.checked) result.push(key);
  }
  return result;
}

function resetStageCheckboxesForSource(sourceEnv) {
  for (const key of ['dev', 'test', 'prod']) {
    const wrap = document.getElementById(`pw-stage-${key}-wrap`);
    const cb = document.getElementById(`pw-stage-${key}`);
    if (wrap) wrap.classList.toggle('hidden', key === sourceEnv);
    if (cb) {
      if (key === sourceEnv) {
        cb.checked = false;
      } else if (key === 'prod') {
        // Do NOT create PROD automatically before DEV/TEST has been tested!
        cb.checked = false;
      } else {
        cb.checked = true;
      }
    }
  }
}

function syncFromExistingPipelineLabels() {
  const chosen = allSystems.find((s) => String(s.id) === String(els.pwProdSource?.value));
  const env = (chosen?.environment || 'prod').toLowerCase();
  const selectedTargets = getSelectedPipelineTargetEnvs(env);
  const selectedUpper = selectedTargets.map((e) => e.toUpperCase());
  const descEl = document.getElementById('pw-from-existing-desc');
  const cloneLabelEl = document.getElementById('pw-clone-mode-label');
  const passLabelEl = document.getElementById('pw-sandbox-pass-label');
  const passHintEl = document.getElementById('pw-sandbox-pass-hint');

  if (descEl) {
    if (!chosen) {
      descEl.innerHTML =
        '<div class="offset-row"><span class="muted">Select a starting system (DEV, TEST, or PROD) to preview the linked stages.</span></div>';
    } else {
      const rawBase =
        (els.pwFromProdName?.value || '').trim() ||
        chosen.name.replace(/\s*\((DEV|TEST|PROD)\)\s*$/i, '').trim() ||
        chosen.name;
      const stages = [
        { key: 'dev', label: 'DEV' },
        { key: 'test', label: 'TEST' },
        { key: 'prod', label: 'PROD' },
      ];
      descEl.innerHTML = stages
        .map((st, idx) => {
          const isExisting = st.key === env;
          const willCreate = selectedTargets.includes(st.key);
          const stageName = isExisting
            ? chosen.name
            : willCreate
              ? `${rawBase} (${st.label})`
              : 'Not created yet';
          const statusHtml = isExisting
            ? '<span class="badge badge-income">existing &mdash; kept as-is</span>'
            : willCreate
              ? '<span class="badge badge-asset">will be created</span>'
              : '<span class="badge badge-system">deferred until ready</span>';
          return `
            <div class="offset-row" ${idx > 0 ? 'style="margin-top: 6px;"' : ''}>
              <span><span class="env-pill env-${st.key}" style="margin-right: 6px;">${st.label}</span><strong>${escapeHtml(stageName)}</strong></span>
              ${statusHtml}
            </div>
          `;
        })
        .join('');
    }
  }
  const targetListLabel = selectedUpper.length ? selectedUpper.join(' & ') : 'new stage';
  if (cloneLabelEl) {
    cloneLabelEl.textContent = `How should ${targetListLabel} be seeded?`;
  }
  if (els.pwCloneMode && !els.pwCloneMode.dataset.userTouched) {
    els.pwCloneMode.value = env === 'prod' ? 'deidentified' : 'structure_only';
  }
  const cloneMode = els.pwCloneMode?.value || 'deidentified';
  const pwModeSel = document.getElementById('pw-user-pw-mode');
  const pwWrap = document.getElementById('pw-sandbox-pass-wrap');
  const disableCb = document.getElementById('pw-disable-until-confirmed');
  const selectedIds = getSelectedMigrationUserIds(document.getElementById('pw-users-list'));

  if (pwModeSel && cloneMode === 'deidentified') {
    pwModeSel.value = 'temp_password_force_change';
  }
  const userPwMode = pwModeSel?.value || 'preserve_force_change';
  const createsProd = selectedTargets.includes('prod');
  const needsPassword =
    selectedTargets.length > 0 &&
    (cloneMode === 'deidentified' ||
      userPwMode === 'temp_password_force_change' ||
      (cloneMode === 'structure_only' && (selectedIds.length === 0 || Boolean(disableCb?.checked))));

  pwWrap?.classList.toggle('hidden', !needsPassword);
  if (passLabelEl) {
    passLabelEl.textContent =
      cloneMode === 'structure_only' && selectedIds.length === 0
        ? `Initial System Admin (Admin Duty) Password for ${targetListLabel} (min 8 chars)`
        : `Temporary Onboarding Password for ${targetListLabel} (min 8 chars)`;
  }
  if (passHintEl) {
    passHintEl.innerHTML =
      cloneMode === 'structure_only' && selectedIds.length === 0
        ? `Creates an Admin-Duty-only <code>admin</code> account inside ${targetListLabel}. Sign in under <strong>Admin Duty</strong> to add Operational users.`
        : `Migrated users will be prompted to change this password on first sign-in.`;
  }
  if (els.pwSandboxPass) {
    els.pwSandboxPass.required = needsPassword;
    if (createsProd) {
      if (els.pwSandboxPass.value === 'dev-sandbox-pass') els.pwSandboxPass.value = '';
      els.pwSandboxPass.placeholder = 'Enter a strong password (min 8 chars)';
    } else {
      if (!els.pwSandboxPass.value) els.pwSandboxPass.value = 'dev-sandbox-pass';
      els.pwSandboxPass.placeholder = 'Sandbox password (min 8 chars)';
    }
  }
  if (els.pipeWizSubmit && activePipeWizMode === 'from_prod') {
    els.pipeWizSubmit.textContent = selectedUpper.length
      ? `Create ${selectedUpper.join(' & ')} & Link Pipeline`
      : 'Create Pipeline (No New Stages Yet)';
  }
}

function setPipelineWizardMode(mode) {
  activePipeWizMode = mode || 'from_prod';
  for (const btn of els.pipeWizModeBtns || []) {
    btn.classList.toggle('active', btn.dataset.pipeWizMode === activePipeWizMode);
  }
  els.pipeWizFromProd?.classList.toggle('hidden', activePipeWizMode !== 'from_prod');
  els.pipeWizFromScratch?.classList.toggle('hidden', activePipeWizMode !== 'from_scratch');
  els.pipeWizLinkExisting?.classList.toggle('hidden', activePipeWizMode !== 'link_existing');
  if (els.pipeWizSubmit) {
    if (activePipeWizMode === 'from_prod') {
      syncFromExistingPipelineLabels();
    } else if (activePipeWizMode === 'from_scratch') {
      const createProd = Boolean(document.getElementById('pw-scratch-create-prod')?.checked);
      els.pipeWizSubmit.textContent = createProd
        ? 'Create DEV, TEST & PROD Pipeline'
        : 'Create DEV & TEST Pipeline';
    } else {
      els.pipeWizSubmit.textContent = 'Link Selected Systems';
    }
  }
}

function openPipelineWizard({ mode = 'from_prod', prodSystemId = null } = {}) {
  if (!els.pipeWizDialog) return;
  const activeSystems = allSystems.filter((s) => !s.isArchived && !s.isTutorial);
  const sourceList = activeSystems;

  if (els.pwCloneMode) {
    delete els.pwCloneMode.dataset.userTouched;
  }

  if (els.pwProdSource) {
    els.pwProdSource.innerHTML = sourceList.length
      ? sourceList
          .map(
            (s) =>
              `<option value="${s.id}">${escapeHtml(s.name)} (${escapeHtml(s.currency || 'AUD')} · ${(s.environment || 'prod').toUpperCase()})</option>`
          )
          .join('')
      : '<option value="">No active bookkeeping systems yet</option>';
    if (prodSystemId && sourceList.some((s) => Number(s.id) === Number(prodSystemId))) {
      els.pwProdSource.value = String(prodSystemId);
    }
    const chosen = sourceList.find((s) => String(s.id) === String(els.pwProdSource.value));
    if (els.pwFromProdName) {
      els.pwFromProdName.value = chosen
        ? chosen.name.replace(/\s*\((DEV|TEST|PROD)\)\s*$/i, '').trim() || chosen.name
        : '';
    }
    resetStageCheckboxesForSource((chosen?.environment || 'prod').toLowerCase());
  }

  const effectiveMode = mode === 'from_prod' && !sourceList.length ? 'from_scratch' : mode;
  setPipelineWizardMode(effectiveMode);
  if (els.pwProdSource?.value) {
    loadMigrationUsersChecklist(
      els.pwProdSource.value,
      document.getElementById('pw-users-list'),
      syncFromExistingPipelineLabels
    );
  }
  els.pipeWizDialog.showModal();
}

document.getElementById('pw-users-select-all')?.addEventListener('click', () => {
  document.querySelectorAll('#pw-users-list input[name="migrateUserId"]').forEach((c) => { c.checked = true; });
  syncFromExistingPipelineLabels();
});
document.getElementById('pw-users-select-none')?.addEventListener('click', () => {
  document.querySelectorAll('#pw-users-list input[name="migrateUserId"]').forEach((c) => { c.checked = false; });
  syncFromExistingPipelineLabels();
});
document.getElementById('pw-users-list')?.addEventListener('change', syncFromExistingPipelineLabels);
document.getElementById('pw-user-pw-mode')?.addEventListener('change', syncFromExistingPipelineLabels);
document.getElementById('pw-disable-until-confirmed')?.addEventListener('change', syncFromExistingPipelineLabels);

els.pwFromProdName?.addEventListener('input', syncFromExistingPipelineLabels);
els.pwCloneMode?.addEventListener('change', () => {
  els.pwCloneMode.dataset.userTouched = '1';
  syncFromExistingPipelineLabels();
});

for (const key of ['dev', 'test', 'prod']) {
  document.getElementById(`pw-stage-${key}`)?.addEventListener('change', syncFromExistingPipelineLabels);
}

document.getElementById('pw-scratch-create-prod')?.addEventListener('change', (e) => {
  const showProd = Boolean(e.target.checked);
  document.getElementById('pw-scratch-prod-pass-wrap')?.classList.toggle('hidden', !showProd);
  if (els.pwScratchProdPass) els.pwScratchProdPass.required = showProd;
  if (els.pipeWizSubmit && activePipeWizMode === 'from_scratch') {
    els.pipeWizSubmit.textContent = showProd
      ? 'Create DEV, TEST & PROD Pipeline'
      : 'Create DEV & TEST Pipeline';
  }
});

els.pwProdSource?.addEventListener('change', () => {
  const chosen = allSystems.find((s) => String(s.id) === String(els.pwProdSource.value));
  if (chosen && els.pwFromProdName) {
    els.pwFromProdName.value =
      chosen.name.replace(/\s*\((DEV|TEST|PROD)\)\s*$/i, '').trim() || chosen.name;
  }
  resetStageCheckboxesForSource((chosen?.environment || 'prod').toLowerCase());
  loadMigrationUsersChecklist(
    els.pwProdSource.value,
    document.getElementById('pw-users-list'),
    syncFromExistingPipelineLabels
  );
  syncFromExistingPipelineLabels();
});

for (const btn of els.pipeWizModeBtns || []) {
  btn.addEventListener('click', () => setPipelineWizardMode(btn.dataset.pipeWizMode));
}

document.getElementById('pw-scratch-mononym')?.addEventListener('change', (e) => {
  const isMono = Boolean(e.target.checked);
  const givenLabel = document.getElementById('pw-scratch-given-label');
  if (givenLabel) givenLabel.textContent = isMono ? 'Name (Mononym)' : 'First / Given Name';
  document.getElementById('pw-scratch-middle-wrap')?.classList.toggle('hidden', isMono);
  document.getElementById('pw-scratch-family-wrap')?.classList.toggle('hidden', isMono);
  document.getElementById('pw-scratch-order-wrap')?.classList.toggle('hidden', isMono);
});

els.pipeOpenWizardBtn?.addEventListener('click', () => openPipelineWizard({ mode: 'from_prod' }));
els.pipeWizCancel?.addEventListener('click', () => els.pipeWizDialog?.close());
els.pipeWizCloseX?.addEventListener('click', () => els.pipeWizDialog?.close());

els.pipeWizForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!els.pipeWizSubmit) return;
  const origLabel = els.pipeWizSubmit.textContent;
  els.pipeWizSubmit.disabled = true;
  els.pipeWizSubmit.textContent = 'Setting up pipeline…';
  try {
    let data;
    if (activePipeWizMode === 'link_existing') {
      data = await api('/api/v1/catalog/pipelines', {
        method: 'POST',
        body: JSON.stringify({
          name: els.pipeName.value.trim(),
          devSystemId: els.pipeDev.value ? Number(els.pipeDev.value) : null,
          testSystemId: els.pipeTest.value ? Number(els.pipeTest.value) : null,
          prodSystemId: els.pipeProd.value ? Number(els.pipeProd.value) : null,
        }),
      });
    } else if (activePipeWizMode === 'from_scratch') {
      const createProd = Boolean(document.getElementById('pw-scratch-create-prod')?.checked);
      const isMononym = Boolean(document.getElementById('pw-scratch-mononym')?.checked);
      const breakGlassAdmin = {
        username: els.pwScratchAdminUser.value.trim(),
        email: (document.getElementById('pw-scratch-email')?.value || '').trim(),
        title: (document.getElementById('pw-scratch-title')?.value || '').trim(),
        givenName: (document.getElementById('pw-scratch-given')?.value || '').trim(),
        middleNames: isMononym ? '' : (document.getElementById('pw-scratch-middle')?.value || '').trim(),
        familyName: isMononym ? '' : (document.getElementById('pw-scratch-family')?.value || '').trim(),
        suffix: (document.getElementById('pw-scratch-suffix')?.value || '').trim(),
        isMononym,
        nameOrder: document.getElementById('pw-scratch-order')?.value || 'given_first',
        theme: document.getElementById('pw-scratch-theme')?.value || 'light',
        adminRole: 'admin',
      };
      if (!breakGlassAdmin.username) {
        throw new Error('Enter a named username for the Break-Glass Administrator (no shared accounts).');
      }
      if (!breakGlassAdmin.givenName && !breakGlassAdmin.familyName) {
        throw new Error('Enter the Break-Glass Administrator\'s name.');
      }
      data = await api('/api/v1/catalog/pipelines/provision', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'from_scratch',
          name: els.pwScratchName.value.trim(),
          currency: els.pwScratchCurrency.value,
          accountingMethod: els.pwScratchMethod.value,
          prodAdminUsername: breakGlassAdmin.username,
          breakGlassAdmin,
          createProd,
          prodAdminPassword: createProd ? els.pwScratchProdPass.value : '',
          sandboxPassword: els.pwScratchSandboxPass.value,
        }),
      });
    } else {
      const src = allSystems.find((s) => String(s.id) === String(els.pwProdSource.value));
      const srcEnvLower = (src?.environment || 'prod').toLowerCase();
      const targetEnvironments = getSelectedPipelineTargetEnvs(srcEnvLower);
      const cloneMode = els.pwCloneMode.value;
      const selectedUserIds = getSelectedMigrationUserIds(document.getElementById('pw-users-list'));
      const userPasswordMode = document.getElementById('pw-user-pw-mode')?.value || 'preserve_force_change';
      const disableMigratedUntilConfirmed = Boolean(document.getElementById('pw-disable-until-confirmed')?.checked);
      let confirmUnmaskedData = false;
      if (cloneMode === 'full_unmasked' && targetEnvironments.length > 0) {
        const srcEnv = srcEnvLower.toUpperCase();
        const sourceLabel = src ? `${src.name} (${srcEnv})` : 'Selected Source System';
        const targetSummary = `${els.pwFromProdName.value.trim() || src?.name || 'Pipeline'} (${targetEnvironments.map((x) => x.toUpperCase()).join(' & ')})`;
        confirmUnmaskedData = await confirmUnmaskedClone({ sourceLabel, targetSummary });
        if (!confirmUnmaskedData) {
          els.pipeWizSubmit.disabled = false;
          els.pipeWizSubmit.textContent = origLabel;
          return;
        }
      }
      data = await api('/api/v1/catalog/pipelines/provision', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'from_existing',
          sourceSystemId: Number(els.pwProdSource.value),
          prodSystemId: Number(els.pwProdSource.value),
          name: els.pwFromProdName.value.trim(),
          targetEnvironments,
          cloneMode,
          confirmUnmaskedData,
          selectedUserIds,
          userPasswordMode,
          disableMigratedUntilConfirmed,
          sandboxPassword: els.pwSandboxPass.value,
        }),
      });
    }
    allPipelines = data.pipelines || allPipelines;
    allSystems = data.systems || allSystems;
    els.pipeWizDialog.close();
    renderSystemsTable();
    renderPipelinesPanel();
    activateTab('pipelines');
    showFeedback(
      activePipeWizMode === 'link_existing'
        ? `Linked pipeline "${data.pipeline.name}".`
        : `Set up DEV → TEST → PROD pipeline "${data.pipeline.name}"!`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.pipeWizSubmit.disabled = false;
    els.pipeWizSubmit.textContent = origLabel;
  }
});

function openPackageCreateModal(preferredSystemId = null) {
  if (!els.pkgCreateDialog) return;
  const activeSystems = allSystems.filter((s) => !s.isArchived && !s.isTutorial);
  if (!activeSystems.length) {
    showFeedback('Create a bookkeeping system first before packaging configuration changes.', 'err');
    return;
  }
  renderPipelinesPanel();
  if (preferredSystemId && els.pkgSourceSystem) {
    els.pkgSourceSystem.value = String(preferredSystemId);
  }
  if (els.pkgVersion) {
    els.pkgVersion.value = `v1.${allPackages.length + 1}.0`;
  }
  if (els.pkgTitle) els.pkgTitle.value = '';
  if (els.pkgIncludeOb) els.pkgIncludeOb.checked = false;
  els.pkgCreateDialog.showModal();
  els.pkgTitle?.focus();
}

els.pkgOpenCreateBtn?.addEventListener('click', () => openPackageCreateModal());
els.pkgCreateCancel?.addEventListener('click', () => els.pkgCreateDialog?.close());
els.pkgCreateCloseX?.addEventListener('click', () => els.pkgCreateDialog?.close());

els.pipelinesList?.addEventListener('click', async (e) => {
  if (e.target.closest('button[data-open-pipe-wizard]')) {
    openPipelineWizard({ mode: 'from_prod' });
    return;
  }
  const createStageBtn = e.target.closest('button[data-pipe-create-stage]');
  if (createStageBtn && els.cloneDialog) {
    const targetEnv = createStageBtn.dataset.pipeCreateStage;
    const pipeId = createStageBtn.dataset.pipeId;
    const pipeName = createStageBtn.dataset.pipeName || '';
    const srcId = Number(createStageBtn.dataset.sourceId);
    const sys = allSystems.find((s) => Number(s.id) === srcId);
    if (sys) {
      els.cloneSourceId.value = String(sys.id);
      const clonePipeInput = document.getElementById('sys-clone-pipeline-id');
      if (clonePipeInput) clonePipeInput.value = String(pipeId || '');
      els.cloneSourceInfo.textContent = `Creating ${targetEnv.toUpperCase()} stage for pipeline "${pipeName}" from ${sys.name} (${(sys.environment || 'test').toUpperCase()})`;
      els.cloneEnv.value = targetEnv;
      els.cloneMode.value = targetEnv === 'prod' ? 'structure_only' : 'deidentified';
      els.cloneName.value = targetEnv === 'prod' ? `${pipeName} (PROD)` : `${pipeName} (${targetEnv.toUpperCase()})`;
      const cloneDisableCb = document.getElementById('sys-clone-disable-until-confirmed');
      if (cloneDisableCb) cloneDisableCb.checked = false;
      loadMigrationUsersChecklist(
        sys.id,
        document.getElementById('sys-clone-users-list'),
        syncClonePasswordFieldVisibility
      );
      els.cloneDialog.showModal();
    }
    return;
  }
  const pkgDevBtn = e.target.closest('button[data-pipe-package-dev]');
  if (pkgDevBtn) {
    openPackageCreateModal(Number(pkgDevBtn.dataset.pipePackageDev));
    return;
  }
  const delBtn = e.target.closest('button[data-delete-pipeline]');
  if (!delBtn) return;
  try {
    const data = await api(`/api/v1/catalog/pipelines/${delBtn.dataset.deletePipeline}`, {
      method: 'DELETE',
    });
    allPipelines = data.pipelines || allPipelines;
    allSystems = data.systems || allSystems;
    renderSystemsTable();
    renderPipelinesPanel();
    showFeedback('Pipeline removed (databases were not deleted).', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.pkgForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/v1/catalog/packages', {
      method: 'POST',
      body: JSON.stringify({
        sourceSystemId: Number(els.pkgSourceSystem.value),
        version: els.pkgVersion.value.trim(),
        title: els.pkgTitle.value.trim(),
        includeOpeningBalances: Boolean(els.pkgIncludeOb?.checked),
      }),
    });
    allPackages = data.changePackages || allPackages;
    els.pkgForm.reset();
    els.pkgCreateDialog?.close();
    renderPipelinesPanel();
    showFeedback(`Created signed release ${data.package.version} — ready to promote or back-sync!`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.pkgImportFile?.addEventListener('change', async () => {
  const file = els.pkgImportFile.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const data = await api('/api/v1/catalog/packages/import', {
      method: 'POST',
      body: JSON.stringify({ package: parsed }),
    });
    allPackages = data.changePackages || allPackages;
    renderPipelinesPanel();
    showFeedback(`Imported & verified Change Package ${data.package.version}.`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.pkgImportFile.value = '';
  }
});

async function loadDiffPreview(pkgId, targetSystemId) {
  if (!els.diffOutput || !pkgId || !targetSystemId) return;
  els.diffOutput.innerHTML = '<p class="muted">Computing dry-run diff…</p>';
  try {
    const data = await api(`/api/v1/catalog/packages/${pkgId}/diff?targetSystemId=${encodeURIComponent(targetSystemId)}`);
    const d = data.diff;
    const s = d.summary || {};
    const warnHtml = (d.warnings || []).length
      ? `<div class="tut-validation-box" style="margin: 10px 0;"><strong>Warnings:</strong><ul>${d.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
      : '';
    const renderList = (title, items) =>
      items && items.length
        ? `<div style="margin-top:8px;"><strong>${title} (${items.length}):</strong> <span class="code">${items.slice(0, 12).map(escapeHtml).join(', ')}${items.length > 12 ? ` +${items.length - 12} more` : ''}</span></div>`
        : '';
    els.diffOutput.innerHTML = `
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
        <span class="badge badge-income">+${s.added || 0} Added</span>
        <span class="badge badge-asset">~${s.modified || 0} Modified</span>
        <span class="badge badge-liability">${s.archived || 0} Archived</span>
      </div>
      ${warnHtml}
      ${renderList('Accounts Added', d.sections?.accounts?.added)}
      ${renderList('Accounts Modified', d.sections?.accounts?.modified)}
      ${renderList('Accounts Archived', d.sections?.accounts?.archived)}
      ${renderList('Tax Codes Added', d.sections?.taxCodes?.added)}
      ${renderList('Tax Codes Modified', d.sections?.taxCodes?.modified)}
      ${renderList('Roles Added', d.sections?.roles?.added)}
      ${renderList('Roles Modified', d.sections?.roles?.modified)}
      ${renderList('Departments Added', d.sections?.departments?.added)}
      ${renderList('Recurring Templates Added', d.sections?.recurringTemplates?.added)}
      <p class="muted" style="margin-top: 12px; font-size: 12.5px;">
        Promoting will automatically write a <code>.zip</code> backup of <strong>${escapeHtml(data.targetSystem.name)}</strong> before applying changes. Production transactions are never overwritten.
      </p>
    `;
  } catch (err) {
    els.diffOutput.innerHTML = `<p class="err">${escapeHtml(err.message)}</p>`;
  }
}

els.pkgTbody?.addEventListener('click', async (e) => {
  const verifyBtn = e.target.closest('button[data-pkg-verify]');
  if (verifyBtn) {
    try {
      const data = await api(`/api/v1/catalog/packages/${verifyBtn.dataset.pkgVerify}/verify-test`, {
        method: 'POST',
      });
      allPackages = data.changePackages || allPackages;
      renderPipelinesPanel();
      showFeedback(`Verified Change Package ${data.package.version} in TEST — ready for PROD promotion!`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const diffBtn = e.target.closest('button[data-pkg-diff]');
  if (diffBtn && els.diffDialog) {
    activeDiffPkgId = Number(diffBtn.dataset.pkgDiff);
    const pkg = allPackages.find((p) => Number(p.id) === activeDiffPkgId);
    const srcSys = pkg?.sourceSystemId
      ? allSystems.find((s) => Number(s.id) === Number(pkg.sourceSystemId))
      : null;
    const srcEnv = (srcSys?.environment || 'dev').toLowerCase();
    const ENV_RANK = { dev: 1, test: 2, prod: 3 };
    els.diffHeading.textContent = `Dry-Run Diff & Apply — ${pkg?.version || ''}`;
    const targets = allSystems.filter(
      (s) =>
        !s.isArchived &&
        !s.isTutorial &&
        (!srcSys || (Number(s.id) !== Number(srcSys.id) && (s.environment || 'prod').toLowerCase() !== srcEnv))
    );
    els.diffTarget.innerHTML = targets.length
      ? targets
          .map((s) => {
            const tEnv = (s.environment || 'prod').toLowerCase();
            const dirLabel =
              srcSys && ENV_RANK[tEnv] < ENV_RANK[srcEnv] ? 'Back-Sync' : 'Forward Promotion';
            return `<option value="${s.id}">[${tEnv.toUpperCase()}] ${escapeHtml(s.name)} (${dirLabel})</option>`;
          })
          .join('')
      : '<option value="">No eligible target systems</option>';
    const preferredEnv =
      diffBtn.dataset.preferredEnv || (pkg?.status === 'verified_test' ? 'prod' : 'test');
    const prefSys = targets.find((s) => (s.environment || 'prod').toLowerCase() === preferredEnv) || targets[0];
    if (prefSys) els.diffTarget.value = String(prefSys.id);
    els.diffDialog.showModal();
    if (els.diffTarget.value) {
      loadDiffPreview(activeDiffPkgId, Number(els.diffTarget.value));
    }
  }
});

els.diffTarget?.addEventListener('change', () => {
  if (activeDiffPkgId && els.diffTarget.value) {
    loadDiffPreview(activeDiffPkgId, Number(els.diffTarget.value));
  }
});
els.diffRefreshBtn?.addEventListener('click', () => {
  if (activeDiffPkgId && els.diffTarget.value) {
    loadDiffPreview(activeDiffPkgId, Number(els.diffTarget.value));
  }
});
els.diffClose?.addEventListener('click', () => els.diffDialog?.close());
els.diffCloseX?.addEventListener('click', () => els.diffDialog?.close());

els.diffPromoteBtn?.addEventListener('click', async () => {
  if (!activeDiffPkgId || !els.diffTarget?.value) return;
  els.diffPromoteBtn.disabled = true;
  els.diffPromoteBtn.textContent = 'Backing up & Promoting…';
  try {
    const data = await api(`/api/v1/catalog/packages/${activeDiffPkgId}/promote`, {
      method: 'POST',
      body: JSON.stringify({ targetSystemId: Number(els.diffTarget.value) }),
    });
    allPackages = data.changePackages || allPackages;
    allPromotions = data.promotionHistory || allPromotions;
    allSystems = data.systems || allSystems;
    renderSystemsTable();
    renderPipelinesPanel();
    els.diffDialog.close();
    showFeedback(
      `Promoted ${data.package.version} to "${data.targetSystem.name}" (${data.targetSystem.environment.toUpperCase()}). Auto-backup saved: ${data.backupFilename}`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.diffPromoteBtn.disabled = false;
    els.diffPromoteBtn.textContent = 'Auto-Backup & Promote';
  }
});



function toggleCatalogWorkspaceLock(isLocked) {
  const tabBar = document.querySelector('[aria-label="Catalog Administration Sections"]');
  if (tabBar) {
    tabBar.classList.toggle('hidden', isLocked);
  }
  for (const key of Object.keys(els.panels || {})) {
    const panel = els.panels[key];
    if (panel) {
      panel.classList.toggle('hidden', isLocked || key !== 'systems');
    }
  }
  if (els.forcedResetScreen) {
    els.forcedResetScreen.classList.toggle('hidden', !isLocked);
  }
  if (isLocked) {
    els.forcedCurPass?.focus();
  }
}

async function hydrateCatalogWorkspace(me) {
  toggleCatalogWorkspaceLock(false);
  const data = await api('/api/v1/catalog/systems');
  allSystems = data.systems || [];
  allPipelines = data.pipelines || [];
  allPackages = data.changePackages || [];
  allPromotions = data.promotionHistory || [];
  allAdmins = data.admins || [];
  catalogSettings = data.settings || me.systemSettings;

  renderSystemsTable();
  renderPipelinesPanel();
  renderAdminsTable();
  populateDefaultsForm();
}

els.forcedPasswordForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (els.forcedNewPass.value !== els.forcedConfirmPass.value) {
    showFeedback('New password and confirmation do not match.', 'err');
    return;
  }
  try {
    const res = await api('/api/v1/catalog/me/password', {
      method: 'POST',
      skipAuthRedirect: true,
      body: JSON.stringify({
        currentPassword: els.forcedCurPass.value,
        newPassword: els.forcedNewPass.value,
      }),
    });
    els.forcedPasswordForm.reset();
    catalogUser = res?.user ? { ...catalogUser, ...res.user, hasDefaultPassword: false } : { ...catalogUser, hasDefaultPassword: false };
    showFeedback('Catalog Administrator password updated.', 'ok');
    await hydrateCatalogWorkspace({ authenticated: true, mode: 'catalog', user: catalogUser, systemSettings: catalogSettings });
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/v1/auth/me');
    if (!me.authenticated || me.mode !== 'catalog') {
      window.location.replace('/?mode=systems');
      return;
    }
    catalogUser = me.user;
    els.userName.textContent = catalogUser.displayName || catalogUser.username;
    if (catalogUser.hasDefaultPassword) {
      toggleCatalogWorkspaceLock(true);
      els.pageView.classList.remove('hidden');
      return;
    }
    await hydrateCatalogWorkspace(me);
    els.pageView.classList.remove('hidden');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

// Close Manage ▾ menus when clicking outside or pressing Escape (and keep only one open at a time)
const manageModulesDialog = document.getElementById('sys-manage-modules-dialog');
const manageModulesForm = document.getElementById('sys-manage-modules-form');

function renderManageModulesInspection(inspection) {
  const guidEl = document.getElementById('manage-modules-erp-guid');
  const erpFileEl = document.getElementById('manage-modules-erp-db-file');
  const erpBadgeEl = document.getElementById('manage-modules-erp-db-badge');
  const tbody = document.getElementById('manage-modules-tbody');
  if (!tbody || !inspection) return;

  if (guidEl) guidEl.textContent = inspection.erpGuid ? `ERP GUID: ${inspection.erpGuid}` : '';
  if (erpFileEl) erpFileEl.textContent = inspection.erpDb?.filename || 'erps/<erp_guid>/erp.db';
  if (erpBadgeEl) {
    erpBadgeEl.textContent = inspection.erpDb?.provisioned
      ? `Provisioned · ${formatBytes(inspection.erpDb.sizeBytes)}`
      : 'Will initialize on open';
    erpBadgeEl.className = `badge ${inspection.erpDb?.provisioned ? 'badge-income' : 'badge-liability'}`;
  }

  tbody.innerHTML = (inspection.modules || [])
    .map((m) => {
      const isBooks = m.moduleType === 'books';
      const checked = isBooks || m.status === 'active';
      const statusPill = m.provisioned
        ? `<span class="badge badge-income">Provisioned &middot; ${escapeHtml(formatBytes(m.sizeBytes))}</span>`
        : `<span class="badge badge-liability">Not yet created</span>`;
      const actionCell = isBooks
        ? `<span class="muted" style="font-size:12px;">Mandatory Core</span>`
        : !m.provisioned
          ? `<button type="button" class="btn btn-ghost btn-sm" data-provision-module="${escapeHtml(m.moduleType)}">Create DB</button>`
          : `<span class="muted" style="font-size:12px;">Ready</span>`;
      return `<tr>
        <td style="text-align:center;">
          <input type="checkbox" ${isBooks ? 'checked disabled' : `name="catModKey" value="${escapeHtml(m.moduleType)}" ${checked ? 'checked' : ''}`} aria-label="Enable ${escapeHtml(m.displayName)}" />
        </td>
        <td>
          <strong>${escapeHtml(m.displayName)}</strong>
          <div class="code muted" style="font-size:11px;" title="${escapeHtml(m.moduleGuid)}">MOD:${escapeHtml(String(m.moduleGuid || '').slice(0, 8))}</div>
        </td>
        <td>
          <div class="code" style="font-size:12px;">${escapeHtml(m.dbFilename)}</div>
          <div style="margin-top:3px;">${statusPill}</div>
        </td>
        <td style="text-align:right;white-space:nowrap;">${actionCell}</td>
      </tr>`;
    })
    .join('');
}

async function openManageModulesModal(systemId) {
  const sys = allSystems.find((s) => Number(s.id) === Number(systemId));
  if (!sys || !manageModulesDialog) return;
  document.getElementById('manage-modules-system-id').value = String(sys.id);
  document.getElementById('manage-modules-system-name').textContent = sys.name;
  const fb = document.getElementById('manage-modules-feedback');
  if (fb) {
    fb.className = 'hidden';
    fb.textContent = '';
  }
  const tbody = document.getElementById('manage-modules-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="4" class="muted">Inspecting module databases&hellip;</td></tr>';
  manageModulesDialog.showModal();
  try {
    const inspection = await api(`/api/v1/catalog/systems/${sys.id}/modules`);
    renderManageModulesInspection(inspection);
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'toast toast-err';
    }
  }
}

document.getElementById('manage-modules-close-x')?.addEventListener('click', () => manageModulesDialog?.close());
document.getElementById('manage-modules-cancel')?.addEventListener('click', () => manageModulesDialog?.close());

document.getElementById('manage-modules-tbody')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-provision-module]');
  if (!btn) return;
  const sysId = Number(document.getElementById('manage-modules-system-id').value);
  const modType = btn.dataset.provisionModule;
  const fb = document.getElementById('manage-modules-feedback');
  btn.disabled = true;
  try {
    const data = await api(`/api/v1/catalog/systems/${sysId}/modules/provision`, {
      method: 'POST',
      body: JSON.stringify({ moduleTypes: [modType] }),
    });
    if (Array.isArray(data.systems)) {
      allSystems = data.systems;
      renderSystemsTable();
    }
    renderManageModulesInspection(data);
    if (fb) {
      fb.textContent = `Provisioned database for ${modType}.`;
      fb.className = 'toast toast-ok';
    }
  } catch (err) {
    btn.disabled = false;
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'toast toast-err';
    }
  }
});

document.getElementById('manage-modules-provision-all')?.addEventListener('click', async () => {
  const sysId = Number(document.getElementById('manage-modules-system-id').value);
  const checkedMods = [...manageModulesDialog.querySelectorAll('input[name="catModKey"]:checked')].map((cb) => cb.value);
  const fb = document.getElementById('manage-modules-feedback');
  try {
    await api(`/api/v1/catalog/systems/${sysId}/modules`, {
      method: 'PATCH',
      body: JSON.stringify({ enabledModules: checkedMods }),
    });
    const data = await api(`/api/v1/catalog/systems/${sysId}/modules/provision`, {
      method: 'POST',
      body: JSON.stringify({ moduleTypes: checkedMods }),
    });
    if (Array.isArray(data.systems)) {
      allSystems = data.systems;
      renderSystemsTable();
    }
    renderManageModulesInspection(data);
    if (fb) {
      fb.textContent = `Provisioned all ${checkedMods.length} enabled module databases.`;
      fb.className = 'toast toast-ok';
    }
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'toast toast-err';
    }
  }
});

manageModulesForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const sysId = Number(document.getElementById('manage-modules-system-id').value);
  const enabledModules = [...manageModulesDialog.querySelectorAll('input[name="catModKey"]:checked')].map((cb) => cb.value);
  try {
    const data = await api(`/api/v1/catalog/systems/${sysId}/modules`, {
      method: 'PATCH',
      body: JSON.stringify({ enabledModules }),
    });
    if (Array.isArray(data.systems)) {
      allSystems = data.systems;
    }
    renderSystemsTable();
    manageModulesDialog?.close();
    showFeedback(`Updated enabled modules for ${data.system?.name || 'ERP system'}.`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

let lastCatalogDiagnostics = null;
async function loadCatalogDiagnostics(reqId = '') {
  try {
    const qs = reqId ? `?requestId=${encodeURIComponent(reqId)}` : '';
    const data = await api(`/api/v1/catalog/diagnostics${qs}`);
    lastCatalogDiagnostics = data;
    const dbgEl = document.getElementById('cat-debug-logging-toggle');
    if (dbgEl) dbgEl.checked = Boolean(data.debugLogging);
    const tutLockEl = document.getElementById('cat-disable-tutorial-lockout-toggle');
    if (tutLockEl) tutLockEl.checked = Boolean(data.disableTutorialAccountLockout);
    const logging = data.logging || { destination: 'console', manager: 'foreground' };
    const destinationEl = document.getElementById('cat-diag-log-destination');
    const filesEl = document.getElementById('cat-diag-log-files');
    const commandRowEl = document.getElementById('cat-diag-log-command-row');
    const errPathEl = document.getElementById('cat-diag-err-path');
    const outPathEl = document.getElementById('cat-diag-out-path');
    const commandEl = document.getElementById('cat-diag-log-command');
    if (logging.destination === 'files') {
      if (destinationEl) destinationEl.textContent = `${logging.manager || 'Service'} file output`;
      if (filesEl) filesEl.hidden = false;
      if (commandRowEl) commandRowEl.hidden = true;
      if (errPathEl) errPathEl.textContent = logging.errorLog || 'Not reported';
      if (outPathEl) outPathEl.textContent = logging.outputLog || 'Not reported';
    } else if (logging.destination === 'journald') {
      if (destinationEl) destinationEl.textContent = `systemd journal (${logging.scope || 'system'})`;
      if (filesEl) filesEl.hidden = true;
      if (commandRowEl) commandRowEl.hidden = false;
      if (commandEl) commandEl.textContent = logging.command || 'journalctl -u entry.service -f';
    } else {
      if (destinationEl) destinationEl.textContent = 'Foreground process console (stdout/stderr)';
      if (filesEl) filesEl.hidden = true;
      if (commandRowEl) commandRowEl.hidden = true;
    }
    const gridEl = document.getElementById('cat-diag-modules-grid');
    if (gridEl) {
      gridEl.innerHTML = (data.modules || [])
        .map((m) => `<article class="stat-card"><strong>${escapeHtml(m.name)}</strong><div style="margin-top:6px;"><span class="badge badge-income">${escapeHtml(m.status)}</span></div></article>`)
        .join('');
    }
    const compatBadge = document.getElementById('cat-compat-badge');
    const compatTbody = document.getElementById('cat-compat-tbody');
    if (data.compatibility && compatTbody) {
      if (compatBadge) {
        const supportedUi = Array.isArray(data.compatibility.uiReleases) && data.compatibility.uiReleases.length
          ? ` · UI: ${data.compatibility.uiReleases.map((r) => `v${r.version} "${r.codename}"`).join(', ')}`
          : '';
        compatBadge.textContent = data.compatibility.compatible
          ? `All Compatible (App v${data.compatibility.appVersion}${supportedUi})`
          : 'Compatibility Issue Detected';
        compatBadge.className = `badge ${data.compatibility.compatible ? 'badge-income' : 'badge-expense'}`;
      }
      const fmtMap = (obj) =>
        Object.entries(obj || {})
          .map(([k, v]) => `${k}@${v}`)
          .join(', ') || '—';
      compatTbody.innerHTML = (data.compatibility.checks || [])
        .map(
          (c) => `<tr>
            <td><strong>${escapeHtml(c.displayName)}</strong></td>
            <td class="code">v${escapeHtml(c.moduleVersion)}</td>
            <td class="code">v${escapeHtml(c.dbSchemaVersion)} (min v${escapeHtml(c.minSupportedDbSchemaVersion)})</td>
            <td class="code" style="font-size:12px;">${escapeHtml(fmtMap(c.provides))}</td>
            <td class="code" style="font-size:12px;">${escapeHtml(fmtMap(c.requires))}</td>
            <td><span class="badge ${c.status === 'compatible' ? 'badge-income' : 'badge-expense'}">${escapeHtml(c.status)}</span></td>
          </tr>`
        )
        .join('');
    }
    const tbody = document.getElementById('cat-diag-errors-tbody');
    if (tbody) {
      const errs = data.recentErrors || [];
      tbody.innerHTML = errs.length
        ? errs
            .map((er) => `<tr><td>${escapeHtml(er.timestamp)}</td><td><span class="badge badge-liability">${escapeHtml(er.level || 'error')}</span></td><td><code>${escapeHtml(er.requestId)}</code></td><td>${escapeHtml(er.event || er.path)}</td><td>${escapeHtml(er.message)}</td></tr>`)
            .join('')
        : '<tr><td colspan="5" class="muted">No recent errors recorded.</td></tr>';
    }
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

document.querySelector('[data-cat-tab="diagnostics"]')?.addEventListener('click', () => loadCatalogDiagnostics());
document.getElementById('cat-diag-refresh-btn')?.addEventListener('click', () => loadCatalogDiagnostics(document.getElementById('cat-diag-reqid')?.value?.trim() || ''));
document.getElementById('cat-diag-filter-btn')?.addEventListener('click', () => loadCatalogDiagnostics(document.getElementById('cat-diag-reqid')?.value?.trim() || ''));
document.getElementById('cat-debug-save-btn')?.addEventListener('click', async () => {
  try {
    const debugLogging = Boolean(document.getElementById('cat-debug-logging-toggle')?.checked);
    const disableTutorialAccountLockout = Boolean(
      document.getElementById('cat-disable-tutorial-lockout-toggle')?.checked
    );
    await api('/api/v1/catalog/settings', {
      method: 'PATCH',
      body: JSON.stringify({ debugLogging, disableTutorialAccountLockout }),
    });
    showFeedback(
      `Saved platform settings (debug logging ${debugLogging ? 'enabled' : 'disabled'}, tutorial account locking ${disableTutorialAccountLockout ? 'disabled' : 'enabled'}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});
document.getElementById('cat-diag-copy-err')?.addEventListener('click', () => {
  navigator.clipboard?.writeText(document.getElementById('cat-diag-err-path')?.textContent || '').catch(() => {});
  showFeedback('Error log path copied.', 'ok');
});
document.getElementById('cat-diag-copy-out')?.addEventListener('click', () => {
  navigator.clipboard?.writeText(document.getElementById('cat-diag-out-path')?.textContent || '').catch(() => {});
  showFeedback('Output log path copied.', 'ok');
});
document.getElementById('cat-diag-copy-log-command')?.addEventListener('click', () => {
  navigator.clipboard?.writeText(document.getElementById('cat-diag-log-command')?.textContent || '').catch(() => {});
  showFeedback('Log command copied.', 'ok');
});
document.getElementById('cat-diag-export-btn')?.addEventListener('click', () => {
  if (!lastCatalogDiagnostics) return;
  const blob = new Blob([JSON.stringify(lastCatalogDiagnostics, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `entry-erp-catalog-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

document.addEventListener('click', (e) => {
  const insideMenu = e.target.closest('details.sys-manage-menu');
  for (const menu of document.querySelectorAll('details.sys-manage-menu[open]')) {
    if (menu !== insideMenu) menu.removeAttribute('open');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    for (const menu of document.querySelectorAll('details.sys-manage-menu[open]')) {
      menu.removeAttribute('open');
    }
  }
});

const editCatalogAdminDialog = document.getElementById('cat-edit-admin-dialog');
const editCatalogAdminForm = document.getElementById('cat-edit-admin-form');

function openEditCatalogAdminModal(admin) {
  if (!editCatalogAdminDialog || !admin) return;
  document.getElementById('cat-edit-admin-id').value = String(admin.id);
  document.getElementById('cat-edit-admin-username').value = admin.username || '';
  document.getElementById('cat-edit-admin-display').value = admin.displayName || '';
  document.getElementById('cat-edit-admin-password').value = '';
  const fb = document.getElementById('cat-edit-admin-feedback');
  if (fb) {
    fb.className = 'hidden';
    fb.textContent = '';
  }
  editCatalogAdminDialog.showModal();
}

document.getElementById('cat-edit-admin-close-x')?.addEventListener('click', () => editCatalogAdminDialog?.close());
document.getElementById('cat-edit-admin-cancel')?.addEventListener('click', () => editCatalogAdminDialog?.close());

editCatalogAdminForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(document.getElementById('cat-edit-admin-id').value);
  const username = document.getElementById('cat-edit-admin-username').value.trim();
  const displayName = document.getElementById('cat-edit-admin-display').value.trim();
  const password = document.getElementById('cat-edit-admin-password').value;
  const fb = document.getElementById('cat-edit-admin-feedback');
  const payload = { username, displayName };
  if (password) payload.password = password;
  try {
    const data = await api(`/api/v1/catalog/admins/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    allAdmins = data.admins || allAdmins;
    if (data.user && Number(data.user.id) === Number(catalogUser?.id)) {
      catalogUser = data.user;
      if (els.userName) els.userName.textContent = catalogUser.displayName || catalogUser.username;
    }
    renderAdminsTable();
    editCatalogAdminDialog?.close();
    showFeedback(`Updated Catalog Administrator "${data.admin?.username || username}".`, 'ok');
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'toast toast-err';
    }
  }
});

initA11y();
initTheme();
bootstrap();
