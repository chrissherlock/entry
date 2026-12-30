import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureLeasingSchema } from '../../../apps/leasing/db.js';
import { ensureLoanAppSchema } from '../../../apps/loans/db.js';
import { ensureReceivablesSchema } from '../../../apps/receivables/db.js';
import { ensureLoanAuditSchema } from '../../../src/models/finance/loan-audit-schema.js';
import {
  createDatabase,
  ensureAuthTables,
  ensureBooksCoreSchema,
  hashSetupToken,
  ensurePhase10EnterpriseModulesSchema,
  ensureEnterpriseModuleSchemas,
} from '../../../src/models/ledger/db.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createCatalogAuditEvents } from '../../../src/models/catalog/audit-events.js';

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


function createLegacyAuthDatabase(db, { roleConstraint = true, themeConstraint = true, seedUser = false } = {}) {
  const roleCheck = roleConstraint ? "CHECK (role IN ('admin', 'user'))" : '';
  const themeCheck = themeConstraint ? "CHECK (theme IN ('light', 'dark'))" : '';
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' ${roleCheck},
      theme TEXT NOT NULL DEFAULT 'light' ${themeCheck},
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE system_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      country TEXT NOT NULL DEFAULT 'AU',
      timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
      locale TEXT NOT NULL DEFAULT 'en-US',
      date_format TEXT NOT NULL DEFAULT 'YMD',
      time_format TEXT NOT NULL DEFAULT '24h',
      default_currency TEXT NOT NULL DEFAULT 'AUD',
      first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  if (seedUser) {
    db.prepare(
      'INSERT INTO users (id, username, display_name, password_hash, role, theme) VALUES (1, ?, ?, ?, ?, ?)'
    ).run('legacy.user', 'Legacy User', 'legacy-password-hash', 'admin', 'dark');
  }
}

function createLegacyBooksCoreTables(db) {
  db.exec(`
    CREATE TABLE ledgers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (ledger_id, code)
    );
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE system_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      country TEXT NOT NULL DEFAULT 'AU',
      timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
      locale TEXT NOT NULL DEFAULT 'en-US',
      date_format TEXT NOT NULL DEFAULT 'YMD',
      time_format TEXT NOT NULL DEFAULT '24h',
      default_currency TEXT NOT NULL DEFAULT 'AUD',
      first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      debit_cents INTEGER NOT NULL DEFAULT 0,
      credit_cents INTEGER NOT NULL DEFAULT 0,
      memo TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO ledgers (id, name) VALUES (1, 'Legacy Co');
  `);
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

function authBaseDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE ledgers (id INTEGER PRIMARY KEY);');
  return db;
}

test('auth schema initialisation commits atomically on success', () => {
  const db = authBaseDatabase();
  try {
    ensureAuthTables(db, { skipEnvInitialAdmin: true });
    assert.equal(db.isTransaction, false, 'auth schema setup must commit its own transaction');
    for (const name of ['roles', 'users', 'system_settings', 'sessions', 'audit_logs', 'api_tokens', 'idempotency_keys', 'user_ledger_access', 'user_app_access']) {
      assert.equal(tableExists(db, name), true, `${name} must exist`);
    }
    assert.ok(db.prepare('SELECT COUNT(*) AS c FROM roles').get().c >= 5, 'predefined roles must be seeded');
  } finally {
    db.close();
  }
});

test('auth schema initialisation rolls back roles and partial DDL on mid-batch failure', () => {
  const db = authBaseDatabase();
  try {
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS users');
    assert.throws(() => ensureAuthTables(failingDb, { skipEnvInitialAdmin: true }), /syntax error/i);
    assert.equal(db.isTransaction, false, 'failed auth setup must not leave a transaction open');
    assert.deepEqual(userTables(db), ['ledgers'], 'roles and partial auth DDL must be rolled back');
  } finally {
    db.close();
  }
});

