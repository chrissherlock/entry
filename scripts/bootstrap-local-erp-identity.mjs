#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapLocalErpIdentity } from '../src/models/auth/local-erp-identity.js';

function parseArguments(argv) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--confirm') {
      if (flags.has(arg)) throw new Error(`Argument ${arg} may be supplied only once.`);
      flags.add(arg);
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      if (flags.has('--help')) throw new Error('Help may be requested only once.');
      flags.add('--help');
      continue;
    }
    if (!['--database', '--actor', '--reason'].includes(arg)) {
      throw new Error(`Unsupported argument: ${arg}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`A value is required after ${arg}.`);
    }
    if (values.has(arg)) throw new Error(`Argument ${arg} may be supplied only once.`);
    values.set(arg, value);
    index += 1;
  }
  return { values, flags };
}

function usage() {
  return [
    'Explicitly bootstrap the immutable ERP identity for a single-database Books installation.',
    '',
    'Usage:',
    '  npm run identity:bootstrap-local -- --database /absolute/path/to/books.db --actor "operator" --reason "why this installation is being initialised" --confirm',
    '',
    'The command generates the UUID itself. It never accepts a caller-supplied GUID.',
    'It refuses Catalog databases, non-Books databases, symlinks, missing files and repeat bootstrap.',
    'Normal application startup never inserts or repairs the local identity.',
  ].join('\n');
}

function sameFileIdentity(left, right) {
  return Boolean(left && right && left.dev === right.dev && left.ino === right.ino);
}

function inspectEligibleBooksDatabase(db) {
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all().map((row) => row.name));
  if (['systems', 'erp_modules', 'catalog_erp_identities'].some((name) => tables.has(name))) {
    throw new Error('The selected database is a Catalog database, not a single-database Books installation.');
  }
  for (const required of ['accounts', 'journal_entries', 'users']) {
    if (!tables.has(required)) {
      throw new Error(`The selected database is not an eligible Books database (missing ${required}).`);
    }
  }
}

function rejectCatalogManagedBooksPath(databasePath) {
  let directory = path.dirname(databasePath);
  for (let depth = 0; depth < 8; depth += 1) {
    if (['systems', 'erps'].includes(path.basename(directory).toLowerCase())) {
      throw new Error('The selected database is inside a Catalog-managed systems/ERP directory.');
    }
    const catalogPath = path.join(directory, 'catalog.db');
    if (fs.existsSync(catalogPath)) {
      const stat = fs.lstatSync(catalogPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('An ancestor Catalog database path is unsafe; bootstrap was refused.');
      }
      const catalogDb = new DatabaseSync(catalogPath, { readOnly: true, timeout: 5000 });
      try {
        const hasSystems = Boolean(catalogDb.prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'systems'"
        ).get());
        if (hasSystems) {
          const columns = new Set(catalogDb.prepare('PRAGMA table_info(systems)').all().map((row) => row.name));
          if (!columns.has('db_filename')) {
            throw new Error('An ancestor Catalog database has an unsupported systems schema; bootstrap was refused.');
          }
          const rows = catalogDb.prepare('SELECT db_filename FROM systems').all();
          const isManaged = rows.some((row) => (
            path.resolve(directory, 'systems', String(row.db_filename || '')) === databasePath
          ));
          if (isManaged) {
            throw new Error('The selected Books database is registered to an ancestor Catalog; local bootstrap is prohibited.');
          }
        }
      } finally {
        catalogDb.close();
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
}

export function runLocalErpIdentityBootstrap(argv = process.argv.slice(2)) {
  const { values, flags } = parseArguments(argv);
  if (flags.has('--help')) {
    process.stdout.write(`${usage()}\n`);
    return null;
  }
  const databaseArgument = values.get('--database');
  const actor = values.get('--actor');
  const reason = values.get('--reason');
  if (!databaseArgument || !actor || !reason || !flags.has('--confirm')) {
    throw new Error(`--database, --actor, --reason and explicit --confirm are required.\n\n${usage()}`);
  }
  if (databaseArgument === ':memory:') {
    throw new Error('A persistent on-disk Books database is required; :memory: cannot be bootstrapped.');
  }
  if (!path.isAbsolute(databaseArgument)) {
    throw new Error('--database must be an absolute path to the existing Books database.');
  }
  const databasePath = path.resolve(databaseArgument);
  const before = fs.lstatSync(databasePath);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error('The selected database path must be an existing regular file, not a symlink.');
  }
  if (fs.realpathSync(databasePath) !== databasePath) {
    throw new Error('The selected database path must not traverse a symlinked or non-canonical directory.');
  }
  rejectCatalogManagedBooksPath(databasePath);

  const inspection = new DatabaseSync(databasePath, { readOnly: true, timeout: 5000 });
  try {
    inspectEligibleBooksDatabase(inspection);
  } finally {
    inspection.close();
  }
  const afterInspection = fs.lstatSync(databasePath);
  if (fs.realpathSync(databasePath) !== databasePath || !sameFileIdentity(before, afterInspection)) {
    throw new Error('The Books database file changed during read-only eligibility inspection; bootstrap was refused.');
  }

  const db = new DatabaseSync(databasePath, { timeout: 5000 });
  try {
    const beforeWrite = fs.lstatSync(databasePath);
    if (fs.realpathSync(databasePath) !== databasePath || !sameFileIdentity(before, beforeWrite)) {
      throw new Error('The Books database file changed before bootstrap; bootstrap was refused.');
    }
    inspectEligibleBooksDatabase(db);
    const identity = bootstrapLocalErpIdentity(db, { actor, reason });
    process.stdout.write(`Local ERP identity bootstrapped successfully: ${identity.erpGuid}\n`);
    process.stdout.write('The identity and operator audit record were committed atomically.\n');
    return identity;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runLocalErpIdentityBootstrap();
  } catch (error) {
    process.stderr.write(`Local ERP identity bootstrap refused: ${error.message}\n`);
    process.exitCode = 1;
  }
}
