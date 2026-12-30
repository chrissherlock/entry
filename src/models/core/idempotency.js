/**
 * `entry.core` Domain B — Request Correlation & Scoped Idempotency Registry
 * (`src/models/core/idempotency.js`).
 */

import crypto from 'node:crypto';
import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { CoreError } from './db.js';

export function canonicalJsonHash(payload) {
  const sortKeys = (val) => {
    if (Array.isArray(val)) return val.map(sortKeys);
    if (val && typeof val === 'object') {
      const out = {};
      for (const k of Object.keys(val).sort()) {
        out[k] = sortKeys(val[k]);
      }
      return out;
    }
    return val;
  };
  return crypto.createHash('sha256').update(JSON.stringify(sortKeys(payload ?? {}))).digest('hex');
}

export function createCoreIdempotencyService(db) {
  function executeIdempotent({
    bookId,
    scopeKey,
    idempotencyKey,
    requestPayload,
    resourceType,
    statusCode = 201,
    ttlHours = 24,
    handler,
  }) {
    const cleanKey = String(idempotencyKey || '').trim();
    if (!cleanKey) {
      throw new CoreError('Idempotency-Key is required for this operation.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const cleanScope = String(scopeKey || '').trim();
    const requestHash = canonicalJsonHash(requestPayload);

    return withTransaction(db, () => {
      const existing = db
        .prepare(`
          SELECT request_hash AS requestHash, resource_id AS resourceId,
                 response_status_code AS statusCode, response_body_json AS responseBodyJson
          FROM idempotency_records
          WHERE book_id = ? AND scope_key = ? AND idempotency_key = ?
        `)
        .get(String(bookId), cleanScope, cleanKey);

      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new CoreError(
            `Idempotency-Key "${cleanKey}" was already used with a different request payload.`,
            422,
            'IDEMPOTENCY_PAYLOAD_MISMATCH',
            { scopeKey: cleanScope, idempotencyKey: cleanKey }
          );
        }
        return {
          replayed: true,
          statusCode: Number(existing.statusCode),
          resourceId: existing.resourceId,
          body: JSON.parse(existing.responseBodyJson),
        };
      }

      const result = handler();
      const resourceId = String(result?.resourceId || result?.id || '');
      const body = result?.body ?? result;
      const now = utcNowIso();
      const expiresAt = ttlHours ? new Date(Date.now() + Number(ttlHours) * 3600 * 1000).toISOString() : null;

      db.prepare(`
        INSERT INTO idempotency_records (
          idempotency_record_id, book_id, scope_key, idempotency_key,
          request_hash, resource_type, resource_id, response_status_code,
          response_body_json, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `idem_${crypto.randomBytes(6).toString('hex')}`,
        String(bookId),
        cleanScope,
        cleanKey,
        requestHash,
        String(resourceType || 'resource'),
        resourceId,
        Number(statusCode),
        JSON.stringify(body),
        now,
        expiresAt
      );

      return {
        replayed: false,
        statusCode: Number(statusCode),
        resourceId,
        body,
      };
    });
  }

  return { executeIdempotent };
}
