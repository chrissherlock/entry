const root = document.getElementById('novated-workbench');
if (!root) throw new Error('Novated workbench mount point is missing.');

const feedback = root.querySelector('#nvp-feedback');
const profileSelect = root.querySelector('#nvp-profile');
const profileSummary = root.querySelector('#nvp-profile-summary');
const deedsBody = root.querySelector('#nvp-deeds');
const schedulesBody = root.querySelector('#nvp-schedules');
const poolBody = root.querySelector('#nvp-pool');
const reportOutput = root.querySelector('#nvp-report-output');
const scheduleForm = root.querySelector('#nvp-schedule-form');
const poolForm = root.querySelector('#nvp-pool-form');
const profileForm = root.querySelector('#nvp-profile-form');
let profiles = [];
let activeProfile = null;
let booksAccounts = [];
let poolAssetAccounts = [];
let residualAssetAccounts = [];
let openingEquityAccounts = [];
let activeOpeningState = { status: 'not_posted' };

const today = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const money = (cents) => (Number(cents || 0) / 100).toLocaleString(undefined, {
  style: 'currency', currency: 'AUD',
});
function message(value, error = false) {
  feedback.textContent = value;
  feedback.className = `toast ${error ? 'toast-err' : 'toast-ok'}`;
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'fetch', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.error || `Request failed (${response.status})`);
  return data;
}
function activeId() { return Number(profileSelect.value || 0); }
function renderOpeningBalance(state = { status: 'not_posted' }) {
  activeOpeningState = state;
  const statusNode = root.querySelector('#nvp-opening-balance-status');
  const identitiesNode = root.querySelector('#nvp-opening-balance-identities');
  const postButton = root.querySelector('#nvp-post-opening');
  const reverseButton = root.querySelector('#nvp-reverse-opening');
  const status = state.status || 'not_posted';
  const messages = {
    loading: 'Loading the current Books opening state…',
    not_posted: 'Not yet posted to Books. Check the profile pool asset, Opening Balance Equity and each deed residual asset selection before posting.',
    pending: 'Opening event queued. Waiting for Books acknowledgement; opening amounts and account selections are locked. Use Outbox recovery if delivery fails.',
    posted: 'Opening balances successfully posted to Books. The source values are locked until this posting is reversed.',
    dead_letter: 'Books rejected the opening event. Resolve or replay/correct the outbox event before changing opening data or creating another version.',
    reversal_pending: 'Reversal event queued. Waiting for Books acknowledgement; opening data remains locked.',
    reversal_dead_letter: 'Books rejected the reversal. Resolve or replay/correct the reversal outbox event before proceeding.',
    reversed: 'The opening journal has been reversed in Books. You may now correct the opening values and post a new version.',
  };
  const versionLabel = Number(state.openingVersion || 0) > 0 ? 'Opening version ' + Number(state.openingVersion) + '. ' : '';
  statusNode.textContent = versionLabel + (messages[status] || 'Opening-balance state: ' + status);
  const ids = [
    ['Leasing opening outbox ID', state.openingOutboxEventId],
    ['Books opening event ID', state.openingLedgerEventId],
    ['Books opening journal ID', state.openingJournalEntryId],
    ['Leasing reversal outbox ID', state.reversalOutboxEventId],
    ['Books reversal event ID', state.reversalLedgerEventId],
    ['Books reversal journal ID', state.reversalJournalEntryId],
  ].filter(([, value]) => value !== null && value !== undefined);
  identitiesNode.innerHTML = ids.length
    ? ids.map(([label, value]) => '<span class="muted">' + esc(label) + ': <strong>' + esc(value) + '</strong></span>').join(' &nbsp;·&nbsp; ')
    : '<span class="muted">No Books event or journal acknowledgement recorded.</span>';
  const openingPoolCents = Number(activeProfile?.opening_packaging_pool_cents || 0);
  const residualDeeds = (activeProfile?.deeds || []).filter((deed) =>
    deed.status === 'ACTIVE' && Number(deed.opening_residual_savings_cents || 0) > 0);
  const totalResidualCents = residualDeeds.reduce((sum, deed) => sum + Number(deed.opening_residual_savings_cents || 0), 0);
  const effectiveDates = [
    ...(openingPoolCents > 0 ? [activeProfile?.opening_pool_as_of_date] : []),
    ...residualDeeds.map((deed) => deed.midterm_as_of_date),
  ].filter(Boolean);
  const datesValid = effectiveDates.length > 0 &&
    effectiveDates.every((date) => date === effectiveDates[0]) &&
    (openingPoolCents <= 0 || Boolean(activeProfile?.opening_pool_as_of_date)) &&
    residualDeeds.every((deed) => Boolean(deed.midterm_as_of_date));
  const hasAccount = (accounts, id) => Number(id) > 0 && accounts.some((account) => Number(account.id) === Number(id));
  const accountsValid = hasAccount(openingEquityAccounts, activeProfile?.opening_balance_equity_account_id) &&
    (openingPoolCents <= 0 || hasAccount(poolAssetAccounts, activeProfile?.pool_asset_account_id)) &&
    residualDeeds.every((deed) => hasAccount(residualAssetAccounts, deed.residual_asset_account_id));
  const migrationReviewed = activeProfile?.opening_pool_migration_status !== 'REVIEW_REQUIRED' &&
    (openingPoolCents <= 0 || activeProfile?.pool_account_migration_status !== 'REVIEW_REQUIRED');
  const openingReady = openingPoolCents + totalResidualCents > 0 && datesValid && accountsValid && migrationReviewed;
  const canPost = Boolean(activeProfile) && ['not_posted', 'reversed'].includes(status) && openingReady;
  const canReverse = Boolean(activeProfile) && status === 'posted';
  postButton.disabled = !canPost;
  reverseButton.disabled = !canReverse;
  root.querySelector('#nvp-opening-reversal-date').disabled = !canReverse;
  root.querySelector('#nvp-opening-reversal-reason').disabled = !canReverse;
  const locked = ['loading', 'pending', 'posted', 'dead_letter', 'reversal_pending', 'reversal_dead_letter'].includes(status);
  [
    '#nvp-opening-pool', '#nvp-opening-pool-date', '#nvp-pool-asset-account',
    '#nvp-opening-equity-account', '#nvp-edit-opening-residual',
    '#nvp-edit-midterm-date', '#nvp-edit-residual-asset-account',
  ].forEach((selector) => {
    const input = root.querySelector(selector);
    if (input) input.disabled = locked;
  });
}
function flattenAccounts(accounts) {
  return (accounts || []).flatMap((account) => [account, ...flattenAccounts(account.children || [])]);
}
function leaseControlAccount(account, pattern) {
  return account.isActive !== false && !account.isSystem && account.type === 'asset' &&
    account.isControlAccount && account.ownerModuleKey === 'entry.lease' &&
    pattern.test(String(account.code || '') + ' ' + String(account.name || ''));
}
function populateAccountSelect(selector, accounts, selectedId, placeholder) {
  const select = root.querySelector(selector);
  if (!select) return;
  const selectedExists = selectedId && accounts.some((account) => Number(account.id) === Number(selectedId));
  select.innerHTML = '<option value="">' + esc(placeholder) + '</option>' +
    accounts.map((account) => '<option value="' + Number(account.id) + '">' +
      esc(String(account.code || '') + ' — ' + String(account.name || '')) + '</option>').join('') +
    (selectedId && !selectedExists
      ? '<option value="' + Number(selectedId) + '">Current selection #' + Number(selectedId) + ' — not in eligible account list</option>'
      : '');
  select.value = selectedId ? String(selectedId) : '';
}
async function loadBooksAccounts() {
  const data = await api('/api/v1/accounts');
  booksAccounts = flattenAccounts(data.accounts || []).filter((account) => account.isActive !== false);
  poolAssetAccounts = booksAccounts.filter((account) =>
    leaseControlAccount(account, /novated\s+(packaging|pool|clearing)/i));
  residualAssetAccounts = booksAccounts.filter((account) =>
    leaseControlAccount(account, /residual\s+(savings|asset)|novated\s+residual/i));
  openingEquityAccounts = booksAccounts.filter((account) =>
    account.type === 'equity' && !account.isControlAccount &&
    /opening\s+balances?\s+equity/i.test(String(account.code || '') + ' ' + String(account.name || '')));
  populateAccountSelect('#nvp-pool-asset-account', poolAssetAccounts, null, 'Select Entry.Lease pool asset');
  populateAccountSelect('#nvp-edit-residual-asset-account', residualAssetAccounts, null, 'Select Entry.Lease residual asset');
  populateAccountSelect('#nvp-opening-equity-account', openingEquityAccounts, null, 'Select Opening Balance Equity');
}

