export function initEnterpriseUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
  todayISO,
  getAccounts,
  getCurrentUser,
  onStateUpdated,
}) {
  const els = {
    openBtn: document.getElementById('open-enterprise-btn'),
    dialog: document.getElementById('enterprise-dialog'),
    closeBtn: document.getElementById('close-enterprise-dialog'),
    tabBtns: document.querySelectorAll('[data-ent-tab]'),
    panels: {
      approvals: document.getElementById('ent-panel-approvals'),
      inventory: document.getElementById('ent-panel-inventory'),
      payroll: document.getElementById('ent-panel-payroll'),
    },
    // Controls & Approvals
    controlsForm: document.getElementById('ent-controls-form'),
    approvalEnabled: document.getElementById('ent-approval-enabled'),
    approvalThreshold: document.getElementById('ent-approval-threshold'),
    enableInventory: document.getElementById('ent-enable-inventory'),
    enablePayroll: document.getElementById('ent-enable-payroll'),
    saveControlsBtn: document.getElementById('ent-save-controls-btn'),
    approvalsTbody: document.getElementById('ent-approvals-tbody'),
    // Inventory
    invTbody: document.getElementById('ent-inv-tbody'),
    invCreateForm: document.getElementById('ent-inv-create-form'),
    invSku: document.getElementById('ent-inv-sku'),
    invName: document.getElementById('ent-inv-name'),
    invMethod: document.getElementById('ent-inv-method'),
    invAssetAcc: document.getElementById('ent-inv-asset-acc'),
    invCogsAcc: document.getElementById('ent-inv-cogs-acc'),
    invCreateBtn: document.getElementById('ent-inv-create-btn'),
    // Payroll
    payrollTbody: document.getElementById('ent-payroll-tbody'),
    payrollForm: document.getElementById('ent-payroll-form'),
    prStart: document.getElementById('ent-pr-start'),
    prEnd: document.getElementById('ent-pr-end'),
    prPayDate: document.getElementById('ent-pr-paydate'),
    prDesc: document.getElementById('ent-pr-desc'),
    prCash: document.getElementById('ent-pr-cash'),
    prWages: document.getElementById('ent-pr-wages'),
    prTaxLiab: document.getElementById('ent-pr-tax-liab'),
    prCsv: document.getElementById('ent-pr-csv'),
    prSubmitBtn: document.getElementById('ent-pr-submit-btn'),
  };

  let controls = null;
  let approvals = [];
  let items = [];
  let runs = [];

  function switchTab(name) {
    for (const btn of els.tabBtns) {
      btn.classList.toggle('active', btn.dataset.entTab === name);
    }
    for (const [k, el] of Object.entries(els.panels)) {
      el?.classList.toggle('hidden', k !== name);
    }
  }

  function populatePickers() {
    const accounts = (getAccounts() || []).filter((a) => !a.isSystem && a.isActive !== false);
    const assets = accounts.filter((a) => a.type === 'asset');
    const expenses = accounts.filter((a) => a.type === 'expense');
    const liabilities = accounts.filter((a) => a.type === 'liability');

    const build = (list, ph) =>
      [
        `<option value="">${escapeHtml(ph)}</option>`,
        ...list.map(
          (a) => `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.name)}</option>`
        ),
      ].join('');

    if (els.invAssetAcc) els.invAssetAcc.innerHTML = build(assets, 'Select Inventory Asset...');
    if (els.invCogsAcc) els.invCogsAcc.innerHTML = build(expenses, 'Select COGS Expense...');
    if (els.prCash) els.prCash.innerHTML = build(assets, 'Select Cash / Bank...');
    if (els.prWages) els.prWages.innerHTML = build(expenses, 'Select Wages Expense...');
    if (els.prTaxLiab) els.prTaxLiab.innerHTML = build(liabilities, 'Select Tax / Super Payable...');
  }

  function renderControls() {
    if (!controls) return;
    if (els.approvalEnabled) els.approvalEnabled.checked = Boolean(controls.approvalEnabled);
    if (els.approvalThreshold) {
      els.approvalThreshold.value = (controls.approvalThresholdCents / 100).toFixed(2);
    }
    if (els.enableInventory) els.enableInventory.checked = Boolean(controls.enableInventory);
    if (els.enablePayroll) els.enablePayroll.checked = Boolean(controls.enablePayroll);

    const canEdit = hasPerm('period.lock') || hasPerm('settings.system');
    if (els.saveControlsBtn) els.saveControlsBtn.disabled = !canEdit;
  }

  function renderApprovals() {
    if (!approvals.length) {
      els.approvalsTbody.innerHTML = `
        <tr><td colspan="7" class="empty-state">No 4-eyes approval requests in queue.</td></tr>
      `;
      return;
    }

    const me = getCurrentUser();
    els.approvalsTbody.innerHTML = approvals
      .map((r) => {
        const isPending = r.status === 'pending_approval' || r.status === 'draft';
        const isSelf = me?.id && r.createdByUserId && Number(me.id) === Number(r.createdByUserId);
        const statusClass =
          r.status === 'posted'
            ? 'fp-status-open'
            : r.status === 'rejected'
            ? 'fp-status-closed'
            : 'fp-status-soft_closed';
        const actions = isPending
          ? isSelf
            ? '<span class="muted" style="font-size: 11.5px;">Awaiting 2nd user</span>'
            : `<div style="display: flex; gap: 4px;">
                <button type="button" class="btn btn-sm btn-primary" data-approve-req="${r.id}">Approve</button>
                <button type="button" class="btn btn-sm btn-ghost" data-reject-req="${r.id}">Reject</button>
              </div>`
          : `<span class="muted" style="font-size: 11.5px;">${escapeHtml(r.approvedByUsername || '')}</span>`;

        return `
          <tr>
            <td class="code">#${r.id}</td>
            <td><span class="badge badge-equity">${escapeHtml(r.entityType.replace('_', ' '))}</span></td>
            <td>${escapeHtml(r.summary)}</td>
            <td class="num money">${formatCents(r.amountCents)}</td>
            <td>${escapeHtml(r.createdByUsername || 'system')}</td>
            <td><span class="fp-status-badge ${statusClass}">${escapeHtml(r.status.replace('_', ' '))}</span></td>
            <td>${actions}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderInventory() {
    const canCreate = hasPerm('journal.create');
    els.invCreateForm?.classList.toggle('hidden', !canCreate);

    if (!items.length) {
      els.invTbody.innerHTML = `
        <tr><td colspan="6" class="empty-state">No inventory items yet. Add your first SKU below.</td></tr>
      `;
      return;
    }

    els.invTbody.innerHTML = items
      .map(
        (i) => `
          <tr>
            <td>
              <strong>${escapeHtml(i.sku)}</strong> — ${escapeHtml(i.name)}
              <span class="acc-subtype-sub">${escapeHtml(i.inventoryAccountCode)} ${escapeHtml(i.inventoryAccountName)} / ${escapeHtml(i.cogsAccountCode)} ${escapeHtml(i.cogsAccountName)}</span>
            </td>
            <td><span class="badge badge-asset">${escapeHtml(i.costingMethod === 'fifo' ? 'FIFO' : 'Weighted Avg')}</span></td>
            <td class="num code">${i.quantityOnHand}</td>
            <td class="num money">${formatCents(i.unitCostCents)}</td>
            <td class="num money"><strong>${formatCents(i.totalValueCents)}</strong></td>
            <td>
              <div style="display: flex; gap: 4px;">
                <button type="button" class="btn btn-sm btn-ghost" data-inv-purchase="${i.id}"${canCreate ? '' : ' disabled'}>+ Stock</button>
                <button type="button" class="btn btn-sm btn-ghost" data-inv-sale="${i.id}"${canCreate ? '' : ' disabled'}>Sell (COGS)</button>
                <button type="button" class="btn btn-sm btn-ghost" data-inv-count="${i.id}"${canCreate ? '' : ' disabled'}>Count</button>
              </div>
            </td>
          </tr>
        `
      )
      .join('');
  }

  function renderPayroll() {
    const canPayroll = hasPerm('payroll.manage');
    const payrollTabBtn = document.getElementById('tab-ent-payroll');
    payrollTabBtn?.classList.toggle('hidden', !canPayroll);
    els.payrollForm?.classList.toggle('hidden', !canPayroll);

    if (!canPayroll) {
      els.payrollTbody.innerHTML = `
        <tr><td colspan="7" class="empty-state">Payroll access requires the <code>payroll.manage</code> permission.</td></tr>
      `;
      return;
    }

    if (!runs.length) {
      els.payrollTbody.innerHTML = `
        <tr><td colspan="7" class="empty-state">No payroll runs recorded yet.</td></tr>
      `;
      return;
    }

    els.payrollTbody.innerHTML = runs
      .map(
        (r) => `
          <tr>
            <td class="code">${escapeHtml(r.payDate)}</td>
            <td class="code">${escapeHtml(r.payPeriodStart)} – ${escapeHtml(r.payPeriodEnd)}</td>
            <td>${r.lines.length}</td>
            <td class="num money">${formatCents(r.totalGrossCents)}</td>
            <td class="num money"><strong>${formatCents(r.totalNetPayCents)}</strong></td>
            <td class="num money">${formatCents(r.totalTaxWithheldCents + r.totalEmployerTaxCents + r.totalSuperBenefitCents)}</td>
            <td class="code">${r.journalEntryId ? `#${r.journalEntryId}` : '—'}</td>
          </tr>
        `
      )
      .join('');
  }

  async function loadAll() {
    try {
      const canPayroll = hasPerm('payroll.manage');
      const [cfg, appRes, invRes, prRes] = await Promise.all([
        api(ledgerUrl('/api/v1/enterprise/controls')),
        api(ledgerUrl('/api/v1/approvals')),
        api(ledgerUrl('/api/v1/inventory/items')),
        canPayroll ? api(ledgerUrl('/api/v1/payroll/runs')) : Promise.resolve({ runs: [] }),
      ]);
      controls = cfg;
      approvals = appRes.approvals || [];
      items = invRes.items || [];
      runs = prRes.runs || [];
      renderControls();
      renderApprovals();
      renderInventory();
      renderPayroll();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function openDialog() {
    const today = todayISO();
    if (els.prStart && !els.prStart.value) els.prStart.value = `${today.slice(0, 7)}-01`;
    if (els.prEnd && !els.prEnd.value) els.prEnd.value = today;
    if (els.prPayDate && !els.prPayDate.value) els.prPayDate.value = today;
    populatePickers();
    switchTab('approvals');
    await loadAll();
  }

  for (const btn of els.tabBtns) {
    btn.addEventListener('click', () => switchTab(btn.dataset.entTab));
  }

  els.controlsForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.saveControlsBtn.disabled = true;
    try {
      controls = await api(ledgerUrl('/api/v1/enterprise/controls'), {
        method: 'PUT',
        body: JSON.stringify({
          approvalEnabled: els.approvalEnabled.checked,
          approvalThreshold: els.approvalThreshold.value,
          enableInventory: els.enableInventory.checked,
          enablePayroll: els.enablePayroll.checked,
        }),
      });
      renderControls();
      showToast('Enterprise controls updated.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.saveControlsBtn.disabled = false;
    }
  });

  els.approvalsTbody?.addEventListener('click', async (e) => {
    const approveBtn = e.target.closest('[data-approve-req]');
    if (approveBtn) {
      try {
        const data = await api(
          ledgerUrl(`/api/v1/approvals/${Number(approveBtn.dataset.approveReq)}/approve`),
          { method: 'POST', body: JSON.stringify({}) }
        );
        approvals = data.approvals || [];
        if (data.state && onStateUpdated) onStateUpdated(data.state);
        renderApprovals();
        showToast('Approval confirmed and entry posted.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const rejectBtn = e.target.closest('[data-reject-req]');
    if (rejectBtn) {
      const reason = window.prompt('Rejection reason (optional):') || '';
      try {
        const data = await api(
          ledgerUrl(`/api/v1/approvals/${Number(rejectBtn.dataset.rejectReq)}/reject`),
          { method: 'POST', body: JSON.stringify({ reason }) }
        );
        approvals = data.approvals || [];
        renderApprovals();
        showToast('Approval request rejected.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  els.invCreateForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.invCreateBtn.disabled = true;
    try {
      const data = await api(ledgerUrl('/api/v1/inventory/items'), {
        method: 'POST',
        body: JSON.stringify({
          sku: els.invSku.value.trim(),
          name: els.invName.value.trim(),
          costingMethod: els.invMethod.value,
          inventoryAccountId: Number(els.invAssetAcc.value),
          cogsAccountId: Number(els.invCogsAcc.value),
        }),
      });
      items = data.items || [];
      els.invSku.value = '';
      els.invName.value = '';
      renderInventory();
      showToast(`Added inventory item ${data.item.sku}.`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.invCreateBtn.disabled = false;
    }
  });

  els.invTbody?.addEventListener('click', async (e) => {
    const buyBtn = e.target.closest('[data-inv-purchase]');
    if (buyBtn) {
      const qty = window.prompt('Purchase quantity:', '10');
      if (!qty) return;
      const unitCost = window.prompt('Unit cost ($):', '25.00');
      if (!unitCost) return;
      const cashAcc = (getAccounts() || []).find(
        (a) => !a.isSystem && a.isActive !== false && (a.cashFlowBucket === 'cash' || a.subtype === 'cash_bank')
      );
      if (!cashAcc) {
        showToast('No active Cash/Bank account found.', 'err');
        return;
      }
      try {
        const data = await api(
          ledgerUrl(`/api/v1/inventory/items/${Number(buyBtn.dataset.invPurchase)}/purchase`),
          {
            method: 'POST',
            body: JSON.stringify({
              movementDate: todayISO(),
              quantity: Number(qty),
              unitCost,
              offsetAccountId: cashAcc.id,
            }),
          }
        );
        items = data.items || [];
        if (data.state && onStateUpdated) onStateUpdated(data.state);
        renderInventory();
        showToast(`Purchased stock (Entry #${data.journalEntry.id}).`, 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const sellBtn = e.target.closest('[data-inv-sale]');
    if (sellBtn) {
      const qty = window.prompt('Quantity sold (posts Dr COGS / Cr Inventory):', '1');
      if (!qty) return;
      try {
        const data = await api(
          ledgerUrl(`/api/v1/inventory/items/${Number(sellBtn.dataset.invSale)}/sale`),
          {
            method: 'POST',
            body: JSON.stringify({ movementDate: todayISO(), quantity: Number(qty) }),
          }
        );
        items = data.items || [];
        if (data.state && onStateUpdated) onStateUpdated(data.state);
        renderInventory();
        showToast(`Posted COGS ${formatCents(data.cogsCents)} (Entry #${data.journalEntry.id}).`, 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }

    const countBtn = e.target.closest('[data-inv-count]');
    if (countBtn) {
      const counted = window.prompt('Physical counted quantity on hand:');
      if (counted === null || counted === '') return;
      try {
        const data = await api(
          ledgerUrl(`/api/v1/inventory/items/${Number(countBtn.dataset.invCount)}/count`),
          {
            method: 'POST',
            body: JSON.stringify({ movementDate: todayISO(), countedQuantity: Number(counted) }),
          }
        );
        items = data.items || [];
        if (data.state && onStateUpdated) onStateUpdated(data.state);
        renderInventory();
        showToast(
          data.journalEntry
            ? `Physical count adjustment posted (Entry #${data.journalEntry.id}).`
            : 'Physical count matches book quantity ($0 adjustment).',
          'ok'
        );
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  els.payrollForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.prSubmitBtn.disabled = true;
    try {
      const data = await api(ledgerUrl('/api/v1/payroll/runs'), {
        method: 'POST',
        body: JSON.stringify({
          payPeriodStart: els.prStart.value,
          payPeriodEnd: els.prEnd.value,
          payDate: els.prPayDate.value,
          description: els.prDesc.value.trim(),
          cashAccountId: Number(els.prCash.value),
          wagesExpenseAccountId: Number(els.prWages.value),
          taxPayableAccountId: els.prTaxLiab.value ? Number(els.prTaxLiab.value) : null,
          superPayableAccountId: els.prTaxLiab.value ? Number(els.prTaxLiab.value) : null,
          csvText: els.prCsv.value,
        }),
      });
      runs = data.runs || [];
      if (data.state && onStateUpdated) onStateUpdated(data.state);
      els.prCsv.value = '';
      els.prDesc.value = '';
      renderPayroll();
      showToast(`Payroll run posted (Entry #${data.journalEntry.id}).`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.prSubmitBtn.disabled = false;
    }
  });

  return { openDialog };
}
