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

const CATEGORY_STEP_LABELS = Object.freeze({
  BANKING: 'Banking & Cash',
  CASH: 'Banking & Cash',
  LIABILITIES: 'Loans & Credit Cards',
  LOANS: 'Loans & Credit Cards',
  DEBT: 'Loans & Credit Cards',
  INCOME: 'Work & Income',
  EXPENSES: 'Bills & Regular Spending',
  TAX: 'Tax & Super',
  LEASING: 'Leases & Vehicles',
  ASSETS: 'Home & Assets',
  INVENTORY: 'Inventory & Stock',
  INVESTMENTS: 'Investments',
});

const CONFIDENCE_LABELS = Object.freeze({
  VERIFIED: 'Known & Checked',
  ESTIMATED: 'Rough Guess',
  NEEDS_RESEARCH: 'To-Do Check',
});

const state = {
  bookId: 'default',
  status: null,
  sessionData: null,
  focusModule: new URLSearchParams(window.location.search).get('module') || '',
  currentStepIdx: 0,
  naPromptKeys: new Set(),
};

function showFeedback(msg, kind = 'ok') {
  const el = document.getElementById('ob-feedback');
  if (!el) return;
  el.textContent = msg;
  el.className = kind === 'err' ? 'feedback err' : 'feedback ok';
}

function buildSteps(items) {
  const grouped = new Map();
  for (const it of items) {
    const catKey = String(it.category || it.accountClass || 'GENERAL').toUpperCase();
    const label = CATEGORY_STEP_LABELS[catKey] || catKey.charAt(0) + catKey.slice(1).toLowerCase().replace(/_/g, ' ');
    if (!grouped.has(label)) grouped.set(label, []);
    grouped.get(label).push(it);
  }
  const steps = [];
  for (const [label, stepItems] of grouped.entries()) {
    steps.push({ kind: 'items', id: `cat:${label}`, label, items: stepItems });
  }
  steps.push({ kind: 'staging', id: 'staging', label: 'Recurring Bills (Optional)' });
  steps.push({ kind: 'cutover', id: 'cutover', label: 'Summary & Opening Balances' });
  return steps;
}

function updateProgressPills(items) {
  const total = items.length;
  const verified = items.filter((i) => i.confidenceStatus === 'VERIFIED').length;
  const estimated = items.filter((i) => i.confidenceStatus === 'ESTIMATED').length;
  const tasks = items.filter((i) => i.confidenceStatus === 'NEEDS_RESEARCH').length;
  const setNum = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setNum('ob-pill-total', total);
  setNum('ob-pill-verified', verified);
  setNum('ob-pill-estimated', estimated);
  setNum('ob-pill-tasks', tasks);
}

