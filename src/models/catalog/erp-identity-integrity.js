import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/**
 * Read-only integrity inspection for the Catalog ERP/module identity registry.
 *
 * This function deliberately performs SELECTs only. It never repairs, backfills,
 * normalises, or deletes identity data; callers can safely use it for migration
 * preflight and legacy-conflict review.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CANONICAL_MODULE_TYPES = new Set([
  'books', 'leases', 'loans', 'stock', 'payroll', 'treasury',
  'payables', 'receivables', 'tax', 'assets', 'projects', 'investments',
]);

function clean(value) {
  return String(value ?? '').trim();
}

function normalizedPath(value) {
  return clean(value).replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
}

function addFinding(findings, code, severity, message, records, details = {}) {
  findings.push({
    code,
    severity,
    message,
    records: records.map((record) => ({ ...record })),
    ...details,
  });
}

function duplicateGroups(rows, key, normalize = (value) => value) {
  const groups = new Map();
  for (const row of rows) {
    const value = normalize(clean(row[key]));
    if (!value) continue;
    const group = groups.get(value) || [];
    group.push(row);
    groups.set(value, group);
  }
  return [...groups.entries()].filter(([, group]) => group.length > 1);
}

/**
 * @param {import('node:sqlite').DatabaseSync} catalogDb
 * @returns {{ healthy: boolean, checkedAt: string, summary: object, findings: object[] }}
 */
