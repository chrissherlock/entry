# Security Architecture & Vulnerability Reporting

This document describes the security controls, access boundaries, and defensive engineering practices implemented in **Entry** (`chrissherlock/entry`).

---

## 1. Reporting a Security Vulnerability

If you discover a security vulnerability in Entry:

1. **Do not** open a public issue with exploit details or sensitive data before a fix is available.
2. Contact the repository maintainer privately with:
   - A clear description of the vulnerability and affected component(s) (e.g., authentication, RBAC/SoD, service tokens, idempotency, rate limiting, SQLite/ledger logic, or frontend UI).
   - Step-by-step reproduction steps or a proof of concept.
   - Any suggested remediation or impact assessment.
3. Allow reasonable time for investigation and remediation before public disclosure.

---

## 2. Authentication & Session Security

### Credential Hashing & Dual-Duty Passwords
- **Scrypt Password Hashing:** User passwords are hashed using Node's `crypto.scryptSync` with per-user random salts and verified using constant-time comparison (`crypto.timingSafeEqual` inside `verifyPassword`). Plaintext passwords and hashes are never returned in API responses or audit diffs.
- **Secure First-Run Setup (No Default `admin/admin`):** Fresh single-DB Books and multi-DB Catalog installations never seed predictable `admin/admin` credentials. Normal login is blocked (`403`) until an initial named Administrator is created via a high-entropy one-time setup token (the raw `.first-run-setup-token` file is created exclusively with private `0600` permissions before its SHA-256 hash is committed in SQLite; restart recovery adopts the same private file, and a missing-file recovery accepts only `ENTRY_SETUP_TOKEN` matching the existing hash). Existing files, symlinks, unsafe permissions and hash mismatches fail closed without token replacement, overwrite or disclosure. After Books administrator creation, the token is invalid because setup is complete; the stored hash remains only as a cleanup-verification marker until the matching private file is removed. Cleanup failures emit a secret-safe warning and are retried on startup without undoing the administrator. A legacy stale file with no remaining hash is warned about and preserved for operator review rather than deleted without identity proof. Catalog's separate guarded unlink lifecycle is unchanged. Alternatively, an initial administrator may be supplied via `ENTRY_INITIAL_ADMIN_USERNAME` + `ENTRY_INITIAL_ADMIN_PASSWORD` (minimum 10 characters, rejecting "admin"). Legacy migrated databases still track `has_default_password` to warn administrators.
- **Dual-Duty Separate Credentials:** An account may hold an operational role, an administrative duty role, or both. When administrative duties are enabled alongside operational duties, a **separate password** is enforced and required to be distinct from the operational password so administrative privileges cannot be entered with an operational credential.