function renderAll() {
  const st = state.status;
  const sd = state.sessionData;
  const badge = document.getElementById('ob-state-badge');
  const startCard = document.getElementById('ob-start-card');
  const modCalCard = document.getElementById('ob-module-cal-card');
  const stepNav = document.getElementById('ob-step-nav');
  const itemsSec = document.getElementById('ob-items-section');
  const stagingSec = document.getElementById('ob-staging-section');
  const cutoverSec = document.getElementById('ob-cutover-section');

  const curState = sd?.session?.state || st?.state || 'NOT_STARTED';
  if (badge) {
    const friendlyState =
      curState === 'LIVE' ? 'Baseline Committed' : curState === 'NOT_STARTED' ? 'Ready to Start' : 'In Progress';
    badge.textContent = friendlyState;
    badge.className = curState === 'LIVE' ? 'badge badge-income' : 'badge badge-asset';
  }

  const calMod = state.focusModule || (st?.uncalibratedModules?.[0] || '');
  if (calMod && modCalCard) {
    modCalCard.classList.remove('hidden');
    const titleEl = document.getElementById('ob-module-cal-title');
    if (titleEl) titleEl.textContent = `Calibrate Module: ${calMod.toUpperCase()}`;
  } else {
    modCalCard?.classList.add('hidden');
  }

  if (!sd) {
    updateProgressPills([]);
    startCard?.classList.remove('hidden');
    stepNav?.classList.add('hidden');
    itemsSec?.classList.add('hidden');
    stagingSec?.classList.add('hidden');
    cutoverSec?.classList.add('hidden');
    const profSel = document.getElementById('ob-profile-select');
    if (profSel && st?.bookProfile) profSel.value = st.bookProfile;
    return;
  }

  const items = sd.items || [];
  updateProgressPills(items);
  startCard?.classList.add('hidden');

  const steps = buildSteps(items);
  if (state.currentStepIdx >= steps.length) state.currentStepIdx = steps.length - 1;
  if (state.currentStepIdx < 0) state.currentStepIdx = 0;
  const activeStep = steps[state.currentStepIdx];

  // Render horizontal step pills
  if (stepNav) {
    stepNav.classList.remove('hidden');
    stepNav.innerHTML = steps
      .map((s, idx) => {
        const isCurrent = idx === state.currentStepIdx;
        const isDone =
          s.kind === 'items' && s.items.length > 0 && s.items.every((it) => it.confidenceStatus === 'VERIFIED');
        return `<button type="button" class="lc-step-btn ${isDone ? 'step-done' : ''}" data-step-idx="${idx}" ${isCurrent ? 'aria-current="step"' : ''}>${idx + 1}. ${escapeHtml(s.label)}</button>`;
      })
      .join('');
    stepNav.querySelectorAll('[data-step-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.currentStepIdx = Number(btn.getAttribute('data-step-idx'));
        renderAll();
      });
    });
  }

  // Toggle visible section for active step
  itemsSec?.classList.toggle('hidden', activeStep.kind !== 'items');
  stagingSec?.classList.toggle('hidden', activeStep.kind !== 'staging');
  cutoverSec?.classList.toggle('hidden', activeStep.kind !== 'cutover');

  const scorePill = document.getElementById('ob-score-pill');
  if (scorePill && sd.scorecard) {
    const pct = Math.round(Number(sd.scorecard.readinessScorePct ?? sd.scorecard.completionPct ?? 0));
    scorePill.textContent = `Readiness: ${pct}% (${sd.scorecard.readyForCutover ? 'Ready' : 'In Progress'})`;
    scorePill.className = sd.scorecard.readyForCutover ? 'badge badge-income' : 'badge badge-liability';
  }

  if (activeStep.kind === 'items') {
    const kicker = document.getElementById('ob-step-kicker');
    const titleEl = document.getElementById('ob-step-title');
    const counter = document.getElementById('ob-step-counter');
    const prevBtn = document.getElementById('ob-step-prev');
    const nextBtn = document.getElementById('ob-step-next');
    if (kicker) kicker.textContent = `Step ${state.currentStepIdx + 1} of ${steps.length}`;
    if (titleEl) titleEl.textContent = activeStep.label;
    if (counter) counter.textContent = `Step ${state.currentStepIdx + 1} of ${steps.length}`;
    if (prevBtn) prevBtn.disabled = state.currentStepIdx === 0;
    if (nextBtn) {
      nextBtn.textContent =
        state.currentStepIdx < steps.length - 1 ? `Next: ${steps[state.currentStepIdx + 1].label} →` : 'Finish';
    }

    const itemsList = document.getElementById('ob-items-list');
    if (itemsList) {
      itemsList.innerHTML = activeStep.items
        .map((it) => {
          const amt = (Number(it.amountCents || 0) / 100).toFixed(2);
          const isNa =
            state.naPromptKeys.has(it.promptKey) ||
            (it.confidenceStatus === 'VERIFIED' && Number(it.amountCents || 0) === 0);
          const disabled = it.canEdit === false ? 'disabled' : '';
          const importanceTag =
            it.impactTier === 'BLOCKING_ANCHOR'
              ? '<span class="badge badge-liability">Key Starting Balance</span>'
              : '<span class="badge badge-asset">Optional Detail</span>';
          const statusLabel = isNa
            ? "Doesn't Apply"
            : CONFIDENCE_LABELS[it.confidenceStatus] || it.confidenceStatus;
          return `<div class="lc-q-card ${isNa ? 'is-na' : ''}" data-q-card="${escapeHtml(it.promptKey)}">
            <div class="lc-na-bar">
              <div>
                <strong style="font-size:15px;">${escapeHtml(it.title)}</strong>
                <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
                  ${importanceTag}
                  <span class="badge ${it.confidenceStatus === 'VERIFIED' ? 'badge-income' : 'badge-liability'}">${escapeHtml(statusLabel)}</span>
                </div>
              </div>
              ${
                it.canEdit !== false
                  ? `<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;cursor:pointer;">
                      <input type="checkbox" data-item-na="${escapeHtml(it.promptKey)}" ${isNa ? 'checked' : ''} />
                      <span>Doesn&rsquo;t Apply / None</span>
                    </label>`
                  : ''
              }
            </div>
            ${it.whereToLookHint ? `<p class="muted" style="margin:0 0 10px;font-size:13px;">Where to check: ${escapeHtml(it.whereToLookHint)}</p>` : ''}
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;">
              <div class="field" style="margin:0;width:160px;">
                <label style="font-size:12px;">Current Balance / Amount ($)</label>
                <input type="number" step="0.01" min="0" data-item-amount="${escapeHtml(it.promptKey)}" value="${amt}" ${disabled || (isNa ? 'disabled' : '')} />
              </div>
              <div class="field" style="margin:0;width:210px;">
                <label style="font-size:12px;">How sure are you?</label>
                <select data-item-conf="${escapeHtml(it.promptKey)}" ${disabled || (isNa ? 'disabled' : '')}>
                  <option value="VERIFIED" ${it.confidenceStatus === 'VERIFIED' ? 'selected' : ''}>Known &amp; Checked</option>
                  <option value="ESTIMATED" ${it.confidenceStatus === 'ESTIMATED' ? 'selected' : ''}>Rough Guess (Refine Later)</option>
                  <option value="NEEDS_RESEARCH" ${it.confidenceStatus === 'NEEDS_RESEARCH' ? 'selected' : ''}>Need to Look This Up</option>
                </select>
              </div>
              ${
                it.canEdit !== false
                  ? `<button type="button" class="btn btn-primary btn-sm" data-save-item="${escapeHtml(it.promptKey)}" ${isNa ? 'disabled' : ''}>Save</button>`
                  : '<span class="muted" style="font-size:12px;">Read-Only</span>'
              }
            </div>
          </div>`;
        })
        .join('');

      const persistItem = async (orig, amountCents, confidenceStatus, msg) => {
        try {
          await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/items`, {
            method: 'POST',
            body: JSON.stringify({
              promptKey: orig.promptKey,
              title: orig.title,
              category: orig.category,
              accountClass: orig.accountClass,
              impactTier: orig.impactTier,
              confidenceStatus,
              amountCents,
              cadence: orig.cadence,
              targetModule: orig.targetModule,
            }),
          });
          showFeedback(msg, 'ok');
          await loadAll();
        } catch (err) {
          showFeedback(err.message, 'err');
        }
      };

      itemsList.querySelectorAll('input[data-item-na]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const promptKey = chk.getAttribute('data-item-na');
          const orig = items.find((x) => x.promptKey === promptKey);
          if (!orig) return;
          if (chk.checked) {
            state.naPromptKeys.add(promptKey);
            await persistItem(orig, 0, 'VERIFIED', `Marked "${orig.title}" as Doesn't Apply / None.`);
          } else {
            state.naPromptKeys.delete(promptKey);
            await persistItem(orig, 0, 'NEEDS_RESEARCH', `Re-opened "${orig.title}" for entry.`);
          }
        });
      });

      itemsList.querySelectorAll('button[data-save-item]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const promptKey = btn.getAttribute('data-save-item');
          const orig = items.find((x) => x.promptKey === promptKey);
          if (!orig) return;
          const amtVal = Number(itemsList.querySelector(`input[data-item-amount="${promptKey}"]`)?.value || 0);
          const confVal = itemsList.querySelector(`select[data-item-conf="${promptKey}"]`)?.value || 'ESTIMATED';
          state.naPromptKeys.delete(promptKey);
          await persistItem(orig, Math.round(amtVal * 100), confVal, `Saved "${orig.title}".`);
        });
      });
    }
  }

  const patSummary = document.getElementById('ob-patterns-summary');
  if (patSummary) {
    const pats = sd.detectedPatterns || [];
    patSummary.textContent = pats.length ? `Spotted ${pats.length} recurring pattern(s) from your pasted rows.` : '';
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
      refList.innerHTML = '<p class="muted" style="font-size:13px;">All caught up — no rough guesses or lookups left.</p>';
    } else {
      refList.innerHTML = refs
        .map((r) => {
          const curAmt = (Number(r.amountCents || 0) / 100).toFixed(2);
          return `<div class="lc-q-card" style="padding:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
              <strong>${escapeHtml(r.label)}</strong>
              <span class="badge badge-liability">${escapeHtml(CONFIDENCE_LABELS[r.confidenceStatus] || r.confidenceStatus)} · $${curAmt}</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
              <div class="field" style="margin:0;width:150px;">
                <label style="font-size:11px;">Verified Amount ($)</label>
                <input type="number" step="0.01" min="0" data-ref-amount="${escapeHtml(r.id)}" value="${curAmt}" ${sd.canCommitCutover ? '' : 'disabled'} />
              </div>
              <div class="field" style="margin:0;flex:1;min-width:180px;">
                <label style="font-size:11px;">Where Verified / Note</label>
                <input type="text" data-ref-note="${escapeHtml(r.id)}" placeholder="e.g. Verified on July bank statement" ${sd.canCommitCutover ? '' : 'disabled'} />
              </div>
              ${
                sd.canCommitCutover
                  ? `<button type="button" class="btn btn-primary btn-sm" data-resolve-ref="${escapeHtml(r.id)}">Confirm &amp; Update</button>`
                  : ''
              }
            </div>
          </div>`;
        })
        .join('');

      refList.querySelectorAll('button[data-resolve-ref]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const itemId = btn.getAttribute('data-resolve-ref');
          const amt = Number(refList.querySelector(`input[data-ref-amount="${itemId}"]`)?.value || 0);
          const note = refList.querySelector(`input[data-ref-note="${itemId}"]`)?.value || '';
          try {
            await apiJson(
              `/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/refinements/${encodeURIComponent(itemId)}/resolve`,
              {
                method: 'POST',
                body: JSON.stringify({
                  verifiedAmountCents: Math.round(amt * 100),
                  resolutionNote: note,
                }),
              }
            );
            showFeedback('Updated and verified opening balance.', 'ok');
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

document.getElementById('ob-step-prev')?.addEventListener('click', () => {
  state.currentStepIdx = Math.max(0, state.currentStepIdx - 1);
  renderAll();
});

document.getElementById('ob-step-next')?.addEventListener('click', () => {
  state.currentStepIdx += 1;
  renderAll();
});

document.querySelectorAll('[data-ob-nav]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const dir = btn.getAttribute('data-ob-nav');
    state.currentStepIdx += dir === 'prev' ? -1 : 1;
    renderAll();
  });
});

