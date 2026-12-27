import { createTestCatalog } from '../../test/helpers/catalog-identity.js';

process.env.NODE_ENV = 'test';

const [dataDir, role, systemSlug] = process.argv.slice(2);
let catalog;
let core;
try {
  catalog = createTestCatalog(dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
    withCoreCurrencyProvisioner: true,
    provisioningFaultInjector(detail) {
      if (role === 'provision' && detail.boundary === 'core-binding' && detail.phase === 'after') {
        // Hold the committed Core binding in PROVISIONING long enough for the
        // competing base-currency writer to exercise the real cross-process race.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
      }
    },
  });
  core = catalog.getCoreService();
  process.send({ type: 'ready' });
} catch (error) {
  process.send({ type: 'startup-error', message: error?.message || String(error) });
  process.disconnect();
}

process.on('message', async (message) => {
  if (message?.type !== 'start' || !catalog) return;
  let result;
  try {
    if (role === 'provision') {
      const system = catalog.createSystem({
        name: 'Currency Race System',
        currency: 'USD',
        provisionModulesNow: false,
        provisioningOperationKey: 'currency-race-system-create',
      }, 'admin');
      result = { type: 'result', role, ok: true, systemId: system.id, slug: system.slug };
    } else if (role === 'currency-update') {
      let binding = null;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        binding = core.systemCurrency.readBinding(systemSlug);
        if (binding?.provisioningState === 'PROVISIONING' && binding.firstLedgerProvisioning) break;
        if (binding?.provisioningState === 'ACTIVE' || binding?.provisioningState === 'MANUAL_REPAIR') {
          throw new Error(`Provisioning race window was missed; observed ${binding.provisioningState}.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      if (binding?.provisioningState !== 'PROVISIONING' || !binding.firstLedgerProvisioning) {
        throw new Error('Timed out waiting for the Core currency binding to enter PROVISIONING.');
      }
      let serviceRejection = '';
      try {
        core.systemCurrency.updateSystemCurrency({
          systemSlug,
          erpGuid: binding.erpGuid,
          currency: 'AUD',
        });
        throw new Error('Concurrent Core currency service update unexpectedly succeeded.');
      } catch (error) {
        if (/unexpectedly succeeded/.test(error?.message || '')) throw error;
        serviceRejection = error?.code || error?.message || String(error);
      }
      let directWriteRejected = false;
      try {
        core.db.prepare("UPDATE books SET base_currency = 'AUD' WHERE book_id = ?").run(systemSlug);
      } catch {
        directWriteRejected = true;
      }
      if (!directWriteRejected) throw new Error('Concurrent direct Core base-currency update unexpectedly succeeded.');
      result = {
        type: 'result',
        role,
        ok: true,
        observedState: binding.provisioningState,
        firstLedgerCreated: binding.firstLedgerCreated,
        firstLedgerProvisioning: binding.firstLedgerProvisioning,
        updateRejected: true,
        serviceRejection,
        directWriteRejected,
      };
    } else {
      throw new Error(`Unknown worker role: ${role}`);
    }
  } catch (error) {
    result = { type: 'result', role, ok: false, message: error?.message || String(error) };
  } finally {
    await catalog.closeAll();
    process.send(result);
    process.disconnect();
  }
});
