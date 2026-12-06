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
          ([groupName, items]) => `
            <div style="grid-column: 1 / -1; font-weight: 600; font-size: 12px; color: var(--muted); margin-top: 8px; text-transform: uppercase; letter-spacing: 0.04em;">
              ${escapeText(groupName)}
            </div>
            ${items
              .map(
                (p) => `
                  <label class="toggle-inline" style="min-height: 44px;" title="${escapeText(p.description || p.key)}">
                    <input type="checkbox" name="permissions" value="${escapeText(p.key)}" />
                    <span>${escapeText(p.label || p.key)} <code style="font-size: 11px;">${escapeText(p.key)}</code></span>
                  </label>
                `
              )
              .join('')}
          `
        )
        .join('');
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
