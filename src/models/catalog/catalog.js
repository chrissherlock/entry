/**
 * Multi-database catalog management, catalog admin authentication, system
 * lifecycle and cloning, DEV/TEST/PROD pipelines, signed change packages,
 * promotion workflows, and PKZIP backup/restore archives.
 */

import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createCatalogAuditEvents } from './audit-events.js';
import { createErpIdentityRepairService } from './erp-identity-repair.js';
import { ensureCatalogPathClaimsSchema } from './path-claims-schema.js';
import { createCatalogPathReservations, ensureCatalogPathReservationApiSchema } from './path-reservations.js';
import { createImmutableRestorePlan } from './restore-plan.js';
import { createAndVerifyRestoreRecoverySnapshot, restoreRestoreRecoverySnapshot } from './restore-recovery.js';
import { createCatalogRestoreOperationJournal, ensureCatalogRestoreOperationJournalSchema } from './restore-operation-journal.js';
import { createRestoreStagePlan, writeRestoreStagePayloads, verifyRestoreStageInventory } from './restore-stage.js';
import { createCatalogLegacyPathPlanner, ensureCatalogPathLegacySchema } from './legacy-path-claims.js';
import { ensureCatalogPathProvisioningSchema } from './path-provisioning.js';
import { ensureCatalogDeletionIntentSchema } from './deletion-intent-schema.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import {
  createDatabase,
  DEFAULT_ACCOUNTING_METHOD,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_CURRENCY,
  DEFAULT_LEDGER_NAME,
  generateSetupToken,
  hashSetupToken,
  inferDefaultAccountTaxonomy,
  OPENING_EQUITY_CODE,
  resolveInitialAdminFromEnv,
  resolveBooksSystemCurrency,
  rebindBooksSystemCurrencyAnchor,
  verifySetupTokenHash,
} from '../ledger/db.js';
import {
  validatePasswordPolicy,
  isDevelopmentWeakPasswordMode,
  getEffectiveMinPasswordLength,
} from '../auth/password-policy.js';
import { seedModuleControlAccounts } from '../ledger/control-accounts.js';
import { seedDefaultPostingRulesForModules } from '../accounting/posting-rule-presets.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createLedger, LedgerError } from '../ledger/ledger.js';
import {
  createAuth,
  hashToken,
  SESSION_TTL_MS,
  validateCountry,
  validateCurrencyCode,
  validateDateFormat,
  validateLocale,
  validateTimeFormat,
  validateTimezone,
} from '../auth/auth.js';
import { createAuditLog } from '../auth/audit.js';
import { createReports } from '../finance/reports.js';
import { createReconciliation } from '../ledger/reconciliation.js';
import { createBudgets } from '../finance/budgets.js';
import { createRecurring } from '../ledger/recurring.js';
import { createPeriods } from '../ledger/periods.js';
import { createAssets } from '../operations/assets.js';
import { createPayables } from '../operations/payables.js';
import { createReceivables } from '../operations/receivables.js';
import { createApprovals } from '../operations/approvals.js';
import { createTaxEngine } from '../finance/tax.js';
import { createFx } from '../finance/fx.js';
import { createNovatedLease } from '../finance/novated-lease.js';
import { createTutorial } from '../tutorials/tutorial.js';
import { createAccountingCommands } from '../accounting/commands.js';
import { createIntegrationIdentities } from '../integrations/identities.js';
import { createOutbox } from '../integrations/outbox.js';
import { createIntegrationObservability } from '../integrations/observability.js';
import { createModuleRegistry } from '../integrations/modules.js';
import { createDimensions } from '../accounting/dimensions.js';
import {
  createErpStore,
  ERP_MODULE_LABELS,
  ERP_MODULE_TYPES,
  openErpDatabase,
  reserveNewErpDatabase,
} from '../erp/erp-db.js';
import { getSchemaVersion } from '../shared/migrations.js';
import { CANONICAL_MODULE_REGISTRY, resolveCanonicalModuleId } from '../shared/module-registry.js';
import { createTraceStore } from '../diagnostics/trace-store.js';
import { resolveTraceConfig } from '../diagnostics/trace-config.js';
import {
  APP_VERSION,
  ARCHIVE_FORMAT_VERSION,
  MODULE_MANIFESTS,
} from '../shared/compatibility.js';
import { openLoanDatabase } from '../../../apps/loans/db.js';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { openTreasuryDatabase } from '../../../apps/treasury/db.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { openTaxDatabase } from '../../../apps/tax/db.js';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { openProjectsDatabase } from '../../../apps/projects/db.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { deidentifySystemDatabase, invalidateExternalIntegrationState } from './deidentify.js';
import { inspectCatalogErpIdentityIntegrity, inspectExistingCatalogBeforeWritableOpen } from './erp-identity-integrity.js';
import { assertCatalogIdentitySchemaV1, ensureCatalogErpModulesCompatibilityV1 } from './erp-identity-migration.js';
import { assertSafeZipEntry } from '../../security/file-hardening.js';
import { resolveCatalogStoragePath } from '../../security/catalog-paths.js';
import {
  applyConfigPackage,
  computePackageIntegrity,
  diffConfigPackage,
  extractConfigSnapshot,
  verifyPackageIntegrity,
} from './change-packages.js';

export const VALID_ENVIRONMENTS = new Set(['prod', 'test', 'dev']);

// One administrator all-tutorials request is deliberately bounded. This is a
// conservative transaction/resource ceiling, not a measured capacity claim.
const MAX_TUTORIAL_RESET_BATCH_SIZE = 16;

function assertTutorialResetBatchSize(count) {
  if (count > MAX_TUTORIAL_RESET_BATCH_SIZE) {
    throw new LedgerError(
      `Tutorial reset selected ${count} systems; the maximum is ${MAX_TUTORIAL_RESET_BATCH_SIZE}. No systems were changed. Reset systems individually.`,
      400,
      'TUTORIAL_RESET_BATCH_TOO_LARGE'
    );
  }
}

export function normalizeEnvironment(env) {
  const clean = String(env || 'prod').trim().toLowerCase();
  if (!VALID_ENVIRONMENTS.has(clean)) {
    throw new LedgerError('Environment must be "prod", "test", or "dev".', 400);
  }
  return clean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', '..', 'data');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const dosTime =
    (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2);
  return { dosDate, dosTime };
}

/**
 * Builds a standard PKZIP 2.0 archive Buffer in pure Node.js (zero external dependencies).
 * Each entry: { name: string, data: Buffer } (trailing '/' in name creates a directory entry).
 */
export function createZipBuffer(entries) {
  const { dosDate, dosTime } = dosDateTime();
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const isDir = entry.name.endsWith('/');
    const useDeflate = !isDir && rawData.length > 0;
    const compData = useDeflate ? zlib.deflateRawSync(rawData) : rawData;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compData.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra length

    localChunks.push(localHeader, nameBuf, compData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compData.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number
    centralHeader.writeUInt16LE(0, 36); // Internal attrs
    centralHeader.writeUInt32LE(isDir ? 0x10 : 0, 38); // External attrs
    centralHeader.writeUInt32LE(offset, 42); // Local header offset

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compData.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Central dir disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

/**
 * Pure-Node PKZIP 2.0 archive parser (zero external dependencies).
 * Validates EOCD, Central Directory, Local File Headers, and CRC-32 checksums.
 * Returns Map<normalizedPath, Buffer> of file entries (directories omitted).
 */
function restorePipelineDebug(phase, details = {}) {
  if (process.env.ENTRY_RESTORE_DEBUG !== '1') return;
  const memory = process.memoryUsage();
  process.stderr.write('[restore-pipeline] ' + JSON.stringify({
    phase,
    rssMiB: Math.round(memory.rss / 1024 / 1024),
    heapUsedMiB: Math.round(memory.heapUsed / 1024 / 1024),
    externalMiB: Math.round(memory.external / 1024 / 1024),
    arrayBuffersMiB: Math.round(memory.arrayBuffers / 1024 / 1024),
    ...details,
  }) + '\\n');
}

export function parseZipBuffer(buf, { maxTotalBytes = 250 * 1024 * 1024, maxEntries = 10000 } = {}) {
  restorePipelineDebug('zip:parse-start', { inputBytes: buf?.length });
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new LedgerError('Invalid or empty .zip backup file.', 400);
  }
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new LedgerError('Uploaded file is not a valid PKZIP (.zip) archive.', 400);
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const centralSize = buf.readUInt32LE(eocdOffset + 12);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);
  if (entryCount > maxEntries) {
    throw new LedgerError(`Backup archive contains too many files (${entryCount}).`, 400);
  }
  if (centralOffset + centralSize > eocdOffset) {
    throw new LedgerError('Corrupt .zip archive (central directory out of bounds).', 400);
  }

  const files = new Map();
  let cursor = centralOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new LedgerError('Corrupt .zip archive (invalid central directory header).', 400);
    }
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const rawName = buf
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/') || rawName.startsWith('__MACOSX/')) continue;

    const { normalizedName } = assertSafeZipEntry(
      {
        name: rawName,
        uncompressedSize: uncompSize,
        compressedSize: compSize,
        entryCount: i + 1,
        totalUncompressedBytes: totalUncompressed,
      },
      { maxEntries, maxTotalUncompressedBytes: maxTotalBytes }
    );
    const normalized = path.posix.normalize(normalizedName);

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new LedgerError('Corrupt .zip archive (invalid local file header).', 400);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new LedgerError('Corrupt .zip archive (truncated file data).', 400);
    }

    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new LedgerError('Backup archive exceeds the maximum allowed uncompressed size.', 413);
    }

    const compSlice = buf.subarray(dataStart, dataEnd);
    let fileData;
    if (method === 0) {
      fileData = Buffer.from(compSlice);
    } else if (method === 8) {
      try {
        fileData = zlib.inflateRawSync(compSlice);
      } catch {
        throw new LedgerError(`Corrupt compressed entry "${normalized}" in .zip archive.`, 400);
      }
    } else {
      throw new LedgerError(`Unsupported ZIP compression method (${method}) for "${normalized}".`, 400);
    }

    if (crc32(fileData) !== expectedCrc) {
      throw new LedgerError(`Checksum mismatch for "${normalized}" — backup archive may be corrupted.`, 400);
    }

    files.set(normalized, fileData);
    restorePipelineDebug('zip:entry-decoded', { entry: normalized, compressedBytes: compSize, uncompressedBytes: fileData.length, entryCount: files.size });
  }

  restorePipelineDebug('zip:parse-end', { entryCount: files.size, totalUncompressedBytes: totalUncompressed });
  return files;
}

/**
 * Create a SQLite snapshot under an opaque, generated temporary basename.
 * Caller-provided labels and persisted Catalog fields must never shape this path.
 */
export function snapshotSqliteToBuffer(dbOrPath) {
  const tmpFile = path.join(os.tmpdir(), `entry-backup-${crypto.randomUUID()}.db`);
  let tempDb = null;
  try {
    const safePath = tmpFile.replace(/'/g, "''");
    if (typeof dbOrPath === 'string') {
      tempDb = new DatabaseSync(dbOrPath);
      tempDb.exec(`VACUUM INTO '${safePath}';`);
    } else {
      dbOrPath.exec(`VACUUM INTO '${safePath}';`);
    }
    return fs.readFileSync(tmpFile);
  } finally {
    if (tempDb) {
      try {
        tempDb.close();
      } catch {
        // ignore
      }
    }
    fs.rmSync(tmpFile, { force: true });
  }
}

function collectDirectoryEntries(dirPath, zipPrefix) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  const items = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const item of items) {
    const full = path.join(dirPath, item.name);
    const entryName = `${zipPrefix}/${item.name}`;
    if (item.isDirectory()) {
      out.push(...collectDirectoryEntries(full, entryName));
    } else if (item.isFile()) {
      out.push({ name: entryName, data: fs.readFileSync(full) });
    }
  }
  return out;
}

export function slugifySystemName(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'system';
}

export function buildSystemContext(db, { taxOptions = {} } = {}) {
  const ledger = createLedger(db);
  const reports = createReports(db, ledger);
  const reconciliation = createReconciliation(db, ledger);
  const budgets = createBudgets(db, ledger);
  const recurring = createRecurring(db, ledger);
  const periods = createPeriods(db, ledger);
  const assets = createAssets(db, ledger);
  const payables = createPayables(db, ledger);
  const receivables = createReceivables(db, ledger, payables);
  const approvals = createApprovals(db, ledger, payables, receivables);
  const tax = createTaxEngine(db, ledger, taxOptions);
  const fx = createFx(db, ledger);
  const novatedLease = createNovatedLease(db, ledger);
  const auth = createAuth(db);
  const audit = createAuditLog(db);
  const tutorial = createTutorial(db, ledger, auth);
  const outbox = createOutbox(db, { ledger, audit });
  const accountingCommands = createAccountingCommands(db, {
    ledger,
    receivables,
    payables,
    tax,
    audit,
    outbox,
  });
  const integrationIdentities = createIntegrationIdentities(db, { auth });
  const integrationObservability = createIntegrationObservability(db, { ledger });
  const moduleRegistry = createModuleRegistry(db, { ledger, audit });
  const dimensions = createDimensions(db, { ledger });
  return {
    db,
    ledger,
    reports,
    reconciliation,
    budgets,
    recurring,
    periods,
    assets,
    payables,
    receivables,
    approvals,
    tax,
    fx,
    novatedLease,
    auth,
    audit,
    tutorial,
    outbox,
    accountingCommands,
    integrationIdentities,
    integrationObservability,
    moduleRegistry,
    dimensions,
  };
}

export function createCatalog(dataDir = DEFAULT_DATA_DIR, options = {}) {
  const hasStorageTrustAuditor = typeof options.storageTrustAuditor?.auditTargets === 'function';
  if (options.requireStorageTrust === true && !hasStorageTrustAuditor) {
    throw new Error('Catalog storage trust is required but no storage trust auditor was supplied.');
  }
  const nodeEnvironment = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
  if (nodeEnvironment === 'production'
    && (options.requireStorageTrust !== true || !hasStorageTrustAuditor)) {
    throw new Error('Production Catalog creation requires a storage trust auditor and mandatory trust enforcement.');
  }
  const taxOptions = options.taxOptions && typeof options.taxOptions === 'object' ? options.taxOptions : {};
  const resolvedDataDir = path.resolve(dataDir);
  let factoryRootManifest = null;
  if (options.requireStorageTrust === true) {
    let dataDirStat;
    try {
      dataDirStat = fs.lstatSync(resolvedDataDir);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error('Mandatory Catalog storage trust requires DATA_DIR to be verified and created before createCatalog().');
      }
      throw error;
    }
    if (dataDirStat.isSymbolicLink() || !dataDirStat.isDirectory()) {
      throw new Error('Mandatory Catalog storage trust requires an existing, non-symlink DATA_DIR directory.');
    }
  } else {
    // Non-production direct factory callers still create private Catalog storage.
    process.umask(process.umask() | 0o077);
    fs.mkdirSync(resolvedDataDir, { recursive: true });
  }
  const canonicalDataDir = fs.realpathSync(resolvedDataDir);
  if (options.requireStorageTrust === true
    && options.storageTrustAuditor.dataDir !== canonicalDataDir) {
    throw new Error('Mandatory Catalog storage trust auditor must be bound to the exact canonical DATA_DIR.');
  }
  if (options.requireStorageTrust === true) {
    factoryRootManifest = options.storageTrustAuditor.auditTargets([canonicalDataDir]);
    if (!hasCompleteStorageTrustManifest([canonicalDataDir], [], factoryRootManifest)) {
      throw new Error('A complete DATA_DIR trust manifest is required before createCatalog() can create or open Catalog storage.');
    }
  }
  if (options.requireStorageTrust === true) {
    // Keep every runtime-created Catalog path private even when createCatalog()
    // is called outside the normal process entrypoint.
    process.umask(process.umask() | 0o077);
  }
  const catalogStoragePath = (relativePath, label) =>
    resolveCatalogStoragePath(canonicalDataDir, relativePath, label);
  const catalogDatabasePath = (relativePath, label) => {
    const databasePath = catalogStoragePath(relativePath, label);
    catalogStoragePath(`${relativePath}-wal`, `${label} WAL sidecar`);
    catalogStoragePath(`${relativePath}-shm`, `${label} SHM sidecar`);
    catalogStoragePath(`${relativePath}-journal`, `${label} journal sidecar`);
    return databasePath;
  };
  const systemsDir = catalogStoragePath('systems', 'Catalog systems directory');
  const backupsDir = catalogStoragePath('backups', 'Catalog backups directory');
  const catalogDbPath = catalogDatabasePath('catalog.db', 'Catalog database path');
  catalogStoragePath('.first-run-setup-token', 'First-run setup token path');
  const factoryVerifiedDirectories = factoryRootManifest
    ? new Set(factoryRootManifest.manifest
      .filter((entry) => entry.objectType === 'directory')
      .map((entry) => entry.path))
    : null;
  const factoryCreatedDirectories = [];
  ensureNewCatalogDirectory(systemsDir, factoryVerifiedDirectories, factoryCreatedDirectories);
  ensureNewCatalogDirectory(backupsDir, factoryVerifiedDirectories, factoryCreatedDirectories);

  // Current Catalog schemas pass a SELECT-only identity audit before writable
  // open. Recognized legacy layouts defer only until schema-only preparation
  // has added the inspector's columns; a second audit below runs before any
  // ERP/module GUID backfill or identity insertion. First provisioning is
  // separately claimed with exclusive file creation.
  inspectExistingCatalogBeforeWritableOpen(catalogDbPath);

  let traceStore = null;
  const traceStoreFactory = typeof options.traceStoreFactory === 'function'
    ? options.traceStoreFactory
    : createTraceStore;
  const traceConfig = resolveTraceConfig(options.traceConfig);
  const catalogDb = new DatabaseSync(catalogDbPath);
  catalogDb.exec('PRAGMA foreign_keys = ON;');
  catalogDb.exec('PRAGMA busy_timeout = 5000;');
  catalogDb.exec('PRAGMA journal_mode = WAL;');

  function ensureSystemErpRegistration(sysRow, { pathGenerationId, moduleGuidsByType } = {}) {
    if (!sysRow || !sysRow.id) return;
    const erpGuid = String(sysRow.erp_guid || sysRow.erpGuid || '').trim().toLowerCase();
    const erpDbFilename = String(sysRow.erp_db_filename || sysRow.erpDbFilename || '').trim();
    const slug = String(sysRow.slug || '').trim();
    if (!pathGenerationId || !erpGuid || !erpDbFilename || !slug || !moduleGuidsByType) {
      throw new LedgerError('ERP/module registration requires a complete path-generation identity.', 409);
    }
    catalogDb.prepare(
      'UPDATE systems SET erp_guid = ?, erp_db_filename = ?, path_generation_id = ? WHERE id = ?'
    ).run(erpGuid, erpDbFilename, pathGenerationId, sysRow.id);

    let enabledSet;
    try {
      const parsed = JSON.parse(sysRow.enabled_modules_json || sysRow.enabledModulesJson || '["leases","loans","stock","payroll"]');
      enabledSet = new Set(Array.isArray(parsed) ? parsed : ['leases', 'loans', 'stock', 'payroll']);
    } catch {
      enabledSet = new Set(['leases', 'loans', 'stock', 'payroll']);
    }

    const existingMods = new Map(
      catalogDb.prepare(
        'SELECT module_guid AS moduleGuid, module_type AS moduleType, path_generation_id AS pathGenerationId FROM erp_modules WHERE erp_guid = ?'
      ).all(erpGuid).map((row) => [row.moduleType, row])
    );
    const nowTs = utcNowIso();
    const insertMod = catalogDb.prepare(
      `INSERT INTO erp_modules (
        module_guid, erp_guid, module_type, display_name, status, db_filename,
        created_at, updated_at, path_generation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const modType of ERP_MODULE_TYPES) {
      const modGuid = String(moduleGuidsByType[modType] || '').trim();
      if (!modGuid) {
        throw new LedgerError(`A reserved module GUID is missing for ${modType}.`, 409);
      }
      const existing = existingMods.get(modType);
      if (existing) {
        if (existing.moduleGuid !== modGuid || existing.pathGenerationId !== pathGenerationId) {
          throw new LedgerError(`Existing ${modType} module identity does not match the provisioning generation.`, 409);
        }
        continue;
      }
      const status = modType === 'books' || enabledSet.has(modType) ? 'active' : 'disabled';
      const appFolder = modType === 'leases' ? 'leasing' : modType;
      const modDbFile = modType === 'books'
        ? String(sysRow.db_filename || sysRow.dbFilename || '')
        : `apps/${appFolder}/${slug}.db`;
      insertMod.run(
        modGuid,
        erpGuid,
        modType,
        ERP_MODULE_LABELS[modType] || modType,
        status,
        modDbFile,
        nowTs,
        nowTs,
        pathGenerationId
      );
    }
  }

  runInTransaction(catalogDb, () => {
    catalogDb.exec(`
      CREATE TABLE IF NOT EXISTS catalog_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1)),
        has_default_password INTEGER NOT NULL DEFAULT 0 CHECK (has_default_password IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS catalog_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES catalog_users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS catalog_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        country TEXT NOT NULL DEFAULT 'AU',
        timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
        locale TEXT NOT NULL DEFAULT 'en-AU',
        date_format TEXT NOT NULL DEFAULT 'DMY',
        time_format TEXT NOT NULL DEFAULT '24h',
        default_currency TEXT NOT NULL DEFAULT 'AUD',
        first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
        default_system_id INTEGER DEFAULT NULL,
        package_signing_secret TEXT NOT NULL DEFAULT '',
        debug_logging INTEGER NOT NULL DEFAULT 0 CHECK (debug_logging IN (0, 1)),
        disable_tutorial_account_lockout INTEGER NOT NULL DEFAULT 0 CHECK (disable_tutorial_account_lockout IN (0, 1)),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS systems (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        db_filename TEXT NOT NULL UNIQUE,
        attachments_dirname TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'AUD',
        accounting_method TEXT NOT NULL DEFAULT 'accrual' CHECK (accounting_method IN ('accrual', 'cash')),
        fiscal_year_start TEXT NOT NULL DEFAULT '',
        fiscal_year_end TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
        is_tutorial INTEGER NOT NULL DEFAULT 0 CHECK (is_tutorial IN (0, 1)),
        environment TEXT NOT NULL DEFAULT 'prod',
        pipeline_id INTEGER DEFAULT NULL,
        enabled_modules_json TEXT NOT NULL DEFAULT '["leases","loans","stock","payroll"]',
        erp_guid TEXT NOT NULL DEFAULT '',
        erp_db_filename TEXT NOT NULL DEFAULT '',
        erp_migrated INTEGER NOT NULL DEFAULT 0 CHECK (erp_migrated IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );


      CREATE TABLE IF NOT EXISTS catalog_read_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL CHECK (scope = 'catalog.systems.read'),
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT,
        created_by_user_id INTEGER REFERENCES catalog_users(id) ON DELETE SET NULL,
        created_by_username TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS system_pipelines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'admin',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS change_packages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pipeline_id INTEGER REFERENCES system_pipelines(id) ON DELETE SET NULL,
        version TEXT NOT NULL,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        source_system_id INTEGER REFERENCES systems(id) ON DELETE SET NULL,
        source_system_name TEXT NOT NULL DEFAULT '',
        include_opening_balances INTEGER NOT NULL DEFAULT 0 CHECK (include_opening_balances IN (0, 1)),
        payload_json TEXT NOT NULL,
        sha256_checksum TEXT NOT NULL,
        signature_hmac TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'applied_test', 'verified_test', 'applied_prod')),
        test_applied_at TEXT,
        test_applied_by TEXT,
        test_verified_at TEXT,
        test_verified_by TEXT,
        prod_applied_at TEXT,
        prod_applied_by TEXT,
        created_by TEXT NOT NULL DEFAULT 'admin',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS promotion_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        package_id INTEGER NOT NULL REFERENCES change_packages(id) ON DELETE CASCADE,
        pipeline_id INTEGER REFERENCES system_pipelines(id) ON DELETE SET NULL,
        target_system_id INTEGER REFERENCES systems(id) ON DELETE SET NULL,
        target_system_name TEXT NOT NULL DEFAULT '',
        target_environment TEXT NOT NULL DEFAULT 'test',
        backup_path TEXT NOT NULL DEFAULT '',
        diff_summary_json TEXT NOT NULL DEFAULT '{}',
        actor_username TEXT NOT NULL DEFAULT 'admin',
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS erp_modules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        module_guid TEXT NOT NULL UNIQUE,
        erp_guid TEXT NOT NULL,
        module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'receivables', 'tax', 'assets', 'projects', 'investments')),
        display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        db_filename TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_erp_modules_erp_guid ON erp_modules(erp_guid);
    `);

    // Additive migrations for existing catalog databases
    const sysCols = new Set(
      catalogDb.prepare('PRAGMA table_info(systems)').all().map((c) => c.name)
    );
    if (!sysCols.has('environment')) {
      catalogDb.exec(
        "ALTER TABLE systems ADD COLUMN environment TEXT NOT NULL DEFAULT 'prod'"
      );
    }
    if (!sysCols.has('pipeline_id')) {
      catalogDb.exec('ALTER TABLE systems ADD COLUMN pipeline_id INTEGER DEFAULT NULL');
    }
    if (!sysCols.has('enabled_modules_json')) {
      catalogDb.exec(`ALTER TABLE systems ADD COLUMN enabled_modules_json TEXT NOT NULL DEFAULT '["leases","loans","stock","payroll"]'`);
    }
    if (!sysCols.has('erp_guid')) {
      catalogDb.exec(`ALTER TABLE systems ADD COLUMN erp_guid TEXT NOT NULL DEFAULT ''`);
    }
    if (!sysCols.has('erp_db_filename')) {
      catalogDb.exec(`ALTER TABLE systems ADD COLUMN erp_db_filename TEXT NOT NULL DEFAULT ''`);
    }
    if (!sysCols.has('erp_migrated')) {
      catalogDb.exec('ALTER TABLE systems ADD COLUMN erp_migrated INTEGER NOT NULL DEFAULT 0 CHECK (erp_migrated IN (0, 1))');
    }

    const catSetCols = new Set(
      catalogDb.prepare('PRAGMA table_info(catalog_settings)').all().map((c) => c.name)
    );
    if (!catSetCols.has('default_system_id')) {
      catalogDb.exec('ALTER TABLE catalog_settings ADD COLUMN default_system_id INTEGER DEFAULT NULL');
    }
    if (!catSetCols.has('package_signing_secret')) {
      catalogDb.exec("ALTER TABLE catalog_settings ADD COLUMN package_signing_secret TEXT NOT NULL DEFAULT ''");
    }
    if (!catSetCols.has('debug_logging')) {
      catalogDb.exec('ALTER TABLE catalog_settings ADD COLUMN debug_logging INTEGER NOT NULL DEFAULT 0 CHECK (debug_logging IN (0, 1))');
    }
    if (!catSetCols.has('disable_tutorial_account_lockout')) {
      catalogDb.exec('ALTER TABLE catalog_settings ADD COLUMN disable_tutorial_account_lockout INTEGER NOT NULL DEFAULT 0 CHECK (disable_tutorial_account_lockout IN (0, 1))');
    }

    // Lossless upgrade for existing catalog.db files whose erp_modules CHECK constraint predates Layer 2-4 modules
    ensureCatalogErpModulesCompatibilityV1(catalogDb);

    // Ensure default Catalog settings exist before the path-claim key migration.
    catalogDb
      .prepare(
        `INSERT OR IGNORE INTO catalog_settings (id, country, timezone, locale, date_format, time_format, default_currency, updated_at)
         VALUES (1, 'AU', 'Australia/Sydney', 'en-AU', 'DMY', '24h', 'AUD', ?)`
      )
      .run(utcNowIso());

    // Additive Catalog-owned path-generation and claim migrations.
    ensureCatalogPathClaimsSchema(catalogDb);
    ensureCatalogPathReservationApiSchema(catalogDb);
    ensureCatalogRestoreOperationJournalSchema(catalogDb);
    ensureCatalogPathLegacySchema(catalogDb);
    ensureCatalogPathProvisioningSchema(catalogDb);

    // Legacy structural upgrades above may add the columns required by the
    // identity inspector. Re-run the SELECT-only audit now, after those
    // schema-only changes but before any ERP/module GUID backfill or insert.
    const identityPreflight = inspectCatalogErpIdentityIntegrity(catalogDb);
    if (!identityPreflight.healthy) {
      throw new Error(
        `Catalog ERP identity preflight failed; startup identity mutations are blocked. Summary: ${JSON.stringify(identityPreflight.summary)}. Findings: ${JSON.stringify(identityPreflight.findings)}`
      );
    }
    assertCatalogIdentitySchemaV1(catalogDb);

    // Legacy rows remain deliberately unbound. This metadata-only backfill
    // does not create tenant files or claim path ownership.
    for (const row of catalogDb
      .prepare('SELECT id, slug, erp_guid, erp_db_filename, db_filename, enabled_modules_json, path_generation_id FROM systems')
      .all()) {
      if (!row.path_generation_id) ensureLegacySystemErpRegistration(row, { requireExistingIdentity: true });
    }

    // Ensure persistent catalog HMAC signing secret exists for signed Change Packages
    const existingSecret = catalogDb
      .prepare('SELECT package_signing_secret AS secret FROM catalog_settings WHERE id = 1')
      .get()?.secret;
    if (!existingSecret) {
      const newSecret = crypto.randomBytes(32).toString('hex');
      catalogDb
        .prepare('UPDATE catalog_settings SET package_signing_secret = ? WHERE id = 1')
        .run(newSecret);
    }
  });

  const contextCache = new Map();
  let coreCurrencyProvisioner = null;
  let coreServiceInstance = null;
  function setCoreCurrencyProvisioner(service) {
    const provisioner = service?.systemCurrency || service;
    if (!provisioner || typeof provisioner.provisionSystemBook !== 'function' ||
        typeof provisioner.activateSystemBookBinding !== 'function' ||
        typeof provisioner.beginFirstLedgerProvisioning !== 'function' ||
        typeof provisioner.markSystemBookManualRepair !== 'function' ||
        typeof provisioner.getSystemCurrency !== 'function') {
      throw new Error('Catalog requires a complete Core system-currency provisioner.');
    }
    coreServiceInstance = service?.systemCurrency ? service : null;
    coreCurrencyProvisioner = provisioner;
    return true;
  }
  function getCoreService() {
    return coreServiceInstance;
  }
  function activateCoreBoundBooksSystem(db, identity) {
    const currency = String(identity?.currency || '').trim().toUpperCase();
    const anchorUpdate = db.prepare(`
      UPDATE books_system_currency_anchor
      SET provisioning_state = 'ACTIVE', updated_at = ?
      WHERE id = 1
        AND system_slug = ?
        AND erp_guid = ?
        AND path_generation_id = ?
        AND functional_currency = ?
        AND provisioning_state = 'PROVISIONING'
        AND first_ledger_created = 1
    `).run(
      utcNowIso(),
      identity.systemSlug,
      identity.erpGuid,
      identity.pathGenerationId,
      currency
    );
    if (Number(anchorUpdate.changes) !== 1) {
      const current = resolveBooksSystemCurrency(db, { allowProvisioning: true });
      if (current.systemSlug !== identity.systemSlug ||
          current.erpGuid !== identity.erpGuid ||
          current.pathGenerationId !== identity.pathGenerationId ||
          current.currency !== currency ||
          current.provisioningState !== 'ACTIVE' ||
          !current.firstLedgerCreated) {
        throw new LedgerError('Books currency anchor could not be activated for the reserved Catalog system generation.', 409, 'BOOKS_CURRENCY_ANCHOR_ACTIVATION_FAILED');
      }
    }
    if (coreCurrencyProvisioner) {
      coreCurrencyProvisioner.activateSystemBookBinding({
        systemSlug: identity.systemSlug,
        erpGuid: identity.erpGuid,
        pathGenerationId: identity.pathGenerationId,
        currency,
      });
    }
    return true;
  }
  function assertCatalogBooksCurrencyBinding(db, system, generation = null) {
    const activeGeneration = generation || readSystemPathGeneration(system, {
      required: true,
      allowedStates: ['active'],
    });
    const anchor = resolveBooksSystemCurrency(db);
    if (anchor.systemSlug !== system.slug ||
        anchor.erpGuid !== system.erpGuid ||
        anchor.pathGenerationId !== activeGeneration.generationId ||
        !anchor.firstLedgerCreated ||
        anchor.currency !== system.currency) {
      throw new LedgerError(
        'Catalog system identity, Books currency anchor and persisted ledger currency are inconsistent.',
        409,
        'BOOKS_CATALOG_CURRENCY_BINDING_INCONSISTENT'
      );
    }
    if (coreCurrencyProvisioner) {
      const coreCurrency = coreCurrencyProvisioner.getSystemCurrency({
        systemSlug: system.slug,
        erpGuid: system.erpGuid,
      });
      if (coreCurrency.currency !== anchor.currency) {
        throw new LedgerError(
          'Core, Catalog and Books functional-currency authorities do not agree.',
          409,
          'BOOKS_CATALOG_CURRENCY_BINDING_INCONSISTENT'
        );
      }
    }
    return anchor;
  }
  function fenceCoreBoundProvisioning(identity, reasonCode = 'CATALOG_PROVISIONING_FAILED') {
    if (!identity?.systemSlug || !identity?.erpGuid || !identity?.pathGenerationId) return false;
    try {
      coreCurrencyProvisioner?.markSystemBookManualRepair({
        systemSlug: identity.systemSlug,
        erpGuid: identity.erpGuid,
        pathGenerationId: identity.pathGenerationId,
        reasonCode,
      });
    } catch {
      // The Catalog generation is still fenced below.
    }
    try {
      pathReservations.transition({
        generationId: identity.pathGenerationId,
        erpGuid: identity.erpGuid,
        action: 'manual_repair',
      });
    } catch {
      // Preserve the generation's existing blocking state.
    }
    return true;
  }
  const MAX_CACHED_CONTEXTS = 24;
  const CONTEXT_IDLE_TTL_MS = 15 * 60 * 1000;

  function pruneContextCache() {
    const now = Date.now();
    for (const [key, entry] of contextCache.entries()) {
      if (now - entry.lastAccess > CONTEXT_IDLE_TTL_MS) {
        try {
          entry.ctx.erpStore?.close?.();
          entry.ctx.db.close();
        } catch {
          // ignore
        }
        contextCache.delete(key);
      }
    }
    while (contextCache.size >= MAX_CACHED_CONTEXTS) {
      const oldestKey = contextCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = contextCache.get(oldestKey);
      try {
        oldest?.ctx?.erpStore?.close?.();
        oldest?.ctx?.db?.close();
      } catch {
        // ignore
      }
      contextCache.delete(oldestKey);
    }
  }

  function lstatPathIfExists(absolutePath) {
    try {
      return fs.lstatSync(absolutePath);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  function getSystemPaths(sysRow) {
    const erpGuid = sysRow.erpGuid || sysRow.erp_guid || '';
    const erpDbRel = sysRow.erpDbFilename || sysRow.erp_db_filename || (erpGuid ? `erps/${erpGuid}/erp.db` : '');
    const dbFilename = sysRow.dbFilename || sysRow.db_filename;
    const attachmentsDirname = sysRow.attachmentsDirname || sysRow.attachments_dirname;
    if (typeof dbFilename !== 'string' || !dbFilename || typeof attachmentsDirname !== 'string' || !attachmentsDirname) {
      throw new LedgerError('Catalog system has missing or invalid storage path metadata.', 409);
    }
    return {
      dbPath: catalogDatabasePath(`systems/${dbFilename}`, 'Books database path'),
      attachmentsDir: catalogStoragePath(`systems/${attachmentsDirname}`, 'Attachments directory'),
      erpDir: erpGuid ? catalogStoragePath(`erps/${erpGuid}`, 'ERP directory') : '',
      erpDbPath: erpDbRel ? catalogDatabasePath(erpDbRel, 'ERP database path') : '',
    };
  }

  function mapCatalogUser(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      username: row.username,
      displayName: row.displayName || row.username,
      formattedName: row.displayName || row.username,
      role: 'catalog_admin',
      roleName: 'Catalog Administrator',
      isDisabled: Boolean(row.isDisabled),
      hasDefaultPassword: Boolean(row.hasDefaultPassword),
      createdAt: row.createdAt,
    };
  }

  function mapCatalogSettings(row) {
    return {
      country: row?.country || 'AU',
      timezone: row?.timezone || 'Australia/Sydney',
      locale: row?.locale || 'en-AU',
      dateFormat: row?.dateFormat || 'DMY',
      timeFormat: row?.timeFormat || '24h',
      defaultCurrency: row?.defaultCurrency || 'AUD',
      updatedAt: row?.updatedAt || utcNowIso(),
    };
  }

  function ensureLegacySystemErpRegistration(sysRow, { requireExistingIdentity = false } = {}) {
    if (!sysRow || !sysRow.id) return;
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const erpGuid = String(sysRow.erp_guid || sysRow.erpGuid || '').trim();
    if (!uuidPattern.test(erpGuid)) {
      throw new LedgerError('Legacy system must already have a canonical ERP GUID; startup will not generate or replace one.', 409, 'LEGACY_ERP_IDENTITY_MISSING_OR_INVALID');
    }
    const slug = String(sysRow.slug || '').trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new LedgerError('Legacy system must have a valid registered slug before module filenames can be derived.', 409, 'LEGACY_SYSTEM_SLUG_INVALID');
    }
    const erpDbFilename = String(sysRow.erp_db_filename || sysRow.erpDbFilename || '').trim();
    const booksDbFilename = String(sysRow.db_filename || sysRow.dbFilename || '').trim();
    if (!erpDbFilename || !booksDbFilename) {
      throw new LedgerError('Legacy system is missing an explicit ERP or Books database filename.', 409, 'LEGACY_SYSTEM_FILENAME_MISSING');
    }
    const nowTs = utcNowIso();

    // Existing-system startup is validation-only: #648 migration must already
    // have established every immutable identity. New legacy-file registration
    // may add the module identities for its newly created system, but neither
    // path may invent or replace the system ERP GUID.
    const existingErpIdentity = catalogDb.prepare(
      'SELECT lifecycle_state, origin_system_id AS originSystemId FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(erpGuid);
    if (!existingErpIdentity || existingErpIdentity.lifecycle_state !== 'ACTIVE' ||
        Number(existingErpIdentity.originSystemId) !== Number(sysRow.id)) {
      throw new LedgerError('Legacy system ERP identity is missing, retired or owned by another Catalog system.', 409, 'LEGACY_ERP_IDENTITY_CONFLICT');
    }

    const enabledModulesRaw = sysRow.enabled_modules_json || sysRow.enabledModulesJson || '["leases","loans","stock","payroll"]';
    let enabledSet;
    try {
      const parsed = JSON.parse(enabledModulesRaw);
      if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== 'string' || !ERP_MODULE_TYPES.includes(value))) {
        throw new Error('Invalid enabled module list.');
      }
      enabledSet = new Set(parsed);
    } catch {
      throw new LedgerError('Legacy system enabled-module configuration is invalid; startup will not repair it.', 409, 'LEGACY_ENABLED_MODULES_INVALID');
    }

    const existingOperational = new Map(
      catalogDb.prepare(
        'SELECT module_guid AS moduleGuid, module_type AS moduleType FROM erp_modules WHERE erp_guid COLLATE NOCASE = ?'
      ).all(erpGuid).map((row) => [row.moduleType, row])
    );
    const existingIdentities = new Map(
      catalogDb.prepare(
        'SELECT module_guid AS moduleGuid, module_type AS moduleType, lifecycle_state AS lifecycleState FROM catalog_module_identities WHERE erp_guid COLLATE NOCASE = ?'
      ).all(erpGuid).map((row) => [row.moduleType, row])
    );

    if (requireExistingIdentity) {
      if (existingOperational.size !== ERP_MODULE_TYPES.length || existingIdentities.size !== ERP_MODULE_TYPES.length) {
        throw new LedgerError(`Legacy system module identity set is incomplete; expected ${ERP_MODULE_TYPES.length} types, found ${existingOperational.size} operational and ${existingIdentities.size} permanent identities (operational: ${[...existingOperational.keys()].join(',')}; identities: ${[...existingIdentities.keys()].join(',')}). Startup will not generate or repair them.`, 409, 'LEGACY_MODULE_IDENTITY_INCOMPLETE');
      }
    }

    const insertIdentity = catalogDb.prepare(
      `INSERT INTO catalog_module_identities (
        module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at
      ) VALUES (?, ?, ?, ?, 'ACTIVE', NULL)`
    );
    const insertModule = catalogDb.prepare(
      `INSERT INTO erp_modules (
        module_guid, erp_guid, module_type, display_name, status, db_filename,
        created_at, updated_at, path_generation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')`
    );

    for (const moduleType of ERP_MODULE_TYPES) {
      const operational = existingOperational.get(moduleType);
      const identity = existingIdentities.get(moduleType);
      if (requireExistingIdentity && (!operational || !identity)) {
        throw new LedgerError(`Legacy ${moduleType} module identity is missing; startup will not generate or repair it.`, 409, 'LEGACY_MODULE_IDENTITY_INCOMPLETE');
      }
      if (identity && identity.lifecycleState !== 'ACTIVE') {
        throw new LedgerError(`Legacy ${moduleType} module identity is retired and cannot be reactivated.`, 409, 'LEGACY_MODULE_IDENTITY_CONFLICT');
      }
      const identityGuid = String(identity?.moduleGuid || '').trim();
      const operationalGuid = String(operational?.moduleGuid || '').trim();
      if (identity && !uuidPattern.test(identityGuid)) {
        throw new LedgerError(`Legacy ${moduleType} module identity is malformed.`, 409, 'LEGACY_MODULE_IDENTITY_INVALID');
      }
      if (operational && !uuidPattern.test(operationalGuid)) {
        throw new LedgerError(`Legacy ${moduleType} operational module GUID is malformed.`, 409, 'LEGACY_MODULE_IDENTITY_INVALID');
      }
      if (identity && operational && identityGuid.toLowerCase() !== operationalGuid.toLowerCase()) {
        throw new LedgerError(`Legacy ${moduleType} module identity does not match its operational row.`, 409, 'LEGACY_MODULE_IDENTITY_CONFLICT');
      }

      const moduleGuid = identityGuid || operationalGuid || crypto.randomUUID();
      if (requireExistingIdentity) continue;
      if (!identity) insertIdentity.run(moduleGuid, erpGuid, moduleType, nowTs);
      if (operational) continue;

      const appFolder = moduleType === 'leases' ? 'leasing' : moduleType;
      const dbFilename = moduleType === 'books'
        ? booksDbFilename
        : `apps/${appFolder}/${slug}.db`;
      insertModule.run(
        moduleGuid,
        erpGuid,
        moduleType,
        ERP_MODULE_LABELS[moduleType] || moduleType,
        moduleType === 'books' || enabledSet.has(moduleType) ? 'active' : 'disabled',
        dbFilename,
        nowTs,
        nowTs
      );
    }
  }

  function getCatalogSettings() {
    const row = catalogDb
      .prepare(
        `SELECT country, timezone, locale, date_format AS dateFormat, time_format AS timeFormat,
                default_currency AS defaultCurrency, debug_logging AS debugLogging,
                disable_tutorial_account_lockout AS disableTutorialAccountLockout,
                updated_at AS updatedAt
         FROM catalog_settings WHERE id = 1`
      )
      .get();
    return {
      ...mapCatalogSettings(row),
      debugLogging: Boolean(row?.debugLogging),
      disableTutorialAccountLockout: Boolean(row?.disableTutorialAccountLockout),
    };
  }

  function updateCatalogSettings(updates = {}, actorUsername = 'admin') {
    const cur = getCatalogSettings();
    const next = {
      country: updates.country !== undefined ? validateCountry(updates.country) : cur.country,
      timezone: updates.timezone !== undefined ? validateTimezone(updates.timezone) : cur.timezone,
      locale: updates.locale !== undefined ? validateLocale(updates.locale) : cur.locale,
      dateFormat:
        updates.dateFormat !== undefined ? validateDateFormat(updates.dateFormat) : cur.dateFormat,
      timeFormat:
        updates.timeFormat !== undefined ? validateTimeFormat(updates.timeFormat) : cur.timeFormat,
      defaultCurrency:
        updates.defaultCurrency !== undefined
          ? validateCurrencyCode(updates.defaultCurrency)
          : cur.defaultCurrency,
      debugLogging:
        updates.debugLogging !== undefined ? Boolean(updates.debugLogging) : Boolean(cur.debugLogging),
      disableTutorialAccountLockout:
        updates.disableTutorialAccountLockout !== undefined
          ? Boolean(updates.disableTutorialAccountLockout)
          : Boolean(cur.disableTutorialAccountLockout),
    };
    catalogDb
      .prepare(
        `UPDATE catalog_settings
         SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?, debug_logging = ?, disable_tutorial_account_lockout = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(
        next.country,
        next.timezone,
        next.locale,
        next.dateFormat,
        next.timeFormat,
        next.defaultCurrency,
        next.debugLogging ? 1 : 0,
        next.disableTutorialAccountLockout ? 1 : 0,
        utcNowIso()
      );
    recordCatalogEvent(actorUsername, 'catalog.settings_update', '', 'Global Defaults', next);
    return getCatalogSettings();
  }

  const auditEvents = createCatalogAuditEvents(catalogDb);
  withCatalogTransaction(() => ensureCatalogDeletionIntentSchema(catalogDb));

  // The structured event stream is the sole Catalog audit source of truth.
  // Convert rows from pre-structured alpha databases once, then remove the old table.
  const legacyAuditTable = catalogDb.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'catalog_audit_logs'"
  ).get();
  if (legacyAuditTable) {
    catalogDb.exec('BEGIN IMMEDIATE');
    try {
      const selectLegacyBatch = catalogDb.prepare(
        'SELECT id, actor_username, action, target_slug, target_label, details_json, created_at FROM catalog_audit_logs WHERE id > ? ORDER BY id ASC LIMIT 500'
      );
      let lastLegacyId = 0;
      while (true) {
        const legacyRows = selectLegacyBatch.all(lastLegacyId);
        if (legacyRows.length === 0) break;
        for (const row of legacyRows) {
          let migratedDetails;
          const rawJson = row.details_json ?? '{}';
          try {
            const parsed = JSON.parse(rawJson || '{}');
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
              migratedDetails = {
                ...parsed,
                migratedFromLegacyAuditId: Number(row.id),
                legacyTargetLabel: row.target_label || '',
              };
            } else {
              migratedDetails = {
                legacyDetailsValue: parsed,
                legacyDetailsType: parsed === null ? 'null' : (Array.isArray(parsed) ? 'array' : typeof parsed),
                migratedFromLegacyAuditId: Number(row.id),
                legacyTargetLabel: row.target_label || '',
              };
            }
          } catch {
            migratedDetails = {
              legacyDetailsInvalid: true,
              legacyDetailsRaw: String(rawJson).slice(0, 2000),
              migratedFromLegacyAuditId: Number(row.id),
              legacyTargetLabel: row.target_label || '',
            };
          }
          let safeOccurredAt = utcNowIso();
          if (row.created_at) {
            const normalized = String(row.created_at).trim().replace(' ', 'T');
            const parsedMs = Date.parse(normalized.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
            if (Number.isFinite(parsedMs)) safeOccurredAt = new Date(parsedMs).toISOString();
          }
          auditEvents.record({
            actor: row.actor_username || 'unknown',
            action: row.action || 'catalog.legacy_event',
            targetType: row.target_label ? 'catalog-resource' : 'catalog',
            targetId: row.target_slug || '',
            outcome: /denied|reject|fail|invalid/i.test(row.action || '') ? 'denied' : 'success',
            details: migratedDetails,
            occurredAt: safeOccurredAt,
          });
          lastLegacyId = Number(row.id);
        }
        if (legacyRows.length < 500) break;
      }
      catalogDb.exec('DROP TABLE catalog_audit_logs');
      catalogDb.exec('COMMIT');
    } catch (error) {
      catalogDb.exec('ROLLBACK');
      throw error;
    }
  }

  function recordCatalogEvent(actorUsername, action, targetSlug = '', targetLabel = '', details = {}, options = undefined) {
    const eventAction = String(action || 'catalog.unknown');
    return auditEvents.record({
      actor: String(actorUsername || 'catalog'),
      action: eventAction,
      targetType: targetLabel ? 'catalog-resource' : 'catalog',
      targetId: targetSlug,
      outcome: /denied|reject|fail|invalid/i.test(eventAction) ? 'denied' : 'success',
      details: targetLabel ? { ...(details || {}), targetLabel: String(targetLabel) } : (details || {}),
    }, options);
  }

  function recordCatalogAuditEvent(event) {
    return auditEvents.record(event);
  }

  function listCatalogAuditEvents(filters = {}) {
    return auditEvents.list(filters);
  }

  function verifyCatalogAuditChain() {
    return auditEvents.verify();
  }

  function withCatalogAuditContext(context, callback) {
    return auditEvents.withContext(context, callback);
  }


  /* ---------------- Catalog-scoped read-only API credentials ---------------- */

  function withCatalogTransaction(callback) {
    catalogDb.exec('BEGIN IMMEDIATE;');
    try {
      const result = callback();
      catalogDb.exec('COMMIT;');
      return result;
    } catch (error) {
      try { catalogDb.exec('ROLLBACK;'); } catch { /* preserve the original failure */ }
      throw error;
    }
  }

  const pathReservations = Object.freeze({
    ...createCatalogPathReservations({ catalogDb, withCatalogTransaction }),
    ...createCatalogLegacyPathPlanner({ catalogDb }),
  });

  function getSystemErpDatabasePath(systemId) {
    const system = getSystemById(systemId);
    if (!system) return null;
    return getSystemPaths(system).erpDbPath;
  }

  const erpIdentityRepairService = createErpIdentityRepairService({
    catalogDb,
    dataDir: canonicalDataDir,
    getSystemById,
    getCatalogSessionUser,
    getSystemErpDatabasePath,
    pathReservations,
    recordAudit: (event) => auditEvents.record(event),
    verifyAudit: () => auditEvents.verify(),
    evidenceResolver: options.testOnlyErpIdentityRepairEvidenceResolver || null,
    testOnlyFaultInjector: options.testOnlyErpIdentityRepairFaultInjector || null,
  });

  // Reconcile interrupted restore operations before any tenant context can be opened.
  const restoreOperationJournal = createCatalogRestoreOperationJournal(catalogDb);
  const startupRestoreRecovery = restoreOperationJournal.reconcileIncomplete();
  if (startupRestoreRecovery.length > 0) {
    console.error('[catalog-restore] Interrupted restore operations were fenced for manual repair:',
      startupRestoreRecovery.map(({ operationId, generationId, mode, previousPhase, disposition }) => ({
        operationId, generationId, mode, previousPhase, disposition,
      })));
  }

  function createCatalogReadToken({ name, expiresInDays = 90 } = {}, actor) {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 100) {
      throw new LedgerError('Token name is required and must be at most 100 characters.', 400);
    }
    const days = Number(expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new LedgerError('Token expiry must be between 1 and 365 days.', 400);
    }
    if (!actor?.id || !actor?.username) {
      throw new LedgerError('Catalog Administrator authentication required.', 401);
    }
    const secret = crypto.randomBytes(32).toString('base64url');
    const now = utcNowIso();
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const id = withCatalogTransaction(() => {
      const info = catalogDb.prepare(
        `INSERT INTO catalog_read_tokens
          (name, token_hash, scope, expires_at, created_by_user_id, created_by_username, created_at)
         VALUES (?, ?, 'catalog.systems.read', ?, ?, ?, ?)`
      ).run(cleanName, hashToken(secret), expiresAt, Number(actor.id), String(actor.username), now);
      const createdId = Number(info.lastInsertRowid);
      recordCatalogEvent(actor.username, 'catalog.read_token_create', String(createdId), cleanName, {
        scope: 'catalog.systems.read', expiresAt,
      });
      return createdId;
    });
    return {
      token: `catinv_${id}_${secret}`,
      credential: {
        id, name: cleanName, scope: 'catalog.systems.read', expiresAt,
        revokedAt: null, lastUsedAt: null, createdBy: String(actor.username), createdAt: now,
      },
    };
  }

  function listCatalogReadTokens() {
    return catalogDb.prepare(
      `SELECT id, name, scope, expires_at AS expiresAt, revoked_at AS revokedAt,
              last_used_at AS lastUsedAt, created_by_username AS createdBy, created_at AS createdAt
       FROM catalog_read_tokens ORDER BY id DESC`
    ).all().map((row) => ({ ...row, id: Number(row.id) }));
  }

  function revokeCatalogReadToken(id, actor) {
    const tokenId = Number(id);
    if (!Number.isInteger(tokenId) || tokenId <= 0) {
      throw new LedgerError('Invalid catalog token ID.', 400);
    }
    // Opt-in, phase-level diagnostics for the measured browser DELETE path.
    // Timings are emitted only when explicitly enabled; no credential material is logged.
    const timingsEnabled = process.env.ENTRY_CATALOG_SQL_TIMINGS === '1';
    const phases = {};
    const measure = (name, operation) => {
      if (!timingsEnabled) return operation();
      const started = performance.now();
      try { return operation(); }
      finally { phases[name] = Number((performance.now() - started).toFixed(3)); }
    };
    const totalStarted = timingsEnabled ? performance.now() : 0;
    try {
      measure('transactionAcquisitionMs', () => catalogDb.exec('BEGIN IMMEDIATE;'));
      const row = measure('tokenLookupMs', () => catalogDb.prepare(
        'SELECT id, name, revoked_at AS revokedAt FROM catalog_read_tokens WHERE id = ?'
      ).get(tokenId));
      if (!row) throw new LedgerError('Catalog read token not found.', 404);
      if (!row.revokedAt) {
        const now = utcNowIso();
        measure('tokenUpdateMs', () => catalogDb.prepare(
          'UPDATE catalog_read_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL'
        ).run(now, tokenId));
        recordCatalogEvent(actor?.username || 'catalog', 'catalog.read_token_revoke', String(tokenId), row.name, {
          scope: 'catalog.systems.read',
        }, timingsEnabled ? {
          onTiming: (name, elapsedMs) => { phases[name] = elapsedMs; },
        } : undefined);
      }
      const revokedAt = measure('revocationReadbackMs', () => catalogDb.prepare(
        'SELECT revoked_at AS revokedAt FROM catalog_read_tokens WHERE id = ?'
      ).get(tokenId).revokedAt);
      measure('transactionCommitMs', () => catalogDb.exec('COMMIT;'));
      return { id: Number(row.id), name: row.name, revokedAt };
    } catch (error) {
      try { catalogDb.exec('ROLLBACK;'); } catch { /* preserve original failure */ }
      throw error;
    } finally {
      if (timingsEnabled) {
        phases.totalTransactionMs = Number((performance.now() - totalStarted).toFixed(3));
        console.info('[catalog-sql-timing] read-token-revoke', JSON.stringify({
          tokenId, phases,
        }));
      }
    }
  }

  function authenticateCatalogReadToken(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.length > 256) return null;
    const match = /^catinv_(\d+)_([A-Za-z0-9_-]{40,})$/.exec(rawToken);
    if (!match) return null;
    const id = Number(match[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const row = catalogDb.prepare(
      `SELECT id, name, token_hash AS tokenHash, scope, expires_at AS expiresAt,
              revoked_at AS revokedAt
       FROM catalog_read_tokens WHERE id = ?`
    ).get(id);
    const suppliedHash = hashToken(match[2]);
    const stored = Buffer.from(String(row?.tokenHash || '0'.repeat(64)), 'hex');
    const supplied = Buffer.from(suppliedHash, 'hex');
    const validHash = stored.length === supplied.length && crypto.timingSafeEqual(stored, supplied);
    if (!row || !validHash || row.scope !== 'catalog.systems.read' || row.revokedAt ||
        !Number.isFinite(Date.parse(row.expiresAt)) || Date.parse(row.expiresAt) <= Date.now()) {
      return null;
    }
    // The route-level authorization boundary records successful use and
    // updates last-used metadata together, after the request is authorized.
    return { id: Number(row.id), name: row.name, scope: row.scope };
  }

  function recordCatalogInventoryAccess({ allowed, credentialId = null, actor = '' } = {}) {
    return withCatalogTransaction(() => {
      if (allowed && credentialId !== null) {
        catalogDb.prepare(
          'UPDATE catalog_read_tokens SET last_used_at = ? WHERE id = ?'
        ).run(utcNowIso(), Number(credentialId));
      }
      return recordCatalogEvent(
        String(actor || 'catalog-api').slice(0, 100),
        allowed ? 'catalog.inventory_read' : 'catalog.inventory_access_denied',
        credentialId === null ? '' : String(credentialId),
        'Catalog database inventory',
        { scope: 'catalog.systems.read', allowed: Boolean(allowed) }
      );
    });
  }

  function listCatalogDatabaseInventory({ search = '', environment = '', archived = 'all' } = {}) {
    const query = String(search || '').trim().toLowerCase().slice(0, 120);
    const env = String(environment || '').trim().toLowerCase();
    const archiveFilter = String(archived || 'all').toLowerCase();
    if (env && !['prod', 'test', 'dev'].includes(env)) {
      throw new LedgerError('environment must be prod, test or dev.', 400);
    }
    if (!['all', 'true', 'false'].includes(archiveFilter)) {
      throw new LedgerError('archived must be all, true or false.', 400);
    }
    const systems = listSystems({ includeArchived: true, includeStats: false })
      .filter((system) => !env || system.environment === env)
      .filter((system) => archiveFilter === 'all' ||
        system.isArchived === (archiveFilter === 'true'))
      .filter((system) => !query ||
        `${system.name} ${system.slug}`.toLowerCase().includes(query))
      .map((system) => {
        const inspection = inspectErpModuleDatabases(system.id);
        const enabledModules = new Set(system.enabledModules || []);
        const booksModule = inspection.modules.find((m) => m.moduleType === 'books');
        const databases = [{
          kind: 'books',
          name: 'Entry.Books',
          enabled: true,
          status: booksModule?.provisioned ? 'provisioned' : 'not-provisioned',
          sizeBytes: booksModule?.sizeBytes || 0,
          authoritative: true,
        }, {
          kind: 'erp-governance',
          name: 'ERP Governance',
          enabled: true,
          status: inspection.erpDb.provisioned ? 'provisioned' : 'not-provisioned',
          sizeBytes: inspection.erpDb.sizeBytes,
          authoritative: false,
        }];
        for (const module of inspection.modules.filter((m) => m.moduleType !== 'books')) {
          databases.push({
            kind: 'module',
            module: module.moduleType,
            name: module.displayName,
            enabled: enabledModules.has(module.moduleType),
            status: module.provisioned ? 'provisioned' : 'not-provisioned',
            sizeBytes: module.sizeBytes,
            authoritative: false,
          });
        }
        return {
          id: system.id,
          slug: system.slug,
          name: system.name,
          environment: system.environment,
          isArchived: system.isArchived,
          isTutorial: system.isTutorial,
          isDefault: system.isDefault,
          enabledModules: [...enabledModules].sort(),
          currency: system.currency,
          accountingMethod: system.accountingMethod,
          createdAt: system.createdAt,
          databases,
        };
      });
    return {
      systems,
      totalSystems: systems.length,
      totalDatabases: systems.reduce((total, system) => total + system.databases.length, 0),
      generatedAt: utcNowIso(),
    };
  }

  /* ---------------- Catalog Admin Authentication ---------------- */

  const catalogSettingsCols = new Set(
    catalogDb.prepare('PRAGMA table_info(catalog_settings)').all().map((c) => c.name)
  );
  if (!catalogSettingsCols.has('first_run_setup_token_hash')) {
    catalogDb.exec("ALTER TABLE catalog_settings ADD COLUMN first_run_setup_token_hash TEXT NOT NULL DEFAULT '';");
  }

  let setupTokenFilePath = null;
  let initialSetupToken = null;

  function isSetupRequired() {
    const count = Number(catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_users').get().count);
    return count === 0;
  }

  function getSetupTokenFilePath() {
    return setupTokenFilePath;
  }

  function readExistingCatalogSetupToken(tokenPath) {
    const pathStat = fs.lstatSync(tokenPath);
    if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
      throw new LedgerError('First-run setup token must be a regular, non-symlink file.', 409);
    }
    const fd = fs.openSync(tokenPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let contents;
    try {
      const openedStat = fs.fstatSync(fd);
      if (!openedStat.isFile() || openedStat.dev !== pathStat.dev || openedStat.ino !== pathStat.ino) {
        throw new LedgerError('First-run setup token changed during validation; refusing to adopt it.', 409);
      }
      if (openedStat.size > 513) {
        throw new LedgerError('First-run setup token file is unexpectedly large; refusing to adopt it.', 409);
      }
      if (process.platform !== 'win32' && (openedStat.mode & 0o077) !== 0) {
        throw new LedgerError('First-run setup token file permissions are not private; refusing to adopt it.', 409);
      }
      if (typeof process.getuid === 'function' && openedStat.uid !== process.getuid()) {
        throw new LedgerError('First-run setup token file is not owned by the current user; refusing to adopt it.', 409);
      }
      contents = fs.readFileSync(fd, 'utf8');
      const afterStat = fs.lstatSync(tokenPath);
      if (afterStat.isSymbolicLink() || afterStat.dev !== openedStat.dev || afterStat.ino !== openedStat.ino) {
        throw new LedgerError('First-run setup token changed during validation; refusing to adopt it.', 409);
      }
    } finally {
      fs.closeSync(fd);
    }
    if (!contents.endsWith('\n')) {
      throw new LedgerError('First-run setup token file is incomplete; refusing to adopt it.', 409);
    }
    const token = contents.slice(0, -1);
    if (!token || token.length > 512 || /[\r\n\t ]/.test(token)) {
      throw new LedgerError('First-run setup token file has an invalid format; refusing to adopt it.', 409);
    }
    return token;
  }

  function ensureDefaultCatalogAdmin() {
    const count = Number(catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_users').get().count);
    if (count === 0) {
      const initialAdmin = resolveInitialAdminFromEnv(options);
      if (initialAdmin) {
        if (initialAdmin.password.length < 10 || initialAdmin.password.toLowerCase() === 'admin') {
          throw new Error(
            'Initial Catalog Administrator password must be at least 10 characters and cannot be "admin".'
          );
        }
        withCatalogTransaction(() => {
          const info = catalogDb
            .prepare(
              `INSERT INTO catalog_users (username, display_name, password_hash, is_disabled, has_default_password, created_at)
               VALUES (?, ?, ?, 0, 0, ?)`
            )
            .run(initialAdmin.username, initialAdmin.displayName || initialAdmin.username, hashPassword(initialAdmin.password), utcNowIso());
          catalogDb.prepare("UPDATE catalog_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
          recordCatalogAuditEvent({
            actorId: String(info.lastInsertRowid),
            actor: `catalog-bootstrap:${initialAdmin.username}`,
            authMethod: 'bootstrap-config',
            action: 'catalog.admin_bootstrapped',
            targetType: 'catalog-admin',
            targetId: String(info.lastInsertRowid),
            outcome: 'success',
            details: { username: initialAdmin.username, source: 'initialAdmin' },
          });
        });
        return;
      }
      if (options.seedDefaultAdmin === true) {
        withCatalogTransaction(() => {
          const info = catalogDb
            .prepare(
              `INSERT INTO catalog_users (username, display_name, password_hash, is_disabled, has_default_password, created_at)
               VALUES (?, 'Catalog Administrator', ?, 0, 1, ?)`
            )
            .run(DEFAULT_ADMIN_USERNAME, hashPassword(DEFAULT_ADMIN_PASSWORD), utcNowIso());
          catalogDb.prepare("UPDATE catalog_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
          recordCatalogAuditEvent({
            actorId: String(info.lastInsertRowid),
            actor: `catalog-bootstrap:${DEFAULT_ADMIN_USERNAME}`,
            authMethod: 'bootstrap-default',
            action: 'catalog.admin_bootstrapped',
            targetType: 'catalog-admin',
            targetId: String(info.lastInsertRowid),
            outcome: 'success',
            details: { username: DEFAULT_ADMIN_USERNAME, source: 'seedDefaultAdmin', hasDefaultPassword: true },
          });
        });
        return;
      }
      const existingHash = catalogDb
        .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
        .get()?.hash;
      const tokenFileEnabled = options.writeSetupTokenFile !== false;
      const candidatePath = tokenFileEnabled
        ? catalogStoragePath('.first-run-setup-token', 'First-run setup token path')
        : null;
      const configuredToken = String(options.setupToken || process.env.ENTRY_SETUP_TOKEN || '').trim();
      if (!existingHash) {
        let rawToken;
        if (tokenFileEnabled && catalogPathExists(candidatePath)) {
          rawToken = readExistingCatalogSetupToken(candidatePath);
          if (configuredToken && configuredToken !== rawToken) {
            throw new LedgerError('An existing first-run setup token file conflicts with ENTRY_SETUP_TOKEN; refusing to replace either token.', 409);
          }
        } else {
          rawToken = configuredToken || generateSetupToken();
          if (tokenFileEnabled) {
            writeNewCatalogFile(candidatePath, Buffer.from(`${rawToken}\n`, 'utf8'), 'First-run setup token');
            setupTokenFilePath = candidatePath;
          }
        }
        catalogDb
          .prepare('UPDATE catalog_settings SET first_run_setup_token_hash = ?, updated_at = ? WHERE id = 1')
          .run(hashSetupToken(rawToken), utcNowIso());
        initialSetupToken = rawToken;
        if (tokenFileEnabled) setupTokenFilePath = candidatePath;
      } else if (tokenFileEnabled) {
        if (catalogPathExists(candidatePath)) {
          const existingToken = readExistingCatalogSetupToken(candidatePath);
          if (!verifySetupTokenHash(existingToken, existingHash)) {
            throw new LedgerError('The first-run setup token file does not match the committed token hash; refusing to replace or invalidate it.', 409);
          }
          if (configuredToken && configuredToken !== existingToken) {
            throw new LedgerError('ENTRY_SETUP_TOKEN conflicts with the existing valid first-run setup token; refusing to replace either token.', 409);
          }
          setupTokenFilePath = candidatePath;
        } else {
          if (!configuredToken) {
            throw new LedgerError('First-run setup token hash exists but its token file is missing. Set ENTRY_SETUP_TOKEN to the original token that matches the stored hash; the existing hash will not be rotated.', 409);
          }
          if (!verifySetupTokenHash(configuredToken, existingHash)) {
            throw new LedgerError('ENTRY_SETUP_TOKEN does not match the committed first-run setup token hash; refusing to replace or invalidate the existing token.', 409);
          }
          writeNewCatalogFile(candidatePath, Buffer.from(`${configuredToken}\n`, 'utf8'), 'First-run setup token');
          setupTokenFilePath = candidatePath;
        }
      }
    } else {
      catalogDb.prepare("UPDATE catalog_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
    }
  }

  function completeFirstRunSetup({ setupToken, username, displayName = '', password } = {}) {
    if (!isSetupRequired()) {
      throw new LedgerError('Initial Catalog Administrator setup has already been completed.', 409);
    }
    const row = catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get();
    if (!isDevelopmentWeakPasswordMode() && !verifySetupTokenHash(setupToken, row?.hash)) {
      throw new LedgerError('Invalid or missing first-run setup token.', 403);
    }
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername || cleanUsername.length < 2) {
      throw new LedgerError('Administrator username must be at least 2 characters.', 400);
    }
    const cleanDisplayName = String(displayName || cleanUsername).trim();
    if (String(password || '').trim().toLowerCase() === 'admin') {
      throw new LedgerError('The initial administrator password cannot be "admin".', 400);
    }
    const policy = validatePasswordPolicy(password, { username: cleanUsername, minLength: 10 });
    if (!policy.valid) {
      throw new LedgerError(policy.error, 400);
    }

    const tokenPath = setupTokenFilePath || catalogStoragePath('.first-run-setup-token', 'First-run setup token path');
    let tokenIdentity = null;
    if (catalogPathExists(tokenPath)) {
      const rootStat = fs.lstatSync(canonicalDataDir);
      const tokenStat = fs.lstatSync(tokenPath);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()
        || tokenStat.isSymbolicLink() || !tokenStat.isFile()) {
        throw new LedgerError('First-run setup token path changed to an unsafe filesystem object.', 409);
      }
      if (options.requireStorageTrust === true) {
        const tokenManifest = options.storageTrustAuditor.auditTargets([canonicalDataDir]);
        if (!hasCompleteStorageTrustManifest([canonicalDataDir], [], tokenManifest)
          || !tokenManifest.manifest.some((entry) => entry.path === tokenPath && entry.objectType === 'file')) {
          throw new Error('A complete DATA_DIR trust manifest covering the first-run setup token is required.');
        }
      }
      tokenIdentity = {
        rootDev: rootStat.dev,
        rootIno: rootStat.ino,
        tokenDev: tokenStat.dev,
        tokenIno: tokenStat.ino,
        tokenMode: tokenStat.mode,
        tokenUid: tokenStat.uid,
        tokenGid: tokenStat.gid,
        tokenDigest: crypto.createHash('sha256').update(fs.readFileSync(tokenPath)).digest('hex'),
      };
    }

    const nowIso = utcNowIso();
    let userId;
    catalogDb.exec('BEGIN IMMEDIATE;');
    try {
      if (!isSetupRequired()) {
        throw new LedgerError('Initial Catalog Administrator setup has already been completed.', 409);
      }
      const info = catalogDb
        .prepare(
          `INSERT INTO catalog_users (username, display_name, password_hash, is_disabled, has_default_password, created_at)
           VALUES (?, ?, ?, 0, 0, ?)`
        )
        .run(cleanUsername, cleanDisplayName, hashPassword(password), nowIso);
      userId = Number(info.lastInsertRowid);
      catalogDb
        .prepare("UPDATE catalog_settings SET first_run_setup_token_hash = '', updated_at = ? WHERE id = 1")
        .run(nowIso);
      catalogDb.exec('COMMIT;');
    } catch (err) {
      try {
        catalogDb.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    }

    if (tokenIdentity && catalogPathExists(tokenPath)) {
      const rootStat = fs.lstatSync(canonicalDataDir);
      const tokenStat = fs.lstatSync(tokenPath);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()
        || rootStat.dev !== tokenIdentity.rootDev || rootStat.ino !== tokenIdentity.rootIno
        || tokenStat.isSymbolicLink() || !tokenStat.isFile()
        || tokenStat.dev !== tokenIdentity.tokenDev || tokenStat.ino !== tokenIdentity.tokenIno
        || tokenStat.mode !== tokenIdentity.tokenMode
        || tokenStat.uid !== tokenIdentity.tokenUid || tokenStat.gid !== tokenIdentity.tokenGid
        || crypto.createHash('sha256').update(fs.readFileSync(tokenPath)).digest('hex') !== tokenIdentity.tokenDigest) {
        throw new LedgerError('First-run setup token changed after preflight; refusing to remove it.', 409);
      }
      fs.unlinkSync(tokenPath);
    }
    setupTokenFilePath = null;
    initialSetupToken = null;

    recordCatalogEvent(cleanUsername, 'catalog.first_run_setup', 'catalog_user', cleanUsername, {
      displayName: cleanDisplayName,
    });

    const user = catalogDb
      .prepare(
        `SELECT id, username, display_name AS displayName, is_disabled AS isDisabled,
                has_default_password AS hasDefaultPassword, created_at AS createdAt
         FROM catalog_users WHERE id = ?`
      )
      .get(userId);
    const session = createCatalogSession(userId);
    return {
      user: {
        id: Number(user.id),
        username: user.username,
        displayName: user.displayName || user.username,
        formattedName: user.displayName || user.username,
        role: 'catalog_admin',
        isDisabled: Boolean(user.isDisabled),
        hasDefaultPassword: Boolean(user.hasDefaultPassword),
        createdAt: user.createdAt,
      },
      ...session,
    };
  }

  function seedCatalogAdminFromHash({ username, displayName, passwordHash, hasDefaultPassword }) {
    const cleanUsername = String(username ?? '').trim();
    const cleanHash = String(passwordHash ?? '').trim();
    if (!cleanUsername || !cleanHash) {
      throw new LedgerError(
        'Catalog administrator seeding requires a non-empty username and primary passwordHash.',
        400,
        'CATALOG_ADMIN_CREDENTIAL_REQUIRED'
      );
    }
    const existing = catalogDb
      .prepare('SELECT id FROM catalog_users WHERE username = ? COLLATE NOCASE')
      .get(cleanUsername);
    if (existing) return;
    withCatalogTransaction(() => {
      const info = catalogDb
        .prepare(
          `INSERT INTO catalog_users (username, display_name, password_hash, is_disabled, has_default_password, created_at)
           VALUES (?, ?, ?, 0, ?, ?)`
        )
        .run(
          cleanUsername,
          displayName || 'Catalog Administrator',
          cleanHash,
          hasDefaultPassword ? 1 : 0,
          utcNowIso()
        );
      recordCatalogAuditEvent({
        actorId: String(info.lastInsertRowid),
        actor: `catalog-migration:${cleanUsername}`,
        authMethod: 'legacy-migration',
        action: 'catalog.admin_migrated',
        targetType: 'catalog-admin',
        targetId: String(info.lastInsertRowid),
        outcome: 'success',
        details: { username: cleanUsername, hasDefaultPassword: Boolean(hasDefaultPassword) },
      });
    });
  }

  function createCatalogSession(userId) {
    const nowIso = utcNowIso();
    const expiredSessions = catalogDb.prepare(
      `SELECT cs.user_id AS userId, cu.username, cs.expires_at AS expiresAt
       FROM catalog_sessions cs
       LEFT JOIN catalog_users cu ON cu.id = cs.user_id
       WHERE cs.expires_at <= ?`
    ).all(nowIso);
    if (expiredSessions.length > 0) {
      catalogDb.prepare('DELETE FROM catalog_sessions WHERE expires_at <= ?').run(nowIso);
      for (const expired of expiredSessions) {
        recordCatalogAuditEvent({
          actorId: expired.userId ? String(expired.userId) : '',
          actor: expired.username ? `catalog-admin:${expired.username}` : 'catalog-session-sweeper',
          authMethod: 'session-expiry',
          action: 'catalog.session_expired',
          targetType: 'catalog-session',
          targetId: expired.userId ? String(expired.userId) : '',
          outcome: 'success',
          details: { expiredAt: expired.expiresAt, purgedAt: nowIso },
        });
      }
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    catalogDb
      .prepare(
        'INSERT INTO catalog_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(tokenHash, Number(userId), expiresAt, nowIso);
    return { token, expiresAt };
  }

  function loginCatalogAdmin({ username, password } = {}) {
    const clean = typeof username === 'string' ? username.trim() : '';
    if (!clean || typeof password !== 'string' || !password) {
      recordCatalogAuditEvent({
        actor: clean ? `catalog-admin-username:${clean.slice(0, 80)}` : 'anonymous',
        authMethod: 'password',
        action: 'catalog.authentication_denied',
        targetType: 'catalog-admin-session',
        outcome: 'denied',
        reasonCode: 'CATALOG_CREDENTIALS_REQUIRED',
      });
      throw new LedgerError('Enter both username and password.', 400);
    }
    const row = catalogDb
      .prepare(
        `SELECT id, username, display_name AS displayName, password_hash AS passwordHash,
                is_disabled AS isDisabled, has_default_password AS hasDefaultPassword, created_at AS createdAt
         FROM catalog_users WHERE username = ?`
      )
      .get(clean);
    if (!row || !verifyPassword(password, row.passwordHash)) {
      recordCatalogAuditEvent({
        actor: clean ? `catalog-admin-username:${clean.slice(0, 80)}` : 'anonymous',
        authMethod: 'password',
        action: 'catalog.authentication_denied',
        targetType: 'catalog-admin-session',
        outcome: 'denied',
        reasonCode: 'INVALID_CATALOG_CREDENTIALS',
      });
      throw new LedgerError('Invalid Catalog Administrator username or password.', 401);
    }
    if (row.isDisabled) {
      recordCatalogAuditEvent({
        actor: `catalog-admin:${row.username}`,
        actorId: String(row.id),
        authMethod: 'password',
        action: 'catalog.authentication_denied',
        targetType: 'catalog-admin-session',
        outcome: 'denied',
        reasonCode: 'CATALOG_ADMIN_DISABLED',
      });
      throw new LedgerError('This Catalog Administrator account is disabled.', 403);
    }
    return withCatalogTransaction(() => {
      const session = createCatalogSession(row.id);
      recordCatalogAuditEvent({
        actor: `catalog-admin:${row.username}`,
        actorId: String(row.id),
        authMethod: 'password',
        action: 'catalog.authentication_succeeded',
        targetType: 'catalog-admin-session',
        outcome: 'success',
      });
      return { user: mapCatalogUser(row), ...session };
    });
  }

  function getCatalogSessionUser(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const row = catalogDb
      .prepare(
        `SELECT s.expires_at AS expiresAt, u.id, u.username, u.display_name AS displayName,
                u.is_disabled AS isDisabled, u.has_default_password AS hasDefaultPassword, u.created_at AS createdAt
         FROM catalog_sessions s
         JOIN catalog_users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash);
    if (!row) return null;
    if (row.isDisabled || Date.parse(row.expiresAt) <= Date.now()) {
      withCatalogTransaction(() => {
        catalogDb.prepare('DELETE FROM catalog_sessions WHERE token_hash = ?').run(tokenHash);
        recordCatalogAuditEvent({
          actor: `catalog-admin:${row.username}`,
          actorId: String(row.id),
          authMethod: 'catalog-session',
          action: 'catalog.session_expired_or_revoked',
          targetType: 'catalog-admin-session',
          outcome: 'failure',
          reasonCode: row.isDisabled ? 'CATALOG_ADMIN_DISABLED' : 'SESSION_EXPIRED',
        });
      });
      return null;
    }
    return mapCatalogUser(row);
  }

  function logoutCatalogAdmin(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return;
    const tokenHash = hashToken(rawToken);
    return withCatalogTransaction(() => {
      const session = catalogDb.prepare(
        `SELECT u.id, u.username FROM catalog_sessions s
         JOIN catalog_users u ON u.id = s.user_id WHERE s.token_hash = ?`
      ).get(tokenHash);
      if (!session) return;
      catalogDb.prepare('DELETE FROM catalog_sessions WHERE token_hash = ?').run(tokenHash);
      recordCatalogAuditEvent({
        actor: `catalog-admin:${session.username}`,
        actorId: String(session.id),
        authMethod: 'catalog-session',
        action: 'catalog.logout',
        targetType: 'catalog-admin-session',
        outcome: 'success',
      });
    });
  }

  function listCatalogAdmins() {
    return catalogDb
      .prepare(
        `SELECT id, username, display_name AS displayName, is_disabled AS isDisabled,
                has_default_password AS hasDefaultPassword, created_at AS createdAt
         FROM catalog_users ORDER BY id ASC`
      )
      .all()
      .map(mapCatalogUser);
  }

  function createCatalogAdmin({ username, displayName = '', password } = {}, actorUsername = 'admin') {
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (cleanUsername.length < 3 || cleanUsername.length > 80 || /\s/.test(cleanUsername)) {
      throw new LedgerError('Username must be 3–80 characters with no spaces.', 400);
    }
    const minPwLen = getEffectiveMinPasswordLength(8);
    if (typeof password !== 'string' || password.length < minPwLen || password.length > 128) {
      throw new LedgerError(`Password must be ${minPwLen}–128 characters long.`, 400);
    }
    const cleanDisplay = String(displayName || '').trim() || cleanUsername;
    try {
      const info = catalogDb
        .prepare(
          `INSERT INTO catalog_users (username, display_name, password_hash, is_disabled, has_default_password, created_at)
           VALUES (?, ?, ?, 0, 0, ?)`
        )
        .run(cleanUsername, cleanDisplay, hashPassword(password), utcNowIso());
      recordCatalogEvent(actorUsername, 'catalog.admin_create', cleanUsername, cleanDisplay);
      return listCatalogAdmins().find((u) => u.id === Number(info.lastInsertRowid));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That Catalog Administrator username already exists.', 409);
      }
      throw err;
    }
  }

  function setCatalogAdminDisabled(targetId, isDisabled, actingUserId, actorUsername = 'admin') {
    const id = Number(targetId);
    const nextDisabled = Boolean(isDisabled);
    if (id === Number(actingUserId) && nextDisabled) {
      throw new LedgerError('You cannot disable your own Catalog Administrator account.', 400);
    }
    if (nextDisabled) {
      const otherActive = Number(
        catalogDb
          .prepare('SELECT COUNT(*) AS count FROM catalog_users WHERE is_disabled = 0 AND id != ?')
          .get(id).count
      );
      if (otherActive === 0) {
        throw new LedgerError('At least one active Catalog Administrator is required.', 400);
      }
    }
    catalogDb.prepare('UPDATE catalog_users SET is_disabled = ? WHERE id = ?').run(
      nextDisabled ? 1 : 0,
      id
    );
    if (nextDisabled) {
      catalogDb.prepare('DELETE FROM catalog_sessions WHERE user_id = ?').run(id);
    }
    const target = listCatalogAdmins().find((u) => u.id === id);
    if (!target) throw new LedgerError('Catalog Administrator not found.', 404);
    recordCatalogEvent(
      actorUsername,
      nextDisabled ? 'catalog.admin_disable' : 'catalog.admin_enable',
      target.username,
      target.displayName
    );
    return target;
  }

  function updateCatalogAdmin(
    targetId,
    { username, displayName, password, isDisabled } = {},
    actingUserId,
    actorUsername = 'admin',
    currentRawToken = ''
  ) {
    const id = Number(targetId);
    const existing = catalogDb
      .prepare(
        `SELECT id, username, display_name AS displayName, is_disabled AS isDisabled
         FROM catalog_users WHERE id = ?`
      )
      .get(id);
    if (!existing) throw new LedgerError('Catalog Administrator not found.', 404);

    let nextUsername = existing.username;
    if (username !== undefined) {
      const cleanUsername = typeof username === 'string' ? username.trim() : '';
      if (cleanUsername.length < 3 || cleanUsername.length > 80 || /\s/.test(cleanUsername)) {
        throw new LedgerError('Username must be 3–80 characters with no spaces.', 400);
      }
      nextUsername = cleanUsername;
    }

    let nextDisplay = existing.displayName;
    if (displayName !== undefined) {
      nextDisplay = String(displayName || '').trim().slice(0, 120) || nextUsername;
    }

    let passwordChanged = false;
    let nextPasswordHash = null;
    if (password !== undefined && password !== '') {
      const minPwLen = getEffectiveMinPasswordLength(8);
      if (typeof password !== 'string' || password.length < minPwLen || password.length > 128) {
        throw new LedgerError(`Password must be ${minPwLen}–128 characters long.`, 400);
      }
      nextPasswordHash = hashPassword(password);
      passwordChanged = true;
    }

    let nextDisabled = Boolean(existing.isDisabled);
    if (isDisabled !== undefined) {
      nextDisabled = Boolean(isDisabled);
      if (id === Number(actingUserId) && nextDisabled) {
        throw new LedgerError('You cannot disable your own Catalog Administrator account.', 400);
      }
      if (nextDisabled) {
        const otherActive = Number(
          catalogDb
            .prepare('SELECT COUNT(*) AS count FROM catalog_users WHERE is_disabled = 0 AND id != ?')
            .get(id).count
        );
        if (otherActive === 0) {
          throw new LedgerError('At least one active Catalog Administrator is required.', 400);
        }
      }
    }

    try {
      if (passwordChanged) {
        catalogDb
          .prepare(
            `UPDATE catalog_users
             SET username = ?, display_name = ?, password_hash = ?, has_default_password = 0, is_disabled = ?
             WHERE id = ?`
          )
          .run(nextUsername, nextDisplay, nextPasswordHash, nextDisabled ? 1 : 0, id);
      } else {
        catalogDb
          .prepare(
            `UPDATE catalog_users
             SET username = ?, display_name = ?, is_disabled = ?
             WHERE id = ?`
          )
          .run(nextUsername, nextDisplay, nextDisabled ? 1 : 0, id);
      }
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That Catalog Administrator username already exists.', 409);
      }
      throw err;
    }

    if (nextDisabled) {
      catalogDb.prepare('DELETE FROM catalog_sessions WHERE user_id = ?').run(id);
    } else if (passwordChanged) {
      if (id === Number(actingUserId) && currentRawToken) {
        catalogDb
          .prepare('DELETE FROM catalog_sessions WHERE user_id = ? AND token_hash != ?')
          .run(id, hashToken(currentRawToken));
      } else {
        catalogDb.prepare('DELETE FROM catalog_sessions WHERE user_id = ?').run(id);
      }
    }

    const updated = listCatalogAdmins().find((u) => u.id === id);
    const changes = {};
    if (existing.username !== updated.username) changes.username = { from: existing.username, to: updated.username };
    if (existing.displayName !== updated.displayName) changes.displayName = { from: existing.displayName, to: updated.displayName };
    if (Boolean(existing.isDisabled) !== updated.isDisabled) changes.isDisabled = { from: Boolean(existing.isDisabled), to: updated.isDisabled };
    if (passwordChanged) changes.passwordChanged = true;

    recordCatalogEvent(actorUsername, 'catalog.admin_update', updated.username, updated.displayName, changes);
    return updated;
  }

  function changeCatalogAdminPassword(userId, { currentPassword, newPassword } = {}, currentRawToken = '') {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw new LedgerError('Current password is required.', 400);
    }
    const minNewPwLen = getEffectiveMinPasswordLength(8);
    if (typeof newPassword !== 'string' || newPassword.length < minNewPwLen || newPassword.length > 128) {
      throw new LedgerError(`New password must be ${minNewPwLen}–128 characters long.`, 400);
    }
    const row = catalogDb
      .prepare('SELECT id, username, password_hash AS passwordHash FROM catalog_users WHERE id = ?')
      .get(Number(userId));
    if (!row) throw new LedgerError('Catalog Administrator not found.', 404);
    if (!verifyPassword(currentPassword, row.passwordHash)) {
      recordCatalogAuditEvent({
        actor: `catalog-admin:${row.username}`,
        actorId: String(row.id),
        authMethod: 'catalog-session',
        action: 'catalog.password_change_denied',
        targetType: 'catalog-admin',
        targetId: String(row.id),
        outcome: 'denied',
        reasonCode: 'CURRENT_PASSWORD_INVALID',
      });
      throw new LedgerError('Current password is incorrect.', 401);
    }
    withCatalogTransaction(() => {
      catalogDb
        .prepare('UPDATE catalog_users SET password_hash = ?, has_default_password = 0 WHERE id = ?')
        .run(hashPassword(newPassword), row.id);
      if (currentRawToken) {
        catalogDb
          .prepare('DELETE FROM catalog_sessions WHERE user_id = ? AND token_hash != ?')
          .run(row.id, hashToken(currentRawToken));
      }
      recordCatalogAuditEvent({
        actorId: String(row.id),
        actor: `catalog-admin:${row.username}`,
        authMethod: 'catalog-session',
        action: 'catalog.password_change',
        targetType: 'catalog-admin',
        targetId: String(row.id),
        outcome: 'success',
        details: { username: row.username },
      });
    });
    return listCatalogAdmins().find((u) => u.id === Number(row.id));
  }

  function recoverCatalogAdminBreakGlass({
    username,
    newPassword,
    operatorReason,
    confirmLocalOfflineAuthority = false,
  } = {}) {
    if (confirmLocalOfflineAuthority !== true) {
      throw new LedgerError(
        'Break-glass Catalog Administrator recovery requires explicit local offline authority confirmation.',
        403,
        'BREAK_GLASS_LOCAL_AUTHORITY_REQUIRED'
      );
    }
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername) {
      throw new LedgerError('Target Catalog Administrator username is required.', 400, 'BREAK_GLASS_USERNAME_REQUIRED');
    }
    const cleanReason = String(operatorReason || '').trim();
    if (cleanReason.length < 10) {
      throw new LedgerError('Break-glass recovery requires an operator reason of at least 10 characters.', 400, 'BREAK_GLASS_REASON_REQUIRED');
    }
    const minPwLen = Math.max(12, getEffectiveMinPasswordLength(12));
    if (
      typeof newPassword !== 'string' ||
      newPassword.length < minPwLen ||
      newPassword.length > 128 ||
      newPassword.toLowerCase() === 'admin'
    ) {
      throw new LedgerError(
        `Break-glass replacement password must be ${minPwLen}–128 characters and cannot be "admin".`,
        400,
        'BREAK_GLASS_PASSWORD_INVALID'
      );
    }
    return withCatalogTransaction(() => {
      const row = catalogDb
        .prepare('SELECT id, username, display_name AS displayName, is_disabled AS isDisabled FROM catalog_users WHERE username = ? COLLATE NOCASE')
        .get(cleanUsername);
      if (!row) {
        throw new LedgerError(
          `Catalog Administrator "${cleanUsername}" does not exist; break-glass recovery never creates new accounts.`,
          404,
          'BREAK_GLASS_ADMIN_NOT_FOUND'
        );
      }
      catalogDb
        .prepare('UPDATE catalog_users SET password_hash = ?, is_disabled = 0, has_default_password = 0 WHERE id = ?')
        .run(hashPassword(newPassword), row.id);
      catalogDb.prepare('DELETE FROM catalog_sessions WHERE user_id = ?').run(row.id);
      catalogDb.prepare("UPDATE catalog_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
      recordCatalogAuditEvent({
        actorId: String(row.id),
        actor: `local-break-glass:${row.username}`,
        authMethod: 'local-offline-break-glass',
        action: 'catalog.admin_break_glass_recovery',
        targetType: 'catalog-admin',
        targetId: String(row.id),
        outcome: 'success',
        details: {
          username: row.username,
          wasDisabled: Boolean(row.isDisabled),
          operatorReason: cleanReason,
          sessionsRevoked: true,
        },
      });
      return {
        id: Number(row.id),
        username: row.username,
        displayName: row.displayName,
        wasDisabled: Boolean(row.isDisabled),
        recovered: true,
      };
    });
  }

  /* ---------------- Systems Registry & DB Lifecycle ---------------- */

  function getPackageSigningSecret() {
    return (
      catalogDb
        .prepare('SELECT package_signing_secret AS secret FROM catalog_settings WHERE id = 1')
        .get()?.secret || ''
    );
  }

  function getDefaultSystemId() {
    const row = catalogDb
      .prepare('SELECT default_system_id AS defaultSystemId FROM catalog_settings WHERE id = 1')
      .get();
    const configuredId = row?.defaultSystemId ? Number(row.defaultSystemId) : null;
    if (configuredId) {
      const exists = catalogDb
        .prepare('SELECT id FROM systems WHERE id = ? AND is_archived = 0')
        .get(configuredId);
      if (exists) return configuredId;
    }
    // Fallback: first non-archived, non-tutorial PROD system, else first non-archived system
    const prod = catalogDb
      .prepare(
        `SELECT id FROM systems
         WHERE is_archived = 0 AND is_tutorial = 0 AND environment = 'prod'
         ORDER BY id ASC LIMIT 1`
      )
      .get();
    if (prod) return Number(prod.id);
    const anyActive = catalogDb
      .prepare('SELECT id FROM systems WHERE is_archived = 0 ORDER BY is_tutorial ASC, id ASC LIMIT 1')
      .get();
    return anyActive ? Number(anyActive.id) : null;
  }

  function setDefaultSystem(id, actorUsername = 'admin') {
    if (id === null || id === undefined || id === '') {
      catalogDb.prepare('UPDATE catalog_settings SET default_system_id = NULL, updated_at = ? WHERE id = 1').run(utcNowIso());
      recordCatalogEvent(actorUsername, 'system.clear_default', '', 'Cleared default system');
      return getDefaultSystemId();
    }
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    if (sys.isArchived) {
      throw new LedgerError('Cannot set an archived system as the default Sign-In system.', 400);
    }
    catalogDb
      .prepare('UPDATE catalog_settings SET default_system_id = ?, updated_at = ? WHERE id = 1')
      .run(sys.id, utcNowIso());
    recordCatalogEvent(actorUsername, 'system.set_default', sys.slug, sys.name, {
      environment: sys.environment,
    });
    return sys.id;
  }

  function listErpModules(erpGuid) {
    const clean = String(erpGuid || '').trim();
    if (!clean) return [];
    return catalogDb
      .prepare(
        `SELECT id, module_guid AS moduleGuid, erp_guid AS erpGuid, module_type AS moduleType,
                display_name AS displayName, status, db_filename AS dbFilename,
                path_generation_id AS pathGenerationId,
                created_at AS createdAt, updated_at AS updatedAt
         FROM erp_modules
         WHERE erp_guid = ?
         ORDER BY CASE module_type
           WHEN 'books' THEN 0
           WHEN 'leases' THEN 1
           WHEN 'loans' THEN 2
           WHEN 'stock' THEN 3
           WHEN 'payroll' THEN 4
           WHEN 'treasury' THEN 5
           WHEN 'payables' THEN 6
           WHEN 'tax' THEN 7
           WHEN 'assets' THEN 8
           WHEN 'projects' THEN 9
           WHEN 'investments' THEN 10
           ELSE 99 END ASC`
      )
      .all(clean)
      .map((r) => ({
        id: Number(r.id),
        moduleGuid: r.moduleGuid,
        erpGuid: r.erpGuid,
        moduleType: r.moduleType,
        displayName: r.displayName,
        status: r.status,
        dbFilename: r.dbFilename,
        pathGenerationId: r.pathGenerationId || '',
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
  }

  function mapSystemRow(row, { includeStats = false, defaultSystemId = undefined } = {}) {
    if (!row) return null;
    const defId = defaultSystemId !== undefined ? defaultSystemId : getDefaultSystemId();
    const erpGuid = row.erpGuid || '';
    const modules = erpGuid ? listErpModules(erpGuid) : [];
    const base = {
      id: Number(row.id),
      erpGuid,
      pathGenerationId: row.pathGenerationId || '',
      erpDbFilename: row.erpDbFilename || (erpGuid ? `erps/${erpGuid}/erp.db` : ''),
      erpMigrated: Boolean(row.erpMigrated),
      slug: row.slug,
      name: row.name,
      dbFilename: row.dbFilename,
      attachmentsDirname: row.attachmentsDirname,
      currency: row.currency || DEFAULT_CURRENCY,
      accountingMethod: row.accountingMethod || DEFAULT_ACCOUNTING_METHOD,
      fiscalYearStart: row.fiscalYearStart || '',
      fiscalYearEnd: row.fiscalYearEnd || '',
      description: row.description || '',
      isArchived: Boolean(row.isArchived),
      isTutorial: Boolean(row.isTutorial),
      environment: VALID_ENVIRONMENTS.has(String(row.environment || '').toLowerCase())
        ? String(row.environment).toLowerCase()
        : 'prod',
      pipelineId: row.pipelineId ? Number(row.pipelineId) : null,
      pipelineName: row.pipelineName || '',
      isDefault: defId !== null && Number(row.id) === Number(defId),
      enabledModules: (() => {
        try {
          const OPTIONAL_MODULES = ERP_MODULE_TYPES.filter((m) => m !== 'books');
          const parsed = JSON.parse(row.enabledModulesJson || '["leases","loans","stock","payroll"]');
          return Array.isArray(parsed)
            ? parsed.filter((m) => OPTIONAL_MODULES.includes(m))
            : ['leases', 'loans', 'stock', 'payroll'];
        } catch {
          return ['leases', 'loans', 'stock', 'payroll'];
        }
      })(),
      modules,
      createdAt: row.createdAt,
    };
    if (includeStats) {
      const { dbPath } = getSystemPaths(base);
      try {
        const stat = fs.statSync(dbPath);
        base.dbSizeBytes = stat.size;
      } catch {
        base.dbSizeBytes = 0;
      }
      try {
        const ctx = getSystemContext(base.slug);
        base.entryCount = Number(
          ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count
        );
        base.userCount = Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM users').get().count);
      } catch {
        base.entryCount = 0;
        base.userCount = 0;
      }
    }
    return base;
  }

  const SYSTEM_SELECT_SQL = `
    SELECT s.id, s.erp_guid AS erpGuid, s.erp_db_filename AS erpDbFilename, s.erp_migrated AS erpMigrated,
           s.path_generation_id AS pathGenerationId,
           s.slug, s.name, s.db_filename AS dbFilename, s.attachments_dirname AS attachmentsDirname,
           s.currency, s.accounting_method AS accountingMethod, s.fiscal_year_start AS fiscalYearStart,
           s.fiscal_year_end AS fiscalYearEnd, s.description, s.is_archived AS isArchived,
           s.is_tutorial AS isTutorial, s.environment, s.pipeline_id AS pipelineId,
           s.enabled_modules_json AS enabledModulesJson,
           COALESCE(p.name, '') AS pipelineName, s.created_at AS createdAt
    FROM systems s
    LEFT JOIN system_pipelines p ON p.id = s.pipeline_id
  `;

  function listSystems({ includeArchived = false, includeStats = false } = {}) {
    const defId = getDefaultSystemId();
    const rows = catalogDb
      .prepare(
        `${SYSTEM_SELECT_SQL}
         ORDER BY s.is_archived ASC, s.is_tutorial ASC,
                  CASE s.environment WHEN 'prod' THEN 0 WHEN 'test' THEN 1 WHEN 'dev' THEN 2 ELSE 3 END ASC,
                  s.id ASC`
      )
      .all();
    const mapped = rows.map((r) => mapSystemRow(r, { includeStats, defaultSystemId: defId }));
    return includeArchived ? mapped : mapped.filter((s) => !s.isArchived);
  }

  function getSystemBySlug(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    if (!clean) return null;
    const row = catalogDb.prepare(`${SYSTEM_SELECT_SQL} WHERE s.slug = ?`).get(clean);
    return mapSystemRow(row);
  }

  function getSystemById(id) {
    const num = Number(id);
    if (!Number.isInteger(num) || num <= 0) return null;
    const row = catalogDb.prepare(`${SYSTEM_SELECT_SQL} WHERE s.id = ?`).get(num);
    return mapSystemRow(row);
  }

  function getSystemByErpGuid(erpGuid) {
    const clean = String(erpGuid || '').trim();
    if (!clean) return null;
    const row = catalogDb.prepare(`${SYSTEM_SELECT_SQL} WHERE s.erp_guid = ?`).get(clean);
    return mapSystemRow(row);
  }

  function assertSystemBaseReservation(sys, generation, allowedStates = ['reserved', 'active']) {
    const booksModule = (sys.modules || []).find((module) => module.moduleType === 'books');
    assertReservedTarget(generation, {
      targetRole: 'system-directory',
      relativePath: `systems/${sys.slug}`,
      allowedStates,
    });
    assertReservedTarget(generation, {
      targetRole: 'attachments-directory',
      relativePath: `systems/${sys.attachmentsDirname}`,
      allowedStates,
    });
    assertReservedDatabaseTargets(
      generation,
      'books-database',
      `systems/${sys.dbFilename}`,
      booksModule?.moduleGuid || null,
      booksModule ? 'books' : null,
      allowedStates
    );
    assertReservedTarget(generation, {
      targetRole: 'erp-directory',
      relativePath: `erps/${sys.erpGuid}`,
      allowedStates,
    });
    assertReservedDatabaseTargets(generation, 'erp-database', sys.erpDbFilename, null, null, allowedStates);
  }

  function attachErpStoreToContext(ctx, sys, { creationCapability = null } = {}) {
    if (!ctx || !sys || ctx.erpStore) return ctx;
    const generation = readSystemPathGeneration(sys);
    const { erpDir, erpDbPath } = getSystemPaths(sys);
    if (erpDbPath) {
      if (generation) {
        try {
          assertSystemBaseReservation(sys, generation);
        } catch (error) {
          markGenerationManualRepair(generation);
          throw error;
        }
      }
      if (!catalogPathExists(erpDbPath) && (!generation || generation.lifecycleState !== 'provisioning')) {
        markGenerationManualRepair(generation);
        throw new LedgerError('An active system is missing its reserved ERP database; manual repair is required.', 409);
      }
      // This helper is reached by many Catalog callers, not only the explicit
      // module-provisioning workflow. Protect every lazy ERP open/create path.
      const trustPlan = preflightModuleProvisioningStorage(sys, [], {
        includeSystemDatabaseSidecars: false,
      });
      const erpSidecarsAbsentBeforeOpen = [
        `${erpDbPath}-wal`,
        `${erpDbPath}-shm`,
        `${erpDbPath}-journal`,
      ].filter((sidecar) => !catalogPathExists(sidecar));
      let erpDb = null;
      try {
        erpDb = openErpDatabase(erpDbPath, {
          erpGuid: sys.erpGuid,
          systemSlug: sys.slug,
          systemName: sys.name,
          creationCapability,
        });
        ctx.erpStore = createErpStore(erpDb, {
          erpGuid: sys.erpGuid,
          systemSlug: sys.slug,
          systemName: sys.name,
          booksDb: ctx.db,
          modules: sys.modules,
        });
        ctx.audit?.setGovernanceModeProvider?.(
          () => ctx.erpStore?.getEntityContext?.()?.governanceMode || null,
        );
        if (!sys.erpMigrated) {
          catalogDb.prepare('UPDATE systems SET erp_migrated = 1 WHERE id = ?').run(sys.id);
          sys.erpMigrated = true;
        }
      } catch (error) {
        try {
          erpDb?.close();
        } catch {
          // Preserve the original ERP context-opening failure.
        }
        for (const sidecar of erpSidecarsAbsentBeforeOpen) {
          if (catalogPathExists(sidecar) && !trustPlan.createdFiles.includes(sidecar)) {
            trustPlan.createdFiles.push(sidecar);
          }
        }
        rollbackNewCatalogPaths(trustPlan.createdFiles, trustPlan.createdDirectories);
        markGenerationManualRepair(generation);
        throw error;
      }
    }
    return ctx;
  }

  function getSystemContext(slug) {
    const sys = getSystemBySlug(slug);
    if (!sys) {
      throw new LedgerError(`Bookkeeping system "${slug}" not found.`, 404);
    }
    const generation = readSystemPathGeneration(sys);
    if (generation) {
      try {
        assertSystemBaseReservation(sys, generation);
      } catch (error) {
        markGenerationManualRepair(generation);
        throw error;
      }
    }

    const { dbPath, attachmentsDir } = getSystemPaths(sys);
    if (!catalogPathExists(dbPath)) {
      markGenerationManualRepair(generation);
      throw new LedgerError('Books database is missing; refusing to create or adopt a replacement outside the provisioning preflight.', 409);
    }
    if (!catalogPathExists(attachmentsDir)) {
      markGenerationManualRepair(generation);
      throw new LedgerError('The registered attachments directory is missing; refusing to recreate it outside the provisioning preflight.', 409);
    }

    if (contextCache.has(sys.slug)) {
      const entry = contextCache.get(sys.slug);
      entry.lastAccess = Date.now();
      contextCache.delete(sys.slug);
      contextCache.set(sys.slug, entry);
      entry.ctx.system = sys;
      try {
        attachErpStoreToContext(entry.ctx, sys);
        return entry.ctx;
      } catch (error) {
        closeSystemContext(sys.slug);
        throw error;
      }
    }
    pruneContextCache();
    // Validate the complete Books/ERP/attachment storage set before
    // createDatabase() can create or open any tenant path.
    const storagePlan = preflightModuleProvisioningStorage(sys, [], {
      includeSystemDatabaseSidecars: true,
    });
    let db = null;
    let ctx = null;
    try {
      db = createDatabase(dbPath, { attachmentsDir, writeSetupTokenFile: false });
      ctx = buildSystemContext(db, { taxOptions });
      attachErpStoreToContext(ctx, sys);
      ctx.system = sys;
      contextCache.set(sys.slug, { ctx, lastAccess: Date.now() });
      return ctx;
    } catch (error) {
      try {
        ctx?.erpStore?.close?.();
      } catch {
        // Preserve the original context-opening failure.
      }
      try {
        db?.close();
      } catch {
        // Preserve the original context-opening failure.
      }
      for (const sidecar of storagePlan.sidecarsToClean) {
        if (catalogPathExists(sidecar) && !storagePlan.createdFiles.includes(sidecar)) {
          storagePlan.createdFiles.push(sidecar);
        }
      }
      rollbackNewCatalogPaths(storagePlan.createdFiles, storagePlan.createdDirectories);
      throw error;
    }
  }

  function closeSystemContext(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    const entry = contextCache.get(clean);
    if (entry) {
      try {
        entry.ctx.erpStore?.close?.();
        entry.ctx.db.close();
      } catch {
        // ignore
      }
      contextCache.delete(clean);
    }
  }

  function catalogPathExists(target) {
    try {
      fs.lstatSync(target);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  function preflightNewSystemDestinations({
    slug,
    dbPath,
    attachmentsDir,
    additionalDirectories = [],
    additionalAbsentDirectories = [],
    additionalAbsentFiles = [],
    additionalDatabasePaths = [],
    label,
  }) {
    const systemDir = catalogStoragePath(`systems/${slug}`, `${label} system directory`);
    const databasePaths = [dbPath, ...additionalDatabasePaths];
    const sidecars = databasePaths.flatMap((databasePath) => [
      `${databasePath}-wal`,
      `${databasePath}-shm`,
      `${databasePath}-journal`,
    ]);
    let verifiedDirectories = null;
    if (options.requireStorageTrust === true) {
      const rootManifest = options.storageTrustAuditor.auditTargets([canonicalDataDir]);
      if (!hasCompleteStorageTrustManifest([canonicalDataDir], [], rootManifest)) {
        throw new Error(`A complete DATA_DIR trust manifest is required before ${label.toLowerCase()} can create Catalog storage.`);
      }
      verifiedDirectories = new Set(rootManifest.manifest
        .filter((entry) => entry.objectType === 'directory')
        .map((entry) => entry.path));
    }
    for (const destination of [systemDir, ...additionalAbsentDirectories, ...additionalAbsentFiles, ...databasePaths, ...sidecars, attachmentsDir]) {
      if (catalogPathExists(destination)) {
        throw new LedgerError(`${label} destination already exists; refusing to adopt or overwrite Catalog storage: ${destination}`, 409);
      }
    }
    return {
      systemDir,
      additionalDirectories,
      additionalAbsentDirectories,
      additionalAbsentFiles,
      databasePaths,
      sidecars,
      verifiedDirectories,
      createdDirectories: [],
      createdFiles: [],
    };
  }

  function injectProvisioningFault(boundary, phase, detail = {}) {
    if (process.env.NODE_ENV !== 'test' || typeof options.provisioningFaultInjector !== 'function') return;
    options.provisioningFaultInjector({ boundary, phase, ...detail });
  }

  function ensureNewCatalogDirectory(target, verifiedDirectories, createdDirectories) {
    const relative = path.relative(canonicalDataDir, target);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new LedgerError('New Catalog directory is outside the canonical DATA_DIR.', 409);
    }
    let current = canonicalDataDir;
    for (const component of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      if (catalogPathExists(current)) {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new LedgerError('A Catalog directory parent changed filesystem type: ' + current, 409);
        }
        if (verifiedDirectories
          && !verifiedDirectories.has(current)
          && !createdDirectories.includes(current)) {
          throw new LedgerError('A Catalog directory was neither present in the preflight trust manifest nor created by this operation: ' + current, 409);
        }
        continue;
      }
      // Single-component creation prevents recursive mkdir from adopting a
      // path that appeared after the trust preflight.
      const relPath = path.relative(canonicalDataDir, current).split(path.sep).join('/');
      injectProvisioningFault('mkdir', 'before', { target: current, relativePath: relPath });
      fs.mkdirSync(current, { mode: 0o700 });
      createdDirectories.push(current);
      injectProvisioningFault('mkdir', 'after', { target: current, relativePath: relPath });
    }
  }

  function reserveNewCatalogDatabase(dbPath, createdFiles) {
    const relPath = path.relative(canonicalDataDir, dbPath).split(path.sep).join('/');
    injectProvisioningFault('open-db', 'before', { target: dbPath, relativePath: relPath });
    const fd = fs.openSync(dbPath, 'wx', 0o600);
    fs.closeSync(fd);
    createdFiles.push(dbPath);
    injectProvisioningFault('open-db', 'after', { target: dbPath, relativePath: relPath });
  }

  function writeNewCatalogFile(target, data, label) {
    const parent = path.dirname(target);
    const parentStat = fs.lstatSync(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new LedgerError(`${label} parent is not a trusted directory: ${parent}`, 409);
    }
    if (options.requireStorageTrust === true) {
      const rootManifest = options.storageTrustAuditor.auditTargets([canonicalDataDir]);
      if (!hasCompleteStorageTrustManifest([canonicalDataDir], [], rootManifest)
        || !rootManifest.manifest.some((entry) => entry.path === parent && entry.objectType === 'directory')) {
        throw new Error(`A complete DATA_DIR trust manifest covering the ${label.toLowerCase()} parent is required.`);
      }
    }
    if (catalogPathExists(target)) {
      throw new LedgerError(`${label} destination already exists; refusing to overwrite: ${target}`, 409);
    }
    let fd = null;
    let created = false;
    let writeError = null;
    try {
      const relPath = path.relative(canonicalDataDir, target).split(path.sep).join('/');
      injectProvisioningFault('write-file', 'before', { target, relativePath: relPath, label });
      fd = fs.openSync(target, 'wx', 0o600);
      created = true;
      fs.writeFileSync(fd, data);
      injectProvisioningFault('write-file', 'after', { target, relativePath: relPath, label });
    } catch (error) {
      writeError = error;
    }
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (error) {
        if (!writeError) writeError = error;
      }
    }
    if (writeError) {
      if (created) fs.rmSync(target, { force: true });
      throw writeError;
    }
  }

  function rollbackNewCatalogPaths(createdFiles, createdDirectories) {
    // Best-effort physical cleanup must never prevent the caller from running
    // its generation-level cleanup. That second phase verifies every reserved
    // claim and records manual_repair when an owned path cannot be removed.
    for (const file of [...createdFiles].reverse()) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // Preserve the original operation failure; generation cleanup records
        // whether this path still requires manual repair.
      }
    }
    for (const directory of [...createdDirectories].reverse()) {
      try {
        fs.rmdirSync(directory);
      } catch {
        // Remove only directories created by this attempt, and only when empty.
        // Generation cleanup records any directory that remains.
      }
    }
  }

  function preflightModuleProvisioningStorage(sys, moduleTypes) {
    let verifiedDirectories = null;
    if (options.requireStorageTrust === true) {
      const rootManifest = options.storageTrustAuditor.auditTargets([canonicalDataDir]);
      if (!hasCompleteStorageTrustManifest([canonicalDataDir], [], rootManifest)) {
        throw new Error('A complete DATA_DIR trust manifest is required before ERP module provisioning.');
      }
      verifiedDirectories = new Set(rootManifest.manifest
        .filter((entry) => entry.objectType === 'directory')
        .map((entry) => entry.path));
    }

    const paths = getSystemPaths(sys);
    const plan = {
      verifiedDirectories,
      createdDirectories: [],
      createdFiles: [],
      databasePaths: [],
      sidecarsToClean: [],
    };
    try {
      const assertRegularFileOrAbsent = (target, label, required = false) => {
        if (!catalogPathExists(target)) {
          if (required) throw new LedgerError(`${label} is missing; refusing to create or adopt a replacement during module provisioning: ${target}`, 409);
          return false;
        }
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new LedgerError(`${label} is not a regular non-symlink file: ${target}`, 409);
        }
        return true;
      };
      assertRegularFileOrAbsent(paths.dbPath, 'Books database', true);
      ensureNewCatalogDirectory(paths.attachmentsDir, verifiedDirectories, plan.createdDirectories);
      if (paths.erpDbPath) {
        ensureNewCatalogDirectory(paths.erpDir, verifiedDirectories, plan.createdDirectories);
        if (!assertRegularFileOrAbsent(paths.erpDbPath, 'ERP database')) {
          reserveNewCatalogDatabase(paths.erpDbPath, plan.createdFiles);
        }
        plan.databasePaths.push(paths.erpDbPath);
      }

      for (const moduleType of moduleTypes) {
        const storageDir = moduleType === 'leases' ? 'leasing' : moduleType;
        const dbFile = catalogDatabasePath(`apps/${storageDir}/${sys.slug}.db`, 'Module database path');
        ensureNewCatalogDirectory(path.dirname(dbFile), verifiedDirectories, plan.createdDirectories);
        if (!assertRegularFileOrAbsent(dbFile, 'Satellite module database')) {
          reserveNewCatalogDatabase(dbFile, plan.createdFiles);
        }
        plan.databasePaths.push(dbFile);
      }

      plan.databasePaths.unshift(paths.dbPath);
      for (const databasePath of plan.databasePaths) {
        for (const suffix of ['-wal', '-shm', '-journal']) {
          const sidecar = `${databasePath}${suffix}`;
          if (!catalogPathExists(sidecar)) plan.sidecarsToClean.push(sidecar);
          assertRegularFileOrAbsent(sidecar, 'SQLite sidecar');
        }
      }
      return plan;
    } catch (error) {
      rollbackNewCatalogPaths(plan.createdFiles, plan.createdDirectories);
      throw error;
    }
  }

  function generateUniqueSlug(name) {
    const base = slugifySystemName(name);
    let candidate = base;
    let i = 2;
    // Filesystem collisions are rejected by preflightNewSystemDestinations().
    // Do not silently choose a different slug when an unregistered stale DB
    // already occupies the requested destination.
    while (getSystemBySlug(candidate)) {
      candidate = `${base}-${i}`;
      i++;
    }

    return candidate;
  }

  function buildSystemReservationTargets({ slug, dbFilename, attachmentsDirname, erpGuid, erpDbFilename, moduleGuidsByType }) {
    const targets = [
      { targetRole: 'system-directory', relativePath: `systems/${slug}` },
      { targetRole: 'attachments-directory', relativePath: `systems/${attachmentsDirname}` },
      { targetRole: 'erp-directory', relativePath: `erps/${erpGuid}` },
    ];

    const addDatabaseTargets = (targetRole, relativePath, moduleGuid = null, moduleType = null) => {
      targets.push({ targetRole, relativePath, moduleGuid, moduleType });
      for (const suffix of ['-wal', '-shm', '-journal']) {
        targets.push({
          targetRole: targetRole + suffix,
          relativePath: relativePath + suffix,
          moduleGuid,
          moduleType,
        });
      }
    };

    const booksGuid = moduleGuidsByType.books;
    if (!booksGuid) throw new LedgerError('A reserved Books module identity is required.', 500);
    addDatabaseTargets('books-database', `systems/${dbFilename}`, booksGuid, 'books');
    addDatabaseTargets('erp-database', erpDbFilename);

    for (const moduleType of ERP_MODULE_TYPES) {
      if (moduleType === 'books') continue;
      const moduleGuid = moduleGuidsByType[moduleType];
      if (!moduleGuid) throw new LedgerError(`A reserved module identity is missing for ${moduleType}.`, 500);
      const appDir = moduleType === 'leases' ? 'leasing' : moduleType;
      addDatabaseTargets('module-database', `apps/${appDir}/${slug}.db`, moduleGuid, moduleType);
      if (moduleType === 'leases') {
        addDatabaseTargets('module-database-legacy-alias', `apps/leases/${slug}.db`, moduleGuid, moduleType);
      }
    }

    return targets;
  }

  function sortReservationTargets(targets) {
    return targets.map((target) => ({
      targetRole: target.targetRole,
      moduleGuid: target.moduleGuid || null,
      moduleType: target.moduleType || null,
      relativePath: target.relativePath,
    })).sort((left, right) => {
      const leftKey = [left.targetRole, left.moduleGuid || '', left.moduleType || '', left.relativePath].join('\\0');
      const rightKey = [right.targetRole, right.moduleGuid || '', right.moduleType || '', right.relativePath].join('\\0');
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
  }

  function assertProvisioningReservation(reservation) {
    if (!reservation?.generationId || !reservation?.erpGuid || !reservation?.moduleGuidsByType) {
      throw new LedgerError('A complete Catalog path-generation reservation is required before system registration.', 409);
    }
    const generation = pathReservations.read({
      generationId: reservation.generationId,
      erpGuid: reservation.erpGuid,
    });
    if (!generation || generation.lifecycleState !== 'provisioning') {
      throw new LedgerError('The Catalog path generation is not in the provisioning state.', 409);
    }
    const expected = sortReservationTargets(buildSystemReservationTargets(reservation));
    const actual = sortReservationTargets(generation.claims);
    if (JSON.stringify(expected) !== JSON.stringify(actual) ||
        generation.claims.some((claim) => claim.state !== 'reserved')) {
      throw new LedgerError('The Catalog path-generation claims do not match the complete system target manifest.', 409);
    }
    return generation;
  }

  function readSystemPathGeneration(sys, {
    required = false,
    allowedStates = ['provisioning', 'active'],
  } = {}) {
    const generationId = String(sys?.pathGenerationId || sys?.path_generation_id || '').trim();
    const erpGuid = String(sys?.erpGuid || sys?.erp_guid || '').trim();
    if (!generationId) {
      if (required) {
        throw new LedgerError('This system has no path-generation reservation; new target provisioning is blocked pending legacy disposition.', 409);
      }
      return null;
    }
    const generation = pathReservations.read({ generationId, erpGuid });
    if (!generation || !allowedStates.includes(generation.lifecycleState)) {
      throw new LedgerError('The system path generation is missing or is not in an allowed lifecycle state.', 409);
    }
    return generation;
  }

  function markGenerationManualRepair(generation) {
    if (!generation || generation.lifecycleState !== 'active') return;
    try {
      pathReservations.transition({
        generationId: generation.generationId,
        erpGuid: generation.erpGuid,
        action: 'manual_repair',
      });
    } catch {
      // Existing claims remain blocking if the diagnostic transition fails.
    }
  }

  function assertReservedTarget(generation, { targetRole, relativePath, moduleGuid = null, moduleType = null, allowedStates = ['reserved', 'active'] }) {
    if (!generation) throw new LedgerError('A path-generation reservation is required for this target.', 409);
    const claim = generation.claims.find((candidate) =>
      candidate.targetRole === targetRole &&
      (candidate.moduleGuid || null) === (moduleGuid || null) &&
      (candidate.moduleType || null) === (moduleType || null) &&
      candidate.relativePath === relativePath
    );
    if (!claim || !allowedStates.includes(claim.state)) {
      throw new LedgerError(`The target ${targetRole} is not reserved by this system's active path generation.`, 409);
    }
    return claim;
  }

  function assertReservedDatabaseTargets(generation, targetRole, relativePath, moduleGuid = null, moduleType = null, allowedStates = ['reserved', 'active']) {
    const roles = [targetRole, targetRole + '-wal', targetRole + '-shm', targetRole + '-journal'];
    return roles.map((role, index) => assertReservedTarget(generation, {
      targetRole: role,
      relativePath: relativePath + ['', '-wal', '-shm', '-journal'][index],
      moduleGuid,
      moduleType,
      allowedStates,
    }));
  }

  function assertLegacyPathDispositionComplete() {
    const unboundSystems = Number(
      catalogDb.prepare("SELECT COUNT(*) AS count FROM systems WHERE COALESCE(path_generation_id, '') = ''").get().count
    );
    const unboundModules = Number(
      catalogDb.prepare("SELECT COUNT(*) AS count FROM erp_modules WHERE COALESCE(path_generation_id, '') = ''").get().count
    );
    if (unboundSystems > 0 || unboundModules > 0) {
      throw new LedgerError(
        'New Catalog provisioning is blocked until existing legacy system and module paths have an approved disposition and are bound to path generations under #660.',
        409,
        'LEGACY_PATH_DISPOSITION_REQUIRED',
        { unboundSystems, unboundModules }
      );
    }
  }

  function scopeProvisioningOperationKey(scope, rawKey) {
    const cleanKey = String(rawKey || '').trim();
    if (!cleanKey) return null;
    if (cleanKey.length > 256) {
      throw new LedgerError('Idempotency-Key must not exceed 256 characters.', 400, 'INVALID_IDEMPOTENCY_KEY');
    }
    const digest = crypto.createHash('sha256')
      .update(String(scope) + '\\0' + cleanKey)
      .digest('hex');
    return `catalog-${scope}:${digest}`;
  }

  function reservationFromGeneration(generation, operationKey, existing = true) {
    const findClaim = (role) => generation.claims.find((claim) => claim.targetRole === role);
    const systemDirectory = findClaim('system-directory');
    const booksDatabase = findClaim('books-database');
    const attachmentsDirectory = findClaim('attachments-directory');
    const erpDatabase = findClaim('erp-database');
    if (!systemDirectory || !booksDatabase || !attachmentsDirectory || !erpDatabase) {
      throw new LedgerError('The stored provisioning generation has an incomplete system target manifest.', 500, 'RESERVATION_MANIFEST_INCOMPLETE');
    }
    const moduleGuidsByType = {};
    for (const claim of generation.claims) {
      if (claim.moduleGuid && claim.moduleType) moduleGuidsByType[claim.moduleType] = claim.moduleGuid;
    }
    return {
      slug: systemDirectory.relativePath.slice('systems/'.length),
      dbFilename: booksDatabase.relativePath.slice('systems/'.length),
      attachmentsDirname: attachmentsDirectory.relativePath.slice('systems/'.length),
      erpGuid: generation.erpGuid,
      erpDbFilename: erpDatabase.relativePath,
      moduleGuidsByType,
      targets: generation.claims.map((claim) => ({
        targetRole: claim.targetRole,
        relativePath: claim.relativePath,
        moduleGuid: claim.moduleGuid || null,
        moduleType: claim.moduleType || null,
      })),
      generationId: generation.generationId,
      lifecycleState: generation.lifecycleState,
      operationKey,
      existing,
    };
  }

  function reserveNewSystemPaths(name, operationKey = null, requestFingerprint = null) {
    const cleanOperationKey = operationKey || `catalog-provision:${crypto.randomUUID()}`;
    const existingGeneration = operationKey
      ? pathReservations.readByOperationKey({ operationKey: cleanOperationKey, requestFingerprint })
      : null;

    if (existingGeneration) {
      const existingReservation = reservationFromGeneration(existingGeneration, cleanOperationKey, true);
      if (existingGeneration.lifecycleState === 'active') return existingReservation;
      if (existingGeneration.lifecycleState === 'provisioning') {
        throw new LedgerError(
          'A provisioning operation with this idempotency key is already in progress.',
          409,
          'PROVISIONING_OPERATION_IN_PROGRESS',
          { generationId: existingGeneration.generationId },
        );
      }
      if (!(existingGeneration.lifecycleState === 'retired' && existingGeneration.terminalMetadata.provisioningRollback)) {
        throw new LedgerError(
          'This provisioning idempotency key is bound to a generation that requires manual or terminal disposition.',
          409,
          'PROVISIONING_OPERATION_NOT_RETRYABLE',
          { generationId: existingGeneration.generationId, lifecycleState: existingGeneration.lifecycleState },
        );
      }

      assertLegacyPathDispositionComplete();
      for (const target of existingReservation.targets) {
        const absolutePath = resolveCatalogStoragePath(resolvedDataDir, target.relativePath);
        if (lstatPathIfExists(absolutePath)) {
          throw new LedgerError(
            'A target from the previously rolled-back operation has reappeared; refusing to reuse its idempotency key.',
            409,
            'PROVISIONING_RETRY_TARGET_REAPPEARED',
            { relativePath: target.relativePath },
          );
        }
      }
      const retried = pathReservations.acquire({
        operationKey: cleanOperationKey,
        erpGuid: existingReservation.erpGuid,
        targets: existingReservation.targets,
        requestFingerprint,
      });
      if (retried.operationReused) {
        if (retried.lifecycleState === 'active') {
          return reservationFromGeneration(retried, cleanOperationKey, true);
        }
        throw new LedgerError(
          'A provisioning operation with this idempotency key is already in progress.',
          409,
          'PROVISIONING_OPERATION_IN_PROGRESS',
          { generationId: retried.generationId },
        );
      }
      return reservationFromGeneration(retried, cleanOperationKey, false);
    }

    assertLegacyPathDispositionComplete();
    const base = slugifySystemName(name);
    // The durable operation reservation owns the generated UUIDv4 identities.
    // Retries read and reuse the exact reserved tuple above; deterministic UUID
    // derivation is unnecessary and would conflict with Core's UUIDv4 contract.
    const erpGuid = crypto.randomUUID();
    const moduleGuidsByType = Object.fromEntries(
      ERP_MODULE_TYPES.map((moduleType) => [moduleType, crypto.randomUUID()])
    );

    for (let suffix = 1; suffix <= 1000; suffix += 1) {
      const slug = suffix === 1 ? base : `${base}-${suffix}`;
      if (getSystemBySlug(slug)) continue;

      const dbFilename = `${slug}.db`;
      const attachmentsDirname = `${slug}/attachments`;
      const erpDbFilename = `erps/${erpGuid}/erp.db`;
      const reservation = {
        slug,
        dbFilename,
        attachmentsDirname,
        erpGuid,
        erpDbFilename,
        moduleGuidsByType,
      };
      const targets = buildSystemReservationTargets(reservation);

      let targetExists = false;
      for (const target of targets) {
        const absolutePath = resolveCatalogStoragePath(resolvedDataDir, target.relativePath);
        if (lstatPathIfExists(absolutePath)) {
          targetExists = true;
          break;
        }
      }
      if (targetExists) {
        throw new LedgerError(
          'A reserved Catalog target already exists on disk; refusing to adopt it or silently select a different system path.',
          409,
          'PROVISIONING_TARGET_EXISTS'
        );
      }

      try {
        const generation = pathReservations.acquire({
          operationKey: cleanOperationKey,
          erpGuid,
          targets,
          requestFingerprint,
        });
        if (generation.operationReused) {
          if (generation.lifecycleState === 'active') {
            return reservationFromGeneration(generation, cleanOperationKey, true);
          }
          throw new LedgerError(
            'A provisioning operation with this idempotency key is already in progress.',
            409,
            'PROVISIONING_OPERATION_IN_PROGRESS',
            { generationId: generation.generationId },
          );
        }
        return {
          ...reservation,
          targets,
          generationId: generation.generationId,
          lifecycleState: generation.lifecycleState,
          operationKey: cleanOperationKey,
          existing: false,
        };
      } catch (error) {
        // A deleted system's generation retains its path claims as tombstones,
        // so its old slug remains unavailable even though no active systems row
        // exists. Try the next deterministic slug candidate; do not release or
        // rewrite the old generation's claims. Other reservation errors are
        // meaningful (including idempotency and legacy-disposition failures)
        // and must remain fail-closed.
        if (error?.code === 'PATH_NAMESPACE_CONFLICT') continue;
        throw error;
      }
    }
    throw new LedgerError('Unable to reserve a complete, conflict-free Catalog path manifest for this system.', 409);
  }

  function cleanupProvisioningGeneration(reservation, { createdFiles = [], createdDirectories = [] } = {}) {
    if (!reservation?.generationId || !reservation?.erpGuid) return false;
    let generation = null;
    let generationReadFailed = false;
    try {
      generation = pathReservations.read({
        generationId: reservation.generationId,
        erpGuid: reservation.erpGuid,
      });
    } catch {
      // The generation may still own operational rows and permanent identities.
      // Continue their ID-scoped cleanup, but do not claim filesystem cleanup
      // succeeded when its authoritative claim manifest was unavailable.
      generationReadFailed = true;
    }
    if (!generationReadFailed && (!generation || generation.lifecycleState !== 'provisioning')) return false;

    let cleanupSafe = !generationReadFailed;
    const directoryRoles = new Set(['system-directory', 'attachments-directory', 'erp-directory']);
    const ownedFiles = new Set(createdFiles.map((target) => path.resolve(target)));
    const ownedDirectories = new Set(createdDirectories.map((target) => path.resolve(target)));
    const claimsForCleanup = [...(generation?.claims ?? [])].sort((left, right) => {
      const leftIsDirectory = directoryRoles.has(left.targetRole);
      const rightIsDirectory = directoryRoles.has(right.targetRole);
      if (leftIsDirectory !== rightIsDirectory) return Number(leftIsDirectory) - Number(rightIsDirectory);
      if (leftIsDirectory && rightIsDirectory) return right.relativePath.length - left.relativePath.length;
      return 0;
    });
    for (const claim of claimsForCleanup) {
      let absolutePath;
      try {
        absolutePath = resolveCatalogStoragePath(resolvedDataDir, claim.relativePath);
        const stat = lstatPathIfExists(absolutePath);
        if (!stat) continue;
        if (stat.isSymbolicLink()) {
          cleanupSafe = false;
          continue;
        }
        if (directoryRoles.has(claim.targetRole)) {
          if (!stat.isDirectory() || !ownedDirectories.has(path.resolve(absolutePath))) {
            cleanupSafe = false;
            continue;
          }
          // Only remove an operation-created directory when it is empty.
          // Recursive deletion could erase an unrelated file introduced after
          // preflight, so a non-empty directory is retained for manual repair.
          fs.rmdirSync(absolutePath);
        } else {
          if (!stat.isFile() || !ownedFiles.has(path.resolve(absolutePath))) {
            cleanupSafe = false;
            continue;
          }
          fs.rmSync(absolutePath, { force: false });
        }
      } catch {
        cleanupSafe = false;
      }
    }

    try {
      runInTransaction(catalogDb, () => {
        catalogDb.prepare('DELETE FROM erp_modules WHERE path_generation_id = ?').run(reservation.generationId);
        catalogDb.prepare('DELETE FROM systems WHERE path_generation_id = ?').run(reservation.generationId);

        // Permanent identity records are never deleted or reactivated. If this
        // operation had published them before failing, retire its now-unreferenced
        // identities in the registry's required operational-first order.
        const hasModuleIdentityRegistry = Boolean(catalogDb.prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'catalog_module_identities'"
        ).get());
        const hasErpIdentityRegistry = Boolean(catalogDb.prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'catalog_erp_identities'"
        ).get());
        const tombstonedAt = new Date().toISOString();
        if (hasModuleIdentityRegistry) {
          catalogDb.prepare(
            "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
          ).run(tombstonedAt, reservation.erpGuid);
        }
        if (hasErpIdentityRegistry) {
          catalogDb.prepare(
            "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
          ).run(tombstonedAt, reservation.erpGuid);
        }
      });
    } catch {
      cleanupSafe = false;
    }

    let rowsRemain = true;
    try {
      rowsRemain = Number(catalogDb.prepare(
        'SELECT (SELECT COUNT(*) FROM systems WHERE path_generation_id = ?) + (SELECT COUNT(*) FROM erp_modules WHERE path_generation_id = ?) AS count'
      ).get(reservation.generationId, reservation.generationId).count) > 0;
    } catch {
      // If operational-row absence cannot be proven, never release the claims.
      cleanupSafe = false;
    }
    const targetsAbsent = Boolean(generation) && generation.claims.every((claim) => {
      try {
        return !lstatPathIfExists(resolveCatalogStoragePath(resolvedDataDir, claim.relativePath));
      } catch {
        return false;
      }
    });
    // Some operation-created parent directories (for example apps/<module>)
    // are intentionally not individual path claims. They are still owned
    // artifacts: if one remains because unowned content appeared inside it,
    // do not release the generation merely because every claimed leaf is gone.
    const createdDirectoriesAbsent = [...ownedDirectories].every((directory) => {
      try {
        return !lstatPathIfExists(directory);
      } catch {
        return false;
      }
    });

    if (cleanupSafe && generation && !rowsRemain && targetsAbsent && createdDirectoriesAbsent) {
      try {
        pathReservations.releaseProvisioning({
          generationId: reservation.generationId,
          erpGuid: reservation.erpGuid,
          cleanupProof: {
            proofId: `provision-rollback:${reservation.generationId}`,
            evidenceRef: `catalog-provisioning-rollback:${reservation.generationId}`,
            verifiedAt: new Date().toISOString(),
            outcome: 'removed',
            verifiedClaimIds: generation.claims.map((claim) => claim.claimId),
          },
        });
        return true;
      } catch {
        // Keep the generation blocked if the release proof cannot be committed.
      }
    }

    try {
      pathReservations.transition({
        generationId: reservation.generationId,
        erpGuid: reservation.erpGuid,
        action: 'manual_repair',
      });
    } catch {
      // The provisioning claims remain blocking even if the diagnostic transition fails.
    }
    return false;
  }

  function registerExistingSystemFile({
    slug,
    name,
    dbFilename,
    attachmentsDirname,
    currency = DEFAULT_CURRENCY,
    accountingMethod = DEFAULT_ACCOUNTING_METHOD,
    fiscalYearStart = '',
    fiscalYearEnd = '',
    description = '',
    isArchived = false,
    isTutorial = false,
    environment = 'prod',
    pipelineId = null,
    enabledModules = null,
    provisioningReservation,
  }) {
    const generation = assertProvisioningReservation(provisioningReservation);
    if (slug !== provisioningReservation.slug ||
        dbFilename !== provisioningReservation.dbFilename ||
        attachmentsDirname !== provisioningReservation.attachmentsDirname) {
      throw new LedgerError('System registration paths do not match the reserved target manifest.', 409);
    }

    // Registration accepts only the exact canonical identity set held by the
    // active path-generation reservation. Do not repair, regenerate or
    // normalise an unknown identity during publication.
    const canonicalGuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const erpGuid = String(provisioningReservation.erpGuid || '').trim().toLowerCase();
    if (!canonicalGuidPattern.test(erpGuid) ||
        String(generation.erpGuid || '').trim().toLowerCase() !== erpGuid) {
      throw new LedgerError('System registration requires the canonical ERP GUID owned by its path-generation reservation.', 409, 'ERP_IDENTITY_INVALID');
    }
    const rawModuleGuidsByType = provisioningReservation.moduleGuidsByType || {};
    const requiredModuleTypes = [...ERP_MODULE_TYPES].sort();
    const providedModuleTypes = Object.keys(rawModuleGuidsByType).sort();
    if (providedModuleTypes.length !== requiredModuleTypes.length ||
        providedModuleTypes.some((moduleType, index) => moduleType !== requiredModuleTypes[index])) {
      throw new LedgerError('System registration requires exactly one reserved GUID for every supported module type.', 409, 'MODULE_IDENTITY_MAP_INVALID');
    }
    const normalizedModuleGuidsByType = {};
    const reservedModuleGuidSet = new Set();
    for (const moduleType of ERP_MODULE_TYPES) {
      const moduleGuid = String(rawModuleGuidsByType[moduleType] || '').trim().toLowerCase();
      if (!canonicalGuidPattern.test(moduleGuid) || reservedModuleGuidSet.has(moduleGuid)) {
        throw new LedgerError(`System registration requires a unique canonical GUID for module ${moduleType}.`, 409, 'MODULE_IDENTITY_INVALID');
      }
      reservedModuleGuidSet.add(moduleGuid);
      normalizedModuleGuidsByType[moduleType] = moduleGuid;
    }

    const cleanEnv = normalizeEnvironment(environment);
    const cleanPipelineId = pipelineId ? Number(pipelineId) : null;
    const validOptionalModules = ERP_MODULE_TYPES.filter((moduleType) => moduleType !== 'books');
    const enabledModuleSet = new Set(
      (Array.isArray(enabledModules) ? enabledModules : ['leases', 'loans', 'stock', 'payroll'])
        .map((moduleType) => String(moduleType || '').trim().toLowerCase())
        .filter((moduleType) => validOptionalModules.includes(moduleType))
    );
    const enabledModulesJson = JSON.stringify([...enabledModuleSet]);

    const newId = runInTransaction(catalogDb, () => {
      // Re-read the complete provisioning reservation inside the same Catalog
      // transaction as registration. A stale restore owner must not publish
      // identity/system rows after its generation has left provisioning.
      const currentGeneration = assertProvisioningReservation(provisioningReservation);
      if (currentGeneration.generationId !== generation.generationId) {
        throw new LedgerError('Restore-as-new generation changed before Catalog registration.', 409, 'STALE_RESTORE_GENERATION');
      }
      const registryTables = ['catalog_erp_identities', 'catalog_module_identities'].filter((table) =>
        catalogDb.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      );
      if (registryTables.length !== 2) {
        throw new LedgerError('Catalog ERP identity migration #648 must be applied before restore-as-new registration.', 409, 'RESTORE_IDENTITY_REGISTRY_UNAVAILABLE');
      }
      const sequence = catalogDb.prepare(
        "SELECT seq FROM sqlite_sequence WHERE name = 'systems'"
      ).get();
      const maximum = catalogDb.prepare('SELECT COALESCE(MAX(id), 0) AS maximum FROM systems').get();
      const expectedSystemId = Math.max(Number(sequence?.seq || 0), Number(maximum?.maximum || 0)) + 1;

      const existingErpIdentity = catalogDb.prepare(
        'SELECT lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(erpGuid);
      if (existingErpIdentity) {
        throw new LedgerError('The reserved ERP GUID is already owned by an immutable Catalog identity.', 409, 'ERP_IDENTITY_COLLISION');
      }
      const existingSystemOwner = catalogDb.prepare(
        'SELECT id FROM systems WHERE erp_guid = ?'
      ).get(erpGuid);
      if (existingSystemOwner) {
        throw new LedgerError('The reserved ERP GUID is already bound to another Catalog system.', 409, 'ERP_IDENTITY_OWNER_CONFLICT');
      }
      const existingIdentityForSystem = catalogDb.prepare(
        'SELECT erp_guid FROM catalog_erp_identities WHERE origin_system_id = ?'
      ).get(expectedSystemId);
      if (existingIdentityForSystem) {
        throw new LedgerError('The new Catalog system row ID is already owned by a different immutable ERP identity.', 409, 'ERP_IDENTITY_OWNER_CONFLICT');
      }

      const identityCreatedAt = utcNowIso();
      catalogDb.prepare(
        "INSERT INTO catalog_erp_identities (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id) VALUES (?, ?, 'ACTIVE', NULL, ?)"
      ).run(erpGuid, identityCreatedAt, expectedSystemId);
      const insertModuleIdentity = catalogDb.prepare(
        "INSERT INTO catalog_module_identities (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at) VALUES (?, ?, ?, ?, 'ACTIVE', NULL)"
      );
      for (const moduleType of ERP_MODULE_TYPES) {
        insertModuleIdentity.run(normalizedModuleGuidsByType[moduleType], erpGuid, moduleType, identityCreatedAt);
      }

      const info = catalogDb.prepare(
        `INSERT INTO systems (
          slug, name, db_filename, attachments_dirname, currency, accounting_method,
          fiscal_year_start, fiscal_year_end, description, is_archived, is_tutorial,
          environment, pipeline_id, created_at, erp_guid, erp_db_filename,
          path_generation_id, enabled_modules_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        slug,
        name,
        dbFilename,
        attachmentsDirname,
        currency,
        accountingMethod,
        fiscalYearStart,
        fiscalYearEnd,
        description,
        isArchived ? 1 : 0,
        isTutorial ? 1 : 0,
        cleanEnv,
        cleanPipelineId,
        utcNowIso(),
        erpGuid,
        provisioningReservation.erpDbFilename,
        generation.generationId,
        enabledModulesJson
      );
      const id = Number(info.lastInsertRowid);
      if (id !== expectedSystemId) {
        throw new LedgerError('Restore-as-new system identity registration sequence changed during commit.', 409, 'RESTORE_SYSTEM_ID_SEQUENCE_CHANGED');
      }
      const sysRow = catalogDb.prepare('SELECT * FROM systems WHERE id = ?').get(id);
      ensureSystemErpRegistration(sysRow, {
        pathGenerationId: generation.generationId,
        moduleGuidsByType: normalizedModuleGuidsByType,
      });
      return id;
    });

    return getSystemById(newId);
  }

  /**
   * Import-only registration for a pre-existing Books database during the
   * one-time legacy ledger split. This records an unbound legacy system; it
   * does not allocate, create, or claim tenant filesystem targets.
   */
  function registerLegacySystemFile({
    slug,
    name,
    dbFilename,
    attachmentsDirname,
    currency = DEFAULT_CURRENCY,
    accountingMethod = DEFAULT_ACCOUNTING_METHOD,
    fiscalYearStart = '',
    fiscalYearEnd = '',
    description = '',
    isArchived = false,
    isTutorial = false,
    environment = 'prod',
    pipelineId = null,
  }) {
    const cleanSlug = String(slug || '').trim();
    const cleanDbFilename = String(dbFilename || '').trim();
    const cleanAttachmentsDirname = String(attachmentsDirname || '').trim();
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleanSlug) ||
      cleanDbFilename !== `${cleanSlug}.db` ||
      cleanAttachmentsDirname.replace(/\\/g, '/') !== `${cleanSlug}/attachments`
    ) {
      throw new LedgerError('Legacy system registration paths must match the generated system slug.', 400);
    }
    const existingDbPath = resolveCatalogStoragePath(resolvedDataDir, `systems/${cleanDbFilename}`);
    const existingDbStat = lstatPathIfExists(existingDbPath);
    if (!existingDbStat || !existingDbStat.isFile() || existingDbStat.isSymbolicLink()) {
      throw new LedgerError('Legacy system registration requires an existing regular Books database file.', 409);
    }

    const cleanEnv = normalizeEnvironment(environment);
    const cleanPipelineId = pipelineId ? Number(pipelineId) : null;
    const newId = runInTransaction(catalogDb, () => {
      const registryTables = ['catalog_erp_identities', 'catalog_module_identities'].filter((table) =>
        catalogDb.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      );
      if (registryTables.length !== 2) {
        throw new LedgerError('Catalog ERP identity migration #648 must be applied before legacy system registration.', 409, 'RESTORE_IDENTITY_REGISTRY_UNAVAILABLE');
      }

      // The identity row must precede the systems row because #648's INSERT
      // guard rejects an operational system without an ACTIVE immutable identity.
      const sequence = catalogDb.prepare(
        "SELECT seq FROM sqlite_sequence WHERE name = 'systems'"
      ).get();
      const maximum = catalogDb.prepare('SELECT COALESCE(MAX(id), 0) AS maximum FROM systems').get();
      const expectedSystemId = Math.max(Number(sequence?.seq || 0), Number(maximum?.maximum || 0)) + 1;
      const erpGuid = crypto.randomUUID();
      const erpDbFilename = `erps/${erpGuid}/erp.db`;
      catalogDb.prepare(
        "INSERT INTO catalog_erp_identities (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id) VALUES (?, ?, 'ACTIVE', NULL, ?)"
      ).run(erpGuid, utcNowIso(), expectedSystemId);

      const info = catalogDb.prepare(
        `INSERT INTO systems (
          slug, name, db_filename, attachments_dirname, currency, accounting_method,
          fiscal_year_start, fiscal_year_end, description, is_archived, is_tutorial,
          environment, pipeline_id, created_at, erp_guid, erp_db_filename, path_generation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`
      ).run(
        cleanSlug,
        name,
        cleanDbFilename,
        cleanAttachmentsDirname,
        currency,
        accountingMethod,
        fiscalYearStart,
        fiscalYearEnd,
        description,
        isArchived ? 1 : 0,
        isTutorial ? 1 : 0,
        cleanEnv,
        cleanPipelineId,
        utcNowIso(),
        erpGuid,
        erpDbFilename
      );
      const id = Number(info.lastInsertRowid);
      if (id !== expectedSystemId) {
        throw new LedgerError('Legacy system identity registration sequence changed during import.', 409, 'LEGACY_SYSTEM_ID_SEQUENCE_CHANGED');
      }
      const sysRow = catalogDb.prepare('SELECT * FROM systems WHERE id = ?').get(id);
      ensureLegacySystemErpRegistration(sysRow);
      return id;
    });;
    return getSystemById(newId);
  }

  function createSystem(
    {
      name,
      currency,
      fiscalYearStart = '',
      fiscalYearEnd = '',
      fiscalYearStartMonth = null,
      accountingMethod = DEFAULT_ACCOUNTING_METHOD,
      description = '',
      accounts = null,
      openingDate = null,
      openingDescription = 'Opening Balances',
      openingBalances = [],
      initialAdmin = null,
      isTutorial = false,
      environment = 'prod',
      pipelineId = null,
      enabledModules = null,
      provisionModulesNow = true,
      provisioningOperationKey = null,
    } = {},
    actorUsername = 'admin',
    internalOptions = {}
  ) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const deferPathGenerationActivation = Boolean(internalOptions?.deferPathGenerationActivation);
    if (!cleanName || cleanName.length > 80) {
      throw new LedgerError('System name is required (1–80 characters).', 400);
    }

    const catSettings = getCatalogSettings();
    const cleanCurrency = validateCurrencyCode(currency || catSettings.defaultCurrency);
    const cleanMethod = accountingMethod === 'cash' ? 'cash' : 'accrual';
    let slug = '';
    let dbFilename = '';
    let attachmentsDirname = '';
    let dbPath = '';
    let attachmentsDir = '';
    let erpGuid = '';
    let erpDbFilename = '';
    let erpDir = '';
    let erpDbPath = '';
    let moduleDatabasePaths = [];
    let moduleDirectories = [];
    const validModuleTypes = ERP_MODULE_TYPES.filter((moduleType) => moduleType !== 'books');
    const modulesToProvision = provisionModulesNow === false
      ? []
      : [...new Set(Array.isArray(enabledModules)
        ? enabledModules.map((moduleType) => String(moduleType || '').trim().toLowerCase()).filter((moduleType) => validModuleTypes.includes(moduleType))
        : ['leases', 'loans', 'stock', 'payroll'])];
    // Validate initialAdmin (Master System Administrator with Admin Duties) before creating files on disk
    const ALLOWED_MASTER_ADMIN_ROLES = new Set(['admin', 'it_admin', 'security_admin']);
    let adminSpec = null;
    if (initialAdmin && (initialAdmin.username || initialAdmin.password)) {
      const u = String(initialAdmin.username || '').trim();
      const p = String(initialAdmin.password || '');
      if (u.length < 3 || u.length > 80 || /\s/.test(u)) {
        throw new LedgerError('Master system admin username must be 3–80 characters with no spaces.', 400);
      }
      const minMasterPwLen = getEffectiveMinPasswordLength(8);
      if (p.length < minMasterPwLen || p.length > 128) {
        throw new LedgerError(`Master system admin password must be ${minMasterPwLen}–128 characters long.`, 400);
      }
      const rawRole = String(initialAdmin.adminRole || 'admin').trim().toLowerCase();
      if (!ALLOWED_MASTER_ADMIN_ROLES.has(rawRole)) {
        throw new LedgerError(
          'Master system admin role must be admin, it_admin, or security_admin.',
          400
        );
      }
      const title = String(initialAdmin.title || '').trim().slice(0, 30);
      const isMononym = Boolean(initialAdmin.isMononym);
      const nameOrder = initialAdmin.nameOrder === 'family_first' ? 'family_first' : 'given_first';
      const givenName = String(initialAdmin.givenName || '').trim().slice(0, 80);
      const middleNames = isMononym ? '' : String(initialAdmin.middleNames || '').trim().slice(0, 100);
      const familyName = isMononym ? '' : String(initialAdmin.familyName || '').trim().slice(0, 80);
      const suffix = String(initialAdmin.suffix || '').trim().slice(0, 40);
      const email = String(initialAdmin.email || '').trim().slice(0, 120);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new LedgerError('Enter a valid email address for the break-glass administrator (or leave blank).', 400);
      }
      const theme =
        initialAdmin.theme === 'dark' || initialAdmin.theme === 'auto' ? initialAdmin.theme : 'light';
      const coreParts = isMononym
        ? [givenName]
        : nameOrder === 'family_first'
          ? [familyName, givenName, middleNames]
          : [givenName, middleNames, familyName];
      const coreName = coreParts.filter(Boolean).join(' ').trim();
      const formattedFull = [title, coreName, suffix].filter(Boolean).join(' ').trim();
      const displayName = String(initialAdmin.displayName || '').trim() || formattedFull || u;
      adminSpec = {
        username: u,
        email,
        password: p,
        title,
        givenName: givenName || displayName,
        middleNames,
        familyName,
        suffix,
        isMononym: isMononym || !familyName,
        nameOrder,
        fullName: coreName || displayName,
        displayName,
        theme,
        adminRole: rawRole,
      };
    }

    let createPlan = null;
    let erpCreationCapability = null;
    let db = null;
    let ctx = null;
    let provisioningReservation = null;
    let registered = null;
    let coreBindingProvisioned = false;
    let coreBindingIdentity = null;
    try {
      if (Array.isArray(enabledModules)) {
        for (const rawModule of enabledModules) {
          const moduleType = String(rawModule || '').trim().toLowerCase();
          if (!validModuleTypes.includes(moduleType)) {
            throw new LedgerError(`Unknown optional module "${rawModule}". Allowed: ${validModuleTypes.join(', ')}.`, 400);
          }
        }
      }
      const adminFingerprint = adminSpec
        ? (() => {
            const { password, ...identity } = adminSpec;
            return {
              ...identity,
              passwordDigest: crypto.createHash('sha256').update(password, 'utf8').digest('hex'),
            };
          })()
        : null;
      const requestFingerprint = internalOptions?.preScopedRequestFingerprint || {
        operation: 'create',
        name: cleanName,
        currency: cleanCurrency,
        accountingMethod: cleanMethod,
        fiscalYearStart,
        fiscalYearEnd,
        fiscalYearStartMonth,
        description: String(description || ''),
        accounts,
        openingDate,
        openingDescription,
        openingBalances,
        initialAdmin: adminFingerprint,
        isTutorial: Boolean(isTutorial),
        environment: normalizeEnvironment(environment),
        pipelineId: pipelineId ? Number(pipelineId) : null,
        enabledModules: Array.isArray(enabledModules)
          ? [...new Set(enabledModules.map((moduleType) => String(moduleType || '').trim().toLowerCase()))].sort()
          : null,
        provisionModulesNow: provisionModulesNow !== false,
      };
      const scopedOperationKey = internalOptions?.preScopedOperationKey
        ? provisioningOperationKey
        : scopeProvisioningOperationKey('create', provisioningOperationKey);
      const existingOperation = scopedOperationKey
        ? pathReservations.readByOperationKey({ operationKey: scopedOperationKey, requestFingerprint })
        : null;
      const existingOperationSystem = existingOperation
        ? catalogDb.prepare('SELECT id, name FROM systems WHERE path_generation_id = ? AND erp_guid = ?')
          .get(existingOperation.generationId, existingOperation.erpGuid)
        : null;
      const dup = catalogDb.prepare('SELECT id FROM systems WHERE name = ?').get(cleanName);
      if (dup && (!existingOperationSystem || existingOperationSystem.id !== dup.id || existingOperationSystem.name !== cleanName)) {
        throw new LedgerError(`A bookkeeping system named "${cleanName}" already exists.`, 409);
      }
      provisioningReservation = reserveNewSystemPaths(cleanName, scopedOperationKey, requestFingerprint);
      if (provisioningReservation.existing && provisioningReservation.lifecycleState === 'active') {
        const existingRow = catalogDb.prepare(
          'SELECT id FROM systems WHERE path_generation_id = ? AND erp_guid = ?'
        ).get(provisioningReservation.generationId, provisioningReservation.erpGuid);
        if (!existingRow) {
          throw new LedgerError('The completed provisioning operation has no matching Catalog system row.', 500, 'PROVISIONING_RESULT_MISSING');
        }
        const existingSystem = getSystemById(existingRow.id);
        if (!existingSystem || existingSystem.name !== cleanName) {
          throw new LedgerError('This idempotency key is already bound to a different completed system request.', 409, 'IDEMPOTENCY_KEY_REUSED');
        }
        getSystemContext(existingSystem.slug);
        return { ...existingSystem, provisioningOperationReplayed: true };
      }
      ({ slug, dbFilename, attachmentsDirname, erpGuid, erpDbFilename } = provisioningReservation);
      const canonicalGuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!canonicalGuidPattern.test(String(erpGuid || ''))) {
        throw new LedgerError(
          'System creation requires a canonical reserved ERP GUID before any Books database is created.',
          409,
          'ERP_IDENTITY_INVALID'
        );
      }
      if (!canonicalGuidPattern.test(String(provisioningReservation.generationId || ''))) {
        throw new LedgerError(
          'System creation requires a canonical path-generation ID before any Books database is created.',
          409,
          'CATALOG_PATH_GENERATION_INVALID'
        );
      }
      const reservedModuleGuids = Object.values(provisioningReservation.moduleGuidsByType || {});
      if (reservedModuleGuids.length !== ERP_MODULE_TYPES.length ||
          reservedModuleGuids.some((guid) => !canonicalGuidPattern.test(String(guid || ''))) ||
          new Set(reservedModuleGuids.map((guid) => String(guid).toLowerCase())).size !== ERP_MODULE_TYPES.length) {
        throw new LedgerError(
          'System creation requires a complete, unique canonical module identity set before any Books database is created.',
          409,
          'ERP_MODULE_IDENTITY_INVALID'
        );
      }
      coreBindingIdentity = {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        currency: cleanCurrency,
      };
      dbPath = catalogDatabasePath(`systems/${dbFilename}`, 'Books database path');
      attachmentsDir = catalogStoragePath(`systems/${attachmentsDirname}`, 'Attachments directory');
      erpDir = catalogStoragePath(`erps/${erpGuid}`, 'New ERP directory');
      erpDbPath = catalogDatabasePath(erpDbFilename, 'New ERP database path');
      moduleDatabasePaths = modulesToProvision.map((moduleType) => {
        const storageDir = moduleType === 'leases' ? 'leasing' : moduleType;
        return catalogDatabasePath(`apps/${storageDir}/${slug}.db`, 'New satellite module database path');
      });
      moduleDirectories = modulesToProvision.map((moduleType) => {
        const storageDir = moduleType === 'leases' ? 'leasing' : moduleType;
        return catalogStoragePath(`apps/${storageDir}`, 'Satellite module storage directory');
      });
      createPlan = preflightNewSystemDestinations({
        slug,
        dbPath,
        attachmentsDir,
        additionalDirectories: moduleDirectories,
        additionalAbsentDirectories: [erpDir],
        additionalDatabasePaths: [erpDbPath, ...moduleDatabasePaths],
        label: 'New system creation',
      });
      ensureNewCatalogDirectory(createPlan.systemDir, createPlan.verifiedDirectories, createPlan.createdDirectories);
      ensureNewCatalogDirectory(attachmentsDir, createPlan.verifiedDirectories, createPlan.createdDirectories);
      ensureNewCatalogDirectory(erpDir, createPlan.verifiedDirectories, createPlan.createdDirectories);
      for (const moduleDirectory of createPlan.additionalDirectories) {
        ensureNewCatalogDirectory(moduleDirectory, createPlan.verifiedDirectories, createPlan.createdDirectories);
      }
      reserveNewCatalogDatabase(dbPath, createPlan.createdFiles);
      erpCreationCapability = reserveNewErpDatabase(erpDbPath, createPlan.createdFiles);
      if (coreCurrencyProvisioner) {
        const binding = coreCurrencyProvisioner.provisionSystemBook({
          ...coreBindingIdentity,
          name: cleanName,
        });
        // Core is committed before the tenant Books database is created.
        // Later failures must preserve both stores and fence the generation.
        coreBindingProvisioned = true;
        if (binding?.currency !== cleanCurrency ||
            binding?.erpGuid !== erpGuid ||
            binding?.pathGenerationId !== provisioningReservation.generationId) {
          throw new LedgerError('Core did not establish the expected canonical Bookkeeping System currency binding.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
        }
        coreCurrencyProvisioner.beginFirstLedgerProvisioning(coreBindingIdentity);
        injectProvisioningFault('core-binding', 'after', {
          systemSlug: slug,
          erpGuid,
          pathGenerationId: provisioningReservation.generationId,
          currency: cleanCurrency,
        });
      }
      db = createDatabase(dbPath, {
        attachmentsDir,
        writeSetupTokenFile: false,
        skipEnvInitialAdmin: true,
        bookkeepingSystemIdentity: {
          systemSlug: slug,
          erpGuid,
          pathGenerationId: provisioningReservation.generationId,
          functionalCurrency: coreBindingIdentity?.currency || cleanCurrency,
        },
      });
      // Apply global catalog regional defaults to the new system's system_settings
      db.prepare(
        `UPDATE system_settings
         SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?, updated_at = ?
         WHERE id = 1`
      ).run(
        catSettings.country,
        catSettings.timezone,
        catSettings.locale,
        catSettings.dateFormat,
        catSettings.timeFormat,
        cleanCurrency,
        utcNowIso()
      );

      // Update the single ledger row (id=1) inside the new system DB
      const fyStart = fiscalYearStart || '';
      const fyEnd = fiscalYearEnd || '';
      let fyMonth = Number(fiscalYearStartMonth || 0);
      if (!Number.isInteger(fyMonth) || fyMonth < 1 || fyMonth > 12) {
        if (/^\d{4}-(\d{2})-\d{2}/.test(fyStart)) {
          fyMonth = Number(fyStart.slice(5, 7));
        } else {
          fyMonth = 7;
        }
      }
      db.prepare(
        `UPDATE ledgers
         SET name = ?, fiscal_year_start_month = ?, fiscal_year_start = ?,
             fiscal_year_end = ?, accounting_method = ?, description = ?
         WHERE id = 1`
      ).run(cleanName, fyMonth, fyStart, fyEnd, cleanMethod, String(description || ''));

      // Configure Break-Glass System Administrator (with Admin Duties enabled) inside the new system DB
      if (adminSpec) {
        const pwHash = hashPassword(adminSpec.password);
        const existingAdminCount = Number(
          db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count
        );
        if (existingAdminCount > 0) {
          db.prepare(
            `UPDATE users
             SET username = ?,
                 email = ?,
                 title = ?,
                 given_name = ?,
                 middle_names = ?,
                 family_name = ?,
                 suffix = ?,
                 is_mononym = ?,
                 name_order = ?,
                 full_name = ?,
                 display_name = ?,
                 theme = ?,
                 role = ?,
                 admin_role = ?,
                 password_hash = ?,
                 admin_password_hash = ?,
                 has_default_password = 0
             WHERE role = 'admin'`
          ).run(
            adminSpec.username,
            adminSpec.email,
            adminSpec.title,
            adminSpec.givenName,
            adminSpec.middleNames,
            adminSpec.familyName,
            adminSpec.suffix,
            adminSpec.isMononym ? 1 : 0,
            adminSpec.nameOrder,
            adminSpec.fullName,
            adminSpec.displayName,
            adminSpec.theme,
            adminSpec.adminRole,
            adminSpec.adminRole,
            pwHash,
            pwHash
          );
        } else {
          db.prepare(
            `INSERT INTO users (
              username, email, title, given_name, middle_names, family_name, suffix,
              is_mononym, name_order, full_name, display_name, theme,
              role, admin_role, password_hash, admin_password_hash,
              all_systems_access, is_disabled, has_default_password, use_system_regional,
              country, timezone, locale, date_format, time_format, default_currency, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            adminSpec.username,
            adminSpec.email || '',
            adminSpec.title,
            adminSpec.givenName,
            adminSpec.middleNames,
            adminSpec.familyName,
            adminSpec.suffix,
            adminSpec.isMononym ? 1 : 0,
            adminSpec.nameOrder,
            adminSpec.fullName,
            adminSpec.displayName,
            adminSpec.theme,
            adminSpec.adminRole,
            adminSpec.adminRole,
            pwHash,
            pwHash,
            catSettings.country,
            catSettings.timezone,
            catSettings.locale,
            catSettings.dateFormat,
            catSettings.timeFormat,
            cleanCurrency,
            utcNowIso()
          );
        }
        db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
      }

      // If custom Chart of Accounts was passed from the New System wizard, replace default accounts
      if (Array.isArray(accounts) && accounts.length > 0) {
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.prepare('DELETE FROM accounts WHERE ledger_id = 1').run();
          const insertAcc = db.prepare(`
            INSERT INTO accounts (
              ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `);
          let hasOpeningEquity = false;
          for (const a of accounts) {
            const code = String(a.code || '').trim();
            const accName = String(a.name || '').trim();
            const type = String(a.type || '').toLowerCase();
            if (!code || !accName) continue;
            if (code === OPENING_EQUITY_CODE) hasOpeningEquity = true;
            const tax = inferDefaultAccountTaxonomy({
              type,
              name: accName,
              code,
              subtype: a.subtype || '',
              isContra: a.isContra ?? null,
              cashFlowBucket: a.cashFlowBucket || '',
              isNonCash: a.isNonCash ?? null,
            });
            insertAcc.run(
              code,
              accName,
              type,
              tax.subtype,
              tax.isContra ? 1 : 0,
              tax.normalBalance,
              tax.cashFlowBucket,
              tax.isNonCash ? 1 : 0,
              a.isSystem || code === OPENING_EQUITY_CODE ? 1 : 0
            );
          }
          if (!hasOpeningEquity) {
            insertAcc.run(
              OPENING_EQUITY_CODE,
              'Opening Balance Equity',
              'equity',
              'paid_in_capital',
              0,
              'credit',
              'none',
              0,
              1
            );
          }
          db.exec('COMMIT;');
        } catch (err) {
          db.exec('ROLLBACK;');
          throw err;
        }
      }

      ctx = buildSystemContext(db, { taxOptions });
      // Post opening balances if provided
      if (Array.isArray(openingBalances) && openingBalances.length > 0) {
        const sysAccounts = ctx.ledger.listAccounts(1);
        const byCode = new Map(sysAccounts.map((a) => [a.code, a]));
        const resolved = openingBalances
          .map((item) => {
            const acc = item.accountId
              ? sysAccounts.find((a) => a.id === Number(item.accountId))
              : byCode.get(String(item.code || '').trim());
            if (!acc) return null;
            return {
              accountId: acc.id,
              ...(item.balanceCents !== undefined
                ? { balanceCents: Number(item.balanceCents) }
                : { amount: item.amount ?? item.balance ?? '0' }),
            };
          })
          .filter(Boolean);
        if (resolved.length > 0) {
          ctx.ledger.saveOpeningBalances(
            {
              entryDate: openingDate || fyStart || utcNowIso().slice(0, 10),
              description: openingDescription || 'Opening Balances',
              balances: resolved,
            },
            1,
            null
          );
        }
      }

      const ledgerMeta = ctx.ledger.resolveLedger(1);
      registered = registerExistingSystemFile({
        slug,
        name: cleanName,
        dbFilename,
        attachmentsDirname,
        erpGuid,
        erpDbFilename,
        currency: ledgerMeta.currency,
        accountingMethod: ledgerMeta.accountingMethod,
        fiscalYearStart: ledgerMeta.fiscalYearStart,
        fiscalYearEnd: ledgerMeta.fiscalYearEnd,
        description: ledgerMeta.description,
        isArchived: false,
        isTutorial: Boolean(isTutorial),
        environment: normalizeEnvironment(environment),
        pipelineId: pipelineId ? Number(pipelineId) : null,
        enabledModules,
        provisioningReservation,
      });

      attachErpStoreToContext(ctx, registered, { creationCapability: erpCreationCapability });
      ctx.system = registered;
      pruneContextCache();
      contextCache.set(slug, { ctx, lastAccess: Date.now() });

      let finalRegistered = registered;
      if (Array.isArray(enabledModules)) {
        finalRegistered = setSystemModules(registered.id, enabledModules, actorUsername);
      }
      if (provisionModulesNow !== false) {
        provisionErpModules(finalRegistered.id, null, actorUsername);
        // The initial preflight proved these paths absent. Track any DB files
        // now present so a later createSystem failure can clean only this
        // attempt's satellite destinations as well as Books/ERP storage.
        for (const moduleDbPath of moduleDatabasePaths) {
          if (catalogPathExists(moduleDbPath) && !createPlan.createdFiles.includes(moduleDbPath)) {
            createPlan.createdFiles.push(moduleDbPath);
          }
        }
      }

      recordCatalogEvent(actorUsername, 'system.create', slug, cleanName, {
        erpGuid: finalRegistered.erpGuid,
        currency: finalRegistered.currency,
        dbFilename,
        enabledModules: finalRegistered.enabledModules,
        pathGenerationId: finalRegistered.pathGenerationId,
      });
      const completedSystem = getSystemById(finalRegistered.id);
      if (!deferPathGenerationActivation) {
        activateCoreBoundBooksSystem(db, {
          systemSlug: slug,
          erpGuid,
          pathGenerationId: provisioningReservation.generationId,
          currency: ledgerMeta.currency,
        });
        pathReservations.transition({
          generationId: provisioningReservation.generationId,
          erpGuid: provisioningReservation.erpGuid,
          action: 'activate',
        });
      }

      if (internalOptions?.provisioningOwnership && typeof internalOptions.provisioningOwnership === 'object') {
        internalOptions.provisioningOwnership.createdFiles = [...createPlan.createdFiles];
        internalOptions.provisioningOwnership.createdDirectories = [...createPlan.createdDirectories];
      }
      return completedSystem;
    } catch (err) {
      if (contextCache.get(slug)?.ctx === ctx) contextCache.delete(slug);
      try {
        ctx?.erpStore?.close?.();
      } catch {
        // ignore
      }
      try {
        db?.close();
      } catch {
        // ignore
      }
      if (coreBindingProvisioned && coreBindingIdentity && provisioningReservation) {
        // Core is a separate durable store. Never retire Catalog-owned paths
        // after its binding commits unless cleanup can prove ownership of both.
        try {
          coreCurrencyProvisioner.markSystemBookManualRepair({
            ...coreBindingIdentity,
            reasonCode: 'CATALOG_PROVISIONING_FAILED',
          });
        } catch {
          // Keep the Catalog generation fenced even if Core repair marking fails.
        }
        try {
          pathReservations.transition({
            generationId: provisioningReservation.generationId,
            erpGuid: provisioningReservation.erpGuid,
            action: 'manual_repair',
          });
        } catch {
          // Preserve all created resources for operator-led reconciliation.
        }
      } else {
        if (createPlan) {
          rollbackNewCatalogPaths(createPlan.createdFiles, createPlan.createdDirectories);
        }
        cleanupProvisioningGeneration(provisioningReservation, {
          createdFiles: createPlan?.createdFiles || [],
          createdDirectories: createPlan?.createdDirectories || [],
        });
      }
      if (err?.code === 'PROVISIONING_TARGET_EXISTS') {
        throw new LedgerError('New system creation destination already exists; refusing to adopt or overwrite Catalog storage.', 409);
      }
      throw err;
    }
  }

  function setSystemModules(idOrSlug, enabledModules, actorUsername = 'admin') {
    const sys =
      Number.isInteger(Number(idOrSlug)) && Number(idOrSlug) > 0
        ? getSystemById(Number(idOrSlug))
        : getSystemBySlug(String(idOrSlug || ''));
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    const VALID = ERP_MODULE_TYPES.filter((m) => m !== 'books');
    if (!Array.isArray(enabledModules)) {
      throw new LedgerError('enabledModules must be an array of module keys.', 400);
    }
    const clean = [];
    for (const raw of enabledModules) {
      const key = String(raw || '').trim().toLowerCase();
      if (!VALID.includes(key)) {
        throw new LedgerError(`Unknown optional module "${raw}". Allowed: ${VALID.join(', ')}.`, 400);
      }
      if (!clean.includes(key)) clean.push(key);
    }
    const prev = sys.enabledModules || [];
    catalogDb
      .prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
      .run(JSON.stringify(clean), sys.id);
    if (sys.erpGuid) {
      const ts = utcNowIso();
      const updateMod = catalogDb.prepare(
        'UPDATE erp_modules SET status = ?, updated_at = ? WHERE erp_guid = ? AND module_type = ?'
      );
      for (const modType of VALID) {
        updateMod.run(clean.includes(modType) ? 'active' : 'disabled', ts, sys.erpGuid, modType);
      }
    }
    const updated = getSystemById(sys.id);
    recordCatalogEvent(actorUsername, 'system.modules_update', updated.slug, updated.name, {
      erpGuid: updated.erpGuid,
      from: prev,
      to: clean,
    });
    return updated;
  }

  function inspectErpModuleDatabases(idOrSlug) {
    const sys =
      Number.isInteger(Number(idOrSlug)) && Number(idOrSlug) > 0
        ? getSystemById(Number(idOrSlug))
        : getSystemBySlug(String(idOrSlug || ''));
    if (!sys) throw new LedgerError('ERP system not found.', 404);

    const { dbPath: booksDbPath, erpDbPath } = getSystemPaths(sys);
    const statFile = (filePath) => {
      if (!filePath) return { provisioned: false, sizeBytes: 0 };
      try {
        const st = fs.statSync(filePath);
        return { provisioned: st.isFile(), sizeBytes: st.size };
      } catch {
        return { provisioned: false, sizeBytes: 0 };
      }
    };

    const erpStat = statFile(erpDbPath);
    const mods = listErpModules(sys.erpGuid).map((m) => {
      const storageDir = m.moduleType === 'leases' ? 'leasing' : m.moduleType;
      const targetPath =
        m.moduleType === 'books'
          ? booksDbPath
          : catalogDatabasePath(`apps/${storageDir}/${sys.slug}.db`, 'Module database path');
      const relDisplay =
        m.moduleType === 'books'
          ? `systems/${sys.dbFilename}`
          : `apps/${storageDir}/${sys.slug}.db`;
      const st = statFile(targetPath);
      return {
        ...m,
        dbFilename: relDisplay,
        provisioned: st.provisioned,
        sizeBytes: st.sizeBytes,
      };
    });

    return {
      systemId: sys.id,
      slug: sys.slug,
      name: sys.name,
      erpGuid: sys.erpGuid,
      erpDb: {
        filename: sys.erpDbFilename,
        provisioned: erpStat.provisioned,
        sizeBytes: erpStat.sizeBytes,
      },
      modules: mods,
    };
  }

  function provisionErpModules(idOrSlug, moduleTypes = null, actorUsername = 'admin') {
    const sys =
      Number.isInteger(Number(idOrSlug)) && Number(idOrSlug) > 0
        ? getSystemById(Number(idOrSlug))
        : getSystemBySlug(String(idOrSlug || ''));
    if (!sys) throw new LedgerError('ERP system not found.', 404);

    const generation = readSystemPathGeneration(sys, { required: true });
    if (!generation) throw new LedgerError('ERP module provisioning requires a path-generation reservation.', 409);

    const VALID = ERP_MODULE_TYPES.filter((m) => m !== 'books');
    const openers = {
      // ADR-0011: apps/leasing is the single canonical Lease persistence model
      leases: openLeasingDatabase,
      loans: openLoanDatabase,
      stock: openStockDatabase,
      payroll: openPayrollDatabase,
      treasury: openTreasuryDatabase,
      payables: openPayablesDatabase,
      receivables: openReceivablesDatabase,
      tax: openTaxDatabase,
      assets: openAssetsDatabase,
      projects: openProjectsDatabase,
      investments: openInvestmentsDatabase,
    };

    const explicitModuleProvision = Array.isArray(moduleTypes) && moduleTypes.length > 0;
    const targets = explicitModuleProvision
      ? moduleTypes
          .map((m) => String(m || '').trim().toLowerCase())
          .filter((m) => VALID.includes(m))
      : (sys.enabledModules || []).filter((m) => VALID.includes(m));

    // Every satellite DB must be tied to this system's immutable generation before
    // the storage-trust preflight is allowed to create an absent database file.
    for (const modType of targets) {
      const module = (sys.modules || []).find((candidate) => candidate.moduleType === modType);
      if (!module || module.pathGenerationId !== generation.generationId) {
        throw new LedgerError(`The ${modType} module identity is not bound to this system's path generation.`, 409);
      }
      assertReservedDatabaseTargets(
        generation,
        'module-database',
        module.dbFilename,
        module.moduleGuid,
        module.moduleType
      );
    }

    // Audit the complete existing Catalog tree before getSystemContext() or any
    // module opener can create/open tenant databases or attachment directories.
    const hadContext = contextCache.has(sys.slug);
    let provisioningPlan;
    try {
      provisioningPlan = preflightModuleProvisioningStorage(sys, targets);
    } catch (error) {
      markGenerationManualRepair(generation);
      throw error;
    }
    const provisionedTypes = [];
    let ctx = null;
    try {
      ctx = getSystemContext(sys.slug);
      for (const modType of targets) {
        const opener = openers[modType];
        if (!opener) continue;
        const storageDir = modType === 'leases' ? 'leasing' : modType;
        const dbFile = catalogDatabasePath(`apps/${storageDir}/${sys.slug}.db`, 'Module database path');
        // The path is already audited and either verified as a regular file or
        // exclusively reserved by the preflight. No recursive mkdir here.
        const relModPath = path.relative(canonicalDataDir, dbFile).split(path.sep).join('/');
        injectProvisioningFault('lazy-module-open', 'before', { target: dbFile, relativePath: relModPath, moduleType: modType });
        const d = opener(dbFile);
        try {
          d.close();
        } catch {
          // ignore
        }
        injectProvisioningFault('lazy-module-open', 'after', { target: dbFile, relativePath: relModPath, moduleType: modType });
        provisionedTypes.push(modType);
      }

      if (explicitModuleProvision) {
        const merged = [...new Set([...(sys.enabledModules || []), ...targets])];
        if (merged.length !== (sys.enabledModules || []).length) {
          setSystemModules(sys.id, merged, actorUsername);
        }
      }
    } catch (error) {
      if (!hadContext) closeSystemContext(sys.slug);
      // Roll back only DB reservations and directories explicitly created
      // by this attempt. Do not infer ownership from a sidecar appearing after
      // preflight; a concurrent actor may have created it.
      rollbackNewCatalogPaths(provisioningPlan.createdFiles, provisioningPlan.createdDirectories);
      markGenerationManualRepair(generation);
      throw error;
    }

    const currentSys = getSystemById(sys.id);
    if (provisionedTypes.length > 0) {
      try {
        const modMap = new Map((currentSys.modules || []).map((m) => [m.moduleType, m.moduleGuid]));
        const ledgers = ctx.db.prepare('SELECT id FROM ledgers').all();
        for (const ledger of ledgers) {
          if (explicitModuleProvision) {
            for (const modType of provisionedTypes) {
              seedModuleControlAccounts(ctx.db, ledger.id, modType, {
                moduleGuid: modMap.get(modType) || null,
                createMissing: false,
              });
            }
          }
          const gstRegistered = Boolean(ctx.erpStore?.getEntityContext?.()?.taxRegistrations?.gstRegistered);
          seedDefaultPostingRulesForModules(ctx.db, {
            ledgerId: ledger.id,
            modules: provisionedTypes,
            gstRegistered,
            createMissingAccounts: explicitModuleProvision,
            actor: actorUsername,
          });
        }
      } catch {
        // Non-fatal: control account flagging can also be configured in Chart of Accounts
      }
    }

    recordCatalogEvent(actorUsername, 'system.modules_provision', sys.slug, sys.name, {
      erpGuid: sys.erpGuid,
      provisionedModules: provisionedTypes,
      pathGenerationId: generation.generationId,
    });

    return inspectErpModuleDatabases(sys.id);
  }

  function setSystemArchived(id, isArchived, actorUsername = 'admin') {
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    const nextArchived = Boolean(isArchived);
    if (nextArchived && !sys.isArchived) {
      const activeCount = Number(
        catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE is_archived = 0').get().count
      );
      if (activeCount <= 1) {
        throw new LedgerError('At least one active bookkeeping system is required.', 400);
      }
    }
    catalogDb
      .prepare('UPDATE systems SET is_archived = ? WHERE id = ?')
      .run(nextArchived ? 1 : 0, sys.id);
    if (nextArchived) {
      closeSystemContext(sys.slug);
    }
    const updated = getSystemById(sys.id);
    recordCatalogEvent(
      actorUsername,
      nextArchived ? 'system.archive' : 'system.restore',
      updated.slug,
      updated.name
    );
    return updated;
  }

  function setSystemTutorial(id, isTutorial, actorUsername = 'admin') {
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    const nextTutorial = Boolean(isTutorial);
    catalogDb
      .prepare('UPDATE systems SET is_tutorial = ? WHERE id = ?')
      .run(nextTutorial ? 1 : 0, sys.id);
    const updated = getSystemById(sys.id);
    recordCatalogEvent(
      actorUsername,
      nextTutorial ? 'system.mark_tutorial' : 'system.unmark_tutorial',
      updated.slug,
      updated.name
    );
    return updated;
  }

  function setSystemEnvironment(id, environment, actorUsername = 'admin') {
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    const cleanEnv = normalizeEnvironment(environment);
    catalogDb
      .prepare('UPDATE systems SET environment = ? WHERE id = ?')
      .run(cleanEnv, sys.id);
    const updated = getSystemById(sys.id);
    const cached = contextCache.get(updated.slug);
    if (cached) cached.ctx.system = updated;
    recordCatalogEvent(actorUsername, 'system.set_environment', updated.slug, updated.name, {
      from: sys.environment,
      to: cleanEnv,
    });
    return updated;
  }

  function setSystemPipeline(id, pipelineId, actorUsername = 'admin') {
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    let cleanPipelineId = null;
    if (pipelineId !== null && pipelineId !== undefined && pipelineId !== '') {
      const pid = Number(pipelineId);
      const exists = catalogDb.prepare('SELECT id, name FROM system_pipelines WHERE id = ?').get(pid);
      if (!exists) throw new LedgerError('Pipeline not found.', 404);
      cleanPipelineId = pid;
    }
    catalogDb
      .prepare('UPDATE systems SET pipeline_id = ? WHERE id = ?')
      .run(cleanPipelineId, sys.id);
    const updated = getSystemById(sys.id);
    const cached = contextCache.get(updated.slug);
    if (cached) cached.ctx.system = updated;
    recordCatalogEvent(actorUsername, 'system.set_pipeline', updated.slug, updated.name, {
      pipelineId: cleanPipelineId,
    });
    return updated;
  }

  /* ---------------- Linked DEV → TEST → PROD Pipelines ---------------- */

  function listPipelines() {
    const pipelines = catalogDb
      .prepare(
        `SELECT id, name, description, created_by AS createdBy, created_at AS createdAt
         FROM system_pipelines ORDER BY id ASC`
      )
      .all();
    const allSystems = listSystems({ includeArchived: false });
    return pipelines.map((p) => {
      const members = allSystems.filter((s) => s.pipelineId === Number(p.id));
      return {
        id: Number(p.id),
        name: p.name,
        description: p.description || '',
        createdBy: p.createdBy,
        createdAt: p.createdAt,
        stages: {
          dev: members.find((s) => s.environment === 'dev') || null,
          test: members.find((s) => s.environment === 'test') || null,
          prod: members.find((s) => s.environment === 'prod') || null,
        },
        systems: members,
      };
    });
  }

  function createPipeline({ name, description = '', devSystemId = null, testSystemId = null, prodSystemId = null } = {}, actorUsername = 'admin') {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 80) {
      throw new LedgerError('Pipeline name is required (1–80 characters).', 400);
    }
    const dup = catalogDb.prepare('SELECT id FROM system_pipelines WHERE name = ?').get(cleanName);
    if (dup) {
      throw new LedgerError(`A pipeline named "${cleanName}" already exists.`, 409);
    }
    const info = catalogDb
      .prepare(
        `INSERT INTO system_pipelines (name, description, created_by, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(cleanName, String(description || '').trim(), actorUsername, utcNowIso());
    const pipelineId = Number(info.lastInsertRowid);

    if (devSystemId) {
      setSystemEnvironment(devSystemId, 'dev', actorUsername);
      setSystemPipeline(devSystemId, pipelineId, actorUsername);
    }
    if (testSystemId) {
      setSystemEnvironment(testSystemId, 'test', actorUsername);
      setSystemPipeline(testSystemId, pipelineId, actorUsername);
    }
    if (prodSystemId) {
      setSystemEnvironment(prodSystemId, 'prod', actorUsername);
      setSystemPipeline(prodSystemId, pipelineId, actorUsername);
    }

    recordCatalogEvent(actorUsername, 'pipeline.create', String(pipelineId), cleanName);
    return listPipelines().find((p) => p.id === pipelineId);
  }

  function deletePipeline(id, actorUsername = 'admin') {
    const pid = Number(id);
    const row = catalogDb.prepare('SELECT id, name FROM system_pipelines WHERE id = ?').get(pid);
    if (!row) throw new LedgerError('Pipeline not found.', 404);
    catalogDb.prepare('UPDATE systems SET pipeline_id = NULL WHERE pipeline_id = ?').run(pid);
    catalogDb.prepare('DELETE FROM system_pipelines WHERE id = ?').run(pid);
    recordCatalogEvent(actorUsername, 'pipeline.delete', String(pid), row.name);
    return { deleted: true, id: pid };
  }

  /**
   * One-click guided provisioning of a full DEV → TEST → PROD pipeline:
   * - mode = 'from_existing' | 'from_prod' | 'from_dev': clones an existing DEV, TEST, or PROD
   *   system into the other two missing environments and links all 3 into one pipeline.
   * - mode = 'from_scratch': creates brand-new DEV, TEST, and PROD databases and links them into a pipeline.
   */
  function listSystemUsers(systemId) {
    const sys = getSystemById(systemId);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    const ctx = getSystemContext(sys.slug);
    return ctx.auth.listUsers().map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.formattedName || u.displayName || u.username,
      email: u.email || '',
      role: u.role,
      operationalRole: u.operationalRole || u.role,
      operationalRoleName: u.operationalRoleName || u.roleName || u.role,
      adminRole: u.adminRole || null,
      adminRoleName: u.adminRoleName || null,
      hasAdminDuty: Boolean(u.hasAdminDuty),
      hasOperationalDuty: Boolean(u.hasOperationalDuty),
      isDisabled: Boolean(u.isDisabled),
      pendingAdminConfirmation: Boolean(u.pendingAdminConfirmation),
    }));
  }

  function provisionPipeline(
    {
      mode = 'from_existing',
      name = '',
      description = '',
      sourceSystemId = null,
      prodSystemId = null,
      cloneMode = 'deidentified',
      confirmUnmaskedData = false,
      selectedUserIds = null,
      bootstrapAdmins = null,
      currency = DEFAULT_CURRENCY,
      accountingMethod = DEFAULT_ACCOUNTING_METHOD,
      breakGlassAdmin = null,
      targetEnvironments = null,
      createProd = true,
    } = {},
    actorUsername = 'admin'
  ) {
    if (mode === 'from_scratch') {
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName || cleanName.length > 68) {
        throw new LedgerError('Business / Pipeline name is required (1–68 characters).', 400);
      }
      const bg = breakGlassAdmin && typeof breakGlassAdmin === 'object' ? breakGlassAdmin : {};
      const bgBase = {
        email: String(bg.email || '').trim(),
        title: String(bg.title || '').trim(),
        givenName: String(bg.givenName || '').trim() || String(bg.username || '').trim(),
        middleNames: String(bg.middleNames || '').trim(),
        familyName: String(bg.familyName || '').trim(),
        suffix: String(bg.suffix || '').trim(),
        isMononym: Boolean(bg.isMononym),
        nameOrder: bg.nameOrder === 'family_first' ? 'family_first' : 'given_first',
        theme: bg.theme === 'dark' || bg.theme === 'auto' ? bg.theme : 'light',
        adminRole: 'admin',
      };
      const requiredStages = createProd ? ['dev', 'test', 'prod'] : ['dev', 'test'];
      const cleanBootstrapAdmins = {};
      const bootstrapUsernames = new Set();
      const bootstrapPasswords = new Set();
      for (const stage of requiredStages) {
        const credentials = bootstrapAdmins && typeof bootstrapAdmins === 'object' ? bootstrapAdmins[stage] : null;
        const username = String(credentials?.username || '').trim();
        const password = String(credentials?.password || '');
        if (username.length < 3 || username.length > 80 || /\s/.test(username)) {
          throw new LedgerError(`A named ${stage.toUpperCase()} bootstrap administrator username is required (3–80 characters, no spaces).`, 400, 'BOOTSTRAP_ADMIN_USERNAME_INVALID');
        }
        const passwordPolicy = validatePasswordPolicy(password, {
          username,
          minLength: getEffectiveMinPasswordLength(8),
        });
        if (!passwordPolicy.valid) {
          throw new LedgerError(`Invalid ${stage.toUpperCase()} bootstrap password: ${passwordPolicy.error}`, 400, 'BOOTSTRAP_ADMIN_PASSWORD_INVALID');
        }
        const usernameKey = username.toLowerCase();
        if (bootstrapUsernames.has(usernameKey) || bootstrapPasswords.has(password)) {
          throw new LedgerError('Each new pipeline stage must have its own distinct bootstrap username and password.', 400, 'BOOTSTRAP_ADMIN_CREDENTIALS_NOT_DISTINCT');
        }
        bootstrapUsernames.add(usernameKey);
        bootstrapPasswords.add(password);
        cleanBootstrapAdmins[stage] = { username, password };
      }
      const pipeline = createPipeline({ name: cleanName, description }, actorUsername);
      try {
        const createdSystems = [];
        let prodSys = null;
        if (createProd) {
          prodSys = createSystem(
            {
              name: cleanName,
              currency,
              accountingMethod,
              description: `${cleanName} — Production live books`,
              environment: 'prod',
              pipelineId: pipeline.id,
              initialAdmin: {
                ...bgBase,
                username: cleanBootstrapAdmins.prod.username,
                password: cleanBootstrapAdmins.prod.password,
              },
            },
            actorUsername
          );
        }
        const testSys = createSystem(
          {
            name: `${cleanName} (TEST)`,
            currency,
            accountingMethod,
            description: `${cleanName} — Testing / UAT verification stage`,
            environment: 'test',
            pipelineId: pipeline.id,
            initialAdmin: {
              ...bgBase,
              username: cleanBootstrapAdmins.test.username,
              password: cleanBootstrapAdmins.test.password,
            },
          },
          actorUsername
        );
        const devSys = createSystem(
          {
            name: `${cleanName} (DEV)`,
            currency,
            accountingMethod,
            description: `${cleanName} — Development sandbox`,
            environment: 'dev',
            pipelineId: pipeline.id,
            initialAdmin: {
              ...bgBase,
              username: cleanBootstrapAdmins.dev.username,
              password: cleanBootstrapAdmins.dev.password,
            },
          },
          actorUsername
        );
        createdSystems.push(devSys, testSys);
        if (prodSys) createdSystems.push(prodSys);
        recordCatalogEvent(actorUsername, 'pipeline.provision_scratch', String(pipeline.id), cleanName, {
          devSlug: devSys.slug,
          testSlug: testSys.slug,
          prodSlug: prodSys ? prodSys.slug : null,
          createProd: Boolean(createProd),
        });
        return {
          pipeline: listPipelines().find((p) => p.id === pipeline.id),
          createdSystems,
        };
      } catch (err) {
        try {
          deletePipeline(pipeline.id, actorUsername);
        } catch {
          // ignore cleanup error
        }
        throw err;
      }
    }

    // Default: mode === 'from_existing' | 'from_prod' | 'from_dev'
    const source = getSystemById(sourceSystemId ?? prodSystemId);
    if (!source || source.isArchived) {
      throw new LedgerError('Select an active bookkeeping system to provision a pipeline from.', 400);
    }
    const sourceEnv = normalizeEnvironment(source.environment || 'prod');
    if (cloneMode === 'full_unmasked' && confirmUnmaskedData !== true) {
      throw new LedgerError(
        'Explicit confirmation is required to clone unmasked data without de-identification.',
        400
      );
    }
    const rawBaseName = (typeof name === 'string' && name.trim()) || source.name;
    const cleanBase = rawBaseName.replace(/\s*\((DEV|TEST|PROD)\)\s*$/i, '').trim() || rawBaseName;

    const initialLink =
      sourceEnv === 'dev'
        ? { devSystemId: source.id }
        : sourceEnv === 'test'
          ? { testSystemId: source.id }
          : { prodSystemId: source.id };

    const allMissing = ['dev', 'test', 'prod'].filter((e) => e !== sourceEnv);
    const missingEnvs = Array.isArray(targetEnvironments)
      ? allMissing.filter((e) => targetEnvironments.map((x) => String(x).toLowerCase()).includes(e))
      : allMissing;
    const cleanBootstrapAdmins = {};
    const bootstrapUsernames = new Set();
    const bootstrapPasswords = new Set();
    for (const targetEnv of missingEnvs) {
      const credentials = bootstrapAdmins && typeof bootstrapAdmins === 'object'
        ? bootstrapAdmins[targetEnv]
        : null;
      const username = String(credentials?.username || '').trim();
      const password = String(credentials?.password || '');
      if (username.length < 3 || username.length > 80 || /\s/.test(username)) {
        throw new LedgerError(`A named ${targetEnv.toUpperCase()} bootstrap administrator username is required (3–80 characters, no spaces).`, 400, 'BOOTSTRAP_ADMIN_USERNAME_INVALID');
      }
      const minPasswordLength = getEffectiveMinPasswordLength(8);
      const passwordPolicy = validatePasswordPolicy(password, {
        username,
        minLength: minPasswordLength,
      });
      if (!passwordPolicy.valid) {
        throw new LedgerError(`Invalid ${targetEnv.toUpperCase()} bootstrap password: ${passwordPolicy.error}`, 400, 'BOOTSTRAP_ADMIN_PASSWORD_INVALID');
      }
      const usernameKey = username.toLowerCase();
      if (bootstrapUsernames.has(usernameKey) || bootstrapPasswords.has(password)) {
        throw new LedgerError('Each new pipeline stage must have its own distinct bootstrap username and password.', 400, 'BOOTSTRAP_ADMIN_CREDENTIALS_NOT_DISTINCT');
      }
      bootstrapUsernames.add(usernameKey);
      bootstrapPasswords.add(password);
      cleanBootstrapAdmins[targetEnv] = { username, password };
    }

    const pipeline = createPipeline(
      { name: cleanBase, description, ...initialLink },
      actorUsername
    );
    const createdSystems = [];
    const summaries = {};
    try {
      for (const targetEnv of missingEnvs) {
        let candidateName =
          targetEnv === 'prod' && source.name.toLowerCase() !== cleanBase.toLowerCase()
            ? cleanBase
            : `${cleanBase} (${targetEnv.toUpperCase()})`;
        if (catalogDb.prepare('SELECT id FROM systems WHERE name = ?').get(candidateName)) {
          candidateName = `${cleanBase} (${targetEnv.toUpperCase()})`;
        }
        const cloned = cloneSystem(
          source.id,
          {
            name: candidateName,
            environment: targetEnv,
            cloneMode,
            confirmUnmaskedData,
            selectedUserIds,
            pipelineId: pipeline.id,
            devPassword: cleanBootstrapAdmins[targetEnv].password,
            devAdminUsername: cleanBootstrapAdmins[targetEnv].username,
          },
          actorUsername
        );
        createdSystems.push(cloned.system);
        summaries[`${targetEnv}DeidentifySummary`] = cloned.deidentifySummary;
      }

      recordCatalogEvent(actorUsername, 'pipeline.provision_from_existing', String(pipeline.id), cleanBase, {
        sourceEnv,
        sourceSlug: source.slug,
        createdSlugs: createdSystems.map((s) => ({ env: s.environment, slug: s.slug })),
        cloneMode,
        deidentified: cloneMode !== 'full_unmasked',
        confirmUnmaskedData: cloneMode === 'full_unmasked' ? true : undefined,
      });
      return {
        pipeline: listPipelines().find((p) => p.id === pipeline.id),
        createdSystems,
        ...summaries,
      };
    } catch (err) {
      try {
        deletePipeline(pipeline.id, actorUsername);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  /* ---------------- Cloning with De-Identification ---------------- */

  function applyFreshBootstrapCredentialDisposition(db, { username, password }) {
    const cleanUsername = String(username || '').trim();
    const cleanPassword = String(password || '');
    if (cleanUsername.length < 3 || cleanUsername.length > 80 || /\s/.test(cleanUsername)) {
      throw new LedgerError('Bootstrap administrator username must be 3–80 characters with no spaces.', 400, 'BOOTSTRAP_ADMIN_USERNAME_INVALID');
    }
    const minPasswordLength = getEffectiveMinPasswordLength(8);
    const passwordPolicy = validatePasswordPolicy(cleanPassword, {
      username: cleanUsername,
      minLength: minPasswordLength,
    });
    if (!passwordPolicy.valid) {
      throw new LedgerError(passwordPolicy.error, 400, 'BOOTSTRAP_ADMIN_PASSWORD_INVALID');
    }
    if (db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(cleanUsername)) {
      throw new LedgerError('Bootstrap administrator username already exists among the copied accounts. Choose a different username.', 409, 'BOOTSTRAP_ADMIN_USERNAME_CONFLICT');
    }

    const disabledCopiedAccountCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM users').get().count
    );
    db.prepare(
      `UPDATE users
       SET password_hash = '',
           admin_password_hash = '',
           has_default_password = 0,
           must_change_password = 1,
           is_disabled = 1,
           pending_admin_confirmation = 0`
    ).run();

    const settings = db.prepare(
      'SELECT country, timezone, locale, date_format, time_format, default_currency FROM system_settings WHERE id = 1'
    ).get() || {};
    const passwordHash = hashPassword(cleanPassword);
    const createdAt = utcNowIso();
    const result = db.prepare(
      `INSERT INTO users (
        username, email, title, given_name, middle_names, family_name, suffix,
        is_mononym, name_order, full_name, display_name, theme,
        role, admin_role, password_hash, admin_password_hash,
        all_systems_access, is_disabled, has_default_password, must_change_password,
        pending_admin_confirmation, use_system_regional, country, timezone, locale,
        date_format, time_format, default_currency, created_at
      ) VALUES (?, '', '', 'System', '', 'Administrator', '', 0, 'given_first',
        'System Administrator', 'System Administrator', 'light',
        'admin', 'admin', ?, ?, 1, 0, 0, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      cleanUsername,
      passwordHash,
      passwordHash,
      settings.country || 'INTL',
      settings.timezone || 'UTC',
      settings.locale || 'en-US',
      settings.date_format || 'YMD',
      settings.time_format || '24h',
      settings.default_currency || 'AUD',
      createdAt
    );
    db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '' WHERE id = 1").run();
    return {
      disabledCopiedAccountCount,
      bootstrapAdminUserId: Number(result.lastInsertRowid),
      bootstrapAdminUsername: cleanUsername,
    };
  }

  function applyMigratedUsersToStructureClone(
    srcDb,
    tgtDb,
    {
      selectedUserIds = [],
    }
  ) {
    const idSet = new Set((selectedUserIds || []).map((id) => Number(id)).filter((n) => Number.isInteger(n) && n > 0));
    if (idSet.size === 0) return { migratedCount: 0, pendingConfirmationCount: 0 };

    const srcUsers = srcDb
      .prepare(
        `SELECT id, username, email, title, given_name, middle_names, family_name, suffix,
                is_mononym, name_order, full_name, display_name, password_hash, role,
                admin_role, admin_password_hash, all_systems_access, is_disabled,
                use_system_regional, country, timezone, locale, date_format, time_format,
                default_currency, theme, created_at
         FROM users ORDER BY id ASC`
      )
      .all()
      .filter((u) => idSet.has(Number(u.id)));

    if (!srcUsers.length) return { migratedCount: 0, pendingConfirmationCount: 0 };

    let migratedCount = 0;
    let pendingConfirmationCount = 0;

    tgtDb.exec('BEGIN IMMEDIATE;');
    try {
      // Keep the separately provisioned bootstrap administrator; copied users never replace it.
      const upsertUser = tgtDb.prepare(
        `INSERT INTO users (
          username, email, title, given_name, middle_names, family_name, suffix,
          is_mononym, name_order, full_name, display_name, password_hash, role,
          admin_role, admin_password_hash, all_systems_access, is_disabled,
          has_default_password, must_change_password, pending_admin_confirmation,
          use_system_regional, country, timezone, locale, date_format, time_format,
          default_currency, theme, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const u of srcUsers) {
        const exists = tgtDb
          .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
          .get(u.username);
        if (exists) continue;
        const pwHash = '';
        const adminPwHash = '';
        const shouldDisable = true;
        const pendingConfirm = 0;
        if (pendingConfirm) pendingConfirmationCount += 1;

        upsertUser.run(
          u.username,
          u.email || '',
          u.title || '',
          u.given_name || '',
          u.middle_names || '',
          u.family_name || '',
          u.suffix || '',
          u.is_mononym ? 1 : 0,
          u.name_order || 'given_first',
          u.full_name || '',
          u.display_name || '',
          pwHash,
          u.role,
          u.admin_role || null,
          adminPwHash,
          u.all_systems_access ? 1 : 0,
          shouldDisable ? 1 : 0,
          pendingConfirm,
          u.use_system_regional ? 1 : 0,
          u.country || 'INTL',
          u.timezone || 'UTC',
          u.locale || 'en-US',
          u.date_format || 'YMD',
          u.time_format || '24h',
          u.default_currency || 'AUD',
          u.theme || 'light',
          u.created_at || utcNowIso()
        );
        migratedCount += 1;
      }
      tgtDb.exec('COMMIT;');
    } catch (err) {
      tgtDb.exec('ROLLBACK;');
      throw err;
    }
    return { migratedCount, pendingConfirmationCount };
  }

  function cloneSystem(
    sourceId,
    {
      name,
      environment = 'dev',
      cloneMode = 'deidentified',
      confirmUnmaskedData = false,
      selectedUserIds = null,
      pipelineId = undefined,
      devPassword = '',
      devAdminUsername = '',
      provisioningOperationKey = null,
      actorId = null,
    } = {},
    actorUsername = 'admin'
  ) {
    const cloneTimingEnabled = process.env.ENTRY_CATALOG_CLONE_TIMINGS === '1';
    const cloneStartedAt = cloneTimingEnabled ? performance.now() : 0;
    const clonePhases = {};
    const measureClonePhase = (name, operation) => {
      if (!cloneTimingEnabled) return operation();
      const startedAt = performance.now();
      try { return operation(); }
      finally { clonePhases[name] = Number((performance.now() - startedAt).toFixed(3)); }
    };
    const reportCloneTimings = (mode, outcome) => {
      if (!cloneTimingEnabled) return;
      console.info('[catalog-clone-timing]', JSON.stringify({
        mode, outcome, phases: clonePhases,
        totalMs: Number((performance.now() - cloneStartedAt).toFixed(3)),
      }));
    };
    const source = getSystemById(sourceId);
    if (!source) throw new LedgerError('Source bookkeeping system not found.', 404);
    if (source.isArchived) {
      throw new LedgerError('Clone-as-new requires an existing, non-archived source system.', 409, 'CLONE_SOURCE_NOT_ACTIVE');
    }
    const sourceErpIdentity = catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const sourceModuleIdentities = catalogDb.prepare(
      'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const sourceModuleRows = catalogDb.prepare(
      'SELECT module_type, module_guid, status FROM erp_modules WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const sourceModuleGuidByType = new Map(
      sourceModuleIdentities.map((row) => [
        String(row.module_type || '').trim().toLowerCase(),
        String(row.module_guid || '').trim().toLowerCase(),
      ])
    );
    const moduleGuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    let rawEnabledModules;
    try {
      rawEnabledModules = JSON.parse(
        catalogDb.prepare('SELECT enabled_modules_json FROM systems WHERE id = ?').get(source.id)?.enabled_modules_json
      );
    } catch {
      throw new LedgerError('The clone source has malformed enabled-module state.', 409, 'CLONE_SOURCE_MODULE_STATE_INVALID');
    }
    const optionalModuleTypes = ERP_MODULE_TYPES.filter((moduleType) => moduleType !== 'books');
    if (!Array.isArray(rawEnabledModules) ||
        rawEnabledModules.some((moduleType) => typeof moduleType !== 'string' || !optionalModuleTypes.includes(moduleType)) ||
        new Set(rawEnabledModules).size !== rawEnabledModules.length) {
      throw new LedgerError('The clone source enabled-module state is unknown, duplicated or malformed.', 409, 'CLONE_SOURCE_MODULE_STATE_INVALID');
    }
    const enabledModuleSet = new Set(rawEnabledModules);
    const sourceIdentityRowsValid =
      sourceModuleIdentities.length === ERP_MODULE_TYPES.length &&
      sourceModuleGuidByType.size === ERP_MODULE_TYPES.length &&
      sourceModuleIdentities.every((row) =>
        ERP_MODULE_TYPES.includes(String(row.module_type || '').trim().toLowerCase()) &&
        row.lifecycle_state === 'ACTIVE' &&
        moduleGuidPattern.test(String(row.module_guid || '').trim().toLowerCase())
      ) &&
      new Set(sourceModuleIdentities.map((row) => String(row.module_guid || '').trim().toLowerCase())).size === ERP_MODULE_TYPES.length;
    const sourceModuleRowsByType = new Map(
      sourceModuleRows.map((row) => [String(row.module_type || '').trim().toLowerCase(), row])
    );
    const sourceModuleRowsValid =
      sourceModuleRows.length === ERP_MODULE_TYPES.length &&
      sourceModuleRowsByType.size === ERP_MODULE_TYPES.length &&
      sourceModuleRows.every((row) => {
        const moduleType = String(row.module_type || '').trim().toLowerCase();
        const moduleGuid = String(row.module_guid || '').trim().toLowerCase();
        const expectedStatus = moduleType === 'books' || enabledModuleSet.has(moduleType) ? 'active' : 'disabled';
        return ERP_MODULE_TYPES.includes(moduleType) &&
          moduleGuidPattern.test(moduleGuid) &&
          ['active', 'disabled'].includes(String(row.status || '').toLowerCase()) &&
          String(row.status || '').toLowerCase() === expectedStatus &&
          sourceModuleGuidByType.get(moduleType) === moduleGuid &&
          String((source.modules || []).find((module) => module.moduleType === moduleType)?.moduleGuid || '').toLowerCase() === moduleGuid;
      }) &&
      new Set(sourceModuleRows.map((row) => String(row.module_guid || '').trim().toLowerCase())).size === ERP_MODULE_TYPES.length;
    if (sourceErpIdentity?.lifecycle_state !== 'ACTIVE' ||
        !sourceIdentityRowsValid ||
        !sourceModuleRowsValid ||
        (source.modules || []).length !== ERP_MODULE_TYPES.length ||
        ERP_MODULE_TYPES.some((moduleType) => !sourceModuleGuidByType.has(moduleType)) ||
        source.enabledModules.length !== rawEnabledModules.length ||
        rawEnabledModules.some((moduleType) => !source.enabledModules.includes(moduleType))) {
      throw new LedgerError('Clone-as-new requires a complete, consistent ACTIVE source module identity and enablement state.', 409, 'CLONE_SOURCE_MODULE_STATE_INVALID');
    }
    const sourceGeneration = readSystemPathGeneration(source, {
      required: true,
      allowedStates: ['active'],
    });

    const cleanEnv = normalizeEnvironment(environment);
    const supportedCloneModes = ['deidentified', 'full_unmasked', 'structure_only'];
    if (!supportedCloneModes.includes(cloneMode)) {
      throw new LedgerError(
        'Clone mode must be one of: deidentified, full_unmasked or structure_only.',
        400,
        'CLONE_MODE_INVALID'
      );
    }
    const cleanMode = cloneMode;
    if (cleanMode === 'full_unmasked' && confirmUnmaskedData !== true) {
      throw new LedgerError(
        'Explicit confirmation is required to clone unmasked data without de-identification.',
        400
      );
    }
    const cleanName =
      typeof name === 'string' && name.trim()
        ? name.trim()
        : `${source.name} (${cleanEnv.toUpperCase()})`;

    if (cleanName.length > 80) {
      throw new LedgerError('Cloned system name must be 1–80 characters.', 400);
    }
    const hasSelectedUsers = Array.isArray(selectedUserIds) && selectedUserIds.length > 0;
    const needsDevPassword = true;
    const effectiveDevPassword =
      typeof devPassword === 'string' && devPassword.length >= 8
        ? devPassword
        : !needsDevPassword
          ? crypto.randomBytes(16).toString('hex')
          : '';
    const minDevPwLen = getEffectiveMinPasswordLength(8);
    if (!effectiveDevPassword || effectiveDevPassword.length < minDevPwLen || effectiveDevPassword.length > 128) {
      throw new LedgerError(`Password must be ${minDevPwLen}–128 characters long.`, 400);
    }

    const effectivePipelineId =
      pipelineId !== undefined ? (pipelineId ? Number(pipelineId) : null) : source.pipelineId;
    const scopedOperationKey = scopeProvisioningOperationKey('clone', provisioningOperationKey);
    const requestFingerprint = {
      operation: 'clone_as_new',
      actorId: String(actorId || actorUsername || '').trim(),
      sourceSystemId: Number(source.id),
      sourceErpGuid: source.erpGuid,
      sourcePathGenerationId: sourceGeneration.generationId,
      sourceModuleIdentityMap: ERP_MODULE_TYPES.map((moduleType) => ({
        moduleType,
        moduleGuid: sourceModuleGuidByType.get(moduleType),
      })),
      cloneMode: cleanMode,
      environment: cleanEnv,
      name: cleanName,
      confirmUnmaskedData: Boolean(confirmUnmaskedData),
      selectedUserIds: hasSelectedUsers
        ? [...new Set(selectedUserIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b)
        : null,
      pipelineId: effectivePipelineId,
      bootstrapAdminUsername: String(devAdminUsername || '').trim(),
    };
    const existingOperation = scopedOperationKey
      ? pathReservations.readByOperationKey({ operationKey: scopedOperationKey, requestFingerprint })
      : null;
    const existingOperationSystem = existingOperation
      ? catalogDb.prepare('SELECT id, name FROM systems WHERE path_generation_id = ? AND erp_guid = ?')
        .get(existingOperation.generationId, existingOperation.erpGuid)
      : null;
    const dup = catalogDb.prepare('SELECT id FROM systems WHERE name = ?').get(cleanName);
    if (dup && (!existingOperationSystem || existingOperationSystem.id !== dup.id || existingOperationSystem.name !== cleanName)) {
      throw new LedgerError(`A bookkeeping system named "${cleanName}" already exists.`, 409);
    }
    if (existingOperation?.lifecycleState === 'active') {
      if (!existingOperationSystem || existingOperationSystem.name !== cleanName) {
        throw new LedgerError('This idempotency key is already bound to a different completed clone.', 409, 'IDEMPOTENCY_KEY_REUSED');
      }
      const existingClone = getSystemById(existingOperationSystem.id);
      if (!existingClone || existingClone.isArchived ||
          existingClone.pathGenerationId !== existingOperation.generationId ||
          existingClone.erpGuid !== existingOperation.erpGuid) {
        throw new LedgerError('This completed clone idempotency key is bound to a target that has since changed state or identity.', 409, 'IDEMPOTENCY_TARGET_CHANGED');
      }
      const replayContext = getSystemContext(existingClone.slug);
      const replayBootstrap = replayContext.db.prepare(
        'SELECT password_hash AS passwordHash, is_disabled AS isDisabled FROM users WHERE LOWER(username) = LOWER(?)'
      ).get(devAdminUsername);
      if (!replayBootstrap || replayBootstrap.isDisabled ||
          !verifyPassword(effectiveDevPassword, replayBootstrap.passwordHash)) {
        throw new LedgerError('The completed clone idempotency key was replayed with different bootstrap administrator credentials.', 409, 'IDEMPOTENCY_CREDENTIAL_MISMATCH');
      }
      return {
        system: { ...existingClone, provisioningOperationReplayed: true },
        cloneMode: cleanMode,
        deidentifySummary: null,
        userMigrationSummary: null,
        operationAlreadyCompleted: true,
      };
    }

    clonePhases.preflightMs = cloneTimingEnabled ? Number((performance.now() - cloneStartedAt).toFixed(3)) : 0;
    if (cleanMode === 'structure_only') {
      // Extract clean configuration snapshot and apply to a brand-new empty DB
      const srcCtx = measureClonePhase('sourceContextOpenMs', () => getSystemContext(source.slug));
      const sourceCurrencyAnchor = assertCatalogBooksCurrencyBinding(srcCtx.db, source);
      const snapshot = measureClonePhase('configurationSnapshotMs', () =>
        extractConfigSnapshot(srcCtx.db, { includeOpeningBalances: false })
      );
      const bootstrapUser = String(devAdminUsername || '').trim();
      const provisioningOwnership = { createdFiles: [], createdDirectories: [] };
      const created = measureClonePhase('targetProvisioningMs', () => createSystem(
        {
          name: cleanName,
          currency: source.currency,
          accountingMethod: source.accountingMethod,
          fiscalYearStart: source.fiscalYearStart,
          fiscalYearEnd: source.fiscalYearEnd,
          description: `Structure-only ${cleanEnv.toUpperCase()} clone of ${source.name}`,
          environment: cleanEnv,
          pipelineId: effectivePipelineId,
          enabledModules: source.enabledModules,
          initialAdmin: {
            username: bootstrapUser,
            givenName: 'System',
            familyName: 'Admin',
            adminRole: 'admin',
            password: effectiveDevPassword,
          },
          provisioningOperationKey: scopedOperationKey,
        },
        actorUsername,
        {
          deferPathGenerationActivation: true,
          preScopedOperationKey: true,
          preScopedRequestFingerprint: requestFingerprint,
          provisioningOwnership,
        }
      ));
      if (created.provisioningOperationReplayed) {
        return {
          system: created,
          cloneMode: 'structure_only',
          deidentifySummary: null,
          userMigrationSummary: null,
          operationAlreadyCompleted: true,
        };
      }
      let userMigrationSummary;
      try {
        const tgtCtx = measureClonePhase('targetContextOpenMs', () => getSystemContext(created.slug));
        measureClonePhase('configurationApplyMs', () => applyConfigPackage(snapshot, tgtCtx.db, {
          actorUsername,
          packageVersion: 'structure-clone',
        }));
        userMigrationSummary = hasSelectedUsers
          ? measureClonePhase('userMigrationMs', () => applyMigratedUsersToStructureClone(srcCtx.db, tgtCtx.db, {
              selectedUserIds,
            }))
          : { migratedCount: 0, pendingConfirmationCount: 0 };
        recordCatalogEvent(actorUsername, 'system.clone', created.slug, created.name, {
          sourceSlug: source.slug,
          cloneMode: 'structure_only',
          environment: cleanEnv,
          copiedAccountsDisabled: true,
          ...userMigrationSummary,
        });
        const targetCurrency = tgtCtx.ledger.resolveLedger(1).currency;
        if (targetCurrency !== sourceCurrencyAnchor.currency) {
          throw new LedgerError('Structure clone target ledger currency differs from the verified source system currency.', 409, 'CLONE_TARGET_CURRENCY_INCONSISTENT');
        }
        activateCoreBoundBooksSystem(tgtCtx.db, {
          systemSlug: created.slug,
          erpGuid: created.erpGuid,
          pathGenerationId: created.pathGenerationId,
          currency: targetCurrency,
        });
        const completedSystem = getSystemById(created.id);
        measureClonePhase('pathGenerationActivationMs', () => pathReservations.transition({
          generationId: created.pathGenerationId,
          erpGuid: created.erpGuid,
          action: 'activate',
        }));
        return {
          system: completedSystem,
          cloneMode: 'structure_only',
          deidentifySummary: null,
          userMigrationSummary,
        };
      } catch (error) {
        closeSystemContext(created.slug);
        if (coreCurrencyProvisioner) {
          fenceCoreBoundProvisioning({
            systemSlug: created.slug,
            erpGuid: created.erpGuid,
            pathGenerationId: created.pathGenerationId,
          }, 'STRUCTURE_CLONE_FAILED');
        } else {
          rollbackNewCatalogPaths(
            provisioningOwnership.createdFiles,
            provisioningOwnership.createdDirectories
          );
          measureClonePhase('rollbackCleanupMs', () => cleanupProvisioningGeneration({
            generationId: created.pathGenerationId,
            erpGuid: created.erpGuid,
          }, provisioningOwnership));
        }
        throw error;
      } finally {
        reportCloneTimings('structure_only', 'completed_or_failed');
      }
    }

    // Full data clone (de-identified by default, or full_unmasked when explicitly confirmed & audited)
    const srcCtx = measureClonePhase('sourceContextOpenMs', () => getSystemContext(source.slug));
    measureClonePhase('sourceWalCheckpointMs', () => {
      try { srcCtx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
      catch { /* ignore checkpoint error */ }
    });
    const { dbPath: srcDbPath, attachmentsDir: srcAttachmentsDir } = getSystemPaths(source);
    let provisioningReservation = null;
    let registered = null;
    let coreBindingProvisioned = false;
    let coreBindingIdentity = null;
    let slug = '';
    let dbFilename = '';
    let attachmentsDirname = '';
    let tgtDbPath = '';
    let tgtAttachmentsDir = '';
    let erpGuid = '';
    let erpDbFilename = '';
    let erpDir = '';
    let erpDbPath = '';
    let clonePlan = null;
    let erpCreationCapability = null;
    let tgtDb = null;
    let cloneCtx = null;
    let sourceUnmaskedAuditDetails = null;
    let sourceUnmaskedAuditAt = null;
    try {
      provisioningReservation = measureClonePhase('targetReservationMs', () =>
        reserveNewSystemPaths(cleanName, scopedOperationKey, requestFingerprint)
      );
      ({ slug, dbFilename, attachmentsDirname, erpGuid, erpDbFilename } = provisioningReservation);
      const sourceCurrencyAnchor = assertCatalogBooksCurrencyBinding(srcCtx.db, source);
      coreBindingIdentity = {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        currency: sourceCurrencyAnchor.currency,
      };
      tgtDbPath = catalogDatabasePath(`systems/${dbFilename}`, 'Cloned Books database path');
      tgtAttachmentsDir = catalogStoragePath(`systems/${attachmentsDirname}`, 'Cloned attachments directory');
      erpDir = catalogStoragePath(`erps/${erpGuid}`, 'Cloned ERP directory');
      erpDbPath = catalogDatabasePath(erpDbFilename, 'Cloned ERP database path');
      // Freeze the complete nested attachment destination set before the first
      // clone write. Source entries are lstat-validated and every target path
      // is included in the destination collision preflight.
      const attachmentInventory = [];
      if (cleanMode === 'full_unmasked' && srcAttachmentsDir && catalogPathExists(srcAttachmentsDir)) {
        const sourceRootStat = fs.lstatSync(srcAttachmentsDir);
        if (sourceRootStat.isSymbolicLink() || !sourceRootStat.isDirectory()) {
          throw new LedgerError('Source attachments are not a safe directory for cloning.', 409);
        }
        const inventoryDirectory = (sourceDirectory, relativeDirectory = '') => {
          const parentStat = fs.lstatSync(sourceDirectory);
          if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
            throw new LedgerError('Source attachments changed to an unsafe directory during inventory.', 409);
          }
          for (const entry of fs.readdirSync(sourceDirectory, { withFileTypes: true })) {
            const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
            const fromPath = catalogStoragePath(
              `systems/${source.attachmentsDirname}/${relativePath}`,
              'Source attachment path'
            );
            const toPath = catalogStoragePath(
              `systems/${attachmentsDirname}/${relativePath}`,
              'Cloned attachment path'
            );
            const entryStat = fs.lstatSync(fromPath);
            if (entryStat.isSymbolicLink()) {
              throw new LedgerError('Source attachments contain a symbolic link.', 409);
            }
            if (entryStat.isDirectory()) {
              attachmentInventory.push({ type: 'directory', relativePath, sourcePath: fromPath, targetPath: toPath });
              inventoryDirectory(fromPath, relativePath);
            } else if (entryStat.isFile()) {
              attachmentInventory.push({ type: 'file', relativePath, sourcePath: fromPath, targetPath: toPath });
            } else {
              throw new LedgerError('Source attachments contain an unsupported filesystem entry.', 409);
            }
          }
        };
        inventoryDirectory(srcAttachmentsDir);
      }
      const nestedAttachmentDirectories = attachmentInventory
        .filter((entry) => entry.type === 'directory')
        .map((entry) => entry.targetPath);
      const nestedAttachmentFiles = attachmentInventory
        .filter((entry) => entry.type === 'file')
        .map((entry) => entry.targetPath);
      clonePlan = preflightNewSystemDestinations({
        slug,
        dbPath: tgtDbPath,
        attachmentsDir: tgtAttachmentsDir,
        additionalAbsentDirectories: [erpDir, ...nestedAttachmentDirectories],
        additionalAbsentFiles: nestedAttachmentFiles,
        additionalDatabasePaths: [erpDbPath],
        label: 'Full-data clone',
      });
      ensureNewCatalogDirectory(clonePlan.systemDir, clonePlan.verifiedDirectories, clonePlan.createdDirectories);
      ensureNewCatalogDirectory(tgtAttachmentsDir, clonePlan.verifiedDirectories, clonePlan.createdDirectories);
      ensureNewCatalogDirectory(erpDir, clonePlan.verifiedDirectories, clonePlan.createdDirectories);
      for (const entry of attachmentInventory) {
        if (entry.type === 'directory') {
          const sourceDirectoryStat = fs.lstatSync(entry.sourcePath);
          if (sourceDirectoryStat.isSymbolicLink() || !sourceDirectoryStat.isDirectory()) {
            throw new LedgerError('Source attachment directory changed after inventory.', 409);
          }
          ensureNewCatalogDirectory(entry.targetPath, clonePlan.verifiedDirectories, clonePlan.createdDirectories);
        }
      }
      if (coreCurrencyProvisioner) {
        const binding = coreCurrencyProvisioner.provisionSystemBook({
          ...coreBindingIdentity,
          name: cleanName,
        });
        coreBindingProvisioned = true;
        if (binding?.currency !== sourceCurrencyAnchor.currency ||
            binding?.erpGuid !== erpGuid ||
            binding?.pathGenerationId !== provisioningReservation.generationId) {
          throw new LedgerError('Core clone binding does not match the reserved target identity and source currency.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
        }
        coreCurrencyProvisioner.beginFirstLedgerProvisioning(coreBindingIdentity);
      }
      measureClonePhase('booksDatabaseCopyMs', () =>
        fs.copyFileSync(srcDbPath, tgtDbPath, fs.constants.COPYFILE_EXCL)
      );
      clonePlan.createdFiles.push(tgtDbPath);
      erpCreationCapability = reserveNewErpDatabase(erpDbPath, clonePlan.createdFiles);
      let attachmentsCopied = 0;
      measureClonePhase('attachmentCopyMs', () => {
      for (const entry of attachmentInventory) {
        if (entry.type !== 'file') continue;
        // Revalidate the source directory chain and leaf after the frozen
        // inventory, immediately before each copy. This narrows replacement
        // races; it does not claim descriptor-relative race elimination.
        let sourceParent = srcAttachmentsDir;
        const parentComponents = path.posix.dirname(entry.relativePath).split('/').filter((component) => component && component !== '.');
        let relativeParent = '';
        for (const component of parentComponents) {
          relativeParent = relativeParent ? `${relativeParent}/${component}` : component;
          sourceParent = catalogStoragePath(
            `systems/${source.attachmentsDirname}/${relativeParent}`,
            'Source attachment directory'
          );
          const parentStat = fs.lstatSync(sourceParent);
          if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
            throw new LedgerError('Source attachment parent changed to an unsafe filesystem object during cloning.', 409);
          }
        }
        const sourceStat = fs.lstatSync(entry.sourcePath);
        if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
          throw new LedgerError('Source attachments changed to an unsafe filesystem object during cloning.', 409);
        }
        fs.copyFileSync(entry.sourcePath, entry.targetPath, fs.constants.COPYFILE_EXCL);
        clonePlan.createdFiles.push(entry.targetPath);
        attachmentsCopied += 1;
      }
      });
      tgtDb = measureClonePhase('targetBooksOpenAndMigrateMs', () =>
        createDatabase(tgtDbPath, { attachmentsDir: tgtAttachmentsDir, writeSetupTokenFile: false })
      );
      rebindBooksSystemCurrencyAnchor(tgtDb, {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        functionalCurrency: sourceCurrencyAnchor.currency,
      });
      const cloneDesc =
        cleanMode === 'full_unmasked'
          ? `Unmasked (full data) ${cleanEnv.toUpperCase()} clone of ${source.name}`
          : `De-identified ${cleanEnv.toUpperCase()} clone of ${source.name}`;
      // Update primary ledger name inside the cloned DB
      tgtDb
        .prepare('UPDATE ledgers SET name = ?, description = ? WHERE id = (SELECT id FROM ledgers ORDER BY id ASC LIMIT 1)')
        .run(cleanName, cloneDesc);

      let deidentifySummary = null;
      if (cleanMode === 'full_unmasked') {
        const nowIso = utcNowIso();
        tgtDb.exec('BEGIN IMMEDIATE;');
        try {
          tgtDb.prepare('DELETE FROM sessions').run();
          try {
            tgtDb.prepare('DELETE FROM api_tokens').run();
          } catch {
            // table may not exist on legacy DBs
          }
          invalidateExternalIntegrationState(tgtDb);
          const credentialDisposition = applyFreshBootstrapCredentialDisposition(tgtDb, {
            username: devAdminUsername,
            password: effectiveDevPassword,
          });
          const auditDetails = {
            sourceSlug: source.slug,
            sourceName: source.name,
            sourceEnvironment: source.environment || 'prod',
            targetSlug: slug,
            targetName: cleanName,
            targetEnvironment: cleanEnv,
            cloneMode: 'full_unmasked',
            deidentified: false,
            confirmUnmaskedData: true,
            copiedAccountsDisabled: credentialDisposition.disabledCopiedAccountCount,
            bootstrapAdminUsername: credentialDisposition.bootstrapAdminUsername,
            attachmentsCopied,
            confirmedBy: actorUsername,
            confirmedAt: nowIso,
          };
          tgtDb
            .prepare(
              `INSERT INTO audit_logs (actor_user_id, actor_username, actor_duty, actor_role, action, target_type, target_id, target_label, details_json, created_at)
               VALUES (NULL, ?, 'system', 'catalog_admin', 'system.clone_unmasked', 'system', '', ?, ?, ?)`
            )
            .run(
              actorUsername,
              `Unmasked (non-de-identified) clone created from "${source.name}" (${(source.environment || 'prod').toUpperCase()} → ${cleanEnv.toUpperCase()})`,
              JSON.stringify(auditDetails),
              nowIso
            );
          tgtDb.exec('COMMIT;');
        } catch (err) {
          tgtDb.exec('ROLLBACK;');
          throw err;
        }
        sourceUnmaskedAuditAt = nowIso;
        sourceUnmaskedAuditDetails = {
          targetSlug: slug,
          targetName: cleanName,
          targetEnvironment: cleanEnv,
          cloneMode: 'full_unmasked',
          deidentified: false,
          confirmUnmaskedData: true,
          attachmentsCopied,
        };
      } else {
        deidentifySummary = measureClonePhase('deidentificationMs', () =>
          deidentifySystemDatabase(tgtDb, {
            sourceName: source.name,
            actorUsername,
          })
        );
        tgtDb.exec('BEGIN IMMEDIATE;');
        try {
          const credentialDisposition = applyFreshBootstrapCredentialDisposition(tgtDb, {
            username: devAdminUsername,
            password: effectiveDevPassword,
          });
          deidentifySummary.disabledCopiedAccounts = credentialDisposition.disabledCopiedAccountCount;
          deidentifySummary.bootstrapAdminUsername = credentialDisposition.bootstrapAdminUsername;
          tgtDb.exec('COMMIT;');
        } catch (error) {
          tgtDb.exec('ROLLBACK;');
          throw error;
        }
      }

      registered = registerExistingSystemFile({
        slug,
        name: cleanName,
        dbFilename,
        attachmentsDirname,
        erpGuid,
        erpDbFilename,
        currency: source.currency,
        accountingMethod: source.accountingMethod,
        fiscalYearStart: source.fiscalYearStart,
        fiscalYearEnd: source.fiscalYearEnd,
        description: cloneDesc,
        isArchived: false,
        isTutorial: false,
        environment: cleanEnv,
        pipelineId: effectivePipelineId,
        enabledModules: source.enabledModules,
        provisioningReservation,
      });

      cloneCtx = measureClonePhase('targetContextConstructionMs', () =>
        buildSystemContext(tgtDb, { taxOptions })
      );
      measureClonePhase('erpStoreOpenAndAttachMs', () =>
        attachErpStoreToContext(cloneCtx, registered, { creationCapability: erpCreationCapability })
      );
      cloneCtx.system = registered;
      pruneContextCache();
      contextCache.set(slug, { ctx: cloneCtx, lastAccess: Date.now() });

      if (cleanMode === 'full_unmasked') {
        recordCatalogEvent(actorUsername, 'system.clone_unmasked', registered.slug, registered.name, {
          sourceSlug: source.slug,
          sourceEnvironment: source.environment || 'prod',
          environment: cleanEnv,
          cloneMode: 'full_unmasked',
          deidentified: false,
          confirmUnmaskedData: true,
          attachmentsCopied,
          pathGenerationId: registered.pathGenerationId,
        });
      } else {
        recordCatalogEvent(actorUsername, 'system.clone_deidentified', registered.slug, registered.name, {
          sourceSlug: source.slug,
          environment: cleanEnv,
          ...deidentifySummary,
          pathGenerationId: registered.pathGenerationId,
        });
      }
      const targetCurrency = tgtDb.prepare(
        'SELECT currency FROM ledgers WHERE id = 1'
      ).get()?.currency;
      if (targetCurrency !== sourceCurrencyAnchor.currency) {
        throw new LedgerError('Full clone target ledger currency differs from the verified source system currency.', 409, 'CLONE_TARGET_CURRENCY_INCONSISTENT');
      }
      activateCoreBoundBooksSystem(tgtDb, {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        currency: targetCurrency,
      });
      const completedSystem = getSystemById(registered.id);
      pathReservations.transition({
        generationId: provisioningReservation.generationId,
        erpGuid: provisioningReservation.erpGuid,
        action: 'activate',
      });
      let sourceAuditRecorded = null;
      let sourceAuditError = null;
      if (sourceUnmaskedAuditDetails) {
        try {
          srcCtx.db.prepare(
            `INSERT INTO audit_logs (actor_user_id, actor_username, actor_duty, actor_role, action, target_type, target_id, target_label, details_json, created_at)
             VALUES (NULL, ?, 'system', 'catalog_admin', 'system.cloned_unmasked', 'system', '', ?, ?, ?)`
          ).run(
            actorUsername,
            `Unmasked data cloned to "${cleanName}" (${cleanEnv.toUpperCase()}) without de-identification`,
            JSON.stringify(sourceUnmaskedAuditDetails),
            sourceUnmaskedAuditAt
          );
          sourceAuditRecorded = true;
        } catch (err) {
          sourceAuditRecorded = false;
          sourceAuditError = String(err?.message || 'Source tenant audit append failed').slice(0, 240);
          recordCatalogAuditEvent({
            actor: actorUsername,
            action: 'system.clone_unmasked_source_audit_failed',
            targetType: 'catalog-system',
            targetId: registered.slug,
            outcome: 'failure',
            reasonCode: 'SOURCE_AUDIT_APPEND_FAILED',
            details: {
              sourceSlug: source.slug,
              targetSlug: registered.slug,
              sourceAuditRecorded: false,
              errorSummary: sourceAuditError,
            },
          });
        }
      }

      return {
        system: completedSystem,
        cloneMode: cleanMode,
        deidentifySummary,
        ...(cleanMode === 'full_unmasked' ? {
          sourceAuditRecorded: Boolean(sourceAuditRecorded),
          ...(sourceAuditError ? { sourceAuditError } : {}),
        } : {}),
        unmaskedAuditRecorded: cleanMode === 'full_unmasked',
      };
    } catch (err) {
      if (contextCache.get(slug)?.ctx === cloneCtx) contextCache.delete(slug);
      try {
        cloneCtx?.erpStore?.close?.();
      } catch {
        // ignore
      }
      if (tgtDb) {
        try {
          tgtDb.close();
        } catch {
          // ignore
        }
      }
      if (coreBindingProvisioned && coreBindingIdentity) {
        fenceCoreBoundProvisioning(coreBindingIdentity, 'FULL_CLONE_FAILED');
      } else {
        if (clonePlan) {
          // Do not infer ownership from post-failure existence. A sidecar may
          // have appeared after preflight through an external actor; only paths
          // explicitly created and recorded by this clone are eligible for rollback.
          rollbackNewCatalogPaths(clonePlan.createdFiles, clonePlan.createdDirectories);
        }
        cleanupProvisioningGeneration(provisioningReservation, {
          createdFiles: clonePlan?.createdFiles || [],
          createdDirectories: clonePlan?.createdDirectories || [],
        });
      }
      if (err?.code === 'PROVISIONING_TARGET_EXISTS') {
        throw new LedgerError('Full-data clone destination already exists; refusing to adopt or overwrite Catalog storage.', 409);
      }
      throw err;
    } finally {
      reportCloneTimings(cleanMode, 'completed_or_failed');
    }
  }

  /* ---------------- Signed Change Packages & Staged Promotions ---------------- */

  function mapChangePackageRow(row, { includePayload = false } = {}) {
    if (!row) return null;
    const base = {
      id: Number(row.id),
      pipelineId: row.pipelineId ? Number(row.pipelineId) : null,
      version: row.version,
      title: row.title,
      notes: row.notes || '',
      sourceSystemId: row.sourceSystemId ? Number(row.sourceSystemId) : null,
      sourceSystemName: row.sourceSystemName || '',
      includeOpeningBalances: Boolean(row.includeOpeningBalances),
      sha256Checksum: row.sha256Checksum,
      signatureHmac: row.signatureHmac,
      status: row.status,
      testAppliedAt: row.testAppliedAt || null,
      testAppliedBy: row.testAppliedBy || null,
      testVerifiedAt: row.testVerifiedAt || null,
      testVerifiedBy: row.testVerifiedBy || null,
      prodAppliedAt: row.prodAppliedAt || null,
      prodAppliedBy: row.prodAppliedBy || null,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    };
    if (includePayload) {
      try {
        base.payload = JSON.parse(row.payloadJson || '{}');
      } catch {
        base.payload = {};
      }
    }
    return base;
  }

  const PKG_SELECT_SQL = `
    SELECT id, pipeline_id AS pipelineId, version, title, notes,
           source_system_id AS sourceSystemId, source_system_name AS sourceSystemName,
           include_opening_balances AS includeOpeningBalances, payload_json AS payloadJson,
           sha256_checksum AS sha256Checksum, signature_hmac AS signatureHmac, status,
           test_applied_at AS testAppliedAt, test_applied_by AS testAppliedBy,
           test_verified_at AS testVerifiedAt, test_verified_by AS testVerifiedBy,
           prod_applied_at AS prodAppliedAt, prod_applied_by AS prodAppliedBy,
           created_by AS createdBy, created_at AS createdAt
    FROM change_packages
  `;

  function listChangePackages({ pipelineId = null } = {}) {
    const rows = pipelineId
      ? catalogDb
          .prepare(`${PKG_SELECT_SQL} WHERE pipeline_id = ? ORDER BY id DESC`)
          .all(Number(pipelineId))
      : catalogDb.prepare(`${PKG_SELECT_SQL} ORDER BY id DESC`).all();
    return rows.map((r) => mapChangePackageRow(r, { includePayload: false }));
  }

  function getChangePackage(id, { includePayload = true } = {}) {
    const row = catalogDb.prepare(`${PKG_SELECT_SQL} WHERE id = ?`).get(Number(id));
    return mapChangePackageRow(row, { includePayload });
  }

  function createChangePackage(
    {
      pipelineId = null,
      sourceSystemId,
      version = '',
      title = '',
      notes = '',
      includeOpeningBalances = false,
    } = {},
    actorUsername = 'admin'
  ) {
    const source = getSystemById(sourceSystemId);
    if (!source) throw new LedgerError('Source bookkeeping system not found.', 404);
    const effectivePipelineId = pipelineId ? Number(pipelineId) : source.pipelineId;

    const cleanTitle = String(title || '').trim() || `Config Release from ${source.name}`;
    const existingCount = Number(
      catalogDb
        .prepare('SELECT COUNT(*) AS count FROM change_packages WHERE pipeline_id IS ?')
        .get(effectivePipelineId).count
    );
    const cleanVersion = String(version || '').trim() || `v1.${existingCount + 1}.0`;

    const srcCtx = getSystemContext(source.slug);
    const payload = extractConfigSnapshot(srcCtx.db, {
      includeOpeningBalances: Boolean(includeOpeningBalances),
    });
    const secret = getPackageSigningSecret();
    const { sha256Checksum, signatureHmac } = computePackageIntegrity(payload, secret);

    const srcEnv = normalizeEnvironment(source.environment || 'dev');
    const initialStatus =
      srcEnv === 'prod' ? 'applied_prod' : srcEnv === 'test' ? 'applied_test' : 'draft';
    const nowIso = utcNowIso();

    const info = catalogDb
      .prepare(
        `INSERT INTO change_packages (
          pipeline_id, version, title, notes, source_system_id, source_system_name,
          include_opening_balances, payload_json, sha256_checksum, signature_hmac,
          status, created_by, created_at, test_applied_at, test_applied_by, prod_applied_at, prod_applied_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        effectivePipelineId,
        cleanVersion,
        cleanTitle,
        String(notes || '').trim(),
        source.id,
        source.name,
        includeOpeningBalances ? 1 : 0,
        JSON.stringify(payload),
        sha256Checksum,
        signatureHmac,
        initialStatus,
        actorUsername,
        nowIso,
        srcEnv === 'test' ? nowIso : null,
        srcEnv === 'test' ? actorUsername : null,
        srcEnv === 'prod' ? nowIso : null,
        srcEnv === 'prod' ? actorUsername : null
      );

    const pkg = getChangePackage(Number(info.lastInsertRowid), { includePayload: true });
    recordCatalogEvent(actorUsername, 'package.create', cleanVersion, cleanTitle, {
      packageId: pkg.id,
      sourceSystem: source.slug,
      sourceEnvironment: srcEnv,
      initialStatus,
      sha256: sha256Checksum.slice(0, 16),
    });
    return pkg;
  }

  function exportChangePackage(id) {
    const pkg = getChangePackage(id, { includePayload: true });
    if (!pkg) throw new LedgerError('Change package not found.', 404);
    return {
      format: 'entry-change-package/v1',
      exportedAt: utcNowIso(),
      version: pkg.version,
      title: pkg.title,
      notes: pkg.notes,
      sourceSystemName: pkg.sourceSystemName,
      includeOpeningBalances: pkg.includeOpeningBalances,
      sha256Checksum: pkg.sha256Checksum,
      signatureHmac: pkg.signatureHmac,
      payload: pkg.payload,
    };
  }

  function importChangePackage(pkgObj, { pipelineId = null, verifySignature = true } = {}, actorUsername = 'admin') {
    if (!pkgObj || typeof pkgObj !== 'object' || !pkgObj.payload) {
      throw new LedgerError('Invalid Change Package JSON file.', 400);
    }
    const secret = getPackageSigningSecret();
    const verification = verifyPackageIntegrity(
      {
        payload: pkgObj.payload,
        sha256Checksum: pkgObj.sha256Checksum,
        signatureHmac: verifySignature ? pkgObj.signatureHmac : null,
      },
      secret
    );
    if (!verification.valid) {
      throw new LedgerError(verification.reason, 400);
    }

    const cleanVersion = String(pkgObj.version || 'v1.0.0-imported').trim();
    const cleanTitle = String(pkgObj.title || 'Imported Change Package').trim();
    const { sha256Checksum, signatureHmac } = computePackageIntegrity(pkgObj.payload, secret);

    const info = catalogDb
      .prepare(
        `INSERT INTO change_packages (
          pipeline_id, version, title, notes, source_system_id, source_system_name,
          include_opening_balances, payload_json, sha256_checksum, signature_hmac,
          status, created_by, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'draft', ?, ?)`
      )
      .run(
        pipelineId ? Number(pipelineId) : null,
        cleanVersion,
        cleanTitle,
        String(pkgObj.notes || '').trim(),
        String(pkgObj.sourceSystemName || 'Imported'),
        pkgObj.includeOpeningBalances ? 1 : 0,
        JSON.stringify(pkgObj.payload),
        sha256Checksum,
        signatureHmac,
        actorUsername,
        utcNowIso()
      );
    const pkg = getChangePackage(Number(info.lastInsertRowid), { includePayload: true });
    recordCatalogEvent(actorUsername, 'package.import', cleanVersion, cleanTitle, {
      packageId: pkg.id,
      sha256: sha256Checksum.slice(0, 16),
    });
    return pkg;
  }

  function previewChangePackageDiff(packageId, targetSystemId) {
    const pkg = getChangePackage(packageId, { includePayload: true });
    if (!pkg) throw new LedgerError('Change package not found.', 404);
    const target = getSystemById(targetSystemId);
    if (!target) throw new LedgerError('Target bookkeeping system not found.', 404);

    const verification = verifyPackageIntegrity(pkg, getPackageSigningSecret());
    if (!verification.valid) {
      throw new LedgerError(verification.reason, 400);
    }

    const tgtCtx = getSystemContext(target.slug);
    const diff = diffConfigPackage(pkg.payload, tgtCtx.db);
    return {
      package: mapChangePackageRow(
        catalogDb.prepare(`${PKG_SELECT_SQL} WHERE id = ?`).get(pkg.id),
        { includePayload: false }
      ),
      targetSystem: target,
      diff,
    };
  }

  function verifyChangePackageInTest(packageId, actorUsername = 'admin') {
    const pkg = getChangePackage(packageId, { includePayload: false });
    if (!pkg) throw new LedgerError('Change package not found.', 404);
    if (pkg.status !== 'applied_test' && pkg.status !== 'verified_test') {
      throw new LedgerError(
        'Change package must be applied to a TEST system before it can be verified for Production.',
        409
      );
    }
    const nowIso = utcNowIso();
    catalogDb
      .prepare(
        `UPDATE change_packages
         SET status = 'verified_test', test_verified_at = ?, test_verified_by = ?
         WHERE id = ?`
      )
      .run(nowIso, actorUsername, pkg.id);
    recordCatalogEvent(actorUsername, 'package.verify_test', pkg.version, pkg.title, {
      packageId: pkg.id,
    });
    return getChangePackage(pkg.id, { includePayload: false });
  }

  function applyChangePackageToStage(packageId, targetSystemId, actorUsername = 'admin', auditContext = null) {
    const pkg = getChangePackage(packageId, { includePayload: true });
    if (!pkg) throw new LedgerError('Change package not found.', 404);
    const target = getSystemById(targetSystemId);
    if (!target) throw new LedgerError('Target bookkeeping system not found.', 404);

    // 1. Verify cryptographic integrity before touching any DB
    const verification = verifyPackageIntegrity(pkg, getPackageSigningSecret());
    if (!verification.valid) {
      throw new LedgerError(verification.reason, 400);
    }

    // 2. Enforce stage transition governance:
    //    Allowed: DEV ↔ TEST, TEST ↔ PROD (PROD requires Verified-in-TEST gate), PROD → DEV.
    //    Blocked: Direct DEV → PROD without TEST verification, and self-apply to the same source system.
    const sourceSys = pkg.sourceSystemId ? getSystemById(pkg.sourceSystemId) : null;
    if (sourceSys && Number(sourceSys.id) === Number(target.id)) {
      throw new LedgerError(
        'Cannot apply a Change Package back onto its own source system.',
        400
      );
    }
    const sourceEnv = sourceSys ? normalizeEnvironment(sourceSys.environment || 'dev') : null;
    const targetEnv = normalizeEnvironment(target.environment || 'prod');

    if (targetEnv === 'prod' && pkg.status !== 'verified_test' && pkg.status !== 'applied_prod') {
      throw new LedgerError(
        'Production promotion blocked: this Change Package must first be applied to TEST and signed off as Verified in TEST (direct DEV → PROD is not permitted).',
        409
      );
    }
    if (sourceEnv && sourceEnv === targetEnv) {
      throw new LedgerError(
        `Same-environment migration (${sourceEnv.toUpperCase()} → ${targetEnv.toUpperCase()}) is not permitted. Choose a different stage.`,
        400
      );
    }

    // 3. Automatic pre-promotion .zip backup snapshot of target system
    const backup = backupSystemDatabase(target.id);
    const stamp = utcNowIso().replace(/[:.]/g, '-');
    const safeVer = String(pkg.version || 'pkg').replace(/[^a-zA-Z0-9._-]/g, '_');
    const backupFilename = `pre-promote-${target.slug}-${safeVer}-${stamp}.zip`;
    const backupPath = catalogStoragePath(`backups/${backupFilename}`, 'Promotion backup path');
    writeNewCatalogFile(backupPath, backup.buffer, 'Promotion backup');

    // 4. Atomically apply configuration package with full consolidated migration audit metadata
    const pipelineRow = (pkg.pipelineId || target.pipelineId)
      ? catalogDb
          .prepare('SELECT name FROM system_pipelines WHERE id = ?')
          .get(Number(pkg.pipelineId || target.pipelineId))
      : null;
    const srcEnvLabel = sourceEnv ? sourceEnv.toUpperCase() : 'PKG';
    const tgtEnvLabel = targetEnv.toUpperCase();
    const ENV_RANK = { dev: 1, test: 2, prod: 3 };
    const isBackSync = Boolean(sourceEnv && ENV_RANK[targetEnv] < ENV_RANK[sourceEnv]);
    const stageTransition =
      targetEnv === 'prod' && pkg.testVerifiedAt
        ? 'TEST → PROD'
        : `${srcEnvLabel} → ${tgtEnvLabel}`;

    const promotionCorrelationId = crypto.randomUUID();
    const initiatedAt = utcNowIso();
    const migrationMeta = {
      packageId: pkg.id,
      version: pkg.version,
      title: pkg.title,
      notes: pkg.notes || '',
      pipelineName: pipelineRow?.name || target.pipelineName || '',
      sourceSystem: sourceSys?.name || pkg.sourceSystemName || 'Imported Package',
      sourceEnvironment: sourceEnv || 'dev',
      targetSystem: target.name,
      targetEnvironment: targetEnv,
      direction: isBackSync ? 'backsync' : 'forward',
      stageTransition,
      sha256Checksum: pkg.sha256Checksum,
      testVerifiedBy: pkg.testVerifiedBy || null,
      testVerifiedAt: pkg.testVerifiedAt || null,
      backupFilename,
      catalogActorId: auditContext?.actorId ?? actorUsername,
      catalogRequestId: auditContext?.requestId || '',
      promotionCorrelationId,
      initiatedAt,
    };

    const tgtCtx = getSystemContext(target.slug);
    const diff = applyConfigPackage(pkg.payload, tgtCtx.db, {
      actorUsername,
      packageVersion: pkg.version,
      migrationMeta,
    });

    // 5. Update Change Package lifecycle status (only advance on forward promotion; preserve status on back-sync) & record promotion history
    const nowIso = utcNowIso();
    if (!isBackSync && targetEnv === 'test') {
      catalogDb
        .prepare(
          `UPDATE change_packages
           SET status = 'applied_test', test_applied_at = ?, test_applied_by = ?
           WHERE id = ?`
        )
        .run(nowIso, actorUsername, pkg.id);
    } else if (!isBackSync && targetEnv === 'prod') {
      catalogDb
        .prepare(
          `UPDATE change_packages
           SET status = 'applied_prod', prod_applied_at = ?, prod_applied_by = ?
           WHERE id = ?`
        )
        .run(nowIso, actorUsername, pkg.id);
    }

    catalogDb
      .prepare(
        `INSERT INTO promotion_history (
          package_id, pipeline_id, target_system_id, target_system_name, target_environment,
          backup_path, diff_summary_json, actor_username, applied_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        pkg.id,
        pkg.pipelineId || target.pipelineId,
        target.id,
        target.name,
        target.environment,
        backupPath,
        JSON.stringify({ ...diff.summary, promotionCorrelationId }),
        actorUsername,
        nowIso
      );

    // Catalog audit is a cross-system metadata stream. Never copy the tenant diff
    // (which may contain descriptions, memos or other arbitrary configuration text).
    const safePromotionFieldNames = new Set([
      'Country', 'Timezone', 'Locale', 'Date Format', 'Time Format', 'Default Currency',
      'Name', 'Type', 'Parent Account', 'Subtype', 'Contra Account', 'Active',
      'Tax Registered', 'Jurisdiction', 'Tax Label', 'Reporting Basis',
      'Reporting Frequency', 'Price Mode', 'Tax Collected Account', 'Tax Paid Account',
      'Rate (bps)', 'Applies To', 'Recoverable', 'Description', 'Permissions',
      'Frequency', 'Journal Lines',
    ]);
    const safePromotionSectionNames = [
      'systemSettings', 'accounts', 'taxSettings', 'taxCodes', 'roles',
      'departments', 'recurringTemplates', 'openingBalances',
    ];
    const promotionSections = {};
    for (const sectionName of safePromotionSectionNames) {
      const section = diff.sections?.[sectionName] || {};
      const directChanges = Array.isArray(section.changes) ? section.changes : [];
      const modifiedChanges = Array.isArray(section.modifiedDetails)
        ? section.modifiedDetails.flatMap((item) => Array.isArray(item?.changes) ? item.changes : [])
        : [];
      const changedFields = [...new Set([...directChanges, ...modifiedChanges]
        .map((change) => change?.field)
        .filter((field) => safePromotionFieldNames.has(field)))].sort();
      const addedCount = Array.isArray(section.added) ? section.added.length : 0;
      const modifiedCount = Array.isArray(section.modified) ? section.modified.length : 0;
      const archivedCount = Array.isArray(section.archived) ? section.archived.length : 0;
      promotionSections[sectionName] = {
        added: addedCount,
        modified: modifiedCount,
        archived: archivedCount,
        changed: Boolean(section.changed) || addedCount > 0 || modifiedCount > 0 ||
          archivedCount > 0 || directChanges.length > 0 || modifiedChanges.length > 0,
        changedFields,
      };
      if (sectionName === 'openingBalances') {
        promotionSections[sectionName].status = [
          'not_included', 'will_apply', 'blocked_has_transactions',
        ].includes(section.status) ? section.status : 'not_included';
        promotionSections[sectionName].lineCount = Number.isSafeInteger(section.lineCount)
          ? section.lineCount : 0;
      }
    }
    const promotionSummary = {
      added: Number(diff.summary?.added) || 0,
      modified: Number(diff.summary?.modified) || 0,
      archived: Number(diff.summary?.archived) || 0,
      warnings: Number(diff.summary?.warnings) || 0,
      sections: promotionSections,
    };

    recordCatalogEvent(actorUsername, `package.promote_${target.environment}`, target.slug, targetEnv.toUpperCase(), {
      packageId: pkg.id,
      version: pkg.version,
      stageTransition,
      backupFilename,
      summary: promotionSummary,
    });

    return {
      package: getChangePackage(pkg.id, { includePayload: false }),
      targetSystem: target,
      backupFilename,
      backupPath,
      diff,
    };
  }

  function listPromotionHistory({ pipelineId = null, limit = 50 } = {}) {
    const lim = Math.min(Math.max(1, Number(limit) || 50), 200);
    const rows = pipelineId
      ? catalogDb
          .prepare(
            `SELECT h.id, h.package_id AS packageId, p.version AS packageVersion, p.title AS packageTitle,
                    h.pipeline_id AS pipelineId, h.target_system_id AS targetSystemId,
                    h.target_system_name AS targetSystemName, h.target_environment AS targetEnvironment,
                    h.backup_path AS backupPath, h.diff_summary_json AS diffSummaryJson,
                    h.actor_username AS actorUsername, h.applied_at AS appliedAt
             FROM promotion_history h
             LEFT JOIN change_packages p ON p.id = h.package_id
             WHERE h.pipeline_id = ?
             ORDER BY h.id DESC LIMIT ?`
          )
          .all(Number(pipelineId), lim)
      : catalogDb
          .prepare(
            `SELECT h.id, h.package_id AS packageId, p.version AS packageVersion, p.title AS packageTitle,
                    h.pipeline_id AS pipelineId, h.target_system_id AS targetSystemId,
                    h.target_system_name AS targetSystemName, h.target_environment AS targetEnvironment,
                    h.backup_path AS backupPath, h.diff_summary_json AS diffSummaryJson,
                    h.actor_username AS actorUsername, h.applied_at AS appliedAt
             FROM promotion_history h
             LEFT JOIN change_packages p ON p.id = h.package_id
             ORDER BY h.id DESC LIMIT ?`
          )
          .all(lim);
    return rows.map((r) => ({
      ...r,
      id: Number(r.id),
      packageId: Number(r.packageId),
      diffSummary: (() => {
        try {
          return JSON.parse(r.diffSummaryJson || '{}');
        } catch {
          return {};
        }
      })(),
    }));
  }

  const SATELLITE_APP_DIRS = [
    'leasing',
    'leases',
    'loans',
    'stock',
    'payroll',
    'treasury',
    'payables',
    'receivables',
    'tax',
    'assets',
    'projects',
    'investments',
  ];
  const systemDeletedListeners = new Set();

  function onSystemDeleted(listener) {
    if (typeof listener !== 'function') return () => {};
    systemDeletedListeners.add(listener);
    return () => systemDeletedListeners.delete(listener);
  }

  function notifySystemDeleted(slug, erpGuid = '') {
    const failures = [];
    for (const fn of systemDeletedListeners) {
      try {
        fn(slug, erpGuid);
      } catch (error) {
        failures.push({
          listener: fn.name || 'anonymous',
          error: String(error?.message || error).slice(0, 240),
        });
      }
    }
    return failures;
  }

  function buildSystemCleanupPlan(sys, generationOverride = null) {
    if (!sys) return null;
    const generation = generationOverride || readSystemPathGeneration(sys, { required: true, allowedStates: ['active', 'cleanup_pending'] });
    const expectedClaimState = generation.lifecycleState === 'active'
      ? 'active'
      : generation.lifecycleState === 'cleanup_pending'
        ? 'cleanup_pending'
        : null;
    if (!expectedClaimState || generation.claims.some((claim) => claim.state !== expectedClaimState)) {
      throw new LedgerError('The path generation is not in a complete active or cleanup-pending state for deletion.', 409);
    }
    assertSystemBaseReservation(sys, generation, [expectedClaimState]);

    const expected = [];
    const addTarget = (targetRole, relativePath, moduleGuid = null, moduleType = null) => {
      expected.push({ targetRole, relativePath, moduleGuid, moduleType });
    };
    const addDatabaseTargets = (targetRole, relativePath, moduleGuid = null, moduleType = null) => {
      addTarget(targetRole, relativePath, moduleGuid, moduleType);
      for (const suffix of ['-wal', '-shm', '-journal']) {
        addTarget(targetRole + suffix, relativePath + suffix, moduleGuid, moduleType);
      }
    };

    const booksModule = (sys.modules || []).find((module) => module.moduleType === 'books');
    if (!booksModule?.moduleGuid) {
      throw new LedgerError('The Books module identity is missing from the system generation.', 409);
    }
    addTarget('system-directory', `systems/${sys.slug}`);
    addTarget('attachments-directory', `systems/${sys.attachmentsDirname}`);
    addTarget('erp-directory', `erps/${sys.erpGuid}`);
    addDatabaseTargets('books-database', `systems/${sys.dbFilename}`, booksModule.moduleGuid, 'books');
    addDatabaseTargets('erp-database', sys.erpDbFilename);

    for (const moduleType of ERP_MODULE_TYPES) {
      if (moduleType === 'books') continue;
      const moduleClaim = generation.claims.find((claim) =>
        claim.targetRole === 'module-database' && claim.moduleType === moduleType
      );
      const systemModule = (sys.modules || []).find((module) => module.moduleType === moduleType);
      if (!moduleClaim?.moduleGuid || !systemModule?.moduleGuid ||
          moduleClaim.moduleGuid !== systemModule.moduleGuid) {
        throw new LedgerError('The ' + moduleType + ' module identity does not match its immutable path-generation claim.', 409);
      }
      const appDir = moduleType === 'leases' ? 'leasing' : moduleType;
      addDatabaseTargets('module-database', `apps/${appDir}/${sys.slug}.db`, moduleClaim.moduleGuid, moduleType);
      if (moduleType === 'leases') {
        addDatabaseTargets('module-database-legacy-alias', `apps/leases/${sys.slug}.db`, moduleClaim.moduleGuid, moduleType);
      }
    }

    const claimKey = (claim) => [
      claim.targetRole,
      claim.moduleGuid || '',
      claim.moduleType || '',
      claim.relativePath,
    ].join('\\0');
    const expectedByKey = new Map(expected.map((target) => [claimKey(target), target]));
    const claimsByKey = new Map(generation.claims.map((claim) => [claimKey(claim), claim]));
    if (expectedByKey.size !== expected.length ||
        claimsByKey.size !== generation.claims.length ||
        expectedByKey.size !== claimsByKey.size ||
        [...expectedByKey.keys()].some((key) => !claimsByKey.has(key))) {
      throw new LedgerError('The path-generation manifest does not exactly match the system cleanup target identities.', 409);
    }

    const resolvedClaims = expected.map((target) => {
      const claim = claimsByKey.get(claimKey(target));
      if (!claim || claim.state !== expectedClaimState || !claim.claimId) {
        throw new LedgerError('A cleanup target is not owned by the required path-generation lifecycle.', 409);
      }
      const isDirectory = ['system-directory', 'attachments-directory', 'erp-directory'].includes(claim.targetRole);
      const absolutePath = isDirectory
        ? catalogStoragePath(claim.relativePath, 'Generation-owned cleanup directory')
        : catalogDatabasePath(claim.relativePath, 'Generation-owned cleanup database target');
      return Object.freeze({
        claimId: claim.claimId,
        targetRole: claim.targetRole,
        relativePath: claim.relativePath,
        moduleGuid: claim.moduleGuid || null,
        moduleType: claim.moduleType || null,
        absolutePath,
      });
    });

    const claimForRole = (role) => resolvedClaims.find((claim) => claim.targetRole === role);
    const systemDirectory = claimForRole('system-directory');
    const attachmentsDirectory = claimForRole('attachments-directory');
    const erpDirectory = claimForRole('erp-directory');
    const booksDatabase = claimForRole('books-database');
    if (!systemDirectory || !attachmentsDirectory || !erpDirectory || !booksDatabase) {
      throw new LedgerError('The generation manifest is missing a required system cleanup target.', 409);
    }
    const attachmentRelative = path.relative(systemDirectory.absolutePath, attachmentsDirectory.absolutePath);
    if (!attachmentRelative || attachmentRelative === '..' ||
        attachmentRelative.startsWith('..' + path.sep) || path.isAbsolute(attachmentRelative)) {
      throw new LedgerError('The generation-owned attachments directory is not contained by its system directory.', 409);
    }

    const erpDatabase = claimForRole('erp-database');
    if (!erpDatabase) throw new LedgerError('The generation manifest is missing its ERP database target.', 409);
    const erpDatabaseRelative = path.relative(erpDirectory.absolutePath, erpDatabase.absolutePath);
    if (!erpDatabaseRelative || erpDatabaseRelative === '..' ||
        erpDatabaseRelative.startsWith('..' + path.sep) || path.isAbsolute(erpDatabaseRelative)) {
      throw new LedgerError('The generation-owned ERP database is not contained by its ERP directory.', 409);
    }

    const moduleDatabaseClaims = resolvedClaims.filter((claim) =>
      claim.targetRole === 'module-database' || claim.targetRole === 'module-database-legacy-alias'
    );
    const appDbPaths = moduleDatabaseClaims.map((claim) => claim.absolutePath);
    const appDbMutationPaths = resolvedClaims
      .filter((claim) => claim.targetRole.startsWith('module-database'))
      .map((claim) => claim.absolutePath);
    const appDirectoryPaths = [...new Set(moduleDatabaseClaims.map((claim) =>
      catalogStoragePath(path.posix.dirname(claim.relativePath), 'Shared module storage directory')
    ))].sort();
    const booksDbPath = booksDatabase.absolutePath;
    const booksSidecars = ['-wal', '-shm', '-journal'].map((suffix) => {
      const claim = claimForRole('books-database' + suffix);
      if (!claim) throw new LedgerError('The generation manifest is missing a Books SQLite sidecar claim.', 409);
      return claim.absolutePath;
    });
    const fileTargets = [booksDbPath, ...booksSidecars];
    const directoryTargets = [
      systemDirectory.absolutePath,
      erpDirectory.absolutePath,
      ...appDirectoryPaths,
    ];
    const claimPaths = resolvedClaims.map((claim) => claim.absolutePath);
    const optionalTrustTargets = [
      erpDirectory.absolutePath,
      ...booksSidecars,
      ...appDirectoryPaths,
    ];

    return Object.freeze({
      generationId: generation.generationId,
      slug: sys.slug,
      erpGuid: generation.erpGuid,
      claimIds: Object.freeze(resolvedClaims.map((claim) => claim.claimId)),
      claimPaths: Object.freeze(claimPaths),
      targetClaims: Object.freeze(resolvedClaims),
      dbPath: booksDbPath,
      systemDir: systemDirectory.absolutePath,
      attachmentsDir: attachmentsDirectory.absolutePath,
      erpDir: erpDirectory.absolutePath,
      appDbPaths: Object.freeze(appDbPaths),
      appDbMutationPaths: Object.freeze(appDbMutationPaths),
      fileTargets: Object.freeze(fileTargets),
      appDirectoryPaths: Object.freeze(appDirectoryPaths),
      directoryTargets: Object.freeze(directoryTargets),
      trustTargets: Object.freeze([...directoryTargets, ...fileTargets]),
      optionalTrustTargets: Object.freeze(optionalTrustTargets),
    });
  }

  function buildSystemCleanupPlanFromGeneration(generation) {
    if (!generation || generation.lifecycleState !== 'cleanup_pending') {
      throw new LedgerError('Generation-only cleanup requires a cleanup-pending path generation.', 409);
    }
    const claimForRole = (role) => generation.claims.find((claim) => claim.targetRole === role);
    const systemDirectory = claimForRole('system-directory');
    const attachmentsDirectory = claimForRole('attachments-directory');
    const booksDatabase = claimForRole('books-database');
    const erpDatabase = claimForRole('erp-database');
    if (!systemDirectory || !attachmentsDirectory || !booksDatabase || !erpDatabase) {
      throw new LedgerError('The cleanup-pending generation has an incomplete immutable target manifest.', 409);
    }
    const slug = path.posix.basename(systemDirectory.relativePath);
    if (!slug || path.posix.dirname(systemDirectory.relativePath) !== 'systems') {
      throw new LedgerError('The immutable system-directory claim is not a direct child of systems/.', 409);
    }
    const syntheticSystem = {
      pathGenerationId: generation.generationId,
      erpGuid: generation.erpGuid,
      slug,
      attachmentsDirname: path.posix.relative('systems', attachmentsDirectory.relativePath),
      dbFilename: path.posix.relative('systems', booksDatabase.relativePath),
      erpDbFilename: erpDatabase.relativePath,
      modules: [
        { moduleType: 'books', moduleGuid: booksDatabase.moduleGuid },
        ...generation.claims
          .filter((claim) => claim.targetRole === 'module-database')
          .map((claim) => ({ moduleType: claim.moduleType, moduleGuid: claim.moduleGuid })),
      ],
    };
    return buildSystemCleanupPlan(syntheticSystem, generation);
  }

  function hasCompleteStorageTrustManifest(targets, optionalTargets, manifest) {
    if (!Array.isArray(targets) || !Array.isArray(optionalTargets)
      || !manifest || !Object.isFrozen(manifest)
      || !Object.isFrozen(manifest.targetPaths)
      || !Object.isFrozen(manifest.optionalTargets)
      || !Object.isFrozen(manifest.missingTargets)
      || !Object.isFrozen(manifest.manifest)
      || manifest.targetCount !== targets.length
      || manifest.inspectedObjectCount !== manifest.manifest.length) {
      return false;
    }
    const expectedTargets = targets.map((target) => path.resolve(target)).sort();
    const expectedOptionalTargets = optionalTargets.map((target) => path.resolve(target)).sort();
    if (new Set(expectedTargets).size !== expectedTargets.length
      || new Set(expectedOptionalTargets).size !== expectedOptionalTargets.length
      || expectedOptionalTargets.some((target) => !expectedTargets.includes(target))
      || expectedTargets.length !== manifest.targetPaths.length
      || expectedTargets.some((target, index) => target !== manifest.targetPaths[index])
      || expectedOptionalTargets.length !== manifest.optionalTargets.length
      || expectedOptionalTargets.some((target, index) => target !== manifest.optionalTargets[index])) {
      return false;
    }

    const expectedPathSet = new Set(expectedTargets);
    const optionalPathSet = new Set(expectedOptionalTargets);
    const missingPaths = new Set(manifest.missingTargets);
    const inspectedPaths = new Set();
    const entriesByPath = new Map();
    const targetDirectoryRoots = new Set();
    for (const entry of manifest.manifest) {
      if (!entry || !Object.isFrozen(entry) || typeof entry.path !== 'string'
        || (entry.objectType !== 'file' && entry.objectType !== 'directory')
        || !['ancestor', 'target', 'descendant'].includes(entry.scope)
        || inspectedPaths.has(entry.path)) {
        return false;
      }
      inspectedPaths.add(entry.path);
      entriesByPath.set(entry.path, entry);
      if (entry.scope === 'target' && entry.objectType === 'directory') {
        targetDirectoryRoots.add(entry.path);
      }
    }
    if (missingPaths.size !== manifest.missingTargets.length
      || [...missingPaths].some((target) => !expectedPathSet.has(target)
        || !optionalPathSet.has(target) || inspectedPaths.has(target))) {
      return false;
    }
    for (const target of expectedTargets) {
      if (!missingPaths.has(target) && !inspectedPaths.has(target)) return false;
    }
    for (const inspectedPath of inspectedPaths) {
      const entry = entriesByPath.get(inspectedPath);
      if (entry.scope === 'target' && !expectedPathSet.has(inspectedPath)) return false;
      if (entry.scope === 'ancestor'
        && !expectedTargets.some((target) => target.startsWith(inspectedPath + path.sep))) return false;
      if (entry.scope === 'descendant'
        && ![...targetDirectoryRoots].some((root) => inspectedPath.startsWith(root + path.sep))) return false;
    }
    return true;
  }

  function hasCompleteCleanupTrustManifest(plan, manifest) {
    return Boolean(plan && hasCompleteStorageTrustManifest(
      plan.trustTargets,
      plan.optionalTrustTargets || [],
      manifest
    ));
  }

  function preflightSystemCleanupPlan(plan) {
    if (!plan) return null;
    // The auditor is injected by the platform bootstrap. Until that wiring is
    // supplied, retain the legacy path validation only when trust is optional.
    if (typeof options.storageTrustAuditor?.auditTargets !== 'function') {
      if (options.requireStorageTrust === true) {
        throw new Error('Catalog storage trust auditor is required for destructive Catalog operations.');
      }
      return null;
    }
    const manifest = options.storageTrustAuditor.auditTargets(plan.trustTargets, {
      optionalTargets: plan.optionalTrustTargets || [],
    });
    if (options.requireStorageTrust === true && !hasCompleteCleanupTrustManifest(plan, manifest)) {
      throw new Error('Catalog storage trust auditor returned a manifest that does not exactly cover the immutable cleanup plan.');
    }
    return manifest;
  }

  function refreshSystemCleanupTrustManifest(plan) {
    if (!plan || typeof options.storageTrustAuditor?.auditTargets !== 'function') {
      if (options.requireStorageTrust === true) {
        throw new Error('Catalog storage trust auditor is required immediately before destructive execution.');
      }
      return null;
    }
    // This is the preliminary trust snapshot. Context closure/checkpointing is
    // deferred until executeSystemCleanupPlan holds the generation mutation claim.
    const manifest = options.storageTrustAuditor.auditTargets(plan.trustTargets, {
      optionalTargets: plan.optionalTrustTargets || [],
    });
    if (options.requireStorageTrust === true && !hasCompleteCleanupTrustManifest(plan, manifest)) {
      throw new Error('Catalog storage trust changed or became incomplete after closing the system context.');
    }
    return manifest;
  }

  function markMutationManualRepairWithRecovery(claim, reasonCode) {
    try {
      return pathReservations.markMutationManualRepair(claim, reasonCode);
    } catch (error) {
      if (error?.code !== 'STALE_MUTATION_CLAIM') throw error;

      // A synchronous filesystem operation can outlast its lease. Never let
      // that expired owner commit repair state; take over with a fresh identity
      // only if its token is still current, then fence the repair commit.
      const current = pathReservations.readMutationClaim({ generationId: claim.generationId });
      if (!current || current.ownerId !== claim.ownerId ||
          current.fencingToken !== claim.fencingToken ||
          !current.leaseExpiresAt || Date.parse(current.leaseExpiresAt) > Date.now()) {
        throw error;
      }

      const recoveryClaim = pathReservations.acquireMutationClaim({
        generationId: claim.generationId,
        erpGuid: claim.erpGuid,
        ownerId: crypto.randomUUID(),
        mutationKind: claim.mutationKind,
        leaseMs: claim.leaseMs,
      });
      if (recoveryClaim.fencingToken !== claim.fencingToken + 1) {
        try {
          pathReservations.releaseMutationClaim(recoveryClaim);
        } catch { /* preserve the original stale-owner result */ }
        throw error;
      }
      return pathReservations.markMutationManualRepair(recoveryClaim, reasonCode);
    }
  }

  function executeSystemCleanupPlan(plan, trustManifest = null, { ownerId = crypto.randomUUID(), deferRetirement = false } = {}) {
    if (!plan) return;
    if (options.requireStorageTrust === true && !hasCompleteCleanupTrustManifest(plan, trustManifest)) {
      throw new Error('An exact, complete immutable Catalog cleanup trust manifest is required before execution.');
    }

    let generation = pathReservations.read({
      generationId: plan.generationId,
      erpGuid: plan.erpGuid,
    });
    if (!generation) {
      throw new LedgerError('The cleanup path generation no longer exists for this ERP identity.', 409);
    }
    if (generation.lifecycleState === 'active') {
      generation = pathReservations.transition({
        generationId: plan.generationId,
        erpGuid: plan.erpGuid,
        action: 'cleanup_pending',
      });
    }
    if (generation.lifecycleState !== 'cleanup_pending' ||
        generation.claims.length !== plan.claimIds.length ||
        generation.claims.some((claim) => !plan.claimIds.includes(claim.claimId) || claim.state !== 'cleanup_pending')) {
      throw new LedgerError('The cleanup generation no longer matches the immutable cleanup plan.', 409);
    }

    const mutationClaim = pathReservations.acquireMutationClaim({
      generationId: plan.generationId,
      erpGuid: plan.erpGuid,
      ownerId,
      mutationKind: 'cleanup',
    });

    try {
      pathReservations.runFencedMutation(mutationClaim, () => closeSystemContext(plan.slug));
      pathReservations.runFencedMutation(mutationClaim, () => notifySystemDeleted(plan.slug, plan.erpGuid));
      // Repeat the complete platform trust audit after all tenant DB handles
      // and listeners have closed, while the generation claim is current.
      const finalTrustManifest = preflightSystemCleanupPlan(plan);
      if (options.requireStorageTrust === true &&
          !hasCompleteCleanupTrustManifest(plan, finalTrustManifest)) {
        throw new Error('The final storage-trust manifest does not exactly cover the generation-owned cleanup plan.');
      }
      for (const target of plan.targetClaims) {
        if (!catalogPathExists(target.absolutePath)) continue;
        const stat = fs.lstatSync(target.absolutePath);
        const expectsDirectory = ['system-directory', 'attachments-directory', 'erp-directory'].includes(target.targetRole);
        if (stat.isSymbolicLink() || (expectsDirectory ? !stat.isDirectory() : !stat.isFile())) {
          throw new LedgerError('Cleanup target is an unsafe symlink or unexpected filesystem object: ' + target.targetRole, 409);
        }
      }
      const removeFenced = (target, optionsForRemove = {}) =>
        pathReservations.runFencedMutation(mutationClaim, () => fs.rmSync(target, optionsForRemove));

      removeFenced(plan.dbPath, { force: true });
      for (const sidecar of plan.fileTargets.slice(1)) {
        removeFenced(sidecar, { force: true });
      }
      removeFenced(plan.systemDir, { recursive: true, force: true });
      removeFenced(plan.erpDir, { recursive: true, force: true });
      for (const appDbPath of plan.appDbMutationPaths) {
        removeFenced(appDbPath, { force: true });
      }

      const remainingTargets = plan.claimPaths.filter((target) => catalogPathExists(target));
      if (remainingTargets.length > 0) {
        throw new LedgerError('One or more generation-owned cleanup targets remain after removal; namespace claims are retained.', 409);
      }

      const cleanupProof = {
        proofId: 'cleanup-' + plan.generationId + '-' + mutationClaim.fencingToken,
        evidenceRef: 'catalog-cleanup:' + plan.generationId,
        verifiedAt: utcNowIso(),
        outcome: 'terminally_resolved',
        verifiedClaimIds: plan.claimIds,
      };
      if (deferRetirement) {
        // Tutorial reset retains the existing row-deletion/listener ordering.
        // Keep the generation cleanup-pending until those registration rows
        // have been removed, so a process interruption remains retryable.
        return {
          mutationClaim,
          cleanupProof,
          trustManifest: finalTrustManifest || trustManifest,
        };
      }
      pathReservations.completeCleanupMutationClaim(mutationClaim, cleanupProof);
      return finalTrustManifest || trustManifest;
    } catch (error) {
      try {
        const unsafeFailure = /unsafe|symlink|outside|untrusted|mismatch|does not exactly cover|unexpected object|not a regular/i
          .test(String(error?.message || ''));
        if (unsafeFailure) {
          markMutationManualRepairWithRecovery(mutationClaim, 'CLEANUP_TARGET_UNSAFE');
        } else {
          pathReservations.releaseMutationClaim(mutationClaim);
        }
      } catch {
        // If the claim expired or was taken over, the newer fencing token wins.
      }
      throw error;
    }
  }

  function cleanupSystemGeneration({ generationId, erpGuid, ownerId } = {}) {
    const generation = pathReservations.read({ generationId, erpGuid });
    if (!generation) {
      throw new LedgerError('The requested cleanup generation was not found for this ERP identity.', 404);
    }
    // The durable worker may start only after the #657 deletion-intent
    // transaction has removed the operational rows. This also prevents a
    // worker from racing the synchronous delete/reset path between
    // cleanup_pending and its Catalog-row deletion commit.
    const remainingSystem = catalogDb.prepare(
      'SELECT id FROM systems WHERE path_generation_id = ? OR erp_guid = ? LIMIT 1'
    ).get(generationId, erpGuid);
    const remainingModules = Number(catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM erp_modules WHERE erp_guid = ?'
    ).get(erpGuid)?.count || 0);
    if (remainingSystem || remainingModules > 0) {
      throw new LedgerError(
        'Generation-only cleanup cannot start until the system and module registration rows have been removed.',
        409,
        'CLEANUP_REGISTRATION_PRESENT',
      );
    }
    // A worker may be retried after cleanup committed but before its durable
    // job acknowledgement. Retired is terminal success once rows are absent.
    if (generation.lifecycleState === 'retired') return generation;
    if (generation.lifecycleState !== 'cleanup_pending') {
      throw new LedgerError('Generation-only cleanup requires a cleanup-pending path generation.', 409);
    }
    if (typeof ownerId !== 'string' || !ownerId.trim()) {
      throw new LedgerError('A durable cleanup worker owner identity is required.', 400, 'INVALID_MUTATION_OWNER');
    }
    const plan = buildSystemCleanupPlanFromGeneration(generation);
    const trustManifest = preflightSystemCleanupPlan(plan);
    executeSystemCleanupPlan(plan, trustManifest, { ownerId });
    const completed = pathReservations.read({ generationId, erpGuid });
    if (!completed || completed.lifecycleState !== 'retired') {
      throw new LedgerError('The generation-only cleanup executor did not reach verified retirement.', 409);
    }
    return completed;
  }

  function stableDeletionJson(value) {
    if (Array.isArray(value)) return '[' + value.map(stableDeletionJson).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().map((key) =>
        JSON.stringify(key) + ':' + stableDeletionJson(value[key])
      ).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  function deletionHash(value) {
    return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
  }

  function validateDeletionActor(actor, authority) {
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) {
      throw new LedgerError('A trusted audit actor and authenticated deletion principal are required.', 403, 'DELETION_ACTOR_REQUIRED');
    }
    const expectedKind = authority === 'catalog-admin' ? 'catalog_admin' : 'tutorial_user';
    const principalId = String(actor.principalId || '').trim();
    const username = String(actor.username || '').trim();
    if (actor.kind !== expectedKind || !principalId || principalId.length > 160 ||
        !username || username.length > 160) {
      throw new LedgerError('The deletion actor does not satisfy the required trusted authority.', 403, 'DELETION_ACTOR_INVALID');
    }
    if (expectedKind === 'catalog_admin') {
      const catalogUserId = Number(actor.catalogUserId);
      if (!Number.isSafeInteger(catalogUserId) || catalogUserId <= 0 ||
          principalId !== 'catalog-admin:' + catalogUserId) {
        throw new LedgerError('A stable authenticated Catalog Administrator identity is required.', 403, 'DELETION_ACTOR_INVALID');
      }
      const principal = catalogDb.prepare(
        'SELECT id, username, is_disabled AS isDisabled FROM catalog_users WHERE id = ?'
      ).get(catalogUserId);
      if (principal && (Boolean(principal.isDisabled) ||
          String(principal.username).toLowerCase() !== username.toLowerCase())) {
        throw new LedgerError('The Catalog Administrator is disabled or no longer matches the authenticated principal.', 403, 'DELETION_ACTOR_REVOKED');
      }
      if (!principal && options.skipAutoSeed !== true) {
        throw new LedgerError('The authenticated Catalog Administrator no longer exists.', 403, 'DELETION_ACTOR_REVOKED');
      }
      return {
        kind: expectedKind, principalId, actorId: String(catalogUserId), username,
        authMethod: String(actor.authMethod || 'catalog-session'), catalogUserId,
      };
    }
    const userId = Number(actor.userId);
    const activeSystemId = Number(actor.activeSystemId);
    if (!Number.isSafeInteger(userId) || userId <= 0 ||
        !Number.isSafeInteger(activeSystemId) || activeSystemId <= 0 ||
        principalId !== 'tutorial-user:' + activeSystemId + ':' + userId) {
      throw new LedgerError('The tutorial reset actor is not bound to a stable active-system principal.', 403, 'DELETION_ACTOR_INVALID');
    }
    return {
      kind: expectedKind, principalId, actorId: String(userId), username,
      authMethod: String(actor.authMethod || 'system-session'), userId, activeSystemId,
    };
  }

  function normaliseDeletionIdempotencyKey(rawKey) {
    const supplied = rawKey === undefined || rawKey === null || rawKey === ''
      ? crypto.randomUUID()
      : String(rawKey).trim();
    if (!supplied || supplied.length > 256 || /[\u0000-\u001f\u007f]/.test(supplied)) {
      throw new LedgerError('Idempotency-Key must be a non-empty value of at most 256 safe characters.', 400, 'INVALID_IDEMPOTENCY_KEY');
    }
    return supplied;
  }

  function readDeletionReplay(actor, operationKind, selector, keyHash) {
    const existing = catalogDb.prepare(
      'SELECT operation_id AS operationId, operation_kind AS operationKind, selector_json AS selectorJson, target_set_json AS targetSetJson, result_json AS resultJson, request_fingerprint AS requestFingerprint FROM catalog_deletion_operations WHERE actor_kind = ? AND principal_id = ? AND idempotency_key_hash = ?'
    ).get(actor.kind, actor.principalId, keyHash);
    if (!existing) return null;
    if (existing.operationKind !== operationKind ||
        existing.selectorJson !== stableDeletionJson(selector)) {
      throw new LedgerError(
        'This Idempotency-Key is already bound to a different deletion operation or target selector.',
        409, 'IDEMPOTENCY_KEY_REUSED'
      );
    }
    let targets;
    let result;
    try {
      targets = JSON.parse(existing.targetSetJson);
      result = JSON.parse(existing.resultJson);
    } catch {
      throw new LedgerError('The stored deletion operation target/result binding is corrupt.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    if (!Array.isArray(targets) || targets.length < 1 || !result ||
        typeof result !== 'object' || result.operationId !== existing.operationId ||
        deletionHash(stableDeletionJson({ operationKind, targets })) !== existing.requestFingerprint) {
      throw new LedgerError('The stored deletion operation has no valid target/result/fingerprint binding.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    const targetIds = targets.map((target) => Number(target?.systemId));
    if (targetIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
        new Set(targetIds).size !== targetIds.length) {
      throw new LedgerError('The stored deletion operation contains invalid or duplicate target identities.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    if (selector.type === 'system' &&
        (targets.length !== 1 || targetIds[0] !== selector.systemId)) {
      throw new LedgerError('The stored deletion operation does not match its system selector.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    if (selector.type === 'tutorial-self-service' &&
        (targets.length !== 1 || targetIds[0] !== selector.activeSystemId)) {
      throw new LedgerError('The stored deletion operation does not match its tutorial principal.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    if (selector.type === 'tutorial-single' &&
        (targets.length !== 1 || targetIds[0] !== selector.systemId)) {
      throw new LedgerError('The stored deletion operation does not match its tutorial selector.', 500, 'DELETION_OPERATION_CORRUPT');
    }
    if (selector.type === 'tutorial-all') {
      // The original batch targets have been retired, so they are no longer
      // present in the live systems table. A replay remains exact only while
      // no additional eligible tutorial has appeared since that batch.
      const newlyEligibleIds = listSystems({ includeArchived: selector.includeArchived === true })
        .filter((system) => system.isTutorial === true)
        .map((system) => Number(system.id))
        .sort((a, b) => a - b);
      if (newlyEligibleIds.length) {
        throw new LedgerError(
          'This Idempotency-Key is already bound to a different tutorial target set.',
          409, 'IDEMPOTENCY_KEY_REUSED'
        );
      }
    }
    return { operationId: existing.operationId, targets, result, requestFingerprint: existing.requestFingerprint };
  }

  function readDeletionReplayAuthorized(actor, authority, operationKind, selector, keyHash) {
    return withCatalogTransaction(() => {
      const transactionActor = validateDeletionActor(actor, authority);
      return readDeletionReplay(transactionActor, operationKind, selector, keyHash);
    });
  }

  function makeDeletionTargetSnapshot(sys, plan) {
    const modules = (sys.modules || []).map((module) => ({
      moduleGuid: String(module.moduleGuid || '').trim(),
      moduleType: String(module.moduleType || '').trim(),
    })).sort((a, b) =>
      a.moduleType.localeCompare(b.moduleType) || a.moduleGuid.localeCompare(b.moduleGuid)
    );
    if (!sys.erpGuid || !sys.pathGenerationId || modules.length === 0 ||
        modules.some((module) => !module.moduleGuid || !module.moduleType)) {
      throw new LedgerError('The deletion target is missing its complete immutable ERP/module/path identity.', 409, 'DELETION_IDENTITY_INCOMPLETE');
    }
    return {
      systemId: Number(sys.id),
      erpGuid: String(sys.erpGuid),
      pathGenerationId: String(plan.generationId),
      modules,
    };
  }

  function assertDeletionTargetUnchanged(expected, current, plan) {
    if (!current || Number(current.id) !== expected.systemId ||
        String(current.erpGuid || '') !== expected.erpGuid ||
        String(current.pathGenerationId || '') !== expected.pathGenerationId ||
        String(plan.generationId || '') !== expected.pathGenerationId ||
        String(plan.erpGuid || '') !== expected.erpGuid) {
      throw new LedgerError('A selected Catalog deletion target changed identity or path generation before commit.', 409, 'DELETION_TARGET_STALE');
    }
    const actualModules = (current.modules || []).map((module) => ({
      moduleGuid: String(module.moduleGuid || '').trim(),
      moduleType: String(module.moduleType || '').trim(),
    })).sort((a, b) =>
      a.moduleType.localeCompare(b.moduleType) || a.moduleGuid.localeCompare(b.moduleGuid)
    );
    if (stableDeletionJson(actualModules) !== stableDeletionJson(expected.modules)) {
      throw new LedgerError('A selected Catalog deletion target has a changed ERP/module identity set.', 409, 'DELETION_TARGET_STALE');
    }
  }

  function assertDeletionTargetEligibility(target, current, operationKind, selector, actor) {
    if (operationKind === 'system.delete') {
      if (actor.kind !== 'catalog_admin') {
        throw new LedgerError('Ordinary system deletion requires Catalog Administrator authority.', 403, 'DELETION_AUTHORITY_DENIED');
      }
      if (current.isArchived && selector.confirmArchived !== true) {
        throw new LedgerError('Deleting an archived system requires explicit archived-state confirmation.', 409, 'ARCHIVED_DELETION_CONFIRMATION_REQUIRED');
      }
      return;
    }
    if (operationKind !== 'tutorial.factory_reset' || current.isTutorial !== true) {
      throw new LedgerError('Every tutorial reset target must remain explicitly marked as a Tutorial System.', 409, 'TUTORIAL_RESET_TARGET_INELIGIBLE');
    }
    if (actor.kind === 'tutorial_user') {
      if (current.isArchived || actor.activeSystemId !== target.systemId ||
          selector.type !== 'tutorial-self-service' || selector.activeSystemId !== target.systemId) {
        throw new LedgerError('Tutorial self-service is limited to the exact active, non-archived tutorial system.', 403, 'TUTORIAL_RESET_TARGET_MISMATCH');
      }
      return;
    }
    if (actor.kind !== 'catalog_admin') {
      throw new LedgerError('Tutorial reset requires Catalog Administrator or authenticated tutorial-user authority.', 403, 'DELETION_AUTHORITY_DENIED');
    }
    if (current.isArchived && selector.includeArchived !== true) {
      throw new LedgerError('Archived tutorials require explicit inclusion in the Catalog Administrator reset request.', 409, 'ARCHIVED_TUTORIAL_CONFIRMATION_REQUIRED');
    }
    if (selector.type === 'tutorial-single' && selector.systemId !== target.systemId) {
      throw new LedgerError('The selected tutorial target does not match the explicit Catalog selector.', 409, 'DELETION_TARGET_STALE');
    }
  }

  function assertDeletionIdentityRows(target) {
    const identitySchemaMissing = ['catalog_erp_identities', 'catalog_module_identities'].filter((table) =>
      !catalogDb.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    );
    if (identitySchemaMissing.length) {
      throw new LedgerError(
        'Catalog ERP identity migration #648 must be applied before deletion intents can be committed.',
        409,
        'CATALOG_IDENTITY_MIGRATION_REQUIRED',
        { missingTables: identitySchemaMissing }
      );
    }
    const erp = catalogDb.prepare(
      'SELECT erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(target.erpGuid);
    if (!erp || erp.lifecycleState !== 'ACTIVE') {
      throw new LedgerError('The target ERP identity is missing or is not ACTIVE.', 409, 'DELETION_IDENTITY_NOT_ACTIVE');
    }
    const moduleRows = catalogDb.prepare(
      'SELECT module_guid AS moduleGuid, erp_guid AS erpGuid, module_type AS moduleType, lifecycle_state AS lifecycleState FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type, module_guid'
    ).all(target.erpGuid);
    const active = moduleRows.filter((row) => row.lifecycleState === 'ACTIVE');
    const expected = target.modules.map((module) => ({
      moduleGuid: module.moduleGuid, erpGuid: target.erpGuid,
      moduleType: module.moduleType, lifecycleState: 'ACTIVE',
    })).sort((a, b) =>
      a.moduleType.localeCompare(b.moduleType) || a.moduleGuid.localeCompare(b.moduleGuid)
    );
    if (stableDeletionJson(active) !== stableDeletionJson(expected) ||
        active.length !== target.modules.length) {
      throw new LedgerError('The target module identity registry does not exactly match its operational module registrations.', 409, 'DELETION_MODULE_IDENTITY_MISMATCH');
    }
    const pendingJobs = Number(catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE erp_guid = ? AND status <> 'COMPLETED'"
    ).get(target.erpGuid).count);
    if (pendingJobs > 0) {
      throw new LedgerError('A prior cleanup job still owns this ERP identity.', 409, 'CLEANUP_ALREADY_PENDING');
    }
  }

  function readDeletionManifestClaims(plan, expected) {
    const rows = catalogDb.prepare(
      'SELECT claim_id AS claimId, generation_id AS pathGenerationId, erp_guid AS erpGuid, target_role AS targetRole, module_guid AS moduleGuid, module_type AS moduleType, comparison_key AS pathFingerprint, claim_state AS claimState FROM catalog_path_claims WHERE generation_id = ? ORDER BY target_role, module_guid, module_type, claim_id'
    ).all(expected.pathGenerationId);
    if (rows.length !== plan.claimIds.length ||
        rows.some((row) => row.erpGuid !== expected.erpGuid ||
          row.claimState !== 'cleanup_pending' ||
          !plan.claimIds.includes(row.claimId) ||
          !/^[a-f0-9]{64}$/.test(row.pathFingerprint))) {
      throw new LedgerError('The cleanup manifest does not exactly match the transitioned #660 generation claims.', 409, 'CLEANUP_MANIFEST_MISMATCH');
    }
    const directoryRoles = new Set(['system-directory', 'attachments-directory', 'erp-directory']);
    const allowedRoles = new Set([
      'system-directory', 'attachments-directory', 'erp-directory',
      'books-database', 'books-database-wal', 'books-database-shm', 'books-database-journal',
      'erp-database', 'erp-database-wal', 'erp-database-shm', 'erp-database-journal',
      'module-database', 'module-database-wal', 'module-database-shm', 'module-database-journal',
      'module-database-legacy-alias', 'module-database-legacy-alias-wal',
      'module-database-legacy-alias-shm', 'module-database-legacy-alias-journal',
    ]);
    const entries = rows.map((row) => {
      if (!allowedRoles.has(row.targetRole) ||
          ((row.moduleGuid === null) !== (row.moduleType === null))) {
        throw new LedgerError('The #660 generation contains a role or module identity outside cleanup manifest schema v1.', 409, 'CLEANUP_MANIFEST_ROLE_UNSUPPORTED');
      }
      return {
        claimId: row.claimId,
        pathGenerationId: row.pathGenerationId,
        erpGuid: row.erpGuid,
        targetRole: row.targetRole,
        moduleGuid: row.moduleGuid || null,
        moduleType: row.moduleType || null,
        expectedObjectType: directoryRoles.has(row.targetRole) ? 'directory' : 'file',
        pathFingerprint: row.pathFingerprint,
      };
    }).sort((a, b) => {
      const compareNullable = (left, right) =>
        left === right ? 0 : left === null ? -1 : right === null ? 1 : left.localeCompare(right);
      return a.targetRole.localeCompare(b.targetRole) ||
        compareNullable(a.moduleGuid, b.moduleGuid) ||
        compareNullable(a.moduleType, b.moduleType) ||
        a.claimId.localeCompare(b.claimId);
    });
    if (entries.length !== new Set(entries.map((entry) => entry.claimId)).size) {
      throw new LedgerError('The #660 generation contains duplicate cleanup claim identities.', 409, 'CLEANUP_MANIFEST_DUPLICATE');
    }
    return entries;
  }

  function commitDeletionIntent({ operationKind, actor, selector, targets, idempotencyKeyHash }) {
    const operationId = crypto.randomUUID();
    const createdAt = utcNowIso();
    const targetSet = targets.map((target) => ({
      systemId: target.systemId,
      erpGuid: target.erpGuid,
      pathGenerationId: target.pathGenerationId,
      modules: target.modules,
    })).sort((a, b) => a.systemId - b.systemId);
    const requestFingerprint = deletionHash(stableDeletionJson({ operationKind, targets: targetSet }));
    const targetSetJson = stableDeletionJson(targetSet);
    const selectorJson = stableDeletionJson(selector);
    const jobIds = targets.map(() => crypto.randomUUID());
    let concurrentReplay = null;
    let committedTargets = targets;
    let operationResult = null;

    withCatalogTransaction(() => {
      const transactionActor = validateDeletionActor(
        actor,
        actor.kind === 'catalog_admin' ? 'catalog-admin' : 'tutorial-self-service'
      );
      concurrentReplay = readDeletionReplay(transactionActor, operationKind, selector, idempotencyKeyHash);
      if (concurrentReplay) return;

      if (selector.type === 'tutorial-all') {
        assertTutorialResetBatchSize(targets.length);
        const currentlyEligibleIds = listSystems({ includeArchived: selector.includeArchived === true })
          .filter((system) => system.isTutorial === true)
          .map((system) => Number(system.id))
          .sort((a, b) => a - b);
        assertTutorialResetBatchSize(currentlyEligibleIds.length);
        const selectedIds = targets.map((target) => target.systemId).sort((a, b) => a - b);
        if (stableDeletionJson(currentlyEligibleIds) !== stableDeletionJson(selectedIds)) {
          throw new LedgerError('The complete Tutorial System batch changed before the intent transaction; retry the selection.', 409, 'TUTORIAL_RESET_BATCH_STALE');
        }
      }

      const verified = targets.map((target) => {
        const current = getSystemById(target.systemId);
        if (!current) throw new LedgerError('A selected Catalog system no longer exists.', 409, 'DELETION_TARGET_STALE');
        const currentPlan = buildSystemCleanupPlan(current);
        assertDeletionTargetUnchanged(target, current, currentPlan);
        assertDeletionTargetEligibility(target, current, operationKind, selector, transactionActor);
        assertDeletionIdentityRows(target);
        // Complete every read-only storage-trust preflight and refresh for the
        // entire target set before inserting the operation or changing a row.
        preflightSystemCleanupPlan(currentPlan);
        refreshSystemCleanupTrustManifest(currentPlan);
        return { target, current, plan: currentPlan };
      });

      committedTargets = verified.map(({ target, current }) => ({
        ...target,
        slug: current.slug,
        name: current.name,
      }));
      operationResult = operationKind === 'system.delete'
        ? {
            deletedId: committedTargets[0].systemId,
            deletedSlug: committedTargets[0].slug,
            deletedName: committedTargets[0].name,
            operationId,
            cleanupJobId: jobIds[0],
            cleanupStatus: 'PENDING',
          }
        : {
            ok: true,
            deletedCount: committedTargets.length,
            deletedNames: committedTargets.map((target) => target.name),
            deletedIds: committedTargets.map((target) => target.systemId),
            operationId,
            cleanupJobIds: jobIds,
            cleanupStatus: 'PENDING',
          };
      const resultJson = stableDeletionJson(operationResult);
      catalogDb.prepare(
        'INSERT INTO catalog_deletion_operations (operation_id, idempotency_key_hash, actor_kind, principal_id, operation_kind, request_fingerprint, selector_json, target_set_json, result_json, created_at, committed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        operationId, idempotencyKeyHash, actor.kind, actor.principalId,
        operationKind, requestFingerprint, selectorJson, targetSetJson, resultJson,
        createdAt, createdAt
      );

      const selectedIds = verified.map(({ target }) => target.systemId);
      const placeholders = selectedIds.map(() => '?').join(', ');
      catalogDb.prepare(
        'UPDATE catalog_settings SET default_system_id = NULL, updated_at = ? WHERE id = 1 AND default_system_id IN (' + placeholders + ')'
      ).run(createdAt, ...selectedIds);

      for (const [targetIndex, { target, current, plan }] of verified.entries()) {
        pathReservations.transitionInTransaction({
          generationId: target.pathGenerationId,
          erpGuid: target.erpGuid,
          action: 'cleanup_pending',
        });

        const deletedModules = catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(target.erpGuid);
        if (Number(deletedModules.changes) !== target.modules.length) {
          throw new LedgerError('The operational module registration set changed during deletion.', 409, 'DELETION_MODULE_SET_CHANGED');
        }
        const deletedSystem = catalogDb.prepare(
          'DELETE FROM systems WHERE id = ? AND erp_guid = ? AND path_generation_id = ?'
        ).run(target.systemId, target.erpGuid, target.pathGenerationId);
        if (Number(deletedSystem.changes) !== 1) {
          throw new LedgerError('The operational system registration changed during deletion.', 409, 'DELETION_SYSTEM_ROW_CHANGED');
        }

        const tombstonedModules = catalogDb.prepare(
          "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
        ).run(createdAt, target.erpGuid);
        if (Number(tombstonedModules.changes) !== target.modules.length) {
          throw new LedgerError('Not every ACTIVE module identity was tombstoned.', 409, 'DELETION_MODULE_TOMBSTONE_INCOMPLETE');
        }
        const tombstonedErp = catalogDb.prepare(
          "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
        ).run(createdAt, target.erpGuid);
        if (Number(tombstonedErp.changes) !== 1) {
          throw new LedgerError('The ACTIVE ERP identity could not be tombstoned.', 409, 'DELETION_ERP_TOMBSTONE_INCOMPLETE');
        }

        const cleanupJobId = jobIds[targetIndex];
        const audit = recordCatalogAuditEvent({
          actorId: actor.actorId,
          actor: actor.username,
          authMethod: actor.authMethod,
          action: operationKind,
          targetType: 'catalog-system',
          targetId: String(target.systemId),
          outcome: 'success',
          details: {
            operationId,
            cleanupJobId,
            operationKind,
            authority: actor.kind === 'catalog_admin' ? 'catalog-admin' : 'tutorial-self-service',
            selectorType: selector.type,
            targetScope: selector.type === 'tutorial-all' ? 'all-tutorial-systems' :
              selector.type === 'tutorial-single' ? 'explicit-single-target' : 'authenticated-active-system',
            erpGuid: target.erpGuid,
            pathGenerationId: target.pathGenerationId,
            archived: Boolean(current.isArchived),
            tutorial: Boolean(current.isTutorial),
          },
          occurredAt: createdAt,
        });
        const sourceAuditEventId = Number(audit.id);
        catalogDb.prepare(
          "INSERT INTO catalog_cleanup_jobs (cleanup_job_id, operation_id, erp_guid, source_audit_event_id, operation_kind, path_generation_id, job_schema_version, status, created_at, updated_at, attempt_count, next_attempt_at, claim_owner, fencing_token, lease_expires_at, last_error_code, completed_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'PENDING', ?, ?, 0, NULL, NULL, 0, NULL, NULL, NULL)"
        ).run(
          cleanupJobId, operationId, target.erpGuid, sourceAuditEventId,
          operationKind, target.pathGenerationId, createdAt, createdAt
        );
        const entries = readDeletionManifestClaims(plan, target);
        const projection = entries.map((entry) => ({
          claim_id: entry.claimId,
          path_generation_id: entry.pathGenerationId,
          erp_guid: entry.erpGuid,
          target_role: entry.targetRole,
          module_guid: entry.moduleGuid,
          module_type: entry.moduleType,
          expected_object_type: entry.expectedObjectType,
          path_fingerprint: entry.pathFingerprint,
        }));
        const manifestSha256 = deletionHash(stableDeletionJson(projection));
        catalogDb.prepare(
          'INSERT INTO catalog_cleanup_manifests (cleanup_job_id, manifest_schema_version, manifest_sha256, created_at) VALUES (?, 1, ?, ?)'
        ).run(cleanupJobId, manifestSha256, createdAt);

        const insertEntry = catalogDb.prepare(
          'INSERT INTO catalog_cleanup_manifest_entries (cleanup_job_id, claim_id, path_generation_id, erp_guid, target_role, module_guid, module_type, expected_object_type, path_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        const insertProgress = catalogDb.prepare(
          "INSERT INTO catalog_cleanup_progress (cleanup_job_id, claim_id, status, attempt_count, last_error_code, updated_at) VALUES (?, ?, 'PENDING', 0, NULL, ?)"
        );
        for (const entry of entries) {
          insertEntry.run(
            cleanupJobId, entry.claimId, entry.pathGenerationId, entry.erpGuid,
            entry.targetRole, entry.moduleGuid, entry.moduleType,
            entry.expectedObjectType, entry.pathFingerprint
          );
          insertProgress.run(cleanupJobId, entry.claimId, createdAt);
        }
      }
    });

    if (concurrentReplay) return { replay: concurrentReplay };
    return {
      operationId, jobIds, targets: committedTargets,
      requestFingerprint, createdAt, result: operationResult,
    };
  }

  function notifyCommittedDeletion(targets, operationId, jobIds) {
    const failures = [];
    for (const target of targets) {
      closeSystemContext(target.slug);
      failures.push(...notifySystemDeleted(target.slug, target.erpGuid));
    }
    if (failures.length) {
      console.warn('[catalog-deletion] post-commit listener failures', {
        operationId, failures: failures.length,
      });
    }
    if (typeof options.onCleanupJobsAvailable === 'function') {
      try {
        options.onCleanupJobsAvailable({ operationId, cleanupJobIds: [...jobIds] });
      } catch (error) {
        console.warn('[catalog-deletion] cleanup worker wake-up failed; PENDING jobs remain durable', {
          operationId, error: String(error?.message || error),
        });
      }
    }
  }

  function replayDeletionResult(replay) {
    const statuses = catalogDb.prepare(
      'SELECT status FROM catalog_cleanup_jobs WHERE operation_id = ? ORDER BY cleanup_job_id'
    ).all(replay.operationId).map((row) => row.status);
    if (!statuses.length) {
      throw new LedgerError('The committed deletion operation has no durable cleanup jobs.', 500, 'DELETION_OPERATION_JOBS_MISSING');
    }
    const cleanupStatus = statuses.every((status) => status === 'COMPLETED')
      ? 'COMPLETED'
      : statuses.includes('MANUAL_REPAIR')
        ? 'MANUAL_REPAIR'
        : statuses.includes('RUNNING')
          ? 'RUNNING'
          : statuses.includes('RETRY_WAIT')
            ? 'RETRY_WAIT'
            : 'PENDING';
    return { ...replay.result, cleanupStatus, operationAlreadyCommitted: true };
  }

  function deleteSystem(id, actorUsername = 'admin', requestContext = {}) {
    const actor = validateDeletionActor(requestContext.actor, 'catalog-admin');
    if (typeof actorUsername !== 'string' || !actorUsername.trim() ||
        actorUsername.toLowerCase() !== actor.username.toLowerCase()) {
      throw new LedgerError('The audit actor does not match the authenticated principal.', 403, 'DELETION_ACTOR_MISMATCH');
    }
    const targetId = Number(id);
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      throw new LedgerError('A valid Catalog system ID is required.', 400, 'DELETION_TARGET_INVALID');
    }
    const confirmArchived = requestContext.confirmArchived === true;
    const selector = { type: 'system', systemId: targetId, confirmArchived };
    const idempotencyKey = normaliseDeletionIdempotencyKey(requestContext.idempotencyKey);
    const keyHash = deletionHash(idempotencyKey);
    const replay = readDeletionReplayAuthorized(actor, 'catalog-admin', 'system.delete', selector, keyHash);
    if (replay) return replayDeletionResult(replay);

    const sys = getSystemById(targetId);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    if (sys.isArchived && !confirmArchived) {
      throw new LedgerError('Deleting an archived system requires explicit archived-state confirmation.', 409, 'ARCHIVED_DELETION_CONFIRMATION_REQUIRED');
    }
    const plan = buildSystemCleanupPlan(sys);
    const target = makeDeletionTargetSnapshot(sys, plan);
    const committed = commitDeletionIntent({
      operationKind: 'system.delete', actor,
      selector, targets: [target], idempotencyKeyHash: keyHash,
    });
    if (committed.replay) return replayDeletionResult(committed.replay);
    notifyCommittedDeletion(committed.targets, committed.operationId, committed.jobIds);
    return { ...committed.result, operationAlreadyCommitted: false };
  }

  function resetTutorialSystems(actorUsername, optionsForReset = {}) {
    const {
      authority, systemId = null, activeSystemId = null,
      allTutorials = false, includeArchived = false,
      actor: rawActor, idempotencyKey: rawIdempotencyKey,
    } = optionsForReset || {};
    if (!['catalog-admin', 'tutorial-self-service'].includes(authority)) {
      throw new LedgerError('An explicit tutorial reset authority is required.', 403);
    }
    const actor = validateDeletionActor(rawActor, authority);
    if (typeof actorUsername !== 'string' || !actorUsername.trim() ||
        actorUsername.toLowerCase() !== actor.username.toLowerCase()) {
      throw new LedgerError('The audit actor does not match the authenticated principal.', 403, 'DELETION_ACTOR_MISMATCH');
    }

    let selector;
    if (authority === 'tutorial-self-service') {
      const activeId = Number(activeSystemId);
      if (!Number.isSafeInteger(activeId) || activeId <= 0 || actor.activeSystemId !== activeId) {
        throw new LedgerError('An authenticated active tutorial system is required.', 403, 'TUTORIAL_RESET_AUTHORITY_INVALID');
      }
      if (systemId !== null && systemId !== undefined) {
        const requestedId = Number(systemId);
        if (!Number.isSafeInteger(requestedId) || requestedId !== activeId) {
          throw new LedgerError('Tutorial users may reset only their active tutorial system.', 403, 'TUTORIAL_RESET_TARGET_MISMATCH');
        }
      }
      selector = { type: 'tutorial-self-service', activeSystemId: activeId };
    } else if (authority === 'catalog-admin') {
      if (allTutorials === true) {
        if (systemId !== null && systemId !== undefined && systemId !== '') {
          throw new LedgerError('Choose either one Tutorial System or an all-tutorials batch, not both.', 400);
        }
        selector = { type: 'tutorial-all', includeArchived: includeArchived === true };
      } else if (systemId !== null && systemId !== undefined && systemId !== '') {
        const targetId = Number(systemId);
        if (!Number.isSafeInteger(targetId) || targetId <= 0) {
          throw new LedgerError('A valid Tutorial System ID is required.', 400);
        }
        selector = { type: 'tutorial-single', systemId: targetId, includeArchived: includeArchived === true };
      } else {
        throw new LedgerError('Catalog Administrator reset requires an explicit system ID or allTutorials confirmation.', 400);
      }
    } else {
      throw new LedgerError('An explicit tutorial reset authority is required.', 403);
    }

    const idempotencyKey = normaliseDeletionIdempotencyKey(rawIdempotencyKey);
    const keyHash = deletionHash(idempotencyKey);
    const replay = readDeletionReplayAuthorized(
      actor, authority, 'tutorial.factory_reset', selector, keyHash
    );
    if (replay) return replayDeletionResult(replay);

    let tutorials = [];
    if (authority === 'tutorial-self-service') {
      const target = getSystemById(Number(activeSystemId));
      if (!target || target.isArchived || target.isTutorial !== true) {
        throw new LedgerError('The active system is not an eligible Tutorial System.', 403);
      }
      tutorials = [target];
    } else if (allTutorials === true) {
      tutorials = listSystems({ includeArchived: includeArchived === true })
        .filter((system) => system.isTutorial === true)
        .sort((a, b) => Number(a.id) - Number(b.id));
    } else {
      const target = getSystemById(Number(systemId));
      if (!target || target.isTutorial !== true ||
          (target.isArchived && includeArchived !== true)) {
        throw new LedgerError('Selected system is not an eligible Tutorial System.', 400);
      }
      tutorials = [target];
    }
    if (!tutorials.length) {
      throw new LedgerError('No eligible Tutorial Systems were selected.', 404, 'TUTORIAL_RESET_TARGETS_EMPTY');
    }
    if (authority === 'catalog-admin' && allTutorials === true) {
      assertTutorialResetBatchSize(tutorials.length);
    }

    const plans = tutorials.map((sys) => buildSystemCleanupPlan(sys));
    const targets = tutorials.map((sys, index) => makeDeletionTargetSnapshot(sys, plans[index]));
    if (authority === 'tutorial-self-service' &&
        (targets.length !== 1 || targets[0].systemId !== actor.activeSystemId)) {
      throw new LedgerError('Tutorial self-service cannot expand beyond its authenticated active system.', 403);
    }

    const committed = commitDeletionIntent({
      operationKind: 'tutorial.factory_reset', actor,
      selector, targets, idempotencyKeyHash: keyHash,
    });
    if (committed.replay) return replayDeletionResult(committed.replay);
    notifyCommittedDeletion(committed.targets, committed.operationId, committed.jobIds);
    return { ...committed.result, operationAlreadyCommitted: false };
  }

  function backupSystemDatabase(id, actorUsername = 'admin') {
    const sys = getSystemById(id);
    if (!sys) throw new LedgerError('Bookkeeping system not found.', 404);
    if (!/^[a-z0-9-]+$/.test(sys.slug)) {
      throw new LedgerError('Invalid system slug format.', 400);
    }
    const ctx = getSystemContext(sys.slug);
    const currencyAnchor = ctx.db.prepare(`
      SELECT system_slug AS systemSlug, erp_guid AS erpGuid,
             path_generation_id AS pathGenerationId,
             functional_currency AS functionalCurrency,
             provisioning_state AS provisioningState,
             first_ledger_created AS firstLedgerCreated
      FROM books_system_currency_anchor WHERE id = 1
    `).get();
    if (!currencyAnchor || !['ACTIVE', 'UNBOUND'].includes(currencyAnchor.provisioningState)) {
      throw new LedgerError(
        'Backup is blocked because the Books currency anchor is missing or in an incomplete provisioning state.',
        409,
        'BOOKS_SYSTEM_CURRENCY_UNAVAILABLE'
      );
    }
    let currencyAuthority = 'UNBOUND';
    if (currencyAnchor.provisioningState === 'ACTIVE') {
      assertCatalogBooksCurrencyBinding(ctx.db, sys);
      currencyAuthority = 'CORE_BOOKS_BOUND';
    }
    const { attachmentsDir } = getSystemPaths(sys);
    const dbBuffer = snapshotSqliteToBuffer(ctx.db);
    const dateStamp = utcNowIso().slice(0, 10);
    const attachmentEntries = collectDirectoryEntries(attachmentsDir, 'attachments');

    const extraZipEntries = [];
    const includedAppDbs = [];
    const failedComponents = [];
    const databasesManifest = {
      books: { schemaVersion: getSchemaVersion(ctx.db) || MODULE_MANIFESTS.books.dbSchemaVersion },
      erp: { schemaVersion: ctx.erpStore?.db ? getSchemaVersion(ctx.erpStore.db) : MODULE_MANIFESTS.erp.dbSchemaVersion },
    };

    let erpIncluded = false;
    if (ctx.erpStore?.db) {
      try {
        const erpBuf = snapshotSqliteToBuffer(ctx.erpStore.db);
        extraZipEntries.push({ name: 'erp/erp.db', data: erpBuf });
        erpIncluded = true;
      } catch (err) {
        failedComponents.push({ component: 'erp', reason: String(err?.message || 'snapshot_failed').slice(0, 160) });
      }
    }

    for (const appDir of SATELLITE_APP_DIRS) {
      const appDbPath = catalogDatabasePath(`apps/${appDir}/${sys.slug}.db`, 'Module database path');
      if (!fs.existsSync(appDbPath)) continue;
      try {
        const appBuf = snapshotSqliteToBuffer(appDbPath);
        extraZipEntries.push({ name: `apps/${appDir}.db`, data: appBuf });
        includedAppDbs.push(appDir);
        const manifestKey = appDir === 'leasing' ? 'leases' : appDir;
        if (MODULE_MANIFESTS[manifestKey]) {
          databasesManifest[manifestKey] = {
            schemaVersion: MODULE_MANIFESTS[manifestKey].dbSchemaVersion,
          };
        }
      } catch (err) {
        failedComponents.push({ component: `app:${appDir}`, reason: String(err?.message || 'snapshot_failed').slice(0, 160) });
      }
    }

    const moduleIdentityRows = new Map();
    for (const module of sys.modules || []) {
      const moduleType = String(module?.moduleType || '').trim().toLowerCase();
      const moduleGuid = String(module?.moduleGuid || '').trim().toLowerCase();
      if (!ERP_MODULE_TYPES.includes(moduleType) || moduleIdentityRows.has(moduleType) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(moduleGuid)) {
        throw new LedgerError('The source Catalog module identity map is incomplete or ambiguous; backup is blocked.', 409);
      }
      moduleIdentityRows.set(moduleType, moduleGuid);
    }
    if (!sys.erpGuid ||
        moduleIdentityRows.size !== ERP_MODULE_TYPES.length ||
        ERP_MODULE_TYPES.some((moduleType) => !moduleIdentityRows.has(moduleType))) {
      throw new LedgerError('The source Catalog ERP/module identity map is incomplete; backup is blocked.', 409);
    }
    const identityModules = ERP_MODULE_TYPES.map((moduleType) => ({
      moduleType,
      sourceModuleGuid: moduleIdentityRows.get(moduleType),
    }));

    if (!erpIncluded) {
      throw new LedgerError('A complete ERP identity snapshot is required before a backup can be exported.', 409);
    }

    const payloadEntries = [
      { name: sys.dbFilename, data: dbBuffer },
      ...extraZipEntries,
      { name: 'attachments/', data: Buffer.alloc(0) },
      ...attachmentEntries,
    ];
    const integrityEntries = payloadEntries
      .filter(({ name }) => !name.endsWith('/'))
      .map(({ name, data }) => ({
        name,
        byteLength: data.length,
        sha256: crypto.createHash('sha256').update(data).digest('hex'),
      }))
      .sort((left, right) => left.name.localeCompare(right.name));

    const manifest = {
      format: 'entry-system-backup-v3',
      archiveFormatVersion: ARCHIVE_FORMAT_VERSION,
      appVersion: APP_VERSION,
      identityOperation: 'backup_snapshot',
      identitySnapshotVersion: 1,
      identity: {
        sourceErpGuid: String(sys.erpGuid).toLowerCase(),
        modules: identityModules,
      },
      erpGuid: sys.erpGuid || '',
      exportedAt: utcNowIso(),
      databases: databasesManifest,
      erpIncluded,
      includedAppDbs,
      system: {
        slug: sys.slug,
        name: sys.name,
        pathGenerationId: sys.pathGenerationId,
        currencyAuthority,
        enabledModules: [...(sys.enabledModules || [])].sort(),
        erpGuid: sys.erpGuid || '',
        dbFilename: sys.dbFilename,
        currency: sys.currency,
        accountingMethod: sys.accountingMethod,
        fiscalYearStart: sys.fiscalYearStart,
        fiscalYearEnd: sys.fiscalYearEnd,
        isTutorial: sys.isTutorial === true,
      },
      attachmentCount: attachmentEntries.length,
      integrity: {
        algorithm: 'sha256',
        entries: integrityEntries,
      },
    };

    const zipEntries = [
      ...payloadEntries,
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    ];

    const backupCompleteness = failedComponents.length > 0 ? 'partial' : 'complete';
    const zipBuffer = createZipBuffer(zipEntries);
    recordCatalogEvent(actorUsername, 'system.backup', sys.slug, sys.name, {
      sizeBytes: zipBuffer.length,
      attachmentCount: attachmentEntries.length,
      erpIncluded,
      includedAppDbs,
      completeness: backupCompleteness,
      failedComponents,
    });
    return {
      filename: `${sys.slug}-${dateStamp}.zip`,
      buffer: zipBuffer,
      completeness: backupCompleteness,
      failedComponents,
    };
  }

  function restoreSystemFromZip(
    zipBuffer,
    { operation = '', nameOverride = '', overwriteSystemId = null, provisioningOperationKey = null, actorId = null, operationId = null, bootstrapAdminUsername = '', bootstrapAdminPassword = '' } = {},
    actorUsername = 'admin'
  ) {
    const requestedOperation = String(operation || '').trim().toLowerCase();
    const hasOverwriteTarget = overwriteSystemId !== null && overwriteSystemId !== undefined &&
      String(overwriteSystemId).trim() !== '';
    if (!['restore_as_new', 'overwrite_same_tenant'].includes(requestedOperation) ||
        (requestedOperation === 'restore_as_new' && hasOverwriteTarget) ||
        (requestedOperation === 'overwrite_same_tenant' && !hasOverwriteTarget)) {
      throw new LedgerError('Select an explicit restore_as_new or overwrite_same_tenant operation with a compatible target.', 400, 'RESTORE_OPERATION_INVALID');
    }
    if (requestedOperation === 'restore_as_new') {
      const cleanBootstrapUsername = String(bootstrapAdminUsername || '').trim();
      const cleanBootstrapPassword = String(bootstrapAdminPassword || '');
      if (cleanBootstrapUsername.length < 3 || cleanBootstrapUsername.length > 80 || /\s/.test(cleanBootstrapUsername)) {
        throw new LedgerError('Bootstrap administrator username must be 3–80 characters with no spaces.', 400, 'BOOTSTRAP_ADMIN_USERNAME_INVALID');
      }
      const minBootstrapPasswordLength = getEffectiveMinPasswordLength(8);
      const bootstrapPasswordPolicy = validatePasswordPolicy(cleanBootstrapPassword, {
        username: cleanBootstrapUsername,
        minLength: minBootstrapPasswordLength,
      });
      if (!bootstrapPasswordPolicy.valid) {
        throw new LedgerError(bootstrapPasswordPolicy.error, 400, 'BOOTSTRAP_ADMIN_PASSWORD_INVALID');
      }
    }
    restorePipelineDebug('restore:before-zip-parse', { inputBytes: zipBuffer?.length });
    const entries = parseZipBuffer(zipBuffer);
    restorePipelineDebug('restore:after-zip-parse', { entryCount: entries.size, totalEntryBytes: [...entries.values()].reduce((sum, value) => sum + value.length, 0) });
    const archiveSha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
    const restoreOperationId = operationId === null || operationId === undefined
      ? crypto.randomUUID()
      : String(operationId).trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restoreOperationId)) {
      throw new LedgerError('Restore operation identifier is invalid.', 400, 'RESTORE_OPERATION_ID_INVALID');
    }

    // Separate primary Books .db file from optional erp/erp.db and apps/<mod>.db files
    const dbEntryList = [...entries.entries()].filter(
      ([name]) =>
        name.toLowerCase().endsWith('.db') &&
        !name.startsWith('attachments/') &&
        !name.startsWith('erp/') &&
        !name.startsWith('apps/')
    );
    if (dbEntryList.length === 0) {
      throw new LedgerError('No SQLite (.db) database file found inside this .zip backup.', 400);
    }
    if (dbEntryList.length > 1) {
      throw new LedgerError('Backup .zip contains multiple .db files — expected a single system database.', 400);
    }
    let [booksArchiveEntryName, dbBytes] = dbEntryList[0];
    const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
    if (dbBytes.length < 100 || !dbBytes.subarray(0, 16).equals(SQLITE_MAGIC)) {
      throw new LedgerError('The .db file inside the backup is not a valid SQLite 3 database.', 400);
    }

    let erpDbBytes = entries.get('erp/erp.db') || null;
    if (erpDbBytes && (erpDbBytes.length < 100 || !erpDbBytes.subarray(0, 16).equals(SQLITE_MAGIC))) {
      throw new LedgerError('The erp/erp.db file inside the backup is not a valid SQLite 3 database.', 400);
    }
    const appDbEntries = [];
    const appModuleTypesSeen = new Set();
    for (const [entryPath, data] of entries.entries()) {
      const m = /^apps\/([^/]+)\.db$/i.exec(entryPath);
      if (!m) continue;
      const archiveAppDir = m[1].toLowerCase();
      const moduleType = archiveAppDir === 'leasing' || archiveAppDir === 'leases' ? 'leases' : archiveAppDir;
      if (!ERP_MODULE_TYPES.includes(moduleType) || moduleType === 'books' ||
          !SATELLITE_APP_DIRS.includes(archiveAppDir)) {
        throw new LedgerError(`The backup contains an unknown satellite module payload: ${entryPath}.`, 409, 'RESTORE_MODULE_PAYLOAD_INVALID');
      }
      if (appModuleTypesSeen.has(moduleType)) {
        throw new LedgerError(`The backup contains duplicate satellite payloads for ${moduleType}.`, 409, 'RESTORE_MODULE_PAYLOAD_INVALID');
      }
      if (data.length < 100 || !data.subarray(0, 16).equals(SQLITE_MAGIC)) {
        throw new LedgerError(`The ${entryPath} file inside the backup is not a valid SQLite 3 database.`, 400);
      }
      appModuleTypesSeen.add(moduleType);
      appDbEntries.push({ appDir: archiveAppDir, data });
    }

    // Optional manifest.json + compatibility version guard
    let manifest = null;
    const manifestBytes = entries.get('manifest.json');
    if (manifestBytes) {
      try {
        manifest = JSON.parse(manifestBytes.toString('utf8'));
      } catch {
        manifest = null;
      }
    }
    if (manifest && typeof manifest === 'object') {
      if (
        manifest.archiveFormatVersion !== undefined &&
        Number(manifest.archiveFormatVersion) > ARCHIVE_FORMAT_VERSION
      ) {
        throw new LedgerError(
          `This backup was created by a newer version of Entry.ERP (archiveFormatVersion ${manifest.archiveFormatVersion}, max supported ${ARCHIVE_FORMAT_VERSION}). Upgrade Entry.ERP before restoring.`,
          409
        );
      }
      if (manifest.databases && typeof manifest.databases === 'object') {
        for (const [dbKey, meta] of Object.entries(manifest.databases)) {
          const maxSupported = MODULE_MANIFESTS[dbKey]?.dbSchemaVersion;
          if (ERP_MODULE_TYPES.includes(dbKey) && dbKey !== 'books' &&
              (!maxSupported || !Number.isInteger(Number(meta?.schemaVersion)) ||
                Number(meta.schemaVersion) < 1 || Number(meta.schemaVersion) > maxSupported)) {
            throw new LedgerError(
              `The backup satellite module ${dbKey} has a missing or incompatible schema version.`,
              409,
              'RESTORE_MODULE_SCHEMA_UNSUPPORTED'
            );
          }
          if (maxSupported && Number(meta?.schemaVersion || 0) > maxSupported) {
            throw new LedgerError(
              `This backup was created by a newer version of Entry.ERP (${dbKey} schema v${meta.schemaVersion} > supported v${maxSupported}). Upgrade Entry.ERP before restoring.`,
              409
            );
          }
        }
      }
    }

    // Identity provenance is mandatory in v3 archives. The manifest records
    // source identity only; it never authorises an overwrite or identity claim.
    const ERP_GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!manifest || manifest.format !== 'entry-system-backup-v3' ||
        manifest.identityOperation !== 'backup_snapshot' ||
        Number(manifest.identitySnapshotVersion) !== 1 ||
        manifest.integrity?.algorithm !== 'sha256' ||
        !Array.isArray(manifest.integrity.entries)) {
      throw new LedgerError('This backup lacks the required v3 identity provenance and integrity manifest; export a fresh backup.', 409, 'BACKUP_IDENTITY_MANIFEST_REQUIRED');
    }
    const sourceErpGuid = String(manifest.identity?.sourceErpGuid || '').trim().toLowerCase();
    if (!ERP_GUID_PATTERN.test(sourceErpGuid) ||
        String(manifest.erpGuid || '').trim().toLowerCase() !== sourceErpGuid ||
        String(manifest.system?.erpGuid || '').trim().toLowerCase() !== sourceErpGuid ||
        !erpDbBytes || manifest.erpIncluded !== true) {
      throw new LedgerError('The backup ERP identity provenance is missing or inconsistent.', 409, 'BACKUP_IDENTITY_MANIFEST_INVALID');
    }

    const sourceModuleGuidByType = new Map();
    let targetModuleGuidByType = new Map();
    const identityModules = manifest.identity?.modules;
    if (!Array.isArray(identityModules) || identityModules.length !== ERP_MODULE_TYPES.length) {
      throw new LedgerError('The backup module identity map is incomplete.', 409, 'BACKUP_MODULE_IDENTITY_MAP_INVALID');
    }
    for (let index = 0; index < ERP_MODULE_TYPES.length; index += 1) {
      const item = identityModules[index];
      const expectedType = ERP_MODULE_TYPES[index];
      const moduleType = String(item?.moduleType || '').trim().toLowerCase();
      const moduleGuid = String(item?.sourceModuleGuid || '').trim().toLowerCase();
      if (moduleType !== expectedType || !ERP_GUID_PATTERN.test(moduleGuid) ||
          sourceModuleGuidByType.has(moduleType) ||
          [...sourceModuleGuidByType.values()].includes(moduleGuid)) {
        throw new LedgerError('The backup module identity map is malformed, duplicated or non-canonical.', 409, 'BACKUP_MODULE_IDENTITY_MAP_INVALID');
      }
      sourceModuleGuidByType.set(moduleType, moduleGuid);
    }

    const optionalModuleTypes = ERP_MODULE_TYPES.filter((moduleType) => moduleType !== 'books');
    const restoreEnabledModules = manifest.system?.enabledModules;
    if (!Array.isArray(restoreEnabledModules) ||
        restoreEnabledModules.some((moduleType) => typeof moduleType !== 'string' || !optionalModuleTypes.includes(moduleType)) ||
        new Set(restoreEnabledModules).size !== restoreEnabledModules.length) {
      throw new LedgerError('The backup enabled-module state is unknown, duplicated or malformed.', 409, 'RESTORE_MODULE_STATE_INVALID');
    }
    const includedAppDbs = manifest.includedAppDbs;
    if (!Array.isArray(includedAppDbs) ||
        includedAppDbs.some((moduleType) => typeof moduleType !== 'string' ||
          !SATELLITE_APP_DIRS.includes(moduleType.toLowerCase())) ||
        new Set(includedAppDbs.map((moduleType) => moduleType.toLowerCase() === 'leasing' ? 'leases' : moduleType.toLowerCase())).size !== includedAppDbs.length) {
      throw new LedgerError('The backup includedAppDbs list is unknown, duplicated or malformed.', 409, 'RESTORE_MODULE_PAYLOAD_INVALID');
    }
    const includedModuleSet = new Set(includedAppDbs.map((moduleType) =>
      moduleType.toLowerCase() === 'leasing' ? 'leases' : moduleType.toLowerCase()
    ));
    if (includedModuleSet.size !== appModuleTypesSeen.size ||
        [...includedModuleSet].some((moduleType) => !appModuleTypesSeen.has(moduleType))) {
      throw new LedgerError('The backup satellite payloads do not match includedAppDbs.', 409, 'RESTORE_MODULE_PAYLOAD_INVALID');
    }
    for (const moduleType of appModuleTypesSeen) {
      const schemaVersion = Number(manifest.databases?.[moduleType]?.schemaVersion);
      const maxSupported = MODULE_MANIFESTS[moduleType]?.dbSchemaVersion;
      if (!maxSupported || !Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > maxSupported) {
        throw new LedgerError(`The backup satellite module ${moduleType} has a missing or incompatible schema version.`, 409, 'RESTORE_MODULE_SCHEMA_UNSUPPORTED');
      }
    }
    for (const dbKey of Object.keys(manifest.databases || {})) {
      if (!['books', 'erp', ...optionalModuleTypes].includes(dbKey)) {
        throw new LedgerError(`The backup declares an unknown database module: ${dbKey}.`, 409, 'RESTORE_MODULE_SCHEMA_UNSUPPORTED');
      }
    }

    const expectedIntegrityNames = [...entries.keys()].filter((name) => name !== 'manifest.json' && !name.endsWith('/')).sort();
    const integrityByName = new Map();
    for (const item of manifest.integrity.entries) {
      const name = String(item?.name || '');
      if (!name || integrityByName.has(name) ||
          !Number.isInteger(Number(item.byteLength)) ||
          !/^[0-9a-f]{64}$/i.test(String(item.sha256 || ''))) {
        throw new LedgerError('The backup integrity manifest is malformed or ambiguous.', 400, 'BACKUP_INTEGRITY_INVALID');
      }
      integrityByName.set(name, item);
    }
    if (expectedIntegrityNames.length !== integrityByName.size ||
        expectedIntegrityNames.some((name) => !integrityByName.has(name))) {
      throw new LedgerError('The backup contents do not match its integrity manifest.', 400, 'BACKUP_INTEGRITY_MISMATCH');
    }
    for (const name of expectedIntegrityNames) {
      const bytes = entries.get(name);
      const expected = integrityByName.get(name);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (Number(expected.byteLength) !== bytes.length || digest !== String(expected.sha256).toLowerCase()) {
        throw new LedgerError('A backup entry failed its SHA-256 integrity check.', 400, 'BACKUP_INTEGRITY_MISMATCH');
      }
    }

    const sourceModuleForAppDir = (appDir) => {
      const moduleType = appDir === 'leases' || appDir === 'leasing' ? 'leases' : appDir;
      if (!sourceModuleGuidByType.has(moduleType)) {
        throw new LedgerError('The backup contains a module database without a source identity-map entry.', 409, 'BACKUP_MODULE_IDENTITY_MAP_INVALID');
      }
      return moduleType;
    };

    const transformSqliteIdentityFile = (stagePath, {
      expectedErpGuid,
      targetErpGuid = expectedErpGuid,
      expectedModuleGuid = null,
      targetModuleGuid = expectedModuleGuid,
      rebind = false,
      invalidateSessions = false,
      invalidateApiTokens = false,
      invalidateExternalIntegrations = false,
      label = 'database',
    }) => {
      let stagedDb = null;
      try {
        if (label === 'ERP') {
          // #646 owns ERP metadata inspection and fail-closed identity checks.
          stagedDb = openErpDatabase(stagePath, { erpGuid: expectedErpGuid });
        } else {
          stagedDb = new DatabaseSync(stagePath);
        }

        const tables = stagedDb.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).all().map((row) => row.name);
        stagedDb.exec('BEGIN IMMEDIATE;');
        try {
          if (invalidateSessions && tables.includes('sessions')) {
            stagedDb.prepare('DELETE FROM sessions').run();
          }
          if (invalidateApiTokens && tables.includes('api_tokens')) {
            stagedDb.prepare('DELETE FROM api_tokens').run();
          }
          if (invalidateExternalIntegrations) {
            invalidateExternalIntegrationState(stagedDb);
          }
          for (const tableName of tables) {
            const quotedTable = '"' + String(tableName).replaceAll('"', '""') + '"';
            const columns = stagedDb.prepare(`PRAGMA table_info(${quotedTable})`).all();
            for (const column of columns) {
              const columnName = String(column.name || '').toLowerCase();
              if (label === 'Books' && tableName === 'books_system_currency_anchor' &&
                  columnName === 'erp_guid') continue; // Rebound with the complete Catalog generation after staging.
              if (!['erp_guid', 'module_guid', 'owner_module_guid'].includes(columnName)) continue;
              if (tableName === 'accounts' && columnName === 'owner_module_guid' &&
                  columns.some((item) => String(item.name || '').toLowerCase() === 'owner_module_key')) continue;
              if (label === 'ERP' && columnName === 'module_guid' && tableName === 'user_module_grants') continue;
              if (label === 'ERP' && tableName === 'erp_metadata' && columnName === 'erp_guid') continue;
              const isErpIdentity = columnName === 'erp_guid';
              const expectedGuid = isErpIdentity ? expectedErpGuid : expectedModuleGuid;
              const targetGuid = isErpIdentity ? targetErpGuid : targetModuleGuid;
              if (!expectedGuid || !targetGuid) {
                throw new LedgerError('A database contains an identity reference that cannot be mapped safely.', 409, 'RESTORE_IDENTITY_REFERENCE_UNKNOWN');
              }
              const quotedColumn = '"' + String(column.name).replaceAll('"', '""') + '"';
              const values = stagedDb.prepare(
                `SELECT DISTINCT lower(trim(${quotedColumn})) AS identity_value FROM ${quotedTable} WHERE trim(COALESCE(${quotedColumn}, '')) <> ''`
              ).all();
              if (values.some((row) => String(row.identity_value || '') !== String(expectedGuid).toLowerCase())) {
                throw new LedgerError('A database contains an identity reference inconsistent with the backup identity map.', 409, 'RESTORE_IDENTITY_REFERENCE_MISMATCH');
              }
              if (rebind) {
                stagedDb.prepare(
                  `UPDATE ${quotedTable} SET ${quotedColumn} = ? WHERE trim(COALESCE(${quotedColumn}, '')) <> ''`
                ).run(targetGuid);
              }
            }
          }
          if (label === 'Books' && tables.includes('accounts')) {
            const accountColumns = new Set(
              stagedDb.prepare('PRAGMA table_info("accounts")').all().map((column) => String(column.name || '').toLowerCase())
            );
            if (accountColumns.has('owner_module_key') && accountColumns.has('owner_module_guid')) {
              const ownerReferences = stagedDb.prepare(
                `SELECT id, lower(trim(owner_module_guid)) AS owner_module_guid, owner_module_key
                 FROM accounts
                 WHERE trim(COALESCE(owner_module_guid, '')) <> '' ORDER BY id`
              ).all();
              const updateOwnerGuid = stagedDb.prepare(
                'UPDATE accounts SET owner_module_guid = ? WHERE id = ?'
              );
              for (const row of ownerReferences) {
                const canonicalOwnerId = resolveCanonicalModuleId(row.owner_module_key, {
                  allowWildcard: false,
                  allowExternal: false,
                  strict: false,
                });
                const ownerModuleType = canonicalOwnerId
                  ? CANONICAL_MODULE_REGISTRY[canonicalOwnerId]?.moduleType
                  : null;
                const expectedOwnerGuid = ownerModuleType
                  ? sourceModuleGuidByType.get(ownerModuleType)
                  : null;
                const targetOwnerGuid = ownerModuleType
                  ? targetModuleGuidByType.get(ownerModuleType)
                  : null;
                if (!expectedOwnerGuid || !targetOwnerGuid) {
                  throw new LedgerError(
                    'A Books owner-module reference cannot be mapped to a registered ERP module identity.',
                    409,
                    'RESTORE_IDENTITY_REFERENCE_UNKNOWN'
                  );
                }
                if (row.owner_module_guid !== String(expectedOwnerGuid).toLowerCase()) {
                  throw new LedgerError(
                    'A Books owner-module GUID does not agree with its owner module key and backup identity map.',
                    409,
                    'RESTORE_IDENTITY_REFERENCE_MISMATCH'
                  );
                }
                if (rebind) updateOwnerGuid.run(targetOwnerGuid, row.id);
              }
            }
          }
          if (label === 'ERP') {
            if (rebind) {
              const changed = stagedDb.prepare(
                'UPDATE erp_metadata SET erp_guid = ? WHERE id = 1 AND lower(erp_guid) = ?'
              ).run(targetErpGuid, String(expectedErpGuid).toLowerCase());
              if (Number(changed.changes) !== 1) {
                throw new LedgerError('The staged ERP identity changed during restore rebinding.', 409, 'RESTORE_ERP_IDENTITY_REBIND_FAILED');
              }
              const grantRows = stagedDb.prepare(
                'SELECT DISTINCT module_type, lower(trim(module_guid)) AS module_guid FROM user_module_grants'
              ).all();
              for (const row of grantRows) {
                const moduleType = String(row.module_type || '').trim().toLowerCase();
                const sourceGuid = sourceModuleGuidByType.get(moduleType);
                if (!sourceGuid || (row.module_guid && row.module_guid !== sourceGuid)) {
                  throw new LedgerError('ERP module grants do not agree with the backup module identity map.', 409, 'RESTORE_MODULE_IDENTITY_MISMATCH');
                }
              }
              for (const [moduleType, sourceGuid] of sourceModuleGuidByType) {
                const targetGuid = targetModuleGuidByType.get(moduleType);
                if (!targetGuid) {
                  throw new LedgerError('A target module identity is missing from the reserved restore generation.', 409, 'RESTORE_MODULE_IDENTITY_MAP_INVALID');
                }
                stagedDb.prepare(
                  'UPDATE user_module_grants SET module_guid = ? WHERE module_type = ? AND (module_guid = ? OR trim(module_guid) = \'\')'
                ).run(targetGuid, moduleType, sourceGuid);
              }
            } else {
              const grantRows = stagedDb.prepare(
                'SELECT DISTINCT module_type, lower(trim(module_guid)) AS module_guid FROM user_module_grants'
              ).all();
              for (const row of grantRows) {
                const moduleType = String(row.module_type || '').trim().toLowerCase();
                const sourceGuid = sourceModuleGuidByType.get(moduleType);
                if (!sourceGuid || (row.module_guid && row.module_guid !== sourceGuid)) {
                  throw new LedgerError('ERP module grants do not agree with the backup module identity map.', 409, 'RESTORE_MODULE_IDENTITY_MISMATCH');
                }
              }
            }
          }
          stagedDb.exec('COMMIT;');
        } catch (error) {
          try { stagedDb.exec('ROLLBACK;'); } catch {}
          throw error;
        }
        if (label === 'ERP' && rebind) {
          // Verify the fully rebound staged ERP database against its allocated
          // target identity before any target files are published or context opens.
          stagedDb.close();
          stagedDb = null;
          stagedDb = openErpDatabase(stagePath, { erpGuid: targetErpGuid });
        }
        const integrity = stagedDb.prepare('PRAGMA integrity_check').get();
        if (String(integrity?.integrity_check || '').toLowerCase() !== 'ok') {
          throw new LedgerError('A staged restore database failed SQLite integrity verification.', 409, 'RESTORE_DATABASE_INTEGRITY_FAILED');
        }
        const checkpoint = stagedDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        if (Number(checkpoint?.busy || 0) !== 0 ||
            (Number(checkpoint?.log) >= 0 && Number(checkpoint?.checkpointed) !== Number(checkpoint?.log))) {
          throw new LedgerError('A staged restore database could not fully checkpoint its SQLite journal.', 409, 'RESTORE_DATABASE_CHECKPOINT_FAILED');
        }
        stagedDb.close();
        stagedDb = null;
        for (const suffix of ['-wal', '-shm', '-journal']) {
          if (fs.existsSync(stagePath + suffix)) {
            throw new LedgerError('A staged restore database retained a SQLite sidecar after close.', 409, 'RESTORE_DATABASE_SIDECAR_REMAINS');
          }
        }
        return stagePath;
      } finally {
        try { stagedDb?.close(); } catch {}
      }
    };

    // Collect attachments/* entries
    const attachmentFiles = [];
    for (const [entryPath, data] of entries.entries()) {
      if (entryPath.startsWith('attachments/') && entryPath.length > 'attachments/'.length) {
        const relPath = entryPath.slice('attachments/'.length);
        if (!relPath || relPath.startsWith('/') || relPath.includes('..')) continue;
        attachmentFiles.push({ relPath, data });
      }
    }

    // Validate the SQLite DB in a temp directory first (runs any newer schema migrations safely)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-check-'));
    const tmpDbPath = path.join(tmpDir, 'restore.db');
    let validatedLedgerMeta = null;
    let validatedCurrencyAnchor = null;
    try {
      fs.writeFileSync(tmpDbPath, dbBytes);
      const checkDb = createDatabase(tmpDbPath, { attachmentsDir: path.join(tmpDir, 'attachments'), writeSetupTokenFile: false });
      try {
        const row = checkDb
          .prepare(
            `SELECT id, name, currency, fiscal_year_start AS fiscalYearStart,
                    fiscal_year_end AS fiscalYearEnd, accounting_method AS accountingMethod,
                    description
             FROM ledgers ORDER BY id ASC LIMIT 1`
          )
          .get();
        if (!row) {
          throw new LedgerError('Backup database does not contain a valid Entry bookkeeping ledger.', 400);
        }
        validatedCurrencyAnchor = resolveBooksSystemCurrency(checkDb);
        const currencyIntegrity = checkDb.prepare(
          'SELECT COUNT(*) AS count, COUNT(DISTINCT currency) AS distinctCurrencies, MIN(currency) AS currency FROM ledgers'
        ).get();
        if (validatedCurrencyAnchor.currency !== row.currency ||
            validatedCurrencyAnchor.systemSlug !== manifest?.system?.slug ||
            validatedCurrencyAnchor.erpGuid !== sourceErpGuid ||
            (manifest?.system?.pathGenerationId &&
              validatedCurrencyAnchor.pathGenerationId !== manifest.system.pathGenerationId) ||
            !validatedCurrencyAnchor.firstLedgerCreated ||
            Number(currencyIntegrity.count) < 1 ||
            Number(currencyIntegrity.distinctCurrencies) !== 1 ||
            currencyIntegrity.currency !== validatedCurrencyAnchor.currency) {
          throw new LedgerError('Backup Books ledgers do not agree with the verified Bookkeeping System functional currency.', 409, 'RESTORE_SOURCE_CURRENCY_INCONSISTENT');
        }
        validatedLedgerMeta = row;
      } finally {
        checkDb.close();
      }
    } catch (err) {
      if (err instanceof LedgerError) throw err;
      throw new LedgerError(`Backup database failed validation: ${err.message}`, 400);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const buildRestoreFilePlan = ({
      targetSystemId = null,
      targetSlug,
      targetErpGuid = '',
      booksDbPath,
      attachmentsDir,
      attachmentsDirname,
      targetErpDbPath,
      targetClaims = null,
      targetGenerationId = null,
      preRestoreBackupPath = null,
      operation,
      operationId,
      sourceModuleGuidByType,
      metadataBefore = null,
      metadataTarget,
      recoveryRootPath = null,
      rollbackTargets = [],
    }) => {
      const findTargetClaim = (role, relativePath, moduleGuid = null, moduleType = null) => {
        const claim = targetClaims?.find((candidate) =>
          candidate.targetRole === role &&
          candidate.relativePath === relativePath &&
          (candidate.moduleGuid || null) === (moduleGuid || null) &&
          (candidate.moduleType || null) === (moduleType || null)
        );
        if (targetClaims && !claim) {
          throw new LedgerError('Restore target is not present in the immutable generation manifest: ' + role, 409);
        }
        return claim || null;
      };
      const sidecarPaths = (baseClaim, role) => {
        if (!targetClaims) {
          return ['-wal', '-shm', '-journal'].map((suffix) => baseClaim + suffix);
        }
        return ['-wal', '-shm', '-journal'].map((suffix) => {
          const sidecar = findTargetClaim(
            role + suffix,
            baseClaim.relativePath + suffix,
            baseClaim.moduleGuid,
            baseClaim.moduleType,
          );
          return sidecar.absolutePath;
        });
      };

      const booksClaim = targetClaims?.find((claim) => claim.targetRole === 'books-database');
      const attachmentsClaim = targetClaims?.find((claim) => claim.targetRole === 'attachments-directory');
      const erpClaim = targetClaims?.find((claim) => claim.targetRole === 'erp-database');
      const resolvedBooksDbPath = booksClaim?.absolutePath || booksDbPath;
      const resolvedAttachmentsDir = attachmentsClaim?.absolutePath || attachmentsDir;
      const resolvedErpDbPath = erpClaim?.absolutePath || targetErpDbPath;
      if (targetClaims && (!booksClaim || !attachmentsClaim || !erpClaim)) {
        throw new LedgerError('Restore-overwrite generation manifest is missing a required Books, attachments or ERP target.', 409);
      }
      const booksSidecars = Object.freeze(targetClaims
        ? sidecarPaths(booksClaim, 'books-database')
        : sidecarPaths(resolvedBooksDbPath, 'books-database'));
      const erpSidecars = Object.freeze(resolvedErpDbPath
        ? (targetClaims
          ? sidecarPaths(erpClaim, 'erp-database')
          : sidecarPaths(resolvedErpDbPath, 'erp-database'))
        : []);
      const attachmentRootRelative = attachmentsClaim?.relativePath ||
        `systems/${attachmentsDirname || path.relative(canonicalDataDir, resolvedAttachmentsDir).split(path.sep).join('/')}`;
      const attachmentPaths = Object.freeze(attachmentFiles.map((att) =>
        catalogStoragePath(`${attachmentRootRelative}/${att.relPath}`, 'Restored attachment path')
      ));
      const appTargets = Object.freeze(appDbEntries.map(({ appDir }) => {
        const moduleType = appDir === 'leases' || appDir === 'leasing' ? 'leases' : appDir;
        const targetRole = appDir === 'leases' ? 'module-database-legacy-alias' : 'module-database';
        const expectedRelativePath = `apps/${appDir}/${targetSlug}.db`;
        const moduleClaim = targetClaims?.find((claim) =>
          claim.targetRole === targetRole &&
          claim.relativePath === expectedRelativePath &&
          claim.moduleType === moduleType
        );
        if (targetClaims && !moduleClaim) {
          throw new LedgerError('The backup contains a module database without a matching generation claim: ' + appDir, 409);
        }
        const destPath = moduleClaim?.absolutePath ||
          catalogDatabasePath(expectedRelativePath, 'Module database path');
        const moduleSidecars = targetClaims
          ? sidecarPaths(moduleClaim, targetRole)
          : sidecarPaths(destPath, targetRole);
        return Object.freeze({
          appDir,
          moduleType,
          moduleGuid: moduleClaim?.moduleGuid || null,
          targetRole,
          destDir: catalogStoragePath(`apps/${appDir}`, 'Module storage directory'),
          destPath,
          sidecars: Object.freeze(moduleSidecars),
        });
      }));
      const claimForPath = (targetPath, role, moduleGuid = null, moduleType = null) => {
        const expectedModuleType = String(role || '').startsWith('erp-database') ? null : moduleType;
        return targetClaims?.find((claim) =>
          claim.absolutePath === targetPath && claim.targetRole === role
          && (claim.moduleGuid || null) === (moduleGuid || null)
          && (claim.moduleType || null) === (expectedModuleType || null)
        ) || null;
      };
      const makeSidecarInventory = (resourceId, basePath, role, moduleGuid = null, moduleType = null) =>
        ['-wal', '-shm', '-journal'].map((suffix, index) => {
          const targetPath = (role === 'books-database' ? booksSidecars : role === 'erp-database' ? erpSidecars : null)?.[index]
            || (role !== 'books-database' && role !== 'erp-database' ? appTargets.find((item) => item.targetRole === role && item.moduleType === moduleType)?.sidecars[index] : null);
          const resolvedPath = targetPath || (basePath + suffix);
          const claim = claimForPath(resolvedPath, role + suffix, moduleGuid, moduleType);
          return {
            resourceId: resourceId + suffix,
            suffix,
            targetRole: role + suffix,
            targetPath: resolvedPath,
            relativePath: claim?.relativePath || path.relative(canonicalDataDir, resolvedPath).split(path.sep).join('/'),
            claimId: claim?.claimId || null,
            optional: true,
          };
        });
      const makeDatabaseInventory = ({ id, moduleType, targetRole, targetPath, sourceEntryName, bytes, moduleGuid = null, transformations = {} }) => {
        const claim = claimForPath(targetPath, targetRole, moduleGuid, moduleType);
        const relativePath = claim?.relativePath || path.relative(canonicalDataDir, targetPath).split(path.sep).join('/');
        return {
          id,
          moduleType,
          targetRole,
          targetPath,
          relativePath,
          claimId: claim?.claimId || null,
          sourceEntryName,
          byteLength: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
          transformations,
          sidecars: makeSidecarInventory(id, targetPath, targetRole, moduleGuid, moduleType),
        };
      };
      const databaseTargets = [
        makeDatabaseInventory({
          id: 'books',
          moduleType: 'books',
          targetRole: 'books-database',
          targetPath: resolvedBooksDbPath,
          sourceEntryName: booksArchiveEntryName,
          bytes: dbBytes,
          moduleGuid: booksClaim?.moduleGuid || null,
          transformations: {
            identityRebind: operation === 'restore_as_new',
            invalidateSessions: true,
            invalidateApiTokens: true,
            invalidateExternalIntegrations: true,
          },
        }),
        makeDatabaseInventory({
          id: 'erp',
          moduleType: 'erp',
          targetRole: 'erp-database',
          targetPath: resolvedErpDbPath,
          sourceEntryName: 'erp/erp.db',
          bytes: erpDbBytes,
          transformations: { identityRebind: operation === 'restore_as_new' },
        }),
        ...appTargets.map((target) => {
          const entry = appDbEntries.find((candidate) => candidate.appDir === target.appDir);
          if (!entry) throw new LedgerError('A restore plan module target has no matching archive payload.', 409);
          return makeDatabaseInventory({
            id: 'module-' + target.moduleType + '-' + target.appDir,
            moduleType: target.moduleType,
            targetRole: target.targetRole,
            targetPath: target.destPath,
            sourceEntryName: 'apps/' + target.appDir + '.db',
            bytes: entry.data,
            moduleGuid: target.moduleGuid,
            transformations: { identityRebind: operation === 'restore_as_new' },
          });
        }),
      ];
      const attachmentInventory = {
        rootPath: resolvedAttachmentsDir,
        relativeRoot: attachmentRootRelative,
        files: attachmentFiles.map((attachment) => ({
          relativePath: attachment.relPath,
          targetPath: catalogStoragePath(attachmentRootRelative + '/' + attachment.relPath, 'Restored attachment path'),
          sourceEntryName: 'attachments/' + attachment.relPath,
          byteLength: attachment.data.length,
          sha256: crypto.createHash('sha256').update(attachment.data).digest('hex'),
        })),
      };
      const claimInventory = targetClaims ? [...targetClaims] : [];
      const recoveryDestinations = [];
      if (operation === 'overwrite_same_tenant') {
        for (const claim of claimInventory) {
          if (['system-directory', 'attachments-directory', 'erp-directory'].includes(claim.targetRole)) continue;
          const recoveryName = crypto.createHash('sha256').update(String(claim.claimId)).digest('hex');
          recoveryDestinations.push({
            kind: 'file',
            claimId: claim.claimId,
            targetPath: claim.absolutePath,
            recoveryPath: path.join(recoveryRootPath, 'claims', recoveryName),
            optional: true,
          });
        }
        recoveryDestinations.push({
          kind: 'directory',
          targetPath: resolvedAttachmentsDir,
          recoveryPath: path.join(recoveryRootPath, 'attachments'),
          optional: true,
        });
        recoveryDestinations.push({
          kind: 'metadata',
          targetPath: 'catalog-system:' + String(targetSystemId || ''),
          recoveryPath: path.join(recoveryRootPath, 'catalog-system-metadata.json'),
          optional: false,
        });
        if (preRestoreBackupPath) {
          recoveryDestinations.push({
            kind: 'legacy-books-safety-copy',
            targetPath: resolvedBooksDbPath,
            recoveryPath: preRestoreBackupPath,
            optional: true,
          });
        }
      }
      const directoryTargets = claimInventory
        .filter((claim) => ['system-directory', 'attachments-directory', 'erp-directory'].includes(claim.targetRole))
        .map((claim) => ({ targetRole: claim.targetRole, targetPath: claim.absolutePath, relativePath: claim.relativePath, claimId: claim.claimId }));
      for (const claim of claimInventory.filter((item) => String(item.targetRole).startsWith('module-database'))) {
        const relativeDirectory = path.posix.dirname(claim.relativePath);
        const targetPath = catalogStoragePath(relativeDirectory, 'Module storage directory');
        if (!directoryTargets.some((item) => item.targetPath === targetPath)) {
          directoryTargets.push({ targetRole: 'module-directory', targetPath, relativePath: relativeDirectory, claimId: null });
        }
      }
      for (const target of appTargets) {
        if (!directoryTargets.some((item) => item.targetPath === target.destDir)) {
          directoryTargets.push({ targetRole: 'module-directory', targetPath: target.destDir, relativePath: path.relative(canonicalDataDir, target.destDir).split(path.sep).join('/'), claimId: null });
        }
      }
      const recoveryDestinationsForTrust = recoveryDestinations.map((item) => item.recoveryPath);
      const optionalTrustTargets = [...new Set([
        ...booksSidecars,
        ...(preRestoreBackupPath ? [preRestoreBackupPath] : []),
        resolvedAttachmentsDir,
        ...(resolvedErpDbPath ? [path.dirname(resolvedErpDbPath), ...erpSidecars] : []),
        ...appTargets.flatMap((target) => [target.destPath, ...target.sidecars, target.destDir]),
        ...directoryTargets.filter((target) => target.targetRole === 'module-directory').map((target) => target.targetPath),
        ...claimInventory
          .filter((claim) => !['system-directory', 'books-database', 'erp-database'].includes(claim.targetRole))
          .map((claim) => claim.absolutePath),
        ...(recoveryRootPath ? [recoveryRootPath] : []),
        ...recoveryDestinationsForTrust,
        ...(operation === 'restore_as_new' ? [
          resolvedBooksDbPath,
          ...(resolvedErpDbPath ? [resolvedErpDbPath] : []),
          ...claimInventory
            .filter((claim) => ['system-directory', 'books-database', 'erp-database'].includes(claim.targetRole))
            .map((claim) => claim.absolutePath),
        ] : []),
      ])];
      // Restore may need to recreate absent apps/, erps/ or recovery subdirectories.
      // Include each absent ancestor as an explicit optional trust target so its
      // absence is recorded and revalidated rather than silently inferred.
      // Seed the ancestor set with existing optional targets so an absent
      // ancestor that is already a planned optional leaf is not inserted twice.
      const optionalRestoreAncestors = new Set();
      for (const optionalTarget of optionalTrustTargets) {
        const relative = path.relative(canonicalDataDir, optionalTarget);
        const root = relative.split(path.sep)[0];
        if (!['apps', 'erps', 'backups'].includes(root)) continue;
        let ancestor = path.dirname(optionalTarget);
        while (ancestor !== canonicalDataDir) {
          if (root === 'backups' && ancestor === backupsDir) break;
          if (!catalogPathExists(ancestor) && !optionalTrustTargets.includes(ancestor)) {
            optionalRestoreAncestors.add(ancestor);
          }
          ancestor = path.dirname(ancestor);
        }
      }
      optionalTrustTargets.push(...optionalRestoreAncestors);
      const trustTargets = [...new Set([
        resolvedBooksDbPath,
        ...booksSidecars,
        ...(preRestoreBackupPath ? [preRestoreBackupPath] : []),
        resolvedAttachmentsDir,
        ...(resolvedErpDbPath ? [resolvedErpDbPath, ...erpSidecars] : []),
        ...appTargets.flatMap((target) => [target.destPath, ...target.sidecars, target.destDir]),
        ...directoryTargets.map((target) => target.targetPath),
        ...claimInventory.map((claim) => claim.absolutePath),
        ...(recoveryRootPath ? [recoveryRootPath] : []),
        ...recoveryDestinationsForTrust,
        ...optionalRestoreAncestors,
      ])];
      const recovery = {
        rootPath: recoveryRootPath,
        destinations: recoveryDestinations,
      };
      const immutablePlan = createImmutableRestorePlan({
        version: 1,
        operation,
        operationId,
        source: {
          archiveSha256,
          erpGuid: String(sourceErpGuid || '').toLowerCase(),
          moduleGuidsByType: Object.fromEntries(sourceModuleGuidByType),
          archiveFormat: manifest?.format || '',
          identitySnapshotVersion: Number(manifest?.identitySnapshotVersion || 0),
          databaseSchemaVersions: manifest?.databases || {},
          includedAppDbs: [...includedAppDbs],
          enabledModules: [...restoreEnabledModules],
          exportedAt: manifest?.exportedAt || null,
        },
        target: {
          systemId: targetSystemId,
          slug: targetSlug,
          erpGuid: String(targetErpGuid || '').toLowerCase(),
          generationId: targetGenerationId || null,
          moduleGuidsByType: Object.fromEntries(claimInventory
            .filter((claim) => claim.moduleType && ['books-database', 'module-database'].includes(claim.targetRole))
            .map((claim) => [claim.moduleType, claim.moduleGuid])),
        },
        targetIdentity: {
          systemId: targetSystemId,
          slug: targetSlug,
          erpGuid: targetErpGuid,
        },
        databases: databaseTargets,
        attachments: attachmentInventory,
        metadata: {
          sourceLedger: validatedLedgerMeta,
          sourceManifestSystem: manifest?.system || {},
          before: metadataBefore,
          target: metadataTarget,
          recoveryPath: recoveryRootPath ? path.join(recoveryRootPath, 'catalog-system-metadata.json') : null,
        },
        recovery,
        recoveryDestinations,
        rollbackTargets,
        claimInventory,
        targetClaims: claimInventory,
        directoryTargets,
        booksDbPath: resolvedBooksDbPath,
        booksSidecars,
        preRestoreBackupPath,
        attachmentsDir: resolvedAttachmentsDir,
        attachmentPaths,
        erpDbPath: resolvedErpDbPath,
        erpSidecars,
        appTargets,
        trustTargets,
        optionalTrustTargets,
      });
      return immutablePlan;
    };

    const buildRestoreTrustTargets = (plan) => plan.trustTargets;

    const prepareRestoreStage = ({
      plan,
      booksIdentity,
      erpIdentity,
      moduleIdentity,
      ledgerName = null,
      bootstrapCredentials = null,
    }) => {
      const stageParent = catalogStoragePath('restore-staging', 'Restore staging parent');
      const stageRoot = catalogStoragePath(
        'restore-staging/' + plan.operationId,
        'Operation-owned restore staging root'
      );
      let stageRootCreated = false;
      const auditStageTargets = (targets, optionalTargets = []) => {
        const manifest = options.storageTrustAuditor?.auditTargets
          ? options.storageTrustAuditor.auditTargets(targets, { optionalTargets })
          : null;
        if (options.requireStorageTrust === true
          && !hasCompleteStorageTrustManifest(targets, optionalTargets, manifest)) {
          throw new LedgerError('The restore staging paths are not covered by a complete Catalog storage trust manifest.', 409, 'RESTORE_STAGE_UNTRUSTED');
        }
        return manifest;
      };
      const cleanup = () => {
        if (!stageRootCreated) return;
        const inspectOwnedTree = (target, expectedType = null) => {
          const stat = fs.lstatSync(target);
          const isDirectory = stat.isDirectory();
          if (stat.isSymbolicLink()
            || (expectedType === 'directory' && !isDirectory)
            || (expectedType === 'file' && !stat.isFile())
            || (typeof process.getuid === 'function' && stat.uid !== process.getuid())
            || (stat.mode & 0o777) !== (isDirectory ? 0o700 : 0o600)) {
            throw new LedgerError('The operation-owned restore staging tree changed ownership, type or private mode; refusing cleanup.', 409, 'RESTORE_STAGE_CLEANUP_UNTRUSTED');
          }
          if (isDirectory) {
            for (const name of fs.readdirSync(target)) inspectOwnedTree(path.join(target, name));
          } else if (!stat.isFile()) {
            throw new LedgerError('The operation-owned restore staging tree contains an unsupported filesystem object.', 409, 'RESTORE_STAGE_CLEANUP_UNTRUSTED');
          }
        };
        inspectOwnedTree(stageRoot, 'directory');
        fs.rmSync(stageRoot, { recursive: true, force: false });
        stageRootCreated = false;
      };

      try {
        // A prior operation's directory is never adopted, even if it appears
        // private and has the expected operation-derived name.
        auditStageTargets([stageParent, stageRoot], [stageParent, stageRoot]);
        if (catalogPathExists(stageParent)) {
          const parentStat = fs.lstatSync(stageParent);
          if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
            throw new LedgerError('The Catalog restore staging parent is not a real directory.', 409, 'RESTORE_STAGE_PARENT_UNSAFE');
          }
        } else {
          fs.mkdirSync(stageParent, { mode: 0o700 });
        }
        auditStageTargets([stageParent]);
        fs.mkdirSync(stageRoot, { mode: 0o700 });
        stageRootCreated = true;
        auditStageTargets([stageParent, stageRoot]);

        const stagePlan = createRestoreStagePlan(plan, {
          dataDir: canonicalDataDir,
          stageRoot,
        });
        writeRestoreStagePayloads(stagePlan, {
          booksDbBytes: dbBytes,
          erpDbBytes,
          appDbEntries,
          attachmentFiles,
          onFileWritten: ({ path: stagedPath, label, fileCount }) => {
            options.restoreFaultInjector?.('after_stage_file_write', Object.freeze({
              operationId: plan.operationId,
              stageRoot,
              stagedPath,
              label,
              fileCount,
            }));
          },
        });

        // Migrations and restore-specific credential disposition operate only
        // on the private staged Books database, never on the final target.
        const stagedBooks = createDatabase(stagePlan.booksDbPath, {
          attachmentsDir: stagePlan.attachmentsDir,
          writeSetupTokenFile: false,
          skipEnvInitialAdmin: true,
        });
        try {
          const row = stagedBooks.prepare(
            'SELECT id, name, currency, fiscal_year_start AS fiscalYearStart, ' +
            'fiscal_year_end AS fiscalYearEnd, accounting_method AS accountingMethod, description ' +
            'FROM ledgers ORDER BY id ASC LIMIT 1'
          ).get();
          if (!row) {
            throw new LedgerError('Staged Books database does not contain a valid Entry bookkeeping ledger.', 400);
          }
          validatedLedgerMeta = row;
          if (ledgerName !== null || bootstrapCredentials) {
            stagedBooks.exec('BEGIN IMMEDIATE;');
            try {
              if (ledgerName !== null) {
                stagedBooks.prepare('UPDATE ledgers SET name = ? WHERE id = 1').run(ledgerName);
              }
              if (bootstrapCredentials) {
                applyFreshBootstrapCredentialDisposition(stagedBooks, bootstrapCredentials);
              }
              stagedBooks.exec('COMMIT;');
            } catch (error) {
              stagedBooks.exec('ROLLBACK;');
              throw error;
            }
          }
        } finally {
          stagedBooks.close();
        }
        // Books migrations may create an automatic pre-migration snapshot.
        // It is an invocation-created temporary artifact, not part of the
        // publishable restore inventory, so validate and remove it here.
        const stagedBooksDirectory = path.dirname(stagePlan.booksDbPath);
        const stagedBooksPrefix = path.basename(stagePlan.booksDbPath) + '.pre-v';
        for (const name of fs.readdirSync(stagedBooksDirectory)) {
          if (!name.startsWith(stagedBooksPrefix) || !name.endsWith('.bak')) continue;
          const migrationBackup = path.join(stagedBooksDirectory, name);
          const backupStat = fs.lstatSync(migrationBackup);
          if (backupStat.isSymbolicLink() || !backupStat.isFile()
            || (typeof process.getuid === 'function' && backupStat.uid !== process.getuid())
            || (backupStat.mode & 0o777) !== 0o600) {
            throw new LedgerError('A staged Books migration backup is not an invocation-owned private regular file.', 409, 'RESTORE_STAGE_MIGRATION_BACKUP_UNSAFE');
          }
          fs.unlinkSync(migrationBackup);
        }

        transformSqliteIdentityFile(stagePlan.booksDbPath, booksIdentity);
        if (erpDbBytes !== null && stagePlan.erpDbPath) {
          transformSqliteIdentityFile(stagePlan.erpDbPath, erpIdentity);
        }
        for (const entry of appDbEntries) {
          const moduleType = sourceModuleForAppDir(entry.appDir);
          const target = stagePlan.appTargets.find((item) => item.appDir === entry.appDir);
          if (!target) {
            throw new LedgerError('A satellite payload has no corresponding immutable staging target.', 409, 'RESTORE_STAGE_TARGET_MISSING');
          }
          transformSqliteIdentityFile(target.destPath, moduleIdentity(entry, moduleType));
        }

        const stageManifest = auditStageTargets(
          stagePlan.trustTargets,
          stagePlan.optionalTrustTargets
        );
        const inventory = verifyRestoreStageInventory(stagePlan, {
          verifyDatabase: ({ path: databasePath, targetRole }) => {
            const database = targetRole === 'erp-database'
              ? openErpDatabase(databasePath, { erpGuid: plan.targetIdentity.erpGuid })
              : new DatabaseSync(databasePath);
            try {
              const integrity = database.prepare('PRAGMA integrity_check').get();
              const integrityResult = String(integrity?.integrity_check || '').toLowerCase();
              if (integrityResult !== 'ok') {
                throw new LedgerError(
                  `Staged ${targetRole} failed SQLite integrity_check: ${integrityResult || 'no result'}.`,
                  409,
                  'RESTORE_STAGE_DATABASE_INTEGRITY_FAILED'
                );
              }
              if (targetRole === 'books-database'
                && !database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'ledgers'").get()) {
                throw new LedgerError('Staged Books database is missing its required ledgers table.', 409, 'RESTORE_STAGE_BOOKS_SCHEMA_INVALID');
              }
              // Books uses monotonic PRAGMA user_version migrations. ERP's
              // v1 contract is idempotent schema initialisation (no migration
              // ledger/user_version), and openErpDatabase above validates its
              // tenant identity and required metadata structure.
              const expectedSchemaVersion = targetRole === 'books-database'
                ? MODULE_MANIFESTS.books.dbSchemaVersion
                : null;
              if (expectedSchemaVersion) {
                const actualSchemaVersion = getSchemaVersion(database);
                if (actualSchemaVersion < expectedSchemaVersion) {
                  throw new LedgerError(
                    `Staged ${targetRole} schema version v${actualSchemaVersion} is below the required v${expectedSchemaVersion}.`,
                    409,
                    'RESTORE_STAGE_DATABASE_SCHEMA_TOO_OLD'
                  );
                }
              }
              return true;
            } finally {
              database.close();
            }
          },
        });
        // The existing publication routines receive bytes only after the
        // exact staged inventory and database checks have succeeded.
        dbBytes = fs.readFileSync(stagePlan.booksDbPath);
        if (erpDbBytes !== null && stagePlan.erpDbPath) {
          erpDbBytes = fs.readFileSync(stagePlan.erpDbPath);
        }
        for (const entry of appDbEntries) {
          const target = stagePlan.appTargets.find((item) => item.appDir === entry.appDir);
          entry.data = fs.readFileSync(target.destPath);
        }
        for (let index = 0; index < attachmentFiles.length; index += 1) {
          attachmentFiles[index].data = fs.readFileSync(stagePlan.attachmentPaths[index]);
        }
        return Object.freeze({ stageRoot, stagePlan, inventory, stageManifest, cleanup });
      } catch (error) {
        try { cleanup(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Restore staging failed and its private workspace could not be safely removed.');
        }
        throw error;
      }
    };


    const ensureRestoreDirectory = (target, verifiedDirectories, createdDirectories, fencedMutation = null) => {
      const relative = path.relative(canonicalDataDir, target);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new LedgerError('Restore directory is outside the canonical Catalog DATA_DIR.', 409);
      }
      let current = canonicalDataDir;
      for (const component of relative.split(path.sep).filter(Boolean)) {
        current = path.join(current, component);
        let stat = null;
        try {
          stat = fs.lstatSync(current);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (stat) {
          if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new LedgerError('A restore directory changed filesystem type: ' + current, 409);
          }
          if (verifiedDirectories instanceof Set
            && !verifiedDirectories.has(current)
            && !createdDirectories.includes(current)) {
            throw new LedgerError('A restore directory was not present in the preflight manifest or created by this operation: ' + current, 409);
          }
          continue;
        }
        // Create one component at a time. This also recreates intentionally
        // removed restore-overwrite directories without recursive adoption.
        const createDirectory = () => fs.mkdirSync(current, { mode: 0o700 });
        if (fencedMutation) fencedMutation(createDirectory);
        else createDirectory();
        createdDirectories.push(current);
        if (verifiedDirectories instanceof Set) verifiedDirectories.add(current);
      }
    };

    const writeAttachments = (plan, {
      replaceExisting = true,
      verifiedDirectories = null,
      createdDirectories = [],
      createdFiles = [],
      fencedMutation = null,
    } = {}) => {
      const mutate = (callback) => fencedMutation ? fencedMutation(callback) : callback();
      if (replaceExisting && catalogPathExists(plan.attachmentsDir)) {
        const attachmentsStat = fs.lstatSync(plan.attachmentsDir);
        if (attachmentsStat.isSymbolicLink() || !attachmentsStat.isDirectory()) {
          throw new LedgerError('Restore attachment destination changed to an unsafe filesystem object.', 409);
        }
        mutate(() => fs.rmSync(plan.attachmentsDir, { recursive: true, force: true }));
      }
      ensureRestoreDirectory(plan.attachmentsDir, verifiedDirectories, createdDirectories, fencedMutation);
      for (let index = 0; index < attachmentFiles.length; index += 1) {
        const dest = plan.attachmentPaths[index];
        ensureRestoreDirectory(path.dirname(dest), verifiedDirectories, createdDirectories, fencedMutation);
        if (replaceExisting && catalogPathExists(dest)) {
          const destinationStat = fs.lstatSync(dest);
          if (destinationStat.isSymbolicLink() || !destinationStat.isFile()) {
            throw new LedgerError('Restore attachment file destination changed to an unsafe filesystem object: ' + dest, 409);
          }
          mutate(() => fs.writeFileSync(dest, attachmentFiles[index].data));
        } else {
          mutate(() => fs.writeFileSync(dest, attachmentFiles[index].data, { flag: 'wx' }));
          createdFiles.push(dest);
        }
      }
    };

    const writeErpAndAppDbs = (plan, {
      replaceExisting = true,
      verifiedDirectories = null,
      createdDirectories = [],
      createdFiles = [],
      fencedMutation = null,
      notify = true,
    } = {}) => {
      const mutate = (callback) => fencedMutation ? fencedMutation(callback) : callback();
      if (notify) {
        if (fencedMutation) fencedMutation(() => notifySystemDeleted(plan.targetIdentity.slug));
        else notifySystemDeleted(plan.targetIdentity.slug);
      }
      if (!replaceExisting) {
        const generation = assertProvisioningReservation(provisioningReservation);
        if (erpDbBytes && plan.erpDbPath) {
          assertReservedDatabaseTargets(
            generation, 'erp-database', provisioningReservation.erpDbFilename
          );
          ensureRestoreDirectory(path.dirname(plan.erpDbPath), verifiedDirectories, createdDirectories, fencedMutation);
          mutate(() => fs.writeFileSync(plan.erpDbPath, erpDbBytes, { flag: 'wx' }));
          createdFiles.push(plan.erpDbPath);
        }
        const groupedModules = new Map();
        for (const target of plan.appTargets) {
          const moduleType = target.appDir === 'leases' || target.appDir === 'leasing'
            ? 'leases'
            : target.appDir;
          const group = groupedModules.get(moduleType) || [];
          group.push(target);
          groupedModules.set(moduleType, group);
        }
        for (const [moduleType, targets] of groupedModules) {
          const moduleGuid = provisioningReservation.moduleGuidsByType[moduleType];
          if (!moduleGuid) {
            throw new LedgerError(`The backup contains an unreserved ${moduleType} module database.`, 409);
          }
          if (moduleType !== 'leases' && targets.length > 1) {
            throw new LedgerError(`The backup contains duplicate ${moduleType} module databases.`, 400);
          }
          const canonicalDir = moduleType === 'leases' ? 'leasing' : moduleType;
          const canonicalTarget = targets.find((target) => target.appDir === canonicalDir) || targets[0];
          const canonicalRelative = `apps/${canonicalDir}/${plan.targetIdentity.slug}.db`;
          assertReservedDatabaseTargets(
            generation, 'module-database', canonicalRelative, moduleGuid, moduleType
          );
          const canonicalDest = catalogDatabasePath(canonicalRelative, 'Reserved restored module database path');
          ensureRestoreDirectory(path.dirname(canonicalDest), verifiedDirectories, createdDirectories, fencedMutation);
          const canonicalData = appDbEntries.find((entry) => entry.appDir === canonicalTarget.appDir)?.data;
          if (!Buffer.isBuffer(canonicalData)) {
            throw new LedgerError('A restored module has no staged payload bytes.', 409);
          }
          mutate(() => fs.writeFileSync(canonicalDest, canonicalData, { flag: 'wx' }));
          createdFiles.push(canonicalDest);
          if (moduleType === 'leases' && targets.length > 1) {
            const aliasTarget = targets.find((target) => target.appDir === 'leases');
            const aliasRelative = `apps/leases/${plan.targetIdentity.slug}.db`;
            assertReservedDatabaseTargets(
              generation, 'module-database-legacy-alias', aliasRelative, moduleGuid, moduleType
            );
            ensureRestoreDirectory(path.dirname(aliasTarget.destPath), verifiedDirectories, createdDirectories, fencedMutation);
            const aliasData = appDbEntries.find((entry) => entry.appDir === aliasTarget.appDir)?.data;
            if (!Buffer.isBuffer(aliasData)) {
              throw new LedgerError('A restored legacy module alias has no staged payload bytes.', 409);
            }
            mutate(() => fs.writeFileSync(aliasTarget.destPath, aliasData, { flag: 'wx' }));
            createdFiles.push(aliasTarget.destPath);
          }
        }
        return;
      }

      if (erpDbBytes && plan.erpDbPath) {
        ensureRestoreDirectory(path.dirname(plan.erpDbPath), verifiedDirectories, createdDirectories, fencedMutation);
        for (const sidecar of plan.erpSidecars) {
          if (!catalogPathExists(sidecar)) continue;
          const stat = fs.lstatSync(sidecar);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new LedgerError('ERP restore sidecar changed to an unsafe filesystem object: ' + sidecar, 409);
          }
          mutate(() => fs.rmSync(sidecar, { force: true }));
        }
        if (catalogPathExists(plan.erpDbPath)) {
          const stat = fs.lstatSync(plan.erpDbPath);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new LedgerError('ERP restore destination changed to an unsafe filesystem object.', 409);
          }
          mutate(() => fs.writeFileSync(plan.erpDbPath, erpDbBytes));
        } else {
          mutate(() => fs.writeFileSync(plan.erpDbPath, erpDbBytes, { flag: 'wx' }));
        }
      }
      for (const target of plan.appTargets) {
        ensureRestoreDirectory(target.destDir, verifiedDirectories, createdDirectories, fencedMutation);
        for (const sidecar of target.sidecars) {
          if (!catalogPathExists(sidecar)) continue;
          const stat = fs.lstatSync(sidecar);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new LedgerError('Satellite restore sidecar changed to an unsafe filesystem object: ' + sidecar, 409);
          }
          mutate(() => fs.rmSync(sidecar, { force: true }));
        }
        const modulePayload = appDbEntries.find((entry) => entry.appDir === target.appDir)?.data;
        if (!Buffer.isBuffer(modulePayload)) {
          throw new LedgerError('A restore module target has no staged payload bytes.', 409);
        }
        if (catalogPathExists(target.destPath)) {
          const stat = fs.lstatSync(target.destPath);
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new LedgerError('Satellite restore destination changed to an unsafe filesystem object: ' + target.destPath, 409);
          }
          mutate(() => fs.writeFileSync(target.destPath, modulePayload));
        } else {
          mutate(() => fs.writeFileSync(target.destPath, modulePayload, { flag: 'wx' }));
        }
      }
    };

    // Mode A: Overwrite an existing system (with automatic .pre-restore.bak safety copy)
    if (overwriteSystemId !== null && overwriteSystemId !== undefined && String(overwriteSystemId) !== '') {
      const target = getSystemById(overwriteSystemId);
      if (!target) {
        throw new LedgerError('Target bookkeeping system to overwrite was not found.', 404);
      }
      if (target.isArchived) {
        throw new LedgerError('Same-tenant overwrite is permitted only for an ACTIVE Catalog identity.', 409, 'RESTORE_TARGET_NOT_ACTIVE');
      }
      let registryErpIdentity;
      let registryModuleIdentities;
      try {
        registryErpIdentity = catalogDb.prepare(
          'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
        ).get(target.erpGuid);
        registryModuleIdentities = catalogDb.prepare(
          'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
        ).all(target.erpGuid);
      } catch {
        throw new LedgerError('The permanent Catalog identity registry is unavailable; same-tenant restore is blocked.', 409, 'RESTORE_IDENTITY_REGISTRY_UNAVAILABLE');
      }
      if (registryErpIdentity?.lifecycle_state !== 'ACTIVE' ||
          !Array.isArray(registryModuleIdentities) ||
          registryModuleIdentities.length !== ERP_MODULE_TYPES.length ||
          registryModuleIdentities.some((row) => row.lifecycle_state !== 'ACTIVE')) {
        throw new LedgerError('Same-tenant overwrite requires a complete ACTIVE ERP and module identity registry.', 409, 'RESTORE_TARGET_NOT_ACTIVE');
      }
      const registryModuleGuidByType = new Map(
        registryModuleIdentities.map((row) => [String(row.module_type).toLowerCase(), String(row.module_guid).toLowerCase()])
      );
      if (registryModuleGuidByType.size !== ERP_MODULE_TYPES.length ||
          ERP_MODULE_TYPES.some((moduleType) =>
            !registryModuleGuidByType.has(moduleType) ||
            registryModuleGuidByType.get(moduleType) !== String((target.modules || []).find((module) => module.moduleType === moduleType)?.moduleGuid || '').toLowerCase()
          )) {
        throw new LedgerError('The ACTIVE Catalog identity registry does not match the target system module map.', 409, 'RESTORE_TARGET_IDENTITY_MAP_INVALID');
      }
      const activeTargetGeneration = readSystemPathGeneration(target, {
        required: true,
        allowedStates: ['active'],
      });
      // Inspect the persisted Books currency binding without opening a
      // tenant context. Context construction may migrate/write the database
      // and requires the attachments directory to exist; restore-overwrite
      // must be able to recover a missing attachment tree and must leave the
      // target database byte-for-byte untouched until publication.
      const { dbPath: targetBooksDbPath } = getSystemPaths(target);
      let targetBooksDb = null;
      let targetCurrencyAnchor;
      try {
        targetBooksDb = new DatabaseSync(targetBooksDbPath, { readOnly: true });
        targetCurrencyAnchor = assertCatalogBooksCurrencyBinding(
          targetBooksDb,
          target,
          activeTargetGeneration
        );
      } finally {
        targetBooksDb?.close();
      }
      // Currency mismatch is reported here. Tenant identity mismatch is
      // checked below against the complete ERP/module identity tuple so the
      // established RESTORE_IDENTITY_MISMATCH result remains authoritative.
      if (validatedCurrencyAnchor.currency !== targetCurrencyAnchor.currency) {
        throw new LedgerError(
          'Same-tenant restore cannot replace the target Bookkeeping System functional currency.',
          409,
          'RESTORE_FUNCTIONAL_CURRENCY_MISMATCH'
        );
      }
      // Validate the complete target generation before constructing any
      // overwrite path. Every actual destination is then resolved from these
      // immutable claims, not from archive paths or mutable row fields.
      const targetGenerationPlan = buildSystemCleanupPlan(target);
      const booksClaim = targetGenerationPlan.targetClaims.find((claim) => claim.targetRole === 'books-database');
      const attachmentsClaim = targetGenerationPlan.targetClaims.find((claim) => claim.targetRole === 'attachments-directory');
      const erpClaim = targetGenerationPlan.targetClaims.find((claim) => claim.targetRole === 'erp-database');
      const dbPath = booksClaim.absolutePath;
      const attachmentsDir = attachmentsClaim.absolutePath;
      const erpDbPath = erpClaim.absolutePath;
      const bakPath = catalogPathExists(dbPath)
        ? catalogStoragePath(
            booksClaim.relativePath + '.pre-restore-' + Date.now() + '.bak',
            'Pre-restore backup path'
          )
        : null;
      const restorePlan = buildRestoreFilePlan({
        targetSystemId: target.id,
        targetSlug: target.slug,
        targetErpGuid: targetGenerationPlan.erpGuid,
        booksDbPath: dbPath,
        attachmentsDir,
        attachmentsDirname: target.attachmentsDirname,
        targetErpDbPath: erpDbPath,
        targetClaims: targetGenerationPlan.targetClaims,
        targetGenerationId: targetGenerationPlan.generationId,
        preRestoreBackupPath: bakPath,
        operation: requestedOperation,
        operationId: restoreOperationId,
        sourceModuleGuidByType,
        metadataBefore: {
          systemId: target.id,
          generationId: targetGenerationPlan.generationId,
          erpGuid: target.erpGuid,
          slug: target.slug,
          name: target.name,
          currency: target.currency,
          accountingMethod: target.accountingMethod,
          fiscalYearStart: target.fiscalYearStart,
          fiscalYearEnd: target.fiscalYearEnd,
          description: target.description,
          isArchived: target.isArchived === true,
          isTutorial: target.isTutorial === true,
          environment: target.environment,
          pipelineId: target.pipelineId,
        },
        metadataTarget: {
          systemId: target.id,
          generationId: targetGenerationPlan.generationId,
          name: target.name,
          currency: validatedLedgerMeta.currency || target.currency,
          accountingMethod: validatedLedgerMeta.accountingMethod || target.accountingMethod,
          fiscalYearStart: validatedLedgerMeta.fiscalYearStart || target.fiscalYearStart,
          fiscalYearEnd: validatedLedgerMeta.fiscalYearEnd || target.fiscalYearEnd,
          description: validatedLedgerMeta.description || target.description,
          isArchived: false,
          isTutorial: target.isTutorial === true,
          enabledModules: [...(target.enabledModules || [])],
        },
        recoveryRootPath: catalogStoragePath(`backups/restore-recovery/${restoreOperationId}`, 'Restore recovery root'),
      });
      restorePipelineDebug('restore:after-stage');

      // Initial trust preflight is read-only. The generation mutation claim is
      // acquired before context close, final revalidation and every write.
      const restoreTrustTargets = buildRestoreTrustTargets(restorePlan);
      const trustManifest = options.storageTrustAuditor?.auditTargets
        ? options.storageTrustAuditor.auditTargets(restoreTrustTargets, { optionalTargets: restorePlan.optionalTrustTargets })
        : null;
      if (options.requireStorageTrust === true
        && !hasCompleteStorageTrustManifest(restoreTrustTargets, restorePlan.optionalTrustTargets, trustManifest)) {
        throw new Error('A complete immutable Catalog storage trust manifest is required for restore-overwrite.');
      }
      if (restorePlan.preRestoreBackupPath && catalogPathExists(restorePlan.preRestoreBackupPath)) {
        throw new LedgerError('Pre-restore backup destination already exists; refusing to overwrite: ' + restorePlan.preRestoreBackupPath, 409);
      }

      const targetModuleRows = target.modules || [];
      targetModuleGuidByType = new Map();
      for (const module of targetModuleRows) {
        const moduleType = String(module?.moduleType || '').trim().toLowerCase();
        const moduleGuid = String(module?.moduleGuid || '').trim().toLowerCase();
        if (!ERP_MODULE_TYPES.includes(moduleType) || targetModuleGuidByType.has(moduleType) ||
            !ERP_GUID_PATTERN.test(moduleGuid)) {
          throw new LedgerError('The ACTIVE target has an incomplete or ambiguous module identity map.', 409, 'RESTORE_TARGET_IDENTITY_MAP_INVALID');
        }
        targetModuleGuidByType.set(moduleType, moduleGuid);
      }
      if (targetModuleGuidByType.size !== ERP_MODULE_TYPES.length ||
          activeTargetGeneration.generationId !== targetGenerationPlan.generationId ||
          sourceErpGuid !== String(targetGenerationPlan.erpGuid).toLowerCase() ||
          ERP_MODULE_TYPES.some((moduleType) =>
            sourceModuleGuidByType.get(moduleType) !== targetModuleGuidByType.get(moduleType)
          )) {
        throw new LedgerError('The backup identity does not match the ACTIVE target Catalog identity; overwrite is blocked.', 409, 'RESTORE_IDENTITY_MISMATCH');
      }

      // Stage, migrate, transform and verify every payload before acquiring
      // the publication claim or closing the active target context.
      restorePipelineDebug('restore:before-stage', { booksBytes: dbBytes.length, erpBytes: erpDbBytes?.length || 0, attachmentCount: attachmentFiles.length, attachmentBytes: attachmentFiles.reduce((sum, item) => sum + item.data.length, 0), appDbCount: appDbEntries.length });
      const restoreStage = prepareRestoreStage({
        plan: restorePlan,
        booksIdentity: {
          expectedErpGuid: sourceErpGuid,
          targetErpGuid: targetGenerationPlan.erpGuid,
          expectedModuleGuid: sourceModuleGuidByType.get('books'),
          targetModuleGuid: targetModuleGuidByType.get('books'),
          rebind: false,
          label: 'Books',
          invalidateSessions: true,
          invalidateApiTokens: true,
          invalidateExternalIntegrations: true,
        },
        erpIdentity: {
          expectedErpGuid: targetGenerationPlan.erpGuid,
          targetErpGuid: targetGenerationPlan.erpGuid,
          rebind: false,
          label: 'ERP',
        },
        moduleIdentity: (entry, moduleType) => ({
          expectedErpGuid: sourceErpGuid,
          targetErpGuid: sourceErpGuid,
          expectedModuleGuid: sourceModuleGuidByType.get(moduleType),
          targetModuleGuid: targetModuleGuidByType.get(moduleType),
          rebind: false,
          label: moduleType,
        }),
      });

      let mutationClaim;
      try {
        mutationClaim = pathReservations.acquireMutationClaim({
        generationId: targetGenerationPlan.generationId,
        erpGuid: targetGenerationPlan.erpGuid,
        ownerId: crypto.randomUUID(),
        mutationKind: 'restore_overwrite',
        });
      } catch (error) {
        restoreStage.cleanup();
        throw error;
      }
      let restoreMutationStarted = false;
      let recoverySnapshot = null;
      const fencedMutation = (mutation) => {
        restoreMutationStarted = true;
        return pathReservations.runFencedMutation(mutationClaim, mutation);
      };

      try {
        fencedMutation(() => closeSystemContext(restorePlan.targetIdentity.slug));
        fencedMutation(() => notifySystemDeleted(restorePlan.targetIdentity.slug, targetGenerationPlan.erpGuid));
        const refreshedRestoreManifest = options.storageTrustAuditor?.auditTargets
          ? options.storageTrustAuditor.auditTargets(restoreTrustTargets, {
            optionalTargets: restorePlan.optionalTrustTargets,
          })
          : null;
        if (options.requireStorageTrust === true
          && !hasCompleteStorageTrustManifest(restoreTrustTargets, restorePlan.optionalTrustTargets, refreshedRestoreManifest)) {
          throw new Error('Catalog restore destinations changed or became untrusted after closing the target context.');
        }
        // Capture and independently verify every pre-restore target object only
        // after the context is closed and the final trust audit succeeds, but
        // before the first database, sidecar or attachment target is changed.
        restorePipelineDebug('restore:before-recovery-snapshot', { destinationCount: restorePlan.recoveryDestinations.length });
        recoverySnapshot = createAndVerifyRestoreRecoverySnapshot({
          plan: restorePlan,
          metadata: restorePlan.metadata.before,
        });
        restorePipelineDebug('restore:after-recovery-snapshot', { recordCount: recoverySnapshot?.manifest?.records?.length });
        if (!recoverySnapshot || recoverySnapshot.manifestSha256.length !== 64) {
          throw new Error('The complete overwrite recovery snapshot was not verified.');
        }
        restoreOperationJournal.create({
          operationId: restorePlan.operationId,
          mode: 'overwrite_same_tenant',
          generationId: targetGenerationPlan.generationId,
          erpGuid: targetGenerationPlan.erpGuid,
          archiveSha256,
          plan: restorePlan,
          recoveryRoot: recoverySnapshot.rootPath,
          recoveryManifestSha256: recoverySnapshot.manifestSha256,
        });
        restoreOperationJournal.advance(restorePlan.operationId, 'publishing');
        const verifiedRestoreDirectories = refreshedRestoreManifest?.manifest
          ? new Set(refreshedRestoreManifest.manifest
            .filter((entry) => entry.objectType === 'directory')
            .map((entry) => entry.path))
          : null;
        const restoreCreatedDirectories = [];
        if (restorePlan.preRestoreBackupPath) {
          if (catalogPathExists(restorePlan.preRestoreBackupPath)) {
            throw new LedgerError('Pre-restore backup destination already exists; refusing to overwrite: ' + restorePlan.preRestoreBackupPath, 409);
          }
          fencedMutation(() => fs.copyFileSync(restorePlan.booksDbPath, restorePlan.preRestoreBackupPath, fs.constants.COPYFILE_EXCL));
        }
        for (const sidecar of restorePlan.booksSidecars) {
          if (!catalogPathExists(sidecar)) continue;
          const sidecarStat = fs.lstatSync(sidecar);
          if (sidecarStat.isSymbolicLink() || !sidecarStat.isFile()) {
            throw new LedgerError('Books restore sidecar changed to an unsafe filesystem object: ' + sidecar, 409);
          }
          fencedMutation(() => fs.rmSync(sidecar, { force: true }));
        }
        if (catalogPathExists(restorePlan.booksDbPath)) {
          const booksStat = fs.lstatSync(restorePlan.booksDbPath);
          if (booksStat.isSymbolicLink() || !booksStat.isFile()) {
            throw new LedgerError('Books restore destination changed to an unsafe filesystem object.', 409);
          }
          fencedMutation(() => fs.writeFileSync(restorePlan.booksDbPath, dbBytes));
        } else {
          fencedMutation(() => fs.writeFileSync(restorePlan.booksDbPath, dbBytes, { flag: 'wx' }));
        }
        restorePipelineDebug('restore:after-books-switch');
        options.restoreFaultInjector?.('after_books_database_switch', Object.freeze({
          operationId: restorePlan.operationId,
          generationId: targetGenerationPlan.generationId,
          erpGuid: targetGenerationPlan.erpGuid,
          slug: target.slug,
          attachmentsDir,
        }));
        restoreOperationJournal.advance(restorePlan.operationId, 'books_published');
        writeAttachments(restorePlan, {
          verifiedDirectories: verifiedRestoreDirectories,
          createdDirectories: restoreCreatedDirectories,
          fencedMutation,
        });
        restorePipelineDebug('restore:after-attachments-switch');
        options.restoreFaultInjector?.('after_attachments_switch', Object.freeze({
          operationId: restorePlan.operationId,
          generationId: targetGenerationPlan.generationId,
          erpGuid: targetGenerationPlan.erpGuid,
          slug: target.slug,
          attachmentsDir,
        }));
        restoreOperationJournal.advance(restorePlan.operationId, 'attachments_published');
        writeErpAndAppDbs(restorePlan, {
          verifiedDirectories: verifiedRestoreDirectories,
          createdDirectories: restoreCreatedDirectories,
          fencedMutation,
          notify: false,
        });
        options.restoreFaultInjector?.('after_database_switches', Object.freeze({
          operationId: restorePlan.operationId,
          generationId: targetGenerationPlan.generationId,
          erpGuid: targetGenerationPlan.erpGuid,
          slug: target.slug,
          attachmentsDir,
        }));
        restoreOperationJournal.advance(restorePlan.operationId, 'databases_published');
        restoreStage.cleanup();

        // Re-open under the current fencing token, then commit metadata and
        // audit only while this same owner still holds the generation claim.
        const updated = fencedMutation(() => {
          const ctx = getSystemContext(target.slug);
          const ledgerMeta = ctx.ledger.resolveLedger(1);
          catalogDb
            .prepare(
              `UPDATE systems
               SET currency = ?, accounting_method = ?, fiscal_year_start = ?, fiscal_year_end = ?,
                   description = ?, is_archived = 0
               WHERE id = ? AND path_generation_id = ?`
            )
            .run(
              ledgerMeta.currency || target.currency,
              ledgerMeta.accountingMethod || target.accountingMethod,
              ledgerMeta.fiscalYearStart || target.fiscalYearStart,
              ledgerMeta.fiscalYearEnd || target.fiscalYearEnd,
              ledgerMeta.description || target.description,
              target.id,
              targetGenerationPlan.generationId
            );
          const current = getSystemById(target.id);
          if (!current || current.pathGenerationId !== targetGenerationPlan.generationId) {
            throw new LedgerError('Restore-overwrite target generation changed before completion.', 409);
          }
          recordCatalogEvent(actorUsername, 'system.restore_overwrite', current.slug, current.name, {
            attachmentsRestored: attachmentFiles.length,
            erpRestored: Boolean(erpDbBytes),
            appDbsRestored: appDbEntries.map((a) => a.appDir),
            sourceName: manifest?.system?.name || validatedLedgerMeta.name,
          });
          return current;
        });

        options.restoreFaultInjector?.('before_restore_acknowledgement', Object.freeze({
          operationId: restorePlan.operationId,
          generationId: targetGenerationPlan.generationId,
          erpGuid: targetGenerationPlan.erpGuid,
          slug: target.slug,
          attachmentsDir,
        }));
        restoreOperationJournal.advance(restorePlan.operationId, 'verified');
        pathReservations.releaseMutationClaim(mutationClaim);
        restoreOperationJournal.advance(restorePlan.operationId, 'succeeded', { disposition: 'published_and_verified' });
        return {
          system: updated,
          attachmentsRestored: attachmentFiles.length,
          erpRestored: Boolean(erpDbBytes),
          appDbsRestored: appDbEntries.map((a) => a.appDir),
          mode: 'overwrite',
        };
      } catch (error) {
        try { restoreStage.cleanup(); } catch (cleanupError) {
          error = new AggregateError([error, cleanupError], 'Restore publication failed and its staging workspace could not be safely removed.');
        }
        if (restoreMutationStarted && recoverySnapshot) {
          try {
            const rollback = restoreRestoreRecoverySnapshot(recoverySnapshot, {
              mutate: (callback) => {
                options.restoreFaultInjector?.('during_rollback_mutation', Object.freeze({
                  operationId: restorePlan.operationId,
                  generationId: targetGenerationPlan.generationId,
                  erpGuid: targetGenerationPlan.erpGuid,
                  slug: target.slug,
                  attachmentsDir,
                }));
                return pathReservations.runFencedMutation(mutationClaim, callback);
              },
              restoreMetadata: (metadata) => {
                catalogDb.prepare(
                  `UPDATE systems
                   SET currency = ?, accounting_method = ?, fiscal_year_start = ?, fiscal_year_end = ?,
                       description = ?, is_archived = ?
                   WHERE id = ? AND path_generation_id = ?`
                ).run(
                  metadata.currency,
                  metadata.accountingMethod,
                  metadata.fiscalYearStart,
                  metadata.fiscalYearEnd,
                  metadata.description,
                  metadata.isArchived === true ? 1 : 0,
                  target.id,
                  targetGenerationPlan.generationId
                );
              },
            });
            if (!rollback?.verified) throw new Error('Restore rollback did not produce verified prior target state.');
            fencedMutation(() => getSystemContext(restorePlan.targetIdentity.slug));
            pathReservations.releaseMutationClaim(mutationClaim);
            restoreOperationJournal.advance(restorePlan.operationId, 'rolled_back', { disposition: 'prior_state_restored_and_verified' });
          } catch (rollbackError) {
            try {
              markMutationManualRepairWithRecovery(mutationClaim, 'RESTORE_OVERWRITE_ROLLBACK_FAILED');
              restoreOperationJournal.advance(restorePlan.operationId, 'manual_repair', { disposition: 'rollback_failed_manual_repair_fence_retained' });
            } catch {
              // Leave the journal incomplete if the generation could not be fenced;
              // startup reconciliation must retry the fail-closed disposition.
            }
            error = new AggregateError([error, rollbackError], 'Restore publication failed and rollback could not be verified; the target remains fenced for manual repair.');
          }
        } else {
          try {
            if (restoreMutationStarted) {
              if (recoverySnapshot) restoreOperationJournal.advance(restorePlan.operationId, 'manual_repair', { disposition: 'partial_or_ambiguous_manual_repair_fence_retained' });
              markMutationManualRepairWithRecovery(mutationClaim, 'RESTORE_OVERWRITE_PARTIAL_OR_AMBIGUOUS');
            } else {
              pathReservations.releaseMutationClaim(mutationClaim);
            }
          } catch {
            // A replacement fencing token wins; the stale owner cannot alter it.
          }
        }
        throw error;
      }
    }

    // Mode B: Restore as a brand-new isolated bookkeeping system.
    const restoreIdentityRegistryTables = ['catalog_erp_identities', 'catalog_module_identities'].filter((table) =>
      catalogDb.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    );
    if (restoreIdentityRegistryTables.length !== 2) {
      throw new LedgerError('Catalog ERP identity migration #648 must be applied before restore-as-new.', 409, 'RESTORE_IDENTITY_REGISTRY_UNAVAILABLE');
    }
    const rawDesiredName =
      String(nameOverride || '').trim() ||
      String(manifest?.system?.name || '').trim() ||
      String(validatedLedgerMeta.name || '').trim() ||
      'Restored System';

    const scopedOperationKey = overwriteSystemId === null || overwriteSystemId === undefined
      ? scopeProvisioningOperationKey('restore', provisioningOperationKey)
      : null;
    const requestFingerprint = {
      operation: 'restore_as_new',
      actorId: String(actorId || actorUsername || '').trim(),
      archiveSha256: crypto.createHash('sha256').update(zipBuffer).digest('hex'),
      nameOverride: String(nameOverride || '').trim(),
      archiveSystemName: String(manifest?.system?.name || '').trim(),
      validatedLedgerName: String(validatedLedgerMeta.name || '').trim(),
      bootstrapAdminUsername: String(bootstrapAdminUsername || '').trim(),
    };
    const existingOperation = scopedOperationKey
      ? pathReservations.readByOperationKey({ operationKey: scopedOperationKey, requestFingerprint })
      : null;
    if (existingOperation?.lifecycleState === 'active') {
      const existingRow = catalogDb.prepare(
        'SELECT id FROM systems WHERE path_generation_id = ? AND erp_guid = ?'
      ).get(existingOperation.generationId, existingOperation.erpGuid);
      if (!existingRow) {
        throw new LedgerError('The completed restore operation has no matching Catalog system row.', 500, 'PROVISIONING_RESULT_MISSING');
      }
      const existingSystem = getSystemById(existingRow.id);
      if (!existingSystem || existingSystem.isArchived ||
          existingSystem.pathGenerationId !== existingOperation.generationId ||
          existingSystem.erpGuid !== existingOperation.erpGuid) {
        throw new LedgerError('This completed restore idempotency key is bound to a target that has since changed state or identity.', 409, 'IDEMPOTENCY_TARGET_CHANGED');
      }
      const replayContext = getSystemContext(existingSystem.slug);
      const replayBootstrap = replayContext.db.prepare(
        'SELECT password_hash AS passwordHash, is_disabled AS isDisabled FROM users WHERE LOWER(username) = LOWER(?)'
      ).get(bootstrapAdminUsername);
      if (!replayBootstrap || replayBootstrap.isDisabled ||
          !verifyPassword(bootstrapAdminPassword, replayBootstrap.passwordHash)) {
        throw new LedgerError('The completed restore idempotency key was replayed with different bootstrap administrator credentials.', 409, 'IDEMPOTENCY_CREDENTIAL_MISMATCH');
      }
      return {
        system: { ...existingSystem, provisioningOperationReplayed: true },
        attachmentsRestored: attachmentFiles.length,
        erpRestored: Boolean(erpDbBytes),
        appDbsRestored: appDbEntries.map((entry) => entry.appDir),
        mode: 'new',
        operationAlreadyCompleted: true,
      };
    }

    let finalName = rawDesiredName.slice(0, 80);
    if (catalogDb.prepare('SELECT id FROM systems WHERE name = ?').get(finalName)) {
      const base = rawDesiredName.slice(0, 65);
      finalName = `${base} (Restored)`;
      let n = 2;
      while (catalogDb.prepare('SELECT id FROM systems WHERE name = ?').get(finalName)) {
        finalName = `${base} (Restored ${n})`;
        n++;
      }
    }

    let provisioningReservation = null;
    let registered = null;
    let coreBindingProvisioned = false;
    let coreBindingIdentity = null;
    let slug = '';
    let dbFilename = '';
    let attachmentsDirname = '';
    let erpGuid = '';
    let erpDbFilename = '';
    let dbPath = '';
    let attachmentsDir = '';
    let erpDbPath = '';
    let restorePlan = null;
    let newSystemDir = '';
    let verifiedDirectories = null;
    try {
      provisioningReservation = reserveNewSystemPaths(finalName, scopedOperationKey, requestFingerprint);
      ({ slug, dbFilename, attachmentsDirname, erpGuid, erpDbFilename } = provisioningReservation);
      dbPath = catalogDatabasePath(`systems/${dbFilename}`, 'Restored Books database path');
      attachmentsDir = catalogStoragePath(`systems/${attachmentsDirname}`, 'Restored attachments directory');
      catalogStoragePath(`erps/${erpGuid}`, 'Restored ERP directory');
      erpDbPath = catalogDatabasePath(erpDbFilename, 'Restored ERP database path');
      catalogStoragePath(`systems/${slug}`, 'Restored system directory');
      const reservedGeneration = pathReservations.read({
        generationId: provisioningReservation.generationId,
        erpGuid: provisioningReservation.erpGuid,
      });
      if (!reservedGeneration || reservedGeneration.lifecycleState !== 'provisioning') {
        throw new LedgerError('Restore-as-new has no current provisioning generation for its immutable plan.', 409);
      }
      const restoreTargetClaims = reservedGeneration.claims.map((claim) => ({
        ...claim,
        generationId: reservedGeneration.generationId,
        absolutePath: catalogStoragePath(claim.relativePath, 'Restore generation target'),
      }));
      restorePlan = buildRestoreFilePlan({
        targetSlug: slug,
        targetErpGuid: erpGuid,
        booksDbPath: dbPath,
        attachmentsDir,
        attachmentsDirname,
        targetErpDbPath: erpDbPath,
        targetClaims: restoreTargetClaims,
        targetGenerationId: provisioningReservation.generationId,
        operation: requestedOperation,
        operationId: restoreOperationId,
        sourceModuleGuidByType,
        metadataTarget: {
          systemId: null,
          generationId: provisioningReservation.generationId,
          name: finalName,
          currency: validatedLedgerMeta.currency || manifest?.system?.currency || DEFAULT_CURRENCY,
          accountingMethod: validatedLedgerMeta.accountingMethod || manifest?.system?.accountingMethod || DEFAULT_ACCOUNTING_METHOD,
          fiscalYearStart: validatedLedgerMeta.fiscalYearStart || manifest?.system?.fiscalYearStart || '',
          fiscalYearEnd: validatedLedgerMeta.fiscalYearEnd || manifest?.system?.fiscalYearEnd || '',
          description: validatedLedgerMeta.description || '',
          isArchived: false,
          isTutorial: manifest?.system?.isTutorial === true,
          enabledModules: [...restoreEnabledModules],
        },
        rollbackTargets: restoreTargetClaims.map((claim) => claim.absolutePath),
      });
    } catch (error) {
      cleanupProvisioningGeneration(provisioningReservation);
      if (error?.code === 'PROVISIONING_TARGET_EXISTS') {
        throw new LedgerError(
          'Restore-as-new destination already exists; refusing to overwrite Catalog storage.',
          409
        );
      }
      throw error;
    }

    try {
    newSystemDir = catalogStoragePath(`systems/${slug}`, 'Restored system directory');
    const newRestoreDestinations = [
      newSystemDir,
      restorePlan.booksDbPath,
      ...restorePlan.booksSidecars,
      restorePlan.attachmentsDir,
      path.dirname(restorePlan.erpDbPath),
      restorePlan.erpDbPath,
      ...restorePlan.erpSidecars,
      ...restorePlan.appTargets.flatMap((target) => [target.destPath, ...target.sidecars]),
    ];
    // Audit the complete immutable restore destination inventory before
    // creating any target directory or file. A root-only check cannot attest
    // module databases, sidecars, attachments or the reserved Books/ERP paths.
    const restoreTrustTargets = buildRestoreTrustTargets(restorePlan);
    const restoreTrustManifest = options.storageTrustAuditor?.auditTargets
      ? options.storageTrustAuditor.auditTargets(restoreTrustTargets, {
        optionalTargets: restorePlan.optionalTrustTargets,
      })
      : null;
    if (options.requireStorageTrust === true
      && !hasCompleteStorageTrustManifest(
        restoreTrustTargets,
        restorePlan.optionalTrustTargets,
        restoreTrustManifest
      )) {
      throw new Error('A complete immutable Catalog storage trust manifest is required before restoring a new Catalog system.');
    }
    verifiedDirectories = restoreTrustManifest?.manifest
      ? new Set(restoreTrustManifest.manifest
        .filter((entry) => entry.objectType === 'directory')
        .map((entry) => entry.path))
      : null;
    // A new restore must never remove or overwrite stale filesystem objects
    // left behind by an earlier failed operation or created outside Catalog.
    for (const destination of newRestoreDestinations) {
      try {
        fs.lstatSync(destination);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new LedgerError('Restore-as-new destination already exists; refusing to overwrite Catalog storage: ' + destination, 409);
    }
    } catch (error) {
      cleanupProvisioningGeneration(provisioningReservation);
      throw error;
    }

    let restoreStage;
    try {
      targetModuleGuidByType = new Map(
        ERP_MODULE_TYPES.map((moduleType) => [
          moduleType,
          String(provisioningReservation.moduleGuidsByType?.[moduleType] || '').trim().toLowerCase(),
        ])
      );
      if (targetModuleGuidByType.size !== ERP_MODULE_TYPES.length ||
          [...targetModuleGuidByType.values()].some((guid) => !ERP_GUID_PATTERN.test(guid)) ||
          new Set(targetModuleGuidByType.values()).size !== ERP_MODULE_TYPES.length) {
        throw new LedgerError('The reserved restore generation has an incomplete or ambiguous module identity map.', 409, 'RESTORE_TARGET_IDENTITY_MAP_INVALID');
      }
      restoreStage = prepareRestoreStage({
        plan: restorePlan,
        booksIdentity: {
          expectedErpGuid: sourceErpGuid,
          targetErpGuid: erpGuid,
          expectedModuleGuid: sourceModuleGuidByType.get('books'),
          targetModuleGuid: targetModuleGuidByType.get('books'),
          rebind: true,
          label: 'Books',
          invalidateSessions: true,
          invalidateApiTokens: true,
          invalidateExternalIntegrations: true,
        },
        erpIdentity: {
          expectedErpGuid: sourceErpGuid,
          targetErpGuid: erpGuid,
          rebind: true,
          label: 'ERP',
        },
        moduleIdentity: (entry, moduleType) => ({
          expectedErpGuid: sourceErpGuid,
          targetErpGuid: erpGuid,
          expectedModuleGuid: sourceModuleGuidByType.get(moduleType),
          targetModuleGuid: targetModuleGuidByType.get(moduleType),
          rebind: true,
          label: moduleType,
        }),
        ledgerName: finalName,
        bootstrapCredentials: {
          username: bootstrapAdminUsername,
          password: bootstrapAdminPassword,
        },
      });
    } catch (error) {
      cleanupProvisioningGeneration(provisioningReservation);
      throw error;
    }

    // Provisioning generations are the #660 authority for restore-as-new.
    // Hold a Catalog write transaction across each synchronous filesystem
    // mutation, and revalidate the exact reserved generation/claim inventory
    // while that lock is held. A concurrent cleanup/manual-repair transition
    // therefore either wins before the mutation (which is rejected) or waits
    // until the mutation commits; no stale owner can write between a state
    // check and its filesystem operation.
    const fencedProvisioningMutation = (mutation) => withCatalogTransaction(() => {
      if (typeof mutation !== 'function' || mutation.constructor?.name === 'AsyncFunction') {
        throw new TypeError('A synchronous restore-as-new mutation is required.');
      }
      const current = assertProvisioningReservation(provisioningReservation);
      const expectedClaimIds = restorePlan.targetClaims.map((claim) => claim.claimId).sort();
      const currentClaimIds = current.claims.map((claim) => claim.claimId).sort();
      if (expectedClaimIds.length !== currentClaimIds.length
        || expectedClaimIds.some((claimId, index) => claimId !== currentClaimIds[index])) {
        throw new LedgerError('Restore-as-new target claims no longer match the immutable restore plan.', 409, 'STALE_RESTORE_GENERATION');
      }
      const result = mutation(Object.freeze({
        generationId: current.generationId,
        erpGuid: current.erpGuid,
      }));
      if (result && typeof result.then === 'function') {
        throw new TypeError('Restore-as-new fenced mutations must be synchronous.');
      }
      return result;
    });
    const createdRestoreDirectories = [];
    const createdRestoreFiles = [];
    let restoreJournalCreated = false;
    try {
      coreBindingIdentity = {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        currency: validatedCurrencyAnchor.currency,
      };
      if (coreCurrencyProvisioner) {
        const binding = coreCurrencyProvisioner.provisionSystemBook({
          ...coreBindingIdentity,
          name: finalName,
        });
        coreBindingProvisioned = true;
        if (binding?.currency !== validatedCurrencyAnchor.currency ||
            binding?.erpGuid !== erpGuid ||
            binding?.pathGenerationId !== provisioningReservation.generationId) {
          throw new LedgerError('Core restore binding does not match the reserved target identity and verified source currency.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
        }
        coreCurrencyProvisioner.beginFirstLedgerProvisioning(coreBindingIdentity);
      }
      restoreOperationJournal.create({
        operationId: restorePlan.operationId,
        mode: 'restore_as_new',
        generationId: provisioningReservation.generationId,
        erpGuid: provisioningReservation.erpGuid,
        archiveSha256,
        plan: restorePlan,
      });
      restoreJournalCreated = true;
      restoreOperationJournal.advance(restorePlan.operationId, 'publishing');
      ensureRestoreDirectory(newSystemDir, verifiedDirectories, createdRestoreDirectories, fencedProvisioningMutation);
      fencedProvisioningMutation(() => fs.writeFileSync(restorePlan.booksDbPath, dbBytes, { flag: 'wx' }));
      createdRestoreFiles.push(restorePlan.booksDbPath);
      options.restoreFaultInjector?.('after_books_database_switch', Object.freeze({
        operationId: restorePlan.operationId,
        generationId: provisioningReservation.generationId,
        erpGuid,
        slug,
        attachmentsDir,
      }));
      restoreOperationJournal.advance(restorePlan.operationId, 'books_published');
      writeAttachments(restorePlan, {
        replaceExisting: false,
        verifiedDirectories,
        createdDirectories: createdRestoreDirectories,
        createdFiles: createdRestoreFiles,
        fencedMutation: fencedProvisioningMutation,
      });
      options.restoreFaultInjector?.('after_attachments_switch', Object.freeze({
        operationId: restorePlan.operationId,
        generationId: provisioningReservation.generationId,
        erpGuid,
        slug,
        attachmentsDir,
      }));
      restoreOperationJournal.advance(restorePlan.operationId, 'attachments_published');

      // Books migrations, ledger naming and bootstrap credentials were completed
      // and verified against the private stage before any final target write.

      // Finish all filesystem writes before publishing the Catalog system row.
      writeErpAndAppDbs(restorePlan, {
        replaceExisting: false,
        verifiedDirectories,
        createdDirectories: createdRestoreDirectories,
        createdFiles: createdRestoreFiles,
        fencedMutation: fencedProvisioningMutation,
      });
      options.restoreFaultInjector?.('after_database_switches', Object.freeze({
        operationId: restorePlan.operationId,
        generationId: provisioningReservation.generationId,
        erpGuid,
        slug,
        attachmentsDir,
      }));
      restoreOperationJournal.advance(restorePlan.operationId, 'databases_published');
      restoreStage.cleanup();

      const restoredBooksDb = createDatabase(dbPath, {
        attachmentsDir,
        writeSetupTokenFile: false,
      });
      try {
        rebindBooksSystemCurrencyAnchor(restoredBooksDb, {
          systemSlug: slug,
          erpGuid,
          pathGenerationId: provisioningReservation.generationId,
          functionalCurrency: validatedCurrencyAnchor.currency,
        });
      } finally {
        restoredBooksDb.close();
      }

      registered = registerExistingSystemFile({
        slug,
        name: finalName,
        dbFilename,
        attachmentsDirname,
        erpGuid,
        erpDbFilename,
        currency: validatedLedgerMeta.currency || manifest?.system?.currency || DEFAULT_CURRENCY,
        accountingMethod:
          validatedLedgerMeta.accountingMethod || manifest?.system?.accountingMethod || DEFAULT_ACCOUNTING_METHOD,
        fiscalYearStart: validatedLedgerMeta.fiscalYearStart || manifest?.system?.fiscalYearStart || '',
        fiscalYearEnd: validatedLedgerMeta.fiscalYearEnd || manifest?.system?.fiscalYearEnd || '',
        description: validatedLedgerMeta.description || '',
        isArchived: false,
        isTutorial: manifest?.system?.isTutorial === true,
        enabledModules: restoreEnabledModules,
        provisioningReservation,
      });
      options.restoreFaultInjector?.('after_system_registration', Object.freeze({
        operationId: restorePlan.operationId,
        generationId: provisioningReservation.generationId,
        erpGuid,
        slug,
        attachmentsDir,
      }));
      restoreOperationJournal.advance(restorePlan.operationId, 'registered');

      const restoredContext = fencedProvisioningMutation(() => getSystemContext(registered.slug));
      activateCoreBoundBooksSystem(restoredContext.db, {
        systemSlug: slug,
        erpGuid,
        pathGenerationId: provisioningReservation.generationId,
        currency: validatedCurrencyAnchor.currency,
      });
      fencedProvisioningMutation(() => {
        recordCatalogEvent(actorUsername, 'system.restore', registered.slug, registered.name, {
          attachmentsRestored: attachmentFiles.length,
          erpRestored: Boolean(erpDbBytes),
          appDbsRestored: appDbEntries.map((a) => a.appDir),
          sourceName: manifest?.system?.name || validatedLedgerMeta.name,
          pathGenerationId: registered.pathGenerationId,
        });
      });
      const completedSystem = fencedProvisioningMutation(() => getSystemById(registered.id));
      options.restoreFaultInjector?.('before_restore_activation', Object.freeze({
        operationId: restorePlan.operationId,
        generationId: provisioningReservation.generationId,
        erpGuid,
        slug,
        attachmentsDir,
      }));
      // #660's activate transition is the atomic publication/activation
      // boundary: it succeeds only from this exact still-provisioning
      // generation with every reserved claim still in the reserved state.
      pathReservations.transition({
        generationId: provisioningReservation.generationId,
        erpGuid: provisioningReservation.erpGuid,
        action: 'activate',
      });
      restoreOperationJournal.advance(restorePlan.operationId, 'activated');
      restoreOperationJournal.advance(restorePlan.operationId, 'verified');
      restoreOperationJournal.advance(restorePlan.operationId, 'succeeded', { disposition: 'published_and_verified' });

      return {
        system: completedSystem,
        attachmentsRestored: attachmentFiles.length,
        erpRestored: Boolean(erpDbBytes),
        appDbsRestored: appDbEntries.map((a) => a.appDir),
        mode: 'new',
      };
    } catch (err) {
      try { restoreStage?.cleanup(); } catch (cleanupError) {
        err = new AggregateError([err, cleanupError], 'Restore failed and its private staging workspace could not be safely removed.');
      }
      closeSystemContext(slug);
      let cleanupVerified = false;
      if (coreBindingProvisioned && coreBindingIdentity) {
        // Core has committed in a separate database. Keep every restore-owned
        // resource and fence the Catalog generation; cleanup cannot retire
        // only one side of the cross-database operation.
        fenceCoreBoundProvisioning(coreBindingIdentity, 'RESTORE_AS_NEW_FAILED');
      } else {
        rollbackNewCatalogPaths(createdRestoreFiles, createdRestoreDirectories);
        cleanupVerified = cleanupProvisioningGeneration(provisioningReservation, {
          createdFiles: createdRestoreFiles,
          createdDirectories: createdRestoreDirectories,
        });
      }
      if (restoreJournalCreated) {
        restoreOperationJournal.advance(
          restorePlan.operationId,
          cleanupVerified ? 'rolled_back' : 'manual_repair',
          { disposition: cleanupVerified
            ? 'owned_targets_removed_and_generation_retired'
            : (coreBindingProvisioned
              ? 'cross_store_state_retained_or_cleanup_unverified_manual_repair'
              : 'cleanup_incomplete_or_unverified_manual_repair') },
        );
      }
      throw err;
    }
  }

  function ensureDefaultSystemExists() {
    // Intentionally do not auto-create a default bookkeeping database on empty startup.
    // Catalog administrators must explicitly create systems from the catalog UI.
    void catalogDb;
  }

  async function closeAll() {
    try { await traceStore?.close?.(); } catch { /* best-effort diagnostics cleanup */ }
    for (const slug of [...contextCache.keys()]) {
      closeSystemContext(slug);
    }
    try {
      catalogDb.close();
    } catch {
      // ignore
    }
  }

  if (!options.skipAutoSeed) {
    try {
      ensureDefaultCatalogAdmin();
      ensureDefaultSystemExists();
    } catch (error) {
      try {
        catalogDb.close();
      } catch {
        // Preserve the original first-run startup error.
      }
      throw error;
    }
  }

  // Start the optional asynchronous diagnostics worker only after all synchronous
  // Catalog startup and first-run token validation has succeeded. If factory
  // startup throws, no Catalog instance is returned to expose closeAll(), so
  // creating the worker earlier could leave its trace database files in flight
  // while the caller cleans up the failed fixture or retries startup.
  if (options.disableTraceStore !== true) {
    try {
      traceStore = traceStoreFactory({
        dbPath: catalogDatabasePath('traces.db', 'Diagnostics database path'),
        maxTraces: traceConfig.storeMaxTraces,
        retentionDays: traceConfig.retentionDays,
        maxEventsPerTrace: traceConfig.maxEventsPerTrace,
        maxQueuedEvents: traceConfig.maxQueuedEvents,
      });
    } catch {
      // Diagnostics storage is optional: failure must never prevent accounting startup.
      console.warn('[diagnostics] Durable trace storage unavailable; using in-memory tracing.');
    }
  }

  const catalogApi = {
    isCatalog: true,
    dataDir: resolvedDataDir,
    systemsDir,
    catalogDbPath,
    catalogDb,
    traceStore,
    pathReservations,
    setCoreCurrencyProvisioner,
    getCoreService,
    getCatalogSettings,
    updateCatalogSettings,
    seedCatalogAdminFromHash,
    ensureDefaultCatalogAdmin,
    ensureDefaultSystemExists,
    isSetupRequired,
    getSetupTokenFilePath,
    getInitialSetupToken: () => initialSetupToken,
    completeFirstRunSetup,
    loginCatalogAdmin,
    getCatalogSessionUser,
    logoutCatalogAdmin,
    listCatalogAdmins,
    createCatalogAdmin,
    createCatalogReadToken,
    listCatalogReadTokens,
    revokeCatalogReadToken,
    authenticateCatalogReadToken,
    recordCatalogInventoryAccess,
    recordCatalogAuditEvent,
    listCatalogAuditEvents,
    verifyCatalogAuditChain,
    withCatalogAuditContext,
    listCatalogDatabaseInventory,
    inspectErpIdentityIntegrity: () => inspectCatalogErpIdentityIntegrity(catalogDb),
    updateCatalogAdmin,
    setCatalogAdminDisabled,
    changeCatalogAdminPassword,
    recoverCatalogAdminBreakGlass,
    listSystems,
    listSystemUsers,
    getSystemBySlug,
    getSystemById,
    getSystemByErpGuid,
    getSystemErpDatabasePath,
    repairErpIdentity: erpIdentityRepairService.repair,
    reconcileErpIdentityRepair: erpIdentityRepairService.reconcile,
    listErpModules,
    getSystemContext,
    closeSystemContext,
    registerExistingSystemFile,
    registerLegacySystemFile,
    createSystem,
    setSystemModules,
    inspectErpModuleDatabases,
    provisionErpModules,
    setSystemArchived,
    setSystemTutorial,
    setSystemEnvironment,
    setSystemPipeline,
    getDefaultSystemId,
    setDefaultSystem,
    listPipelines,
    createPipeline,
    provisionPipeline,
    deletePipeline,
    cloneSystem,
    listChangePackages,
    getChangePackage,
    createChangePackage,
    exportChangePackage,
    importChangePackage,
    previewChangePackageDiff,
    verifyChangePackageInTest,
    applyChangePackageToStage,
    listPromotionHistory,
    deleteSystem,
    cleanupSystemGeneration,
    resetTutorialSystems,
    backupSystemDatabase,
    restoreSystemFromZip,
    listRestoreOperationStatuses: (filters) => restoreOperationJournal.listStatuses(filters),
    getRestoreOperationAuditIdentity: (operationId) => restoreOperationJournal.getAuditIdentity(operationId),
    onSystemDeleted,
    closeAll,
  };

  // These operations mutate only Catalog-owned SQLite state. Wrap the complete
  // mutation, including its structured audit append, in one write transaction.
  // Cross-database/filesystem workflows are excluded until they have a durable
  // multi-resource intent/recovery protocol.
  const atomicCatalogMutations = [
    'updateCatalogSettings',
    'createCatalogAdmin',
    'setCatalogAdminDisabled',
    'updateCatalogAdmin',
    'setDefaultSystem',
    'setSystemModules',
    'setSystemArchived',
    'setSystemTutorial',
    'setSystemEnvironment',
    'setSystemPipeline',
    'createPipeline',
    'deletePipeline',
    'createChangePackage',
    'importChangePackage',
    'verifyChangePackageInTest',
  ];
  for (const methodName of atomicCatalogMutations) {
    const operation = catalogApi[methodName];
    if (typeof operation !== 'function') throw new Error(`Missing Catalog mutation: ${methodName}`);
    catalogApi[methodName] = (...args) => withCatalogTransaction(() => operation(...args));
  }

  return catalogApi;
}