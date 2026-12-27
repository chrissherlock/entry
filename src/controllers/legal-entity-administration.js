import { actorHasPermission } from '../models/auth/permissions.js';

export function createLegalEntityAdministrationRouter({
  express,
  requireAuth,
  resolveErpStore,
  resolveVerificationDecision = null,
  hasPostedHistory = null,
} = {}) {
  const router = express.Router();
  const authenticate = requireAuth || ((_req, _res, next) => next());

  function erpStore(req) {
    return typeof resolveErpStore === 'function'
      ? resolveErpStore(req)
      : req.ctx?.erpStore;
  }

  function service(req) {
    const store = erpStore(req);
    if (!store?.legalEntityAdministration) {
      const error = new Error('The authenticated ERP administration store is unavailable.');
      error.status = 503;
      error.code = 'LEGAL_ENTITY_ADMINISTRATION_UNAVAILABLE';
      throw error;
    }
    return store.legalEntityAdministration;
  }

  function principal(req, permission) {
    const identity = req.identityContext;
    const userId = Number(req.user?.id);
    if (!req.user || req.user.isDisabled !== false ||
        identity?.principalType !== 'human' ||
        !Number.isSafeInteger(userId) || userId <= 0 ||
        identity.principalId !== String(userId)) {
      const error = new Error('A verified active tenant human principal is required.');
      error.status = 401;
      error.code = 'LEGAL_ENTITY_HUMAN_PRINCIPAL_REQUIRED';
      throw error;
    }
    if (req.user.role === 'admin' || req.user.activeDuty !== 'operator') {
      const error = new Error('Legal-entity governance requires a specifically authorised operational-duty principal.');
      error.status = 403;
      error.code = 'LEGAL_ENTITY_OPERATIONAL_DUTY_REQUIRED';
      throw error;
    }
    const adminService = service(req);
    if (String(identity.tenantErpGuid || '').trim().toLowerCase() !==
        String(adminService.bookkeepingSystemRef || '').trim().toLowerCase()) {
      const error = new Error('The authenticated principal is not bound to this ERP Bookkeeping System.');
      error.status = 409;
      error.code = 'LEGAL_ENTITY_SYSTEM_IDENTITY_MISMATCH';
      throw error;
    }
    if (!actorHasPermission(req.user, permission)) {
      const error = new Error('The required legal-entity governance permission is missing.');
      error.status = 403;
      error.code = 'LEGAL_ENTITY_PERMISSION_REQUIRED';
      throw error;
    }
    return {
      principalRef: 'human:' + String(userId),
      actor: req.user,
    };
  }

  function verificationResolver(req) {
    const store = erpStore(req);
    const resolver = typeof resolveVerificationDecision === 'function'
      ? resolveVerificationDecision
      : store?.resolveIdentityVerification;
    if (typeof resolver !== 'function') return null;
    return (input) => {
      const resolverActor = principal(req, 'identity.verification.resolve');
      return resolver({
        ...input,
        actorPrincipalRef: resolverActor.principalRef,
        actor: { ...resolverActor.actor, identityContext: req.identityContext },
        purpose: 'LEGAL_ENTITY_OWNER_ASSIGNMENT',
      });
    };
  }

  function respondError(res, error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    res.status(status).json({
      error: status === 500 ? 'Legal-entity administration request failed.' : error.message,
      code: String(error?.code || 'LEGAL_ENTITY_ADMINISTRATION_FAILED'),
    });
  }

  router.get('/legal-entities', authenticate, (req, res) => {
    try {
      principal(req, 'legal_entity.view');
      res.json({ entities: service(req).listAccountingEntities() });
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.manage');
      const body = req.body || {};
      const entity = service(req).createAccountingEntity({
        displayLabel: body.displayLabel ?? body.display_label,
        description: body.description ?? '',
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
      });
      res.status(201).json(entity);
    } catch (error) { respondError(res, error); }
  });

  router.patch('/legal-entities/:entityRef/metadata', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.manage');
      const body = req.body || {};
      const entity = service(req).updateDescriptiveMetadata({
        accountingEntityRef: req.params.entityRef,
        displayLabel: body.displayLabel ?? body.display_label,
        description: body.description ?? '',
        expectedVersion: body.expectedVersion ?? body.expected_version,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
      });
      res.json(entity);
    } catch (error) { respondError(res, error); }
  });

  router.get('/legal-entities/lifecycle-proposals', authenticate, (req, res) => {
    try {
      principal(req, 'legal_entity.view');
      res.json({ proposals: service(req).listLifecycleProposals() });
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities/:entityRef/lifecycle-proposals', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.owner.propose');
      const body = req.body || {};
      const proposal = service(req).createLifecycleProposal({
        accountingEntityRef: req.params.entityRef,
        eventType: body.eventType ?? body.event_type,
        relatedAccountingEntityRef: body.relatedAccountingEntityRef ?? body.related_accounting_entity_ref ?? null,
        expectedLifecycleEventRef: body.expectedLifecycleEventRef ?? body.expected_lifecycle_event_ref ?? null,
        effectiveAt: body.effectiveAt ?? body.effective_at,
        claimRef: body.claimRef ?? body.claim_ref,
        verificationDecisionRef: body.verificationDecisionRef ?? body.verification_decision_ref,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
        requestId: req.requestId || '',
      });
      res.status(201).json(proposal);
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities/lifecycle-proposals/:proposalRef/decision', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.owner.approve');
      const body = req.body || {};
      const result = service(req).decideLifecycleProposal({
        lifecycleProposalRef: req.params.proposalRef,
        decision: body.decision,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
        resolveVerificationDecision: verificationResolver(req),
        hasPostedHistory: typeof hasPostedHistory === 'function'
          ? () => hasPostedHistory(req)
          : () => erpStore(req)?.hasPostedHistory?.() ?? null,
      });
      res.json(result);
    } catch (error) { respondError(res, error); }
  });

  router.get('/legal-entities/ownership-diagnostics', authenticate, (req, res) => {
    try {
      principal(req, 'legal_entity.view');
      res.json({ diagnostics: service(req).getOwnershipDiagnostics() });
    } catch (error) { respondError(res, error); }
  });

  router.get('/legal-entities/legacy-reviews', authenticate, (req, res) => {
    try {
      principal(req, 'legal_entity.view');
      res.json({ reviews: service(req).listLegacyOwnershipReviews() });
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities/legacy-reviews', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.owner.approve');
      const body = req.body || {};
      const review = service(req).recordLegacyOwnershipReview({
        legacyScopeRef: body.legacyScopeRef ?? body.legacy_scope_ref,
        classification: body.classification,
        disposition: body.disposition,
        candidateAccountingEntityRef: body.candidateAccountingEntityRef ?? body.candidate_accounting_entity_ref ?? null,
        claimRef: body.claimRef ?? body.claim_ref ?? null,
        verificationDecisionRef: body.verificationDecisionRef ?? body.verification_decision_ref ?? null,
        mappingDecisionRef: body.mappingDecisionRef ?? body.mapping_decision_ref ?? null,
        effectiveAt: body.effectiveAt ?? body.effective_at ?? null,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
        requestId: req.requestId || '',
        resolveVerificationDecision: verificationResolver(req),
      });
      res.status(201).json(review);
    } catch (error) { respondError(res, error); }
  });

  router.get('/legal-entities/owner-proposals', authenticate, (req, res) => {
    try {
      principal(req, 'legal_entity.view');
      res.json({ proposals: service(req).listOwnerProposals() });
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities/owner-proposals', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.owner.propose');
      const body = req.body || {};
      const proposal = service(req).createOwnerProposal({
        accountingEntityRef: body.accountingEntityRef ?? body.accounting_entity_ref,
        expectedOwnerVersion: body.expectedOwnerVersion ?? body.expected_owner_version,
        expectedOwnerEventRef: body.expectedOwnerEventRef ?? body.expected_owner_event_ref ?? null,
        expectedOwnerRef: body.expectedOwnerRef ?? body.expected_owner_ref ?? null,
        effectiveAt: body.effectiveAt ?? body.effective_at,
        claimRef: body.claimRef ?? body.claim_ref,
        verificationDecisionRef: body.verificationDecisionRef ?? body.verification_decision_ref,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
        requestId: req.requestId || '',
      });
      res.status(201).json(proposal);
    } catch (error) { respondError(res, error); }
  });

  router.post('/legal-entities/owner-proposals/:proposalRef/decision', authenticate, (req, res) => {
    try {
      const actor = principal(req, 'legal_entity.owner.approve');
      const body = req.body || {};
      const result = service(req).decideOwnerProposal({
        proposalRef: req.params.proposalRef,
        decision: body.decision,
        actorPrincipalRef: actor.principalRef,
        actor: actor.actor,
        reason: body.reason,
        resolveVerificationDecision: verificationResolver(req),
        hasPostedHistory: typeof hasPostedHistory === 'function'
          ? () => hasPostedHistory(req)
          : () => erpStore(req)?.hasPostedHistory?.() ?? null,
      });
      res.json(result);
    } catch (error) { respondError(res, error); }
  });

  return router;
}
