import {
  COUNTRY_PRESETS,
  getCountryPreset,
  SUPPORTED_CURRENCIES,
  SUPPORTED_LOCALES,
} from '/regional.js';
import {
  buildTimezoneOptionsHtml,
  formatCurrencyCents,
  formatDateInZone,
  formatDateTimeInZone,
} from '/time.js';
import { applyTheme, initTheme } from '/theme.js';
import { initA11y, renderEnvironmentBanner } from '/a11y.js';

let currentUser = null;
let systemSettings = null;
let allLedgers = [];
let users = [];
let roles = [];
let permissionsCatalog = [];
let auditLogs = [];
let auditFilter = '';

const ACTION_META = {
  'user.create': { label: 'User Created', badge: 'income' },
  'user.update': { label: 'User Updated', badge: 'asset' },
  'user.profile_update': { label: 'Profile Updated', badge: 'asset' },
  'user.password_change': { label: 'Password Changed', badge: 'liability' },
  'user.regional_update': { label: 'Regional Settings', badge: 'asset' },
  'user.disable': { label: 'User Disabled', badge: 'expense' },
  'user.enable': { label: 'User Enabled', badge: 'income' },
  'role.create': { label: 'Role Created', badge: 'income' },
  'role.update': { label: 'Role Updated', badge: 'asset' },
  'role.delete': { label: 'Role Deleted', badge: 'expense' },
  'system.create': { label: 'System Created', badge: 'equity' },
  'system.archive': { label: 'System Archived', badge: 'liability' },
  'system.restore': { label: 'System Restored', badge: 'income' },
  'system.delete': { label: 'System Deleted', badge: 'expense' },
  'system_settings.update': { label: 'System Settings', badge: 'equity' },
  'opening_balances.update': { label: 'Opening Balances', badge: 'equity' },
  'period.lock': { label: 'Period Locked', badge: 'liability' },
  'period.unlock': { label: 'Period Unlocked', badge: 'asset' },
  'migration.promote': { label: 'Migration Promotion', badge: 'equity' },
  'config.package_apply': { label: 'Config Applied', badge: 'asset' },
  'system.deidentify_clone': { label: 'De-Identified Clone', badge: 'system' },
  'system.clone_unmasked': { label: 'Unmasked Clone (Audited)', badge: 'expense' },
  'system.cloned_unmasked': { label: 'Unmasked Data Exported', badge: 'expense' },
  'period.status_change': { label: 'Period Status Changed', badge: 'liability' },
  'period.year_end_close': { label: 'Year-End Close', badge: 'equity' },
  'journal.void': { label: 'Entry Voided', badge: 'expense' },
  'journal.adjusting': { label: 'Adjusting Entry', badge: 'equity' },
  'attachment.upload': { label: 'Receipt Attached', badge: 'income' },
  'attachment.delete': { label: 'Receipt Removed', badge: 'expense' },
  'reconciliation.complete': { label: 'Bank Reconciled', badge: 'income' },
  'reconciliation.reopen': { label: 'Reconciliation Reopened', badge: 'liability' },
  'fixed_asset.depreciate': { label: 'Depreciation Posted', badge: 'equity' },
  'fixed_asset.dispose': { label: 'Asset Disposed', badge: 'liability' },
  'schedule.amortize': { label: 'Schedule Amortized', badge: 'equity' },
  'ap.bill_create': { label: 'Vendor Bill Entered', badge: 'liability' },
  'ap.bill_void': { label: 'Vendor Bill Voided', badge: 'expense' },
  'ap.payment_create': { label: 'Bill Payment Posted', badge: 'asset' },
  'ar.invoice_create': { label: 'Invoice Issued', badge: 'income' },
  'ar.invoice_void': { label: 'Invoice Voided', badge: 'expense' },
  'ar.payment_receive': { label: 'Payment Received', badge: 'income' },
  'ar.credit_memo': { label: 'Credit Memo Issued', badge: 'liability' },
  'ar.bad_debt_adjust': { label: 'Bad Debt Adjusted', badge: 'equity' },
  'enterprise.controls_update': { label: 'Controls Updated', badge: 'equity' },
  'approval.approve': { label: '4-Eyes Approved', badge: 'income' },
  'approval.reject': { label: '4-Eyes Rejected', badge: 'expense' },
  'payroll.run_post': { label: 'Payroll Posted', badge: 'liability' },
};

const els = {
  pageView: document.getElementById('settings-page-view'),
  backToLedgerBtn: document.getElementById('back-to-ledger-btn'),
  userName: document.getElementById('user-name'),
  userDutyPill: document.getElementById('user-duty-pill'),
  userTz: document.getElementById('user-tz'),
  defaultPasswordBanner: document.getElementById('default-password-banner'),
  bannerChangePasswordBtn: document.getElementById('banner-change-password-btn'),
  adminCogIndicator: document.getElementById('admin-cog-indicator'),
  logoutBtn: document.getElementById('logout-btn'),
  feedback: document.getElementById('settings-feedback'),
  tabs: document.querySelectorAll('[data-settings-tab]'),
  tabBtnSystem: document.getElementById('tab-btn-system'),
  tabBtnUsers: document.getElementById('tab-btn-users'),
  tabBtnRoles: document.getElementById('tab-btn-roles'),
  tabBtnAudit: document.getElementById('tab-btn-audit'),
  tabBtnPostingRules: document.getElementById('tab-btn-posting-rules'),
  panels: {
    system: document.getElementById('panel-system'),
    users: document.getElementById('panel-users'),
    roles: document.getElementById('panel-roles'),
    audit: document.getElementById('panel-audit'),
    'posting-rules': document.getElementById('panel-posting-rules'),
    'my-settings': document.getElementById('panel-my-settings'),
  },
  // Posting Rules Engine
  prForm: document.getElementById('posting-rule-form'),
  prModuleKey: document.getElementById('pr-module-key'),
  prEventType: document.getElementById('pr-event-type'),
  prRoleScope: document.getElementById('pr-role-scope'),
  prTaxTreatment: document.getElementById('pr-tax-treatment'),
  prDebitAccount: document.getElementById('pr-debit-account'),
  prCreditAccount: document.getElementById('pr-credit-account'),
  prTaxAccount: document.getElementById('pr-tax-account'),
  prTaxRateBps: document.getElementById('pr-tax-rate-bps'),
  prDescTemplate: document.getElementById('pr-desc-template'),
  prSaveBtn: document.getElementById('pr-save-btn'),
  prPreviewBtn: document.getElementById('pr-preview-btn'),
  prRefreshBtn: document.getElementById('pr-refresh-btn'),
  prPreviewBox: document.getElementById('pr-preview-box'),
  prTbody: document.getElementById('posting-rules-tbody'),
  // System Settings (Admin)
  sysForm: document.getElementById('system-settings-form'),
  sysResetCountryBtn: document.getElementById('sys-reset-country-btn'),
  sysCountry: document.getElementById('sys-country'),
  sysCountryHint: document.getElementById('sys-country-hint'),
  sysTimezone: document.getElementById('sys-timezone'),
  sysLocale: document.getElementById('sys-locale'),
  sysDateFormat: document.getElementById('sys-date-format'),
  sysTimeFormat: document.getElementById('sys-time-format'),
  sysCurrency: document.getElementById('sys-currency'),
  sysPreviewDate: document.getElementById('sys-preview-date'),
  sysPreviewDateTime: document.getElementById('sys-preview-datetime'),
  sysPreviewAmount: document.getElementById('sys-preview-amount'),
  saveSystemBtn: document.getElementById('save-system-btn'),
  secForm: document.getElementById('security-hardening-form'),
  secMinPwLen: document.getElementById('sec-min-pw-len'),
  secRejectCommonPw: document.getElementById('sec-reject-common-pw'),
  secLockoutAttempts: document.getElementById('sec-lockout-attempts'),
  secLockoutMinutes: document.getElementById('sec-lockout-minutes'),
  secDisableLoginLockout: document.getElementById('sec-disable-login-lockout'),
  saveSecurityBtn: document.getElementById('save-security-btn'),
  // My Settings (All Users)
  myProfileForm: document.getElementById('my-profile-form'),
  myUsernameReadonly: document.getElementById('my-username-readonly'),
  myEmail: document.getElementById('my-email'),
  myIsMononym: document.getElementById('my-is-mononym'),
  myTitle: document.getElementById('my-title'),
  myGivenLabel: document.getElementById('my-given-label'),
  myGivenName: document.getElementById('my-given-name'),
  myMiddleWrap: document.getElementById('my-middle-wrap'),
  myMiddleNames: document.getElementById('my-middle-names'),
  myFamilyWrap: document.getElementById('my-family-wrap'),
  myFamilyName: document.getElementById('my-family-name'),
  mySuffix: document.getElementById('my-suffix'),
  myOrderWrap: document.getElementById('my-order-wrap'),
  myNameOrder: document.getElementById('my-name-order'),
  myTheme: document.getElementById('my-theme'),
  myNamePreview: document.getElementById('my-name-preview'),
  myRoleBadge: document.getElementById('my-role-badge'),
  saveProfileBtn: document.getElementById('save-profile-btn'),
  myPasswordCard: document.getElementById('my-password-card'),
  myPasswordHeading: document.getElementById('my-password-heading'),
  myPasswordHint: document.getElementById('my-password-hint'),
  myPasswordForm: document.getElementById('my-password-form'),
  myCurrentPassword: document.getElementById('my-current-password'),
  myNewPassword: document.getElementById('my-new-password'),
  myConfirmPassword: document.getElementById('my-confirm-password'),
  savePasswordBtn: document.getElementById('save-password-btn'),
  myForm: document.getElementById('my-regional-form'),
  myUseSystem: document.getElementById('my-use-system'),
  mySystemSummary: document.getElementById('my-system-summary'),
  myFieldsWrap: document.getElementById('my-regional-fields'),
  myResetCountryBtn: document.getElementById('my-reset-country-btn'),
  myCountry: document.getElementById('my-country'),
  myCountryHint: document.getElementById('my-country-hint'),
  myTimezone: document.getElementById('my-timezone'),
  myLocale: document.getElementById('my-locale'),
  myDateFormat: document.getElementById('my-date-format'),
  myTimeFormat: document.getElementById('my-time-format'),
  myCurrency: document.getElementById('my-currency'),
  myPreviewDate: document.getElementById('my-preview-date'),
  myPreviewDateTime: document.getElementById('my-preview-datetime'),
  myPreviewAmount: document.getElementById('my-preview-amount'),
  saveMyBtn: document.getElementById('save-my-regional-btn'),
  // Users (Admin)
  createUserForm: document.getElementById('create-user-form'),
  newUserGivenLabel: document.getElementById('new-user-given-label'),
  newUserMiddleWrap: document.getElementById('new-user-middle-wrap'),
  newUserFamilyWrap: document.getElementById('new-user-family-wrap'),
  newUserOrderWrap: document.getElementById('new-user-order-wrap'),
  newUserMononym: document.getElementById('new-user-mononym'),
  newUserRole: document.getElementById('new-user-role'),
  newUserAdminRole: document.getElementById('new-user-admin-role'),
  newUserAdminPassword: document.getElementById('new-user-admin-password'),
  newUserTimezone: document.getElementById('new-user-timezone'),
  newUserTheme: document.getElementById('new-user-theme'),
  newUserSystemMode: document.getElementById('new-user-system-mode'),
  newUserSystemAdminNote: document.getElementById('new-user-system-admin-note'),
  newUserSystemsList: document.getElementById('new-user-systems-list'),
  newUserAppMode: document.getElementById('new-user-app-mode'),
  newUserAppAdminNote: document.getElementById('new-user-app-admin-note'),
  newUserAppsList: document.getElementById('new-user-apps-list'),
  editUserCard: document.getElementById('edit-user-card'),
  editUserForm: document.getElementById('edit-user-form'),
  editUserTitle: document.getElementById('edit-user-heading'),
  editUserId: document.getElementById('edit-user-id'),
  editUserUsername: document.getElementById('edit-user-username'),
  editUserEmail: document.getElementById('edit-user-email'),
  editUserTitleInput: document.getElementById('edit-user-title'),
  editUserGivenLabel: document.getElementById('edit-user-given-label'),
  editUserGiven: document.getElementById('edit-user-given'),
  editUserMiddleWrap: document.getElementById('edit-user-middle-wrap'),
  editUserMiddle: document.getElementById('edit-user-middle'),
  editUserFamilyWrap: document.getElementById('edit-user-family-wrap'),
  editUserFamily: document.getElementById('edit-user-family'),
  editUserSuffix: document.getElementById('edit-user-suffix'),
  editUserOrderWrap: document.getElementById('edit-user-order-wrap'),
  editUserOrder: document.getElementById('edit-user-order'),
  editUserMononym: document.getElementById('edit-user-mononym'),
  editUserRole: document.getElementById('edit-user-role'),
  editUserOpPwBtn: document.getElementById('edit-user-op-pw-btn'),
  editUserOpPwStatus: document.getElementById('edit-user-op-pw-status'),
  editUserAdminRole: document.getElementById('edit-user-admin-role'),
  editUserAdminPwBtn: document.getElementById('edit-user-admin-pw-btn'),
  editUserAdminPwStatus: document.getElementById('edit-user-admin-pw-status'),
  pwModal: document.getElementById('user-password-modal'),
  pwModalForm: document.getElementById('user-password-modal-form'),
  pwModalTitle: document.getElementById('pw-modal-title'),
  pwModalUser: document.getElementById('pw-modal-user'),
  pwModalDutyBadge: document.getElementById('pw-modal-duty-badge'),
  pwModalRole: document.getElementById('pw-modal-role'),
  pwModalNote: document.getElementById('pw-modal-note'),
  pwModalError: document.getElementById('pw-modal-error'),
  pwModalNewPw: document.getElementById('pw-modal-new-password'),
  pwModalConfirmPw: document.getElementById('pw-modal-confirm-password'),
  pwModalSubmitBtn: document.getElementById('pw-modal-submit-btn'),
  pwModalCancelBtn: document.getElementById('pw-modal-cancel-btn'),
  pwModalCloseBtn: document.getElementById('pw-modal-close-btn'),
  editUserTimezone: document.getElementById('edit-user-timezone'),
  editUserTheme: document.getElementById('edit-user-theme'),
  editUserSystemMode: document.getElementById('edit-user-system-mode'),
  editUserSystemAdminNote: document.getElementById('edit-user-system-admin-note'),
  editUserSystemsList: document.getElementById('edit-user-systems-list'),
  editUserAppMode: document.getElementById('edit-user-app-mode'),
  editUserAppAdminNote: document.getElementById('edit-user-app-admin-note'),
  editUserAppsList: document.getElementById('edit-user-apps-list'),
  cancelEditUserBtn: document.getElementById('cancel-edit-user'),
  usersTbody: document.getElementById('users-tbody'),
  // Roles & Permissions (RBAC)
  roleFormHeading: document.getElementById('role-form-heading'),
  cancelEditRoleBtn: document.getElementById('cancel-edit-role-btn'),
  roleForm: document.getElementById('role-form'),
  roleEditKey: document.getElementById('role-edit-key'),
  roleNameInput: document.getElementById('role-name-input'),
  roleKeyInput: document.getElementById('role-key-input'),
  roleCloneSelect: document.getElementById('role-clone-select'),
  roleDescInput: document.getElementById('role-desc-input'),
  rolePermissionsGrid: document.getElementById('role-permissions-grid'),
  saveRoleBtn: document.getElementById('save-role-btn'),
  resetRoleFormBtn: document.getElementById('reset-role-form-btn'),
  rolesList: document.getElementById('roles-list'),
  // Audit (RBAC)
  auditTzLabel: document.getElementById('audit-tz-label'),
  auditFilterBtns: document.querySelectorAll('[data-audit-filter]'),
  refreshAuditBtn: document.getElementById('refresh-audit-btn'),
  auditTbody: document.getElementById('audit-tbody'),
};

function hasPerm(permission) {
  return Array.isArray(currentUser?.permissions) && currentUser.permissions.includes(permission);
}

function hasAnySettingsAreaAccess() {
  return (
    hasPerm('settings.system') ||
    hasPerm('users.manage') ||
    hasPerm('roles.manage') ||
    hasPerm('audit.view')
  );
}

function allowedTabs() {
  const tabs = [];
  if (hasPerm('settings.system')) tabs.push('system');
  if (hasPerm('users.manage')) tabs.push('users');
  if (hasPerm('roles.manage')) tabs.push('roles');
  if (hasPerm('audit.view')) tabs.push('audit');
  if (
    hasPerm('accounts.manage') ||
    hasPerm('settings.system') ||
    String(currentUser?.activeDuty || '').toLowerCase() === 'admin'
  ) {
    tabs.push('posting-rules');
  }
  tabs.push('my-settings');
  return tabs;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let feedbackTimer = null;
function showFeedback(message, type = 'ok') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
  els.feedback.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    els.feedback.classList.add('hidden');
  }, 6000);
}

function hideFeedback() {
  els.feedback.classList.add('hidden');
}

async function api(url, options = {}) {
  const { skipAuthRedirect = false, ...fetchOptions } = options;
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      ...(fetchOptions.headers || {}),
    },
    ...fetchOptions,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !skipAuthRedirect) {
    window.location.replace('/');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || null;
    if (data.sodEvaluation) err.sodEvaluation = data.sodEvaluation;
    throw err;
  }
  return data;
}

/* ---------------- Tab Navigation ---------------- */

function focusPasswordChangeCard() {
  activateSettingsTab('my-settings');
  els.myPasswordCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  els.myCurrentPassword?.focus();
}

function activateSettingsTab(tabName) {
  const focusPassword = tabName === 'my-settings-password';
  const normalized =
    tabName === 'my-regional' || tabName === 'my-settings-password' ? 'my-settings' : tabName;
  const allowed = allowedTabs();
  const defaultTab = allowed[0] || 'my-settings';
  const target = allowed.includes(normalized) ? normalized : defaultTab;

  for (const btn of els.tabs) {
    const active = btn.dataset.settingsTab === target;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const [name, panel] of Object.entries(els.panels)) {
    panel.classList.toggle('hidden', name !== target);
  }
  if (window.location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }
  if (target === 'posting-rules') {
    loadPostingRulesTab();
  }
  if (focusPassword) {
    requestAnimationFrame(() => {
      els.myPasswordCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      els.myCurrentPassword?.focus();
    });
  }
}

/* ---------------- Shared Regional Form Helpers ---------------- */

