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
    admins: document.getElementById('panel-cat-admins'),
    defaults: document.getElementById('panel-cat-defaults'),
  },
  filterBtns: document.querySelectorAll('[data-sys-filter]'),
  searchInput: document.getElementById('sys-search-input'),
  countLabel: document.getElementById('sys-count-label'),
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
let statusFilter = 'all';
let searchQuery = '';
let feedbackTimer = null;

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

function showFeedback(message, type = 'ok') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
  els.feedback.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
      '<tr><td colspan="6" class="empty-state">No matching bookkeeping systems found.</td></tr>';
    return;
  }

  els.tbody.innerHTML = filtered
    .map((s) => {
      const fy =
        s.fiscalYearStart && s.fiscalYearEnd
          ? `${formatDateInZone(s.fiscalYearStart, catalogSettings)} – ${formatDateInZone(s.fiscalYearEnd, catalogSettings)}`
          : '—';
      const statusBadge = s.isArchived
        ? '<span class="badge badge-liability">Archived</span>'
        : '<span class="badge badge-income">Active</span>';
      const tutTag = s.isTutorial
        ? ' <span class="badge badge-equity">Tutorial</span>'
        : '';
      const entryCount = Number(s.entryCount || 0);
      const userCount = Number(s.userCount || 0);
      const cannotArchive = !s.isArchived && activeCount <= 1;
      const cannotDelete = totalCount <= 1 || (!s.isArchived && activeCount <= 1);

      const tutToggleBtn = `<button type="button" class="btn btn-ghost btn-sm" data-toggle-tutorial="${s.id}" data-next-tutorial="${s.isTutorial ? 'false' : 'true'}" title="${s.isTutorial ? 'Unmark as Tutorial System' : 'Mark as Tutorial System'}">${s.isTutorial ? 'Unmark Tutorial' : 'Mark Tutorial'}</button>`;
      const backupLink = `<a href="/api/catalog/systems/${s.id}/backup" class="btn btn-ghost btn-sm" title="Download full .zip backup (SQLite DB + attachments)">Backup (.zip)</a>`;
      const archiveBtn = s.isArchived
        ? `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${s.id}" data-next-archived="false">Restore</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${s.id}" data-next-archived="true" ${cannotArchive ? 'disabled title="At least one active system is required"' : ''}>Archive</button>`;
      const deleteBtn = `<button type="button" class="btn-danger-sm" data-delete-system="${s.id}" data-system-name="${escapeHtml(s.name)}" data-db-file="${escapeHtml(s.dbFilename)}" data-entry-count="${entryCount}" ${cannotDelete ? 'disabled title="At least one active system must remain"' : ''}>Delete</button>`;

      return `
        <tr class="${s.isArchived ? 'row-disabled' : ''}">
          <td>
            <strong>${escapeHtml(s.name)}</strong>${tutTag}
            <div class="user-cell-username">${userCount} user${userCount === 1 ? '' : 's'} · ${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'}</div>
          </td>
          <td>
            <div class="code">${escapeHtml(s.dbFilename)}</div>
            <div class="user-cell-username">${escapeHtml(formatBytes(s.dbSizeBytes))}</div>
          </td>
          <td>
            <span class="code">${escapeHtml(s.currency || 'AUD')}</span>
            <span class="muted">· ${escapeHtml(s.accountingMethod || 'accrual')}</span>
          </td>
          <td class="code">${escapeHtml(fy)}</td>
          <td>${statusBadge}</td>
          <td class="num">
            <div class="row-actions">${tutToggleBtn}${backupLink}${archiveBtn}${deleteBtn}</div>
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
          <td class="num">${toggleBtn}</td>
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

els.tbody?.addEventListener('click', async (e) => {
  const tutBtn = e.target.closest('button[data-toggle-tutorial]');
  if (tutBtn) {
    const id = Number(tutBtn.dataset.toggleTutorial);
    const nextTutorial = tutBtn.dataset.nextTutorial === 'true';
    try {
      const data = await api(`/api/catalog/systems/${id}/tutorial`, {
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
      const data = await api(`/api/catalog/systems/${id}/archive`, {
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
    const msg = `Permanently delete bookkeeping system "${name}" and remove its SQLite database file (${dbFile}, ${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'})? This cannot be undone. (Tip: click Backup or Archive first!)`;
    if (!window.confirm(msg)) return;
    try {
      const data = await api(`/api/catalog/systems/${id}`, { method: 'DELETE' });
      allSystems = data.systems || allSystems.filter((s) => Number(s.id) !== id);
      renderSystemsTable();
      showFeedback(`Deleted "${name}" and removed ${dbFile}.`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

els.createAdminForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/catalog/admins', {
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
  const btn = e.target.closest('button[data-toggle-admin]');
  if (!btn) return;
  const id = Number(btn.dataset.toggleAdmin);
  const nextDisabled = btn.dataset.nextDisabled === 'true';
  try {
    const data = await api(`/api/catalog/admins/${id}`, {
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
    await api('/api/catalog/me/password', {
      method: 'POST',
      skipAuthRedirect: true,
      body: JSON.stringify({
        currentPassword: els.curPass.value,
        newPassword: els.newPass.value,
      }),
    });
    els.passwordForm.reset();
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
    const data = await api('/api/catalog/settings', {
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

els.restoreTarget?.addEventListener('change', () => {
  els.restoreNameWrap?.classList.toggle('hidden', Boolean(els.restoreTarget.value));
});

els.restoreForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = els.restoreFile?.files?.[0];
  if (!file) {
    showFeedback('Select a .zip backup file to restore.', 'err');
    return;
  }
  const overwriteId = els.restoreTarget?.value || '';
  const nameOverride = els.restoreName?.value.trim() || '';
  if (overwriteId) {
    const targetSys = allSystems.find((s) => String(s.id) === String(overwriteId));
    const confirmed = window.confirm(
      `Overwrite "${targetSys?.name || 'selected system'}" with "${file.name}"?\n\nA safety .pre-restore.bak copy of its current database will be kept on disk.`
    );
    if (!confirmed) return;
  }

  const params = new URLSearchParams();
  if (overwriteId) params.set('overwriteSystemId', overwriteId);
  else if (nameOverride) params.set('name', nameOverride);

  if (els.restoreBtn) {
    els.restoreBtn.disabled = true;
    els.restoreBtn.textContent = 'Restoring...';
  }
  try {
    const buf = await file.arrayBuffer();
    const url = `/api/catalog/systems/restore${params.toString() ? `?${params.toString()}` : ''}`;
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/zip' },
      body: buf,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Restore failed (${res.status})`);
    }
    allSystems = data.systems || allSystems;
    els.restoreForm.reset();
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
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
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

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated || me.mode !== 'catalog') {
      window.location.replace('/?mode=systems');
      return;
    }
    catalogUser = me.user;
    els.userName.textContent = catalogUser.displayName || catalogUser.username;

    const data = await api('/api/catalog/systems');
    allSystems = data.systems || [];
    allAdmins = data.admins || [];
    catalogSettings = data.settings || me.systemSettings;

    renderSystemsTable();
    renderAdminsTable();
    populateDefaultsForm();
    els.pageView.classList.remove('hidden');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

initA11y();
initTheme();
bootstrap();
