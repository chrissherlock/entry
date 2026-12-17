#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import { migrateLegacyReceivables } from '../apps/receivables/migrate-legacy.js';

function readArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--confirm' || key === '--dry-run') args[key.slice(2)] = true;
    else if (key.startsWith('--')) args[key.slice(2)] = argv[++i];
  }
  return args;
}

const args = readArgs(process.argv);
if (!args['source-db'] || !args['target-db'] || !args['ledger-id']) {
  process.stderr.write('Usage: node scripts/migrate-legacy-receivables.mjs --source-db <books.db> --target-db <receivables.db> --ledger-id <id> [--dry-run|--confirm]\n');
  process.exitCode = 2;
} else {
  const sourcePath = path.resolve(String(args['source-db']));
  const targetPath = path.resolve(String(args['target-db']));
  if (sourcePath === targetPath) {
    process.stderr.write('Receivables migration failed: source and target database paths must be different.\\n');
    process.exitCode = 1;
  } else {
  // Enforce the documented one-way boundary at the SQLite connection level:
  // the legacy Books source cannot be modified by this migration process.
  const sourceDb = new DatabaseSync(sourcePath, { readOnly: true });
  const targetDb = openReceivablesDatabase(targetPath);
  try {
    const dryRun = !args.confirm || Boolean(args['dry-run']);
    const result = migrateLegacyReceivables({
      sourceDb,
      targetDb,
      ledgerId: Number(args['ledger-id']),
      dryRun,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!dryRun && result.sourceArBalanceCents !== result.targetArBalanceCents) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`Receivables migration failed: ${error.message}\n`);
    process.exitCode = 1;
  } finally {
    try { sourceDb.close(); } catch { /* already closed */ }
    try { targetDb.close(); } catch { /* already closed */ }
  }
  }
}