function renderProfile(profile) {
  activeProfile = profile;
  profileSummary.innerHTML = `
    <div class="stat-card"><span class="stat-label">Employee</span><strong class="stat-value">${esc(profile.employee_name || '—')}</strong></div>
    <div class="stat-card"><span class="stat-label">Employer</span><strong class="stat-value">${esc(profile.employer_name || '—')}</strong></div>
    <div class="stat-card"><span class="stat-label">Provider</span><strong class="stat-value">${esc(profile.provider_name || '—')}</strong></div>
    <div class="stat-card"><span class="stat-label">Pay cycle</span><strong class="stat-value">${esc(profile.pay_frequency || '—')}</strong></div>`;
  const openingPoolWarning = root.querySelector('#nvp-opening-pool-warning');
  const migrationWarnings = [];
  if (profile.opening_pool_migration_status === 'REVIEW_REQUIRED') {
    migrationWarnings.push('Legacy vehicle-deed pool amounts or dates are ambiguous. Re-enter and confirm the profile-wide opening pool amount and as-of date before posting.');
  }
  if (profile.pool_account_migration_status === 'REVIEW_REQUIRED') {
    migrationWarnings.push('The legacy pool account selection has not been verified as an asset control account. Select the correct Entry.Lease pool asset explicitly; the old account ID was preserved but not promoted.');
  }
  openingPoolWarning.textContent = migrationWarnings.join(' ');
  openingPoolWarning.hidden = migrationWarnings.length === 0;
  const reviewWrap = root.querySelector('#nvp-opening-pool-review-wrap');
  reviewWrap.hidden = profile.opening_pool_migration_status !== 'REVIEW_REQUIRED';
  root.querySelector('#nvp-confirm-opening-pool-review').checked = false;
  root.querySelector('#nvp-employee').value = profile.employee_name || '';
  root.querySelector('#nvp-employer').value = profile.employer_name || '';
  root.querySelector('#nvp-provider').value = profile.provider_name || '';
  root.querySelector('#nvp-reference').value = profile.account_reference || '';
  root.querySelector('#nvp-frequency').value = profile.pay_frequency || 'FORTNIGHTLY';
  root.querySelector('#nvp-admin-fee').value = (Number(profile.pre_tax_admin_fee_cents || 0) / 100).toFixed(2);
  root.querySelector('#nvp-opening-pool').value = (Number(profile.opening_packaging_pool_cents || 0) / 100).toFixed(2);
  root.querySelector('#nvp-opening-pool-date').value = profile.opening_pool_as_of_date || '';
  populateAccountSelect('#nvp-pool-asset-account', poolAssetAccounts, profile.pool_asset_account_id, 'Select Entry.Lease pool asset');
  populateAccountSelect('#nvp-opening-equity-account', openingEquityAccounts, profile.opening_balance_equity_account_id, 'Select Opening Balance Equity');
  root.querySelector('#nvp-notes').value = profile.notes || '';
  root.querySelector('#nvp-profile-edit-id').value = String(profile.id);
  root.querySelector('#nvp-profile-submit').textContent = 'Save profile changes';
  root.querySelector('#nvp-profile-cancel').hidden = false;
  const deeds = profile.deeds || [];
  deedsBody.innerHTML = deeds.length ? deeds.map((deed) => `
    <tr><td><strong>${esc(deed.vehicle_label || deed.title || 'Vehicle deed')}</strong><div class="muted">${esc(deed.contract_number || '')}</div></td>
      <td>${esc(deed.financier_name || '—')}</td><td>${esc(deed.deed_start_date || '—')} → ${esc(deed.deed_end_date || '—')}</td>
      <td class="num money">${money(deed.residual_value_inc_gst_cents)}</td>
      <td>${deed.lifecycle_reconciliation_status === 'REVIEW_REQUIRED'
        ? '<strong>Review required</strong><div class="muted">Legacy status: ' + esc(deed.legacy_lifecycle_status || 'unknown') + '</div>'
        : esc(deed.status || deed.contract_status || '—')}</td>
      <td>${deed.lifecycle_reconciliation_status === 'REVIEW_REQUIRED'
        ? (['quoted', 'terminating'].includes(String(deed.legacy_lifecycle_status || '').toLowerCase())
          ? '<button class="btn btn-ghost btn-sm" type="button" data-confirm-active-deed="' + deed.id + '">Review / confirm active</button>'
          : '<span class="muted">Settlement evidence review required</span>')
        : '<button class="btn btn-ghost btn-sm" type="button" data-edit-deed="' + deed.id + '">Manage</button>'}</td></tr>`).join('')
    : '<tr><td colspan="5" class="muted">No vehicle deeds are linked to this packaging profile yet.</td></tr>';
  const schedules = profile.schedules || [];
  schedulesBody.innerHTML = schedules.length ? schedules.map((s) => `
    <tr><td>${esc(s.effective_from)} → ${esc(s.effective_to || 'Ongoing')}</td><td>${esc(s.deed_id ? (deeds.find((d) => Number(d.id) === Number(s.deed_id))?.vehicle_label || 'Vehicle deed') : 'Profile-wide')}</td>
      <td>${esc(s.component_type)}</td><td>${esc(s.tax_type)}</td><td class="num money">${money(s.amount_per_pay_cents)} / ${esc(s.pay_frequency)}</td>
      <td><button class="btn btn-ghost btn-sm" type="button" data-edit-schedule="${s.id}">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-delete-schedule="${s.id}">Delete</button></td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No deduction schedules recorded.</td></tr>';
  const transactions = profile.transactions || [];
  poolBody.innerHTML = transactions.length ? transactions.map((tx) => `
    <tr><td>${esc(tx.tx_date)}</td><td>${esc(tx.tx_type)}</td><td>${esc(tx.memo || tx.external_ref || '—')}</td>
      <td class="num money">${money(tx.gross_amount_cents)}</td><td class="num money">${money(tx.running_pool_balance_cents)}</td>
      <td>${tx.correction_of_transaction_id ? 'Reversal' : '<button class="btn btn-ghost btn-sm" type="button" data-reverse-pool="' + tx.id + '">Reverse</button>'}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No packaging-pool transactions recorded.</td></tr>';
  root.querySelectorAll('[data-nvp-deed]').forEach((select) => {
    select.innerHTML = '<option value="">Profile-wide (not assigned to a vehicle)</option>' +
      deeds.map((d) => `<option value="${d.id}">${esc(d.vehicle_label || d.title || ('Deed #' + d.id))}</option>`).join('');
  });
}
async function loadProfile(id = activeId()) {
  if (!id) { activeProfile = null; profileSummary.innerHTML = '<p class="muted">Create or select a packaging profile to begin.</p>'; renderOpeningBalance({ status: 'not_posted' }); return; }
  renderOpeningBalance({ status: 'loading' });
  const data = await api(`/leasing/api/v1/novated-packaging-profiles/${id}`);
  renderProfile(data.profile);
  renderOpeningBalance({ status: 'loading' });
  const opening = await api(`/leasing/api/v1/novated-packaging-profiles/${id}/opening-balance`);
  renderOpeningBalance(opening.openingBalance);
}
async function loadProfiles(selectId = null) {
  const data = await api('/leasing/api/v1/novated-packaging-profiles');
  profiles = data.profiles || [];
  profileSelect.innerHTML = profiles.length
    ? profiles.map((p) => `<option value="${p.id}">${esc(p.employee_name || 'Unnamed employee')} · ${esc(p.provider_name || 'Provider not set')} (${p.deed_count || 0} vehicles)</option>`).join('')
    : '<option value="">No packaging profiles</option>';
  if (selectId) profileSelect.value = String(selectId);
  await loadProfile();
}
profileSelect.addEventListener('change', () => loadProfile().catch((err) => message(err.message, true)));
const deedForm = root.querySelector('#nvp-deed-form');
deedForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const profileId = activeId();
  if (!profileId) return message('Select a packaging profile first.', true);
  const vehicleLabel = root.querySelector('#nvp-vehicle').value.trim();
  const financierName = root.querySelector('#nvp-financier').value.trim();
  const startDate = root.querySelector('#nvp-deed-start').value;
  const endDate = root.querySelector('#nvp-deed-end').value;
  const monthlyCents = Math.round(Number(root.querySelector('#nvp-monthly-lease').value || 0) * 100);
  if (endDate < startDate) return message('The deed end date must be on or after its start date.', true);
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${profileId}/deeds`, { method: 'POST', body: JSON.stringify({
      vehicleLabel,
      contractNumber: root.querySelector('#nvp-contract-ref').value.trim() || `NOV-${Date.now()}`,
      financierName,
      legacyContractRef: root.querySelector('#nvp-contract-ref').value.trim(),
      deedStartDate: startDate,
      deedEndDate: endDate,
      fbtBaseCostCents: Math.round(Number(root.querySelector('#nvp-fbt-base').value || 0) * 100),
      fbtTreatment: root.querySelector('#nvp-fbt-treatment').value,
      monthlyLeaseNetCents: monthlyCents,
      residualValueExGstCents: Math.round(Number(root.querySelector('#nvp-residual-ex').value || 0) * 100),
      residualValueIncGstCents: Math.round(Number(root.querySelector('#nvp-residual-inc').value || 0) * 100),
      atoMinimumResidualBps: root.querySelector('#nvp-ato-bps').value ? Number(root.querySelector('#nvp-ato-bps').value) : null,
      atoMinimumResidualExGstCents: root.querySelector('#nvp-ato-ex').value ? Math.round(Number(root.querySelector('#nvp-ato-ex').value) * 100) : null,
      atoMinimumResidualIncGstCents: root.querySelector('#nvp-ato-inc').value ? Math.round(Number(root.querySelector('#nvp-ato-inc').value) * 100) : null,
    }) });
    deedForm.reset();
    root.querySelector('#nvp-deed-start').value = today();
    root.querySelector('#nvp-residual-estimated').value = '0';
    root.querySelector('#nvp-ato-ex').value = '';
    root.querySelector('#nvp-ato-inc').value = '';
    root.querySelector('#nvp-ato-bps').value = '';
    message('Vehicle deed created and linked to the packaging profile.');
    await loadProfile(profileId);
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-deed-start').value = today();

const deedEditForm = root.querySelector('#nvp-deed-edit-form');
function centsInput(id, cents) {
  root.querySelector(id).value = cents === null || cents === undefined ? '' : (Number(cents) / 100).toFixed(2);
}
function editDeed(deed) {
  root.querySelector('#nvp-edit-deed-id').value = String(deed.id);
  root.querySelector('#nvp-edit-vehicle').value = deed.vehicle_label || deed.title || '';
  root.querySelector('#nvp-edit-financier').value = deed.financier_name || '';
  root.querySelector('#nvp-edit-contract-ref').value = deed.legacy_contract_ref || deed.contract_number || '';
  root.querySelector('#nvp-edit-start').value = deed.deed_start_date || '';
  root.querySelector('#nvp-edit-end').value = deed.deed_end_date || '';
  centsInput('#nvp-edit-fbt-base', deed.fbt_base_cost_cents);
  root.querySelector('#nvp-edit-fbt-treatment').value = deed.fbt_treatment || 'statutory_fraction';
  centsInput('#nvp-edit-monthly-lease', deed.monthly_lease_net_cents);
  centsInput('#nvp-edit-residual-ex', deed.residual_value_ex_gst_cents);
  centsInput('#nvp-edit-residual-inc', deed.residual_value_inc_gst_cents);
  root.querySelector('#nvp-edit-ato-bps').value = deed.ato_minimum_residual_bps ?? '';
  centsInput('#nvp-edit-ato-ex', deed.ato_minimum_residual_ex_gst_cents);
  centsInput('#nvp-edit-ato-inc', deed.ato_minimum_residual_inc_gst_cents);
  root.querySelector('#nvp-edit-residual-estimated').value = String(deed.residual_is_estimated || 0);
  root.querySelector('#nvp-edit-midterm-date').value = deed.midterm_as_of_date || '';
  centsInput('#nvp-edit-opening-residual', deed.opening_residual_savings_cents);
  populateAccountSelect('#nvp-edit-residual-asset-account', residualAssetAccounts, deed.residual_asset_account_id, 'Select Entry.Lease residual asset');
  root.querySelector('#nvp-edit-residual-asset-account').disabled = ['loading', 'pending', 'posted', 'dead_letter', 'reversal_pending', 'reversal_dead_letter'].includes(activeOpeningState.status);
  centsInput('#nvp-edit-payout-quote', deed.latest_payout_quote_cents);
  root.querySelector('#nvp-edit-payout-date').value = deed.latest_payout_quote_date || '';
  centsInput('#nvp-edit-settlement-contract', deed.settlement_contract_payout_cents);
  centsInput('#nvp-edit-settlement-insurer', deed.settlement_insurer_payout_cents);
  centsInput('#nvp-edit-settlement-refund', deed.settlement_pool_refund_cents);
  root.querySelector('#nvp-edit-settlement-notes').value = deed.settlement_notes || '';
  root.querySelector('#nvp-settlement-status').value = deed.settlement_status || 'closed';
  root.querySelector('#nvp-settlement-date').value = deed.termination_date || today();
  const settlementKey = root.querySelector('#nvp-settlement-idempotency-key');
  if (deed.settlement_idempotency_key) {
    // A persisted key is the authoritative retry identity after a page reload.
    settlementKey.dataset.deedId = String(deed.id);
    settlementKey.value = deed.settlement_idempotency_key;
  } else if (settlementKey.dataset.deedId !== String(deed.id)) {
    settlementKey.dataset.deedId = String(deed.id);
    const nonce = globalThis.crypto?.randomUUID?.() || (Date.now() + '-' + Math.random().toString(16).slice(2));
    settlementKey.value = 'novated-deed-' + deed.id + '-' + nonce;
  }
  const postingStatus = root.querySelector('#nvp-settlement-posting-status');
  if (postingStatus) {
    if (!deed.settlement_idempotency_key) {
      postingStatus.textContent = 'No settlement has been recorded for this deed.';
    } else if (!deed.settlement_outbox_event_id) {
      const net = Number(deed.settlement_insurer_payout_cents || 0) +
        Number(deed.settlement_pool_refund_cents || 0) -
        Number(deed.settlement_contract_payout_cents || 0);
      postingStatus.textContent = 'Settlement facts recorded; reconciliation difference ' +
        (net < 0 ? 'shortfall ' : net > 0 ? 'surplus ' : '') +
        '$' + (Math.abs(net) / 100).toFixed(2) +
        '. No pool movement or Books event was created. Record any actual pool cash movement separately from its own evidence.';
    } else {
      const labels = {
        pending: 'Queued for Books delivery',
        leased: 'Delivery to Books is in progress',
        posted: 'Posted and acknowledged by Books',
        failed: 'Books delivery failed; retry/recovery is required',
        dead_letter: 'Books rejected the event; correction/recovery is required',
        corrected: 'Original event has a corrected replacement',
        replayed: 'Event was replayed for recovery',
      };
      const identities = [
        'Source outbox #' + deed.settlement_outbox_event_id,
        deed.settlement_ledger_event_id == null ? null : 'Books event #' + deed.settlement_ledger_event_id,
        deed.settlement_journal_entry_id == null ? null : 'Books journal #' + deed.settlement_journal_entry_id,
      ].filter(Boolean);
      postingStatus.textContent = (labels[deed.settlement_outbox_status] ||
        'Books posting status: ' + String(deed.settlement_outbox_status || 'unknown')) +
        '. ' + identities.join(' · ');
    }
  }
  const settlementButton = root.querySelector('#nvp-settle-deed');
  settlementButton.disabled = deed.status !== 'ACTIVE' && !deed.settlement_idempotency_key;
  settlementButton.textContent = deed.status !== 'ACTIVE' && deed.settlement_idempotency_key
    ? 'Verify recorded settlement'
    : 'Record settlement';
  root.querySelector('#nvp-revert-deed').disabled = deed.status !== 'ACTIVE';
  root.querySelector('#nvp-reversion-date').value = today();
  root.querySelector('#nvp-reversion-reason').value = 'Employment ended';
  root.querySelector('#nvp-deed-management').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
deedsBody.addEventListener('click', async (event) => {
  const reconcileButton = event.target.closest('[data-confirm-active-deed]');
  if (reconcileButton) {
    const deedId = Number(reconcileButton.dataset.confirmActiveDeed);
    const deed = (activeProfile?.deeds || []).find((item) => Number(item.id) === deedId);
    if (!deed) return;
    const reason = window.prompt('Confirm this legacy ' + deed.legacy_lifecycle_status +
      ' deed is now active. Enter the evidence/reason for this reconciliation:');
    if (!reason || !reason.trim()) return;
    try {
      await api('/leasing/api/v1/novated-deeds/' + deedId + '/reconcile-lifecycle', {
        method: 'POST',
        body: JSON.stringify({ resolution: 'confirm_active', reason: reason.trim() }),
      });
      message('Legacy lifecycle reviewed and reconciled as active.');
      await loadProfile();
    } catch (err) { message(err.message, true); }
    return;
  }
  const button = event.target.closest('[data-edit-deed]');
  if (!button) return;
  const deed = (activeProfile?.deeds || []).find((item) => Number(item.id) === Number(button.dataset.editDeed));
  if (deed) editDeed(deed);
});
deedEditForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const start = root.querySelector('#nvp-edit-start').value;
  const end = root.querySelector('#nvp-edit-end').value;
  if (end < start) return message('The deed end date must be on or after its start date.', true);
  const amount = (id) => Math.round(Number(root.querySelector(id).value || 0) * 100);
  try {
    await api(`/leasing/api/v1/novated-deeds/${deedId}`, { method: 'PATCH', body: JSON.stringify({
      vehicleLabel: root.querySelector('#nvp-edit-vehicle').value.trim(),
      financierName: root.querySelector('#nvp-edit-financier').value.trim(),
      legacyContractRef: root.querySelector('#nvp-edit-contract-ref').value.trim(),
      deedStartDate: start, deedEndDate: end,
      fbtBaseCostCents: amount('#nvp-edit-fbt-base'),
      fbtTreatment: root.querySelector('#nvp-edit-fbt-treatment').value,
      monthlyLeaseNetCents: amount('#nvp-edit-monthly-lease'),
      residualValueExGstCents: amount('#nvp-edit-residual-ex'),
      residualValueIncGstCents: amount('#nvp-edit-residual-inc'),
      atoMinimumResidualBps: root.querySelector('#nvp-edit-ato-bps').value === '' ? null : Number(root.querySelector('#nvp-edit-ato-bps').value),
      atoMinimumResidualExGstCents: root.querySelector('#nvp-edit-ato-ex').value === '' ? null : amount('#nvp-edit-ato-ex'),
      atoMinimumResidualIncGstCents: root.querySelector('#nvp-edit-ato-inc').value === '' ? null : amount('#nvp-edit-ato-inc'),
      residualIsEstimated: root.querySelector('#nvp-edit-residual-estimated').value === '1',
      midtermAsOfDate: root.querySelector('#nvp-edit-midterm-date').value || null,
      openingResidualSavingsCents: amount('#nvp-edit-opening-residual'),
      residualAssetAccountId: root.querySelector('#nvp-edit-residual-asset-account').value || null,
      latestPayoutQuoteCents: root.querySelector('#nvp-edit-payout-quote').value === '' ? null : amount('#nvp-edit-payout-quote'),
      latestPayoutQuoteDate: root.querySelector('#nvp-edit-payout-date').value || null,
      settlementContractPayoutCents: amount('#nvp-edit-settlement-contract'),
      settlementInsurerPayoutCents: amount('#nvp-edit-settlement-insurer'),
      settlementPoolRefundCents: amount('#nvp-edit-settlement-refund'),
      settlementNotes: root.querySelector('#nvp-edit-settlement-notes').value.trim(),
    }) });
    message('Vehicle deed details updated and audit-recorded.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-cancel-deed-edit').addEventListener('click', () => deedEditForm.reset());
root.querySelector('#nvp-revert-deed').addEventListener('click', async () => {
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const reason = root.querySelector('#nvp-reversion-reason').value.trim();
  if (reason.length < 5) return message('Enter a reversion reason of at least five characters.', true);
  if (!window.confirm('Revert this deed of novation? The vehicle finance contract will continue as a direct lessee lease.')) return;
  try {
    await api(`/leasing/api/v1/novated-deeds/${deedId}/revert`, { method: 'POST', body: JSON.stringify({
      reversionDate: root.querySelector('#nvp-reversion-date').value || today(), reason,
    }) });
    message('Deed reverted; the underlying finance lease continues as a direct lessee lease.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});

root.querySelector('#nvp-settle-deed').addEventListener('click', async () => {
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const amount = (id) => Math.round(Number(root.querySelector(id).value || 0) * 100);
  const terminationDate = root.querySelector('#nvp-settlement-date').value;
  const idempotencyKey = root.querySelector('#nvp-settlement-idempotency-key').value.trim();
  if (!terminationDate || !idempotencyKey) return message('Enter a termination date and settlement request key.', true);
  const status = root.querySelector('#nvp-settlement-status').value;
  const contractPayoutCents = amount('#nvp-edit-settlement-contract');
  const insurerPayoutCents = amount('#nvp-edit-settlement-insurer');
  const poolRefundCents = amount('#nvp-edit-settlement-refund');
  if (![contractPayoutCents, insurerPayoutCents, poolRefundCents].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    return message('Settlement amounts must be non-negative currency values.', true);
  }
  if (!window.confirm('Record these settlement facts? The deed will be terminated and its open deduction schedules will be closed. The calculated difference is reconciliation only; no profile-pool movement or Books event will be created.')) return;
  try {
    const result = await api(`/leasing/api/v1/novated-deeds/${deedId}/settle`, {
      method: 'POST',
      body: JSON.stringify({
        status, terminationDate, idempotencyKey, contractPayoutCents,
        insurerPayoutCents, poolRefundCents,
        notes: root.querySelector('#nvp-edit-settlement-notes').value.trim(),
      }),
    });
    message(result.idempotentReplay
      ? 'The original settlement facts were already recorded; no pool movement was duplicated.'
      : 'Settlement facts recorded; the deed is terminated. No profile-pool movement or Books event was created.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-ato-estimate').addEventListener('click', async () => {
  const start = root.querySelector('#nvp-deed-start').value;
  const end = root.querySelector('#nvp-deed-end').value;
  const baseCents = Math.round(Number(root.querySelector('#nvp-fbt-base').value || 0) * 100);
  if (!start || !end || baseCents <= 0) return message('Enter deed dates and a positive FBT base cost before estimating the ATO residual.', true);
  try {
    const estimate = await api(`/leasing/api/v1/ato-residual-estimate?leaseStartDate=${encodeURIComponent(start)}&leaseEndDate=${encodeURIComponent(end)}&fbtBaseCostCents=${baseCents}`);
    root.querySelector('#nvp-ato-ex').value = (estimate.residualExGstCents / 100).toFixed(2);
    root.querySelector('#nvp-ato-inc').value = (estimate.residualIncGstCents / 100).toFixed(2);
    root.querySelector('#nvp-ato-bps').value = String(estimate.atoMinimumResidualBps);
    root.querySelector('#nvp-residual-estimated').value = '0';
    message(`ATO minimum estimate: ${estimate.atoMinimumResidualPct}% over ${estimate.termYears} years. Review it before saving; it does not alter existing contractual residuals.`);
  } catch (err) { message(err.message, true); }
});

function clearProfileEdit() {
  profileForm.reset();
  root.querySelector('#nvp-profile-edit-id').value = '';
  root.querySelector('#nvp-admin-fee').value = '0';
  root.querySelector('#nvp-opening-pool').value = '0';
  root.querySelector('#nvp-opening-pool-date').value = '';
  root.querySelector('#nvp-confirm-opening-pool-review').checked = false;
  root.querySelector('#nvp-profile-submit').textContent = 'Create profile';
  root.querySelector('#nvp-profile-cancel').hidden = true;
}
root.querySelector('#nvp-profile-cancel').addEventListener('click', clearProfileEdit);
profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const editId = Number(root.querySelector('#nvp-profile-edit-id').value || 0);
    const data = await api(
      editId ? `/leasing/api/v1/novated-packaging-profiles/${editId}` : '/leasing/api/v1/novated-packaging-profiles',
      { method: editId ? 'PATCH' : 'POST', body: JSON.stringify({
        employeeName: root.querySelector('#nvp-employee').value.trim(),
        employerName: root.querySelector('#nvp-employer').value.trim(),
        providerName: root.querySelector('#nvp-provider').value.trim(),
        accountReference: root.querySelector('#nvp-reference').value.trim(),
        payFrequency: root.querySelector('#nvp-frequency').value,
        preTaxAdminFeeCents: Math.round(Number(root.querySelector('#nvp-admin-fee').value || 0) * 100),
        openingPackagingPoolCents: Math.round(Number(root.querySelector('#nvp-opening-pool').value || 0) * 100),
        openingPoolAsOfDate: root.querySelector('#nvp-opening-pool-date').value || null,
        poolAssetAccountId: root.querySelector('#nvp-pool-asset-account').value || null,
        openingBalanceEquityAccountId: root.querySelector('#nvp-opening-equity-account').value || null,
        confirmOpeningPoolMigrationReview: root.querySelector('#nvp-confirm-opening-pool-review').checked,
        notes: root.querySelector('#nvp-notes').value.trim(),
      }) }
    );
    message(editId ? 'Packaging profile updated and audit-recorded.' : 'Packaging profile created.');
    clearProfileEdit();
    await loadProfiles(data.profile.id);
  } catch (err) { message(err.message, true); }
});

scheduleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  try {
    const editId = root.querySelector('#nvp-schedule-id').value;
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/schedules${editId ? '/' + editId : ''}`, { method: editId ? 'PATCH' : 'POST', body: JSON.stringify({
      deedId: root.querySelector('#nvp-schedule-deed').value || null,
      componentType: root.querySelector('#nvp-component').value,
      taxType: root.querySelector('#nvp-tax-type').value,
      amountPerPay: Number(root.querySelector('#nvp-amount').value),
      effectiveFrom: root.querySelector('#nvp-from').value,
      effectiveTo: root.querySelector('#nvp-to').value || null,
      payFrequency: activeProfile.pay_frequency,
    }) });
    scheduleForm.reset();
    root.querySelector('#nvp-schedule-id').value = '';
    root.querySelector('#nvp-schedule-submit').textContent = 'Add deduction';
    root.querySelector('#nvp-from').value = today();
    message(editId ? 'Deduction schedule updated (audited).' : 'Deduction schedule added.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
poolForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/pool`, { method: 'POST', body: JSON.stringify({
      deedId: root.querySelector('#nvp-pool-deed').value || null,
      txType: root.querySelector('#nvp-pool-type').value,
      txDate: root.querySelector('#nvp-pool-date').value,
      grossAmountCents: Math.round(Number(root.querySelector('#nvp-pool-amount').value) * 100),
      gstAmountCents: Math.round(Number(root.querySelector('#nvp-pool-gst').value || 0) * 100),
      preTaxAmountCents: Math.round(Number(root.querySelector('#nvp-pool-pre-tax').value || 0) * 100),
      postTaxAmountCents: Math.round(Number(root.querySelector('#nvp-pool-post-tax').value || 0) * 100),
      memo: root.querySelector('#nvp-pool-memo').value.trim(),
      externalRef: root.querySelector('#nvp-pool-ref').value.trim(),
    }) });
    poolForm.reset();
    root.querySelector('#nvp-pool-date').value = today();
    message('Packaging-pool transaction recorded; accounting dispatch is queued through the Entry.Lease outbox.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
schedulesBody.addEventListener('click', async (event) => {
  const editButton = event.target.closest('[data-edit-schedule]');
  if (editButton) {
    const schedule = (activeProfile?.schedules || []).find((item) => Number(item.id) === Number(editButton.dataset.editSchedule));
    if (!schedule) return;
    root.querySelector('#nvp-schedule-id').value = String(schedule.id);
    root.querySelector('#nvp-schedule-deed').value = schedule.deed_id ? String(schedule.deed_id) : '';
    root.querySelector('#nvp-component').value = schedule.component_type;
    root.querySelector('#nvp-tax-type').value = schedule.tax_type;
    root.querySelector('#nvp-amount').value = (Number(schedule.amount_per_pay_cents || 0) / 100).toFixed(2);
    root.querySelector('#nvp-from').value = schedule.effective_from;
    root.querySelector('#nvp-to').value = schedule.effective_to || '';
    root.querySelector('#nvp-schedule-submit').textContent = 'Save changes';
    root.querySelector('#nvp-amount').focus();
    return;
  }
  const button = event.target.closest('[data-delete-schedule]');
  if (!button) return;
  if (!window.confirm('Delete this deduction schedule? The change will be audited.')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/schedules/${button.dataset.deleteSchedule}`, { method: 'DELETE' });
    message('Deduction schedule deleted (audited).');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
