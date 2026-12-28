#!/usr/bin/env node
/**
 * Local offline break-glass recovery CLI for Catalog Administrator lockout (#712).
 *
 * Preconditions:
 * 1. Stop the Entry application service before running against a live data directory.
 * 2. Take a full filesystem backup of <data-dir>/catalog.db before proceeding.
 * 3. Provide the replacement password via ENTRY_BREAK_GLASS_NEW_PASSWORD (never argv).
 *
 * Usage:
 *   ENTRY_BREAK_GLASS_NEW_PASSWORD="<strong-password>" \
 *   node scripts/recover-catalog-admin.js \
 *     --data-dir /path/to/data \
 *     --username admin \
 *     --reason "Lost all active admin credentials after host recovery" \
 *     --confirm-offline
 */

import fs from 'node:fs';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';

function parseArgs(argv) {
  const args = { dataDir: '', username: '', reason: '', confirmOffline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--data-dir') args.dataDir = String(argv[++i] || '').trim();
    else if (a === '--username') args.username = String(argv[++i] || '').trim();
    else if (a === '--reason') args.reason = String(argv[++i] || '').trim();
    else if (a === '--confirm-offline') args.confirmOffline = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dataDir) {
    console.error('Error: --data-dir is required.');
    process.exit(1);
  }
  const resolvedDataDir = path.resolve(args.dataDir);
  const catalogDbPath = path.join(resolvedDataDir, 'catalog.db');
  if (!fs.existsSync(catalogDbPath)) {
    console.error(`Error: Refusing recovery — catalog.db does not exist at ${catalogDbPath}.`);
    process.exit(1);
  }
  const newPassword = String(process.env.ENTRY_BREAK_GLASS_NEW_PASSWORD || '');
  if (!newPassword) {
    console.error('Error: ENTRY_BREAK_GLASS_NEW_PASSWORD environment variable is required.');
    process.exit(1);
  }
  const catalog = createCatalog(resolvedDataDir);
  try {
    const result = catalog.recoverCatalogAdminBreakGlass({
      username: args.username,
      newPassword,
      operatorReason: args.reason,
      confirmLocalOfflineAuthority: args.confirmOffline,
    });
    console.log(JSON.stringify({
      status: 'recovered',
      adminId: result.id,
      username: result.username,
      wasDisabled: result.wasDisabled,
      note: 'Rotate this credential after interactive login and verify /api/v1/catalog/audit-events/integrity.',
    }));
  } finally {
    await catalog.closeAll();
  }
}

main().catch((err) => {
  console.error(`Break-glass recovery failed: ${err?.message || err}`);
  process.exit(1);
});
