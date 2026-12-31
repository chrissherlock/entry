/**
 * Trusted Inter-Module Reference Pickers (ADR-0036).
 *
 * Allows an operator authorised ONLY within their own module (e.g. `payables:bill:preparer`)
 * to fetch minimal, non-sensitive foreign reference options (tax codes, settlement bank
 * account labels, project codes, stock item codes) over the trusted inter-module boundary
 * without ever holding foreign-module user permissions.
 *
 * Security invariants:
 * 1. Admin Duty sessions are rejected fail-closed (`403 ADMIN_DUTY_OPERATIONAL_BLOCK`).
 * 2. Only `(consumerModule, pickerKey)` pairs declared in `INTER_MODULE_REFERENCE_PICKERS`
 *    are allowed (`403 UNDECLARED_INTER_MODULE_PICKER`).
 * 3. Authorisation checks ONLY consumer-module capabilities (`403 MISSING_MODULE_CAPABILITY`).
 * 4. Minimal field projection strictly strips balances, BSB/account numbers, unit costs,
 *    margins, TFN/ABN, and all ADR-0034 Sensitive Field Groups.
 * 5. Optional modules degrade gracefully to `items: []` when unconfigured.
 */

import { INTER_MODULE_REFERENCE_PICKERS } from './permission-graph.js';

export const TRUSTED_PICKER_KEYS = Object.freeze([
  'books:tax_code',
  'treasury:account',
  'projects:project',
  'stock:item',
]);

