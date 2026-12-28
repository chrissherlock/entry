# Production Node.js Baseline and Audit Matrix

This document defines the production Node.js baseline for Entry (`#808`). It records the audit matrix, reconciles existing owners, and defines the enforced runtime, security, SQLite, ESLint, CI, and pre-commit rules.

## Repository-Wide Audit Matrix

| Domain | Status | Exact evidence | Risk / failure mode | Disposition | Verification & limits |
|---|---|---|---|---|---|
| Node.js version & ESM policy | Implemented | `.nvmrc` (`v26.13.1`), `package.json` (`"type": "module"`, `"engines": { "node": ">=22.16.0" }`), `.github/workflows/ci.yml` (`Select pinned Node.js`) | Version drift between local tooling and CI | Enforced by `#808` (`test/unit/shared/nodejs-production-baseline.test.js`) | Verified on local macOS (`v26.15.1`) and hosted Linux CI (`v26.13.1`). |
| Express 5 error propagation & client-safe responses | Implemented | `src/app.js` central error middleware (`express` `^5.3.0`), `src/middleware/logger.js` | Unhandled async rejections or internal stack disclosure | Verified by `#808` (`nodejs-production-baseline.test.js`) | Automated unit test confirms Express 5 async forwarding and safe 500 responses. |
| Graceful shutdown & DB handle closure | Implemented | `src/index.js` (`SIGINT`/`SIGTERM`), `src/runtime.js` (`initiateShutdown`), `router.closeAll` in satellite apps | Open sockets or SQLite WAL locks during shutdown | Verified by existing shutdown tests and `#808` | Local macOS + hosted Linux CI. |
| Structured logging & redaction (Pino evaluation) | Implemented | `src/middleware/logger.js` (JSON logs, request IDs, redaction, bounded `recentErrors`) | Log injection or secret leakage | Retain `src/middleware/logger.js`; do not migrate to Pino (no gap justifies migration cost) | Covered by existing logger and trace-config tests. |
| Package & satellite module boundaries | Implemented | `packages/shared-runtime/*`, `devdocs/architecture/shared-package-boundaries.md`, `devdocs/architecture/express-module-boundaries.md` | Reverse `packages/** -> src/**` imports or SQL inside HTTP routes | Delivered by `#918` (`d5b2317b`) and `#920` (`37f73df5`, `932252c8`); enforced by ESLint and unit tests | `shared-package-boundaries.test.js`, `satellite-module-boundaries.test.js`, `npm run lint`. |
| HTTP security headers, body limits & rate limits | Implemented | `src/middleware/security-headers.js`, `src/app.js` (JSON limit, CSP, auth rate limiting, cookies) | XSS, payload exhaustion, or brute-force login attempts | Audited in `#808`; existing controls retained; CSP/hardening covered by `csp-hardening.test.js` | Unit middleware checks; browser CSP verified separately in Playwright smoke tests. |
| Request-boundary schema validation | Partial | `apps/projects/request-schemas.js` (`#920`), route validators across `src/controllers/` and `apps/*` | Mass assignment or malformed inputs on unmigrated legacy routes | Projects migrated under `#920`; legacy controller/app refactors owned by `#159`, `#161`–`#163` | `projects-http-boundaries.test.js` covers migrated tranche. |
| SQLite opener, pragma & transaction discipline | Implemented | `node:sqlite` `DatabaseSync` across `packages/shared-identity/index.js`, `apps/*/db.js`, `src/models/`; `withTransaction` in `packages/shared-runtime/sqlite.js` | Foreign-key bypass, lock timeouts, or torn multi-statement writes | Retain `DatabaseSync` intentionally; do not blanket-ban synchronous SQLite | Verified by shared-runtime, outbox, and accounting suites. |
| Dynamic code execution & shell safety | Implemented | `rg` audit: zero `eval`/`new Function`; `child_process` restricted to `execFile` in `src/models/ocr/ocr.js` and startup `spawnSync` in `src/index.js` | Command injection or unsafe shell interpolation | Mechanically enforced by `eslint.config.js` (`no-eval`, `no-implied-eval`, `no-new-func`, `no-restricted-imports` on `exec`/`execSync`) | Verified by `npm run lint` and `eslint-baseline.test.js`. |
| Process termination hygiene | Implemented | `process.exit(` limited to `src/index.js` and `apps/leasing/server.js` | Library code terminating the process without draining HTTP/DB | Mechanically enforced by `eslint.config.js` outside entrypoints and scripts | Verified by `npm run lint` and `eslint-baseline.test.js`. |
| Static analysis, CI lint & pre-commit | Implemented (`#808`) | Root `eslint.config.js`, `npm run lint`, `.github/workflows/ci.yml` (`lint-eslint` job), `.husky/pre-commit` | Regressions entering `main` without mechanical checks | Delivered by `#808` (historical formatting debt remains in `#670`) | Local `npm run lint`, `.husky/pre-commit`, `eslint-baseline.test.js`, and GitHub Actions CI. |

