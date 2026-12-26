# Entry.ERP Auth, Session & Token Subsystem — Implementation Plan

<!-- lifecycle-metadata -->
> **Status:** `Proposed`
> **Owner:** entry.erp
> **Updated:** 2026-12-26
> **Roadmap Stage:** Auth, Session & Token Security

**Target Path:** `devdocs/plans/2026-12-26-entry-auth-session-token-plan.md`\
**Strategy:** Strangler-Fig (zero big-bang cutover; dual-accept transition with measurable exit gates)

---

## 1. Objectives & Architectural Boundaries

* **Replace browser bearer tokens with opaque `HttpOnly` session cookies** backed by SQLite, eliminating `localStorage`/`sessionStorage` token theft.
* **Centralize all credential logic** in one in-process modular subsystem (`src/modules/auth/`) behind a narrow `index.js` facade.
* **Enforce hard plane isolation** between Tenant (`erp.db`, `__Host-entry_tenant_sid`, `ent_sp_*`) and Platform Catalog (`catalog.db`, `__Host-entry_catalog_sid`, `catinv_*`).
* **Harden machine tokens** with one-time reveal, hashed storage, explicit scopes/expiry, and optional HMAC or DPoP (RFC 9449) proof-of-possession.
* **Protect high-risk actions** with step-up authentication (`requireRecentAuth`) and CSRF/Fetch-Metadata checks (`enforceSameOrigin`).

---

## 2. Target Subsystem Layout

```text
src/modules/auth/
├── index.js                 # Public facade: ONLY file other modules import
├── token.crypto.js          # Pure crypto: random secrets, HMAC-SHA256, scrypt, timingSafeEqual
├── token.rules.js           # Pure rules: TTL, roleVersion, step-up window, prefix & safe-redirect checks
├── replay-guard.js          # DPoP (RFC 9449) & HMAC request signature + nonce verification
├── session.service.js       # Browser sessions: create, verify, rotate, revoke, step-up
├── api-token.service.js     # Machine tokens: mint (once), verify, revoke, list metadata
├── auth.repository.js       # Parameterized SQLite queries for auth_* tables
├── auth.middleware.js       # Thin Express adapters: authenticateRequest, enforceSameOrigin, requireRecentAuth
├── auth.errors.js           # Typed domain errors (mapped to 401/403 by centralized error middleware)
└── auth.test.js             # Colocated unit tests (zero Express/DB mocks for pure modules)
```

---

## 3. Sequenced Execution Waves

### Wave 0: Config, Peppers, Rate Limiting & Schema Foundations (PR 1)

**Goal:** Stand up fail-fast config, database tables, and pure crypto/rules with zero impact on live traffic.

* **Config (`src/config/index.js`):**
  * Add `ENTRY_TENANT_TOKEN_PEPPER` and `ENTRY_CATALOG_TOKEN_PEPPER` (plus optional `*_PREVIOUS` peppers for zero-downtime rotation).
  * Fail fast on boot in production if either pepper is missing, shorter than 32 bytes, or identical across planes.
* **SQLite Migrations (applied independently to `erp.db` and `catalog.db`):**
  * Create `auth_sessions` (include `auth_method TEXT NOT NULL DEFAULT 'password'` to support future passkeys/TOTP without migration churn).
  * Create `auth_api_tokens` (stores `public_id`, `token_prefix`, `secret_hash`, `auth_mode` in `('bearer', 'hmac', 'dpop')`, `jwk_thumbprint`, `scopes_json`, `access_tiers_json`, `expires_at_ms`, `revoked_at_ms`).
  * Create `auth_replay_nonces` (`PRIMARY KEY (scope_key, nonce)` with `expires_at_ms` index).
* **Pure Modules:** Implement `token.crypto.js`, `token.rules.js` (including safe relative `returnTo` path validation to prevent open redirects), `auth.errors.js`, and colocated unit tests in `auth.test.js`.
* **Exit Gate:** `npm test` passes; server refuses to boot in `NODE_ENV=production` with missing or duplicate plane peppers.

---

### Wave 1: Auth Subsystem Services, Middleware & Operational Hygiene (PR 2)

**Goal:** Complete the internal subsystem and wire operational safeguards before switching any routes.

* **Services & Repository:**
  * Implement `auth.repository.js`, `session.service.js`, `api-token.service.js`, and `index.js` facade.
  * Support `CURRENT` -> `PREVIOUS` pepper verification fallback in `verifySession` and `verifyApiToken` (transparently re-hashing active sessions to `CURRENT` on successful verification).
  * Ensure password hashing uses Node's built-in `crypto.scrypt` (or `argon2id`) with per-user random salt and constant-time comparison.
* **Middleware (`auth.middleware.js`):**
  * `authenticateRequest({ plane, allowApiToken })` -> attaches `Object.freeze(...)` `req.auth`.
  * `enforceSameOrigin({ allowedOrigins })` -> checks `Sec-Fetch-Site: same-origin` with `Origin`/`Referer` allowlist fallback on cookie-authenticated mutations.
  * `requireRecentAuth({ maxAgeMinutes })` -> returns `403` with `{ code: 'STEP_UP_REQUIRED' }`.
* **Brute-Force & Abuse Controls:**
  * Add bounded rate limiting on login, password reset, step-up re-auth, and failed API token attempts (keyed by IP + normalized username/token `public_id`, with bounded map eviction so memory cannot grow unbounded).
* **Logging, Audit & Shutdown:**
  * Redact `authorization`, `cookie`, `set-cookie`, `x-entry-signature`, and `dpop` in `pino` and `/request-traces`.
  * Emit immutable audit events (tenant audit log / ADR-0022 hash-chained catalog audit log) on login, rotation, logout, bulk revocation, token mint/revoke, plane mismatch, and replay collision.
  * Start `purgeExpiredAuthRecords` on a 15-minute interval in `server.js` and clear it in `SIGTERM`/`SIGINT` before closing SQLite handles.
