/**
 * Shared Entry.ERP Portal & Navigation Chrome (packages/shared-ui/erp-shell.js).
 *
 * Provides:
 * - `mountErpNav({ activeAppKey, targetId })`: shared top navigation bar across
 *   Entry.Lease, Entry.Loan, Entry.Stock, and Entry.Pay with app switcher,
 *   active user/system/role badge, Users & Roles link, and Sign In / Sign Out.
 * - Automatic portal initialization on `/erp` (`#erp-apps-grid`), annotating
 *   each app with the current user's entitlement (`allowed: true | false`).
 */
import { initTheme } from '/theme.js';

initTheme();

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

export async function mountErpNav({ activeAppKey = '', targetId = 'erp-nav-root' } = {}) {
  const host = document.getElementById(targetId);
  if (!host) return;

  const { me, apps } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);
  const user = me.user || null;
  const canManageUsers =
    isAuth &&
    (user.hasAdminDuty ||
      user.role === 'admin' ||
      (Array.isArray(user.permissions) && user.permissions.includes('users.manage')));

  const visibleApps = apps.filter((a) => !isAuth || a.allowed !== false || a.key === activeAppKey);

  host.innerHTML = `
    <nav aria-label="Entry.ERP Navigation" style="
      display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;
      padding:10px 20px;background:#0b1220;border-bottom:1px solid #334155;color:#f8fafc;
      font-family:system-ui,-apple-system,sans-serif;font-size:13px;
    ">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <a href="/erp" style="
          color:#f8fafc;text-decoration:none;font-weight:700;padding:5px 10px;
          border-radius:6px;background:#1e293b;border:1px solid #334155;
        ">⊞ Entry.ERP</a>
        ${visibleApps
          .map((a) => {
            const active = a.key === activeAppKey;
            return `<a href="${escapeHtml(a.path)}" aria-current="${active ? 'page' : 'false'}" style="
              color:${active ? '#0f172a' : '#cbd5e1'};
              background:${active ? '#38bdf8' : 'transparent'};
              font-weight:${active ? '700' : '500'};
              text-decoration:none;padding:5px 10px;border-radius:6px;
            ">${escapeHtml(a.name)}</a>`;
          })
          .join('')}
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        ${
          isAuth
            ? `
              <span style="color:#94a3b8;">
                <strong style="color:#f8fafc;">${escapeHtml(user.formattedName || user.username)}</strong>
                · ${escapeHtml(user.roleName || user.role)}
                ${me.system?.name ? `· ${escapeHtml(me.system.name)}` : ''}
              </span>
              ${
                canManageUsers
                  ? `<a href="/settings" style="
                      color:#e2e8f0;text-decoration:none;padding:5px 10px;
                      border-radius:6px;border:1px solid #475569;
                    ">Users &amp; App Access</a>`
                  : ''
              }
              <button type="button" id="erp-nav-signout" style="
                background:transparent;color:#fca5a5;border:1px solid #7f1d1d;
                border-radius:6px;padding:5px 10px;cursor:pointer;font-size:13px;
              ">Sign Out</button>
            `
            : `
              <span style="color:#94a3b8;">Not signed in</span>
              <a href="/" style="
                color:#0f172a;background:#38bdf8;text-decoration:none;font-weight:600;
                padding:5px 12px;border-radius:6px;
              ">Sign In →</a>
            `
        }
      </div>
    </nav>
  `;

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

  const sysBadge = document.getElementById('erp-portal-system');
  const healthBadge = document.getElementById('erp-health-badge');

  const { me, apps } = await fetchSessionAndApps();
  const isAuth = Boolean(me.authenticated && me.user);

  if (sysBadge) {
    if (isAuth) {
      const canManageUsers =
        me.user.hasAdminDuty ||
        me.user.role === 'admin' ||
        (Array.isArray(me.user.permissions) && me.user.permissions.includes('users.manage'));
      sysBadge.innerHTML = `${escapeHtml(me.system?.name || 'Active System')} · ${escapeHtml(
        me.user.formattedName || me.user.username
      )}${canManageUsers ? ' · <a href="/settings" style="color:inherit;text-decoration:underline;">Users &amp; Access</a>' : ''}`;
    } else {
      sysBadge.innerHTML = 'Not signed in · <a href="/" style="color:inherit;text-decoration:underline;">Sign In</a>';
    }
  }

  try {
    const readyRes = await fetch('/readyz');
    const ready = await readyRes.json().catch(() => ({}));
    if (healthBadge) {
      healthBadge.textContent = `Platform: ${ready.status || (readyRes.ok ? 'ready' : 'unready')}`;
    }
  } catch {
    if (healthBadge) healthBadge.textContent = 'Health unavailable';
  }

  if (!apps.length) {
    grid.innerHTML = '<p class="muted">Unable to load Entry.ERP app registry.</p>';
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
          ? 'Financial Authority'
          : isLive
            ? 'Isolated App · Live'
            : 'In Entry (Extraction Planned)';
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
}

initPortal();
