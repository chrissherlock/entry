/**
 * Frontend controller for the Salary-Packaged Novated Leases & Tax Savings
 * workbench inside Operations -> Novated Leases.
 */

export function initNovatedLeaseUI({ getState, api, ledgerUrl, hasPerm, showToast, escapeHtml }) {
  const root = document.getElementById('novated-leases-dialog');
  if (!root) {
    return { openDialog() {} };
  }

  let accounts = [];
  let activeAccountId = null;
  let lastTaxReport = null;
  let settlingLeaseId = null;

  const els = {
    accountSelect: document.getElementById('nl-account-select'),
    newAccountToggle: document.getElementById('nl-new-account-toggle'),
    deleteAccountBtn: document.getElementById('nl-delete-account-btn'),
    newAccountCard: document.getElementById('nl-new-account-card'),
    newAccountForm: document.getElementById('nl-new-account-form'),
    cancelNewAccount: document.getElementById('nl-cancel-new-account'),
    empName: document.getElementById('nl-emp-name'),
    employerName: document.getElementById('nl-employer-name'),
    providerName: document.getElementById('nl-provider-name'),
    accountRef: document.getElementById('nl-account-ref'),
    payFreq: document.getElementById('nl-pay-freq'),
    adminFee: document.getElementById('nl-admin-fee'),
    emptyState: document.getElementById('nl-empty-state'),
    workspace: document.getElementById('nl-workspace'),
    kpiPreTax: document.getElementById('nl-kpi-pretax'),
    kpiPostTax: document.getElementById('nl-kpi-posttax'),
    kpiTotalPay: document.getElementById('nl-kpi-total-pay'),
    kpiPoolBal: document.getElementById('nl-kpi-pool-bal'),
    fleetCards: document.getElementById('nl-fleet-cards'),
    addVehicleToggle: document.getElementById('nl-add-vehicle-toggle'),
    addVehicleCard: document.getElementById('nl-add-vehicle-card'),
    addVehicleForm: document.getElementById('nl-add-vehicle-form'),
    cancelAddVehicle: document.getElementById('nl-cancel-add-vehicle'),
    vehLabel: document.getElementById('nl-veh-label'),
    vehFinancier: document.getElementById('nl-veh-financier'),
    vehStatus: document.getElementById('nl-veh-status'),
    vehStart: document.getElementById('nl-veh-start'),
    vehEnd: document.getElementById('nl-veh-end'),
    vehFbtCost: document.getElementById('nl-veh-fbt-cost'),
    vehFbtTreatment: document.getElementById('nl-veh-fbt-treatment'),
    vehMonthlyNet: document.getElementById('nl-veh-monthly-net'),
    vehMonthlyGst: document.getElementById('nl-veh-monthly-gst'),
    vehResidualInc: document.getElementById('nl-veh-residual-inc'),
    vehResidualAcc: document.getElementById('nl-veh-residual-acc'),
    vehPoolAcc: document.getElementById('nl-veh-pool-acc'),
    settlementCard: document.getElementById('nl-settlement-card'),
    settlementTitle: document.getElementById('nl-settlement-title'),
    settlementForm: document.getElementById('nl-settlement-form'),
    settlementCancel: document.getElementById('nl-settlement-cancel'),
    settleStatus: document.getElementById('nl-settle-status'),
    settleDate: document.getElementById('nl-settle-date'),
    settleInsurer: document.getElementById('nl-settle-insurer'),
    settleContract: document.getElementById('nl-settle-contract'),
    settlePoolRefund: document.getElementById('nl-settle-pool-refund'),
    settleNotes: document.getElementById('nl-settle-notes'),
    schedForm: document.getElementById('nl-sched-form'),
    schedLease: document.getElementById('nl-sched-lease'),
    schedFrom: document.getElementById('nl-sched-from'),
    schedTo: document.getElementById('nl-sched-to'),
    schedComp: document.getElementById('nl-sched-comp'),
    schedTax: document.getElementById('nl-sched-tax'),
    schedAmount: document.getElementById('nl-sched-amount'),
    schedTbody: document.getElementById('nl-sched-tbody'),
    importText: document.getElementById('nl-import-text'),
    importFrom: document.getElementById('nl-import-from'),
    importLease: document.getElementById('nl-import-lease'),
    importBtn: document.getElementById('nl-import-btn'),
    eventForm: document.getElementById('nl-event-form'),
    evDate: document.getElementById('nl-ev-date'),
    evType: document.getElementById('nl-ev-type'),
    evLease: document.getElementById('nl-ev-lease'),
    evPreTax: document.getElementById('nl-ev-pretax'),
    evPostTax: document.getElementById('nl-ev-posttax'),
    evGst: document.getElementById('nl-ev-gst'),
    evMemo: document.getElementById('nl-ev-memo'),
    eventsTbody: document.getElementById('nl-events-tbody'),
    poolSummary: document.getElementById('nl-pool-summary'),
    taxPeriodType: document.getElementById('nl-tax-period-type'),
    taxYear: document.getElementById('nl-tax-year'),
    taxGross: document.getElementById('nl-tax-gross'),
    taxRunBtn: document.getElementById('nl-tax-run-btn'),
    taxOutput: document.getElementById('nl-tax-output'),
  };

  function fmtMoney(num) {
    const val = Number(num || 0);
    const sign = val < 0 ? '-' : '';
    return `${sign}$${Math.abs(val).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function getActiveAccount() {
    return accounts.find((a) => Number(a.id) === Number(activeAccountId)) || null;
  }

  function populateLedgerAccountSelects() {
    const ledgerAccounts = getState()?.accounts || [];
    const sorted = [...ledgerAccounts].sort((a, b) => String(a.code).localeCompare(String(b.code)));
    const buildOpts = (list, preferredCodes) => {
      let chosenId = null;
      for (const c of preferredCodes) {
        const hit = list.find((a) => String(a.code) === c);
        if (hit) {
          chosenId = hit.id;
          break;
        }
      }
      return (
        '<option value="">— None (Optional) —</option>' +
        list
          .map(
            (a) =>
              `<option value="${a.id}" ${a.id === chosenId ? 'selected' : ''}>${escapeHtml(a.code)} · ${escapeHtml(a.name)}</option>`
          )
          .join('')
      );
    };
    const assets = sorted.filter((a) => a.type === 'asset');
    const assetsAndLiabs = sorted.filter((a) => a.type === 'asset' || a.type === 'liability');
    if (els.vehResidualAcc) els.vehResidualAcc.innerHTML = buildOpts(assets, ['1260']);
    if (els.vehPoolAcc) els.vehPoolAcc.innerHTML = buildOpts(assetsAndLiabs, ['1310', '2300']);
  }

  function populateVehicleSelects() {
    const acc = getActiveAccount();
    const leases = acc?.leases || [];
    const opts =
      '<option value="">Account-Level (All / Admin)</option>' +
      leases.map((l) => `<option value="${l.id}">${escapeHtml(l.vehicleLabel)} (${escapeHtml(l.status)})</option>`).join('');
    if (els.schedLease) els.schedLease.innerHTML = opts;
    if (els.importLease) els.importLease.innerHTML = opts;
    if (els.evLease) els.evLease.innerHTML = opts;
  }

  function renderAccountSelector() {
    if (!els.accountSelect) return;
    if (accounts.length === 0) {
      els.accountSelect.innerHTML = '<option value="">No packaging accounts configured</option>';
      els.deleteAccountBtn?.classList.add('hidden');
      els.emptyState?.classList.remove('hidden');
      els.workspace?.classList.add('hidden');
      return;
    }
    if (!activeAccountId || !accounts.some((a) => Number(a.id) === Number(activeAccountId))) {
      activeAccountId = accounts[0].id;
    }
    els.accountSelect.innerHTML = accounts
      .map(
        (a) =>
          `<option value="${a.id}" ${Number(a.id) === Number(activeAccountId) ? 'selected' : ''}>${escapeHtml(a.employeeName)} — ${escapeHtml(a.providerName)} (${escapeHtml(a.payFrequency)})</option>`
      )
      .join('');
    els.deleteAccountBtn?.classList.toggle('hidden', !hasPerm('novated_leases.manage'));
    els.emptyState?.classList.add('hidden');
    els.workspace?.classList.remove('hidden');
  }

  function renderWorkspace() {
    const acc = getActiveAccount();
    if (!acc) return;
    populateVehicleSelects();

    const ded = acc.activeDeductions || {};
    const pool = acc.poolReconciliation || {};
    if (els.kpiPreTax) els.kpiPreTax.textContent = `${fmtMoney(ded.preTaxPerPay)} / pay`;
    if (els.kpiPostTax) els.kpiPostTax.textContent = `${fmtMoney(ded.postTaxPerPay)} / pay`;
    if (els.kpiTotalPay) {
      els.kpiTotalPay.textContent = `${fmtMoney(ded.totalPerPay)} / pay (${fmtMoney(ded.annualizedTotal)}/yr)`;
    }
    if (els.kpiPoolBal) els.kpiPoolBal.textContent = fmtMoney(pool.estimatedPoolBalance);

    // Fleet Cards
    if (els.fleetCards) {
      if (!acc.leases || acc.leases.length === 0) {
        els.fleetCards.innerHTML =
          '<div class="empty-state">No vehicles added yet. Click <strong>+ Add Vehicle</strong> to add a novated lease.</div>';
      } else {
        const todayMs = Date.now();
        els.fleetCards.innerHTML = acc.leases
          .map((l) => {
            const endMs = Date.parse(l.terminationDate || l.leaseEndDate);
            const daysLeft = Number.isFinite(endMs) ? Math.ceil((endMs - todayMs) / 86400000) : null;
            const badgeClass =
              l.status === 'active'
                ? 'badge-ok'
                : l.status === 'written_off' || l.status === 'terminating'
                  ? 'badge-warn'
                  : 'badge-muted';
            const resText = l.residualAccount
              ? `${fmtMoney(l.residualAccount.balance)} / ${fmtMoney(l.residualValueIncGst)} (${l.residualProgressPct}%)`
              : `Target: ${fmtMoney(l.residualValueIncGst)}`;
            const poolText = l.poolAccount
              ? ` · Linked Pool (${escapeHtml(l.poolAccount.code)}): <strong>${fmtMoney(l.poolAccount.balance)}</strong>`
              : '';
            const settleSummary =
              l.status === 'written_off' || l.status === 'closed'
                ? `<div class="muted" style="font-size: 12px; margin-top: 6px;">Ended ${escapeHtml(l.terminationDate || l.leaseEndDate)}${
                    l.settlementContractPayout !== null
                      ? ` · Insurer: ${fmtMoney(l.settlementInsurerPayout)} · Payout: ${fmtMoney(l.settlementContractPayout)} · Pool Refund: ${fmtMoney(l.settlementPoolRefund)}`
                      : ''
                  }</div>`
                : '';

            return `
              <div class="card" style="padding: 14px;">
                <div class="card-header" style="margin-bottom: 8px;">
                  <div>
                    <strong>${escapeHtml(l.vehicleLabel)}</strong>
                    <span class="badge ${badgeClass}" style="margin-left: 6px;">${escapeHtml(l.status)}</span>
                    <div class="muted" style="font-size: 12px;">
                      ${escapeHtml(l.financierName || 'Financier N/A')} · ${escapeHtml(l.leaseStartDate)} &rarr; ${escapeHtml(l.leaseEndDate)}
                      ${l.status === 'active' && daysLeft !== null ? ` (${daysLeft > 0 ? `${daysLeft}d left` : 'Ended'})` : ''}
                    </div>
                  </div>
                  <div class="actions" style="margin-top: 0;">
                    <button type="button" class="btn btn-ghost btn-sm" data-nl-edit-lease="${l.id}">Edit</button>
                    ${
                      l.status === 'active' || l.status === 'terminating'
                        ? `<button type="button" class="btn btn-ghost btn-sm" data-nl-settle="${l.id}">Write-Off / Terminate…</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-ghost btn-sm" data-nl-del-lease="${l.id}">Delete</button>
                  </div>
                </div>
                <div style="font-size: 13px;">
                  Monthly Finance: <strong>${fmtMoney(l.monthlyLeaseNet)}</strong> + GST <strong>${fmtMoney(l.monthlyLeaseGst)}</strong>
                  · FBT: <code>${escapeHtml(l.fbtTreatment)}</code> (ECM Target: <strong>${fmtMoney(l.annualEcmTarget)}/yr</strong>)${poolText}
                </div>
                <div style="margin-top: 8px; font-size: 12px;">
                  Residual Savings: <strong>${resText}</strong>
                  <div style="height: 6px; border-radius: 999px; background: var(--surface-subtle); margin-top: 4px; overflow: hidden;">
                    <div style="height: 100%; width: ${Math.min(100, Math.max(0, l.residualProgressPct))}%; background: var(--primary);"></div>
                  </div>
                </div>
                ${settleSummary}
              </div>`;
          })
          .join('');
      }
    }

    // Schedules table
    if (els.schedTbody) {
      if (!acc.schedules || acc.schedules.length === 0) {
        els.schedTbody.innerHTML =
          '<tr><td colspan="6" class="empty-state">No deduction schedule lines yet. Add components below or paste a confirmation report.</td></tr>';
      } else {
        const leaseMap = new Map((acc.leases || []).map((l) => [l.id, l.vehicleLabel]));
        els.schedTbody.innerHTML = acc.schedules
          .map(
            (s) => `
            <tr>
              <td>${escapeHtml(s.novatedLeaseId ? leaseMap.get(s.novatedLeaseId) || `Lease #${s.novatedLeaseId}` : 'Account-Level')}</td>
              <td class="code">${escapeHtml(s.componentType)}</td>
              <td><span class="badge ${s.taxType === 'pre_tax' ? 'badge-ok' : 'badge-muted'}">${escapeHtml(s.taxType)}</span></td>
              <td class="code">${escapeHtml(s.effectiveFrom)} &rarr; ${escapeHtml(s.effectiveTo || 'Ongoing')}</td>
              <td class="num money"><strong>${fmtMoney(s.amountPerPay)}</strong></td>
              <td class="num"><button type="button" class="btn btn-ghost btn-sm" data-nl-del-sched="${s.id}">Remove</button></td>
            </tr>`
          )
          .join('');
      }
    }

    // Pool reconciliation summary + events table
    if (els.poolSummary) {
      els.poolSummary.innerHTML = `
        <div class="review-item"><span class="stat-label">Payroll Inflows</span><strong class="money">${fmtMoney(pool.totalPayrollInflows)}</strong></div>
        <div class="review-item"><span class="stat-label">Financier Payments</span><strong class="money">${fmtMoney(pool.financierPaymentsOut)}</strong></div>
        <div class="review-item"><span class="stat-label">Running Costs &amp; Reimb.</span><strong class="money">${fmtMoney((pool.runningCostDisbursementsOut || 0) + (pool.employeeReimbursementsOut || 0))}</strong></div>
        <div class="review-item"><span class="stat-label">GST Credits Logged</span><strong class="money">${fmtMoney(pool.totalGstCredits)}</strong></div>
        <div class="review-item"><span class="stat-label">Estimated Pool Balance</span><strong class="money">${fmtMoney(pool.estimatedPoolBalance)}</strong></div>
      `;
    }

    if (els.eventsTbody) {
      if (!acc.events || acc.events.length === 0) {
        els.eventsTbody.innerHTML =
          '<tr><td colspan="7" class="empty-state">No payroll or provider events recorded yet.</td></tr>';
      } else {
        els.eventsTbody.innerHTML = acc.events
          .map(
            (ev) => `
            <tr>
              <td class="code">${escapeHtml(ev.eventDate)}</td>
              <td class="code">${escapeHtml(ev.eventType)}</td>
              <td class="num money">${fmtMoney(ev.preTaxAmount)}</td>
              <td class="num money">${fmtMoney(ev.postTaxAmount)}</td>
              <td class="num money">${fmtMoney(ev.gstCreditAmount)}</td>
              <td>${escapeHtml(ev.memo || '')}</td>
              <td class="num"><button type="button" class="btn btn-ghost btn-sm" data-nl-del-ev="${ev.id}">Delete</button></td>
            </tr>`
          )
          .join('');
      }
    }
  }

  function renderTaxSavingsReport() {
    if (!els.taxOutput || !lastTaxReport) return;
    const { period, report } = lastTaxReport;
    els.taxOutput.innerHTML = `
      <div class="review-grid" style="margin-bottom: 12px;">
        <div class="review-item">
          <span class="stat-label">Period (${escapeHtml(period.label)})</span>
          <strong class="code">${escapeHtml(period.startDate)} &rarr; ${escapeHtml(period.endDate)}</strong>
          <span class="muted" style="font-size: 11px;">Source: ${report.sourceMode === 'actual_events' ? 'Actual logged events' : 'Projected from active schedules'}</span>
        </div>
        <div class="review-item">
          <span class="stat-label">Pre-Tax / Post-Tax ECM</span>
          <strong class="money">${fmtMoney(report.preTaxSacrifice)} / ${fmtMoney(report.postTaxEcm)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Income Tax + Medicare Saved</span>
          <strong class="money" style="color: var(--ok);">${fmtMoney(report.incomeTaxSaved)}</strong>
          <span class="muted" style="font-size: 11px;">Effective rate: ${(report.effectiveMarginalRate * 100).toFixed(1)}%</span>
        </div>
        <div class="review-item">
          <span class="stat-label">Net GST Credits Captured</span>
          <strong class="money" style="color: var(--ok);">${fmtMoney(report.netGstSaved)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Net Package Cost vs. Out-of-Pocket</span>
          <strong class="money">${fmtMoney(report.netPackageCashOutflow)} vs. ${fmtMoney(report.counterfactualAfterTaxCost)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">True Net Benefit</span>
          <strong class="money" style="color: var(--ok);">${fmtMoney(report.actualNetBenefit)} (${report.effectiveSavingsPct}%)</strong>
        </div>
      </div>
      <p class="muted" style="margin: 0; font-size: 12px;">${escapeHtml(report.rfbaAdvisory)}</p>
    `;
  }

  async function runTaxSavingsReport() {
    const acc = getActiveAccount();
    if (!acc) return;
    const params = new URLSearchParams({
      periodType: els.taxPeriodType?.value || 'au_fy',
      year: els.taxYear?.value || '2027',
      grossAnnualIncome: els.taxGross?.value || '110000',
    });
    try {
      lastTaxReport = await api(
        ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/tax-savings?${params.toString()}`)
      );
      renderTaxSavingsReport();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function loadAccounts() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (els.vehStart && !els.vehStart.value) els.vehStart.value = today;
      if (els.schedFrom && !els.schedFrom.value) els.schedFrom.value = today;
      if (els.importFrom && !els.importFrom.value) els.importFrom.value = today;
      if (els.evDate && !els.evDate.value) els.evDate.value = today;
      if (els.settleDate && !els.settleDate.value) els.settleDate.value = today;

      const data = await api(ledgerUrl('/api/v1/novated-leases/accounts'));
      accounts = data.accounts || [];
      populateLedgerAccountSelects();
      renderAccountSelector();
      if (getActiveAccount()) {
        renderWorkspace();
        await runTaxSavingsReport();
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  // Event listeners
  els.accountSelect?.addEventListener('change', async () => {
    activeAccountId = Number(els.accountSelect.value) || null;
    renderWorkspace();
    await runTaxSavingsReport();
  });

  els.newAccountToggle?.addEventListener('click', () => els.newAccountCard?.classList.toggle('hidden'));
  els.cancelNewAccount?.addEventListener('click', () => els.newAccountCard?.classList.add('hidden'));

  els.newAccountForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api(ledgerUrl('/api/v1/novated-leases/accounts'), {
        method: 'POST',
        body: JSON.stringify({
          employeeName: els.empName.value.trim(),
          employerName: els.employerName.value.trim(),
          providerName: els.providerName.value.trim(),
          accountRef: els.accountRef.value.trim(),
          payFrequency: els.payFreq.value,
          accountAdminFeePretax: Number(els.adminFee.value || 0),
        }),
      });
      accounts = res.accounts || [];
      activeAccountId = res.account?.id || null;
      els.newAccountForm.reset();
      els.newAccountCard?.classList.add('hidden');
      renderAccountSelector();
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Created salary packaging account.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.deleteAccountBtn?.addEventListener('click', async () => {
    const acc = getActiveAccount();
    if (!acc || !window.confirm(`Delete packaging account "${acc.employeeName} — ${acc.providerName}"?`)) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}`), { method: 'DELETE' });
      accounts = res.accounts || [];
      activeAccountId = accounts[0]?.id || null;
      renderAccountSelector();
      renderWorkspace();
      showToast('Deleted packaging account.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  let editingLeaseId = null;

  function resetVehicleFormMode() {
    editingLeaseId = null;
    els.addVehicleForm?.reset();
    const submitBtn = els.addVehicleForm?.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.textContent = 'Save Vehicle';
    const heading = els.addVehicleCard?.querySelector('h3, h4, strong');
    if (heading && heading.dataset.origTitle) heading.textContent = heading.dataset.origTitle;
  }

  els.addVehicleToggle?.addEventListener('click', () => {
    resetVehicleFormMode();
    populateLedgerAccountSelects();
    els.addVehicleCard?.classList.toggle('hidden');
  });
  els.cancelAddVehicle?.addEventListener('click', () => {
    resetVehicleFormMode();
    els.addVehicleCard?.classList.add('hidden');
  });

  els.addVehicleForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = getActiveAccount();
    if (!acc) return;
    const isEdit = Boolean(editingLeaseId);
    const url = isEdit
      ? ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/vehicles/${editingLeaseId}`)
      : ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/vehicles`);
    try {
      const res = await api(url, {
        method: isEdit ? 'PATCH' : 'POST',
        body: JSON.stringify({
          vehicleLabel: els.vehLabel.value.trim(),
          financierName: els.vehFinancier.value.trim(),
          status: els.vehStatus.value,
          leaseStartDate: els.vehStart.value,
          leaseEndDate: els.vehEnd.value,
          fbtBaseCost: Number(els.vehFbtCost.value || 0),
          fbtTreatment: els.vehFbtTreatment.value,
          monthlyLeaseNet: Number(els.vehMonthlyNet.value || 0),
          monthlyLeaseGst: Number(els.vehMonthlyGst.value || 0),
          residualValueIncGst: Number(els.vehResidualInc.value || 0),
          residualAssetAccountId: els.vehResidualAcc.value ? Number(els.vehResidualAcc.value) : null,
          poolLiabilityAccountId: els.vehPoolAcc.value ? Number(els.vehPoolAcc.value) : null,
        }),
      });
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      resetVehicleFormMode();
      els.addVehicleCard?.classList.add('hidden');
      renderWorkspace();
      await runTaxSavingsReport();
      showToast(isEdit ? 'Updated novated lease vehicle.' : 'Added novated lease vehicle.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.fleetCards?.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-nl-edit-lease]');
    const settleBtn = e.target.closest('[data-nl-settle]');
    const delBtn = e.target.closest('[data-nl-del-lease]');
    const acc = getActiveAccount();
    if (!acc) return;
    if (editBtn) {
      const leaseId = Number(editBtn.dataset.nlEditLease);
      const lease = acc.leases.find((l) => l.id === leaseId);
      if (!lease) return;
      editingLeaseId = leaseId;
      populateLedgerAccountSelects();
      if (els.vehLabel) els.vehLabel.value = lease.vehicleLabel || '';
      if (els.vehFinancier) els.vehFinancier.value = lease.financierName || '';
      if (els.vehStatus) els.vehStatus.value = lease.status || 'active';
      if (els.vehStart) els.vehStart.value = lease.leaseStartDate || '';
      if (els.vehEnd) els.vehEnd.value = lease.leaseEndDate || '';
      if (els.vehFbtCost) els.vehFbtCost.value = String(lease.fbtBaseCost ?? '');
      if (els.vehFbtTreatment) els.vehFbtTreatment.value = lease.fbtTreatment || 'statutory_fraction';
      if (els.vehMonthlyNet) els.vehMonthlyNet.value = String(lease.monthlyLeaseNet ?? '');
      if (els.vehMonthlyGst) els.vehMonthlyGst.value = String(lease.monthlyLeaseGst ?? '');
      if (els.vehResidualInc) els.vehResidualInc.value = String(lease.residualValueIncGst ?? '');
      if (els.vehResidualAcc) els.vehResidualAcc.value = lease.residualAssetAccountId ? String(lease.residualAssetAccountId) : '';
      if (els.vehPoolAcc) els.vehPoolAcc.value = lease.poolLiabilityAccountId ? String(lease.poolLiabilityAccountId) : '';
      const submitBtn = els.addVehicleForm?.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.textContent = 'Update Vehicle';
      const heading = els.addVehicleCard?.querySelector('h3, h4, strong');
      if (heading) {
        if (!heading.dataset.origTitle) heading.dataset.origTitle = heading.textContent;
        heading.textContent = `Edit Vehicle — ${lease.vehicleLabel}`;
      }
      els.addVehicleCard?.classList.remove('hidden');
      els.addVehicleCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      els.vehLabel?.focus();
    } else if (settleBtn) {
      settlingLeaseId = Number(settleBtn.dataset.nlSettle);
      const lease = acc.leases.find((l) => l.id === settlingLeaseId);
      if (els.settlementTitle) {
        els.settlementTitle.textContent = `Record Termination / Write-Off Settlement — ${lease?.vehicleLabel || ''}`;
      }
      els.settlementCard?.classList.remove('hidden');
    } else if (delBtn) {
      try {
        const res = await api(
          ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/vehicles/${delBtn.dataset.nlDelLease}`),
          { method: 'DELETE' }
        );
        accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
        renderWorkspace();
        await runTaxSavingsReport();
        showToast('Deleted vehicle.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  els.settlementCancel?.addEventListener('click', () => {
    settlingLeaseId = null;
    els.settlementCard?.classList.add('hidden');
  });

  els.settlementForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = getActiveAccount();
    if (!acc || !settlingLeaseId) return;
    try {
      const res = await api(
        ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/vehicles/${settlingLeaseId}/settlement`),
        {
          method: 'POST',
          body: JSON.stringify({
            status: els.settleStatus.value,
            terminationDate: els.settleDate.value,
            insurerPayout: Number(els.settleInsurer.value || 0),
            contractPayout: Number(els.settleContract.value || 0),
            poolRefund: Number(els.settlePoolRefund.value || 0),
            notes: els.settleNotes.value.trim(),
          }),
        }
      );
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      settlingLeaseId = null;
      els.settlementForm.reset();
      els.settlementCard?.classList.add('hidden');
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Recorded settlement and capped forward deduction schedules.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.schedForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = getActiveAccount();
    if (!acc) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/schedules`), {
        method: 'POST',
        body: JSON.stringify({
          novatedLeaseId: els.schedLease.value ? Number(els.schedLease.value) : null,
          effectiveFrom: els.schedFrom.value,
          effectiveTo: els.schedTo.value || null,
          componentType: els.schedComp.value,
          taxType: els.schedTax.value,
          amountPerPay: Number(els.schedAmount.value),
        }),
      });
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      els.schedAmount.value = '';
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Added deduction schedule line.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.schedTbody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-nl-del-sched]');
    const acc = getActiveAccount();
    if (!btn || !acc) return;
    try {
      const res = await api(
        ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/schedules/${btn.dataset.nlDelSched}`),
        { method: 'DELETE' }
      );
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Removed schedule line.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.importBtn?.addEventListener('click', async () => {
    const acc = getActiveAccount();
    const text = els.importText?.value.trim();
    if (!acc || !text) {
      showToast('Paste confirmation schedule lines first.', 'err');
      return;
    }
    try {
      const parsed = await api(ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/schedules/parse`), {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      if (!parsed.items || parsed.items.length === 0) {
        showToast('No recognizable component amounts found in pasted text.', 'err');
        return;
      }
      const res = await api(ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/schedules`), {
        method: 'POST',
        body: JSON.stringify({
          novatedLeaseId: els.importLease.value ? Number(els.importLease.value) : null,
          effectiveFrom: els.importFrom.value,
          items: parsed.items,
        }),
      });
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      els.importText.value = '';
      renderWorkspace();
      await runTaxSavingsReport();
      showToast(`Imported ${parsed.items.length} deduction schedule line(s).`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.eventForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = getActiveAccount();
    if (!acc) return;
    try {
      const res = await api(ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/events`), {
        method: 'POST',
        body: JSON.stringify({
          eventDate: els.evDate.value,
          eventType: els.evType.value,
          novatedLeaseId: els.evLease.value ? Number(els.evLease.value) : null,
          preTaxAmount: Number(els.evPreTax.value || 0),
          postTaxAmount: Number(els.evPostTax.value || 0),
          gstCreditAmount: Number(els.evGst.value || 0),
          memo: els.evMemo.value.trim(),
        }),
      });
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      els.evPreTax.value = '';
      els.evPostTax.value = '';
      els.evGst.value = '';
      els.evMemo.value = '';
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Recorded lease event.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.eventsTbody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-nl-del-ev]');
    const acc = getActiveAccount();
    if (!btn || !acc) return;
    try {
      const res = await api(
        ledgerUrl(`/api/v1/novated-leases/accounts/${acc.id}/events/${btn.dataset.nlDelEv}`),
        { method: 'DELETE' }
      );
      accounts = accounts.map((a) => (a.id === acc.id ? res.account : a));
      renderWorkspace();
      await runTaxSavingsReport();
      showToast('Deleted lease event.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.taxRunBtn?.addEventListener('click', runTaxSavingsReport);

  return {
    openDialog: loadAccounts,
  };
}