export function inspectCatalogErpIdentityIntegrity(catalogDb) {
  if (!catalogDb || typeof catalogDb.prepare !== 'function') {
    throw new TypeError('A Catalog SQLite database connection is required.');
  }

  const systems = catalogDb.prepare(`
    SELECT id, slug, name, db_filename AS dbFilename,
           erp_guid AS erpGuid, erp_db_filename AS erpDbFilename,
           is_archived AS isArchived
    FROM systems ORDER BY id ASC
  `).all().map((row) => ({
    ...row,
    id: Number(row.id),
    isArchived: Boolean(row.isArchived),
  }));
  const modules = catalogDb.prepare(`
    SELECT id, module_guid AS moduleGuid, erp_guid AS erpGuid,
           module_type AS moduleType, status, db_filename AS dbFilename
    FROM erp_modules ORDER BY id ASC
  `).all().map((row) => ({ ...row, id: Number(row.id) }));

  const findings = [];
  const systemByGuid = new Map();
  for (const system of systems) {
    const guid = clean(system.erpGuid).toLowerCase();
    if (!guid) {
      addFinding(findings, 'SYSTEM_ERP_GUID_MISSING', 'critical',
        'System has no canonical ERP GUID.', [{ systemId: system.id, slug: system.slug, archived: system.isArchived }]);
    } else if (!UUID_PATTERN.test(guid)) {
      addFinding(findings, 'SYSTEM_ERP_GUID_INVALID', 'critical',
        'System ERP GUID is not a canonical UUID.', [{ systemId: system.id, slug: system.slug, archived: system.isArchived }]);
    }
    if (guid) {
      const group = systemByGuid.get(guid) || [];
      group.push(system);
      systemByGuid.set(guid, group);
    }
    if (!clean(system.dbFilename)) {
      addFinding(findings, 'SYSTEM_DATABASE_FILENAME_MISSING', 'high',
        'System has no Books database filename.', [{ systemId: system.id, slug: system.slug }]);
    }
    if (!clean(system.erpDbFilename)) {
      addFinding(findings, 'SYSTEM_ERP_DATABASE_FILENAME_MISSING', 'high',
        'System has no ERP governance database filename.', [{ systemId: system.id, slug: system.slug }]);
    }
  }

  for (const [guid, group] of systemByGuid) {
    if (group.length > 1) {
      addFinding(findings, 'SYSTEM_ERP_GUID_DUPLICATE', 'critical',
        'Multiple system records claim the same ERP GUID.',
        group.map((system) => ({ systemId: system.id, slug: system.slug, archived: system.isArchived })));
    }
  }

  for (const module of modules) {
    const guid = clean(module.moduleGuid).toLowerCase();
    if (!guid) {
      addFinding(findings, 'MODULE_GUID_MISSING', 'critical',
        'Module record has no module GUID.', [{ moduleRecordId: module.id, moduleType: module.moduleType }]);
    } else if (!UUID_PATTERN.test(guid)) {
      addFinding(findings, 'MODULE_GUID_INVALID', 'critical',
        'Module GUID is not a canonical UUID.', [{ moduleRecordId: module.id, moduleType: module.moduleType }]);
    }
    if (!CANONICAL_MODULE_TYPES.has(clean(module.moduleType))) {
      addFinding(findings, 'MODULE_TYPE_INVALID', 'critical',
        'Module record uses a module type outside the canonical module catalogue.',
        [{ moduleRecordId: module.id, moduleType: module.moduleType }]);
    }
    if (!clean(module.erpGuid)) {
      addFinding(findings, 'MODULE_ERP_GUID_MISSING', 'critical',
        'Module record has no owning ERP GUID.', [{ moduleRecordId: module.id, moduleType: module.moduleType }]);
    } else if (!UUID_PATTERN.test(clean(module.erpGuid))) {
      addFinding(findings, 'MODULE_ERP_GUID_INVALID', 'critical',
        'Module owning ERP GUID is not a canonical UUID.',
        [{ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: clean(module.erpGuid) }]);
    } else if (!systemByGuid.has(clean(module.erpGuid).toLowerCase())) {
      addFinding(findings, 'MODULE_ERP_GUID_ORPHAN', 'critical',
        'Module record references no Catalog system ERP GUID.',
        [{ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: clean(module.erpGuid) }]);
    }
  }

  for (const [guid, group] of duplicateGroups(modules, 'moduleGuid', (value) => value.toLowerCase())) {
    addFinding(findings, 'MODULE_GUID_DUPLICATE', 'critical',
      'Multiple module records claim the same module GUID.',
      group.map((module) => ({ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: module.erpGuid })),
      { moduleGuid: guid });
  }

  const moduleTypes = new Map();
  for (const module of modules) {
    const key = `${clean(module.erpGuid).toLowerCase()}\u0000${clean(module.moduleType).toLowerCase()}`;
    const group = moduleTypes.get(key) || [];
    group.push(module);
    moduleTypes.set(key, group);
  }
  for (const group of moduleTypes.values()) {
    if (group.length > 1) {
      addFinding(findings, 'MODULE_TYPE_DUPLICATE_FOR_ERP', 'critical',
        'An ERP identity has multiple records for the same module type.',
        group.map((module) => ({ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: module.erpGuid })));
    }
  }

  const moduleTypesByErp = new Map();
  for (const module of modules) {
    const key = clean(module.erpGuid).toLowerCase();
    const set = moduleTypesByErp.get(key) || new Set();
    set.add(clean(module.moduleType));
    moduleTypesByErp.set(key, set);
  }
  for (const system of systems) {
    const types = moduleTypesByErp.get(clean(system.erpGuid).toLowerCase()) || new Set();
    if (!types.has('books')) {
      addFinding(findings, 'SYSTEM_BOOKS_MODULE_MISSING', 'critical',
        'System has no Books module registry record.',
        [{ systemId: system.id, slug: system.slug, archived: system.isArchived }]);
    }
  }

  const systemPaths = new Map();
  for (const system of systems) {
    const file = normalizedPath(system.dbFilename);
    if (!file) continue;
    const group = systemPaths.get(file) || [];
    group.push(system);
    systemPaths.set(file, group);
    if (file.startsWith('/') || /^[a-z]:\//i.test(file) || file.split('/').includes('..')) {
      addFinding(findings, 'SYSTEM_DATABASE_PATH_UNSAFE', 'critical',
        'System Books database filename is absolute or escapes its managed directory.',
        [{ systemId: system.id, slug: system.slug }], { normalizedPath: file });
    }
  }
  for (const [file, group] of systemPaths) {
    if (group.length > 1) {
      addFinding(findings, 'SYSTEM_DATABASE_PATH_COLLISION', 'critical',
        'Multiple systems resolve to the same Books database filename.',
        group.map((system) => ({ systemId: system.id, slug: system.slug, archived: system.isArchived })),
        { normalizedPath: file });
    }
  }

  const modulePaths = new Map();
  for (const module of modules) {
    const file = normalizedPath(module.dbFilename);
    if (!file) {
      addFinding(findings, 'MODULE_DATABASE_FILENAME_MISSING', 'high',
        'Module has no database filename.',
        [{ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: module.erpGuid }]);
      continue;
    }
    if (file.startsWith('/') || /^[a-z]:\//i.test(file) || file.split('/').includes('..')) {
      addFinding(findings, 'MODULE_DATABASE_PATH_UNSAFE', 'critical',
        'Module database filename is absolute or escapes its managed directory.',
        [{ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: module.erpGuid }],
        { normalizedPath: file });
    }
    const group = modulePaths.get(file) || [];
    group.push(module);
    modulePaths.set(file, group);
  }
  for (const [file, group] of modulePaths) {
    if (group.length > 1) {
      addFinding(findings, 'MODULE_DATABASE_PATH_COLLISION', 'high',
        'Multiple module records resolve to the same database filename.',
        group.map((module) => ({ moduleRecordId: module.id, moduleType: module.moduleType, erpGuid: module.erpGuid })),
        { normalizedPath: file });
    }
  }

  const erpPaths = new Map();
  for (const system of systems) {
    const file = normalizedPath(system.erpDbFilename);
    if (!file) continue;
    if (file.startsWith('/') || /^[a-z]:\//i.test(file) || file.split('/').includes('..')) {
      addFinding(findings, 'ERP_DATABASE_PATH_UNSAFE', 'critical',
        'ERP governance database filename is absolute or escapes its managed directory.',
        [{ systemId: system.id, slug: system.slug }], { normalizedPath: file });
    }
    const group = erpPaths.get(file) || [];
    group.push(system);
    erpPaths.set(file, group);
  }
  for (const [file, group] of erpPaths) {
    if (group.length > 1) {
      addFinding(findings, 'ERP_DATABASE_PATH_COLLISION', 'critical',
        'Multiple systems resolve to the same ERP governance database filename.',
        group.map((system) => ({ systemId: system.id, slug: system.slug, archived: system.isArchived })),
        { normalizedPath: file });
    }
  }

  findings.sort((a, b) => a.code.localeCompare(b.code)
    || JSON.stringify(a.records).localeCompare(JSON.stringify(b.records)));

  const summary = {
    systemsChecked: systems.length,
    modulesChecked: modules.length,
    findingCount: findings.length,
    criticalCount: findings.filter((finding) => finding.severity === 'critical').length,
    highCount: findings.filter((finding) => finding.severity === 'high').length,
  };
  return {
    healthy: findings.length === 0,
    checkedAt: new Date().toISOString(),
    summary,
    findings,
  };
}


