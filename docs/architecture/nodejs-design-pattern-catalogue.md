# Node.js Design Pattern Catalogue and Architecture Conformance Review

**Baseline:** `main` at `4b5bfd59da0b6b3ea2d80c4d924bfa223350a79c`  
**Scope:** Node.js application structure, module composition, service/persistence boundaries, shared runtime packages, cross-module delivery, security middleware, event contracts and workflow lifecycle patterns.  
**Method:** source-based review; not a runtime performance or security certification.

## 1. Executive assessment

Entry is best described as a **modular monolith with layered application services and selective ports-and-adapters**. The ERP modules execute in one Node.js process and are composed by a central Express application, while retaining module-specific application factories, services, schemas and persistence boundaries.

It is not a microservices system, nor is it uniformly hexagonal or full Domain-Driven Design.

The strongest architectural feature is the Books boundary: operational modules publish business facts; Books independently validates producer identity, schema, provenance and scope, then derives accounting treatment under Books-owned rules. The main architectural weakness is inconsistency in boundary implementation: some integrations use shared outbox primitives, others have dedicated delivery lifecycles; some reusable contracts live in neutral packages, while others remain under core `src/` and are imported by satellites.

## 2. System shape and dependency map

### 2.1 Runtime shape

`src/app.js::createApp()` is the composition root. It creates the Express application, installs platform middleware, constructs module applications and mounts their routers. Module factories receive dependencies explicitly.

This is a **single-process modular monolith** with multiple persistence boundaries. Module ownership does not imply independent deployment or process isolation.

### 2.2 High-level dependency map

```mermaid
flowchart TB
  Host["Node.js process / Express host"]
  Root["src/app.js - Composition root"]
  Core["Core platform - auth, permissions, tenant context, diagnostics"]
  Shared["Neutral shared packages - shared-runtime, shared-config, shared-identity, shared-outbox"]
  Books["Entry.Books - ledger, posting rules, event receiver"]
  Mods["Business module applications"]
  Treasury["Entry.Treasury"]
  Payables["Entry.Payables"]
  Assets["Entry.Assets"]
  Projects["Entry.Projects"]
  Other["Other modules"]

  Host --> Root
  Root --> Core
  Root --> Mods
  Root --> Books
  Mods --> Shared
  Books --> Shared
  Payables --> Treasury
  Mods -->|"business facts / published contracts"| Books
  Treasury -->|"authorised hand-offs / events"| Books
  Mods --- Assets
  Mods --- Projects
  Mods --- Other
```

Conceptual only: it does not imply every module calls every other module. The canonical interaction catalogue is the authority for individual business edges.

### 2.3 Dependency-direction concern

Satellite applications import reusable implementation from core `src/models/shared/`, including `producer-module-identity.js`, `module-audit-adapter.js`, and event schema/validation contracts. Examples include `apps/assets/app.js`, `apps/investments/app.js`, and `apps/projects/app.js`.

The shared behaviour should have one authoritative implementation, but locating neutral contracts under core `src/` creates a dependency-direction smell: satellites depend on the host/core implementation layer. Move genuinely neutral contracts to shared packages, or inject host-owned capabilities through narrow factory interfaces. Do not duplicate registries or validators merely to remove imports.

## 3. Design pattern catalogue

### 3.1 Modular Monolith — strongly present

**Evidence:** `src/app.js::createApp()` imports and mounts distinct module factories (Treasury, Payables, Assets, Projects, Payroll, Receivables, Stock, Investments, Leasing and others).

**Assessment:** distinct module code and persistence boundaries share one process and deployment. This provides operational simplicity, but module boundaries still depend on disciplined imports, data ownership and authorised interactions.

### 3.2 Composition Root + Factory + Manual Dependency Injection — strongly present

**Evidence:** `src/app.js` constructs the application and passes dependencies to factories such as `createAssetsApp({...})`, `createInvestmentsApp({...})`, `createTreasuryApp({...})`; services use constructors such as `createTreasuryService(db)`.

The composition root selects implementations; factories encapsulate construction; explicit injection makes test substitution possible and limits hidden global coupling. Main risk: oversized dependency bags where narrow capability interfaces would better preserve module autonomy.

### 3.3 Layered Architecture + Service Layer + Transaction Script — strongly present

Typical flow: Express route/controller → middleware/authorisation → module service → prepared SQLite statements/transaction → response mapping.

Services encapsulate business operations and transaction boundaries, but often issue SQL directly rather than delegating to repositories or aggregates. This is an application-centred layered architecture, not a repository-heavy design. Avoid introducing repositories mechanically.

### 3.4 Ports and Adapters / Hexagonal Architecture — selectively present