function populateRegionalSelects(refs, values) {
  refs.country.innerHTML = Object.values(COUNTRY_PRESETS)
    .map(
      (c) =>
        `<option value="${c.code}" ${c.code === values.country ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');

  refs.timezone.innerHTML = buildTimezoneOptionsHtml(values.timezone || 'UTC');

  refs.locale.innerHTML = SUPPORTED_LOCALES.map(
    (l) =>
      `<option value="${l.code}" ${l.code === values.locale ? 'selected' : ''}>${escapeHtml(l.label)}</option>`
  ).join('');
  if (!SUPPORTED_LOCALES.some((l) => l.code === values.locale) && values.locale) {
    refs.locale.insertAdjacentHTML(
      'afterbegin',
      `<option value="${escapeHtml(values.locale)}" selected>${escapeHtml(values.locale)}</option>`
    );
  }

  refs.currency.innerHTML = SUPPORTED_CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${c.code === values.defaultCurrency ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
  ).join('');

  refs.dateFormat.value = values.dateFormat || 'YMD';
  refs.timeFormat.value = values.timeFormat || '24h';
}

function readRegionalRefs(refs) {
  return {
    country: refs.country.value,
    timezone: refs.timezone.value,
    locale: refs.locale.value,
    dateFormat: refs.dateFormat.value,
    timeFormat: refs.timeFormat.value,
    defaultCurrency: refs.currency.value,
  };
}

function isCustomizedFromCountry(prefs) {
  const preset = getCountryPreset(prefs.country);
  return (
    prefs.timezone !== preset.timezone ||
    prefs.locale !== preset.locale ||
    prefs.dateFormat !== preset.dateFormat ||
    prefs.timeFormat !== preset.timeFormat ||
    prefs.defaultCurrency !== preset.defaultCurrency
  );
}

function applyPresetToRefs(refs, countryCode) {
  const preset = getCountryPreset(countryCode);
  refs.country.value = preset.code;
  refs.timezone.value = preset.timezone;
  refs.locale.value = preset.locale;
  refs.dateFormat.value = preset.dateFormat;
  refs.timeFormat.value = preset.timeFormat;
  refs.currency.value = preset.defaultCurrency;
}

const sysRefs = {
  country: els.sysCountry,
  timezone: els.sysTimezone,
  locale: els.sysLocale,
  dateFormat: els.sysDateFormat,
  timeFormat: els.sysTimeFormat,
  currency: els.sysCurrency,
};

const myRefs = {
  country: els.myCountry,
  timezone: els.myTimezone,
  locale: els.myLocale,
  dateFormat: els.myDateFormat,
  timeFormat: els.myTimeFormat,
  currency: els.myCurrency,
};

function renderSystemOverviewCard() {
  const grid = document.getElementById('sys-overview-grid');
  if (!grid || !systemSettings) return;
  const preset = getCountryPreset(systemSettings.country);
  grid.innerHTML = `
    <div class="review-item">
      <span class="stat-label">Country / Region</span>
      <strong>${escapeHtml(preset.name)} (${escapeHtml(systemSettings.country || 'INTL')})</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Timezone</span>
      <strong class="code">${escapeHtml(systemSettings.timezone || 'UTC')}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Locale</span>
      <strong class="code">${escapeHtml(systemSettings.locale || 'en-US')}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Date &amp; Time Format</span>
      <strong class="code">${escapeHtml(systemSettings.dateFormat || 'YMD')} · ${escapeHtml(systemSettings.timeFormat || '24h')}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Default Currency</span>
      <strong class="code">${escapeHtml(systemSettings.defaultCurrency || 'AUD')}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Organisation Logo</span>
      <strong>${systemSettings.logoDataUrl ? 'Custom Logo Uploaded' : 'Default Entry Logo (⇄)'}</strong>
    </div>
  `;
}

document.getElementById('sys-toggle-edit-btn')?.addEventListener('click', () => {
  const editCard = document.getElementById('sys-edit-card');
  const btn = document.getElementById('sys-toggle-edit-btn');
  if (!editCard) return;
  const isNowHidden = editCard.classList.toggle('hidden');
  if (btn) btn.textContent = isNowHidden ? 'Edit Settings' : 'Hide Editor';
});

function updateSystemPreview() {
  renderSystemOverviewCard();
  const prefs = readRegionalRefs(sysRefs);
  const preset = getCountryPreset(prefs.country);
  const customized = isCustomizedFromCountry(prefs);

  els.sysResetCountryBtn.classList.toggle('hidden', !customized);
  els.sysResetCountryBtn.textContent = `Reset to ${preset.name} Defaults`;
  els.sysCountryHint.textContent = customized
    ? `Based on ${preset.name} with custom overrides`
    : `Using standard defaults for ${preset.name}`;

  const nowIso = new Date().toISOString();
  els.sysPreviewDate.textContent = formatDateInZone(nowIso, prefs);
  els.sysPreviewDateTime.textContent = formatDateTimeInZone(nowIso, prefs);
  els.sysPreviewAmount.textContent = formatCurrencyCents(
    1234567,
    prefs.defaultCurrency,
    prefs.locale
  );
}

function updateMyRegionalPreview() {
  const inheriting = els.myUseSystem.checked;
  const sysPreset = getCountryPreset(systemSettings?.country);
  els.mySystemSummary.textContent = systemSettings
    ? `System default: ${sysPreset.name} · ${systemSettings.timezone} · ${systemSettings.defaultCurrency}`
    : '';

  if (inheriting && systemSettings) {
    populateRegionalSelects(myRefs, systemSettings);
  }

  for (const el of Object.values(myRefs)) {
    el.disabled = inheriting;
  }
  els.myFieldsWrap.classList.toggle('fields-disabled', inheriting);

  const prefs = inheriting && systemSettings ? systemSettings : readRegionalRefs(myRefs);
  const preset = getCountryPreset(prefs.country);
  const customized = !inheriting && isCustomizedFromCountry(prefs);

  els.myResetCountryBtn.classList.toggle('hidden', !customized);
  els.myResetCountryBtn.textContent = `Reset to ${preset.name} Defaults`;
  els.myCountryHint.textContent = inheriting
    ? `Inheriting System Settings (${preset.name} · ${prefs.timezone})`
    : customized
      ? `Based on ${preset.name} with custom overrides`
      : `Using standard defaults for ${preset.name}`;

  const nowIso = new Date().toISOString();
  els.myPreviewDate.textContent = formatDateInZone(nowIso, prefs);
  els.myPreviewDateTime.textContent = formatDateTimeInZone(nowIso, prefs);
  els.myPreviewAmount.textContent = formatCurrencyCents(
    1234567,
    prefs.defaultCurrency,
    prefs.locale
  );
}

/* ---------------- User Management (Admin) ---------------- */

function closeEditForm() {
  els.editUserForm.reset();
  if (activeBladeUserId) {
    const target = users.find((u) => u.id === activeBladeUserId);
    if (target) {
      openUserDetailBlade(target, 'overview');
      return;
    }
  }
  showUsersBlade('directory');
}

const ROLE_CATEGORY_ORDER = [
  { key: 'administration', label: 'Administration & IT (Segregated)' },
  { key: 'operations', label: 'Accounting Operations' },
  { key: 'oversight', label: 'Oversight & Read-Only' },
  { key: 'custom', label: 'Custom Roles' },
];

const ROLE_CATEGORY_LABELS = Object.fromEntries(ROLE_CATEGORY_ORDER.map((c) => [c.key, c.label]));

function roleBadgeClass(roleKey) {
  if (
    roleKey === 'admin' ||
    roleKey === 'it_admin' ||
    roleKey === 'security_admin' ||
    roleKey === 'compliance_officer'
  ) {
    return 'equity';
  }
  if (roleKey === 'owner' || roleKey === 'controller' || roleKey === 'accountant' || roleKey === 'treasurer') {
    return 'income';
  }
  if (roleKey === 'auditor' || roleKey === 'viewer') return 'liability';
  return 'asset';
}

function populateUserRoleSelects() {
  if (!roles.length) return;
  const groups = new Map(ROLE_CATEGORY_ORDER.map((c) => [c.key, []]));
  for (const r of roles) {
    const cat = r.isSystem ? r.category || 'operations' : 'custom';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(r);
  }

  const operationalOptionsHtml =
    '<option value="admin">None (Admin-Duty Only)</option>' +
    ROLE_CATEGORY_ORDER.filter(({ key }) => key !== 'administration')
      .map(({ key, label }) => {
        const items = (groups.get(key) || []).filter((r) => !ADMIN_ONLY_ROLE_KEYS.has(r.key));
        if (!items.length) return '';
        const opts = items
          .map(
            (r) =>
              `<option value="${escapeHtml(r.key)}">${escapeHtml(r.name)}${r.isSystem ? '' : ' (Custom)'}</option>`
          )
          .join('');
        return `<optgroup label="${escapeHtml(label)}">${opts}</optgroup>`;
      })
      .join('');

  const validOperationalKeys = new Set([
    'admin',
    ...roles
      .filter((r) => r.category !== 'administration' && !ADMIN_ONLY_ROLE_KEYS.has(r.key))
      .map((r) => r.key),
  ]);

  if (els.newUserRole) {
    const prev = els.newUserRole.value || 'bookkeeper';
    els.newUserRole.innerHTML = operationalOptionsHtml;
    els.newUserRole.value = validOperationalKeys.has(prev) ? prev : 'bookkeeper';
  }
  if (els.editUserRole) {
    const prev = els.editUserRole.value;
    els.editUserRole.innerHTML = operationalOptionsHtml;
    if (prev && validOperationalKeys.has(prev)) {
      els.editUserRole.value = prev;
    } else if (prev && ADMIN_ONLY_ROLE_KEYS.has(prev)) {
      els.editUserRole.value = 'admin';
    }
  }

  const adminRoles = roles.filter(
    (r) => r.category === 'administration' || (!r.isSystem && (r.permissions || []).some((p) => ['users.manage', 'roles.manage', 'settings.system'].includes(p)))
  );
  const adminOptionsHtml =
    '<option value="">None (Operational Only)</option>' +
    adminRoles
      .map(
        (r) =>
          `<option value="${escapeHtml(r.key)}">${escapeHtml(r.name)}${r.isSystem ? '' : ' (Custom)'}</option>`
      )
      .join('');
  if (els.newUserAdminRole) {
    const prev = els.newUserAdminRole.value || '';
    els.newUserAdminRole.innerHTML = adminOptionsHtml;
    els.newUserAdminRole.value = adminRoles.some((r) => r.key === prev) ? prev : '';
  }
  if (els.editUserAdminRole) {
    const prev = els.editUserAdminRole.value || '';
    els.editUserAdminRole.innerHTML = adminOptionsHtml;
    els.editUserAdminRole.value = adminRoles.some((r) => r.key === prev) ? prev : '';
  }
}

function renderSystemAccessCheckboxes(containerEl, selectedIds = []) {
  if (!containerEl) return;
  const selected = new Set((selectedIds || []).map((id) => Number(id)));
  if (!allLedgers.length) {
    containerEl.innerHTML = '<p class="muted" style="margin: 0;">No bookkeeping systems available.</p>';
    return;
  }
  containerEl.innerHTML = allLedgers
    .map(
      (l) => `
      <label class="system-access-item">
        <input
          type="checkbox"
          name="allowedLedgerIds"
          value="${l.id}"
          ${selected.has(Number(l.id)) ? 'checked' : ''}
        />
        <span>
          <strong>${escapeHtml(l.name)}</strong>
          <span class="code muted">(${escapeHtml(l.currency || 'AUD')})</span>
        </span>
      </label>
    `
    )
    .join('');
}

function syncSystemAccessControl(roleEl, modeEl, adminNoteEl, listEl) {
  if (!roleEl || !modeEl || !listEl) return;
  const isAdmin = roleEl.value === 'admin';
  if (isAdmin) {
    modeEl.value = 'all';
    modeEl.disabled = true;
    adminNoteEl?.classList.remove('hidden');
    listEl.classList.add('hidden');
  } else {
    modeEl.disabled = false;
    adminNoteEl?.classList.add('hidden');
    listEl.classList.toggle('hidden', modeEl.value !== 'selected');
  }
}

function readSystemAccessPayload(roleEl, modeEl, listEl) {
  if (roleEl?.value === 'admin' || modeEl?.value !== 'selected') {
    return { allSystemsAccess: true, allowedLedgerIds: [] };
  }
  const ids = [...listEl.querySelectorAll('input[name="allowedLedgerIds"]:checked')].map((el) =>
    Number(el.value)
  );
  return { allSystemsAccess: false, allowedLedgerIds: ids };
}

const ERP_APP_OPTIONS = [
  { key: 'entry', label: 'Entry.Books', desc: 'Double-Entry Bookkeeping & GL' },
  { key: 'leases', label: 'Entry.Lease', desc: 'Commercial, Equipment & Novated Leasing' },
  { key: 'loans', label: 'Entry.Loan', desc: 'Home Loan & Offset Audit' },
  { key: 'stock', label: 'Entry.Stock', desc: 'Perpetual Inventory & Warehouses' },
  { key: 'payroll', label: 'Entry.Pay', desc: 'Payroll Register & Pay Runs' },
  { key: 'treasury', label: 'Entry.Treasury', desc: 'Cash, Offsets & Sinking Funds' },
  { key: 'payables', label: 'Entry.Payables', desc: 'Suppliers, POs & Payment Batches' },
  { key: 'tax', label: 'Entry.Tax', desc: 'Tax Periods & Workpapers' },
  { key: 'assets', label: 'Entry.Assets', desc: 'Fixed Assets & Depreciation' },
  { key: 'projects', label: 'Entry.Projects', desc: 'WBS, Job Costing & WIP' },
  { key: 'investments', label: 'Entry.Investments', desc: 'Equities, ETFs & FIFO Tax Lots' },
];

function renderAppAccessCheckboxes(containerEl, selectedKeys = []) {
  if (!containerEl) return;
  const selected = new Set((selectedKeys || []).map((k) => String(k).toLowerCase()));
  containerEl.innerHTML = ERP_APP_OPTIONS.map(
    (app) => `
      <label class="system-access-item">
        <input
          type="checkbox"
          name="allowedAppKeys"
          value="${app.key}"
          ${selected.has(app.key) ? 'checked' : ''}
        />
        <span>
          <strong>${escapeHtml(app.label)}</strong>
          <span class="code muted">(${escapeHtml(app.desc)})</span>
        </span>
      </label>
    `
  ).join('');
}

function readAppAccessPayload(roleEl, modeEl, listEl) {
  if (roleEl?.value === 'admin' || modeEl?.value !== 'selected') {
    return { allAppsAccess: true, allowedAppKeys: [] };
  }
  const keys = [...listEl.querySelectorAll('input[name="allowedAppKeys"]:checked')].map((el) =>
    String(el.value)
  );
  return { allAppsAccess: false, allowedAppKeys: keys };
}

function renderUserAppsBadges(u) {
  if (u.role === 'admin' || u.allAppsAccess !== false) {
    return '<span class="badge badge-income" title="Access to all Entry.ERP apps">All Apps</span>';
  }
  const keys = Array.isArray(u.allowedAppKeys) ? u.allowedAppKeys : [];
  if (keys.length === 0) {
    return '<span class="badge badge-expense">No Apps</span>';
  }
  const labelMap = new Map(ERP_APP_OPTIONS.map((a) => [a.key, a.label]));
  return keys
    .map((k) => `<span class="perm-pill">${escapeHtml(labelMap.get(k) || k)}</span>`)
    .join(' ');
}

function renderUserSystemsCell(u) {
  const appPart = `<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">${renderUserAppsBadges(u)}</div>`;
  if (u.role === 'admin' || u.allSystemsAccess) {
    return `<span class="badge badge-system">All Systems</span>${appPart}`;
  }
  const ids = Array.isArray(u.allowedLedgerIds) ? u.allowedLedgerIds : [];
  if (ids.length === 0) {
    return `<span class="badge badge-expense">No Systems</span>${appPart}`;
  }
  const nameMap = new Map(allLedgers.map((l) => [Number(l.id), l.name]));
  const names = ids.map((id) => nameMap.get(Number(id)) || `System #${id}`);
  const visible = names.slice(0, 2);
  const extra = names.length - visible.length;
  const pills = visible
    .map((n) => `<span class="perm-pill">${escapeHtml(n)}</span>`)
    .join('');
  const extraPill =
    extra > 0
      ? `<span class="perm-pill" title="${escapeHtml(names.join(', '))}">+${extra} more</span>`
      : '';
  return `<div class="perm-pills" title="${escapeHtml(names.join(', '))}">${pills}${extraPill}</div>${appPart}`;
}

let selectedDirectoryUserId = null;

function syncUsersCommandBar() {
  const viewBtn = document.getElementById('users-cmd-view');
  const editBtn = document.getElementById('users-cmd-edit');
  const rolesBtn = document.getElementById('users-cmd-roles');
  const toggleBtn = document.getElementById('users-cmd-toggle-status');
  const statusEl = document.getElementById('users-selection-status');

  const selected = users.find((u) => u.id === selectedDirectoryUserId) || null;
  if (!selected) {
    selectedDirectoryUserId = null;
  }

  const hasSelection = Boolean(selected);
  if (viewBtn) viewBtn.disabled = !hasSelection;
  if (editBtn) editBtn.disabled = !hasSelection;
  if (rolesBtn) rolesBtn.disabled = !hasSelection;

  if (toggleBtn) {
    if (!selected) {
      toggleBtn.disabled = true;
      toggleBtn.textContent = 'Disable';
      toggleBtn.className = 'btn btn-ghost btn-sm';
      toggleBtn.removeAttribute('title');
    } else if (selected.isDisabled) {
      toggleBtn.disabled = false;
      toggleBtn.textContent = selected.pendingAdminConfirmation ? 'Confirm & Enable' : 'Enable';
      toggleBtn.className = `btn ${selected.pendingAdminConfirmation ? 'btn-primary' : 'btn-ghost'} btn-sm`;
      toggleBtn.removeAttribute('title');
    } else {
      const isSelf = selected.id === currentUser?.id;
      toggleBtn.disabled = isSelf;
      toggleBtn.textContent = 'Disable';
      toggleBtn.className = 'btn-danger-sm';
      if (isSelf) {
        toggleBtn.setAttribute('title', 'You cannot disable your own account');
      } else {
        toggleBtn.removeAttribute('title');
      }
    }
  }

  if (statusEl) {
    statusEl.textContent = selected
      ? `Selected: ${selected.formattedName || selected.displayName || selected.username}`
      : 'Select a user to view or manage';
  }
}

function renderUsersTable() {
  if (!hasPerm('users.manage')) return;
  const selfId = currentUser?.id;
  const searchQuery = String(document.getElementById('users-search-input')?.value || '').trim().toLowerCase();
  const statusFilter = String(document.getElementById('users-status-filter')?.value || 'all');

  const filtered = users.filter((u) => {
    if (statusFilter === 'active' && u.isDisabled) return false;
    if (statusFilter === 'disabled' && !u.isDisabled) return false;
    if (searchQuery) {
      const hay = `${u.displayName || ''} ${u.formattedName || ''} ${u.username || ''} ${u.email || ''}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  if (selectedDirectoryUserId !== null && !filtered.some((u) => u.id === selectedDirectoryUserId)) {
    selectedDirectoryUserId = null;
  }

  const countBadge = document.getElementById('users-count-badge');
  if (countBadge) {
    countBadge.textContent = `${filtered.length} ${filtered.length === 1 ? 'user' : 'users'}`;
  }

  if (!filtered.length) {
    els.usersTbody.innerHTML = '<tr><td colspan="7" class="empty-state">No users match your search or filter.</td></tr>';
    syncUsersCommandBar();
    return;
  }

  els.usersTbody.innerHTML = filtered
    .map((u) => {
      const isSelf = u.id === selfId;
      const isSelected = u.id === selectedDirectoryUserId;
      const selfTag = isSelf ? ' <span class="badge badge-system">You</span>' : '';
      const opRoleKey = u.operationalRole || u.role;
      const roleLabel = u.operationalRoleName || u.roleName || opRoleKey;
      const adminLabel = u.adminRoleName || u.adminRole;
      let roleBadge;
      if (u.adminRole && u.adminRole === opRoleKey) {
        roleBadge = `<span class="badge badge-equity" title="Admin Duty role">Admin: ${escapeHtml(adminLabel)}</span>`;
      } else if (u.adminRole) {
        roleBadge =
          `<span class="badge badge-${roleBadgeClass(opRoleKey)}" title="Operational Duty role">Operator: ${escapeHtml(roleLabel)}</span>` +
          `<span class="badge badge-equity" title="Separate Admin Duty role">Admin: ${escapeHtml(adminLabel)}</span>`;
      } else {
        roleBadge = `<span class="badge badge-${roleBadgeClass(opRoleKey)}">${escapeHtml(roleLabel)}</span>`;
      }
      const systemsCell = renderUserSystemsCell(u);
      const statusBadge = u.isDisabled
        ? u.pendingAdminConfirmation
          ? '<span class="badge badge-liability" title="Migrated user disabled until confirmed by an administrator">Pending Confirmation</span>'
          : '<span class="badge badge-expense">Disabled</span>'
        : '<span class="badge badge-income">Active</span>';
      const tzLabel = u.useSystemRegional
        ? `${escapeHtml(u.timezone || 'UTC')} <span class="muted">(system)</span>`
        : escapeHtml(u.timezone || 'UTC');

      return `
        <tr class="${u.isDisabled ? 'row-disabled' : ''}${isSelected ? ' row-selected' : ''}" data-user-row="${u.id}" aria-selected="${isSelected ? 'true' : 'false'}" style="cursor:pointer;${isSelected ? 'background:var(--ux-surface-subtle, #eef2ff);' : ''}">
          <td style="text-align:center;">
            <input
              type="checkbox"
              data-select-user="${u.id}"
              ${isSelected ? 'checked' : ''}
              aria-label="Select ${escapeHtml(u.displayName || u.username)}"
            />
          </td>
          <td>
            <div class="user-cell-name">${escapeHtml(u.displayName)}${selfTag}</div>
            <div class="user-cell-username">${escapeHtml(u.username)}${u.email ? ` · ${escapeHtml(u.email)}` : ''}</div>
          </td>
          <td><div style="display:flex;flex-wrap:wrap;gap:6px;">${roleBadge}</div></td>
          <td>${systemsCell}</td>
          <td class="code">${tzLabel}</td>
          <td>${statusBadge}</td>
          <td class="code" title="UTC: ${escapeHtml(u.createdAt)}">
            ${escapeHtml(formatDateTimeInZone(u.createdAt, currentUser))}
          </td>
        </tr>
      `;
    })
    .join('');

  syncUsersCommandBar();
}

/* ---------------- Roles & Permissions (RBAC) ---------------- */

function getRoleGroupAccent(groupName) {
  const g = String(groupName || '').toLowerCase();
  if (g.includes('ledger') || g.includes('transaction')) return '#10b981';
  if (g.includes('control') || g.includes('sod')) return '#f59e0b';
  if (g.includes('chart') || g.includes('account')) return '#6366f1';
  if (g.includes('period')) return '#8b5cf6';
  if (g.includes('system')) return '#06b6d4';
  if (g.includes('audit') || g.includes('compliance')) return '#14b8a6';
  if (g.includes('admin')) return '#f43f5e';
  if (g.includes('currency') || g.includes('fx')) return '#0ea5e9';
  return '#3b82f6';
}

function renderPermissionCheckboxes(selectedPermissions = []) {
  if (!els.rolePermissionsGrid) return;
  const selected = new Set(selectedPermissions);
  const byGroup = new Map();
  for (const perm of permissionsCatalog) {
    if (!byGroup.has(perm.group)) byGroup.set(perm.group, []);
    byGroup.get(perm.group).push(perm);
  }

  els.rolePermissionsGrid.classList.add('token-perm-grid');
  const html = [];
  for (const [group, items] of byGroup.entries()) {
    const accent = getRoleGroupAccent(group);
    const checkedCount = items.filter((p) => selected.has(p.key)).length;
    const rows = items
      .map(
        (p) => `
        <label class="token-perm-item">
          <input
            type="checkbox"
            name="rolePermission"
            value="${escapeHtml(p.key)}"
            ${selected.has(p.key) ? 'checked' : ''}
          />
          <span class="token-perm-label">
            <span class="token-perm-name">${escapeHtml(p.label)}</span>
            <span class="muted" style="font-size: 11px;">${escapeHtml(p.description)}</span>
          </span>
        </label>
      `
      )
      .join('');
    html.push(`
      <div class="token-perm-card ${checkedCount > 0 ? 'has-selected' : ''}" style="--tok-accent: ${accent};">
        <div class="token-perm-card-head">
          <span class="token-perm-card-title">${escapeHtml(group)}</span>
          <span class="token-perm-count">${checkedCount}/${items.length}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">${rows}</div>
      </div>
    `);
  }
  els.rolePermissionsGrid.innerHTML = html.join('');
}

function populateRoleCloneSelect() {
  if (!els.roleCloneSelect) return;
  const opts = ['<option value="">— Blank —</option>'];
  for (const r of roles) {
    opts.push(
      `<option value="${escapeHtml(r.key)}">${escapeHtml(r.name)} (${r.permissions.length} perms)</option>`
    );
  }
  els.roleCloneSelect.innerHTML = opts.join('');
}

function getSelectedRolePermissions() {
  return [...els.rolePermissionsGrid.querySelectorAll('input[name="rolePermission"]:checked')].map(
    (el) => el.value
  );
}

function resetRoleForm() {
  els.roleEditKey.value = '';
  els.roleNameInput.value = '';
  els.roleKeyInput.value = '';
  els.roleKeyInput.disabled = false;
  els.roleDescInput.value = '';
  if (els.roleCloneSelect) els.roleCloneSelect.value = '';
  els.roleFormHeading.textContent = 'Create Custom Role';
  els.saveRoleBtn.textContent = 'Create Custom Role';
  els.cancelEditRoleBtn.classList.add('hidden');
  renderPermissionCheckboxes(['ledger.view']);
}

function renderRolesDirectory() {
  if (!hasPerm('roles.manage') || !els.rolesList) return;
  const permLabelMap = new Map(permissionsCatalog.map((p) => [p.key, p.label]));

  els.rolesList.innerHTML = roles
    .map((role) => {
      const catKey = role.isSystem ? role.category || 'operations' : 'custom';
      const catLabel = ROLE_CATEGORY_LABELS[catKey] || 'Operations';
      const kindBadge = role.isSystem
        ? `<span class="badge badge-${roleBadgeClass(role.key)}">${escapeHtml(catLabel)}</span>`
        : '<span class="badge badge-income">Custom Role</span>';
      const userCountText = `${role.userCount ?? 0} user${role.userCount === 1 ? '' : 's'}`;
      const pills = role.permissions
        .map(
          (k) =>
            `<span class="perm-pill" title="${escapeHtml(k)}">${escapeHtml(permLabelMap.get(k) || k)}</span>`
        )
        .join('');
      const actions = role.isSystem
        ? `<button type="button" class="btn btn-ghost btn-sm" data-clone-role="${escapeHtml(role.key)}">Clone as Custom</button>`
        : `
          <button type="button" class="btn btn-ghost btn-sm" data-edit-role="${escapeHtml(role.key)}">Edit</button>
          <button
            type="button"
            class="btn-danger-sm"
            data-delete-role="${escapeHtml(role.key)}"
            ${role.userCount > 0 ? 'disabled title="Reassign users before deleting this role"' : ''}
          >Delete</button>
        `;

      return `
        <article class="role-card">
          <div class="role-card-head">
            <div class="role-card-title">
              <strong>${escapeHtml(role.name)}</strong>
              <span class="code muted">${escapeHtml(role.key)}</span>
              ${kindBadge}
              <span class="muted" style="font-size: 12px;">· ${escapeHtml(userCountText)}</span>
            </div>
            <div class="row-actions">${actions}</div>
          </div>
          ${role.description ? `<p class="role-card-desc">${escapeHtml(role.description)}</p>` : ''}
          <div class="perm-pills">${pills}</div>
        </article>
      `;
    })
    .join('');
}

/* ---------------- Audit Trail (RBAC) ---------------- */

function summarizeAuditDetails(action, details = {}) {
  if (!details || typeof details !== 'object') return '—';
  const parts = [];

  if (action === 'user.create') {
    if (details.role) parts.push(`role: ${details.role}`);
    if (details.systemAccess) parts.push(`systems: ${details.systemAccess}`);
    if (details.timezone) parts.push(`timezone: ${details.timezone}`);
    return parts.join('; ') || 'Account created';
  }

  if (action === 'role.create') {
    const count = Array.isArray(details.permissions) ? details.permissions.length : 0;
    return `Created custom role (${count} permission${count === 1 ? '' : 's'})`;
  }
  if (action === 'role.delete') {
    return 'Deleted custom role';
  }
  if (action === 'role.update') {
    if (details.name) parts.push(`name: ${details.name.from} → ${details.name.to}`);
    if (details.description) parts.push('description updated');
    if (Array.isArray(details.permissionsAdded) && details.permissionsAdded.length) {
      parts.push(`added: ${details.permissionsAdded.join(', ')}`);
    }
    if (Array.isArray(details.permissionsRemoved) && details.permissionsRemoved.length) {
      parts.push(`removed: ${details.permissionsRemoved.join(', ')}`);
    }
    return parts.join('; ') || 'Role updated';
  }

  if (action === 'system.create') {
    const bits = [];
    if (details.currency) bits.push(details.currency);
    if (details.accountingMethod) bits.push(details.accountingMethod);
    return bits.length ? `Created system (${bits.join(', ')})` : 'Created bookkeeping system';
  }
  if (action === 'system.clone_unmasked' || action === 'system.cloned_unmasked') {
    const bits = ['deidentified: false (confirmed)'];
    if (details.sourceEnvironment && details.targetEnvironment) {
      bits.push(`${String(details.sourceEnvironment).toUpperCase()} → ${String(details.targetEnvironment).toUpperCase()}`);
    } else if (details.targetEnvironment) {
      bits.push(`target: ${String(details.targetEnvironment).toUpperCase()}`);
    }
    if (details.attachmentsCopied !== undefined) {
      bits.push(`${Number(details.attachmentsCopied)} attachment(s) copied`);
    }
    return bits.join(' · ');
  }
  if (action === 'system.archive') return 'Archived bookkeeping system';
  if (action === 'system.restore') return 'Restored bookkeeping system';
  if (action === 'system.delete') return 'Deleted bookkeeping system';
  if (action === 'opening_balances.update') {
    return details.cleared
      ? 'Cleared opening balances'
      : `Updated opening balances (${details.lineCount ?? 0} lines)`;
  }
  if (action === 'period.lock') {
    const dateLabel = details.lockThroughDate ? String(details.lockThroughDate).slice(0, 10) : '';
    return `Locked accounting period through ${dateLabel}`;
  }
  if (action === 'period.unlock') {
    const prevLabel = details.previousLockThroughDate
      ? String(details.previousLockThroughDate).slice(0, 10)
      : '';
    return prevLabel ? `Unlocked period (was locked through ${prevLabel})` : 'Unlocked accounting period';
  }
  if (action === 'period.year_end_close') {
    const endLabel = details.periodEnd ? String(details.periodEnd).slice(0, 10) : '';
    const entryPart = details.closingEntryId ? ` · Closing Entry #${details.closingEntryId}` : ' · $0 net income';
    return `Closed fiscal year ending ${endLabel}${entryPart}`;
  }
  if (action === 'journal.void') {
    const base = `Voided #${details.originalEntryId ?? '?'} via reversing entry #${details.reversalEntryId ?? '?'}`;
    const ledgerPart = details.ledgerName ? ` (${details.ledgerName})` : '';
    const reasonPart = details.reason ? ` — Reason: ${details.reason}` : '';
    return `${base}${ledgerPart}${reasonPart}`;
  }
  if (action === 'attachment.upload') {
    const kb = details.sizeBytes ? `${Math.max(1, Math.round(details.sizeBytes / 1024))} KB` : '';
    return `Attached ${details.filename || 'file'}${details.mimeType ? ` (${details.mimeType}` : ''}${kb ? `, ${kb}` : ''}${details.mimeType ? ')' : ''}`;
  }
  if (action === 'attachment.delete') {
    return `Removed attachment ${details.filename || ''} from entry #${details.entryId ?? '?'}`;
  }

  const fieldLabels = {
    username: 'username',
    email: 'email',
    title: 'title',
    givenName: 'given name',
    middleNames: 'middle name(s)',
    familyName: 'surname',
    suffix: 'suffix',
    nameOrder: 'name order',
    fullName: 'formatted name',
    displayName: 'name',
    role: 'role',
    adminRole: 'admin role',
    theme: 'theme',
    appAccess: 'app access',
    systemAccess: 'system access',
    country: 'country',
    timezone: 'timezone',
    locale: 'locale',
    dateFormat: 'date format',
    timeFormat: 'time format',
    defaultCurrency: 'currency',
    minPasswordLength: 'min password length',
    rejectCommonPasswords: 'block common passwords',
    loginMaxAttempts: 'login lockout attempts',
    loginLockoutMinutes: 'lockout duration (min)',
    disableLoginLockout: 'disable tutorial account locking',
  };

  if (details.useSystemRegional) {
    parts.push(
      details.useSystemRegional.to
        ? 'regional mode: Personal → System Defaults'
        : 'regional mode: System Defaults → Personal'
    );
  }
  if (details.isMononym) {
    parts.push(
      details.isMononym.to ? 'mononym: No → Yes' : 'mononym: Yes → No'
    );
  }

  for (const [key, label] of Object.entries(fieldLabels)) {
    if (details[key] !== undefined && details[key] !== null) {
      const val = details[key];
      if (typeof val === 'object' && ('from' in val || 'to' in val)) {
        parts.push(`${label}: ${formatDiffValue(val.from)} → ${formatDiffValue(val.to)}`);
      } else {
        parts.push(`${label}: ${formatDiffValue(val)}`);
      }
    }
  }
  if (details.isDisabled) {
    parts.push(
      details.isDisabled.to
        ? 'status: Active → Disabled (sessions revoked)'
        : 'status: Disabled → Active'
    );
  }
  if (details.passwordChanged) {
    if (details.selfService) {
      const notes = [];
      if (details.clearedDefaultPassword) notes.push('default password cleared');
      if (Number(details.otherSessionsRevoked) > 0) {
        notes.push(
          `${details.otherSessionsRevoked} other session${details.otherSessionsRevoked === 1 ? '' : 's'} revoked`
        );
      }
      parts.push(
        notes.length ? `password changed (${notes.join('; ')})` : 'password changed by user'
      );
    } else {
      parts.push('password reset');
    }
  }

  // Generic fallback so any recorded audit details key never silently renders as '—'
  if (parts.length === 0) {
    for (const [key, val] of Object.entries(details)) {
      if (val === undefined || val === null || key === 'requestId') continue;
      if (typeof val === 'object' && !Array.isArray(val) && ('from' in val || 'to' in val)) {
        parts.push(`${key}: ${formatDiffValue(val.from)} → ${formatDiffValue(val.to)}`);
      } else if (typeof val === 'object' && !Array.isArray(val)) {
        parts.push(`${key}: ${JSON.stringify(val)}`);
      } else {
        parts.push(`${key}: ${formatDiffValue(val)}`);
      }
    }
  }

  return parts.length ? parts.join('; ') : '—';
}

function formatDiffValue(val) {
  if (Array.isArray(val)) return `[${val.length} item${val.length === 1 ? '' : 's'}]`;
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (val === null || val === undefined || val === '') return '—';
  return String(val);
}

function renderMigrationAuditDetailsHtml(details = {}) {
  const m = details.migration || {};
  const s = details.summary || {};
  const c = details.changes || {};
  const warnings = Array.isArray(details.warnings) ? details.warnings : [];

  const headline = `${m.stageTransition ? `${escapeHtml(m.stageTransition)} · ` : ''}+${Number(s.added || 0)} added · ~${Number(s.modified || 0)} modified · ${Number(s.archived || 0)} archived`;

  const provenanceRows = [
    m.pipelineName ? `<div><strong>Pipeline:</strong> ${escapeHtml(m.pipelineName)}</div>` : '',
    m.sourceSystem ? `<div><strong>Source:</strong> ${escapeHtml(m.sourceSystem)} (${escapeHtml(String(m.sourceEnvironment || 'dev').toUpperCase())})</div>` : '',
    m.sha256Checksum ? `<div><strong>SHA-256:</strong> <code>${escapeHtml(m.sha256Checksum.slice(0, 16))}&hellip;</code></div>` : '',
    m.testVerifiedBy
      ? `<div><strong>TEST Sign-Off:</strong> ${escapeHtml(m.testVerifiedBy)} (${escapeHtml(formatDateTimeInZone(m.testVerifiedAt, currentUser))})</div>`
      : '',
    m.backupFilename ? `<div><strong>Pre-Promotion Backup:</strong> <code>${escapeHtml(m.backupFilename)}</code></div>` : '',
  ]
    .filter(Boolean)
    .join('');

  const sectionBlocks = [];

  const renderFieldChanges = (title, fieldChanges) => {
    if (!Array.isArray(fieldChanges) || !fieldChanges.length) return;
    sectionBlocks.push(`
      <div class="audit-mig-section">
        <div class="audit-mig-section-title">${escapeHtml(title)}</div>
        <ul>
          ${fieldChanges
            .map(
              (ch) =>
                `<li><strong>${escapeHtml(ch.field)}:</strong> <code>${escapeHtml(formatDiffValue(ch.from))}</code> &rarr; <code>${escapeHtml(formatDiffValue(ch.to))}</code></li>`
            )
            .join('')}
        </ul>
      </div>
    `);
  };

  const renderEntitySection = (title, sec) => {
    if (!sec) return;
    const items = [];
    for (const a of sec.added || []) {
      items.push(`<li><span class="badge badge-income">Added</span> ${escapeHtml(a)}</li>`);
    }
    for (const mod of sec.modifiedDetails || []) {
      const diffs = (mod.changes || [])
        .map(
          (ch) =>
            `${escapeHtml(ch.field)}: <code>${escapeHtml(formatDiffValue(ch.from))}</code> &rarr; <code>${escapeHtml(formatDiffValue(ch.to))}</code>`
        )
        .join('; ');
      items.push(`<li><span class="badge badge-asset">Modified</span> <strong>${escapeHtml(mod.item)}</strong>${diffs ? ` — ${diffs}` : ''}</li>`);
    }
    if (!(sec.modifiedDetails || []).length && (sec.modified || []).length) {
      for (const mItem of sec.modified) {
        items.push(`<li><span class="badge badge-asset">Modified</span> ${escapeHtml(mItem)}</li>`);
      }
    }
    for (const ar of sec.archived || []) {
      items.push(`<li><span class="badge badge-liability">Archived</span> ${escapeHtml(ar)}</li>`);
    }
    if (!items.length) return;
    sectionBlocks.push(`
      <div class="audit-mig-section">
        <div class="audit-mig-section-title">${escapeHtml(title)}</div>
        <ul>${items.join('')}</ul>
      </div>
    `);
  };

  renderFieldChanges('System Regional Settings', c.systemSettings?.changes);
  renderEntitySection('Chart of Accounts', c.accounts);
  renderFieldChanges('Tax Settings', c.taxSettings?.changes);
  renderEntitySection('Tax Codes', c.taxCodes);
  renderEntitySection('Roles & Permissions', c.roles);
  renderEntitySection('Departments', c.departments);
  renderEntitySection('Recurring Templates', c.recurringTemplates);

  if (c.openingBalances?.status === 'will_apply') {
    sectionBlocks.push(`
      <div class="audit-mig-section">
        <div class="audit-mig-section-title">Opening Balances</div>
        <ul><li><span class="badge badge-income">Applied</span> First go-live opening balances (${Number(c.openingBalances.lineCount || 0)} lines, dated ${escapeHtml(c.openingBalances.entryDate || '')})</li></ul>
      </div>
    `);
  }

  const warnHtml = warnings.length
    ? `<div class="audit-mig-section"><div class="audit-mig-section-title">Warnings</div><ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : '';

  const bodyHtml = sectionBlocks.length
    ? sectionBlocks.join('')
    : '<p class="muted" style="margin: 6px 0 0 0;">No configuration differences were required (target already matched package).</p>';

  return `
    <div class="audit-mig-headline">${headline}</div>
    <details class="audit-migration-details">
      <summary>View Full Migration Report</summary>
      <div class="audit-mig-body">
        ${provenanceRows ? `<div class="audit-mig-provenance">${provenanceRows}</div>` : ''}
        ${bodyHtml}
        ${warnHtml}
      </div>
    </details>
  `;
}

const MIGRATION_AUDIT_ACTIONS = new Set([
  'migration.promote',
  'config.package_apply',
  'system.deidentify_clone',
  'system.clone_unmasked',
  'system.cloned_unmasked',
]);

function renderAuditTrail() {
  if (!hasPerm('audit.view')) return;
  const visible = auditFilter
    ? auditLogs.filter((l) =>
        auditFilter === 'migration'
          ? l.targetType === 'migration' || MIGRATION_AUDIT_ACTIONS.has(l.action)
          : l.targetType === auditFilter
      )
    : auditLogs;

  if (!visible.length) {
    els.auditTbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty-state">No audit events recorded yet.</td>
      </tr>
    `;
    return;
  }

  els.auditTbody.innerHTML = visible
    .map((log) => {
      const meta = ACTION_META[log.action] || { label: log.action, badge: 'system' };
      const isConsolidatedMigration =
        (log.action === 'migration.promote' || log.action === 'config.package_apply') &&
        log.details &&
        (log.details.changes || log.details.migration);
      const detailsCellHtml = isConsolidatedMigration
        ? renderMigrationAuditDetailsHtml(log.details)
        : escapeHtml(summarizeAuditDetails(log.action, log.details));
      const actorTz = log.actorTimezone || 'UTC';
      const actorTzName = log.actorTzName ? ` · ${log.actorTzName}` : '';
      const actorLocal = (log.createdAtLocal || log.createdAt).replace('T', ' ');
      const viewerLocal = formatDateTimeInZone(log.createdAt, currentUser);
      const tooltip = `Recorded actor local: ${actorLocal} (${actorTz}${actorTzName})\nUTC: ${log.createdAt}\nYour current TZ: ${viewerLocal}`;

      const duty = log.actorDuty || 'operator';
      const dutyBadge =
        duty === 'admin'
          ? '<span class="badge badge-equity">Admin Duty</span>'
          : duty === 'system'
            ? '<span class="badge badge-system">System</span>'
            : '<span class="badge badge-asset">Operator</span>';
      const roleNote = log.actorRole
        ? `<div class="user-cell-username">Role: <code>${escapeHtml(log.actorRole)}</code></div>`
        : '';

      return `
        <tr class="${isConsolidatedMigration ? 'audit-row-migration' : ''}">
          <td title="${escapeHtml(tooltip)}">
            <div class="code">${escapeHtml(actorLocal)}</div>
            <div class="user-cell-username">
              ${escapeHtml(actorTz)}${escapeHtml(actorTzName)} · UTC: ${escapeHtml(log.createdAt)}
            </div>
          </td>
          <td>
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <strong>${escapeHtml(log.actorUsername)}</strong>
              ${dutyBadge}
            </div>
            ${roleNote}
          </td>
          <td><span class="badge badge-${meta.badge}">${escapeHtml(meta.label)}</span></td>
          <td>${escapeHtml(log.targetLabel || log.targetId || '—')}</td>
          <td class="audit-details">${detailsCellHtml}</td>
        </tr>
      `;
    })
    .join('');
}

async function refreshAuditLogs() {
  const data = await api('/api/v1/audit-logs?limit=100');
  auditLogs = data.logs || [];
  renderAuditTrail();
}

function formatNamePreview({
  title = '',
  givenName = '',
  middleNames = '',
  familyName = '',
  suffix = '',
  isMononym = false,
  nameOrder = 'given_first',
}) {
  const t = title.trim();
  const g = givenName.trim();
  const m = isMononym ? '' : middleNames.trim();
  const f = isMononym ? '' : familyName.trim();
  const s = suffix.trim();
  const coreParts = isMononym
    ? [g]
    : nameOrder === 'family_first'
      ? [f, g, m]
      : [g, m, f];
  const core = coreParts.filter(Boolean).join(' ');
  if (!core) return '—';
  return [t, core, s].filter(Boolean).join(' ');
}

function toggleMononymFields(isMononym, givenLabel, middleWrap, familyWrap, orderWrap) {
  givenLabel.textContent = isMononym ? 'Name (Mononym)' : 'First / Given Name';
  middleWrap.classList.toggle('hidden', isMononym);
  familyWrap.classList.toggle('hidden', isMononym);
  orderWrap.classList.toggle('hidden', isMononym);
}

function updateMyProfilePreview() {
  const isMononym = els.myIsMononym.checked;
  toggleMononymFields(
    isMononym,
    els.myGivenLabel,
    els.myMiddleWrap,
    els.myFamilyWrap,
    els.myOrderWrap
  );
  els.myNamePreview.textContent = formatNamePreview({
    title: els.myTitle.value,
    givenName: els.myGivenName.value,
    middleNames: els.myMiddleNames.value,
    familyName: els.myFamilyName.value,
    suffix: els.mySuffix.value,
    isMononym,
    nameOrder: els.myNameOrder.value,
  });
}

function renderHeaderAndRoleAccess() {
  const tz = currentUser.timezone || 'UTC';
  els.userName.textContent = currentUser.formattedName || currentUser.displayName || currentUser.username;
  if (els.userDutyPill) {
    const isAdminDuty = currentUser.activeDuty === 'admin';
    els.userDutyPill.textContent = isAdminDuty ? 'Admin Duty' : 'Operator';
    els.userDutyPill.className = `badge ${isAdminDuty ? 'badge-equity' : 'badge-asset'}`;
    els.userDutyPill.title = isAdminDuty
      ? `Signed in under Admin Duty (${currentUser.roleName || currentUser.role})`
      : `Signed in under Operational Duty (${currentUser.roleName || currentUser.role})`;
  }
  if (els.myPasswordHeading) {
    els.myPasswordHeading.textContent =
      currentUser.activeDuty === 'admin'
        ? 'Change Admin Duty Password'
        : 'Change Operational Password';
  }
  if (els.myPasswordHint) {
    els.myPasswordHint.textContent =
      currentUser.activeDuty === 'admin'
        ? 'You are signed in under Admin Duty — this updates your Admin Password only. Other active sessions will be signed out automatically.'
        : 'You are signed in under Operational Duty — this updates your Operational Password only. To change your Admin Password, sign in under Admin Duty.';
  }
  if (els.savePasswordBtn) {
    els.savePasswordBtn.textContent =
      currentUser.activeDuty === 'admin'
        ? 'Update Admin Password'
        : 'Update Operational Password';
  }
  els.userTz.textContent = tz;
  els.auditTzLabel.textContent = tz;

  const canSystem = hasPerm('settings.system');
  const canUsers = hasPerm('users.manage');
  const canRoles = hasPerm('roles.manage');
  const canAudit = hasPerm('audit.view');
  const canPostingRules =
    hasPerm('accounts.manage') ||
    hasPerm('settings.system') ||
    String(currentUser?.activeDuty || '').toLowerCase() === 'admin';
  els.adminCogIndicator?.classList.toggle('hidden', !hasAnySettingsAreaAccess());
  els.backToLedgerBtn?.classList.toggle('hidden', !hasPerm('ledger.view'));
  els.tabBtnSystem.classList.toggle('hidden', !canSystem);
  els.tabBtnUsers.classList.toggle('hidden', !canUsers);
  els.tabBtnRoles?.classList.toggle('hidden', !canRoles);
  els.tabBtnAudit.classList.toggle('hidden', !canAudit);
  els.tabBtnPostingRules?.classList.toggle('hidden', !canPostingRules);
  if (els.defaultPasswordBanner) {
    const mustChange = Boolean(currentUser.mustChangePassword);
    const showWarning = mustChange || (canUsers && Boolean(currentUser.hasDefaultPassword));
    els.defaultPasswordBanner.classList.toggle('hidden', !showWarning);
    const bannerSpan = els.defaultPasswordBanner.querySelector('.security-banner-text span');
    if (bannerSpan) {
      bannerSpan.textContent = mustChange
        ? 'Action required: Your migrated account requires you to set a new password now.'
        : 'Security warning: The default admin password has not been changed yet.';
    }
  }

  els.myUsernameReadonly.value = currentUser.username || '';
  if (els.myEmail) els.myEmail.value = currentUser.email || '';
  els.myIsMononym.checked = Boolean(currentUser.isMononym);
  els.myTitle.value = currentUser.title || '';
  els.myGivenName.value = currentUser.givenName || '';
  els.myMiddleNames.value = currentUser.middleNames || '';
  els.myFamilyName.value = currentUser.familyName || '';
  els.mySuffix.value = currentUser.suffix || '';
  els.myNameOrder.value = currentUser.nameOrder || 'given_first';
  if (els.myTheme) els.myTheme.value = currentUser.theme || 'light';
  applyTheme(currentUser.theme || 'light', { timezone: currentUser.timezone });
  els.myRoleBadge.textContent = currentUser.roleName || currentUser.role;
  els.myRoleBadge.className = `badge badge-${roleBadgeClass(currentUser.role)}`;
  updateMyProfilePreview();
}

/* ---------------- Event Listeners ---------------- */

els.bannerChangePasswordBtn?.addEventListener('click', focusPasswordChangeCard);

// Tab & hash navigation
for (const btn of els.tabs) {
  btn.addEventListener('click', () => activateSettingsTab(btn.dataset.settingsTab));
}

window.addEventListener('hashchange', () => {
  const hashTab = window.location.hash.replace(/^#/, '');
  if (hashTab) activateSettingsTab(hashTab);
});

// System Settings events (Admin)
els.sysCountry.addEventListener('change', () => {
  applyPresetToRefs(sysRefs, els.sysCountry.value);
  updateSystemPreview();
});
els.sysResetCountryBtn.addEventListener('click', () => {
  applyPresetToRefs(sysRefs, els.sysCountry.value);
  updateSystemPreview();
});
for (const el of [
  els.sysTimezone,
  els.sysLocale,
  els.sysDateFormat,
  els.sysTimeFormat,
  els.sysCurrency,
]) {
  el.addEventListener('change', updateSystemPreview);
}

els.sysForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = readRegionalRefs(sysRefs);
  els.saveSystemBtn.disabled = true;
  els.saveSystemBtn.textContent = 'Saving...';

  try {
    const data = await api('/api/v1/system-settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    systemSettings = data.systemSettings;
    if (data.user) currentUser = data.user;
    if (data.users) users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;

    renderHeaderAndRoleAccess();
    updateSystemPreview();
    updateMyRegionalPreview();
    renderUsersTable();
    renderAuditTrail();
    showFeedback(
      `System Settings saved (${getCountryPreset(systemSettings.country).name} · ${systemSettings.timezone}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveSystemBtn.disabled = false;
    els.saveSystemBtn.textContent = 'Save System Settings';
  }
});

function populateSecurityHardeningForm(settings) {
  if (!els.secForm || !settings) return;
  if (els.secMinPwLen) els.secMinPwLen.value = String(settings.minPasswordLength ?? 8);
  if (els.secRejectCommonPw) els.secRejectCommonPw.checked = settings.rejectCommonPasswords !== false;
  if (els.secLockoutAttempts) els.secLockoutAttempts.value = String(settings.loginMaxAttempts ?? 5);
  if (els.secLockoutMinutes) els.secLockoutMinutes.value = String(settings.loginLockoutMinutes ?? 15);
  if (els.secDisableLoginLockout) els.secDisableLoginLockout.checked = Boolean(settings.disableLoginLockout);
}

els.secForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const payload = {
    minPasswordLength: Number(els.secMinPwLen.value),
    rejectCommonPasswords: Boolean(els.secRejectCommonPw.checked),
    loginMaxAttempts: Number(els.secLockoutAttempts.value),
    loginLockoutMinutes: Number(els.secLockoutMinutes.value),
    disableLoginLockout: Boolean(els.secDisableLoginLockout?.checked),
  };
  els.saveSecurityBtn.disabled = true;
  els.saveSecurityBtn.textContent = 'Saving...';
  try {
    const data = await api('/api/v1/system-settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    systemSettings = data.systemSettings;
    if (data.auditLogs) auditLogs = data.auditLogs;
    populateSecurityHardeningForm(systemSettings);
    renderAuditTrail();
    showFeedback('Security & password hardening rules saved.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveSecurityBtn.disabled = false;
    els.saveSecurityBtn.textContent = 'Save Security Rules';
  }
});

// My Settings: Profile (Structured Name; username & role read-only)
els.myIsMononym.addEventListener('change', updateMyProfilePreview);
for (const input of [
  els.myTitle,
  els.myGivenName,
  els.myMiddleNames,
  els.myFamilyName,
  els.mySuffix,
  els.myNameOrder,
]) {
  input.addEventListener('input', updateMyProfilePreview);
  input.addEventListener('change', updateMyProfilePreview);
}

els.myProfileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const isMononym = els.myIsMononym.checked;
  const payload = {
    email: els.myEmail ? els.myEmail.value.trim() : undefined,
    title: els.myTitle.value.trim(),
    givenName: els.myGivenName.value.trim(),
    middleNames: isMononym ? '' : els.myMiddleNames.value.trim(),
    familyName: isMononym ? '' : els.myFamilyName.value.trim(),
    suffix: els.mySuffix.value.trim(),
    isMononym,
    nameOrder: els.myNameOrder.value,
    theme: els.myTheme?.value || 'light',
  };

  if (isMononym && !payload.givenName) {
    showFeedback('Please enter your name.', 'err');
    els.myGivenName.focus();
    return;
  }
  if (!isMononym && !payload.givenName && !payload.familyName) {
    showFeedback('Enter at least a first/given name or surname.', 'err');
    els.myGivenName.focus();
    return;
  }

  els.saveProfileBtn.disabled = true;
  els.saveProfileBtn.textContent = 'Saving...';
  try {
    const data = await api('/api/v1/auth/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    currentUser = data.user;
    if (data.auditLogs) auditLogs = data.auditLogs;
    renderHeaderAndRoleAccess();
    if (hasPerm('users.manage')) {
      const usersData = await api('/api/v1/users');
      users = usersData.users || [];
      renderUsersTable();
    }
    if (hasPerm('audit.view')) {
      renderAuditTrail();
    }
    showFeedback(`Profile updated to "${currentUser.formattedName}".`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveProfileBtn.disabled = false;
    els.saveProfileBtn.textContent = 'Save Profile';
  }
});

// My Settings: Change Password
els.myPasswordForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const currentPassword = els.myCurrentPassword.value;
  const newPassword = els.myNewPassword.value;
  const confirmPassword = els.myConfirmPassword.value;

  if (!currentPassword) {
    showFeedback('Enter your current password.', 'err');
    els.myCurrentPassword.focus();
    return;
  }
  const minLen = Number(systemSettings?.minPasswordLength || 8);
  if (newPassword.length < minLen) {
    showFeedback(`New password must be at least ${minLen} characters long.`, 'err');
    els.myNewPassword.focus();
    return;
  }
  if (newPassword !== confirmPassword) {
    showFeedback('New password and confirmation do not match.', 'err');
    els.myConfirmPassword.focus();
    return;
  }

  els.savePasswordBtn.disabled = true;
  els.savePasswordBtn.textContent = 'Updating...';
  try {
    const data = await api('/api/v1/auth/me/password', {
      method: 'POST',
      skipAuthRedirect: true,
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    if (data.user) {
      currentUser = data.user;
      renderHeaderAndRoleAccess();
    }
    if (data.auditLogs) {
      auditLogs = data.auditLogs;
      renderAuditTrail();
    }
    els.myPasswordForm.reset();
    showFeedback('Password updated. Other active sessions have been signed out.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.savePasswordBtn.disabled = false;
    els.savePasswordBtn.textContent = 'Update Password';
  }
});

// My Settings: Regional Preferences events (All Users)
els.myUseSystem.addEventListener('change', updateMyRegionalPreview);
els.myCountry.addEventListener('change', () => {
  applyPresetToRefs(myRefs, els.myCountry.value);
  updateMyRegionalPreview();
});
els.myResetCountryBtn.addEventListener('click', () => {
  applyPresetToRefs(myRefs, els.myCountry.value);
  updateMyRegionalPreview();
});
for (const el of [
  els.myTimezone,
  els.myLocale,
  els.myDateFormat,
  els.myTimeFormat,
  els.myCurrency,
]) {
  el.addEventListener('change', updateMyRegionalPreview);
}

els.myForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = els.myUseSystem.checked
    ? { useSystemRegional: true }
    : { useSystemRegional: false, ...readRegionalRefs(myRefs) };

  els.saveMyBtn.disabled = true;
  els.saveMyBtn.textContent = 'Saving...';

  try {
    const data = await api('/api/v1/auth/me/regional', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    currentUser = data.user;
    if (data.systemSettings) systemSettings = data.systemSettings;
    if (data.auditLogs) auditLogs = data.auditLogs;

    renderHeaderAndRoleAccess();
    els.myUseSystem.checked = Boolean(currentUser.useSystemRegional);
    populateRegionalSelects(myRefs, currentUser);
    updateMyRegionalPreview();
    if (hasPerm('users.manage')) {
      const usersData = await api('/api/v1/users');
      users = usersData.users || [];
      renderUsersTable();
    }
    if (hasPerm('audit.view')) {
      renderAuditTrail();
    }
    showFeedback(
      currentUser.useSystemRegional
        ? `Now using System Settings (${currentUser.timezone}).`
        : `Personal regional settings saved (${getCountryPreset(currentUser.country).name} · ${currentUser.timezone}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveMyBtn.disabled = false;
    els.saveMyBtn.textContent = 'Save My Regional Settings';
  }
});

// Admin: Create User
els.newUserRole?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.newUserRole,
    els.newUserSystemMode,
    els.newUserSystemAdminNote,
    els.newUserSystemsList
  );
  syncSystemAccessControl(
    els.newUserRole,
    els.newUserAppMode,
    els.newUserAppAdminNote,
    els.newUserAppsList
  );
});

els.newUserSystemMode?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.newUserRole,
    els.newUserSystemMode,
    els.newUserSystemAdminNote,
    els.newUserSystemsList
  );
});