## Reconciled Findings and Existing Ownership

Audit labels cited during scoping are reconciled below without duplicating active or completed work:

- **`SEC-01`–`SEC-03` (HTTP security, shell safety, and input boundaries):** Existing security headers, CSP, file-hardening, and trusted URL guards remain owned by `src/middleware/security-headers.js`, `src/security/file-hardening.js`, and `packages/shared-config/trusted-url.js`. Static `eval`/`exec` prohibitions are enforced in `eslint.config.js` (`#808`).
- **`OUT-04`, `OUT-06` (Event-dispatch atomicity and recovery boundaries):** Owned by `packages/shared-outbox/` and verified by `shared-outbox-and-stock-dispatch.test.js` and `governance-audit-outbox.test.js` (`#605`, `#918`).
- **`UX-02` (Shell and module presentation boundaries):** Owned by `packages/shared-ui/` and `#159`/`#161`–`#163`. This work is out of scope for `#808`.
- **Pino evaluation:** `src/middleware/logger.js` already provides structured JSON records, request correlation, sensitive-field redaction, and bounded recent-error state. Entry retains `src/middleware/logger.js` and does not add Pino.
- **Deferred work owned elsewhere:** Operational Books retirement (`#159`), `src/app.js` and controller layout (`#161`–`#163`), and historical formatting/lint debt (`#670`).

## Runtime, Configuration, HTTP Security, and SQLite Baseline

1. **Node.js & ESM:** All repository code uses ESM (`"type": "module"`). `.nvmrc` pins the CI runtime (`v26.13.1`), and `package.json` declares `"engines": { "node": ">=22.16.0" }`.
2. **Error Handling & Shutdown:** Express 5 forwards rejected async route promises to central error middleware. Production error responses omit internal stack traces. Only process entrypoints (`src/index.js`, `apps/leasing/server.js`) and CLI scripts may call `process.exit()`.
3. **Configuration:** Startup environment validation runs at boot (`src/runtime.js` / `src/index.js`). Module-specific settings live in each satellite module's `app_config` table via `packages/shared-config/index.js`.
4. **HTTP Security:** Route handlers validate `body`, `params`, and `query` at the HTTP boundary and reject unknown fields on migrated schemas. Routes also enforce body size limits, apply security headers/CSP, and avoid shell-interpolated subprocesses (`exec`/`execSync`).
5. **SQLite Persistence:** `node:sqlite` `DatabaseSync` is intentional. Every database opener sets `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and `PRAGMA journal_mode = WAL` for file-backed databases. Multi-statement writes and event-queue inserts run inside `withTransaction` / `runInTransaction` from `packages/shared-runtime/index.js` with parameterized SQL.

## ESLint, CI, and Pre-Commit Enforcement

- **Flat config (`eslint.config.js`):** Enforces security and architectural guardrails across `src/**/*.js`, `packages/**/*.js`, and `apps/**/*.js`:
  - Prohibits `eval`, `new Function`, implied `eval`, and `javascript:` URLs.
  - Prohibits `packages/**` from importing `src/**` or `apps/**` (`#918` boundary).
  - Prohibits `exec` and `execSync` imports from `node:child_process` / `child_process` (use `execFile` or `spawnSync` with explicit argument arrays only where approved).
  - Prohibits `process.exit()` in library/service/route code (allowed only in `src/index.js`, `apps/leasing/server.js`, and `scripts/**`).
- **Commands:**
  - `npm run lint` — runs ESLint across `src/`, `packages/`, and `apps/`.
  - `.husky/pre-commit` — fast local check running `npm run lint` and `npm run lint:ai-directives` (excludes the slow full test suite).
  - `.github/workflows/ci.yml` — runs `npm run lint` in CI alongside STE/AI-directive governance and the 4-shard test suite.
