# Trusted First-Party Module-Posting Authority

- **Status:** Implemented; security boundary
- **Scope:** First-party subledger events accepted by Entry.Books at `POST /api/v1/ledger-events`
- **Related:** [Commands vs. Trusted Events Boundary](commands-vs-trusted-events-boundary.md), [ADR-0010: Transactional Outbox](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0007: Canonical Module Registry](../adr/0007-canonical-module-registry-and-identity.md), [Books API](../api/books-v1.md), [Developer Outbox Guide](../../devdocs/architecture/transactional-outbox-guide.md), [Security Architecture](../../SECURITY.md)

This is the canonical implementation and usage reference for the trusted module-posting mechanism. Update the inventory and contract tests whenever a producer, namespace, dispatcher, proof input, or enforcement point changes.

## 1. Purpose and security boundary

Entry.Books is the financial system of record. Operational modules own their subledger state and write immutable financial events to their own transactional outboxes. A module's server-side dispatcher publishes those events to Books, where Books derives the journal from its own posting rules.

The mechanism separates three things:

1. **Initiating principal:** the authenticated human or service identity that initiated the business operation. Books still uses this identity for entity/ledger authorization, actor attribution and audit.
2. **Module producer identity:** the first-party module whose server-side outbox dispatcher is publishing an event. A valid `X-Entry-Module-Auth` HMAC proves possession of the internal dispatch secret for the canonical module key, module GUID and idempotency key.
3. **Books posting authority:** the narrow internal capability that permits the validated event pipeline to create the journal without requiring the initiating principal to hold general `journal.create`.

The HMAC is not a user login, a general Books permission, or a grant to submit arbitrary journals. It is not sufficient on its own to post: the event must belong to the producer's namespace, the initiating principal must be authenticated and in scope, and all Books accounting controls still apply.

Only trusted server-side first-party dispatch code is intended to generate the proof. A browser, external integration, or arbitrary API caller cannot make an event trusted merely by supplying `sourceSystem`, `X-Module-Guid`, or a string that looks like an HMAC. External integrations submit business intent through `POST /api/v1/accounting/commands`; the authorised module workflow then emits its own outbox event.
### Recovery API implementation status

PR #496 (merged as `2c3400831d0cd4f7058d52c96e612fc8c7d88548`) adds the common recovery projection and the module recovery routes for Loan, Treasury, Payables, Assets and Projects, and aligns Stock with the same projection. Its seven required CI jobs and Node.js profiling workflow passed. Receivables and Leasing recovery changes were merged earlier in PRs #494 and #495 respectively. Update this table in the same change that adds, removes or changes a producer's recovery route.


## 2. Proof construction and transport

### HMAC format

Implementation: [`packages/shared-config/trusted-url.js`](../../packages/shared-config/trusted-url.js), re-exported by [`packages/shared-config/index.js`](../../packages/shared-config/index.js).

`signModuleDispatchHeader({ moduleKey, moduleGuid, idempotencyKey, secret })`:

1. Trims the module key and lowercases it.
2. Trims the module GUID and idempotency key.
3. Computes HMAC-SHA256 over the UTF-8 message `v1|<canonical-lowercase-module-key>|<module-guid>|<idempotency-key>`.
4. Returns `v1.<lowercase-hex-digest>`.

`verifyModuleDispatchHeader(header, inputs)` rejects a value without the `v1.` prefix, recomputes the expected proof from the independently resolved request inputs, checks equal byte lengths, and compares with `crypto.timingSafeEqual`.

The proof binds the producer key, GUID (including the empty string when no GUID is used), and immutable idempotency key. It does **not** bind the event payload, actor, entity, ledger, event type, or request ID. Those values are independently validated by the Books request and domain pipeline. The event namespace check binds the event type to the canonical producer after HMAC verification; idempotency and payload-hash checks protect replay consistency.

The same limitation applies to the initiating action timestamp and source-action/source-record/source-audit references required by the canonical provenance contract: this HMAC does not protect them. They must be carried in the versioned, receiver-verifiable security context and linked to durable source, inbox and journal identifiers under #1102/#1103/#1104. Do not treat `X-Request-Id` or `X-Trace-Id` as substitutes for those durable references; trace IDs remain diagnostic only.

### Secret configuration and process boundaries

The signer/verifier selects its key in this order:

1. Explicit `secret` argument (used for controlled tests/injection).
2. `ENTRY_INTERNAL_DISPATCH_SECRET`.
3. In non-production/test only: an isolated process-local random 32-byte secret generated when that process starts.

