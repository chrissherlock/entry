# Request tracing: a practical operations guide

**Entry · Operations and developer guide**

How to find a trace, understand its timeline, investigate failures, connect external programs, and use AI safely to help diagnose problems.

**What tracing is for**
Entry request tracing connects the steps taken while an HTTP request or background operation is executed. It helps answer: what happened, in what order, in which tenant and ledger context, and where did an operation fail or stop progressing?

Tracing supplements application logs, integration records and the immutable accounting audit trail. It is diagnostic evidence, not a replacement for accounting records, approvals, source documents or audit history.

## How the tracing documents fit together

This is the **operational companion** to the [Request tracing technical reference](../request-tracing.md). Use this guide to investigate incidents and operate the diagnostics workflow. The technical reference is the canonical source for the trace/event schema, API contract, instrumentation interfaces, persistence and retention configuration. [ADR-0014](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md) records the architectural decisions and invariants. If implementation details change, update the technical reference first, then check this guide for operational consequences; update the ADR only when an architectural decision changes.

## How tracing flows through Entry

The diagram below separates the inbound request, work that continues asynchronously inside Entry, and calls made to another service. Entry owns the local trace identity; an incoming correlation identifier is retained as an upstream link rather than adopted as the local storage key.

```mermaid
flowchart TD
    A["External client"] -->|"HTTP request + optional traceparent / X-Trace-Id"| B["Entry tracing middleware"]
    B --> C["Create Entry-local 128-bit traceId"]
    C --> D["Resolve trusted tenant, database, actor, duty and ledger context"]
    D --> E["HTTP handler and application spans"]
    E --> F["Record events in bounded in-process trace"]
    E --> G["Detached/background work"]
    G -->|"runWithContext: retain trace identity and parent linkage"| H["Background spans and events"]
    E -->|"call another service with correlation context"| I["Downstream service"]
    I --> J["Downstream creates its own local traceId"]
    J --> K["Records caller identity as upstreamTraceId"]
    F --> L["Entry bounded asynchronous writer queue"]
    H --> L
    L --> M["Entry trace store"]
    M --> N["Entry diagnostics UI / detail API / export"]
    K --> L2["Downstream bounded writer queue"]
    L2 --> M2["Downstream trace store"]
    M2 --> N2["Downstream diagnostics"]
```

The in-process background path can continue the originating trace context. A separate service creates its own local trace and links it to the caller using upstream correlation. Trace persistence is best-effort and asynchronous; it is not part of the accounting transaction.

## 1. Quick start: find and inspect a trace

- Reproduce or identify the failed operation. Record its approximate time, user-visible error, affected tenant, ledger and module.
- Capture the response header `X-Trace-Id` from the Entry API response. The value is the best direct key for locating that execution.
- Sign in to Entry with an account authorised for diagnostics (`audit.view` or Admin Duty).
- Open `/diagnostics/traces`, search by trace ID, request ID, ledger ID or module, and select the matching result.
- Read the event timeline from start to finish. Find the first failed span/event, then inspect its parent operation and preceding events.
- Record the trace ID, relevant event names, timestamps, safe error codes and the next action. Share an export only with people authorised to see the trace.

> **Start with the trace ID.** The server creates a new local 128-bit trace ID for each inbound request and returns it in `X-Trace-Id`. Do not assume a client-supplied trace ID becomes Entry's local trace key.

## 2. How to read a trace timeline

A trace is an ordered collection of events. Spans are represented by paired `span.started` and `span.completed` events sharing a `spanId`; there is no separate span table.

### Read from the outside in

- `http.request.started` establishes the inbound execution.
- Context-resolution events show which tenant, database, actor, duty, ledger or module the server resolved.
- Named spans show work performed by a controller, transaction, posting service or dispatcher.
- Child spans and events show lower-level work. Use `parentSpanId` to understand nesting.
- `span.completed` reports the outcome and `durationMs`. The HTTP completion event, when present, marks request completion.

### Example: a nested execution

This simplified timeline shows how spans group work. The paired start and completion events for a span share the same `spanId`; child spans point to their parent through `parentSpanId`.

