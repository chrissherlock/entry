You are refactoring this repository (`chrissherlock/entry`) so that **the first-party web UI (`public/*.js`) and external integrations consume the exact same public, versioned, documented REST API under `/api/v1/`**.

Do **not** rewrite the core double-entry accounting domain modules (`src/ledger.js`, `src/enterprise.js`, `src/assets.js`, `src/payables.js`, `src/receivables.js`, `src/tax.js`, `src/reconciliation.js`, `src/budgets.js`, `src/periods.js`, `src/recurring.js`, `src/reports.js`, `src/catalog.js`). Layer all changes cleanly at the HTTP transport, middleware, auth, schema, UI client, documentation, and test layers.

---

## Non-Negotiable Constraints
1. **Architecture:** Preserve zero-ORM `node:sqlite`, strict integer-cents arithmetic, Separation of Duties (`admin` vs. `operator`), multi-DB `AsyncLocalStorage` isolation, and savepoint-aware transactions (`db._txDepth`).
2. **Zero unnecessary dependencies:** Use Node built-ins (`node:crypto`, `node:sqlite`, `node:fs`, etc.) and Express; do not add heavy third-party packages for rate limiting, idempotency, or security headers.
3. **Code style:** Avoid generic verbs (`handle`, `process`, `prepare`) in any new function names unless strictly unavoidable. Keep all HTML and CSS pretty-printed.
4. **Accessibility:** Any UI additions (e.g., API token management in `public/settings.html` and the API docs page) must strictly comply with WCAG 2.2 Level AAA (`>= 7:1` contrast in Light and Dark modes, `>= 44x44px` touch targets, keyboard navigation, and `prefers-reduced-motion` support).
5. **Phase-by-phase execution:** Implement **one phase at a time**. After completing each phase, run `npm test` and confirm **100% of tests pass** before starting the next phase. Do not skip tests or weaken existing assertions.

---

## Phase 1: API Versioning (`/api/v1/`) & Modular Routers
1. Extract the route groups from `src/app.js` into modular Express routers under `src/routes/`:
   - `auth.js`, `tokens.js` (stub or created in Phase 2), `catalog.js`, `settings.js`, `ledger.js`, `reports.js`, `reconciliations.js`, `budgets.js`, `periods.js`, `assets.js`, `payables.js`, `receivables.js`, `enterprise.js`, `tax.js`, `tutorials.js`.
2. Mount all API routers under `/api/v1` in `src/app.js`.
3. Add `GET /api/v1/meta` returning `{ apiVersion: "1", status: "ok" }` (public, no sensitive system metadata).
4. Move the `window.fetch` CSRF wrapper out of `public/a11y.js` into a dedicated `public/api-client.js` (loaded before page scripts in all HTML pages) and update it to target `/api/v1/`.
5. Update **all** first-party frontend files (`public/*.js`, `public/*.html`) and **all** existing tests (`test/*.js`) to call `/api/v1/*` exclusively.
6. Remove the unversioned `/api/*` mount so there is only one public API surface. Return a `404` JSON error for unversioned `/api/*` requests directing callers to `/api/v1/`.
7. Run `npm test` and verify all tests pass.

---

## Phase 2: Dual Authentication & Scoped Service Tokens
1. **Schema (`src/db.js`):** Add an `api_tokens` table to every system database (via safe idempotent migration):
   - `id INTEGER PRIMARY KEY AUTOINCREMENT`
   - `name TEXT NOT NULL`
   - `token_prefix TEXT NOT NULL` (first 12 characters, for non-secret UI display)
   - `token_hash TEXT NOT NULL UNIQUE` (SHA-256 hex digest of the raw token; never store plaintext)
   - `permissions_json TEXT NOT NULL` (JSON array of allowed `PERMISSIONS` keys)
   - `allowed_ledger_ids_json TEXT` (`NULL` = all ledgers in that system DB, or JSON array of integer ledger IDs)
   - `created_by_user_id INTEGER`
   - `created_by_username TEXT NOT NULL`
   - `expires_at TEXT` (ISO UTC timestamp or `NULL`)
   - `last_used_at TEXT`
   - `revoked_at TEXT`
   - `created_at TEXT NOT NULL`