**Deployment requirement (implemented #1132):** production requires a distinct high-entropy 32+ character `ENTRY_INTERNAL_DISPATCH_SECRET`; missing, short, source-known or identity-shared material fails startup via `assertProductionSecretProvisioning()` (ADR-0028). Every independently running dispatcher/verifier that must interoperate uses the same provisioned dispatch key. `ENTRY_IDENTITY_SECRET` is a separate key domain and never falls back as the dispatch key. Configure secrets only through the private runtime environment/deployment secret mechanism, never source control, URLs, client-writable module settings, logs or trace attributes. Rotation is a coordinated restart because this implementation has one active key and no key-id/overlap protocol (tracked under #1104). The single-host alpha installer generates a missing dispatch secret once and preserves existing values without printing them.

The implementation uses one shared internal dispatch secret across first-party dispatchers, not a unique HMAC key per module. The canonical module key and namespace checks constrain asserted producer identity, but code that can access the shared secret can calculate a proof for another module key. Treat first-party server processes and secret distribution as part of the trusted computing base.

### Request fields: distinct responsibilities

| Field | Origin / validation | What it establishes |
|---|---|---|
| `Authorization` or session `Cookie` | Normal Books authentication middleware | Identity of the initiating user/service principal. Required independently of the module proof. |
| `X-Entry-Module-Auth` | Generated by the server-side dispatcher; verified by Books | HMAC possession proof for the canonical module key, module GUID and idempotency key. |
| `X-Module-Guid` | Dispatcher transport metadata; Books uses it as the GUID input to HMAC verification | Module-instance identity value bound into the proof; not a secret or proof by itself. |
| `Idempotency-Key` | Immutable outbox event key; sent as request header | Deduplication identity and one of the HMAC inputs. |
| `X-Entity-Id`, `X-Ledger-Id` | Explicit event/dispatcher context | Target scope, independently resolved and authorised for the initiating principal by Books. |
| `X-Request-Id`, `X-Trace-Id` | Request/trace correlation | Diagnostics only; neither grants authority nor changes accounting decisions. |
| `initiatedAt`, `sourceActionRef`, `sourceRecordRef`, `sourceAuditRef` | Required target fields in the canonical security/provenance context defined by #1102/#1104; source values are created by the owning module and validated at the receiver. | Original business-action time and stable source action/record/audit references. These are not currently bound by the dispatch HMAC. |
| `sourceSystem`, `eventType` | Event body | Claims that Books checks against canonical module identity and the event namespace. They are not trusted merely because they are present. |

The Books controller resolves the GUID from `X-Module-Guid` first, then `body.sourceModuleGuid`. The dispatchers send the same `moduleGuid` in both places when one is present and sign that value. **The GUID is not itself proof of producer authority.** Stock HTTP dispatch routes (`POST /stock/api/v1/inventory-outbox/dispatch` and `POST /stock/api/v1/outbox/dispatch`) resolve `moduleGuid` strictly from server-owned tenant module configuration and reject mismatched caller-supplied `X-Module-Guid` or `body.moduleGuid` values fail-closed with `403 STOCK_MODULE_GUID_SPOOFING_REJECTED` (#1106). Loans HTTP dispatch routes still accept a request-supplied GUID and remain tracked separately (#248); Books binds that supplied value into the HMAC and separately enforces GUID ownership through control-account ownership rules where applicable. Do not treat a caller-supplied GUID as trusted configuration or use it as a substitute for the HMAC. A missing GUID is represented by the empty string in the HMAC inputs; single-database deployments may legitimately have no module GUID.

### Catalog producer identity enforcement (#1303)

The six Books producer routes for Assets, Investments, Projects, Payables, Receivables and Treasury resolve their producer GUID through `src/models/shared/producer-module-identity.js`.

- The deployment-mode decision is supplied by the application factory from its trusted `isMultiDb` configuration. Request fields never select single-database versus Catalog mode.
- Single-database mode preserves the documented empty producer GUID. A non-empty caller-supplied `X-Module-Guid`, `body.moduleGuid` or `body.sourceModuleGuid` is rejected rather than used.
- Catalog mode requires the authenticated request's `req.system.erpGuid` to match the trusted `req.identityContext.tenantErpGuid`.
- The resolver requires exactly one `req.system.modules` row for the canonical module type, requires its `erpGuid` to match the authenticated tenant, requires `status = active`, and validates a UUID-form module GUID.
- Assets, Investments, Projects, Payables, Receivables and Treasury pass the resolved value to their service dispatcher. The shared dispatcher binds it into `X-Module-Guid`, `body.sourceModuleGuid`, the v1 HMAC and the v2 envelope.
- The Books receiver independently resolves the producer registration from its own authenticated Catalog tenant and rejects an empty, missing or mismatched GUID for these six producer namespaces before processing the event. In single-database mode it accepts only the documented empty GUID.
- Treasury provider-remittance delivery to Leasing uses the same resolver and binds the server-derived module GUID into `X-Module-Guid` and the purpose-specific HMAC. The Leasing receiver independently checks the registered Treasury module GUID.
- A caller-provided GUID is never an identity source. If a supplied header/body GUID is present, it must match the server-resolved identity exactly (case-insensitive UUID comparison).

The resolver deliberately does not turn a module registration into posting authority. The HMAC, initiating-principal authentication and provenance, producer namespace ownership, producer-to-recipient grants, entity/ledger checks, posting rules, idempotency and journal invariants remain separate mandatory controls. Operation-specific human dispatch capability checks are implemented separately by #1108 below.

### Books outbox dispatch authority mapping (#1108)

The mounted Books outbox dispatch routes require authentication, an explicit dedicated outbox release subrole, a valid positive-integer ledger context, and the server-resolved producer identity described above. Business approval/operator capabilities do not authorise dispatching another module's outbox.

| Module | Mounted route | Producer `sourceSystem` | Required capability / subrole | Business capabilities that do NOT authorise dispatch |
|---|---|---|---|---|
| Assets | `POST /assets/api/v1/outbox/dispatch` | `entry.assets` | `assets:outbox:release` / `assets:outbox:releaser` | `assets:asset:approve`, asset creation/disposal |
| Investments | `POST /investments/api/v1/outbox/dispatch` | `entry.investments` | `investments:outbox:release` / `investments:outbox:releaser` | `investments:trade:approve`, trade recording |
| Projects | `POST /projects/api/v1/outbox/dispatch` | `entry.projects` | `projects:outbox:release` / `projects:outbox:releaser` | `projects:entry:approve`, project cost entry |
| Payables | `POST /payables/api/v1/outbox/dispatch` | `entry.books.ap` | `payables:outbox:release` / `payables:outbox:releaser` | `payables:batch:release`, supplier bill approval/recording |
| Receivables | `POST /receivables/api/v1/outbox/dispatch` | `entry.books.ar` | `receivables:outbox:release` / `receivables:outbox:releaser` | `receivables:invoice:approve`, `receivables:receipt:create` |
| Treasury | `POST /treasury/api/v1/outbox/dispatch` | `entry.treasury` | `treasury:outbox:release` / `treasury:outbox:releaser` | `treasury:transfer:release`, bank reconciliation |

Each `*:outbox:release` capability is declared `kind: approve`, `controlRole: releaser`, `backendOnly: true` with no cross-module prerequisite or business SoD inheritance. Each auto-generated `*:outbox:releaser` subrole contains only the module's outbox `lookup`, `read` and `release` capabilities. Outbox inspection (`*:outbox:viewer`) does not authorise release. None of these capabilities grants `books:journal:create`.

**Deny and allow semantics:** Every route fails closed. Missing authentication returns `401`; an authenticated caller lacking the outbox releaser subrole (including a caller holding only the module's business approval capability, or a revoked grant) returns `403 MISSING_SUBROLE`; a missing or invalid ledger scope returns `403` (`OUTBOX_LEDGER_CONTEXT_REQUIRED` for Assets/Investments/Projects, `PAYABLES_LEDGER_CONTEXT_REQUIRED` for Payables, `RECEIVABLES_LEDGER_CONTEXT_REQUIRED` for Receivables). A caller-supplied `X-Module-Guid`, `body.moduleGuid` or `body.sourceModuleGuid` that disagrees with the authoritative identity fails closed with `403 PRODUCER_MODULE_GUID_SPOOFING_REJECTED`. When the module factory is not supplied `requireSubrole`, the route fails closed with `503 <MODULE>_OUTBOX_GUARD_UNAVAILABLE` rather than running unguarded. Rejected requests must not deliver anything to Books.

**Human / system principal decision matrix:**

| Caller / execution context | Dispatch permitted? | Requirements and rationale |
|---|---|---|
| Interactive authenticated operator | Yes, only with explicit outbox release authority | Requires the module's `*:outbox:releaser` subrole, valid ledger scope, active tenant and server-resolved module identity. The initiating `Cookie`/`Authorization` principal is forwarded to Books for independent authentication, scope and attribution. |
| Interactive operator with only business approval/operator role | No | Returns `403 MISSING_SUBROLE`; business approval is a separate duty from releasing/retrying immutable Books events. |
| Administrator in Admin Duty plane | No operational dispatch | Admin Duty never inherits operational capabilities; no `allowAdminDuty` bypass is granted to these routes. |
| Scheduled/background worker or system principal | Not established for these five routes | The reviewed production call sites are human-triggered HTTP dispatch only. Any future scheduled or system dispatch must be explicitly classified, given its own authenticated system principal and explicit service-level authorisation, and must not reuse human route authority implicitly. |
| Direct in-process service call (`dispatch*Outbox`) | Not production route evidence | Service APIs do not take a permission decision; tests and in-process callers must not be treated as an authorised background worker. |
| Replay/retry after a prior dispatch | Yes, under the same outbox releaser authority | The original business-action initiator in provenance is preserved; the later retry/recovery principal is recorded separately and must not replace it. |

### Treasury provider-remittance dispatch authority (#1107)

Treasury's provider-remittance route delivers operational events to Leasing rather than financial events to Books. It has a separate `treasury:remittance:release` capability and `treasury:remittance:releaser` subrole with lookup, read and release actions only. `treasury:outbox:release` does not grant remittance release, and `treasury:remittance:release` does not grant Books outbox release. Both capabilities are backend-only.

| Action | Mounted route | Required authority | Producer proof and scope |
|---|---|---|---|
| Dispatch or retry remittance | `POST /treasury/api/v1/remittance-outbox/dispatch` | `treasury:remittance:releaser`, authorized entity and ledger context | Resolves `entry.treasury` module GUID from server configuration, signs `X-Module-Guid` and `X-Entry-Module-Auth` with the purpose-specific employee-vehicle signature key, and forwards the initiating principal |
| Replay dead-lettered remittance | `POST /treasury/api/v1/remittance-outbox/:id/replay` | `treasury:remittance:releaser`, authorized entity and ledger context | Replays only a dead-lettered row in the active entity and ledger scope |
| Receive remittance at Leasing | `POST /leasing/api/v1/employee-vehicle/provider-remittance-events` | Signed `entry.treasury` proof and matching registered module GUID | Validates the purpose-specific signature, module GUID, idempotency header, entity/ledger headers and envelope; rejects changed payload or scope and returns idempotent replay for duplicate delivery |

The Books dispatch route retains the canonical module HMAC and v2 security envelope. The Leasing route retains its distinct operational signature contract with the server-derived module GUID added. `test/integration/modules/treasury/treasury-outbox-dispatch-authority.test.js` covers both authority matrices and the mounted receiver.

Producer identity, ledger scope and initiating principal remain independent checks at Books. The v1 HMAC binds `moduleKey`, `moduleGuid` and `idempotencyKey`; the v2 `X-Entry-Security-Envelope` additionally binds producer/recipient module, capability, ledger and idempotency identity. The dispatch authority check does not replace these receiver-side controls.

### Payables-to-Treasury hand-off signed transport (#1111)

Payables uses the same v1 module HMAC format for the separate Treasury hand-off delivery boundary. This boundary is not a Books posting and does not create a Books journal.

| Action | Mounted route | Required authority | Producer identity |
|---|---|---|---|
| Create durable hand-off | `POST /payables/api/v1/payment-batches/:id/treasury-handoffs` | `payables:batch:releaser`, authenticated releaser distinct from preparer, authorized ledger | Local Payables record only |
| Dispatch or recover hand-off | `POST /payables/api/v1/treasury-handoffs/dispatch` | `payables:outbox:releaser`, authorized ledger | `entry.books.ap` HMAC, `X-Module-Guid` from Catalog registration, stable idempotency key |
| Receive hand-off | `POST /treasury/api/v1/payables-handoffs` | Valid signed producer proof and forwarded authenticated principal; no foreign Treasury app permission | Rejects wrong module key, bad HMAC, GUID mismatch, digest mismatch and idempotency mismatch |

Treasury resolves the trusted origin from `ENTRY_TREASURY_BASE_URL`, server configuration or the local self-origin. Caller-supplied untrusted URLs fail closed. The HMAC binds producer key, module GUID and idempotency key. Treasury independently validates the payload SHA-256 digest and the envelope idempotency key. The receiver verifies the Payables module GUID against the trusted Catalog registration in Catalog mode. Single-database mode accepts the empty GUID only after HMAC verification. `test/integration/cross-module/payables-treasury-production-handoff.test.js` provides the mounted evidence.

### Reserved headers

`dispatchSharedOutbox` rejects supplemental `authHeaders` that attempt to set or override reserved delivery headers (case-insensitive), including `Idempotency-Key`, `X-Request-Id`, `X-Trace-Id`, `X-Entity-Id`, `X-Ledger-Id`, `X-Entry-Module-Auth`, `X-Module-Guid`, `Content-Type`, and `X-Requested-With`. The shared dispatcher constructs these values itself. Payroll and Loan now use the shared dispatcher, which owns reserved transport headers. Their production call sites pass only the initiating `Cookie` and/or `Authorization` as supplemental headers; `X-Requested-With` is constructed by the Books adapter. Leasing remains on its standalone transitional dispatcher and must retain its explicit header whitelist until its migration is complete.

## 3. Books verification and capability propagation

The enforcement path is deliberately narrow and layered:

1. **HTTP boundary — [`src/controllers/ledger-events.js`](../../src/controllers/ledger-events.js).** Normal authentication and request context establish the initiating principal and tenant/ledger scope. The controller obtains the source key, event type, idempotency key and source module GUID; verifies `X-Entry-Module-Auth`; resolves the event namespace owner; and canonicalises the source with `resolveCanonicalModuleId(sourceSystem, { allowExternal: false })`. The request is considered a trusted module event only when the HMAC is valid, the event has a privileged namespace owner, and the canonical source equals that owner. The controller passes the boolean verification result and resolved event context to the domain service; it never accepts a caller-provided `callerOptions.trustedModuleProducer`.
2. **Namespace and payload enforcement — [`src/models/accounting/ledger-events.js`](../../src/models/accounting/ledger-events.js).** `assertTrustedEventProducer` requires verified producer context for privileged namespaces and independently checks that the canonical source owns the event prefix. `assertNoArbitraryEventLines` rejects caller-supplied `journalLines`, `postingLines`, `glLines`, `debits` and `credits`. The service resolves Books posting rules and validates the event and accounting data before journal creation.
3. **Capability creation — same ledger-events service.** Immediately before calling `ledger.createJournalEntry`, the service sets `callerOptions.trustedModuleProducer` to true only if the HMAC was verified, the event has a namespace owner, and the canonical source equals that owner. This is a server-created in-process boolean, not an HTTP field or user permission.
4. **Narrow consumption — [`src/models/ledger/ledger.js`](../../src/models/ledger/ledger.js).** `createJournalEntry` permits the actor to lack `journal.create` only when this internal option is exactly `true`. Otherwise the ordinary permission check remains. This option bypasses only that one permission check for this controlled call; it does not confer a reusable capability to the actor or allow general journal operations.

The capability must remain private to the Books domain call chain. Do not add it to request bodies, public service APIs, general-purpose actor objects, module context tokens, or caller-controlled options. Any new caller that can set this option would expand the trusted computing base and must be treated as a security-sensitive design change.

### Controls that remain mandatory

Trusted producer status does not bypass:

- Books authentication of the initiating principal.
- Entity and ledger scope resolution/authorisation for that principal.
- Canonical module identity resolution and event namespace ownership.
- Rejection of arbitrary debit/credit journal lines.
- Posting-rule lookup and supported event/version validation.
- Payload validation, tax treatment/tax metadata rules and exact integer-cent accounting.
- Control-account ownership and module GUID ownership checks.
- Fiscal-period locks and other posting constraints.
- Idempotency, payload-hash conflict detection and atomic inbox/journal persistence.
- Balanced double-entry journal invariants.
- Actor, module, request and audit attribution.

Unsigned, invalid, or cross-namespace privileged events fail closed with `403 UNTRUSTED_EVENT_PRODUCER`. A trusted producer with a missing posting rule or a control-account/period violation is still rejected; the shared outbox classifies permanent contract/accounting rejections for dead-letter handling.

## 4. Canonical namespace and producer inventory

The namespace ownership map is defined in `TRUSTED_EVENT_PRODUCER_NAMESPACES` in [`src/models/accounting/ledger-events.js`](../../src/models/accounting/ledger-events.js). Canonical IDs and aliases are defined in [`src/models/shared/module-registry.js`](../../src/models/shared/module-registry.js). The table below records the production dispatcher call sites found in the repository and distinguishes namespace reservations from active dispatch implementations.

| Canonical producer | Privileged event prefixes | Production dispatcher / outbox | Dispatch implementation |
|---|---|---|---|
| `entry.books.ar` | `receivables.`, `RECEIVABLES_`, `AR_` | `apps/receivables/service.js`, `ar_events_outbox`, `dispatchReceivablesOutbox`; invoked by `apps/receivables/app.js` | Shared `dispatchSharedOutbox` |
| `entry.books.ap` | `payables.`, `PAYABLES_` | `apps/payables/service.js`, `payables_events_outbox`, `dispatchPayablesOutbox`; invoked by `apps/payables/app.js` | Shared `dispatchSharedOutbox` |
| `entry.lease` | `lease.`, `LEASE_` | `apps/leasing/outbox-dispatcher.js`, `outbox_events`, `dispatchLeasingOutbox`; invoked by `apps/leasing/app.js` | Shared lifecycle + Books adapter |
| `entry.loan` | `loan.`, `LOAN_` | `apps/loans/outbox-dispatcher.js`, `loan_events_outbox`, `dispatchLoanOutbox`; invoked by `apps/loans/app.js` | Shared lifecycle + Books adapter |
| `entry.treasury` | `treasury.`, `TREASURY_` | Five Books cash events use `apps/treasury/outbox-dispatcher.js`, `treasury_events_outbox` and `dispatchTreasuryOutbox`. AP_PAYMENT_SETTLED and AP_PAYMENT_RETURNED are service-level direct `booksEventPoster` callbacks, not outbox rows and not mounted production routes. Operational remittance uses `apps/treasury/remittance-outbox-dispatcher.js`, `treasury_remittance_outbox` and `dispatchTreasuryRemittanceOutbox`; both dispatchers are invoked by `apps/treasury/app.js`. | Shared `dispatchSharedOutbox` for Books events with a separate signed Leasing operational adapter |
| `entry.stock` | `stock.`, `STOCK_` | Core perpetual inventory: `apps/stock/app.js` → `dispatchInventoryOutbox()` → `dispatchStockInventoryOutbox()` over `stock_inventory_outbox`; consumables: `POST /api/v1/outbox/dispatch` → `dispatchSharedOutbox()` over `stock_outbox`. The combined route dispatches both; `/api/v1/inventory-outbox/dispatch` dispatches core inventory only. | Shared `dispatchSharedOutbox` with distinct core-inventory event allowlist and separate consumables outbox. `STOCK_INVENTORY_COST_REVALUED` remains excluded by default. |
| `entry.pay` | `payroll.`, `PAYROLL_` | `apps/payroll/acknowledgement-dispatcher.js`, `payroll_acknowledgement_outbox`, `dispatchPayrollAcknowledgementOutbox`; invoked by `apps/payroll/app.js` | Shared lifecycle + signed Leasing operational adapter (not Books) |
| `entry.projects` | `project.`, `PROJECT_` | `apps/projects/service.js`, `project_events_outbox`, `dispatchProjectsOutbox`; invoked by `apps/projects/app.js` | Shared `dispatchSharedOutbox` |
| `entry.investments` | `investment.`, `INVESTMENT_` | `apps/investments/service.js`, `investment_events_outbox`, `dispatchInvestmentsOutbox`; invoked by `apps/investments/app.js` | Shared `dispatchSharedOutbox` |
| `entry.assets` | `asset.`, `ASSET_` | `apps/assets/service.js`, `asset_events_outbox`, `dispatchAssetsOutbox`; invoked by `apps/assets/app.js` | Shared `dispatchSharedOutbox` |

The namespace map also contains `entry.books` prefixes (`operational.`, `books.`, `BOOKS_`), but `resolveEventNamespaceOwner` deliberately skips `entry.books`; these are not privileged first-party module producer namespaces under this HMAC exception. Ordinary Books/manual events continue through their normal permission path.

### Canonical IDs and aliases

The source string used by a dispatcher should be its canonical ID from the table above. Books resolves known aliases through the module registry before comparing the source with the namespace owner. Relevant legacy aliases include:

- `entry.books.ar`: `entry.receivables`, `Entry.Receivables`, `ar`, `receivables`.
- `entry.books.ap`: `entry.payables`, `Entry.Payables`, `ap`, `payables`.
- `entry.lease`: `entry.leasing`, `erp.lease`, `erp.leasing`, `Entry.Lease`, `leases`, `leasing`, `lease`.
- `entry.loan`: `entry.loans`, `erp.loan`, `erp.loans`, `Entry.Loan`, `loans`, `loan`.
- `entry.treasury`: `erp.treasury`, `Entry.Treasury`, `treasury`, `banking`.
- `entry.stock`: `entry.inventory`, `erp.stock`, `erp.inventory`, `Entry.Stock`, `Entry.Inventory`, `stock`, `inventory`.
- `entry.pay`: `entry.payroll`, `erp.pay`, `erp.payroll`, `Entry.Pay`, `Entry.Payroll`, `payroll`, `pay`.
- `entry.projects`: `erp.projects`, `Entry.Projects`, `projects`.
- `entry.investments`: `erp.investments`, `Entry.Investments`, `investments`.
- `entry.assets`: `erp.assets`, `Entry.Assets`, `assets`, `fixed_assets`.

Aliases are resolved case-insensitively by the module registry. Unknown, ambiguous and external identifiers do not resolve as first-party module IDs when `allowExternal: false`.

## 5. Code and test reference map

| Concern | Implementation / tests |
|---|---|
| HMAC signer and verifier | `packages/shared-config/trusted-url.js`; re-exported from `packages/shared-config/index.js` |
| Shared signing and reserved-header protection | `packages/shared-outbox/index.js`; `test/shared-outbox-and-stock-dispatch.test.js` |
| Shared Leasing Books delivery | `apps/leasing/outbox-dispatcher.js`; `test/integration/modules/leasing/outbox-recovery.test.js`; `test/integration/cross-module/master-plan-unification.test.js` |
| HTTP verification, actor authentication and scope | `src/controllers/ledger-events.js`; `test/ledger-event-idempotency-tracing.test.js`; `test/command-vs-event-boundary.test.js` |
| Namespace ownership, arbitrary-line rejection and internal capability propagation | `src/models/accounting/ledger-events.js`; `test/command-vs-event-boundary.test.js`; `test/receivables-ledger-events.test.js` |
| Narrow journal permission gate | `src/models/ledger/ledger.js`; `test/control-account-enforcement.test.js`; `test/posting-rules-engine.test.js` |
| Control-account owner/GUID enforcement and cross-module settlement | `src/models/ledger/control-accounts.js`; `test/control-account-enforcement.test.js`; `test/posting-rules-engine.test.js` |
| Canonical module IDs and alias resolution | `src/models/shared/module-registry.js`; `test/module-registry.test.js` |
| Module GUID ownership enforcement | `src/models/ledger/control-accounts.js`; `test/control-account-enforcement.test.js`; `test/posting-rules-engine.test.js` |
| Dispatch API callers and initiating-header forwarding | `apps/stock/app.js`, `apps/loans/app.js`, `apps/leasing/app.js`, `apps/treasury/app.js`, `apps/assets/app.js`, `apps/projects/app.js`, `apps/payables/app.js`, `apps/investments/app.js`, `apps/receivables/app.js` |
| Books outbox dispatch authority mapping | `src/models/auth/permission-graph.js` (`*:outbox:release`), `src/models/auth/subrole-registry.js` (`*:outbox:releaser`), `src/models/shared/producer-module-identity.js`; mounted route suites `test/integration/modules/{assets,investments,projects,payables,receivables}/*-outbox-dispatch-authority.test.js`; shared conformance `test/integration/cross-module/books-outbox-dispatch-authority-conformance.test.js` |

The test suite exercises signed module events, missing/invalid proof, cross-namespace producer attempts, idempotency binding, GUID-bound producer events, control-account owner mismatch, shared dispatcher header generation, reserved-header override rejection, and the ordinary `journal.create` permission path. When changing this mechanism, verify that the tests continue to cover both the trusted path and the negative cases. In particular, retain explicit regression coverage that an authenticated actor with no `journal.create` can post only through a verified, namespace-matched module event—not through direct journal or manual event submission.

## 6. Change and review checklist

Any PR that adds a first-party module producer, changes a namespace prefix or alias, adds or replaces a dispatcher, changes the HMAC format/key source, or changes the internal capability must:

- Update the namespace/dispatcher inventory in this document.
- Update `TRUSTED_EVENT_PRODUCER_NAMESPACES` and/or the canonical module registry as appropriate; do not create a second alias map.
- Use the destination-neutral shared delivery lifecycle with the appropriate explicit adapter. A standalone delivery loop is transitional and requires a documented exception and removal plan.
- Preserve the initiating actor's authentication, entity/ledger scope and attribution.
- Preserve all Books posting, tax, control-account, period, idempotency and balancing controls.
- Add positive and negative contract tests, including proof failure and cross-namespace rejection.
- Cross-check [the boundary specification](commands-vs-trusted-events-boundary.md), [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [the API reference](../api/books-v1.md), [the outbox guide](../../devdocs/architecture/transactional-outbox-guide.md), and [SECURITY.md](../../SECURITY.md) for consistency.

Do not describe this mechanism as a general permission bypass. The only intended exception is the in-process `trustedModuleProducer` flag set by the verified Books ledger-event service and consumed by `createJournalEntry`.


## Canonical Books acknowledgement identity (Issue #491)

Every trusted module dispatcher that posts to `POST /api/v1/ledger-events` must validate and retain both identifiers returned by Books:

- `eventId`: the authoritative Books ledger-event inbox ID;
- `journalEntryId`: the journal entry created by that event.

Both must be positive safe integers. A successful HTTP status without either value is an invalid/unknown acknowledgement and must not transition the producer event to `posted`. The source module's outbox row ID is a separate identity. Persist the Books event ID in `ledger_event_id` and the journal ID in `journal_entry_id`; expose both in recovery and audit diagnostics. Retries must retain the original idempotency key so Books returns the original pair after a lost response.

This applies to the shared dispatcher and its Books adapter. Payroll's operational acknowledgement adapter validates its own Leasing event identity and does not require Books IDs. Loans and Leasing use the shared Books adapter, which validates and persists both identifiers. The Books acknowledgement contract is specific to the Books adapter; it is not a universal outbox acknowledgement schema. The destination-neutral shared lifecycle and adapter boundary are tracked by [#558](https://github.com/chrissherlock/entry/issues/558). Operational acknowledgement producers must use an explicit operational adapter contract and must not be routed to Books or required to return Books identifiers. The canonical Books contract and producer/adoption inventory must be updated whenever another first-party financial producer or recovery endpoint is added.


### Recovery API inventory

The following first-party module outbox APIs expose the three identities separately: source outbox row ID, Books ledger-event ID, and Books journal-entry ID.

| Module | Recovery endpoint | Notes |
|---|---|---|
| Leasing | `GET /api/v1/outbox`, `GET /api/v1/outbox/recovery` | Merged in PRs #490 and #495; dispatcher persists Books `eventId`, and recovery reconciliation includes `ledgerEventId` and `journalEntryId`. |
| Loan | `GET /api/v1/outbox` | Merged in PR #496; standalone dispatcher persists the Books acknowledgement pair. |
| Receivables | `GET /api/v1/outbox` | Merged in PR #494; additive schema migration persists `ledger_event_id`. |
| Treasury | `GET /api/v1/outbox` | Recovery projection merged in PR #496. |
| Payables | `GET /api/v1/outbox`, `GET /api/v1/treasury-handoffs` | Books recovery projection merged in PR #496. The Treasury hand-off list exposes ledger-scoped hand-off state, attempts, `treasuryPaymentId` and last error (#1111). |
| Assets | `GET /api/v1/outbox` | Recovery projection merged in PR #496. |
| Projects | `GET /api/v1/outbox` | Recovery projection merged in PR #496. |
| Stock | `GET /api/v1/outbox`, `POST /api/v1/outbox/dispatch`, `POST /api/v1/inventory-outbox/:id/replay`, `GET /api/v1/inventory-outbox/:id/replays`, `POST /api/v1/inventory-movements/:id/reverse`, `POST /api/v1/inventory-outbox/dispatch` | Core perpetual inventory uses ledger-scoped `stock_inventory_outbox` rows with Books acknowledgement IDs and append-only, principal-attributed dead-letter replay history. Posted-movement compensation uses a new signed `STOCK_INVENTORY_MOVEMENT_REVERSED` event; Books permits the internal reversal only after exact original event/journal and same Stock module-instance validation. Consumables remain on the separate `stock_outbox` contract. |

The recovery projection field names are `sourceOutboxId`, `ledgerEventId`, and `journalEntryId`. `sourceOutboxId` identifies the module-owned outbox row; `ledgerEventId` maps to Books' response field `eventId` and identifies the Books inbox row; `journalEntryId` maps to Books' response field `journalEntryId`. These are never interchangeable. Before Books acknowledges an event, both Books identifiers are `null`; they are not fabricated from the source outbox ID. The `ledgerEventId` and `journalEntryId` values must be persisted together with the source's posted transition in one local transaction.

## Initiating-Principal Provenance Contract (Issue #1102)

Every trusted cross-module ledger event and privileged platform-to-Books mutation MUST preserve three independent identities:

1. **Initiating principal (`initiatingActorId`, `initiatingActorType`, `initiatingActorLabel`, `initiatedAt`):** the authenticated human, `catalog_admin`, `integration`, `service_account`, `platform_service`, or explicit `system` principal that originated the business action. Never inferred from a later dispatcher session.
2. **Technical producer (`sourceSystem`, `X-Module-Guid`):** the authenticated first-party module dispatcher verified by `X-Entry-Module-Auth` (`v1.<hmac>`).
3. **Posting authority (`entry.books.trusted_ledger_event` / `entry.books.migration_apply`):** the narrow internal Books capability that authorised journal or migration creation.

### Atomic capture & wire authentication (`v2.`)

- Satellite modules capture the authenticated server-side principal (`req.user` or an explicit `system:*` principal for scheduled jobs) and bind it atomically in the same local transaction as the business write via `attachOutboxProvenance()` (`packages/shared-outbox/index.js`) into the write-once `initiating_provenance_json` column.
- `createBooksOutboxAdapter()` signs `X-Entry-Provenance-Auth: v2.<hmac>` via `signModuleProvenanceHeader()` (`packages/shared-config/trusted-url.js`), binding `moduleKey | moduleGuid | idempotencyKey | sha256(canonicalProvenance)`.
- `src/controllers/ledger-events.js` fails closed with HTTP `403 UNTRUSTED_PROVENANCE_ENVELOPE` whenever a provenance envelope or `X-Entry-Provenance-Auth` header is unsigned, malformed, or tampered.
- `src/models/accounting/ledger-events.js` includes `provenanceDigest` in the idempotency payload hash (`409 IDEMPOTENCY_KEY_PAYLOAD_CONFLICT` on replay with altered provenance) and persists distinct `initiating_actor_*`, `initiated_at`, `source_*_ref`, `dispatcher_actor_id`, `provenance_verified`, and `provenance_digest` columns on `ledger_events_inbox`.
- Bidirectional journal-to-source and source-to-journal lookup is served by `GET /api/v1/ledger-events/provenance` (authenticated, `ledger.view`).
- Correction/reversal events retain their own initiating principal and link to the superseded event via `parentEventRef` without overwriting the original event's provenance.
- Catalog Admin → Books change-package promotion records `provenance` (`initiatingActorType: 'catalog_admin'`, `initiatingActorId`, `catalogRequestId`, `promotionCorrelationId`) in both Books `audit_logs.details_json` and Catalog `promotion_history.diff_summary_json` so repeated promotions of the same package have a unique cross-store correlation key.

