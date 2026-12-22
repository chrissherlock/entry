/**
 * Native v2 Users & Per-Module Grants Manager (Admin Duty Only)
 * (`packages/shared-ui/v2-users-manager.js`)
 *
 * Microsoft 365 / Entra-style top command bar with row selection, inline
 * New User drawer, and inline Per-Module Roles & Grants editor right inside
 * `/v2/#settings:people` — never redirects back to the classic v1 Settings UI.
 */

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

const MODULE_ORDER = Object.freeze([
  { key: 'books', label: 'Everyday Ledger (Entry.Books)' },
  { key: 'treasury', label: 'Bank & Cash (Entry.Treasury)' },
  { key: 'payables', label: 'Bills to Pay (Entry.Payables)' },
  { key: 'receivables', label: 'Invoices & Income (Entry.Receivables)' },
  { key: 'payroll', label: 'Payroll (Entry.Pay)' },
  { key: 'stock', label: 'Inventory (Entry.Stock)' },
  { key: 'assets', label: 'Assets (Entry.Assets)' },
  { key: 'leases', label: 'Leases (Entry.Lease)' },
  { key: 'loans', label: 'Loans (Entry.Loan)' },
  { key: 'tax', label: 'Tax & BAS (Entry.Tax)' },
  { key: 'projects', label: 'Projects (Entry.Projects)' },
  { key: 'investments', label: 'Investments (Entry.Investments)' },
]);

const ROLE_OPTIONS = Object.freeze([
  { value: 'none', label: 'No Access' },
  { value: 'viewer', label: 'Viewer (Read-Only)' },
  { value: 'operator', label: 'Operator (Maker)' },
  { value: 'approver', label: 'Approver (Checker)' },
  { value: 'owner', label: 'Owner (Full)' },
]);

