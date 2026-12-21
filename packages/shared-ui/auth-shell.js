/**
 * Unauthenticated / Auth Shell Enhancer (`packages/shared-ui/auth-shell.js`)
 *
 * Implements Canonical Screen #1 hygiene (Entry UX Architecture Spec Section 2.2):
 * - Accessible Show/Hide password visibility toggle (>= 44x44 px, aria-pressed)
 * - Pre-auth Testing / Development amber environment warning strip
 * - Calm Session Expired notice when redirected with ?expired=1 or ?reason=session_expired
 * - CSP-safe external ES module (zero inline event handlers)
 */

const NON_PROD_ENVS = new Set(['dev', 'development', 'test', 'testing', 'staging', 'sandbox']);

function normalizeEnvLabel(rawEnv) {
  const val = String(rawEnv || '').trim().toLowerCase();
  if (!val) return '';
  if (val === 'dev' || val === 'development') return 'DEVELOPMENT';
  if (val === 'test' || val === 'testing') return 'TESTING';
  if (val === 'staging') return 'STAGING';
  if (val === 'sandbox') return 'SANDBOX';
  return val.toUpperCase();
}

export function isNonProductionEnvironment(rawEnv) {
  return NON_PROD_ENVS.has(String(rawEnv || '').trim().toLowerCase());
}

/**
 * Enhances a password input with a CSP-safe accessible Show/Hide toggle button.
 */
export function attachPasswordToggle(input) {
  if (!input || input.dataset.entryPasswordToggleAttached === '1') return null;
  if (input.type !== 'password') return null;
  // Never wrap one-time setup token inputs if caller explicitly opts out
  if (input.dataset.noPasswordToggle === 'true') return null;

  const wrapper = document.createElement('div');
  wrapper.className = 'entry-password-wrap';
  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'entry-password-toggle';
  btn.setAttribute('aria-pressed', 'false');
  btn.setAttribute('aria-label', 'Show password');
  btn.textContent = 'Show';

  btn.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    btn.textContent = showing ? 'Show' : 'Hide';
  });

  wrapper.appendChild(btn);
  input.dataset.entryPasswordToggleAttached = '1';
  return btn;
}

/**
 * Updates the pre-auth environment warning strip based on selected system option
 * or explicit environment string.
 */
export function updatePreAuthEnvStrip(stripEl, envValue, systemName = '') {
  if (!stripEl) return;
  if (!isNonProductionEnvironment(envValue)) {
    stripEl.hidden = true;
    stripEl.textContent = '';
    return;
  }
  const val = String(envValue || '').trim().toLowerCase();
  const sysPart = systemName ? ` — ${systemName}` : '';
  if (val === 'test' || val === 'testing') {
    stripEl.textContent = `TEST SYSTEM${sysPart}: Non-production UAT tier. Do not enter production credentials here.`;
  } else if (val === 'dev' || val === 'development') {
    stripEl.textContent = `DEVELOPMENT ENVIRONMENT${sysPart}: Local development mode. Do not enter production credentials here.`;
  } else {
    const label = normalizeEnvLabel(envValue);
    stripEl.textContent = `${label} ENVIRONMENT${sysPart}: Do not enter production credentials here.`;
  }
  stripEl.hidden = false;
}

function detectEnvironmentFromSelect(selectEl) {
  if (!selectEl) return { env: '', name: '' };
  const opt = selectEl.options[selectEl.selectedIndex];
  if (!opt) return { env: '', name: '' };
  const text = String(opt.textContent || '');
  const dataEnv = opt.dataset?.environment || opt.dataset?.env || '';
  if (dataEnv) return { env: dataEnv, name: text };
  if (/\((DEV|DEVELOPMENT)\)/i.test(text) || /\bDEV\b/.test(text)) return { env: 'development', name: text };
  if (/\((TEST|TESTING)\)/i.test(text) || /\bTEST\b/.test(text)) return { env: 'testing', name: text };
  return { env: '', name: text };
}

export function initAuthShell(root = document) {
  // 1. Attach accessible password visibility toggles to auth & password-reset inputs
  const passwordInputs = root.querySelectorAll(
    '#auth-view input[type="password"], #forced-password-reset-screen input[type="password"]'
  );
  for (const input of passwordInputs) {
    attachPasswordToggle(input);
  }

  // 2. Wire pre-auth environment amber warning strip
  const stripEl = root.getElementById?.('auth-env-strip') || root.querySelector?.('#auth-env-strip');
  const systemSelect = root.getElementById?.('auth-system') || root.querySelector?.('#auth-system');
  if (stripEl) {
    let serverRuntimeMode = '';
    const syncEnv = () => {
      const fromSelect = detectEnvironmentFromSelect(systemSelect);
      if (isNonProductionEnvironment(fromSelect.env)) {
        updatePreAuthEnvStrip(stripEl, fromSelect.env, fromSelect.name);
        return;
      }
      if (isNonProductionEnvironment(serverRuntimeMode)) {
        updatePreAuthEnvStrip(stripEl, serverRuntimeMode);
        return;
      }
      const queryEnv = typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('env') || ''
        : '';
      updatePreAuthEnvStrip(stripEl, queryEnv);
    };

    if (systemSelect) {
      systemSelect.addEventListener('change', syncEnv);
      if (typeof MutationObserver !== 'undefined') {
        const obs = new MutationObserver(syncEnv);
        obs.observe(systemSelect, { childList: true, subtree: true });
      }
    }
    syncEnv();

    if (typeof fetch === 'function') {
      fetch('/api/v1/auth/setup-status', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.runtimeMode) {
            serverRuntimeMode = data.runtimeMode;
            syncEnv();
          }
        })
        .catch(() => {});
    }
  }

  // 3. Surface calm Session Expired notice if redirected from expired session
  const expiredBanner = root.getElementById?.('auth-session-expired') || root.querySelector?.('#auth-session-expired');
  if (expiredBanner && typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('expired') === '1' || params.get('reason') === 'session_expired') {
      expiredBanner.textContent = 'Your session expired due to inactivity. Sign in again to continue where you left off.';
      expiredBanner.hidden = false;
    }
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initAuthShell(document));
  } else {
    initAuthShell(document);
  }
}