```mermaid
flowchart TD
    R["HTTP request<br/>traceId = T"] --> A["Authentication"]
    R --> B["Tenant and ledger resolution"]
    R --> C["Receivables invoice posting<br/>spanId = S1"]
    C --> D["Validate invoice<br/>spanId = S2<br/>parentSpanId = S1"]
    C --> E["Resolve posting rules<br/>spanId = S3<br/>parentSpanId = S1"]
    C --> F["Create ledger event<br/>spanId = S4<br/>parentSpanId = S1"]
    R --> G["HTTP response"]
```

In the actual event list, these operations appear as timestamped events rather than boxes. Use the sequence, timestamps, span identifiers, outcomes and durations together; the diagram is a conceptual example, not a promise that every request emits every named event.

### Interpret outcomes carefully

- `ok` means that particular operation completed successfully; it does not prove the entire business process was correct.
- `error` identifies a failed operation. Follow the error code and preceding events to locate the cause.
- `warn` may indicate a retry, degraded path or non-fatal condition.
- An absent completion event can mean the trace was interrupted, the process stopped, the event was not instrumented, or the bounded queue/store did not retain it. Absence alone does not prove a crash.

> **Find the earliest meaningful failure.** Later failures may be consequences. For example, an outbox delivery error may be downstream of an earlier posting-rule rejection. Diagnose the first causal failure, not merely the last red event.

## 3. Important fields and relationships

| Field | How to use it |
|---|---|
| `traceId` | Entry-generated local execution identity; use it for detail lookup and export. |
| `requestId` | HTTP request correlation identifier; useful when matching application logs or support reports. |
| `upstreamTraceId` | Safe event detail recording an incoming upstream trace identity. It is correlation metadata, not this trace's local key. |
| `spanId` / `parentSpanId` | Identify an operation and its parent. Matching IDs connect start and completion events. |
| `timestamp` | UTC event time. Compare timestamps across systems only after accounting for clock skew and time-zone display. |
| `event` | Stable event name describing what happened, such as `database.transaction.started` or `outbox.delivery.completed`. |
| `level` | Diagnostic severity, normally `info`, `warn` or `error`. |
| `context` | Server-resolved tenant, logical database, ledger, actor, duty and module context. Values may be null if not yet resolved or not applicable. |
| `durationMs` / `outcome` | Span completion details, not top-level event-envelope fields. |

Event-specific details are stored alongside the canonical event fields, not inside a universal `details` object. The tracer sanitises and bounds details. Consumers should tolerate unknown detail fields and should not assume undocumented details are permanent API contracts.

## 4. Using traces to troubleshoot Entry

### General investigation sequence

- Define the symptom precisely: failed API call, delayed background posting, missing journal, unexpected retry, or slow response.
- Locate the relevant trace using `X-Trace-Id`, request ID, tenant and time window.
- Confirm the trace context. Check that tenant, logical database, ledger, actor/duty and module match the affected operation. A null value may simply mean it was not resolved at that point.
- Follow the event sequence and parent-child spans. Identify the earliest failed or unexpectedly long operation.
- Correlate with the relevant authoritative record: HTTP/application logs, outbox row, integration response, ledger event, journal entry or audit record.
- Form a hypothesis, then verify it using the owning subsystem's state and tests. Do not infer a financial posting solely from a trace event.
- Document the trace ID, evidence, impact, cause, corrective action and whether a retry/replay is safe.

### Troubleshooting decision path

```mermaid
flowchart TD
    A["Reported problem"] --> B["Capture X-Trace-Id and request details"]
    B --> C["Inspect trace timeline"]
    C --> D["Find earliest failure or abnormal delay"]
    D --> E["Identify the owning subsystem"]
    E --> F["Verify authoritative records and subsystem state"]
    F --> G{"Cause confirmed?"}
    G -->|"No"| H["Gather missing logs, events or configuration evidence"]
    H --> C
    G -->|"Yes"| I["Assess impact and corrective action"]
    I --> J["Check idempotency and commit state before any retry"]
    J --> K["Document findings and safe recovery"]
```

A trace narrows the investigation; the owning subsystem's records establish what actually happened. If the evidence is incomplete, gather more evidence rather than treating a missing event as proof.

### Common investigation patterns

