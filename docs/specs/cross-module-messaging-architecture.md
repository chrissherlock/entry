# Cross-Module Messaging Architecture

- **Status:** Accepted architecture — architecture only; no implementation is authorised by `#1257`
- **Decision:** [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md)
- **Owner:** Entry platform architecture
- **Scope:** Shared transactional `outbox`, asynchronous module delivery, external webhook delivery, receiver boundaries and deployment profiles
- **Prerequisites:** Closed `#1102`, `#1103`, `#1104` and `#1109`
- **Last reviewed:** 2027-01-02

## 1. Executive decision

Entry keeps the transactional `outbox` as the authoritative durable publication record. A broker is not required for current deployments. Broker adoption is a conditional later option for independently deployed services, high fan-out or throughput beyond the accepted SQLite deployment profile. Successful transport delivery never proves accounting correctness or authority.

## 2. Current-state inventory (AC-01)

### 2.1 Source-backed tables and dispatchers

| Module or channel | Durable store | Producer boundary | Dispatcher and transport | Receiver |
|---|---|---|---|---|
| Receivables | `ar_events_outbox` | `apps/receivables/service.js` writes with `attachOutboxProvenance()` | `dispatchReceivablesOutbox()` through `dispatchSharedOutbox()` | Books `POST /api/v1/ledger-events` |
| Payables | `payables_events_outbox`; `payables_capital_purchase_outbox`; `payables_treasury_handoffs` | `apps/payables/service.js` | `dispatchPayablesOutbox()` through shared dispatch; custom capital-purchase and Treasury handoff dispatch | Books, Treasury and Assets APIs |
| Leasing | `outbox_events` | `apps/leasing/service.js`; `enterprise-service.js` | `dispatchLeasingOutbox()` through shared dispatch | Books API |
| Loans | `loan_events_outbox` | `apps/loans/corporate-debt-service.js` and `outbox-dispatcher.js` | `dispatchLoanOutbox()` through shared dispatch | Books API |
| Stock | `stock_inventory_outbox`; `stock_outbox`; `stock_payables_receipt_outbox` | `apps/stock/inventory-service.js`; `consumables.js`; `payables-receipt-bridge.js` | `dispatchStockInventoryOutbox()` and shared dispatch; custom receipt bridge | Books and Payables APIs |
| Payroll | `payroll_acknowledgement_outbox` | `apps/payroll/run-lifecycle-service.js` | `dispatchPayrollAcknowledgementOutbox()` shared dispatch with custom signed adapter; 30-second tenant timer plus route dispatch | Leasing signed receiver |
| Treasury | `treasury_events_outbox`; `treasury_remittance_outbox` | `apps/treasury/service.js` | `dispatchTreasuryOutbox()` and `dispatchTreasuryRemittanceOutbox()` through shared dispatch with custom adapters | Books and Leasing APIs |
| Assets | `asset_events_outbox` | `apps/assets/service.js` | `dispatchAssetsOutbox()` through shared dispatch | Books API |
| Projects | `project_events_outbox` | `apps/projects/service.js` | `dispatchProjectsOutbox()` through shared dispatch | Books API |
| Investments | `investment_events_outbox` | `apps/investments/service.js` | `dispatchInvestmentsOutbox()` through shared dispatch | Books API |
| Books governance audit | `books_governance_audit_outbox` | `src/models/ledger/governance-audit-outbox.js` | `dispatchGovernanceAuditOutbox()` through shared dispatch | Local governance audit adapter |
| External webhook channel | `outbox_events` and delivery tables in `src/models/integrations/outbox.js` | Webhook subscription and domain event routing | `dispatchPendingDeliveries()` with HMAC signature, retry, policy enforcement and dead-letter | External HTTPS subscribers |

### 2.2 Shared delivery mechanics

`packages/shared-outbox/index.js` provides the core lifecycle. It validates producer payloads. It writes immutable initiating-principal provenance and trace context. It claims candidates with a lease token and expiry. It fences every completion write with the claim token. It records attempts at claim time. It applies bounded exponential backoff with jitter. It moves permanent failures and exhausted attempts to `dead_letter`. It validates Books acknowledgements as both positive safe-integer `eventId` and `journalEntryId`. It preserves `posted`, `failed`, `dead_letter` and correction states. It writes structured trace events for start, completion, failure, retry and dead-letter.

