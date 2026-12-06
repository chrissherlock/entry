/**
 * Frontend controller for the Home Loan & Offset Daily Interest Audit workbench
 * inside Operations -> Loan & Offset Audit.
 */

export function initLoanAuditUI({ getState, api, ledgerUrl, hasPerm, showToast, escapeHtml }) {
  const root = document.getElementById('loan-audit-dialog');
  if (!root) {
    return { openDialog() {} };
  }

  let facilities = [];
  let activeFacilityId = null;
  let currentSchedule = null;
  let whatIfSchedule = null;
  let activeStatement = null;
  let filterMode = 'all'; // 'all' | 'changes'
  let inspectedDate = null;

  const els = {
    facilitySelect: document.getElementById('la-facility-select'),
    newFacilityToggle: document.getElementById('la-new-facility-toggle'),
    deleteFacilityBtn: document.getElementById('la-delete-facility-btn'),
    newFacilityCard: document.getElementById('la-new-facility-card'),
    newFacilityForm: document.getElementById('la-new-facility-form'),
    cancelNewFacilityBtn: document.getElementById('la-cancel-new-facility'),
    facilityName: document.getElementById('la-name'),
    loanAccSelect: document.getElementById('la-loan-account'),
    interestExpSelect: document.getElementById('la-interest-account'),
    accrualAccSelect: document.getElementById('la-accrual-account'),
    initOffsetAccSelect: document.getElementById('la-init-offset-account'),
    initOffsetRatio: document.getElementById('la-init-offset-ratio'),
    initRatePct: document.getElementById('la-init-rate-pct'),
    initRateDate: document.getElementById('la-init-rate-date'),
    dayCountBasis: document.getElementById('la-day-count-basis'),
    cutoffMode: document.getElementById('la-cutoff-mode'),
    offsetCapMode: document.getElementById('la-offset-cap-mode'),
    toleranceCents: document.getElementById('la-tolerance-cents'),
    emptyState: document.getElementById('la-empty-state'),
    workspace: document.getElementById('la-workspace'),
    termsMeta: document.getElementById('la-terms-meta'),
    ratesTbody: document.getElementById('la-rates-tbody'),
    rateForm: document.getElementById('la-rate-form'),
    rateDate: document.getElementById('la-rate-date'),
    ratePct: document.getElementById('la-rate-pct'),
    rateType: document.getElementById('la-rate-type'),
    rateNotes: document.getElementById('la-rate-notes'),
    offsetsTbody: document.getElementById('la-offsets-tbody'),
    offsetForm: document.getElementById('la-offset-form'),
    offsetAccount: document.getElementById('la-offset-account'),
    offsetRatio: document.getElementById('la-offset-ratio'),
    offsetFrom: document.getElementById('la-offset-from'),
    offsetTo: document.getElementById('la-offset-to'),
    rangeStart: document.getElementById('la-range-start'),
    rangeEnd: document.getElementById('la-range-end'),
    computeBtn: document.getElementById('la-compute-btn'),
    kpiExpected: document.getElementById('la-kpi-expected'),
    kpiExpectedSub: document.getElementById('la-kpi-expected-sub'),
    kpiActual: document.getElementById('la-kpi-actual'),
    kpiVariance: document.getElementById('la-kpi-variance'),
    kpiStatus: document.getElementById('la-kpi-status'),
    kpiAvgOffset: document.getElementById('la-kpi-avg-offset'),
    kpiAvgNet: document.getElementById('la-kpi-avg-net'),
    whatIfDayCount: document.getElementById('la-wi-day-count'),
    whatIfCutoff: document.getElementById('la-wi-cutoff'),
    whatIfCap: document.getElementById('la-wi-cap'),
    whatIfRatio: document.getElementById('la-wi-ratio'),
    whatIfRunBtn: document.getElementById('la-wi-run-btn'),
    whatIfClearBtn: document.getElementById('la-wi-clear-btn'),
    whatIfResult: document.getElementById('la-wi-result'),
    stmtForm: document.getElementById('la-stmt-form'),
    stmtStart: document.getElementById('la-stmt-start'),
    stmtEnd: document.getElementById('la-stmt-end'),
    stmtDate: document.getElementById('la-stmt-date'),
    stmtInterest: document.getElementById('la-stmt-interest'),
    stmtFees: document.getElementById('la-stmt-fees'),
    stmtNotes: document.getElementById('la-stmt-notes'),
    stmtsTbody: document.getElementById('la-stmts-tbody'),
    filterBtns: root.querySelectorAll('[data-la-filter]'),
    gridTbody: document.getElementById('la-grid-tbody'),
    dayDrawer: document.getElementById('la-day-drawer'),
    dayDrawerBody: document.getElementById('la-day-drawer-body'),
    dayDrawerClose: document.getElementById('la-day-drawer-close'),
  };

  function fmtMoney(num) {
    const val = Number(num || 0);
    const sign = val < 0 ? '-' : '';
    return `${sign}$${Math.abs(val).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function getActiveFacility() {
    return facilities.find((f) => Number(f.id) === Number(activeFacilityId)) || null;
  }

  function populateAccountSelects() {
    const accounts = getState()?.accounts || [];
    const liabilities = accounts.filter((a) => a.type === 'liability');
    const expenses = accounts.filter((a) => a.type === 'expense');
    const assets = accounts.filter((a) => a.type === 'asset');

    const renderOpts = (list, preferredCodes = [], allowBlank = false, blankLabel = '— None —') => {
      const sorted = [...list].sort((a, b) => String(a.code).localeCompare(String(b.code)));
      const head = allowBlank ? `<option value="">${escapeHtml(blankLabel)}</option>` : '';
      let selectedId = null;
      for (const code of preferredCodes) {
        const hit = sorted.find((a) => String(a.code) === code);
        if (hit) {
          selectedId = hit.id;
          break;
        }
      }
      return (
        head +
        sorted
          .map(
            (a) =>
              `<option value="${a.id}" ${a.id === selectedId ? 'selected' : ''}>${escapeHtml(a.code)} · ${escapeHtml(a.name)}</option>`
          )
          .join('')
      );
    };

    if (els.loanAccSelect) {
      els.loanAccSelect.innerHTML = renderOpts(liabilities.length ? liabilities : accounts, ['2200', '2100']);
    }
    if (els.interestExpSelect) {
      els.interestExpSelect.innerHTML = renderOpts(expenses.length ? expenses : accounts, ['5210', '5600']);
    }
    if (els.accrualAccSelect) {
      els.accrualAccSelect.innerHTML = renderOpts(liabilities, ['2210'], true, '— None (Optional) —');
    }
    if (els.initOffsetAccSelect) {
      els.initOffsetAccSelect.innerHTML = renderOpts(assets.length ? assets : accounts, ['1100', '1000', '1200'], true, '— None —');
    }
    if (els.offsetAccount) {
      els.offsetAccount.innerHTML = renderOpts(assets.length ? assets : accounts, ['1100', '1200', '1000']);
    }
  }

  function setDefaultDateRange() {
    const today = new Date();
    const y = today.getFullYear();
    const m = today.getMonth(); // 0-indexed
    const start = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
    if (els.rangeStart && !els.rangeStart.value) els.rangeStart.value = start;
    if (els.rangeEnd && !els.rangeEnd.value) els.rangeEnd.value = end;
    if (els.stmtStart && !els.stmtStart.value) els.stmtStart.value = start;
    if (els.stmtEnd && !els.stmtEnd.value) els.stmtEnd.value = end;
    if (els.stmtDate && !els.stmtDate.value) els.stmtDate.value = end;
    if (els.initRateDate && !els.initRateDate.value) els.initRateDate.value = start;
    if (els.rateDate && !els.rateDate.value) els.rateDate.value = start;
  }

  function renderFacilitySelector() {
    if (!els.facilitySelect) return;
    if (facilities.length === 0) {
      els.facilitySelect.innerHTML = '<option value="">No loan facilities configured</option>';
      els.deleteFacilityBtn?.classList.add('hidden');
      els.emptyState?.classList.remove('hidden');
      els.workspace?.classList.add('hidden');
      return;
    }
    if (!activeFacilityId || !facilities.some((f) => Number(f.id) === Number(activeFacilityId))) {
      activeFacilityId = facilities[0].id;
    }
    els.facilitySelect.innerHTML = facilities
      .map(
        (f) =>
          `<option value="${f.id}" ${Number(f.id) === Number(activeFacilityId) ? 'selected' : ''}>${escapeHtml(f.name)} (${escapeHtml(f.loanAccountCode || '')} ${escapeHtml(f.loanAccountName || '')})</option>`
      )
      .join('');
    els.deleteFacilityBtn?.classList.toggle('hidden', !hasPerm('transactions.create'));
    els.emptyState?.classList.add('hidden');
    els.workspace?.classList.remove('hidden');
  }

  function renderFacilityDetails() {
    const f = getActiveFacility();
    if (!f) return;

    if (els.termsMeta) {
      const basisLabel =
        f.dayCountBasis === 'actual_365_366'
          ? 'Actual/365-366'
          : f.dayCountBasis;
      const cutoffLabel = f.cutoffMode === 'next_business_day' ? 'Next Business Day' : 'Same Day';
      const capLabel = f.offsetCapMode === 'allow_negative_net' ? 'Allow Negative Net' : 'Cap at Loan ($0 floor)';
      els.termsMeta.innerHTML = `
        <span class="pill">Loan: <strong>${escapeHtml(f.loanAccountCode)} ${escapeHtml(f.loanAccountName)}</strong></span>
        <span class="pill">Interest Exp: <strong>${escapeHtml(f.interestExpenseAccountCode)} ${escapeHtml(f.interestExpenseAccountName)}</strong></span>
        <span class="pill">Day Count: <strong>${escapeHtml(basisLabel)}</strong></span>
        <span class="pill">Cutoff: <strong>${escapeHtml(cutoffLabel)}</strong></span>
        <span class="pill">Offset Cap: <strong>${escapeHtml(capLabel)}</strong></span>
        <span class="pill">Tolerance: <strong>&plusmn;${fmtMoney((f.varianceToleranceCents || 0) / 100)}</strong></span>
      `;
    }

    // Rate periods
    if (els.ratesTbody) {
      if (!f.ratePeriods || f.ratePeriods.length === 0) {
        els.ratesTbody.innerHTML = '<tr><td colspan="4" class="empty-state">No interest rate periods yet. Add one below.</td></tr>';
      } else {
        els.ratesTbody.innerHTML = f.ratePeriods
          .map(
            (r) => `
            <tr>
              <td class="code">${escapeHtml(r.effectiveDate)}</td>
              <td class="num code"><strong>${Number(r.annualRatePct).toFixed(4)}%</strong></td>
              <td>${escapeHtml(r.rateType)}${r.notes ? ` · <span class="muted">${escapeHtml(r.notes)}</span>` : ''}</td>
              <td class="num">
                <button type="button" class="btn btn-ghost btn-sm" data-del-rate="${r.id}">Remove</button>
              </td>
            </tr>`
          )
          .join('');
      }
    }

    // Offset links
    if (els.offsetsTbody) {
      if (!f.offsetLinks || f.offsetLinks.length === 0) {
        els.offsetsTbody.innerHTML = '<tr><td colspan="4" class="empty-state">No offset accounts linked.</td></tr>';
      } else {
        els.offsetsTbody.innerHTML = f.offsetLinks
          .map(
            (l) => `
            <tr>
              <td><strong>${escapeHtml(l.offsetAccountCode)}</strong> ${escapeHtml(l.offsetAccountName)}</td>
              <td class="num code">${Math.round(Number(l.offsetRatio) * 100)}%</td>
              <td class="code">${escapeHtml(l.activeFrom || 'Any')} &rarr; ${escapeHtml(l.activeTo || 'Ongoing')}</td>
              <td class="num">
                <button type="button" class="btn btn-ghost btn-sm" data-del-offset="${l.id}">Unlink</button>
              </td>
            </tr>`
          )
          .join('');
      }
    }

    // Statements history
    if (els.stmtsTbody) {
      if (!f.statements || f.statements.length === 0) {
        els.stmtsTbody.innerHTML = '<tr><td colspan="6" class="empty-state">No bank statements reconciled yet.</td></tr>';
      } else {
        els.stmtsTbody.innerHTML = f.statements
          .map((s) => {
            const badgeClass =
              s.status === 'matched'
                ? 'badge-ok'
                : s.status === 'variance_flagged'
                  ? 'badge-warn'
                  : 'badge-muted';
            const statusText =
              s.status === 'matched'
                ? 'Matched'
                : s.status === 'variance_flagged'
                  ? 'Variance Flagged'
                  : 'Unreconciled';
            return `
              <tr>
                <td class="code">${escapeHtml(s.periodStart)} &rarr; ${escapeHtml(s.periodEnd)}</td>
                <td class="num money">${fmtMoney(s.expectedInterestTotal)}</td>
                <td class="num money">${fmtMoney(s.actualInterestCharged)}</td>
                <td class="num money">${fmtMoney(s.varianceAmount)}</td>
                <td><span class="badge ${badgeClass}">${statusText}</span></td>
                <td class="num">
                  <button type="button" class="btn btn-ghost btn-sm" data-load-stmt="${s.id}">Inspect</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-del-stmt="${s.id}">Delete</button>
                </td>
              </tr>`;
          })
          .join('');
      }
    }
  }

  function renderScheduleSummaryAndGrid() {
    if (!currentSchedule) {
      if (els.gridTbody) {
        els.gridTbody.innerHTML =
          '<tr><td colspan="10" class="empty-state">Select a date range and click <strong>Compute Daily Schedule</strong>.</td></tr>';
      }
      return;
    }

    const s = currentSchedule.summary;
    if (els.kpiExpected) els.kpiExpected.textContent = fmtMoney(s.expectedInterestUnroundedHalfUpCent);
    if (els.kpiExpectedSub) {
      els.kpiExpectedSub.textContent = `Daily cent-rounded sum: ${fmtMoney(s.expectedInterestDailyCentRoundedSum)} (diff ${fmtMoney(s.roundingDifference)})`;
    }
    if (els.kpiAvgOffset) els.kpiAvgOffset.textContent = fmtMoney(s.averageDailyOffsetBalance);
    if (els.kpiAvgNet) els.kpiAvgNet.textContent = fmtMoney(s.averageNetPrincipal);

    if (activeStatement) {
      const actual = Number(activeStatement.actualInterestCharged || 0);
      const expected = Number(s.expectedInterestUnroundedHalfUpCent || 0);
      const variance = Math.round((actual - expected) * 100) / 100;
      const pct = expected !== 0 ? ((variance / expected) * 100).toFixed(2) : '0.00';
      if (els.kpiActual) els.kpiActual.textContent = fmtMoney(actual);
      if (els.kpiVariance) els.kpiVariance.textContent = `${fmtMoney(variance)} (${pct}%)`;
      if (els.kpiStatus) {
        const tol = (getActiveFacility()?.varianceToleranceCents ?? 2) / 100;
        const matched = Math.abs(variance) <= tol + 1e-9;
        els.kpiStatus.textContent = matched ? 'Matched' : 'Variance Flagged';
        els.kpiStatus.className = `badge ${matched ? 'badge-ok' : 'badge-warn'}`;
      }
    } else {
      if (els.kpiActual) els.kpiActual.textContent = '—';
      if (els.kpiVariance) els.kpiVariance.textContent = '—';
      if (els.kpiStatus) {
        els.kpiStatus.textContent = 'Unreconciled';
        els.kpiStatus.className = 'badge badge-muted';
      }
    }

    const rows =
      filterMode === 'changes'
        ? currentSchedule.rows.filter((r) => r.isChangeDay)
        : currentSchedule.rows;

    if (!els.gridTbody) return;
    if (rows.length === 0) {
      els.gridTbody.innerHTML = '<tr><td colspan="10" class="empty-state">No rows match this filter.</td></tr>';
      return;
    }

    els.gridTbody.innerHTML = rows
      .map(
        (r) => `
        <tr class="${r.isChangeDay ? 'la-change-row' : ''}">
          <td class="code">${escapeHtml(r.scheduleDate)}${r.rateChanged ? ' <span class="badge badge-warn">Rate</span>' : ''}</td>
          <td class="num code">${Number(r.annualRatePct).toFixed(2)}%</td>
          <td class="num money">${fmtMoney(r.closingLoanBalance)}</td>
          <td class="num money">${fmtMoney(r.closingOffsetBalance)}</td>
          <td class="num money">${fmtMoney(r.qualifyingOffsetBalance)}</td>
          <td class="num money"><strong>${fmtMoney(r.netPrincipal)}</strong></td>
          <td class="code" style="font-size: 12px;">${(r.dailyFactor * 100).toFixed(5)}% (/${r.dayDivisor})</td>
          <td class="num money">${fmtMoney(r.expectedInterest)}</td>
          <td class="num money">${fmtMoney(r.cumulativePeriodInterest)}</td>
          <td class="num">
            <button type="button" class="btn btn-ghost btn-sm" data-inspect-day="${escapeHtml(r.scheduleDate)}">Inspect</button>
          </td>
        </tr>`
      )
      .join('');

    renderWhatIfComparison();
    if (inspectedDate) renderDayDrawer(inspectedDate);
  }

  function renderWhatIfComparison() {
    if (!els.whatIfResult) return;
    if (!whatIfSchedule || !currentSchedule) {
      els.whatIfResult.classList.add('hidden');
      return;
    }
    const baseExp = currentSchedule.summary.expectedInterestUnroundedHalfUpCent;
    const wiExp = whatIfSchedule.summary.expectedInterestUnroundedHalfUpCent;
    const delta = Math.round((wiExp - baseExp) * 100) / 100;
    els.whatIfResult.classList.remove('hidden');
    els.whatIfResult.innerHTML = `
      <strong>What-If Preview:</strong>
      Baseline: <strong>${fmtMoney(baseExp)}</strong> &rarr;
      What-If (${escapeHtml(whatIfSchedule.summary.dayCountBasis)}, ${escapeHtml(whatIfSchedule.summary.cutoffMode)}, ${escapeHtml(whatIfSchedule.summary.offsetCapMode)}):
      <strong>${fmtMoney(wiExp)}</strong>
      &nbsp;·&nbsp; Delta: <strong>${delta >= 0 ? '+' : ''}${fmtMoney(delta)}</strong>
    `;
  }

  function renderDayDrawer(dateIso) {
    if (!els.dayDrawer || !els.dayDrawerBody || !currentSchedule) return;
    const row = currentSchedule.rows.find((r) => r.scheduleDate === dateIso);
    if (!row) {
      els.dayDrawer.classList.add('hidden');
      return;
    }
    inspectedDate = dateIso;
    const entries = (row.sourceEntryIds || [])
      .map((id) => currentSchedule.entryMetaById?.[id])
      .filter(Boolean);

    const offsetsHtml = (row.activeOffsetDetails || []).length
      ? row.activeOffsetDetails
          .map(
            (o) =>
              `<li><strong>${escapeHtml(o.offsetAccountName)}</strong>: ${fmtMoney(o.balance)} &times; ${Math.round(o.offsetRatio * 100)}% = <strong>${fmtMoney(o.qualifyingContribution)}</strong></li>`
          )
          .join('')
      : '<li class="muted">No active offset accounts on this date.</li>';

    const entriesHtml = entries.length
      ? entries
          .map(
            (e) =>
              `<li><code>#${e.id}</code> (${escapeHtml(e.entryDate)}, ${escapeHtml(e.entryType)}): ${escapeHtml(e.description)}</li>`
          )
          .join('')
      : '<li class="muted">No ledger movements posted on this date (balances carried forward).</li>';

    els.dayDrawerBody.innerHTML = `
      <div class="review-grid" style="margin-bottom: 12px;">
        <div class="review-item">
          <span class="stat-label">Date</span>
          <strong class="code">${escapeHtml(row.scheduleDate)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Loan Balance (Open / Move / Close)</span>
          <strong class="money">${fmtMoney(row.openingLoanBalance)} / ${row.loanMovements >= 0 ? '+' : ''}${fmtMoney(row.loanMovements)} / ${fmtMoney(row.closingLoanBalance)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Exact Formula</span>
          <strong class="code" style="font-size: 12px;">${escapeHtml(row.formulaText)}</strong>
        </div>
      </div>
      <div class="wizard-grid">
        <div>
          <h4 style="margin: 0 0 6px 0;">Active Offset Breakdown</h4>
          <ul style="margin: 0; padding-left: 18px;">${offsetsHtml}</ul>
        </div>
        <div>
          <h4 style="margin: 0 0 6px 0;">Linked Ledger Entries</h4>
          <ul style="margin: 0; padding-left: 18px;">${entriesHtml}</ul>
        </div>
      </div>
    `;
    els.dayDrawer.classList.remove('hidden');
  }

  async function computeCurrentSchedule() {
    const f = getActiveFacility();
    if (!f) return;
    const startDate = els.rangeStart?.value;
    const endDate = els.rangeEnd?.value;
    if (!startDate || !endDate) {
      showToast('Select both a start date and end date.', 'err');
      return;
    }
    try {
      const url = ledgerUrl(
        `/api/v1/loan-audit/facilities/${f.id}/schedule?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`
      );
      currentSchedule = await api(url);
      whatIfSchedule = null;
      inspectedDate = null;
      els.dayDrawer?.classList.add('hidden');
      renderScheduleSummaryAndGrid();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function loadFacilities() {
    try {
      const data = await api(ledgerUrl('/api/v1/loan-audit/facilities'));
      facilities = data.facilities || [];
      populateAccountSelects();
      setDefaultDateRange();
      renderFacilitySelector();
      if (getActiveFacility()) {
        renderFacilityDetails();
        await computeCurrentSchedule();
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  // Event listeners
  els.facilitySelect?.addEventListener('change', async () => {
    activeFacilityId = Number(els.facilitySelect.value) || null;
    activeStatement = null;
    renderFacilityDetails();
    await computeCurrentSchedule();
  });

  els.newFacilityToggle?.addEventListener('click', () => {
    populateAccountSelects();
    setDefaultDateRange();
    els.newFacilityCard?.classList.toggle('hidden');
  });

  els.cancelNewFacilityBtn?.addEventListener('click', () => {
    els.newFacilityCard?.classList.add('hidden');
  });

  els.newFacilityForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        name: els.facilityName.value.trim(),
        loanAccountId: Number(els.loanAccSelect.value),
        interestExpenseAccountId: Number(els.interestExpSelect.value),
        accrualLiabilityAccountId: els.accrualAccSelect.value ? Number(els.accrualAccSelect.value) : null,
        dayCountBasis: els.dayCountBasis.value,
        cutoffMode: els.cutoffMode.value,
        offsetCapMode: els.offsetCapMode.value,
        varianceToleranceCents: Number(els.toleranceCents.value || 2),
        initialRatePct: els.initRatePct.value !== '' ? Number(els.initRatePct.value) : undefined,
        initialRateEffectiveDate: els.initRateDate.value || undefined,
        initialOffsetAccountId: els.initOffsetAccSelect.value ? Number(els.initOffsetAccSelect.value) : undefined,
        initialOffsetRatio: els.initOffsetRatio.value !== '' ? Number(els.initOffsetRatio.value) / 100 : 1.0,
      };
      const res = await api(ledgerUrl('/api/v1/loan-audit/facilities'), {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      facilities = res.facilities || [];
      activeFacilityId = res.facility?.id || null;
      els.newFacilityForm.reset();
      els.newFacilityCard?.classList.add('hidden');
      renderFacilitySelector();
      renderFacilityDetails();
      await computeCurrentSchedule();
      showToast(`Created loan facility "${res.facility?.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.deleteFacilityBtn?.addEventListener('click', async () => {
    const f = getActiveFacility();
    if (!f) return;
    if (!window.confirm(`Delete loan facility "${f.name}" and its shadow audit schedules? Ledger entries are NOT affected.`)) {
      return;
    }
    try {
      const res = await api(ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}`), { method: 'DELETE' });
      facilities = res.facilities || [];
      activeFacilityId = facilities[0]?.id || null;
      currentSchedule = null;
      activeStatement = null;
      renderFacilitySelector();
      renderFacilityDetails();
      renderScheduleSummaryAndGrid();
      showToast(`Deleted loan facility "${f.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.rateForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = getActiveFacility();
    if (!f) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/rates`), {
        method: 'POST',
        body: JSON.stringify({
          effectiveDate: els.rateDate.value,
          annualRatePct: Number(els.ratePct.value),
          rateType: els.rateType.value,
          notes: els.rateNotes.value.trim(),
        }),
      });
      facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
      els.ratePct.value = '';
      els.rateNotes.value = '';
      renderFacilityDetails();
      await computeCurrentSchedule();
      showToast('Added interest rate period.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.ratesTbody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-rate]');
    const f = getActiveFacility();
    if (!btn || !f) return;
    try {
      const res = await api(
        ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/rates/${btn.dataset.delRate}`),
        { method: 'DELETE' }
      );
      facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
      renderFacilityDetails();
      await computeCurrentSchedule();
      showToast('Removed rate period.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.offsetForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = getActiveFacility();
    if (!f) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/offsets`), {
        method: 'POST',
        body: JSON.stringify({
          offsetAccountId: Number(els.offsetAccount.value),
          offsetRatio: Number(els.offsetRatio.value || 100) / 100,
          activeFrom: els.offsetFrom.value || null,
          activeTo: els.offsetTo.value || null,
        }),
      });
      facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
      renderFacilityDetails();
      await computeCurrentSchedule();
      showToast('Linked offset account.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.offsetsTbody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-offset]');
    const f = getActiveFacility();
    if (!btn || !f) return;
    try {
      const res = await api(
        ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/offsets/${btn.dataset.delOffset}`),
        { method: 'DELETE' }
      );
      facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
      renderFacilityDetails();
      await computeCurrentSchedule();
      showToast('Unlinked offset account.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.computeBtn?.addEventListener('click', () => {
    activeStatement = null;
    computeCurrentSchedule();
  });

  els.whatIfRunBtn?.addEventListener('click', async () => {
    const f = getActiveFacility();
    if (!f) return;
    const params = new URLSearchParams({
      startDate: els.rangeStart.value,
      endDate: els.rangeEnd.value,
      persist: 'false',
    });
    if (els.whatIfDayCount?.value) params.set('dayCountBasis', els.whatIfDayCount.value);
    if (els.whatIfCutoff?.value) params.set('cutoffMode', els.whatIfCutoff.value);
    if (els.whatIfCap?.value) params.set('offsetCapMode', els.whatIfCap.value);
    if (els.whatIfRatio?.value !== '') params.set('offsetRatio', String(Number(els.whatIfRatio.value) / 100));
    try {
      whatIfSchedule = await api(ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/schedule?${params.toString()}`));
      renderWhatIfComparison();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.whatIfClearBtn?.addEventListener('click', () => {
    whatIfSchedule = null;
    renderWhatIfComparison();
  });

  els.stmtForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = getActiveFacility();
    if (!f) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/statements`), {
        method: 'POST',
        body: JSON.stringify({
          periodStart: els.stmtStart.value,
          periodEnd: els.stmtEnd.value,
          statementDate: els.stmtDate.value || els.stmtEnd.value,
          actualInterestCharged: Number(els.stmtInterest.value),
          actualFeesCharged: Number(els.stmtFees.value || 0),
          notes: els.stmtNotes.value.trim(),
        }),
      });
      facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
      activeStatement = res.statement;
      currentSchedule = res.schedule;
      if (els.rangeStart) els.rangeStart.value = res.statement.periodStart;
      if (els.rangeEnd) els.rangeEnd.value = res.statement.periodEnd;
      renderFacilityDetails();
      renderScheduleSummaryAndGrid();
      showToast(
        `Statement reconciled: ${res.reconciliation.status === 'matched' ? 'Matched' : 'Variance Flagged'} (${fmtMoney(res.reconciliation.varianceAmount)}).`,
        res.reconciliation.status === 'matched' ? 'ok' : 'err'
      );
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.stmtsTbody?.addEventListener('click', async (e) => {
    const loadBtn = e.target.closest('[data-load-stmt]');
    const delBtn = e.target.closest('[data-del-stmt]');
    const f = getActiveFacility();
    if (!f) return;
    if (loadBtn) {
      const stmt = (f.statements || []).find((s) => Number(s.id) === Number(loadBtn.dataset.loadStmt));
      if (!stmt) return;
      activeStatement = stmt;
      if (els.rangeStart) els.rangeStart.value = stmt.periodStart;
      if (els.rangeEnd) els.rangeEnd.value = stmt.periodEnd;
      await computeCurrentSchedule();
      activeStatement = stmt;
      renderScheduleSummaryAndGrid();
    } else if (delBtn) {
      try {
        const res = await api(
          ledgerUrl(`/api/v1/loan-audit/facilities/${f.id}/statements/${delBtn.dataset.delStmt}`),
          { method: 'DELETE' }
        );
        facilities = facilities.map((x) => (x.id === f.id ? res.facility : x));
        if (activeStatement && Number(activeStatement.id) === Number(delBtn.dataset.delStmt)) {
          activeStatement = null;
        }
        renderFacilityDetails();
        renderScheduleSummaryAndGrid();
        showToast('Deleted statement.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  for (const btn of els.filterBtns) {
    btn.addEventListener('click', () => {
      filterMode = btn.dataset.laFilter || 'all';
      for (const b of els.filterBtns) b.classList.toggle('active', b === btn);
      renderScheduleSummaryAndGrid();
    });
  }

  els.gridTbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inspect-day]');
    if (!btn) return;
    renderDayDrawer(btn.dataset.inspectDay);
  });

  els.dayDrawerClose?.addEventListener('click', () => {
    inspectedDate = null;
    els.dayDrawer?.classList.add('hidden');
  });

  return {
    openDialog: loadFacilities,
  };
}
