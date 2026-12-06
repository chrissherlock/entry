import { utcNowIso } from '../models/ledger/db.js';

const REDACTED = new Set(['password', 'newPassword', 'currentPassword', 'adminPassword', 'token', 'cookie', 'authorization']);

function sanitize(details = {}) {
  const out = {};
  for (const [k, v] of Object.entries(details)) {
    if (REDACTED.has(k)) out[k] = '[REDACTED]';
    else if (v instanceof Error) out[k] = { name: v.name, message: v.message, code: v.code };
    else out[k] = v;
  }
  return out;
}

export function createSystemLogger({ service = 'entry' } = {}) {
  function write(level, event, details = {}) {
    const line = JSON.stringify({ timestamp: utcNowIso(), service, level, event, ...sanitize(details) });
    (level === 'error' || level === 'warn' ? console.error : console.log)(line);
  }
  return {
    writeLogRecord: write,
    recordHttpRequest(req, res, durationMs) {
      const statusCode = res.statusCode;
      const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';
      write(level, 'http.request', { method: req.method, path: req.originalUrl || req.url, statusCode, durationMs: Number(durationMs.toFixed(1)) });
    },
    recordAuthAttempt({ username, duty, ledgerId, outcome, reason, statusCode }) {
      write(outcome === 'success' ? 'info' : 'warn', 'auth.login', { username: username || '', duty: duty || 'default', ledgerId: ledgerId ?? null, outcome, reason: reason || null, statusCode: statusCode ?? null });
    },
    recordSystemError(event, err, extra = {}) {
      write('error', event, { error: err, ...extra });
    },
  };
}
