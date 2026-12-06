import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'stock', targetId: 'erp-nav-root' });

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function fmtMoney(cents) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

async function init() {
  const banner = document.getElementById('status-banner');
  const root = document.getElementById('items-root');
  try {
    const statusRes = await fetch('/stock/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      banner.innerHTML = '<span>Sign in to <strong>Entry</strong> first to view inventory items.</span><a href="/">Sign in →</a>';
      return;
    }
    if (statusRes.status === 403) {
      const errBody = await statusRes.json().catch(() => ({}));
      banner.innerHTML = `<span>${esc(errBody.error || 'Access to Entry.Stock is restricted for your account.')}</span><a href="/erp">Back to Entry.ERP →</a>`;
      return;
    }
    const status = await statusRes.json();
    banner.innerHTML = `
      <span>System: <strong>${esc(status.systemSlug)}</strong> · Isolated DB: <strong>Yes</strong> · Migrated rows: <strong>${esc(status.migration?.migratedRows ?? 0)}</strong></span>
      <a href="/#operations">Open Legacy Workbench in Entry →</a>
    `;

    const res = await fetch('/stock/api/v1/items', { credentials: 'same-origin' });
    const data = await res.json();
    const items = data.items || [];
    if (items.length === 0) {
      root.innerHTML = '<div class="card"><p class="muted">No inventory items yet. Create items via <code>POST /stock/api/v1/items</code> or in Entry Operations.</p></div>';
      return;
    }

    root.innerHTML = `
      <section class="card">
        <table>
          <thead><tr><th>SKU</th><th>Item</th><th>Method</th><th>On Hand</th><th>Unit Cost</th><th>Total Value</th><th>Inventory GL</th></tr></thead>
          <tbody>
            ${items.map((item) => `
              <tr>
                <td><code>${esc(item.sku)}</code></td>
                <td>${esc(item.name)}</td>
                <td>${esc(item.costingMethod)}</td>
                <td>${esc(item.quantityOnHand)}</td>
                <td>${fmtMoney(item.unitCostCents)}</td>
                <td>${fmtMoney(item.totalValueCents)}</td>
                <td>${esc(item.inventoryAccountCode)} ${esc(item.inventoryAccountName)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </section>
    `;
  } catch (err) {
    banner.textContent = `Unable to load Entry.Stock: ${err.message}`;
  }
}

init();