poolBody.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-reverse-pool]');
  if (!button) return;
  const reason = window.prompt('Reason for reversing this transaction (at least five characters):');
  if (!reason || reason.trim().length < 5) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/pool/${button.dataset.reversePool}/reverse`, {
      method: 'POST', body: JSON.stringify({ reason: reason.trim(), correctionDate: today() }),
    });
    message('Pool transaction reversed with an audited correction.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-report-btn').addEventListener('click', async () => {
  if (!activeId()) return message('Select a packaging profile first.', true);
  const year = Number(root.querySelector('#nvp-report-year').value);
  try {
    const data = await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/tax-report?periodType=au_fy&periodYear=${year}`);
    const report = data.report || data;
    reportOutput.innerHTML = `<div class="stat-grid">
      <div class="stat-card"><span class="stat-label">Pre-tax packaged</span><strong class="stat-value money">${money(Math.round(Number(report.totalPreTaxDeductions || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">Income tax &amp; Medicare saved</span><strong class="stat-value money">${money(Math.round(Number(report.incomeTaxAndMedicareSavings || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">GST credits saved</span><strong class="stat-value money">${money(Math.round(Number(report.gstSavings || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">Estimated total savings</span><strong class="stat-value money">${money(Math.round(Number(report.totalEstimatedSavings || 0) * 100))}</strong></div></div>`;
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-reload').addEventListener('click', async () => {
  try { await loadBooksAccounts(); await loadProfiles(); } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-post-opening').addEventListener('click', async () => {
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  if (!window.confirm('Post this profile\'s opening pool asset and deed residual savings to Entry.Books as one journal?')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/opening-balance`, { method: 'POST' });
    message('Profile opening event queued for Books. The source amounts and account selections are now locked pending acknowledgement.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-reverse-opening').addEventListener('click', async () => {
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  const reason = root.querySelector('#nvp-opening-reversal-reason').value.trim();
  const reversalDate = root.querySelector('#nvp-opening-reversal-date').value;
  if (reason.length < 5) return message('Enter a reversal reason of at least five characters.', true);
  if (!reversalDate) return message('Select an explicit reversal date.', true);
  if (!window.confirm('Reverse the original Books opening journal exactly? This creates a compensating journal and does not delete the original.')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/opening-balance/reverse`, {
      method: 'POST', body: JSON.stringify({ reason, reversalDate }),
    });
    message('Opening reversal queued for Books; waiting for its acknowledgement.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-from').value = today();
