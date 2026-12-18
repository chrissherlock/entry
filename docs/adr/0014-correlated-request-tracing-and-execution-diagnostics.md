# ADR-0014: Correlated Request Tracing & Execution Diagnostics

- **Status:** Accepted & Implemented
- **Date:** 2026-12-17
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0004](0004-entry-erp-shell-and-app-extraction.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md)
- **Related Specification:** [Request Tracing & Execution Diagnostics](../request-tracing.md)
- **Tracks:** Issue [#172](https://github.com/chrissherlock/entry/issues/172), foundation PR [#173](https://github.com/chrissherlock/entry/pull/173), completion PR [#177](https://github.com/chrissherlock/entry/pull/177)

## Context

Entry's request IDs, structured HTTP logs, integration delivery records and immutable accounting audit trail serve different purposes. None alone provides a reliable way to reconstruct one execution as it crosses authentication, tenant and database resolution, ledger selection, module services, database transactions, Books posting and asynchronous outbox delivery.

This gap became material during cross-module accounting investigations: an operation could appear correct at the point of mutation while a later read or ledger-event handler observed different account or execution context. Diagnosing such discrepancies required manually following context resolution and service construction across multiple layers.

A useful tracing facility must correlate synchronous and asynchronous work without confusing externally supplied correlation values with locally owned trace identity. It must also remain operationally independent of accounting correctness: diagnostic storage must not become part of a financial transaction, and trace access must respect tenant boundaries and privacy controls.

The existing request logger, integration observability facilities and accounting audit trail remain necessary and must not be replaced by a competing logging or audit subsystem.

## Decision

1. **Use a server-owned local trace identity.** Each inbound HTTP execution receives a locally generated 128-bit trace ID, returned in `X-Trace-Id`. The existing request ID remains distinct and is returned in `X-Request-Id`. A valid incoming `X-Trace-Id` or W3C `traceparent` trace ID is retained as upstream correlation metadata; it is not adopted as the local trace-store key. This prevents an external caller from deliberately merging unrelated local traces or tenants.

2. **Propagate execution context with AsyncLocalStorage.** The active context carries the local trace/request identifiers and server-resolved context as it becomes available, including tenant/system identity, logical database context, authenticated actor/effective duty, module and authorized ledger identity. These values must be derived from trusted server-side resolution, not copied from caller-supplied headers or request bodies.

3. **Model work as correlated events and spans.** Instrumented operations record stable operation/event names, timestamps, outcomes and durations, with parent/child relationships where applicable. Instrumentation belongs at meaningful execution boundaries: HTTP/error handling, authentication and authorization, tenant/database and ledger resolution, transaction begin/commit/rollback, authoritative ledger-event validation/posting, posting-rule resolution, control-account validation, account resolution, journal creation, and outbox dispatch/delivery including retry and dead-letter outcomes. Events contain safe identifiers and bounded diagnostic facts, not indiscriminate object dumps or financial payloads.

4. **Create explicit contexts for asynchronous work.** Background jobs and outbox dispatches must establish their own execution context rather than depend on an expired HTTP request context. Dispatchers accept the application's tracer and a server-resolved context snapshot (`tenantSlug`, logical `databaseId`, `ledgerId`, `actorId`, `duty`, `module`) when invoked without an active request. They retain a link to the originating trace/span where available. Supported downstream HTTP calls propagate the local trace ID as upstream correlation; the receiving service creates its own local trace identity.

5. **Keep operational traces separate from accounting audit.** Traces are diagnostic, best-effort operational records. They are not an immutable financial audit trail, proof of authorization, or source of accounting truth. Accounting audit and ledger records retain their existing authority and lifecycle.

6. **Persist traces outside tenant accounting databases.** In multi-database catalog mode, durable trace records live in a dedicated `traces.db` in the catalog data directory, separate from `catalog.db` and tenant Books/module databases. The store uses SQLite WAL and supports access by application workers sharing that data directory. Single-database deployments may inject a trace store through the application factory; otherwise they use the bounded in-process fallback.

7. **Make trace writes asynchronous, bounded and non-blocking.** The HTTP request path enqueues trace events into a bounded in-memory queue; a dedicated worker thread performs batched SQLite writes. Trace-store or logger failures must not change, block or roll back a valid accounting operation. If the queue is full, diagnostic events may be dropped rather than applying backpressure to application requests. Graceful shutdown drains the queue; forced termination may lose queued, not-yet-persisted events.

8. **Enforce tenant-scoped diagnostic access.** Trace search, detail retrieval and export must be authorized. Export produces a versioned sanitised JSON bundle containing the selected trace and bounded downstream traces linked by upstream trace ID. Tenant-scoped users can access only traces belonging to their resolved tenant; related traces are filtered to that tenant. Catalog administrators may inspect across tenants under the applicable administrative authority. A trace belonging to another tenant is reported as not found to avoid disclosing its existence. Detailed diagnostic endpoints require authentication and `audit.view` or Admin Duty.

9. **Redact and bound diagnostic data.** Trace context uses an allowlist. Sensitive detail keys and nested values are recursively redacted or bounded; credentials, tokens, cookies, personal identifiers, customer records and financial payloads must not be recorded. Trace access and retention must follow the organisation's privacy and operational policies.

10. **Persist upstream correlation on the trace aggregate.** The receiving service stores the upstream trace ID on its local trace record, independently of the bounded event timeline. Related-trace lookup therefore remains available after older events are trimmed.

11. **Bound storage and retention through configuration.** The in-process fallback cache, events per trace, persisted trace count, age-based retention and pending write queue have explicit limits. Current defaults and configuration names are specified in [Request Tracing & Execution Diagnostics](../request-tracing.md). Expired and over-limit persisted traces are pruned. The trace store participates in the catalog lifecycle and is closed during normal shutdown.

12. **Expose a searchable diagnostic workflow.** Authorized operators can search traces by request ID, trace ID, ledger and module, inspect ordered event timelines and safe details, and use the browser diagnostics page at `/diagnostics/traces`. The API and UI enforce the same tenant and permission boundaries.

## Consequences

- Cross-layer investigations can correlate HTTP requests, resolved execution context, transaction boundaries, Books posting and asynchronous outbox delivery without treating a request ID as a complete execution trace.
- Local trace identity remains under server control while upstream correlation is retained for cross-service investigation.
- Diagnostic persistence is durable across normal application restarts in multi-database catalog mode, but deliberately best-effort: queue saturation, storage failure or forced termination can result in missing diagnostic events.
- The dedicated trace database and worker add lifecycle, backup, retention and operational considerations. They must remain separate from tenant accounting databases and must not be mistaken for financial records.
- Tenant-aware authorization, redaction and bounded retention reduce disclosure and resource-exhaustion risks, but operators must still configure retention and access in accordance with their privacy obligations.
- Instrumentation should be added at high-value execution boundaries and remain low-overhead. New domain services should receive tracing dependencies explicitly rather than acquire hidden global dependencies.
- The ledger-event controller may reuse a request-scoped ledger object only when it is bound to the exact same database handle as the controller; otherwise it must construct a ledger object from the resolved database. The canonical implementation contract, trace/event schema, API filters and export format, configuration variables, defaults and diagnostic workflow are maintained in [Request Tracing & Execution Diagnostics](../request-tracing.md). This ADR records the architectural invariants; implementation detail may evolve without changing those invariants.
