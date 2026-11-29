import {
  buildTimezoneOptionsHtml,
  formatDateTimeInZone,
  getBrowserTimezone,
} from '/time.js';

let currentUser = null;
let users = [];
let auditLogs = [];
let auditFilter = '';

const ACTION_META = {
  'user.create': { label: 'User Created', badge: 'income' },
  'user.update': { label: 'User Updated', badge: 'asset' },
  'user.disable': { label: 'User Disabled', badge: 'expense' },
  'user.enable': { label: 'User Enabled', badge: 'income' },
  'system.create': { label: 'System Created', badge: 'equity' },
  'system.delete': { label: 'System Deleted', badge: 'liability' },
};

const els = {
  pageView: document.getElementById('users-page-view'),
  userName: document.getElementById('user-name'),
  userTz: document.getElementById('user-tz'),
  logoutBtn: document.getElementById('logout-btn'),
  feedback: document.getElementById('users-feedback'),
  createUserForm: document.getElementById('create-user-form'),
  newUserTimezone: document.getElementById('new-user-timezone'),
  editUserCard: document.getElementById('edit-user-card'),
  editUserForm: document.getElementById('edit-user-form'),
  editUserTitle: document.getElementById('edit-user-title'),
  editUserId: document.getElementById('edit-user-id'),
  editUserUsername: document.getElementById('edit-user-username'),
  editUserDisplay: document.getElementById('edit-user-display'),
  editUserPassword: document.getElementById('edit-user-password'),
  editUserRole: document.getElementById('edit-user-role'),
  editUserTimezone: document.getElementById('edit-user-timezone'),
  cancelEditUserBtn: document.getElementById('cancel-edit-user'),
  usersTbody: document.getElementById('users-tbody'),
  auditTzLabel: document.getElementById('audit-tz-label'),
  auditFilterBtns: document.querySelectorAll('[data-audit-filter]'),
  refreshAuditBtn: document.getElementById('refresh-audit-btn'),
  auditTbody: document.getElementById('audit-tbody'),
};

function userTimezone() {
  return currentUser?.timezone || 'UTC';
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let feedbackTimer = null;
function showFeedback(message, type = 'ok') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    els.feedback.classList.add('hidden');
  }, 5000);
}