els.newUserAppMode?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.newUserRole,
    els.newUserAppMode,
    els.newUserAppAdminNote,
    els.newUserAppsList
  );
});

els.editUserRole?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.editUserRole,
    els.editUserSystemMode,
    els.editUserSystemAdminNote,
    els.editUserSystemsList
  );
  syncSystemAccessControl(
    els.editUserRole,
    els.editUserAppMode,
    els.editUserAppAdminNote,
    els.editUserAppsList
  );
});

els.editUserSystemMode?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.editUserRole,
    els.editUserSystemMode,
    els.editUserSystemAdminNote,
    els.editUserSystemsList
  );
});

els.editUserAppMode?.addEventListener('change', () => {
  syncSystemAccessControl(
    els.editUserRole,
    els.editUserAppMode,
    els.editUserAppAdminNote,
    els.editUserAppsList
  );
});

els.newUserMononym?.addEventListener('change', () => {
  toggleMononymFields(
    els.newUserMononym.checked,
    els.newUserGivenLabel,
    els.newUserMiddleWrap,
    els.newUserFamilyWrap,
    els.newUserOrderWrap
  );
});

els.editUserMononym?.addEventListener('change', () => {
  toggleMononymFields(
    els.editUserMononym.checked,
    els.editUserGivenLabel,
    els.editUserMiddleWrap,
    els.editUserFamilyWrap,
    els.editUserOrderWrap
  );
});

