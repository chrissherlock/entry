/**
 * HTTP Controller for Authoritative Ledger Events (`/api/v1/ledger-events`).
 */

import { Router } from 'express';
import { createLedgerEventsService, resolveEventNamespaceOwner, SUPPORTED_LEDGER_EVENT_TYPES } from '../models/accounting/ledger-events.js';
import { SUPPORTED_LEDGER_EVENT_VERSIONS } from '../models/shared/compatibility.js';
import {
  verifyModuleDispatchHeader,
  normalizeProvenanceEnvelope,
  verifyModuleProvenanceHeader,
} from '../../packages/shared-config/index.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  evaluateCrossModuleAuthority,
} from '../models/shared/cross-module-security.js';
import { createLedger } from '../models/ledger/ledger.js';
import { actorHasPermission } from '../models/auth/permissions.js';
import { resolveCanonicalModuleId } from '../models/shared/module-registry.js';
import { assertRegisteredBooksProducerGuid } from '../models/shared/producer-module-identity.js';
import { recordCurrentTraceEvent, runWithCurrentTraceSpan, setCurrentTraceContext } from '../middleware/request-tracing.js';

export function resolveRequestLedger(db, requestContext, createLedgerFactory = createLedger) {
  // A request-scoped ledger is safe only when it was resolved from the exact
  // same database handle used by this controller. Never pair a tenant's
  // ledger object with another tenant's database connection.
  return requestContext?.ledger && requestContext.db === db
    ? requestContext.ledger
    : createLedgerFactory(db);
}