`packages/shared-outbox` also exposes `createBooksOutboxAdapter()`. The adapter posts to Books with idempotency, module signature, provenance and trace headers. `src/models/shared/cross-module-security.js` checks producer-to-capability grants and signed envelopes. `src/models/shared/books-ledger-event-schema-registry.js` holds exact versioned event schema registrations. Books receiver checking is in `src/controllers/ledger-events.js` and `src/models/accounting/ledger-events.js`.

### 2.3 Receiver and recovery paths

- Books receives exact event/version pairs. It selects only an active registration. It verifies producer signature, envelope, producer module GUID, tenant, entity and ledger scope. It validates payload and idempotency. It writes an inbox record, journal entry and acknowledgement in one transaction.
- Books `ledger_events_inbox` provides durable receiver-side duplicate protection. Mismatched reuse of a key fails closed.
- Leasing, Treasury and Payables custom receivers verify signed dispatch envelopes or module signatures. They validate tenant and scope before state changes.
- Module recovery routes expose replay and correction where implemented. Shared persistence recovers exhausted claims to `dead_letter` and allows lease-expired rows to be reclaimed safely.
- Operators can inspect outbox rows and dead-letter state through module recovery endpoints. External webhook delivery has dedicated dead-letter inspection and replay.

### 2.4 Capability matrix

| Capability | Status | Evidence or limitation |
|---|---|---|
| Atomic business change plus `outbox` write | Implemented | Module transactions write domain state and outbox row together. |
| At-least-once delivery | Implemented | Shared dispatch plus retry and lease recovery. No exactly-once transport claim. |
| Receiver idempotency | Implemented for Books and signed module receivers | Books inbox and key checks. Custom receiver tests cover replay and conflict. |
| Lease fencing and concurrent claim safety | Implemented | Claim token and expiry checks in shared persistence. |
| Bounded retry, backoff and dead-letter | Implemented | Shared retry policy and module recovery routes. |
| Durable trace and provenance context | Implemented | `#1129` and merged trace persistence work. |
| Producer identity and delegated authority | Implemented | Closed `#1104`, signed envelopes and producer grants. |
| Per-aggregate ordering key | Partial | Module rows carry aggregate identity. Shared dispatch orders candidate claim by row ID. Strict per-aggregate serialization is not enforced across parallel workers. |
| Explicit backpressure and throughput limits | Partial | Batch `limit`, lease TTL, timeout and max attempts exist. Global rate limiting and queue-depth throttling do not. |
| Single broker-independent port abstraction | Absent by design | Current dispatch uses persistence and adapter interfaces. No broker vendor port is implemented. |
| Durable consumer framework shared across all modules | Partial | Books inbox is durable. Custom receivers use module-local idempotency and transaction checks. |
| External webhook delivery | Implemented separately | Signed webhook delivery is a separate external channel, not a module-to-module broker. |
| Broker deployment | Absent | No broker is required or selected for current profiles. |

### 2.5 Representative delivery path

```text
Business transaction
  -> module state + immutable outbox row (atomic commit)
  -> dispatcher claims row with lease token
  -> shared adapter signs and sends to published receiver API
  -> receiver authenticates producer, validates contract and scope, checks idempotency
  -> receiver commits domain/inbox/journal state and returns acknowledgement
  -> dispatcher fences acknowledgement by lease token and stores receiver IDs
Crashes, timeouts and retries:
  duplicate delivery is possible
  receiver idempotency returns the original acknowledgement
  permanent rejection or exhausted attempts -> dead_letter -> operator inspection/replay/correction
```

## 3. Messaging guarantees and trust boundaries (AC-02)

### 3.1 Event envelope and ownership

| Field group | Required content and owner |
|---|---|
| Event identity | Event type, immutable schema version, schema ID/digest and source event reference. Producer owns the fact. Receiver rejects unknown pairs. |
| Scope | Tenant, entity, ledger, aggregate type/id and effective date. Producer must supply scope. Receiver validates it. |
| Idempotency | Producer operation key and outbox row identity. Receiver stores the exact key with a payload fingerprint. |
| Provenance | Initiating principal, producer module and module instance GUID. Closed `#1102` and `#1104` define security semantics. |
| Trace | Correlation and trace identifiers. `#1129` defines propagation. Trace IDs are diagnostic only. |
| Payload | Versioned domain facts with canonical digest. Receiver validates the exact schema. Producer never supplies authoritative journal lines to Books. |
| Security | Signature or v2 envelope over critical fields. Receiver resolves authority from trusted records. |

### 3.2 Delivery, ordering and acknowledgement contract

