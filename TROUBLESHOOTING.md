# Troubleshooting Entry

Use this guide when an action appears to do nothing, a form fails to save, or the server stops responding.

---

## 1. Quick Triage Checklist

1. **Check the UI Error Banner & Request ID:** Any `5xx` API failure automatically displays a global alert banner with the HTTP status, error code, `requestId` (`X-Request-Id`), and a **Copy Error Details** button.
2. **Use Central Diagnostics & Error Logs:** Open **Entry.ERP (`/erp`) → Diagnostics & Logs** (`GET /api/v1/erp/diagnostics`) or **Settings → Audit Trail → System Diagnostics** (`GET /api/v1/diagnostics`, requires `audit.view`) to view module `/health` status across `Entry.Books`, `Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`, and `erp.leasing`, inspect resolved log paths (`~/Library/Logs/entry.err.log`, `~/Library/Logs/entry.out.log`), search recent errors by `requestId`, and export a sanitized diagnostic JSON bundle.
3. **Check Health & Multi-DB Readiness:** Query `GET /livez` (process liveness), `GET /readyz` (catalog + bounded per-system probes), `GET /readyz?system=<slug>` (targeted bookkeeping system health), or `GET /<module>/health` (`/leases/health`, `/loans/health`, `/stock/health`, `/payroll/health`, `/leasing/health`).
4. **Check the server error log:** Inspect the `launchd` error log (`~/Library/Logs/entry.err.log`) for the matching `requestId` and stack trace.

---

## 2. Finding Logs on macOS (`launchd`)

When `Entry` runs as a background LaunchAgent (`com.entry.bookkeeping`), `stdout` and `stderr` are written to `~/Library/Logs/`:

| Log File | Contents |
| :--- | :--- |
| `~/Library/Logs/entry.err.log` | Uncaught exceptions, SQLite errors, stack traces, and `5xx` structured error logs |
| `~/Library/Logs/entry.out.log` | Server startup messages, listening port, and standard request logs |

### Common Log Commands

```bash
# View the last 80 lines of errors
tail -n 80 ~/Library/Logs/entry.err.log

# Stream errors live while reproducing an issue in the browser
tail -n 20 -f ~/Library/Logs/entry.err.log

# Search for a specific request path or HTTP status
grep -n "500" ~/Library/Logs/entry.err.log
```

### Managing the `launchd` Service

```bash
# Check service status and PID
launchctl print "gui/$(id -u)/com.entry.bookkeeping"

# Confirm Node is listening on port 3000
lsof -iTCP:3000 -sTCP:LISTEN

# Restart the service after code or config changes
launchctl kickstart -k "gui/$(id -u)/com.entry.bookkeeping"
```

---

## 3. Common Symptoms & Fixes

### Clicking a Save / Submit Button Does Nothing

* **Cause:** A client-side validation guard returned early without displaying a message, or the API returned a `4xx`/`5xx` error that was caught without updating the UI.
* **Diagnosis:**
  1. Open DevTools (`Cmd + Option + I`) → **Network**.
  2. Click the button again.
  3. If **no request appears**, a required input (such as a positive dollar amount or valid date) failed client-side validation.
  4. If a **red request (`400`, `404`, `409`, `500`) appears**, click it and inspect the **Response** tab, then check `~/Library/Logs/entry.err.log` for the server stack trace.

### `500 Internal Server Error` — `cannot start a transaction within a transaction` (`ERR_SQLITE_ERROR`)

* **Cause:** SQLite (`node:sqlite`) does not allow nested `BEGIN` statements on the same database connection, or a prior failed statement did not execute `ROLLBACK` before throwing.
* **Diagnosis:** Check `~/Library/Logs/entry.err.log` for the controller/model stack frame calling `BEGIN` while `db.isTransaction` is already `true`.
* **Fix:** Guard transaction boundaries with `if (!db.isTransaction)` (or use `SAVEPOINT`) and ensure `ROLLBACK` runs inside a `try/catch` block on failure.

### `500 Internal Server Error` — `no such table` or `no such column` on a New System

* **Cause:** A newly created bookkeeping system database was initialized without running an upgrade migration that was only applied to existing databases.
* **Fix:** Restart the service (`launchctl kickstart -k "gui/$(id -u)/com.entry.bookkeeping"`) to trigger startup schema checks, or verify that base system initialization runs all idempotent `PRAGMA table_info(...)` and `CREATE TABLE IF NOT EXISTS` migrations.

