import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureLeasingSchema } from '../../../apps/leasing/db.js';
import { ensureLoanAppSchema } from '../../../apps/loans/db.js';
import { ensureReceivablesSchema } from '../../../apps/receivables/db.js';
import { ensureLoanAuditSchema } from '../../../src/models/finance/loan-audit-schema.js';
import { ensurePhase10EnterpriseModulesSchema, ensureEnterpriseModuleSchemas } from '../../../src/models/ledger/db.js';

const schemaInitialisers = [
  {
    name: 'leasing',
    ensure: ensureLeasingSchema,
    failureMarker: 'CREATE TABLE IF NOT EXISTS lease_contracts',
    expectedTable: 'lease_contracts',
  },
  {
    name: 'loans',
    ensure: ensureLoanAppSchema,
    failureMarker: 'CREATE TABLE IF NOT EXISTS loan_migrations',
    expectedTable: 'loan_migrations',
  },
  {
    name: 'Receivables',
    ensure: ensureReceivablesSchema,
    failureMarker: 'CREATE TABLE IF NOT EXISTS ar_operational_audit',
    expectedTable: 'ar_customers',
    assertForeignKeys: true,
  },
  {
    name: 'loan audit',
    ensure: ensureLoanAuditSchema,
    failureMarker: 'CREATE TABLE IF NOT EXISTS loan_facilities',
    expectedTable: 'loan_facilities',
  },
];

function tableExists(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
  ).get(name));
}

function userTables(db) {
  return db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all().map((row) => row.name);
}

// Let the real SQLite connection execute the schema statements, then append
// invalid SQL to the same exec call. This forces a genuine mid-batch SQLite
// error after earlier DDL has run, so the test verifies rollback rather than
// merely testing an exception thrown before schema application begins.
function failAfterSchemaDdl(db, failureMarker) {
  return new Proxy(db, {
    get(target, property) {
      if (property === 'exec') {
        return (sql) => {
          if (sql.includes(failureMarker)) {
            return target.exec(`${sql}\nCREATE TABL injected_schema_failure;`);
          }
          return target.exec(sql);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

for (const schema of schemaInitialisers) {
  test(`${schema.name} schema initialisation commits on success`, () => {
    const db = new DatabaseSync(':memory:');
    try {
      schema.ensure(db);
      assert.equal(db.isTransaction, false, 'initialisation must finish its own transaction');
      assert.equal(tableExists(db, schema.expectedTable), true);
      if (schema.assertForeignKeys) {
        assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      }
    } finally {
      db.close();
    }
  });

  test(`${schema.name} schema initialisation rolls back partial DDL on failure`, () => {
    const db = new DatabaseSync(':memory:');
    try {
      const failingDb = failAfterSchemaDdl(db, schema.failureMarker);
      assert.throws(() => schema.ensure(failingDb), /syntax error/i);
      assert.equal(db.isTransaction, false, 'failed initialisation must not leave a transaction open');
      assert.deepEqual(userTables(db), [], 'all DDL from the failed initialisation must be rolled back');
    } finally {
      db.close();
    }
  });

  test(`${schema.name} schema initialisation uses a savepoint inside a caller transaction`, () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('BEGIN;');
      db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
      schema.ensure(db);

      assert.equal(db.isTransaction, true, 'schema initialisation must not commit the caller transaction');
      assert.equal(tableExists(db, schema.expectedTable), true);

      db.exec('ROLLBACK;');
      assert.equal(db.isTransaction, false);
      assert.equal(tableExists(db, schema.expectedTable), false, 'caller rollback must undo schema DDL');
      assert.equal(tableExists(db, 'caller_work'), false, 'caller rollback must undo caller work too');
    } finally {
      db.close();
    }
  });

  test(`${schema.name} schema failure rolls back only its savepoint and preserves caller work`, () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('BEGIN;');
      db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
      db.prepare('INSERT INTO caller_work (id) VALUES (?)').run(42);

      const failingDb = failAfterSchemaDdl(db, schema.failureMarker);
      assert.throws(() => schema.ensure(failingDb), /syntax error/i);

      assert.equal(db.isTransaction, true, 'the caller transaction must remain active');
      assert.equal(
        db.prepare('SELECT id FROM caller_work').get().id,
        42,
        'work performed before the savepoint must survive schema failure',
      );
      assert.equal(tableExists(db, schema.expectedTable), false);

      db.exec('COMMIT;');
      assert.equal(db.isTransaction, false);
      assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 42);
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK;');
      db.close();
    }
  });
}

function phase10BaseDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ledgers (id INTEGER PRIMARY KEY);
    CREATE TABLE journal_entries (id INTEGER PRIMARY KEY);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY);
    CREATE TABLE bill_payments (id INTEGER PRIMARY KEY);
    CREATE TABLE credit_memos (id INTEGER PRIMARY KEY);
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    CREATE TABLE accounts (id INTEGER PRIMARY KEY);
  `);
  return db;
}

const phase10BaseTables = [
  'accounts', 'bill_payments', 'credit_memos', 'journal_entries',
  'ledgers', 'purchase_orders', 'users',
];

test('Phase 10 enterprise schema initialisation commits on success', () => {
  const db = phase10BaseDatabase();
  try {
    ensurePhase10EnterpriseModulesSchema(db);
    assert.equal(db.isTransaction, false, 'initialisation must finish its own transaction');
    for (const name of ['approval_requests', 'inventory_items', 'inventory_movements', 'payroll_runs', 'payroll_lines']) {
      assert.equal(tableExists(db, name), true, `${name} must be created`);
    }
  } finally {
    db.close();
  }
});

test('Phase 10 enterprise schema initialisation rolls back partial DDL on failure', () => {
  const db = phase10BaseDatabase();
  try {
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS approval_requests');
    assert.throws(() => ensurePhase10EnterpriseModulesSchema(failingDb), /syntax error/i);
    assert.equal(db.isTransaction, false, 'failed initialisation must not leave a transaction open');
    assert.deepEqual(userTables(db).sort(), phase10BaseTables);
    assert.equal(db.prepare('PRAGMA table_info(ledgers)').all().some((column) => column.name === 'approval_enabled'), false);
  } finally {
    db.close();
  }
});

test('Phase 10 enterprise schema initialisation uses a savepoint inside a caller transaction', () => {
  const db = phase10BaseDatabase();
  try {
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    ensurePhase10EnterpriseModulesSchema(db);
    assert.equal(db.isTransaction, true, 'schema initialisation must not commit the caller transaction');
    assert.equal(tableExists(db, 'approval_requests'), true);
    db.exec('ROLLBACK;');
    assert.equal(db.isTransaction, false);
    assert.deepEqual(userTables(db).sort(), phase10BaseTables);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

test('Phase 10 schema failure rolls back only its savepoint and preserves caller work', () => {
  const db = phase10BaseDatabase();
  try {
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    db.prepare('INSERT INTO caller_work (id) VALUES (?)').run(42);
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS approval_requests');
    assert.throws(() => ensurePhase10EnterpriseModulesSchema(failingDb), /syntax error/i);
    assert.equal(db.isTransaction, true, 'the caller transaction must remain active');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 42);
    assert.equal(tableExists(db, 'approval_requests'), false);
    assert.equal(db.prepare('PRAGMA table_info(ledgers)').all().some((column) => column.name === 'approval_enabled'), false);
    db.exec('COMMIT;');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 42);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

function enterpriseSchemaBaseDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ledgers (id INTEGER PRIMARY KEY);
    CREATE TABLE accounts (id INTEGER PRIMARY KEY);
    CREATE TABLE journal_entries (id INTEGER PRIMARY KEY);
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    CREATE TABLE journal_lines (id INTEGER PRIMARY KEY);
    CREATE TABLE departments (id INTEGER PRIMARY KEY);
  `);
  return db;
}

