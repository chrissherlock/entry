# Entry ERP — Individual Module GitHub Projects Reorganisation Report

- **Date:** 2026-12-28
- **Repository:** `chrissherlock/entry` (`main`)
- **Scope:** Incremental reorganisation replacing consolidated Project [#3 — Module Implementation & Integration](https://github.com/users/chrissherlock/projects/3) with 12 dedicated public per-module GitHub Projects (11 newly created `#9`–`#19` + existing Project [#7](https://github.com/users/chrissherlock/projects/7) reused for `Entry.Investments`), migrating all module issues without duplication, updating Portfolio [#1](https://github.com/users/chrissherlock/projects/1), and archiving `#3`.

---

## 1. Before & After Project Inventories

### Before (8 Active Projects)
- `#1` Entry ERP: Portfolio & Delivery (21 items)
- `#2` Core Platform, Architecture & Security (8 items, including Books `#927` and `#929`)
- `#3` Module Implementation & Integration (23 items across 10 modules)
- `#4` Financial Setup & Opening Balances (1 item)
- `#5` UX, Workbenches & Accessibility (14 items)
- `#6` Financial Operations & Books Integration (2 items: `#159`, `#402`)
- `#7` Investments & Portfolio Accounting (1 item: `#233`)
- `#8` Existing Issues, Technical Debt & Remediation (14 items)

### After (18 Active Public Projects + 1 Archived)

| GitHub Project | Category | Visibility | State |
|---|---|---|---|
| [#1 — Entry ERP: Portfolio & Delivery](https://github.com/users/chrissherlock/projects/1) | Portfolio / Cross-Cutting | Public | Open |
| [#2 — Core Platform, Architecture & Security](https://github.com/users/chrissherlock/projects/2) | Portfolio / Cross-Cutting | Public | Open |
| [#4 — Financial Setup & Opening Balances](https://github.com/users/chrissherlock/projects/4) | Portfolio / Cross-Cutting | Public | Open |
| [#5 — UX, Workbenches & Accessibility](https://github.com/users/chrissherlock/projects/5) | Portfolio / Cross-Cutting | Public | Open |
| [#6 — Financial Operations & Books Integration](https://github.com/users/chrissherlock/projects/6) | Portfolio / Cross-Cutting | Public | Open |
| [#7 — Investments & Portfolio Accounting](https://github.com/users/chrissherlock/projects/7) | Individual Module | Public | Open |
| [#8 — Existing Issues, Technical Debt & Remediation](https://github.com/users/chrissherlock/projects/8) | Portfolio / Cross-Cutting | Public | Open |
| [#9 — Entry.Books — Ledger & Financial Core](https://github.com/users/chrissherlock/projects/9) | Individual Module | Public | Open |
| [#10 — Entry.Payables — Accounts Payable](https://github.com/users/chrissherlock/projects/10) | Individual Module | Public | Open |
| [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Individual Module | Public | Open |
| [#12 — Entry.Treasury — Banking & Cash Management](https://github.com/users/chrissherlock/projects/12) | Individual Module | Public | Open |
| [#13 — Entry.Loan — Loans & Offset Audit](https://github.com/users/chrissherlock/projects/13) | Individual Module | Public | Open |
| [#14 — Entry.Lease — Commercial & Novated Leasing](https://github.com/users/chrissherlock/projects/14) | Individual Module | Public | Open |
| [#15 — Entry.Pay — Payroll & Statutory](https://github.com/users/chrissherlock/projects/15) | Individual Module | Public | Open |
| [#16 — Entry.Stock — Inventory & Costing](https://github.com/users/chrissherlock/projects/16) | Individual Module | Public | Open |
| [#17 — Entry.Assets — Fixed Assets & Depreciation](https://github.com/users/chrissherlock/projects/17) | Individual Module | Public | Open |
| [#18 — Entry.Tax — Statutory Tax, BAS/GST & FBT](https://github.com/users/chrissherlock/projects/18) | Individual Module | Public | Open |
| [#19 — Entry.Projects — Project Costing & WIP](https://github.com/users/chrissherlock/projects/19) | Individual Module | Public | Open |
| [#3 — Module Implementation & Integration](https://github.com/users/chrissherlock/projects/3) | Consolidated (Retired) | Public | **Archived** |

---

## 2. Module Inventory & Specification Mapping (12 Canonical Modules)

Verified against `src/models/shared/module-registry.js` and `docs/specs/modules/README.md`. **GST/BAS** is jointly owned by `Entry.Books` (ledger tax codes/accounts) and `Entry.Tax` (statutory tax periods, cash-basis GST/BAS adjustments, FBT/RFBA) rather than a separate 13th module.

| Module Project | Authoritative Specification | Module Parent | Live Issues | Views |
|---|---|---|---:|---:|
| [#9 — Entry.Books — Ledger & Financial Core](https://github.com/users/chrissherlock/projects/9) | `docs/specs/modules/entry-books.md` | #927 | 2 ([#927](https://github.com/chrissherlock/entry/issues/927), [#929](https://github.com/chrissherlock/entry/issues/929)) | 4 |
| [#10 — Entry.Payables — Accounts Payable](https://github.com/users/chrissherlock/projects/10) | `docs/specs/modules/entry-payables.md` | #229 | 1 ([#229](https://github.com/chrissherlock/entry/issues/229)) | 4 |
| [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | `docs/specs/modules/entry-receivables.md` | #165 | 12 ([#165](https://github.com/chrissherlock/entry/issues/165), [#169](https://github.com/chrissherlock/entry/issues/169), [#184](https://github.com/chrissherlock/entry/issues/184), [#185](https://github.com/chrissherlock/entry/issues/185), [#815](https://github.com/chrissherlock/entry/issues/815), [#836](https://github.com/chrissherlock/entry/issues/836), [#837](https://github.com/chrissherlock/entry/issues/837), [#838](https://github.com/chrissherlock/entry/issues/838), [#839](https://github.com/chrissherlock/entry/issues/839), [#840](https://github.com/chrissherlock/entry/issues/840), [#841](https://github.com/chrissherlock/entry/issues/841), [#921](https://github.com/chrissherlock/entry/issues/921)) | 4 |
| [#12 — Entry.Treasury — Banking & Cash Management](https://github.com/users/chrissherlock/projects/12) | `docs/specs/modules/entry-treasury.md` | #132 | 2 ([#132](https://github.com/chrissherlock/entry/issues/132), [#197](https://github.com/chrissherlock/entry/issues/197)) | 4 |
| [#13 — Entry.Loan — Loans & Offset Audit](https://github.com/users/chrissherlock/projects/13) | `docs/specs/modules/entry-loan.md` | #231 | 1 ([#231](https://github.com/chrissherlock/entry/issues/231)) | 4 |
| [#14 — Entry.Lease — Commercial & Novated Leasing](https://github.com/users/chrissherlock/projects/14) | `docs/specs/modules/entry-lease.md` | #230 | 1 ([#230](https://github.com/chrissherlock/entry/issues/230)) | 4 |
| [#15 — Entry.Pay — Payroll & Statutory](https://github.com/users/chrissherlock/projects/15) | `docs/specs/modules/entry-pay.md` | #131 | 1 ([#131](https://github.com/chrissherlock/entry/issues/131)) | 4 |
| [#16 — Entry.Stock — Inventory & Costing](https://github.com/users/chrissherlock/projects/16) | `docs/specs/modules/entry-stock.md` | #141 | 1 ([#141](https://github.com/chrissherlock/entry/issues/141)) | 4 |
| [#17 — Entry.Assets — Fixed Assets & Depreciation](https://github.com/users/chrissherlock/projects/17) | `docs/specs/modules/entry-assets.md` | #228 | 2 ([#228](https://github.com/chrissherlock/entry/issues/228), [#247](https://github.com/chrissherlock/entry/issues/247)) | 4 |
| [#18 — Entry.Tax — Statutory Tax, BAS/GST & FBT](https://github.com/users/chrissherlock/projects/18) | `docs/specs/modules/entry-tax.md` | #1027 | 1 ([#1027](https://github.com/chrissherlock/entry/issues/1027)) | 4 |
| [#19 — Entry.Projects — Project Costing & WIP](https://github.com/users/chrissherlock/projects/19) | `docs/specs/modules/entry-projects.md` | #232 | 1 ([#232](https://github.com/chrissherlock/entry/issues/232)) | 4 |
| [#7 — Investments & Portfolio Accounting](https://github.com/users/chrissherlock/projects/7) *(reused)* | `docs/specs/modules/entry-investments.md` | #233 | 1 ([#233](https://github.com/chrissherlock/entry/issues/233)) | 4 |

---

## 3. Issues Migrated (25 / 25 Verified, Zero Duplication)

| Issue | Title | Previous Project | New Module Project | Status | Priority |
|---|---|---|---|---|---|
| [#927](https://github.com/chrissherlock/entry/issues/927) | Route every journal-entry write through one validated posting path in Entry.Books | #3 (Module Implementation) | [#9 — Entry.Books — Ledger & Financial Core](https://github.com/users/chrissherlock/projects/9) | Ready | P1 |
| [#929](https://github.com/chrissherlock/entry/issues/929) | Define the multi-entity consolidation and intercompany elimination model | #3 (Module Implementation) | [#9 — Entry.Books — Ledger & Financial Core](https://github.com/users/chrissherlock/projects/9) | Backlog | P2 |
| [#229](https://github.com/chrissherlock/entry/issues/229) | [Payables] Complete supplier payment posting and settlement lifecycle | #3 (Module Implementation) | [#10 — Entry.Payables — Accounts Payable](https://github.com/users/chrissherlock/projects/10) | Ready | P1 |
| [#165](https://github.com/chrissherlock/entry/issues/165) | Implement Entry.Receivables satellite module and Order-to-Cash lifecycle | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | In progress | P1 |
| [#169](https://github.com/chrissherlock/entry/issues/169) | [AR] Complete operational Order-to-Cash workflows after satellite foundation | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P2 |
| [#184](https://github.com/chrissherlock/entry/issues/184) | [AR] Enforce customer credit limits against concurrency-safe receivables exposure | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | In progress | P1 |
| [#185](https://github.com/chrissherlock/entry/issues/185) | [AR] Persist actor attribution for receipts, applications and credit-hold changes | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#815](https://github.com/chrissherlock/entry/issues/815) | [AR] Verify credit exception modes end-to-end and document the supported contract | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | In progress | P1 |
| [#836](https://github.com/chrissherlock/entry/issues/836) | [AR] Verify warning-mode credit exceptions through authenticated HTTP | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#837](https://github.com/chrissherlock/entry/issues/837) | [AR] Verify approved credit exceptions end-to-end through authenticated HTTP | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#838](https://github.com/chrissherlock/entry/issues/838) | [AR] Verify credit exception capabilities, SoD and ledger isolation over HTTP | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#839](https://github.com/chrissherlock/entry/issues/839) | [AR] Verify concurrent credit exception operations preserve credit ceilings | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#840](https://github.com/chrissherlock/entry/issues/840) | Verify credit-exception failure atomicity across lifecycle writes | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Ready | P1 |
| [#841](https://github.com/chrissherlock/entry/issues/841) | Document the verified Receivables credit exception contract | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Blocked | P1 |
| [#921](https://github.com/chrissherlock/entry/issues/921) | Split Receivables service by independently owned business workflows | #3 (Module Implementation) | [#11 — Entry.Receivables — Accounts Receivable](https://github.com/users/chrissherlock/projects/11) | Backlog | P2 |
| [#132](https://github.com/chrissherlock/entry/issues/132) | Complete Treasury's bank-feed, payment-execution and settlement-reconciliation lifecycle | #3 (Module Implementation) | [#12 — Entry.Treasury — Banking & Cash Management](https://github.com/users/chrissherlock/projects/12) | Ready | P2 |
| [#197](https://github.com/chrissherlock/entry/issues/197) | [Treasury] Import and match bank statement CSV lines with durable provenance | #3 (Module Implementation) | [#12 — Entry.Treasury — Banking & Cash Management](https://github.com/users/chrissherlock/projects/12) | Ready | P2 |
| [#231](https://github.com/chrissherlock/entry/issues/231) | [Loan] Specify and verify lifecycle-to-Books posting contracts | #3 (Module Implementation) | [#13 — Entry.Loan — Loans & Offset Audit](https://github.com/users/chrissherlock/projects/13) | Ready | P1 |
| [#230](https://github.com/chrissherlock/entry/issues/230) | [Lease] Specify and verify lifecycle-to-Books posting contracts | #3 (Module Implementation) | [#14 — Entry.Lease — Commercial & Novated Leasing](https://github.com/users/chrissherlock/projects/14) | Ready | P1 |
| [#131](https://github.com/chrissherlock/entry/issues/131) | Complete Payroll's statutory calculation and end-to-end Books posting lifecycle | #3 (Module Implementation) | [#15 — Entry.Pay — Payroll & Statutory](https://github.com/users/chrissherlock/projects/15) | Ready | P2 |
| [#141](https://github.com/chrissherlock/entry/issues/141) | Define and verify Stock's supported inventory valuation and accounting scope | #3 (Module Implementation) | [#16 — Entry.Stock — Inventory & Costing](https://github.com/users/chrissherlock/projects/16) | Ready | P2 |
| [#228](https://github.com/chrissherlock/entry/issues/228) | [Assets] Implement complete fixed-asset disposal accounting in Books | #3 (Module Implementation) | [#17 — Entry.Assets — Fixed Assets & Depreciation](https://github.com/users/chrissherlock/projects/17) | Ready | P1 |
| [#247](https://github.com/chrissherlock/entry/issues/247) | [Assets] Make monthly depreciation requests idempotent per asset and period | #3 (Module Implementation) | [#17 — Entry.Assets — Fixed Assets & Depreciation](https://github.com/users/chrissherlock/projects/17) | Ready | P1 |
| [#1027](https://github.com/chrissherlock/entry/issues/1027) | Verify Entry.Tax module specification, BAS/GST compliance and Books integration | #3 (Module Implementation) | [#18 — Entry.Tax — Statutory Tax, BAS/GST & FBT](https://github.com/users/chrissherlock/projects/18) | Ready | P2 |
| [#232](https://github.com/chrissherlock/entry/issues/232) | [Projects] Complete project WIP recognition and asset-capitalisation posting lifecycle | #3 (Module Implementation) | [#19 — Entry.Projects — Project Costing & WIP](https://github.com/users/chrissherlock/projects/19) | Ready | P2 |

- **Issues that could not be mapped:** None (`0`). All `66 / 66` live open issues in `chrissherlock/entry` remain mapped with zero loss of history, labels, parent/child links, or custom fields.
- **Cross-cutting work preserved intact:**
  - Project `#2` retains `#772`, `#803`, `#852`, `#875`, `#903`, `#1011` (`6` platform/Catalog/CLI items).
  - Project `#4` retains `#1026`.
  - Project `#5` retains all `14` UX & Accessibility issues (`#146`–`#154`, `#847`–`#851`).
  - Project `#6` retains cross-module retirement/consolidation `#159` and `#402`.
  - Project `#8` retains all `14` remediation/test/refactoring/STE issues.

---

## 4. Dependencies, Configuration Changes & Deferred Work

- **Configuration reused identically on all 11 new module Projects:**
  - Public visibility (`--visibility PUBLIC`) and linked to `chrissherlock/entry`.
  - Canonical 6-state `Status` (`Backlog`, `Ready`, `In progress`, `Blocked`, `In review`, `Done`) + 6 shared fields (`Priority`, `Domain`, `Work type`, `Delivery phase`, `Plan reference`, `Progress`).
  - 4 named views per module Project (`Delivery board` BOARD, `Priority view` TABLE, `Dependency view` TABLE, `Verification view` TABLE).
- **Portfolio Integration:** Updated [#1 — Entry ERP: Portfolio & Delivery](https://github.com/users/chrissherlock/projects/1) README with clickable links to all 12 individual module Projects, all 5 cross-cutting Projects, and the archived notice for `#3`. All 12 module parent issues remain visible in `#1` without duplicating issue records.
- **Deferred work untouched:** Books parallel ledgers (`2026-12-21-entry-books-parallel-ledgers-plan.md`) remains explicitly **Deferred / Future** in `Entry.Books` (`#9`); Enterprise Investment Management Phases 4–6 remains deferred in `Investments` (`#7`).
- **Retirement of `#3`:** Updated [#3](https://github.com/users/chrissherlock/projects/3) README with replacement links and archived (`gh project close 3`) only after verifying all 23 module issues were present in Projects `#10`–`#19`.

---

## 5. Validation Evidence & Remaining Work

- **Live GitHub verification (2026-12-28):**
  - `18` open public Projects (`#1`, `#2`, `#4`–`#19`) + `1` archived Project (`#3`).
  - `25 / 25` migrated module issues verified across Projects `#9`–`#19` (`23` from `#3` + `2` from `#2`).
  - `#927` and `#929` removed from `#2` after verifying presence in `#9` (`Entry.Books`).
  - `npm run lint` (0 errors) and `npm run lint:ai-directives` verified on commit.
- **Remaining optional UI step:** Because GitHub GraphQL `createProjectV2View` does not expose saved `filter`/`groupBy` parameters, optional saved filters (`priority:P0,P1`, `status:Blocked`, `status:"In review"`) can be saved in the GitHub Web UI if desired.
