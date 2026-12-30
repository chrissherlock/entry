/**
 * Hybrid Module Registry & Lifecycle Service (#23).
 *
 * Manages both built-in first-party modules and externally deployed ERP
 * applications per ledger. Disabling or removing a module never deletes or
 * mutates posted financial history.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';

export const BUILTIN_FIRST_PARTY_MODULES = Object.freeze([
  { moduleKey: 'periods', name: 'Fiscal Periods & Close', category: 'controls', context: 'all' },
  { moduleKey: 'assets', name: 'Fixed Assets & Prepaids', category: 'schedules', context: 'business' },
  { moduleKey: 'approvals', name: '4-Eyes Internal Controls', category: 'controls', context: 'business' },
  { moduleKey: 'inventory', name: 'Inventory & COGS', category: 'operations', context: 'business' },
  { moduleKey: 'payroll', name: 'Payroll Register', category: 'operations', context: 'business' },
  { moduleKey: 'tax', name: 'Tax & GST / BAS', category: 'compliance', context: 'all' },
  { moduleKey: 'loan_audit', name: 'Loan & Offset Audit', category: 'personal', context: 'personal' },
  { moduleKey: 'novated_leases', name: 'Novated Leases', category: 'personal', context: 'personal' },
]);

function ensureModulesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS installed_modules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      module_key TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      deployment_mode TEXT NOT NULL DEFAULT 'first_party'
        CHECK (deployment_mode IN ('first_party', 'external')),
      version TEXT NOT NULL DEFAULT '1.0.0',
      api_version TEXT NOT NULL DEFAULT '1',
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, module_key)
    );
  `);
}

function mapModuleRow(row) {
  if (!row) return null;
  let capabilities = [];
  let config = {};
  try {
    capabilities = JSON.parse(row.capabilities_json || '[]');
  } catch {
    capabilities = [];
  }
  try {
    config = JSON.parse(row.config_json || '{}');
  } catch {
    config = {};
  }
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    moduleKey: row.module_key,
    name: row.name,
    deploymentMode: row.deployment_mode,
    version: row.version,
    apiVersion: row.api_version,
    capabilities,
    status: row.status,
    config,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createModuleRegistry(db, { ledger, audit } = {}) {
  ensureModulesSchema(db);

  function ensureBuiltinModulesSeeded(ledgerId) {
    const existingKeys = new Set(
      db
        .prepare('SELECT module_key AS moduleKey FROM installed_modules WHERE ledger_id = ?')
        .all(ledgerId)
        .map((r) => String(r.moduleKey).toLowerCase())
    );
    const nowIso = utcNowIso();
    const insert = db.prepare(
      `INSERT OR IGNORE INTO installed_modules (
        ledger_id, module_key, name, deployment_mode, version, api_version,
        capabilities_json, status, config_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'first_party', '1.0.0', '1', ?, 'enabled', ?, ?, ?)`
    );
    for (const mod of BUILTIN_FIRST_PARTY_MODULES) {
      if (!existingKeys.has(mod.moduleKey)) {
        insert.run(
          ledgerId,
          mod.moduleKey,
          mod.name,
          JSON.stringify([mod.category]),
          JSON.stringify({ context: mod.context }),
          nowIso,
          nowIso
        );
      }
    }
  }

  function listModules(ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    ensureBuiltinModulesSeeded(active.id);
    return db
      .prepare('SELECT * FROM installed_modules WHERE ledger_id = ? ORDER BY deployment_mode ASC, module_key ASC')
      .all(active.id)
      .map(mapModuleRow);
  }

  function registerModule(
    {
      moduleKey,
      name,
      deploymentMode = 'external',
      version = '1.0.0',
      apiVersion = '1',
      capabilities = [],
      config = {},
    } = {},
    ledgerId = null,
    actor = null
  ) {
    const active = ledger.resolveLedger(ledgerId);
    ensureBuiltinModulesSeeded(active.id);
    const cleanKey = String(moduleKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    if (!cleanKey) throw new LedgerError('Valid moduleKey is required.', 400);
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new LedgerError('Module name is required.', 400);
    const mode = deploymentMode === 'first_party' ? 'first_party' : 'external';
    const cleanApiVer = String(apiVersion || '1').trim();
    if (cleanApiVer !== '1') {
      throw new LedgerError(`Unsupported module apiVersion "${cleanApiVer}". Supported: "1".`, 400);
    }

    return runInTransaction(db, () => {
      const nowIso = utcNowIso();
      db.prepare(
        `INSERT INTO installed_modules (
          ledger_id, module_key, name, deployment_mode, version, api_version,
          capabilities_json, status, config_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'enabled', ?, ?, ?)
        ON CONFLICT (ledger_id, module_key) DO UPDATE SET
          name = excluded.name,
          version = excluded.version,
          capabilities_json = excluded.capabilities_json,
          config_json = excluded.config_json,
          updated_at = excluded.updated_at`
      ).run(
        active.id,
        cleanKey,
        cleanName,
        mode,
        String(version || '1.0.0').trim(),
        cleanApiVer,
        JSON.stringify(Array.isArray(capabilities) ? capabilities : []),
        JSON.stringify(config && typeof config === 'object' ? config : {}),
        nowIso,
        nowIso
      );

      const saved = mapModuleRow(
        db
          .prepare('SELECT * FROM installed_modules WHERE ledger_id = ? AND module_key = ?')
          .get(active.id, cleanKey)
      );
      if (audit && actor) {
        audit.record({
          actor,
          action: 'module.register',
          targetType: 'system',
          targetId: saved.id,
          targetLabel: `${saved.name} (${saved.moduleKey})`,
          details: { moduleKey: saved.moduleKey, deploymentMode: saved.deploymentMode, version: saved.version },
        });
      }
      return saved;
    });
  }

  function setModuleStatus(moduleKey, status, ledgerId = null, actor = null) {
    const active = ledger.resolveLedger(ledgerId);
    ensureBuiltinModulesSeeded(active.id);
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (cleanStatus !== 'enabled' && cleanStatus !== 'disabled') {
      throw new LedgerError('Module status must be "enabled" or "disabled".', 400);
    }
    const existing = db
      .prepare('SELECT * FROM installed_modules WHERE ledger_id = ? AND module_key = ?')
      .get(active.id, String(moduleKey || '').trim().toLowerCase());
    if (!existing) throw new LedgerError(`Module "${moduleKey}" not found.`, 404);

    return runInTransaction(db, () => {
      db.prepare('UPDATE installed_modules SET status = ?, updated_at = ? WHERE id = ?').run(
        cleanStatus,
        utcNowIso(),
        existing.id
      );
      const updated = mapModuleRow(
        db.prepare('SELECT * FROM installed_modules WHERE id = ?').get(existing.id)
      );
      if (audit && actor) {
        audit.record({
          actor,
          action: 'module.status_change',
          targetType: 'system',
          targetId: updated.id,
          targetLabel: `${updated.name} (${updated.moduleKey})`,
          details: { moduleKey: updated.moduleKey, from: existing.status, to: cleanStatus },
        });
      }
      return updated;
    });
  }

  return {
    listModules,
    registerModule,
    setModuleStatus,
  };
}
