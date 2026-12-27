/**
 * `entry.core` REST API Router (`/api/v1/core/*`, Layer 0 / Wave 1).
 *
 * Implements Section 5 contracts of
 * `devdocs/plans/2026-12-12-technical_specification_entry_core_foundation.md`.
 */

import path from 'node:path';
import { openCoreDatabase, createEntryCoreService, createCoreMembershipProvisioner, createCoreMembershipLookup, CoreError } from '../models/core/index.js';
import { withTransaction } from '../models/ledger/db.js';
import { formatCentsToDecimal } from '../models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../models/auth/permissions.js';
import { ERP_MODULE_TYPES } from '../models/erp/erp-db.js';
import { recordCurrentTraceEvent } from '../middleware/request-tracing.js';

export function createCoreRouter({
  express,
  requireAuth,
  ledger = null,
  getLedgerId = null,
  dataDir = null,
  coreService = null,
  catalog = null,
} = {}) {
  const router = express.Router();
  let sharedService = coreService;
  let ownsSharedService = false;

  function getService() {
    if (!sharedService && typeof catalog?.getCoreService === 'function') {
      sharedService = catalog.getCoreService();
    }
    if (!sharedService) {
      const dbPath = dataDir ? path.join(path.resolve(dataDir), 'core.db') : ':memory:';
      sharedService = createEntryCoreService(openCoreDatabase(dbPath));
      ownsSharedService = true;
    }
    return sharedService;
  }

  function handleError(res, req, err) {
    if (err instanceof CoreError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        details: err.details || null,
        requestId: req.requestId || null,
      });
    }
    return res.status(500).json({
      error: err?.message || 'Internal core service error',
      requestId: req.requestId || null,
    });
  }

  const authenticate = requireAuth || ((_req, _res, next) => next());
  const authMw = (req, res, next) => {
    authenticate(req, res, (err) => {
      if (err) return next(err);
      const isGenericServiceToken =
        req.user?.isServiceToken === true && req.user?.isIntegration !== true;
      if (isGenericServiceToken) {
        recordCurrentTraceEvent('core.authorization.denied', {
          method: req.method,
          route: req.route?.path || req.path,
          reasonCode: 'CORE_PRINCIPAL_REQUIRED',
        }, 'warn');
        return res.status(403).json({
          error: 'Generic service tokens do not have a durable Entry.Core principal.',
          code: 'CORE_PRINCIPAL_REQUIRED',
          requestId: req.requestId || null,
        });
      }
      next();
    });
  };

  function assertCoreWriteAllowed(req, { requirePrivilegedAudit = false } = {}) {
    if (!req.user) return; // standalone unit-test router without auth middleware
    const role = String(req.user.role || '').toLowerCase();
    if (['viewer', 'auditor'].includes(role) && req.user.activeDuty !== 'admin') {
      throw new CoreError('Read-only users cannot mutate Entry.Core records.', 403, 'CORE_WRITE_FORBIDDEN');
    }
    if (requirePrivilegedAudit) {
      const privileged =
        req.user.activeDuty === 'admin' ||
        ['admin', 'owner', 'controller', 'accountant'].includes(role) ||
        actorHasPermission(req.user, 'audit.view');
      if (!privileged) {
        throw new CoreError(
          'Only Administrators, Owners, Controllers, or Accountants may append direct core audit entries.',
          403,
          'AUDIT_APPEND_FORBIDDEN'
        );
      }
    }
  }

  function assertCoreBookTenant(req, candidateBookId) {
    const clean = String(candidateBookId || '').trim();
    if (!clean || !req.system?.slug) return clean || req.system?.slug || '';
    if (clean.toLowerCase() !== String(req.system.slug).toLowerCase()) {
      // Block cross-tenant IDOR if candidateBookId belongs to another registered ERP system (#85)
      const foreignSys = (catalog || req.ctx?.catalog)?.getSystemBySlug?.(clean);
      if (foreignSys) {
        throw new CoreError(
          `Cross-tenant access to book "${clean}" is forbidden from system "${req.system.slug}".`,
          403,
          'CROSS_TENANT_BOOK_FORBIDDEN'
        );
      }
    }
    return clean;
  }

  function assertCoreBookMembership(req, svc, candidateBookId, { requirePrepare = false } = {}) {
    const bookId = String(candidateBookId ?? '').trim();
    const inaccessible = (reasonCode = 'CORE_BOOK_NOT_FOUND') => {
      recordCurrentTraceEvent('core.authorization.denied', {
        method: req.method,
        route: req.route?.path || req.path,
        reasonCode,
        requiredCapability: requirePrepare ? 'canPrepare' : 'read',
      }, 'warn');
      return new CoreError('Core book not found.', 404, 'CORE_BOOK_NOT_FOUND');
    };
    if (!bookId) throw inaccessible('CORE_BOOK_REQUIRED');

    const identityContext = req.identityContext;
    const lookup = createCoreMembershipLookup(svc.db, {
      resolveBookTenant: ({ bookId: targetBookId }) => {
        const row = svc.db.prepare(
          'SELECT tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?'
        ).get(targetBookId);
        const identityTenant = String(identityContext?.tenantErpGuid ?? '').trim().toLowerCase();
        const systemTenant = String(req.system?.erpGuid ?? '').trim().toLowerCase();
        if (!row?.tenantErpGuid || !identityTenant || (systemTenant && systemTenant !== identityTenant)) {
          return null;
        }
        return row.tenantErpGuid;
      },
      resolvePrincipal: ({ tenantErpGuid, principalType, principalId }) => {
        if (
          String(identityContext?.tenantErpGuid ?? '').trim().toLowerCase() !== tenantErpGuid ||
          identityContext?.principalType !== principalType ||
          identityContext?.principalId !== principalId
        ) return null;

        if (principalType === 'human') {
          const userId = Number(req.user?.id);
          if (
            !Number.isSafeInteger(userId) ||
            userId <= 0 ||
            String(userId) !== principalId ||
            req.user?.isDisabled !== false
          ) return null;
          return { tenantErpGuid, principalType, principalId, isActive: true };
        }

        if (principalType === 'integration') {
          const integrationId = Number(req.user?.integrationId);
          if (
            req.user?.isServiceToken !== true ||
            req.user?.isIntegration !== true ||
            req.user?.principalType !== 'integration' ||
            !Number.isSafeInteger(integrationId) ||
            integrationId <= 0 ||
            String(integrationId) !== principalId ||
            req.user?.integrationIsDisabled !== false
          ) return null;
          return { tenantErpGuid, principalType, principalId, isActive: true };
        }

        return null;
      },
    });

    const decision = lookup.lookupMembership({ bookId, identityContext });
    if (!decision.authorized) throw inaccessible(decision.reasonCode || 'CORE_MEMBERSHIP_DENIED');
    if (requirePrepare && decision.capabilities?.canPrepare !== true) {
      throw inaccessible('CORE_PREPARE_CAPABILITY_REQUIRED');
    }

    return bookId;
  }

  function resolveServerActorId(req, fallbackBodyActor) {
    if (req.ctx?.erpStore && req.user?.username) return String(req.user.username);
    if (req.user?.username && !fallbackBodyActor) return String(req.user.username);
    return String(fallbackBodyActor || req.user?.username || 'system');
  }

  function resolveServerProfileMode(req, fallbackBodyMode) {
    const gov = req.ctx?.erpStore?.getEntityContext?.()?.governanceMode;
    if (gov) {
      return String(gov).toUpperCase() === 'SINGLE_OWNER' ? 'SINGLE_USER_SOLO' : 'MULTI_USER_SOD';
    }
    return fallbackBodyMode || 'MULTI_USER_SOD';
  }

  // Book bootstrap helper
  router.post('/core/books', authMw, (req, res) => {
    try {
      assertCoreWriteAllowed(req);
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookTenant(req, b.book_id ?? b.bookId ?? req.system?.slug);
      const requestIdentity = req.identityContext;
      const book = withTransaction(svc.db, () => {
        let createdBook;
        if (req.system?.slug && req.system?.erpGuid) {
          const canonical = ensureCoreBookExists(svc, req.system.slug, b.book_profile ?? b.bookProfile, req.system);
          const requestedCurrency = b.base_currency ?? b.baseCurrency;
          if (requestedCurrency !== undefined && String(requestedCurrency).trim().toUpperCase() !== canonical.baseCurrency) {
            throw new CoreError('A Core book cannot select a currency different from its canonical Bookkeeping System.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
          }
          if (bookId === req.system.slug) {
            createdBook = canonical;
          } else {
            const existing = svc.governance.getBook(bookId);
            createdBook = existing || svc.governance.createBook({
              bookId,
              name: b.name || bookId,
              baseCurrency: canonical.baseCurrency,
              profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
              fiscalYearStartMd: b.fiscal_year_start_md ?? b.fiscalYearStartMd ?? '07-01',
              tenantErpGuid: req.system.erpGuid,
              systemBookId: req.system.slug,
            });
            if (
              createdBook.baseCurrency !== canonical.baseCurrency ||
              createdBook.tenantErpGuid !== req.system.erpGuid ||
              createdBook.systemBookId !== req.system.slug
            ) {
              throw new CoreError('The Core governance book does not match its canonical Bookkeeping System currency and identity.', 409, 'CORE_BOOK_SCOPE_CURRENCY_MISMATCH');
            }
          }
        } else {
          const tenantGuid = String(requestIdentity?.tenantErpGuid ?? '').trim().toLowerCase();
          const requestedCurrency = b.base_currency ?? b.baseCurrency;
          if (tenantGuid) {
            const anchor = svc.db.prepare(`
              SELECT book_id AS bookId, base_currency AS baseCurrency
              FROM books
              WHERE tenant_erp_guid = ? AND system_book_id = book_id
              LIMIT 1
            `).get(tenantGuid);
            if (anchor) {
              if (requestedCurrency !== undefined && String(requestedCurrency).trim().toUpperCase() !== anchor.baseCurrency) {
                throw new CoreError('A Core governance book must inherit its tenant system currency.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
              }
              const existing = svc.governance.getBook(bookId);
              createdBook = existing
                ? svc.governance.bindBookToSystem({
                  bookId,
                  systemBookId: anchor.bookId,
                  tenantErpGuid: tenantGuid,
                })
                : svc.governance.createBook({
                  bookId,
                  name: b.name || bookId,
                  baseCurrency: anchor.baseCurrency,
                  profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
                  fiscalYearStartMd: b.fiscal_year_start_md ?? b.fiscalYearStartMd ?? '07-01',
                  tenantErpGuid: tenantGuid,
                  systemBookId: anchor.bookId,
                });
            } else {
              const existing = svc.governance.getBook(bookId);
              if (existing) {
                if (requestedCurrency !== undefined && String(requestedCurrency).trim().toUpperCase() !== existing.baseCurrency) {
                  throw new CoreError('A Core book cannot change its currency while being bound to a tenant.', 409, 'CORE_BOOK_CURRENCY_MISMATCH');
                }
                createdBook = svc.governance.ensureCatalogSystemBook({
                  systemSlug: bookId,
                  tenantErpGuid: tenantGuid,
                  baseCurrency: existing.baseCurrency,
                  pathGenerationId: '',
                  name: b.name || existing.name,
                });
              } else {
                createdBook = svc.governance.createBook({
                  bookId,
                  name: b.name || bookId,
                  baseCurrency: requestedCurrency ?? 'AUD',
                  profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
                  fiscalYearStartMd: b.fiscal_year_start_md ?? b.fiscalYearStartMd ?? '07-01',
                  tenantErpGuid: tenantGuid,
                  systemBookId: bookId,
                });
              }
            }
          } else {
            createdBook = svc.governance.createBook({
              bookId,
              name: b.name,
              baseCurrency: requestedCurrency ?? 'AUD',
              profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
              fiscalYearStartMd: b.fiscal_year_start_md ?? b.fiscalYearStartMd ?? '07-01',
            });
          }
        }
        const provisioner = createCoreMembershipProvisioner(svc.db, {
          resolveBookTenant: () => {
            const identityTenantGuid = String(requestIdentity?.tenantErpGuid ?? '').trim().toLowerCase();
            const catalogTenantGuid = String(req.system?.erpGuid ?? '').trim().toLowerCase();
            if (!identityTenantGuid || (catalogTenantGuid && catalogTenantGuid !== identityTenantGuid)) return null;
            return catalogTenantGuid || identityTenantGuid;
          },
          resolvePrincipal: (target) => {
            const userId = Number(req.user?.id);
            if (
              target.principalType !== 'human' ||
              !Number.isSafeInteger(userId) ||
              userId <= 0 ||
              req.user?.isDisabled !== false ||
              String(userId) !== target.principalId ||
              requestIdentity?.principalType !== 'human' ||
              requestIdentity?.principalId !== target.principalId
            ) return null;
            return { ...target, isActive: true };
          },
          verifyBookCreation: ({ bookId: candidateBookId, identityContext, creationContext }) => (
            candidateBookId === createdBook.bookId &&
            identityContext.principalType === 'human' &&
            identityContext.principalId === requestIdentity?.principalId &&
            creationContext?.bookId === createdBook.bookId &&
            creationContext?.requestId === String(req.requestId || '')
          ),
        });
        provisioner.bootstrapBookOwner({
          bookId: createdBook.bookId,
          identityContext: requestIdentity,
          creationContext: Object.freeze({
            bookId: createdBook.bookId,
            requestId: String(req.requestId || ''),
          }),
          requestId: req.requestId || `core-book-create:${createdBook.bookId}`,
          correlationId: req.correlationId || null,
        });
        return createdBook;
      });
      res.status(201).json(book);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // 5.1 Resolve Governance & Request Context
  router.post('/core/context/authorize', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookTenant(req, b.book_id ?? b.bookId);
      const result = svc.governance.authorizeGovernanceContext({
        bookId,
        actorId: resolveServerActorId(req, b.actor_id ?? b.actorId),
        actionScope: b.action_scope ?? b.actionScope,
        makerActorId: b.maker_actor_id ?? b.makerActorId ?? null,
        amountCents: b.amount_cents ?? b.amountCents ?? null,
        requestId: b.request_id ?? b.requestId ?? req.requestId ?? '',
        correlationId: b.correlation_id ?? b.correlationId ?? null,
      });
      res.json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // 5.2 Upsert Universal Party & Roles (requires Idempotency-Key)
  router.post('/core/parties', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookMembership(req, svc, b.book_id ?? b.bookId, { requirePrepare: true });
      const idemKey = req.headers['idempotency-key'] || b.idempotencyKey || '';
      const out = svc.idempotency.executeIdempotent({
        bookId,
        scopeKey: 'core.party',
        idempotencyKey: idemKey,
        requestPayload: b,
        resourceType: 'party',
        statusCode: 201,
        handler: () => {
          const party = svc.parties.upsertParty({
            bookId,
            partyId: b.party_id ?? b.partyId ?? null,
            partyType: b.party_type ?? b.partyType,
            legalName: b.legal_name ?? b.legalName,
            displayName: b.display_name ?? b.displayName ?? '',
            taxIdentifierType: b.tax_identifier_type ?? b.taxIdentifierType ?? null,
            taxIdentifierValue: b.tax_identifier_value ?? b.taxIdentifierValue ?? null,
            countryCode: b.country_code ?? b.countryCode ?? null,
            contactEmail: b.contact_email ?? b.contactEmail ?? null,
            roles: b.roles || [],
          });
          return { resourceId: party.partyId, body: party };
        },
      });
      if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
      res.status(out.statusCode).json(out.body);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/parties', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = assertCoreBookMembership(req, svc, req.query.book_id ?? req.query.bookId ?? '');
      const roleType = req.query.role_type || req.query.roleType || null;
      const parties = svc.parties.listParties(bookId, { roleType });
      res.json({ parties });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // 5.3 Register Evidence Document (requires Idempotency-Key)
  router.post('/core/evidence', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookMembership(req, svc, b.book_id ?? b.bookId, { requirePrepare: true });
      const idemKey = req.headers['idempotency-key'] || b.idempotencyKey || '';
      const out = svc.idempotency.executeIdempotent({
        bookId,
        scopeKey: 'core.evidence',
        idempotencyKey: idemKey,
        requestPayload: b,
        resourceType: 'evidence_document',
        statusCode: 201,
        handler: () => {
          const doc = svc.referenceData.registerEvidenceDocument({
            bookId,
            partyId: b.party_id ?? b.partyId ?? null,
            docCategory: b.doc_category ?? b.docCategory,
            title: b.title,
            storageUri: b.storage_uri ?? b.storageUri,
            mimeType: b.mime_type ?? b.mimeType,
            fileSizeBytes: b.file_size_bytes ?? b.fileSizeBytes ?? 0,
            sha256Hex: b.sha256_hex ?? b.sha256Hex,
            documentDate: b.document_date ?? b.documentDate ?? null,
            uploadedByActorId: resolveServerActorId(req, null),
            requestId: req.requestId || null,
          });
          return { resourceId: doc.evidenceDocId, body: doc };
        },
      });
      if (out.replayed) res.setHeader('Idempotent-Replayed', 'true');
      res.status(out.statusCode).json(out.body);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/evidence', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = assertCoreBookMembership(req, svc, req.query.book_id ?? req.query.bookId ?? '');
      const docCategory = req.query.doc_category || req.query.docCategory || null;
      const documents = svc.referenceData.listEvidenceDocuments(bookId, { docCategory });
      res.json({ documents });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // 5.4 FX Rates & Deterministic Integer Conversion
  router.post('/core/fx/rates', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const rate = svc.referenceData.upsertFxRate({
        bookId: b.book_id ?? b.bookId,
        fromCurrency: b.from_currency ?? b.fromCurrency,
        toCurrency: b.to_currency ?? b.toCurrency,
        rateDate: b.rate_date ?? b.rateDate,
        rateScaledInt: b.rate_scaled_int ?? b.rateScaledInt,
        rateScale: b.rate_scale ?? b.rateScale ?? 1000000,
        sourceLabel: b.source_label ?? b.sourceLabel ?? 'MANUAL',
        evidenceDocId: b.evidence_doc_id ?? b.evidenceDocId ?? null,
      });
      res.status(201).json(rate);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/core/fx/convert', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const result = svc.referenceData.convertCurrencyInteger({
        bookId: b.book_id ?? b.bookId,
        amountCents: b.amount_cents ?? b.amountCents,
        fromCurrency: b.from_currency ?? b.fromCurrency,
        toCurrency: b.to_currency ?? b.toCurrency,
        conversionDate: b.conversion_date ?? b.conversionDate,
      });
      res.json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // Baseline Calibration Confidence
  router.post('/core/baselines', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const item = svc.referenceData.createBaselineItem({
        bookId: b.book_id ?? b.bookId,
        targetModule: b.target_module ?? b.targetModule,
        targetEntityType: b.target_entity_type ?? b.targetEntityType,
        targetEntityRef: b.target_entity_ref ?? b.targetEntityRef ?? null,
        baselineDate: b.baseline_date ?? b.baselineDate,
        amountCents: b.amount_cents ?? b.amountCents,
        currencyCode: b.currency_code ?? b.currencyCode ?? 'AUD',
        confidenceStatus: b.confidence_status ?? b.confidenceStatus ?? 'NEEDS_RESEARCH',
        researchNotes: b.research_notes ?? b.researchNotes ?? null,
        evidenceDocId: b.evidence_doc_id ?? b.evidenceDocId ?? null,
      });
      res.status(201).json(item);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/baselines/open', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = req.query.book_id || req.query.bookId || '';
      res.json({ items: svc.referenceData.listOpenBaselineItems(bookId) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/core/baselines/:id/verify', authMw, (req, res) => {
    try {
      assertCoreWriteAllowed(req);
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookTenant(req, b.book_id ?? b.bookId);
      const updated = svc.referenceData.verifyBaselineItem({
        bookId,
        baselineItemId: req.params.id,
        evidenceDocId: b.evidence_doc_id ?? b.evidenceDocId,
        verifiedAmountCents: b.verified_amount_cents ?? b.verifiedAmountCents ?? null,
        researchNotes: b.research_notes ?? b.researchNotes ?? null,
        actorId: resolveServerActorId(req, b.actor_id ?? b.actorId),
        profileMode: resolveServerProfileMode(req, b.profile_mode ?? b.profileMode),
        requestId: req.requestId || 'req_verify',
      });
      res.json(updated);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // 5.5 Append & Verify Audit Log
  router.post('/core/audit-log', authMw, (req, res) => {
    try {
      assertCoreWriteAllowed(req, { requirePrivilegedAudit: true });
      const svc = getService();
      const b = req.body || {};
      const bookId = assertCoreBookTenant(req, b.book_id ?? b.bookId);
      const entry = svc.audit.appendAuditEntry({
        bookId,
        actorId: resolveServerActorId(req, b.actor_id ?? b.actorId),
        profileMode: resolveServerProfileMode(req, b.profile_mode ?? b.profileMode),
        selfAttested: Boolean(b.self_attested ?? b.selfAttested),
        moduleKey: b.module_key ?? b.moduleKey ?? 'entry.core',
        actionType: b.action_type ?? b.actionType,
        entityType: b.entity_type ?? b.entityType,
        entityId: b.entity_id ?? b.entityId,
        requestId: b.request_id ?? b.requestId ?? req.requestId ?? 'req_audit',
        correlationId: b.correlation_id ?? b.correlationId ?? null,
        batchId: b.batch_id ?? b.batchId ?? null,
        idempotencyKey: b.idempotency_key ?? b.idempotencyKey ?? null,
        beforeState: b.before_state ?? b.beforeState ?? null,
        afterState: b.after_state ?? b.afterState ?? null,
      });
      res.status(201).json(entry);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/audit-log', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = assertCoreBookTenant(req, req.query.book_id || req.query.bookId || '');
      res.json({ entries: svc.audit.listAuditEntries(bookId, { limit: req.query.limit || 100 }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/audit-log/verify', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = assertCoreBookTenant(req, req.query.book_id || req.query.bookId || '');
      res.json(svc.audit.verifyAuditChain(bookId));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  // -------------------------------------------------------------------------
  // Layer 1: Discovery & Baseline Calibration Wizard + Starter Cutover
  // -------------------------------------------------------------------------

  function resolveBooksOpeningAccounts(targetLedgerId) {
    if (!ledger || typeof ledger.listAccounts !== 'function') return null;
    const accounts = ledger.listAccounts(targetLedgerId).filter((a) => !a.isArchived && !a.isControlAccount);
    const assetAcc =
      accounts.find((a) => a.type === 'asset' && /cash|bank|checking|transaction/i.test(`${a.code} ${a.name}`)) ||
      accounts.find((a) => a.type === 'asset');
    const liabilityAcc =
      accounts.find((a) => a.type === 'liability' && /loan|payable|credit|debt/i.test(`${a.code} ${a.name}`)) ||
      accounts.find((a) => a.type === 'liability');
    const equityAcc =
      accounts.find((a) => a.type === 'equity' && /opening|retained|owner|equity|net worth/i.test(`${a.code} ${a.name}`)) ||
      accounts.find((a) => a.type === 'equity');
    if (!assetAcc || !liabilityAcc || !equityAcc) return null;
    return { assetAcc, liabilityAcc, equityAcc };
  }

  function normalizeTargetModuleKey(targetModule) {
    const raw = String(targetModule || 'entry.books').trim().toLowerCase().replace(/^entry\./, '').replace(/^erp\./, '');
    if (raw === 'lease' || raw === 'leasing') return 'leases';
    if (raw === 'loan') return 'loans';
    if (raw === 'pay') return 'payroll';
    if (raw === 'entry' || raw === '') return 'books';
    return ERP_MODULE_TYPES.includes(raw) ? raw : 'books';
  }

  function resolveDiscoveryAccess(req) {
    const erpStore = req.ctx?.erpStore || null;
    const user = req.user || null;
    if (erpStore && user?.id) {
      const grants = erpStore.getUserGrants(user.id);
      const viewableModules = [];
      const editableModules = [];
      for (const mod of ERP_MODULE_TYPES) {
        const g = grants?.modules?.[mod];
        if (!g) continue;
        if (g.operationalRole !== 'none' || g.isModuleAdmin) viewableModules.push(mod);
        if (['operator', 'approver', 'owner'].includes(g.operationalRole)) editableModules.push(mod);
      }
      const booksRole = grants?.modules?.books?.operationalRole || 'none';
      const canCommitCutover =
        ['approver', 'owner'].includes(booksRole) || actorHasPermission(user, 'opening_balances.manage');
      return {
        enforced: true,
        viewableModules,
        editableModules,
        canCommitCutover,
      };
    }
    const canWriteSingleDb = !user || (!['viewer', 'auditor'].includes(String(user.role || '').toLowerCase()) && actorHasPermission(user, 'journal.create'));
    return {
      enforced: Boolean(user),
      viewableModules: [...ERP_MODULE_TYPES],
      editableModules: canWriteSingleDb ? [...ERP_MODULE_TYPES] : [],
      canCommitCutover: !user || actorHasPermission(user, 'opening_balances.manage'),
    };
  }

  router.get('/core/onboarding/status', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = String(req.query.bookId || req.system?.slug || 'default').trim();
      const access = resolveDiscoveryAccess(req);
      const session = svc.onboarding.getSession(bookId);
      const items = session ? svc.onboarding.listDiscoveryItems(bookId) : [];
      const refinementQueue = session ? svc.onboarding.listRefinementQueue(bookId) : [];
      const pendingRefinements = refinementQueue.filter((r) => String(r.status || '').toUpperCase() !== 'RESOLVED');

      let journalCount = 0;
      if (req.ctx?.db) {
        try {
          journalCount = Number(req.ctx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get()?.c || 0);
        } catch {
          journalCount = 0;
        }
      }

      const enabledModules = Array.isArray(req.system?.modules)
        ? req.system.modules.filter((m) => m.status === 'active').map((m) => m.moduleType)
        : [...ERP_MODULE_TYPES];

      const calibratedModSet = new Set(items.map((it) => normalizeTargetModuleKey(it.targetModule)));
      const uncalibratedModules =
        session?.state === 'LIVE'
          ? enabledModules.filter((m) => m !== 'books' && !calibratedModSet.has(m) && access.editableModules.includes(m))
          : [];

      const entityContext = req.ctx?.erpStore ? req.ctx.erpStore.getEntityContext() : null;
      const defaultBookProfile = entityContext?.bookPurpose === 'HOUSEHOLD' ? 'PERSONAL' : 'BUSINESS';

      res.json({
        bookId,
        hasSession: Boolean(session),
        state: session?.state || 'NOT_STARTED',
        bookProfile: session?.bookProfile || defaultBookProfile,
        isEmptyBooks: journalCount === 0,
        journalCount,
        pendingRefinementsCount: pendingRefinements.length,
        enabledModules,
        viewableModules: access.viewableModules,
        editableModules: access.editableModules,
        uncalibratedModules,
        canCommitCutover: access.canCommitCutover,
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  function ensureCoreBookExists(svc, bookId, bookProfile, system = null, identityContext = null) {
    const cleanId = String(bookId || '').trim();
    if (!cleanId) return null;
    const profileMode = String(bookProfile || '').toUpperCase() === 'PERSONAL' ? 'PERSONAL_BOOK' : 'MULTI_USER_SOD';
    const name = String(system?.name || cleanId).trim() || cleanId;

    if (system?.slug && system?.erpGuid) {
      const canonical = svc.governance.ensureCatalogSystemBook({
        systemSlug: system.slug,
        tenantErpGuid: system.erpGuid,
        baseCurrency: system.currency,
        pathGenerationId: system.pathGenerationId || '',
        name: system.name || system.slug,
      });
      if (cleanId === system.slug) return canonical;

      const existing = svc.governance.getBook(cleanId);
      if (existing) {
        return svc.governance.bindBookToSystem({
          bookId: cleanId,
          systemBookId: system.slug,
          tenantErpGuid: system.erpGuid,
        });
      }
      return svc.governance.createBook({
        bookId: cleanId,
        name,
        baseCurrency: canonical.baseCurrency,
        profileMode,
        tenantErpGuid: system.erpGuid,
        systemBookId: system.slug,
      });
    }

    const tenantGuid = String(identityContext?.tenantErpGuid || '').trim().toLowerCase();
    if (tenantGuid) {
      const anchor = svc.db.prepare(`
        SELECT book_id AS bookId, base_currency AS baseCurrency
        FROM books
        WHERE tenant_erp_guid = ? AND system_book_id = book_id
        LIMIT 1
      `).get(tenantGuid);
      if (anchor) {
        if (cleanId === anchor.bookId) return svc.governance.getBook(cleanId);
        const existing = svc.governance.getBook(cleanId);
        return existing
          ? svc.governance.bindBookToSystem({ bookId: cleanId, systemBookId: anchor.bookId, tenantErpGuid: tenantGuid })
          : svc.governance.createBook({
            bookId: cleanId,
            name,
            baseCurrency: anchor.baseCurrency,
            profileMode,
            tenantErpGuid: tenantGuid,
            systemBookId: anchor.bookId,
          });
      }
      const existing = svc.governance.getBook(cleanId);
      if (existing) {
        return svc.governance.ensureCatalogSystemBook({
          systemSlug: cleanId,
          tenantErpGuid: tenantGuid,
          baseCurrency: existing.baseCurrency,
          pathGenerationId: '',
          name: existing.name || name,
        });
      }
      return svc.governance.createBook({
        bookId: cleanId,
        name,
        baseCurrency: 'AUD',
        profileMode,
        tenantErpGuid: tenantGuid,
        systemBookId: cleanId,
      });
    }

    const existing = svc.governance.getBook(cleanId);
    if (existing) return existing;
    return svc.governance.createBook({
      bookId: cleanId,
      name,
      baseCurrency: 'AUD',
      profileMode,
    });
  }

  router.post('/core/onboarding/sessions', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const bookId = b.book_id ?? b.bookId ?? req.system?.slug ?? 'default';
      const bookProfile = b.book_profile ?? b.bookProfile ?? 'PERSONAL';
      ensureCoreBookExists(svc, bookId, bookProfile, req.system, req.identityContext);
      const out = svc.onboarding.startOrResumeOnboarding({
        bookId,
        bookProfile,
        observationWindowDays: b.observation_window_days ?? b.observationWindowDays ?? 60,
      });
      res.status(201).json({
        ...out,
        scorecard: svc.onboarding.evaluateSufficiencyGate(out.session.bookId),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/onboarding/sessions/:bookId', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = req.params.bookId;
      const session = svc.onboarding.getSession(bookId);
      if (!session) {
        return res.status(404).json({ error: `Onboarding session not found for book "${bookId}".`, code: 'ONBOARDING_NOT_FOUND' });
      }
      const access = resolveDiscoveryAccess(req);
      const allItems = svc.onboarding.listDiscoveryItems(bookId);
      const filteredItems = allItems
        .filter((it) => !access.enforced || access.viewableModules.includes(normalizeTargetModuleKey(it.targetModule)))
        .map((it) => ({
          ...it,
          moduleKey: normalizeTargetModuleKey(it.targetModule),
          canEdit: !access.enforced || access.editableModules.includes(normalizeTargetModuleKey(it.targetModule)),
        }));
      const allRefinements = svc.onboarding.listRefinementQueue(bookId);
      const filteredRefinements = allRefinements.filter(
        (r) => !access.enforced || access.viewableModules.includes(normalizeTargetModuleKey(r.targetModule || 'entry.books'))
      );

      return res.json({
        session,
        items: filteredItems,
        scorecard: svc.onboarding.evaluateSufficiencyGate(bookId),
        detectedPatterns: svc.onboarding.detectRecurringPatterns(bookId),
        refinementQueue: filteredRefinements,
        viewableModules: access.viewableModules,
        editableModules: access.editableModules,
        canCommitCutover: access.canCommitCutover,
      });
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/items', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const access = resolveDiscoveryAccess(req);
      const targetModKey = normalizeTargetModuleKey(b.target_module ?? b.targetModule ?? 'entry.books');
      if (access.enforced && !access.editableModules.includes(targetModKey)) {
        return res.status(403).json({
          error: `You do not have operational write access to module "${targetModKey}" for Discovery.`,
          code: 'MODULE_DISCOVERY_FORBIDDEN',
          moduleKey: targetModKey,
        });
      }
      const item = svc.onboarding.upsertDiscoveryItem({
        bookId: req.params.bookId,
        promptKey: b.prompt_key ?? b.promptKey,
        title: b.title,
        category: b.category,
        accountClass: b.account_class ?? b.accountClass,
        impactTier: b.impact_tier ?? b.impactTier,
        confidenceStatus: b.confidence_status ?? b.confidenceStatus,
        amountCents: b.amount_cents ?? b.amountCents ?? 0,
        cadence: b.cadence,
        nextDueDate: b.next_due_date ?? b.nextDueDate ?? null,
        fundingAccountRef: b.funding_account_ref ?? b.fundingAccountRef ?? null,
        targetModule: b.target_module ?? b.targetModule,
        whereToLookHint: b.where_to_look_hint ?? b.whereToLookHint,
        notes: b.notes,
        isProvisional: Boolean(b.is_provisional ?? b.isProvisional),
      });
      res.json({
        item,
        scorecard: svc.onboarding.evaluateSufficiencyGate(req.params.bookId),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/module-calibrate', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const modKey = normalizeTargetModuleKey(b.moduleKey ?? b.targetModule);
      const access = resolveDiscoveryAccess(req);
      if (access.enforced && !access.editableModules.includes(modKey)) {
        return res.status(403).json({
          error: `You do not have operational write access to calibrate module "${modKey}".`,
          code: 'MODULE_DISCOVERY_FORBIDDEN',
          moduleKey: modKey,
        });
      }
      const bookId = req.params.bookId;
      ensureCoreBookExists(svc, bookId, b.bookProfile || 'PERSONAL', req.system, req.identityContext);
      let session = svc.onboarding.getSession(bookId);
      if (!session) {
        const started = svc.onboarding.startOrResumeOnboarding({
          bookId,
          bookProfile: b.bookProfile || 'PERSONAL',
        });
        session = started.session;
      }
      const startFromZero = Boolean(b.startFromZero);
      const amountCents = startFromZero ? 0 : Math.round(Number(b.amountCents || 0));
      const item = svc.onboarding.upsertDiscoveryItem({
        bookId,
        promptKey: `module_opening_${modKey}`,
        title: b.title || `Opening Calibration — ${modKey}`,
        category: `${modKey}_opening`,
        accountClass: b.accountClass || 'asset',
        impactTier: 'MINOR_OPTIONAL',
        confidenceStatus: startFromZero ? 'VERIFIED' : (b.confidenceStatus || 'ESTIMATED'),
        amountCents,
        cadence: 'ONE_OFF',
        targetModule: `entry.${modKey}`,
        notes: b.notes || (startFromZero ? 'Started module from $0.00 opening balance.' : 'Post-cutover module calibration.'),
      });
      return res.status(201).json({
        calibrated: true,
        moduleKey: modKey,
        item,
        scorecard: svc.onboarding.evaluateSufficiencyGate(bookId),
      });
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/staging', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const out = svc.onboarding.ingestStagingTransactions({
        bookId: req.params.bookId,
        transactions: Array.isArray(b.transactions) ? b.transactions : [],
      });
      res.status(201).json({
        ...out,
        scorecard: svc.onboarding.evaluateSufficiencyGate(req.params.bookId),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.patch('/core/onboarding/sessions/:bookId/staging/:stagingTxId', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const tx = svc.onboarding.tagStagingTransaction({
        bookId: req.params.bookId,
        stagingTxId: req.params.stagingTxId,
        category: b.category ?? null,
        ownerTagStatus: b.owner_tag_status ?? b.ownerTagStatus ?? null,
      });
      res.json({
        transaction: tx,
        scorecard: svc.onboarding.evaluateSufficiencyGate(req.params.bookId),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/cutover', authMw, (req, res) => {
    try {
      const access = resolveDiscoveryAccess(req);
      if (access.enforced && !access.canCommitCutover) {
        return res.status(403).json({
          error: 'Entry.Books Approver/Owner role or opening_balances.manage permission is required to commit Starter Cutover.',
          code: 'CUTOVER_PERMISSION_REQUIRED',
        });
      }
      const svc = getService();
      const b = req.body || {};
      const targetLedgerId = typeof getLedgerId === 'function' ? getLedgerId(req) : 1;
      const result = svc.onboarding.commitStarterCutover({
        bookId: req.params.bookId,
        cutoverDate: b.cutover_date ?? b.cutoverDate,
        allowKnownGapsOverride: Boolean(b.allow_known_gaps_override ?? b.allowKnownGapsOverride),
        actorId: req.user?.username || 'system',
        requestId: req.requestId || '',
        postOpeningJournal: (payload) => {
          const accts = resolveBooksOpeningAccounts(targetLedgerId);
          if (!accts) return null;
          const lines = [];
          if (payload.totalOpeningAssetsCents > 0) {
            lines.push({
              accountId: accts.assetAcc.id,
              debit: formatCentsToDecimal(payload.totalOpeningAssetsCents),
              credit: '0',
            });
          }
          if (payload.totalOpeningLiabilitiesCents > 0) {
            lines.push({
              accountId: accts.liabilityAcc.id,
              debit: '0',
              credit: formatCentsToDecimal(payload.totalOpeningLiabilitiesCents),
            });
          }
          if (payload.openingEquityNetWorthCents > 0) {
            lines.push({
              accountId: accts.equityAcc.id,
              debit: '0',
              credit: formatCentsToDecimal(payload.openingEquityNetWorthCents),
            });
          } else if (payload.openingEquityNetWorthCents < 0) {
            lines.push({
              accountId: accts.equityAcc.id,
              debit: formatCentsToDecimal(Math.abs(payload.openingEquityNetWorthCents)),
              credit: '0',
            });
          }
          if (lines.length < 2) return null;
          const tag = payload.provisionalTag ? ` [${payload.provisionalTag}]` : '';
          const je = ledger.createJournalEntry(
            {
              entryDate: payload.cutoverDate,
              description: `Starter Opening Baseline Cutover (${payload.bookProfile})${tag}`,
              entryType: 'standard',
              lines,
            },
            targetLedgerId,
            req.user
          );
          return { journalEntryId: je.id };
        },
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/onboarding/sessions/:bookId/refinements', authMw, (req, res) => {
    try {
      const svc = getService();
      res.json({ refinements: svc.onboarding.listRefinementQueue(req.params.bookId) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/refinements/:baselineItemId/resolve', authMw, (req, res) => {
    try {
      const access = resolveDiscoveryAccess(req);
      if (access.enforced && !access.canCommitCutover) {
        return res.status(403).json({
          error: 'Entry.Books Approver/Owner role or opening_balances.manage permission is required to post Refinement True-Up journals.',
          code: 'CUTOVER_PERMISSION_REQUIRED',
        });
      }
      const svc = getService();
      const b = req.body || {};
      const targetLedgerId = typeof getLedgerId === 'function' ? getLedgerId(req) : 1;
      const result = svc.onboarding.resolveRefinementItem({
        bookId: req.params.bookId,
        baselineItemId: req.params.baselineItemId,
        confirmedAmountCents: b.confirmed_amount_cents ?? b.confirmedAmountCents ?? 0,
        effectiveDate: b.effective_date ?? b.effectiveDate,
        actorId: req.user?.username || 'system',
        requestId: req.requestId || '',
        notes: b.notes ?? null,
        postTrueUpJournal: (payload) => {
          const accts = resolveBooksOpeningAccounts(targetLedgerId);
          if (!accts) return null;
          const absDelta = Math.abs(payload.deltaCents);
          if (absDelta === 0) return null;
          const amtDec = formatCentsToDecimal(absDelta);
          const isAsset = payload.accountClass === 'asset';
          const targetAcc = isAsset ? accts.assetAcc : accts.liabilityAcc;
          const increase = payload.deltaCents > 0;
          // Asset increase = Dr Asset / Cr Equity; Liability increase = Dr Equity / Cr Liability
          const debitTarget = (isAsset && increase) || (!isAsset && !increase);
          const lines = debitTarget
            ? [
                { accountId: targetAcc.id, debit: amtDec, credit: '0' },
                { accountId: accts.equityAcc.id, debit: '0', credit: amtDec },
              ]
            : [
                { accountId: accts.equityAcc.id, debit: amtDec, credit: '0' },
                { accountId: targetAcc.id, debit: '0', credit: amtDec },
              ];
          const je = ledger.createJournalEntry(
            {
              entryDate: payload.effectiveDate,
              description: `Opening Balance Adjustment (${payload.promptKey || payload.baselineItemId})`,
              entryType: 'standard',
              lines,
            },
            targetLedgerId,
            req.user
          );
          return { journalEntryId: je.id };
        },
      });
      res.json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    if (!ownsSharedService || !sharedService?.db) return;
    try {
      sharedService.db.close();
    } finally {
      sharedService = null;
      ownsSharedService = false;
    }
  };

  return router;
}
