# Cross-Module Security Interaction Inventory and Threat Model

**Issue:** [#1104 — Define unified cross-module authentication, identity and delegated authorisation](https://github.com/chrissherlock/entry/issues/1104)  
**Status:** AC-01 source inventory, first pass  
**Reviewed:** 2026-12-29  
**Base:** `main` at issue review; implementation branch `security/1104-cross-module-trust-inventory`

## 1. Purpose and evidence boundary

This document records the current source/specification inventory needed for AC-01. It is a source-level review, not a claim that every deployment configuration or runtime interaction has been exercised. The inventory distinguishes the repository's declared contract from verified implementation paths and records unresolved coverage explicitly.

The existing bearer-token capability is part of the starting architecture. This review does not propose introducing bearer tokens from scratch.

## 2. Current module interaction registry

The canonical registry is `src/models/shared/cross-module-contracts.js`, documented by `docs/specs/cross-module-contract-conformance.md`.

| Module | Declared role | Declared interaction |
|---|---|---|
| Books | Consumer | Receives ledger events at `POST /api/v1/ledger-events` and accounting commands through `src/models/accounting/commands.js`. |
| Receivables | Trusted event producer | `ar_events_outbox` → shared outbox dispatcher → Books. |
| Payables | Trusted event producer | `payables_events_outbox` → shared outbox dispatcher → Books. |
| Leasing | Trusted event producer | `outbox_events` → shared lifecycle/Books adapter → Books; also receives signed Payroll acknowledgement events and Treasury provider-remittance events. |
| Loans | Trusted event producer | `loan_events_outbox` → shared lifecycle/Books adapter → Books. |
| Treasury | Trusted event producer | Books cash events through `treasury_events_outbox`; operational remittance events through a separate signed Leasing adapter. |
| Assets | Trusted event producer | `asset_events_outbox` → shared outbox dispatcher → Books. |
| Projects | Trusted event producer | `project_events_outbox` → shared outbox dispatcher → Books. |
| Investments | Trusted event producer | `investment_events_outbox` → shared outbox dispatcher → Books. |
| Stock | Hybrid | Direct Books inventory command plus queued consumables events through `stock_outbox`. |
| Payroll | Hybrid | Durable Books posting command plus a separate Leasing acknowledgement outbox. |
| Tax | No trusted producer role | Read-only statutory workpaper analytics in the cross-module ledger-event registry. |

The registry is specifically a cross-module ledger-event contract. It is not, by itself, a complete inventory of every API call, shared-identity handoff, integration/webhook, operational acknowledgement, scheduled action or other service-to-service interaction in Entry. Those additional paths must be reconciled before AC-01 can be marked complete.

## 3. Declared trusted-event producer and receiver paths

The canonical producer namespace inventory in `docs/specs/trusted-module-posting-authority.md` identifies these dispatchers:

| Producer | Event namespace | Outbox / dispatcher |
|---|---|---|
| Receivables | `entry.books.ar` | `apps/receivables/service.js`, `ar_events_outbox`, `dispatchReceivablesOutbox` |
| Payables | `entry.books.ap` | `apps/payables/service.js`, `payables_events_outbox`, `dispatchPayablesOutbox` |
| Leasing | `entry.lease` | `apps/leasing/outbox-dispatcher.js`, `outbox_events`, `dispatchLeasingOutbox` |
| Loans | `entry.loan` | `apps/loans/outbox-dispatcher.js`, `loan_events_outbox`, `dispatchLoanOutbox` |
| Treasury | `entry.treasury` | `apps/treasury/outbox-dispatcher.js` / `treasury_events_outbox`; separate `remittance-outbox-dispatcher.js` / `treasury_remittance_outbox` |
| Stock | `entry.stock` | `apps/stock/app.js`, `stock_outbox`, `POST /api/v1/outbox/dispatch` |
| Payroll | `entry.pay` | `apps/payroll/acknowledgement-dispatcher.js`, `payroll_acknowledgement_outbox`; the Books posting command is a separate durable path |
| Projects | `entry.projects` | `apps/projects/service.js`, `project_events_outbox`, `dispatchProjectsOutbox` |
| Investments | `entry.investments` | `apps/investments/service.js`, `investment_events_outbox`, `dispatchInvestmentsOutbox` |
| Assets | `entry.assets` | `apps/assets/service.js`, `asset_events_outbox`, `dispatchAssetsOutbox` |

The namespace inventory is broader than the registry's eight `trusted_events` entries because it also records Stock and Payroll hybrid paths and separate operational event delivery.

## 4. Existing bearer-token and signed-context capabilities

### 4.1 Opaque scoped API service tokens (`ent_...`)

Implementation: `src/models/auth/auth.js`; HTTP authentication: `src/app.js`; API contract: `docs/api/books-v1.md`; security summary: `SECURITY.md`.

Observed properties:

- High-entropy random bearer secrets; only SHA-256 token hashes and a display prefix are persisted.
- Token creation requires explicit permissions. Unknown permissions are rejected; an issuer cannot grant permissions they do not hold (except the documented super-admin path).
- Tokens may be restricted to allowed ledger IDs; a ledger-restricted issuer cannot mint a broader all-ledger token.
- Expiry is optional at creation; revocation is persisted; authentication checks both and updates last-used time.
- Hash comparison uses `crypto.timingSafeEqual`.
- A token linked to a managed integration resolves the exact tenant-local integration record; missing or disabled integration records fail authentication rather than degrading to a generic service token.
- Generic service tokens authenticate as `principalType: service_token`, but do not receive a durable typed `principalId`. The existing Core boundary denies generic service tokens as Core principals. Managed integration credentials are distinct and resolve as `principalType: integration`.
- Token permission checks are enforced by route/domain middleware; the bearer credential itself does not establish that a particular producer may call a particular receiving module for a particular event type.

Assessment: this is an existing machine-credential and permission-scoping capability. It provides useful authentication, credential lifecycle and operation permission primitives. It is not yet evidenced as a complete cross-module delegation contract: the inspected token record/claims do not establish an exact recipient audience, producer-to-capability grant, delegation chain, or immutable initiating-principal provenance for each queued business event.

### 4.2 Signed shared identity context (`erp2.*`)

Implementation: `packages/shared-identity/index.js`; receiver contract: `devdocs/security/tenant-bound-principal-context.md`; accounting-scope contract: `devdocs/architecture/signed-module-identity-context-contract.md`.

Observed properties:

- HMAC-SHA256 signed version-2 context tokens carry a canonical typed identity envelope: `tenantErpGuid`, `principalType`, and `principalId`.
- The payload includes a unique `jti`, issue and expiry timestamps, and descriptive session/context claims. The default issuance TTL is one hour.
- An optional exact, non-wildcard `audience` can identify a receiving module.
- Accounting-scoped tokens can include canonical entity/ledger ownership references and version data.
- Verification checks token format/version, HMAC signature, canonical typed identity, role-claim shape and time validity. The accounting-scope verifier additionally checks expected tenant, expected audience/ledger and live authoritative ownership.
- The documented identity receiver model supports authenticated human and managed-integration principals. Generic service tokens are explicitly denied typed-principal issuance with `TYPED_PRINCIPAL_REQUIRED`; they are not silently promoted based on token ID/name/owner metadata.
- Tenant and accounting scope are separate: a valid tenant identity token does not by itself prove authority over a particular legal entity or Books ledger.

Assessment: this is a signed identity/context assertion with useful recipient and accounting-scope capabilities where the accounting-scope issuance/verification path is used. It must not be assumed that every module-to-module call uses that path, that a signed identity is itself a producer permission, or that optional audience claims are mandatory on all current tokens. The complete caller/receiver adoption matrix remains to be established.

### 4.3 First-party module-dispatch HMAC

Implementation: `packages/shared-config/trusted-url.js`; specification: `docs/specs/trusted-module-posting-authority.md`.

Observed proof input is:

`v1|<canonical-module-key>|<module-guid>|<idempotency-key>`

The HMAC authenticates possession of the configured internal dispatch secret for the asserted producer identity and idempotency key. It does not bind the payload, initiating actor, entity, ledger, event type or request ID. The event namespace and Books request/domain checks provide separate validation; idempotency/payload-hash checks protect replay consistency.

The specification records that independently running dispatchers and Books must share a configured high-entropy secret. The current implementation uses a shared internal secret rather than a distinct key per module; any first-party process with access to that shared secret is therefore inside the same cryptographic trust boundary and can calculate proofs for other module keys.

Assessment: this is a producer-origin proof, not a delegated authorisation grant. It must remain separate from bearer-token authentication, typed principal identity, source-action provenance and Books posting authority.

## 5. Initial trust-boundary map

1. **External client / human / integration → Entry API:** session or bearer credential is authenticated by the Entry API; route and domain permissions, tenant identity and ledger/entity checks apply.
2. **Originating module business action → durable event/command:** source module authorises and records the business operation; the exact preservation of the authenticated initiator into every durable event is the subject of #1102 and is not yet proven across all producers.
3. **Module dispatcher → receiving module / Books:** service/transport authentication and/or first-party HMAC proof identifies the caller/producer. The receiving boundary must independently validate the target, tenant, event type, scope and operation.
4. **Books event processor → journal creation:** Books applies its own event namespace, idempotency, ledger, period, account/control-account, balancing and posting rules. The internal posting capability is not a general producer permission.
5. **Module → module operational acknowledgement:** Payroll and Treasury have signed operational delivery paths to Leasing that do not create a Books journal. These still require receiver authentication, operation-specific authority, scope validation and attribution.
6. **Shared identity issuer → satellite receiver:** the issuer creates typed tenant/principal context; the receiver must independently verify signature, tenant, expected recipient where required, principal eligibility and resource scope. The receiver must not trust caller-supplied identity fields or an already-populated `req.user` without applying its configured authentication boundary.

## 6. Threat scenarios identified from the current architecture

| Threat | Trust-boundary failure to prevent | Evidence / current observation |
|---|---|---|
| Confused deputy | A privileged module uses its service credentials to perform an operation the initiating principal or producer was not authorised to request. | Existing generic service-token permissions and integration capability tiers exist; a uniform producer-to-operation grant contract is not yet evidenced. |
| Actor substitution | A dispatcher or caller replaces the original initiating principal with its own request identity or an arbitrary actor field. | #1102 source review found initiating-principal persistence is inconsistent across outboxes; module HMAC does not bind actor. |
| Cross-recipient token use | A valid identity/context token is replayed at a different module. | `erp2` supports exact audience for accounting-scoped tokens; mandatory audience enforcement across every receiver/path remains to be inventoried. |
| Cross-tenant/entity/ledger access | An otherwise valid credential is used against another tenant, entity or ledger. | Tenant-bound identity and live accounting ownership verification exist on documented paths; all module receivers and non-accounting operational acknowledgements need path-level proof. |
| Producer impersonation | A process possessing shared HMAC secret asserts another module key. | Current dispatch HMAC uses a shared secret across first-party processes; module key/GUID are message inputs, not per-module cryptographic keys. |
| Payload/event substitution | A valid producer proof is paired with changed event data, event type or scope. | Dispatch HMAC excludes payload, actor, entity, ledger and event type; separate event namespace, schema, request and idempotency controls must be tested as a single contract. |
| Privilege escalation | A token issuer grants permissions it does not hold, or a service delegates authority more broadly than its own grant. | Service-token minting enforces issuer permission non-escalation and ledger restrictions; an end-to-end delegation-chain/non-escalation model is not yet evidenced. |
| Stale/revoked authority | A credential, identity, grant or resource ownership is revoked but a delayed/retried event is still accepted. | Service tokens check expiry/revocation; accounting-scope receivers re-check live ownership; grant-level revocation and asynchronous in-flight semantics need a unified rule. |
| Retry identity drift | A retry is attributed to the dispatcher rather than the original business-action initiator, or gains authority from the retrying service. | #1102 records source actor gaps and retry attribution risk. |
| Inconsistent transport enforcement | Direct commands and outbox events apply different identity or authority rules. | Registry explicitly declares Stock and Payroll hybrid paths; the desired architecture is one security contract across transports, not different authority semantics. |
| Policy-service failure / stale cache | An unavailable or stale policy source causes a fail-open decision. | Current fail-closed behaviour is present in selected identity receivers; common policy availability/cache semantics are not yet established. |
| Audit omission/tampering | Denied or allowed decisions cannot be reconstructed, or audit records lose initiator/producer/grant/receiver distinctions. | #1103 owns the shared audit facility; current module audit stores are fragmented. |

## 7. AC-01 evidence gaps before completion

The following work remains necessary before this first-pass inventory can be called complete:

- Trace every module-to-module and service-to-service API route, not only ledger-event producers.
- Reconcile the live module registry, event namespaces, direct accounting command routes, shared identity receivers, Payroll/Treasury-to-Leasing acknowledgements, webhooks/integrations, scheduled tasks and recovery/replay entry points.
- For each path, record caller credential type, issuer, verifier, authenticated principal/service identity, audience, permission/grant check, tenant/entity/ledger/resource scope, event/payload integrity, expiry/revocation behaviour, retry semantics and audit linkage.
- Inspect each receiver's actual enforcement middleware and route-level authorisation; do not infer receiver coverage from a shared helper or injected test middleware.
- Map the tests to each path and distinguish tests that exercise real authentication from tests that inject `requireAuth` or a pre-authenticated request context.
- Reconcile source findings with #1102's full initiating-principal/outbox inventory and #1103's audit-store inventory. Do not duplicate those issues' implementation ownership.

## 8. Threat-model baseline and design constraints

The following are mandatory constraints for subsequent ACs:

- Authentication of a service is not permission to invoke every operation.
- Authentication of an initiating principal is not proof that a producer has delegated authority for a specific action.
- A signed identity token is not automatically a producer-to-capability grant.
- A producer HMAC is not a user identity, payload signature or authorisation decision.
- A receiver must independently validate the authenticated caller, principal/delegation context, target, operation and resource scope before executing.
- A producer cannot grant more authority than its governing grant permits; delegation must be attenuating or explicitly non-delegable.
- All paths fail closed when identity, recipient, authority, scope, revocation state or policy evidence cannot be established.
- Direct, asynchronous, retry, replay, scheduled, correction and recovery paths must have the same authority semantics.
- Books retains independent accounting and journal-posting controls.
- Security decisions and resulting actions must link to the shared audit contract owned by #1103.

## 9. Source references

- `src/models/auth/auth.js` — service-token creation, authentication, expiry, revocation, issuer permission checks and integration binding.
- `src/app.js` — bearer extraction and tenant/catalog authentication pipeline.
- `packages/shared-identity/index.js` — `erp2` issue/verify and accounting-scope verification.
- `devdocs/security/tenant-bound-principal-context.md` — typed principal issuer/receiver rules and generic service-token denial.
- `devdocs/architecture/signed-module-identity-context-contract.md` — audience, `jti`, accounting-scope and receiver verification contract.
- `packages/shared-config/trusted-url.js` — first-party module-dispatch HMAC.
- `src/models/shared/cross-module-contracts.js` — declared producer/consumer/hybrid registry and event-envelope validator.
- `src/models/accounting/ledger-events.js` — Books producer namespace ownership and event processing.
- `packages/shared-outbox/index.js` — common outbox-to-Books adapter.
- `docs/specs/cross-module-contract-conformance.md` — registry and delivery conformance contract.
- `docs/specs/trusted-module-posting-authority.md` — HMAC proof inputs, secret distribution and producer inventory.
- `SECURITY.md` and `docs/api/books-v1.md` — published authentication, service-token and shared identity behaviour.

## 10. Verification status

This document records source/specification inspection only. No tests were run for this inventory, no runtime token issuance/verification was exercised, and no receiver is marked compliant by inference. AC-01 remains open until the additional path-by-path reconciliation in section 7 is complete.


## 11. Confirmed details from the canonical trusted-posting implementation contract

The following details were checked against `docs/specs/trusted-module-posting-authority.md` and `docs/specs/commands-vs-trusted-events-boundary.md`. They refine the initial trust-boundary map; they do not establish end-to-end compliance.

### 11.1 Books trusted-event proof and independent controls

- The active first-party event ingress is `POST /api/v1/ledger-events`; ordinary business intent uses the separate `POST /api/v1/accounting/commands` pathway. External integrations must not publish privileged first-party events directly.
- The current `X-Entry-Module-Auth` HMAC-SHA256 proof is calculated over `v1|<canonical-module-key>|<module-guid>|<idempotency-key>`.
- The proof does **not** bind the initiating principal, payload, event type, entity, ledger or request ID. Those are separate request/domain checks today; a future security envelope must bind the complete security-critical context without removing the receiver's independent checks.
- The current implementation uses one shared internal dispatch secret across first-party dispatchers and Books, not cryptographically isolated per-module keys. A process that can access that secret can calculate a proof for another module key. This is a trust-boundary and compromise-blast-radius concern, not proof of an exploitable external route.
- The Books controller authenticates the initiating principal separately, verifies the HMAC, resolves canonical producer identity and event namespace ownership, and passes a narrow server-created in-process capability to journal creation. That capability bypasses only the ordinary `journal.create` check for the controlled event path; Books still enforces tenant/entity/ledger scope, posting rules, control-account ownership, period controls, idempotency, payload integrity and balancing.
- The module GUID is transport metadata, not a secret. The canonical specification records that Stock and Loans dispatch routes accept a GUID from request header/body and pass it to their server-side dispatcher; Books binds the value into the HMAC and separately applies ownership checks where applicable. The inventory must verify the actual route authentication and GUID ownership enforcement rather than treating the value as trusted configuration merely because it is HMAC-bound.
- The shared dispatcher rejects supplemental headers that override reserved delivery headers. Leasing remains on a standalone transitional dispatcher with an explicit header whitelist; its migration state and security parity require direct verification.

### 11.2 Non-Books operational delivery is a separate receiver class

The canonical producer inventory and module registry identify additional paths that do not terminate at Books:

- Treasury provider-remittance events are delivered to Leasing through `treasury_remittance_outbox` and a separate signed operational adapter.
- Payroll acknowledgement events are delivered to Leasing through `payroll_acknowledgement_outbox` and a signed operational adapter.
- Treasury also has a distinct Books cash-event outbox; Payroll's Books posting command is a separate durable path. These must not be collapsed into the Leasing acknowledgement path.
- Leasing therefore acts as both a Books event producer and an operational-event receiver. The receiver-side contract must be assessed for authenticated service identity, exact operation/audience, tenant/resource scope, replay/expiry/revocation, idempotency and audit linkage.
- Stock combines a direct Books inventory command with queued consumables events. Payroll combines a durable Books posting command with its Leasing acknowledgement outbox. Both require transport-specific tracing while retaining equivalent authority semantics.

### 11.3 Current architecture conclusion

The current Books event boundary is layered and intentionally narrow; it is not an unrestricted producer-to-journal API. The architecture proposal must preserve that boundary and add explicit delegated authority and durable initiating-principal provenance around it. The proposal must also cover the non-Books operational receiver paths, rather than assuming that the Books HMAC model is the universal module-to-module authentication mechanism.

## 12. Remaining AC-01 source-verification work

Sections 15–24 extend the initial inventory with route-level findings, receiver distinctions, token lifecycle/key-source analysis and a consolidated convergence matrix. The following items remain open and keep AC-01 in progress:

1. Complete route/middleware/service/receiver tracing for every producer/receiver row in section 24, particularly Leasing's Books dispatcher, Stock's direct Books command and Payroll's durable Books command.
2. Complete deployment-mode verification for the module-GUID omissions identified for Assets, Investments, Projects and Payables, and confirm trusted producer GUID derivation for every Catalog-mode Books producer.
3. Inspect deployment manifests, LaunchAgents and service environment configuration to establish actual identity/dispatch secret provisioning, key separation and multi-process behaviour. Source fallbacks alone do not prove deployed configuration.
4. Complete the call-site inventory for every erp2 issuer and receiver, including audience expectations, principal eligibility, expiry, revocation/current-principal freshness and whether accountingScope is required for the specific operation.
5. Complete scheduled/background/recovery/replay/correction route and worker traces, including Payroll/Treasury-to-Leasing and all module outbox retry paths.
6. Map tests to real authentication/authorisation execution for each row in section 24. Distinguish production middleware/receiver integration tests from tests that inject requireAuth, pre-populated req.user, mocked identity issuers or direct service calls.
7. Reconcile every producer's source-action actor capture and durable outbox fields with #1102, and every module audit store/field with #1103. This inventory records the security architecture dependency; it does not take ownership of those implementation workstreams.
8. Complete the threat-boundary diagram and explicitly classify every supported interaction as in-scope or excluded with rationale.

No tests or runtime security exercises have been run for this update. AC-01 remains open; no receiver is certified compliant by this document.


## 13. Additional source and test evidence from receiver/route searches

This section records further source-index findings. These are not substitutes for opening and tracing every route implementation.

### 13.1 Current `erp2` receiver coverage

The tenant-bound principal-context contract identifies one active shared-identity receiver in the mounted application: `createLeasingRouter()` in `apps/leasing/app.js`. It is mounted under both `/leasing` and the legacy `/leases` prefix; those are aliases to one receiver, not two independent implementations.

The same contract states that the default standalone `apps/leasing/server.js` entrypoint does not configure `verifyContextToken`. A separately configured standalone instance that injects `verifyContextToken` and a trusted `resolveTenantErpGuid` implementation is also a receiver and is covered by the cited cross-module integration configuration. The mounted and configured standalone modes use the same receiver guard.

Existing integration evidence includes:
- `test/integration/cross-module/master-plan-unification.test.js`: real `erp2` token validation through Leasing receiver transports, invalid/expired/tampered token rejection, and cross-tenant replay rejection.
- `test/integration/catalog/request-tracing-auth.test.js` and `test/integration/books/local-erp-identity.test.js`: human and managed-integration identity-context issuance in Catalog and single-database modes.

These tests establish meaningful shared-identity issuer/verifier coverage, but they do not prove every module-to-module route uses `erp2`, nor do they establish a complete audience/delegation grant model. The receiver call-site inventory remains open.

### 13.2 Route and registry discrepancies requiring direct verification

- The trusted-posting specification names Stock's outbox table as `stock_outbox`, while `src/models/shared/cross-module-contracts.js` search results identify `stock_events_outbox`. The current canonical table/schema and any compatibility alias must be confirmed from the source before the inventory is final.
- The Loan financial-integrity inventory records `enqueueLoanOutboxEvent` accepting caller fields and generating a random idempotency key when omitted, and identifies public enqueue/dispatch routes as a separate trust-boundary concern tracked by #248. This is a concrete route review item; the architecture must not assume that shared dispatcher use alone makes the enqueue/dispatch entrypoint safe.
- The trusted-posting specification records Stock and Loans dispatch routes accepting module GUID values from request header/body. The route-level authentication and ownership checks must be traced before treating the HMAC proof as proof of trusted module configuration.

### 13.3 Existing test coverage is path-specific, not universal certification

The source search identified focused operational-delivery tests:
- `test/integration/payroll/payroll-acknowledgement-dispatch.test.js`
- `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`

These exercise Payroll acknowledgement and Treasury remittance dispatch helpers and Leasing event handling. Their presence does not by itself establish that all HTTP receiver middleware, production credentials, revocation states, replay cases and audit linkage are exercised. The tests must be read alongside the actual route wiring and any test-injected authentication dependencies.

### 13.4 AC-01 status

The receiver discovery narrows the known shared-identity receiver set but does not close the overall inventory. The remaining route-by-route review must cover the complete application surface and distinguish:
- a production receiver configured with the verifier;
- a standalone/test receiver configured with injected verifier and trusted tenant resolver;
- a module dispatcher that signs outbound requests;
- a direct service call that does not cross an HTTP trust boundary;
- a route that merely queues work for a later trusted dispatcher.

No implementation or runtime verification is claimed by these source searches. AC-01 remains open.


## 14. Direct route inspection — Stock, Loans and Leasing

The following route-level observations come from opening `apps/stock/app.js`, `apps/loans/app.js`, `apps/leasing/app.js` and `apps/stock/db.js` on the current default branch. They are current-source observations, not runtime test results.

### 14.1 Stock dispatch route

- `apps/stock/app.js` applies `requireAuth` and the Stock `requireAppAccess` middleware to the `/api/v1` router.
- `POST /api/v1/outbox/dispatch` is additionally declared with `requireAuth`, resolves a Books base URL through `resolveTrustedErpBooksBaseUrl(req)`, and requires a positive safe-integer ledger ID from `getLedgerId(req)`; otherwise it returns `STOCK_LEDGER_CONTEXT_REQUIRED`.
- It forwards the authenticated request's Cookie and/or Authorization headers to the shared Books dispatcher.
- The dispatch route supplies `moduleGuid` from `X-Module-Guid` or `req.body.moduleGuid`. This value is therefore request-influenced at the route boundary; the source review has not yet established whether the GUID is independently bound to trusted server-side Stock configuration before signing.
- The active table is confirmed as `stock_outbox` by both `apps/stock/app.js` and `apps/stock/db.js`. The registry's `stock_events_outbox` label is stale/inconsistent documentation and must be corrected in the appropriate registry/specification change; it is not evidence of a second active table.
- The dispatch route does not show a route-local `requirePermission` call. Its current protection is the router-level authentication/app-access chain plus the resolved ledger-context check. Whether app access is sufficiently narrow for dispatch authority is a specific authorisation decision for the architecture and route tests.

### 14.2 Loan dispatch and enqueue routes

- `apps/loans/app.js` applies `requireAuth` and Loan `requireAppAccess` to the `/api/v1` router.
- `POST /api/v1/outbox/dispatch` adds `requireLoanOutboxPrivilege`; that guard accepts a Loan module grant with `operationalRole` of `approver` or `owner`, or legacy user roles `owner`, `admin` or `controller`. The route also supplies `moduleGuid` from `X-Module-Guid` or the request body.
- `POST /api/v1/outbox/enqueue` uses the same authentication, app-access and privilege guard. It checks a supplied ledger ID against the active ledger context before enqueueing.
- The exact enqueue payload allowlist, idempotency-key handling, and remaining checks must be reviewed in the continuation of this route; this inventory does not yet conclude that the caller cannot choose an arbitrary event or producer context.
- This is a useful existing route-level privilege check, but it is not equivalent to the proposed receiver-side producer grant contract and does not establish exact audience binding or a multi-hop delegation chain.

### 14.3 Leasing shared-identity receiver guard

- `apps/leasing/app.js` has a dedicated shared-identity guard. When configured, it requires a trusted frozen `identityContext`, an authenticated `req.user`, a supported human/integration principal, matching principal ID/type, a trusted receiving-tenant resolver and exact tenant equality.
- When no pre-attached identity context is present, it can accept `X-Entry-Identity` or Bearer transport only when `verifyContextToken` is configured; it verifies the token and compares the signed tenant to the receiver's independently resolved tenant.
- The guard rejects invalid token, missing tenant resolver, tenant mismatch, untrusted pre-attached actor and principal mismatch. The remainder of the router must still be inspected to map which specific operational endpoints apply this guard and whether any routes intentionally use ordinary session auth only.
- The receiver guard's tenant and typed-principal checks do not themselves establish operation-specific delegated authority. That remains a gap addressed by the proposed architecture.

### 14.4 Confirmed source corrections and open questions

- Stock table discrepancy is resolved for the current implementation: `stock_outbox` is the active table; `stock_events_outbox` is the stale registry label.
- Stock dispatch privilege is currently derived from router-level app access and ledger context rather than an explicit route-local permission. This requires a documented policy decision, not an assumption that authentication equals dispatch authority.
- Stock and Loan module GUIDs are taken from request header/body at their dispatch routes. Their trusted origin and ownership must be verified or the future design must derive them from server-side module configuration.
- Leasing's shared identity receiver guard is present, but its endpoint-by-endpoint application and the exact operational event route still need tracing.

AC-01 remains open. These findings do not verify the remaining modules, scheduled/recovery routes, all Leasing receiver endpoints, or the complete test/middleware matrix.


## 15. Consolidation finding — Stock versus Loan outbox dispatch authority

Source review compared the current Stock and Loan HTTP dispatch routes and the completed Loan hardening work in #248.

| Responsibility | Stock current implementation | Loan current implementation | Canonical target / disposition | Tracking |
|---|---|---|---|---|
| Authentication and module access | Router-level requireAuth plus requireAppAccess('stock', 'Entry.Stock') | Router-level requireAuth plus requireAppAccess('loans', 'Entry.Loan') | Retain common authentication and module-access baseline; these do not, by themselves, establish producer-to-operation authority. | #1104 / #1106 |
| Outbox dispatch authority | Route requires authentication and a positive active ledger context; no route-local operation permission/operational-role guard was found in apps/stock/app.js. | Route additionally applies requireLoanOutboxPrivilege; #248 records the privileged approver/owner rule. | One canonical producer-dispatch authority contract, with module-specific capability mapping only where justified. Do not copy Loan role names mechanically. | #1104; Stock adoption #1106; Loan precedent #248 |
| Producer module GUID | Stock route passes X-Module-Guid or req.body.moduleGuid to dispatchSharedOutbox. | Loan route also passes X-Module-Guid or req.body.moduleGuid to dispatchLoanOutbox. | Producer identity must be derived from trusted server-side module/tenant configuration or independently validated; request claims must not establish producer identity. HMAC binding of a supplied GUID does not make that GUID trusted. | #1104 / #1106; Loan follow-up assessment remains in #1104 inventory |
| Receiver enforcement | Books verifies HMAC, canonical source and namespace; GUID ownership is separately enforced where applicable. Full Stock route-to-receiver scope trace remains open. | Same Books receiver boundary; #248 does not claim to solve every GUID-origin question. | Preserve receiver-side HMAC, namespace, tenant/ledger, posting-rule and accounting checks; add canonical producer-grant semantics after ADR approval. | #1104 |

### Evidence and limitations

- Stock source: apps/stock/app.js, createStockApp(), router.use('/api/v1', requireAuth, checkAppAccess), POST /api/v1/outbox/dispatch.
- Loan source: apps/loans/app.js, requireLoanOutboxPrivilege and POST /api/v1/outbox/dispatch.
- Existing Loan implementation: #248, accepted/closed; its scope covers privileged authorization, event allowlist, entity/ledger scoping and idempotency for Loan outbox enqueue/dispatch.
- Shared dispatcher test: test/integration/shared/shared-outbox-and-stock-dispatch.test.js exercises shared dispatch helper behaviour, not Stock HTTP route-level authorisation.
- Canonical producer-proof explanation: docs/specs/trusted-module-posting-authority.md explicitly warns that Stock and Loans request-supplied GUID values are not trusted configuration and must not be treated as producer authority.

This is a confirmed implementation divergence, not a conclusion that Stock's current policy is exploitable or that it must use the same role names as Loan. No tests were executed for this inventory update.

**Disposition:** Create #1106 for the bounded Stock route authority and identity-source assessment/adoption. Keep the common authority model and any cross-module mechanism decision in #1104. Loan remains the completed precedent; do not duplicate #248.


## 16. Consolidation finding — Treasury and Payroll outbound dispatch

Route review compared Treasury's two outbound receiver paths with Payroll acknowledgement dispatch and the Stock/Loan Books dispatch paths.

| Path | Route-level enforcement observed | Receiver/proof class | Consolidation assessment | Tracking |
|---|---|---|---|---|
| Treasury → Books ledger events | Router-level authMw and Treasury appAccessMw; dispatch requires `treasury:outbox:releaser`, entity/ledger scope and server-derived Treasury module GUID. | Shared Books outbox adapter, first-party module HMAC and v2 envelope. Caller-supplied module GUID substitution is rejected. | **IMPLEMENTED (#1107).** Separate capability from bank-transfer release. | #1107 verified |
| Treasury → Leasing provider remittance | Router-level authMw and Treasury appAccessMw; dispatch/replay require `treasury:remittance:releaser` and entity/ledger scope. Trusted Leasing URL excludes caller-supplied untrusted origins. | Purpose-specific employee-vehicle signature with server-derived Treasury module GUID; Leasing receiver validates signature, registered GUID, idempotency and scope. | **IMPLEMENTED (#1107).** Separate capability from Books outbox release. Preserve purpose-specific proof with module GUID binding. | #1107 verified |
| Payroll → Leasing acknowledgement | Router-level authentication and Payroll app access; explicit requirePermission('payroll.manage') on manual acknowledgement-outbox dispatch. A background worker also dispatches after payroll actions and on its retry interval. | Purpose-specific signed operational envelope; Leasing validates Entry.Pay proof, event scope and idempotency. | Existing operation-specific permission is positive evidence, but the background worker's service-owned authority and parity with manual dispatch must be reviewed. No separate remediation issue is created yet; record as a conformance comparison. | #1104 inventory; #1102 provenance; #1103 audit |
| Stock → Books | Router-level authentication and Stock app access; active ledger context required; no route-local operation permission found. | Shared Books outbox adapter and first-party module HMAC; request-influenced module GUID. | Bounded Stock adoption tracked separately. | #1106 |
| Loan → Books | Authentication, Loan app access and dedicated requireLoanOutboxPrivilege; #248 also hardens enqueue allowlist, scope and idempotency. | Shared Books outbox adapter and first-party module HMAC; request-influenced module GUID remains an explicit review item. | Completed Loan route-hardening precedent; do not duplicate #248. | #248; #1104 |
| Payables → Treasury hand-off | Payables creation route requires `payables:batch:releaser`, authenticated actor context, preparer separation and authorized ledger. Dispatch requires `payables:outbox:releaser`, authorized ledger and trusted Treasury URL resolution. | Signed v1 HMAC with `entry.books.ap`, Catalog module GUID and stable idempotency key. Treasury receiver validates producer key, HMAC, idempotency binding, payload digest, scope, currency and one active operating account. Signed receiver route does not require foreign Treasury app permission. | Completed narrow production boundary for #1111. Preserve separation from Books events and settlement callbacks. | #1111 verified; #1042 for settlement/return callback |

### Evidence and limitations

- Treasury route: apps/treasury/app.js — authMw/appAccessMw, POST /api/v1/outbox/dispatch and POST /api/v1/remittance-outbox/dispatch.
- Treasury Books dispatcher: apps/treasury/outbox-dispatcher.js.
- Treasury remittance dispatcher: apps/treasury/remittance-outbox-dispatcher.js — distinct Treasury-to-Leasing signed delivery adapter.
- Payroll route: apps/payroll/app.js — POST /api/v1/acknowledgement-outbox/dispatch requires requirePermission('payroll.manage'); getPayrollContext starts/re-attaches a background retry worker.
- Payroll dispatcher: apps/payroll/acknowledgement-dispatcher.js.
- Leasing receivers: apps/leasing/app.js — Payroll and Treasury operational inbox routes validate purpose-specific signatures, idempotency and scope.
- Existing Loan hardening: #248.
- Stock route: #1106 evidence and section 15 above.

This review confirms differing route-level controls and distinct receiver proof classes. It does not establish exploitability, nor does it establish that Payroll's interactive permission alone fully governs its background worker. No tests were run for this inventory update.

**Disposition:** Create #1107 for the independently actionable Treasury adoption workstream. Keep Payroll as a comparison and open inventory question until its background worker's service-owned authority and receiver parity are fully traced; do not create a separate issue based solely on a route difference where the existing explicit permission may already satisfy the intended control.

**Resolution (#1107, 2027-01-02):** Treasury Books dispatch now requires `treasury:outbox:releaser` and the server-derived Treasury module GUID. Remittance dispatch and replay require `treasury:remittance:releaser` and the server-derived module GUID. The Leasing receiver validates the purpose-specific signature, module GUID, idempotency and entity/ledger scope. `test/integration/modules/treasury/treasury-outbox-dispatch-authority.test.js` verifies denied callers, revoked authority, wrong scope, GUID spoofing, untrusted URL, tampered payload, idempotent replay and permanent rejection. #1107 remains the acceptance owner for both paths.


## 17. Consolidation finding — remaining Books producer dispatch routes

Search and source inspection identified five further Books producer routes whose visible route/service enforcement differs from the module-specific dispatch permissions or roles stated in their specifications.

| Module | Route-level baseline | Declared module policy | Service boundary | Initial disposition |
|---|---|---|---|---|
| Assets | Router-level authentication and Assets app access; dispatch route adds authentication and requires a valid ledger context. No operation-specific dispatch permission is visible on the route. | assets:asset:approve for outbox dispatch in docs/specs/modules/entry-assets.md. | dispatchAssetsOutbox delegates to dispatchSharedOutbox; no actor/permission argument is accepted by the dispatcher method. | Align actual route enforcement to canonical producer capability. |
| Investments | Router-level authentication and Investments app access; dispatch route adds authentication and requires a valid ledger context. No operation-specific dispatch permission is visible on the route. | investments:trade:approve for outbox dispatch in docs/specs/modules/entry-investments.md. | dispatchInvestmentsOutbox delegates to dispatchSharedOutbox; no actor/permission argument is accepted by the dispatcher method. | Align actual route enforcement to canonical producer capability. |
| Projects | Router-level authentication and Projects app access; dispatch route adds authentication and requires a valid ledger context. No operation-specific dispatch permission is visible on the route. | projects:entry:approve for outbox dispatch in docs/specs/modules/entry-projects.md. | dispatchProjectsOutbox delegates to dispatchSharedOutbox; no actor/permission argument is accepted by the dispatcher method. | Align actual route enforcement to canonical producer capability. |
| Payables | Router-level authentication and Payables app access; dispatch route adds authentication and requires a valid ledger context. No operation-specific dispatch permission is visible on the route. | Operator/Admin in docs/specs/modules/entry-payables.md; precise capability is not stated. | dispatchPayablesOutbox delegates to dispatchSharedOutbox; no actor/permission argument is accepted by the dispatcher method. | Define explicit capability; resolve ambiguous Operator/Admin policy. |
| Receivables | Router-level authentication and Receivables app access; dispatch route has no additional operation-specific capability middleware visible. | Outbox dispatch is listed in docs/specs/modules/entry-receivables.md without a precise dispatch capability in the inspected API summary. | dispatchReceivablesOutbox delegates to dispatchSharedOutbox; route derives module GUID from trusted registered system module metadata rather than caller input. | Define explicit capability while preserving trusted module-GUID derivation. |

### Evidence and limitations

- Assets: apps/assets/app.js and apps/assets/service.js.
- Investments: apps/investments/app.js and apps/investments/service.js.
- Projects: apps/projects/app.js and apps/projects/service.js.
- Payables: apps/payables/app.js and apps/payables/service.js.
- Receivables: apps/receivables/app.js and apps/receivables/service.js.
- Module policy declarations: docs/specs/modules/entry-assets.md, entry-investments.md, entry-projects.md, entry-payables.md and entry-receivables.md.
- Existing module-level cross-module tests include test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js and test/integration/cross-module/layer4-projects-investments-assets-integration.test.js. These do not, by themselves, establish negative HTTP authorization for each dispatch route.
- Shared outbox recovery API standardisation is #496; this finding is about route-level producer authority, not recovery response shape or lifecycle semantics.

No tests were run for this source inventory. The review establishes a visible enforcement/documentation divergence; it does not claim each route is exploitable or that the module permission mapping is already accepted.

**Disposition:** Create [#1108](https://github.com/chrissherlock/entry/issues/1108) as one bounded adoption workstream for the five remaining Books producer routes. Keep Stock (#1106), Treasury (#1107), Loan (#248) and Leasing's separately enforced outbox route outside its scope. All implementation remains blocked pending #1104 architecture acceptance.


## 18. Identity-context construction — common envelope, distinct tenant authorities

Source review also compared the two request identity binders in src/app.js:

- bindCatalogTenantIdentity() resolves the tenant GUID from the trusted Catalog system record and verifies the ERP metadata GUID as a matching mirror. It receives the authenticated tenant-local human or integration record and validates its persisted ID/status before creating the trusted context.
- bindLocalDatabaseTenantIdentity() resolves the GUID from the validated local ERP identity record, then derives the principal from the authenticated local session/token shape. It explicitly distinguishes human and managed-integration principals and rejects unsupported typed token principals or pre-attached identity context.
- Both use packages/shared-identity/index.js createTrustedIdentityContext(), which normalizes/freezes the canonical envelope and marks it as trusted in-process.

**Consolidation assessment:** These functions produce the same canonical envelope, but they do not currently use the same tenant or principal source of authority. Catalog mode and single-database mode have intentionally different trusted identity authorities. Replacing both with one resolver that obscures those distinct sources would be unsafe. A future shared helper may consolidate only the common post-resolution principal validation/envelope construction while keeping the two source-resolution adapters explicit. The existing createTrustedIdentityContext() already centralizes envelope normalization and trust marking.

**Disposition:** Do not create a separate remediation issue from this source comparison alone. Record the distinct authority adapters as a justified separation; revisit only if later review finds materially divergent principal semantics or duplicate security decisions beyond the common envelope factory. #643 remains the implementation/verification owner for the existing tenant-bound identity propagation contract; #1104 owns its use as an existing capability in the cross-module architecture.


## 19. Other dispatch and execution modes — external webhooks, Leasing and background workers

The wider route search identified additional dispatch modes that must be represented in the AC-01 inventory but are not automatically duplicate module implementations.

| Path / mode | Current enforcement observed | Assessment / next check |
|---|---|---|
| External integration webhook outbox | src/controllers/integrations.js requires requireAuth plus requirePermission('tokens.manage') for dispatch and replay; audit.view protects delivery/event reads. | Separate external webhook delivery authority. Include in the cross-module interaction/threat inventory, but do not conflate its subscription/token lifecycle with first-party module producer grants. |
| Leasing → Books outbox | apps/leasing/app.js resolves authenticated actor/book and applies Leasing enterprise RBAC requiring LEASE_ACCOUNTANT or LEASING_ADMIN for OUTBOX_DISPATCH; replay/correction use distinct OUTBOX_REPLAY / OUTBOX_CORRECT actions. | Explicit module-owned operation authority exists. Verify the shared canonical contract adapter and exact authentication middleware in mounted/standalone modes; no separate remediation issue is justified from this route alone. |
| Payroll → Leasing manual acknowledgement dispatch | apps/payroll/app.js requires payroll.manage. | Explicit operation permission exists for manual dispatch. |
| Payroll → Leasing background acknowledgement worker | getPayrollContext() starts/re-attaches a timer worker; the worker calls dispatchPayrollAcknowledgementOutbox() without a current human request. It signs a purpose-specific Entry.Pay event and Leasing validates the signed envelope, idempotency and scope. | This is a distinct system-initiated execution mode, not a missing manual-route guard. #1104 must define service-owned authority, system-principal attribution, revocation and retry semantics; #1102/#1103 own durable initiating/system provenance and audit linkage. |
| Treasury → Leasing manual remittance dispatch | Treasury route is user-triggered under auth/app access; it calls the separate Treasury remittance dispatcher. | Tracked in #1107; architecture must distinguish initiating human authority from the signed Treasury service proof. |

### Evidence and limitations

- External webhook routes: src/controllers/integrations.js — dispatch/replay require tokens.manage; audit reads require audit.view.
- Leasing Books dispatch and recovery: apps/leasing/app.js — resolveActorAndBook(), enterprise RBAC OUTBOX_DISPATCH/OUTBOX_REPLAY/OUTBOX_CORRECT.
- Payroll worker: apps/payroll/app.js — ensureAcknowledgementWorker() and getPayrollContext(); apps/payroll/acknowledgement-dispatcher.js — signed Entry.Pay delivery through the shared lifecycle; apps/leasing/app.js — Payroll acknowledgement receiver.
- Treasury remittance: apps/treasury/app.js, apps/treasury/remittance-outbox-dispatcher.js and apps/leasing/app.js.

This section records source review only. It does not prove the worker's production scheduling, shutdown or revocation behaviour under every deployment mode, nor does it mark any receiver compliant. No tests were run for this update.

**Disposition:** Add these modes to the canonical path matrix. Do not create a separate issue solely because a background worker has no interactive user permission: its service-owned authority must be designed and tested as a separate principal/execution mode under #1104.


## 20. Books module-GUID verification boundary

Further inspection of src/controllers/ledger-events.js and src/models/accounting/ledger-events.js clarified the Books receiver's current checks:

1. The controller obtains sourceModuleGuid from X-Module-Guid or body.sourceModuleGuid.
2. It verifies X-Entry-Module-Auth using the request's sourceSystem, supplied sourceModuleGuid and idempotency key.
3. It separately resolves the canonical source module key and the event namespace owner, and treats the request as a trusted module event only when HMAC verification succeeds and the canonical source matches the event namespace.
4. The controller does not visibly perform a generic lookup that binds the supplied module GUID to the registered module record for that tenant. The ledger-event model uses sourceModuleGuid in selected event-specific ownership, lineage and settlement checks; these are not a universal producer-registration check.
5. The shared Books adapter signs the supplied moduleGuid. Therefore a caller-controlled module GUID is cryptographically bound after it is supplied, but the HMAC alone does not prove that the GUID was selected from trusted server-side configuration.

This distinction matters: HMAC validity, canonical module-key/namespace validation and module-GUID ownership validation are separate checks. The source review has not demonstrated an external exploit, and some downstream accounting operations have additional ownership checks. However, a uniform producer-identity binding contract is not established by the generic controller path alone.

**Disposition:** Keep module-GUID source/validation within the module adoption issues (#1106 and #1107) and the common receiver contract in #1104. Do not create a fourth overlapping issue: Stock and Treasury adoption already own their request-input boundaries, while #1104 owns the common Books receiver semantics. The other module dispatchers must be checked for whether they pass a GUID, derive one server-side or intentionally omit it for single-database mode.


### 17.1 Module-GUID input variation across the five routes

A follow-up comparison of the route-to-service arguments found another identity-source divergence:

- Assets, Investments, Projects and Payables dispatch routes call their service dispatcher without a moduleGuid argument; the service method defaults it to null, so the shared Books adapter signs an empty module GUID.
- Receivables explicitly resolves the module GUID from the trusted registered module record in req.system/req.ctx system metadata and passes that value to its dispatcher.
- Single-database mode may legitimately have no registered module GUID. The unresolved question is whether the four null-GUID paths are intentionally single-database-only, or whether Catalog-mode dispatch is omitting an available registered module identity.

This is not proof that an empty GUID is invalid. It is a mode-specific identity binding question that must be answered before accepting the five-module mapping. #1108 AC-01.1 owns the source/deployment-mode trace; #1104 defines the common identity contract.


## 21. Books receiver and HMAC test-coverage assessment

The current tests provide useful coverage, but do not establish the complete producer-identity contract.

| Test | Positive/negative coverage observed | What it does not establish |
|---|---|---|
| test/integration/books/ledger-events-http-authority.test.js | HTTP positive signed Treasury event using an empty module GUID; idempotent replay; changed-payload conflict; unsigned producer rejection; signed Loan namespace attempting Treasury event rejection; persisted rejection evidence and balanced ledger. | No Catalog-mode registered-module GUID binding; no mismatched-GUID signature case; no request-supplied GUID substitution test; no explicit test for wrong tenant/module registration. |
| test/integration/books/ledger-event-idempotency-tracing.test.js | HTTP signed Leasing event with empty GUID; replay and idempotency conflict behaviour; tracing. | Does not test non-empty GUID authority or Catalog-mode producer registration. |
| test/integration/shared/shared-outbox-and-stock-dispatch.test.js | Shared adapter constructs signed request; non-empty module GUID is included in header/body; Stock outbox dispatch, trace and acknowledgement behaviour. | Adapter tests capture the outgoing request but do not prove the Books receiver validates that GUID against trusted tenant/module registration. |
| test/contracts/events/cross-module-conformance.test.js | HMAC positive verification and rejection when module key or idempotency key changes. | No explicit assertion that changing only moduleGuid invalidates the signature; no receiver registration/tenant binding test. |

### HMAC construction and security boundary

packages/shared-config/trusted-url.js signs the string v1|moduleKey|moduleGuid|idempotencyKey using HMAC-SHA256. The signature therefore binds the supplied module GUID against tampering after signing. It does not bind event type, payload digest, tenant, entity, ledger, recipient, grant, initiating principal or actor. Those must be authenticated/authorised by other controls or included in a future protected envelope.

The default signing secret is resolved from ENTRY_INTERNAL_DISPATCH_SECRET, then ENTRY_IDENTITY_SECRET, then a process-local random secret. The current helper has no per-module key selection or key identifier. This is an existing first-party dispatcher proof, not a full delegated authorisation token.

**Test gap disposition:** Add explicit module-GUID tampering and tenant/module-registration binding tests to the #1104 conformance requirements. Do not claim that the current HTTP test's empty GUID demonstrates Catalog-mode producer identity assurance. Keep the module-specific producer input questions under #1106/#1107/#1108; the common Books receiver binding and test contract belongs to #1104.

No tests were executed as part of this source review.


## 22. Existing erp2 identity-token receiver semantics and lifecycle

The current erp2 token is a signed typed-principal identity assertion. Its implementation and receiver use must be distinguished from the stronger accounting-scope verifier.

### Issuance and verification

- packages/shared-identity/index.js issues tokenVersion 2 claims containing a unique jti, tenantErpGuid, principalType/principalId, role and application-context claims, iat and exp.
- issueContextToken() accepts an optional audience. The normal identity-context endpoint and authenticate() path call it without an audience, so those tokens are tenant-bound but not recipient-bound by default.
- verifyContextToken() validates compact token structure, HMAC, token version, typed tenant/principal envelope, roles and iat/exp. It does not itself require an audience, check a jti against revocation state, or query the current user/integration/session state.
- verifyAccountingScopeToken() adds a required jti, independently resolved tenant, optional exact expected audience, canonical accountingScope and live ledger-ownership checks. It is a stronger accounting authorisation verifier, but is not the verifier used by the generic standalone Leasing identity middleware described below.

### Leasing receiver path

apps/leasing/app.js accepts the token through X-Entry-Identity or Bearer, calls the injected verifyContextToken(), independently resolves the receiving tenant, checks the signed tenant GUID, builds a trusted typed-principal context and reconstructs req.user from the claims. This path rejects invalid signatures, expired tokens, unsupported principal claims and cross-tenant replay. It does not itself require a non-empty exact audience or live accountingScope/ownership verification.

test/integration/cross-module/master-plan-unification.test.js exercises this generic receiver path using context tokens issued without an audience, and proves signature/expiry/typed-principal and cross-tenant rejection. It does not prove exact recipient-audience enforcement or post-issuance user/session revocation.

### Security interpretation and open questions

1. This is an identity-context assertion, not by itself a service-to-service producer grant. A tenant-bound identity assertion may be useful for authenticating the initiating principal, but it must not be mistaken for recipient-specific authority to perform a protected operation.
2. The token is stateless at verification. The inspected verifier has no jti revocation lookup and no current user/session status check. A token may therefore remain cryptographically valid until exp even if the underlying principal/session is disabled or revoked, unless another receiver control or operational mechanism invalidates it.
3. The default issuance path omits audience. The architecture must decide whether to preserve a general identity assertion for authentication while requiring a separate exact-audience grant/envelope for cross-module operation authority, or to issue recipient-bound identity assertions per hop. Do not silently retrofit audience enforcement into all current identity routes without assessing their existing contracts.
4. The one-hour default token lifetime is a concrete current default, not a guarantee of revocation or immediate policy freshness.

**Disposition:** Keep this as a common #1104 architecture and lifecycle decision (ADR-0028/0029/0030), not a separate module remediation issue. The conformance plan must test wrong/missing audience where required, principal disable/session revocation after issuance, token expiry, and the distinction between identity authentication and producer-operation authorisation. No runtime tests were run for this inventory update.


### Additional typed-principal and lifecycle observations

- normalizeTypedIdentityEnvelope() currently permits only human and integration principal types for erp2 issuance; a generic service principal is not supported by this token contract. Generic service tokens are a separate principal class and must not be silently promoted into typed human/integration identity.
- verifyContextToken() does not require jti presence even though issuance always creates one; verifyAccountingScopeToken() separately requires jti.
- The generic Leasing middleware reconstructs role and application-access claims from the signed token. Because verifyContextToken() does not re-check current principal/session state, role or disablement changes after issuance are not necessarily reflected until token expiry unless another control intervenes.
- #939 retired the legacy erp1 token contract; this review concerns the current erp2 semantics and does not reopen the completed erp1 retirement.

These facts reinforce the need to decide whether identity assertion, service authentication, operation grant and live principal status are separate checks or a single receiver contract. No conclusion is drawn that all generic Leasing routes require accountingScope; route-level business authorisation remains a distinct control.


## 23. HMAC key-source and key-separation review

The two current HMAC mechanisms have different fallback behaviour:

- packages/shared-identity/index.js createSharedIdentity() uses options.identitySecret, then ENTRY_IDENTITY_SECRET, then a deterministic SHA-256-derived local fallback from the literal application string entry-erp-local-identity-secret.
- packages/shared-config/trusted-url.js getDispatchSecret() uses an explicit override, then ENTRY_INTERNAL_DISPATCH_SECRET, then ENTRY_IDENTITY_SECRET, then a process-local random secret generated at module load.

Consequences requiring an explicit deployment/security decision:

1. If ENTRY_IDENTITY_SECRET is configured and ENTRY_INTERNAL_DISPATCH_SECRET is not, the erp2 identity-token HMAC and first-party module-dispatch HMAC use the same configured secret. They have different message formats/domains, but key separation is not guaranteed.
2. If neither environment variable is configured, shared identity falls back to a deterministic application-derived secret while module dispatch falls back to a process-local random secret. This may make dispatch verification process-local and unsuitable across independently running module/Books processes; the deterministic identity fallback must not be assumed safe for production.
3. Supplying options.identitySecret to createSharedIdentity() does not automatically configure the module-dispatch helper's key; the two can diverge unless deployment configuration explicitly aligns them.
4. The current module-dispatch helper has no key identifier, per-module key selection or rotation overlap mechanism. The shared identity verifier also uses one signing secret per shared-identity instance.

This is a source-level key-source finding, not proof of the deployed environment configuration. Deployment manifests, launch agents, service environment and secret provisioning must be inspected before asserting which fallback is active.

**Disposition:** ADR-0028 must decide separate key domains, secret provisioning requirements, per-service/per-module isolation, key identifiers, rotation and compromise response. Do not reuse the current HMAC secret as the proposed erp2 or future envelope signing key by default. No runtime configuration audit was performed.


## 24. Consolidated interaction and convergence matrix — current source-review state

This matrix consolidates the detailed findings above. “Canonical target” describes the proposed #1104 contract, not an accepted ADR decision. “Evidence status” is source inspection only unless a test file is explicitly named; no tests were executed during this review.

| Interaction / producer | Current identity and proof | Current authority / scope checks observed | Canonical target responsibility | Migration / convergence | Owner and evidence status |
|---|---|---|---|---|---|
| Receivables → Books | Shared Books adapter; module key and module GUID (derived from registered module metadata) and idempotency key signed by first-party HMAC. | Receivables route authentication/app access; module-specific dispatch capability is not clearly expressed/enforced at the route; Books validates namespace, HMAC, scope and event rules. | Service authentication + producer registration + operation grant + initiating-principal provenance + Books receiver decision. | Preserve server-derived registered module GUID; adopt common grant/envelope and Books receiver binding. | #1108; source review sections 17, 17.1, 20–21. |
| Payables → Books | Shared Books adapter; current route omits moduleGuid (service default null); HMAC signs canonical module key, empty GUID and idempotency key. | Router authentication/app access and ledger context; module spec says Operator/Admin but exact dispatch capability is ambiguous. | Same canonical producer authority; explicit Payables capability mapping and mode-specific producer identity. | Resolve Catalog versus single-database GUID semantics; replace ambiguous role wording with accepted capability mapping. | #1108; source review section 17. |
| Assets → Books | Shared Books adapter; route omits moduleGuid (service default null). | Router authentication/app access and ledger context; documented assets:asset:approve is not visibly applied on dispatch route. | Same canonical producer authority. | Align route enforcement and documented permission; resolve GUID deployment-mode behaviour. | #1108; source review section 17. |
| Investments → Books | Shared Books adapter; route omits moduleGuid (service default null). | Router authentication/app access and ledger context; documented investments:trade:approve is not visibly applied on dispatch route. | Same canonical producer authority. | Align route enforcement and documented permission; resolve GUID deployment-mode behaviour. | #1108; source review section 17. |
| Projects → Books | Shared Books adapter; route omits moduleGuid (service default null). | Router authentication/app access and ledger context; documented projects:entry:approve is not visibly applied on dispatch route. | Same canonical producer authority. | Align route enforcement and documented permission; resolve GUID deployment-mode behaviour. | #1108; source review section 17. |
| Stock → Books | Shared Books adapter; Stock route passes request header/body module GUID into dispatcher and HMAC. | Router authentication/app access and active ledger context; no route-local operation permission observed. Books checks HMAC and canonical namespace; generic registration binding not visible. | Same canonical producer authority and trusted producer identity. | Remove request influence over producer identity; bind to trusted module registration where applicable; align operation grant. | #1106; source review sections 15, 20–21. |
| Loan → Books | Shared Books adapter; route accepts request header/body module GUID; HMAC binds it. | Authentication/app access plus dedicated requireLoanOutboxPrivilege; existing #248 route hardening. | Same canonical producer authority and trusted producer identity. | Retain #248 guard as module mapping; verify producer GUID registration binding and common receiver semantics. | #248 precedent; #1104 common receiver inventory; sections 15/20. |
| Treasury → Books | Shared Books adapter; server-derived module GUID from Catalog registration; HMAC and v2 envelope bind it. | Authentication/app access, `treasury:outbox:releaser`, entity/ledger scope and GUID spoof rejection. | Same canonical producer authority and trusted producer identity. | **IMPLEMENTED (#1107).** Separate capability from `treasury:transfer:release`. | #1107 verified; sections 16, 20–21. |
| Leasing → Books | Separate Leasing dispatcher / shared lifecycle adapter; exact transport and identity path requires further route-level reconciliation. | Leasing RBAC has explicit OUTBOX_DISPATCH, OUTBOX_REPLAY and OUTBOX_CORRECT actions; Books receiver has independent event checks. | Common service authentication, grant, scope and audit semantics; preserve distinct Leasing business actions as capability mappings. | Verify mounted/standalone parity and adapter conformance; do not replace domain roles merely for naming uniformity. | #1104; sections 15, 19; detailed Leasing trace remains open. |
| Payroll → Books | Durable posting command, not the same Books outbox adapter as other producers. | Payroll business action and Books command receiver controls; initiating principal provenance belongs to #1102. | Same identity/delegation/audit semantics despite distinct command transport. | Converge authority semantics, not necessarily command transport implementation. | #1102/#1104; sections 2–3 and 16. |
| Stock → Books direct inventory command | Direct command path, separate from queued Stock consumables outbox. | Module command permission and Books command policy require route-level end-to-end reconciliation. | Same producer authority and receiver policy contract. | Compare with Stock outbox path; any shared helper must not bypass command-specific business authority. | #1104; full direct command route trace remains open. |
| Treasury → Leasing provider remittance | Purpose-specific signed operational envelope with server-derived Treasury module GUID; separate from Books HMAC. | Authentication/app access, `treasury:remittance:releaser`, scope and replay guard; Leasing validates signature, module GUID, idempotency and scope. | Service identity + producer grant + recipient + scope + provenance + receiver authorisation. | **IMPLEMENTED (#1107).** Retain distinct proof for operational-event integrity with shared authority and scope semantics. | #1107 verified; sections 16, 19. |
| Payroll → Leasing acknowledgement | Purpose-specific signed operational envelope; manual route requires payroll.manage; background worker is system-initiated. | Leasing validates signature, idempotency and scope; worker authority/revocation parity needs full review. | Explicit service-owned system principal for background dispatch; same authority semantics as manual action, different principal type. | Preserve purpose-specific proof only if justified; add common grant and audit semantics. | #1104/#1102/#1103; section 19. |
| External integration webhook delivery | Integration webhook outbox; route requires tokens.manage for dispatch/replay and audit.view for reads. | External integration credential and permission model; distinct from first-party module HMAC. | External integration service principal, scoped grant, recipient, payload integrity and audit. | Keep separate credential lifecycle where responsibility differs; map to common principal/grant/receiver contract. | #1104; section 19. |
| erp2 identity context → Leasing | Signed typed human/integration identity assertion; audience optional; generic receiver uses verifyContextToken(). | Receiver checks signature, typed principal and independently resolved tenant; generic path does not require exact audience or live accountingScope and has no jti revocation/current-principal lookup. | Identity assertion authenticates subject; separate service identity and producer-operation grant authorise each protected action. | Decide recipient-bound assertion versus separate operation grant; define revocation/stale-authority window and role freshness. | #1104 ADR-0028/0029/0030; sections 22–23. |

### Cross-cutting mechanisms and owners

| Mechanism / responsibility | Current implementation | Canonical target / owner | Disposition |
|---|---|---|---|
| Machine credential authentication | ent_ opaque bearer credentials with explicit permissions, optional ledger restrictions, expiry and persisted revocation. | Service authentication contract — #1104 / ADR-0028. | Existing capability to reuse or extend; exact recipient/delegation semantics still need design. |
| Typed initiating identity | erp2 signed human/integration identity context. | Canonical subject/actor identity — #1104 / ADR-0028 and #1102 provenance. | Retain identity assertion as distinct from service grant; resolve audience, expiry, revocation and role freshness. |
| First-party producer-origin proof | Shared HMAC over module key, module GUID and idempotency key. | Producer authentication / proof contract — #1104; #1102 currently excludes replacement. | Preserve as bounded distinct proof unless coordinated scope change approves replacement; key separation and registration binding remain open. |
| Producer-to-operation authority | Fragmented module route permissions and role checks; no common grant contract evidenced. | Canonical grant model — #1104 / ADR-0029. | One logical grant contract and receiver-enforced interpretation; module roles become mappings, not competing grant systems. |
| Receiving-module enforcement | Route middleware, event namespace checks, module-specific RBAC and Books business rules. | Receiver PEP contract — #1104 / ADR-0030. | Every receiver independently enforces identity, audience, grant, operation and scope; Books accounting controls remain independent. |
| Durable provenance and audit | Actor/outbox/audit fields vary by module. | #1102 initiating-principal persistence; #1103 shared audit facility. | Common immutable provenance contract; preserve unrelated domain operational records and link them to shared audit. |
| Outbox transport and retry | Shared Books adapter, Leasing-specific dispatcher, Payroll/Treasury operational adapters and direct commands. | Logical security envelope and transport conformance — #1104 / ADR-0031. | Converge security semantics; retain transport adapters only where their operational responsibility is distinct and documented. |

### Remaining evidence required before AC-01 completion

- Complete route/service/receiver tracing for Leasing's Books dispatcher, Stock direct Books command, Payroll Books command, all scheduled/recovery/replay entry points and all erp2 issuer/receiver call sites.
- Verify deployment configuration for identity and dispatch secrets; no environment/LaunchAgent audit has been performed.
- Establish whether Assets/Investments/Projects/Payables null module GUID is valid only in single-database mode or also occurs in Catalog mode.
- Trace every producer's initiating principal and durable outbox provenance against #1102, and every module audit store against #1103.
- Map each existing test to the actual authentication middleware and receiver enforcement; run the selected suites only after the source inventory and test plan are complete.
- Complete the threat-boundary diagram and ensure every supported interaction in the module registry and outside it has an explicit included/excluded disposition.


## 25. Three-layer interaction and trust-boundary coverage

The security interaction inventory covers three distinct architectural layers. They must be connected in the threat model without being conflated:

1. **Operational business modules:** the 12 registered financial modules. Their pairwise business interactions are catalogued by #1109; the first Books pass has identified all 11 Books pairings as partial source-backed relationships, with none yet verified complete.
2. **Shared platform services:** infrastructure consumed by modules, including identity/authentication, authorisation/policy, outbox/delivery, audit/provenance, configuration/secrets, tenant/entity/ledger context, shared contracts/schema validation, reconciliation, notifications and scheduling/background execution. The list is a discovery checklist, not a declaration that every capability is implemented as one shared service.
3. **External systems and parties:** banks/financial institutions, ATO, payroll/payment providers, external identity providers, accounting/financial platforms, document/storage services and other third parties discovered from source and deployment configuration.

Required trust-boundary relationship coverage includes module↔platform, module↔external, platform↔platform and platform↔external interactions, in addition to module↔module. For mediated paths, record each hop (for example, module → outbox service → external institution), the authenticated identity at each hop, the initiating principal, the authority carried across the hop, the receiver's independent enforcement and audit linkage.

The interaction catalogue is the business/dependency inventory; this security inventory owns security properties, threats, enforcement and conformance. Do not count platform services as business modules or external systems as Entry services. A missing registry row is not evidence of no relationship. Mark unknown relationships NOT INVESTIGATED until source, route composition, worker, configuration, receiver and test evidence have been examined.

**Current state:** the architecture boundary and review method are documented; the full platform-service and external-system inventories remain NOT INVESTIGATED. No tests or runtime security exercises were run for this documentation update. Implementation remains blocked by #1104's architecture-first exit gate.


## 26. External-system trust-boundary source review — 2026-12-29

The current source review found that external workflows are predominantly operator-mediated or file-based; no live third-party API connector was located in the inspected backend code.

| External boundary | Current transport / trust evidence | Security status |
|---|---|---|
| Banks | Treasury CSV statement import retains file/hash/actor/row provenance. The operator obtains the statement externally; the importer does not connect to the bank, retrieve credentials or prove direct bank download. Bank API feeds and automated credential management are explicitly not implemented. | File provenance is verified within Entry; authenticity of the source file depends on the operator's acquisition process. No bank API credential or webhook trust boundary exists in current code. |
| ATO | Tax workpapers/review packs and Payroll statutory calculations are local. Leasing's ATO minimum residual estimator uses a static local percentage table. | No ATO API/lodgement transport, credential, webhook or remote confirmation handler located. A local LODGED state must not be represented as proof of external filing absent authoritative evidence. |
| Payroll providers | Generic Payroll CSV parser and manual import guidance for Xero/MYOB/Employment Hero. | No provider API/OAuth/webhook connector. STP Phase 2 export appears in spec, not as current source implementation. |
| Super funds/clearing houses | Payroll settlement evidence contract requires fund/clearing-house confirmation but explicitly defers connectors and keeps settlement unavailable. | No SuperStream/clearing-house API or provider credentials found. |
| Payment providers | Payables/Treasury internal hand-off and bank-evidence settlement; payment rail fields are stored in Entry. | No payment gateway/bank payment API or webhook connector found. Internal Entry dispatch is not an external payment boundary. |
| Accounting platforms | Manual CSV import/export and future TODO migration wizards. | No live Xero/QuickBooks/MYOB API synchronization or OAuth connector located. |
| External identity | No OAuth/OIDC/SAML integration code located. | Current identity is Entry-owned; any deployment-level SSO/reverse-proxy configuration remains unverified. |
| Document storage | Local SQLite/filesystem document paths and local Books attachments; provider-neutral archive adapter is not itself a configured destination. | No S3/Azure/Google Drive/OneDrive client located. |
| FX rates | Books FX CRUD and CSV import support manual rate source labels. | No RBA/commercial FX rate API located. |

Entry does use HTTP for internal module dispatch/query paths. These are governed by Entry's trusted URL, HMAC, token and receiver controls; they must not be counted as external integrations. Browser same-origin fetch calls are not external connectors.

**Status:** First source-backed external boundary pass complete; deployment/environment and all scripts/configuration still require final review. No external API or runtime test was executed.


### 26.1 Generic external integration capability and webhook egress finding

Entry has an implemented generic external integration framework, even though no named third-party provider deployment was located:
- `src/controllers/tokens.js` provisions managed integration identities (`int:<slug>`) with scoped permissions/ledgers, credential rotation, revocation and reactivation.
- `src/controllers/accounting-commands.js` exposes the canonical command boundary to external applications.
- `examples/sample-pos-module.mjs` and `test/integration/cross-module/module-architecture.test.js` demonstrate a real external POS HTTP workflow with scoped identity and journal posting.
- `src/controllers/integrations.js` manages webhook subscriptions, secret rotation, outbox inspection/replay and integration observability.
- `src/models/integrations/outbox.js` signs outbound event payloads with HMAC-SHA256 and implements retry/dead-letter/replay.

**Open security finding:** `createSubscription()` currently validates the target with an HTTP(S)-prefix check only; `dispatchPendingDeliveries()` fetches the persisted target URL without an explicit host/IP allowlist, DNS revalidation/pinning or redirect policy in the inspected path. This is an outbound SSRF/egress trust-boundary risk, not evidence of an existing exploit. [#1122](https://github.com/chrissherlock/entry/issues/1122) owns the destination/egress policy and implementation, blocked on #1104 Phase 1 architecture approval. Webhook subscription create/rotate actions are not currently audited by the integrations controller/model; #1103 owns the common audit/provenance requirement.

The generic platform is not a named provider integration: no bank, ATO, payroll-provider, payment-gateway or accounting-SaaS connector was found. Internal module HTTP delivery remains distinct from this external egress boundary.


### 26.2 Repository configuration and dependency sweep

The repository-level configuration sweep found no provider-specific environment variable families or production SDK dependencies for banks, ATO, payroll providers, payment gateways, external identity, cloud storage or FX rate services. Root `package.json` has Express as its only production dependency. No `.env.example` file was present at the inspected branch path. The `*_BASE_URL` values found in source point to Entry-owned Books/Leasing/module services. The generic webhook subscription target is the only configurable arbitrary external HTTP destination located and is tracked by #1122.

This does not establish the absence of external integrations in a production host environment, reverse proxy or operator-managed secret store; those deployment surfaces remain NOT INVESTIGATED. No tests or deployment runtime checks were executed.


## 27. Shared audit, provenance, tracing and reconciliation services — 2026-12-29

### 27.1 Finding: one shared API facade does not yet mean one authoritative audit mechanism

The current application exposes a `resolveAudit` adapter to mounted satellite modules, but the adapter resolves through the request-scoped application context. It is not evidence of a separate, deployment-wide audit service or a single canonical append-only event store. The current `audit_logs` implementation (`src/models/auth/audit.js`) is backed by the active Books/tenant database and has its own hash-chain extension (`src/models/ledger/audit-chain.js`). The API is reused in some routes and satellite applications, but adoption is selective and writes are not uniformly atomic with the business transaction.

Source-backed stores/mechanisms identified in the current inventory:

| Store / mechanism | Current owner and role | Architectural disposition |
|---|---|---|
| `audit_logs` + `src/models/auth/audit.js` + `audit-chain.js` | Books/tenant user, role, period, ledger and selected module-action audit; SHA-256 row chain and auditor export. | Candidate source for common audit semantics, but current per-tenant DB placement and API do not alone establish the final cross-module service. |
| `audit_log_entries` + `src/models/core/audit.js` | Core domain append-only hash-chained entries with actor, module, action, entity, request/correlation, batch/idempotency and before/after state. | Separate Core governance/domain audit authority; must be mapped and linked, not silently merged or retired. |
| `catalog_audit_events` + Catalog archiver | Platform Catalog security/administrative events, append-only and hash-chained with checkpointed archival. | Separate Catalog Admin trust realm and lifecycle; must remain distinct from ERP business audit. |
| `erp_audit_logs` / governance receipt path | Tenant ERP governance audit and receipt of Books governance audit intents. | Separate tenant-governance domain; reconcile event lineage and actor semantics with common contract. |
| `books_governance_audit_events` + outbox | Immutable Books governance intent committed atomically with selected Books mutations, then delivered to ERP governance receiver. | Existing purpose-specific cross-boundary audit integration; a strong atomicity pattern, but not a general all-module audit service. |
| `ar_operational_audit` | Receivables actor/ledger/subject and outbox linkage. | Preserve as Receivables operational evidence; bridge common audit identity and lineage. |
| `loan_statement_audits` / Loan audit service | Loan statement and reconciliation-specific audit evidence. | Preserve as Loan domain evidence; link to shared provenance. |
| Treasury match/unmatch/exclude decisions and remittance replay audit | Append-only bank-statement decisions with actor, method, timestamp and reason; other payment lifecycle evidence. | Preserve as Treasury operational evidence; common audit must reference decisions rather than replace them. |
| Tax assessment/period decision records and Leasing approval/committee decisions | Domain-specific statutory and approval decisions, some immutable. | Preserve domain authority; map event taxonomy, actor and lineage. |
| Payables / Payroll actor and lifecycle fields | Mixed actor/provenance columns, payment hand-off and payroll lifecycle records; not a uniform audit API. | Inventory each write path and bridge required events; fields alone are not an audit trail. |
| Assets / Projects / Investments / Stock | No dedicated module-wide audit table established by this search; this is not proof that no audit evidence exists in services, outboxes or individual workflows. | Source-wide call-site and schema verification remains open. |

Books controllers and some satellite app routes call `audit.record()` / `resolveAudit(req).record()`. The API shape is reused, but the underlying storage is not universal, the event vocabulary is caller-defined, and the current inventory does not prove complete module coverage or atomic coupling between business mutation and audit append. Some domain records are already append-only/hash-chained; others are actor columns or outbox linkage only. AC-01 must distinguish an audit event from a domain decision record, business record, outbox envelope and trace event.

### 27.2 Provenance is related to audit, but is not yet one canonical lineage contract

Initiating actor, immediate authenticated producer, dispatcher/service identity, delegated authority, receiving-module decision, source event, outbox delivery and resulting Books journal are represented across different fields and records. Receivables `ar_operational_audit` and outbox linkage provide one source-side example; Books `ledger_events_inbox` and journal provenance provide receiver-side evidence; governance envelopes carry a separate source event and integrity hash. #1102 owns the end-to-end initiating-principal contract and must define the canonical lineage joins. A shared audit event must not invent or accept a caller-asserted initiator; it must consume verified provenance from the security boundary.

### 27.3 Tracing is a shared diagnostic mechanism, not the authoritative audit trail

`src/middleware/request-tracing.js` provides common request/background tracing and `src/models/diagnostics/trace-store.js` persists traces. In Catalog multi-database mode, the durable `traces.db` is shared by application workers using the same data directory; it is separate from Catalog and tenant business databases. Trace writes use a bounded asynchronous queue and worker, are best-effort, and may be dropped when capacity or persistence fails. Trace records have bounded retention/event counts and diagnostic context. Separate downstream services create their own local trace IDs and link to upstream trace IDs rather than sharing one global trace aggregate.

ADR-0014 and `docs/request-tracing.md` explicitly state that traces are not immutable financial audit, proof of authorisation or accounting truth. Preserve this separation. The target architecture should standardise correlation/causation links between trace IDs and authoritative audit/provenance records, but MUST NOT use trace persistence as the commit record for a business action or as evidence that a mutation succeeded.

### 27.4 Reconciliation is a family of domain-owned authorities, not one generic shared ledger

No single universal reconciliation service/store was established. Current mechanisms have different owners and questions:

- **Books bank/GL reconciliation:** Books-owned statement reconciliation sessions and accounting balances; Books is authoritative for the ledger and its bank-account reconciliation.
- **Treasury bank-evidence reconciliation:** Treasury-owned immutable imports/statement lines, append-only match/unmatch/exclude decisions, and Treasury reconciliation sessions/items. Completion means every imported line has a Treasury disposition; it does not mean Books GL reconciliation is complete. ADR-0016 and `docs/operations/treasury-bank-statement-import.md` preserve this distinction.
- **Subledger control-account tie-out:** ADR-0006 defines a common `GET /api/v1/reconciliation/control-balances` contract exposed by owning modules and an orchestrating Books report. It is a shared contract and aggregation boundary, not a shared database or universal reconciliation engine. #1041 owns verification of cross-module posting/reconciliation contracts.
- **Loan statement reconciliation:** Loan-owned statement/shadow-schedule comparison and `loan_statement_audits`; it is not interchangeable with bank reconciliation or Books control-account tie-out.
- **External-reference reconciliation:** Books integration observability compares external references to Books records; this is integration-specific matching, not a general subledger reconciliation service.

These mechanisms should share common concepts where justified (scope, as-of/effective date, source/target authority, status, exception, evidence, correction and lineage), but their authoritative records and completion criteria remain domain-owned. Do not centralise unlike reconciliation state merely to create one table or service.

### 27.5 Architecture conclusion and remaining verification

The target is **one canonical contract and one authoritative writer per responsibility**, not one physical database for every kind of evidence. Common audit/provenance needs a canonical shared write/query contract and traceable links; Catalog Admin, ERP governance, Books audit and module operational decision records retain distinct authority where their domains require it. Tracing remains diagnostic. Reconciliation remains domain-owned with shared interoperation contracts and Books aggregation where Books owns the ledger comparison.

AC-01 remains IN PROGRESS. The source search above is a first architectural classification, not a complete per-module write-path inventory. Still required: exact `resolveAudit` storage/context wiring; all module audit call sites and direct local writes; transaction atomicity of each audit event; actor taxonomy and trusted provenance source; retention and access semantics across databases; full Assets/Projects/Investments/Stock audit search; reconciliation API coverage/semantics for all modules; and tests/operational evidence. No tests were executed in this documentation pass.

## 28. Loans→Treasury in-process service query — authority and scope

### 28.1 Observed call path

- `src/app.js` creates Treasury and injects `treasuryApp` into `createLoanApp()`.
- `POST /api/v1/audits/interest-cycle` in `apps/loans/app.js` calls `treasuryApp.getTreasuryContextForSlug(slug)` and then `tCtx.service.getDailyClearedBalanceFeed(accountId, { fromDate, toDate })`. This is an in-process service call, not HTTP and not a direct database write.
- The Loan route has `requireAuth` and app-wide module access, but no explicit `requirePermission('loan_audit.manage')` check; the adjacent statement route does use that operation permission.
- The route accepts `treasuryDailyBalances` from the request body if the trusted service path is not used. No source-provenance validation is visible for those values.

### 28.2 Receiver-side scope gap

- Treasury `getAccount(accountId)` selects by numeric account ID only. `getDailyClearedBalanceFeed()` reads `treasury_daily_balances` by account ID and date only and accepts no book/ledger/entity or caller-capability context.
- `treasury_accounts` persists `book_id`; the daily balance table is keyed by account/date. Loan `loan_facilities` persists `ledger_id`. The Loan route does not establish or verify the relationship between the supplied facility and Treasury account.
- `loan_statement_audits` stores `facility_id` and `treasury_account_id` but no foreign key to the facility, no entity/ledger scope and no actor/request/correlation fields. The route inserts the supplied facility ID without resolving it against the active ledger.
- Existing positive composed coverage is `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`; it creates a Treasury offset account in the test system's `bookId`, calls the Loan interest-cycle route with facility/account IDs and checks the calculated overcharge result. It does not test mismatched book/ledger/resource denial, action-permission denial, untrusted balance-array rejection or audit actor/correlation persistence.

### 28.3 Security interpretation and ownership

This is a confirmed non-conforming cross-module dependency. Read-only access is still cross-module business communication and MUST use Treasury's published API endpoint; an in-process function reference is not an acceptable transport. The Treasury endpoint must expose a narrow read capability with receiver-side book/resource checks. The Loan caller must prove the facility/account pairing, enforce the intended action permission, reject unverified client-supplied balances and persist attributable audit evidence.

- [#1033](https://github.com/chrissherlock/entry/issues/1033) AC-08.2 owns the Loan route permission, facility/account pairing, trusted-feed requirement and audit record scope/provenance.
- [#1032](https://github.com/chrissherlock/entry/issues/1032) AC-05.2 owns Treasury's scoped daily-balance service contract.
- [#1104](https://github.com/chrissherlock/entry/issues/1104) owns the cross-module rule that in-process service dependencies require explicit authority and receiving-service resource/scope enforcement.
- [#1102](https://github.com/chrissherlock/entry/issues/1102), [#1103](https://github.com/chrissherlock/entry/issues/1103) and [#1128](https://github.com/chrissherlock/entry/issues/1128) own initiating-principal continuity, the common audit/lineage contract and complete module audit adoption.

**Status:** Source review only. The call path exists; authority, scope and actor provenance remain unverified. No tests were executed.
## 29. Module-level access is not action-level authorisation

### 29.1 Current middleware semantics

- `src/app.js::requireAppAccess(appKey, appLabel)` checks authenticated user, module enabled state, the user's module grant and operational role. It prevents viewer mutations, requires approver/owner for approval routes and applies selected hard-coded domain-role restrictions (for example, Treasury Bank Reconciler cannot initiate payments and AP Clerk cannot approve batches).
- It does not call `actorHasPermission()` for an arbitrary action permission. The separate `requirePermission(permission)` middleware checks a named permission and must be applied at the route boundary where that permission is required.
- A module operator therefore has general module mutation access unless the route adds an action-specific permission or explicit domain-role/business-authority check. Module entitlement is not evidence of least-privilege authorisation for every operation.

### 29.2 Source example and ownership

- Loans `POST /api/v1/audits/interest-cycle` is mounted behind `requireAuth` and the app-wide `requireAppAccess('loans', 'Entry.Loan')` gate, but it does not declare `requirePermission('loan_audit.manage')`. The adjacent facility-statement route does use that permission.
- The in-process Loans→Treasury feed call is a separate receiver-side resource/capability issue recorded in §28; this section addresses the Loan user's action permission.
- [#1033](https://github.com/chrissherlock/entry/issues/1033) AC-08.2 owns the Loan route permission and validation correction.
- [#1104](https://github.com/chrissherlock/entry/issues/1104) owns the architecture rule that each module action must have an explicit permission or documented domain-role/business-authority decision. `requireAppAccess` remains a module entitlement gate, not a substitute for action-level checks.

**Status:** Source-level middleware semantics confirmed. The full mutating-route permission matrix remains to be audited; no tests were executed.



## 30. Follow-up source review — remaining direct Books paths and dispatch identity inputs (2026-12-29)

This pass follows the earlier AC-01 convergence review and traces the remaining Leasing, Stock and Payroll paths to their actual route, service and composition boundaries. It is source review only; no runtime tests were executed.

### 30.1 Leasing → Books outbox

- `apps/leasing/app.js` exposes `POST /api/v1/outbox/dispatch`. The route resolves the authenticated actor/book and calls Leasing enterprise RBAC with `LEASE_ACCOUNTANT` or `LEASING_ADMIN` and action `OUTBOX_DISPATCH`. This is an explicit Leasing-specific human dispatch decision; it must be mapped to the common capability contract, not replaced with generic module access.
- The route calls `dispatchLeasingOutbox()` with `erpBooksBaseUrl` and `authHeaders`, but does not pass a `moduleGuid`.
- `apps/leasing/outbox-dispatcher.js::dispatchLeasingOutbox()` passes `options.moduleGuid || null` to `dispatchSharedOutbox()`. Therefore the current mounted route supplies null and the shared Books adapter signs an empty module GUID unless another caller supplies one. No trusted server-side registered-module GUID resolution is visible in this route.
- This is a producer-identity input/mode question, not proof that an empty GUID is always invalid: single-database mode may legitimately lack a registered module GUID. Catalog-mode behaviour must be explicitly traced and tested. The receiver's HMAC binds the supplied value; it does not establish that the value was derived from trusted registration.
- The manual route's Leasing RBAC is distinct from the Payroll background acknowledgement worker and the Treasury remittance receiver. Do not collapse those operations into one permission.

**Disposition:** Preserve the existing Leasing business-role decision while establishing the canonical producer grant and trusted identity source. Confirm Catalog versus single-database module identity and Books receiver binding before accepting this path. Keep route-level action coverage in #1137 and module-specific Leasing behaviour with the existing Leasing owner; #1104 owns the common contract. No duplicate issue is created from this source-only finding pending duplicate/owner reconciliation.

### 30.2 Stock → Books core inventory and consumables dispatch

Two separate Stock paths must not be conflated:

1. **Core perpetual inventory purchase/sale/count posting:** `apps/stock/app.js` injects the Books ledger facade and Books database context into `createInventory()`. `apps/stock/inventory-service.js` calls `ledger.resolveLedger()`, reads Books-owned account records through `entryDb` / `findActiveAccount()`, and calls `ledger.createJournalEntry()` for purchase, sale and physical-count adjustments. These are direct in-process Books reads and journal commands. The dedicated durable/failure-atomic migration is already owned by [#1110](https://github.com/chrissherlock/entry/issues/1110); do not create a duplicate.
2. **Stock consumables outbox dispatch:** `POST /api/v1/outbox/dispatch` in `apps/stock/app.js` is behind authentication and generic Stock app access, checks an active ledger, and passes `moduleGuid` from `X-Module-Guid` or the request body to `dispatchSharedOutbox()`. No route-local operation capability is visible. The HMAC binds this caller-influenced GUID but does not establish trusted module identity or the caller's dispatch authority.

**Historical-cost revaluation contract (planned delivery):** `STOCK_INVENTORY_COST_REVALUED` is now defined as a versioned Stock-to-Books event contract under #1205 AC-03.1, including separate original Books event/journal references for the corrected source movement and each affected issue. This is a contract/schema declaration only: the current Stock producer does not yet derive, persist or dispatch these revaluation events, and Books deliberately rejects them until the later compensation-handler gates are complete. Do not count this as an additional live producer interaction or as completion of Stock's existing hybrid-path remediation.

**Disposition:** #1110 owns the core inventory API boundary, Books command and failure-atomicity work. #1106 owns the separate consumables dispatch authority and trusted module-GUID source. #1104 owns the common API-only and producer-grant contract. The two Stock paths require separate conformance evidence.

### 30.3 Payroll → Books posting and Payroll → Leasing acknowledgement

- `src/app.js` composition injects `resolveEntryLedger: () => ledger`, `resolveSourceEntryDb` and `resolveAccountingCommands: () => accountingCommands` into Payroll.
- `apps/payroll/app.js::getPayrollContext()` passes the Books ledger facade, Books database handle (`entryDb`) and `accountingCommands` into `createPayroll()`.
- `apps/payroll/run-lifecycle-service.js` uses `accountingCommands.executeCommand()` directly in-process for `journal.post_external` after persisting a Payroll posting intent. A fallback path calls `ledger.createJournalEntry()` when the command adapter is absent. Payroll also reads Books account metadata through `entryDb` and uses the injected ledger facade for ledger resolution. These are all non-conforming cross-module interactions, despite the durable Payroll-side posting-operation record.
- [#1035 AC-07.1](https://github.com/chrissherlock/entry/issues/1035) already owns replacing Payroll's injected Books ledger/database/command dependencies with published authenticated Books API endpoints. No duplicate issue is needed.
- Separately, `apps/payroll/app.js::ensureAcknowledgementWorker()` starts a 30-second per-tenant timer after the first authenticated Payroll request and invokes `dispatchPayrollAcknowledgementOutbox()` without a current human request. This is a system-initiated execution mode, not an interactive user action.
- `apps/payroll/acknowledgement-dispatcher.js` signs the Payroll→Leasing acknowledgement using module key `entry.pay`, empty module GUID and a purpose-specific signature key derived from the persisted envelope/entity/ledger. The Leasing receiver in `apps/leasing/app.js` verifies the matching purpose-specific signature, idempotency and entity/ledger values before recording the operational acknowledgement. This proof is distinct from the Books producer HMAC and does not, by itself, establish a durable system-principal/delegation or revocation contract.
- `router.closeAll()` in Payroll closes database handles and clears the DB cache; the inspected implementation does not clear the acknowledgement worker timer map. #1034 already records the worker lifecycle teardown/recreation issue. Keep this distinct from the cross-module system-principal and authority contract owned by #1104 and provenance/audit continuity owned by #1102/#1103.

**Disposition:** #1035 AC-07.1 owns Payroll→Books API migration; #1034 owns Payroll worker lifecycle and Leasing acknowledgement lifecycle; #1104 owns the system-owned authority, identity, receiver and revocation semantics across that background path. No duplicate module issue is created.

### 30.4 erp2 issuer/receiver call-site completeness

- Repository code search found the production issuer calls in `src/app.js` GET/POST `/api/v1/identity/context` and the `packages/shared-identity/index.js` context-switch path. The general issuer calls `issueContextToken(context, req.identityContext)` without an audience or accounting scope.
- The production generic receiver call site is the Leasing identity middleware in `apps/leasing/app.js`, which accepts `X-Entry-Identity` or Bearer and invokes the injected `verifyContextToken()`. It independently resolves the receiving tenant and checks the signed tenant GUID, but the generic verifier does not require an audience, consult a `jti` revocation store or re-check current principal/session status.
- `verifyAccountingScopeToken()` provides stronger exact-audience, required-`jti`, accounting-scope and live-ledger-owner checks, but repository call-site search found no production receiver using it; current hits were the verifier definition, tests and documentation. It must not be described as the active Leasing receiver path.
- Existing tests exercise generic token integrity, expiry, typed-principal shape and cross-tenant rejection. They do not prove exact recipient binding or post-issuance principal/session revocation for the generic Leasing receiver.
- The signed `erp2` identity assertion is not a producer-operation grant and must not become authorization by itself. The receiver must independently enforce the module-owned action decision and producer/delegation grant.

**Disposition:** Keep issuer/receiver and token lifecycle decisions in #1104 / ADR-0028–0031; do not create a separate issue solely for these common contract gaps. Extend the architecture conformance matrix with exact audience where required, current-principal/session revocation, and proof that identity authentication cannot substitute for producer or module authorization.



## 31. #1108 — Assets, Investments, Projects, Payables and Receivables Books dispatch inventory

**Review date:** 2027-01-01  
**Scope:** The five mounted HTTP Books outbox dispatch routes in #1108. This is source inspection against `main` at `236ead9c90c9`; no tests were executed in this inventory pass.

### 31.1 Common mounted route boundary

All five module routers install authentication and module app-access middleware for `/api/v1` through `router.use('/api/v1', authMw, appAccessMw, ...)`. Their dispatch handlers also apply `authMw` directly. The common `requireAppAccess(moduleKey, label)` middleware is an entitlement/operational-role gate; `src/app.js::requirePermission(permission)` is the separate action-level capability middleware. The five dispatch handlers do not currently apply that action-level middleware.

The shared Books adapter, `packages/shared-outbox/index.js::dispatchSharedOutbox`, accepts `moduleGuid = null` and signs both the v1 module HMAC and v2 cross-module envelope using `moduleGuid || ''`. When a GUID is present it also sends it in `X-Module-Guid` and `body.sourceModuleGuid`. Thus a null GUID is cryptographically bound as an empty string; it is not silently replaced by a registered module identity.

The Books receiver in `src/controllers/ledger-events.js` resolves `sourceModuleGuid` from `X-Module-Guid` or `body.sourceModuleGuid`, passes that value (or the empty string) to `verifyCrossModuleEnvelope` and `verifyModuleDispatchHeader`, then performs the producer namespace check. The inspected path does not perform a Catalog lookup proving that a non-empty producer GUID belongs to the asserted producer module and tenant. The trusted-posting specification explicitly permits an empty GUID for single-database deployments. This establishes an important distinction: **empty GUID is a supported single-database mode, but it is not evidence of a registered module-instance identity in Catalog multi-database mode.**

### 31.2 Five-module route-to-receiver matrix

| Module | Mounted Books dispatch route / service | Existing documented operation authority | Current route enforcement | Producer GUID passed by route | Mounted test evidence |
|---|---|---|---|---|---|
| Assets | `apps/assets/app.js::POST /api/v1/outbox/dispatch` → `dispatchAssetsOutbox` in `apps/assets/service.js` | `assets:asset:approve` (Checker) | Authentication + `requireAppAccess('assets', 'Entry.Assets')`; no `requirePermission('assets:asset:approve')` on dispatch route | Omitted; service default `null` | `test/integration/modules/assets/asset-disposal-outbox.test.js` covers service outbox creation/rollback, not mounted dispatch authority. `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js` exercises dispatch success, not denied authority or identity spoofing. |
| Investments | `apps/investments/app.js::POST /api/v1/outbox/dispatch` → `dispatchInvestmentsOutbox` in `apps/investments/service.js` | `investments:trade:approve` (Checker) | Authentication + `requireAppAccess('investments', 'Entry.Investments')`; no action-specific permission middleware | Omitted; service default `null` | `test/integration/modules/investments/investments-stage1-mvp.test.js` and `test/integration/cross-module/investments-posting.test.js` cover module/service posting; `layer4-projects-investments-assets-integration.test.js` exercises mounted dispatch success. No reviewed mounted deny/spoof test. |
| Projects | `apps/projects/app.js::POST /api/v1/outbox/dispatch` → `dispatchProjectsOutbox` in `apps/projects/service.js` | `projects:entry:approve` (Checker) | Authentication + `requireAppAccess('projects', 'Entry.Projects')`; no action-specific permission middleware | Omitted; service default `null` | `test/integration/modules/projects/projects-http-boundaries.test.js` tests query boundaries, not dispatch authority. `layer4-projects-investments-assets-integration.test.js` exercises mounted dispatch success. No reviewed mounted deny/spoof test. |
| Payables | `apps/payables/app.js::POST /api/v1/outbox/dispatch` → `dispatchPayablesOutbox` in `apps/payables/service.js` | Specification says `Operator / Admin`; module capability catalogue separately defines `payables:batch:release` as Releaser and has bill-approval separation. The correct dispatch mapping is unresolved. | Authentication + `requireAppAccess('payables', 'Entry.Payables')`; no action-specific permission middleware | Omitted; service default `null` | Existing P2P and Payables→Assets tests do not establish mounted Books dispatch authority. No dedicated Payables Books dispatch deny/spoof test found in the reviewed test tree. |
| Receivables | `apps/receivables/app.js::POST /api/v1/outbox/dispatch` → `dispatchReceivablesOutbox` in `apps/receivables/service.js` | No operation-specific dispatch capability is declared in the reviewed Receivables route table. Candidate business capabilities include invoice approval and receipt creation/release, but neither may be adopted without an explicit decision. | Authentication + `requireAppAccess('receivables', 'Entry.Receivables')`; no action-specific permission middleware | Derived from `req.system?.modules` or `req.ctx?.system?.modules` by module type/key; currently falls back to `null` when no row is found | `test/integration/modules/receivables/receivables-http.test.js` tests many capability boundaries and outbox inspection, but the reviewed assertions do not prove dispatch denial/identity anti-spoofing. `receivables-module.test.js` exercises the service dispatcher directly. |

### 31.3 Identity source and deployment-mode finding

- `src/app.js` assigns the Catalog system object to `req.system` for authenticated system/token requests. `src/models/catalog/catalog.js::mapSystemRow()` populates `system.modules` using `listErpModules(erpGuid)`; each row contains `moduleGuid`, `erpGuid`, `moduleType` and `status`. This is the available server-owned source for Catalog-mode producer identity.
- In Catalog mode, Assets, Investments, Projects and Payables currently do not read that registered module row or pass its GUID to their dispatch service. Their shared dispatcher therefore signs an empty producer GUID. Receivables reads the server-owned module list but silently falls back to empty GUID if the expected row is missing; it does not fail closed for missing, disabled, mismatched-tenant or ambiguous registration.
- The shared HMAC and v2 envelope bind the empty string when no GUID is supplied. The Books controller verifies the proof against that same empty value and validates event namespace ownership, but the inspected ingress does not establish a Catalog module-instance ownership match. Therefore Catalog-mode dispatch currently lacks the intended registered producer-instance binding on all five routes: four omit the GUID, while Receivables has a nullable lookup.
- In single-database mode, the trusted-posting specification permits the empty GUID because there may be no Catalog module registration. The correct implementation must distinguish the deployment modes: preserve the documented single-database behaviour, but require exactly one active, tenant-matching registered module identity in Catalog mode and fail closed if it is absent, inactive, malformed or inconsistent. A caller-supplied header/body GUID must never select or override this identity.
- `getLedgerId(req)` is checked as a positive safe integer on Assets, Investments, Projects and Payables routes. Receivables passes `ledgerIdFor(req)` to its dispatcher. These checks establish a selected ledger value, not by themselves a proof that the registered producer identity, tenant/entity and ledger are mutually bound. The Books receiver and signed context must continue to perform their independent live scope checks.

### 31.4 Initiating principal and background execution

- The five interactive handlers copy the incoming Cookie and/or Authorization headers into the shared dispatcher's supplemental authentication headers. The shared adapter forwards the initiating request authentication to Books; the module HMAC is a separate producer proof.
- The module service dispatcher APIs do not accept a permission decision or authenticated actor. The route is therefore the human-triggered dispatch authority boundary. The shared outbox delivery HMAC does not encode the actor; the signed v2 envelope/provenance path and Books receiver must carry and verify the durable initiating-principal context as required by #1102/#1104.
- Source business-event creation uses `attachOutboxProvenance` in Investments, Projects, Payables and Receivables (and corresponding Assets provenance handling). This source-action provenance is distinct from the actor who manually triggers a later outbox retry/dispatch. A retry/recovery actor must not replace the original business-action initiator.
- No scheduled/system dispatch invocation was established in the reviewed call sites for these five routes/services. Direct service APIs are callable from tests and other in-process code, but those calls are not evidence of a separately authorised production background worker. Any such caller discovered during implementation must be classified explicitly rather than inheriting human route authority.

### 31.5 Capability mapping decisions still required for AC-02.1

The current capability catalogue provides module-specific approval/release semantics, but it does not define a dedicated `*:outbox:dispatch` capability for these five modules:
- Assets has `assets:asset:approve`, which its specification already declares for outbox dispatch.
- Investments has `investments:trade:approve`, which its specification already declares for outbox dispatch.
- Projects has `projects:entry:approve`, which its specification already declares for outbox dispatch.
- Payables' specification says `Operator / Admin`, while the permission graph separately defines `payables:batch:release` and distinct bill/batch SoD capabilities. The correct least-privilege dispatch mapping must be decided; do not equate broad Operator/Admin access with an operation capability.
- Receivables has no declared dispatch capability. `receivables:invoice:approve` and `receivables:receipt:create` represent different business authorities; neither is automatically equivalent to permission to deliver all pending Books events. The decision must consider event classes, system recovery and the module's existing domain roles.

**AC-01.1 disposition:** The source-level five-route inventory is now complete for the reviewed route, service, shared dispatcher and Books receiver path. It confirms missing action-level dispatch middleware on all five routes and missing/incomplete Catalog-mode producer identity resolution. It also records the supported single-database empty-GUID exception and the remaining capability choices as AC-02.1 decisions. This is not implementation evidence and no tests were executed.


### 31.6 Producer-identity remediation implementation (#1303)

**Implementation branch:** `security/1303-registered-producer-module-guid`  
**Status at inventory update:** Runtime changes are present on the implementation branch; they are not considered verified until focused tests and exact-head CI pass.

The implementation adds `src/models/shared/producer-module-identity.js` and injects the authoritative deployment-mode decision from `src/app.js` (`isMultiDb`):
- Catalog mode resolves the one matching `erp_modules` row from the authenticated `req.system.modules` snapshot, verifies tenant identity against `req.identityContext`, checks row ownership and active status, and validates the module GUID.
- Single-database mode returns the documented empty GUID and rejects non-empty caller-supplied GUID values.
- Assets, Investments, Projects, Payables and Receivables now pass the resolved GUID into their service dispatcher.
- Books independently checks the signed GUID against the registered producer row for these five namespaces before the event reaches the ledger-event service.
- Tests are added for deployment mode, registration cardinality/status/tenant, malformed GUIDs, spoofed caller values and receiver-side mismatch.

This is the intended remediation; PR/CI and post-merge evidence will be recorded after verification. This work does not close the separate human dispatch capability gaps identified in #1108.

### 31.7 Dispatch authority remediation implementation (#1108)

**Implementation branch:** `security/1108-outbox-dispatch-authority`
**Mapping decision (AC-02.1):** Use a dedicated `<module>:outbox:release` capability and auto-generated `<module>:outbox:releaser` subrole for all five modules, mirroring the Stock #1106 precedent. Business approval/operator capabilities and the generic module app-access gate are not sufficient.

- `src/models/auth/permission-graph.js` registers `assets:outbox`, `investments:outbox`, `projects:outbox`, `payables:outbox` and `receivables:outbox` with `lookup`/`read`/`release` nodes. Each `release` node is `kind: approve`, `controlRole: releaser`, `backendOnly: true`, with no cross-module prerequisite; `src/models/auth/subrole-registry.js` generates the five matching releaser subroles with module-specific labels and no business-capability inheritance.
- All five mounted `POST /api/v1/outbox/dispatch` handlers accept `requireSubrole` and enforce `<module>:outbox:releaser` after authentication. Missing `requireSubrole` wiring fails closed with HTTP `503 <MODULE>_OUTBOX_GUARD_UNAVAILABLE`.
- Each route also enforces a positive-integer authorised ledger context (`OUTBOX_LEDGER_CONTEXT_REQUIRED`, `PAYABLES_LEDGER_CONTEXT_REQUIRED`, `RECEIVABLES_LEDGER_CONTEXT_REQUIRED`) and the server-owned producer identity from #1303; caller-supplied `X-Module-Guid`/`body.moduleGuid` substitution fails closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED`.
- Five mounted-HTTP module suites cover 401 unauthenticated, 403 without the outbox releaser (including business approvers/operators), revoked grant, missing ledger, GUID spoofing, and authorised dispatch carrying the server-derived GUID, valid v1 HMAC, v2 envelope and initiating principal.
- `test/integration/cross-module/books-outbox-dispatch-authority-conformance.test.js` asserts the shared authority semantics across all five mounted routes and that only each module's outbox releaser owns its release capability.
- Specs updated: `docs/specs/trusted-module-posting-authority.md` (mapping and human/system principal decision matrix), the five module specs, and `docs/specs/resource-subroles-catalog.md`.

**AC-02.1/03.x/04.1 status:** Implemented with focused test evidence on the branch; gate completion and PR/CI evidence are recorded on issue #1108.
