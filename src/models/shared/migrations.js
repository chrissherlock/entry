/**
 * Shared zero-dependency SQLite schema migration runner (`PRAGMA user_version` +
 * `schema_migrations` table) with forward-only upgrade safety, automatic
 * pre-migration backups, and downgrade protection (`SCHEMA_NEWER_THAN_APP`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { createSchemaTiming } from './schema-timing.js';

export class SchemaVersionError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'SchemaVersionError';
    this.code = code;
    this.status = 503;
    this.details = details;
  }
}

export function getSchemaVersion(db) {
  const row = db.prepare('PRAGMA user_version').get();
  return Number(row?.user_version ?? 0);
}

export function listAppliedMigrations(db) {
  try {
    return db
      .prepare(
        `SELECT version, name, checksum, app_version AS appVersion, applied_at AS appliedAt
         FROM schema_migrations
         ORDER BY version ASC`
      )
      .all()
      .map((r) => ({
        version: Number(r.version),
        name: r.name,
        checksum: r.checksum,
        appVersion: r.appVersion,
        appliedAt: r.appliedAt,
      }));
  } catch {
    return [];
  }
}

function computeMigrationChecksum(migration) {
  const payload = `${migration.version}:${migration.name}:${String(migration.up || '')}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

export function runMigrations(
  db,
  {
    dbName = 'database',
    dbPath = ':memory:',
    appVersion = '1.0.0',
    minSupported = 0,
    migrations = [],
    dryRun = false,
  } = {}
) {
  const ordered = [...migrations].sort((a, b) => Number(a.version) - Number(b.version));
  const targetVersion = ordered.length ? Number(ordered[ordered.length - 1].version) : 1;
  const currentVersion = getSchemaVersion(db);

  if (currentVersion > targetVersion) {
    throw new SchemaVersionError(
      `Database "${dbName}" has schema version v${currentVersion}, which is newer than this Entry.ERP binary supports (max v${targetVersion}). Upgrade Entry.ERP before opening this database.`,
      'SCHEMA_NEWER_THAN_APP',
      { dbName, currentVersion, targetVersion }
    );
  }

  if (currentVersion > 0 && currentVersion < minSupported) {
    throw new SchemaVersionError(
      `Database "${dbName}" has schema version v${currentVersion}, which is older than the minimum supported version (v${minSupported}). Run an intermediate upgrade first.`,
      'SCHEMA_TOO_OLD',
      { dbName, currentVersion, minSupported, targetVersion }
    );
  }

  const pending = ordered.filter((m) => Number(m.version) > currentVersion);
  if (dryRun) {
    return {
      dbName,
      currentVersion,
      targetVersion,
      migrated: false,
      dryRun: true,
      pending: pending.map((m) => ({ version: Number(m.version), name: m.name })),
      backupPath: null,
    };
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      app_version TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);

  if (pending.length === 0) {
    return {
      dbName,
      currentVersion,
      targetVersion,
      migrated: false,
      dryRun: false,
      pending: [],
      backupPath: null,
    };
  }

  // Create automatic pre-migration backup for on-disk upgrades (when upgrading an existing version >= 1)
  let backupPath = null;
  if (currentVersion > 0 && dbPath && dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    backupPath = `${dbPath}.pre-v${targetVersion}.bak`;
    try {
      // Preserve an earlier explicit pre-upgrade snapshot if the caller made
      // one before running schema initialisers.
      if (!fs.existsSync(backupPath)) fs.copyFileSync(dbPath, backupPath);
    } catch {
      backupPath = null;
    }
  }

  const appliedNow = [];
  for (const mig of pending) {
    const ver = Number(mig.version);
    const timing = dbName === 'books'
      ? createSchemaTiming('runMigration', { dbName, version: ver, name: String(mig.name || `v${ver}`) })
      : null;
    const measure = timing?.measure || ((_phase, operation) => operation());
    const spName = `sp_mig_v${ver}`;
    const nested = Boolean(db.isTransaction);
    let checksum;
    let succeeded = false;
    try {
      checksum = measure('checksumCalculationMs', () => computeMigrationChecksum(mig));
      measure('transactionSetupMs', () => {
        if (nested) db.exec(`SAVEPOINT ${spName};`);
        else db.exec('BEGIN IMMEDIATE;');
      });
      try {
        measure('migrationExecutionMs', () => {
          if (typeof mig.up === 'function') mig.up(db);
        });
        measure('migrationRecordInsertionMs', () => db.prepare(
          `INSERT OR REPLACE INTO schema_migrations (version, name, checksum, app_version, applied_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(ver, String(mig.name || `v${ver}`), checksum, String(appVersion || '1.0.0'), utcNowIso()));
        measure('commitOrSavepointReleaseMs', () => {
          if (nested) db.exec(`RELEASE SAVEPOINT ${spName};`);
          else db.exec('COMMIT;');
        });
        measure('schemaVersionUpdateMs', () => db.exec(`PRAGMA user_version = ${ver};`));
        appliedNow.push({ version: ver, name: mig.name, checksum });
        succeeded = true;
      } catch (err) {
        try {
          if (nested) db.exec(`ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName};`);
          else db.exec('ROLLBACK;');
        } catch {
          // ignore rollback cleanup errors
        }
        throw err;
      }
    } finally {
      timing?.emit({ success: succeeded });
    }
  }

  return {
    dbName,
    currentVersion: getSchemaVersion(db),
    previousVersion: currentVersion,
    targetVersion,
    migrated: appliedNow.length > 0,
    dryRun: false,
    applied: appliedNow,
    backupPath,
  };
}
