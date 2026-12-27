# Troubleshooting Entry

This guide is the operational starting point for diagnosing Entry failures across the browser, HTTP API, accounting services, background delivery, SQLite databases and deployment environment. It is written for administrators, operators and developers.

Entry is an alpha product and its APIs and operational details continue to evolve. Treat the running code, current API contract and current deployment configuration as authoritative. Do not assume an endpoint, module, environment variable or recovery action exists merely because it appears in an old log or an earlier version of this guide.

**Important:** Do not repair an accounting symptom by directly editing posted ledger data, bypassing permissions, disabling controls, deleting outbox rows or blindly replaying a financial operation. Establish what committed before attempting recovery.

## Contents

1. [First response: triage in order](#1-first-response-triage-in-order)
2. [Health checks and service availability](#2-health-checks-and-service-availability)
3. [Logs and diagnostic information](#3-logs-and-diagnostic-information)
4. [Browser and frontend troubleshooting](#4-browser-and-frontend-troubleshooting)
5. [Request tracing: browser to server](#5-request-tracing-browser-to-server)
6. [HTTP and API errors](#6-http-and-api-errors)
7. [Authentication, permissions and duty](#7-authentication-permissions-and-duty)
8. [Accounting and posting problems](#8-accounting-and-posting-problems)
9. [Outbox, integrations and background work](#9-outbox-integrations-and-background-work)
10. [Idempotency and repeated requests](#10-idempotency-and-repeated-requests)
11. [SQLite, migrations and transaction failures](#11-sqlite-migrations-and-transaction-failures)
12. [Installation, configuration and service management](#12-installation-configuration-and-service-management)
13. [Tests and GitHub Actions failures](#13-tests-and-github-actions-failures)
14. [Safe recovery and data protection](#14-safe-recovery-and-data-protection)
15. [Preparing a useful bug report](#15-preparing-a-useful-bug-report)
16. [Related documentation](#16-related-documentation)

---

## 1. First response: triage in order

When something fails, collect evidence before changing configuration or retrying the operation.

### The first five minutes

1. **Describe the actual symptom.** Is the page unavailable, is a control unresponsive, did an HTTP request fail, is a background event delayed, or is a journal missing?
2. **Record the time and timezone.** Include the approximate time of the action and whether the issue is repeatable.
3. **Capture the browser error details.** If Entry displays an error banner, use **Copy Error Details**. Preserve the HTTP status, error code, client trace ID, server trace ID and request ID where present.
4. **Inspect the browser Network panel.** Determine whether the request was sent, what URL/method/status it used, and what response Entry returned.
5. **Check liveness and readiness.** Distinguish a dead process from a running process whose catalog or one system database is unhealthy.
6. **Find the server trace and logs.** Use the server trace ID for trace lookup and the request ID to correlate conventional logs.
7. **Identify the owning subsystem.** A UI error may originate in a module API, a shared service, the outbox dispatcher or Books.
8. **Verify authoritative state before retrying.** Check the relevant source record, outbox item, ledger event, journal and audit trail.

### Quick diagnostic commands

Replace the host, port and paths to match the deployment.

```bash
# Is the process responding?
curl -i http://127.0.0.1:3000/livez

# Is the application ready?
curl -i http://127.0.0.1:3000/readyz

# Is one particular bookkeeping system ready?
curl -i 'http://127.0.0.1:3000/readyz?system=<system-slug>'

# Which process is listening on the expected port?
lsof -nP -iTCP:3000 -sTCP:LISTEN

# Confirm the runtime and installed dependencies
node --version
npm --version
```

A successful liveness check does not prove that every database or module is healthy. Interpret readiness output and inspect the specific degraded system rather than treating the process-level result as a complete health assessment.

---

## 2. Health checks and service availability

### `GET /livez` — process liveness

Use `/livez` to establish whether the Node.js process is responding. It is deliberately a lightweight process check; it does not establish that every database, module or external dependency is usable.

- **Connection refused / timeout:** check whether the process is running, the configured host/port, service manager state, firewall and reverse proxy.
- **HTTP 200:** the process is alive. Continue with readiness and application-level checks if a workflow still fails.

### `GET /readyz` — application readiness

Use `/readyz` to inspect catalog and database readiness.

In catalog mode, the endpoint checks the catalog and performs bounded per-system probes. An unavailable catalog is an application-level readiness failure. A degraded individual system does not necessarily make unrelated systems unavailable.

Use `GET /readyz?system=<slug>` to target one bookkeeping system. A targeted probe can distinguish a system-specific database problem from a general process problem.

Do not publish readiness output indiscriminately: it is operational information, even though the endpoint is designed not to expose filesystem paths.

### Module health

Some standalone or satellite services expose a module health route. The exact route and response depend on the service being deployed. Examples in the current application include:

- `/leases/health`
- `/loans/health`
- `/stock/health`
- `/payroll/health`
- `/leasing/health`

If a route returns 404, first confirm the module is mounted in this deployment and check its current API documentation. Do not infer that the entire application is down from one module's health failure.

### Interpret the checks together

| Observation | Likely boundary to investigate |
|---|---|
| `/livez` fails | Process, port binding, host, service manager, runtime crash or proxy. |
| `/livez` succeeds; `/readyz` fails | Catalog/database availability or readiness dependency. |
| General `/readyz` succeeds; targeted system probe fails | One bookkeeping system database or its lifecycle state. |
| Readiness succeeds; one module health route fails | Module-specific process, configuration, database or dependency. |
| All health checks succeed; one workflow fails | Authentication, permissions, validation, accounting rules, module API, outbox or Books. |

---

## 3. Logs and diagnostic information

Entry has several complementary diagnostic sources. They answer different questions; one should not be treated as a replacement for the others.

### In-app diagnostics

Where available to the current account, use **Entry.ERP → Diagnostics & Logs** and the relevant system's **Settings → Audit Trail → System Diagnostics** view.

The central diagnostics APIs include:

- `GET /api/v1/erp/diagnostics`
- `GET /api/v1/diagnostics`

The system diagnostics route requires the relevant diagnostic permission (including `audit.view`). The ERP-level view can report module health and diagnostic information. The exact set of modules shown depends on the deployment.

Use the UI to inspect resolved log locations, search errors by request ID and export a sanitised diagnostic bundle when the deployment exposes those functions. Do not assume a particular log path on Linux or on a custom installation.

### macOS LaunchAgent logs

A common macOS installation writes service output to:

| File | Typical contents |
|---|---|
| `~/Library/Logs/entry.err.log` | Errors, exceptions, stack traces and diagnostic output directed to stderr. |
| `~/Library/Logs/entry.out.log` | Startup and normal output directed to stdout. |

Inspect the paths reported by the running service or in-app diagnostics if they differ.

```bash
# Recent errors
tail -n 100 ~/Library/Logs/entry.err.log

# Follow errors while reproducing a problem
tail -f ~/Library/Logs/entry.err.log

# Search for an HTTP status or error code
grep -nE '500|ERR_SQLITE|APP_ACCESS_DENIED' ~/Library/Logs/entry.err.log

# Search by request ID (replace with the captured value)
grep -nF '<request-id>' ~/Library/Logs/entry.err.log
```

### Linux systemd logs

The Entry user and system-wide units are both named `entry.service`:

```bash
# User service
systemctl --user status entry.service
journalctl --user -u entry.service -n 200 --no-pager
journalctl --user -u entry.service -f

# System-wide service (use sudo if journal access requires it)
sudo systemctl status entry.service
sudo journalctl -u entry.service -n 200 --no-pager
sudo journalctl -u entry.service -f
```

For a standalone Linux process started by `scripts/entry-ctl.sh`, stdout and stderr are written under `${XDG_STATE_HOME:-$HOME/.local/state}/entry/logs/` (when `XDG_STATE_HOME` is set it must be an absolute path). Use:

```bash
tail -n 100 "${XDG_STATE_HOME:-$HOME/.local/state}/entry/logs/entry.err.log"
tail -f "${XDG_STATE_HOME:-$HOME/.local/state}/entry/logs/entry.out.log" "${XDG_STATE_HOME:-$HOME/.local/state}/entry/logs/entry.err.log"
```

The `entry-ctl.sh logs` command selects the active launchd files, systemd journal, or standalone files automatically.

### Foreground development logs

When running Entry directly with `npm start` or `npm run dev`, inspect the terminal where the process was started. Do not look only in LaunchAgent or systemd logs when the process is running in the foreground.

### What to correlate

- **Request ID (`X-Request-Id`):** correlate the HTTP request with conventional request/application logs.
- **Server trace ID (`X-Trace-Id` in the response):** retrieve the authoritative server-side execution trace.
- **Client trace ID:** correlate the browser request with the server trace's `upstreamTraceId`.
- **Timestamp:** helps correlate evidence when one identifier is missing. Record timezone and clock differences.
- **Business identifiers:** invoice, payment, journal, ledger event or outbox IDs help locate authoritative domain records. Do not substitute them for trace IDs.

---

## 4. Browser and frontend troubleshooting

### A button appears to do nothing

Open browser developer tools (Firefox/Chrome: `Cmd + Option + I` on macOS) and select **Network**. Enable *Preserve log* if navigation might clear the panel, then reproduce the action once.

**No request appears**

The failure may have occurred before the browser sent an HTTP request. Check:

- Required fields, date/amount validation and selected source records.
- Whether the form is actually submitting or a disabled control is preventing interaction.
- The browser Console for JavaScript exceptions.
- Whether the current page has stale assets after a deployment or restart.
- Whether the user has selected the correct system, ledger and duty.

A client-side validation failure that prevents submission has no server request ID or server trace. It cannot be found in server request tracing.

**A request appears**

Select it and inspect:

- Request URL, method and query parameters.
- Request headers, especially `X-Trace-Id`, `X-Request-Id`, `Idempotency-Key` and CSRF-related headers where applicable.
- HTTP status.
- Response headers, especially the server's `X-Trace-Id` and `X-Request-Id`.
- Response body and structured error code.
- Timing: pending/stalled requests can indicate connectivity or a downstream dependency rather than a controller exception.

Do not copy request headers containing cookies, bearer tokens or other credentials into an issue.

### Browser JavaScript error

1. Open **Console** and capture the first relevant exception, not just later cascading errors.
2. Identify the source file and line/stack frame.
3. Check whether the page loaded the expected frontend assets.
4. Reproduce with a clean reload only after preserving the original evidence.
5. Check the corresponding API request, if one was sent.

A console error may be the cause of a failed interaction, or merely a secondary symptom of a failed API response.

### Stale frontend or inconsistent page state

If the server was updated while a browser tab remained open, the tab may still have older JavaScript loaded.

- Record the original error and request details first.
- Reload the page and repeat the operation once.
- If the problem disappears, investigate asset caching/versioning rather than assuming the underlying workflow is fixed.
- If the issue remains, capture the new request and trace IDs.

### Firefox `file:///` source-map warning

A warning similar to `Security Error: Content at http://localhost:3000/ may not load or link to file:///.` can appear when Firefox refuses to open local source-map or stack-trace file paths.

This warning is not, by itself, the root cause of an API failure. Inspect the Network response and server logs for the actual error.

### Browser request diagnostics

For same-origin `/api/v1/*` calls made through Entry's API client, inspect the in-memory diagnostics ring in the browser console:

```js
window.entryGetRequestDiagnostics()
```

It retains the latest 100 request diagnostic records in memory. It is not a durable log and is cleared when the page context is lost or reloaded.

See [Section 5](#5-request-tracing-browser-to-server) for how to use the identifiers.

---

## 5. HTTP request tracing: the primary investigation workflow

**For an API-backed failure, start with the HTTP trace before changing code, permissions, configuration or accounting data.** The trace gives you the server's ordered account of the request and the work it instrumented. It helps identify the failing boundary; the owning subsystem's records still establish what committed.

Entry's tracing facility is not just a log search. It provides a structured execution timeline with server-resolved tenant/ledger/actor context, nested spans, error outcomes and cross-service correlation. Use it as the first diagnostic tool for requests that reached the server.

### 5.1 Understand the identifiers before searching

There are three distinct identifiers in the browser-to-server flow:

| Identifier | Origin | What to use it for |
|---|---|---|
| `clientTraceId` | Entry browser API client | Identifies the browser's request attempt and links it to the server trace as upstream correlation. |
| `serverTraceId` (also called `traceId`) | Entry server tracing middleware | **The authoritative key for retrieving the server trace.** |
| `requestId` | Entry server HTTP middleware | Correlates the HTTP request with request/application log entries. |

For same-origin `/api/v1/*` calls made through `public/api-client.js`, the browser sends its correlation ID in `X-Trace-Id`. The server validates it, stores it as `upstreamTraceId`, creates a separate local trace ID and returns that local ID in the response `X-Trace-Id` header. The response also returns `X-Request-Id`.

**Do not use the browser's clientTraceId as the trace-store lookup key.** Use the response's serverTraceId. The corresponding server trace records the browser value as `upstreamTraceId`.

### 5.2 Capture identifiers from the browser

When the UI displays an error banner, use **Copy Error Details** first. It includes the client trace ID, server trace ID and request ID when the request received a response.

You can also inspect the browser's bounded in-memory request diagnostics:

```js
const diagnostics = window.entryGetRequestDiagnostics();
console.table(diagnostics);
```

To inspect the most recent request in more detail:

```js
const diagnostics = window.entryGetRequestDiagnostics();
console.log(diagnostics.at(-1));
```

A response-backed record contains the method, path, outcome/status and correlation identifiers. The ring retains at most the latest 100 records in the current page context; it is not a durable log and is lost on reload/navigation that destroys the page context.

In DevTools → **Network**, select the failed request and inspect its response headers:

- `X-Trace-Id`: server-owned local trace ID; use this for trace lookup.
- `X-Request-Id`: request ID; use this to search request logs or the trace index.

The request's outgoing `X-Trace-Id` is the browser correlation ID. Do not confuse it with the response header of the same name: Entry deliberately replaces the incoming hint with its own local trace identity in the response.

### 5.3 Capture identifiers with curl or another HTTP client

For a request you can reproduce outside the browser, preserve the response headers and body separately:

```bash
# Set these in your shell environment using your deployment's normal
# secret-handling process. Do not put tokens directly in shared scripts.
: "${ENTRY_BASE_URL:?Set ENTRY_BASE_URL}"
: "${ENTRY_TOKEN:?Set ENTRY_TOKEN}"

curl --silent --show-error \
  --dump-header response.headers \
  --output response.body \
  --write-out 'HTTP %{http_code}\n' \
  -H "Authorization: Bearer ${ENTRY_TOKEN}" \
  -H 'Accept: application/json' \
  "${ENTRY_BASE_URL}/api/v1/your-endpoint"

# Read only the correlation headers from the saved response.
grep -iE '^X-(Trace|Request)-Id:' response.headers
```

For a mutating request, use the exact method, body and idempotency key of the original logical operation. Do not create a new operation simply to reproduce an uncertain financial commit. Prefer a safe read-only request or a controlled test environment.

If the response was received, record the response's `X-Trace-Id` as `SERVER_TRACE_ID` and its `X-Request-Id` as `REQUEST_ID`. If no response was received, you may have only a client-side correlation ID; see [Network failures with no server trace](#network-failures-with-no-server-trace).

### 5.4 Retrieve the trace through the diagnostic API

You need an authenticated account with `audit.view` or Admin Duty. Tenant-scoped users can only see traces belonging to their resolved tenant. Catalog administrators may have cross-tenant diagnostic access according to their role. A trace belonging to another tenant is returned as not found.

Set the server trace ID captured from the response:

```bash
: "${SERVER_TRACE_ID:?Set SERVER_TRACE_ID from the response X-Trace-Id}"
```

Search by trace ID:

```http
GET /api/v1/erp/diagnostics/traces?traceId=<server-trace-id>&limit=50
```

Retrieve the complete retained trace aggregate:

```http
GET /api/v1/erp/diagnostics/traces/<server-trace-id>
```

Search can also use `requestId`, `ledgerId` and `module`. The server enforces tenant scope and caps `limit` at 200. For example:

```http
GET /api/v1/erp/diagnostics/traces?requestId=<request-id>&limit=50
GET /api/v1/erp/diagnostics/traces?ledgerId=<ledger-id>&module=entry.receivables&limit=50
```

Equivalent curl commands:

```bash
# Search by the authoritative server trace ID.
curl --fail --silent --show-error \
  -H "Authorization: Bearer ${ENTRY_TOKEN}" \
  -H 'Accept: application/json' \
  "${ENTRY_BASE_URL}/api/v1/erp/diagnostics/traces?traceId=${SERVER_TRACE_ID}&limit=50" \
  -o trace-search.json

# Retrieve the trace detail.
curl --fail --silent --show-error \
  -H "Authorization: Bearer ${ENTRY_TOKEN}" \
  -H 'Accept: application/json' \
  "${ENTRY_BASE_URL}/api/v1/erp/diagnostics/traces/${SERVER_TRACE_ID}" \
  -o trace.json
```

The detail response wraps the trace aggregate in a `trace` property. The aggregate includes `traceId`, `upstreamTraceId`, `requestId`, timestamps, server-resolved context and retained ordered events.

### 5.5 Export the trace and linked downstream traces

Use the export endpoint when the investigation crosses service boundaries or needs to be shared with another authorised investigator:

```bash
curl --fail --silent --show-error \
  -H "Authorization: Bearer ${ENTRY_TOKEN}" \
  -H 'Accept: application/json' \
  "${ENTRY_BASE_URL}/api/v1/erp/diagnostics/traces/${SERVER_TRACE_ID}/export" \
  -o trace-bundle.json
```

The JSON bundle has format `entry.request-trace-bundle`, version 1. It contains the selected trace, up to 20 related traces linked by upstream trace ID, an export timestamp and an explicit storage-loss limitation. The export uses the same `audit.view`/Admin Duty and tenant-isolation checks as trace detail retrieval and is sent with `Cache-Control: no-store`.

Review the bundle before sharing it. Trace sanitisation is a safeguard, not permission to disclose operational or customer information.

### 5.6 Read the trace timeline systematically

A trace is an ordered event collection. A span is represented by paired `span.started` and `span.completed` events sharing a `spanId`; `parentSpanId` identifies the parent operation. There is no separate span table.

Work through the trace in this order:

1. **Confirm the context.** Check tenant, logical database, ledger, actor, duty and module. These are server-resolved values, not values to infer from the browser form. A null field can mean the context had not yet been resolved or was not applicable.
2. **Find the HTTP boundary.** Look for `http.request.started`, authentication/context-resolution events and the eventual HTTP completion/failure event.
3. **Locate the earliest meaningful failure.** Find the first error outcome, rejection event or unexpected long-running span. Later failures may be consequences.
4. **Follow the parent/child chain.** Match `spanId` values and inspect `parentSpanId` to understand which operation called the failing work.
5. **Inspect the preceding successful steps.** Establish how far execution progressed and which boundary it reached.
6. **Follow downstream correlation.** If an event was delivered to another service, retrieve its related trace and inspect that service's local timeline.
7. **Verify the business outcome independently.** Check the source record, outbox event, ledger event, journal and audit trail as appropriate.

Useful event names in the current instrumentation include:

| Event / operation family | What it helps establish |
|---|---|
| `http.request.started` / `http.request.completed` | Inbound HTTP lifecycle and completion. |
| `tenant.context.resolved` | Trusted tenant/system context was resolved. |
| `database.transaction.started`, commit, rollback or begin failure | Transaction boundary and outcome. |
| `posting_rule.matched` | Posting-rule resolution reached a matching rule. |
| `ledger.journal.created` | Journal creation was recorded by the posting path. |
| `outbox.delivery.completed` | A delivery attempt completed; inspect its outcome and related response details. |
| Retry scheduling / terminal dead-letter events | Whether the dispatcher will retry or has stopped automatic delivery. |

These names are examples from current instrumentation, not a promise that every request emits every event. Consult the canonical [request tracing technical reference](docs/request-tracing.md) for the event model and instrumentation coverage.

### 5.7 Follow work across module, outbox and Books

Entry's services create their own local trace IDs. A downstream service records the caller's local trace ID as its `upstreamTraceId`; it does not reuse the caller's trace ID as its own trace-store key.

For an operational workflow that ultimately posts to Books, investigate the chain:

```text
Browser request
  clientTraceId
      |
      v
Owning module HTTP request
  server trace A
      |
      v
Module operation / transaction
      |
      v
Outbox event creation
      |
      v
Outbox dispatcher and delivery attempt
      |
      | outbound X-Trace-Id carries trace A
      v
Entry.Books HTTP request
  server trace B
  upstreamTraceId = trace A
      |
      v
Ledger-event validation
      |
      v
Posting-rule and control-account checks
      |
      v
Journal creation or explicit rejection
```

Use the trace export for trace A to retrieve linked downstream traces where available. Inspect trace B's own events for the actual Books-side outcome. The originating trace may show that delivery was attempted; only the Books trace and authoritative Books records can establish whether the event was accepted and posted.

When the downstream trace is not included in the export:

- Confirm the originating trace ID was propagated on the outbound request.
- Search the downstream service's trace diagnostics using its own diagnostic access and the upstream correlation value where supported by its operational UI/API.
- Compare timestamps, event IDs and safe request identifiers.
- Check whether the downstream trace is outside retention, belongs to a different tenant scope or was not persisted.

Do not assume that absence from one export means the downstream service was never called.

### 5.8 Worked investigation patterns

#### A. Browser receives HTTP 500

1. Copy the error banner details.
2. Record `serverTraceId` and `requestId`; retain `clientTraceId` for correlation.
3. Retrieve the server trace by `serverTraceId`.
4. Find the first failed span/event and inspect its parent and preceding events.
5. Search the server error log by `requestId` for the exception/stack.
6. Identify the owning module or shared service and verify the corresponding source record/transaction state.
7. Reproduce with a regression test after the cause is established.

Do not start by assuming the last controller named in the stack is the root cause. The trace may show the request was rejected earlier by middleware or failed in a downstream service.

#### B. Request is rejected by permissions

Inspect authentication, actor/duty resolution, tenant and ledger context, then the permission/authorisation rejection event or HTTP error. Confirm which principal made the request and which operation was attempted.

If no trace was created, check whether the request reached the tracing middleware and whether the caller can access diagnostics. Do not grant broad permissions to make the request pass. Establish the exact missing permission or duty and whether the architecture expects this actor to perform the operation at all.

#### C. Receivables operation succeeds but journal creation fails

Follow the Receivables request trace through the operational transaction and event/outbox creation. Then follow the outbound delivery to Books using the related downstream trace.

Determine which of these boundaries failed:

- Receivables did not commit the source operation.
- The source operation committed but no financial event/outbox record was created.
- The outbox event exists but dispatch did not run or failed.
- Books received the event but rejected authorisation, account ownership, period, validation or posting-rule checks.
- Books accepted the event but journal creation or a later invariant failed.

Inspect the corresponding source record, outbox state, Books ledger event, journal and audit history. A billing/operational user should not automatically be granted direct Books journal permissions to work around a failure in the trusted module posting path.

#### D. Outbox event is pending, failed or dead-lettered

Start with the trace for the operation that created the event, then inspect the dispatch attempt trace/events. Compare event ID, attempt count, last error, retry schedule and downstream response.

- **Pending with no dispatch attempt:** investigate dispatcher scheduling/availability and whether the event is eligible.
- **Repeated transient delivery errors:** investigate connectivity, target readiness and timeouts.
- **Deterministic Books rejection:** correct the underlying mapping, permission, period or domain configuration; repeated retries will not fix it.
- **Dead-lettered:** follow the owning module's documented recovery procedure after the cause is corrected.

Before dispatch/replay, verify whether Books may already have committed the event and confirm the original idempotency identity is preserved.

#### E. Books rejects a ledger event

Retrieve the Books-side trace, not only the originating module trace. Inspect event validation, posting-rule resolution, control-account ownership, account resolution and the explicit rejection code.

Then verify the source event, ledger, period, account mapping and control-account owner in Books. Treat a rejection as a domain result unless the trace and code establish an authorisation defect. Do not bypass the control or edit the posted ledger directly.

#### F. Browser reports a network failure and there is no server trace

The browser diagnostics ring can record `outcome: "network_error"` with a client trace ID but no server trace ID or request ID. This is intentional: no HTTP response was received, so the client must not invent server identifiers.

Investigate:

- Browser Network panel details (DNS, connection, TLS, CORS, proxy, blocked request and timing).
- Whether `/livez` responds from the same browser/network path.
- Reverse proxy/load balancer logs and upstream health.
- Server logs around the timestamp to establish whether the request reached the process.
- Whether the browser request was same-origin and passed through Entry's shared API client.

If the server received the request but the connection closed before the response, a server trace may still exist. Search by timestamp, request path, actor/context and available request logs; the browser simply did not receive its server trace ID.

A form validation failure that prevents `fetch` from running is different again: it has no HTTP request and therefore no server trace.

#### G. HTTP request succeeds but the accounting result is wrong or missing

A 2xx response and successful trace spans establish only that the instrumented operations completed according to their local outcomes. They do not prove the accounting result is correct.

Verify the source transaction, event payload identity, Books ledger event, journal lines, currency precision, debit/credit totals, accounting period, dimensions and audit trail. Use the trace to identify which code path ran; use the accounting records and invariants to establish correctness.

#### H. Request is slow or appears to hang

Compare span durations and identify the longest operation. Distinguish time spent in application code, SQLite transactions, outbound HTTP delivery and external dependencies. Check whether the HTTP request is waiting synchronously for work that should be asynchronous.

If a span has a start but no completion, consider process termination, missing instrumentation, queue/storage loss or an interrupted request. Do not assume the operation is still running solely because the completion event is absent.

### 5.9 Trace retention, missing events and limits

Tracing is deliberately best-effort and bounded so diagnostics cannot block accounting work.

- The durable trace writer is asynchronous. The HTTP request path enqueues events rather than waiting for SQLite writes.
- The bounded queue can drop new diagnostic events when full.
- Graceful shutdown drains queued writes; forced process termination can lose queued events.
- Events per trace and total retained traces are bounded; retention pruning can remove old traces.
- The in-process cache is bounded and is not a durable archive.
- A downstream service has its own local trace store and retention policy.

Therefore, a missing trace or event is not proof that a request or business operation did not occur. Correlate traces with HTTP logs, outbox state, source records, Books ledger events, journals and the audit trail.

### 5.10 Safe sharing and incident notes

When escalating an investigation, provide:

- Server trace ID, request ID and client trace ID where available.
- Approximate timestamp and timezone.
- HTTP method, path, status and structured error code.
- Affected module, tenant/system and ledger using non-sensitive identifiers.
- Earliest failed event/span, parent span and relevant preceding events.
- Related downstream trace IDs and their outcomes.
- Whether source record, outbox event, Books ledger event and journal exist.
- What was verified and what remains a hypothesis.

Diagnostic APIs require the relevant permissions and enforce tenant scope. Do not weaken those controls. Review exports and logs before sharing; redact credentials, tokens, cookies, customer details and financial payloads.

For the canonical response schema, storage/retention settings and instrumentation details, see [docs/request-tracing.md](docs/request-tracing.md). For the broader operational model and examples, see [docs/operations/request-tracing-guide.md](docs/operations/request-tracing-guide.md).

---

## 6. HTTP and API errors

Use the response's structured error code and message rather than diagnosing from the HTTP status alone. The same status can represent different failure boundaries.

| Status | Typical meaning | First checks |
|---|---|---|
| `400 Bad Request` | Malformed input, missing required fields or invalid header/parameter. | Response body, request payload shape, required headers and API contract. |
| `401 Unauthorized` | Missing, invalid, expired or revoked authentication. | Session state, sign-in, bearer-token validity and token expiry/revocation. |
| `403 Forbidden` | Authenticated principal lacks the required permission, duty or app entitlement, or a domain control forbids the action. | Structured error code, active duty, role, permission, ledger scope, app access and domain ownership. |
| `404 Not Found` | Resource/route not found, or a tenant-scoped resource intentionally not disclosed. | URL, resource ID, selected system/ledger and access scope. |
| `409 Conflict` | Current state prevents the operation or an explicit confirmation is required. | Existing resource state, period lock, duplicate/conflicting operation and response code. |
| `422 Unprocessable Entity` | Payload is syntactically valid but violates a domain or idempotency constraint. | Validation details, business rules and whether the idempotency key was reused with a different payload. |
| `429 Too Many Requests` | Rate limit reached. | `Retry-After` and `RateLimit-*` response headers; avoid tight retry loops. |
| `500 Internal Server Error` | Unexpected server-side failure. | Server trace ID, request ID, trace timeline and server logs. |
| `502/503/504` | Gateway, service availability or upstream timeout, depending on deployment. | Proxy, target service, readiness, network and downstream timings. |

### `APP_ACCESS_DENIED`

The signed-in user is not entitled to the requested application. In Entry.ERP, per-user app access is administered under **Settings → Users** by an appropriately authorised administrator.

Check the exact app entitlement and selected ERP/system. Do not grant broad all-app access merely to test whether the error disappears; grant only the required entitlement.

### `ADMIN_DUTY_REQUIRED`

The operation requires an administrative duty session. Switch to the appropriate duty using the supported UI and authenticate with the separate administrative credential where configured. Do not attempt to work around the duty boundary by changing request fields.

### `CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN`

A manual journal operation is attempting to post to a module-owned control account. The normal correction belongs in the owning subledger/module so the general ledger and subledger remain aligned. See [Section 8](#8-accounting-and-posting-problems).

### `CONTROL_ACCOUNT_OWNER_MISMATCH`

A posting or subledger event is targeting a control account owned by another module. Check the module's account mapping and the account's configured owner in Books. This is a domain ownership problem, not a transient network error.

### `CONTROL_ACCOUNT_CONFIRMATION_REQUIRED`

An operation that changes control-account configuration affects an account with a non-zero balance and requires explicit confirmation after reconciliation checks. Verify the balance and subledger tie-out before confirming.

### `Idempotency-Key` validation errors

Malformed or overlong keys can be rejected. Reusing a key with a different payload can return `422`. See [Section 10](#10-idempotency-and-repeated-requests).

### `429 Too Many Requests`

Entry applies rate limits to API traffic, including tighter limits for authentication/credential routes. Read `Retry-After` and the `RateLimit-*` headers. Back off rather than retrying in a tight loop. Do not disable rate limiting in a production environment to work around a client bug.

---

## 7. Authentication, permissions and duty

Permission failures are often architectural boundary failures, not simply a user needing a more powerful role. Diagnose the principal and the operation that was attempted.

### Check these in order

1. **Which identity made the request?** Human session, service token or managed integration identity?
2. **Which system/ERP and ledger are active?** Confirm the browser's selected context matches the resource.
3. **Which duty is active?** Operational Duty and Admin Duty are separate scopes.
4. **Which application is being accessed?** Check per-app entitlement for satellite applications.
5. **Which permission does the operation require?** Inspect the route/controller and permission contract; do not infer from the UI label.
6. **Is ledger scope restricting the principal?** Service tokens and users can be limited to specific ledgers.
7. **Is there a domain-specific control?** Module posting authority, control-account ownership, approval rules and period locks may apply after authentication and generic permission checks.

### A clerk can perform an operational task but posting fails

Do not assume the fix is to grant the user broad Books journal permissions.

A module can have its own operational permission and posting authority, while Books remains the financial authority. The module's authorised workflow should produce a trusted financial event; Books validates the event, producer identity, tenant/ledger context, account ownership, posting rules and accounting period.

When the operational action succeeds but its financial posting fails:

- Capture the module request's server trace ID.
- Inspect the module's execution and outbox record.
- Follow the downstream delivery trace or response.
- Inspect the Books rejection code and the posting-rule/account configuration.
- Determine whether the failure is an incorrect permission boundary, a module configuration defect or a legitimate accounting rejection.

Do not grant `journal.create` to an operational user as a reflexive workaround. That can erase the intended separation between operational authority and financial posting authority.

### Service token or integration identity failure

Check:

- Token has not expired or been revoked.
- Token was copied in full and is sent as `Authorization: Bearer ...`.
- Required permission is included in the token's granted scope and was held by the issuer.
- Requested ledger is within the token's allowed ledger scope.
- Integration capability tier and app entitlement allow the operation.
- The token is being used for the intended environment and system.

Raw service-token secrets are shown only when created. Do not put them in logs, bug reports or source control. Rotate/revoke a compromised token rather than attempting to recover its secret from the database.

---

## 8. Accounting and posting problems

Accounting symptoms require evidence from the source module and Books. A successful UI action, HTTP 2xx response or completed trace is not sufficient proof that the expected journal exists and is correct.

### A transaction appears saved but no journal is visible

Trace the workflow through its actual boundaries:

1. Confirm the operational/source record exists and is in the expected state.
2. Check whether the module created a financial event or outbox item.
3. Inspect the event's delivery status, attempts, last error and next retry where exposed.
4. Confirm the Books ledger event was accepted.
5. Confirm the expected journal entry exists in the correct system, ledger and period.
6. Confirm debit/credit totals, accounts, dimensions and source references.
7. Check the audit trail for the actor, duty and relevant state transitions.

If there is no outbox record, investigate the module's transaction and event-creation boundary. If there is an outbox record but no Books event, investigate delivery and Books validation. If Books accepted the event but the journal is absent, inspect the Books posting path and its authoritative records.

### Posting-rule or account-mapping rejection

Check the exact error returned by Books and the resolved posting rule. Verify:

- The correct rule set is active for the system, module and transaction type.
- The source event has the expected account/category/tax identifiers.
- Required accounts exist and are active.
- Control accounts are owned by the expected module.
- The target ledger and accounting period are correct.
- Required dimensions and tax treatment are valid.

A posting-rule rejection is not automatically a permission problem. Do not change the actor's role until the failed authorisation check is identified in evidence.

### Period locked or closed

A period lock is an accounting control. Verify the transaction date, active fiscal calendar and period status. If the transaction legitimately belongs in a locked period, follow the authorised period-adjustment or reopening process. Do not alter dates merely to force a posting through.

### Control-account posting or reversal rejected

Module-owned control accounts are not ordinary manual posting destinations. Operational adjustments should be recorded in the owning module, which then produces the appropriate financial event.

For an exceptional manual override, verify that the account permits overrides, the actor has the dedicated permission, the override category is allowed and the justification is meaningful. Overrides are audited. Never disable control-account enforcement as a routine repair.

### Journal is duplicated or appears more than once

Do not immediately delete or void either journal. First establish:

- Whether there are genuinely two distinct source transactions.
- Whether the same event was delivered more than once.
- Whether idempotency was applied with the same key and payload.
- Whether two different keys were incorrectly generated for retries of one logical operation.
- Whether the duplicate is only a UI/reporting presentation issue.

Use source references, event IDs, idempotency records, trace IDs and the immutable audit trail. If a posted journal is genuinely incorrect, use the supported reversing/correcting workflow. Posted entries are not silently edited or hard-deleted.

### Subledger and control-account balances do not agree

Use the relevant control-account tie-out/reconciliation report. Confirm the selected system, ledger, date range and owning module. Identify the earliest unmatched source event or journal and inspect its trace and audit history. Do not post a balancing journal directly to a module-owned control account simply to make the report agree.

### Precision or rounding discrepancy

Entry's accounting paths use explicit currency precision and integer minor-unit handling; do not use floating-point calculations to patch a balance. Compare the source amount, currency minor-unit scale, conversion/rounding rule, tax calculation and posted journal lines. A one-cent difference may still indicate a real invariant or rounding-boundary defect. Preserve the exact inputs and expected calculation in a regression test.

---

## 9. Outbox, integrations and background work

Entry uses transactional outbox patterns so operational changes and the intent to deliver corresponding financial events can be committed together. Dispatch and downstream posting happen after that transaction boundary.

### An event remains pending

Check:

- Is the dispatcher running for the owning module?
- Is the event eligible for dispatch, or is it scheduled for a later retry?
- Is the target Books base URL correct and reachable?
- Are the required credentials, module identity and signing/authentication context valid?
- Does the Books endpoint respond, and what structured error does it return?
- Is there a trace for the delivery attempt?

Do not assume every module exposes the same outbox endpoint or queue screen. Use the owning module's UI/API documentation and current route implementation.

### An event is repeatedly failing

Read the actual `lastError`/response code and attempt history. Distinguish transient failures (network interruption, service unavailable) from deterministic failures (invalid event, missing account mapping, permission, period lock or ownership mismatch).

A deterministic failure will not be fixed by repeatedly retrying the same event. Correct the underlying cause through the owning module's supported configuration and then use its documented retry/dispatch action.

### An event is dead-lettered

A dead-letter state generally indicates that automatic retry has stopped because the dispatcher considers the failure non-transient or the retry policy has been exhausted. Inspect the stored error, retry metadata and module-specific recovery contract.

For example, `CONTROL_ACCOUNT_OWNER_MISMATCH` is a deterministic Books rejection: the target control account belongs to a different module. Correct the mapping/ownership through authorised configuration, then use the documented recovery operation. Do not manually rewrite the outbox payload or delete the row.

### A delivery timed out: did Books commit?

A timeout does not prove the downstream operation failed. The receiver may have committed before the response was lost.

Before replaying:

1. Search Books for the event using its stable source/event reference and idempotency identity.
2. Check the original delivery trace and response if available.
3. Check the outbox attempt state.
4. Confirm the retry will use the same logical idempotency identity and unchanged payload.
5. If commit state cannot be established, stop and investigate rather than generating a new key.

### Cross-module / outbox / Books investigation

Use the trace chain to identify where the work stopped:

- Browser request and API trace.
- Owning module's domain operation.
- Outbox event creation and dispatch.
- Downstream Books ledger-event acceptance.
- Posting-rule resolution and journal creation.

A downstream service has its own local trace ID. Follow `upstreamTraceId` and related-trace export rather than expecting every service to share one trace-store key. See [Section 5](#5-request-tracing-browser-to-server).

### Webhook or external integration delivery

For outbound webhooks, inspect the delivery attempt, target response, retry state and signature validation. Confirm the receiving system verifies the configured HMAC signature and that secret rotation is coordinated. Never disable signature verification as a troubleshooting shortcut.

For inbound integrations, inspect the integration identity, capability tier, credential state, request correlation and reconciliation results. Keep external references separate from Entry's internal ledger and trace identifiers.

---

## 10. Idempotency and repeated requests

Idempotency protects mutating requests from duplicate effects when clients retry after uncertain outcomes. It is not a substitute for checking business state.

### Expected behaviour

For supported mutating `/api/v1/*` requests, Entry uses an `Idempotency-Key` scoped to the actor, method and path. Replaying the same key with the same canonical payload can return the original response (with `Idempotent-Replayed: true`). Reusing the same key with a different payload is rejected rather than silently treating the new payload as the old operation. Server errors are not cached as successful idempotent results.

### Correct client behaviour

- Generate a key for one logical mutation.
- Reuse that same key only when retrying that same logical operation with the same payload.
- Do not generate a fresh random key for every network retry.
- Do not reuse a key for a different invoice, payment, journal or changed payload.
- Treat an uncertain network outcome as uncertain; query authoritative state before deciding whether to retry.

### Common failure: same key, changed request

A `422` after an earlier validation response can be caused by reusing an idempotency key for a different payload. The idempotency middleware may replay the original result before the business handler runs. In that situation, changing server-side business logic will not fix the replayed response.

Inspect the request key, method, path, canonical payload and original stored response. A new key is appropriate only for a genuinely new logical operation—not as a way to bypass a failed operation whose commit state is unknown.

### Common failure: duplicate business operation

Check whether the client generated different keys for retries, whether a form allowed duplicate submission, and whether two independent callers initiated the same action. Verify the resulting source record and journal before correcting anything.

For implementation details, see [ARCHITECTURE.md](ARCHITECTURE.md) and the idempotency middleware.

---

## 11. SQLite, migrations and transaction failures

Entry uses SQLite and `node:sqlite`. In catalog deployments, the catalog and bookkeeping systems are isolated databases; other services may have their own database files. Identify the database that owns the failing record before inspecting it.

### `SQLITE_BUSY` / database is locked

Possible causes include concurrent writers, a long-running transaction, another process accessing the same file, or storage contention.

- Capture the stack trace and database/system context.
- Check whether more than one Entry process is using the same data directory.
- Check for long-running operations and external tools holding the database.
- Confirm the filesystem supports SQLite's locking/WAL requirements.
- Avoid deleting `-wal` or `-shm` files while the database is open.

Do not resolve locking by copying a live database file without a consistent backup mechanism.

### `cannot start a transaction within a transaction`

SQLite does not support nested `BEGIN` statements on one connection. Entry's shared transaction helper is savepoint-aware and tracks nested transaction depth.

If this error occurs:

1. Capture the full stack and identify the database connection.
2. Find the outer transaction and the nested helper/controller/model call.
3. Check for raw `BEGIN`/ `COMMIT` calls bypassing the shared transaction helper.
4. Check every exception path for correct rollback/release behaviour.
5. Add a regression test that exercises the actual nested call sequence.

Do not paper over the issue by silently skipping a transaction when one is already active. Nested operations need savepoint semantics or a clearly defined transaction owner.

### `no such table` / `no such column`

First establish which database file and schema version the failing request used. Then check:

- Was this a newly provisioned system or an upgraded existing one?
- Did startup/provisioning execute the migration for this database type?
- Is the application opening the intended data directory?
- Are multiple code versions sharing one data directory?
- Did migration execution fail earlier in startup logs?

Do not assume restarting always runs a missing migration. Confirm the migration is registered and is applied to both new and existing database creation paths. Never manually add a production column without understanding the migration sequence and schema invariants.

### Inspect SQLite read-only

Use the actual configured data directory, not a hard-coded developer path.

```bash
# Locate likely database files under a known data directory
find "$DATA_DIR" -type f \( -name '*.db' -o -name '*.sqlite' -o -name '*.sqlite3' \) -print

# Open a selected database read-only
sqlite3 -readonly /path/to/database.db

# Inside sqlite3:
.tables
.schema
PRAGMA integrity_check;
.quit
```

For a quick one-shot inspection:

```bash
sqlite3 -readonly /path/to/database.db 'PRAGMA integrity_check;'
```

Use the correct database for the question: catalog identity/system registry, the target bookkeeping system, or a module's own store. Do not assume a table exists in every database.

### WAL files and database copies

SQLite may use write-ahead logging. A live database can have associated `-wal` and `-shm` files. Copying only the main `.db` file while writes are active can produce an incomplete backup. Prefer Entry's backup workflow or stop the application cleanly before copying the complete data directory.

### Database integrity failure

Stop unnecessary writes and preserve a copy of the affected data directory before attempting repair. Record the exact `PRAGMA integrity_check` output and the service logs. Do not run destructive repair commands against the only copy of the database. Restore from a known-good backup only after determining the affected system and the expected data-loss window.

---

## 12. Installation, configuration and service management

### Runtime prerequisites

The current documented runtime is Node.js **22.5 or later**, because Entry uses built-in `node:sqlite`. Check the version used by the service process, not only the version in an interactive terminal.

```bash
node --version
which node
npm --version
```

A service manager may have a different PATH from your shell. If the service starts with an older Node.js version, correct the service installation/runtime path and restart it using the documented service scripts.

### Start Entry in the foreground

From the repository root:

```bash
npm install
npm start
```

For development with Node watch mode:

```bash
npm run dev
```

The foreground terminal is the primary log source for these modes.

### Service management scripts

The repository provides helper scripts. From the installation/repository directory:

```bash
./scripts/start-entry.sh status
./scripts/start-entry.sh restart
./scripts/start-entry.sh stop

./scripts/install-service.sh --status
./scripts/install-service.sh --restart
```

The service installer also supports uninstalling the registered service:

```bash
./scripts/install-service.sh --uninstall
```

Use the helper scripts for the installed deployment where possible. A manually invoked `launchctl` or `systemctl` command must use the actual unit/label installed on that machine.

### Common macOS LaunchAgent checks

```bash
launchctl print "gui/$(id -u)/com.entry.bookkeeping"
lsof -nP -iTCP:3000 -sTCP:LISTEN
```

If the LaunchAgent is confirmed to have that label, it can be restarted with:

```bash
launchctl kickstart -k "gui/$(id -u)/com.entry.bookkeeping"
```

Do not assume this label or port if the installation was customised.

### Common Linux systemd checks

```bash
systemctl --user status <entry-unit>
journalctl --user -u <entry-unit> -n 200 --no-pager
```

Use `sudo systemctl` / `sudo journalctl` for a system-wide unit. Replace `<entry-unit>` with the installed unit name.

### Port already in use

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
```

Identify the process before stopping it. Do not kill an arbitrary process simply because it owns the expected port; it may be another Entry instance or a different application.

### Host binding and LAN access

The documented defaults are `PORT=3000` and `HOST=127.0.0.1`. Binding to `0.0.0.0` makes the service reachable on network interfaces and should only be used with appropriate network controls and HTTPS/reverse-proxy configuration. Do not expose an unauthenticated or development instance to an untrusted network.

### Data directory

The `DATA_DIR` setting can place persistent data outside the repository. When a system appears empty or old after an update, verify the service's effective data directory before assuming records have been lost.

Do not create a second data directory or copy database files over the active directory as an exploratory fix.

### First-run administrator setup

Fresh installations do not use predictable `admin/admin` credentials. The first named administrator is created using the one-time setup token or the documented initial-admin environment variables.

If first-run setup cannot complete:

- Confirm this is actually a fresh installation and identify its effective data directory.
- Check startup logs for setup-token publication/recovery diagnostics; the raw token must never be copied into logs.
- Locate the token in the configured data directory (the documented default for a repository installation is under `src/data`; a custom `DATA_DIR` changes the Catalog location; a Books token is beside its Books database).
- Check that the token file is a regular non-symlink file, owned by the service user and private (`0600` on POSIX).
- For automated setup, verify the required `ENTRY_INITIAL_ADMIN_USERNAME`, `ENTRY_INITIAL_ADMIN_NAME` and `ENTRY_INITIAL_ADMIN_PASSWORD` values are present in the service environment at first boot.

If startup reports incomplete or conflicting initial administrator configuration, check that `ENTRY_INITIAL_ADMIN_USERNAME` and `ENTRY_INITIAL_ADMIN_PASSWORD` are both present, or use the complete legacy `ENTRY_ADMIN_USERNAME` / `ENTRY_ADMIN_PASSWORD` pair. Do not mix mismatched new and legacy credential pairs. Optional name and email fields do not replace the required pair. Correct the service environment and restart; validation fails before Books schema mutation and never prints credential values.

#### Interrupted token publication and restart recovery

Books and Catalog publish the exclusive, private token file **before** committing its SHA-256 hash. If publication fails, startup fails closed and the hash is not committed. If the process stops after file publication but before the database commit, the next startup validates and adopts that same private file, then commits its hash; it does not generate a replacement token.

If an older installation has a committed token hash but no token file, set `ENTRY_SETUP_TOKEN` to the **original raw token** and restart. Entry recreates the file only when that value matches the committed hash. A missing value, mismatched value, unsafe file, or file/hash mismatch is rejected without changing the stored hash or overwriting an existing entry. If the original token is unavailable, stop and preserve the database and data directory for controlled recovery; do not clear the hash or invent a replacement while delivery of the original token is uncertain.

#### Legacy Books users-schema upgrade and atomic bootstrap

A legacy Books database may need its `users.role` or `users.theme` table constraint rebuilt. SQLite requires `PRAGMA foreign_keys = OFF` to be set outside an active transaction, so Entry performs the additive users-column preparation and the required role/theme table rebuilds as migration-only preflight steps before the main Books schema transaction. These preflight steps do not seed the initial administrator or initialize the `system_settings` row or setup-token hash.

The main Books schema transaction then runs auth/bootstrap. Initial administrator insertion, `system_settings` initialization and setup-token hash changes commit together or roll back together. If bootstrap fails, the already-completed schema migration remains valid and restartable, but no partial administrator/settings/token-hash bootstrap is left behind. Restart retries the bootstrap against the migrated schema.

If the setup-token file was published before a database transaction failure, keep it in place: the interrupted-publication recovery procedure above validates and adopts that same private file on restart. Do not manually remove or replace it, edit the users table, or copy database files as a recovery shortcut.

#### Books token-file retirement after administrator creation

After Books first-run setup commits the initial administrator, the setup token is no longer accepted because an administrator now exists. Entry then verifies that the private token file is the same credential represented by the stored hash and removes that file. The hash is retained only as a cleanup-verification marker until deletion succeeds or the file is confirmed absent.

If file retirement fails, Books keeps the administrator active, emits a warning containing the token-file path and a filesystem error code (never the raw token), and leaves the hash marker in place. After correcting the underlying permission or I/O problem, restart Entry: startup retries removal only when the path is still a regular, non-symlink, service-owned private file and its contents match the marker. The marker is cleared only after successful deletion or confirmed absence.

A legacy installation may already have an empty hash while a stale token file remains from an earlier silently ignored cleanup failure. Entry warns and preserves that file because the original hash is unavailable to prove its identity. Stop Entry, inspect the exact path from the warning, and remove it manually only after confirming it is the reserved stale Books setup-token file. Do not follow or remove a symlink, do not delete an unverified replacement, and do not include token contents in support material. Catalog's separate guarded unlink behavior is unchanged by #706.

Do not post the setup token or initial password in a support issue or log excerpt.

### OCR helper cache and temporary files

The compiled Apple Vision helper is a disposable, source-versioned build artifact; it is not part of the accounting data directory or the application release. Entry stores it in the operating-system cache location:

- macOS: `~/Library/Caches/Entry/ocr`
- Linux standalone: `${XDG_CACHE_HOME:-$HOME/.cache}/entry/ocr` (a relative `XDG_CACHE_HOME` is ignored)
- Linux systemd: `${CACHE_DIRECTORY}/ocr`; the Entry units allocate `CacheDirectory=entry` so the helper cache remains writable even with `ProtectSystem=strict`.
- Windows: `%LOCALAPPDATA%/Entry/Cache/ocr`

The binary filename includes a digest of the Swift helper source, operating system and CPU architecture. A source change therefore gets a new cache entry rather than reusing a potentially incompatible binary. Old cache entries are disposable and can be removed while Entry is stopped; do not remove them while an OCR request is compiling or executing the helper. No OCR cache files are stored under `DATA_DIR` or the versioned release directory.

Each receipt request uses a separate directory under the operating-system temporary directory. Entry removes it after success or failure, including a failure while initially writing the uploaded receipt. If the operating system prevents temporary-directory cleanup, investigate the relevant OS temporary storage and permissions; do not redirect OCR request files into the persistent accounting data directory.

### Optional OCR dependency missing

Receipt OCR uses optional local tools. On macOS:

```bash
brew install tesseract poppler
```

On Ubuntu/Debian:

```bash
sudo apt-get update
sudo apt-get install tesseract-ocr poppler-utils
```

If OCR alone fails while ordinary uploads work, check whether the executable tools are installed and visible in the service process PATH. Missing OCR packages should not be diagnosed as a general accounting/database outage.

---

## 13. Tests and GitHub Actions failures

Run tests from the repository root using the Node.js version in `.nvmrc`.

### Local commands

```bash
# Install exactly the dependency versions recorded in the lockfile
npm ci

# Complete Node.js test suite
npm test

# Accounting correctness suite
npm run test:accounting

# Compatibility matrix drift check
npm run check:compatibility

# Playwright browser acceptance tests
npm run test:e2e
```

For a focused regression, run the specific test file with Node's test runner:

```bash
node --test test/<relevant-test-file>.test.js
```

Use the actual filename in the repository. Do not assume a test file exists based on a feature name.

### Current GitHub Actions CI jobs

The workflow `.github/workflows/ci.yml` currently has two main jobs:

1. **Node.js test suite**
   - Checks out the repository and sets up the Node version from `.nvmrc`.
   - Installs Poppler and Tesseract system packages.
   - Runs `npm ci`.
   - Runs shared outbox/stock dispatch tests in isolation.
   - Runs Receivables module regression tests in isolation.
   - Runs the test-file diagnostic script.
   - Runs the complete `npm test` suite.

2. **Playwright browser acceptance smoke tests**
   - Runs in the Playwright 1.57.0 Noble container image.
   - Installs npm dependencies and verifies the preinstalled Chromium browser.
   - Runs `npm run test:e2e`.
   - Uploads Playwright diagnostics as an artifact when available, including on failure.

The workflow runs on pushes to `main` and `feature/**`, and on pull requests targeting `main`. Concurrency cancellation means a run can be cancelled when a newer commit supersedes it; a cancelled run is not a successful verification.

### Diagnose a failed CI run

1. Open the failing workflow run in GitHub Actions.
2. Identify the failed job and the first failed step.
3. Read the complete relevant error output and the test name/file/line.
4. Distinguish a real assertion failure from setup, dependency, timeout, browser or environment provisioning failure.
5. Reproduce the smallest relevant test locally using the same Node version.
6. Run the affected test in isolation, then the complete suite.
7. Fix the underlying cause and add/adjust a regression test where appropriate.
8. Push the fix and wait for CI on the latest commit SHA. A previous green run does not verify a newer commit.

### Common CI failure categories

| Failure | Investigation |
|---|---|
| OCR executable missing | Confirm the workflow installed Tesseract/Poppler and that the test sees them on PATH. |
| Playwright browser launch fails | Check the container image/package version alignment and browser launch verification step. |
| Container/service setup timeout | Inspect the first provisioning failure and service readiness; do not change test assertions to hide infrastructure failure. |
| Test passes alone but fails in full suite | Look for shared state, open handles, leaked timers, fixed ports, shared DB paths, test-order dependencies and parallelism assumptions. |
| Intermittent SQLite failure | Check database isolation, transaction cleanup, concurrent writers and fixture teardown. |
| Assertion fails after an API response | Inspect the actual response, server trace and fixture setup; do not weaken the assertion without establishing the intended contract. |
| Failure only in browser acceptance tests | Inspect Playwright report, traces/screenshots/videos where generated, browser console and network requests. |

### Test isolation and fixtures

Tests should use isolated temporary data locations and deterministic fixtures. When a test fails only after another test, investigate leaked state and incomplete cleanup rather than relying on test ordering. When a request is rejected before its handler runs, inspect middleware such as authentication, idempotency and request validation before changing the controller under test.

---

## 14. Safe recovery and data protection

### Before any recovery action

- Preserve the relevant logs and trace IDs.
- Record the affected system, ledger, module and approximate time.
- Identify whether the operation committed.
- Confirm the source record, event, journal and audit state.
- Take a consistent backup before database-level repair.
- Use the supported UI/API recovery path and an authorised actor.
- Record what was changed and verify the result afterward.

### Backups

Entry's catalog/system model has more than one persistent database and may include attachments and module-specific data. A backup of only one database may not be a complete application backup.

Use the per-system **Backup (.zip)** workflow in Catalog Admin where applicable. For a full server backup, follow the installation guide and stop Entry cleanly before copying the entire configured data directory, unless using a documented consistent backup mechanism.

Keep backups protected: they can contain financial, personal and operational data. Verify that a backup can be read and that the restore procedure is understood before relying on it.

### Restore or migration failure

Do not repeatedly retry a partially completed restore into the live data directory. Preserve the current state, inspect the restore/migration logs, identify which databases were changed and use a known-good backup in a controlled recovery plan.

### Actions to avoid

- Do not edit posted journal rows directly.
- Do not delete outbox records to clear a queue.
- Do not generate a new idempotency key to force a duplicate retry.
- Do not bypass RBAC, duty separation, approval rules, period locks or control-account ownership.
- Do not delete SQLite WAL/SHM files while the database is open.
- Do not run migrations manually without understanding the schema version and migration order.
- Do not expose raw database files, credentials, trace exports or customer data in public bug reports.

---

## 15. Preparing a useful bug report

A useful report makes it possible to reproduce the issue and follow the request across subsystem boundaries without exposing secrets.

Include:

1. **Expected result:** what should have happened.
2. **Actual result:** what happened, including the exact UI message or API error code.
3. **Reproduction steps:** numbered steps from a clean starting state.
4. **Time and timezone:** approximate timestamp and timezone.
5. **Environment:** Entry commit/version, Node version, operating system, deployment mode (foreground, LaunchAgent, systemd), and whether this is single-DB or catalog mode.
6. **Context:** affected system/ERP, ledger, module and active duty. Use non-sensitive identifiers where possible.
7. **HTTP evidence:** method, path, status, response error code and relevant non-secret response fields.
8. **Correlation:** client trace ID, server trace ID and request ID, when available.
9. **Trace evidence:** relevant trace events/spans and the earliest observed failure.
10. **Logs:** short, relevant excerpts around the request; redact tokens, cookies, passwords, personal data and financial payloads.
11. **Authoritative state:** whether the source record, outbox event, ledger event and journal exist. Include safe IDs/statuses, not full customer data.
12. **What has already been tried:** reload, service restart, retry, configuration change, and the result of each.

### Redaction checklist

Before sharing, remove:

- Passwords, setup tokens, session cookies, bearer tokens and API secrets.
- HMAC/webhook signing secrets and private keys.
- Customer/supplier personal details and contact information.
- Bank details, payment credentials and unnecessary financial payloads.
- Full database files and attachment contents.
- Any trace/event fields that could identify a person or expose confidential business information.

A sanitised diagnostic export is a useful starting point, not a guarantee that every field is safe to disclose. Review it before sharing.

---

## 16. Related documentation

- [INSTALL.md](INSTALL.md) — prerequisites, installation, first-run setup, service management, configuration and backups.
- [ARCHITECTURE.md](ARCHITECTURE.md) — runtime architecture, database modes, request pipeline, accounting invariants and frontend structure.
- [SECURITY.md](SECURITY.md) — authentication, permissions, duty separation, service tokens, transport security and security reporting.
- [Request tracing technical reference](docs/request-tracing.md) — trace schema, event model, API, persistence, context and retention.
- [Request tracing operations guide](docs/operations/request-tracing-guide.md) — operational trace lookup, interpretation, export and browser correlation.
- [OpenAPI 3.1 contract](docs/openapi/v1.json) — current machine-readable API contract.
- [AGENTS.md](AGENTS.md) — engineering, accounting-invariant and security rules for contributors.
- [CI workflow](.github/workflows/ci.yml) — authoritative GitHub Actions job definitions.

If this guide conflicts with the current implementation or canonical technical/API documentation, verify the behaviour against the current code and update the documentation rather than relying on stale instructions.