| Symptom | Trace evidence to inspect | Next verification |
|---|---|---|
| Request failed before business work | Authentication, permission, tenant/database resolution and HTTP error events. | Check auth/RBAC policy and server logs; confirm the correct tenant was selected. |
| Ledger event rejected | Ledger-event validation, posting-rule resolution, control-account checks and rejection code. | Inspect the source event, configured posting rules and Books response. Do not bypass validation. |
| Journal not created | Posting spans and whether journal creation was reached or rejected. | Verify the authoritative ledger event and journal in Books; trace events are not the ledger. |
| Outbox item remains pending/failed | Dispatch start, per-event delivery span, retry scheduling, dead-letter or completion event. | Inspect the owning module's outbox row, attempt count, next retry, response code and idempotency key. |
| Cross-service request is hard to follow | Compare the downstream trace's `upstreamTraceId` with the originating local trace ID. | Use the trace export's related traces, then verify tenant boundaries and each service's local logs. |
| Slow request | Compare span durations and locate the longest nested operation. | Measure the underlying database, network or external dependency independently. |

> **Do not blindly replay accounting work.** Before retrying or replaying an outbox item, establish whether the downstream operation committed, whether idempotency is intact, and whether the accounting period or configuration requires authorised correction. Follow the owning module's recovery procedure.

### Cross-service correlation

A downstream service does not write into the originating service's trace store or reuse its trace ID as its own local key. It creates a new trace and records the upstream trace identity as correlation metadata.

```mermaid
flowchart LR
    A["Entry Receivables<br/>local Trace A"] --> B["Outbox / integration call"]
    B -->|"correlation propagated"| C["Entry Books or another service"]
    C --> D["Creates local Trace B"]
    D --> E["upstreamTraceId = Trace A"]
    A -. "related-trace lookup / export" .-> D
```

This relationship helps an investigator follow a business operation across service boundaries without conflating separate local traces. The related-trace export can include linked downstream traces, subject to the same tenant and permission checks.

## 5. Diagnostic API

The diagnostic endpoints require authentication and `audit.view` permission or Admin Duty. Tenant-scoped users can only search and retrieve traces in their resolved tenant. A trace from another tenant is returned as not found. Catalog administrators may inspect across tenants according to their access.

### Search traces

`GET /api/v1/erp/diagnostics/traces?requestId=...&traceId=...&ledgerId=...&module=...&limit=50`

Search supports request ID, trace ID, ledger ID and module filters; the server enforces tenant scope. The limit is capped at 200.

### Retrieve a trace

`GET /api/v1/erp/diagnostics/traces/{traceId}`

Trace IDs are 32-character hexadecimal values and are normalised to lowercase before lookup.

### Export a trace bundle

`GET /api/v1/erp/diagnostics/traces/{traceId}/export`

The export is a downloadable JSON bundle with format `entry.request-trace-bundle`, version 1, export timestamp, the selected trace, up to 20 related traces linked by upstream trace ID, and an explicit storage-loss limitation. It uses the same permission and tenant checks as detail retrieval and sets `Cache-Control: no-store`.

### Example using curl

```bash
# Replace the host, token and trace ID with values for your environment.
curl --fail --silent --show-error \
  -H "Authorization: Bearer $ENTRY_TOKEN" \
  -H "Accept: application/json" \
  "$ENTRY_BASE_URL/api/v1/erp/diagnostics/traces/$TRACE_ID" \
  -o trace.json

# Export the selected trace and linked downstream traces.
curl --fail --silent --show-error \
  -H "Authorization: Bearer $ENTRY_TOKEN" \
  "$ENTRY_BASE_URL/api/v1/erp/diagnostics/traces/$TRACE_ID/export" \
  -o trace-bundle.json
```

Use the authentication mechanism configured for your deployment. Keep tokens out of shell history, source control, logs and shared diagnostic bundles. The examples assume bearer-token authentication; adapt the headers if your deployment uses another supported authentication flow.

## 6. Incorporating tracing into scripts and separate programs

External programs should participate in correlation without taking ownership of Entry's trace identity. Send a valid W3C `traceparent` header or an upstream `X-Trace-Id` when making a related request. Entry creates its own local trace and records the received identifier as upstream correlation.

### Example: call Entry and retain its trace ID

```js
// Node.js example. Use your application's existing authentication method.
const response = await fetch(
  `${process.env.ENTRY_BASE_URL}/api/v1/your-endpoint`,
  {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${process.env.ENTRY_TOKEN}`,
      Accept: 'application/json'
    }
  }
);

