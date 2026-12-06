# ADR-0003: First-Party Module & External Application Integration Architecture (Hybrid Model)

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** [#23](https://github.com/chrissherlock/entry/issues/23)
- **Related:** [ADR-0001](./0001-financial-system-of-record-architecture.md), [ADR-0002](./0002-accounting-entity-and-ledger-boundaries.md), `#18`, `#19`, `#20`, `#21`, `#22`

---

## 1. Decision: Hybrid Module Architecture

Entry adopts a **Hybrid Module Architecture** where **first-party in-process modules** (modular monolith) and **independently deployed external applications** coexist on equal footing:

| Aspect | First-Party Module (`first_party`) | External Application (`external`) |
|---|---|---|
| **Deployment** | Bundled inside the Entry runtime (zero extra process needed for SMBs). | Runs independently (separate process, container, or host) with its own operational database. |
| **Accounting Posting Boundary** | Calls Entry's canonical domain services (`src/models/accounting/commands.js`, `#18`). | Calls `POST /api/v1/accounting/commands` (`#18`, `#19`) over HTTP/JSON. |
| **Direct Database Writes** | Scoped strictly to its own module tables via `runInTransaction(db, ...)`; never duplicates GL posting rules. | **Strictly forbidden.** External apps never open or write Entry's SQLite files. |
| **Identity & Scoping** | Inherits the authenticated human user's RBAC/SoD session. | Authenticates via a dedicated **Managed Integration Identity** (`int:<slug>`, `#20`) scoped to explicit permissions and `allowedLedgerIds`. |
| **Asynchronous Events** | Subscribes or consumes committed facts via the Transactional Event Outbox (`#21`). | Receives HMAC-SHA256 signed webhooks from the Transactional Event Outbox (`#21`) and deduplicates by `eventId`. |
| **UI Integration** | Registers cohesive workflow views inside Entry's Operations workspace (`#4`) and honours module enable/disable state. | Owns its own UI (web/mobile/POS) and deep-links to Entry for financial reporting and audit trails. |

---

## 2. Module Lifecycle & Financial History Protection

Every module (first-party or external) follows a governed lifecycle tracked in `installed_modules` (`src/models/integrations/modules.js`):

1. **Register (`POST /api/v1/modules`):** Declares `moduleKey`, `name`, `deploymentMode` (`first_party` | `external`), `version`, `apiVersion` (e.g. `1`), `capabilities`, and optional `config`.
2. **Enable / Disable (`PATCH /api/v1/modules/:moduleKey/status`):** Toggles module availability for a ledger (hiding unused operational UI or pausing module workflows).
3. **Upgrade:** Additive schema migrations and backward-compatible `/api/v1/*` contracts allow modules to upgrade independently without breaking Entry's core ledger.
4. **Remove / Uninstall:** Removing or disabling a module **never deletes or mutates posted journal entries, sub-ledger history, or Audit Trail records**. Historical financial statements remain 100% intact and reproducible.

---

## 3. Reference Implementation

See `examples/sample-pos-module.mjs` and `test/module-architecture.test.js` for a working end-to-end external module demonstrating registration, capability discovery, scoped integration authentication, canonical accounting command submission, outbox event verification, and safe module disablement without affecting posted financial history.
