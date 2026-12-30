/**
 * Idempotent `POST` request middleware using `Idempotency-Key` headers,
 * canonical payload hashing, SQLite response caching/replay, and
 * managed transaction commit/rollback boundaries.
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../../packages/shared-runtime/index.js';

const databaseTransactionQueues = new WeakMap();

async function acquireDatabaseTransactionQueue(db) {
  const previous = databaseTransactionQueues.get(db) || Promise.resolve();
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const queued = previous.then(() => hold);
  databaseTransactionQueues.set(db, queued);
  await previous;
  return () => {
    release();
    if (databaseTransactionQueues.get(db) === queued) {
      databaseTransactionQueues.delete(db);
    }
  };
}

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

function computeRequestHash(body, requestContext = null) {
  const serialized = JSON.stringify(canonicalizeValue({
    body: body ?? null,
    requestContext: requestContext ?? null,
  }));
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
  retainExpiredKeys = false,
  resolveRequestContext = null,
  clock = () => new Date(),
} = {}) {
  return async function enforceIdempotency(req, res, next) {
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
    // Bind caller-selected routing context (such as X-Entity-ID) to the
    // payload fingerprint. It must not create a fresh idempotency namespace.
    const requestContext = typeof resolveRequestContext === 'function'
      ? resolveRequestContext(req)
      : null;
    const requestHash = computeRequestHash(req.body, requestContext);
    const releaseQueue = await acquireDatabaseTransactionQueue(db);
    let tx = null;
    let queueReleased = false;
    const releaseOnce = () => {
      if (queueReleased) return;
      queueReleased = true;
      releaseQueue();
    };

    try {
      // Serialize requests sharing this SQLite connection and acquire the
      // write transaction before checking the key. The lookup must be inside
      // the transaction; otherwise concurrent retries can both miss it.
      tx = beginManagedTx(db);
      const nowIso = clock().toISOString();
      if (retainExpiredKeys) {
        // Expire cached response bodies, but preserve the key/hash tombstone
        // indefinitely so a delayed retry can never execute the operation again.
        db.prepare(
          "UPDATE idempotency_keys SET response_json = 'null' WHERE expires_at <= ? AND response_json <> 'null'"
        ).run(nowIso);
      } else {
        db.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(nowIso);
      }

      const existing = db
        .prepare(
          `SELECT request_hash AS requestHash, status_code AS statusCode, response_json AS responseJson, expires_at AS expiresAt
           FROM idempotency_keys
           WHERE scope_actor = ? AND method = ? AND path = ? AND idempotency_key = ?`
        )
        .get(scopeActor, method, routePath, key);

      if (existing) {
        commitManagedTx(db, tx);
        releaseOnce();
        if (existing.requestHash !== requestHash) {
          res.status(422).json({
            error: 'Idempotency-Key was already used with a different request payload.',
          });
          return;
        }
        if (retainExpiredKeys && existing.expiresAt <= nowIso) {
          res.status(409).json({
            error: 'The original idempotency response has expired; the operation was not executed again.',
            code: 'IDEMPOTENCY_RESULT_EXPIRED',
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
    } catch (err) {
      if (tx) rollbackManagedTx(db, tx);
      releaseOnce();
      next(err);
      return;
    }

    const origJson = res.json.bind(res);

    function persistKeyRecord(statusCode, payload) {
      const expiresAt = new Date(clock().getTime() + ttlMs).toISOString();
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
        releaseOnce();
        return origJson(payload);
      }
      if (statusCode >= 400) {
        if (routePath === '/ledger-events') {
          // The Books event service writes durable rejection evidence before
          // returning a client error. Commit that evidence and the cached HTTP
          // idempotency response together; rolling back here would erase it.
          try {
            persistKeyRecord(statusCode, payload);
            commitManagedTx(db, tx);
          } catch (err) {
            rollbackManagedTx(db, tx);
            releaseOnce();
            throw err;
          }
        } else {
          rollbackManagedTx(db, tx);
          try {
            persistKeyRecord(statusCode, payload);
          } catch {
            // Do not mask client error response
          }
        }
        releaseOnce();
        return origJson(payload);
      }
      try {
        persistKeyRecord(statusCode, payload);
        commitManagedTx(db, tx);
        releaseOnce();
      } catch (err) {
        rollbackManagedTx(db, tx);
        releaseOnce();
        throw err;
      }
      return origJson(payload);
    };

    const rollbackIfUnsettled = () => {
      if (!tx.settled) rollbackManagedTx(db, tx);
      releaseOnce();
    };
    res.on('finish', rollbackIfUnsettled);
    res.on('close', rollbackIfUnsettled);

    next();
  };
}
