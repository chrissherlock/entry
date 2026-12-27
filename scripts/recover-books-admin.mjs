#!/usr/bin/env node
/**
 * Explicit, auditable Books administrator break-glass recovery CLI (#709).
 *
 * Usage:
 *   node scripts/recover-books-admin.mjs \
 *     --db /path/to/books.db \
 *     --username <existing-username> \
 *     --operator <operator-identity> \
 *     --reason "<audit reason>"
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { recoverBooksAdministrator } from '../src/models/ledger/db.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--allow-when-admin-exists') {
      args.allowWhenAdminExists = true;
      continue;
    }
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        throw new Error(`Missing value for option --${key}`);
      }
      args[key] = val;
      i += 1;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = String(args.db || '').trim();
  const targetUsername = String(args.username || '').trim();
  const operatorActor = String(args.operator || '').trim();
  const reason = String(args.reason || '').trim();

  if (!dbPath || !targetUsername || !operatorActor || !reason) {
    console.error('Usage: node scripts/recover-books-admin.mjs --db <path> --username <user> --operator <actor> --reason "<reason>" [--allow-when-admin-exists]');
    process.exit(1);
  }

  const resolvedDbPath = path.resolve(dbPath);
  if (!fs.existsSync(resolvedDbPath)) {
    console.error(`Error: Books database not found at ${resolvedDbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(resolvedDbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    const result = recoverBooksAdministrator(db, {
      targetUsername,
      operatorActor,
      reason,
      allowWhenAdminExists: Boolean(args.allowWhenAdminExists),
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  console.error(JSON.stringify({
    error: error?.message || 'Administrator recovery failed.',
    code: error?.code || 'BOOKS_ADMIN_RECOVERY_FAILED',
  }));
  process.exit(1);
}
