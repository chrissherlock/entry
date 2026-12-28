# ADR-0028: Build, Integrate, or Defer Strategy for Manufacturing, CRM, and HR Domains

- **Status:** Accepted
- **Date:** 2026-12-28
- **Tracking Issue:** [#930](https://github.com/chrissherlock/entry/issues/930)
- **Related ADRs:** ADR-0007 (Canonical Module Registry), ADR-0008 (Cross-Module Domain Ownership Matrix), ADR-0010 (Transactional Outbox)

## Context

Entry.ERP currently owns 12 canonical accounting and financial-operations modules (`Entry.Books`, `Entry.Receivables`, `Entry.Payables`, `Entry.Treasury`, `Entry.Lease`, `Entry.Loan`, `Entry.Pay`, `Entry.Stock`, `Entry.Assets`, `Entry.Tax`, `Entry.Projects`, and `Entry.Investments`). Stakeholders raised whether Entry.ERP should build native **Manufacturing (MRP/BOM)**, **CRM**, and **Human Resources (HRIS)** modules.

## Decision

1. **Manufacturing (MRP / Shop-Floor / BOM): DEFER & INTEGRATE.**
   - Entry.Stock and Entry.Projects own inventory valuation, transfers, landed costs, and job/WIP costing.
   - Full shop-floor routing, work-order scheduling, and multi-level BOM execution are **deferred**. External manufacturing systems integrate via `int:<slug>` / `ext:<slug>` service principals and versioned `POST /api/v1/ledger-events` / Stock movement APIs.
2. **CRM (Lead Pipeline / Marketing Automation): INTEGRATE (DO NOT BUILD).**
   - Entry.Core (`Universal Party Master`) and Entry.Receivables own customer credit, invoicing, and collections.
   - Lead tracking, email campaigns, and sales pipeline automation are outside Entry's accounting core and should integrate via `int:<slug>` / `ext:<slug>` APIs.
3. **HR (Recruiting / Performance / LMS): INTEGRATE (DO NOT BUILD); Payroll stays in `Entry.Pay`.**
   - `Entry.Pay` owns statutory gross-to-net payroll, PAYG, SG/OTE, leave liabilities, and Books posting.
   - Recruiting, onboarding portals, performance reviews, and training management are outside scope and integrate via scoped service principals.

## Consequences

- Keeps Entry.ERP focused on high-integrity financial accounting and subledger correctness across its 12 canonical modules.
- Prevents premature schema and maintenance sprawl while preserving clean API-first integration seams.
- Any future proposal to build one of these domains natively requires a new ADR superseding this decision.