export async function renderV2UsersManager(container, capPayload, { onChanged } = {}) {
  if (!container) return;

  let users = [];
  let selectedUserId = null;
  let filterText = '';
  let loadError = '';
  let statusMsg = '';
  let statusIsErr = false;
  let activePanel = null; // null | 'new-user' | 'edit-profile' | 'reset-password' | 'edit-grants'
  let editingGrants = null;
  let busy = false;

  const currentUserId = Number(capPayload?.user?.id || 0);

  async function loadUsers() {
    loadError = '';
    const data = await fetchJson('/api/v1/users');
    if (!data || !Array.isArray(data.users)) {
      loadError = 'Could not load the users directory. Make sure you are signed in under Admin Duty.';
      return;
    }
    users = data.users;
    if (selectedUserId && !users.some((u) => Number(u.id) === Number(selectedUserId))) {
      selectedUserId = null;
    }
  }

  async function openGrantsPanel(userId) {
    const user = users.find((u) => Number(u.id) === Number(userId));
    if (!user) return;
    selectedUserId = user.id;
    activePanel = 'edit-grants';
    editingGrants = null;
    statusMsg = '';
    statusIsErr = false;
    render();
    const data = await fetchJson(`/api/v1/erp/users/${encodeURIComponent(user.id)}/grants`);
    editingGrants = data?.grants || { isErpAdmin: Boolean(user.hasAdminDuty), modules: {} };
    render();
  }

  function render() {
    if (loadError) {
      container.innerHTML = `<section class="v2-card" id="v2-users-directory">
        <div class="entry-control-evidence entry-control-evidence--danger">${esc(loadError)}</div>
      </section>`;
      return;
    }

    const q = filterText.trim().toLowerCase();
    const filtered = users.filter((u) => {
      if (!q) return true;
      const hay = `${u.formattedName || ''} ${u.fullName || ''} ${u.username || ''} ${u.email || ''}`.toLowerCase();
      return hay.includes(q);
    });

    const selectedUser = users.find((u) => Number(u.id) === Number(selectedUserId)) || null;
    const isSelfSelected = selectedUser && Number(selectedUser.id) === currentUserId;

    let drawerHtml = '';
    if (activePanel === 'new-user') {
      drawerHtml = `<form id="v2-new-user-form" class="v2-card" style="margin-bottom:16px;border-color:var(--ux-accent);">
        <div class="v2-card-header" style="margin-bottom:12px;">
          <div>
            <h3>Create New User</h3>
            <p class="v2-muted">Add an operational team member, bookkeeper, or co-owner to this system.</p>
          </div>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-close-panel-btn">Cancel</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Username</span>
            <input type="text" name="username" required autocomplete="off" class="v2-input" placeholder="e.g. alex" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Given Name</span>
            <input type="text" name="givenName" required class="v2-input" placeholder="Alex" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Family Name</span>
            <input type="text" name="familyName" required class="v2-input" placeholder="Taylor" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Email (optional)</span>
            <input type="email" name="email" class="v2-input" placeholder="alex@example.com" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Operational Role</span>
            <select name="role" class="v2-input">
              <option value="operator">Operator (Maker)</option>
              <option value="approver">Approver (Checker)</option>
              <option value="viewer">Viewer (Read-Only)</option>
              <option value="owner">Owner (Co-Owner / Full)</option>
            </select>
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Operator Password</span>
            <input type="password" name="password" required autocomplete="new-password" class="v2-input" placeholder="Set initial password" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Admin Duty Password (optional)</span>
            <input type="password" name="adminPassword" autocomplete="new-password" class="v2-input" placeholder="Leave blank for Operator-only" />
          </label>
        </div>
        <div class="v2-wb-actions">
          <button type="submit" class="v2-btn v2-btn--primary" ${busy ? 'disabled' : ''}>${busy ? 'Creating…' : 'Create User'}</button>
        </div>
      </form>`;
    } else if (activePanel === 'edit-profile' && selectedUser) {
      const curRole = String(selectedUser.role || 'operator').toLowerCase();
      drawerHtml = `<form id="v2-edit-profile-form" class="v2-card" style="margin-bottom:16px;border-color:var(--ux-accent);">
        <div class="v2-card-header" style="margin-bottom:12px;">
          <div>
            <h3>Edit User Profile — ${esc(selectedUser.formattedName || selectedUser.username)}</h3>
            <p class="v2-muted">Update display name, email, and default operational role for @${esc(selectedUser.username)}.</p>
          </div>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-close-panel-btn">Cancel</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Given Name</span>
            <input type="text" name="givenName" required class="v2-input" value="${esc(selectedUser.givenName || '')}" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Family Name</span>
            <input type="text" name="familyName" required class="v2-input" value="${esc(selectedUser.familyName || '')}" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Email</span>
            <input type="email" name="email" class="v2-input" value="${esc(selectedUser.email || '')}" placeholder="user@example.com" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Default Operational Role</span>
            <select name="role" class="v2-input">
              <option value="viewer" ${curRole === 'viewer' ? 'selected' : ''}>Viewer (Read-Only)</option>
              <option value="operator" ${curRole === 'operator' ? 'selected' : ''}>Operator (Maker)</option>
              <option value="approver" ${curRole === 'approver' ? 'selected' : ''}>Approver (Checker)</option>
              <option value="owner" ${curRole === 'owner' ? 'selected' : ''}>Owner (Co-Owner / Full)</option>
            </select>
          </label>
        </div>
        <div class="v2-wb-actions">
          <button type="submit" class="v2-btn v2-btn--primary" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save Profile'}</button>
        </div>
      </form>`;
    } else if (activePanel === 'reset-password' && selectedUser) {
      drawerHtml = `<form id="v2-reset-pw-form" class="v2-card" style="margin-bottom:16px;border-color:var(--ux-accent);">
        <div class="v2-card-header" style="margin-bottom:12px;">
          <div>
            <h3>Reset Passwords — ${esc(selectedUser.formattedName || selectedUser.username)}</h3>
            <p class="v2-muted">Set a new Operator password, Admin Duty password, or both for @${esc(selectedUser.username)}. Leave a field blank to keep it unchanged.</p>
          </div>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-close-panel-btn">Cancel</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">New Operator Password</span>
            <input type="password" name="password" autocomplete="new-password" class="v2-input" placeholder="Leave blank to keep current" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">New Admin Duty Password</span>
            <input type="password" name="adminPassword" autocomplete="new-password" class="v2-input" placeholder="Leave blank to keep current" />
          </label>
        </div>
        <div class="v2-wb-actions">
          <button type="submit" class="v2-btn v2-btn--primary" ${busy ? 'disabled' : ''}>${busy ? 'Updating…' : 'Update Passwords'}</button>
        </div>
      </form>`;
    } else if (activePanel === 'edit-grants' && selectedUser) {
      const modRows = editingGrants
        ? MODULE_ORDER.map((m) => {
            const currentRole = String(editingGrants.modules?.[m.key]?.operationalRole || 'none').toLowerCase();
            return `<tr>
              <td><strong>${esc(m.label)}</strong></td>
              <td>
                <select class="v2-input" data-grant-module="${esc(m.key)}" aria-label="${esc(m.label)} role" style="max-width:240px;">
                  ${ROLE_OPTIONS.map(
                    (opt) => `<option value="${esc(opt.value)}" ${currentRole === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                  ).join('')}
                </select>
              </td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="2" class="v2-muted">Loading module grants…</td></tr>';

      drawerHtml = `<form id="v2-edit-grants-form" class="v2-card" style="margin-bottom:16px;border-color:var(--ux-accent);">
        <div class="v2-card-header" style="margin-bottom:12px;">
          <div>
            <h3>Roles &amp; Grants — ${esc(selectedUser.formattedName || selectedUser.username)}</h3>
            <p class="v2-muted">Choose each workspace’s operational role for @${esc(selectedUser.username)}. Saving immediately re-checks Separation of Duties.</p>
          </div>
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-close-panel-btn">Close</button>
        </div>
        <div class="v2-table-wrap" style="margin-bottom:14px;">
          <table class="v2-table">
            <thead>
              <tr>
                <th scope="col">Workspace</th>
                <th scope="col">Operational Role</th>
              </tr>
            </thead>
            <tbody>${modRows}</tbody>
          </table>
        </div>
        <div id="v2-grants-live-preview" class="entry-control-evidence" style="margin-bottom:14px;" aria-live="polite">
          <strong>Live Preview (Before Saving):</strong> <span class="v2-muted">Calculating effective permissions and Separation of Duties warnings&hellip;</span>
        </div>
        <div class="v2-wb-actions">
          <button type="submit" class="v2-btn v2-btn--primary" ${busy || !editingGrants ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save Roles & Grants'}</button>
        </div>
      </form>`;
    }

    const cmdBtnStyle = (disabled) =>
      `display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:6px 10px;border:none;border-radius:6px;background:transparent;color:var(--ux-text-primary);font-size:var(--text-sm);font-weight:600;white-space:nowrap;cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.4' : '1'};`;

    container.innerHTML = `<section id="v2-users-directory" aria-labelledby="v2-users-heading">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <h2 id="v2-users-heading" style="margin:0;display:inline-flex;align-items:center;gap:8px;">
            Users &amp; Grants Directory
            <span class="entry-status-pill entry-status-pill--draft" style="font-weight:600;">${esc(users.length)} ${users.length === 1 ? 'User' : 'Users'}</span>
          </h2>
          <p class="v2-muted" style="margin:4px 0 0;">Click a user row to select them, then choose an action from the command bar.</p>
        </div>
      </div>
      ${
        statusMsg
          ? `<div class="entry-control-evidence ${statusIsErr ? 'entry-control-evidence--danger' : ''}" role="status" style="margin-bottom:12px;">${esc(statusMsg)}</div>`
          : ''
      }
      <div role="toolbar" aria-label="User actions" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:6px 10px;margin-bottom:14px;border:1px solid var(--ux-border);border-radius:8px;background:var(--ux-surface-subtle);">
        <div style="display:flex;align-items:center;gap:2px;flex-wrap:wrap;">
          <button type="button" id="v2-cmd-new-user" style="display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:6px 12px;border:none;border-radius:6px;background:var(--ux-accent-bg);color:var(--ux-accent-fg);font-size:var(--text-sm);font-weight:600;white-space:nowrap;cursor:pointer;">+ New User</button>
          <span aria-hidden="true" style="width:1px;height:20px;background:var(--ux-border-strong);margin:0 6px;"></span>
          <button type="button" id="v2-cmd-edit-profile" ${!selectedUser ? 'disabled' : ''} style="${cmdBtnStyle(!selectedUser)}">Edit Profile</button>
          <button type="button" id="v2-cmd-edit-grants" ${!selectedUser ? 'disabled' : ''} style="${cmdBtnStyle(!selectedUser)}">Roles &amp; Grants</button>
          <button type="button" id="v2-cmd-reset-pw" ${!selectedUser ? 'disabled' : ''} style="${cmdBtnStyle(!selectedUser)}">Reset Password</button>
          <button type="button" id="v2-cmd-toggle-active" ${!selectedUser || isSelfSelected ? 'disabled' : ''} style="${cmdBtnStyle(!selectedUser || isSelfSelected)}">${
            selectedUser && selectedUser.isActive === false ? 'Enable User' : 'Disable User'
          }</button>
        </div>
        <input type="search" id="v2-users-search" class="v2-input" value="${esc(filterText)}" placeholder="Search users…" aria-label="Search users" style="max-width:220px;min-height:36px;padding:6px 10px;background:var(--ux-surface);" />
      </div>
      ${drawerHtml}
      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col" style="width:40px;"><span class="v2-sr-only">Select</span></th>
              <th scope="col">User</th>
              <th scope="col">Duties</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            ${
              filtered.length
                ? filtered
                    .map((u) => {
                      const isSel = Number(u.id) === Number(selectedUserId);
                      const isMe = Number(u.id) === currentUserId;
                      const isActive = u.isActive !== false && u.is_active !== 0;
                      const hasOp = u.hasOperationalDuty !== false;
                      const hasAdm = Boolean(u.hasAdminDuty || u.adminRole || u.role === 'admin');
                      return `<tr data-user-row="${esc(u.id)}" style="cursor:pointer;${isSel ? 'background:var(--ux-surface-subtle);' : ''}">
                        <td>
                          <input type="radio" name="v2-user-select" value="${esc(u.id)}" ${isSel ? 'checked' : ''} aria-label="Select ${esc(u.formattedName || u.username)}" style="min-width:18px;min-height:18px;cursor:pointer;" />
                        </td>
                        <td>
                          <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <strong>${esc(u.formattedName || u.fullName || u.username)}</strong>
                            ${isMe ? '<span class="entry-status-pill entry-status-pill--draft">You</span>' : ''}
                          </div>
                          <div class="v2-muted" style="font-size:var(--text-xs);margin-top:2px;">@${esc(u.username)}${u.email ? ` · ${esc(u.email)}` : ''}</div>
                        </td>
                        <td>
                          <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            ${hasOp ? `<span class="entry-status-pill entry-status-pill--posted">Operator (${esc(u.role || 'viewer')})</span>` : ''}
                            ${hasAdm ? '<span class="entry-status-pill entry-status-pill--awaiting">Admin Duty</span>' : ''}
                          </div>
                        </td>
                        <td>
                          <span class="entry-status-pill ${isActive ? 'entry-status-pill--posted' : 'entry-status-pill--failed'}">${isActive ? 'Active' : 'Disabled'}</span>
                        </td>
                      </tr>`;
                    })
                    .join('')
                : '<tr><td colspan="4" class="v2-muted">No matching users found.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </section>`;

    container.querySelectorAll('tr[data-user-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target && e.target.tagName === 'INPUT') return;
        const uid = Number(row.getAttribute('data-user-row'));
        if (!uid || uid === Number(selectedUserId)) return;
        selectedUserId = uid;
        if (activePanel === 'edit-grants') {
          openGrantsPanel(selectedUserId);
        } else {
          render();
        }
      });
    });

    container.querySelectorAll('input[name="v2-user-select"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        selectedUserId = Number(radio.value);
        if (activePanel === 'edit-grants') {
          openGrantsPanel(selectedUserId);
        } else {
          render();
        }
      });
    });

    document.getElementById('v2-users-search')?.addEventListener('input', (e) => {
      filterText = e.target.value || '';
      render();
      const input = document.getElementById('v2-users-search');
      if (input) {
        input.focus();
        input.setSelectionRange(filterText.length, filterText.length);
      }
    });

    document.getElementById('v2-cmd-new-user')?.addEventListener('click', () => {
      activePanel = activePanel === 'new-user' ? null : 'new-user';
      statusMsg = '';
      statusIsErr = false;
      render();
    });

    document.getElementById('v2-cmd-edit-profile')?.addEventListener('click', () => {
      if (!selectedUser) return;
      activePanel = activePanel === 'edit-profile' ? null : 'edit-profile';
      statusMsg = '';
      statusIsErr = false;
      render();
    });

    document.getElementById('v2-cmd-reset-pw')?.addEventListener('click', () => {
      if (!selectedUser) return;
      activePanel = activePanel === 'reset-password' ? null : 'reset-password';
      statusMsg = '';
      statusIsErr = false;
      render();
    });

    document.getElementById('v2-cmd-edit-grants')?.addEventListener('click', () => {
      if (selectedUser) openGrantsPanel(selectedUser.id);
    });

    document.getElementById('v2-close-panel-btn')?.addEventListener('click', () => {
      activePanel = null;
      render();
    });

    document.getElementById('v2-cmd-toggle-active')?.addEventListener('click', async () => {
      if (!selectedUser || isSelfSelected) return;
      const nextActive = selectedUser.isActive === false;
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const res = await fetch(`/api/v1/users/${encodeURIComponent(selectedUser.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({ isActive: nextActive }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Failed (HTTP ${res.status})`);
        statusMsg = `${selectedUser.formattedName || selectedUser.username} is now ${nextActive ? 'Active' : 'Disabled'}.`;
        await loadUsers();
        if (typeof onChanged === 'function') await onChanged();
      } catch (err) {
        statusIsErr = true;
        statusMsg = err.message || 'Unable to update user status.';
      } finally {
        busy = false;
        render();
      }
    });

    document.getElementById('v2-new-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const adminPassword = String(fd.get('adminPassword') || '');
        const res = await fetch('/api/v1/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            username: String(fd.get('username') || '').trim(),
            givenName: String(fd.get('givenName') || '').trim(),
            familyName: String(fd.get('familyName') || '').trim(),
            email: String(fd.get('email') || '').trim() || undefined,
            role: String(fd.get('role') || 'operator'),
            password: String(fd.get('password') || ''),
            ...(adminPassword ? { hasAdminDuty: true, adminRole: 'admin', adminPassword } : {}),
            allAppsAccess: true,
            allSystemsAccess: true,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not create user (HTTP ${res.status}).`);
        activePanel = null;
        statusMsg = `Created user @${body.user?.username || fd.get('username')}.`;
        await loadUsers();
        if (body.user?.id) selectedUserId = body.user.id;
        if (typeof onChanged === 'function') await onChanged();
      } catch (err) {
        statusIsErr = true;
        statusMsg = err.message || 'Could not create user.';
      } finally {
        busy = false;
        render();
      }
    });

    document.getElementById('v2-edit-profile-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!selectedUser) return;
      const fd = new FormData(e.target);
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const res = await fetch(`/api/v1/users/${encodeURIComponent(selectedUser.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            givenName: String(fd.get('givenName') || '').trim(),
            familyName: String(fd.get('familyName') || '').trim(),
            email: String(fd.get('email') || '').trim(),
            role: String(fd.get('role') || 'operator'),
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not update profile (HTTP ${res.status}).`);
        activePanel = null;
        statusMsg = `Updated profile for @${selectedUser.username}.`;
        await loadUsers();
        if (typeof onChanged === 'function') await onChanged();
      } catch (err) {
        statusIsErr = true;
        statusMsg = err.message || 'Could not update user profile.';
      } finally {
        busy = false;
        render();
      }
    });

    document.getElementById('v2-reset-pw-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!selectedUser) return;
      const fd = new FormData(e.target);
      const password = String(fd.get('password') || '');
      const adminPassword = String(fd.get('adminPassword') || '');
      if (!password && !adminPassword) {
        statusIsErr = true;
        statusMsg = 'Enter at least one new password to update.';
        render();
        return;
      }
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const payload = {};
        if (password) payload.password = password;
        if (adminPassword) {
          payload.adminPassword = adminPassword;
          payload.hasAdminDuty = true;
        }
        const res = await fetch(`/api/v1/users/${encodeURIComponent(selectedUser.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not reset password (HTTP ${res.status}).`);
        activePanel = null;
        statusMsg = `Updated password for @${selectedUser.username}.`;
        await loadUsers();
      } catch (err) {
        statusIsErr = true;
        statusMsg = err.message || 'Could not reset password.';
      } finally {
        busy = false;
        render();
      }
    });

    const previewMount = document.getElementById('v2-grants-live-preview');
    const refreshLivePreview = async () => {
      if (!previewMount || !editingGrants) return;
      const draftModules = { ...(editingGrants.modules || {}) };
      container.querySelectorAll('[data-grant-module]').forEach((sel) => {
        const modKey = sel.getAttribute('data-grant-module');
        const prev = draftModules[modKey] || {};
        draftModules[modKey] = {
          operationalRole: sel.value,
          domainRole: prev.domainRole || '',
          isModuleAdmin: Boolean(prev.isModuleAdmin),
        };
      });
      try {
        const res = await fetch('/api/v1/erp/permission-tree/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            isErpAdmin: Boolean(editingGrants.isErpAdmin),
            moduleGrants: draftModules,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const tree = data?.tree;
        if (!tree) return;
        const s = tree.summary || { directCount: 0, inheritedCount: 0, effectiveCount: 0, conflictEdgeCount: 0 };
        const govLabel =
          tree.governanceMode === 'SINGLE_OWNER'
            ? 'Single Owner'
            : tree.governanceMode === 'TWO_PARTY_FOUR_EYES'
              ? 'Two-Party (Four-Eyes)'
              : 'Business (Maker / Checker)';

        const uniqueConflictReasons = [];
        const seen = new Set();
        const inheritedItems = [];
        for (const mod of tree.modules || []) {
          for (const resNode of mod.resources || []) {
            for (const cap of resNode.capabilities || []) {
              if (cap.grantState === 'inherited') {
                inheritedItems.push(`${mod.label}: ${cap.label}`);
              }
              for (const c of cap.conflicts || []) {
                const k = `${c.severity}|${c.reason}`;
                if (!seen.has(k)) {
                  seen.add(k);
                  uniqueConflictReasons.push(c);
                }
              }
            }
          }
        }

        const hasBlocking = uniqueConflictReasons.some((c) => c.severity === 'BLOCKING');
        previewMount.className = `entry-control-evidence ${hasBlocking ? 'entry-control-evidence--warning' : ''}`;
        previewMount.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <strong>Live Preview (Before Saving) &middot; ${esc(govLabel)}</strong>
            <span style="font-size:var(--text-xs);display:inline-flex;gap:6px;flex-wrap:wrap;">
              <span class="v2-ptree-badge v2-ptree-badge--direct">${esc(s.directCount)} direct</span>
              <span class="v2-ptree-badge v2-ptree-badge--inherited">${esc(s.inheritedCount)} auto-included</span>
              <span class="v2-ptree-badge ${uniqueConflictReasons.length ? 'v2-ptree-badge--conflict' : ''}">${
                uniqueConflictReasons.length === 0
                  ? '0 SoD warnings'
                  : `&#9888; ${esc(uniqueConflictReasons.length)} ${hasBlocking ? 'blocking' : 'advisory'} ${uniqueConflictReasons.length === 1 ? 'warning' : 'warnings'}`
              }</span>
            </span>
          </div>
          ${
            uniqueConflictReasons.length > 0
              ? `<ul style="margin:6px 0 6px;padding-left:18px;font-size:var(--text-xs);">
                  ${uniqueConflictReasons
                    .slice(0, 4)
                    .map((c) => `<li style="margin-bottom:3px;">${esc(c.reason)}</li>`)
                    .join('')}
                  ${uniqueConflictReasons.length > 4 ? `<li class="v2-muted">&hellip;and ${esc(uniqueConflictReasons.length - 4)} more warnings</li>` : ''}
                </ul>`
              : '<p class="v2-muted" style="margin:4px 0 0;font-size:var(--text-xs);">No Separation of Duties conflicts with these role selections.</p>'
          }
          ${
            inheritedItems.length > 0
              ? `<details style="margin-top:6px;">
                  <summary style="cursor:pointer;font-size:var(--text-xs);font-weight:600;">View ${esc(inheritedItems.length)} auto-included dropdown/lookup permissions</summary>
                  <ul style="margin:6px 0 0;padding-left:18px;font-size:var(--text-xs);">
                    ${inheritedItems.map((item) => `<li>${esc(item)}</li>`).join('')}
                  </ul>
                </details>`
              : ''
          }
        `;
      } catch {
        previewMount.innerHTML = '<strong>Live Preview:</strong> <span class="v2-muted">Preview will update after saving.</span>';
      }
    };

    if (previewMount && editingGrants) {
      container.querySelectorAll('[data-grant-module]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const modKey = sel.getAttribute('data-grant-module');
          if (!editingGrants.modules) editingGrants.modules = {};
          const prev = editingGrants.modules[modKey] || {};
          editingGrants.modules[modKey] = {
            operationalRole: sel.value,
            domainRole: prev.domainRole || '',
            isModuleAdmin: Boolean(prev.isModuleAdmin),
          };
          refreshLivePreview();
        });
      });
      refreshLivePreview();
    }

    document.getElementById('v2-edit-grants-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!selectedUser || !editingGrants) return;
      const modules = { ...(editingGrants.modules || {}) };
      container.querySelectorAll('[data-grant-module]').forEach((sel) => {
        const modKey = sel.getAttribute('data-grant-module');
        const prev = modules[modKey] || {};
        modules[modKey] = {
          operationalRole: sel.value,
          domainRole: prev.domainRole || '',
          isModuleAdmin: Boolean(prev.isModuleAdmin),
        };
      });
      busy = true;
      statusMsg = '';
      statusIsErr = false;
      render();
      try {
        const res = await fetch(`/api/v1/erp/users/${encodeURIComponent(selectedUser.id)}/grants`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            isErpAdmin: editingGrants.isErpAdmin,
            modules,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not save grants (HTTP ${res.status}).`);
        activePanel = null;
        statusMsg = `Saved workspace roles for ${selectedUser.formattedName || selectedUser.username}.`;
        await loadUsers();
        if (typeof onChanged === 'function') await onChanged();
      } catch (err) {
        statusIsErr = true;
        statusMsg = err.message || 'Could not save grants.';
      } finally {
        busy = false;
        render();
      }
    });
  }

  // Expose quick trigger so Fixer Wizard / Effective Access buttons stay in /v2/
  container._openNewUser = () => {
    activePanel = 'new-user';
    statusMsg = '';
    statusIsErr = false;
    render();
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  container._focusUsers = () => {
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  await loadUsers();
  render();
}
