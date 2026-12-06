import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'payroll', targetId: 'erp-nav-root' });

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
  const root = document.getElementById('runs-root');
  try {
    const statusRes = await fetch('/payroll/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      banner.innerHTML = '<span>Sign in to <strong>Entry.Books</strong> first to view payroll runs.</span><a href="/">Sign in →</a>';
      return;
    }
    if (statusRes.status === 403) {
      const errBody = await statusRes.json().catch(() => ({}));
      banner.innerHTML = `<span>${esc(errBody.error || 'Access to Entry.Pay is restricted for your account.')}</span><a href="/erp">Back to Entry.ERP →</a>`;
      return;
    }
    const status = await statusRes.json();
    banner.innerHTML = `
      <span>Active System: <strong>${esc(status.systemSlug)}</strong></span>
      <a href="/#operations">Open Payroll Workbench in Entry.Books →</a>
    `;

    const res = await fetch('/payroll/api/v1/runs', { credentials: 'same-origin' });
    if (res.status === 403) {
      root.innerHTML = '<div class="card"><p class="muted">Your current role does not have permission to view payroll runs.</p></div>';
      return;
    }
    const data = await res.json();
    const runs = data.runs || [];
    if (runs.length === 0) {
      root.innerHTML = '<div class="card"><p class="muted">No payroll runs recorded yet. Record your first pay run in Entry.Books Operations.</p></div>';
      return;
    }

    root.innerHTML = `
      <section class="card">
        <table>
          <thead><tr><th>Pay Date</th><th>Period</th><th>Description</th><th>Gross</th><th>Tax Withheld</th><th>Super</th><th>Net Pay</th><th>GL Entry</th></tr></thead>
          <tbody>
            ${runs.map((run) => `
              <tr>
                <td>${esc(run.payDate)}</td>
                <td>${esc(run.payPeriodStart)} → ${esc(run.payPeriodEnd)}</td>
                <td>${esc(run.description)}</td>
                <td>${fmtMoney(run.totalGrossCents)}</td>
                <td>${fmtMoney(run.totalTaxWithheldCents)}</td>
                <td>${fmtMoney(run.totalSuperBenefitCents)}</td>
                <td><strong>${fmtMoney(run.totalNetPayCents)}</strong></td>
                <td>${run.journalEntryId ? `#${esc(run.journalEntryId)}` : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </section>
    `;
  } catch (err) {
    banner.textContent = `Unable to load Entry.Pay: ${err.message}`;
  }
}

init();