els.createUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const fd = new FormData(els.createUserForm);
  const tzVal = String(fd.get('timezone') || '').trim();
  const isMononym = els.newUserMononym.checked;
  const sysAccess = readSystemAccessPayload(
    els.newUserRole,
    els.newUserSystemMode,
    els.newUserSystemsList
  );
  const payload = {
    username: String(fd.get('username') || '').trim(),
    email: String(fd.get('email') || '').trim(),
    title: String(fd.get('title') || '').trim(),
    givenName: String(fd.get('givenName') || '').trim(),
    middleNames: isMononym ? '' : String(fd.get('middleNames') || '').trim(),
    familyName: isMononym ? '' : String(fd.get('familyName') || '').trim(),
    suffix: String(fd.get('suffix') || '').trim(),
    isMononym,
    nameOrder: String(fd.get('nameOrder') || 'given_first'),
    password: String(fd.get('password') || ''),
    role: String(fd.get('role') || 'user'),
    adminRole: String(fd.get('adminRole') || '').trim(),
    adminPassword: String(fd.get('adminPassword') || ''),
    theme: String(fd.get('theme') || 'light'),
    allSystemsAccess: sysAccess.allSystemsAccess,
    allowedLedgerIds: sysAccess.allowedLedgerIds,
    ...readAppAccessPayload(els.newUserRole, els.newUserAppMode, els.newUserAppsList),
  };
  if (tzVal) payload.timezone = tzVal;

  try {
    // Capture selected Job Role Template BEFORE resetting the form (#100)
    const chosenTplKey = String(document.getElementById('new-user-job-template')?.value || '').trim();
    const data = await api('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;
    els.createUserForm.reset();
    els.newUserTimezone.value = '';
    if (els.newUserSystemMode) els.newUserSystemMode.value = 'all';
    renderSystemAccessCheckboxes(els.newUserSystemsList, []);
    syncSystemAccessControl(
      els.newUserRole,
      els.newUserSystemMode,
      els.newUserSystemAdminNote,
      els.newUserSystemsList
    );
    if (els.newUserAppMode) els.newUserAppMode.value = 'all';
    renderAppAccessCheckboxes(els.newUserAppsList, []);
    syncSystemAccessControl(
      els.newUserRole,
      els.newUserAppMode,
      els.newUserAppAdminNote,
      els.newUserAppsList
    );
    toggleMononymFields(
      false,
      els.newUserGivenLabel,
      els.newUserMiddleWrap,
      els.newUserFamilyWrap,
      els.newUserOrderWrap
    );
    if (data.roles) {
      roles = data.roles;
      populateUserRoleSelects();
      renderRolesDirectory();
    }
    renderUsersTable();
    renderAuditTrail();
    if (chosenTplKey && data.user?.id) {
      try {
        const cat = await ensureErpRbacCatalog();
        const tpl = (cat.jobRoleTemplates || []).find((t) => t.key === chosenTplKey);
        if (tpl?.modules) {
          await api(`/api/v1/erp/users/${data.user.id}/grants`, {
            method: 'PATCH',
            body: JSON.stringify({ isErpAdmin: Boolean(payload.adminRole), modules: tpl.modules }),
          });
        }
      } catch {
        // user can fine-tune in the Per-Module Roles tab
      }
    }
    showFeedback(
      `Created user "${data.user.formattedName}" (${data.user.roleName || data.user.role}, ${data.user.timezone}).`,
      'ok'
    );
    const createdUser = users.find((u) => u.id === data.user?.id) || data.user;
    if (createdUser) {
      openUserDetailBlade(createdUser, 'roles');
    } else {
      showUsersBlade('directory');
    }
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

// Admin: Edit / Toggle User
els.cancelEditUserBtn.addEventListener('click', closeEditForm);

let viewedUserId = null;

function openViewUserCard(target) {
  const card = document.getElementById('view-user-card');
  const titleEl = document.getElementById('view-user-title');
  const subEl = document.getElementById('view-user-subtitle');
  const bodyEl = document.getElementById('view-user-body');
  if (!card || !bodyEl || !target) return;
  viewedUserId = target.id;
  if (titleEl) titleEl.textContent = target.formattedName || target.displayName || target.username;
  if (subEl) subEl.textContent = `@${target.username} · ${target.isDisabled ? 'Disabled' : 'Active'}`;

  const opRoleName = target.operationalRoleName || target.operationalRole || target.roleName || target.role;
  const opStatus = target.hasOperationalDuty === false ? 'Not Enabled (Admin-Only)' : `Enabled (${opRoleName})`;
  const adminStatus = target.hasAdminDuty
    ? `Enabled (${target.adminRoleName || target.adminRole || opRoleName})`
    : 'Not Enabled (Operational-Only)';

  bodyEl.innerHTML = `
    <div class="system-access-box" style="margin-bottom: 12px;">
      <div style="font-weight: 600; font-size: 13px; margin-bottom: 8px;">Personal Details</div>
      <div class="review-grid" style="margin-bottom: 0;">
        <div class="review-item">
          <span class="stat-label">Full Name</span>
          <strong>${escapeHtml(target.formattedName || target.displayName)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Email Address</span>
          <strong>${target.email ? escapeHtml(target.email) : '<span class="muted">Not set</span>'}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Timezone</span>
          <strong class="code">${escapeHtml(target.timezone || 'UTC')}</strong>
        </div>
      </div>
    </div>
    <div class="system-access-box" style="margin-bottom: 12px;">
      <div style="font-weight: 600; font-size: 13px; margin-bottom: 8px;">Appearance</div>
      <div class="review-grid" style="margin-bottom: 0;">
        <div class="review-item">
          <span class="stat-label">Theme</span>
          <strong class="code">${escapeHtml(target.theme || 'light')}</strong>
        </div>
      </div>
    </div>
    <div class="system-access-box">
      <div style="font-weight: 600; font-size: 13px; margin-bottom: 8px;">Account &amp; Roles</div>
      <div class="review-grid" style="margin-bottom: 0;">
        <div class="review-item">
          <span class="stat-label">Username</span>
          <strong class="code">${escapeHtml(target.username)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Operational Duty</span>
          <strong>${escapeHtml(opStatus)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Administrative Duty</span>
          <strong>${escapeHtml(adminStatus)}</strong>
        </div>
        <div class="review-item">
          <span class="stat-label">Account Status</span>
          <strong>${target.isDisabled ? 'Disabled' : 'Active'}</strong>
        </div>
      </div>
    </div>
  `;
  els.editUserCard?.classList.add('hidden');
  document.getElementById('user-blade-roles-card')?.classList.add('hidden');
  card.classList.remove('hidden');
  renderUserOverviewModulesSummary(target);
}

/* ---------------- Azure-Style Users Directory & Blade Navigation ---------------- */

let activeBladeUserId = null;
let activeBladeTab = 'overview';

function showUsersBlade(viewName) {
  const dirView = document.getElementById('users-directory-view');
  const createView = document.getElementById('users-create-view');
  const detailView = document.getElementById('users-detail-view');
  dirView?.classList.toggle('hidden', viewName !== 'directory');
  createView?.classList.toggle('hidden', viewName !== 'create');
  detailView?.classList.toggle('hidden', viewName !== 'detail');
  if (viewName === 'directory') {
    activeBladeUserId = null;
    viewedUserId = null;
    els.editUserCard?.classList.add('hidden');
    document.getElementById('view-user-card')?.classList.add('hidden');
    document.getElementById('user-blade-roles-card')?.classList.add('hidden');
  }
}

async function populateCreateUserJobTemplates() {
  const sel = document.getElementById('new-user-job-template');
  if (!sel || sel.options.length > 1) return;
  const cat = await ensureErpRbacCatalog();
  if (Array.isArray(cat.jobRoleTemplates)) {
    sel.innerHTML =
      '<option value="">Custom / Manual (use baseline Entry.Books role below)</option>' +
      cat.jobRoleTemplates
        .map((t) => `<option value="${escapeHtml(t.key)}">${escapeHtml(t.label)}</option>`)
        .join('');
  }
}

async function renderUserOverviewModulesSummary(target) {
  const box = document.getElementById('view-user-modules-summary');
  if (!box || !target?.id) return;
  box.innerHTML = '<div class="muted" style="font-size:12px;">Loading per-module ERP grants…</div>';
  try {
    const data = await api(`/api/v1/erp/users/${target.id}/grants`);
    const mods = data.grants?.modules || {};
    const activeMods = Object.entries(mods).filter(([, m]) => m.operationalRole !== 'none' || m.isModuleAdmin);
    const pills = activeMods.length
      ? activeMods
          .map(
            ([k, m]) =>
              `<span class="badge badge-asset" style="margin:2px;">${escapeHtml(k)}: ${escapeHtml(m.operationalRole)}${m.domainRole ? ` (${escapeHtml(m.domainRole)})` : ''}${m.isModuleAdmin ? ' + Admin' : ''}</span>`
          )
          .join(' ')
      : '<span class="muted">No active ERP module grants.</span>';
    const sod = data.sodEvaluation;
    const sodText =
      sod && sod.conflicts?.length
        ? `<span class="badge ${sod.summary?.critical ? 'badge-expense' : sod.summary?.unwaivedHigh ? 'badge-liability' : 'badge-asset'}">${sod.conflicts.length} SoD notice(s)</span>`
        : '<span class="badge badge-income">Zero SoD Conflicts</span>';
    box.innerHTML = `<div class="system-access-box" style="padding:12px;border-radius:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <strong style="font-size:13px;">Assigned Per-Module ERP Roles</strong>
        ${sodText}
      </div>
      <div>${pills}</div>
    </div>`;
  } catch {
    box.innerHTML = '';
  }
}

function updateUserBladeHeader(target) {
  const isSelf = target.id === currentUser?.id;
  const bcName = document.getElementById('user-blade-breadcrumb-name');
  const selfBadge = document.getElementById('user-blade-self-badge');
  const statusBadge = document.getElementById('user-blade-status-badge');
  const toggleBtn = document.getElementById('user-blade-toggle-status-btn');
  if (bcName) bcName.textContent = `${target.formattedName || target.displayName} (@${target.username})`;
  selfBadge?.classList.toggle('hidden', !isSelf);
  if (statusBadge) {
    statusBadge.textContent = target.isDisabled ? 'Disabled' : 'Active';
    statusBadge.className = target.isDisabled ? 'badge badge-expense' : 'badge badge-income';
  }
  if (toggleBtn) {
    toggleBtn.textContent = target.isDisabled ? 'Enable User' : 'Disable User';
    toggleBtn.disabled = isSelf && !target.isDisabled;
    toggleBtn.dataset.userId = String(target.id);
    toggleBtn.dataset.nextDisabled = target.isDisabled ? 'false' : 'true';
  }
}

function setActiveUserBladeTab(tabName) {
  activeBladeTab = tabName;
  document.querySelectorAll('button[data-user-blade-tab]').forEach((btn) => {
    const active = btn.getAttribute('data-user-blade-tab') === tabName;
    btn.className = active ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.getElementById('view-user-card')?.classList.toggle('hidden', tabName !== 'overview');
  els.editUserCard?.classList.toggle('hidden', tabName !== 'edit');
  document.getElementById('user-blade-roles-card')?.classList.toggle('hidden', tabName !== 'roles');
}

function populateEditUserFormForTarget(target) {
  els.editUserTitle.textContent = `Edit ${target.formattedName || target.displayName}`;
  els.editUserId.value = String(target.id);
  els.editUserUsername.value = target.username;
  if (els.editUserEmail) els.editUserEmail.value = target.email || '';
  els.editUserTitleInput.value = target.title || '';
  els.editUserGiven.value = target.givenName || '';
  els.editUserMiddle.value = target.middleNames || '';
  els.editUserFamily.value = target.familyName || '';
  els.editUserSuffix.value = target.suffix || '';
  els.editUserOrder.value = target.nameOrder || 'given_first';
  els.editUserMononym.checked = Boolean(target.isMononym);
  toggleMononymFields(
    Boolean(target.isMononym),
    els.editUserGivenLabel,
    els.editUserMiddleWrap,
    els.editUserFamilyWrap,
    els.editUserOrderWrap
  );
  els.editUserRole.value = target.operationalRole || target.role;
  if (els.editUserAdminRole) els.editUserAdminRole.value = target.adminRole || '';
  els.editUserTimezone.innerHTML = buildTimezoneOptionsHtml(target.timezone || 'UTC');
  if (els.editUserTheme) els.editUserTheme.value = target.theme || 'light';
  syncEditPasswordButtons(target);
  const opDutyHint = document.getElementById('edit-user-op-duty-hint');
  if (opDutyHint) {
    if (target.hasOperationalDuty === false) {
      opDutyHint.textContent =
        'This account currently has Admin Duty only. To enable Operational sign-in, select an Operational Role (e.g. Business Owner or Accountant) and click "Set Operational Password…".';
      opDutyHint.classList.remove('hidden');
    } else {
      opDutyHint.classList.add('hidden');
    }
  }
  if (els.editUserSystemMode) {
    els.editUserSystemMode.value = target.role === 'admin' || target.allSystemsAccess ? 'all' : 'selected';
  }
  renderSystemAccessCheckboxes(els.editUserSystemsList, target.allowedLedgerIds || []);
  syncSystemAccessControl(els.editUserRole, els.editUserSystemMode, els.editUserSystemAdminNote, els.editUserSystemsList);
  if (els.editUserAppMode) {
    els.editUserAppMode.value = target.role === 'admin' || target.allAppsAccess !== false ? 'all' : 'selected';
  }
  renderAppAccessCheckboxes(els.editUserAppsList, target.allowedAppKeys || []);
  syncSystemAccessControl(els.editUserRole, els.editUserAppMode, els.editUserAppAdminNote, els.editUserAppsList);
}

async function openUserDetailBlade(target, initialTab = 'overview') {
  if (!target) return;
  activeBladeUserId = target.id;
  hideFeedback();
  updateUserBladeHeader(target);
  showUsersBlade('detail');
  if (initialTab === 'overview') {
    openViewUserCard(target);
    setActiveUserBladeTab('overview');
  } else if (initialTab === 'edit') {
    populateEditUserFormForTarget(target);
    setActiveUserBladeTab('edit');
    els.editUserGiven?.focus();
  } else if (initialTab === 'roles') {
    setActiveUserBladeTab('roles');
    await loadUserBladeRolesTab(target);
  }
}

document.getElementById('users-new-btn')?.addEventListener('click', async () => {
  hideFeedback();
  await populateCreateUserJobTemplates();
  showUsersBlade('create');
  document.getElementById('new-user-given')?.focus();
});
document.getElementById('users-create-back-btn')?.addEventListener('click', () => showUsersBlade('directory'));
document.getElementById('users-detail-back-btn')?.addEventListener('click', () => showUsersBlade('directory'));
document.getElementById('users-search-input')?.addEventListener('input', renderUsersTable);
document.getElementById('users-status-filter')?.addEventListener('change', renderUsersTable);

document.querySelectorAll('button[data-user-blade-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-user-blade-tab');
    const target = users.find((u) => u.id === activeBladeUserId);
    if (target) openUserDetailBlade(target, tab);
  });
});

