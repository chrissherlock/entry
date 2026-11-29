let currentUser = null;
let users = [];

const els = {
  pageView: document.getElementById('users-page-view'),
  userName: document.getElementById('user-name'),
  logoutBtn: document.getElementById('logout-btn'),
  feedback: document.getElementById('users-feedback'),
  createUserForm: document.getElementById('create-user-form'),
  editUserCard: document.getElementById('edit-user-card'),
  editUserForm: document.getElementById('edit-user-form'),
  editUserTitle: document.getElementById('edit-user-title'),
  editUserId: document.getElementById('edit-user-id'),
  editUserUsername: document.getElementById('edit-user-username'),
  editUserDisplay: document.getElementById('edit-user-display'),
  editUserPassword: document.getElementById('edit-user-password'),
  editUserRole: document.getElementById('edit-user-role'),
  cancelEditUserBtn: document.getElementById('cancel-edit-user'),
  usersTbody: document.getElementById('users-tbody'),
};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(isoLike) {
  if (!isoLike) return '—';
  return String(isoLike).slice(0, 10);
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

function renderUsersTable() {
  const selfId = currentUser?.id;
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
          <td>${statusBadge}</td>
          <td class="code">${escapeHtml(formatDate(u.createdAt))}</td>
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

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated || me.user?.role !== 'admin') {
      window.location.replace('/');
      return;
    }
    currentUser = me.user;
    els.userName.textContent = currentUser.displayName || currentUser.username;

    const data = await api('/api/users');
    users = data.users || [];
    renderUsersTable();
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
  };

  try {
    const data = await api('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    users = data.users;
    els.createUserForm.reset();
    renderUsersTable();
    showFeedback(`Created user "${data.user.displayName}" (${data.user.role}).`, 'ok');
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
      renderUsersTable();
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
    if (data.currentUser) {
      currentUser = data.currentUser;
      els.userName.textContent = currentUser.displayName || currentUser.username;
    }
    if (currentUser?.role !== 'admin') {
      window.location.replace('/');
      return;
    }
    closeEditForm();
    renderUsersTable();
    showFeedback(`Updated "${data.user.displayName}".`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

bootstrap();
