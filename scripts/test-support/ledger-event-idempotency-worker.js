import { parentPort, workerData } from 'node:worker_threads';
import { createDatabase, getTransactionDiagnostics } from '../../src/models/ledger/db.js';
import { createLedger } from '../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../src/models/accounting/ledger-events.js';

let db = null;
const describeError = (error, phase) => ({
  phase,
  name: String(error?.name || 'Error'),
  message: String(error?.message || error),
  code: error?.code == null ? null : String(error.code),
  sqliteErrorCode: error?.errcode == null ? null : Number(error.errcode),
  sqliteErrorMessage: error?.errstr == null ? null : String(error.errstr),
  stack: error?.stack || null,
  diagnostics: (() => {
    try {
      return db ? {
        ...getTransactionDiagnostics(db),
        lockingMode: String(db.prepare('PRAGMA locking_mode').get()?.locking_mode || ''),
        readUncommitted: Number(db.prepare('PRAGMA read_uncommitted').get()?.read_uncommitted ?? 0),
        transactionDepth: Number(db._txDepth || 0),
      } : null;
    } catch (diagnosticError) {
      return { diagnosticError: String(diagnosticError?.message || diagnosticError) };
    }
  })(),
});
process.on('uncaughtExceptionMonitor', (error, origin) => {
  try {
    parentPort.postMessage({ type: 'fatal', error: { ...describeError(error, origin), origin } });
  } catch {}
});
db = createDatabase(workerData.dbPath);
const originalExec = db.exec.bind(db);
db.exec = (sql) => {
  if (/^\s*BEGIN\s+IMMEDIATE\s*;?\s*$/i.test(String(sql))) {
    const startedAt = process.hrtime.bigint();
    try {
      return originalExec(sql);
    } catch (error) {
      error.beginImmediateElapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      throw error;
    }
  }
  return originalExec(sql);
};
try {
  const ledger = createLedger(db);
  const service = createLedgerEventsService(db, ledger);
  const gate = new Int32Array(workerData.gate);

  parentPort.postMessage({ type: 'ready' });
  Atomics.wait(gate, 0, 0);

  try {
    const result = service.processLedgerEvent({
      idempotencyKey: workerData.idempotencyKey,
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { accountId: 1, transactionId: 1, amountCents: workerData.amountCents },
    });
    parentPort.postMessage({ type: 'outcome', outcome: { kind: 'result', result } });
  } catch (error) {
    parentPort.postMessage({
      type: 'outcome',
      outcome: {
        kind: 'error',
        error: {
          message: String(error?.message || error),
          status: Number(error?.status || 0),
          code: String(error?.code || ''),
          sqliteErrorCode: error?.errcode == null ? null : Number(error.errcode),
          sqliteErrorMessage: error?.errstr == null ? null : String(error.errstr),
          beginImmediateElapsedMs: error?.beginImmediateElapsedMs == null ? null : Number(error.beginImmediateElapsedMs),
          stack: error?.stack || null,
          diagnostics: (() => {
            try {
              return {
                ...getTransactionDiagnostics(db),
                lockingMode: String(db.prepare('PRAGMA locking_mode').get()?.locking_mode || ''),
                readUncommitted: Number(db.prepare('PRAGMA read_uncommitted').get()?.read_uncommitted ?? 0),
                transactionDepth: Number(db._txDepth || 0),
              };
            } catch (diagnosticError) {
              return { diagnosticError: String(diagnosticError?.message || diagnosticError) };
            }
          })(),
        },
      },
    });
  }
} finally {
  try {
    db.close();
  } catch (error) {
    parentPort.postMessage({ type: 'fatal', error: describeError(error, 'database-close') });
    throw error;
  }
}
