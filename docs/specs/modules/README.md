# Entry.ERP Canonical Module Specifications (`docs/specs/modules/`)

This directory holds the **12 canonical Level 4 Module Specifications** for every module in the **Entry.ERP** suite (aligned with the [Module Specification Standard](../module-specification-standard.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), and the [11-Domain ERP Ownership Matrix](../erp-module-ownership-matrix.md)).

The canonical identity, package, runtime availability and module-level completeness metadata are maintained in [`CANONICAL_MODULE_REGISTRY`](../../../src/models/shared/module-registry.js). CI reconciles the 12 specification paths and runtime mounts against that registry. Workflow-level producer and accounting implementation status is maintained in the [accounting posting rules register](../accounting-posting-rules-register.md); the presence of a module route or specification is not evidence that every workflow is complete or verified.

Each specification defines the complete normative target contract for its module, independent of current implementation. Implementation status, source-backed producer state and conformance evidence belong in linked registers and audits, not in normative requirements. Posting behaviour and its implementation status are centrally audited in the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). That register distinguishes active producers, direct Books journals, Books-only handlers and planned recommendations; its source-backed status takes precedence over older recommended-rule tables in individual specs.

| # | Module | Canonical Key | Layer | Specification |
| :---: | :--- | :--- | :---: | :--- |
| 1 | **Entry.Books** | `entry.books` (`books`) | Core | [entry-books.md](entry-books.md) |
| 2 | **Entry.Lease** | `entry.lease` (`leases`) | Layer 2 | [entry-lease.md](entry-lease.md) |
| 3 | **Entry.Loan** | `entry.loan` (`loans`) | Layer 2 | [entry-loan.md](entry-loan.md) |
| 4 | **Entry.Treasury** | `entry.treasury` (`treasury`) | Layer 2 | [entry-treasury.md](entry-treasury.md) |
| 5 | **Entry.Payables** | `entry.books.ap` (`entry.payables` compatibility alias) | Layer 3 | [entry-payables.md](entry-payables.md) |
| 6 | **Entry.Pay** | `entry.pay` (`payroll`) | Layer 3 | [entry-pay.md](entry-pay.md) |
| 7 | **Entry.Stock** | `entry.stock` (`stock`) | Layer 3 | [entry-stock.md](entry-stock.md) |
| 8 | **Entry.Tax** | `entry.tax` (`tax`) | Layer 3 | [entry-tax.md](entry-tax.md) |
| 9 | **Entry.Assets** | `entry.assets` (`assets`) | Layer 4 | [entry-assets.md](entry-assets.md) |
| 10 | **Entry.Projects** | `entry.projects` (`projects`) | Layer 4 | [entry-projects.md](entry-projects.md) |
| 11 | **Entry.Investments** | `entry.investments` (`investments`) | Layer 4 | [entry-investments.md](entry-investments.md) |
| 12 | **Entry.Receivables** | `entry.books.ar` (`entry.receivables` alias) | Layer 3 | [entry-receivables.md](entry-receivables.md) |


### Entry.Lease companion specifications

The module specification is supported by these domain-specific documents:

- [Leasing Domain Model and Accounting Boundaries](../leasing-domain-model.md) — legal/commercial wrapper, accounting classification, tax treatment, aggregates and lifecycle invariants.
- [Leasing Accounting Profiles](../leasing-accounting-profiles.md) — supported accounting scope and deferred capabilities.
- [Australian Employee-Vehicle Tax, FBT and RFBA](../australian-employee-vehicle-fbt-rfba.md) — FBT valuation, logbook/operating-cost method, ECM, EV exemption, RFBA and forecast controls.
- [Leasing Architecture and Integration](../../architecture/erp-leasing.md) — persistence, service topology, cross-module events and reconciliation.


## Accounting posting rules

Start with the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md) for the current event catalogue, debit/credit account roles, producer status, known implementation gaps and the required documentation contract. The per-module tables below are not proof that a producer or posting path exists.