### Session Management & Cookie Hardening
- **Cryptographic Session Tokens:** Sessions are generated with 32 bytes of cryptographically strong randomness (`crypto.randomBytes(32).toString('base64url')`), and only a SHA-256 digest (`token_hash`) is stored in the `sessions` table.
- **Session Lifecycle & Revocation:** Sessions have a finite TTL (`7` days), expired rows are pruned, disabled users have active sessions immediately deleted, and password changes revoke other active sessions for that user.
- **Cookie Attributes:** Tenant session cookies (`entry_session`) are host-only with `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when the request is over HTTPS. Platform Catalog Administrator sessions use a separate host-only cookie (`entry_catalog_admin_session`) with `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` over HTTPS. With `ENTRY_CATALOG_ADMIN_HOST` configured, tenant and platform cookies are accepted only on their respective host boundary; legacy catalog-prefixed `entry_session` cookies are limited to shared loopback development mode. See [ADR-0039](docs/adr/0039-platform-admin-authentication-endpoint-separation.md).
- **Platform Administration Endpoint Separation:** In multi-database mode, Catalog Administrator sign-in/setup and `/api/v1/catalog/*` surfaces are served by a dedicated platform-admin endpoint (`/platform-admin`, `/api/v1/platform-admin/auth/*`) on the configured `ENTRY_CATALOG_ADMIN_HOST`. The tenant endpoint rejects Catalog Administrator login/setup and platform paths; the platform endpoint rejects tenant application routes and assets; unexpected hosts fail closed when `ENTRY_TENANT_HOST` is configured; production without a configured platform-admin host fails closed for platform paths. Hostname separation does not make the endpoint network-private: use HTTPS, restrict ingress/VPN/IP allowlisting where required, and follow the documented break-glass/recovery plan.

### Scoped Service Tokens (`Authorization: Bearer`)
- **Format & Digest Storage:** Service tokens use the `ent_<slug>_<base64url>` format. Raw secrets are returned **only once** at creation time; the database stores `token_prefix` for display/auditing and a SHA-256 `token_hash`.
- **Constant-Time Verification & Lifecycle Checks:** Bearer tokens are verified by hashing the presented token and validating with `crypto.timingSafeEqual`, while checking for revocation (`revoked_at`) and expiration (`expires_at`), and updating `last_used_at` on valid authentication.
- **Privilege Non-Escalation & Duty Scoping:** Minting a token or managing integrations requires `tokens.manage` (an Admin Duty permission), rejects unknown permissions, blocks granting any permission not held by the issuing user, prevents integration principals from self-escalating or minting tokens, respects ledger scope restrictions (`allowedLedgerIds`), and restricts service/integration tokens to `activeDuty: 'operator'`.
- **Managed Integration Identities (`/api/v1/integrations`):** External applications receive distinct `int:<slug>` principals with capability tiers (`read`, `command`, `approval`, `admin`), credential rotation, immediate revocation without deleting the integration record, and Audit Trail attribution including `X-External-Actor` and `X-Request-Id`.
- **Signed Outbox Webhooks (`#21`):** Outbound webhook deliveries are signed with HMAC-SHA256 (`X-Entry-Signature: t=<sec>,v1=<hex>`) and support zero-downtime secret rotation (`previous_signing_secret`).
- **Multi-DB System Isolation:** In database-per-system catalog mode, the token's `<slug>` resolves the target bookkeeping system and runs inside that system's `AsyncLocalStorage` context (`ctxStore`), preventing cross-system token confusion.

---

## 3. Role-Based Access Control (RBAC) & Separation of Duties (SoD)

### Shared Identity & Per-App Entitlements (`Entry.ERP`)
- **Unified Context Tokens (`packages/shared-identity/index.js`):** `<dataDir>/identity.db` stores shared SSO credentials and issues HMAC-SHA256 signed `erp2.*` context tokens. The signed payload binds the canonical `{ tenantErpGuid, principalType, principalId }` envelope to descriptive session/context claims; verification is version-strict, signature-checked and expiry-checked. Legacy token formats are rejected rather than translated or accepted as a compatibility path. See `devdocs/security/tenant-bound-principal-context.md` for the authority and receiver contract.
- **Per-App Access Enforcement (`user_app_access` & `requireAppAccess`):** Administrators control per-user access to `Entry.Books`, `Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`, and `erp.leasing` from **Settings → Users** (logged as diff-based `appAccess` audit entries). Every satellite `/api/v1/*` route enforces `requireAppAccess(appKey)`, returning `403 APP_ACCESS_DENIED` for unauthorized users, and `GET /api/v1/erp/apps` annotates per-user entitlements.
- **Authoritative Financial Event Boundary (`POST /api/v1/ledger-events`):** Satellite services never write directly to `Entry.Books` SQLite tables. First-party namespaced events require a valid server-generated HMAC `X-Entry-Module-Auth` proving the canonical producer identity, module GUID and idempotency key; the initiating user/service principal does **not** need general `journal.create` authority. Books separately authenticates the initiator, enforces tenant/ledger access, preserves actor attribution, validates the producer namespace and control-account ownership (`403 UNTRUSTED_EVENT_PRODUCER` / `403 CONTROL_ACCOUNT_OWNER_MISMATCH`), rejects arbitrary posting lines, and applies posting rules/period controls. Non-module/manual ledger-event submissions still require `journal.create`. Mandatory `Idempotency-Key` and `X-Request-Id` preserve deduplication and correlation. See [Trusted First-Party Module-Posting Authority](docs/specs/trusted-module-posting-authority.md) for the complete proof lifecycle, deployment secret requirements, enforcement path and producer inventory.

### Roles & Granular Permissions
- **Predefined & Custom Roles:** System roles are stored in the `roles` table and enforced via foreign keys on `users`. Predefined roles are protected from mutation/deletion, while administrators can create, update (with audit diffs), and delete (when unused) custom roles with explicit permission sets.
- **Permission Enforcement:** Protected endpoints check authentication (`requireAuth`), explicit permissions (`requirePermission(...)`), and per-ledger access (`userCanAccessLedger` / `allowedLedgerIds` / `allSystemsAccess`).

### Separation of Duties (Dual-Duty & Operational vs. Administrative Boundaries)
Entry enforces Separation of Duties at multiple layers so duties and roles do not silently collapse into one another:
- **Duty-Scoped Sessions (`operator` vs. `admin`):** A user authenticates into a specific duty (`activeDuty`) for the session.
  - **Admin Duty sessions** are restricted to administrative/oversight permissions (such as user/role/system management and audit viewing, with `compliance_officer` audit/compliance capabilities) and are blocked from performing day-to-day operational bookkeeping mutations.
  - **Operational Duty sessions** are stripped of administrative-only permissions (`users.manage`, `roles.manage`, `settings.system`, `systems.create`, `systems.delete`) even if the underlying operational role contains them.
- **Last-Admin Protection & Self-Lockout Guardrails:** Users cannot disable their own account, and role/status updates prevent disabling or demoting the last active `admin` account.
- **4-Eyes Approval & Maker-Checker Controls:** Where ledger approval workflows are enabled (`approval_enabled` / `approval_threshold_cents`), high-value or governed transactions route through `approval_requests`, and the database schema/service enforces that the approver (`approved_by_user_id`) cannot be the same user who created the request (`created_by_user_id`).

---

## 4. Web & Transport Security Controls

### CSRF Defense-in-Depth
- **Custom Header Check on Browser Mutations:** State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/v1` authenticated via cookies require an `X-Requested-With` header (automatically sent on same-origin `/api/v1/` mutations by `public/api-client.js`), helping block cross-site form/request forgery.
- **Bearer Token Exemption:** Requests carrying a valid `Authorization: Bearer` header bypass the cookie-specific CSRF header check because bearer tokens are not automatically attached cross-origin by browsers.

### HTTP Security Headers & Content Security Policy
Entry applies defensive HTTP headers across responses via `createSecurityHeadersMiddleware`:
- `X-Content-Type-Options: nosniff` — prevents browsers from MIME-sniffing responses away from their declared `Content-Type`.
- `X-Frame-Options: SAMEORIGIN` — mitigates clickjacking while permitting same-origin framing (such as the embedded tutorial view).
- `Referrer-Policy: strict-origin-when-cross-origin` — limits referrer leakage on cross-origin navigation and strips referrers on HTTPS-to-HTTP downgrades.
- `Permissions-Policy: camera=(), microphone=(), geolocation=()` — disables unneeded browser hardware APIs.
- `Cross-Origin-Opener-Policy: same-origin` — isolates top-level browsing contexts from cross-origin opener access.
- `Content-Security-Policy` — restricts script execution to `'self'` (no `'unsafe-inline'` or `'unsafe-eval'`), scopes residual `'unsafe-inline'` strictly to legacy styles (see [CSP Policy & Inline-Style Inventory](docs/specs/csp-policy.md)), allows `'self'`, `data:`, and `blob:` image sources, restricts `connect-src` and `frame-ancestors` to `'self'`, and blocks `<object>`/`<embed>` plugins (`object-src 'none'`).
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` — sent when `req.secure` is `true` so browsers enforce HTTPS on subsequent visits.

### Proxy Hygiene & Transport Trust
- **Hidden Framework Fingerprinting:** `app.disable('x-powered-by')` removes the default `X-Powered-By: Express` header.
- **Explicit `trust proxy` Configuration:** `trust proxy` defaults to `false` and is only enabled when explicitly configured via `options.trustProxy` or `ENTRY_TRUST_PROXY`. This prevents untrusted clients from spoofing `X-Forwarded-For` to bypass IP-based rate limits.
- **`req.secure`-Based HTTPS Detection:** `isHttpsRequest(req)` relies on `req.secure` (which Express computes using the configured `trust proxy` setting) rather than blindly trusting raw `X-Forwarded-Proto` headers from untrusted connections.

### Sliding-Window Rate Limiting
- **Tiered Limits on `/api/v1`:** Rate limiting (`createSlidingWindowRateLimiter`) protects authentication/credential routes (`login` and password change routes) with a tighter window/cap and applies read and write rate limits across `/api/v1` routes.
- **Standard Headers & Safe Cleanup:** Responses include `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and (on `429 Too Many Requests`) `Retry-After`. Internal bucket cleanup timers use `.unref()` so background intervals do not prevent clean process or test runner exit. An explicit opt-out (`ENTRY_DISABLE_RATE_LIMIT=1` or `options.disableRateLimit`) is available for controlled test/ops environments.

### Idempotency & Atomic Transactions
- **Idempotency-Key Support:** Mutating `POST` requests to `/api/v1/*` (excluding login, logout, and catalog routes) support `Idempotency-Key` headers (1–255 printable ASCII characters, scoped per actor, method, and path with a 24-hour TTL). Replaying the same key with an identical canonicalized payload returns the prior response with `Idempotent-Replayed: true`; reusing a key with a different payload is rejected with `422`. `5xx` errors are not cached.
- **Savepoint-Aware Transactions:** `runInTransaction(db, fn)` tracks nesting depth via `db._txDepth`, using `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` at depth `0` and SQLite `SAVEPOINT` / `RELEASE` / `ROLLBACK TO` at deeper nesting levels so partial writes never commit on failure.

---

## 5. Accounting Integrity, File Handling & Auditability

### Control Account Enforcement & Dual-Duty Governance (`ADR-0006`)
- **Admin Duty Configuration Lock:** Toggling `is_control_account`, `owner_module_key`, `owner_module_guid`, or `allow_manual_override` on Chart of Accounts entries requires an active **Admin Duty** session (or ERP/Module Admin governance grant); Operational Duty sessions are rejected with `403 ADMIN_DUTY_REQUIRED`. Enabling `is_control_account` on an account with a non-zero balance requires explicit confirmation (`409 CONTROL_ACCOUNT_CONFIRMATION_REQUIRED` unless `confirmNonZeroBalance: true`). Every configuration change is recorded in `erp.db` (`books.control_account.configured`).
- **Manual Posting & Reversal Guards:** Casual manual postings to control accounts are blocked (`403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN`), cross-module `SUBLEDGER_API` writes are blocked (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`), and direct manual voids of subledger-originated control-account entries are blocked (`403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`).
- **Audited Manual Overrides (`books:control_account_override`):** Emergency manual overrides require the dedicated `books:control_account_override` permission (granted to `owner`, `controller`, `accountant`, and `admin` — denied to `bookkeeper`, `clerk`, `viewer`, and `auditor`), `allow_manual_override = 1` on every touched control account, an enumerated `overrideCategory` (`OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`), and a mandatory `overrideReason` (minimum 10 characters). Approved overrides stamp immutable attribution (`override_authorized_by`, `override_authorized_at`) on `journal_entries` and emit `books.control_account.override_posted` / `books.control_account.override_reversal` audit records to `erp.db`.

### Double-Entry & Period Controls
- **Balanced Journal Entries & Immutable Voids:** Journal entries validate balanced debits and credits in integer cents and voiding posts an immutable reversing entry rather than silently mutating historical postings.
- **Fiscal Period Locks & Year-End Close:** Period lock dates (`lock_through_date`) and closed fiscal periods guard against backdated mutations in locked periods.

### File Uploads & Logo Validation
- **Magic-Byte Inspection & Size Caps:** Uploaded receipt attachments and system organisation logos validate actual file signatures (magic bytes) against allowed MIME types (`PNG`, `JPEG`, `WebP`, `GIF`, and `PDF` for attachments; `PNG`, `JPEG`, `WebP`, `GIF` for logos—disallowing SVG), enforce byte size limits, and compute SHA-256 checksums.

### Audit Trail
- **Comprehensive Action Logging:** Privileged and accounting mutations record structured audit entries (`audit_logs`) capturing actor identity, `actorDuty` (`operator` vs. `admin`), `actorRole`, UTC timestamp, and the actor's local timezone/offset snapshot, while redacting sensitive secrets such as passwords and raw tokens.
- **3-Tier Dual-Duty Separation of Duties (`ADR-0005`):** Platform **Catalog Admins** (`catalog.db`) are isolated from ERP accounts. Inside each ERP (`data/erps/<erp_guid>/erp.db`), **ERP Admins** (`is_erp_admin` in Admin Duty), **Module Admins** (`is_module_admin` per `module_guid` in Admin Duty), and **Module Operators** (`operational_role` in Operational Duty) are strictly separated and enforced server-side (`ADMIN_DUTY_REQUIRED`, `ERP_ADMIN_REQUIRED`, `MODULE_DISABLED`, `APP_ACCESS_DENIED`).

---

## 6. Deployment & Operational Hardening Recommendations

- **Run Over HTTPS:** Always terminate TLS at a reverse proxy or HTTPS listener in production so session cookies (`Secure`), HSTS, and credentials are protected in transit.
- **Set `ENTRY_TRUST_PROXY` Only Behind a Trusted Reverse Proxy:** Configure `ENTRY_TRUST_PROXY` (e.g., `1` or your proxy hop count/subnet) only when requests traverse a trusted reverse proxy that overwrites or sanitizes `X-Forwarded-For` and `X-Forwarded-Proto`.
- **Rotate Default Credentials & Scope Tokens:** Change the initial `admin` password immediately, assign least-privilege roles and separate admin duty passwords where SoD applies, and scope service tokens to the minimum required permissions, ledger IDs, and expiration dates.
- **Protect SQLite & Attachment Storage:** Restrict filesystem permissions on SQLite database files, WAL/SHM files, backups, and attachment directories (`data/`), and back them up regularly.

## 8. Service-account principals and API credentials

A generic API token is a credential, not a durable principal. It must not become a Core actor through its token ID, name, prefix, creator, owner metadata or permission scopes. The future `service_account` principal is a tenant-scoped immutable record identity, distinct from each credential bound to it. One service account may have multiple independently revocable credentials; disabling the principal blocks all of them, while revoking one credential does not revoke its siblings.

A service-account identity token is not a resource permission. Core access requires an active exact-book membership and the required capability. Books ledger access, broad administrator roles, integration ownership and creator metadata do not grant Core membership. Existing integration principals remain distinct. Unknown, disabled, expired, revoked, orphaned or cross-tenant identities fail closed.

**Current implementation boundary:** generic service tokens remain denied at the Core boundary. Shared-token receivers currently support human and integration principals; service-account receiver support is not enabled. Do not issue or enable service-account credentials for Core until the #639 contract is accepted and a separately scoped implementation has passed issuer, receiver, membership, revocation and audit tests.

See [Service-account principal and credential contract](devdocs/security/service-account-principal-contract.md).


## 9. Core book-membership governance

Core book membership is a separate, exact-book authorisation grant to a canonical tenant-scoped typed principal. It is not inferred from Books ledger permissions, tenant-wide access, a broad administrator role, caller-supplied actor values or identity matching. Role capabilities are derived server-side; clients cannot set authoritative prepare/approve/release flags. Maker identity for segregation-of-duties checks must come from trusted request/command context, not a request-body field.

Membership grant, approval, change, suspension, revocation and owner succession require governed authority and append-only audit. Revocation denies the next authorisation decision. The last active owner cannot be removed without succession/recovery. Personal books still require an active exact-book owner membership.

The detailed contract and source-audit findings are in [core-book-membership-governance-contract.md](devdocs/security/core-book-membership-governance-contract.md). It is design-only; no membership administration implementation or production membership migration is authorised by #641.
