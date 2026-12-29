import { createTestCatalog } from '../../test/helpers/catalog-identity.js';

const [dataDir, name] = process.argv.slice(2);
let catalog;
try {
  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  process.send({ type: 'ready' });
} catch (error) {
  process.send({ type: 'startup-error', message: error?.message || String(error), stack: error?.stack || null });
  process.disconnect();
}

process.on('message', async (message) => {
  if (message?.type !== 'start' || !catalog) return;
  let result;
  try {
    const system = catalog.createSystem({
      name,
      enabledModules: ['leases', 'payroll'],
      provisionModulesNow: false,
    }, 'admin');
    result = { type: 'result', ok: true, id: system.id };
  } catch (error) {
    result = {
      type: 'result',
      ok: false,
      code: error?.code || null,
      message: error?.message || String(error),
      stack: error?.stack || null,
    };
  } finally {
    await catalog.closeAll();
    process.send(result);
    process.disconnect();
  }
});
