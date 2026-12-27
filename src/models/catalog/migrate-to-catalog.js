/**
 * Catalog bootstrap and automatic migration from a legacy single-file
 * `ledger.db` into per-system SQLite databases under `systems/` while
 * retaining a pre-split backup.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../ledger/db.js';
import { createCatalog, DEFAULT_DATA_DIR, slugifySystemName } from './catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from './erp-identity-migration.js';
import { resolveCatalogStoragePath } from '../../security/catalog-paths.js';
import { withAsyncResourceScope } from '../../utils/async-resource-scope.js';

function filesystemEntryExists(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * Opens the Catalog manager for `dataDir`.
 * If `catalog.db` does not exist yet and a legacy single `ledger.db` exists,
 * automatically splits every ledger in `ledger.db` into its own `systems/<slug>.db`
 * while preserving `ledger.db.pre-split.bak` untouched as a safety backup.
 */
/**
 * Enforce the #711 Books-to-Catalog administrator eligibility policy.
 *
 * Only enabled legacy Books accounts with primary operational `role = 'admin'`
 * qualify for Catalog Administrator carry-over. Books Admin Duty (`admin_role`)
 * is Books-scoped SoD only and NEVER qualifies a user for system-wide Catalog
 * administration. Case-insensitive duplicate usernames are deduplicated
 * deterministically by earliest `id ASC`.
 */
export function selectEligibleLegacyCatalogAdmins(legacyDb) {
  const cols = new Set(
    legacyDb.prepare('PRAGMA table_info(users)').all().map((col) => String(col.name))
  );
  const hasAdminRole = cols.has('admin_role');
  const rows = legacyDb
    .prepare(
      `SELECT id, username, display_name AS displayName, password_hash AS passwordHash,
              has_default_password AS hasDefaultPassword, role,
              ${hasAdminRole ? 'admin_role' : 'NULL'} AS adminRole,
              is_disabled AS isDisabled
       FROM users ORDER BY id ASC`
    )
    .all();

  const eligible = [];
  const excluded = [];
  const seenUsernames = new Set();

  for (const row of rows) {
    const normalizedUsername = String(row.username || '').trim().toLowerCase();
    const isDisabled = Number(row.isDisabled) !== 0;
    const isOperationalAdmin = String(row.role || '') === 'admin';
    const hasBooksAdminDuty = Boolean(row.adminRole && String(row.adminRole).trim() !== '');

    if (isDisabled) {
      excluded.push({ id: Number(row.id), username: row.username, reason: 'DISABLED_ACCOUNT' });
      continue;
    }
    if (!isOperationalAdmin) {
      excluded.push({
        id: Number(row.id),
        username: row.username,
        reason: hasBooksAdminDuty ? 'BOOKS_ADMIN_DUTY_NOT_CATALOG_ELIGIBLE' : 'NON_ADMIN_OPERATIONAL_ROLE',
      });
      continue;
    }
    if (seenUsernames.has(normalizedUsername)) {
      excluded.push({ id: Number(row.id), username: row.username, reason: 'DUPLICATE_USERNAME_IGNORED' });
      continue;
    }
    seenUsernames.add(normalizedUsername);
    eligible.push({
      id: Number(row.id),
      username: row.username,
      displayName: row.displayName,
      passwordHash: row.passwordHash,
      hasDefaultPassword: row.hasDefaultPassword,
    });
  }

  return { eligible, excluded };
}

