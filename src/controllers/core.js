/**
 * `entry.core` REST API Router (`/api/v1/core/*`, Layer 0 / Wave 1).
 *
 * Implements Section 5 contracts of
 * `devdocs/plans/2026-12-12-technical_specification_entry_core_foundation.md`.
 */

import path from 'node:path';
import { openCoreDatabase, createEntryCoreService, CoreError } from '../models/core/index.js';
import { formatCentsToDecimal } from '../models/ledger/accounting-helpers.js';

export function createCoreRouter({
  express,
  requireAuth,
  ledger = null,
  getLedgerId = null,
  dataDir = null,
  coreService = null,
} = {}) {
  const router = express.Router();
  let sharedService = coreService;

  function getService() {
    if (!sharedService) {
      const dbPath = dataDir ? path.join(path.resolve(dataDir), 'core.db') : ':memory:';
      sharedService = createEntryCoreService(openCoreDatabase(dbPath));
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

  const authMw = requireAuth || ((_req, _res, next) => next());

  // Book bootstrap helper
  router.post('/core/books', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const book = svc.governance.createBook({
        bookId: b.book_id ?? b.bookId,
        name: b.name,
        baseCurrency: b.base_currency ?? b.baseCurrency ?? 'AUD',
        profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
        fiscalYearStartMd: b.fiscal_year_start_md ?? b.fiscalYearStartMd ?? '07-01',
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
      const result = svc.governance.authorizeGovernanceContext({
        bookId: b.book_id ?? b.bookId,
        actorId: b.actor_id ?? b.actorId ?? req.user?.username ?? 'system',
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
      const bookId = b.book_id ?? b.bookId;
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
      const bookId = req.query.book_id || req.query.bookId || '';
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
      const bookId = b.book_id ?? b.bookId;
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
            uploadedByActorId: b.uploaded_by_actor_id ?? b.uploadedByActorId ?? req.user?.username ?? 'system',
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
      const bookId = req.query.book_id || req.query.bookId || '';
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
      const svc = getService();
      const b = req.body || {};
      const updated = svc.referenceData.verifyBaselineItem({
        bookId: b.book_id ?? b.bookId,
        baselineItemId: req.params.id,
        evidenceDocId: b.evidence_doc_id ?? b.evidenceDocId,
        verifiedAmountCents: b.verified_amount_cents ?? b.verifiedAmountCents ?? null,
        researchNotes: b.research_notes ?? b.researchNotes ?? null,
        actorId: b.actor_id ?? b.actorId ?? req.user?.username ?? 'system',
        profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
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
      const svc = getService();
      const b = req.body || {};
      const entry = svc.audit.appendAuditEntry({
        bookId: b.book_id ?? b.bookId,
        actorId: b.actor_id ?? b.actorId ?? req.user?.username ?? 'system',
        profileMode: b.profile_mode ?? b.profileMode ?? 'MULTI_USER_SOD',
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
      const bookId = req.query.book_id || req.query.bookId || '';
      res.json({ entries: svc.audit.listAuditEntries(bookId, { limit: req.query.limit || 100 }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/core/audit-log/verify', authMw, (req, res) => {
    try {
      const svc = getService();
      const bookId = req.query.book_id || req.query.bookId || '';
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

  router.post('/core/onboarding/sessions', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
      const out = svc.onboarding.startOrResumeOnboarding({
        bookId: b.book_id ?? b.bookId,
        bookProfile: b.book_profile ?? b.bookProfile ?? 'PERSONAL',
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
      return res.json({
        session,
        items: svc.onboarding.listDiscoveryItems(bookId),
        scorecard: svc.onboarding.evaluateSufficiencyGate(bookId),
        detectedPatterns: svc.onboarding.detectRecurringPatterns(bookId),
        refinementQueue: svc.onboarding.listRefinementQueue(bookId),
      });
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  router.post('/core/onboarding/sessions/:bookId/items', authMw, (req, res) => {
    try {
      const svc = getService();
      const b = req.body || {};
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

  return router;
}