const entryTraceId = response.headers.get('X-Trace-Id');
const requestId = response.headers.get('X-Request-Id');

if (!response.ok) {
  const body = await response.text();
  console.error({
    status: response.status,
    entryTraceId,
    requestId,
    response: body
  });
}
```

### Example: propagate W3C trace context

```js
// traceparent format: version-trace-id-parent-id-trace-flags
// Generate valid random IDs using a standards-compliant tracing library.
const headers = {
  traceparent: currentTraceparent,
  'Content-Type': 'application/json'
};

const response = await fetch(
  `${ENTRY_BASE_URL}/api/v1/your-endpoint`,
  { method: 'POST', headers, body: JSON.stringify(command) }
);

// Save Entry's X-Trace-Id for support and downstream correlation.
const entryTraceId = response.headers.get('X-Trace-Id');
```

> **Important:** Do not fabricate malformed `traceparent` values or reuse one trace ID as a permanent business identifier. Use a standards-compliant tracing library when generating W3C context. Keep business correlation keys (invoice IDs, event IDs, idempotency keys) separate from trace IDs.

### Instrumenting internal Entry components

Server-side components that are explicitly given the application tracer can use `app.locals.requestTracing` methods such as `record`, `setContext`, `withSpan`, `currentContext`, `findRelatedTraces` and `runWithContext`. Infrastructure helpers can use `runWithCurrentTraceSpan(operation, details, callback)` to scope asynchronous work, alongside `recordCurrentTraceEvent`, `getCurrentTraceContext` and `runWithTraceContext`. Span completion is automatic on both success and failure; do not manage a separate finish callback.

For detached background dispatch, explicitly pass the application tracer as `requestTracing` and a server-resolved `traceContext` when no parent HTTP context exists. Context fields are allowlisted: tenant slug, logical database ID, ledger ID, actor ID, duty and module. Never derive trusted context from caller-provided headers or payload fields.

### Design good events

- Use stable, action-oriented event names, for example `inventory.sync.started` and `inventory.sync.completed`.
- Record identifiers and safe state facts, not whole domain objects.
- Use spans around meaningful units of work and always complete them in a `finally`-safe pattern.
- Record outcome and safe error codes; avoid copying raw exception messages if they may contain sensitive data.
- Do not make business correctness, transaction success or retry decisions depend on trace writes. Tracing is best-effort diagnostics.

## 7. Using AI to troubleshoot with traces

AI can help explain an event sequence, compare related traces, identify likely failure boundaries, suggest verification steps and draft a reproducible bug report. It cannot establish accounting truth from diagnostic telemetry alone.

### Prepare a safe evidence package

- Export the trace using the authorised diagnostic endpoint.
- Include only the relevant application log excerpts, request/response status and non-sensitive configuration facts.
- State the expected result, actual result, approximate time, affected module and what has already been checked.
- Remove credentials, tokens, cookies, personal data, customer details and financial payloads before sharing. Tracer redaction is a safeguard, not permission to disclose everything.
- Keep the trace ID and timestamps so findings can be checked against the live system.

### Suggested AI troubleshooting prompt

```text
You are assisting with diagnosis of an Entry ERP incident.

Use only the supplied trace export and accompanying evidence.
Do not invent missing events, fields, source code behaviour or causes.
Treat trace data as diagnostic telemetry, not as the authoritative
accounting ledger or audit record.

Please:
1. Summarise the execution timeline in timestamp order.
2. Identify the earliest observed failure or abnormal delay.
3. Explain the parent/child span relationships relevant to it.
4. Separate directly observed facts from hypotheses.
5. Identify missing evidence and alternative explanations.
6. Recommend specific checks in the owning subsystem.
7. State whether any retry/replay would require separate verification.
8. Produce a concise incident report with trace ID, event names,
   timestamps, evidence, confidence and next actions.

