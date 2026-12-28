/**
 * Shared SQLite transaction and UTC timestamp primitives (`packages/shared-runtime/sqlite.js`, #918).
 */

import { recordCurrentTraceEvent } from './tracing-bridge.js';

/**
 * Returns the current UTC timestamp in ISO-8601 format.
 * @returns {string}
 */
export function utcNowIso() {
  return new Date().toISOString();
}

/**
 * Executes `fn` inside an immediate SQLite transaction, using SAVEPOINTs for nested calls.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Function} fn
 * @returns {*}
 * @throws {Error} When `db` is invalid or `fn` throws (rolling back the transaction/savepoint).
 */
export function runInTransaction(db, fn) {
  if (!db || typeof db.exec !== 'function') {
    throw new Error('A valid database connection is required for runInTransaction.');
  }
  const depth = Number(db._txDepth || 0);
  const alreadyInTx = depth > 0 || Boolean(db.isTransaction);
  const spName = `sp_tx_${depth}_${Math.floor(Math.random() * 1e6)}`;
  recordCurrentTraceEvent('database.transaction.started', { nested: alreadyInTx, depth });
  try {
    if (!alreadyInTx) {
      db.exec('BEGIN IMMEDIATE;');
    } else {
      db.exec(`SAVEPOINT ${spName};`);
    }
  } catch (error) {
    recordCurrentTraceEvent('database.transaction.begin_failed', { code: error?.code || 'DB_TRANSACTION_BEGIN_FAILED' }, 'error');
    throw error;
  }
  db._txDepth = depth + 1;
  try {
    const result = fn();
    db._txDepth = depth;
    if (!alreadyInTx) {
      db.exec('COMMIT;');
    } else {
      db.exec(`RELEASE SAVEPOINT ${spName};`);
    }
    recordCurrentTraceEvent('database.transaction.committed', { nested: alreadyInTx, depth });
    return result;
  } catch (err) {
    db._txDepth = depth;
    try {
      if (!alreadyInTx) {
        db.exec('ROLLBACK;');
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
        db.exec(`RELEASE SAVEPOINT ${spName};`);
      }
    } catch {
      // Preserve the original error if rollback/release fails.
    }
    recordCurrentTraceEvent(
      'database.transaction.rolled_back',
      { nested: alreadyInTx, depth, code: err?.code || 'DB_TRANSACTION_FAILED' },
      'error'
    );
    throw err;
  }
}

export const withTransaction = runInTransaction;
