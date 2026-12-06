import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'loans', targetId: 'erp-nav-root' });

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

async function init() {
  const banner = document.getElementById('status-banner');
  const root = document.getElementById('facilities-root');
  try {
    const statusRes = await fetch('/loans/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      banner.innerHTML = '<span>Sign in to <strong>Entry</strong> first to view loan facilities.</span><a href="/">Sign in →</a>';
      return;
    }
    if (statusRes.status === 403) {
      const errBody = await statusRes.json().catch(() => ({}));
      banner.innerHTML = `<span>${esc(errBody.error || 'Access to Entry.Loan is restricted for your account.')}</span><a href="/erp">Back to Entry.ERP →</a>`;
      return;
    }
    const status = await statusRes.json();
    banner.innerHTML = `
      <span>System: <strong>${esc(status.systemSlug)}</strong> · Isolated DB: <strong>Yes</strong> · Migrated rows: <strong>${esc(status.migration?.migratedRows ?? 0)}</strong></span>
      <a href="/#operations">Open Legacy Workbench in Entry →</a>
    `;

    const res = await fetch('/loans/api/v1/facilities', { credentials: 'same-origin' });
    const data = await res.json();
    const facilities = data.facilities || [];
    if (facilities.length === 0) {
      root.innerHTML = '<div class="card"><p class="muted">No home loan facilities configured yet. Create one via <code>POST /loans/api/v1/facilities</code> or in Entry Operations.</p></div>';
      return;
    }

    root.innerHTML = facilities.map((f) => `
      <section class="card">
        <h2 style="margin:0 0 6px;">${esc(f.name)}</h2>
        <div class="muted">Loan GL: ${esc(f.loanAccountCode)} ${esc(f.loanAccountName)} · Day Count: ${esc(f.dayCountBasis)} · Offset Cap: ${esc(f.offsetCapMode)}</div>
        <table>
          <thead><tr><th>Rate Effective</th><th>Rate %</th><th>Type</th><th>Notes</th></tr></thead>
          <tbody>
            ${(f.ratePeriods || []).map((r) => `
              <tr><td>${esc(r.effectiveDate)}</td><td>${Number(r.annualRatePct).toFixed(3)}%</td><td>${esc(r.rateType)}</td><td>${esc(r.notes)}</td></tr>
            `).join('') || '<tr><td colspan="4" class="muted">No rate periods recorded.</td></tr>'}
          </tbody>
        </table>
      </section>
    `).join('');
  } catch (err) {
    banner.textContent = `Unable to load Entry.Loan: ${err.message}`;
  }
}

init();
