#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  applyCatalogErpIdentityMigrationV1,
  planCatalogErpIdentityMigrationV1,
} from '../src/models/catalog/erp-identity-migration.js';

const USAGE = `Usage:
  node scripts/migrate-catalog-erp-identities.mjs --catalog <catalog.db> [--dry-run]
  node scripts/migrate-catalog-erp-identities.mjs --catalog <catalog.db> --apply
    --confirm-catalog-identity-migration --backup <backup.db>

Dry-run is the default and opens the Catalog read-only.
Apply requires an explicit confirmation flag and a verified backup outside the
Catalog directory. Stop Entry and all Catalog writers before applying.
`;

function parseArgs(argv) {
  const options = {
    catalog: null,
    backup: null,
    apply: false,
    dryRun: false,
    confirm: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (argument === '--catalog' || argument === '--backup') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a path.`);
      options[argument === '--catalog' ? 'catalog' : 'backup'] = value;
      index += 1;
    } else if (argument === '--apply') {
      options.apply = true;
    } else if (argument === '--dry-run') {
      options.dryRun = true;
    } else if (argument === '--confirm-catalog-identity-migration') {
      options.confirm = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (options.help) return options;
  if (!options.catalog) throw new Error('--catalog is required.');
  if (options.apply && options.dryRun) throw new Error('--apply and --dry-run cannot be used together.');
  if (options.apply && !options.confirm) throw new Error('--apply requires --confirm-catalog-identity-migration.');
  if (options.apply && !options.backup) throw new Error('--apply requires --backup with a new path outside the Catalog directory.');
  if (!options.apply && (options.confirm || options.backup)) {
    throw new Error('--confirm-catalog-identity-migration and --backup are valid only with --apply.');
  }
  return options;
}

function quoteIdentifier(value) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function tableRowCounts(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((row) => row.name);
  return Object.fromEntries(tables.map((table) => [
    table,
    Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get().count),
  ]));
}

function assertCatalogFile(catalogPath) {
  const stat = fs.lstatSync(catalogPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Catalog path must be an existing regular file, not a symlink or other filesystem object.');
  }
  return fs.realpathSync(catalogPath);
}

function assertBackupPath(catalogPath, backupPath) {
  const resolved = path.resolve(backupPath);
  const catalogDirectory = path.dirname(catalogPath);
  const lexicalRelative = path.relative(catalogDirectory, resolved);
  if (lexicalRelative === '' || (!lexicalRelative.startsWith('..' + path.sep) && lexicalRelative !== '..' && !path.isAbsolute(lexicalRelative))) {
    throw new Error('Backup path must be outside the Catalog directory.');
  }
  if (fs.existsSync(resolved)) throw new Error('Backup path already exists; refusing to overwrite it.');
  const backupDirectory = path.dirname(resolved);
  const directoryStat = fs.lstatSync(backupDirectory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    throw new Error('Backup parent must be an existing real directory, not a symlink.');
  }
  const realCatalogDirectory = fs.realpathSync(catalogDirectory);
  const realBackupDirectory = fs.realpathSync(backupDirectory);
  const relative = path.relative(realCatalogDirectory, realBackupDirectory);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('Backup path must be outside the Catalog directory.');
  }
  return path.join(realBackupDirectory, path.basename(resolved));
}

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function verifyBackup(sourceDb, backupPath) {
  const sourceCounts = tableRowCounts(sourceDb);
  const backupDb = new DatabaseSync(backupPath, { readOnly: true, timeout: 5000 });
  try {
    const integrity = backupDb.prepare('PRAGMA integrity_check').all()
      .map((row) => Object.values(row)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') {
      throw new Error(`Backup integrity_check failed: ${JSON.stringify(integrity)}`);
    }
    const violations = backupDb.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error(`Backup foreign_key_check failed: ${JSON.stringify(violations)}`);
    const backupCounts = tableRowCounts(backupDb);
    if (JSON.stringify(backupCounts) !== JSON.stringify(sourceCounts)) {
      throw new Error(`Backup table row counts do not match the source: ${JSON.stringify({ sourceCounts, backupCounts })}`);
    }
    return { integrity: 'ok', foreignKeyViolations: 0, tableRowCounts: backupCounts };
  } finally {
    backupDb.close();
  }
}

async function createVerifiedBackup(sourceDb, catalogPath, requestedBackupPath) {
  const backupPath = assertBackupPath(catalogPath, requestedBackupPath);
  const escaped = backupPath.replaceAll("'", "''");
  sourceDb.exec(`VACUUM INTO '${escaped}'`);
  fs.chmodSync(backupPath, 0o600);
  const stat = fs.statSync(backupPath);
  if (!stat.isFile() || stat.size === 0) throw new Error('SQLite did not create a non-empty backup file.');
  const verification = verifyBackup(sourceDb, backupPath);
  return {
    path: backupPath,
    bytes: stat.size,
    mode: '0600',
    sha256: await sha256File(backupPath),
    ...verification,
  };
}

export async function runCatalogErpIdentityMigrationCommand(argv) {
  const options = parseArgs(argv);
  if (options.help) return { help: USAGE };

  const catalogPath = assertCatalogFile(path.resolve(options.catalog));
  if (!options.apply) {
    const db = new DatabaseSync(catalogPath, { readOnly: true, timeout: 5000 });
    try {
      db.exec('PRAGMA query_only = ON');
      const plan = planCatalogErpIdentityMigrationV1(db);
      return { mode: 'dry-run', catalog: catalogPath, plan };
    } finally {
      db.close();
    }
  }

  const db = new DatabaseSync(catalogPath, { timeout: 5000 });
  let verifiedBackupPath = null;
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const plan = planCatalogErpIdentityMigrationV1(db);
    if (!plan.healthy) {
      const error = new Error('Catalog identity preflight has conflicts; no backup or migration apply was attempted.');
      error.details = plan;
      throw error;
    }
    if (plan.alreadyApplied) {
      return { mode: 'apply', catalog: catalogPath, alreadyApplied: true, verification: plan.verification };
    }
    // PRAGMA data_version changes when another connection commits. Capture
    // it immediately before the verified snapshot, then require the same
    // value after BEGIN IMMEDIATE so a concurrent Catalog write cannot make
    // the recovery backup stale relative to the state being migrated.
    const backupDataVersion = Number(db.prepare('PRAGMA data_version').get().data_version);
    const backup = await createVerifiedBackup(db, catalogPath, options.backup);
    verifiedBackupPath = backup.path;
    const migration = applyCatalogErpIdentityMigrationV1(db, {
      expectedDataVersion: backupDataVersion,
    });
    return { mode: 'apply', catalog: catalogPath, backup, migration };
  } catch (error) {
    if (verifiedBackupPath) {
      error.message += ` Verified backup retained at ${verifiedBackupPath}. Preserve the failed Catalog and stop Entry before following the documented restore procedure.`;
    }
    throw error;
  } finally {
    db.close();
  }
}

async function main() {
  try {
    const result = await runCatalogErpIdentityMigrationCommand(process.argv.slice(2));
    if (result.help) {
      process.stdout.write(result.help);
      return;
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.mode === 'dry-run' && !result.plan.healthy) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(JSON.stringify({
      error: error.message,
      details: error.details || undefined,
    }, null, 2) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
