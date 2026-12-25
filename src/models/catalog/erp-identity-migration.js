import {
  CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES,
  createCatalogIdentityRegistryTablesV1,
  installCatalogIdentityRegistryGuardsV1,
} from './erp-identity-schema.js';
import { inspectCatalogErpIdentityIntegrity } from './erp-identity-integrity.js';

const MIGRATION_VERSION = 1;
const MIGRATION_NAME = 'catalog-erp-module-identity-registry-v1';
const REGISTRY_TABLES = ['catalog_erp_identities', 'catalog_module_identities'];
const REQUIRED_GUARDS = [
  'trg_catalog_erp_identity_insert_once',
  'trg_catalog_module_identity_insert_once',
  'trg_catalog_erp_identity_no_delete',
  'trg_catalog_erp_identity_immutable',
  'trg_catalog_erp_identity_lifecycle',
  'trg_catalog_erp_identity_tombstone_modules',
  'trg_catalog_module_identity_no_delete',
  'trg_catalog_module_identity_immutable',
  'trg_catalog_module_identity_lifecycle',
  'trg_catalog_module_identity_retire_operational_first',
  'trg_catalog_system_identity_insert',
  'trg_catalog_system_identity_update',
  'trg_catalog_module_identity_insert',
  'trg_catalog_module_identity_update',
];

function quoteIdentifier(value) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function tableNames(db) {
  return new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all().map((row) => row.name));
}

function tableRowCounts(db) {
  const tables = [...tableNames(db)].filter((name) => !name.startsWith('sqlite_')).sort();
  return Object.fromEntries(tables.map((table) => [
    table,
    Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get().count),
  ]));
}

function readForeignKeyDependencies(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((row) => row.name);
  const dependencies = [];
  for (const table of tables) {
    const rows = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`).all();
    for (const row of rows) {
      if (row.table === 'systems' || row.table === 'erp_modules') {
        dependencies.push({
          childTable: table,
          parentTable: row.table,
          from: row.from,
          to: row.to,
          onDelete: row.on_delete,
          onUpdate: row.on_update,
        });
      }
    }
  }
  return dependencies;
}

function hasUniqueIndex(db, table, columns, collations = []) {
  const indexes = db.prepare(`PRAGMA index_list(${quoteIdentifier(table)})`).all();
  return indexes.some((index) => {
    if (Number(index.unique) !== 1) return false;
    const parts = db.prepare(`PRAGMA index_xinfo(${quoteIdentifier(index.name)})`).all()
      .filter((row) => Number(row.key) === 1)
      .sort((a, b) => Number(a.seqno) - Number(b.seqno));
    if (parts.length !== columns.length
      || !parts.every((part, position) => part.name === columns[position])) return false;
    return collations.every((collation, position) =>
      !collation || String(parts[position]?.coll || '').toLowerCase() === collation.toLowerCase()
    );
  });
}

function hasForeignKey(db, table, parent, fromColumns, toColumns) {
  const rows = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`).all()
    .filter((row) => row.table === parent)
    .sort((a, b) => a.seq - b.seq);
  const from = rows.map((row) => row.from);
  const to = rows.map((row) => row.to);
  const constraintIds = new Set(rows.map((row) => Number(row.id)));
  return from.length === fromColumns.length
    && constraintIds.size === 1
    && from.every((column, index) => column === fromColumns[index])
    && to.every((column, index) => column === toColumns[index])
    && rows.every((row) => row.on_delete === 'RESTRICT' && row.on_update === 'RESTRICT');
}