document.getElementById('view-user-roles-btn')?.addEventListener('click', () => {
  const target = users.find((u) => u.id === activeBladeUserId);
  if (target) openUserDetailBlade(target, 'roles');
});

document.getElementById('user-blade-toggle-status-btn')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const id = Number(btn.dataset.userId || 0);
  const nextDisabled = btn.dataset.nextDisabled === 'true';
  if (!id) return;
  try {
    const data = await api(`/api/v1/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDisabled: nextDisabled }),
    });
    users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;
    renderUsersTable();
    renderAuditTrail();
    const updated = users.find((u) => u.id === id);
    if (updated) updateUserBladeHeader(updated);
    showFeedback(nextDisabled ? `Disabled "${data.user.displayName}".` : `Re-enabled "${data.user.displayName}".`, 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

document.getElementById('close-view-user')?.addEventListener('click', () => {
  showUsersBlade('directory');
});

document.getElementById('view-user-edit-btn')?.addEventListener('click', () => {
  const target = users.find((u) => u.id === (activeBladeUserId || viewedUserId));
  if (target) openUserDetailBlade(target, 'edit');
});

document.getElementById('users-cmd-view')?.addEventListener('click', () => {
  const target = users.find((u) => u.id === selectedDirectoryUserId);
  if (target) openUserDetailBlade(target, 'overview');
});

document.getElementById('users-cmd-edit')?.addEventListener('click', () => {
  const target = users.find((u) => u.id === selectedDirectoryUserId);
  if (target) openUserDetailBlade(target, 'edit');
});

document.getElementById('users-cmd-roles')?.addEventListener('click', () => {
  const target = users.find((u) => u.id === selectedDirectoryUserId);
  if (target) openUserDetailBlade(target, 'roles');
});

document.getElementById('users-cmd-toggle-status')?.addEventListener('click', async () => {
  const target = users.find((u) => u.id === selectedDirectoryUserId);
  if (!target) return;
  hideFeedback();
  const nextDisabled = !target.isDisabled;
  try {
    const data = await api(`/api/v1/users/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isDisabled: nextDisabled }),
    });
    users = data.users;
    if (data.auditLogs) auditLogs = data.auditLogs;
    renderUsersTable();
    renderAuditTrail();
    showFeedback(
      nextDisabled
        ? `Disabled "${data.user.displayName}" and revoked active sessions.`
        : `Re-enabled "${data.user.displayName}".`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

els.usersTbody.addEventListener('click', (e) => {
  const chk = e.target.closest('input[data-select-user]');
  if (chk) {
    const id = Number(chk.dataset.selectUser);
    selectedDirectoryUserId = chk.checked ? id : null;
    renderUsersTable();
    return;
  }

  const row = e.target.closest('tr[data-user-row]');
  if (row) {
    const id = Number(row.dataset.userRow);
    selectedDirectoryUserId = selectedDirectoryUserId === id ? null : id;
    renderUsersTable();
  }
});

els.usersTbody.addEventListener('dblclick', (e) => {
  const row = e.target.closest('tr[data-user-row]');
  if (!row) return;
  const id = Number(row.dataset.userRow);
  const target = users.find((u) => u.id === id);
  if (target) openUserDetailBlade(target, 'overview');
});

const ADMIN_ONLY_ROLE_KEYS = new Set(['admin', 'it_admin', 'security_admin', 'compliance_officer']);
let pwModalContext = null;

function getRoleDisplayName(roleKey) {
  const found = roles.find((r) => r.key === roleKey);
  return found ? found.name : roleKey || '—';
}

function getEditingTargetUser() {
  const id = Number(els.editUserId?.value);
  return users.find((u) => u.id === id) || null;
}

function syncEditPasswordButtons(targetOverride = null) {
  const target = targetOverride || getEditingTargetUser();
  if (!target) return;
  const selectedOpRole = els.editUserRole?.value || target.operationalRole || target.role;
  const selectedAdminRole = els.editUserAdminRole ? els.editUserAdminRole.value : (target.adminRole || '');

  if (els.editUserOpPwBtn) {
    const isAdminOnlyAccount = target.hasOperationalDuty === false;
    const stillAdminRole = ADMIN_ONLY_ROLE_KEYS.has(selectedOpRole);
    els.editUserOpPwBtn.disabled = isAdminOnlyAccount && stillAdminRole;
    els.editUserOpPwBtn.textContent = isAdminOnlyAccount
      ? 'Set Operational Password…'
      : 'Change Operational Password…';
    if (els.editUserOpPwStatus) {
      if (isAdminOnlyAccount && stillAdminRole) {
        els.editUserOpPwStatus.textContent = 'Select an Operational Role first';
      } else if (isAdminOnlyAccount) {
        els.editUserOpPwStatus.textContent = 'Required to enable Operational Duty';
      } else {
        els.editUserOpPwStatus.textContent = 'Password is set';
      }
    }
  }

  if (els.editUserAdminPwBtn) {
    const hasSelectedAdminRole = Boolean(selectedAdminRole);
    els.editUserAdminPwBtn.disabled = !hasSelectedAdminRole;
    els.editUserAdminPwBtn.textContent = target.hasSeparateAdminPassword
      ? 'Change Admin Password…'
      : 'Set Admin Password…';
    if (els.editUserAdminPwStatus) {
      if (!hasSelectedAdminRole) {
        els.editUserAdminPwStatus.textContent = 'No Administrative Duty selected';
      } else if (target.hasSeparateAdminPassword) {
        els.editUserAdminPwStatus.textContent = 'Separate Admin password is set';
      } else {
        els.editUserAdminPwStatus.textContent = 'Separate password required';
      }
    }
  }
}

function showPwModalError(msg) {
  if (!els.pwModalError) return;
  if (!msg) {
    els.pwModalError.textContent = '';
    els.pwModalError.classList.add('hidden');
  } else {
    els.pwModalError.textContent = msg;
    els.pwModalError.classList.remove('hidden');
  }
}

function closePasswordModal() {
  pwModalContext = null;
  showPwModalError('');
  els.pwModalForm?.reset();
  if (els.pwModal?.open) {
    els.pwModal.close();
  }
}

function openPasswordModal({ target, duty, pendingEditPayload = null }) {
  if (!els.pwModal || !target) return;
  const isAdminDuty = duty === 'admin';
  const selectedRoleKey = isAdminDuty
    ? (els.editUserAdminRole?.value || target.adminRole || '')
    : (els.editUserRole?.value || target.operationalRole || target.role);
  const roleLabel = getRoleDisplayName(selectedRoleKey);
  const displayName = target.formattedName || target.displayName || target.username;
  const isInitialSet = isAdminDuty ? !target.hasSeparateAdminPassword : target.hasOperationalDuty === false;

  pwModalContext = {
    userId: target.id,
    displayName,
    username: target.username,
    duty: isAdminDuty ? 'admin' : 'operator',
    selectedRoleKey,
    pendingEditPayload,
  };

  if (els.pwModalTitle) {
    els.pwModalTitle.textContent = isAdminDuty
      ? (isInitialSet ? 'Set Administrative Duty Password' : 'Change Administrative Duty Password')
      : (isInitialSet ? 'Set Operational Duty Password' : 'Change Operational Duty Password');
  }
  if (els.pwModalUser) {
    els.pwModalUser.textContent = `${displayName} (@${target.username})`;
  }
  if (els.pwModalDutyBadge) {
    els.pwModalDutyBadge.textContent = isAdminDuty ? 'Administrative Duty' : 'Operational Duty';
    els.pwModalDutyBadge.className = isAdminDuty ? 'badge badge-equity' : 'badge badge-asset';
  }
  if (els.pwModalRole) {
    els.pwModalRole.textContent = roleLabel;
  }
  if (els.pwModalNote) {
    els.pwModalNote.textContent = isAdminDuty
      ? 'This password is used exclusively when signing in under Administrative Duty and must differ from the Operational password.'
      : 'This password is used when signing in under Operational Duty for day-to-day bookkeeping.';
  }
  if (els.pwModalSubmitBtn) {
    els.pwModalSubmitBtn.textContent = isAdminDuty ? 'Save Admin Password' : 'Save Operational Password';
  }

  showPwModalError('');
  els.pwModalForm?.reset();
  const minLen = Number(systemSettings?.minPasswordLength || 8);
  if (els.pwModalNewPw) els.pwModalNewPw.placeholder = `At least ${minLen} characters`;
  els.pwModal.showModal();
  els.pwModalNewPw?.focus();
}

els.editUserRole?.addEventListener('change', () => syncEditPasswordButtons());
els.editUserAdminRole?.addEventListener('change', () => syncEditPasswordButtons());

els.editUserOpPwBtn?.addEventListener('click', () => {
  const target = getEditingTargetUser();
  if (!target) return;
  openPasswordModal({ target, duty: 'operator' });
});

els.editUserAdminPwBtn?.addEventListener('click', () => {
  const target = getEditingTargetUser();
  if (!target) return;
  openPasswordModal({ target, duty: 'admin' });
});

els.pwModalCancelBtn?.addEventListener('click', closePasswordModal);
els.pwModalCloseBtn?.addEventListener('click', closePasswordModal);
els.pwModal?.addEventListener('click', (e) => {
  if (e.target === els.pwModal) closePasswordModal();
});

async function submitUserUpdatePayload(id, payload, { closeEdit = true, successMessage = '' } = {}) {
  const data = await api(`/api/v1/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  users = data.users;
  if (data.roles) {
    roles = data.roles;
    populateUserRoleSelects();
    renderRolesDirectory();
  }
  if (data.auditLogs) auditLogs = data.auditLogs;
  if (data.currentUser) {
    currentUser = data.currentUser;
    renderHeaderAndRoleAccess();
    els.myUseSystem.checked = Boolean(currentUser.useSystemRegional);
    populateRegionalSelects(myRefs, currentUser);
    updateMyRegionalPreview();
  }
  if (closeEdit) {
    closeEditForm();
  } else {
    const refreshed = users.find((u) => u.id === id);
    if (refreshed) syncEditPasswordButtons(refreshed);
  }
  if (!hasPerm('users.manage')) {
    activateSettingsTab('my-settings');
  } else {
    renderUsersTable();
    renderAuditTrail();
  }
  showFeedback(successMessage || `Updated "${data.user.displayName}".`, 'ok');
  return data;
}

els.pwModalForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pwModalContext) return;
  showPwModalError('');
  const newPassword = els.pwModalNewPw?.value || '';
  const confirmPassword = els.pwModalConfirmPw?.value || '';
  const minLen = Number(systemSettings?.minPasswordLength || 8);

  if (newPassword.length < minLen) {
    showPwModalError(`Password must be at least ${minLen} characters long.`);
    els.pwModalNewPw?.focus();
    return;
  }
  if (newPassword !== confirmPassword) {
    showPwModalError('Passwords do not match. Re-enter both fields.');
    els.pwModalConfirmPw?.focus();
    return;
  }

  const ctx = pwModalContext;
  const payload = ctx.pendingEditPayload ? { ...ctx.pendingEditPayload } : {};
  if (ctx.duty === 'admin') {
    payload.adminPassword = newPassword;
    if (!ctx.pendingEditPayload && ctx.selectedRoleKey) {
      payload.adminRole = ctx.selectedRoleKey;
    }
  } else {
    payload.password = newPassword;
    if (!ctx.pendingEditPayload && ctx.selectedRoleKey) {
      payload.role = ctx.selectedRoleKey;
    }
  }

  if (els.pwModalSubmitBtn) {
    els.pwModalSubmitBtn.disabled = true;
    els.pwModalSubmitBtn.textContent = 'Saving…';
  }
  try {
    const dutyLabel = ctx.duty === 'admin' ? 'Administrative Duty' : 'Operational Duty';
    await submitUserUpdatePayload(ctx.userId, payload, {
      closeEdit: Boolean(ctx.pendingEditPayload),
      successMessage: `Updated ${dutyLabel} password for "${ctx.displayName}" (@${ctx.username}).`,
    });
    closePasswordModal();
  } catch (err) {
    showPwModalError(err.message);
  } finally {
    if (els.pwModalSubmitBtn) {
      els.pwModalSubmitBtn.disabled = false;
      els.pwModalSubmitBtn.textContent =
        ctx.duty === 'admin' ? 'Save Admin Password' : 'Save Operational Password';
    }
  }
});

els.editUserForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const id = Number(els.editUserId.value);
  const target = users.find((u) => u.id === id);
  const isMononym = els.editUserMononym.checked;
  const sysAccess = readSystemAccessPayload(
    els.editUserRole,
    els.editUserSystemMode,
    els.editUserSystemsList
  );
  const payload = {
    username: els.editUserUsername.value.trim(),
    email: els.editUserEmail ? els.editUserEmail.value.trim() : undefined,
    title: els.editUserTitleInput.value.trim(),
    givenName: els.editUserGiven.value.trim(),
    middleNames: isMononym ? '' : els.editUserMiddle.value.trim(),
    familyName: isMononym ? '' : els.editUserFamily.value.trim(),
    suffix: els.editUserSuffix.value.trim(),
    isMononym,
    nameOrder: els.editUserOrder.value,
    role: els.editUserRole.value,
    adminRole: els.editUserAdminRole ? els.editUserAdminRole.value : undefined,
    timezone: els.editUserTimezone.value,
    theme: els.editUserTheme?.value || 'light',
    allSystemsAccess: sysAccess.allSystemsAccess,
    allowedLedgerIds: sysAccess.allowedLedgerIds,
    ...readAppAccessPayload(els.editUserRole, els.editUserAppMode, els.editUserAppsList),
  };

  // If enabling Operational Duty on an Admin-only user, prompt via modal for the Operational password
  if (target && target.hasOperationalDuty === false && !ADMIN_ONLY_ROLE_KEYS.has(payload.role)) {
    openPasswordModal({ target, duty: 'operator', pendingEditPayload: payload });
    return;
  }

  // If enabling Administrative Duty on a user without a separate Admin password, prompt via modal
  if (
    target &&
    payload.adminRole &&
    !target.hasSeparateAdminPassword &&
    !ADMIN_ONLY_ROLE_KEYS.has(payload.role)
  ) {
    openPasswordModal({ target, duty: 'admin', pendingEditPayload: payload });
    return;
  }

  try {
    await submitUserUpdatePayload(id, payload, { closeEdit: true });
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

// Roles & Permissions Management (RBAC)
els.roleCloneSelect?.addEventListener('change', () => {
  const key = els.roleCloneSelect.value;
  if (!key) {
    renderPermissionCheckboxes(['ledger.view']);
    return;
  }
  const source = roles.find((r) => r.key === key);
  if (source) {
    renderPermissionCheckboxes(source.permissions);
  }
});

els.resetRoleFormBtn?.addEventListener('click', resetRoleForm);
els.cancelEditRoleBtn?.addEventListener('click', resetRoleForm);

els.roleForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideFeedback();
  const editKey = els.roleEditKey.value.trim();
  const name = els.roleNameInput.value.trim();
  const key = els.roleKeyInput.value.trim();
  const description = els.roleDescInput.value.trim();
  const permissions = getSelectedRolePermissions();

  if (name.length < 2) {
    showFeedback('Role name must be at least 2 characters.', 'err');
    els.roleNameInput.focus();
    return;
  }
  if (!permissions.length) {
    showFeedback('Select at least one permission for the role.', 'err');
    return;
  }

  els.saveRoleBtn.disabled = true;
  try {
    const data = editKey
      ? await api(`/api/v1/roles/${encodeURIComponent(editKey)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, description, permissions }),
        })
      : await api('/api/v1/roles', {
          method: 'POST',
          body: JSON.stringify({ key, name, description, permissions }),
        });

    roles = data.roles || roles;
    if (data.auditLogs) auditLogs = data.auditLogs;
    populateUserRoleSelects();
    populateRoleCloneSelect();
    renderRolesDirectory();
    renderAuditTrail();
    resetRoleForm();
    showFeedback(
      editKey
        ? `Updated custom role "${data.role.name}".`
        : `Created custom role "${data.role.name}" (${data.role.key}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveRoleBtn.disabled = false;
  }
});

els.rolesList?.addEventListener('click', async (e) => {
  const cloneBtn = e.target.closest('button[data-clone-role]');
  if (cloneBtn) {
    const source = roles.find((r) => r.key === cloneBtn.dataset.cloneRole);
    if (!source) return;
    resetRoleForm();
    els.roleNameInput.value = `${source.name} (Custom)`;
    els.roleKeyInput.value = `${source.key}_custom`;
    els.roleDescInput.value = source.description || '';
    if (els.roleCloneSelect) els.roleCloneSelect.value = source.key;
    renderPermissionCheckboxes(source.permissions);
    els.roleForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    els.roleNameInput.focus();
    return;
  }

  const editBtn = e.target.closest('button[data-edit-role]');
  if (editBtn) {
    const target = roles.find((r) => r.key === editBtn.dataset.editRole);
    if (!target || target.isSystem) return;
    els.roleEditKey.value = target.key;
    els.roleNameInput.value = target.name;
    els.roleKeyInput.value = target.key;
    els.roleKeyInput.disabled = true;
    els.roleDescInput.value = target.description || '';
    if (els.roleCloneSelect) els.roleCloneSelect.value = '';
    els.roleFormHeading.textContent = `Edit Custom Role: ${target.name}`;
    els.saveRoleBtn.textContent = 'Save Role Changes';
    els.cancelEditRoleBtn.classList.remove('hidden');
    renderPermissionCheckboxes(target.permissions);
    els.roleForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    els.roleNameInput.focus();
    return;
  }

  const delBtn = e.target.closest('button[data-delete-role]');
  if (delBtn) {
    const key = delBtn.dataset.deleteRole;
    const target = roles.find((r) => r.key === key);
    if (!target || target.isSystem) return;
    if (!window.confirm(`Delete custom role "${target.name}" (${target.key})?`)) {
      return;
    }
    try {
      const data = await api(`/api/v1/roles/${encodeURIComponent(key)}`, { method: 'DELETE' });
      roles = data.roles || [];
      if (data.auditLogs) auditLogs = data.auditLogs;
      populateUserRoleSelects();
      populateRoleCloneSelect();
      renderRolesDirectory();
      renderAuditTrail();
      showFeedback(`Deleted custom role "${target.name}".`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

// Admin: Audit Filters
for (const btn of els.auditFilterBtns) {
  btn.addEventListener('click', () => {
    auditFilter = btn.dataset.auditFilter || '';
    for (const b of els.auditFilterBtns) {
      b.classList.toggle('active', b === btn);
    }
    renderAuditTrail();
  });
}

els.refreshAuditBtn.addEventListener('click', () => {
  refreshAuditLogs().catch((err) => showFeedback(err.message, 'err'));
});

els.logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/');
  }
});

function renderAdminSystemsTable() {
  const systemsTbody = document.getElementById('admin-systems-tbody');
  if (!systemsTbody) return;
  const canDelete = hasPerm('systems.delete');
  const activeCount = allLedgers.filter((l) => !l.isArchived).length;
  const totalCount = allLedgers.length;

  if (!allLedgers.length) {
    systemsTbody.innerHTML =
      '<tr><td colspan="6" class="empty-state">No bookkeeping systems found.</td></tr>';
    return;
  }

  systemsTbody.innerHTML = allLedgers
    .map((l) => {
      const fy =
        l.fiscalYearStart && l.fiscalYearEnd
          ? `${formatDateInZone(l.fiscalYearStart, currentUser)} – ${formatDateInZone(l.fiscalYearEnd, currentUser)}`
          : '—';
      const statusBadge = l.isArchived
        ? '<span class="badge badge-liability">Archived</span>'
        : '<span class="badge badge-income">Active</span>';
      const cannotArchive = !l.isArchived && activeCount <= 1;
      const cannotDelete = totalCount <= 1 || (!l.isArchived && activeCount <= 1);
      const archiveBtn = canDelete
        ? l.isArchived
          ? `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${l.id}" data-next-archived="false">Restore</button>`
          : `<button type="button" class="btn btn-ghost btn-sm" data-archive-system="${l.id}" data-next-archived="true" ${cannotArchive ? 'disabled title="At least one active system is required"' : ''}>Archive</button>`
        : '';
      const deleteBtn = canDelete
        ? `<button type="button" class="btn-danger-sm" data-delete-system="${l.id}" data-system-name="${escapeHtml(l.name)}" data-entry-count="${Number(l.entryCount || 0)}" ${cannotDelete ? 'disabled title="At least one active system must remain"' : ''}>Delete</button>`
        : '';

      return `
        <tr class="${l.isArchived ? 'row-disabled' : ''}">
          <td>
            <strong>${escapeHtml(l.name)}</strong>
            ${l.entryCount ? `<div class="user-cell-username">${Number(l.entryCount)} journal ${Number(l.entryCount) === 1 ? 'entry' : 'entries'}</div>` : ''}
          </td>
          <td class="code">${escapeHtml(l.currency || 'AUD')}</td>
          <td>${escapeHtml(l.accountingMethod || 'accrual')}</td>
          <td class="code">${escapeHtml(fy)}</td>
          <td>${statusBadge}</td>
          <td class="num">
            <div class="row-actions">${archiveBtn}${deleteBtn}</div>
          </td>
        </tr>
      `;
    })
    .join('');
}

