# Request tracing and execution diagnostics

**Architecture decision:** [ADR-0014 — Correlated Request Tracing & Execution Diagnostics](adr/0014-correlated-request-tracing-and-execution-diagnostics.md).

Entry's request tracing layer supplements (and does not replace) the HTTP request log, integration observability records, or immutable accounting audit trail.

## Correlation model

- The HTTP middleware creates a server-owned 128-bit trace ID and returns it in `X-Trace-Id`.
- The existing request ID remains in `X-Request-Id`. A trace contains both identifiers.
- A valid incoming `X-Trace-Id` or W3C `traceparent` trace ID is retained as `upstreamTraceId`, not reused as a local storage key. This prevents a caller from deliberately merging unrelated local traces or tenants.
- `AsyncLocalStorage` carries trace context across asynchronous work in the current process.
- `requestTracing.runWithContext(parent, callback)` creates a background execution context linked to the parent trace/span. Outbox and job dispatchers should use this when they are instrumented.
- `requestTracing.startSpan(operation, safeDetails)` returns an idempotent completion callback. Call it with `('ok')` or `('error', { code })` in a `finally`-safe pattern.

## Context and instrumentation

Only server-resolved context should be attached. The application currently enriches traces with tenant/system slug, a logical database-context identifier, actor ID and effective duty after authentication. Do not populate these values from caller-supplied headers or request bodies.

The core application records authenticated actor/duty, tenant/database context, authorized ledger resolution, and HTTP failures. The shared transaction helper records transaction begin, commit, rollback and begin failure. The authoritative ledger-event controller records validation and posting spans. The shared outbox records dispatch and per-event outcomes, and propagates the originating trace ID in `X-Trace-Id` so Books can record the upstream relationship. Use stable event names such as `tenant.context.resolved`, `database.transaction.started`, `posting_rule.matched`, `ledger.journal.created`, and `outbox.delivery.completed` for further instrumentation. Record identifiers and safe state facts only; never pass complete request bodies, customer records, credentials, tokens, cookies, or financial payloads to trace events.

The tracer's `record`, `setContext`, `startSpan`, `currentContext`, and `runWithContext` methods are exposed as `app.locals.requestTracing` for application components that are explicitly given access to the app. The `recordCurrentTraceEvent` and `getCurrentTraceContext` helpers expose the active AsyncLocalStorage context to infrastructure code such as transaction helpers and the shared outbox. Prefer explicit dependency injection for new domain services.

## Diagnostic API

All endpoints require authentication and `audit.view` permission or Admin Duty:

- `GET /api/v1/erp/diagnostics/traces?requestId=...&traceId=...&ledgerId=...&module=...&limit=50`
- `GET /api/v1/erp/diagnostics/traces/:traceId`

A tenant-scoped user can only search and retrieve traces belonging to the currently resolved tenant. Catalog administrators may search across tenants. A trace belonging to another tenant is returned as not found, avoiding disclosure of its existence.

The existing `GET /api/v1/erp/diagnostics` response also includes recent trace summaries.

## Retention and storage

In multi-database catalog mode, trace records are persisted in a dedicated `traces.db` SQLite database in the catalog data directory. This database is separate from both `catalog.db` and every tenant's Books and module databases. It uses WAL mode. The diagnostic read connection has a 250 ms busy timeout; the dedicated writer thread has a 100 ms timeout and commits batches of up to 100 events. The HTTP request path only enqueues into a bounded in-memory queue and never waits for SQLite locks or commits. Application workers that share the data directory can search the same trace archive.

The diagnostic API reads from this shared store, so traces remain available after an application restart and are visible across workers. The bounded in-process cache remains as a fallback if the trace store is temporarily unavailable. Trace storage writes are best-effort and must never participate in or block accounting transactions. The worker queue is bounded; when it is full, new diagnostic events are dropped rather than applying backpressure to application requests. The default queue capacity is 5000 events and can be changed with `ENTRY_TRACE_MAX_QUEUED_EVENTS`. The in-process trace cache makes newly recorded traces immediately visible to diagnostics while their durable writes are pending. Successful graceful shutdown drains the queue before closing the worker and trace database; a forced process termination can still lose queued diagnostic events.

Configure retention with:

- `ENTRY_TRACE_MAX_TRACES` (in-process fallback cache; default 1000)
- `ENTRY_TRACE_MAX_EVENTS` (maximum persisted and in-memory events per trace; default 250)
- `ENTRY_TRACE_STORE_MAX_TRACES` (maximum persisted traces; default 10000)
- `ENTRY_TRACE_RETENTION_DAYS` (age-based expiry; default 30 days)
- `ENTRY_TRACE_MAX_QUEUED_EVENTS` (maximum queued plus in-flight durable writes; default 5000)

Expired traces and traces beyond the persisted count limit are pruned periodically and at store startup. Deleting a trace also deletes its associated event rows. The persisted trace store is initialized with the multi-database catalog and closed through the catalog's normal shutdown lifecycle. Single-database deployments can supply a trace store through the `createApp` `traceStore` option; otherwise they retain the bounded in-process fallback.

## Privacy and resilience

The tracer uses an allowlist for context fields and recursively removes detail keys associated with credentials, payloads, personal identifiers and financial data. Nested values are bounded by depth, key count, array length and string length; circular references are safely represented. Trace storage and logger failures are swallowed so diagnostics cannot change accounting outcomes. Keep operational trace access restricted and retention aligned with the organisation's privacy and operational policies.

## Browser diagnostics UI

Open `/diagnostics/traces` (also linked from ERP Administration) while signed in with Admin Duty or `audit.view`. The page searches recent traces by request ID, trace ID, ledger ID and module, then displays the selected trace's ordered event timeline and safe event details. It uses the same tenant-scoped diagnostics API as other clients; the page itself grants no additional access. The UI reports expired/not-found traces and permission failures without exposing trace contents.
