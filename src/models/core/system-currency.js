import { CoreError } from './db.js';
import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function requiredText(value, label, maxLength = 160) {
  const clean = String(value ?? '').trim();
  if (!clean || clean.length > maxLength) {
    throw new CoreError(`${label} is required.`, 400, 'INVALID_SYSTEM_CURRENCY_BINDING');
  }
  return clean;
}

export function createCoreSystemCurrencyService(db) {
  function readBinding(systemSlug) {
    const row = db.prepare(`
      SELECT system_slug AS systemSlug, erp_guid AS erpGuid,
             path_generation_id AS pathGenerationId,
             canonical_book_id AS canonicalBookId, currency,
             provisioning_state AS provisioningState,
             first_ledger_created AS firstLedgerCreated,
             EXISTS (
               SELECT 1 FROM core_system_currency_operations operation
               WHERE operation.system_slug = core_system_book_bindings.system_slug
             ) AS firstLedgerProvisioning,
             created_at AS createdAt, updated_at AS updatedAt
      FROM core_system_book_bindings WHERE system_slug = ?
    `).get(String(systemSlug || ''));
    return row ? Object.freeze({ ...row, firstLedgerCreated: Boolean(row.firstLedgerCreated), firstLedgerProvisioning: Boolean(row.firstLedgerProvisioning) }) : null;
  }

  function normalizeIdentity(input = {}) {
    const systemSlug = requiredText(input.systemSlug, 'Catalog system slug', 80).toLowerCase();
    const erpGuid = requiredText(input.erpGuid, 'Catalog ERP GUID', 36).toLowerCase();
    const pathGenerationId = requiredText(input.pathGenerationId, 'Catalog path-generation ID', 36).toLowerCase();
    const currency = requiredText(input.currency, 'Functional currency', 3).toUpperCase();
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(systemSlug) ||
        !UUID_V4_PATTERN.test(erpGuid) || !UUID_V4_PATTERN.test(pathGenerationId) ||
        !/^[A-Z]{3}$/.test(currency)) {
      throw new CoreError('Catalog provisioning identity or functional currency is invalid.', 400, 'INVALID_SYSTEM_CURRENCY_BINDING');
    }
    return { systemSlug, erpGuid, pathGenerationId, currency };
  }

  function assertBindingIdentity(binding, identity) {
    if (!binding || binding.systemSlug !== identity.systemSlug ||
        binding.erpGuid !== identity.erpGuid ||
        binding.pathGenerationId !== identity.pathGenerationId ||
        binding.canonicalBookId !== identity.systemSlug ||
        binding.currency !== identity.currency) {
      throw new CoreError('Core system-book binding conflicts with the reserved Catalog identity or currency.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_CONFLICT');
    }
    if (binding.provisioningState === 'MANUAL_REPAIR') {
      throw new CoreError('Core system-book binding is fenced for manual repair.', 409, 'CORE_SYSTEM_CURRENCY_MANUAL_REPAIR');
    }
    return binding;
  }

  function provisionSystemBook(input = {}) {
    const identity = normalizeIdentity(input);
    return withTransaction(db, () => {
      const existingBinding = readBinding(identity.systemSlug);
      if (existingBinding) {
        const binding = assertBindingIdentity(existingBinding, identity);
        const canonical = db.prepare(
          'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
        ).get(identity.systemSlug);
        if (!canonical || canonical.baseCurrency !== identity.currency || canonical.tenantErpGuid !== identity.erpGuid) {
          throw new CoreError('Existing canonical Core book does not match its Catalog identity and currency.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
        }
        return binding;
      }

      const now = utcNowIso();
      const existingBook = db.prepare(
        'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
      ).get(identity.systemSlug);
      if (existingBook) {
        // A pre-existing unbound Core book is not silently adopted as a new
        // Catalog system. A legitimate retry has its binding row and was
        // handled above; all other cases need a governed identity resolution.
        throw new CoreError(
          'An unbound Core book already occupies the canonical Catalog system book ID; automatic adoption is prohibited.',
          409,
          'CORE_SYSTEM_CURRENCY_BINDING_CONFLICT'
        );
      }
      db.prepare(`
        INSERT INTO books (
          book_id, name, base_currency, profile_mode, fiscal_year_start_md,
          status, created_at, updated_at, tenant_erp_guid
        ) VALUES (?, ?, ?, 'MULTI_USER_SOD', '07-01', 'ACTIVE', ?, ?, ?)
      `).run(identity.systemSlug, String(input.name || identity.systemSlug).trim().slice(0, 160) || identity.systemSlug,
        identity.currency, now, now, identity.erpGuid);

      db.prepare(`
        INSERT INTO core_system_book_bindings (
          system_slug, erp_guid, path_generation_id, canonical_book_id,
          currency, provisioning_state, first_ledger_created, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'PROVISIONING', 0, ?, ?)
      `).run(identity.systemSlug, identity.erpGuid, identity.pathGenerationId,
        identity.systemSlug, identity.currency, now, now);
      return readBinding(identity.systemSlug);
    });
  }

  function updateSystemCurrency(input = {}) {
    const systemSlug = requiredText(input.systemSlug, 'Catalog system slug', 80).toLowerCase();
    const erpGuid = requiredText(input.erpGuid, 'Catalog ERP GUID', 36).toLowerCase();
    const currency = requiredText(input.currency, 'Functional currency', 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new CoreError('Functional currency must be a three-letter ISO currency code.', 400, 'INVALID_SYSTEM_CURRENCY_BINDING');
    }

    // This is the sole pre-first-ledger currency-change service. The Core
    // transaction serializes it with activation, which commits the first-ledger
    // boundary. A change after that boundary is rejected by both this service
    // and the database triggers.
    return withTransaction(db, () => {
      const binding = readBinding(systemSlug);
      if (!binding || binding.erpGuid !== erpGuid) {
        throw new CoreError('Core system-book binding does not match the requested Catalog identity.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_CONFLICT');
      }
      if (binding.provisioningState === 'MANUAL_REPAIR') {
        throw new CoreError('Core system-book binding is fenced for manual repair.', 409, 'CORE_SYSTEM_CURRENCY_MANUAL_REPAIR');
      }
      if (binding.provisioningState !== 'PROVISIONING' || binding.firstLedgerCreated || binding.firstLedgerProvisioning) {
        throw new CoreError('Core system functional currency is locked after its first ledger.', 409, 'CORE_SYSTEM_CURRENCY_LOCKED');
      }

      const canonical = db.prepare(
        'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
      ).get(binding.canonicalBookId);
      if (!canonical || canonical.tenantErpGuid !== erpGuid || canonical.baseCurrency !== binding.currency) {
        throw new CoreError('Canonical Core book is inconsistent with its currency binding.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
      }
      if (currency === binding.currency) return binding;

      const update = db.prepare(`
        UPDATE core_system_book_bindings
        SET currency = ?, updated_at = ?
        WHERE system_slug = ? AND erp_guid = ?
          AND provisioning_state = 'PROVISIONING' AND first_ledger_created = 0
      `).run(currency, utcNowIso(), systemSlug, erpGuid);
      if (Number(update.changes) !== 1) {
        throw new CoreError('Core system functional currency changed concurrently or is already locked.', 409, 'CORE_SYSTEM_CURRENCY_LOCKED');
      }

      const updatedCanonical = db.prepare(
        'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
      ).get(binding.canonicalBookId);
      const updatedBinding = readBinding(systemSlug);
      if (!updatedCanonical || updatedCanonical.baseCurrency !== currency ||
          updatedCanonical.tenantErpGuid !== erpGuid || updatedBinding?.currency !== currency) {
        throw new CoreError('Core canonical book currency did not follow the pre-first-ledger currency update.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
      }
      return updatedBinding;
    });
  }

  function beginFirstLedgerProvisioning(input = {}) {
    const identity = normalizeIdentity(input);
    return withTransaction(db, () => {
      const binding = assertBindingIdentity(readBinding(identity.systemSlug), identity);
      if (binding.provisioningState !== 'PROVISIONING' || binding.firstLedgerCreated) {
        throw new CoreError('First-ledger provisioning cannot begin after activation or first-ledger completion.', 409, 'CORE_FIRST_LEDGER_PROVISIONING_INVALID');
      }
      const existing = db.prepare(`
        SELECT erp_guid AS erpGuid, path_generation_id AS pathGenerationId,
               currency, operation_kind AS operationKind
        FROM core_system_currency_operations WHERE system_slug = ?
      `).get(identity.systemSlug);
      if (existing) {
        if (existing.erpGuid !== identity.erpGuid ||
            existing.pathGenerationId !== identity.pathGenerationId ||
            existing.currency !== identity.currency ||
            existing.operationKind !== 'FIRST_LEDGER_PROVISIONING') {
          throw new CoreError('First-ledger provisioning reservation conflicts with the requested identity or currency.', 409, 'CORE_FIRST_LEDGER_PROVISIONING_CONFLICT');
        }
        return readBinding(identity.systemSlug);
      }
      db.prepare(`
        INSERT INTO core_system_currency_operations (
          system_slug, erp_guid, path_generation_id, currency, operation_kind, created_at
        ) VALUES (?, ?, ?, ?, 'FIRST_LEDGER_PROVISIONING', ?)
      `).run(identity.systemSlug, identity.erpGuid, identity.pathGenerationId, identity.currency, utcNowIso());
      return readBinding(identity.systemSlug);
    });
  }

  function activateSystemBookBinding(input = {}) {
    const identity = normalizeIdentity(input);
    return withTransaction(db, () => {
      const binding = assertBindingIdentity(readBinding(identity.systemSlug), identity);
      const reservation = db.prepare(`
        SELECT 1 AS present FROM core_system_currency_operations
        WHERE system_slug = ? AND erp_guid = ? AND path_generation_id = ? AND currency = ?
      `).get(identity.systemSlug, identity.erpGuid, identity.pathGenerationId, identity.currency);
      if (!reservation) {
        throw new CoreError('First-ledger activation requires a matching durable provisioning reservation.', 409, 'CORE_FIRST_LEDGER_RESERVATION_REQUIRED');
      }
      const canonical = db.prepare(
        'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
      ).get(identity.systemSlug);
      if (!canonical || canonical.baseCurrency !== identity.currency || canonical.tenantErpGuid !== identity.erpGuid) {
        throw new CoreError('Core system book, tenant identity and Books currency do not agree.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
      }
      if (binding.provisioningState === 'ACTIVE' && binding.firstLedgerCreated) return binding;
      const update = db.prepare(`
        UPDATE core_system_book_bindings
        SET provisioning_state = 'ACTIVE', first_ledger_created = 1, updated_at = ?
        WHERE system_slug = ? AND erp_guid = ? AND path_generation_id = ?
          AND currency = ? AND provisioning_state = 'PROVISIONING'
      `).run(utcNowIso(), identity.systemSlug, identity.erpGuid, identity.pathGenerationId, identity.currency);
      if (Number(update.changes) !== 1) {
        throw new CoreError('Core system-book binding could not be activated.', 409, 'CORE_SYSTEM_CURRENCY_ACTIVATION_FAILED');
      }
      return readBinding(identity.systemSlug);
    });
  }

  function markSystemBookManualRepair(input = {}) {
    const systemSlug = requiredText(input.systemSlug, 'Catalog system slug', 80).toLowerCase();
    const erpGuid = requiredText(input.erpGuid, 'Catalog ERP GUID', 36).toLowerCase();
    const pathGenerationId = requiredText(input.pathGenerationId, 'Catalog path-generation ID', 36).toLowerCase();
    const reasonCode = String(input.reasonCode || 'CROSS_STORE_PROVISIONING_FAILED');
    if (!/^[A-Z0-9_]{1,80}$/.test(reasonCode)) {
      throw new CoreError('Manual-repair reason code is invalid.', 400, 'INVALID_SYSTEM_CURRENCY_BINDING');
    }
    return withTransaction(db, () => {
      const update = db.prepare(`
        UPDATE core_system_book_bindings
        SET provisioning_state = 'MANUAL_REPAIR', updated_at = ?
        WHERE system_slug = ? AND erp_guid = ? AND path_generation_id = ?
          AND provisioning_state IN ('PROVISIONING', 'ACTIVE')
      `).run(utcNowIso(), systemSlug, erpGuid, pathGenerationId);
      if (Number(update.changes) !== 1) {
        const existing = readBinding(systemSlug);
        if (existing?.provisioningState === 'MANUAL_REPAIR' &&
            existing.erpGuid === erpGuid && existing.pathGenerationId === pathGenerationId) return existing;
        throw new CoreError('Core system-book binding could not be fenced for manual repair.', 409, 'CORE_SYSTEM_CURRENCY_MANUAL_REPAIR_FAILED');
      }
      return readBinding(systemSlug);
    });
  }

  function getSystemCurrency({ systemSlug: rawSystemSlug, erpGuid: rawErpGuid } = {}) {
    const systemSlug = requiredText(rawSystemSlug, 'Catalog system slug', 80).toLowerCase();
    const erpGuid = requiredText(rawErpGuid, 'Catalog ERP GUID', 36).toLowerCase();
    const binding = readBinding(systemSlug);
    if (!binding || binding.erpGuid !== erpGuid ||
        binding.provisioningState !== 'ACTIVE' || !binding.firstLedgerCreated) {
      throw new CoreError('Owning Bookkeeping System has no active verified functional-currency binding.', 409, 'CORE_SYSTEM_CURRENCY_UNAVAILABLE');
    }
    const canonical = db.prepare(
      'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
    ).get(systemSlug);
    if (!canonical || canonical.baseCurrency !== binding.currency || canonical.tenantErpGuid !== erpGuid) {
      throw new CoreError('Core system currency binding is inconsistent.', 409, 'CORE_SYSTEM_CURRENCY_BINDING_INCONSISTENT');
    }
    return Object.freeze({ systemSlug, erpGuid, currency: binding.currency });
  }

  function bindBookScope({
    bookId: rawBookId, systemSlug, erpGuid, requestedCurrency = null,
  } = {}) {
    const bookId = requiredText(rawBookId, 'Core book ID', 160);
    return withTransaction(db, () => {
      const system = getSystemCurrency({ systemSlug, erpGuid });
      const requested = requestedCurrency === null || requestedCurrency === undefined || requestedCurrency === ''
        ? system.currency : String(requestedCurrency).trim().toUpperCase();
      if (requested !== system.currency) {
        throw new CoreError('A Core governance book must use its owning Bookkeeping System functional currency.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
      }
      const existing = db.prepare(
        'SELECT base_currency AS baseCurrency, tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
      ).get(bookId);
      if (!existing) {
        throw new CoreError('The Core governance book must be created through the audited governance service before tenant binding.', 404, 'CORE_BOOK_NOT_FOUND');
      }
      if (existing.baseCurrency !== system.currency ||
          (existing.tenantErpGuid && existing.tenantErpGuid !== system.erpGuid)) {
        throw new CoreError('Core book conflicts with its owning Bookkeeping System currency or tenant.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
      }
      if (!existing.tenantErpGuid) {
        db.prepare('UPDATE books SET tenant_erp_guid = ?, updated_at = ? WHERE book_id = ? AND tenant_erp_guid IS NULL')
          .run(system.erpGuid, utcNowIso(), bookId);
      }
      return db.prepare(`
        SELECT book_id AS bookId, name, base_currency AS baseCurrency,
               profile_mode AS profileMode, status
        FROM books WHERE book_id = ?
      `).get(bookId);
    });
  }

  function assertNewBookCurrency({ systemSlug, erpGuid, requestedCurrency = null } = {}) {
    const system = getSystemCurrency({ systemSlug, erpGuid });
    const requested = requestedCurrency === null || requestedCurrency === undefined || requestedCurrency === ''
      ? system.currency : String(requestedCurrency).trim().toUpperCase();
    if (requested !== system.currency) {
      throw new CoreError('A Core governance book must use its owning Bookkeeping System functional currency.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
    }
    return system.currency;
  }

  return Object.freeze({
    readBinding, provisionSystemBook, updateSystemCurrency, beginFirstLedgerProvisioning, activateSystemBookBinding,
    markSystemBookManualRepair, getSystemCurrency, bindBookScope, assertNewBookCurrency,
  });
}