function verifyApplied(db) {
  const names = tableNames(db);
  if (!REGISTRY_TABLES.every((name) => names.has(name)) ||
      !names.has('catalog_identity_schema_migrations')) {
    throw new Error('Catalog identity schema marker exists without its complete registry tables.');
  }
  const marker = db.prepare(
    'SELECT version, name FROM catalog_identity_schema_migrations WHERE version = ?'
  ).get(MIGRATION_VERSION);
  if (!marker || marker.name !== MIGRATION_NAME) {
    throw new Error('Catalog identity schema marker is missing or incompatible.');
  }
  if (!hasForeignKey(db, 'catalog_module_identities', 'catalog_erp_identities', ['erp_guid'], ['erp_guid'])) {
    throw new Error('Catalog identity migration marker exists but module-to-ERP identity foreign key is missing or incompatible.');
  }
  if (!hasUniqueIndex(db, 'catalog_erp_identities', ['erp_guid'], ['nocase'])) {
    throw new Error('Catalog ERP identity GUID uniqueness/collation is missing or incompatible.');
  }
  if (!hasUniqueIndex(db, 'catalog_module_identities', ['module_guid'], ['nocase'])
    || !hasUniqueIndex(db, 'catalog_module_identities', ['erp_guid', 'module_type'], ['nocase', 'binary'])
    || !hasUniqueIndex(db, 'catalog_module_identities', ['module_guid', 'erp_guid', 'module_type'], ['nocase', 'nocase', 'binary'])) {
    throw new Error('Catalog module identity uniqueness constraints are missing or incompatible.');
  }
  const moduleIdentitySql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'catalog_module_identities'"
  ).get()?.sql || '';
  if (!CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES.every((value) => moduleIdentitySql.includes(`'${value}'`))
    || !moduleIdentitySql.includes("'ACTIVE'")
    || !moduleIdentitySql.includes("'TOMBSTONED'")
    || !moduleIdentitySql.includes("lifecycle_state = 'ACTIVE' AND tombstoned_at IS NULL")
    || !moduleIdentitySql.includes("lifecycle_state = 'TOMBSTONED' AND tombstoned_at IS NOT NULL")) {
    throw new Error('Catalog module identity canonical module/lifecycle CHECK constraints are missing or incompatible.');
  }
  const erpIdentitySql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'catalog_erp_identities'"
  ).get()?.sql || '';
  if (!erpIdentitySql.includes("'ACTIVE'")
    || !erpIdentitySql.includes("'TOMBSTONED'")
    || !erpIdentitySql.includes("lifecycle_state = 'ACTIVE' AND tombstoned_at IS NULL")
    || !erpIdentitySql.includes("lifecycle_state = 'TOMBSTONED' AND tombstoned_at IS NOT NULL")) {
    throw new Error('Catalog ERP identity lifecycle CHECK constraints are missing or incompatible.');
  }
  if (!hasForeignKey(db, 'systems', 'catalog_erp_identities', ['erp_guid'], ['erp_guid'])) {
    throw new Error('Catalog identity migration marker exists but systems.erp_guid foreign key is missing or incompatible.');
  }
  if (!hasForeignKey(
    db,
    'erp_modules',
    'catalog_module_identities',
    ['module_guid', 'erp_guid', 'module_type'],
    ['module_guid', 'erp_guid', 'module_type'],
  )) {
    throw new Error('Catalog identity migration marker exists but erp_modules composite foreign key is missing or incompatible.');
  }
  const triggers = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger'"
  ).all().map((row) => row.name));
  const missingGuards = REQUIRED_GUARDS.filter((name) => !triggers.has(name));
  if (missingGuards.length) {
    throw new Error(`Catalog identity migration is missing required guards: ${missingGuards.join(', ')}`);
  }
  const systems = Number(db.prepare('SELECT COUNT(*) AS count FROM systems').get().count);
  const modules = Number(db.prepare('SELECT COUNT(*) AS count FROM erp_modules').get().count);
  const erpIdentities = Number(db.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count);
  const moduleIdentities = Number(db.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count);
  if (systems > erpIdentities || modules > moduleIdentities) {
    throw new Error('Catalog operational system/module rows outnumber their permanent identity records.');
  }
  const systemIdentityIndex = db.prepare(
    "PRAGMA index_list('systems')"
  ).all().find((row) => row.name === 'idx_systems_erp_guid_unique');
  if (!systemIdentityIndex || Number(systemIdentityIndex.unique) !== 1) {
    throw new Error('Catalog systems ERP GUID uniqueness index is missing or non-unique.');
  }
  const mismatchedSystems = Number(db.prepare(`
    SELECT COUNT(*) AS count
    FROM systems system
    LEFT JOIN catalog_erp_identities identity
      ON identity.erp_guid = system.erp_guid
    WHERE identity.erp_guid IS NULL OR identity.lifecycle_state <> 'ACTIVE'
  `).get().count);
  const mismatchedModules = Number(db.prepare(`
    SELECT COUNT(*) AS count
    FROM erp_modules module
    LEFT JOIN catalog_module_identities identity
      ON identity.module_guid = module.module_guid
     AND identity.erp_guid = module.erp_guid
     AND identity.module_type = module.module_type
    WHERE identity.module_guid IS NULL OR identity.lifecycle_state <> 'ACTIVE'
  `).get().count);
  if (mismatchedSystems || mismatchedModules) {
    throw new Error('Catalog operational rows do not exactly match active permanent identity records.');
  }
  const integrityResults = db.prepare('PRAGMA integrity_check').all()
    .map((row) => Object.values(row)[0]);
  if (integrityResults.length !== 1 || integrityResults[0] !== 'ok') {
    throw new Error(`Catalog identity migration integrity_check failed: ${JSON.stringify(integrityResults)}`);
  }
  const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
  if (fkViolations.length) {
    throw new Error(`Catalog identity migration has foreign-key violations: ${JSON.stringify(fkViolations)}`);
  }
  return { systems, modules, erpIdentities, moduleIdentities, integrity: 'ok' };
}

