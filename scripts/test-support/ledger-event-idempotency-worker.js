import { parentPort, workerData } from 'node:worker_threads';
import { createDatabase } from '../../src/models/ledger/db.js';
import { createLedger } from '../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../src/models/accounting/ledger-events.js';

const db = createDatabase(workerData.dbPath);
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
      payload: { amountCents: workerData.amountCents, reference: 'CONCURRENT-FEE' },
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
          stack: error?.stack || null,
        },
      },
    });
  }
} finally {
  db.close();
}
