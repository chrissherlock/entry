# Entry ERP — GitHub Projects Portfolio Establishment & Reconciliation Report

- **Date:** 2026-12-28
- **Repository:** `chrissherlock/entry` (`main` at `81841f81`)
- **Scope:** Portfolio establishment, planning/specification audit, eight-Project creation, field/view configuration, 100% open-issue mapping, duplicate consolidation, and live GitHub validation.

---

## 1. Executive Summary

Entry ERP's development backlog has been reorganised into an **8-Project GitHub Projects v2 portfolio** linked to `chrissherlock/entry`. Prior to this exercise, zero GitHub Projects and zero Milestones existed, and all active work was tracked solely through flat issue lists and the `#240` umbrella description.

**Key outcomes delivered and live-verified on GitHub:**
- Created and linked **8 GitHub Projects** (`#1`–`#8`), each configured with canonical 6-state `Status` (`Backlog`, `Ready`, `In progress`, `Blocked`, `In review`, `Done`) and 6 shared custom fields (`Priority`, `Domain`, `Work type`, `Delivery phase`, `Plan reference`, `Progress`).
- Created **41 named views** across the 8 Projects (Table, Board, and Roadmap layouts with configured visible fields).
- Closed exact duplicate **[#162](https://github.com/chrissherlock/entry/issues/162)** (`not_planned`, duplicate of [#161](https://github.com/chrissherlock/entry/issues/161)) and cross-referenced in `#161`.
- Created two canonical 6-part parent issues to eliminate uncovered ownership gaps:
  - **[#1026](https://github.com/chrissherlock/entry/issues/1026)** — *Overhaul whole-of-ERP Financial Check-In and Opening Balances* (Project 4 parent).
  - **[#1027](https://github.com/chrissherlock/entry/issues/1027)** — *Verify Entry.Tax module specification, BAS/GST compliance and Books integration* (`Entry.Tax` parent in Project 3).
- Mapped **100% of open issues (`66 / 66`)** to a single primary delivery Project with every custom field populated, plus **18 programme/module parent items** surfaced in Project 1 (`Entry ERP: Portfolio & Delivery`) without creating a single duplicate issue.
- Preserved all deferred/future boundaries (Books parallel ledgers, Enterprise Investment Management Phases 4–6, Auth/Session `2029-12-26` proposed plan, retired dependency guide).

---

## 2. Existing Projects Audited

- **Command:** `gh project list --owner chrissherlock --closed --limit 50 --format json`
- **Result:** `totalCount: 0` (zero open or closed GitHub Projects existed under `chrissherlock`).
- **Milestones:** `0` existing milestones on `chrissherlock/entry`.
- **Labels:** `80` existing labels preserved intact.
- **Foundations `#124`–`#130`:** `#124`, `#125`, `#126`, `#127`, `#128`, and `#129` are **CLOSED** and verified on `main`. Only **[#130](https://github.com/chrissherlock/entry/issues/130)** (*Establish a production-readiness verification gate for the accounting platform*) remains open and is mapped to Project 1 as the programme exit gate.

---

## 3. Plans and Specifications Reviewed

| Document | Verified Status | Classification | Owning Project |
|---|---|---|---|
| `devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md` | Approved | Active (Master Roadmap) | Project 1 & Project 2 |
| `devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md` | In Progress | Active | Project 5 |
| `devdocs/plans/2026-12-17-accounts-receivable-module-plan.md` | In Progress | Active (`#165` tree) | Project 3 & Project 6 |
| `devdocs/plans/2026-12-20-entry-issue-triage-and-remediation-roadmap.md` | Proposed (revalidated 2026-12-20) | Active (live state in `#240`) | Project 8 |
| `devdocs/plans/2026-12-21-entry-books-novated-lease-consolidation-plan.md` | In Progress | Active (`#159`, `#402`) | Project 6 |
| `devdocs/plans/2026-12-21-entry-books-operational-retirement-inventory.md` | In Progress | Active (`#159`) | Project 6 & Project 8 |
| `devdocs/plans/2026-12-27-entry-investments-stage-2-3-implementation-plan.md` | Approved | Active / Ready (`#233`) | Project 7 |
| `devdocs/plans/2026-12-28-entry-financial-check-in-opening-balances-overhaul-plan.md` | Proposed | Ready (`#1026` parent created) | Project 4 |
| `devdocs/plans/2029-12-26-entry-auth-session-token-implementation-plan.md` | Proposed (body dated `2026-12-26`; `2029` filename typo) | Deferred / Proposed (not activated) | Project 2 (Deferred) |
| `devdocs/plans/2026-12-21-entry-books-parallel-ledgers-plan.md` | Proposed (requires new ADR-0023) | Deferred / Future (not activated) | Deferred |
| `devdocs/plans/2026-12-13-enterprise_investment_management_erp_implementation_plan.md` | Superseded (`#156`) | Deferred / Reference Only | Deferred |
| `devdocs/plans/entry_erp_implementation_dependency_diagram_sequencing_guide.md` | Superseded | Retired / Reference Only | Retired |
| `devdocs/plans/completed/*` (41 files) & `devdocs/plans/misc/*` (1 file) | Historical / Misc | Completed / Reference | Historical |

---

## 4. Eight-Project Portfolio Design (Live Configuration)

| Key | GitHub Project | Live Items | Configured Views |
|---|---|---:|---|
| P1 | [#1 — Entry ERP: Portfolio & Delivery](https://github.com/users/chrissherlock/projects/1) | 21 | 7 (View 1 (TABLE), Portfolio overview (TABLE), Delivery board (BOARD), Priority view (TABLE), Dependency view (TABLE), Roadmap view (ROADMAP), Verification view (TABLE)) |
| P2 | [#2 — Core Platform, Architecture & Security](https://github.com/users/chrissherlock/projects/2) | 8 | 5 (View 1 (TABLE), Delivery board (BOARD), Priority view (TABLE), Dependency view (TABLE), Verification view (TABLE)) |
| P3 | [#3 — Module Implementation & Integration](https://github.com/users/chrissherlock/projects/3) | 23 | 6 (View 1 (TABLE), Module view (TABLE), Delivery board (BOARD), Priority view (TABLE), Dependency view (TABLE), Verification view (TABLE)) |
| P4 | [#4 — Financial Setup & Opening Balances](https://github.com/users/chrissherlock/projects/4) | 1 | 5 (View 1 (TABLE), Delivery board (BOARD), Priority view (TABLE), Dependency view (TABLE), Verification view (TABLE)) |
| P5 | [#5 — UX, Workbenches & Accessibility](https://github.com/users/chrissherlock/projects/5) | 14 | 4 (View 1 (TABLE), Delivery board (BOARD), Priority view (TABLE), Verification view (TABLE)) |
| P6 | [#6 — Financial Operations & Books Integration](https://github.com/users/chrissherlock/projects/6) | 2 | 5 (View 1 (TABLE), Delivery board (BOARD), Priority view (TABLE), Dependency view (TABLE), Verification view (TABLE)) |
| P7 | [#7 — Investments & Portfolio Accounting](https://github.com/users/chrissherlock/projects/7) | 1 | 4 (View 1 (TABLE), Delivery board (BOARD), Priority view (TABLE), Verification view (TABLE)) |
| P8 | [#8 — Existing Issues, Technical Debt & Remediation](https://github.com/users/chrissherlock/projects/8) | 14 | 5 (View 1 (TABLE), Remediation view (TABLE), Delivery board (BOARD), Priority view (TABLE), Verification view (TABLE)) |

**Common Fields Configured on All 8 Projects:**
- `Status` (Single Select): `Backlog`, `Ready`, `In progress`, `Blocked`, `In review`, `Done`
- `Priority` (Single Select): `P0`, `P1`, `P2`, `P3`
- `Domain` (Single Select): 18 ERP domains (`Platform / Core`, `Books`, `Receivables`, `Payables`, `Treasury`, `Lease`, `Loan`, `Pay`, `Stock`, `Assets`, `Tax`, `Projects`, `Investments`, `Financial Setup`, `UX & A11y`, `Catalog`, `Testing & QA`, `Documentation`)
- `Work type` (Single Select): `Feature`, `Defect`, `Security`, `Architecture`, `Integration`, `Testing`, `Documentation`, `Refactoring`, `Governance`
- `Delivery phase` (Single Select): `Wave 3`, `Wave 4`, `Stage 2–3`, `Setup Overhaul`, `Deferred / Future`
- `Plan reference` (Text): Source planning/specification document path
- `Progress` (Text): Verified acceptance-gate progress summary

---

## 5. Module Inventory and Specification Mapping (Stage 5 Register)

All 12 canonical modules have Level 4 specifications in `docs/specs/modules/` (audited `2026-12-22`) and are mounted in runtime per `src/models/shared/module-registry.js`, with conservative `capabilityCompleteness: partial` and `verification: unverified` until full lifecycle verification passes.

| Module | Canonical Key | Specification | Runtime Path | Module Parent / Key Issues | Primary Project | Verification Status |
|---|---|---|---|---|---|---|
| **Entry.Books** | `entry.books` | `docs/specs/modules/entry-books.md` | `src/models/ledger/` | [#927](https://github.com/chrissherlock/entry/issues/927), [#929](https://github.com/chrissherlock/entry/issues/929), [#159](https://github.com/chrissherlock/entry/issues/159) | P2 / P6 | Partial / unverified |
| **Entry.Receivables** | `entry.books.ar` | `docs/specs/modules/entry-receivables.md` | `apps/receivables/` | [#165](https://github.com/chrissherlock/entry/issues/165) (→ `#169`, `#184`, `#185`, `#815`–`#841`, `#921`) | P3 (linked P6) | Partial / unverified |
| **Entry.Payables** | `entry.books.ap` | `docs/specs/modules/entry-payables.md` | `apps/payables/` | [#229](https://github.com/chrissherlock/entry/issues/229) *(Stage 1 `#587`–`#597` & `#934`/`#937` closed)* | P3 (linked P6) | Partial / unverified |
| **Entry.Treasury** | `entry.treasury` | `docs/specs/modules/entry-treasury.md` | `apps/treasury/` | [#132](https://github.com/chrissherlock/entry/issues/132), [#197](https://github.com/chrissherlock/entry/issues/197) *(remittance `#585`/`#556` closed)* | P3 (linked P6) | Partial / unverified |
| **Entry.Lease** | `entry.lease` | `docs/specs/modules/entry-lease.md` | `apps/leasing/` | [#230](https://github.com/chrissherlock/entry/issues/230), [#402](https://github.com/chrissherlock/entry/issues/402) *(`#512`/`#524`–`#526` closed)* | P3 / P6 | Partial / unverified |
| **Entry.Loan** | `entry.loan` | `docs/specs/modules/entry-loan.md` | `apps/loans/` | [#231](https://github.com/chrissherlock/entry/issues/231) *(`#155` & `#248` closed)* | P3 | Partial / unverified |
| **Entry.Pay** | `entry.pay` | `docs/specs/modules/entry-pay.md` | `apps/payroll/` | [#131](https://github.com/chrissherlock/entry/issues/131) *(`#526`, `#613`, `#615`–`#622` closed)* | P3 | Partial / unverified |
| **Entry.Stock** | `entry.stock` | `docs/specs/modules/entry-stock.md` | `apps/stock/` | [#141](https://github.com/chrissherlock/entry/issues/141) | P3 | Partial / unverified |
| **Entry.Assets** | `entry.assets` | `docs/specs/modules/entry-assets.md` | `apps/assets/` | [#228](https://github.com/chrissherlock/entry/issues/228), [#247](https://github.com/chrissherlock/entry/issues/247), [#147](https://github.com/chrissherlock/entry/issues/147) (P5 UX) | P3 (UX in P5) | Partial / unverified |
| **Entry.Projects** | `entry.projects` | `docs/specs/modules/entry-projects.md` | `apps/projects/` | [#232](https://github.com/chrissherlock/entry/issues/232) | P3 | Partial / unverified |
| **Entry.Investments** | `entry.investments` | `docs/specs/modules/entry-investments.md` | `apps/investments/` | [#233](https://github.com/chrissherlock/entry/issues/233), [#148](https://github.com/chrissherlock/entry/issues/148) (P5 UX) *(`#933` closed)* | P7 (UX in P5) | Stage 1 live; Stages 2–3 open |
| **Entry.Tax** | `entry.tax` | `docs/specs/modules/entry-tax.md` | `apps/tax/` | [#1027](https://github.com/chrissherlock/entry/issues/1027) *(created; `#525` & `#936` closed)* | P3 | Partial / unverified |

---

## 6. Existing Issue Classification and Mapping Register (`66 / 66` Open Issues)

| Issue | Title | Primary Project | In P1? | Status | Priority | Domain | Work type | Delivery phase |
|---|---|---|:---:|---|---|---|---|---|
| [#130](https://github.com/chrissherlock/entry/issues/130) | Establish a production-readiness verification gate for the accounting platform | [#1 (P1)](https://github.com/users/chrissherlock/projects/1) | Yes | Blocked | P1 | Platform / Core | Governance | Wave 3 |
| [#131](https://github.com/chrissherlock/entry/issues/131) | Complete Payroll's statutory calculation and end-to-end Books posting lifecycle | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P2 | Pay | Feature | Wave 3 |
| [#132](https://github.com/chrissherlock/entry/issues/132) | Complete Treasury's bank-feed, payment-execution and settlement-reconciliation lifecycle | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P2 | Treasury | Feature | Wave 3 |
| [#135](https://github.com/chrissherlock/entry/issues/135) | Strengthen Layer 3 and Layer 4 integration tests to assert every business transition | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Ready | P1 | Testing & QA | Testing | Wave 3 |
| [#140](https://github.com/chrissherlock/entry/issues/140) | Define end-to-end functional acceptance scenarios for every first-party module | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Ready | P2 | Testing & QA | Testing | Wave 3 |
| [#141](https://github.com/chrissherlock/entry/issues/141) | Define and verify Stock's supported inventory valuation and accounting scope | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P2 | Stock | Feature | Wave 3 |
| [#146](https://github.com/chrissherlock/entry/issues/146) | [UX] Render profile-aware module display names in the ERP launcher | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Defect | Wave 4 |
| [#147](https://github.com/chrissherlock/entry/issues/147) | [UX] Add reviewed disposal and depreciation workflows to Entry.Assets | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P1 | Assets | Feature | Wave 4 |
| [#148](https://github.com/chrissherlock/entry/issues/148) | [UX] Show individual open tax lots and add trade pre-commit review in Entry.Investments | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | Investments | Feature | Wave 4 |
| [#149](https://github.com/chrissherlock/entry/issues/149) | [A11y] Standardise theme tokens, feedback and skip navigation across six satellite workbenches | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Feature | Wave 4 |
| [#150](https://github.com/chrissherlock/entry/issues/150) | [UX] Replace operator-facing manual outbox sync with business posting status | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P1 | UX & A11y | Feature | Wave 4 |
| [#151](https://github.com/chrissherlock/entry/issues/151) | [UX] Move Stock and Payroll GL defaults into Accounting Configuration | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Feature | Wave 4 |
| [#152](https://github.com/chrissherlock/entry/issues/152) | [UX] Restructure shared ERP header around entity, environment and workspace context | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Feature | Wave 4 |
| [#153](https://github.com/chrissherlock/entry/issues/153) | [UX] Simplify onboarding language and reorganise Settings into four capability-gated areas | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Backlog | P2 | UX & A11y | Feature | Wave 4 |
| [#154](https://github.com/chrissherlock/entry/issues/154) | [A11y] Add browser-level WCAG 2.2 AA coverage for Entry Workbenches | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Testing | Wave 4 |
| [#159](https://github.com/chrissherlock/entry/issues/159) | Retire extracted operational domains from Entry.Books (routes, UI, models and persistence) | [#6 (P6)](https://github.com/users/chrissherlock/projects/6) | Yes | Blocked | P1 | Books | Refactoring | Wave 4 |
| [#160](https://github.com/chrissherlock/entry/issues/160) | [Chore] Break up oversized modules behind characterization tests (ledger, catalog, settings, app shell) | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Books | Refactoring | Wave 4 |
| [#161](https://github.com/chrissherlock/entry/issues/161) | Refactor createApp in src/app.js into modular middleware, routers, and helpers | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Platform / Core | Refactoring | Wave 4 |
| [#163](https://github.com/chrissherlock/entry/issues/163) | Group flat src/controllers/ files into domain subdirectories | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Platform / Core | Refactoring | Wave 4 |
| [#165](https://github.com/chrissherlock/entry/issues/165) | Implement Entry.Receivables satellite module and Order-to-Cash lifecycle | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | In progress | P1 | Receivables | Feature | Wave 3 |
| [#169](https://github.com/chrissherlock/entry/issues/169) | [AR] Complete operational Order-to-Cash workflows after satellite foundation | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P2 | Receivables | Feature | Wave 3 |
| [#184](https://github.com/chrissherlock/entry/issues/184) | [AR] Enforce customer credit limits against concurrency-safe receivables exposure | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | In progress | P1 | Receivables | Defect | Wave 3 |
| [#185](https://github.com/chrissherlock/entry/issues/185) | [AR] Persist actor attribution for receipts, applications and credit-hold changes | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Security | Wave 3 |
| [#197](https://github.com/chrissherlock/entry/issues/197) | [Treasury] Import and match bank statement CSV lines with durable provenance | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P2 | Treasury | Feature | Wave 3 |
| [#228](https://github.com/chrissherlock/entry/issues/228) | [Assets] Implement complete fixed-asset disposal accounting in Books | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P1 | Assets | Integration | Wave 3 |
| [#229](https://github.com/chrissherlock/entry/issues/229) | [Payables] Complete supplier payment posting and settlement lifecycle | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P1 | Payables | Integration | Wave 3 |
| [#230](https://github.com/chrissherlock/entry/issues/230) | [Lease] Specify and verify lifecycle-to-Books posting contracts | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P1 | Lease | Integration | Wave 3 |
| [#231](https://github.com/chrissherlock/entry/issues/231) | [Loan] Specify and verify lifecycle-to-Books posting contracts | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P1 | Loan | Integration | Wave 3 |
| [#232](https://github.com/chrissherlock/entry/issues/232) | [Projects] Complete project WIP recognition and asset-capitalisation posting lifecycle | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P2 | Projects | Integration | Wave 3 |
| [#233](https://github.com/chrissherlock/entry/issues/233) | [Investments] Complete investment disposal, dividend and corporate-action posting contracts | [#7 (P7)](https://github.com/users/chrissherlock/projects/7) | Yes | Ready | P2 | Investments | Integration | Stage 2–3 |
| [#240](https://github.com/chrissherlock/entry/issues/240) | [META] Coordinate dependency-ordered engineering remediation across Entry.ERP | [#1 (P1)](https://github.com/users/chrissherlock/projects/1) | Yes | In progress | P1 | Platform / Core | Governance | Wave 3 |
| [#243](https://github.com/chrissherlock/entry/issues/243) | [TESTING] Review and consolidate the Entry test-suite architecture | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Ready | P2 | Testing & QA | Testing | Wave 3 |
| [#247](https://github.com/chrissherlock/entry/issues/247) | [Assets] Make monthly depreciation requests idempotent per asset and period | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Assets | Defect | Wave 3 |
| [#250](https://github.com/chrissherlock/entry/issues/250) | [META][TESTING] Implement and complete the hybrid test-suite reorganisation | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | Yes | In progress | P2 | Testing & QA | Testing | Wave 3 |
| [#310](https://github.com/chrissherlock/entry/issues/310) | [PERFORMANCE] Capture targeted Node.js and Chromium profiles for slow browser workflows | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P2 | Testing & QA | Testing | Wave 4 |
| [#312](https://github.com/chrissherlock/entry/issues/312) | [PERFORMANCE] Profile slow Node.js unit tests at test and file granularity | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P2 | Testing & QA | Testing | Wave 4 |
| [#402](https://github.com/chrissherlock/entry/issues/402) | Canonical Novated packaging profiles and account-level service parity | [#6 (P6)](https://github.com/users/chrissherlock/projects/6) | Yes | Ready | P1 | Lease | Integration | Wave 3 |
| [#670](https://github.com/chrissherlock/entry/issues/670) | Establish a clean ESLint and Prettier baseline without bulk cleanup | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Platform / Core | Refactoring | Wave 4 |
| [#772](https://github.com/chrissherlock/entry/issues/772) | Introduce entry-cli with a unified command interface and interactive shell | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | Yes | Ready | P2 | Platform / Core | Feature | Wave 3 |
| [#803](https://github.com/chrissherlock/entry/issues/803) | Establish and validate Catalog storage trust capacity beyond the 100,000-object limit | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Backlog | P1 | Catalog | Security | Wave 4 |
| [#815](https://github.com/chrissherlock/entry/issues/815) | [AR] Verify credit exception modes end-to-end and document the supported contract | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | In progress | P1 | Receivables | Testing | Wave 4 |
| [#836](https://github.com/chrissherlock/entry/issues/836) | [AR] Verify warning-mode credit exceptions through authenticated HTTP | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Testing | Wave 4 |
| [#837](https://github.com/chrissherlock/entry/issues/837) | [AR] Verify approved credit exceptions end-to-end through authenticated HTTP | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Testing | Wave 4 |
| [#838](https://github.com/chrissherlock/entry/issues/838) | [AR] Verify credit exception capabilities, SoD and ledger isolation over HTTP | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Security | Wave 4 |
| [#839](https://github.com/chrissherlock/entry/issues/839) | [AR] Verify concurrent credit exception operations preserve credit ceilings | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Testing | Wave 4 |
| [#840](https://github.com/chrissherlock/entry/issues/840) | Verify credit-exception failure atomicity across lifecycle writes | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Ready | P1 | Receivables | Testing | Wave 4 |
| [#841](https://github.com/chrissherlock/entry/issues/841) | Document the verified Receivables credit exception contract | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Blocked | P1 | Receivables | Documentation | Wave 4 |
| [#847](https://github.com/chrissherlock/entry/issues/847) | Define permission-aware global Search in the v2 shell | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P1 | UX & A11y | Feature | Wave 4 |
| [#848](https://github.com/chrissherlock/entry/issues/848) | Standardize operational UI state behaviour across Workbenches | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Feature | Wave 4 |
| [#849](https://github.com/chrissherlock/entry/issues/849) | Define consistent high-volume Workbench ergonomics | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Backlog | P2 | UX & A11y | Feature | Wave 4 |
| [#850](https://github.com/chrissherlock/entry/issues/850) | Reconcile UX specification and plan contradictions | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | No | Ready | P2 | UX & A11y | Documentation | Wave 4 |
| [#851](https://github.com/chrissherlock/entry/issues/851) | Complete usability sessions and 16-screen accessibility sign-off | [#5 (P5)](https://github.com/users/chrissherlock/projects/5) | Yes | Blocked | P1 | UX & A11y | Testing | Wave 4 |
| [#852](https://github.com/chrissherlock/entry/issues/852) | Obtain independent external security review of Catalog tutorial reset controls | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Backlog | P2 | Catalog | Security | Wave 4 |
| [#875](https://github.com/chrissherlock/entry/issues/875) | Define safe, explicitly authorised cleanup of Catalog restore recovery snapshots | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Backlog | P2 | Catalog | Architecture | Wave 4 |
| [#888](https://github.com/chrissherlock/entry/issues/888) | Bring current documentation into compliance with the STE writing standard | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P2 | Documentation | Documentation | Wave 4 |
| [#903](https://github.com/chrissherlock/entry/issues/903) | Expose ERP tenant-identity repair through secure operator interfaces | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Ready | P2 | Platform / Core | Security | Wave 3 |
| [#921](https://github.com/chrissherlock/entry/issues/921) | Split Receivables service by independently owned business workflows | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | No | Backlog | P2 | Receivables | Refactoring | Wave 4 |
| [#927](https://github.com/chrissherlock/entry/issues/927) | Route every journal-entry write through one validated posting path in Entry.Books | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | Yes | Ready | P1 | Books | Architecture | Wave 3 |
| [#929](https://github.com/chrissherlock/entry/issues/929) | Define the multi-entity consolidation and intercompany elimination model | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Backlog | P2 | Books | Architecture | Wave 4 |
| [#930](https://github.com/chrissherlock/entry/issues/930) | Decide build, integrate or defer for manufacturing, CRM and HR domains | [#1 (P1)](https://github.com/users/chrissherlock/projects/1) | Yes | Backlog | P3 | Platform / Core | Architecture | Wave 4 |
| [#931](https://github.com/chrissherlock/entry/issues/931) | Detect unsupported test environments and stabilise the graceful-shutdown test | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Testing & QA | Defect | Wave 4 |
| [#932](https://github.com/chrissherlock/entry/issues/932) | Define a lighter issue and PR path for small changes | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P3 | Documentation | Governance | Wave 4 |
| [#978](https://github.com/chrissherlock/entry/issues/978) | Audit issue documentation obligations and reconcile completion reasons across the #627 workstream | [#8 (P8)](https://github.com/users/chrissherlock/projects/8) | No | Backlog | P2 | Documentation | Governance | Wave 4 |
| [#1011](https://github.com/chrissherlock/entry/issues/1011) | Add safe SQLite transaction diagnostics for developer troubleshooting | [#2 (P2)](https://github.com/users/chrissherlock/projects/2) | No | Backlog | P2 | Platform / Core | Testing | Wave 4 |
| [#1026](https://github.com/chrissherlock/entry/issues/1026) | Overhaul whole-of-ERP Financial Check-In and Opening Balances | [#4 (P4)](https://github.com/users/chrissherlock/projects/4) | Yes | Ready | P1 | Financial Setup | Feature | Setup Overhaul |
| [#1027](https://github.com/chrissherlock/entry/issues/1027) | Verify Entry.Tax module specification, BAS/GST compliance and Books integration | [#3 (P3)](https://github.com/users/chrissherlock/projects/3) | Yes | Ready | P2 | Tax | Governance | Wave 3 |

---

## 7. Dependency and Sequencing Analysis

```mermaid
flowchart LR
    P2["P2: Core Platform, Architecture & Security\n(#927, #772, #803)"] --> P3["P3: Module Implementation\n(#131, #132, #141, #165, #228-#232, #1027)"]
    P2 --> P4["P4: Financial Setup & Opening Balances\n(#1026)"]
    P2 --> P5["P5: UX, Workbenches & Accessibility\n(#146-#154, #847-#851)"]
    P2 --> P7["P7: Investments Stage 2-3\n(#233)"]
    P3 --> P6["P6: Financial Ops & Books Integration\n(#159, #402)"]
    P5 --> P6
    P8["P8: Remediation & Test Architecture\n(#135, #140, #243, #250, #160-#163)"] --> P1["P1: Portfolio & Delivery\n(#240, #130 Release Gate)"]
    P3 --> P1
    P4 --> P1
    P5 --> P1
    P6 --> P1
    P7 --> P1
```

**Parallel Delivery Opportunities:**
- **Lane A (Books Core & Setup):** `#927` (P2) → `#1026` (P4) can proceed in parallel with independent module lifecycles.
- **Lane B (Specialist Modules):** `#131`, `#132`, `#141`, `#165`, `#228`/`#247`, `#229`, `#230`, `#231`, `#232`, `#1027` (P3) and `#233` (P7) can run concurrently now that Wave 1–2 foundations (`#124`–`#129`, `#489`, `#585`, `#744`, `#796`) are closed.
- **Lane C (UX & A11y):** `#146`–`#154` and `#847`–`#850` (P5) run in parallel, converging at `#851` sign-off before legacy Books UI retirement (`#159`, P6).
- **Lane D (Assurance & Debt):** `#250`/`#243`/`#135`/`#140` (P8) run alongside module work to unblock `#130`.

---

## 8. Deferred and Future Work (Explicitly Not Activated)

- **Books Parallel Ledgers** (`devdocs/plans/2026-12-21-entry-books-parallel-ledgers-plan.md`): Deferred future capability; requires new ADR-0023 before activation. Zero active issues created.
- **Enterprise Investment Management Phases 4–6** (`devdocs/plans/2026-12-13-enterprise_investment_management_erp_implementation_plan.md`): Superseded by Stage 2–3 plan (`#156`); retained strictly as reference vision.
- **Auth, Session & Token Subsystem Plan** (`devdocs/plans/2029-12-26-entry-auth-session-token-implementation-plan.md`): Proposed status; `2029` is a filename typo (document updated `2026-12-26`). Retained in Project 2 deferred backlog until formally approved.
- **Retired Implementation Dependency & Sequencing Guide** (`devdocs/plans/entry_erp_implementation_dependency_diagram_sequencing_guide.md`): Retired historical evidence.

---

## 9. Configuration Changes Made

- Refreshed `gh` CLI OAuth scopes with `project,read:project`.
- Created and linked 8 GitHub Projects (`#1`–`#8`) under `chrissherlock` to `chrissherlock/entry`.
- Updated built-in `Status` field to canonical 6-state values and created 6 shared custom fields on all 8 Projects.
- Created 41 named views across all 8 Projects.
- Added all 66 open issues to their primary Projects (plus 17 cross-linked major parents to Project 1) and populated all custom fields.

---

## 10. Issues Requiring Clarification

- **`#803`** (*Catalog storage trust capacity beyond 100,000 objects*): Reprioritised to Wave 4 with a 4-step plan; mapped to Project 2 (`Backlog`).
- **`#930`** (*Decide build, integrate or defer for manufacturing, CRM and HR domains*): Architectural strategy decision; mapped to Project 1 (`Backlog`).
- **`#978`** (*Audit issue documentation obligations across #627 workstream*): Governance audit; mapped to Project 8 (`Backlog`).
- **`devdocs/plans/2029-12-26-entry-auth-session-token-implementation-plan.md`**: Recommend renaming to `2026-12-26-...` when formally approved and activated in Project 2.

---

## 11. Issues Created, Modified or Closed

- **Closed (Duplicate):** [#162](https://github.com/chrissherlock/entry/issues/162) — closed as `not_planned` (duplicate of [#161](https://github.com/chrissherlock/entry/issues/161)); cross-reference comment posted on `#161`.
- **Created (Project 4 Parent):** [#1026](https://github.com/chrissherlock/entry/issues/1026) — *Overhaul whole-of-ERP Financial Check-In and Opening Balances*.
- **Created (Entry.Tax Parent):** [#1027](https://github.com/chrissherlock/entry/issues/1027) — *Verify Entry.Tax module specification, BAS/GST compliance and Books integration*.
- **Updated:** [#240](https://github.com/chrissherlock/entry/issues/240) — reconciled with `#162` closure, `#1026`/`#1027` additions, and live links to the 8 GitHub Projects.

---

## 12. Incomplete Work & Exact API Limitations

- **Saved View Filters & Groupings:** GitHub's Projects v2 GraphQL `createProjectV2View` mutation supports `name`, `layout`, and `visibleFieldIds`, but does **not** expose `filter` or `groupBy` parameters via API. All 41 views have been created with the correct layout and visible columns; to activate one-click grouping/filtering in the GitHub Web UI:
  - *Priority view:* filter `priority:P0,P1`
  - *Dependency view:* filter `status:Blocked`
  - *Verification view:* filter `status:"In review"`
  - *Module view (P3):* Group by `Domain`
  - *Remediation view (P8):* Group by `Work type`
  - *Portfolio overview (P1):* Group by `Delivery phase`

---

## 13. Validation Evidence

- **Live GitHub Projects verified:** `8 / 8` open Projects linked to `chrissherlock/entry`.
- **Live open issues verified:** `66 / 66` open issues mapped (`0` unmapped, `0` duplicate issue records created).
- **Live item counts per Project:** P1=`21`, P2=`8`, P3=`23`, P4=`1`, P5=`14`, P6=`2`, P7=`1`, P8=`14` (sum of primary assignments across P1–P8 = `66`, plus `18` parent roll-ups in P1 = `84` total item links).
- **Pre-commit validation:** `npm run lint` (0 errors) and `npm run lint:ai-directives` verified on commit.

---

## 14. Recommended Next Steps

1. Apply the saved filter/group settings listed in Section 12 in the GitHub Projects Web UI (takes ~2 minutes total).
2. Begin **Wave 3** execution starting with **#927** (single validated Books posting path in Project 2) and parallel module lifecycle verification in Project 3 (**#165**, **#228**, **#229**, **#230**, **#231**, **#131**, **#132**, **#1027**).
3. Decompose **#1026** (Project 4 Financial Check-In & Opening Balances) into staged child issues when ready to activate that workstream.