document.getElementById('ob-export-json-btn')?.addEventListener('click', () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    bookId: state.bookId,
    session: state.sessionData?.session || null,
    items: state.sessionData?.items || [],
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `entry-checkin-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showFeedback('Downloaded check-in progress (.JSON).', 'ok');
});

document.getElementById('ob-import-json-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const importedItems = Array.isArray(parsed.items) ? parsed.items : [];
    if (!state.sessionData) {
      await apiJson('/api/v1/core/onboarding/sessions', {
        method: 'POST',
        body: JSON.stringify({ bookId: state.bookId, bookProfile: parsed.session?.bookProfile || 'PERSONAL' }),
      });
    }
    let saved = 0;
    for (const it of importedItems) {
      if (!it.promptKey) continue;
      await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/items`, {
        method: 'POST',
        body: JSON.stringify({
          promptKey: it.promptKey,
          title: it.title,
          category: it.category,
          accountClass: it.accountClass,
          impactTier: it.impactTier,
          confidenceStatus: it.confidenceStatus || 'ESTIMATED',
          amountCents: Number(it.amountCents || 0),
          cadence: it.cadence,
          targetModule: it.targetModule,
        }),
      });
      saved += 1;
    }
    showFeedback(`Restored ${saved} item(s) from ${file.name}.`, 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(`Could not open JSON file: ${err.message}`, 'err');
  } finally {
    e.target.value = '';
  }
});