document.getElementById('admin-systems-tbody')?.addEventListener('click', async (e) => {
  const archiveBtn = e.target.closest('button[data-archive-system]');
  if (archiveBtn) {
    hideFeedback();
    const id = Number(archiveBtn.dataset.archiveSystem);
    const nextArchived = archiveBtn.dataset.nextArchived === 'true';
    try {
      const data = await api(`/api/v1/ledgers/${id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ isArchived: nextArchived }),
      });
      allLedgers = data.ledgers || allLedgers;
      if (data.auditLogs) auditLogs = data.auditLogs;
      renderAdminSystemsTable();
      if (hasPerm('users.manage')) {
        renderSystemAccessCheckboxes(els.newUserSystemsList, []);
        renderUsersTable();
      }
      renderAuditTrail();
      showFeedback(
        nextArchived
          ? `Archived bookkeeping system "${data.ledger.name}".`
          : `Restored bookkeeping system "${data.ledger.name}".`,
        'ok'
      );
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }

  const delBtn = e.target.closest('button[data-delete-system]');
  if (delBtn) {
    hideFeedback();
    const id = Number(delBtn.dataset.deleteSystem);
    const name = delBtn.dataset.systemName || `System #${id}`;
    const entryCount = Number(delBtn.dataset.entryCount || 0);
    const msg =
      entryCount > 0
        ? `Permanently delete bookkeeping system "${name}" and all ${entryCount} journal ${entryCount === 1 ? 'entry' : 'entries'}? This cannot be undone. (Tip: use Archive if you want to keep the history.)`
        : `Permanently delete bookkeeping system "${name}"? This cannot be undone.`;
    if (!window.confirm(msg)) return;
    try {
      const data = await api(`/api/v1/ledgers/${id}`, { method: 'DELETE' });
      allLedgers = data.allLedgers || allLedgers.filter((l) => Number(l.id) !== id);
      if (data.auditLogs) auditLogs = data.auditLogs;
      renderAdminSystemsTable();
      if (hasPerm('users.manage')) {
        renderSystemAccessCheckboxes(els.newUserSystemsList, []);
        renderUsersTable();
      }
      renderAuditTrail();
      showFeedback(`Deleted bookkeeping system "${name}".`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

/* ---------------- Admin Diagnostics ---------------- */

let lastDiagBundle = null;

async function loadDiagnostics() {
  const errPathEl = document.getElementById('diag-err-log-path');
  const outPathEl = document.getElementById('diag-out-log-path');
  const tbody = document.getElementById('diag-errors-tbody');
  const filterInput = document.getElementById('diag-request-id-filter');
  if (!tbody) return;
  try {
    const q = filterInput?.value?.trim() || '';
    const qs = q ? `?requestId=${encodeURIComponent(q)}&limit=100` : '?limit=100';
    const data = await api(`/api/v1/diagnostics${qs}`);
    lastDiagBundle = data;
    const logging = data.logging || { destination: 'console', manager: 'foreground' };
    const destinationEl = document.getElementById('diag-log-destination');
    const filesEl = document.getElementById('diag-log-files');
    const commandRowEl = document.getElementById('diag-log-command-row');
    const commandEl = document.getElementById('diag-log-command');
    if (logging.destination === 'files') {
      if (destinationEl) destinationEl.textContent = `${logging.manager || 'Service'} file output`;
      if (filesEl) filesEl.hidden = false;
      if (commandRowEl) commandRowEl.hidden = true;
      if (errPathEl) errPathEl.textContent = logging.errorLog || 'Not reported';
      if (outPathEl) outPathEl.textContent = logging.outputLog || 'Not reported';
    } else if (logging.destination === 'journald') {
      if (destinationEl) destinationEl.textContent = `systemd journal (${logging.scope || 'system'})`;
      if (filesEl) filesEl.hidden = true;
      if (commandRowEl) commandRowEl.hidden = false;
      if (commandEl) commandEl.textContent = logging.command || 'journalctl -u entry.service -f';
    } else {
      if (destinationEl) destinationEl.textContent = 'Foreground process console (stdout/stderr)';
      if (filesEl) filesEl.hidden = true;
      if (commandRowEl) commandRowEl.hidden = true;
    }
    const rows = Array.isArray(data.recentErrors) ? data.recentErrors : [];
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">No matching errors or warnings recorded.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map((entry) => {
        const msg = entry.error?.message || entry.reason || (entry.statusCode ? `HTTP ${entry.statusCode}` : '—');
        const pathLabel = entry.path ? `${entry.method || ''} ${entry.path}`.trim() : entry.event || '—';
        return `<tr>
          <td><code>${escapeHtml(entry.timestamp || '—')}</code></td>
          <td><span class="badge ${entry.level === 'error' ? 'badge-expense' : 'badge-liability'}">${escapeHtml(entry.level || 'info')}</span></td>
          <td><code>${escapeHtml(entry.requestId || '—')}</code></td>
          <td>${escapeHtml(pathLabel)}</td>
          <td>${escapeHtml(String(msg))}</td>
        </tr>`;
      })
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">Unable to load diagnostics: ${escapeHtml(err.message)}</td></tr>`;
  }
}

document.getElementById('diag-refresh-btn')?.addEventListener('click', () => loadDiagnostics());
document.getElementById('diag-filter-btn')?.addEventListener('click', () => loadDiagnostics());
document.getElementById('diag-request-id-filter')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    loadDiagnostics();
  }
});
document.getElementById('diag-copy-err-log')?.addEventListener('click', async () => {
  const txt = document.getElementById('diag-err-log-path')?.textContent || '';
  if (txt && txt !== '—') {
    await navigator.clipboard?.writeText(txt).catch(() => {});
    showFeedback('Copied error log path.', 'ok');
  }
});
document.getElementById('diag-copy-out-log')?.addEventListener('click', async () => {
  const txt = document.getElementById('diag-out-log-path')?.textContent || '';
  if (txt && txt !== '—') {
    await navigator.clipboard?.writeText(txt).catch(() => {});
    showFeedback('Copied output log path.', 'ok');
  }
});
document.getElementById('diag-copy-log-command')?.addEventListener('click', async () => {
  const txt = document.getElementById('diag-log-command')?.textContent || '';
  if (txt) {
    await navigator.clipboard?.writeText(txt).catch(() => {});
    showFeedback('Copied log command.', 'ok');
  }
});
document.getElementById('diag-export-btn')?.addEventListener('click', async () => {
  try {
    const q = document.getElementById('diag-request-id-filter')?.value?.trim() || '';
    const qs = q ? `?requestId=${encodeURIComponent(q)}&limit=200` : '?limit=200';
    const data = await api(`/api/v1/diagnostics${qs}`);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entry-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showFeedback('Exported sanitized diagnostic bundle.', 'ok');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
});

/* ---------------- Bootstrap ---------------- */

async function bootstrap() {
  try {
    const me = await api('/api/v1/auth/me');
    if (!me.authenticated) {
      window.location.replace('/');
      return;
    }
    if (me.mode === 'catalog') {
      window.location.replace('/systems');
      return;
    }
    if (me.multiDb) {
      document.getElementById('admin-systems-card')?.classList.add('hidden');
      // Hide only legacy single-DB ledger-access boxes; preserve Entry.ERP App Access boxes (#102)
      for (const box of document.querySelectorAll('.system-access-box')) {
        const isAppAccessBox = Boolean(
          box.querySelector('#new-user-app-mode, #edit-user-app-mode, #new-user-apps-list, #edit-user-apps-list')
        );
        if (isAppAccessBox) continue;
        box.querySelector('.system-access-head .field')?.classList.add('hidden');
        box.querySelector('.system-access-grid')?.classList.add('hidden');
      }
    }
    currentUser = me.user;
    systemSettings = me.systemSettings;
    renderHeaderAndRoleAccess();
    renderEnvironmentBanner(me.system || null);

    els.myUseSystem.checked = Boolean(currentUser.useSystemRegional);
    populateRegionalSelects(myRefs, currentUser);
    updateMyRegionalPreview();

    const rolesData = await api('/api/v1/roles');
    roles = rolesData.roles || [];
    permissionsCatalog = rolesData.permissions || [];
    populateUserRoleSelects();
    populateRoleCloneSelect();

    if (hasPerm('settings.system') || hasPerm('users.manage')) {
      try {
        const ledgersData = await api('/api/v1/ledgers?all=1');
        allLedgers = ledgersData.ledgers || [];
      } catch {
        allLedgers = [];
      }
    }

    if (hasPerm('settings.system')) {
      populateRegionalSelects(sysRefs, systemSettings);
      updateSystemPreview();
      populateSecurityHardeningForm(systemSettings);
      renderOrgLogoPreview(systemSettings);
      const adminNewSysBtn = document.getElementById('admin-new-system-btn');
      if (adminNewSysBtn) {
        adminNewSysBtn.classList.toggle('hidden', !hasPerm('systems.create'));
      }
      renderAdminSystemsTable();
    }
    loadEntityGovernanceCard();

    if (hasPerm('users.manage')) {
      els.newUserTimezone.innerHTML =
        `<option value="">Use System Default (${escapeHtml(systemSettings.timezone)})</option>` +
        buildTimezoneOptionsHtml('');
      els.editUserTimezone.innerHTML = buildTimezoneOptionsHtml('UTC');
      renderSystemAccessCheckboxes(els.newUserSystemsList, []);
      syncSystemAccessControl(
        els.newUserRole,
        els.newUserSystemMode,
        els.newUserSystemAdminNote,
        els.newUserSystemsList
      );
      renderAppAccessCheckboxes(els.newUserAppsList, []);
      syncSystemAccessControl(
        els.newUserRole,
        els.newUserAppMode,
        els.newUserAppAdminNote,
        els.newUserAppsList
      );
      const usersData = await api('/api/v1/users');
      users = usersData.users || [];
      renderUsersTable();
    }

    if (hasPerm('roles.manage')) {
      resetRoleForm();
      renderRolesDirectory();
    }

    if (hasPerm('audit.view')) {
      const auditData = await api('/api/v1/audit-logs?limit=100');
      auditLogs = auditData.logs || [];
      renderAuditTrail();
      await loadDiagnostics();
    }

    const hashTab = window.location.hash.replace(/^#/, '');
    const initialTab = hashTab || allowedTabs()[0] || 'my-settings';
    activateSettingsTab(initialTab);
    els.pageView.classList.remove('hidden');
    loadMyUiVersionPreference();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

async function loadMyUiVersionPreference() {
  const badge = document.getElementById('my-ui-version-badge');
  const buttons = document.querySelectorAll('button[data-my-ui-version]');
  if (!buttons.length) return;
  try {
    const prefs = await api('/api/v1/erp/ui-preferences');
    const activeVer = prefs.uiVersion || '2.0';
    const activeCodename = prefs.uiCodename || (activeVer === '1.0' ? 'Kosciuszko' : 'Daintree');
    if (badge) badge.textContent = `v${activeVer} "${activeCodename}"`;
    buttons.forEach((btn) => {
      const isMatch = btn.getAttribute('data-my-ui-version') === activeVer;
      btn.className = `btn ${isMatch ? 'btn-primary' : 'btn-ghost'} btn-sm`;
      btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
    });
  } catch {
    // non-fatal if single-DB mode without shell prefs
  }
}

document.querySelectorAll('button[data-my-ui-version]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const nextVersion = btn.getAttribute('data-my-ui-version');
    if (!nextVersion) return;
    hideFeedback();
    try {
      const updated = await api('/api/v1/erp/ui-preferences', {
        method: 'PUT',
        body: JSON.stringify({ uiVersion: nextVersion }),
      });
      await loadMyUiVersionPreference();
      if (updated.uiVersion === '2.0') {
        window.location.href = '/v2/';
        return;
      }
      showFeedback(`Switched your personal UI preference to v${updated.uiVersion} "${updated.uiCodename}".`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  });
});

initA11y();
initTheme({
  onToggle: async (nextTheme) => {
    if (els.myTheme) els.myTheme.value = nextTheme;
    if (!currentUser) return;
    try {
      const data = await api('/api/v1/auth/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ theme: nextTheme }),
      });
      if (data.user) currentUser = data.user;
    } catch {
      // Theme already persisted in localStorage
    }
  },
});

const ERP_GRANTS_MODULES = [
  { key: 'books', label: 'Entry.Books (Core Financial Authority)' },
  { key: 'leases', label: 'Entry.Lease (Novated & Commercial Leasing)' },
  { key: 'loans', label: 'Entry.Loan (Home Loan & Offset Audit)' },
  { key: 'stock', label: 'Entry.Stock (Perpetual Inventory & COGS)' },
  { key: 'payroll', label: 'Entry.Pay (Payroll & Pay Runs)' },
  { key: 'treasury', label: 'Entry.Treasury (Bank Feeds & Cash Reconciliation)' },
  { key: 'payables', label: 'Entry.Payables (Vendors, Bills & AP Runs)' },
  { key: 'tax', label: 'Entry.Tax (AU GST & BAS Lodgement)' },
  { key: 'assets', label: 'Entry.Assets (Fixed Assets & Depreciation)' },
  { key: 'projects', label: 'Entry.Projects (Job Costing & Budgets)' },
  { key: 'investments', label: 'Entry.Investments (Equities, ETFs & Tax Lots)' },
];

let erpRbacCatalog = null;

async function ensureErpRbacCatalog() {
  if (erpRbacCatalog) return erpRbacCatalog;
  try {
    erpRbacCatalog = await api('/api/v1/erp/rbac/catalog');
  } catch {
    erpRbacCatalog = { moduleRoleCatalog: {}, jobRoleTemplates: [], sodRules: [] };
  }
  return erpRbacCatalog;
}

function readGrantsMatrixFromDialog(dlg) {
  const isErpAdmin = Boolean(document.getElementById('erp-grants-is-erp-admin')?.checked);
  const modules = {};
  for (const m of ERP_GRANTS_MODULES) {
    const opSel = dlg.querySelector(`select[data-grant-op-role="${m.key}"]`);
    const domSel = dlg.querySelector(`select[data-grant-domain-role="${m.key}"]`);
    const admChk = dlg.querySelector(`input[data-grant-mod-admin="${m.key}"]`);
    modules[m.key] = {
      operationalRole: opSel?.value || 'none',
      domainRole: domSel?.value || '',
      isModuleAdmin: Boolean(admChk?.checked),
    };
  }
  return { isErpAdmin, modules };
}

function renderSodEvaluationPanel(sodEvaluation) {
  const badge = document.getElementById('erp-grants-sod-badge');
  const list = document.getElementById('erp-grants-sod-list');
  const saveBtn = document.getElementById('erp-grants-save-btn');
  if (!badge || !list) return;

  if (!sodEvaluation || !Array.isArray(sodEvaluation.conflicts) || sodEvaluation.conflicts.length === 0) {
    badge.textContent = 'No Conflicts';
    badge.className = 'badge badge-income';
    list.innerHTML = '<span class="muted">Zero cross-module or intra-module Segregation of Duties conflicts detected.</span>';
    if (saveBtn) saveBtn.disabled = false;
    return;
  }

  const { critical = 0, unwaivedHigh = 0, medium = 0 } = sodEvaluation.summary || {};
  if (sodEvaluation.governanceMode === 'SINGLE_OWNER') {
    badge.textContent = `${sodEvaluation.conflicts.length} Informational (Personal / Single-Owner)`;
    badge.className = 'badge badge-asset';
  } else if (critical > 0) {
    badge.textContent = `${critical} CRITICAL (Blocked)`;
    badge.className = 'badge badge-expense';
  } else if (unwaivedHigh > 0) {
    badge.textContent = `${unwaivedHigh} HIGH (Waiver Required)`;
    badge.className = 'badge badge-liability';
  } else if (medium > 0) {
    badge.textContent = `${medium} Warning(s)`;
    badge.className = 'badge badge-asset';
  } else {
    badge.textContent = 'Waived / Clear';
    badge.className = 'badge badge-income';
  }

  if (saveBtn) saveBtn.disabled = critical > 0 && sodEvaluation.governanceMode !== 'SINGLE_OWNER';

  const singleOwnerHint =
    critical > 0 && sodEvaluation.governanceMode !== 'SINGLE_OWNER'
      ? `<div style="margin-bottom:8px;padding:8px 10px;border-radius:6px;background:var(--surface-2, #eef2ff);font-size:12px;">
          <strong>Personal / Single-Owner system?</strong> This system is currently in <code>DUAL_DUTY_MAKER_CHECKER</code> (Business) mode. Switch <strong>Governance &amp; SoD Mode</strong> to <code>Single Owner (Personal)</code> under <strong>System Settings</strong> to make SoD checks informational and unblock self-grants.
        </div>`
      : '';

  const defaultExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  list.innerHTML =
    singleOwnerHint +
    sodEvaluation.conflicts
    .map((c) => {
      const sevCls =
        c.severity === 'CRITICAL'
          ? 'badge-expense'
          : c.severity === 'HIGH'
            ? c.status === 'WAIVED'
              ? 'badge-income'
              : 'badge-liability'
            : 'badge-asset';
      const waiverBlock =
        c.status === 'WAIVER_REQUIRED'
          ? `<div style="margin-top:8px;padding:8px;border:1px dashed var(--border);border-radius:6px;display:grid;grid-template-columns:1fr 150px;gap:8px;">
              <div>
                <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Risk Acceptance Waiver — Mitigating Control (min 15 chars)</label>
                <input type="text" data-waiver-control="${escapeHtml(c.ruleCode)}" placeholder="e.g. Director reviews signed monthly bank statements and AP batch runs." style="width:100%;font-size:12px;" />
              </div>
              <div>
                <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Waiver Expiry Date</label>
                <input type="date" data-waiver-expiry="${escapeHtml(c.ruleCode)}" value="${defaultExpiry}" style="width:100%;font-size:12px;" />
              </div>
            </div>`
          : c.status === 'WAIVED' && c.waiver
            ? `<div class="muted" style="margin-top:4px;">Waived until ${escapeHtml(String(c.waiver.expiresAt).slice(0, 10))} — ${escapeHtml(c.waiver.mitigatingControl)}</div>`
            : '';
      return `<div style="padding:8px 0;border-bottom:1px solid var(--border);">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge ${sevCls}">${escapeHtml(c.severity)}</span>
          <strong>${escapeHtml(c.ruleCode)}: ${escapeHtml(c.title)}</strong>
          <span class="muted">[${escapeHtml((c.involvedModules || []).join(' + '))}]</span>
        </div>
        <div class="muted" style="margin-top:3px;">${escapeHtml(c.detail)}</div>
        ${waiverBlock}
      </div>`;
    })
    .join('');
}

async function refreshLiveSodPreview(dlg) {
  const userId = Number(document.getElementById('erp-grants-user-id')?.value || 0);
  if (!userId || !dlg) return;
  const { isErpAdmin, modules } = readGrantsMatrixFromDialog(dlg);
  try {
    const res = await api(`/api/v1/erp/users/${userId}/grants/preview-sod`, {
      method: 'POST',
      body: JSON.stringify({ isErpAdmin, modules }),
    });
    renderSodEvaluationPanel(res.sodEvaluation);
  } catch {
    // ignore preview errors
  }
}

async function openErpGrantsDialog(targetUser) {
  const dlg = document.getElementById('erp-module-grants-dialog');
  const titleEl = document.getElementById('erp-grants-title');
  const subEl = document.getElementById('erp-grants-subtitle');
  const idInput = document.getElementById('erp-grants-user-id');
  const erpAdminChk = document.getElementById('erp-grants-is-erp-admin');
  const tplSelect = document.getElementById('erp-grants-template-select');
  const tbody = document.getElementById('erp-grants-modules-tbody');
  const fb = document.getElementById('erp-grants-feedback');
  if (!dlg || !tbody) return;

  titleEl.textContent = `Per-Module Roles & SoD Conflicts — ${targetUser.formattedName || targetUser.displayName || targetUser.username}`;
  subEl.textContent = `Username: ${targetUser.username}`;
  idInput.value = String(targetUser.id);
  fb.className = 'hidden';
  fb.textContent = '';

  const catalog = await ensureErpRbacCatalog();
  if (tplSelect && Array.isArray(catalog.jobRoleTemplates)) {
    tplSelect.innerHTML =
      '<option value="">Select a Job Role Template…</option>' +
      catalog.jobRoleTemplates
        .map((t) => `<option value="${escapeHtml(t.key)}">${escapeHtml(t.label)}</option>`)
        .join('');
  }

  let grants = targetUser.erpGrants || null;
  let sodEvaluation = null;
  try {
    const data = await api(`/api/v1/erp/users/${targetUser.id}/grants`);
    grants = data.grants || grants;
    sodEvaluation = data.sodEvaluation || null;
  } catch (err) {
    fb.textContent = err.message;
    fb.className = 'feedback err';
  }

  erpAdminChk.checked = Boolean(grants?.isErpAdmin);
  const roleOptions = ['none', 'viewer', 'operator', 'approver', 'owner'];
  const roleLabels = { none: 'No Access', viewer: 'Viewer (Read-Only)', operator: 'Operator', approver: 'Approver', owner: 'Owner' };

  tbody.innerHTML = ERP_GRANTS_MODULES.map((m) => {
    const g = grants?.modules?.[m.key] || { operationalRole: 'none', domainRole: '', isModuleAdmin: false };
    const opts = roleOptions
      .map((r) => `<option value="${r}" ${g.operationalRole === r ? 'selected' : ''}>${roleLabels[r]}</option>`)
      .join('');
    const domainRoles = catalog.moduleRoleCatalog?.[m.key]?.domainRoles || [{ key: '', label: 'Standard Tier' }];
    const domOpts = domainRoles
      .map((dr) => `<option value="${escapeHtml(dr.key)}" ${g.domainRole === dr.key ? 'selected' : ''}>${escapeHtml(dr.label)}</option>`)
      .join('');
    const hasSpecialist = domainRoles.length > 1;
    return `<tr>
      <td><strong>${escapeHtml(m.label)}</strong></td>
      <td>
        <select data-grant-op-role="${m.key}" style="width:100%;">${opts}</select>
      </td>
      <td>
        <select data-grant-domain-role="${m.key}" style="width:100%;" ${!hasSpecialist ? 'disabled' : ''}>${domOpts}</select>
      </td>
      <td style="text-align:center;">
        <input type="checkbox" data-grant-mod-admin="${m.key}" ${g.isModuleAdmin ? 'checked' : ''} aria-label="Module Admin for ${escapeHtml(m.label)}" />
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('select, input[type="checkbox"]').forEach((el) => {
    el.addEventListener('change', () => refreshLiveSodPreview(dlg));
  });
  renderSodEvaluationPanel(sodEvaluation);

  dlg.showModal();
}

document.getElementById('erp-grants-is-erp-admin')?.addEventListener('change', () => {
  refreshLiveSodPreview(document.getElementById('erp-module-grants-dialog'));
});

document.getElementById('erp-grants-apply-template-btn')?.addEventListener('click', () => {
  const dlg = document.getElementById('erp-module-grants-dialog');
  const key = document.getElementById('erp-grants-template-select')?.value;
  if (!dlg || !key || !erpRbacCatalog?.jobRoleTemplates) return;
  const tpl = erpRbacCatalog.jobRoleTemplates.find((t) => t.key === key);
  if (!tpl) return;
  for (const m of ERP_GRANTS_MODULES) {
    const spec = tpl.modules?.[m.key] || { operationalRole: 'none', domainRole: '' };
    const opSel = dlg.querySelector(`select[data-grant-op-role="${m.key}"]`);
    const domSel = dlg.querySelector(`select[data-grant-domain-role="${m.key}"]`);
    if (opSel) opSel.value = spec.operationalRole || 'none';
    if (domSel) domSel.value = spec.domainRole || '';
  }
  refreshLiveSodPreview(dlg);
});

document.getElementById('edit-user-open-erp-grants-btn')?.addEventListener('click', () => {
  const userId = Number(document.getElementById('edit-user-id')?.value || 0);
  const target = users.find((u) => Number(u.id) === userId);
  if (target) openUserDetailBlade(target, 'roles');
});

/* ---------------- Full-Width User Blade: Per-Module Roles & SoD Tab ---------------- */

function readBladeRolesMatrix() {
  const card = document.getElementById('user-blade-roles-card');
  const isErpAdmin = Boolean(document.getElementById('blade-roles-is-erp-admin')?.checked);
  const modules = {};
  for (const m of ERP_GRANTS_MODULES) {
    const opSel = card?.querySelector(`select[data-blade-op-role="${m.key}"]`);
    const domSel = card?.querySelector(`select[data-blade-domain-role="${m.key}"]`);
    const admChk = card?.querySelector(`input[data-blade-mod-admin="${m.key}"]`);
    modules[m.key] = {
      operationalRole: opSel?.value || 'none',
      domainRole: domSel?.value || '',
      isModuleAdmin: Boolean(admChk?.checked),
    };
  }
  return { isErpAdmin, modules };
}

function renderBladeSodPanel(sodEvaluation) {
  const badge = document.getElementById('blade-roles-sod-badge');
  const list = document.getElementById('blade-roles-sod-list');
  const saveBtn = document.getElementById('blade-roles-save-btn');
  if (!badge || !list) return;

  if (!sodEvaluation || !Array.isArray(sodEvaluation.conflicts) || sodEvaluation.conflicts.length === 0) {
    badge.textContent = 'No Conflicts';
    badge.className = 'badge badge-income';
    list.innerHTML = '<span class="muted">Zero cross-module or intra-module Segregation of Duties conflicts detected.</span>';
    if (saveBtn) saveBtn.disabled = false;
    return;
  }

  const { critical = 0, unwaivedHigh = 0, medium = 0 } = sodEvaluation.summary || {};
  if (sodEvaluation.governanceMode === 'SINGLE_OWNER') {
    badge.textContent = `${sodEvaluation.conflicts.length} Informational (Personal / Single-Owner)`;
    badge.className = 'badge badge-asset';
  } else if (critical > 0) {
    badge.textContent = `${critical} CRITICAL (Blocked)`;
    badge.className = 'badge badge-expense';
  } else if (unwaivedHigh > 0) {
    badge.textContent = `${unwaivedHigh} HIGH (Waiver Required)`;
    badge.className = 'badge badge-liability';
  } else if (medium > 0) {
    badge.textContent = `${medium} Warning(s)`;
    badge.className = 'badge badge-asset';
  } else {
    badge.textContent = 'Waived / Clear';
    badge.className = 'badge badge-income';
  }

  if (saveBtn) saveBtn.disabled = critical > 0 && sodEvaluation.governanceMode !== 'SINGLE_OWNER';

  const singleOwnerHint =
    critical > 0 && sodEvaluation.governanceMode !== 'SINGLE_OWNER'
      ? `<div style="margin-bottom:8px;padding:8px 10px;border-radius:6px;background:var(--surface-2, #eef2ff);font-size:12px;">
          <strong>Personal / Single-Owner system?</strong> This system is currently in <code>DUAL_DUTY_MAKER_CHECKER</code> (Business) mode. Switch <strong>Governance &amp; SoD Mode</strong> to <code>Single Owner (Personal)</code> under <strong>System Settings</strong> to make SoD checks informational.
        </div>`
      : '';

  const defaultExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  list.innerHTML =
    singleOwnerHint +
    sodEvaluation.conflicts
      .map((c) => {
        const sevCls =
          c.severity === 'CRITICAL'
            ? 'badge-expense'
            : c.severity === 'HIGH'
              ? c.status === 'WAIVED'
                ? 'badge-income'
                : 'badge-liability'
              : 'badge-asset';
        const waiverBlock =
          c.status === 'WAIVER_REQUIRED'
            ? `<div style="margin-top:8px;padding:8px;border:1px dashed var(--border);border-radius:6px;display:grid;grid-template-columns:1fr 160px;gap:8px;">
                <div>
                  <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Risk Acceptance Waiver — Mitigating Control (min 15 chars)</label>
                  <input type="text" data-blade-waiver-control="${escapeHtml(c.ruleCode)}" placeholder="e.g. Director reviews signed monthly bank statements and AP batch runs." style="width:100%;font-size:12px;" />
                </div>
                <div>
                  <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Waiver Expiry Date</label>
                  <input type="date" data-blade-waiver-expiry="${escapeHtml(c.ruleCode)}" value="${defaultExpiry}" style="width:100%;font-size:12px;" />
                </div>
              </div>`
            : c.status === 'WAIVED' && c.waiver
              ? `<div class="muted" style="margin-top:4px;">Waived until ${escapeHtml(String(c.waiver.expiresAt).slice(0, 10))} — ${escapeHtml(c.waiver.mitigatingControl)}</div>`
              : '';
        return `<div style="padding:8px 0;border-bottom:1px solid var(--border);">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${sevCls}">${escapeHtml(c.severity)}</span>
            <strong>${escapeHtml(c.ruleCode)}: ${escapeHtml(c.title)}</strong>
            <span class="muted">[${escapeHtml((c.involvedModules || []).join(' + '))}]</span>
          </div>
          <div class="muted" style="margin-top:3px;">${escapeHtml(c.detail)}</div>
          ${waiverBlock}
        </div>`;
      })
      .join('');
}

async function refreshBladeLiveSodPreview() {
  const userId = Number(document.getElementById('blade-roles-user-id')?.value || 0);
  if (!userId) return;
  const { isErpAdmin, modules } = readBladeRolesMatrix();
  try {
    const res = await api(`/api/v1/erp/users/${userId}/grants/preview-sod`, {
      method: 'POST',
      body: JSON.stringify({ isErpAdmin, modules }),
    });
    renderBladeSodPanel(res.sodEvaluation);
  } catch {
    // ignore preview errors
  }
}

async function loadUserBladeRolesTab(targetUser) {
  const card = document.getElementById('user-blade-roles-card');
  const idInput = document.getElementById('blade-roles-user-id');
  const erpAdminChk = document.getElementById('blade-roles-is-erp-admin');
  const tplSelect = document.getElementById('blade-roles-template-select');
  const tbody = document.getElementById('blade-roles-modules-tbody');
  const fb = document.getElementById('blade-roles-feedback');
  if (!card || !tbody || !targetUser) return;

  idInput.value = String(targetUser.id);
  if (fb) {
    fb.className = 'hidden';
    fb.textContent = '';
  }

  const catalog = await ensureErpRbacCatalog();
  if (tplSelect && Array.isArray(catalog.jobRoleTemplates)) {
    tplSelect.innerHTML =
      '<option value="">Select a Job Role Template…</option>' +
      catalog.jobRoleTemplates
        .map((t) => `<option value="${escapeHtml(t.key)}">${escapeHtml(t.label)}</option>`)
        .join('');
  }

  let grants = targetUser.erpGrants || null;
  let sodEvaluation = null;
  try {
    const data = await api(`/api/v1/erp/users/${targetUser.id}/grants`);
    grants = data.grants || grants;
    sodEvaluation = data.sodEvaluation || null;
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'feedback err';
    }
  }

  erpAdminChk.checked = Boolean(grants?.isErpAdmin);
  const isAdminOnly = targetUser.hasOperationalDuty === false;
  const adminOnlyBanner = document.getElementById('blade-roles-admin-only-banner');
  if (adminOnlyBanner) {
    adminOnlyBanner.classList.toggle('hidden', !isAdminOnly);
  }
  const applyTplBtn = document.getElementById('blade-roles-apply-template-btn');
  if (tplSelect) tplSelect.disabled = isAdminOnly;
  if (applyTplBtn) applyTplBtn.disabled = isAdminOnly;

  const roleOptions = ['none', 'viewer', 'operator', 'approver', 'owner'];
  const roleLabels = { none: 'No Access', viewer: 'Viewer (Read-Only)', operator: 'Operator', approver: 'Approver', owner: 'Owner' };

  const tableWrap = tbody.closest('.table-wrap');
  if (tableWrap) tableWrap.style.opacity = isAdminOnly ? '0.65' : '';

  tbody.innerHTML = ERP_GRANTS_MODULES.map((m) => {
    const g = grants?.modules?.[m.key] || { operationalRole: 'none', domainRole: '', isModuleAdmin: false };
    const opts = roleOptions
      .map((r) => `<option value="${r}" ${g.operationalRole === r ? 'selected' : ''}>${roleLabels[r]}</option>`)
      .join('');
    const domainRoles = catalog.moduleRoleCatalog?.[m.key]?.domainRoles || [{ key: '', label: 'Standard Tier' }];
    const domOpts = domainRoles
      .map((dr) => `<option value="${escapeHtml(dr.key)}" ${g.domainRole === dr.key ? 'selected' : ''}>${escapeHtml(dr.label)}</option>`)
      .join('');
    const hasSpecialist = domainRoles.length > 1;
    return `<tr>
      <td><strong>${escapeHtml(m.label)}</strong></td>
      <td><select data-blade-op-role="${m.key}" style="width:100%;" ${isAdminOnly ? 'disabled' : ''}>${opts}</select></td>
      <td><select data-blade-domain-role="${m.key}" style="width:100%;" ${isAdminOnly || !hasSpecialist ? 'disabled' : ''}>${domOpts}</select></td>
      <td style="text-align:center;">
        <input type="checkbox" data-blade-mod-admin="${m.key}" ${g.isModuleAdmin ? 'checked' : ''} aria-label="Module Admin for ${escapeHtml(m.label)}" />
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('select, input[type="checkbox"]').forEach((el) => {
    el.addEventListener('change', () => refreshBladeLiveSodPreview());
  });
  renderBladeSodPanel(sodEvaluation);
}

document.getElementById('blade-roles-is-erp-admin')?.addEventListener('change', () => refreshBladeLiveSodPreview());

document.getElementById('blade-roles-goto-profile-btn')?.addEventListener('click', () => {
  document.querySelector('[data-user-blade-tab="edit"]')?.click();
});

document.getElementById('blade-roles-apply-template-btn')?.addEventListener('click', () => {
  const card = document.getElementById('user-blade-roles-card');
  const key = document.getElementById('blade-roles-template-select')?.value;
  if (!card || !key || !erpRbacCatalog?.jobRoleTemplates) return;
  const tpl = erpRbacCatalog.jobRoleTemplates.find((t) => t.key === key);
  if (!tpl) return;
  for (const m of ERP_GRANTS_MODULES) {
    const spec = tpl.modules?.[m.key] || { operationalRole: 'none', domainRole: '' };
    const opSel = card.querySelector(`select[data-blade-op-role="${m.key}"]`);
    const domSel = card.querySelector(`select[data-blade-domain-role="${m.key}"]`);
    if (opSel) opSel.value = spec.operationalRole || 'none';
    if (domSel) domSel.value = spec.domainRole || '';
  }
  refreshBladeLiveSodPreview();
});

document.getElementById('user-blade-roles-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const card = document.getElementById('user-blade-roles-card');
  const userId = Number(document.getElementById('blade-roles-user-id')?.value || 0);
  const fb = document.getElementById('blade-roles-feedback');
  if (!userId || !card) return;

  const { isErpAdmin, modules } = readBladeRolesMatrix();
  const waivers = [];
  card.querySelectorAll('input[data-blade-waiver-control]').forEach((inp) => {
    const ruleCode = inp.getAttribute('data-blade-waiver-control');
    const mitigatingControl = inp.value.trim();
    const expInp = card.querySelector(`input[data-blade-waiver-expiry="${ruleCode}"]`);
    const expDate = expInp?.value ? `${expInp.value}T23:59:59Z` : '';
    if (mitigatingControl) {
      waivers.push({ ruleCode, mitigatingControl, expiresAt: expDate });
    }
  });

  try {
    const res = await api(`/api/v1/erp/users/${userId}/grants`, {
      method: 'PATCH',
      body: JSON.stringify({ isErpAdmin, modules, waivers }),
    });
    if (fb) {
      fb.textContent = 'Saved Per-Module Roles & SoD Grants.';
      fb.className = 'feedback ok';
    }
    if (res.sodEvaluation) renderBladeSodPanel(res.sodEvaluation);
    const refreshed = await api('/api/v1/users');
    if (Array.isArray(refreshed.users)) {
      users = refreshed.users;
      renderUsersTable();
    }
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'feedback err';
    }
    if (err.sodEvaluation) renderBladeSodPanel(err.sodEvaluation);
  }
});

document.getElementById('erp-grants-close-btn')?.addEventListener('click', () => {
  document.getElementById('erp-module-grants-dialog')?.close();
});
document.getElementById('erp-grants-cancel-btn')?.addEventListener('click', () => {
  document.getElementById('erp-module-grants-dialog')?.close();
});
document.getElementById('erp-module-grants-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const dlg = document.getElementById('erp-module-grants-dialog');
  const userId = Number(document.getElementById('erp-grants-user-id')?.value || 0);
  const fb = document.getElementById('erp-grants-feedback');
  if (!userId) return;

  const { isErpAdmin, modules } = readGrantsMatrixFromDialog(dlg);
  const waivers = [];
  dlg.querySelectorAll('input[data-waiver-control]').forEach((inp) => {
    const ruleCode = inp.getAttribute('data-waiver-control');
    const mitigatingControl = inp.value.trim();
    const expInp = dlg.querySelector(`input[data-waiver-expiry="${ruleCode}"]`);
    const expDate = expInp?.value ? `${expInp.value}T23:59:59Z` : '';
    if (mitigatingControl) {
      waivers.push({ ruleCode, mitigatingControl, expiresAt: expDate });
    }
  });

  try {
    await api(`/api/v1/erp/users/${userId}/grants`, {
      method: 'PATCH',
      body: JSON.stringify({ isErpAdmin, modules, waivers }),
    });
    dlg?.close();
    showFeedback('Saved Per-Module Roles & SoD Grants.', 'ok');
    const refreshed = await api('/api/v1/users');
    if (Array.isArray(refreshed.users)) {
      users = refreshed.users;
      renderUsers();
    }
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'feedback err';
    }
    if (err.sodEvaluation) {
      renderSodEvaluationPanel(err.sodEvaluation);
    }
  }
});

/* ---------------- Entity Type, Governance Mode & Default UI Profile ---------------- */

async function loadEntityGovernanceCard() {
  const badge = document.getElementById('erp-gov-mode-badge');
  const entSel = document.getElementById('erp-conv-entity-type');
  const purpSel = document.getElementById('erp-conv-book-purpose');
  const govSel = document.getElementById('erp-conv-gov-mode');
  const uiSel = document.getElementById('erp-conv-ui-default');
  if (!entSel || !govSel) return;

  try {
    const data = await api('/api/v1/erp/settings');
    const ec = data.entityContext;
    const uiDef = data.systemDefaultUiPreferences;
    if (ec) {
      entSel.value = ec.entityType || 'COMPANY_PTY_LTD';
      if (purpSel) purpSel.value = ec.bookPurpose || 'BUSINESS_OPERATING';
      govSel.value = ec.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
      if (badge) {
        badge.textContent =
          ec.governanceMode === 'SINGLE_OWNER' ? 'Single Owner (Personal)' : 'Dual-Duty Maker-Checker (Business)';
        badge.className = ec.governanceMode === 'SINGLE_OWNER' ? 'badge badge-income' : 'badge badge-asset';
      }
    }
    if (uiDef && uiSel) {
      uiSel.value = uiDef.uiProfile || 'FULL_ACCOUNTING';
    }
  } catch {
    if (badge) badge.textContent = 'Unavailable';
  }
}

function readEntityConversionPayload() {
  return {
    targetContext: {
      entityType: document.getElementById('erp-conv-entity-type')?.value || 'COMPANY_PTY_LTD',
      bookPurpose: document.getElementById('erp-conv-book-purpose')?.value || 'BUSINESS_OPERATING',
      governanceMode: document.getElementById('erp-conv-gov-mode')?.value || 'DUAL_DUTY_MAKER_CHECKER',
    },
    defaultUiProfile: document.getElementById('erp-conv-ui-default')?.value || 'FULL_ACCOUNTING',
  };
}

document.getElementById('erp-conv-preview-btn')?.addEventListener('click', async () => {
  const box = document.getElementById('erp-conv-preview-box');
  const fb = document.getElementById('erp-conv-feedback');
  if (fb) fb.className = 'hidden';
  try {
    const res = await api('/api/v1/erp/entity-conversion/preview', {
      method: 'POST',
      body: JSON.stringify(readEntityConversionPayload()),
    });
    if (box) {
      const warns = (res.warnings || []).map((w) => `<li><strong>${escapeHtml(w.code)}:</strong> ${escapeHtml(w.message)}</li>`).join('');
      const starters = (res.missingStarterAccounts || []).map((a) => `${a.code} ${a.name}`).join(', ');
      box.innerHTML =
        (warns ? `<ul style="margin:0 0 6px;padding-left:18px;">${warns}</ul>` : '<div class="muted">No conversion warnings detected.</div>') +
        (starters ? `<div class="muted">Optional missing starter accounts: ${escapeHtml(starters)}</div>` : '');
      box.classList.remove('hidden');
    }
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'feedback err';
    }
  }
});

document.getElementById('erp-conv-apply-btn')?.addEventListener('click', async () => {
  const fb = document.getElementById('erp-conv-feedback');
  if (fb) fb.className = 'hidden';
  try {
    const payload = readEntityConversionPayload();
    await api('/api/v1/erp/entity-conversion/apply', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        confirmConversion: true,
      }),
    });
    if (fb) {
      fb.textContent = 'Saved Entity Type, Governance Mode & Default UI Profile.';
      fb.className = 'feedback ok';
    }
    await loadEntityGovernanceCard();
  } catch (err) {
    if (fb) {
      fb.textContent = err.message;
      fb.className = 'feedback err';
    }
  }
});

