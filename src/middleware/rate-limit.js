/**
 * Sliding-window per-actor/IP rate limiting middleware with standard
 * `RateLimit-*` and `Retry-After` headers and periodic bucket cleanup.
 */

function defaultClientKey(req) {
  if (req.user?.isServiceToken && req.user?.tokenId) {
    return `token:${req.user.tokenId}`;
  }
  if (req.user?.id) {
    return `user:${req.user.id}`;
  }
  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

export function createSlidingWindowRateLimiter({
  windowMs = 60 * 1000,
  max = 120,
  keyGenerator = defaultClientKey,
  message = 'Too many requests. Please try again later.',
  skip = null,
} = {}) {
  const buckets = new Map();

  const cleanupInterval = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, active);
      }
    }
  }, Math.max(windowMs, 60 * 1000));

  if (typeof cleanupInterval.unref === 'function') {
    cleanupInterval.unref();
  }

  return function enforceRateLimit(req, res, next) {
    if (typeof skip === 'function' && skip(req)) {
      next();
      return;
    }

    const now = Date.now();
    const cutoff = now - windowMs;
    const key = String(keyGenerator(req) || 'unknown');
    const existing = buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    const oldest = active.length > 0 ? active[0] : now;
    const resetSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Reset', String(resetSec));

    if (active.length >= max) {
      buckets.set(key, active);
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(resetSec));
      res.status(429).json({ error: message });
      return;
    }

    active.push(now);
    buckets.set(key, active);
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - active.length)));
    next();
  };
}