- Delivery is at least once. Duplicate delivery is normal. The receiver must make business effects idempotent inside one durable transaction.
- Acknowledgement means the receiver committed the domain effect and durable inbox record. HTTP 200 alone is not sufficient for Books. Books acknowledgement requires exact `eventId` and `journalEntryId`.
- Ordering is not global. Events may arrive out of order across aggregates or parallel workers. Consumers must use explicit business state checks and effective-date rules. A future bounded-concurrency mode must retain per-aggregate exclusion where ordering is required.
- The shared dispatcher claims candidates in durable row order. Parallel workers can process different aggregates concurrently. No current guarantee promises FIFO across workers.
- Retry uses bounded exponential backoff with jitter. Attempts count at claim time. Permanent validation or policy failures dead-letter immediately. Exhausted transient attempts dead-letter after the configured maximum.
- Replay reuses the original event identity and idempotency key. It must not create a new business operation. Correction creates a linked new event and preserves the original lineage.
- Backpressure uses bounded batch `limit`, lease expiry, request timeout and attempt limits. Operators must monitor pending age, lease recovery, dead-letter count and retry rate.

### 3.3 Trust boundaries and failure responsibilities

| Failure point | Required outcome |
|---|---|
| Crash before business commit | No event exists. Retry business operation safely. |
| Crash after business commit before dispatch | Row remains pending and is claimed later. Business key prevents duplicate operation. |
| Receiver commits then response is lost | Sender retries. Receiver returns the stored acknowledgement without duplicate effect. |
| Lease expires while worker is slow | Another worker may reclaim. Fencing token prevents stale worker completion writes. |
| Producer module or envelope invalid | Receiver rejects before state change. Permanent failure becomes `dead_letter`. |
| Payload schema mismatch | Receiver rejects before state change. No partial journal. |
| Duplicate or changed payload with same key | Receiver returns replay for identical payload. Changed payload fails closed. |
| Broker outage in a future profile | `outbox` rows remain durable. Relay retries after broker recovery. Broker loss never deletes the source fact. |
| Audit/trace storage failure | Business transaction and durable source identifiers remain authoritative. Trace loss cannot block or alter accounting. |

### 3.4 Security, tenancy and audit

Closed `#1104` owns producer and receiver trust. Closed `#1102` owns initiating-principal provenance. Closed `#1103` owns audit lineage. Closed `#1109` owns interaction semantics. Closed `#1137` owns route-authority enforcement. A transport or broker must carry these fields but cannot replace receiver-local authority, tenant/entity/ledger isolation, schema validation or Books posting rules. Secrets and bearer credentials never enter durable event rows or logs.

## 4. Alternatives evaluation (AC-03)

### 4.1 Deployment profiles

| Profile | Description | Current requirement |
|---|---|---|
| A | Single process, single instance, local SQLite | Simplest operation. No broker. |
| B | Multiple application instances sharing one database or one SQLite profile | Shared lease claims and fencing must prevent double completion. No broker required while database locking is within ADR-0026 limits. |
| C | Independently deployed modules or separate databases over HTTP | Current `outbox` plus published API and signed receiver works. Broker becomes useful for high fan-out, independent scaling or buffering. |
| D | Hosted multi-tenant high volume or geographically distributed consumers | Broker may be justified for throughput, retention, replay or availability. Requires storage, security, operations and egress design. |

### 4.2 Weighted comparison

Weights: correctness and transactional safety 25%, operations and deployment burden 20%, replay and recovery 15%, routing and fan-out 10%, throughput and scaling 10%, observability 10%, ecosystem and cost 10%. Scores use 1 to 5. This is architecture evidence, not a benchmark. No production throughput measurement was performed.

| Option | Correctness | Ops burden | Replay | Routing | Scaling | Observability | Ecosystem | Weighted score | Decision |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Database-backed transactional `outbox` plus shared dispatcher | 5 | 5 | 4 | 3 | 2 | 4 | 4 | 4.20 | Baseline for profiles A and B. Suitable for low-volume profile C. |
| RabbitMQ | 4 | 2 | 3 | 5 | 4 | 4 | 4 | 3.55 | Candidate where AMQP routing and mature operations are required. Requires relay and inbox. |
| Kafka | 3 | 1 | 5 | 3 | 5 | 4 | 5 | 3.35 | Candidate for high-volume retained event streams and ecosystem integration. Heavy for small deployments. |
| NATS JetStream | 4 | 4 | 4 | 4 | 4 | 3 | 3 | 3.90 | Preferred first broker candidate when a lightweight durable broker trigger appears. |
| Direct broker dual-write without relay | 1 | 3 | 3 | 4 | 4 | 4 | 4 | 2.45 | Rejected. Cannot co-commit with SQLite business state. |
| Event sourcing/CQRS platform | 2 | 1 | 5 | 4 | 5 | 3 | 4 | 2.75 | Rejected for this decision. Separate evaluation is owned by open `#1321`. |

