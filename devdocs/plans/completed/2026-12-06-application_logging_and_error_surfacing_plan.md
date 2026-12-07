# Application Logging and Error-Surfacing Plan

This plan addresses silent UI failures, nested SQLite transaction errors, and log discoverability across **Entry** (Node.js/Express + SQLite running under macOS `launchd`).

---

## Goals

1. **Eliminate silent failures in the UI:** Every validation block and failed API request (`4xx`/`5xx`) must surface a clear message to the user.
2. **Prevent nested transaction crashes:** Make SQLite transaction management re-entrant and safe against mid-transaction failures.
3. **Correlate UI errors with server logs:** Attach a `requestId` to API responses and structured log entries so issues can be traced quickly without manual guesswork.
4. **Make logs easy to find and inspect:** Document log locations (`~/Library/Logs/entry.err.log` and `~/Library/Logs/entry.out.log`) and provide an in-app diagnostics view for administrators.

---

## 1. Stop Nested SQLite Transaction Crashes

* **Introduce a shared `withTransaction(db, fn)` helper:** Replace ad-hoc `BEGIN` / `COMMIT` / `ROLLBACK` statements in models (starting with `src/models/finance/novated-lease.js` around `addScheduleItem`) with a helper that checks `db.isTransaction`.
* **Use `SAVEPOINT` when already in a transaction:** If `db.isTransaction` is already `true`, open and release/rollback a named `SAVEPOINT` instead of issuing another `BEGIN`.
* **Safe rollbacks on error:** Wrap `ROLLBACK` (or `ROLLBACK TO SAVEPOINT`) in `try/catch` inside `catch` blocks so a failed statement never leaves the SQLite connection stuck in an open transaction state for subsequent requests.

---

## 2. Add Request IDs and Structured Error Responses (`src/app.js`)

* **Generate a `requestId` per request:** Assign a short unique ID to each incoming request, set the `X-Request-Id` response header, and include `requestId` in request and error logs.
* **Centralize error logging to `stderr`:** In the Express error-handling middleware, emit a single structured JSON record to `stderr` (`~/Library/Logs/entry.err.log`) containing:
  * `timestamp` and `level: "error"`
  * `requestId`, `method`, `path`, and `statusCode`
  * `code`, `message`, and `stack`
* **Return a consistent JSON error envelope:** Respond with `{ error: { code, message, requestId } }` on API failures, and avoid returning raw `file:///` stack-trace paths to the browser outside development mode.

---

## 3. Surface Errors Clearly in the UI

* **Centralize API requests:** Route write/read calls through a shared fetch helper that parses non-`2xx` JSON responses and throws an error object containing `status`, `code`, `message`, and `requestId`.
* **Remove swallowed `catch` blocks:** Audit form submit handlers (including `+ Add Schedule Line` and `+ Add Vehicle` under **Operations → Novated Leases**) so errors are never caught and ignored.
* **Show inline validation and alert banners:**
  * Display clear field/form validation messages when client-side checks prevent submission (for example, non-positive amounts or invalid dates).
  * Render a visible error alert banner on failed requests showing the error message, HTTP status, `requestId`, and a **Copy Error Details** button.

---

## 4. Add an Admin Diagnostics Log Viewer

* **Expose a diagnostics endpoint/panel:** Provide an admin-only diagnostics view (under **Settings & Administration**) that:
  * Displays the resolved paths for `entry.err.log` and `entry.out.log` with one-click copy buttons.
  * Lists recent error entries and allows filtering or searching by `requestId`.
  * Supports exporting a sanitized diagnostic bundle (recent error logs, ledger/migration status, and app/runtime versions) with sensitive fields redacted.

---

## Rollout Order

1. **Documentation:** Add `TROUBLESHOOTING.md` and link to it from `README.md`.
2. **Backend & Transaction Safety:** Implement `withTransaction`, `requestId` middleware, and JSON error responses in `src/app.js` and `src/models/finance/novated-lease.js`, then restart `com.entry.bookkeeping`.
3. **Frontend Error Surfacing:** Update form submit handlers and error banners to display validation and API errors along with `requestId`.
4. **Admin Diagnostics:** Add the log viewer and diagnostic export panel for tracing issues directly in the app.