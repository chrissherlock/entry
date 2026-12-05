/* CSRF X-Requested-With, Idempotency-Key & state opt-in wrapper for /api/v1/ */
(() => {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);
  const IDEMPOTENCY_EXCLUDED = new Set(['/api/v1/auth/login', '/api/v1/auth/logout']);

  function generateIdempotencyKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = String(
      init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET'
    ).toUpperCase();
    const isSameOriginApi =
      url.startsWith('/api/v1/') || url.startsWith(window.location.origin + '/api/v1/');

    if (isSameOriginApi && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const headers = new Headers(
        init?.headers || (typeof input !== 'string' ? input?.headers : undefined) || {}
      );
      if (!headers.has('X-Requested-With')) {
        headers.set('X-Requested-With', 'fetch');
      }
      if (!headers.has('X-Entry-Include')) {
        headers.set('X-Entry-Include', 'state');
      }
      if (method === 'POST' && !headers.has('Idempotency-Key')) {
        const pathname = url.startsWith('http')
          ? new URL(url).pathname
          : url.split('?')[0];
        if (!IDEMPOTENCY_EXCLUDED.has(pathname)) {
          headers.set('Idempotency-Key', generateIdempotencyKey());
        }
      }
      return origFetch(input, { ...init, headers });
    }
    return origFetch(input, init);
  };
})();
