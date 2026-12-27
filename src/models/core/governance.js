/**
 * `entry.core` Domain A — Book Tenancy & SoD Governance
 * (`src/models/core/governance.js`).
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../ledger/db.js';
import { CoreError } from './db.js';

export const PROFILE_MODES = Object.freeze(['MULTI_USER_SOD', 'SOLE_TRADER', 'PERSONAL_BOOK']);
export const MEMBERSHIP_ROLES = Object.freeze([
  'OWNER',
  'ADMIN',
  'PREPARER',
  'APPROVER',
  'TREASURER',
  'AUDITOR',
  'VIEWER',
]);

export function createCoreGovernanceService(db) {
  function createBook({
    bookId = `book_${crypto.randomBytes(6).toString('hex')}`,
    name,
    baseCurrency = 'AUD',
    profileMode = 'MULTI_USER_SOD',
    fiscalYearStartMd = '07-01',
    tenantErpGuid = null,
    systemBookId = bookId,
    catalogPathGenerationId = '',
  }) {
    const cleanBookId = String(bookId || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanBookId) throw new CoreError('Book ID is required.', 400, 'INVALID_BOOK_ID');
    if (!cleanName) throw new CoreError('Book name is required.', 400, 'INVALID_BOOK_NAME');
    const ccy = String(baseCurrency || 'AUD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(ccy)) throw new CoreError('Invalid ISO-4217 baseCurrency.', 400, 'INVALID_CURRENCY');
    const mode = String(profileMode || 'MULTI_USER_SOD').trim().toUpperCase();
    if (!PROFILE_MODES.includes(mode)) {
      throw new CoreError(`Invalid profileMode "${profileMode}".`, 400, 'INVALID_PROFILE_MODE');
    }
    const cleanSystemBookId = String(systemBookId || cleanBookId).trim();
    const cleanTenantGuid = tenantErpGuid === null || tenantErpGuid === undefined
      ? null
      : String(tenantErpGuid).trim().toLowerCase();
    const cleanGenerationId = String(catalogPathGenerationId || '').trim();
    if (cleanTenantGuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(cleanTenantGuid)) {
      throw new CoreError('Invalid Catalog ERP tenant identity.', 400, 'INVALID_TENANT_IDENTITY');
    }
    if (cleanGenerationId && (!cleanTenantGuid || cleanSystemBookId !== cleanBookId)) {
      throw new CoreError('A Catalog path generation may bind only the canonical system book and its tenant identity.', 400, 'INVALID_CATALOG_BOOK_BINDING');
    }
    if (cleanSystemBookId !== cleanBookId) {
      const canonical = getBook(cleanSystemBookId);
      if (
        !canonical ||
        canonical.systemBookId !== cleanSystemBookId ||
        canonical.tenantErpGuid !== cleanTenantGuid ||
        canonical.baseCurrency !== ccy
      ) {
        throw new CoreError('A Core governance book must inherit currency and tenant identity from its canonical system book.', 409, 'CORE_BOOK_SYSTEM_CURRENCY_MISMATCH');
      }
    }
    const now = utcNowIso();
    db.prepare(`
      INSERT INTO books (
        book_id, name, base_currency, profile_mode, fiscal_year_start_md, status,
        tenant_erp_guid, system_book_id, catalog_path_generation_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)
    `).run(
      cleanBookId,
      cleanName,
      ccy,
      mode,
      String(fiscalYearStartMd || '07-01'),
      cleanTenantGuid,
      cleanSystemBookId,
      cleanGenerationId,
      now,
      now
    );
    return getBook(cleanBookId);
  }

  function ensureCatalogSystemBook({
    systemSlug,
    tenantErpGuid,
    baseCurrency,
    pathGenerationId,
    name,
  }) {
    const cleanSlug = String(systemSlug || '').trim();
    const cleanTenantGuid = String(tenantErpGuid || '').trim().toLowerCase();
    const cleanCurrency = String(baseCurrency || '').trim().toUpperCase();
    const cleanGenerationId = String(pathGenerationId || '').trim();
    if (!cleanSlug || !/^[A-Z]{3}$/.test(cleanCurrency)) {
      throw new CoreError('Catalog system identity, path generation and ISO base currency are required.', 400, 'INVALID_CATALOG_BOOK_BINDING');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(cleanTenantGuid)) {
      throw new CoreError('Invalid Catalog ERP tenant identity.', 400, 'INVALID_TENANT_IDENTITY');
    }
    const existing = getBook(cleanSlug);
    if (existing) {
      if (
        existing.baseCurrency !== cleanCurrency ||
        (existing.tenantErpGuid && existing.tenantErpGuid !== cleanTenantGuid) ||
        (existing.systemBookId && existing.systemBookId !== cleanSlug) ||
        (existing.catalogPathGenerationId && existing.catalogPathGenerationId !== cleanGenerationId)
      ) {
        throw new CoreError('The existing canonical Core system book does not match this Catalog provisioning generation.', 409, 'CORE_SYSTEM_BOOK_IDENTITY_MISMATCH');
      }
      if (!existing.tenantErpGuid || !existing.systemBookId || !existing.catalogPathGenerationId) {
        const update = db.prepare(`
          UPDATE books
          SET tenant_erp_guid = COALESCE(tenant_erp_guid, ?),
              system_book_id = CASE WHEN system_book_id = '' THEN ? ELSE system_book_id END,
              catalog_path_generation_id = CASE WHEN catalog_path_generation_id = '' THEN ? ELSE catalog_path_generation_id END,
              updated_at = ?
          WHERE book_id = ?
            AND (tenant_erp_guid IS NULL OR tenant_erp_guid = ?)
            AND (system_book_id = '' OR system_book_id = ?)
            AND (catalog_path_generation_id = '' OR catalog_path_generation_id = ?)
        `).run(cleanTenantGuid, cleanSlug, cleanGenerationId, utcNowIso(), cleanSlug,
          cleanTenantGuid, cleanSlug, cleanGenerationId);
        if (Number(update.changes) !== 1) {
          throw new CoreError('The canonical Core system book could not be safely bound to this Catalog generation.', 409, 'CORE_SYSTEM_BOOK_BINDING_CONFLICT');
        }
      }
      return getBook(cleanSlug);
    }
    return createBook({
      bookId: cleanSlug,
      systemBookId: cleanSlug,
      tenantErpGuid: cleanTenantGuid,
      catalogPathGenerationId: cleanGenerationId,
      name: name || cleanSlug,
      baseCurrency: cleanCurrency,
    });
  }

  function bindBookToSystem({ bookId, systemBookId, tenantErpGuid }) {
    const cleanBookId = String(bookId || '').trim();
    const cleanSystemBookId = String(systemBookId || '').trim();
    const cleanTenantGuid = String(tenantErpGuid || '').trim().toLowerCase();
    const book = getBook(cleanBookId);
    const canonical = getBook(cleanSystemBookId);
    if (!book || !canonical || canonical.systemBookId !== cleanSystemBookId || canonical.tenantErpGuid !== cleanTenantGuid) {
      throw new CoreError('The canonical Core Bookkeeping System identity is unavailable.', 409, 'CORE_SYSTEM_BOOK_NOT_FOUND');
    }
    if (book.baseCurrency !== canonical.baseCurrency) {
      throw new CoreError('A Core governance book cannot differ from its system functional currency.', 409, 'CORE_BOOK_SYSTEM_CURRENCY_MISMATCH');
    }
    if (book.tenantErpGuid && book.tenantErpGuid !== cleanTenantGuid) {
      throw new CoreError('The Core governance book is already bound to another tenant.', 409, 'CORE_BOOK_TENANT_MISMATCH');
    }
    if (book.systemBookId && book.systemBookId !== book.bookId && book.systemBookId !== cleanSystemBookId) {
      throw new CoreError('The Core governance book is already bound to another Bookkeeping System.', 409, 'CORE_BOOK_SYSTEM_MISMATCH');
    }
    if (cleanBookId === cleanSystemBookId) return canonical;
    const result = db.prepare(`
      UPDATE books
      SET tenant_erp_guid = ?, system_book_id = ?, updated_at = ?
      WHERE book_id = ?
        AND (tenant_erp_guid IS NULL OR tenant_erp_guid = ?)
        AND (system_book_id = '' OR system_book_id = ? OR system_book_id = book_id)
    `).run(cleanTenantGuid, cleanSystemBookId, utcNowIso(), cleanBookId, cleanTenantGuid, cleanSystemBookId);
    if (Number(result.changes) !== 1) {
      throw new CoreError('The Core governance book could not be safely bound to its canonical system currency.', 409, 'CORE_BOOK_SYSTEM_BINDING_CONFLICT');
    }
    return getBook(cleanBookId);
  }

  function getBook(bookId) {
    const row = db
      .prepare(`
        SELECT book_id AS bookId, name, base_currency AS baseCurrency, profile_mode AS profileMode,
               fiscal_year_start_md AS fiscalYearStartMd, status, created_at AS createdAt, updated_at AS updatedAt,
               tenant_erp_guid AS tenantErpGuid, system_book_id AS systemBookId,
               catalog_path_generation_id AS catalogPathGenerationId,
               base_currency_locked_at AS baseCurrencyLockedAt
        FROM books WHERE book_id = ?
      `)
      .get(String(bookId || ''));
    return row || null;
  }

  function upsertMembership({
    bookId,
    actorId,
    roleKey,
    canPrepare = false,
    canApprove = false,
    canReleaseFunds = false,
    isActive = true,
  }) {
    const role = String(roleKey || '').trim().toUpperCase();
    if (!MEMBERSHIP_ROLES.includes(role)) {
      throw new CoreError(`Invalid roleKey "${roleKey}".`, 400, 'INVALID_ROLE_KEY');
    }
    const now = utcNowIso();
    const existing = db
      .prepare('SELECT membership_id AS membershipId FROM book_memberships WHERE book_id = ? AND actor_id = ? AND role_key = ?')
      .get(String(bookId), String(actorId), role);

    if (existing) {
      db.prepare(`
        UPDATE book_memberships
        SET can_prepare = ?, can_approve = ?, can_release_funds = ?, is_active = ?
        WHERE membership_id = ?
      `).run(canPrepare ? 1 : 0, canApprove ? 1 : 0, canReleaseFunds ? 1 : 0, isActive ? 1 : 0, existing.membershipId);
      return { membershipId: existing.membershipId, bookId, actorId, roleKey: role, canPrepare: Boolean(canPrepare), canApprove: Boolean(canApprove), canReleaseFunds: Boolean(canReleaseFunds), isActive: Boolean(isActive) };
    }

    const membershipId = `mem_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, role_key, can_prepare, can_approve, can_release_funds, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(membershipId, String(bookId), String(actorId), role, canPrepare ? 1 : 0, canApprove ? 1 : 0, canReleaseFunds ? 1 : 0, isActive ? 1 : 0, now);

    return { membershipId, bookId, actorId, roleKey: role, canPrepare: Boolean(canPrepare), canApprove: Boolean(canApprove), canReleaseFunds: Boolean(canReleaseFunds), isActive: Boolean(isActive) };
  }

  function upsertSodPolicy({
    bookId,
    actionScope,
    enforceMakerChecker = true,
    allowSelfAttested = false,
    minApprovers = 1,
    amountThresholdCents = null,
  }) {
    const scope = String(actionScope || '').trim().toUpperCase();
    if (!scope) throw new CoreError('actionScope is required.', 400, 'INVALID_ACTION_SCOPE');
    const now = utcNowIso();
    const existing = db
      .prepare('SELECT policy_id AS policyId FROM sod_policies WHERE book_id = ? AND action_scope = ?')
      .get(String(bookId), scope);

    if (existing) {
      db.prepare(`
        UPDATE sod_policies
        SET enforce_maker_checker = ?, allow_self_attested = ?, min_approvers = ?, amount_threshold_cents = ?, updated_at = ?
        WHERE policy_id = ?
      `).run(
        enforceMakerChecker ? 1 : 0,
        allowSelfAttested ? 1 : 0,
        Math.max(1, Number(minApprovers || 1)),
        amountThresholdCents !== null && amountThresholdCents !== undefined ? Math.round(Number(amountThresholdCents)) : null,
        now,
        existing.policyId
      );
      return { policyId: existing.policyId, bookId, actionScope: scope, enforceMakerChecker: Boolean(enforceMakerChecker), allowSelfAttested: Boolean(allowSelfAttested), minApprovers: Math.max(1, Number(minApprovers || 1)), amountThresholdCents };
    }

    const policyId = `pol_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO sod_policies (
        policy_id, book_id, action_scope, enforce_maker_checker, allow_self_attested, min_approvers, amount_threshold_cents, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      policyId,
      String(bookId),
      scope,
      enforceMakerChecker ? 1 : 0,
      allowSelfAttested ? 1 : 0,
      Math.max(1, Number(minApprovers || 1)),
      amountThresholdCents !== null && amountThresholdCents !== undefined ? Math.round(Number(amountThresholdCents)) : null,
      now
    );
    return { policyId, bookId, actionScope: scope, enforceMakerChecker: Boolean(enforceMakerChecker), allowSelfAttested: Boolean(allowSelfAttested), minApprovers: Math.max(1, Number(minApprovers || 1)), amountThresholdCents };
  }

  function authorizeGovernanceContext({
    bookId,
    actorId,
    actionScope,
    makerActorId = null,
    amountCents = null,
    requestId = '',
    correlationId = null,
  }) {
    const book = getBook(bookId);
    if (!book) throw new CoreError(`Book "${bookId}" not found.`, 404, 'BOOK_NOT_FOUND');

    const scope = String(actionScope || '').trim().toUpperCase();
    const policy = db
      .prepare(`
        SELECT enforce_maker_checker AS enforceMakerChecker, allow_self_attested AS allowSelfAttested,
               min_approvers AS minApprovers, amount_threshold_cents AS amountThresholdCents
        FROM sod_policies WHERE book_id = ? AND action_scope = ?
      `)
      .get(book.bookId, scope) || {
      enforceMakerChecker: 1,
      allowSelfAttested: 0,
      minApprovers: 1,
      amountThresholdCents: null,
    };

    const memberships = db
      .prepare(`
        SELECT role_key AS roleKey, can_prepare AS canPrepare, can_approve AS canApprove, can_release_funds AS canReleaseFunds
        FROM book_memberships
        WHERE book_id = ? AND actor_id = ? AND is_active = 1
      `)
      .all(book.bookId, String(actorId || ''));

    const canPrepare = memberships.some((m) => Boolean(m.canPrepare));
    const canApprove = memberships.some((m) => Boolean(m.canApprove));
    const canReleaseFunds = memberships.some((m) => Boolean(m.canReleaseFunds));
    const isSameMaker = Boolean(makerActorId && String(makerActorId) === String(actorId));

    if (book.profileMode === 'PERSONAL_BOOK') {
      return {
        authorized: true,
        bookId: book.bookId,
        actorId,
        actionScope: scope,
        profileMode: book.profileMode,
        selfAttested: false,
        requestId,
        correlationId,
      };
    }

    if (book.profileMode === 'SOLE_TRADER') {
      if (!canPrepare && !canApprove) {
        throw new CoreError(
          `Actor "${actorId}" lacks prepare/approve authority in sole-trader book "${book.bookId}".`,
          403,
          'GOVERNANCE_FORBIDDEN'
        );
      }
      return {
        authorized: true,
        bookId: book.bookId,
        actorId,
        actionScope: scope,
        profileMode: book.profileMode,
        selfAttested: isSameMaker,
        requestId,
        correlationId,
      };
    }

    // MULTI_USER_SOD
    const needsRelease = scope.includes('RELEASE');
    if (needsRelease ? !canReleaseFunds : !canApprove) {
      throw new CoreError(
        `Actor "${actorId}" lacks required ${needsRelease ? 'can_release_funds' : 'can_approve'} permission for "${scope}".`,
        403,
        'GOVERNANCE_FORBIDDEN',
        { bookId: book.bookId, actorId, actionScope: scope }
      );
    }

    const thresholdExceeded =
      policy.amountThresholdCents === null ||
      policy.amountThresholdCents === undefined ||
      amountCents === null ||
      Math.abs(Number(amountCents)) >= Number(policy.amountThresholdCents);

    if (Boolean(policy.enforceMakerChecker) && thresholdExceeded && isSameMaker) {
      throw new CoreError(
        `Separation of Duties violation: maker "${makerActorId}" cannot approve/release their own "${scope}" action in MULTI_USER_SOD mode.`,
        409,
        'SOD_MAKER_CHECKER_VIOLATION',
        { bookId: book.bookId, actorId, makerActorId, actionScope: scope }
      );
    }

    return {
      authorized: true,
      bookId: book.bookId,
      actorId,
      actionScope: scope,
      profileMode: book.profileMode,
      selfAttested: false,
      requestId,
      correlationId,
    };
  }

  return {
    createBook,
    ensureCatalogSystemBook,
    bindBookToSystem,
    getBook,
    upsertMembership,
    upsertSodPolicy,
    authorizeGovernanceContext,
  };
}