test('auth schema initialisation uses a savepoint inside a caller transaction and preserves caller work on failure', () => {
  const db = authBaseDatabase();
  try {
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    db.prepare('INSERT INTO caller_work (id) VALUES (?)').run(7);

    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS users');
    assert.throws(() => ensureAuthTables(failingDb, { skipEnvInitialAdmin: true }), /syntax error/i);
    assert.equal(db.isTransaction, true, 'caller transaction must remain active');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 7);
    assert.equal(tableExists(db, 'roles'), false);

    ensureAuthTables(db, { skipEnvInitialAdmin: true });
    assert.equal(db.isTransaction, true, 'successful nested auth setup must not commit caller transaction');
    assert.equal(tableExists(db, 'users'), true);

    db.exec('ROLLBACK;');
    assert.deepEqual(userTables(db), ['ledgers']);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

test('Books core schema rollback leaves a published token that restart safely adopts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-books-tx-rollback-'));
  const dbPath = path.join(tmpDir, 'books.db');
  const tokenPath = path.join(tmpDir, '.first-run-setup-token');
  const db = new DatabaseSync(dbPath);
  let recovered;
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS tax_settings');
    assert.throws(
      () => ensureBooksCoreSchema(failingDb, { dbPath, attachmentsDir: path.join(tmpDir, 'attachments'), skipEnvInitialAdmin: true }),
      /syntax error/i,
    );
    assert.equal(db.isTransaction, false, 'failed Books core init must not leave a transaction open');
    assert.deepEqual(userTables(db), [], 'all earlier tables, roles and default ledger must be rolled back');
    assert.equal(fs.existsSync(tokenPath), true, 'file-first publication remains available for restart recovery');
    const publishedToken = fs.readFileSync(tokenPath, 'utf8');
    assert.equal(publishedToken.endsWith('\n'), true);
    if (process.platform !== 'win32') assert.equal(fs.statSync(tokenPath).mode & 0o077, 0);
    db.close();

    recovered = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    const hash = recovered.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    assert.equal(hash, hashSetupToken(publishedToken.slice(0, -1)));
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), publishedToken);
  } finally {
    try { db.close(); } catch { /* already closed after the failed schema transaction */ }
    recovered?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Books core schema nests cleanly inside a caller transaction savepoint', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    db.prepare('INSERT INTO caller_work (id) VALUES (?)').run(99);

    const failingDb = failAfterSchemaDdl(db, 'CREATE TABLE IF NOT EXISTS tax_settings');
    assert.throws(
      () => ensureBooksCoreSchema(failingDb, { dbPath: ':memory:', skipEnvInitialAdmin: true }),
      /syntax error/i,
    );
    assert.equal(db.isTransaction, true, 'caller transaction must stay open after savepoint rollback');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 99);
    assert.deepEqual(userTables(db), ['caller_work']);

    ensureBooksCoreSchema(db, { dbPath: ':memory:', skipEnvInitialAdmin: true });
    assert.equal(db.isTransaction, true, 'nested Books schema init must not commit caller transaction');
    assert.equal(tableExists(db, 'tax_settings'), true);
    assert.equal(tableExists(db, 'currencies'), true);
    assert.equal(tableExists(db, 'loan_facilities'), true);
    assert.equal(tableExists(db, 'novated_leases'), true);

    db.exec('ROLLBACK;');
    assert.deepEqual(userTables(db), []);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

