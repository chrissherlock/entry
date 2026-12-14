#!/usr/bin/env node
/**
 * Legacy Operational Retirement Operator CLI (Stages 3 & 4 — Issue #64).
 *
 * Usage:
 *   node scripts/retire-legacy-operational.mjs --db data/systems/my-books.db --mode inspect
 *   node scripts/retire-legacy-operational.mjs --db data/systems/my-books.db --mode archive --out legacy-archive.json
 *   node scripts/retire-legacy-operational.mjs --db data/systems/my-books.db --mode drop-stage4 --dry-run
 *   ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1 node scripts/retire-legacy-operational.mjs --db data/systems/my-books.db --mode drop-stage4 --confirm
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectLegacyOperationalTables } from '../src/models/ledger/legacy-parity.js';
import {
  exportLegacyOperationalArchive,
  executeStage4LegacyTableDrop,
} from '../src/models/ledger/legacy-retirement.js';

function parseArgs(argv) {
  const args = { mode: 'inspect', db: '', out: '', dryRun: false, confirm: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--db') args.db = argv[++i] || '';
    else if (a === '--mode') args.mode = argv[++i] || 'inspect';
    else if (a === '--out') args.out = argv[++i] || '';
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--confirm') args.confirm = true;
  }
  return args;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.db) {
  console.error('Usage: node scripts/retire-legacy-operational.mjs --db <path/to/books.db> --mode inspect|archive|drop-stage4 [--out <file>] [--dry-run] [--confirm]');
  process.exit(2);
}

const dbPath = path.resolve(opts.db);
if (!fs.existsSync(dbPath)) {
  console.error(`Database file not found: ${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
try {
  if (opts.mode === 'inspect') {
    console.log(JSON.stringify(inspectLegacyOperationalTables(db), null, 2));
  } else if (opts.mode === 'archive') {
    const archive = exportLegacyOperationalArchive(db);
    const outPath = path.resolve(opts.out || `${dbPath}.legacy-archive.json`);
    fs.writeFileSync(outPath, `${JSON.stringify(archive, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ archivedTo: outPath, totalRows: archive.totalRows, archiveHash: archive.archiveHash }, null, 2));
  } else if (opts.mode === 'drop-stage4') {
    if (!opts.dryRun && opts.confirm) {
      const backupPath = `${dbPath}.pre-stage4-drop.bak`;
      fs.copyFileSync(dbPath, backupPath);
      console.error(`Created pre-drop backup: ${backupPath}`);
    }
    const result = executeStage4LegacyTableDrop(db, {
      dryRun: opts.dryRun,
      confirmDrop: opts.confirm,
    });
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error(`Unknown --mode "${opts.mode}". Use inspect, archive, or drop-stage4.`);
    process.exit(2);
  }
} finally {
  db.close();
}
