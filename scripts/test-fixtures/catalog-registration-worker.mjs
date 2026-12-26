import { parentPort, workerData } from 'node:worker_threads';
import { createTestCatalog } from '../../test/helpers/catalog-identity.js';

let catalog;
try {
  catalog = createTestCatalog(workerData.dataDir, { skipAutoSeed: true, disableTraceStore: true });
  parentPort.postMessage({ type: 'ready' });
} catch (error) {
  parentPort.postMessage({ type: 'startup-error', message: error?.message || String(error) });
  parentPort.close();
}

parentPort.on('message', async (message) => {
  if (message?.type !== 'start' || !catalog) return;
  try {
    const system = catalog.createSystem({
      name: workerData.name,
      enabledModules: ['leases', 'payroll'],
      provisionModulesNow: false,
    }, 'admin');
    parentPort.postMessage({ type: 'result', ok: true, id: system.id });
  } catch (error) {
    parentPort.postMessage({
      type: 'result',
      ok: false,
      code: error?.code || null,
      message: error?.message || String(error),
    });
  } finally {
    await catalog.closeAll();
    parentPort.close();
  }
});