2. **Token service (`src/auth.js`):**
   - Implement `createServiceToken`, `listServiceTokens`, `revokeServiceToken`, and `authenticateServiceToken`.
   - Token format: `ent_<systemSlug>_<32-byte-base64url>` in multi-DB mode, or `ent_local_<32-byte-base64url>` in single-DB mode.
   - Verify tokens using `crypto.timingSafeEqual` on the SHA-256 digest buffers. Reject expired (`expires_at <= now`) or revoked (`revoked_at IS NOT NULL`) tokens, and update `last_used_at` on valid use.
   - Enforce privilege non-escalation: an issuer can only grant permissions they themselves hold. Lock all service tokens strictly to `activeDuty: 'operator'` (never `admin` or `catalog`).
3. **Unified auth middleware (`src/app.js`):**
   - Check `Authorization: Bearer <token>` before session cookies.
   - In multi-DB mode, extract `<systemSlug>` from the token prefix, load that system's context via `catalog.getSystemContext(slug)` (rejecting archived/missing systems), validate the token inside that DB, and attach a synthetic `req.user` (`{ id: null, username: 'svc:' + token.name, formattedName: 'Service: ' + token.name, role: 'service_token', activeDuty: 'operator', permissions, allSystemsAccess, allowedLedgerIds, isServiceToken: true, tokenId: token.id }`) inside `ctxStore.run(ctx, ...)`.
   - Bypass cookie-based CSRF checks when authenticated via `Authorization: Bearer`; keep `Origin` + `X-Requested-With` CSRF protection enforced for cookie sessions.
   - Ensure `audit.record(...)` logs `svc:<name>` and `tokenId` on all token-authenticated mutations.
4. **Endpoints (`src/routes/tokens.js`):**
   - `GET /api/v1/tokens` (`requireAuth`, `settings.system`) — list tokens (metadata + `tokenPrefix` only; never return hash or secret).
   - `POST /api/v1/tokens` (`requireAuth`, `settings.system`) — create token, record audit event, and return the raw `token` string **once**.
   - `DELETE /api/v1/tokens/:id` (`requireAuth`, `settings.system`) — immediately revoke token and record audit event.
5. **UI (`public/settings.html` + JS):** Add a WCAG 2.2 AAA compliant "API Service Tokens" panel allowing authorized users to mint (display-once with copy button), inspect, and revoke tokens.
6. Run `npm test` and verify all tests pass.

---