### `403 APP_ACCESS_DENIED` on a Satellite App (`/leases`, `/loans`, `/stock`, `/payroll`, `/leasing`)

* **Cause:** The signed-in user's account has `allAppsAccess: false` and does not include that app key in `user_app_access`.
* **Fix:** Sign in under **Admin Duty**, open **Settings → Users**, edit the user, and enable the required app under **Entry.ERP App Access** (or set to **All Entry.ERP apps**).

### Standalone `erp.leasing` Outbox Events Stuck in `pending`, `failed`, or `dead_letter`

* **Diagnosis:** Query `GET /leasing/api/v1/outbox` (or inspect the **Financial Outbox Queue** table at `/leasing`) to see `status`, `lastError`, `attempts`, and `requestId`. Verify `erpBooksBaseUrl` in `GET /leasing/api/v1/config` points to your running `Entry.Books` instance and that `POST /api/v1/ledger-events` accepts the caller's credentials and open accounting period.
* **Dead-Lettered (`CONTROL_ACCOUNT_OWNER_MISMATCH`):** If an outbox row transitions to `dead_letter` (with `next_retry_at = NULL`), the target account in `Entry.Books` is a control account owned by a different module (e.g., `entry.stock` instead of `entry.lease`). Automatic retries are intentionally halted because retrying will never succeed until the account mapping or control-account owner is corrected under **Admin Duty** in `Entry.Books`.
* **Fix:** Correct the configuration, account mapping, or period lock, then trigger `POST /leasing/api/v1/outbox/dispatch` (or click **Post Pending Events to Entry.Books**). Idempotency keys guarantee safe replay with zero duplicate journal entries.

### `403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` or `403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`

* **Cause:** A user attempted to manually post to or manually void a journal entry touching a module-owned control account (such as Lease Liability or Right-of-Use Asset).
* **Fix:** Record the operational adjustment or compensating event inside the owning subledger module (e.g., **Entry.Lease**) so the GL and subledger remain reconciled. For legitimate auditor or migration adjustments, an authorized Approver/Owner/Controller/Accountant (`books:control_account_override`) may enable the **Control Account Override** toggle, select an override category, and enter a justification (minimum 10 characters) when `allow_manual_override` is enabled on the account.

### `409 CONTROL_ACCOUNT_CONFIRMATION_REQUIRED` or `403 ADMIN_DUTY_REQUIRED` When Editing Chart of Accounts

* **Cause:** Changing `isControlAccount`, `ownerModuleKey`, `ownerModuleGuid`, or `allowManualOverride` requires an **Admin Duty** session. If enabling `isControlAccount` on an account with an existing non-zero balance, `Entry.Books` returns `409 CONTROL_ACCOUNT_CONFIRMATION_REQUIRED` as a safety guardrail.
* **Fix:** Sign in under **Admin Duty**, verify the account balance ties to the owning subledger (or review **Reports → Control Account Tie-Out**), and re-submit with `confirmNonZeroBalance: true` (or confirm the prompt in the Edit Account dialog).

### Firefox Console Warning: `Security Error: Content at http://localhost:3000/ may not load or link to file:///.`

* **Cause:** Firefox blocks resolving local `file:///` stack-trace paths or source maps returned from an `http://localhost:3000/` origin.
* **Diagnosis:** This warning is a side effect of an error response—not the root cause. Look at the **Network** tab response body or `~/Library/Logs/entry.err.log` for the underlying `4xx`/`5xx` error.

---

## 4. Inspecting SQLite Databases Directly

If you need to verify stored rows or schema state without modifying data:

```bash
# List SQLite database files in the repo/data directory
find /Users/christophersherlock/repos/entry -maxdepth 3 -name "*.sqlite*" -o -name "*.db"

# Open a database in read-only mode
sqlite3 -readonly /path/to/ledger.sqlite ".tables"
```

---

## 5. Information to Include When Filing a Bug Report

1. **Request ID / Timestamp:** The correlation ID from the UI error banner or `timestamp` from `entry.err.log`.
2. **HTTP Method, Path & Status:** e.g., `POST /api/v1/novated-leases/accounts/1/schedules?ledgerId=1` (`500`).
3. **Stack Trace:** The relevant error block from `~/Library/Logs/entry.err.log` (with any passwords or session tokens redacted).
4. **Reproduction Steps:** System currency/accounting method, active screen, and form values entered.
