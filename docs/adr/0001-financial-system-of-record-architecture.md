# ADR-0001: Entry as the Financial System of Record at the Centre of an API-First ERP

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** [#17](https://github.com/chrissherlock/entry/issues/17)
- **Related:** [ADR-0002 (Entity & Ledger Boundaries)](./0002-accounting-entity-and-ledger-boundaries.md), `#18`, `#19`, `#20`, `#21`, `#23`, `#24`

---

## 1. Context & Decision

Entry is an **API-first accounting platform and authoritative financial system of record** at the centre of an extensible ERP ecosystem. Entry is **not** a passive accounting plug-in embedded inside another ERP; rather, operational modules (both first-party and independently deployed external systems) integrate *into* Entry to record financial consequences.

---

## 2. System Boundaries

| Boundary | Owner | Responsibilities |
|---|---|---|
| **Entry Platform** | Entry | HTTP runtime, versioned `/api/v1/` API & event contracts, authentication/RBAC/SoD, integration identities, idempotency, transactional outbox, accounting engine, and shared services. |
| **Accounting Entity / Bookkeeping System** | Entry | Isolated financial database (SQLite per system in catalog mode), Chart of Accounts, base currency, fiscal calendar, period locks, tax registrations, sub-ledgers, audit trail, and statutory/management financial statements. See [ADR-0002](./0002-accounting-entity-and-ledger-boundaries.md). |
| **Operational Modules & External Business Systems** | First-Party Modules or External Apps | Domain-specific operational workflows (e.g., POS, e-commerce, livestock/aquaculture management, CRM, manufacturing, field service) that emit business events to Entry via versioned APIs. |

---

## 3. Data Ownership Matrix

| Domain Data | Authoritative Owner | Integration Rule |
|---|---|---|
| General ledger, journal entries, trial balance, financial statements | **Entry** | Read via `/api/v1/` queries; mutated only via canonical Entry commands (`#18`). |
| Sub-ledgers (AP, AR, Fixed Assets, Tax, Inventory valuation, Payroll postings) | **Entry** | Entry owns valuation, tax calculation, sub-ledger/GL reconciliation, and posting. |
| Accounting periods, locks, fiscal close, approvals, audit trail | **Entry** | Cannot be bypassed by external callers. |
| Operational records (e.g., CRM deals, livestock tanks/mortality logs, manufacturing BOMs, POS carts) | **Operational Module / External App** | Owned externally; referenced in Entry via `sourceSystem` + `externalReference` metadata. |
| Shared business dimensions (Contacts, Products/Services, Departments, Projects) | **Shared Reference (`#22`)** | Canonical IDs synchronized via documented APIs/events, never via shared DB tables. |

---

## 4. Permitted Integration Paths & Prohibition of Direct DB Access

1. **Synchronous Commands & Queries:** Versioned HTTP/JSON endpoints under `/api/v1/` (specifically the Canonical Accounting Command & Posting Boundary defined in `#18` and specified in OpenAPI `#19`), authenticated with scoped service tokens (`#20`) and protected by `Idempotency-Key`.
2. **Asynchronous Events (Planned Phase 2, `#21`):** Transactional outbox + reliable webhook delivery (`invoice.posted`, `payment.received`, `bill.approved`, `journal.posted`, `period.closed`) for downstream consumers.
3. **Direct Cross-Module Database Access is Strictly Unsupported:** External applications, first-party modules and scripts **must never** open, read, or write another module's SQLite files or tables directly as part of normal operation. Each module owns its database and publishes API endpoints for authorised reads and commands. Internal SQLite schemas are private implementation details and may evolve across migrations without notice. Separately authorised, bounded migration/provisioning/backup/restore/disaster-recovery operations are not routine module communication and require their own authority, audit, backup and recovery controls.

---

## 5. First-Party Modules vs. Independently Deployed Applications (Hybrid Model)

Entry adopts a **Hybrid Module Architecture (`#23`)**:
- **First-party modules** (which may be bundled in one process) and **independently deployed external applications** must invoke the **same published versioned HTTP API endpoints** and API command/query contracts (`#18`), even when first-party modules are co-resident. Direct in-process invocation of another module's service/router object, private implementation imports, and routine direct access to another module's database are prohibited. A shared process is a deployment optimisation only; it does not collapse module ownership or API trust boundaries.
- Specialist verticals (e.g., aquatic livestock, retail POS, agriculture, manufacturing) should be built as modular extensions or external apps on top of Entry's industry-neutral commercial and inventory primitives.

---

## 6. Security, Transaction, Audit & Evolution Principles

- **Financial Integrity First:** Integer-cent arithmetic, atomic SQLite transactions (`runInTransaction` / `SAVEPOINT`), immutable posted journals (corrections via explicit reversals only), and strict period-lock enforcement take precedence over integration convenience.
- **No Shared Accounts & Strict SoD:** Human users are individually named with Operational vs. Administrative duty separation (`AGENTS.md`). External integrations use distinct, least-privilege service principals (`#20`), never shared human logins.
- **Non-Breaking API Evolution:** `/api/v1/` remains backward-compatible for additive fields and endpoints. Breaking contract changes require a new version prefix (`/api/v2/`) with documented deprecation windows.

---

## 7. Unresolved Decisions & Trade-Offs (Tracked Explicitly)

| Decision | Trade-Off | Tracking Issue |
|---|---|---|
| Multi-entity intercompany eliminations & consolidated reporting | Per-system SQLite isolation simplifies tenant backup/security but requires an explicit cross-system consolidation service for multi-entity groups. | `#24` (ADR-0002), Phase 5 |
| Sync vs. async command acknowledgement for high-volume operational feeds | Synchronous posting gives immediate GL confirmation; high-volume batch ingestion may require an async command queue in future. | `#18`, `#21` |
| Event schema registry & webhook signing key rotation | HMAC-SHA256 webhook signing with dual-key overlap adds operational setup but prevents spoofed event consumers. | `#21`, `#25` |