* **Exit Gate:** Supertest integration tests verify plane isolation, pepper rotation fallback, log redaction, and clean `SIGTERM` shutdown.

---

### Wave 2: Dual-Accept Browser Migration & Frontend Integration (PR 3)

**Goal:** Move browser UI to `HttpOnly` cookies safely without breaking in-flight sessions or scripts.

* **Backend Dual-Accept:**
  * Login endpoints issue `__Host-entry_tenant_sid` (`SameSite=Lax`) or `__Host-entry_catalog_sid` (`SameSite=Strict`) via `createSession` and rotate sessions on login, duty switch, and mandatory first-login password reset.
  * Temporarily accept legacy browser `Authorization: Bearer` headers behind a config flag (`ALLOW_LEGACY_BROWSER_BEARER=true`), incrementing a `auth.legacy_bearer_used` counter/log whenever hit.
* **Frontend (`packages/shared-ui/` & Auth Shell):**
  * Update shared `fetch` client to send `credentials: 'same-origin'` and stop reading/writing tokens in `localStorage`/`sessionStorage`.
  * On `401`, redirect to Auth Shell with a validated relative `returnTo` path.
  * On `403` with `STEP_UP_REQUIRED`, open an inline re-authentication modal so the user keeps unsaved form state, then retry the action once re-authenticated.
  * Broadcast sign-out across open tabs via `BroadcastChannel('entry-auth')` so logging out in one tab immediately clears other tabs.
* **Exit Gate:** All 16 Canonical Screens pass Playwright auth flows with zero `localStorage` token writes; `auth.legacy_bearer_used` drops to 0 in QA/staging.

---

### Wave 3: Cutover, Instant Revocation & Backup/Restore Safety (PR 4)

**Goal:** Remove legacy browser bearer tokens and close revocation and restore loopholes.

* **Disable Legacy Browser Bearer:** Remove `ALLOW_LEGACY_BROWSER_BEARER` on browser routes and enforce `enforceSameOrigin` on all cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE` routes.
* **Wire Instant Revocation:**
  * Call `auth.revokePrincipalSessions` on password change, account disablement, and Tenant IAM role/SoD edits (or increment `role_version`).
  * Audit all controllers to confirm actor identity (`createdBy`, `approvedBy`, `releasedBy`) is read strictly from `req.auth.principalId`, never `req.body`.
* **Backup & Restore Scrubbing:**
  * Update `.zip` backup restore in Platform Catalog Admin so restoring a database into another environment (e.g., PROD -> DEV/TEST) automatically purges `auth_sessions`, `auth_api_tokens`, and `auth_replay_nonces` so copied credentials cannot be replayed.
* **Exit Gate:** Integration tests confirm cross-site `POST` returns `403`, IAM role edits invalidate active sessions on the next request, and restored backups contain zero active sessions/tokens.

---

### Wave 4: Machine Token Hardening, Step-Up & Sender-Constraining (PR 5)

**Goal:** Lock down Service Principals, `catinv_*` keys, and high-risk financial/catalog actions.

* **Migrate API Tokens:** Move Service Principals (`ent_sp_*`) and Catalog inventory keys (`catinv_*`) onto `api-token.service.js` with one-time reveal, mandatory expiry, explicit scopes/access tiers, and $G_{\text{sod}}$ enforcement for multi-user Service Principals.
* **Enable Step-Up (`requireRecentAuth({ maxAgeMinutes: 10 })`):**
  * *Tenant:* Release payment batch, edit supplier bank details, close accounting period, change `governanceMode`, modify IAM roles or Service Principal keys.
  * *Catalog:* Mint/revoke `catinv_*` tokens, restore `.zip` backups, promote DEV -> TEST -> PROD releases, manage Catalog Administrators.
* **Enable Proof-of-Possession (`replay-guard.js`):**
  * Implement HMAC request signing (`X-Entry-Token-Id`, `X-Entry-Timestamp`, `X-Entry-Nonce`, `X-Entry-Signature`, ±60s window) for privileged server-to-server automation.
  * Add DPoP (RFC 9449) support for asymmetric-key API clients requiring `cnf.jkt` binding.
* **Mechanical CI Guardrails:**
  * Add ESLint boundary rules forbidding direct imports of `src/modules/auth/*` internals (must use `index.js`) and flagging `localStorage`/`sessionStorage` token patterns in `public/` and `apps/*/public/`.
* **Exit Gate:** Full unit + integration + Playwright suite passes; replay-nonce collision test returns `401`; step-up endpoints return `403 STEP_UP_REQUIRED` when `authenticatedAtMs` is stale.

---

## 4. Risks & Rollback Controls

| Risk | Mitigation / Rollback |
| :--- | :--- |
| Automated script or CLI still sends legacy bearer token during Wave 2 | Monitor `auth.legacy_bearer_used` metric; keep `ALLOW_LEGACY_BROWSER_BEARER` toggleable until all callers migrate to `ent_sp_*` / `catinv_*`. |
| Local HTTP dev breaks `__Host-` `Secure` cookies | Use `__Host-` prefix and `Secure` flag automatically when \`config.isProduction |
| Pepper rotation locks out active integrations | Deploy with `PEPPER_CURRENT = new` and `PEPPER_PREVIOUS = old` for one full rotation cycle before removing `PEPPER_PREVIOUS`. |
| SQLite lock contention from `last_seen_at_ms` updates | Throttle `last_seen_at_ms` writes (e.g., update only if >60 seconds since last write) and keep `PRAGMA busy_timeout = 5000` in WAL mode. |