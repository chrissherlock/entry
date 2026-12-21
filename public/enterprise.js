export function initEnterpriseUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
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
    },
    // Controls & Approvals
    controlsForm: document.getElementById('ent-controls-form'),
    approvalEnabled: document.getElementById('ent-approval-enabled'),
    approvalThreshold: document.getElementById('ent-approval-threshold'),
    saveControlsBtn: document.getElementById('ent-save-controls-btn'),
    approvalsTbody: document.getElementById('ent-approvals-tbody'),
  };

  let controls = null;
  let approvals = [];

  function switchTab(name) {
    for (const btn of els.tabBtns) {
      btn.classList.toggle('active', btn.dataset.entTab === name);
    }
    for (const [k, el] of Object.entries(els.panels)) {
      el?.classList.toggle('hidden', k !== name);
    }
  }

  function renderControls() {
    if (!controls) return;
    if (els.approvalEnabled) els.approvalEnabled.checked = Boolean(controls.approvalEnabled);
    if (els.approvalThreshold) {
      els.approvalThreshold.value = (controls.approvalThresholdCents / 100).toFixed(2);
    }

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

  async function loadAll() {
    try {
      const [cfg, appRes] = await Promise.all([
        api(ledgerUrl('/api/v1/enterprise/controls')),
        api(ledgerUrl('/api/v1/approvals')),
        api(ledgerUrl('/api/v1/inventory/items')),
      ]);
      controls = cfg;
      approvals = appRes.approvals || [];
      renderControls();
      renderApprovals();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function openDialog() {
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

  return { openDialog };
}