## Phase 3: `Idempotency-Key` Support
Follow `draft-ietf-httpapi-idempotency-key-header` semantics:
1. **Schema (`src/db.js`):** Add an `idempotency_keys` table to every system database:
   - `idempotency_key TEXT NOT NULL`
   - `scope_actor TEXT NOT NULL` (`user:<id>` or `token:<id>`)
   - `method TEXT NOT NULL`
   - `path TEXT NOT NULL`
   - `request_hash TEXT NOT NULL` (SHA-256 of canonicalized request body)
   - `status_code INTEGER NOT NULL`
   - `response_json TEXT NOT NULL`
   - `created_at TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `PRIMARY KEY (scope_actor, method, path, idempotency_key)`
2. **Middleware (`src/middleware/idempotency.js`):**
   - Apply to mutating `POST` routes under `/api/v1/` (excluding `/api/v1/auth/login` and `/api/v1/auth/logout`).
   - When `Idempotency-Key` header is present:
     - Validate it is 1–255 printable ASCII characters (otherwise return `400`).
     - Prune expired rows (`expires_at < now`, default 24-hour TTL).
     - Check for an existing row matching `(scope_actor, method, path, idempotency_key)`:
       - **Same `request_hash`:** Short-circuit and return stored `status_code` + `response_json` with header `Idempotent-Replayed: true`.
       - **Different `request_hash`:** Return `422 Unprocessable Entity` with `{ error: 'Idempotency-Key was already used with a different request payload.' }`.
       - **Not found:** Execute the route inside a savepoint-aware transaction (`runInTransaction`) so the business mutation and the `idempotency_keys` insert commit or roll back atomically. Only cache responses with status `< 500` so transient `5xx` errors remain safely retryable.
   - Export and share a single savepoint-aware `runInTransaction(db, fn)` from `src/db.js` (replacing the duplicate helpers in `src/ledger.js` and `src/enterprise.js`) so all nested transactions share `db._txDepth`.
3. **Frontend (`public/api-client.js`):** Automatically attach a per-submission `crypto.randomUUID()` `Idempotency-Key` header on mutating `POST` requests initiated by UI actions.
4. Run `npm test` and verify all tests pass.

---

## Phase 4: Compact Response Payloads by Default
1. Update all mutating `/api/v1/` endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) so they return **only** the affected resource(s) by default (e.g. `{ entry }`, `{ account }`, `{ bill, journalEntry }`, `{ deletedId }`), rather than spreading `...buildStatePayload(...)` into every response.
2. Add a shared helper (e.g., `shouldIncludeState(req)`) that returns `true` when `req.query.include === 'state'` or `req.headers['x-entry-include'] === 'state'`. When enabled, attach `state: buildStatePayload(...)` (or spread state fields consistently as documented in OpenAPI).
3. Update `public/*.js` (and `public/api-client.js`) to pass `?include=state` wherever the UI expects an immediate full-state refresh after a mutation, and update existing tests where needed.
4. Run `npm test` and verify all tests pass.

---

## Phase 5: Rate Limiting, Security Headers & Proxy Hygiene
1. **Proxy trust (`src/app.js`):** Configure `app.set('trust proxy', process.env.TRUST_PROXY || false)` instead of unconditionally trusting `req.headers['x-forwarded-proto']`.
2. **Security headers (`src/middleware/security-headers.js`):**
   - Set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains` on HTTPS requests.
   - Set a `Content-Security-Policy` compatible with the app's static HTML/JS/CSS/SVG assets.
3. **Sliding-window rate limiter (`src/middleware/rate-limit.js`, zero external deps):**
   - Auth login limiter on `POST /api/v1/auth/login` (e.g., 10 requests / 15 min per IP + username).
   - Heavy endpoint limiter on OCR (`/api/v1/ocr/receipt`, `/api/v1/attachments/:id/ocr`) and catalog backup/restore (`/api/v1/catalog/systems/:id/backup`, `/api/v1/catalog/systems/restore`).
   - General `/api/v1/*` limiter keyed by `token:<id>` (when using Bearer auth) or client IP.
   - Return `429 Too Many Requests` with `Retry-After` and `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset` headers.
   - Support `createApp(dbOrCatalog, { rateLimit: { enabled: false } })` or configurable thresholds so existing unit tests aren't throttled while dedicated rate-limit tests can verify `429` enforcement.
4. **System discovery hardening:** Trim unauthenticated `GET /api/v1/auth/systems` to minimal login metadata (`{ id, slug, name, currency, isTutorial, isDefault, hasLogo }`), omitting internal `environment`, `pipelineId`, and `pipelineName` prior to login, and support `HIDE_PUBLIC_SYSTEM_LIST=1`.
5. Run `npm test` and verify all tests pass.

---

## Phase 6: OpenAPI 3.1.0 Specification, Publishing & Automated Drift Prevention
1. Create `docs/openapi.yaml` (OpenAPI `3.1.0`) documenting **every** `/api/v1/*` route and method across all domain tags:
   - `Auth`, `Tokens`, `Catalog`, `Settings & RBAC`, `Ledger`, `Reports`, `Reconciliations`, `Budgets`, `Periods`, `Assets`, `Payables`, `Receivables`, `Enterprise`, `Tax`, `Tutorials`.
   - Clearly annotate each operation's access scope (**System-scoped**, **Catalog Admin**, or **Pre-auth / Public**) and multi-DB behavior.
   - Define `components.securitySchemes` for `cookieAuth` and `bearerAuth` (`Authorization: Bearer`).
   - Define reusable `components.schemas` (`LedgerError`, `Account`, `JournalEntry`, `ServiceToken`, `StatePayload`, etc.) and document `Idempotency-Key`, `Idempotent-Replayed`, `Retry-After`, `?include=state`, decimal-string vs. integer-cents conventions, upload size limits, and error codes (`400`, `401`, `403`, `404`, `405`, `409`, `413`, `422`, `429`, `500`).
2. Publish `openapi.yaml` and human-readable docs:
   - Serve `GET /api/v1/openapi.yaml` (`Content-Type: application/yaml; charset=utf-8`) and `GET /api/v1/openapi.json` (`Content-Type: application/json; charset=utf-8`) from `src/app.js` with appropriate cache headers.
   - Add a WCAG 2.2 Level AAA `/docs/api` HTML reference page linked from `/manual/`.
3. Add `test/openapi-coverage.test.js` that inspects the live Express router stack for every registered `(method, path)` under `/api/v1/` and compares it against `docs/openapi.yaml`, failing `npm test` if any route is undocumented or if `docs/openapi.yaml` contains stale paths/methods.
4. Run `npm test` and verify 100% route parity.

---

## Phase 7: Regression Test Suite & Final Verification
Add thorough tests in `test/` verifying:
1. **Versioning:** `GET /api/v1/meta` returns `200`; unversioned `/api/state` returns `404`.
2. **Scoped Service Tokens:**
   - Minting returns raw token once; SQLite stores only `token_hash` (SHA-256).
   - Valid `Authorization: Bearer` succeeds without cookies or `X-Requested-With`; audit trail records `svc:<name>` and `tokenId`.
   - Missing permission returns `403`; privilege escalation on token creation is rejected; expired or revoked tokens return `401`.
   - Multi-DB isolation: a token minted for `system-a` cannot access `system-b` or `/api/v1/catalog/*`.
3. **Idempotency-Key:**
   - Replaying `POST /api/v1/journal-entries` with the same `Idempotency-Key` and body returns the original `201`, sets `Idempotent-Replayed: true`, and inserts only **one** journal entry.
   - Reusing the same `Idempotency-Key` with a different body returns `422`.
   - `500` errors do not persist an idempotency record.
4. **Compact Responses:**
   - `POST /api/v1/journal-entries` omits `journalEntries` / `accounts` by default; `?include=state` returns them.
5. **Rate Limiting & Security Headers:**
   - Exceeding `POST /api/v1/auth/login` limit returns `429` with `Retry-After`.
   - Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Content-Security-Policy`) are present.
6. **OpenAPI Parity:** `test/openapi-coverage.test.js` passes with 100% coverage.

---

## Phase 8: Architecture Documentation & Persistent Agent Rules
Ensure this public-API-first architecture is permanently documented and enforced for all future development:

1. **Create `docs/adr/0001-public-api-first.md` (Architecture Decision Record):**
   - Document the decision to serve both the first-party web UI and external integrations through a single versioned `/api/v1/` REST API.
   - Document the five architectural pillars:
     1. Versioned `/api/v1/` modular routers under `src/routes/` (no internal-only or unversioned routes).
     2. Dual authentication (HttpOnly session cookies + CSRF guards for browsers; `Authorization: Bearer` scoped service tokens for machines) resolving to a unified `req.user` and audit trail.
     3. `Idempotency-Key` middleware backed by SQLite `idempotency_keys` and savepoint-aware `runInTransaction(db, fn)`.
     4. Compact JSON responses by default on mutations, with `?include=state` opt-in for UI refreshes.
     5. Rate limiting, security headers, proxy hygiene, and OpenAPI 3.1.0 parity.
   - Include a concise **"Adding a New Endpoint" checklist** (route file, RBAC/SoD guard, `runInTransaction`, compact response, `docs/openapi.yaml`, and regression test).

2. **Create `.agent/rules/api-first.md` and root `AGENTS.md`:**
   - Write clear, enforceable workspace rules instructing future agent sessions that:
     - All HTTP endpoints MUST live under `/api/v1/` in the appropriate `src/routes/*.js` module; never add unversioned `/api/*` or UI-only backdoor endpoints.
     - All mutating routes MUST enforce `requireAuth` + explicit RBAC/SoD permissions, work identically with both cookie sessions and `Authorization: Bearer` service tokens, and return compact resource payloads by default (supporting `?include=state`).
     - All state-mutating `POST` routes MUST remain compatible with `Idempotency-Key` and savepoint-aware `runInTransaction`.
     - Every new or modified route MUST be documented in `docs/openapi.yaml` and verified by `test/openapi-coverage.test.js` and `npm test`.
     - Follow repo conventions: zero-ORM `node:sqlite`, integer-cents arithmetic, WCAG 2.2 Level AAA for UI changes, and avoid generic verbs (`handle`, `process`, `prepare`) in function names.

3. **Update `README.md`:**
   - Add a brief **API & Architecture** section explaining that `entry` is API-first (`/api/v1/`), linking to `docs/adr/0001-public-api-first.md`, `docs/openapi.yaml`, and the `/docs/api` reference viewer.

4. **Final check:** Run `npm test` and confirm 100% pass rate.

---

## Phase 9: Authentication & Credential Hardening
Harden account credentials, login resilience, privileged session lifecycles, and multi-factor authentication without adding external runtime dependencies:

1. **API-Enforced Default Password Rotation:**
   - Detect accounts still holding a default/initial password (e.g., a `must_change_password` boolean column on users and catalog admins in `src/db.js`, initialized when seeded with default/initial credentials and cleared on password change).
   - Expose `mustChangePassword` on the authenticated user/session payload.
   - When `req.user?.mustChangePassword` or `req.catalogUser?.mustChangePassword` is true, allow only `GET /api/v1/auth/me`, `POST /api/v1/auth/me/password` (or `POST /api/v1/catalog/me/password`), and `POST /api/v1/auth/logout`, returning `403` (`{ error: 'Password rotation is required before accessing this resource.', code: 'PASSWORD_ROTATION_REQUIRED' }`) on all other `/api/v1/*` routes.

2. **Per-Account Lockout & Exponential Cooldown (`src/auth.js`, `src/catalog.js`, `src/db.js`):**
   - Track failed authentication attempts and lockout state per `(scope, username)` (e.g., `failed_login_count`, `lockout_until` in SQLite or an auth-guard tracker in `src/auth.js` and `src/catalog.js`).
   - Apply progressive cooldowns after consecutive failures (e.g., 5 failures → 1-minute cooldown, doubling up to 15 minutes), resetting on a successful login.
   - Return `429 Too Many Requests` with `Retry-After` when locked out, and record an audit event when an account enters lockout.
   - Support disabling or resetting lockouts via options/config in `createApp` / `createCatalog` so existing tests that intentionally test invalid credentials are not tripped.

3. **Time-Based One-Time Password (TOTP / RFC 6238) MFA:**
   - Implement TOTP generation, `otpauth://` URI formatting, and time-window verification (`±1` 30-second step) in `src/auth.js` (and `src/catalog.js`) using built-in `node:crypto` (`createHmac('sha1', ...)` / `timingSafeEqual`).
   - Add `totp_secret_encrypted` and `totp_enabled_at` columns to system users and catalog administrators in `src/db.js` (encrypting secrets at rest with a key derived from server/DB secret material).
   - Add endpoints under `/api/v1/auth/mfa/*` (and `/api/v1/catalog/mfa/*`):
     - `POST /api/v1/auth/mfa/enroll` — generate a new TOTP secret and provisioning URI for the authenticated user.
     - `POST /api/v1/auth/mfa/verify-setup` — verify a 6-digit TOTP code and enable MFA for the account.
     - `POST /api/v1/auth/mfa/disable` — verify current password or TOTP code and disable MFA (unless mandatory for the role).
   - Update `POST /api/v1/auth/login` to accept an optional `totpCode` (or `backupCode`) and require it whenever `totpEnabled` is true for the account, and add a `requireMfaForPrivileged` system/catalog setting that requires MFA for catalog admins and `admin`-duty sessions.
   - Add a WCAG 2.2 Level AAA TOTP enrollment/management panel in `public/settings.html` and a TOTP code input on the login flow when prompted.

4. **Idle Timeout, Max Session Lifetime & Token Rotation:**
   - Enforce both a sliding idle timeout (`last_active_at` + idle TTL) and an absolute session cap (`created_at` + max TTL) when validating session tokens in `src/auth.js` and `src/catalog.js`, returning `401` and deleting expired sessions.
   - Rotate/re-issue the active session token upon password change (`changeMyPassword` / `changeCatalogAdminPassword`) or duty switch, revoking the prior token so stale tokens cannot linger.

5. **Tests & Verification:**
   - Add tests in `test/` covering `mustChangePassword` `403` enforcement until rotated, per-account lockout `429` + `Retry-After`, RFC 6238 TOTP enrollment/login verification/rejection of invalid codes, idle/max session expiry, and session token rotation on password change.
   - Run `npm test` and confirm 100% pass rate before reporting completion.

---

## Phase 10: Untrusted File & Parser Hardening
Protect the server, event loop, and filesystem against adversarial archives, malformed documents/images, and oversized payloads without adding external runtime dependencies:

1. **Zip-Bomb & Zip-Slip Guards on Backup Restore (`src/catalog.js`):**
   - Harden archive inspection and extraction on `POST /api/v1/catalog/systems/restore` (`restoreSystemFromZip`).
   - Enforce strict limits before and during extraction: maximum entry count (e.g., 5,000 entries), maximum single-entry uncompressed size, maximum total uncompressed size (e.g., 500 MB), and maximum compression ratio (e.g., 100:1 on entries above a small minimum size threshold).
   - Reject symlink/special-mode entries and normalize/validate every resolved destination path so it cannot escape the staging/target directory (`path.resolve(baseDir, entryPath)` must stay strictly inside `baseDir`).
   - Clean up temporary extraction directories in a `finally` block on both success and failure.

2. **Worker-Thread & Timeout Isolation for OCR & PDF Parsing (`src/ocr.js`):**
   - Execute `extractTextFromReceiptBuffer` inside an isolated `node:worker_threads` worker (with `resourceLimits` memory cap where supported) rather than running heavy image/PDF decoding directly on the main Express event loop.
   - Enforce a hard execution timeout (e.g., 15 seconds): terminate the worker cleanly on timeout and throw a structured `LedgerError` (`408` or `422` as appropriate) so hung or pathological inputs cannot stall concurrent API traffic.
   - Preserve existing file size caps (`MAX_ATTACHMENT_BYTES`) and magic-byte MIME validation (`detectAttachmentMimeType`).

3. **Boundary Request Validation & Prototype-Pollution Hygiene (`src/middleware/validate-input.js`, `src/app.js`):**
   - Reject or strip dangerous keys (`__proto__`, `constructor`, `prototype`) recursively on parsed JSON bodies and query objects.
   - Enforce sensible collection/payload bounds on bulk or high-fan-out inputs (such as maximum journal entry lines per transaction, maximum CSV rows on payroll/statement imports, and bounded string lengths on free-text fields) returning clear `400` `LedgerError` messages.
   - Keep `express.json()` and raw body parser limits aligned so oversized bodies fail cleanly with `413`.

4. **Tests & Verification:**
   - Add regression tests in `test/` covering zip-slip path traversal rejection, zip-bomb size/ratio/entry-count limits, worker-thread OCR timeout/isolation, and prototype-pollution / oversized-collection rejection.
   - Run `npm test` and confirm 100% pass rate before reporting completion.

---

## Phase 11: Accounting & Data Integrity
Strengthen audit trail tamper-evidence, SQLite & filesystem hygiene, and backup/restore integrity without adding external runtime dependencies:

1. **Tamper-Evident Audit Log Chaining (`src/db.js`, `src/ledger.js` / audit module):**
   - Add `prev_hash` and `row_hash` columns to `audit_logs` via safe idempotent schema migration.
   - Compute `row_hash` using `node:crypto` (`createHash('sha256')`) over a canonical serialization of `prev_hash` and the audit record fields (`id`, `createdAt`, `actorUsername`, `actorDuty`, `actorRole`, `action`, `targetType`, `targetId`, `targetLabel`, `detailsJson`), seeding `prev_hash` with `'GENESIS'` for the first row.
   - Add an integrity verification helper and expose `GET /api/v1/audit-logs/verify` (`requireAuth`, `audit.view`) that walks the chain in insertion order and returns `{ valid: boolean, checkedCount: number, firstBrokenId: number | null }`.

2. **SQLite & Filesystem Hygiene (`src/db.js`, `src/catalog.js`):**
   - Ensure every SQLite connection configures `PRAGMA journal_mode = WAL;`, `PRAGMA foreign_keys = ON;`, and `PRAGMA busy_timeout = 5000;` (adjustable via options for testing).
   - Restrict permissions on newly created system `.sqlite` files (`0o600`) and `attachmentsDir` / data directories (`0o700`) on POSIX filesystems where supported, ignoring `ENOSYS`/`EPERM` on virtual/restricted filesystems.
   - Verify `PRAGMA foreign_key_check;` across all remaining schema migrations in `src/db.js` that aren't already covered.

3. **Backup Manifest Integrity & Optional Encryption (`src/catalog.js`):**
   - Include a `manifest.json` inside `.zip` backups listing relative entry paths, byte sizes, and SHA-256 digests for the SQLite database and attachment files.
   - Verify `manifest.json` digests during `restoreSystemFromZip`, rejecting tampered archives with a `400` `LedgerError` (while allowing a `verifyManifest` option/test flag for legacy or synthetic test archives if needed).
   - Support optional authenticated encryption (`AES-256-GCM` via `node:crypto` with `scryptSync` key derivation from a supplied passphrase) on backup export and restore when an encryption passphrase is provided.

4. **Tests & Verification:**
   - Add regression tests in `test/` covering `GET /api/v1/audit-logs/verify` (valid chain vs. tampered row detection), WAL/`busy_timeout` pragmas, backup manifest tampering detection, and encrypted backup round-trip.
   - Run `npm test` and confirm 100% pass rate before reporting completion.

---

## Phase 12: Operational & Deployment Resilience
Prepare the application for clean lifecycle management, observable diagnostics, and safe deployment without adding external runtime dependencies:

1. **Graceful Shutdown & WAL Checkpoint (`server.js`, `src/catalog.js`, `src/app.js`):**
   - Handle `SIGTERM` and `SIGINT` in `server.js` (and expose a clean shutdown helper on the server/catalog if applicable) to stop accepting new connections, wait for in-flight requests to finish (with a configurable drain timeout before forcing close), and close every active SQLite connection in `contextCache` plus the catalog/fallback DB so SQLite WAL journals checkpoint cleanly.
   - Ensure `app.disable('x-powered-by')` is set on the Express instance.

2. **Structured Logging, Request Correlation & Secret Redaction (`src/middleware/request-context.js`, `src/app.js`):**
   - Assign a unique `requestId` (`crypto.randomUUID()`, honoring a valid `X-Request-Id` header if provided) to every request, attach it to `req.requestId`, and echo `X-Request-Id` on responses.
   - Replace raw `console.error(err)` in the error handler with structured JSON logging that includes `requestId`, `method`, `path`, `status`, `actor` (`req.user?.username` or `req.catalogUser?.username` if available), and error message/code while explicitly redacting sensitive keys (`password`, `token`, `secret`, `authorization`, `cookie`, `set-cookie`, `totpCode`, `backupCode`).

3. **Explicit CORS Allowlist Policy (`src/middleware/cors.js`, `src/app.js`):**
   - Keep cross-origin browser access disabled by default (same-origin only).
   - When `CORS_ALLOWED_ORIGINS` is configured as a comma-separated list of exact origins, validate `Origin` against that allowlist (never reflecting `*` with credentials), set appropriate `Access-Control-Allow-*` headers and `Vary: Origin`, and respond cleanly to `OPTIONS` preflight requests.

4. **Tests & Verification:**
   - Add regression tests in `test/` covering `X-Request-Id` propagation, structured error log redaction of sensitive fields, `x-powered-by` disabled, CORS allowlist behavior vs. same-origin default, and graceful shutdown closing open DB contexts cleanly.
   - Run `npm test` and confirm 100% pass rate across the entire suite.

---

After each phase, report:
- Files added/modified
- Exact `npm test` pass/fail counts
- Any edge cases or follow-ups discovered before moving to the next phase.


