import { mountErpNav } from '/erp-shared/erp-shell.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      ...(opts.headers || {}),
    },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = body.code || '';
    throw err;
  }
  return body;
}

const state = {
  bookId: 'default',
  status: null,
  sessionData: null,
  focusModule: new URLSearchParams(window.location.search).get('module') || '',
};

function showFeedback(msg, kind = 'ok') {
  const el = document.getElementById('ob-feedback');
  if (!el) return;
  el.textContent = msg;
  el.className = kind === 'err' ? 'feedback err' : 'feedback ok';
}

function renderAll() {
  const st = state.status;
  const sd = state.sessionData;
  const badge = document.getElementById('ob-state-badge');
  const startCard = document.getElementById('ob-start-card');
  const modCalCard = document.getElementById('ob-module-cal-card');
  const itemsSec = document.getElementById('ob-items-section');
  const stagingSec = document.getElementById('ob-staging-section');
  const cutoverSec = document.getElementById('ob-cutover-section');

  const curState = sd?.session?.state || st?.state || 'NOT_STARTED';
  if (badge) {
    badge.textContent = `State: ${curState}`;
    badge.className = curState === 'LIVE' ? 'badge badge-income' : 'badge badge-asset';
  }

  // Module Calibration card (when ?module=<key> or uncalibrated modules exist on LIVE)
  const calMod = state.focusModule || (st?.uncalibratedModules?.[0] || '');
  if (calMod && modCalCard) {
    modCalCard.classList.remove('hidden');
    const titleEl = document.getElementById('ob-module-cal-title');
    if (titleEl) titleEl.textContent = `Calibrate Module: ${calMod.toUpperCase()}`;
  } else {
    modCalCard?.classList.add('hidden');
  }

  if (!sd) {
    startCard?.classList.remove('hidden');
    itemsSec?.classList.add('hidden');
    stagingSec?.classList.add('hidden');
    cutoverSec?.classList.add('hidden');
    const profSel = document.getElementById('ob-profile-select');
    if (profSel && st?.bookProfile) profSel.value = st.bookProfile;
    return;
  }

  startCard?.classList.add('hidden');
  itemsSec?.classList.remove('hidden');
  stagingSec?.classList.remove('hidden');
  cutoverSec?.classList.remove('hidden');

  const rbacNote = document.getElementById('ob-rbac-note');
  if (rbacNote) {
    rbacNote.textContent = `Visible modules for your account: ${(sd.viewableModules || []).join(', ') || 'none'}. Editable: ${(sd.editableModules || []).join(', ') || 'none'}.`;
  }

  const scorePill = document.getElementById('ob-score-pill');
  if (scorePill && sd.scorecard) {
    const pct = Math.round(Number(sd.scorecard.readinessScorePct ?? sd.scorecard.completionPct ?? 0));
    scorePill.textContent = `Readiness: ${pct}% (${sd.scorecard.readyForCutover ? 'Ready' : 'In Progress'})`;
    scorePill.className = sd.scorecard.readyForCutover ? 'badge badge-income' : 'badge badge-liability';
  }

  const itemsList = document.getElementById('ob-items-list');
  if (itemsList) {
    const items = sd.items || [];
    if (!items.length) {
      itemsList.innerHTML = '<p class="muted">No discovery anchors assigned to your authorized modules.</p>';
    } else {
      itemsList.innerHTML = items
        .map((it) => {
          const amt = (Number(it.amountCents || 0) / 100).toFixed(2);
          const disabled = it.canEdit === false ? 'disabled' : '';
          return `<div class="system-access-box" style="padding:12px;border-radius:8px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
              <div>
                <strong>${escapeHtml(it.title)}</strong>
                <span class="badge badge-asset" style="margin-left:6px;">${escapeHtml(it.targetModule || 'entry.books')}</span>
                <span class="badge ${it.impactTier === 'BLOCKING_ANCHOR' ? 'badge-expense' : 'badge-liability'}" style="margin-left:4px;">${escapeHtml(it.impactTier)}</span>
              </div>
              <span class="badge ${it.confidenceStatus === 'VERIFIED' ? 'badge-income' : 'badge-liability'}">${escapeHtml(it.confidenceStatus)}</span>
            </div>
            ${it.whereToLookHint ? `<p class="muted" style="margin:0 0 8px;font-size:12px;">Tip: ${escapeHtml(it.whereToLookHint)}</p>` : ''}
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
              <div class="field" style="margin:0;width:150px;">
                <label style="font-size:11px;">Amount ($)</label>
                <input type="number" step="0.01" min="0" data-item-amount="${escapeHtml(it.promptKey)}" value="${amt}" ${disabled} />
              </div>
              <div class="field" style="margin:0;width:160px;">
                <label style="font-size:11px;">Confidence</label>
                <select data-item-conf="${escapeHtml(it.promptKey)}" ${disabled}>
                  <option value="VERIFIED" ${it.confidenceStatus === 'VERIFIED' ? 'selected' : ''}>Verified</option>
                  <option value="ESTIMATED" ${it.confidenceStatus === 'ESTIMATED' ? 'selected' : ''}>Estimated</option>
                  <option value="NEEDS_RESEARCH" ${it.confidenceStatus === 'NEEDS_RESEARCH' ? 'selected' : ''}>Needs Research</option>
                </select>
              </div>
              ${
                it.canEdit !== false
                  ? `<button type="button" class="btn btn-primary btn-sm" data-save-item="${escapeHtml(it.promptKey)}">Save Anchor</button>`
                  : '<span class="muted" style="font-size:12px;">Read-Only</span>'
              }
            </div>
          </div>`;
        })
        .join('');

      itemsList.querySelectorAll('button[data-save-item]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const promptKey = btn.getAttribute('data-save-item');
          const orig = (sd.items || []).find((x) => x.promptKey === promptKey);
          if (!orig) return;
          const amtVal = Number(itemsList.querySelector(`input[data-item-amount="${promptKey}"]`)?.value || 0);
          const confVal = itemsList.querySelector(`select[data-item-conf="${promptKey}"]`)?.value || 'ESTIMATED';
          try {
            await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/items`, {
              method: 'POST',
              body: JSON.stringify({
                promptKey: orig.promptKey,
                title: orig.title,
                category: orig.category,
                accountClass: orig.accountClass,
                impactTier: orig.impactTier,
                confidenceStatus: confVal,
                amountCents: Math.round(amtVal * 100),
                cadence: orig.cadence,
                targetModule: orig.targetModule,
              }),
            });
            showFeedback(`Saved "${orig.title}".`, 'ok');
            await loadAll();
          } catch (err) {
            showFeedback(err.message, 'err');
          }
        });
      });
    }
  }

  const patSummary = document.getElementById('ob-patterns-summary');
  if (patSummary) {
    const pats = sd.detectedPatterns || [];
    patSummary.textContent = pats.length ? `Detected ${pats.length} recurring pattern(s) from staging rows.` : '';
  }

  // Cutover controls
  const cutoverDateInput = document.getElementById('ob-cutover-date');
  if (cutoverDateInput && !cutoverDateInput.value) {
    cutoverDateInput.value = new Date().toISOString().slice(0, 10);
  }
  const cutoverBtn = document.getElementById('ob-cutover-btn');
  const cutoverControls = document.getElementById('ob-cutover-controls');
  const permNote = document.getElementById('ob-cutover-perm-note');
  if (curState === 'LIVE') {
    cutoverControls?.classList.add('hidden');
  } else {
    cutoverControls?.classList.remove('hidden');
    if (cutoverBtn) cutoverBtn.disabled = !sd.canCommitCutover;
    if (permNote) permNote.classList.toggle('hidden', Boolean(sd.canCommitCutover));
  }

  // Refinement Queue
  const refList = document.getElementById('ob-refinements-list');
  if (refList) {
    const refs = sd.refinementQueue || [];
    if (!refs.length) {
      refList.innerHTML = '<p class="muted" style="font-size:12px;">No pending refinements. All estimates are verified.</p>';
    } else {
      refList.innerHTML = refs
        .map((r) => {
          const isResolved = String(r.status || '').toUpperCase() === 'RESOLVED';
          const estAmt = (Number(r.estimatedAmountCents ?? r.amountCents ?? 0) / 100).toFixed(2);
          return `<div class="system-access-box" style="padding:10px;border-radius:8px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div>
              <strong>${escapeHtml(r.title || r.promptKey)}</strong>
              <span class="badge ${isResolved ? 'badge-income' : 'badge-liability'}" style="margin-left:6px;">${escapeHtml(r.status)}</span>
              <div class="muted" style="font-size:12px;">Current baseline: $${estAmt}</div>
            </div>
            ${
              !isResolved && sd.canCommitCutover
                ? `<div style="display:flex;gap:8px;align-items:center;">
                    <input type="number" step="0.01" min="0" data-ref-amt="${escapeHtml(r.id)}" value="${estAmt}" style="width:120px;" />
                    <button type="button" class="btn btn-primary btn-sm" data-resolve-ref="${escapeHtml(r.id)}">Verify &amp; True-Up</button>
                  </div>`
                : ''
            }
          </div>`;
        })
        .join('');

      refList.querySelectorAll('button[data-resolve-ref]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const itemId = btn.getAttribute('data-resolve-ref');
          const confirmedAmt = Number(refList.querySelector(`input[data-ref-amt="${itemId}"]`)?.value || 0);
          try {
            await apiJson(
              `/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/refinements/${encodeURIComponent(itemId)}/resolve`,
              {
                method: 'POST',
                body: JSON.stringify({
                  confirmedAmountCents: Math.round(confirmedAmt * 100),
                  effectiveDate: new Date().toISOString().slice(0, 10),
                }),
              }
            );
            showFeedback('Refinement verified and Opening Balance true-up journal posted.', 'ok');
            await loadAll();
          } catch (err) {
            showFeedback(err.message, 'err');
          }
        });
      });
    }
  }
}

async function loadAll() {
  try {
    state.status = await apiJson('/api/v1/core/onboarding/status');
    state.bookId = state.status.bookId || 'default';
    if (state.status.hasSession) {
      state.sessionData = await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}`);
    } else {
      state.sessionData = null;
    }
    renderAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

document.getElementById('ob-start-btn')?.addEventListener('click', async () => {
  const bookProfile = document.getElementById('ob-profile-select')?.value || 'PERSONAL';
  try {
    await apiJson('/api/v1/core/onboarding/sessions', {
      method: 'POST',
      body: JSON.stringify({ bookId: state.bookId, bookProfile }),
    });
    showFeedback('Discovery session started.', 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

document.getElementById('ob-staging-ingest-btn')?.addEventListener('click', async () => {
  const raw = document.getElementById('ob-staging-csv')?.value || '';
  const rows = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [txDate, description, amt] = line.split(',').map((p) => p.trim());
      return { txDate, description: description || 'Transaction', amountCents: Math.round(Number(amt || 0) * 100) };
    })
    .filter((r) => r.txDate && Number.isFinite(r.amountCents));
  if (!rows.length) {
    showFeedback('Paste at least one valid YYYY-MM-DD,Description,Amount row.', 'err');
    return;
  }
  try {
    await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/staging`, {
      method: 'POST',
      body: JSON.stringify({ transactions: rows }),
    });
    showFeedback(`Ingested ${rows.length} staging transaction(s).`, 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

document.getElementById('ob-cutover-btn')?.addEventListener('click', async () => {
  const cutoverDate = document.getElementById('ob-cutover-date')?.value || new Date().toISOString().slice(0, 10);
  const allowKnownGapsOverride = Boolean(document.getElementById('ob-allow-gaps')?.checked);
  try {
    await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/cutover`, {
      method: 'POST',
      body: JSON.stringify({ cutoverDate, allowKnownGapsOverride }),
    });
    showFeedback('Starter Cutover committed! Opening Balance journal posted.', 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

async function submitModuleCalibration(startFromZero) {
  const modKey = state.focusModule || state.status?.uncalibratedModules?.[0];
  if (!modKey) return;
  const amount = Number(document.getElementById('ob-mod-cal-amount')?.value || 0);
  const confidenceStatus = document.getElementById('ob-mod-cal-confidence')?.value || 'VERIFIED';
  try {
    await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/module-calibrate`, {
      method: 'POST',
      body: JSON.stringify({
        moduleKey: modKey,
        startFromZero,
        amountCents: Math.round(amount * 100),
        confidenceStatus,
      }),
    });
    state.focusModule = '';
    showFeedback(`Calibrated ${modKey} module.`, 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

document.getElementById('ob-mod-cal-save-btn')?.addEventListener('click', () => submitModuleCalibration(false));
document.getElementById('ob-mod-cal-zero-btn')?.addEventListener('click', () => submitModuleCalibration(true));

(async () => {
  await mountErpNav({
    activeAppKey: 'erp',
    targetId: 'erp-nav-root',
    title: 'Entry.ERP Discovery',
    subtitle: 'Baseline Calibration & Starter Cutover',
  });
  await loadAll();
})();