Do not recommend bypassing permissions, validation, period locks,
idempotency checks or accounting controls.
```

### How to assess the AI's answer

- Every factual claim should point to an event, field, timestamp or supplied source.
- Ask it to label conclusions as observed, inferred or unknown.
- Reject claims about events that are absent from the export unless supported by other evidence.
- Verify proposed causes against the relevant source code, database state, application logs and accounting records.
- Do not paste secrets or unredacted customer/accounting payloads into an AI service.

> **Good use of AI:** “The trace shows the Books request was rejected after posting-rule resolution. Which configuration and source records should we inspect next?”
**Bad use of AI:** “The trace proves the invoice was posted correctly; replay it.”

## 8. Security, privacy and operational care

- Diagnostic access is permission-controlled. Tenant scope is enforced by the server, not by client-side filters.
- Only server-resolved context belongs in trace context. Never trust a tenant, actor, duty or ledger value supplied by a caller.
- Do not record request bodies, customer records, credentials, tokens, cookies, personal identifiers or financial payloads.
- Trace details are recursively sanitised and bounded, but sanitisation is defence in depth—not a substitute for careful instrumentation and access control.
- Trace exports may contain operational identifiers. Share them only with authorised recipients and store them according to organisational policy.
- Use the configured retention period and queue limits appropriate to the deployment.

## 9. What tracing cannot guarantee

- Trace storage is best-effort and must not block accounting work. If the bounded writer queue is full, new diagnostic events are dropped rather than applying backpressure.
- Graceful shutdown drains queued writes; forced termination can lose queued events.
- The in-process cache is bounded and is a fallback, not a permanent archive.
- Per-trace events are bounded. Old events may be pruned by retention or count limits.
- A missing event may indicate non-instrumented work, dropped telemetry, truncation, process termination or a failure before the event was recorded.
- Trace completion does not prove an accounting transaction committed; verify the authoritative Books records.
- Trace IDs are local to each service. Cross-service relationships use upstream correlation and related-trace lookup, not a shared global storage key.

## 10. Technical reference and further reading

- [Request tracing technical reference](../request-tracing.md) — canonical event contract, context, API shapes, instrumentation interfaces, storage and retention.
- [ADR-0014: Correlated Request Tracing & Execution Diagnostics](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md) — accepted architectural decision and trade-offs.
- [API documentation](https://github.com/chrissherlock/entry/tree/main/docs/api) — authentication and API contracts.

This guide describes operational use. The technical reference owns implementation and API details; ADR-0014 owns the architectural rationale and invariants.

## Browser request diagnostics and server trace IDs

For same-origin Entry API calls, `public/api-client.js` generates a browser correlation ID and sends it as `X-Trace-Id`. Entry validates that value, records it as the trace's `upstreamTraceId`, and returns a different, server-owned local trace ID in the response `X-Trace-Id` header. The response also includes the distinct `X-Request-Id` header.

The browser API client retains the latest 100 request diagnostic records in memory. Inspect them in the browser console with:

```js
window.entryGetRequestDiagnostics()
```

Each response-backed record includes `clientTraceId`, `serverTraceId` (also named `traceId`), `requestId`, method, path and HTTP status. `EntryApiError` exposes the same identifiers when an API call rejects. The global error banner's **Copy Error Details** output includes both trace identifiers and the request ID.

Use `serverTraceId` to retrieve the authoritative Entry trace at `/diagnostics/traces` or through `GET /api/v1/erp/diagnostics/traces/{traceId}`. The browser ID is stored by Entry as `upstreamTraceId`, not as the local trace key. Client-supplied values cannot select a tenant, actor, ledger or grant permission; diagnostic endpoints continue to enforce server-side authorisation and tenant isolation.

If the browser records `outcome: "network_error"`, it has a browser correlation ID but no response-backed server trace ID or request ID. This means no HTTP response was received; investigate browser/network diagnostics first. A client-side form validation failure that prevents the request from being sent does not appear in this API request ring and has no server trace.

## Exporting a bundle for external support (`#178`)

When sharing a diagnostic trace with a third-party support provider, request the explicit fail-closed profile:

```text
GET /api/v1/erp/diagnostics/traces/:traceId/export?profile=external-support
```

The response sets `Cache-Control: no-store`, `X-Entry-Trace-Redaction-Profile: external-support`, and `X-Entry-Trace-Redaction-Policy-Version: 1.0.0`, and embeds `redaction.externalSharingIntended: true` with omission/truncation counters. Existing internal exports (`?profile=internal` or omitted) remain unchanged. Operators must still review every external-support bundle before sharing it outside the organization.
