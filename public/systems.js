import { formatDateInZone } from '/time.js';

const els = {
  pageView: document.getElementById('systems-page-view'),
  userName: document.getElementById('sys-user-name'),
  userRole: document.getElementById('sys-user-role'),
  usersLink: document.getElementById('sys-users-link'),
  logoutBtn: document.getElementById('sys-logout-btn'),
  feedback: document.getElementById('sys-feedback'),
  forbiddenCard: document.getElementById('sys-forbidden-card'),
  adminCard: document.getElementById('sys-admin-card'),
  newBtn: document.getElementById('sys-new-btn'),
  filterBtns: document.querySelectorAll('[data-sys-filter]'),
  searchInput: document.getElementById('sys-search-input'),
  countLabel: document.getElementById('sys-count-label'),
  tbody: document.getElementById('sys-table-tbody'),
};

let currentUser = null;
let allLedgers = [];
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

function hasPerm(perm) {
  return Array.isArray(currentUser?.permissions) && currentUser.permissions.includes(perm);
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
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.replace('/?mode=systems');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function renderSystemsTable() {
  const canDelete = hasPerm('systems.delete');
  const activeCount = allLedgers.filter((l) => !l.isArchived).length;
  const totalCount = allLedgers.length;

  const filtered = allLedgers.filter((l) => {
    if (statusFilter === 'active' && l.isArchived) return false;
    if (statusFilter === 'archived' && !l.isArchived) return false;
    if (searchQuery) {
      const hay = `${l.name} ${l.currency} ${l.accountingMethod}`.toLowerCase();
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
    .map((l) => {
      const fy =
        l.fiscalYearStart && l.fiscalYearEnd
          ? `${formatDateInZone(l.fiscalYearStart, currentUser)} – ${formatDateInZone(l.fiscalYearEnd, currentUser)}`
          : '—';
      const statusBadge = l.isArchived
        ? '<span class="badge badge-liability">Archived</span>'
        : '<span class="badge badge-income">Active</span>';
      const entryCount = Number(l.entryCount || 0);
      const cannotArchive = !l.isArchived && activeCount <= 1;
      const cannotDelete = totalCount <= 1 || (!l.isArchived && activeCount <= 1);

      const openBtn = l.isArchived
        ? ''
        : `<a href="/?ledgerId=${l.id}" class="btn btn-ghost btn-sm">Open</a>`;
      const archiveBtn = canDelete
        ? l.isArchived
          ? `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${l.id}" data-next-archived="false">Restore</button>`
          : `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${l.id}" data-next-archived="true" ${cannotArchive ? 'disabled title="At least one active system is required"' : ''}>Archive</button>`
        : '';
      const deleteBtn = canDelete
        ? `<button type="button" class="btn-danger-sm" data-delete-system="${l.id}" data-system-name="${escapeHtml(l.name)}" data-entry-count="${entryCount}" ${cannotDelete ? 'disabled title="At least one active system must remain"' : ''}>Delete</button>`
        : '';

      return `
        <tr class="${l.isArchived ? 'row-disabled' : ''}">
          <td>
            <strong>${escapeHtml(l.name)}</strong>
            <div class="user-cell-username">${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'}</div>
          </td>
          <td class="code">${escapeHtml(l.currency || 'AUD')}</td>
          <td>${escapeHtml(l.accountingMethod || 'accrual')}</td>
          <td class="code">${escapeHtml(fy)}</td>
          <td>${statusBadge}</td>
          <td class="num">
            <div class="row-actions">${openBtn}${archiveBtn}${deleteBtn}</div>
          </td>
        </tr>
      `;
    })
    .join('');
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
  const archiveBtn = e.target.closest('button[data-archive-system]');
  if (archiveBtn) {
    const id = Number(archiveBtn.dataset.archiveSystem);
    const nextArchived = archiveBtn.dataset.nextArchived === 'true';
    try {
      const data = await api(`/api/ledgers/${id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ isArchived: nextArchived }),
      });
      allLedgers = data.ledgers || allLedgers;
      renderSystemsTable();
      showFeedback(
        nextArchived
          ? `Archived "${data.ledger.name}". It is now hidden from login and system switchers.`
          : `Restored "${data.ledger.name}".`,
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
    const entryCount = Number(delBtn.dataset.entryCount || 0);
    const msg =
      entryCount > 0
        ? `Permanently delete bookkeeping system "${name}" and all ${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'}? This cannot be undone. (Tip: use Archive to hide it without losing history.)`
        : `Permanently delete bookkeeping system "${name}"? This cannot be undone.`;
    if (!window.confirm(msg)) return;
    try {
      const data = await api(`/api/ledgers/${id}`, { method: 'DELETE' });
      allLedgers = data.allLedgers || allLedgers.filter((l) => Number(l.id) !== id);
      renderSystemsTable();
      showFeedback(`Deleted bookkeeping system "${name}".`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

els.logoutBtn?.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated) {
      window.location.replace('/?mode=systems');
      return;
    }
    currentUser = me.user;
    els.userName.textContent = currentUser.formattedName || currentUser.displayName || currentUser.username;
    els.userRole.textContent = currentUser.roleName || currentUser.role;
    els.usersLink?.classList.toggle('hidden', !hasPerm('users.manage'));
    els.newBtn?.classList.toggle('hidden', !hasPerm('systems.create'));

    const canAdminSystems =
      hasPerm('settings.system') || hasPerm('systems.create') || hasPerm('systems.delete');

    if (!canAdminSystems) {
      els.forbiddenCard.classList.remove('hidden');
      els.adminCard.classList.add('hidden');
    } else {
      const data = await api('/api/ledgers?all=1');
      allLedgers = data.ledgers || [];
      els.adminCard.classList.remove('hidden');
      renderSystemsTable();
    }

    els.pageView.classList.remove('hidden');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

bootstrap();
