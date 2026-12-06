/**
 * Idempotent `POST` request middleware using `Idempotency-Key` headers,
 * canonical payload hashing, SQLite response caching/replay, and
 * managed transaction commit/rollback boundaries.
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../models/ledger/db.js';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const EXCLUDED_PATHS = new Set([
  '/auth/login',
  '/auth/logout',
  '/auth/register',
  '/auth/setup',
  '/auth/me/password',
]);
const PRINTABLE_ASCII_RE = /^[\x20-\x7E]{1,255}$/;

function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) {
    return { __bufferSha256: crypto.createHash('sha256').update(value).digest('hex') };
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const next = value[key];
      if (next !== undefined) {
        sorted[key] = canonicalizeValue(next);
      }
    }
    return sorted;
  }
  return value;
}

function computeRequestHash(body) {
  const serialized = JSON.stringify(canonicalizeValue(body ?? null));
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

function beginManagedTx(db) {
  const depth = Number(db._txDepth || 0);
  const alreadyInTx = depth > 0 || Boolean(db.isTransaction);
  const spName = `sp_idem_${depth}_${Math.floor(Math.random() * 1e6)}`;
  if (!alreadyInTx) {
    db.exec('BEGIN IMMEDIATE;');
  } else {
    db.exec(`SAVEPOINT ${spName};`);
  }
  db._txDepth = depth + 1;
  return { depth, alreadyInTx, spName, settled: false };
}

function commitManagedTx(db, tx) {
  if (!tx || tx.settled) return;
  tx.settled = true;
  db._txDepth = tx.depth;
  if (!tx.alreadyInTx) {
    db.exec('COMMIT;');
  } else {
    db.exec(`RELEASE SAVEPOINT ${tx.spName};`);
  }
}

function rollbackManagedTx(db, tx) {
  if (!tx || tx.settled) return;
  tx.settled = true;
  db._txDepth = tx.depth;
  try {
    if (!tx.alreadyInTx) {
      db.exec('ROLLBACK;');
    } else {
      db.exec(`ROLLBACK TO SAVEPOINT ${tx.spName};`);
      db.exec(`RELEASE SAVEPOINT ${tx.spName};`);
    }
  } catch {
    // Ignore secondary rollback errors
  }
}

export function createIdempotencyMiddleware({
  resolveDb,
  resolveActor,
  ttlMs = DEFAULT_TTL_MS,
} = {}) {
  return function enforceIdempotency(req, res, next) {
    if (req.method.toUpperCase() !== 'POST') {
      next();
      return;
    }

    if (EXCLUDED_PATHS.has(req.path) || req.path.startsWith('/catalog/')) {
      next();
      return;
    }

    const rawHeader = req.headers['idempotency-key'];
    if (rawHeader === undefined || rawHeader === null || rawHeader === '') {
      next();
      return;
    }

    const key = Array.isArray(rawHeader) ? String(rawHeader[0] || '') : String(rawHeader);
    if (!key.trim() || !PRINTABLE_ASCII_RE.test(key)) {
      res.status(400).json({
        error: 'Idempotency-Key header must be 1 to 255 printable ASCII characters.',
      });
      return;
    }

    const db = typeof resolveDb === 'function' ? resolveDb(req) : null;
    if (!db) {
      next();
      return;
    }

    const actor = typeof resolveActor === 'function' ? resolveActor(req) : req.user;
    if (!actor) {
      next();
      return;
    }

    const scopeActor = actor.isServiceToken
      ? `token:${actor.tokenId}`
      : `user:${actor.id}`;
    const method = 'POST';
    const routePath = req.path;
    const nowIso = utcNowIso();
    const requestHash = computeRequestHash(req.body);

    db.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(nowIso);

    const existing = db
      .prepare(
        `SELECT request_hash AS requestHash, status_code AS statusCode, response_json AS responseJson
         FROM idempotency_keys
         WHERE scope_actor = ? AND method = ? AND path = ? AND idempotency_key = ?`
      )
      .get(scopeActor, method, routePath, key);

    if (existing) {
      if (existing.requestHash !== requestHash) {
        res.status(422).json({
          error: 'Idempotency-Key was already used with a different request payload.',
        });
        return;
      }
      res.setHeader('Idempotent-Replayed', 'true');
      let parsedBody;
      try {
        parsedBody = JSON.parse(existing.responseJson);
      } catch {
        parsedBody = {};
      }
      res.status(Number(existing.statusCode)).json(parsedBody);
      return;
    }

    const tx = beginManagedTx(db);
    const origJson = res.json.bind(res);

    function persistKeyRecord(statusCode, payload) {
      const expiresAt = new Date(Date.now() + ttlMs).toISOString();
      db.prepare(
        `INSERT OR REPLACE INTO idempotency_keys (
          idempotency_key, scope_actor, method, path, request_hash,
          status_code, response_json, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        key,
        scopeActor,
        method,
        routePath,
        requestHash,
        statusCode,
        JSON.stringify(payload ?? null),
        utcNowIso(),
        expiresAt
      );
    }

    res.json = function interceptedJson(payload) {
      res.json = origJson;
      const statusCode = Number(res.statusCode || 200);
      if (statusCode >= 500) {
        rollbackManagedTx(db, tx);
        return origJson(payload);
      }
      if (statusCode >= 400) {
        rollbackManagedTx(db, tx);
        try {
          persistKeyRecord(statusCode, payload);
        } catch {
          // Do not mask client error response
        }
        return origJson(payload);
      }
      try {
        persistKeyRecord(statusCode, payload);
        commitManagedTx(db, tx);
      } catch (err) {
        rollbackManagedTx(db, tx);
        throw err;
      }
      return origJson(payload);
    };

    res.on('close', () => {
      if (!tx.settled) {
        rollbackManagedTx(db, tx);
      }
    });

    next();
  };
}
