/**
 * Catalog bootstrap and automatic migration from a legacy single-file
 * `ledger.db` into per-system SQLite databases under `systems/` while
 * retaining a pre-split backup.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../ledger/db.js';
import { createCatalog, DEFAULT_DATA_DIR, slugifySystemName } from './catalog.js';

/**
 * Opens the Catalog manager for `dataDir`.
 * If `catalog.db` does not exist yet and a legacy single `ledger.db` exists,
 * automatically splits every ledger in `ledger.db` into its own `systems/<slug>.db`
 * while preserving `ledger.db.pre-split.bak` untouched as a safety backup.
 */
export function openOrMigrateCatalog(dataDir = DEFAULT_DATA_DIR) {
  const resolvedDataDir = path.resolve(dataDir);
  const catalogDbPath = path.join(resolvedDataDir, 'catalog.db');
  const legacyDbPath = path.join(resolvedDataDir, 'ledger.db');
  const legacyAttachmentsDir = path.join(resolvedDataDir, 'attachments');

  if (fs.existsSync(catalogDbPath) || !fs.existsSync(legacyDbPath)) {
    return createCatalog(resolvedDataDir);
  }

  fs.mkdirSync(path.join(resolvedDataDir, 'systems'), { recursive: true });

  // 1. Preserve a clean backup of the legacy database
  const backupPath = path.join(resolvedDataDir, 'ledger.db.pre-split.bak');
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(legacyDbPath, backupPath);
  }

  // 2. Open legacy DB (also runs any pending schema migrations cleanly)
  const legacyDb = createDatabase(legacyDbPath, { attachmentsDir: legacyAttachmentsDir });
  let legacyLedgers = [];
  let legacyAdmins = [];
  let legacySysSettings = null;
  let legacyUserAccess = new Map();

  try {
    legacyLedgers = legacyDb
      .prepare(
        `SELECT id, name, currency, accounting_method AS accountingMethod,
                fiscal_year_start AS fiscalYearStart, fiscal_year_end AS fiscalYearEnd,
                description, is_archived AS isArchived
         FROM ledgers ORDER BY id ASC`
      )
      .all();

    legacyAdmins = legacyDb
      .prepare(
        `SELECT username, display_name AS displayName, password_hash AS passwordHash,
                has_default_password AS hasDefaultPassword
         FROM users WHERE role = 'admin' AND is_disabled = 0 ORDER BY id ASC`
      )
      .all();

    legacySysSettings = legacyDb
      .prepare(
        `SELECT country, timezone, locale, date_format AS dateFormat,
                time_format AS timeFormat, default_currency AS defaultCurrency
         FROM system_settings WHERE id = 1`
      )
      .get();

    const accessRows = legacyDb
      .prepare('SELECT user_id AS userId, ledger_id AS ledgerId FROM user_ledger_access')
      .all();
    for (const r of accessRows) {
      const uid = Number(r.userId);
      if (!legacyUserAccess.has(uid)) legacyUserAccess.set(uid, new Set());
      legacyUserAccess.get(uid).add(Number(r.ledgerId));
    }

    // Flush WAL into main file before cloning
    try {
      legacyDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore if not WAL
    }
  } finally {
    legacyDb.close();
  }

  // 3. Create catalog.db without auto-seeding default system yet
  const catalog = createCatalog(resolvedDataDir, { skipAutoSeed: true });

  // Carry over existing admin user(s) into catalog_users so current passwords work immediately
  for (const adm of legacyAdmins) {
    catalog.seedCatalogAdminFromHash(adm);
  }
  catalog.ensureDefaultCatalogAdmin();

  if (legacySysSettings) {
    try {
      catalog.updateCatalogSettings(legacySysSettings, 'migration');
    } catch {
      // keep AU defaults if legacy had INTL
    }
  }

  const usedSlugs = new Set();
  for (const led of legacyLedgers) {
    const baseSlug = slugifySystemName(led.name);
    let slug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix++;
    }
    usedSlugs.add(slug);

    const dbFilename = `${slug}.db`;
    const attachmentsDirname = path.join(slug, 'attachments');
    const targetDbPath = path.join(catalog.systemsDir, dbFilename);
    const targetAttDir = path.join(catalog.systemsDir, attachmentsDirname);
    fs.mkdirSync(targetAttDir, { recursive: true });

    // Clone legacy DB and prune everything belonging to other ledgers
    fs.copyFileSync(legacyDbPath, targetDbPath);
    const sysDb = createDatabase(targetDbPath, { attachmentsDir: targetAttDir });
    try {
      const keepId = Number(led.id);
      const otherIds = legacyLedgers
        .map((l) => Number(l.id))
        .filter((id) => id !== keepId);

      // Copy matching attachment files for this ledger
      const attKeys = sysDb
        .prepare('SELECT DISTINCT storage_key AS storageKey FROM entry_attachments WHERE ledger_id = ?')
        .all(keepId)
        .map((r) => r.storageKey);
      for (const key of attKeys) {
        const src = path.join(legacyAttachmentsDir, key);
        const dst = path.join(targetAttDir, key);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          fs.copyFileSync(src, dst);
        }
      }

      sysDb.exec('BEGIN IMMEDIATE;');
      try {
        for (const oid of otherIds) {
          sysDb.prepare('DELETE FROM journal_entries WHERE ledger_id = ?').run(oid);
          sysDb.prepare('DELETE FROM accounts WHERE ledger_id = ?').run(oid);
          sysDb.prepare('DELETE FROM ledgers WHERE id = ?').run(oid);
        }

        // Prune users who did not have access to this ledger
        const allUsers = sysDb
          .prepare('SELECT id, role, all_systems_access AS allSystemsAccess FROM users')
          .all();
        for (const u of allUsers) {
          const uid = Number(u.id);
          const allowed =
            u.role === 'admin' ||
            Boolean(u.allSystemsAccess) ||
            (legacyUserAccess.get(uid)?.has(keepId) ?? false);
          if (!allowed) {
            sysDb.prepare('DELETE FROM users WHERE id = ?').run(uid);
          }
        }
        sysDb.prepare('DELETE FROM sessions').run();
        sysDb.prepare('UPDATE users SET all_systems_access = 1').run();
        sysDb.prepare('DELETE FROM user_ledger_access').run();
        sysDb.exec('COMMIT;');
      } catch (err) {
        sysDb.exec('ROLLBACK;');
        throw err;
      }
    } finally {
      sysDb.close();
    }

    const isTutorial = /^tutorial:/i.test(led.name);
    catalog.registerExistingSystemFile({
      slug,
      name: led.name,
      dbFilename,
      attachmentsDirname,
      currency: led.currency || 'AUD',
      accountingMethod: led.accountingMethod || 'accrual',
      fiscalYearStart: led.fiscalYearStart || '',
      fiscalYearEnd: led.fiscalYearEnd || '',
      description: led.description || '',
      isArchived: Boolean(led.isArchived),
      isTutorial,
    });
  }

  catalog.ensureDefaultSystemExists();
  return catalog;
}
