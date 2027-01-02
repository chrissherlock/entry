import '/api-client.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'tax' });

const msgEl = document.getElementById('tax-msg');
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

async function api(method, path, body) {
  const res = await fetch('/tax' + path, {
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
    const res = await api('GET', '/api/v1/periods');
    const rows = res.periods || [];
    document.getElementById('tax-tbody').innerHTML = rows.length
      ? rows
          .map(
            (p) =>
              `<tr><td><strong>${esc(p.period_code)}</strong></td><td>${esc(p.jurisdiction)}</td><td>${esc(p.start_date)} → ${esc(p.end_date)}</td><td>${esc(p.status)}</td><td><button type="button" class="btn btn-sm" data-wp="${esc(p.id)}">Workpaper</button> <button type="button" class="btn btn-sm" data-pack="${esc(p.id)}">Review Pack</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">No tax periods created yet.</td></tr>';
  } catch (err) {
    showMsg(err.message);
  }
}

document.getElementById('tax-period-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/periods', {
      jurisdiction: fd.get('jurisdiction'),
      periodCode: fd.get('periodCode'),
      startDate: fd.get('startDate'),
      endDate: fd.get('endDate'),
    });
    e.target.reset();
    showMsg('Tax period created.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('tax-tbody')?.addEventListener('click', async (e) => {
  const wpBtn = e.target.closest('[data-wp]');
  if (wpBtn) {
    try {
      const { workpaper } = await api('GET', `/api/v1/periods/${wpBtn.dataset.wp}/workpaper`);
      showMsg(`Workpaper loaded for period #${wpBtn.dataset.wp}: ${(workpaper.loanInterestSchedules || []).length} interest schedule(s).`);
    } catch (err) {
      showMsg(err.message);
    }
    return;
  }
  const packBtn = e.target.closest('[data-pack]');
  if (packBtn) {
    try {
      const { reviewPack } = await api('POST', `/api/v1/periods/${packBtn.dataset.pack}/review-pack`, {});
      showMsg(`Review pack generated (SHA-256: ${String(reviewPack.manifestSha256 || '').slice(0, 12)}…).`);
    } catch (err) {
      showMsg(err.message);
    }
  }
});

refresh();
