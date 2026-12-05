# Agent & Contributor Rules

Follow these rules whenever modifying `chrissherlock/entry`. They encode architectural invariants and security guarantees enforced by the test suite.

## 1. Accounting & Data Integrity
* **Integer Cents Only:** Never introduce floating-point math for currency amounts, tax calculations, or balances. Use integer cents and existing parsing/formatting helpers.
* **Immutable Journal Entries:** Never allow hard-deletion or in-place mutation of posted journal entries. Corrections must create reversing entries.
* **Savepoint-Aware Transactions:** Always wrap multi-statement DB writes in `runInTransaction(db, fn)`. Never issue raw `BEGIN`/`COMMIT`/`ROLLBACK` statements that bypass `db._txDepth`.
* **UTC Storage:** Store all timestamps in UTC and convert to user timezones only at presentation boundaries.

## 2. API-First Contract (`/api/v1/`)
* **Compact Mutations by Default:** Mutating routes must return only the affected resource(s) unless `shouldIncludeState(req)` is true.
* **Always Nest `state`:** When `shouldIncludeState(req)` is true, return `{ ...resource, state: buildStatePayload(...) }`. Never spread `...buildStatePayload(...)` onto the root response object.
* **Frontend State Unwrapping:** In `public/app.js`, route state updates through `applyStateFromResponse(data)` (which assigns `state = nextState` directly—never recurse). In sub-modules (`public/*.js`), read full-state fields from `data.state.*` rather than assuming top-level spreads.
* **Idempotency Compatibility:** Keep mutating routes deterministic with respect to `Idempotency-Key` and avoid side effects outside `runInTransaction`.

## 3. Security & Separation of Duties
* **Preserve Dual-Duty SoD:** Never grant operational accounting permissions to admin-only sessions or admin permissions to operator-only sessions.
* **Service Tokens:** Store only hashed secrets, verify with `crypto.timingSafeEqual`, enforce least-privilege permission subsets (a user can never mint a token with permissions they do not hold), and support immediate revocation.
* **Proxy Hygiene:** Keep `trust proxy` defaulting to `false` and derive HTTPS status from `req.secure` (never blindly trust `X-Forwarded-Proto` or `X-Forwarded-For`).
* **Security Headers & Rate Limiting:** Do not weaken CSP directives, remove baseline security headers, or disable rate limiting by default. Keep `ENTRY_DISABLE_RATE_LIMIT` / `options.disableRateLimit` strictly for tests and explicit server configuration.
* **File Uploads:** Maintain magic-byte validation, size limits, and period-lock/RBAC checks on receipt and attachment endpoints.

## 4. Code Style & UI Standards
* **Module System:** Use Node.js ESM (`import`/`export`) consistently across `src/` and `test/`.
* **Function Naming:** Use specific, descriptive verbs in function names; avoid vague verbs like `handle`, `process`, or `prepare` unless strictly domain-appropriate.
* **Accessibility (WCAG 2.2 AAA):** Preserve `>= 7:1` contrast in both Light and Dark themes, `44px` minimum touch/click targets, semantic landmarks, and full keyboard operability.

## 5. Verification Before Committing
* Run `npm test` and confirm **all** test suites pass with zero failures or skipped regressions.
* Add or update regression tests in `test/api-v1-hardening.test.js` (or the relevant domain test file) whenever changing routes, auth, RBAC, or middleware.
* Update `SECURITY.md` or `ARCHITECTURE.md` if security controls or request-pipeline behavior change.
* Remove any temporary helper scripts before staging commits.