test('createDatabase creates a fresh on-disk DB and supports idempotent repeated initialisation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-books-fresh-repeat-'));
  const dbPath = path.join(tmpDir, 'books.db');
  try {
    const db1 = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    try {
      assert.equal(db1.isTransaction, false);
      assert.equal(db1.prepare('PRAGMA user_version').get().user_version, 10);
      assert.equal(fs.existsSync(path.join(tmpDir, '.first-run-setup-token')), true);
      const ledger = db1.prepare('SELECT id, name FROM ledgers').get();
      assert.equal(ledger.name, 'Default');
      assert.throws(
        () => db1.prepare("INSERT INTO ledgers (name, currency) VALUES ('Secondary Entity', 'USD')").run(),
        /Ledger currency must match the Bookkeeping System functional currency anchor/
      );
      db1.prepare("INSERT INTO ledgers (name, currency) VALUES ('Secondary Entity', 'AUD')").run();
    } finally {
      db1.close();
    }

    // Re-opening the same DB must be idempotent and preserve existing rows
    const db2 = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    try {
      assert.equal(db2.isTransaction, false);
      assert.equal(db2.prepare('PRAGMA user_version').get().user_version, 10);
      const ledgers = db2.prepare('SELECT name, currency FROM ledgers ORDER BY id ASC').all();
      assert.deepEqual(
        ledgers.map((l) => ({ name: l.name, currency: l.currency })),
        [
          { name: 'Default', currency: 'AUD' },
          { name: 'Secondary Entity', currency: 'AUD' },
        ],
      );
    } finally {
      db2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createDatabase upgrades a legacy pre-column Books database losslessly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-books-legacy-upgrade-'));
  const dbPath = path.join(tmpDir, 'legacy-books.db');
  try {
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.exec(`
        CREATE TABLE ledgers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
          is_system INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (ledger_id, code)
        );
        CREATE TABLE users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
          theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE system_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          country TEXT NOT NULL DEFAULT 'AU',
          timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
          locale TEXT NOT NULL DEFAULT 'en-AU',
          date_format TEXT NOT NULL DEFAULT 'DMY',
          time_format TEXT NOT NULL DEFAULT '24h',
          default_currency TEXT NOT NULL DEFAULT 'AUD',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE journal_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
          entry_date TEXT NOT NULL,
          description TEXT NOT NULL,
          entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE journal_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
          account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
          debit_cents INTEGER NOT NULL DEFAULT 0,
          credit_cents INTEGER NOT NULL DEFAULT 0,
          memo TEXT NOT NULL DEFAULT ''
        );

        INSERT INTO ledgers (id, name) VALUES (1, 'Legacy Co');
        INSERT INTO accounts (id, ledger_id, code, name, type) VALUES (1, 1, '1000', 'Cash at Bank', 'asset');
        INSERT INTO accounts (id, ledger_id, code, name, type) VALUES (2, 1, '4000', 'Sales Revenue', 'income');
        INSERT INTO users (id, username, display_name, password_hash, role, theme) VALUES (1, 'legacyadmin', 'Legacy Admin', 'hash-placeholder', 'admin', 'dark');
        INSERT INTO system_settings (id, country, timezone) VALUES (1, 'AU', 'Australia/Sydney');
        INSERT INTO journal_entries (id, ledger_id, entry_date, description, entry_type) VALUES (1, 1, '2025-07-01', 'Legacy Sale', 'standard');
        INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (1, 1, 10000, 0, 'Cash in');
        INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (1, 2, 0, 10000, 'Revenue');
      `);
    } finally {
      legacy.close();
    }

    const upgraded = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    try {
      assert.equal(upgraded.isTransaction, false);
      assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 10);
      assert.equal(upgraded.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);

      const ledgerCols = new Set(upgraded.prepare('PRAGMA table_info(ledgers)').all().map((c) => c.name));
      assert.equal(ledgerCols.has('is_archived'), true);

      const accountCols = new Set(upgraded.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name));
      for (const col of ['subtype', 'is_contra', 'normal_balance', 'cash_flow_bucket', 'is_non_cash', 'is_active']) {
        assert.equal(accountCols.has(col), true, `accounts.${col} must be added on legacy upgrade`);
      }

      const jlCols = new Set(upgraded.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
      for (const col of ['department_id', 'is_reconciled', 'reconciliation_id', 'tax_code_id', 'merchant_name', 'net_amount_cents', 'tax_amount_cents', 'tx_currency']) {
        assert.equal(jlCols.has(col), true, `journal_lines.${col} must be added on legacy upgrade`);
      }

      const userCols = new Set(upgraded.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      assert.equal(userCols.has('all_systems_access'), true);
      assert.equal(userCols.has('all_apps_access'), true);

      // Verify existing data survived and legacy CHECK constraints were lifted
      assert.equal(upgraded.prepare('SELECT name FROM ledgers WHERE id = 1').get().name, 'Legacy Co');
      assert.equal(upgraded.prepare('SELECT COUNT(*) AS c FROM journal_lines WHERE entry_id = 1').get().c, 2);
      upgraded.prepare("UPDATE users SET theme = 'auto' WHERE id = 1").run();
      assert.equal(upgraded.prepare('SELECT theme FROM users WHERE id = 1').get().theme, 'auto');
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createCatalog upgrades legacy catalog schema losslessly and prepared audit-events preserves hash chain', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-legacy-upgrade-'));
  const catalogPath = path.join(tmpDir, 'catalog.db');
  try {
    const legacy = new DatabaseSync(catalogPath);
    try {
      legacy.exec(`
        CREATE TABLE catalog_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          country TEXT NOT NULL DEFAULT 'AU',
          timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
          locale TEXT NOT NULL DEFAULT 'en-AU',
          date_format TEXT NOT NULL DEFAULT 'DMY',
          time_format TEXT NOT NULL DEFAULT '24h',
          default_currency TEXT NOT NULL DEFAULT 'AUD',
          first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE systems (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          db_filename TEXT NOT NULL UNIQUE,
          attachments_dirname TEXT NOT NULL,
          currency TEXT NOT NULL DEFAULT 'AUD',
          accounting_method TEXT NOT NULL DEFAULT 'accrual',
          fiscal_year_start TEXT NOT NULL DEFAULT '',
          fiscal_year_end TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          is_archived INTEGER NOT NULL DEFAULT 0,
          is_tutorial INTEGER NOT NULL DEFAULT 0,
          erp_guid TEXT NOT NULL DEFAULT '',
          erp_db_filename TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE erp_modules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          module_guid TEXT NOT NULL UNIQUE,
          erp_guid TEXT NOT NULL,
          module_type TEXT NOT NULL,
          display_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          db_filename TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO systems (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename)
        VALUES ('legacy-sys', 'Legacy System', 'legacy-sys.db', 'legacy-sys-attachments',
                '11111111-1111-4111-8111-111111111111', 'erps/11111111-1111-4111-8111-111111111111/erp.db');
        INSERT INTO erp_modules
          (module_guid, erp_guid, module_type, display_name, status, db_filename)
        VALUES
          ('00000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'books', 'Books', 'active', 'legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'leases', 'Leases', 'active', 'apps/leasing/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'loans', 'Loans', 'active', 'apps/loans/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'stock', 'Stock', 'active', 'apps/stock/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'payroll', 'Payroll', 'active', 'apps/payroll/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'treasury', 'Treasury', 'active', 'apps/treasury/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000007', '11111111-1111-4111-8111-111111111111', 'payables', 'Payables', 'active', 'apps/payables/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000008', '11111111-1111-4111-8111-111111111111', 'receivables', 'Receivables', 'active', 'apps/receivables/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000009', '11111111-1111-4111-8111-111111111111', 'tax', 'Tax', 'active', 'apps/tax/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000010', '11111111-1111-4111-8111-111111111111', 'assets', 'Assets', 'active', 'apps/assets/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000011', '11111111-1111-4111-8111-111111111111', 'projects', 'Projects', 'active', 'apps/projects/legacy-sys.db'),
          ('00000000-0000-4000-8000-000000000012', '11111111-1111-4111-8111-111111111111', 'investments', 'Investments', 'active', 'apps/investments/legacy-sys.db');
      `);
    } finally {
      legacy.close();
    }

    const catalog = createCatalog(tmpDir, { skipAutoSeed: true, disableTraceStore: true });
    try {
      const upgradedSys = catalog.getSystemBySlug('legacy-sys');
      assert.ok(upgradedSys, 'existing legacy system row must survive catalog upgrade');
      assert.ok(upgradedSys.erpGuid, 'erp_guid must be backfilled');
      assert.equal(upgradedSys.pathGenerationId, '', 'legacy systems remain unbound until reviewed import is authorised');
      const legacyModules = catalog.listErpModules(upgradedSys.erpGuid);
      assert.equal(legacyModules.length, 12, 'all 12 module definitions must be registered');
      assert.ok(legacyModules.every((module) => module.pathGenerationId === ''), 'legacy module identities remain unbound');
      assert.equal(
        legacyModules.find((module) => module.moduleType === 'leases').dbFilename,
        'apps/leasing/legacy-sys.db',
        'new legacy backfill metadata must use the actual system slug rather than default.db',
      );
      assert.throws(
        () => catalog.createSystem({ name: 'Must Wait For Legacy Import' }, 'admin'),
        (error) => error.code === 'LEGACY_PATH_DISPOSITION_REQUIRED',
        'new path allocation must fail closed while legacy identities are unbound',
      );
    } finally {
      await catalog.closeAll();
    }

    // Verify prepared statements in createCatalogAuditEvents preserve append-only hash chain across repeated calls
    const auditDb = new DatabaseSync(':memory:');
    try {
      const auditEvents = createCatalogAuditEvents(auditDb);
      const first = auditEvents.record({ actor: 'admin', action: 'catalog.test.one', outcome: 'success', details: { step: 1 } });
      const second = auditEvents.record({ actor: 'admin', action: 'catalog.test.two', outcome: 'denied', reasonCode: 'FORBIDDEN', details: { secret: 'hide-me' } });
      assert.notEqual(first.eventHash, second.eventHash);
      assert.deepEqual(auditEvents.verify(), { valid: true, eventCount: 2, headHash: second.eventHash });
      const listed = auditEvents.list({ limit: 10 });
      assert.equal(listed.events[0].details.secret, '[REDACTED]');
    } finally {
      auditDb.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auth schema preflights legacy role/theme rebuilds then commits bootstrap transactionally', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createLegacyAuthDatabase(db, { roleConstraint: true, themeConstraint: true, seedUser: true });
    db.exec('PRAGMA foreign_keys = ON;');

    ensureAuthTables(db, { skipEnvInitialAdmin: true });

    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('SELECT display_name FROM users WHERE id = 1').get().display_name, 'Legacy User');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM system_settings').get().count, 1);
    db.prepare("UPDATE users SET role = 'bookkeeper', theme = 'auto' WHERE id = 1").run();
    assert.deepEqual(
      db.prepare('PRAGMA foreign_key_check').all(),
      [],
      'legacy users rebuild must preserve valid foreign-key relationships',
    );
  } finally {
    db.close();
  }
});

