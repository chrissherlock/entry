async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getGroupVisual(groupName) {
  const g = String(groupName || '').toLowerCase();
  if (g.includes('ledger') || g.includes('transaction')) {
    return {
      accent: '#10b981',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
    };
  }
  if (g.includes('control') || g.includes('sod')) {
    return {
      accent: '#f59e0b',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    };
  }
  if (g.includes('chart') || g.includes('account')) {
    return {
      accent: '#6366f1',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
    };
  }
  if (g.includes('period')) {
    return {
      accent: '#8b5cf6',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    };
  }
  if (g.includes('system')) {
    return {
      accent: '#06b6d4',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>',
    };
  }
  if (g.includes('audit') || g.includes('compliance')) {
    return {
      accent: '#14b8a6',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    };
  }
  if (g.includes('admin')) {
    return {
      accent: '#f43f5e',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
    };
  }
  if (g.includes('currency') || g.includes('fx')) {
    return {
      accent: '#0ea5e9',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    };
  }
  return {
    accent: '#3b82f6',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  };
}

async function initServiceTokensPanel() {
  const card = document.getElementById('api-tokens-card');
  if (!card) return;

  const form = document.getElementById('api-token-create-form');
  const nameInput = document.getElementById('api-token-name');
  const expiresInput = document.getElementById('api-token-expires');
  const permsContainer = document.getElementById('api-token-permissions-list');
  const revealBox = document.getElementById('api-token-reveal');
  const rawCode = document.getElementById('api-token-raw-value');
  const copyBtn = document.getElementById('api-token-copy-btn');
  const statusEl = document.getElementById('api-token-status');
  const tbody = document.getElementById('api-tokens-tbody');

  function setStatus(message) {
    if (statusEl) statusEl.textContent = message;
  }

  function renderTokens(tokens) {
    if (!tbody) return;
    if (!Array.isArray(tokens) || tokens.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No service tokens minted yet.</td></tr>';
      return;
    }
    tbody.innerHTML = tokens
      .map((t) => {
        const isExpired = Boolean(t.expiresAt && Date.parse(t.expiresAt) <= Date.now());
        const statusLabel = t.revokedAt ? 'Revoked' : isExpired ? 'Expired' : 'Active';
        const statusBadgeClass = t.revokedAt ? 'badge-expense' : isExpired ? 'badge-liability' : 'badge-income';
        const scopeChips = (t.permissions || [])
          .map((p) => `<span class="token-scope-chip">${escapeText(p)}</span>`)
          .join('');
        const actionHtml = t.revokedAt
          ? '<span class="muted">Revoked</span>'
          : `<button type="button" class="btn-danger-sm" data-revoke-token-id="${t.id}" style="min-height: 44px; min-width: 44px;">Revoke</button>`;
        return `
          <tr>
            <td><strong>${escapeText(t.name)}</strong></td>
            <td><span class="token-scope-chip">${escapeText(t.tokenPrefix)}&hellip;</span></td>
            <td><div class="token-scope-chips">${scopeChips || '<span class="muted">—</span>'}</div></td>
            <td>${t.lastUsedAt ? escapeText(t.lastUsedAt) : '<span class="muted">Never</span>'}</td>
            <td><span class="badge ${statusBadgeClass}">${escapeText(statusLabel)}</span></td>
            <td class="num">${actionHtml}</td>
          </tr>
        `;
      })
      .join('');
  }

  try {
    const [me, rolesData, tokensData] = await Promise.all([
      requestJson('/api/v1/auth/me'),
      requestJson('/api/v1/roles'),
      requestJson('/api/v1/tokens'),
    ]);

    const isSuperAdmin = me?.user?.role === 'admin' || me?.user?.adminRole === 'admin';
    const heldPerms = new Set(me?.user?.permissions || []);
    const allPerms = (rolesData?.permissions || []).map((p) =>
      typeof p === 'string' ? { key: p, label: p, group: 'General' } : p
    );
    const grantable = isSuperAdmin ? allPerms : allPerms.filter((p) => heldPerms.has(p.key));

    if (permsContainer) {
      const grouped = new Map();
      for (const p of grantable) {
        const g = p.group || 'General';
        if (!grouped.has(g)) grouped.set(g, []);
        grouped.get(g).push(p);
      }
      const updateSelectionBadges = () => {
        const totalChecked = permsContainer.querySelectorAll('input[name="permissions"]:checked').length;
        const totalEl = document.getElementById('api-token-selected-count');
        if (totalEl) {
          totalEl.textContent = `${totalChecked} selected`;
          totalEl.className = `badge ${totalChecked > 0 ? 'badge-asset' : 'badge-system'}`;
        }
        for (const cardEl of permsContainer.querySelectorAll('.token-perm-card')) {
          const boxes = [...cardEl.querySelectorAll('input[name="permissions"]')];
          const checked = boxes.filter((b) => b.checked).length;
          cardEl.classList.toggle('has-selected', checked > 0);
          const countEl = cardEl.querySelector('.token-perm-count');
          if (countEl) countEl.textContent = `${checked}/${boxes.length}`;
        }
      };

      permsContainer.innerHTML = [...grouped.entries()]
        .map(([groupName, items], idx) => {
          const vis = getGroupVisual(groupName);
          return `
            <div class="token-perm-card" style="--tok-accent: ${vis.accent};">
              <div class="token-perm-card-head">
                <div class="token-perm-card-title-wrap">
                  <span class="token-perm-icon">${vis.icon}</span>
                  <span class="token-perm-card-title">${escapeText(groupName)}</span>
                </div>
                <div class="token-perm-card-actions">
                  <span class="token-perm-count">0/${items.length}</span>
                  <button type="button" class="btn btn-ghost btn-sm" data-token-group-toggle="${idx}" style="min-height: 30px; padding: 2px 9px; font-size: 11px;">Toggle</button>
                </div>
              </div>
              <div data-token-group-box="${idx}" style="display: flex; flex-direction: column; gap: 4px;">
                ${items
                  .map(
                    (p) => `
                      <label class="token-perm-item" title="${escapeText(p.description || p.key)}">
                        <input type="checkbox" name="permissions" value="${escapeText(p.key)}" />
                        <span class="token-perm-label">
                          <span class="token-perm-name">${escapeText(p.label || p.key)}</span>
                          <code class="token-perm-code">${escapeText(p.key)}</code>
                        </span>
                      </label>
                    `
                  )
                  .join('')}
              </div>
            </div>
          `;
        })
        .join('');

      permsContainer.addEventListener('change', updateSelectionBadges);

      permsContainer.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('button[data-token-group-toggle]');
        if (!toggleBtn) return;
        const box = permsContainer.querySelector(`[data-token-group-box="${toggleBtn.dataset.tokenGroupToggle}"]`);
        if (!box) return;
        const boxes = [...box.querySelectorAll('input[type="checkbox"]')];
        const allChecked = boxes.length > 0 && boxes.every((cb) => cb.checked);
        for (const cb of boxes) cb.checked = !allChecked;
        updateSelectionBadges();
      });

      document.getElementById('api-token-select-all-btn')?.addEventListener('click', () => {
        for (const cb of permsContainer.querySelectorAll('input[name="permissions"]')) cb.checked = true;
        updateSelectionBadges();
      });
      document.getElementById('api-token-clear-all-btn')?.addEventListener('click', () => {
        for (const cb of permsContainer.querySelectorAll('input[name="permissions"]')) cb.checked = false;
        updateSelectionBadges();
      });
      updateSelectionBadges();
    }
    renderTokens(tokensData.tokens);
  } catch {
    card.classList.add('hidden');
    return;
  }

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const permissions = Array.from(
      form.querySelectorAll('input[name="permissions"]:checked')
    ).map((el) => el.value);
    const expiresRaw = expiresInput?.value ? new Date(expiresInput.value).toISOString() : null;

    try {
      const result = await requestJson('/api/v1/tokens', {
        method: 'POST',
        body: JSON.stringify({
          name: nameInput?.value || '',
          permissions,
          expiresAt: expiresRaw,
        }),
      });
      if (rawCode) rawCode.textContent = result.token;
      revealBox?.classList.remove('hidden');
      form.reset();
      permsContainer?.dispatchEvent(new Event('change'));
      renderTokens(result.tokens);
      setStatus(`Minted service token "${result.record.name}".`);
    } catch (err) {
      setStatus(err.message);
    }
  });

  copyBtn?.addEventListener('click', async () => {
    const value = rawCode?.textContent || '';
    if (!value || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setStatus('Service token copied to clipboard.');
  });

  tbody?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-revoke-token-id]');
    if (!btn) return;
    const tokenId = btn.getAttribute('data-revoke-token-id');
    try {
      const result = await requestJson(`/api/v1/tokens/${encodeURIComponent(tokenId)}`, {
        method: 'DELETE',
      });
      renderTokens(result.tokens);
      setStatus(`Revoked service token "${result.record.name}".`);
    } catch (err) {
      setStatus(err.message);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initServiceTokensPanel);
} else {
  initServiceTokensPanel();
}
