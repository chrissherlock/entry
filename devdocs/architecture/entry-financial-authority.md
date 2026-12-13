# Entry as Financial Authority

> **Fundamental Principle:** Every system that participates in the business ecosystem must ultimately respect **Entry** as the financial authority. Entry need not own every operational record, but it **must** own the financial consequences.

Entry is the **financial system of record** at the centre of the business ecosystem. Every participating system—whether a first-party module, a standalone Express service, or a specialised operational application—may manage its own operational records and workflows, but **Entry owns the financial consequences**: double-entry posting, sub-ledger authority, tax treatment, accounting period controls, audit trails, and authoritative financial balances.

---

## Ecosystem Architecture

```mermaid
flowchart TB
  ENTRY["ENTRY — Financial System of Record<br/>General Ledger · Sub-Ledgers · Tax · Periods · Controls · Audit"]

  SALES["Sales System<br/>Customers, quotes, orders, fulfilment"]
  PURCH["Purchasing System<br/>Suppliers, POs, goods received, matching"]
  INV["Inventory System<br/>Stock, locations, movements, quantities"]
  PAY["Payroll System<br/>Employees, pay runs, deduction schedules"]
  PROJ["Project System<br/>Jobs, tasks, time entries, milestones"]
  BANK["Banking System<br/>Feeds, payment batches, settlement data"]
  CRM["CRM<br/>Relationships, opportunities, history"]
  OTHER["Other Specialised Systems<br/>Leasing, POS, aquaculture, manufacturing"]

  SALES <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  PURCH <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  INV <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  PAY <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  PROJ <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  BANK <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  CRM <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
  OTHER <-->|"Versioned APIs · Events · Integration Contracts"| ENTRY
```

---

## 1. Operational State vs. Financial Authority

Participating systems do **not** implement their own accounting engines. Each system owns its operational domain while delegating all financial consequences to Entry:

| Participating System | Operational State (Owned by System) | Financial Authority (Owned by Entry) |
|---|---|---|
| **Sales System** | Enquiries, quotes, sales orders, and fulfilment state | Validates period/tax/posting rules and records revenue, receivables, credit memos, and related ledger entries |
| **Purchasing System** | Requisitions, purchase orders, goods receipts, and supplier matching | Owns accounts payable, tax allocation, and ledger postings |
| **Inventory System** | Stock items, locations, movements, and operational quantities | Owns financial inventory valuation (FIFO / weighted-average), COGS/adjustment postings, and ledger balances |
| **Payroll System** | Employee master details, pay runs, and deduction schedules | Records wages, statutory/packaging liabilities, and payment postings |
| **Project System** | Jobs, tasks, time entries, and operational milestones | Records job costs, billing/revenue postings, and dimensional financial profitability against the ledger |
| **Banking System** | Bank feeds, payment initiations/batches, and raw settlement data | Owns accounting bank reconciliation and authoritative cash/ledger balances |
| **CRM** | Relationships, opportunities, and interaction history | Relies on Entry for financial status, credit/balance visibility, and posted billing outcomes |
| **Other Specialised Systems** *(e.g., leasing, livestock/aquaculture, POS)* | Contract terms, schedules, fleet/pool state, tanks/batches, and lifecycle transitions | Emits structured business/financial events to Entry rather than writing directly to Entry's ledger tables |

---

## 2. Non-Negotiable Integration Rules

1. **No Duplicated Accounting Engines:** External or satellite applications must **never** calculate their own authoritative tax/ledger rules or write raw debit/credit rows directly to Entry's SQLite databases (`catalog.db` or `systems/*.db`).
2. **Business Intent / Event Submission Over Raw Journal Dumps:** Operational systems describe *what happened* in business terms (with `Idempotency-Key`, `X-Request-Id` correlation IDs, `sourceSystem`, and `externalReference`) through Entry's **Canonical Accounting Command Boundary** (`POST /api/v1/accounting/commands`). Entry applies accounting rules, validates tax codes and open periods, enforces RBAC/SoD, and produces the resulting double-entry journal entries atomically.
3. **Versioned Contracts & Reliable Asynchronous Events:** All integrations communicate strictly across versioned APIs (`docs/openapi/v1.json`, `/api/v1/*`) using scoped **Managed Integration Identities** (`int:<slug>`) and consume committed financial facts via Entry's **Transactional Event Outbox & HMAC-SHA256 Signed Webhooks** so state changes and downstream notifications stay consistent without tight coupling.
4. **Control Account Ownership & Tie-Out Reconciliation (`ADR-0006`):** GL accounts managed by a subledger module (such as Lease Liability, Right-of-Use Asset, and Novated Packaging Pool) are declared as **Control Accounts** in `Entry.Books` (`is_control_account = 1`, `owner_module_key`). Casual manual postings, direct manual voids of subledger entries, and cross-module writes are rejected at the domain boundary, while owning modules expose `GET /api/v1/reconciliation/control-balances` for automated GL-to-subledger tie-out.

---

## 3. Issue Triage & Roadmap Governance

When evaluating, ranking, or designing new features and satellite applications:
- **Core Financial Foundations First:** Prioritise core accounting invariants, canonical command contracts, idempotency, transactional outbox reliability, period/tax controls, and auditability ahead of domain-specific UI conveniences.
- **Keep Specialised / Satellite Apps Behind the API Boundary:** Standalone services (such as a separate Express leasing service, POS terminal, or livestock/aquaculture operations app) must integrate exclusively through Entry's versioned `/api/v1/*` API and outbox contracts—never through shared SQLite file access or duplicated posting logic.
- **Related Architecture Records:**
  - [ADR-0001: Financial System of Record & API-First ERP Architecture](../../docs/adr/0001-financial-system-of-record-architecture.md)
  - [ADR-0002: Accounting Entity, Ledger & Multi-Entity Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md)
  - [ADR-0003: Hybrid Module & External Application Architecture](../../docs/adr/0003-hybrid-module-and-external-app-architecture.md)
  - [ADR-0004: Entry.ERP Single-Origin Express Shell & App Extraction](../../docs/adr/0004-entry-erp-shell-and-app-extraction.md)
  - [ADR-0005: ERP GUID, Per-ERP Identity DB & 3-Tier SoD](../../docs/adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)
  - [ADR-0006: Control Account Enforcement & Subledger Tie-Out](../../docs/adr/0006-control-account-enforcement-and-subledger-tie-out.md)
  - [ADR-0007: Canonical Module Registry & Stable Module Identity Scheme](../../docs/adr/0007-canonical-module-registry-and-identity.md)
  - [ADR-0008: Cross-Module Domain Ownership Matrix](../../docs/adr/0008-cross-module-domain-ownership-matrix.md)
  - [ADR-0009: Separate Entity/Book Accounting Context from UI Profile](../../docs/adr/0009-entity-book-type-vs-ui-profile.md)
  - [ADR-0010: Transactional Outbox & Financial Event Delivery Lifecycle](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) ([Developer Outbox Guide](transactional-outbox-guide.md))
