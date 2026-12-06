/**
 * Authentication cache-control headers and brute-force login lockout
 * middleware tracking repeated failed sign-in attempts per client/user.
 */

export function enforceNoStoreAuthHeaders(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}

function buildLockoutKey(req) {
  const rawUser = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `${ip}:${rawUser || 'anonymous'}`;
}

export function createAuthLockoutMiddleware({
  maxAttempts = 5,
  lockoutMs = 15 * 60 * 1000,
  skip = null,
} = {}) {
  const attempts = new Map();

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, record] of attempts.entries()) {
      if (record.lockedUntil <= now && now - record.lastFailedAt > lockoutMs) {
        attempts.delete(key);
      }
    }
  }, Math.max(lockoutMs, 60 * 1000));

  if (typeof cleanupInterval.unref === 'function') {
    cleanupInterval.unref();
  }

  return function enforceAuthLockout(req, res, next) {
    if (typeof skip === 'function' && skip(req)) {
      next();
      return;
    }

    const now = Date.now();
    const key = buildLockoutKey(req);
    const existing = attempts.get(key);

    if (existing && existing.lockedUntil > now) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.lockedUntil - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Account temporarily locked due to repeated failed login attempts. Try again later.',
      });
      return;
    }

    res.on('finish', () => {
      if (res.statusCode === 200) {
        attempts.delete(key);
        return;
      }
      if (res.statusCode === 401) {
        const current = attempts.get(key) || { count: 0, lockedUntil: 0, lastFailedAt: 0 };
        const nextCount = current.count + 1;
        const failedAt = Date.now();
        const lockedUntil = nextCount >= maxAttempts ? failedAt + lockoutMs : 0;
        attempts.set(key, {
          count: nextCount,
          lockedUntil,
          lastFailedAt: failedAt,
        });
      }
    });

    next();
  };
}