function addForeignKeyToCreateTableSql(sql, tableName, replacementName, foreignKeyClause) {
  const prefix = new RegExp(
    '^(\\s*CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?)(?:"' + tableName +
      '"|\\x60' + tableName + '\\x60|\\[' + tableName + '\\]|' + tableName + ')(\\s*\\()',
    'i',
  );
  if (!prefix.test(sql)) {
    throw new Error(`Cannot safely rebuild ${tableName}: unsupported CREATE TABLE SQL.`);
  }
  const renamed = sql.replace(prefix, `$1${replacementName}$2`);
  const close = renamed.lastIndexOf(')');
  if (close < 0) throw new Error(`Cannot safely rebuild ${tableName}: closing table delimiter is missing.`);
  return renamed.slice(0, close) + ',\n  ' + foreignKeyClause + '\n' + renamed.slice(close);
}

function readSequence(db, tableName, createSql) {
  if (!/AUTOINCREMENT/i.test(createSql)) return null;
  const row = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(tableName);
  return row ? Number(row.seq) : 0;
}

function restoreSequence(db, tableName, savedSequence) {
  if (savedSequence === null) return;
  const current = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(tableName);
  const next = Math.max(savedSequence, current ? Number(current.seq) : 0);
  if (current) {
    db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(next, tableName);
  } else if (savedSequence > 0) {
    db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tableName, next);
  }
}

function rebuildOperationalTableWithForeignKey(db, tableName, foreignKeyClause) {
  const temporaryName = `__entry_identity_v1_${tableName}`;
  if (tableNames(db).has(temporaryName)) {
    throw new Error(`Catalog identity migration found an unexpected temporary table: ${temporaryName}`);
  }
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(tableName);
  if (!table?.sql) throw new Error(`Catalog identity migration cannot find the ${tableName} table definition.`);

  const columns = db.prepare(`PRAGMA table_xinfo(${quoteIdentifier(tableName)})`).all()
    .filter((column) => Number(column.hidden || 0) === 0)
    .map((column) => column.name);
  if (!columns.length) throw new Error(`Catalog identity migration cannot inspect ${tableName} columns.`);

  const objects = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY CASE type WHEN 'index' THEN 0 ELSE 1 END, name"
  ).all(tableName);
  const sequence = readSequence(db, tableName, table.sql);
  let newSql = addForeignKeyToCreateTableSql(table.sql, tableName, temporaryName, foreignKeyClause);
  if (tableName === 'erp_modules') {
    newSql = expandCanonicalModuleTypeCheck(newSql);
  }
  db.exec(newSql);

  const columnList = columns.map(quoteIdentifier).join(', ');
  db.exec(`INSERT INTO ${quoteIdentifier(temporaryName)} (${columnList}) SELECT ${columnList} FROM ${quoteIdentifier(tableName)}`);
  db.exec(`DROP TABLE ${quoteIdentifier(tableName)}`);
  db.exec(`ALTER TABLE ${quoteIdentifier(temporaryName)} RENAME TO ${quoteIdentifier(tableName)}`);

  for (const object of objects) db.exec(object.sql);
  restoreSequence(db, tableName, sequence);
}