// Organisation Logo Upload & Removal (#101)
let pendingOrgLogoDataUrl = '';
function renderOrgLogoPreview(settings) {
  const preview = document.getElementById('org-logo-preview');
  const statusEl = document.getElementById('org-logo-status');
  const removeBtn = document.getElementById('org-logo-remove-btn');
  const logoUrl = settings?.logoDataUrl || '';
  if (preview) {
    if (logoUrl) {
      preview.innerHTML = `<img src="${escapeHtml(logoUrl)}" alt="Organisation logo" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
    } else {
      preview.innerHTML = '<span aria-hidden="true">⇄</span>';
    }
  }
  if (statusEl) {
    statusEl.textContent = logoUrl ? 'Custom organisation logo is active.' : 'Using the default Entry logo (⇄).';
  }
  if (removeBtn) {
    removeBtn.classList.toggle('hidden', !logoUrl);
  }
}

document.getElementById('org-logo-file')?.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  const uploadBtn = document.getElementById('org-logo-upload-btn');
  const statusEl = document.getElementById('org-logo-status');
  pendingOrgLogoDataUrl = '';
  if (!file) {
    if (uploadBtn) uploadBtn.disabled = true;
    return;
  }
  if (file.size > 512 * 1024) {
    if (uploadBtn) uploadBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'File exceeds 512 KB limit.';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    pendingOrgLogoDataUrl = String(reader.result || '');
    if (uploadBtn) uploadBtn.disabled = !pendingOrgLogoDataUrl;
    if (statusEl) statusEl.textContent = `Ready to upload: ${file.name}`;
  };
  reader.readAsDataURL(file);
});

document.getElementById('org-logo-upload-btn')?.addEventListener('click', async () => {
  if (!pendingOrgLogoDataUrl) return;
  try {
    const data = await api('/api/v1/system-settings/logo', {
      method: 'POST',
      body: JSON.stringify({ logoDataUrl: pendingOrgLogoDataUrl }),
    });
    if (data.systemSettings) {
      systemSettings = data.systemSettings;
      renderOrgLogoPreview(systemSettings);
    }
    const fileEl = document.getElementById('org-logo-file');
    if (fileEl) fileEl.value = '';
    const uploadBtn = document.getElementById('org-logo-upload-btn');
    if (uploadBtn) uploadBtn.disabled = true;
    pendingOrgLogoDataUrl = '';
    showFeedback('Organisation logo updated.', 'ok');
  } catch (err) {
    showFeedback(err.message || 'Failed to upload logo.', 'err');
  }
});

document.getElementById('org-logo-remove-btn')?.addEventListener('click', async () => {
  try {
    const data = await api('/api/v1/system-settings/logo', { method: 'DELETE' });
    if (data.systemSettings) {
      systemSettings = data.systemSettings;
      renderOrgLogoPreview(systemSettings);
    }
    showFeedback('Organisation logo removed.', 'ok');
  } catch (err) {
    showFeedback(err.message || 'Failed to remove logo.', 'err');
  }
});

document.getElementById('pr-seed-defaults-btn')?.addEventListener('click', async () => {
  const btn = document.getElementById('pr-seed-defaults-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/v1/posting-rules/seed-defaults', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const acctMsg = res.accountsCreated?.length ? `, created ${res.accountsCreated.length} standard account(s)` : '';
    showFeedback(
      `Loaded recommended defaults: ${res.rulesCreated} rule(s) created${acctMsg}, ${res.rulesSkippedExisting} existing rule(s) preserved.`,
      'ok'
    );
    if (typeof loadPostingRulesTab === 'function') await loadPostingRulesTab();
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
});

/* ---------------- Configurable Posting Rules Engine ---------------- */

let postingRuleAccounts = [];
let postingRulesList = [];

function renderPostingRuleAccountSelects() {
  const opts = ['<option value="">Select account...</option>']
    .concat(
      postingRuleAccounts.map((a) => {
        const ctrl = a.isControlAccount ? ` [Control: ${a.ownerModuleKey}]` : '';
        return `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.name)} (${escapeHtml(a.type)})${escapeHtml(ctrl)}</option>`;
      })
    )
    .join('');
  if (els.prDebitAccount) els.prDebitAccount.innerHTML = opts;
  if (els.prCreditAccount) els.prCreditAccount.innerHTML = opts;
  if (els.prTaxAccount) {
    els.prTaxAccount.innerHTML =
      '<option value="">None</option>' +
      postingRuleAccounts
        .map(
          (a) =>
            `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.name)} (${escapeHtml(a.type)})</option>`
        )
        .join('');
  }
}

function renderPostingRulesTable() {
  if (!els.prTbody) return;
  if (!postingRulesList.length) {
    els.prTbody.innerHTML =
      '<tr><td colspan="8" class="empty-state">No posting rules configured yet. Add one above to map module event intents to GL accounts.</td></tr>';
    return;
  }
  els.prTbody.innerHTML = postingRulesList
    .map((r) => {
      const taxCol = r.taxAccountCode
        ? `${escapeHtml(r.taxAccountCode)} ${escapeHtml(r.taxAccountName)} (${(r.taxRateBps / 100).toFixed(2)}%)`
        : '—';
      const statusBadge = r.isActive
        ? '<span class="badge badge-income">Active</span>'
        : '<span class="badge">Disabled</span>';
      return `
        <tr>
          <td><strong>${escapeHtml(r.moduleLabel || r.moduleKey)}</strong></td>
          <td><code>${escapeHtml(r.eventType)}</code></td>
          <td>${escapeHtml(r.roleScope)} · ${escapeHtml(r.taxTreatment)}</td>
          <td><code>${escapeHtml(r.debitAccountCode)}</code> ${escapeHtml(r.debitAccountName)}</td>
          <td><code>${escapeHtml(r.creditAccountCode)}</code> ${escapeHtml(r.creditAccountName)}</td>
          <td>${taxCol}</td>
          <td>${statusBadge}</td>
          <td style="white-space: nowrap;">
            <button type="button" class="btn btn-ghost btn-sm" data-pr-toggle="${r.id}" data-pr-active="${r.isActive ? '1' : '0'}">${r.isActive ? 'Disable' : 'Enable'}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-pr-delete="${r.id}">Delete</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

