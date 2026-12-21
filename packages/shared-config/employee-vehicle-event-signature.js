import crypto from 'node:crypto';

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

/**
 * Stable scope-bound identity used by both a first-party producer signature
 * and the receiving inbox. Entity and ledger are authenticated headers, so
 * they are included in the signed identity rather than trusted from payload.
 */
export function employeeVehicleEventSignatureKey(envelope, { entityId, ledgerId } = {}) {
  const idempotencyKey = String(envelope?.idempotencyKey ?? '').trim();
  const normalizedEntityId = String(entityId ?? '').trim();
  const normalizedLedgerId = Number(ledgerId);
  if (!idempotencyKey || idempotencyKey.length > 200) throw new TypeError('idempotencyKey must be a non-empty string of at most 200 characters.');
  if (!normalizedEntityId || normalizedEntityId.length > 200) throw new TypeError('entityId must be a non-empty string of at most 200 characters.');
  if (!Number.isSafeInteger(normalizedLedgerId) || normalizedLedgerId <= 0) throw new TypeError('ledgerId must be a positive integer.');
  const payloadHash = crypto.createHash('sha256')
    .update(JSON.stringify(canonicalize({ envelope, entityId: normalizedEntityId, ledgerId: normalizedLedgerId })))
    .digest('hex');
  return idempotencyKey + ':' + payloadHash;
}