### 4.3 Limitations and assumptions

- The evaluation uses repository source, accepted ADRs and SQLite profile constraints.
- There are no measured production throughput, latency or availability baselines.
- The recommendation is deployment-based. A product choice requires a later measured trigger and separate approval.
- Broker-based delivery does not change business idempotency, audit, security or schema contracts.

## 5. Architecture decision and review (AC-04)

[ADR-0040](../adr/0040-broker-independent-messaging-architecture.md) records the accepted decision:
- Keep the transactional `outbox` as source of record.
- Use no broker for current profiles.
- Keep transport contracts broker-independent.
- Add a broker only after a documented trigger and approved implementation issue.
- Use a relay plus durable receiver inbox if a broker is introduced.
- Retain existing security, provenance, schema, reconciliation and audit contracts.

**Review evidence:** The decision was reviewed against current source paths, shared delivery tests, closed security/provenance contracts and open related issues. No code implementation or broker deployment is authorised by `#1257`.

## 6. Bounded implementation roadmap (AC-05)

| Stage | Trigger | Work package | Owner or existing issue | Verification evidence | Status |
|---|---|---|---|---|---|
| 0 | Current profiles A and B | Keep shared `outbox`, lease fencing, retry/dead-letter, provenance and trace contracts | Closed `#1106`–`#1108`, `#1109`, `#1129`, `#1137` | Shared outbox, trace and module integration tests | Complete for design baseline |
| 1 | Operations growth without broker | Document and monitor queue age, dead-letter rate, retry rate, lease recovery and throughput limits | Open `#1323` for duplicated infrastructure reconciliation; operational runbook work when approved | Metrics and runbook review | Conditional, not authorised here |
| 2 | Documented throughput, fan-out or independent deployment trigger | Define a broker-neutral relay/transport port. Preserve outbox claim, acknowledgement and inbox contract. | New issue required only after trigger approval | Contract tests for relay and duplicate delivery | Deferred; no issue created |
| 3 | Measured need for broker | Evaluate and implement one broker adapter, starting with NATS JetStream unless requirements select RabbitMQ or Kafka | New issue required only after trigger approval | Load, failover, replay, security and migration tests | Deferred; no issue created |
| 4 | Separate domain event-streaming need | Event sourcing/CQRS evaluation | Open `#1321` | Separate architecture decision | Out of scope |

### Rollout and operational readiness requirements

1. Preserve existing `outbox` tables and replay paths during any future migration.
2. Never dual-write business state directly to a broker.
3. Keep receiver idempotency and durable inbox records as mandatory.
4. Run parallel old and new transport in shadow mode before switching delivery.
5. Define monitoring for lag, retries, dead-letter, lease loss, duplicate detection, payload validation and audit lineage.
6. Provide rollback to database-backed dispatch without losing committed events.
7. Require security review of broker TLS, credentials, topic authorisation, retention and tenant isolation.

### Duplicate search and deferred decisions

Search on 2027-01-02 found no open issue for a broker transport port or broker adapter. Related open issues are `#1323` (cross-cutting infrastructure duplication), `#1321` (event sourcing/CQRS), `#1127` (business-action lineage) and `#1132` (configuration and secret management). No implementation child was created. The accepted decision requires no implementation now. Any future trigger must create a separately scoped, standard-compliant issue.

## 7. Documentation and evidence

- Canonical decision: [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md).
- Existing delivery lifecycle: [outbox rejection, correction and replay](outbox-rejection-correction-replay.md).
- External webhook channel: [webhook delivery](event-outbox-webhooks.md).
- Interaction semantics: [cross-module interaction catalogue](cross-module-interaction-catalogue.md).
- Security and provenance: closed `#1102`, `#1103`, `#1104` and ADR-0031, ADR-0032, ADR-0037 and ADR-0038.
- Tests inspected: `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`; `test/integration/shared/outbox-trace-persistence.test.js`; `test/unit/shared/shared-outbox-recovery.test.js`; `test/contracts/events/*.test.js`; `test/integration/books/outbox-webhooks.test.js`; `test/integration/books/webhook-destination-policy.test.js`; `test/integration/cross-module/payables-treasury-production-handoff.test.js`; `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`; `test/integration/cross-module/loan-books-posting-contract.test.js`.