function expandCanonicalModuleTypeCheck(sql) {
  const moduleTypeSql = CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES.map((value) => `'${value}'`).join(', ');
  const columnCheck = /module_type\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*module_type\s+IN\s*\([^)]*\)\s*\)/i;
  const canonical = `module_type TEXT NOT NULL CHECK (module_type IN (${moduleTypeSql}))`;
  if (columnCheck.test(sql)) return sql.replace(columnCheck, canonical);
  return appendTableConstraint(sql, `CHECK (module_type IN (${moduleTypeSql}))`);
}

function appendTableConstraint(sql, clause) {
  const close = sql.lastIndexOf(')');
  if (close < 0) throw new Error('Cannot safely update Catalog table definition: closing delimiter is missing.');
  return sql.slice(0, close) + ',\n  ' + clause + '\n' + sql.slice(close);
}

function renameCreateTableSql(sql, tableName, replacementName) {
  const prefix = new RegExp(
    '^(\\s*CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?)(?:"' + tableName +
      '"|\\x60' + tableName + '\\x60|\\[' + tableName + '\\]|' + tableName + ')(\\s*\\()',
    'i',
  );
  if (!prefix.test(sql)) throw new Error(`Cannot safely rebuild ${tableName}: unsupported CREATE TABLE SQL.`);
  return sql.replace(prefix, `$1${replacementName}$2`);
}

