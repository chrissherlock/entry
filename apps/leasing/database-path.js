import fs from 'node:fs';
import path from 'node:path';

/**
 * Resolve the standalone Leasing service's own persistent database.
 *
 * Explicit LEASING_DB_PATH always wins. Developer checkouts retain the
 * historical release-relative data/leasing.sqlite default. Production
 * deployments use a stable location beneath DATA_DIR (or /var/lib/entry).
 * An existing legacy production database is never moved or silently bypassed:
 * the operator must explicitly select it or perform a separately verified
 * migration before the service can create a new database.
 */
export function resolveStandaloneLeasingDatabasePath({
  env = process.env,
  releaseRoot = path.resolve('.'),
  existsSync = fs.existsSync,
} = {}) {
  if (typeof env.LEASING_DB_PATH === 'string' && env.LEASING_DB_PATH.length > 0) {
    return env.LEASING_DB_PATH;
  }

  const legacyPath = path.resolve(releaseRoot, 'data', 'leasing.sqlite');
  const runtimeMode = String(env.NODE_ENV || '').trim().toLowerCase();
  const production = env.ENTRY_SYSTEM_WIDE === '1'
    || runtimeMode === 'production'
    || runtimeMode === 'prod';

  if (!production) return legacyPath;

  const dataRoot = typeof env.DATA_DIR === 'string' && env.DATA_DIR.length > 0
    ? path.resolve(env.DATA_DIR)
    : '/var/lib/entry';
  const stablePath = path.join(dataRoot, 'leasing', 'standalone.sqlite');
  const legacyExists = existsSync(legacyPath);
  const stableExists = existsSync(stablePath);

  if (legacyExists) {
    const reason = stableExists
      ? 'both the legacy release-relative database and the stable database exist'
      : 'the legacy release-relative database exists but the stable database does not';
    throw new Error(
      'Standalone Leasing database migration requires operator resolution: ' + reason + '. '
      + 'No database was moved or opened. Set LEASING_DB_PATH explicitly to the verified database, '
      + 'or complete a separately backed-up and verified migration to ' + stablePath + '. '
      + 'The legacy database is retained at ' + legacyPath + '.'
    );
  }

  return stablePath;
}
