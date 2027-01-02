import '/api-client.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'projects' });

const msgEl = document.getElementById('prj-msg');
function showMsg(text) {
  msgEl.textContent = text;
  msgEl.style.display = 'block';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmt(cents) {
  return '$' + (Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(method, path, body) {
  const res = await fetch('/projects' + path, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function refresh() {
  try {
    const res = await api('GET', '/api/v1/projects');
    const rows = res.projects || [];
    document.getElementById('prj-tbody').innerHTML = rows.length
      ? rows
          .map(
            (p) =>
              `<tr><td><code>${esc(p.project_code)}</code></td><td><strong>${esc(p.name)}</strong></td><td>${esc(p.status)}</td><td>${esc(fmt(p.contract_value_cents))}</td><td><button type="button" class="btn btn-sm" data-bill-wip="${esc(p.id)}">Bill WIP</button> <button type="button" class="btn btn-sm" data-prof="${esc(p.id)}">Profitability</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">No projects created yet.</td></tr>';
    document.getElementById('prj-time-select').innerHTML = rows
      .map((p) => `<option value="${esc(p.id)}">${esc(p.project_code)} — ${esc(p.name)}</option>`)
      .join('');
  } catch (err) {
    showMsg(err.message);
  }
}

document.getElementById('prj-create-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/projects', {
      projectCode: fd.get('projectCode'),
      name: fd.get('name'),
      contractValueCents: Number(fd.get('contractValueCents') || 0),
    });
    e.target.reset();
    showMsg('Project created.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('prj-time-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', `/api/v1/projects/${fd.get('projectId')}/time-entries`, {
      workerName: fd.get('workerName'),
      hours: Number(fd.get('hours')),
      costRateCents: Number(fd.get('costRateCents') || 0),
      billableRateCents: Number(fd.get('billableRateCents') || 0),
    });
    showMsg('Time entry logged.');
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('prj-tbody')?.addEventListener('click', async (e) => {
  const billBtn = e.target.closest('[data-bill-wip]');
  if (billBtn) {
    try {
      const out = await api('POST', `/api/v1/projects/${billBtn.dataset.billWip}/bill-wip`, {});
      showMsg(`Billed WIP: ${fmt(out.billedTotalCents)} (Ref: ${out.invoiceRef}).`);
    } catch (err) {
      showMsg(err.message);
    }
    return;
  }
  const profBtn = e.target.closest('[data-prof]');
  if (profBtn) {
    try {
      const { profitability: pr } = await api('GET', `/api/v1/projects/${profBtn.dataset.prof}/profitability`);
      showMsg(`Invoiced: ${fmt(pr.invoicedRevenueCents)} · Unbilled WIP: ${fmt(pr.unbilledWipCents)} · Margin: ${fmt(pr.grossMarginCents)}.`);
    } catch (err) {
      showMsg(err.message);
    }
  }
});

document.getElementById('prj-dispatch-btn')?.addEventListener('click', async () => {
  try {
    const out = await api('POST', '/api/v1/outbox/dispatch', {});
    showMsg(`Outbox dispatch complete: ${out.postedCount ?? out.posted ?? 0} posted, ${out.failed || 0} failed.`);
  } catch (err) {
    showMsg(err.message);
  }
});

refresh();
