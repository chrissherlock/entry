import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { runInTransaction, withTransaction } from '../../../packages/shared-runtime/index.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createReconciliation } from '../../../src/models/ledger/reconciliation.js';
import { createRecurring } from '../../../src/models/ledger/recurring.js';
import { createPeriods } from '../../../src/models/ledger/periods.js';

test('#7: runInTransaction / withTransaction supports nested savepoints and safe rollback across reconciliation, recurring, and periods', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const reconciliation = createReconciliation(db, ledger);
    const recurring = createRecurring(db, ledger);
    const periods = createPeriods(db, ledger);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };

    // Nested transaction with savepoint rollback inside an outer transaction
    withTransaction(db, () => {
      assert.throws(() => {
        runInTransaction(db, () => {
          db.prepare("INSERT INTO ledgers (name, currency) VALUES ('TempRollback', 'AUD')").run();
          throw new Error('forced inner failure');
        });
      }, /forced inner failure/);

      // Inner insert was rolled back, outer transaction still healthy!
      const rolledBack = db.prepare("SELECT id FROM ledgers WHERE name = 'TempRollback'").get();
      assert.equal(rolledBack, undefined);

      // Call periods, recurring, and reconciliation mutations inside the active outer transaction
      const generated = periods.listFiscalPeriods(1);
      assert.ok(Array.isArray(generated.periods) && generated.periods.length >= 12);

      const accounts = ledger.listAccounts(1);
      const cash = accounts.find((a) => a.type === 'asset');
      const exp = accounts.find((a) => a.type === 'expense');
      assert.ok(cash && exp);

      const tpl = recurring.createTemplate(
        {
          name: 'Nested Monthly Rent',
          description: 'Monthly office rent',
          frequency: 'monthly',
          nextRunDate: '2026-07-15',
          lines: [
            { accountId: exp.id, debit: '100.00', credit: '0.00' },
            { accountId: cash.id, debit: '0.00', credit: '100.00' },
          ],
        },
        1,
        admin
      );
      assert.ok(tpl?.id);

      const rec = reconciliation.startOrUpdateReconciliation(
        {
          accountId: cash.id,
          statementDate: '2026-07-31',
          statementEndingBalance: '0.00',
        },
        1,
        admin
      );
      assert.ok(rec?.id || rec?.reconciliation?.id);
    });
  } finally {
    db.close();
  }
});