export function createLedgerEventsRouter({
  resolveDb,
  ledger,
  audit,
  requireAuth,
  requirePermission,
  getLedgerId,
  resolveAuthorizedLedgerId,
}) {
  const router = Router();

  router.get('/ledger-events/types', requireAuth, (_req, res) => {
    res.json({ eventTypes: SUPPORTED_LEDGER_EVENT_TYPES });
  });

  router.get('/ledger-events/provenance', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const db = resolveDb(req);
    const requestLedger = resolveRequestLedger(db, req.ctx);
    const svc = createLedgerEventsService(db, requestLedger);
    const trace = svc.getLedgerEventProvenanceTrace({
      ledgerId: getLedgerId(req),
      journalEntryId: req.query.journalEntryId ?? null,
      eventId: req.query.eventId ?? null,
      idempotencyKey: req.query.idempotencyKey || '',
      sourceEventRef: req.query.sourceEventRef || '',
      sourceRecordRef: req.query.sourceRecordRef || '',
    });
    if (!trace) {
      return res.status(404).json({
        error: 'No ledger event provenance record matched the supplied lookup key.',
        code: 'LEDGER_EVENT_PROVENANCE_NOT_FOUND',
      });
    }
    return res.json(trace);
  });

  router.get('/ledger-events', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const db = resolveDb(req);
    // Bind the service to the same tenant context as its database. The global
    // ledger proxy is useful for routers wired once at startup, but this
    // request-scoped controller already has the resolved context on req.ctx.
    // Using req.ctx.ledger prevents a context mismatch between the event DB
    // and account lookups performed by the posting service.
    const requestLedger = resolveRequestLedger(db, req.ctx);
    const svc = createLedgerEventsService(db, requestLedger);
    const opts = {
      ledgerId: getLedgerId(req),
      sourceSystem: req.query.sourceSystem || '',
      requestId: req.query.requestId || '',
      limit: req.query.limit || 50,
    };
    const events = svc.listLedgerEvents(opts);
    if (String(req.query.includeRejections || '') === '1' || req.query.includeRejections === 'true') {
      const rejections = svc.listLedgerEventRejections(opts);
      return res.json({ events, rejections });
    }
    return res.json({ events });
  });

  router.post('/ledger-events', requireAuth, (req, res) => {
    const db = resolveDb(req);
    // Bind the service to the same tenant context as its database. The global
    // ledger proxy is useful for routers wired once at startup, but this
    // request-scoped controller already has the resolved context on req.ctx.
    // Using req.ctx.ledger prevents a context mismatch between the event DB
    // and account lookups performed by the posting service.
    const requestLedger = resolveRequestLedger(db, req.ctx);
    const svc = createLedgerEventsService(db, requestLedger);
    const body = req.body ?? {};
    const eventVersion = body.eventVersion !== undefined ? body.eventVersion : 1;
    if (typeof eventVersion !== 'number' || !Number.isSafeInteger(eventVersion) || eventVersion <= 0 || !SUPPORTED_LEDGER_EVENT_VERSIONS.includes(eventVersion)) {
      return res.status(400).json({
        error: `Unsupported ledger eventVersion "${body.eventVersion}". Supported versions: ${SUPPORTED_LEDGER_EVENT_VERSIONS.join(', ')}.`,
        code: 'UNSUPPORTED_EVENT_VERSION',
      });
    }
    const idempotencyKey =
      req.headers['idempotency-key'] || body.idempotencyKey || '';
    const entityId =
      body.entityId || req.headers['x-entity-id'] || req.context?.activeEntityId || 'default';
    const candidateLedgerId =
      body.ledgerId || req.headers['x-ledger-id'] || getLedgerId(req);
    const targetLedgerId = resolveAuthorizedLedgerId
      ? resolveAuthorizedLedgerId(req.user, candidateLedgerId)
      : getLedgerId(req);

    const sourceModuleGuid =
      req.headers['x-module-guid'] || body.sourceModuleGuid || null;
    const sourceSystem = body.sourceSystem || 'external';
    recordCurrentTraceEvent('ledger_event.execution_context.resolved', {
      requestDatabaseMatched: Boolean(req.ctx?.db && req.ctx.db === db),
      requestLedgerBoundToDatabase: Boolean(req.ctx?.ledger && req.ctx.db === db),
      ledgerResolution: req.ctx?.ledger && req.ctx.db === db ? 'request_context' : 'database_local_fallback',
      ledgerId: Number(targetLedgerId),
      tenantSlug: req.system?.slug || null,
    });
    setCurrentTraceContext({ ledgerId: Number(targetLedgerId), module: 'entry.books' });
    recordCurrentTraceEvent('ledger_event.validation.completed', {
      eventType: body.eventType || '',
      sourceSystem,
      ledgerId: Number(targetLedgerId),
      eventVersion,
    });
    const rawSecurityEnvelope = req.headers[CROSS_MODULE_ENVELOPE_HEADER];
    let verifiedV2Envelope = false;
    if (rawSecurityEnvelope) {
      const pepDecision = evaluateCrossModuleAuthority({
        envelopeHeader: rawSecurityEnvelope,
        expectedRecipientModule: 'entry.books',
        expectedCapability: 'books:ledger_events:post',
        producerModule: sourceSystem,
        producerGuid: sourceModuleGuid || '',
        idempotencyKey,
        ledgerId: Number(targetLedgerId),
        transport: 'async',
        allowLegacyV1: false,
      });
      if (!pepDecision.allowed) {
        return res.status(403).json({
          error: pepDecision.reason,
          code: pepDecision.code,
        });
      }
      verifiedV2Envelope = true;
    }

    const verifiedModuleProducer = verifyModuleDispatchHeader(
      req.headers['x-entry-module-auth'],
      {
        moduleKey: sourceSystem,
        moduleGuid: sourceModuleGuid || '',
        idempotencyKey,
      }
    );
    const eventProducer = resolveEventNamespaceOwner(body.eventType, eventVersion);
    const canonicalSource = resolveCanonicalModuleId(sourceSystem, { allowExternal: false });
    const producerModuleType = {
      'entry.assets': 'assets',
      'entry.investments': 'investments',
      'entry.projects': 'projects',
      'entry.books.ap': 'payables',
      'entry.books.ar': 'receivables',
    }[canonicalSource];
    if ((verifiedModuleProducer || verifiedV2Envelope) && eventProducer && canonicalSource === eventProducer && producerModuleType) {
      try {
        assertRegisteredBooksProducerGuid(req, producerModuleType, sourceModuleGuid || '', {
          catalogMode: Boolean(req.system?.erpGuid),
        });
      } catch (error) {
        return res.status(error.status || 403).json({
          error: error.message,
          code: error.code || 'BOOKS_PRODUCER_MODULE_GUID_MISMATCH',
        });
      }
    }
    const authenticatedModuleEvent = Boolean(
      verifiedModuleProducer && eventProducer && canonicalSource === eventProducer
    );

    // A signed first-party module event is authorised by the producer identity,
    // not by the initiating user's general-purpose journal.create permission.
    // All other ledger-event requests remain subject to ordinary Books posting
    // permission. The model repeats the producer checks before posting.
    // Let the domain service record unsigned/cross-namespace producer attempts
    // in ledger_events_rejections. Only non-module event submissions need the
    // initiating actor's ordinary journal.create permission.
    if (!eventProducer && !actorHasPermission(req.user, 'journal.create')) {
      return res.status(403).json({
        error: 'Permission "journal.create" is required for this ledger event.',
        code: 'JOURNAL_CREATE_PERMISSION_REQUIRED',
      });
    }

    const rawProvenanceHeader = req.headers['x-entry-provenance-auth'];
    const hasProvenanceInput = body.provenance !== undefined && body.provenance !== null;
    const hasProvenanceHeader = Boolean(String(rawProvenanceHeader || '').trim());
    let verifiedProvenance = false;
    let normalizedProvenance = null;
    if (hasProvenanceInput || hasProvenanceHeader) {
      normalizedProvenance = normalizeProvenanceEnvelope(body.provenance);
      verifiedProvenance = Boolean(
        verifiedModuleProducer &&
        normalizedProvenance &&
        verifyModuleProvenanceHeader(rawProvenanceHeader, {
          moduleKey: sourceSystem,
          moduleGuid: sourceModuleGuid || '',
          idempotencyKey,
          provenance: normalizedProvenance,
        })
      );
      if (!verifiedProvenance) {
        return res.status(403).json({
          error: 'Invalid, unsigned, or tampered initiating-principal provenance envelope.',
          code: 'UNTRUSTED_PROVENANCE_ENVELOPE',
        });
      }
    }

    const result = runWithCurrentTraceSpan('ledger_event.post', {
      eventType: body.eventType || '',
      sourceSystem,
      ledgerId: Number(targetLedgerId),
    }, () => {
      const posted = svc.processLedgerEvent({
        idempotencyKey,
        eventType: body.eventType,
        sourceSystem,
        sourceModuleGuid,
        verifiedModuleProducer,
        verifiedProvenance,
        provenance: normalizedProvenance,
        dispatcherActor: req.user,
        entityId,
        ledgerId: targetLedgerId,
        effectiveDate: body.effectiveDate,
        externalRef: body.externalRef,
        description: body.description,
        payload: body.payload ?? {},
        eventVersion,
        strictPostingRules: Boolean(body.strictPostingRules),
        requestId: req.requestId || '',
        actor: req.user,
      });
      recordCurrentTraceEvent('ledger_event.posted', {
        eventId: posted.eventId,
        eventType: posted.eventType,
        journalEntryId: posted.journalEntryId,
        idempotentReplay: Boolean(posted.idempotentReplay),
      });
      return posted;
    });

    if (!result.idempotentReplay) {
      const auditActor = verifiedProvenance && normalizedProvenance
        ? {
            id: normalizedProvenance.initiatingActorId,
            username: normalizedProvenance.initiatingActorLabel || normalizedProvenance.initiatingActorId,
            role: normalizedProvenance.initiatingActorType === 'system' ? 'system' : '',
            principalType: normalizedProvenance.initiatingActorType,
          }
        : req.user;
      audit?.record?.({
        actor: auditActor,
        action: 'ledger_event.posted',
        targetType: 'journal_entry',
        targetId: result.journalEntryId,
        targetLabel: `${body.sourceSystem || 'external'} · ${result.eventType}`,
        details: {
          eventId: result.eventId,
          eventType: result.eventType,
          sourceSystem: body.sourceSystem || 'external',
          producerAuthenticated: authenticatedModuleEvent,
          producerModuleKey: eventProducer || null,
          producerModuleGuid: sourceModuleGuid || null,
          provenanceVerified: verifiedProvenance,
          initiatingActorId: normalizedProvenance?.initiatingActorId || String(req.user?.id || req.user?.username || ''),
          initiatingActorType: normalizedProvenance?.initiatingActorType || String(req.user?.principalType || 'human'),
          initiatedAt: normalizedProvenance?.initiatedAt || null,
          sourceActionRef: normalizedProvenance?.sourceActionRef || null,
          sourceRecordRef: normalizedProvenance?.sourceRecordRef || null,
          sourceAuditRef: normalizedProvenance?.sourceAuditRef || null,
          sourceEventRef: normalizedProvenance?.sourceEventRef || null,
          dispatcherActorId: String(req.user?.id || req.user?.username || ''),
          entityId,
          externalRef: body.externalRef || '',
          requestId: req.requestId || '',
        },
      });
    }

    res.status(result.idempotentReplay ? 200 : 201).json(result);
  });

  return router;
}