root.querySelector('#nvp-pool-date').value = today();
root.querySelector('#nvp-report-year').value = new Date().getMonth() >= 6 ? new Date().getFullYear() : new Date().getFullYear() - 1;
root.querySelector('#nvp-opening-reversal-date').value = today();
async function initialiseNovatedWorkbench() {
  try {
    await loadBooksAccounts();
  } catch (err) {
    message('Books account selectors could not be loaded: ' + err.message, true);
  }
  await loadProfiles();
}
initialiseNovatedWorkbench().catch((err) => message(err.message, true));
 + (Math.abs(net) / 100).toFixed(2) +
        '. No pool movement or Books event was created. Record any actual pool cash movement separately from its own evidence.';
    } else {
      const labels = {
        pending: 'Queued for Books delivery',
        leased: 'Delivery to Books is in progress',
        posted: 'Posted and acknowledged by Books',
        failed: 'Books delivery failed; retry/recovery is required',
        dead_letter: 'Books rejected the event; correction/recovery is required',
        corrected: 'Original event has a corrected replacement',
        replayed: 'Event was replayed for recovery',
      };
      const identities = [
        'Source outbox #' + deed.settlement_outbox_event_id,
        deed.settlement_ledger_event_id == null ? null : 'Books event #' + deed.settlement_ledger_event_id,
        deed.settlement_journal_entry_id == null ? null : 'Books journal #' + deed.settlement_journal_entry_id,
      ].filter(Boolean);
      postingStatus.textContent = (labels[deed.settlement_outbox_status] ||
        'Books posting status: ' + String(deed.settlement_outbox_status || 'unknown')) +
        '. ' + identities.join(' · ');
    }
  }
  const settlementButton = root.querySelector('#nvp-settle-deed');
  settlementButton.disabled = deed.status !== 'ACTIVE' && !deed.settlement_idempotency_key;
  settlementButton.textContent = deed.status !== 'ACTIVE' && deed.settlement_idempotency_key
    ? 'Verify recorded settlement'
    : 'Record settlement';
  root.querySelector('#nvp-revert-deed').disabled = deed.status !== 'ACTIVE';
  root.querySelector('#nvp-reversion-date').value = today();
  root.querySelector('#nvp-reversion-reason').value = 'Employment ended';
  root.querySelector('#nvp-deed-management').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
