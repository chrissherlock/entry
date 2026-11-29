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

let currentUser = null;

const els = {
  pageView: document.getElementById('settings-page-view'),
  userName: document.getElementById('user-name'),
  userTz: document.getElementById('user-tz'),
  manageUsersBtn: document.getElementById('manage-users-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  feedback: document.getElementById('settings-feedback'),
  resetCountryBtn: document.getElementById('reset-country-btn'),
  form: document.getElementById('regional-form'),
  country: document.getElementById('reg-country'),
  countryHint: document.getElementById('reg-country-hint'),
  timezone: document.getElementById('reg-timezone'),
  locale: document.getElementById('reg-locale'),
  dateFormat: document.getElementById('reg-date-format'),
  timeFormat: document.getElementById('reg-time-format'),
  currency: document.getElementById('reg-currency'),
  previewDate: document.getElementById('preview-date'),
  previewDateTime: document.getElementById('preview-datetime'),
  previewAmount: document.getElementById('preview-amount'),
  saveBtn: document.getElementById('save-regional-btn'),
};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let feedbackTimer = null;
function showFeedback(message, type = 'ok') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    els.feedback.classList.add('hidden');
  }, 5000);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.replace('/');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function getDraftPrefs() {
  return {
    country: els.country.value,
    timezone: els.timezone.value,
    locale: els.locale.value,
    dateFormat: els.dateFormat.value,
    timeFormat: els.timeFormat.value,
    defaultCurrency: els.currency.value,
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

function updatePreviewAndHint() {
  const prefs = getDraftPrefs();
  const preset = getCountryPreset(prefs.country);
  const customized = isCustomizedFromCountry(prefs);

  els.resetCountryBtn.classList.toggle('hidden', !customized);
  els.resetCountryBtn.textContent = `Reset to ${preset.name} Defaults`;
  els.countryHint.textContent = customized
    ? `Based on ${preset.name} with custom overrides`
    : `Using standard defaults for ${preset.name}`;

  const nowIso = new Date().toISOString();
  els.previewDate.textContent = formatDateInZone(nowIso, prefs);
  els.previewDateTime.textContent = formatDateTimeInZone(nowIso, prefs);
  els.previewAmount.textContent = formatCurrencyCents(1234567, prefs.defaultCurrency, prefs.locale);
}

function applyCountryPreset(countryCode) {
  const preset = getCountryPreset(countryCode);
  els.country.value = preset.code;
  els.timezone.value = preset.timezone;
  els.locale.value = preset.locale;
  els.dateFormat.value = preset.dateFormat;
  els.timeFormat.value = preset.timeFormat;
  els.currency.value = preset.defaultCurrency;
  updatePreviewAndHint();
}

function populateDropdowns(user) {
  els.country.innerHTML = Object.values(COUNTRY_PRESETS)
    .map(
      (c) =>
        `<option value="${c.code}" ${c.code === user.country ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');

  els.timezone.innerHTML = buildTimezoneOptionsHtml(user.timezone || 'UTC');

  els.locale.innerHTML = SUPPORTED_LOCALES.map(
    (l) =>
      `<option value="${l.code}" ${l.code === user.locale ? 'selected' : ''}>${escapeHtml(l.label)}</option>`
  ).join('');
  if (!SUPPORTED_LOCALES.some((l) => l.code === user.locale) && user.locale) {
    els.locale.insertAdjacentHTML(
      'afterbegin',
      `<option value="${escapeHtml(user.locale)}" selected>${escapeHtml(user.locale)}</option>`
    );
  }

  els.currency.innerHTML = SUPPORTED_CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${c.code === user.defaultCurrency ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
  ).join('');

  els.dateFormat.value = user.dateFormat || 'YMD';
  els.timeFormat.value = user.timeFormat || '24h';
}

function renderHeader() {
  els.userName.textContent = currentUser.displayName || currentUser.username;
  els.userTz.textContent = currentUser.timezone || 'UTC';
  els.manageUsersBtn.classList.toggle('hidden', currentUser.role !== 'admin');
}

// Country change applies sane defaults immediately
els.country.addEventListener('change', () => {
  applyCountryPreset(els.country.value);
});

els.resetCountryBtn.addEventListener('click', () => {
  applyCountryPreset(els.country.value);
});

for (const field of [els.timezone, els.locale, els.dateFormat, els.timeFormat, els.currency]) {
  field.addEventListener('change', updatePreviewAndHint);
}

els.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = getDraftPrefs();
  els.saveBtn.disabled = true;
  els.saveBtn.textContent = 'Saving...';

  try {
    const data = await api('/api/auth/me/regional', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    currentUser = data.user;
    renderHeader();
    updatePreviewAndHint();
    showFeedback(
      `Regional settings saved (${getCountryPreset(currentUser.country).name} · ${currentUser.timezone}).`,
      'ok'
    );
  } catch (err) {
    showFeedback(err.message, 'err');
  } finally {
    els.saveBtn.disabled = false;
    els.saveBtn.textContent = 'Save Regional Settings';
  }
});

els.logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated) {
      window.location.replace('/');
      return;
    }
    currentUser = me.user;
    renderHeader();
    populateDropdowns(currentUser);
    updatePreviewAndHint();
    els.pageView.classList.remove('hidden');
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

bootstrap();
