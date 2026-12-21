#!/usr/bin/env node
/**
 * One-off offline Novated migration from a legacy Books or apps/leases database.
 * Dry-run is the default. The source is always opened read-only and never deleted.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openLeasingDatabase } from '../apps/leasing/db.js';
import { migrateLegacyNovatedToLeasing } from '../apps/leasing/migrate-novated.js';

const USAGE = [
  'Usage:',
  '  node scripts/migrate-novated-to-canonical.mjs --source-db <legacy.db> --target-db <leasing.db> --source-key books|apps-leases',
  '',
  'Dry-run (default):',
  '  node scripts/migrate-novated-to-canonical.mjs --source-db data/systems/<slug>.db --target-db data/apps/leasing/<slug>.db --source-key books',
  '',
  'Apply (Entry must be stopped; both databases are backed up first):',
  '  node scripts/migrate-novated-to-canonical.mjs --source-db data/systems/<slug>.db --target-db data/apps/leasing/<slug>.db --source-key books --apply --confirm-offline --backup-dir data/migration-backups',
  '',
  'Run once per legacy origin. Use source-key books for the original Books database',
  'and apps-leases for the former dedicated Lease database. The source is never',
  'modified or deleted. An incomplete report exits non-zero and must be reviewed',
  'before any legacy route, database or table is removed.'
].join('\n');

function parseArgs(argv) {
  const args = { sourceDb: '', targetDb: '', sourceKey: '', backupDir: '', apply: false, confirmOffline: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-db') args.sourceDb = argv[++i] || '';
    else if (arg === '--target-db') args.targetDb = argv[++i] || '';
    else if (arg === '--source-key') args.sourceKey = argv[++i] || '';
    else if (arg === '--backup-dir') args.backupDir = argv[++i] || '';
    else if (arg === '--apply') args.apply = true;
    else if (arg === '--confirm-offline') args.confirmOffline = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return args;
}

function snapshotDatabase(sourcePath, destinationPath) {
  if (fs.existsSync(destinationPath)) throw new Error('Refusing to overwrite backup: ' + destinationPath);
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    // VACUUM INTO captures a consistent SQLite snapshot, including committed WAL content.
    source.prepare('VACUUM INTO ?').run(destinationPath);
  } finally {
    source.close();
  }
  if (!fs.existsSync(destinationPath) || fs.statSync(destinationPath).size === 0) {
    throw new Error('SQLite snapshot was not created: ' + destinationPath);
  }
}

function assertLegacySourceSchema(sourceDb) {
  const tables = new Set(sourceDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name)));
  const missing = ['packaging_accounts', 'novated_leases'].filter((name) => !tables.has(name));
  if (missing.length) throw new Error('Source database is missing required legacy Novated tables: ' + missing.join(', '));
}

function runMigration(sourcePath, targetPath, sourceKey) {
  const sourceDb = new DatabaseSync(sourcePath, { readOnly: true });
  let targetDb;
  try {
    assertLegacySourceSchema(sourceDb);
    targetDb = openLeasingDatabase(targetPath);
    return migrateLegacyNovatedToLeasing(sourceDb, targetDb, sourceKey);
  } finally {
    try { targetDb?.close(); } catch { /* preserve the migration result/error */ }
    sourceDb.close();
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  if (!args.sourceDb || !args.targetDb || !args.sourceKey) throw new Error('Source database, target database and source key are required.\n\n' + USAGE);
  if (!['books', 'apps-leases'].includes(args.sourceKey)) throw new Error('source-key must be exactly books or apps-leases.');

  const sourcePath = path.resolve(args.sourceDb);
  const targetPath = path.resolve(args.targetDb);
  if (!fs.existsSync(sourcePath)) throw new Error('Source database does not exist: ' + sourcePath);
  if (fs.existsSync(targetPath)) {
    const sourceStat = fs.statSync(sourcePath);
    const targetStat = fs.statSync(targetPath);
    if (sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino) {
      throw new Error('Source and target resolve to the same database file.');
    }
  } else if (sourcePath === targetPath) {
    throw new Error('Source and target database paths must be different.');
  }
  if (args.apply && !args.confirmOffline) throw new Error('Apply requires --confirm-offline. Stop Entry and ensure no process has either database open.');
  if (args.apply && !args.backupDir) throw new Error('Apply requires --backup-dir so pre-migration backups have an explicit destination.');

  if (!args.apply) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-migration-'));
    const tempTargetPath = path.join(tempDir, 'canonical-leasing-preview.db');
    try {
      if (fs.existsSync(targetPath)) snapshotDatabase(targetPath, tempTargetPath);
      const report = runMigration(sourcePath, tempTargetPath, args.sourceKey);
      console.log(JSON.stringify({
        mode: 'dry-run', sourceKey: args.sourceKey, sourceDb: sourcePath, targetDb: targetPath,
        persistentTargetChanged: false, report,
      }, null, 2));
      if (report.complete !== true) process.exitCode = 2;
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    return;
  }

  const backupDir = path.resolve(args.backupDir);
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  const sourceBackup = path.join(backupDir, 'novated-' + args.sourceKey + '-source-' + stamp + '.db');
  const targetBackup = fs.existsSync(targetPath)
    ? path.join(backupDir, 'novated-' + args.sourceKey + '-target-' + stamp + '.db')
    : null;

  // Both snapshots must succeed before the target is opened for mutation.
  snapshotDatabase(sourcePath, sourceBackup);
  if (targetBackup) snapshotDatabase(targetPath, targetBackup);
  const report = runMigration(sourcePath, targetPath, args.sourceKey);
  console.log(JSON.stringify({
    mode: 'apply', sourceKey: args.sourceKey, sourceDb: sourcePath, targetDb: targetPath,
    sourcePreserved: true, backup: { source: sourceBackup, target: targetBackup }, report,
  }, null, 2));
  if (report.complete !== true) process.exitCode = 2;
}

try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