**Evidence:** `packages/shared-outbox/index.js` accepts injected delivery, persistence and fetch dependencies. Payables-to-Treasury has a production HTTP adapter and mounted receiver path delivered by [PR #1316](https://github.com/chrissherlock/entry/pull/1316), while tests can substitute a delivery function.

This is a genuine adapter seam, but not a system-wide architecture: many services depend directly on SQLite and Express concerns. Entry should be described as selectively hexagonal, not fully hexagonal.

### 3.5 Transactional Outbox + At-Least-Once Delivery + Idempotent Consumer — strongly present, with local variation

**Evidence:** `packages/shared-outbox/index.js` provides event validation, provenance attachment, lease support, delivery adapters, retry/recovery and Books acknowledgement handling. Producer operations persist business state and outbox rows transactionally; receivers use contract validation and idempotency to protect business effects.

An outbox does not provide exactly-once network delivery. The intended model is durable at-least-once delivery plus receiver-side idempotency and explicit acknowledgement.

Payables-to-Treasury has a dedicated durable hand-off lifecycle in `apps/payables/service.js`, with production wiring in PR #1316. It is a distinct business hand-off, not simply another Books event. Its concurrency, claim/lease, stalled-request, retry and acknowledgement guarantees should nevertheless be compared with shared-outbox guarantees.

### 3.6 Registry-Driven Architecture — strongly present, with different authority levels

Examples:
- `CANONICAL_MODULE_REGISTRY` — canonical module identity/catalogue;
- `CAPABILITY_REGISTRY` and `SUBROLE_REGISTRY` — permission and role metadata;
- `BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY` — exact event-name/version schema registration;
- `INTERACTION_CONTRACT_REGISTRY` — interaction inventory and conformance metadata;
- control-account role registries — accounting role mapping.

A registry is not automatically runtime enforcement. The Books event-schema registry is used by receiver validation to select an exact active event/version contract. Other catalogues may primarily support discovery, UI projection, inventory or documentation conformance. Each registry should identify owner, mutability, enforcement point and fail-closed behaviour.

### 3.7 Middleware Pipeline / Chain of Responsibility — strongly present

Express middleware composes authentication, tenant binding, module access, capability/subrole checks, ledger scope, tracing, idempotency, security headers and audit controls. Ordering matters: trusted identity and tenant context must be established before permission decisions; producer authentication alone is not receiver authorisation.

### 3.8 State Machine / Guarded State Transitions — present

Payment batches, hand-offs, posting lifecycles and other workflows use explicit statuses and guarded transitions. Conditional SQL updates and transactions prevent invalid transitions and duplicate state changes. Complex workflows should document state graphs and transition authority rather than relying on undocumented status strings.

### 3.9 Anti-Corruption Layer / Business-Fact Integration — strongly present at Books boundary

Operational modules publish business facts (for example, asset impairment, project cost or payment hand-off). Books validates producer, schema, provenance, scope and idempotency, then derives accounting treatment under Books-owned rules. Producers must not prescribe arbitrary journal lines or depend on Books' internal posting implementation.

### 3.10 AsyncLocalStorage / Ambient Execution Context — strongly present

`src/middleware/request-tracing.js` uses Node's `AsyncLocalStorage` to propagate trace/span context through asynchronous work. The tracing bridge lets shared runtime and dispatch code record correlated events without threading trace objects through every function.

This is infrastructure context, not a substitute for explicit business identity. Security-sensitive actor, tenant and authority values must remain server-resolved and validated.

### 3.11 Versioned Migration / Expand-and-Verify — present

Database migrations are versioned and include checksums and recovery safeguards. Migration ownership should remain with the database-owning module; shared migration infrastructure should not depend on Books internals.

### 3.12 Typed Domain Errors — present, not fully uniform

Module-specific error types carry status/code semantics and are translated at HTTP boundaries through shared normalisation. Continue converging on stable machine-readable codes while retaining module ownership and avoiding a shared catch-all domain error type.

## 4. Patterns that should not be claimed

| Pattern | Assessment | Reason |
|---|---|---|
| Repository / ORM architecture | Not pervasive | Services commonly execute prepared SQL directly. |
| Full Domain-Driven Design | Partial | Module ownership exists, but aggregates/value objects and ubiquitous-language boundaries are not consistently modelled. |
| Event sourcing | Not present | Current state is persisted directly; outbox/audit events are not authoritative event-sourced state. |
| Full CQRS | Partial | Commands and queries are sometimes separated, but no general independent read-model architecture exists. |
| Saga orchestration | Limited / not general | Workflows mainly use durable hand-offs and choreography, not a common saga coordinator. |
| Pure functional architecture | Not present | Business workflows are predominantly imperative and transactional. |
| Microservices | Not present | Modules share a process and deployment. |

## 5. Architecture conformance findings

### F-01 — Shared module contracts have an inverted dependency direction

**Severity:** High architectural debt; not evidence of an immediate exploit.  
**Evidence:** satellite app files import shared identity/audit/schema behaviour from `src/models/shared/`.  
**Risk:** satellite code is coupled to the host/core source tree, complicating independent testing, packaging and possible future deployment separation.  
**Remediation:** inventory satellite-to-core imports; classify each as neutral reusable contract, host-owned capability to inject, or prohibited dependency. Move only neutral contracts to shared packages; inject host-owned services. Preserve one authoritative registry and validator.  
**Related work:** #1136 addresses Books error dependency removal; #1213 addresses cross-module permission decoupling. Compare exact scope before creating implementation children.

### F-02 — Durable delivery guarantees need cross-path conformance tests

**Severity:** High for financial workflow reliability; no confirmed duplicate-payment defect is asserted.  
**Evidence:** shared outbox infrastructure coexists with the dedicated Payables-to-Treasury dispatcher in `apps/payables/service.js` and production adapter/receiver integration from PR #1316.  
**Risk:** custom delivery paths can diverge in concurrent claiming, lease expiry, stalled requests, timeout cancellation, retry scheduling and acknowledgement semantics. Receiver idempotency protects business effects but does not by itself prove sender-side dispatch and audit transitions are race-safe.  
**Remediation:** document guarantees per durable hand-off; test two concurrent dispatchers claiming one row, a never-resolving request, restart after claim, timeout-after-commit, lease expiry and duplicate acknowledgement. Reuse shared primitives only where their semantics fit.  
**Related work:** #1257 owns the broker-independent messaging architecture decision. Reconcile this finding there rather than creating a duplicate architecture issue.

### F-03 — Assets control-account discovery is less deterministic than role-based resolution

**Severity:** Medium; potential configuration ambiguity.  
**Evidence:** Assets accounting lookup in `src/models/accounting/ledger-events.js` uses account metadata/code/name matching to find a control account.  
**Risk:** an ambiguous match may select the first candidate instead of rejecting configuration.  
**Remediation:** define explicit Assets control-account roles and a resolver enforcing exactly one eligible account per role, validating owner/type/control flags and failing closed on zero or multiple matches. Add positive, missing, duplicate and wrong-owner tests. Keep any legacy fallback explicit, temporary and observable.

### F-04 — Books event dispatch is a growing concentration point

**Severity:** Low-to-medium maintainability concern; no immediate defect established.  
**Evidence:** `src/models/accounting/ledger-events.js` owns shared receiver validation, idempotency and posting pipeline while supporting an expanding set of event families.  
**Risk:** event-family rules can make the central module harder to reason about and increase regression coupling.  
**Remediation:** consider extracting event-family handlers behind a Strategy/handler registry while keeping authentication, schema selection, idempotency, transaction control and posting authority central. Do not split solely for file size; require a clear handler contract and contract tests.

### F-05 — Interaction catalogue needs current-source reconciliation

**Severity:** Medium documentation accuracy.  
**Evidence:** reconcile the interaction catalogue against current composition-root imports, mounted routes, injected dependencies, HTTP subledger client and recent module integrations.  
**Risk:** stale in-process dependency statements or incomplete delivery descriptions can mislead future architecture decisions.  
**Remediation:** verify each claimed edge against imports, mounted routes, injected dependencies and integration tests. Distinguish runtime dependencies from one-time migration dependencies, and service-level test adapters from production wiring.  
**Related work:** #1109 established the catalogue; #1041 and #1044 own ongoing cross-module conformance evidence. Do not duplicate completed catalogue design work.

## 6. Recommended order

1. **F-03 Assets role resolver:** bounded module-owned correctness improvement; independently specifiable and testable.
2. **F-01 dependency-direction inventory:** establish the full source dependency graph, then create only non-overlapping children after comparing #1136 and #1213.
3. **F-02 delivery conformance:** coordinate with #1257; use its architecture outcome to decide shared primitives versus business-specific hand-off lifecycle.
4. **F-05 catalogue reconciliation:** reconcile source facts with the existing catalogue and current module contracts under #1041/#1044.
5. **F-04 Books handler extraction:** defer until concrete complexity or change-coupling demonstrates need; no immediate refactor is recommended.

## 7. Review limitations

- This is a source-based review, not a complete static import-graph extraction or exhaustive review of every module file.
- The dependency diagram is conceptual; individual edges must be verified in the canonical interaction catalogue.
- Patterns are not necessarily used by every module.
- No test suite was executed for this documentation review. Existing PR/CI evidence is not a substitute for a fresh architecture-specific conformance suite.
- Findings are architecture observations, not claims of active security incidents or confirmed financial mis-postings.

## 8. Primary source references

- [Application composition root — `src/app.js`](../../src/app.js)
- [Shared outbox — `packages/shared-outbox/index.js`](../../packages/shared-outbox/index.js)
- [Request tracing — `src/middleware/request-tracing.js`](../../src/middleware/request-tracing.js)
- [Books event processing — `src/models/accounting/ledger-events.js`](../../src/models/accounting/ledger-events.js)
- [Books immutable event-schema registry](../../src/models/shared/books-ledger-event-schema-registry.js)
- [Interaction contract registry](../../src/models/shared/interaction-contract-registry.js)
- [Producer module identity](../../src/models/shared/producer-module-identity.js)
- [Payables-to-Treasury production hand-off — PR #1316](https://github.com/chrissherlock/entry/pull/1316)
- [Broker-independent messaging architecture — issue #1257](https://github.com/chrissherlock/entry/issues/1257)
- [Cross-module conformance — issue #1041](https://github.com/chrissherlock/entry/issues/1041)
- [Module isolation, SoD and audit assurance — issue #1044](https://github.com/chrissherlock/entry/issues/1044)