const enterpriseSchemaBaseTables = [
  'accounts', 'departments', 'journal_entries', 'journal_lines', 'ledgers', 'users',
];

test('enterprise module schemas commit together on success', () => {
  const db = enterpriseSchemaBaseDatabase();
  try {
    ensureEnterpriseModuleSchemas(db);
    assert.equal(db.isTransaction, false, 'schema group must finish its transaction');
    for (const name of ['fixed_assets', 'contacts', 'invoices', 'approval_requests', 'inventory_items', 'payroll_runs']) {
      assert.equal(tableExists(db, name), true, `${name} must be created`);
    }
    assert.equal(db.prepare('PRAGMA table_info(journal_lines)').all().some((column) => column.name === 'contact_id'), true);
  } finally {
    db.close();
  }
});

test('enterprise module schema failure rolls back earlier phases in the group', () => {
  const db = enterpriseSchemaBaseDatabase();
  try {
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS contacts');
    assert.throws(() => ensureEnterpriseModuleSchemas(failingDb), /syntax error/i);
    assert.equal(db.isTransaction, false, 'failed schema group must not leave a transaction open');
    assert.deepEqual(userTables(db).sort(), enterpriseSchemaBaseTables);
  } finally {
    db.close();
  }
});

test('enterprise module schemas preserve a caller transaction on success', () => {
  const db = enterpriseSchemaBaseDatabase();
  try {
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    ensureEnterpriseModuleSchemas(db);
    assert.equal(db.isTransaction, true, 'schema group must not commit the caller transaction');
    assert.equal(tableExists(db, 'approval_requests'), true);
    db.exec('ROLLBACK;');
    assert.deepEqual(userTables(db).sort(), enterpriseSchemaBaseTables);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

test('enterprise module schema failure rolls back its savepoint and preserves caller work', () => {
  const db = enterpriseSchemaBaseDatabase();
  try {
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    db.prepare('INSERT INTO caller_work (id) VALUES (?)').run(42);
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS contacts');
    assert.throws(() => ensureEnterpriseModuleSchemas(failingDb), /syntax error/i);
    assert.equal(db.isTransaction, true, 'caller transaction must remain active');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 42);
    assert.deepEqual(userTables(db).sort(), [...enterpriseSchemaBaseTables, 'caller_work'].sort());
    db.exec('COMMIT;');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 42);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});
