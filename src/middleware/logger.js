import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { utcNowIso } from '../../packages/shared-runtime/index.js';

const REDACTED_KEY_RE =
  /(password|passphrase|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|hmac|credential)/i;
const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_RECENT_ENTRIES = 250;

export function generateRequestId(incomingHeader) {
  const raw = Array.isArray(incomingHeader) ? incomingHeader[0] : incomingHeader;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed && VALID_REQUEST_ID_RE.test(trimmed)) {
    return trimmed;
  }
  return `req_${crypto.randomBytes(6).toString('hex')}`;
}

export function stripFilePathsFromText(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/file:\/\/\/[^\s):]+/g, '[redacted-path]')
    .replace(/\/Users\/[^\s):]+/g, '[redacted-path]')
    .replace(/\/home\/[^\s):]+/g, '[redacted-path]');
}

function sanitizeValue(value, depth = 0, seen = new WeakSet()) {
  if (depth > 4) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      code: value.code || undefined,
      status: Number.isInteger(value.status) ? value.status : undefined,
      stack: typeof value.stack === 'string' ? value.stack.split('\n').slice(0, 8).join('\n') : undefined,
    };
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.slice(0, 25).map((item) => sanitizeValue(item, depth + 1, seen));
      }
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = REDACTED_KEY_RE.test(k) ? '[REDACTED]' : sanitizeValue(v, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

export function resolveLogDestination({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
} = {}) {
  const mode = env.ENTRY_LOG_MODE
    || (env.JOURNAL_STREAM || env.INVOCATION_ID ? 'journald' : 'console');

  if (mode === 'journald') {
    const scope = env.ENTRY_LOG_SCOPE === 'user' ? 'user' : 'system';
    const unit = env.ENTRY_LOG_UNIT || 'entry.service';
    return {
      manager: 'systemd',
      destination: 'journald',
      scope,
      unit,
      command: `journalctl ${scope === 'user' ? '--user ' : ''}-u ${unit} -f`,
    };
  }

  if (mode === 'file') {
    const xdgStateHome = typeof env.XDG_STATE_HOME === 'string' && path.isAbsolute(env.XDG_STATE_HOME)
      ? env.XDG_STATE_HOME
      : path.join(home, '.local', 'state');
    const defaultDir = platform === 'darwin'
      ? path.join(home, 'Library', 'Logs')
      : path.join(xdgStateHome, 'entry', 'logs');
    return {
      manager: env.ENTRY_LOG_MANAGER || 'entry-ctl',
      destination: 'files',
      errorLog: env.ENTRY_ERR_LOG || path.join(defaultDir, 'entry.err.log'),
      outputLog: env.ENTRY_OUT_LOG || path.join(defaultDir, 'entry.out.log'),
    };
  }

  return {
    manager: 'foreground',
    destination: 'console',
    stdout: 'process stdout',
    stderr: 'process stderr',
  };
}

export function createSystemLogger({ service = 'entry', maxRecentEntries = MAX_RECENT_ENTRIES } = {}) {
  const recentEntries = [];

  function pushRecent(record) {
    recentEntries.push(record);
    if (recentEntries.length > maxRecentEntries) {
      recentEntries.splice(0, recentEntries.length - maxRecentEntries);
    }
  }

  function write(level, event, details = {}) {
    const record = {
      timestamp: utcNowIso(),
      service,
      level,
      event,
      ...sanitizeValue(details),
    };
    if (level === 'error' || level === 'warn') {
      pushRecent(record);
    }
    const line = JSON.stringify(record);
    (level === 'error' || level === 'warn' ? console.error : console.log)(line);
    return record;
  }

  return {
    writeLogRecord: write,
    recordHttpRequest(req, res, durationMs) {
      const statusCode = res.statusCode;
      const level = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';
      return write(level, 'http.request', {
        requestId: req.requestId || null,
        method: req.method,
        path: req.originalUrl || req.url,
        statusCode,
        durationMs: Number(durationMs.toFixed(1)),
      });
    },
    recordAuthAttempt({ requestId, username, duty, ledgerId, outcome, reason, statusCode }) {
      return write(outcome === 'success' ? 'info' : 'warn', 'auth.login', {
        requestId: requestId || null,
        username: username || '',
        duty: duty || 'default',
        ledgerId: ledgerId ?? null,
        outcome,
        reason: reason || null,
        statusCode: statusCode ?? null,
      });
    },
    recordSystemError(event, err, extra = {}) {
      return write('error', event, {
        error: err,
        ...extra,
      });
    },
    getLogDestination() {
      return resolveLogDestination();
    },
    getRecentErrors({ requestId = '', level = '', limit = 50 } = {}) {
      const max = Math.min(Math.max(Number(limit) || 50, 1), maxRecentEntries);
      const q = String(requestId || '').trim().toLowerCase();
      const lvl = String(level || '').trim().toLowerCase();
      const filtered = [];
      for (let i = recentEntries.length - 1; i >= 0 && filtered.length < max; i -= 1) {
        const entry = recentEntries[i];
        if (lvl && entry.level !== lvl) continue;
        if (q) {
          const rid = String(entry.requestId || '').toLowerCase();
          const msg = String(entry.error?.message || entry.message || '').toLowerCase();
          const ev = String(entry.event || '').toLowerCase();
          if (!rid.includes(q) && !msg.includes(q) && !ev.includes(q)) continue;
        }
        filtered.push({
          ...entry,
          error: entry.error
            ? {
                ...entry.error,
                stack: entry.error.stack ? stripFilePathsFromText(entry.error.stack) : undefined,
              }
            : undefined,
        });
      }
      return filtered;
    },
    buildDiagnosticBundle({ requestId = '', limit = 100, isMultiDb = false, system = null, appVersion = '' } = {}) {
      return {
        generatedAt: utcNowIso(),
        service,
        runtime: {
          appVersion: appVersion || undefined,
          nodeVersion: process.version,
          platform: process.platform,
          arch: process.arch,
          pid: process.pid,
          uptimeSeconds: Math.round(process.uptime()),
          mode: isMultiDb ? 'multi-db-catalog' : 'single-db',
          activeSystem: system ? { slug: system.slug, name: system.name, environment: system.environment } : null,
        },
        logging: resolveLogDestination(),
        recentErrors: this.getRecentErrors({ requestId, limit }),
      };
    },
  };
}
