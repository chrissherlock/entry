import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createCatalogPathReservations } from '../../src/models/catalog/path-reservations.js';

const db = new DatabaseSync(workerData.catalogDbPath, { timeout: 10000 });
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000;');

function withCatalogTransaction(callback) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = callback();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    throw error;
  }
}

try {
  const api = createCatalogPathReservations({ catalogDb: db, withCatalogTransaction });
  const barrier = new Int32Array(workerData.barrier);
  const arrived = Atomics.add(barrier, 0, 1) + 1;
  if (arrived < 2) Atomics.wait(barrier, 0, 1, 10000);
  else Atomics.notify(barrier, 0, 2);

  if (workerData.action === 'transition_cleanup') {
    const result = api.transition({
      generationId: workerData.generationId,
      erpGuid: workerData.erpGuid,
      action: 'cleanup_pending',
    });
    parentPort.postMessage({ status: 'success', lifecycleState: result.lifecycleState });
  } else if (workerData.action === 'acquire_mutation') {
    const result = api.acquireMutationClaim({
      generationId: workerData.generationId,
      erpGuid: workerData.erpGuid,
      ownerId: workerData.ownerId,
      mutationKind: workerData.mutationKind,
    });
    parentPort.postMessage({ status: 'success', fencingToken: result.fencingToken });
  } else {
    const result = api.acquire({
      operationKey: workerData.operationKey,
      erpGuid: workerData.erpGuid,
      targets: [{ targetRole: 'books-database', relativePath: 'systems/race/books.db' }],
    });
    parentPort.postMessage({ status: 'success', generationId: result.generationId });
  }
} catch (error) {
  parentPort.postMessage({ status: 'error', code: error.code || 'UNEXPECTED', message: error.message });
} finally {
  db.close();
}
