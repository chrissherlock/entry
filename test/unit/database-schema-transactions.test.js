import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureLeasingSchema } from '../../apps/leasing/db.js';
import { ensureLoanAppSchema } from '../../apps/loans/db.js';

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