/**
 * Inspect an existing Catalog before its writable connection is opened.
 * Current schemas are audited immediately. Recognized legacy Catalog layouts
 * that predate the identity-inspection columns are deferred to the second
 * SELECT-only audit after schema-only upgrades and before any identity writes.
 * Unrecognized, unreadable or conflicted databases fail closed.
 *
 * @returns {object|null} null for first provisioning or a recognized legacy
 * layout requiring schema-only preparation; otherwise the read-only report.
 */
export function inspectExistingCatalogBeforeWritableOpen(catalogDbPath) {
  // Atomically claim first provisioning. A separate existsSync() check leaves
  // a race in which another process can create a database after the check and
  // before the caller opens it writable without inspection.
  try {
    const fd = fs.openSync(catalogDbPath, 'wx', 0o600);
    fs.closeSync(fd);
    return null;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }

  // Refuse symlinks and non-regular objects rather than following an
  // unexpected Catalog path. DATA_DIR is separately required to be trusted.
  const stat = fs.lstatSync(catalogDbPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Existing Catalog path is not a regular file; refusing writable startup.');
  }

  const db = new DatabaseSync(catalogDbPath, { readOnly: true, timeout: 5000 });
  try {
    db.exec('PRAGMA query_only = ON');
    const tables = new Set(db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    ).all().map((row) => row.name));
    const hasRecognizedCatalogMarker = [
      'catalog_settings', 'catalog_users', 'catalog_audit_logs', 'catalog_audit_events',
    ].some((table) => tables.has(table));
    const requiredColumns = {
      systems: ['id', 'slug', 'name', 'db_filename', 'erp_guid', 'erp_db_filename', 'is_archived'],
      erp_modules: ['id', 'module_guid', 'erp_guid', 'module_type', 'status', 'db_filename'],
    };
    for (const [table, columns] of Object.entries(requiredColumns)) {
      if (!tables.has(table)) {
        if (hasRecognizedCatalogMarker) return null;
        throw new Error(
          `Existing Catalog is missing required identity-inspection table "${table}"; refusing writable startup.`
        );
      }
      const available = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
      if (columns.some((column) => !available.has(column))) {
        if (hasRecognizedCatalogMarker) return null;
        throw new Error(
          `Existing Catalog table "${table}" has an unsupported identity-inspection schema; refusing writable startup.`
        );
      }
    }

    const report = inspectCatalogErpIdentityIntegrity(db);
    if (!report.healthy) {
      const summary = JSON.stringify(report.summary);
      const findings = JSON.stringify(report.findings);
      throw new Error(
        `Catalog ERP identity preflight failed; startup mutations are blocked. Summary: ${summary}. Findings: ${findings}`
      );
    }
    return report;
  } finally {
    db.close();
  }
}