document.getElementById('ob-start-btn')?.addEventListener('click', async () => {
  const profile = document.getElementById('ob-profile-select')?.value || 'PERSONAL';
  try {
    await apiJson('/api/v1/core/onboarding/sessions', {
      method: 'POST',
      body: JSON.stringify({ bookId: state.bookId, bookProfile: profile }),
    });
    state.currentStepIdx = 0;
    showFeedback('Check-in started — answer one step at a time.', 'ok');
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
      const [txDate, description, amountStr] = line.split(',').map((s) => (s || '').trim());
      return { txDate, description, amountCents: Math.round(Number(amountStr || 0) * 100) };
    })
    .filter((r) => r.txDate && r.description && Number.isFinite(r.amountCents));
  if (!rows.length) {
    showFeedback('Please paste at least one valid CSV row (YYYY-MM-DD,Description,Amount).', 'err');
    return;
  }
  try {
    const res = await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/staging`, {
      method: 'POST',
      body: JSON.stringify({ rows }),
    });
    showFeedback(`Scanned ${res.inserted} row(s) and spotted ${(res.detectedPatterns || []).length} recurring pattern(s).`, 'ok');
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
    showFeedback('Opening balances committed! You can refine any rough guesses anytime.', 'ok');
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

async function submitModuleCal(amountCents, confidenceStatus) {
  const modKey = state.focusModule || state.status?.uncalibratedModules?.[0];
  if (!modKey) return;
  try {
    await apiJson(`/api/v1/core/onboarding/sessions/${encodeURIComponent(state.bookId)}/module-calibrate`, {
      method: 'POST',
      body: JSON.stringify({ moduleKey: modKey, amountCents, confidenceStatus }),
    });
    showFeedback(`Module "${modKey}" calibrated.`, 'ok');
    state.focusModule = '';
    await loadAll();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

document.getElementById('ob-mod-cal-save-btn')?.addEventListener('click', () => {
  const amt = Number(document.getElementById('ob-mod-cal-amount')?.value || 0);
  const conf = document.getElementById('ob-mod-cal-confidence')?.value || 'VERIFIED';
  submitModuleCal(Math.round(amt * 100), conf);
});

document.getElementById('ob-mod-cal-zero-btn')?.addEventListener('click', () => {
  submitModuleCal(0, 'VERIFIED');
});

mountErpNav({
  activeAppKey: 'erp',
  subtitle: 'Financial Check-In & Opening Balances',
}).then(() => loadAll());