/**
 * Preserve the legacy module-table compatibility upgrade after identity schema
 * v1 is installed. The upgrade expands the canonical CHECK without dropping
 * path-generation columns, identity FKs, explicit indexes or triggers.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureCatalogErpModulesCompatibilityV1(db) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('A Catalog SQLite database connection is required.');
  if (!db.isTransaction) {
    throw new Error('Catalog erp_modules compatibility rebuild must run inside the Catalog schema transaction.');
  }
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'erp_modules'"
  ).get();
  if (!table?.sql) return false;

  const names = tableNames(db);
  const hasAnyIdentityObject = REGISTRY_TABLES.some((name) => names.has(name))
    || names.has('catalog_identity_schema_migrations');
  let identityInstalled = false;
  let moduleFkPresent = false;
  if (hasAnyIdentityObject) {
    if (!REGISTRY_TABLES.every((name) => names.has(name)) || !names.has('catalog_identity_schema_migrations')) {
      throw new Error('Catalog contains partial ERP identity schema state; refusing compatibility rebuild.');
    }
    const marker = db.prepare(
      'SELECT version, name FROM catalog_identity_schema_migrations WHERE version = ?'
    ).get(MIGRATION_VERSION);
    if (!marker || marker.name !== MIGRATION_NAME) {
      throw new Error('Catalog ERP identity migration marker is missing or incompatible.');
    }
    if (!hasForeignKey(db, 'systems', 'catalog_erp_identities', ['erp_guid'], ['erp_guid'])) {
      throw new Error('Catalog ERP identity schema is missing the systems ERP identity foreign key.');
    }
    const systemIndex = db.prepare("PRAGMA index_list('systems')").all()
      .find((row) => row.name === 'idx_systems_erp_guid_unique' && Number(row.unique) === 1);
    if (!systemIndex) throw new Error('Catalog ERP identity schema is missing unique systems ERP GUID enforcement.');
    moduleFkPresent = hasForeignKey(
      db,
      'erp_modules',
      'catalog_module_identities',
      ['module_guid', 'erp_guid', 'module_type'],
      ['module_guid', 'erp_guid', 'module_type'],
    );
    identityInstalled = true;
  }

  const hasModuleFk = db.prepare("PRAGMA foreign_key_list('erp_modules')").all()
    .some((row) => row.table === 'catalog_module_identities');
  if (hasModuleFk && !identityInstalled) {
    throw new Error('Catalog erp_modules has an identity foreign key without a complete identity registry.');
  }
  if (identityInstalled && hasModuleFk && !moduleFkPresent) {
    throw new Error('Catalog erp_modules has an incompatible identity foreign key.');
  }

  const hasCanonicalCheck = /CHECK\s*\(\s*module_type\s+IN\s*\([^)]*\)\s*\)/i.test(table.sql)
    && CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES.every((value) => table.sql.includes("'" + value + "'"));
  if (hasCanonicalCheck && (!identityInstalled || moduleFkPresent)) return false;

  const dependants = readForeignKeyDependencies(db)
    .filter((dependency) => dependency.parentTable === 'erp_modules');
  if (dependants.length) {
    throw new Error(`Catalog erp_modules compatibility rebuild has dependent tables and needs a dedicated rebuild: ${JSON.stringify(dependants)}`);
  }

  const temporaryName = '__entry_catalog_erp_modules_compat';
  if (names.has(temporaryName)) throw new Error('Catalog has an unexpected erp_modules compatibility temporary table.');
  const columns = db.prepare('PRAGMA table_xinfo("erp_modules")').all()
    .filter((column) => Number(column.hidden || 0) === 0)
    .map((column) => column.name);
  if (!columns.length) throw new Error('Catalog erp_modules columns cannot be inspected.');
  const objects = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'erp_modules' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY CASE type WHEN 'index' THEN 0 ELSE 1 END, name"
  ).all();
  const sequence = readSequence(db, 'erp_modules', table.sql);
  const dependentRegistryGuard = identityInstalled
    ? db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_catalog_module_identity_retire_operational_first'").get()
    : null;
  if (identityInstalled && !dependentRegistryGuard?.sql) {
    throw new Error('Catalog identity schema is missing the module-retirement guard required for a safe compatibility rebuild.');
  }

  let newSql = renameCreateTableSql(table.sql, 'erp_modules', temporaryName);
  newSql = expandCanonicalModuleTypeCheck(newSql);
  if (identityInstalled && !moduleFkPresent) {
    newSql = appendTableConstraint(
      newSql,
      'FOREIGN KEY (module_guid, erp_guid, module_type) REFERENCES catalog_module_identities(module_guid, erp_guid, module_type) ON DELETE RESTRICT ON UPDATE RESTRICT',
    );
  }
  db.exec(newSql);
  const columnList = columns.map(quoteIdentifier).join(', ');
  db.exec(`INSERT INTO ${quoteIdentifier(temporaryName)} (${columnList}) SELECT ${columnList} FROM erp_modules`);
  if (dependentRegistryGuard?.sql) {
    db.exec('DROP TRIGGER trg_catalog_module_identity_retire_operational_first');
  }
  db.exec('DROP TABLE erp_modules');
  db.exec(`ALTER TABLE ${quoteIdentifier(temporaryName)} RENAME TO erp_modules`);
  for (const object of objects) db.exec(object.sql);
  if (dependentRegistryGuard?.sql) db.exec(dependentRegistryGuard.sql);
  restoreSequence(db, 'erp_modules', sequence);
  return true;
}

/**
 * Verify that an installed migration marker is backed by the full schema.
 * Returns false when no identity migration has been applied.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function assertCatalogIdentitySchemaV1(db) {
  const names = tableNames(db);
  const hasAny = REGISTRY_TABLES.some((name) => names.has(name))
    || names.has('catalog_identity_schema_migrations');
  if (!hasAny) return false;
  return verifyApplied(db);
}

function readBackfillRows(db) {
  const systems = db.prepare(
    'SELECT id, erp_guid, created_at, is_archived FROM systems ORDER BY id'
  ).all();
  const modules = db.prepare(
    'SELECT module_guid, erp_guid, module_type, created_at FROM erp_modules ORDER BY id'
  ).all();
  const invalid = [];
  for (const row of systems) {
    if (typeof row.created_at !== 'string' || !row.created_at.trim()) {
      invalid.push({ kind: 'system', id: Number(row.id), code: 'SYSTEM_CREATED_AT_MISSING' });
    }
  }
  for (const row of modules) {
    if (typeof row.created_at !== 'string' || !row.created_at.trim()) {
      invalid.push({ kind: 'module', moduleGuid: row.module_guid, code: 'MODULE_CREATED_AT_MISSING' });
    }
    if (!CATALOG_IDENTITY_SCHEMA_V1_MODULE_TYPES.includes(row.module_type)) {
      invalid.push({ kind: 'module', moduleGuid: row.module_guid, code: 'MODULE_TYPE_NOT_CANONICAL' });
    }
  }
  if (invalid.length) {
    throw new Error(`Catalog identity backfill cannot preserve required source metadata: ${JSON.stringify(invalid)}`);
  }
  return { systems, modules };
}

/**
 * Produce a read-only migration plan. No DDL, DML, journal-mode changes or
 * filesystem operations are performed.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function planCatalogErpIdentityMigrationV1(db) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('A Catalog SQLite database connection is required.');
  const names = tableNames(db);
  const hasRegistry = REGISTRY_TABLES.some((name) => names.has(name));
  const hasMarker = names.has('catalog_identity_schema_migrations');
  if (hasRegistry || hasMarker) {
    if (!REGISTRY_TABLES.every((name) => names.has(name)) || !hasMarker) {
      throw new Error('Catalog identity migration found partial registry state without a complete schema marker.');
    }
    return {
      healthy: true,
      alreadyApplied: true,
      verification: verifyApplied(db),
      dependencies: readForeignKeyDependencies(db),
    };
  }

  const report = inspectCatalogErpIdentityIntegrity(db);
  const { systems, modules } = readBackfillRows(db);
  const dependencies = readForeignKeyDependencies(db);
  const beforeRowCounts = tableRowCounts(db);
  const expectedAfterRowCounts = {
    ...beforeRowCounts,
    catalog_erp_identities: systems.length,
    catalog_module_identities: modules.length,
    catalog_identity_schema_migrations: 1,
  };
  return {
    healthy: report.healthy,
    alreadyApplied: false,
    report,
    counts: {
      systems: systems.length,
      archivedSystems: systems.filter((row) => Number(row.is_archived || 0) === 1).length,
      modules: modules.length,
      erpIdentitiesToInsert: systems.length,
      moduleIdentitiesToInsert: modules.length,
    },
    dependencies,
    beforeRowCounts,
    expectedAfterRowCounts,
    plannedSchemaChanges: {
      createTables: [...REGISTRY_TABLES, 'catalog_identity_schema_migrations'],
      rebuildTables: ['systems', 'erp_modules'],
      createIndexes: ['idx_catalog_module_identities_erp', 'idx_systems_erp_guid_unique'],
      createTriggers: [...REQUIRED_GUARDS],
    },
    plannedForeignKeys: [
      { table: 'systems', from: ['erp_guid'], parent: 'catalog_erp_identities', to: ['erp_guid'], onDelete: 'RESTRICT', onUpdate: 'RESTRICT' },
      { table: 'erp_modules', from: ['module_guid', 'erp_guid', 'module_type'], parent: 'catalog_module_identities', to: ['module_guid', 'erp_guid', 'module_type'], onDelete: 'RESTRICT', onUpdate: 'RESTRICT' },
    ],
  };
}

/**
 * Apply schema-v1 registry backfill and operational FK rebuild atomically.
 * Requires an idle connection with foreign-key enforcement enabled. This is
 * never called by createCatalog(); an explicit migration runner owns backup,
 * operator approval and target selection.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{now?:string}} options
 */