test('auth schema preflights a theme-only legacy users rebuild before transactional bootstrap', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createLegacyAuthDatabase(db, { roleConstraint: false, themeConstraint: true, seedUser: true });
    db.exec('PRAGMA foreign_keys = ON;');

    ensureAuthTables(db, { skipEnvInitialAdmin: true });

    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    db.prepare("UPDATE users SET theme = 'auto' WHERE id = 1").run();
    assert.equal(db.prepare('SELECT theme FROM users WHERE id = 1').get().theme, 'auto');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('legacy Books core preflight does not commit administrator/settings bootstrap before the main transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createLegacyBooksCoreTables(db);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`
      CREATE TRIGGER fail_legacy_settings_insert
      BEFORE INSERT ON system_settings
      BEGIN
        SELECT RAISE(ABORT, 'injected legacy settings insert failure');
      END;
    `);

    assert.throws(
      () => ensureBooksCoreSchema(db, {
        dbPath: ':memory:',
        attachmentsDir: path.join(os.tmpdir(), 'entry-707-attachments'),
        initialAdmin: {
          username: 'legacy.bootstrap.admin',
          password: 'StrongPassword#2026!',
          givenName: 'Legacy',
          familyName: 'Bootstrap',
        },
      }),
      /injected legacy settings insert failure/,
    );

    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0,
      'initial administrator insert must roll back with settings initialization');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM system_settings').get().count, 0,
      'system settings row must roll back with administrator insertion');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
    assert.doesNotMatch(usersSql, /CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'user'\s*\)\s*\)/i,
      'the independent legacy schema rebuild remains committed and restartable');
  } finally {
    db.close();
  }
});

test('legacy setup-token hash failure rolls back bootstrap state and restart adopts the published file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-707-token-recovery-'));
  const dbPath = path.join(tmpDir, 'legacy-books.db');
  const tokenPath = path.join(tmpDir, '.first-run-setup-token');
  let db = new DatabaseSync(dbPath);
  let restarted;
  try {
    createLegacyAuthDatabase(db, { roleConstraint: true, themeConstraint: true });
    db.exec(`
      CREATE TRIGGER fail_legacy_setup_token_hash
      BEFORE UPDATE OF first_run_setup_token_hash ON system_settings
      WHEN NEW.first_run_setup_token_hash != ''
      BEGIN
        SELECT RAISE(ABORT, 'injected legacy setup-token hash failure');
      END;
    `);

    assert.throws(
      () => ensureAuthTables(db, { dbPath, skipEnvInitialAdmin: true }),
      /injected legacy setup-token hash failure/,
    );
    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM system_settings').get().count, 0,
      'settings row and token hash must roll back together');
    assert.equal(fs.existsSync(tokenPath), true,
      'file-first token publication remains available for restart recovery');
    const publishedToken = fs.readFileSync(tokenPath, 'utf8').trim();
    assert.ok(publishedToken.length >= 32);

    db.close();
    db = null;
    restarted = new DatabaseSync(dbPath);
    restarted.exec('DROP TRIGGER fail_legacy_setup_token_hash;');
    ensureAuthTables(restarted, { dbPath, skipEnvInitialAdmin: true });

    const hash = restarted.prepare(
      'SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1'
    ).get().hash;
    assert.equal(hash, hashSetupToken(publishedToken));
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), `${publishedToken}\n`);
    assert.equal(restarted.isTransaction, false);
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    restarted?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auth schema rejects a legacy users rebuild inside a caller transaction before mutation', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createLegacyAuthDatabase(db, { roleConstraint: true, themeConstraint: true });
    db.exec('BEGIN;');
    db.exec('CREATE TABLE caller_work (id INTEGER PRIMARY KEY);');
    db.prepare('INSERT INTO caller_work (id) VALUES (7)').run();

    assert.throws(
      () => ensureAuthTables(db, { skipEnvInitialAdmin: true }),
      /must complete before the auth\/bootstrap transaction begins/,
    );
    assert.equal(db.isTransaction, true);
    assert.equal(tableExists(db, 'roles'), false, 'legacy preflight must fail before schema mutation');
    assert.equal(db.prepare('SELECT id FROM caller_work').get().id, 7);
    db.exec('ROLLBACK;');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK;');
    db.close();
  }
});

