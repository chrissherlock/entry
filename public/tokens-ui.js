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
        const actionHtml = t.revokedAt
          ? '<span class="muted">Revoked</span>'
          : `<button type="button" class="btn-danger-sm" data-revoke-token-id="${t.id}" style="min-height: 44px; min-width: 44px;">Revoke</button>`;
        return `
          <tr>
            <td>${escapeText(t.name)}</td>
            <td><code>${escapeText(t.tokenPrefix)}...</code></td>
            <td>${escapeText((t.permissions || []).join(', '))}</td>
            <td>${t.lastUsedAt ? escapeText(t.lastUsedAt) : '<span class="muted">Never</span>'}</td>
            <td>${escapeText(statusLabel)}</td>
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
      permsContainer.innerHTML = [...grouped.entries()]
        .map(
          ([groupName, items], idx) => `
            <div style="background: var(--surface-subtle); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; padding-bottom: 8px; margin-bottom: 2px; border-bottom: 1px solid var(--border);">
                <span style="font-weight: 700; font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em;">
                  ${escapeText(groupName)}
                </span>
                <button type="button" class="btn btn-ghost btn-sm" data-token-group-toggle="${idx}" style="min-height: 28px; padding: 2px 8px; font-size: 11px;">Toggle</button>
              </div>
              <div data-token-group-box="${idx}" style="display: flex; flex-direction: column; gap: 4px;">
                ${items
                  .map(
                    (p) => `
                      <label class="toggle-inline" style="align-items: flex-start; gap: 10px; padding: 6px 4px; min-height: 44px; cursor: pointer;" title="${escapeText(p.description || p.key)}">
                        <input type="checkbox" name="permissions" value="${escapeText(p.key)}" style="margin-top: 3px; flex-shrink: 0;" />
                        <span style="display: flex; flex-direction: column; line-height: 1.3;">
                          <span style="font-size: 13px; font-weight: 500;">${escapeText(p.label || p.key)}</span>
                          <code style="font-size: 11px; color: var(--muted);">${escapeText(p.key)}</code>
                        </span>
                      </label>
                    `
                  )
                  .join('')}
              </div>
            </div>
          `
        )
        .join('');

      permsContainer.addEventListener('click', (e) => {
        const toggleBtn = e.target.closest('button[data-token-group-toggle]');
        if (!toggleBtn) return;
        const box = permsContainer.querySelector(`[data-token-group-box="${toggleBtn.dataset.tokenGroupToggle}"]`);
        if (!box) return;
        const boxes = [...box.querySelectorAll('input[type="checkbox"]')];
        const allChecked = boxes.length > 0 && boxes.every((cb) => cb.checked);
        for (const cb of boxes) cb.checked = !allChecked;
      });

      document.getElementById('api-token-select-all-btn')?.addEventListener('click', () => {
        for (const cb of permsContainer.querySelectorAll('input[name="permissions"]')) cb.checked = true;
      });
      document.getElementById('api-token-clear-all-btn')?.addEventListener('click', () => {
        for (const cb of permsContainer.querySelectorAll('input[name="permissions"]')) cb.checked = false;
      });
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