export function createCatalogMigrationOpener({
  onCheckpoint = () => {},
  createCatalogInstance = createCatalog,
} = {}) {
  if (typeof onCheckpoint !== 'function') {
    throw new TypeError('Catalog migration checkpoint must be a function.');
  }
  if (typeof createCatalogInstance !== 'function') {
    throw new TypeError('Catalog migration factory must be a function.');
  }

  return async function openOrMigrateCatalog(dataDir = DEFAULT_DATA_DIR, catalogOptions = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const nodeEnvironment = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
  const hasStorageTrustAuditor = typeof catalogOptions.storageTrustAuditor?.auditTargets === 'function';
  if (nodeEnvironment === 'production'
    && (catalogOptions.requireStorageTrust !== true || !hasStorageTrustAuditor)) {
    throw new Error('Production Catalog migration requires a storage trust auditor and mandatory trust enforcement.');
  }
  if (catalogOptions.requireStorageTrust === true) {
    if (!hasStorageTrustAuditor) {
      throw new Error('Mandatory Catalog migration storage trust requires a storage trust auditor.');
    }
    let dataDirStat;
    try {
      dataDirStat = fs.lstatSync(resolvedDataDir);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error('Mandatory Catalog migration storage trust requires DATA_DIR to be verified and created before opening the Catalog.');
      }
      throw error;
    }
    if (dataDirStat.isSymbolicLink() || !dataDirStat.isDirectory()) {
      throw new Error('Mandatory Catalog migration storage trust requires an existing, non-symlink DATA_DIR directory.');
    }
    const canonicalDataDir = fs.realpathSync(resolvedDataDir);
    if (canonicalDataDir !== resolvedDataDir
      || catalogOptions.storageTrustAuditor.dataDir !== canonicalDataDir) {
      throw new Error('Mandatory Catalog migration storage auditor must be bound to the exact canonical DATA_DIR.');
    }
    const rootManifest = catalogOptions.storageTrustAuditor.auditTargets([canonicalDataDir]);
    if (!rootManifest || !Object.isFrozen(rootManifest)
      || rootManifest.dataDir !== canonicalDataDir
      || rootManifest.targetCount !== 1
      || rootManifest.inspectedObjectCount !== rootManifest.manifest?.length
      || !Array.isArray(rootManifest.targetPaths)
      || !Object.isFrozen(rootManifest.targetPaths)
      || rootManifest.targetPaths.length !== 1
      || rootManifest.targetPaths[0] !== canonicalDataDir
      || !Array.isArray(rootManifest.optionalTargets)
      || rootManifest.optionalTargets.length !== 0
      || !Array.isArray(rootManifest.missingTargets)
      || rootManifest.missingTargets.length !== 0
      || !Array.isArray(rootManifest.manifest)
      || !Object.isFrozen(rootManifest.manifest)
      || !rootManifest.manifest.every(Object.isFrozen)
      || !rootManifest.manifest.some((entry) =>
        entry?.path === canonicalDataDir && entry.objectType === 'directory' && entry.scope === 'target'
      )) {
      throw new Error('Catalog migration storage auditor did not return a complete DATA_DIR trust manifest.');
    }
    // Migration creates private working databases, attachment trees and state
    // files. Enforce owner-only defaults even when the opener is called outside
    // the normal process entrypoint.
    process.umask(process.umask() | 0o077);
  } else {
    // Direct non-production opener calls must not inherit permissive creation defaults.
    process.umask(process.umask() | 0o077);
    fs.mkdirSync(resolvedDataDir, { recursive: true });
  }
  const catalogPath = (relativePath, label) =>
    resolveCatalogStoragePath(resolvedDataDir, relativePath, label);
  const catalogDatabasePath = (relativePath, label) => {
    const databasePath = catalogPath(relativePath, label);
    catalogPath(relativePath + '-wal', label + ' WAL sidecar');
    catalogPath(relativePath + '-shm', label + ' SHM sidecar');
    catalogPath(relativePath + '-journal', label + ' journal sidecar');
    return databasePath;
  };
  const catalogDbPath = catalogDatabasePath('catalog.db', 'Catalog database path');
  const migrationStateRelativePath = '.legacy-catalog-migration.json';
  const migrationStatePath = catalogPath(migrationStateRelativePath, 'Legacy Catalog migration state path');
  if (filesystemEntryExists(migrationStatePath)) {
    let migrationState;
    try {
      migrationState = JSON.parse(fs.readFileSync(migrationStatePath, 'utf8'));
    } catch {
      throw new Error('Legacy Catalog migration state is unreadable; refusing normal Catalog startup.');
    }
    if (
      migrationState?.version !== 1 ||
      migrationState?.status !== 'completed' ||
      typeof migrationState.migrationId !== 'string' ||
      !migrationState.migrationId
    ) {
      throw new Error('Legacy Catalog migration is incomplete or invalid; recovery is required before startup.');
    }
    if (!fs.existsSync(catalogDbPath)) {
      throw new Error('Legacy Catalog migration is marked completed but catalog.db is missing.');
    }
    return createCatalogInstance(resolvedDataDir, catalogOptions);
  }
  if (fs.existsSync(catalogDbPath)) {
    return createCatalog(resolvedDataDir, catalogOptions);
  }

  const legacyDbPath = catalogDatabasePath('ledger.db', 'Legacy database path');
  if (!fs.existsSync(legacyDbPath)) {
    return createCatalog(resolvedDataDir, catalogOptions);
  }
  const legacyAttachmentsDir = catalogPath('attachments', 'Legacy attachments directory');
  const systemsDir = catalogPath('systems', 'Catalog systems directory');
  const backupPath = catalogPath('ledger.db.pre-split.bak', 'Legacy database backup path');

  if (fs.existsSync(backupPath)) {
    throw new Error('Legacy database backup destination already exists; refusing migration.');
  }

  // Take a SQLite-consistent online snapshot before createDatabase() can change
  // journal mode or apply schema migrations to the legacy source.
  const migrationId = crypto.randomUUID();
  const snapshotRelativePath = `.${migrationId}.legacy-snapshot.db`;
  const workingDbRelativePath = `.${migrationId}.migration-work.db`;
  const workingAttachmentsRelativePath = `.${migrationId}.migration-work-attachments`;
  const snapshotPath = catalogPath(snapshotRelativePath, 'Legacy migration snapshot path');
  const workingDbPath = catalogDatabasePath(workingDbRelativePath, 'Legacy migration working database path');
  const workingAttachmentsDir = catalogPath(
    workingAttachmentsRelativePath,
    'Legacy migration working attachments directory'
  );
  const workingArtifacts = [
    snapshotPath,
    ...['', '-wal', '-shm', '-journal', '.pre-v7.bak'].map((suffix) =>
      catalogPath(workingDbRelativePath + suffix, 'Legacy migration working database artifact path')
    ),
    workingAttachmentsDir,
  ];
  if (workingArtifacts.some(filesystemEntryExists)) {
    throw new Error('Legacy migration working path already exists; refusing to reuse an existing artifact.');
  }
  // Claim this migration attempt durably before creating any working artifacts
  // or publishing the legacy backup. An existing marker is never overwritten.
  const migrationStartedAt = new Date().toISOString();
  const migrationStateFd = fs.openSync(migrationStatePath, 'wx', 0o600);
  try {
    fs.writeFileSync(
      migrationStateFd,
      JSON.stringify({ version: 1, status: 'in_progress', migrationId, startedAt: migrationStartedAt }) + '\n'
    );
    fs.fsyncSync(migrationStateFd);
  } finally {
    fs.closeSync(migrationStateFd);
  }

  const sourceDb = new DatabaseSync(legacyDbPath, { readOnly: true });
  try {
    await backup(sourceDb, snapshotPath);
  } finally {
    sourceDb.close();
  }
  const cleanupOwnedWorkingArtifacts = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal', '.pre-v7.bak']) {
      try {
        fs.rmSync(workingDbPath + suffix, { force: true });
      } catch {
        // best-effort cleanup of attempt-owned working copy
      }
    }
    try {
      fs.rmSync(snapshotPath, { force: true });
    } catch {
      // ignore
    }
    try {
      fs.rmSync(workingAttachmentsDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };
  let completedStatePath = null;
  try {
  fs.copyFileSync(snapshotPath, workingDbPath, fs.constants.COPYFILE_EXCL);

  // Schema setup/migrations run only against the private working copy.
  const legacyDb = createDatabase(workingDbPath, { attachmentsDir: workingAttachmentsDir, writeSetupTokenFile: false });
  let legacyLedgers = [];
  let legacyAdmins = [];
  let legacySysSettings = null;
  let legacyUserAccess = new Map();
  const legacyAttachmentKeys = new Map();

  try {
    legacyLedgers = legacyDb
      .prepare(
        `SELECT id, name, currency, accounting_method AS accountingMethod,
                fiscal_year_start AS fiscalYearStart, fiscal_year_end AS fiscalYearEnd,
                description, is_archived AS isArchived
         FROM ledgers ORDER BY id ASC`
      )
      .all();

    for (const ledger of legacyLedgers) {
      const ledgerId = Number(ledger.id);
      legacyAttachmentKeys.set(
        ledgerId,
        legacyDb
          .prepare('SELECT DISTINCT storage_key AS storageKey FROM entry_attachments WHERE ledger_id = ?')
          .all(ledgerId)
          .map((row) => row.storageKey)
      );
    }

    legacyAdmins = selectEligibleLegacyCatalogAdmins(legacyDb).eligible;

    legacySysSettings = legacyDb
      .prepare(
        `SELECT country, timezone, locale, date_format AS dateFormat,
                time_format AS timeFormat, default_currency AS defaultCurrency
         FROM system_settings WHERE id = 1`
      )
      .get();

    const accessRows = legacyDb
      .prepare('SELECT user_id AS userId, ledger_id AS ledgerId FROM user_ledger_access')
      .all();
    for (const r of accessRows) {
      const uid = Number(r.userId);
      if (!legacyUserAccess.has(uid)) legacyUserAccess.set(uid, new Set());
      legacyUserAccess.get(uid).add(Number(r.ledgerId));
    }

    // Flush WAL into main file before cloning
    try {
      legacyDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore if not WAL
    }
  } finally {
    legacyDb.close();
  }

  // Preflight every migration destination before creating Catalog or copying any tenant data.
  // Existing destinations are treated as conflicts: this migration is not a resume/overwrite
  // operation, and silently merging with a partial prior attempt could mix tenant data.
  if (fs.existsSync(systemsDir) && !fs.lstatSync(systemsDir).isDirectory()) {
    throw new Error('Catalog systems destination is not a directory.');
  }
  const usedSlugs = new Set();
  const migrationPlan = legacyLedgers.map((ledger) => {
    const baseSlug = slugifySystemName(ledger.name);
    let slug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(slug);

    const dbFilename = `${slug}.db`;
    const attachmentsDirname = path.posix.join(slug, 'attachments');
    const targetDbPath = catalogDatabasePath(`systems/${dbFilename}`, 'Migrated Books database path');
    const targetAttDir = catalogPath(`systems/${attachmentsDirname}`, 'Migrated attachments directory');
    if (fs.existsSync(targetDbPath) || fs.existsSync(targetDbPath + '-wal') ||
        fs.existsSync(targetDbPath + '-shm') || fs.existsSync(targetDbPath + '-journal') ||
        fs.existsSync(targetAttDir)) {
      throw new Error(`Migration destination already exists for ledger ${Number(ledger.id)}; refusing partial migration.`);
    }

    const attachmentCopies = [];
    for (const key of legacyAttachmentKeys.get(Number(ledger.id)) || []) {
      const sourcePath = fs.existsSync(legacyAttachmentsDir)
        ? resolveCatalogStoragePath(legacyAttachmentsDir, key, 'Legacy attachment source path')
        : null;
      const destinationPath = catalogPath(
        `systems/${attachmentsDirname}/${key}`,
        'Migrated attachment destination path'
      );
      if (sourcePath && fs.existsSync(sourcePath)) {
        const sourceStat = fs.lstatSync(sourcePath);
        if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
          throw new Error('Legacy attachment is a symbolic link or unsupported filesystem entry.');
        }
      }
      attachmentCopies.push({ sourcePath, destinationPath });
    }
    return { ledger, slug, dbFilename, attachmentsDirname, targetDbPath, targetAttDir, attachmentCopies };
  });

  // Publish the immutable online snapshot only after all tenant destinations pass preflight.
  // Hard-link publication is atomic and fails if an operator backup appeared
  // after preflight; unlike rename(), it cannot silently replace that file.
  fs.linkSync(snapshotPath, backupPath);
  fs.unlinkSync(snapshotPath);
  onCheckpoint('after-backup-publication', { migrationId });
  fs.mkdirSync(systemsDir, { recursive: true });

  // Create catalog.db without auto-seeding default system yet.
  return await withAsyncResourceScope(async (resources) => {
    const catalog = createCatalogInstance(resolvedDataDir, { ...catalogOptions, skipAutoSeed: true });
    const catalogOwnership = resources.defer(() => catalog.closeAll());
    // This is a newly-created target Catalog; install the current identity schema
    // before importing legacy system files. Existing Catalogs still use the
    // explicit operator-controlled migration CLI.
    applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
    onCheckpoint('after-catalog-creation', { migrationId });

    // Carry over existing admin user(s) into catalog_users so current passwords work immediately
    for (const adm of legacyAdmins) {
      catalog.seedCatalogAdminFromHash(adm);
    }
    catalog.ensureDefaultCatalogAdmin();

    if (legacySysSettings) {
      try {
        catalog.updateCatalogSettings(legacySysSettings, 'migration');
      } catch {
        // keep AU defaults if legacy had INTL
      }
    }

    for (const plan of migrationPlan) {
      const { ledger: led, slug, dbFilename, attachmentsDirname, targetDbPath, targetAttDir, attachmentCopies } = plan;
      fs.mkdirSync(targetAttDir, { recursive: true });

      // Clone legacy DB and prune everything belonging to other ledgers
      fs.copyFileSync(workingDbPath, targetDbPath);
      onCheckpoint('after-tenant-database-copy', { migrationId, ledgerId: Number(led.id), slug });
      const sysDb = createDatabase(targetDbPath, { attachmentsDir: targetAttDir, writeSetupTokenFile: false });
      try {
        const keepId = Number(led.id);
        const otherIds = legacyLedgers
          .map((l) => Number(l.id))
          .filter((id) => id !== keepId);

        // Copy matching attachment files for this ledger
        for (const { sourcePath, destinationPath } of attachmentCopies) {
          if (sourcePath && fs.existsSync(sourcePath) && !fs.existsSync(destinationPath)) {
            fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
            fs.copyFileSync(sourcePath, destinationPath);
          }
        }
        onCheckpoint('after-tenant-attachment-copy', { migrationId, ledgerId: Number(led.id), slug });

        sysDb.exec('BEGIN IMMEDIATE;');
        try {
          for (const oid of otherIds) {
            sysDb.prepare('DELETE FROM journal_entries WHERE ledger_id = ?').run(oid);
            sysDb.prepare('DELETE FROM accounts WHERE ledger_id = ?').run(oid);
            sysDb.prepare('DELETE FROM ledgers WHERE id = ?').run(oid);
          }

          // Prune users who did not have access to this ledger
          const allUsers = sysDb
            .prepare('SELECT id, role, all_systems_access AS allSystemsAccess FROM users')
            .all();
          for (const u of allUsers) {
            const uid = Number(u.id);
            const allowed =
              u.role === 'admin' ||
              Boolean(u.allSystemsAccess) ||
              (legacyUserAccess.get(uid)?.has(keepId) ?? false);
            if (!allowed) {
              sysDb.prepare('DELETE FROM users WHERE id = ?').run(uid);
            }
          }
          sysDb.prepare('DELETE FROM sessions').run();
          sysDb.prepare('UPDATE users SET all_systems_access = 1').run();
          sysDb.prepare('DELETE FROM user_ledger_access').run();
          sysDb.exec('COMMIT;');
        } catch (err) {
          sysDb.exec('ROLLBACK;');
          throw err;
        }
      } finally {
        sysDb.close();
      }
      onCheckpoint('after-tenant-pruning', { migrationId, ledgerId: Number(led.id), slug });

      const isTutorial = /^tutorial:/i.test(led.name);
      catalog.registerLegacySystemFile({
        slug,
        name: led.name,
        dbFilename,
        attachmentsDirname,
        currency: led.currency || 'AUD',
        accountingMethod: led.accountingMethod || 'accrual',
        fiscalYearStart: led.fiscalYearStart || '',
        fiscalYearEnd: led.fiscalYearEnd || '',
        description: led.description || '',
        isArchived: Boolean(led.isArchived),
        isTutorial,
      });
      onCheckpoint('after-tenant-registration', { migrationId, ledgerId: Number(led.id), slug });
    }

    catalog.ensureDefaultSystemExists();
    // createDatabase() may create this private pre-v7 snapshot while upgrading
    // an older working copy. It is owned by this attempt because all UUID paths
    // were verified absent before any migration artifacts were created.
    for (const suffix of ['', '-wal', '-shm', '-journal', '.pre-v7.bak']) {
      fs.rmSync(workingDbPath + suffix, { force: true });
    }
    fs.rmSync(snapshotPath, { force: true });
    fs.rmSync(workingAttachmentsDir, { recursive: true, force: true });
    onCheckpoint('after-working-artifact-cleanup', { migrationId });

    // Atomically publish completion only after tenant registration and owned
    // working-artifact cleanup have succeeded. A crash before rename leaves the
    // durable in_progress marker, so restart fails closed.
    const completedStateRelativePath = `.${migrationId}.migration-state.tmp`;
    completedStatePath = catalogPath(completedStateRelativePath, 'Legacy Catalog migration completion state path');
    const completedStateFd = fs.openSync(completedStatePath, 'wx', 0o600);
    try {
      fs.writeFileSync(
        completedStateFd,
        JSON.stringify({
          version: 1,
          status: 'completed',
          migrationId,
          startedAt: migrationStartedAt,
          completedAt: new Date().toISOString(),
        }) + '\n'
      );
      fs.fsyncSync(completedStateFd);
    } finally {
      fs.closeSync(completedStateFd);
    }
    onCheckpoint('before-completion-publication', { migrationId });
    fs.renameSync(completedStatePath, migrationStatePath);
    onCheckpoint('after-completion-publication', { migrationId });
    const dataDirFd = fs.openSync(resolvedDataDir, 'r');
    try {
      fs.fsyncSync(dataDirFd);
    } finally {
      fs.closeSync(dataDirFd);
    }
      resources.release(catalogOwnership);
      // Re-run the ownership-scoped cleanup after all tenant/catalog handles
      // have been released. This catches SQLite sidecars or schema backups
      // materialized during the final close boundary without scanning or
      // deleting unrelated migration artifacts.
      cleanupOwnedWorkingArtifacts();
      const remainingOwnedArtifacts = [
        workingDbPath,
        workingDbPath + '-wal',
        workingDbPath + '-shm',
        workingDbPath + '-journal',
        workingDbPath + '.pre-v7.bak',
        snapshotPath,
        workingAttachmentsDir,
      ].filter(filesystemEntryExists);
      if (remainingOwnedArtifacts.length) {
        throw new Error('Legacy Catalog migration could not remove every attempt-owned working artifact.');
      }
      return catalog;
  });
  } catch (migrationError) {
    cleanupOwnedWorkingArtifacts();
    if (completedStatePath) {
      try {
        fs.rmSync(completedStatePath, { force: true });
      } catch {
        // ignore
      }
    }
    throw migrationError;
  }
  };
}

export const openOrMigrateCatalog = createCatalogMigrationOpener();