function hideFeedback() {
  els.feedback.classList.add('hidden');
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) {
    window.location.replace('/');
    throw new Error(data.error || 'Access denied.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function closeEditForm() {
  els.editUserForm.reset();
  els.editUserCard.classList.add('hidden');
}

function renderHeaderUser() {
  const tz = userTimezone();
  els.userName.textContent = currentUser.displayName || currentUser.username;
  els.userTz.textContent = tz;
  els.auditTzLabel.textContent = tz;
}

function renderUsersTable() {
  const selfId = currentUser?.id;
  const tz = userTimezone();
  els.usersTbody.innerHTML = users
    .map((u) => {
      const isSelf = u.id === selfId;
      const selfTag = isSelf ? '<span class="badge badge-system">You</span>' : '';
      const roleBadge =
        u.role === 'admin'
          ? '<span class="badge badge-equity">Admin</span>'
          : '<span class="badge badge-asset">User</span>';
      const statusBadge = u.isDisabled
        ? '<span class="badge badge-expense">Disabled</span>'
        : '<span class="badge badge-income">Active</span>';
      const toggleBtn = u.isDisabled
        ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-user="${u.id}" data-next-disabled="false">Enable</button>`
        : `<button type="button" class="btn-danger-sm" data-toggle-user="${u.id}" data-next-disabled="true" ${isSelf ? 'disabled title="You cannot disable your own account"' : ''}>Disable</button>`;

      return `
        <tr class="${u.isDisabled ? 'row-disabled' : ''}">
          <td>
            <div class="user-cell-name">${escapeHtml(u.displayName)}${selfTag}</div>
            <div class="user-cell-username">${escapeHtml(u.username)}</div>
          </td>
          <td>${roleBadge}</td>
          <td class="code">${escapeHtml(u.timezone || 'UTC')}</td>
          <td>${statusBadge}</td>
          <td class="code" title="UTC: ${escapeHtml(u.createdAt)}">
            ${escapeHtml(formatDateTimeInZone(u.createdAt, currentUser))}
          </td>
          <td class="num">
            <div class="row-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-edit-user="${u.id}">Edit</button>
              ${toggleBtn}
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function summarizeAuditDetails(action, details = {}) {
  if (!details || typeof details !== 'object') return '—';
  const parts = [];

  if (action === 'user.create') {
    if (details.role) parts.push(`role: ${details.role}`);
    if (details.timezone) parts.push(`timezone: ${details.timezone}`);
    return parts.join('; ') || 'Account created';
  }

  if (action === 'system.create') return 'Created bookkeeping system';
  if (action === 'system.delete') return 'Deleted bookkeeping system';

  if (details.username) {
    parts.push(`username: ${details.username.from} → ${details.username.to}`);
  }
  if (details.displayName) {
    parts.push(`name: ${details.displayName.from} → ${details.displayName.to}`);
  }
  if (details.role) {
    parts.push(`role: ${details.role.from} → ${details.role.to}`);
  }
  if (details.timezone) {
    parts.push(`timezone: ${details.timezone.from} → ${details.timezone.to}`);
  }
  if (details.isDisabled) {
    parts.push(details.isDisabled.to ? 'status: Active → Disabled (sessions revoked)' : 'status: Disabled → Active');
  }
  if (details.passwordChanged) {
    parts.push('password reset');
  }

  return parts.length ? parts.join('; ') : '—';
}

function renderAuditTrail() {
  const tz = userTimezone();
  const visible = auditFilter
    ? auditLogs.filter((l) => l.targetType === auditFilter)
    : auditLogs;

  if (!visible.length) {
    els.auditTbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty-state">No audit events recorded yet.</td>
      </tr>
    `;
    return;
  }

  els.auditTbody.innerHTML = visible
    .map((log) => {
      const meta = ACTION_META[log.action] || { label: log.action, badge: 'system' };
      const summary = summarizeAuditDetails(log.action, log.details);
      const actorTz = log.actorTimezone || 'UTC';
      const actorTzName = log.actorTzName ? ` · ${log.actorTzName}` : '';
      const actorLocal = (log.createdAtLocal || log.createdAt).replace('T', ' ');
      const tooltip = `UTC: ${log.createdAt}\nActor local: ${log.createdAtLocal || log.createdAt} (${actorTz}${actorTzName})`;

      return `
        <tr>
          <td title="${escapeHtml(tooltip)}">
            <div class="code">${escapeHtml(formatDateTimeInZone(log.createdAt, currentUser))}</div>
            <div class="user-cell-username">
              Actor: ${escapeHtml(actorLocal)} (${escapeHtml(actorTz)}${escapeHtml(actorTzName)})
            </div>
          </td>
          <td><strong>${escapeHtml(log.actorUsername)}</strong></td>
          <td><span class="badge badge-${meta.badge}">${escapeHtml(meta.label)}</span></td>
          <td>${escapeHtml(log.targetLabel || log.targetId || '—')}</td>
          <td class="audit-details">${escapeHtml(summary)}</td>
        </tr>
      `;
    })
    .join('');
}

async function refreshAuditLogs() {
  const data = await api('/api/audit-logs?limit=100');
  auditLogs = data.logs || [];
  renderAuditTrail();
}

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated || me.user?.role !== 'admin') {
      window.location.replace('/');
      return;
    }
    currentUser = me.user;
    renderHeaderUser();

    els.newUserTimezone.innerHTML = buildTimezoneOptionsHtml(getBrowserTimezone());
    els.editUserTimezone.innerHTML = buildTimezoneOptionsHtml('UTC');

    const [usersData, auditData] = await Promise.all([
      api('/api/users'),
      api('/api/audit-logs?limit=100'),
    ]);
    users = usersData.users || [];
    auditLogs = auditData.logs || [];
    renderUsersTable();
    renderAuditTrail();
    els.pageView.classList.remove('hidden');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

els.logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/');
  }
});

els.cancelEditUserBtn.addEventListener('click', closeEditForm);

els.createUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const fd = new FormData(els.createUserForm);
  const payload = {
    username: String(fd.get('username') || '').trim(),
    displayName: String(fd.get('displayName') || '').trim(),
    password: String(fd.get('password') || ''),
    role: String(fd.get('role') || 'user'),
    timezone: String(fd.get('timezone') || 'UTC'),
  };

  try {
    const data = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;
    els.createUserForm.reset();
    els.newUserTimezone.value = getBrowserTimezone();
    renderUsersTable();
    renderAuditTrail();
    showFeedback(
      `Created user "${data.user.displayName}" (${data.user.role}, ${data.user.timezone}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.usersTbody.addEventListener('click', async (e) => {
  const editBtn = e.target.closest('button[data-edit-user]');
  if (editBtn) {
    const id = Number(editBtn.dataset.editUser);
    const target = users.find((u) => u.id === id);
    if (!target) return;
    hideFeedback();
    els.editUserTitle.textContent = `Edit ${target.displayName}`;
    els.editUserId.value = String(target.id);
    els.editUserUsername.value = target.username;
    els.editUserDisplay.value = target.displayName;
    els.editUserRole.value = target.role;
    els.editUserTimezone.innerHTML = buildTimezoneOptionsHtml(target.timezone || 'UTC');
    els.editUserPassword.value = '';
    els.editUserCard.classList.remove('hidden');
    els.editUserCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    els.editUserDisplay.focus();
    return;
  }

  const toggleBtn = e.target.closest('button[data-toggle-user]');
  if (toggleBtn) {
    hideFeedback();
    const id = Number(toggleBtn.dataset.toggleUser);
    const nextDisabled = toggleBtn.dataset.nextDisabled === 'true';
    try {
      const data = await api(`/api/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isDisabled: nextDisabled }),
      });
      users = data.users;
      if (data.auditLogs) auditLogs = data.auditLogs;
      renderUsersTable();
      renderAuditTrail();
      showFeedback(
        nextDisabled
          ? `Disabled "${data.user.displayName}" and revoked active sessions.`
          : `Re-enabled "${data.user.displayName}".`,
        'ok'
      );
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

els.editUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const id = Number(els.editUserId.value);
  const payload = {
    username: els.editUserUsername.value.trim(),
    displayName: els.editUserDisplay.value.trim(),
    role: els.editUserRole.value,
    timezone: els.editUserTimezone.value,
  };
  if (els.editUserPassword.value) {
    payload.password = els.editUserPassword.value;
  }

  try {
    const data = await api(`/api/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;
    if (data.currentUser) {
      currentUser = data.currentUser;
      renderHeaderUser();
    }
    if (currentUser?.role !== 'admin') {
      window.location.replace('/');
      return;
    }
    closeEditForm();
    renderUsersTable();
    renderAuditTrail();
    showFeedback(`Updated "${data.user.displayName}".`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

for (const btn of els.auditFilterBtns) {
  btn.addEventListener('click', () => {
    auditFilter = btn.dataset.auditFilter || '';
    for (const b of els.auditFilterBtns) {
      b.classList.toggle('active', b === btn);
    }
    renderAuditTrail();
  });
}

els.refreshAuditBtn.addEventListener('click', () => {
  refreshAuditLogs().catch((err) => showFeedback(err.message, 'err'));
});

bootstrap();
