/* CSRF X-Requested-With, Idempotency-Key, state opt-in, and global API error banner for /api/v1/ */
(() => {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);
  const IDEMPOTENCY_EXCLUDED = new Set(['/api/v1/auth/login', '/api/v1/auth/logout']);

  class EntryApiError extends Error {
    constructor(message, { status = 0, code = 'API_ERROR', requestId = '', validationErrors = null, path = '' } = {}) {
      super(message || 'Request failed.');
      this.name = 'EntryApiError';
      this.status = status;
      this.code = code;
      this.requestId = requestId;
      this.validationErrors = validationErrors;
      this.path = path;
    }
  }
  window.EntryApiError = EntryApiError;

  function ensureErrorBannerContainer() {
    if (typeof document === 'undefined' || !document.body) return null;
    let banner = document.getElementById('entry-global-error-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'entry-global-error-banner';
      banner.className = 'entry-global-error-banner hidden';
      banner.setAttribute('role', 'alert');
      banner.setAttribute('aria-live', 'assertive');
      document.body.appendChild(banner);
    }
    return banner;
  }

  function showErrorBanner({ message, status = 0, code = '', requestId = '', path = '' } = {}) {
    const banner = ensureErrorBannerContainer();
    if (!banner) return;
    banner.textContent = '';

    const titleRow = document.createElement('div');
    titleRow.className = 'entry-error-banner-row';

    const textWrap = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = status ? `Request failed (HTTP ${status})` : 'Error';
    textWrap.appendChild(strong);

    const msgEl = document.createElement('div');
    msgEl.className = 'entry-error-banner-msg';
    msgEl.textContent = message || 'An unexpected error occurred.';
    textWrap.appendChild(msgEl);

    if (requestId || code) {
      const metaEl = document.createElement('div');
      metaEl.className = 'entry-error-banner-meta';
      const parts = [];
      if (code) parts.push(`Code: ${code}`);
      if (requestId) parts.push(`Request ID: ${requestId}`);
      metaEl.textContent = parts.join(' · ');
      textWrap.appendChild(metaEl);
    }
    titleRow.appendChild(textWrap);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'entry-error-banner-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Dismiss error');
    closeBtn.addEventListener('click', () => {
      banner.classList.add('hidden');
    });
    titleRow.appendChild(closeBtn);
    banner.appendChild(titleRow);

    const actions = document.createElement('div');
    actions.className = 'entry-error-banner-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'entry-error-banner-copy';
    copyBtn.textContent = 'Copy Error Details';
    copyBtn.addEventListener('click', async () => {
      const details = JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          status,
          code: code || undefined,
          requestId: requestId || undefined,
          path: path || undefined,
          message,
        },
        null,
        2
      );
      try {
        await navigator.clipboard.writeText(details);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => {
          copyBtn.textContent = 'Copy Error Details';
        }, 1800);
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
    });
    actions.appendChild(copyBtn);
    banner.appendChild(actions);
    banner.classList.remove('hidden');
  }
  window.entryShowErrorBanner = showErrorBanner;

  function generateIdempotencyKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = String(
      init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET'
    ).toUpperCase();
    const pathname = url.startsWith('http')
      ? (() => { try { return new URL(url).pathname; } catch { return ''; } })()
      : url.split('?')[0];
    const isSameOrigin =
      url.startsWith('/') || url.startsWith(window.location.origin + '/');
    const isSameOriginApi =
      isSameOrigin && (/^\/api\/v1\//.test(pathname) || /^\/[a-z0-9_-]+\/api\/v1\//.test(pathname));

    let fetchPromise;
    if (isSameOriginApi) {
      const headers = new Headers(
        init?.headers || (typeof input !== 'string' ? input?.headers : undefined) || {}
      );
      try {
        const activeLedger = localStorage.getItem('entry.activeLedgerId');
        const activeEntity = localStorage.getItem('entry.activeEntityId');
        if (activeLedger && !headers.has('X-Ledger-Id')) headers.set('X-Ledger-Id', activeLedger);
        if (activeEntity && !headers.has('X-Entity-Id')) headers.set('X-Entity-Id', activeEntity);
      } catch {
        // ignore storage errors
      }
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        if (!headers.has('X-Requested-With')) {
          headers.set('X-Requested-With', 'fetch');
        }
        if (pathname.startsWith('/api/v1/') && !headers.has('X-Entry-Include')) {
          headers.set('X-Entry-Include', 'state');
        }
        if (method === 'POST' && !headers.has('Idempotency-Key') && !IDEMPOTENCY_EXCLUDED.has(pathname)) {
          headers.set('Idempotency-Key', generateIdempotencyKey());
        }
      }
      fetchPromise = origFetch(input, { ...init, headers });
    } else {
      fetchPromise = origFetch(input, init);
    }

    const res = await fetchPromise;
    if (isSameOriginApi && res.status >= 500) {
      try {
        const cloned = res.clone();
        const data = await cloned.json().catch(() => ({}));
        const requestId = data.requestId || res.headers.get('X-Request-Id') || '';
        const msg =
          (typeof data.error === 'string' ? data.error : data.error?.message) ||
          `Server error (${res.status})`;
        const code = data.code || data.errorDetails?.code || `HTTP_${res.status}`;
        showErrorBanner({ message: msg, status: res.status, code, requestId, path: url });
      } catch {
        showErrorBanner({
          message: `Server error (${res.status})`,
          status: res.status,
          requestId: res.headers.get('X-Request-Id') || '',
          path: url,
        });
      }
    }
    return res;
  };

  window.entryFetchJson = async (url, init = {}) => {
    const res = await window.fetch(url, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const requestId = data.requestId || res.headers.get('X-Request-Id') || '';
      const message =
        (typeof data.error === 'string' ? data.error : data.error?.message) ||
        `Request failed (${res.status})`;
      const code = data.code || data.errorDetails?.code || `HTTP_${res.status}`;
      const err = new EntryApiError(message, {
        status: res.status,
        code,
        requestId,
        validationErrors: data.validationErrors || null,
        path: url,
      });
      if (res.status >= 500) {
        showErrorBanner(err);
      }
      throw err;
    }
    return data;
  };
})();
