# Master Plan: Unifying `erp.books`, Satellite Services, Identity, and Configuration

**Date:** 2026-12-07  
**Status:** Implemented & Verified  

> *Disclaimer: This plan covers software architecture and general bookkeeping/operational design only—not financial, tax, or legal advice.*

---

## Implemented Components Mapping

| Master Plan Phase | Implementation Files | Key Endpoints & Contracts |
| :--- | :--- | :--- |
| **Phase 1: Reliability, Transaction Safety, Logging & Error Surfacing** | `src/models/ledger/db.js` (`withTransaction` / `SAVEPOINT`), `src/app.js`, `public/api-client.js`, `TROUBLESHOOTING.md` | `X-Request-Id`, `Idempotency-Key`, structured JSON stderr logs, global UI error banner with Copy Error Details |
| **Phase 2: Shared User Database & Unified Context Envelope** | `packages/shared-identity/index.js`, `src/app.js` | `<dataDir>/identity.db`, HMAC-SHA256 `erp2.*` context tokens with signed `{ tenantErpGuid, principalType, principalId }` envelope and descriptive context claims, `GET/POST /api/v1/identity/context` |
| **Phase 3: `catalog admin`, Creation/Configuration Sidebar & Per-System Config** | `packages/shared-config/index.js`, `apps/shell/public/portal.html`, `packages/shared-ui/erp-shell.js`, `apps/*/app.js` | Persistent Workspace Hub sidebar, `GET /<app>/health`, `GET/PUT /<app>/api/v1/config`, `POST /api/v1/erp/provision`, `GET /api/v1/erp/diagnostics` |
| **Phase 4: Standalone Express Leasing Service (`erp.leasing`) Over API** | `apps/leasing/{db,service,outbox-dispatcher,app,server}.js`, `apps/leasing/public/*`, `src/models/accounting/ledger-events.js`, `src/controllers/ledger-events.js` | Standalone Express server (`LEASING_PORT=3010`, `data/leasing.sqlite`) + mounted `/leasing`, generic `LESSOR`/`LESSEE` contracts, assets, schedules, loss schedules, local `outbox_events` -> `POST /api/v1/ledger-events` |
| **Phase 5: Ecosystem Modularization & Verification** | `apps/{leases,loans,stock,payroll,leasing}/*`, `test/master-plan-unification.test.js` | All modules adhere to isolated SQLite DBs, `/health`, `/api/v1/config`, shared identity context, and `erp.books` financial authority |
| **Phase 6: Control Account Enforcement & Subledger Tie-Out (`ADR-0006`)** | `src/models/ledger/control-accounts.js`, `src/models/ledger/ledger.js`, `apps/leasing/outbox-dispatcher.js`, `apps/leasing/enterprise-service.js`, `test/control-account-enforcement.test.js` | `books.db` v2 migration, `books-api 1.1`, `leases-api 1.1`, `control-reconciliation 1.1`, Admin Duty CoA locks, `books:control_account_override`, dead-lettered `CONTROL_ACCOUNT_OWNER_MISMATCH`, `GET /api/v1/reconciliation/control-balances`, `GET /api/v1/reports/control-account-tie-out` |

---

## Verification Checklist (All Verified in `test/master-plan-unification.test.js` & `npm test`)

- [x] Zero `ERR_SQLITE_ERROR` (`cannot start a transaction within a transaction`) failures on nested or chained database writes.
- [x] All non-`2xx` responses return a `requestId`, log structured JSON, and surface a visible UI error banner with copyable details without leaking `file:///` paths.
- [x] Single sign-on via the shared user database propagates `userId`, `activeEntityId`, and `activeLedgerId` seamlessly across `erp.books` and standalone satellite services.
- [x] Creating or configuring a system from the sidebar initializes its workspace via `catalog admin` + local config without manual database stitching.
- [x] The standalone Express leasing app (`erp.leasing`) operates with its own SQLite database and posts all financial consequences into `erp.books` exclusively through versioned, idempotent APIs (`POST /api/v1/ledger-events`).
