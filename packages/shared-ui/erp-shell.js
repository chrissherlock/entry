/**
 * Shared Entry.ERP Portal & Navigation Chrome (packages/shared-ui/erp-shell.js).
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

async function initPortal() {
  const grid = document.getElementById('erp-apps-grid');
  if (!grid) return;

  const sysBadge = document.getElementById('erp-portal-system');
  const healthBadge = document.getElementById('erp-health-badge');

  try {
    const meRes = await fetch('/api/v1/auth/me', { credentials: 'same-origin' });
    const me = await meRes.json().catch(() => ({}));
    if (sysBadge) {
      sysBadge.textContent = me.authenticated
        ? `${me.system?.name || 'Active System'} · ${me.user?.formattedName || me.user?.username || ''}`
        : 'Not signed in';
    }
  } catch {
    if (sysBadge) sysBadge.textContent = 'Offline';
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

  try {
    const res = await fetch('/api/v1/erp/apps');
    const { apps = [] } = await res.json();
    grid.innerHTML = apps
      .map((app) => {
        const isLive = app.status === 'active';
        const badgeClass = app.category === 'financial_core' ? 'badge-asset' : isLive ? 'badge-income' : 'badge-liability';
        const statusLabel =
          app.category === 'financial_core'
            ? 'Financial Authority'
            : isLive
              ? 'Isolated App · Live'
              : 'In Entry (Extraction Planned)';
        return `<article class="stat-card" role="listitem">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${escapeHtml(app.name)}</strong>
            <span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span>
          </div>
          <p class="muted" style="margin:8px 0 12px;font-size:13px;">${escapeHtml(app.subtitle)}</p>
          <a href="${escapeHtml(app.path)}" class="btn ${isLive ? 'btn-primary' : 'btn-ghost'} btn-sm">
            Open ${escapeHtml(app.name)} &rarr;
          </a>
        </article>`;
      })
      .join('');
  } catch (err) {
    grid.innerHTML = `<p class="muted">Unable to load Entry.ERP app registry: ${escapeHtml(err.message)}</p>`;
  }
}

initPortal();
