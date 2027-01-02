import '/api-client.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'assets' });

const msgEl = document.getElementById('fa-msg');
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
  const res = await fetch('/assets' + path, {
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
    const res = await api('GET', '/api/v1/assets');
    const rows = res.assets || [];
    document.getElementById('fa-tbody').innerHTML = rows.length
      ? rows
          .map(
            (a) =>
              `<tr><td><code>${esc(a.assetCode)}</code></td><td><strong>${esc(a.name)}</strong></td><td>${esc(a.depreciationMethod)}</td><td>${esc(fmt(a.costCents))}</td><td>${esc(fmt(a.accumulatedDepreciationCents))}</td><td>${esc(fmt(a.netBookValueCents))}</td><td>${esc(a.status)}</td><td>${a.status === 'ACTIVE' ? `<button type="button" class="btn btn-sm" data-dep="${esc(a.id)}">Depreciate</button> <button type="button" class="btn btn-sm" data-dispose="${esc(a.id)}" data-asset-name="${esc(a.name)}" data-asset-nbv="${esc(fmt(a.netBookValueCents))}">Dispose</button>` : '—'}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="8">No fixed assets capitalized yet.</td></tr>';
  } catch (err) {
    showMsg(err.message);
  }
}

document.getElementById('fa-create-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/assets', {
      name: fd.get('name'),
      assetClass: fd.get('assetClass'),
      costCents: Number(fd.get('costCents')),
      usefulLifeMonths: Number(fd.get('usefulLifeMonths') || 60),
      depreciationMethod: fd.get('depreciationMethod'),
    });
    e.target.reset();
    showMsg('Fixed asset capitalized.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('fa-tbody')?.addEventListener('click', async (e) => {
  const depBtn = e.target.closest('[data-dep]');
  if (depBtn) {
    try {
      const out = await api('POST', `/api/v1/assets/${depBtn.dataset.dep}/depreciate`, {});
      showMsg(`Monthly depreciation recorded: ${fmt(out.depreciationCents)}.`);
      await refresh();
    } catch (err) {
      showMsg(err.message);
    }
    return;
  }
  const dispBtn = e.target.closest('[data-dispose]');
  if (dispBtn) {
    const dialog = document.getElementById('fa-dispose-dialog');
    const idInput = document.getElementById('fa-dispose-asset-id');
    const proceedsInput = document.getElementById('fa-dispose-proceeds');
    const summaryEl = document.getElementById('fa-dispose-summary');
    const errorEl = document.getElementById('fa-dispose-error');
    if (dialog && idInput && proceedsInput) {
      idInput.value = dispBtn.dataset.dispose || '';
      proceedsInput.value = '';
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.style.display = 'none';
      }
      if (summaryEl) {
        summaryEl.textContent = `Recording disposal for ${dispBtn.dataset.assetName || 'asset'} (Current NBV: ${dispBtn.dataset.assetNbv || '$0.00'}). Enter the actual sale proceeds — leave blank is not permitted; enter 0.00 only for a zero-proceeds write-off.`;
      }
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', 'open');
      }
      proceedsInput.focus();
    }
  }
});

document.getElementById('fa-dispose-cancel')?.addEventListener('click', () => {
  const dialog = document.getElementById('fa-dispose-dialog');
  if (dialog && typeof dialog.close === 'function') dialog.close();
  else dialog?.removeAttribute('open');
});

document.getElementById('fa-dispose-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const dialog = document.getElementById('fa-dispose-dialog');
  const assetId = document.getElementById('fa-dispose-asset-id')?.value;
  const rawProceeds = String(document.getElementById('fa-dispose-proceeds')?.value ?? '').trim();
  const errorEl = document.getElementById('fa-dispose-error');
  const parsed = rawProceeds === '' ? NaN : Number(rawProceeds);
  if (!Number.isFinite(parsed) || parsed < 0) {
    if (errorEl) {
      errorEl.textContent = 'Enter a valid non-negative disposal proceeds amount (use 0.00 for a scrap/write-off).';
      errorEl.style.display = 'block';
    }
    return;
  }
  const proceedsCents = Math.round(parsed * 100);
  try {
    const out = await api('POST', `/api/v1/assets/${encodeURIComponent(assetId)}/dispose`, { proceedsCents });
    if (dialog && typeof dialog.close === 'function') dialog.close();
    else dialog?.removeAttribute('open');
    showMsg(`Asset disposed (Proceeds: ${fmt(proceedsCents)}). Gain/Loss: ${fmt(out.gainLossCents)}.`);
    await refresh();
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err.message;
      errorEl.style.display = 'block';
    }
  }
});

document.getElementById('fa-dispatch-btn')?.addEventListener('click', async () => {
  try {
    const out = await api('POST', '/api/v1/outbox/dispatch', {});
    showMsg(`Outbox dispatch complete: ${out.postedCount ?? out.posted ?? 0} posted, ${out.failed || 0} failed.`);
  } catch (err) {
    showMsg(err.message);
  }
});

refresh();