async function loadPostingRulesTab() {
  if (!els.prTbody) return;
  try {
    const [accRes, rulesRes] = await Promise.all([
      api('/api/v1/posting-rules/accounts'),
      api('/api/v1/posting-rules'),
    ]);
    postingRuleAccounts = accRes.accounts || [];
    postingRulesList = rulesRes.rules || [];
    renderPostingRuleAccountSelects();
    renderPostingRulesTable();
  } catch (err) {
    showFeedback(err.message || 'Failed to load posting rules.', 'err');
  }
}

els.prRefreshBtn?.addEventListener('click', () => loadPostingRulesTab());

els.prForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/v1/posting-rules', {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        moduleKey: els.prModuleKey?.value || '*',
        eventType: (els.prEventType?.value || '').trim(),
        roleScope: els.prRoleScope?.value || '*',
        taxTreatment: els.prTaxTreatment?.value || 'NONE',
        debitAccountId: Number(els.prDebitAccount?.value),
        creditAccountId: Number(els.prCreditAccount?.value),
        taxAccountId: els.prTaxAccount?.value ? Number(els.prTaxAccount.value) : null,
        taxRateBps: Number(els.prTaxRateBps?.value || 0),
        descriptionTemplate: (els.prDescTemplate?.value || '').trim(),
      }),
    });
    showFeedback('Posting rule saved.', 'ok');
    await loadPostingRulesTab();
  } catch (err) {
    showFeedback(err.message || 'Failed to save posting rule.', 'err');
  }
});

els.prPreviewBtn?.addEventListener('click', async () => {
  if (!els.prPreviewBox) return;
  try {
    const debitAccountId = els.prDebitAccount?.value ? Number(els.prDebitAccount.value) : null;
    const creditAccountId = els.prCreditAccount?.value ? Number(els.prCreditAccount.value) : null;
    const taxAccountId = els.prTaxAccount?.value ? Number(els.prTaxAccount.value) : null;
    const body = {
      moduleKey: els.prModuleKey?.value || '*',
      eventType: (els.prEventType?.value || '').trim(),
      roleScope: els.prRoleScope?.value || '*',
      taxTreatment: els.prTaxTreatment?.value || 'NONE',
      amountCents: 110000,
      externalRef: 'PREVIEW-001',
    };
    if (debitAccountId && creditAccountId) {
      body.draftRule = {
        moduleKey: body.moduleKey,
        eventType: body.eventType,
        roleScope: body.roleScope,
        taxTreatment: body.taxTreatment,
        debitAccountId,
        creditAccountId,
        taxAccountId,
        taxRateBps: Number(els.prTaxRateBps?.value || 0),
        descriptionTemplate: (els.prDescTemplate?.value || '').trim(),
      };
    }
    const data = await api('/api/v1/posting-rules/preview', {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' },
      body: JSON.stringify(body),
    });
    const accMap = new Map(postingRuleAccounts.map((a) => [Number(a.id), `${a.code} ${a.name}`]));
    const linesHtml = (data.lines || [])
      .map(
        (l) =>
          `<div>${l.debit !== '0' && l.debit !== '0.00' ? `<strong>DR</strong> $${escapeHtml(l.debit)}` : `<strong>CR</strong> $${escapeHtml(l.credit)}`} · ${escapeHtml(accMap.get(Number(l.accountId)) || `Account #${l.accountId}`)}</div>`
      )
      .join('');
    const heading = data.isDraft ? 'Draft Rule Preview (Unsaved)' : `Matched Rule #${data.rule.id}`;
    els.prPreviewBox.innerHTML = `<strong>${heading}</strong> (${escapeHtml(data.rule.moduleKey)} · <code>${escapeHtml(data.rule.eventType)}</code>) — <em>${escapeHtml(data.description)}</em><div style="margin-top: 6px;">${linesHtml}</div>`;
    els.prPreviewBox.classList.remove('hidden');
  } catch (err) {
    els.prPreviewBox.innerHTML = `<span class="badge badge-expense">${escapeHtml(err.message)}</span>`;
    els.prPreviewBox.classList.remove('hidden');
  }
});

els.prTbody?.addEventListener('click', async (e) => {
  const toggleBtn = e.target.closest('[data-pr-toggle]');
  if (toggleBtn) {
    const id = Number(toggleBtn.dataset.prToggle);
    const nextActive = toggleBtn.dataset.prActive !== '1';
    try {
      await api(`/api/v1/posting-rules/${id}`, {
        method: 'PATCH',
        headers: { 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      showFeedback(`Posting rule #${id} ${nextActive ? 'enabled' : 'disabled'}.`, 'ok');
      await loadPostingRulesTab();
    } catch (err) {
      showFeedback(err.message, 'err');
    }
    return;
  }
  const delBtn = e.target.closest('[data-pr-delete]');
  if (delBtn) {
    const id = Number(delBtn.dataset.prDelete);
    try {
      await api(`/api/v1/posting-rules/${id}`, {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'fetch' },
      });
      showFeedback(`Posting rule #${id} deleted.`, 'ok');
      await loadPostingRulesTab();
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

bootstrap();