deedsBody.addEventListener('click', async (event) => {
  const reconcileButton = event.target.closest('[data-confirm-active-deed]');
  if (reconcileButton) {
    const deedId = Number(reconcileButton.dataset.confirmActiveDeed);
    const deed = (activeProfile?.deeds || []).find((item) => Number(item.id) === deedId);
    if (!deed) return;
    const reason = window.prompt('Confirm this legacy ' + deed.legacy_lifecycle_status +
      ' deed is now active. Enter the evidence/reason for this reconciliation:');
    if (!reason || !reason.trim()) return;
    try {
      await api('/leasing/api/v1/novated-deeds/' + deedId + '/reconcile-lifecycle', {
        method: 'POST',
        body: JSON.stringify({ resolution: 'confirm_active', reason: reason.trim() }),
      });
      message('Legacy lifecycle reviewed and reconciled as active.');
      await loadProfile();
    } catch (err) { message(err.message, true); }
    return;
  }
  const button = event.target.closest('[data-edit-deed]');
  if (!button) return;
  const deed = (activeProfile?.deeds || []).find((item) => Number(item.id) === Number(button.dataset.editDeed));
  if (deed) editDeed(deed);
});
deedEditForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const start = root.querySelector('#nvp-edit-start').value;
  const end = root.querySelector('#nvp-edit-end').value;
  if (end < start) return message('The deed end date must be on or after its start date.', true);
  const amount = (id) => Math.round(Number(root.querySelector(id).value || 0) * 100);
  try {
    await api(`/leasing/api/v1/novated-deeds/${deedId}`, { method: 'PATCH', body: JSON.stringify({
      vehicleLabel: root.querySelector('#nvp-edit-vehicle').value.trim(),
      financierName: root.querySelector('#nvp-edit-financier').value.trim(),
      legacyContractRef: root.querySelector('#nvp-edit-contract-ref').value.trim(),
      deedStartDate: start, deedEndDate: end,
      fbtBaseCostCents: amount('#nvp-edit-fbt-base'),
      fbtTreatment: root.querySelector('#nvp-edit-fbt-treatment').value,
      monthlyLeaseNetCents: amount('#nvp-edit-monthly-lease'),
      residualValueExGstCents: amount('#nvp-edit-residual-ex'),
      residualValueIncGstCents: amount('#nvp-edit-residual-inc'),
      atoMinimumResidualBps: root.querySelector('#nvp-edit-ato-bps').value === '' ? null : Number(root.querySelector('#nvp-edit-ato-bps').value),
      atoMinimumResidualExGstCents: root.querySelector('#nvp-edit-ato-ex').value === '' ? null : amount('#nvp-edit-ato-ex'),
      atoMinimumResidualIncGstCents: root.querySelector('#nvp-edit-ato-inc').value === '' ? null : amount('#nvp-edit-ato-inc'),
      residualIsEstimated: root.querySelector('#nvp-edit-residual-estimated').value === '1',
      midtermAsOfDate: root.querySelector('#nvp-edit-midterm-date').value || null,
      openingResidualSavingsCents: amount('#nvp-edit-opening-residual'),
      residualAssetAccountId: root.querySelector('#nvp-edit-residual-asset-account').value || null,
      latestPayoutQuoteCents: root.querySelector('#nvp-edit-payout-quote').value === '' ? null : amount('#nvp-edit-payout-quote'),
      latestPayoutQuoteDate: root.querySelector('#nvp-edit-payout-date').value || null,
      settlementContractPayoutCents: amount('#nvp-edit-settlement-contract'),
      settlementInsurerPayoutCents: amount('#nvp-edit-settlement-insurer'),
      settlementPoolRefundCents: amount('#nvp-edit-settlement-refund'),
      settlementNotes: root.querySelector('#nvp-edit-settlement-notes').value.trim(),
    }) });
    message('Vehicle deed details updated and audit-recorded.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-cancel-deed-edit').addEventListener('click', () => deedEditForm.reset());
root.querySelector('#nvp-revert-deed').addEventListener('click', async () => {
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const reason = root.querySelector('#nvp-reversion-reason').value.trim();
  if (reason.length < 5) return message('Enter a reversion reason of at least five characters.', true);
  if (!window.confirm('Revert this deed of novation? The vehicle finance contract will continue as a direct lessee lease.')) return;
  try {
    await api(`/leasing/api/v1/novated-deeds/${deedId}/revert`, { method: 'POST', body: JSON.stringify({
      reversionDate: root.querySelector('#nvp-reversion-date').value || today(), reason,
    }) });
    message('Deed reverted; the underlying finance lease continues as a direct lessee lease.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});

root.querySelector('#nvp-settle-deed').addEventListener('click', async () => {
  const deedId = Number(root.querySelector('#nvp-edit-deed-id').value || 0);
  if (!deedId) return message('Choose a vehicle deed to manage first.', true);
  const amount = (id) => Math.round(Number(root.querySelector(id).value || 0) * 100);
  const terminationDate = root.querySelector('#nvp-settlement-date').value;
  const idempotencyKey = root.querySelector('#nvp-settlement-idempotency-key').value.trim();
  if (!terminationDate || !idempotencyKey) return message('Enter a termination date and settlement request key.', true);
  const status = root.querySelector('#nvp-settlement-status').value;
  const contractPayoutCents = amount('#nvp-edit-settlement-contract');
  const insurerPayoutCents = amount('#nvp-edit-settlement-insurer');
  const poolRefundCents = amount('#nvp-edit-settlement-refund');
  if (![contractPayoutCents, insurerPayoutCents, poolRefundCents].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    return message('Settlement amounts must be non-negative currency values.', true);
  }
  if (!window.confirm('Record this settlement? The deed will be terminated and its open deduction schedules will be closed.')) return;
  try {
    const result = await api(`/leasing/api/v1/novated-deeds/${deedId}/settle`, {
      method: 'POST',
      body: JSON.stringify({
        status, terminationDate, idempotencyKey, contractPayoutCents,
        insurerPayoutCents, poolRefundCents,
        notes: root.querySelector('#nvp-edit-settlement-notes').value.trim(),
      }),
    });
    message(result.idempotentReplay
      ? 'The original settlement was already recorded; no duplicate pool transaction was created.'
      : 'Settlement recorded; the deed is terminated and the profile pool has been adjusted.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-ato-estimate').addEventListener('click', async () => {
  const start = root.querySelector('#nvp-deed-start').value;
  const end = root.querySelector('#nvp-deed-end').value;
  const baseCents = Math.round(Number(root.querySelector('#nvp-fbt-base').value || 0) * 100);
  if (!start || !end || baseCents <= 0) return message('Enter deed dates and a positive FBT base cost before estimating the ATO residual.', true);
  try {
    const estimate = await api(`/leasing/api/v1/ato-residual-estimate?leaseStartDate=${encodeURIComponent(start)}&leaseEndDate=${encodeURIComponent(end)}&fbtBaseCostCents=${baseCents}`);
    root.querySelector('#nvp-ato-ex').value = (estimate.residualExGstCents / 100).toFixed(2);
    root.querySelector('#nvp-ato-inc').value = (estimate.residualIncGstCents / 100).toFixed(2);
    root.querySelector('#nvp-ato-bps').value = String(estimate.atoMinimumResidualBps);
    root.querySelector('#nvp-residual-estimated').value = '0';
    message(`ATO minimum estimate: ${estimate.atoMinimumResidualPct}% over ${estimate.termYears} years. Review it before saving; it does not alter existing contractual residuals.`);
  } catch (err) { message(err.message, true); }
});

function clearProfileEdit() {
  profileForm.reset();
  root.querySelector('#nvp-profile-edit-id').value = '';
  root.querySelector('#nvp-admin-fee').value = '0';
  root.querySelector('#nvp-opening-pool').value = '0';
  root.querySelector('#nvp-opening-pool-date').value = '';
  root.querySelector('#nvp-confirm-opening-pool-review').checked = false;
  root.querySelector('#nvp-profile-submit').textContent = 'Create profile';
  root.querySelector('#nvp-profile-cancel').hidden = true;
}
root.querySelector('#nvp-profile-cancel').addEventListener('click', clearProfileEdit);
profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const editId = Number(root.querySelector('#nvp-profile-edit-id').value || 0);
    const data = await api(
      editId ? `/leasing/api/v1/novated-packaging-profiles/${editId}` : '/leasing/api/v1/novated-packaging-profiles',
      { method: editId ? 'PATCH' : 'POST', body: JSON.stringify({
        employeeName: root.querySelector('#nvp-employee').value.trim(),
        employerName: root.querySelector('#nvp-employer').value.trim(),
        providerName: root.querySelector('#nvp-provider').value.trim(),
        accountReference: root.querySelector('#nvp-reference').value.trim(),
        payFrequency: root.querySelector('#nvp-frequency').value,
        preTaxAdminFeeCents: Math.round(Number(root.querySelector('#nvp-admin-fee').value || 0) * 100),
        openingPackagingPoolCents: Math.round(Number(root.querySelector('#nvp-opening-pool').value || 0) * 100),
        openingPoolAsOfDate: root.querySelector('#nvp-opening-pool-date').value || null,
        poolAssetAccountId: root.querySelector('#nvp-pool-asset-account').value || null,
        openingBalanceEquityAccountId: root.querySelector('#nvp-opening-equity-account').value || null,
        confirmOpeningPoolMigrationReview: root.querySelector('#nvp-confirm-opening-pool-review').checked,
        notes: root.querySelector('#nvp-notes').value.trim(),
      }) }
    );
    message(editId ? 'Packaging profile updated and audit-recorded.' : 'Packaging profile created.');
    clearProfileEdit();
    await loadProfiles(data.profile.id);
  } catch (err) { message(err.message, true); }
});

scheduleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  try {
    const editId = root.querySelector('#nvp-schedule-id').value;
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/schedules${editId ? '/' + editId : ''}`, { method: editId ? 'PATCH' : 'POST', body: JSON.stringify({
      deedId: root.querySelector('#nvp-schedule-deed').value || null,
      componentType: root.querySelector('#nvp-component').value,
      taxType: root.querySelector('#nvp-tax-type').value,
      amountPerPay: Number(root.querySelector('#nvp-amount').value),
      effectiveFrom: root.querySelector('#nvp-from').value,
      effectiveTo: root.querySelector('#nvp-to').value || null,
      payFrequency: activeProfile.pay_frequency,
    }) });
    scheduleForm.reset();
    root.querySelector('#nvp-schedule-id').value = '';
    root.querySelector('#nvp-schedule-submit').textContent = 'Add deduction';
    root.querySelector('#nvp-from').value = today();
    message(editId ? 'Deduction schedule updated (audited).' : 'Deduction schedule added.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
poolForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/pool`, { method: 'POST', body: JSON.stringify({
      deedId: root.querySelector('#nvp-pool-deed').value || null,
      txType: root.querySelector('#nvp-pool-type').value,
      txDate: root.querySelector('#nvp-pool-date').value,
      grossAmountCents: Math.round(Number(root.querySelector('#nvp-pool-amount').value) * 100),
      gstAmountCents: Math.round(Number(root.querySelector('#nvp-pool-gst').value || 0) * 100),
      preTaxAmountCents: Math.round(Number(root.querySelector('#nvp-pool-pre-tax').value || 0) * 100),
      postTaxAmountCents: Math.round(Number(root.querySelector('#nvp-pool-post-tax').value || 0) * 100),
      memo: root.querySelector('#nvp-pool-memo').value.trim(),
      externalRef: root.querySelector('#nvp-pool-ref').value.trim(),
    }) });
    poolForm.reset();
    root.querySelector('#nvp-pool-date').value = today();
    message('Packaging-pool transaction recorded; accounting dispatch is queued through the Entry.Lease outbox.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
schedulesBody.addEventListener('click', async (event) => {
  const editButton = event.target.closest('[data-edit-schedule]');
  if (editButton) {
    const schedule = (activeProfile?.schedules || []).find((item) => Number(item.id) === Number(editButton.dataset.editSchedule));
    if (!schedule) return;
    root.querySelector('#nvp-schedule-id').value = String(schedule.id);
    root.querySelector('#nvp-schedule-deed').value = schedule.deed_id ? String(schedule.deed_id) : '';
    root.querySelector('#nvp-component').value = schedule.component_type;
    root.querySelector('#nvp-tax-type').value = schedule.tax_type;
    root.querySelector('#nvp-amount').value = (Number(schedule.amount_per_pay_cents || 0) / 100).toFixed(2);
    root.querySelector('#nvp-from').value = schedule.effective_from;
    root.querySelector('#nvp-to').value = schedule.effective_to || '';
    root.querySelector('#nvp-schedule-submit').textContent = 'Save changes';
    root.querySelector('#nvp-amount').focus();
    return;
  }
  const button = event.target.closest('[data-delete-schedule]');
  if (!button) return;
  if (!window.confirm('Delete this deduction schedule? The change will be audited.')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/schedules/${button.dataset.deleteSchedule}`, { method: 'DELETE' });
    message('Deduction schedule deleted (audited).');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
poolBody.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-reverse-pool]');
  if (!button) return;
  const reason = window.prompt('Reason for reversing this transaction (at least five characters):');
  if (!reason || reason.trim().length < 5) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/pool/${button.dataset.reversePool}/reverse`, {
      method: 'POST', body: JSON.stringify({ reason: reason.trim(), correctionDate: today() }),
    });
    message('Pool transaction reversed with an audited correction.');
    await loadProfile();
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-report-btn').addEventListener('click', async () => {
  if (!activeId()) return message('Select a packaging profile first.', true);
  const year = Number(root.querySelector('#nvp-report-year').value);
  try {
    const data = await api(`/leasing/api/v1/novated-packaging-profiles/${activeId()}/tax-report?periodType=au_fy&periodYear=${year}`);
    const report = data.report || data;
    reportOutput.innerHTML = `<div class="stat-grid">
      <div class="stat-card"><span class="stat-label">Pre-tax packaged</span><strong class="stat-value money">${money(Math.round(Number(report.totalPreTaxDeductions || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">Income tax &amp; Medicare saved</span><strong class="stat-value money">${money(Math.round(Number(report.incomeTaxAndMedicareSavings || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">GST credits saved</span><strong class="stat-value money">${money(Math.round(Number(report.gstSavings || 0) * 100))}</strong></div>
      <div class="stat-card"><span class="stat-label">Estimated total savings</span><strong class="stat-value money">${money(Math.round(Number(report.totalEstimatedSavings || 0) * 100))}</strong></div></div>`;
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-reload').addEventListener('click', async () => {
  try { await loadBooksAccounts(); await loadProfiles(); } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-post-opening').addEventListener('click', async () => {
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  if (!window.confirm('Post this profile\'s opening pool asset and deed residual savings to Entry.Books as one journal?')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/opening-balance`, { method: 'POST' });
    message('Profile opening event queued for Books. The source amounts and account selections are now locked pending acknowledgement.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-reverse-opening').addEventListener('click', async () => {
  const id = activeId();
  if (!id) return message('Select a packaging profile first.', true);
  const reason = root.querySelector('#nvp-opening-reversal-reason').value.trim();
  const reversalDate = root.querySelector('#nvp-opening-reversal-date').value;
  if (reason.length < 5) return message('Enter a reversal reason of at least five characters.', true);
  if (!reversalDate) return message('Select an explicit reversal date.', true);
  if (!window.confirm('Reverse the original Books opening journal exactly? This creates a compensating journal and does not delete the original.')) return;
  try {
    await api(`/leasing/api/v1/novated-packaging-profiles/${id}/opening-balance/reverse`, {
      method: 'POST', body: JSON.stringify({ reason, reversalDate }),
    });
    message('Opening reversal queued for Books; waiting for its acknowledgement.');
    await loadProfile(id);
  } catch (err) { message(err.message, true); }
});
root.querySelector('#nvp-from').value = today();
root.querySelector('#nvp-pool-date').value = today();
root.querySelector('#nvp-report-year').value = new Date().getMonth() >= 6 ? new Date().getFullYear() : new Date().getFullYear() - 1;
root.querySelector('#nvp-opening-reversal-date').value = today();
async function initialiseNovatedWorkbench() {
  try {
    await loadBooksAccounts();
  } catch (err) {
    message('Books account selectors could not be loaded: ' + err.message, true);
  }
  await loadProfiles();
}
initialiseNovatedWorkbench().catch((err) => message(err.message, true));
