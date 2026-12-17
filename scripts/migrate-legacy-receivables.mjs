#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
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
  const sourceDb = new DatabaseSync(String(args['source-db']));
  const targetDb = openReceivablesDatabase(String(args['target-db']));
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