export class InterModulePickerError extends Error {
  constructor(message, status = 403, code = 'INTER_MODULE_PICKER_DENIED', details = undefined) {
    super(message);
    this.name = 'InterModulePickerError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Authorises a request for a trusted inter-module reference picker solely against
 * the consumer module's capabilities and the canonical `INTER_MODULE_REFERENCE_PICKERS`
 * allow-list.
 */
export function authorizeInterModulePicker({
  consumerModule,
  pickerKey,
  actorCapabilities = [],
  activeDuty = 'operator',
} = {}) {
  const mod = String(consumerModule || '').trim().toLowerCase();
  const picker = String(pickerKey || '').trim().toLowerCase();

  if (String(activeDuty || '').toLowerCase() === 'admin') {
    throw new InterModulePickerError(
      'Admin Duty sessions cannot access operational reference pickers (ADR-0005 / ADR-0036).',
      403,
      'ADMIN_DUTY_OPERATIONAL_BLOCK',
      { consumerModule: mod, pickerKey: picker },
    );
  }

  if (!TRUSTED_PICKER_KEYS.includes(picker)) {
    throw new InterModulePickerError(
      `Unknown inter-module reference picker "${picker}".`,
      404,
      'UNKNOWN_INTER_MODULE_PICKER',
      { consumerModule: mod, pickerKey: picker },
    );
  }

  // Find all resources in `consumerModule` that declare `picker`
  const declaringResources = Object.entries(INTER_MODULE_REFERENCE_PICKERS)
    .filter(([resKey, pickers]) => resKey.startsWith(`${mod}:`) && pickers.includes(picker))
    .map(([resKey]) => resKey);

  if (declaringResources.length === 0) {
    throw new InterModulePickerError(
      `Module "${mod}" is not declared to consume reference picker "${picker}" (ADR-0036).`,
      403,
      'UNDECLARED_INTER_MODULE_PICKER',
      { consumerModule: mod, pickerKey: picker },
    );
  }

  const capList = Array.isArray(actorCapabilities) ? actorCapabilities : [];
  const matchedCap = capList.find((cap) => {
    const parts = String(cap || '').split(':');
    if (parts.length !== 3) return false;
    const resKey = `${parts[0]}:${parts[1]}`;
    return parts[0] === mod && declaringResources.includes(resKey);
  });

  if (!matchedCap) {
    throw new InterModulePickerError(
      `Missing required "${mod}" module capability to access reference picker "${picker}".`,
      403,
      'MISSING_MODULE_CAPABILITY',
      { consumerModule: mod, pickerKey: picker, requiredResources: declaringResources },
    );
  }

  return {
    allowed: true,
    consumerModule: mod,
    pickerKey: picker,
    authorizedByCapability: matchedCap,
    trustPlane: 'inter_module_trusted_picker',
  };
}

/**
 * Projects raw database rows onto the minimal, non-sensitive ADR-0036 picker schema.
 * Never returns balances, BSB/account numbers, unit costs, COGS, margins, or PII.
 */
export function projectMinimalPickerRows(pickerKey, rawRows = []) {
  const rows = Array.isArray(rawRows) ? rawRows : [];
  if (pickerKey === 'books:tax_code') {
    return rows.map((r) => ({
      id: r.id ?? r.code,
      code: String(r.code || '').trim(),
      label: String(r.name || r.label || r.code || '').trim(),
      rate: Number(r.rate ?? r.rate_bps ?? 0),
      active: r.is_active === undefined ? true : Boolean(r.is_active),
    }));
  }
  if (pickerKey === 'treasury:account') {
    return rows.map((r) => ({
      id: r.id,
      code: String(r.code || r.account_code || `BANK-${r.id}`).trim(),
      label: String(r.name || r.account_name || r.label || `Bank Account ${r.id}`).trim(),
      currency: String(r.currency || 'AUD').trim().toUpperCase(),
      active: r.is_active === undefined ? true : Boolean(r.is_active),
    }));
  }
  if (pickerKey === 'projects:project') {
    return rows.map((r) => ({
      id: r.id,
      code: String(r.code || r.project_code || `PRJ-${r.id}`).trim(),
      label: String(r.name || r.label || r.code || `Project ${r.id}`).trim(),
      active: r.status ? String(r.status).toLowerCase() !== 'archived' : true,
    }));
  }
  if (pickerKey === 'stock:item') {
    return rows.map((r) => ({
      id: r.id,
      code: String(r.sku || r.code || `ITEM-${r.id}`).trim(),
      label: String(r.name || r.label || r.sku || `Item ${r.id}`).trim(),
      active: r.is_active === undefined ? true : Boolean(r.is_active),
    }));
  }
  return [];
}

/**
 * Loads minimal reference picker options from the target module's database over
 * the trusted internal boundary. Optional modules degrade gracefully to `[]`.
 */
export function loadTrustedReferencePicker({ pickerKey, booksDb = null, ledgerId = 1, moduleDbs = {} } = {}) {
  try {
    if (pickerKey === 'books:tax_code') {
      if (!booksDb) return { items: [], optionalModuleAvailable: false };
      const rows = booksDb
        .prepare('SELECT id, code, name, rate, is_active FROM tax_codes WHERE is_active = 1 ORDER BY code ASC')
        .all();
      return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
    }

    if (pickerKey === 'treasury:account') {
      const treasuryDb = moduleDbs.treasury || null;
      if (treasuryDb) {
        try {
          const rows = treasuryDb
            .prepare('SELECT id, name, currency, is_active FROM bank_accounts WHERE is_active = 1 ORDER BY name ASC')
            .all();
          return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
        } catch {
          // fall through to Books cash/bank accounts fallback
        }
      }
      if (!booksDb) return { items: [], optionalModuleAvailable: false };
      const rows = booksDb
        .prepare(
          "SELECT id, code, name, is_active FROM accounts WHERE ledger_id = ? AND is_active = 1 AND lower(type) = 'asset' AND (lower(name) LIKE '%bank%' OR lower(name) LIKE '%cash%') ORDER BY code ASC",
        )
        .all(Number(ledgerId) || 1);
      return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
    }

    if (pickerKey === 'projects:project') {
      const projDb = moduleDbs.projects || null;
      if (projDb) {
        try {
          const rows = projDb
            .prepare('SELECT id, code, name, status FROM projects ORDER BY code ASC')
            .all();
          return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
        } catch {
          return { items: [], optionalModuleAvailable: false };
        }
      }
      if (booksDb) {
        try {
          const rows = booksDb
            .prepare('SELECT id, code, name, is_active FROM projects WHERE is_active = 1 ORDER BY code ASC')
            .all();
          return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
        } catch {
          return { items: [], optionalModuleAvailable: false };
        }
      }
      return { items: [], optionalModuleAvailable: false };
    }

    if (pickerKey === 'stock:item') {
      const stockDb = moduleDbs.stock || null;
      if (stockDb) {
        try {
          const rows = stockDb
            .prepare('SELECT id, sku, name, is_active FROM inventory_items WHERE is_active = 1 ORDER BY sku ASC')
            .all();
          return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
        } catch {
          return { items: [], optionalModuleAvailable: false };
        }
      }
      if (booksDb) {
        try {
          const rows = booksDb
            .prepare('SELECT id, sku, name, is_active FROM inventory_items WHERE is_active = 1 ORDER BY sku ASC')
            .all();
          return { items: projectMinimalPickerRows(pickerKey, rows), optionalModuleAvailable: true };
        } catch {
          return { items: [], optionalModuleAvailable: false };
        }
      }
      return { items: [], optionalModuleAvailable: false };
    }
  } catch {
    return { items: [], optionalModuleAvailable: false };
  }

  return { items: [], optionalModuleAvailable: false };
}