export function applyCatalogErpIdentityMigrationV1(db, { now = new Date().toISOString(), expectedDataVersion = null } = {}) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('A Catalog SQLite database connection is required.');
  if (db.isTransaction) throw new Error('Catalog identity migration requires an idle SQLite connection.');
  const fkState = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (fkState !== 1) throw new Error('Catalog identity migration requires PRAGMA foreign_keys = ON before it begins.');

  const initialPlan = planCatalogErpIdentityMigrationV1(db);
  if (initialPlan.alreadyApplied) return initialPlan;
  if (!initialPlan.healthy) {
    throw new Error(`Catalog identity migration preflight has conflicts; no changes were applied. Summary: ${JSON.stringify(initialPlan.report.summary)}. Findings: ${JSON.stringify(initialPlan.report.findings)}`);
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    if (expectedDataVersion !== null) {
      const currentDataVersion = Number(db.prepare('PRAGMA data_version').get().data_version);
      if (currentDataVersion !== Number(expectedDataVersion)) {
        throw new Error(
          'Catalog changed after the verified backup was created; refusing to migrate a database state not covered by that backup. Stop all Catalog writers, create a fresh backup and retry.'
        );
      }
    }
    const lockedPlan = planCatalogErpIdentityMigrationV1(db);
    if (lockedPlan.alreadyApplied) {
      db.exec('COMMIT');
      return lockedPlan;
    }
    if (!lockedPlan.healthy) {
      throw new Error(`Catalog identity migration preflight changed before apply. Summary: ${JSON.stringify(lockedPlan.report.summary)}. Findings: ${JSON.stringify(lockedPlan.report.findings)}`);
    }

    const { systems, modules } = readBackfillRows(db);
    createCatalogIdentityRegistryTablesV1(db);

    const insertErp = db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, ?, 'ACTIVE', NULL, ?)
    `);
    for (const row of systems) {
      insertErp.run(row.erp_guid, row.created_at, Number(row.id));
    }

    const insertModule = db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES (?, ?, ?, ?, 'ACTIVE', NULL)
    `);
    for (const row of modules) {
      insertModule.run(row.module_guid, row.erp_guid, row.module_type, row.created_at);
    }

    rebuildOperationalTableWithForeignKey(
      db,
      'systems',
      'FOREIGN KEY (erp_guid) REFERENCES catalog_erp_identities(erp_guid) ON DELETE RESTRICT ON UPDATE RESTRICT',
    );
    rebuildOperationalTableWithForeignKey(
      db,
      'erp_modules',
      'FOREIGN KEY (module_guid, erp_guid, module_type) REFERENCES catalog_module_identities(module_guid, erp_guid, module_type) ON DELETE RESTRICT ON UPDATE RESTRICT',
    );
    db.exec('CREATE UNIQUE INDEX idx_systems_erp_guid_unique ON systems(erp_guid COLLATE NOCASE)');

    installCatalogIdentityRegistryGuardsV1(db);
    db.prepare(
      'INSERT INTO catalog_identity_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
    ).run(MIGRATION_VERSION, MIGRATION_NAME, now);

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
    if (fkViolations.length) {
      throw new Error(`Catalog identity migration foreign_key_check failed: ${JSON.stringify(fkViolations)}`);
    }
    const verification = verifyApplied(db);
    db.exec('COMMIT');
    db.exec('PRAGMA foreign_keys = ON');
    return {
      healthy: true,
      alreadyApplied: false,
      applied: true,
      verification,
      dependencies: readForeignKeyDependencies(db),
    };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    const currentFkState = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
    if (currentFkState !== 1) db.exec('PRAGMA foreign_keys = ON');
  }
}
