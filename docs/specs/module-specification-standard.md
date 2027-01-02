# Entry.ERP Module Specification Standard (`docs/specs/module-specification-standard.md`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 2 (Cross-Cutting Normative Standard — Spec on Module Specs) |
| **Status** | Active |
| **Applies To** | All 12 canonical Level 4 Module Specifications under [`docs/specs/modules/`](modules/README.md) |
| **Governing ADRs** | [ADR-0001](../adr/0001-financial-system-of-record-architecture.md), [ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0006](../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](../adr/0007-canonical-module-registry-and-identity.md), [ADR-0008](../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0009](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0014](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md) |
| **Companion Standards** | [Entry UX Architecture Spec](entry-ux-architecture-spec.md), [Cross-Module Accounting Posting Rules Register](accounting-posting-rules-register.md), [11-Domain ERP Ownership Matrix](erp-module-ownership-matrix.md), [Accessibility Audit Contract](accessibility-audit.md) |

---

## 1. Purpose & Audience

> **Core Readership Rule:** Every module specification **MUST** be written for **programmers who have little to no prior knowledge of the module's accounting, financial, tax, or business domain**. Never assume the reader knows bookkeeping terminology, statutory acronyms (e.g., *BAS*, *GST*, *FBT*, *RFBA*, *AASB 16*, *FIFO*, *3-way match*, *contra account*, *WIP*), or why an internal control exists. Explain every domain concept in plain English with a concrete real-world example the first time it appears.

Every module specification in [`docs/specs/modules/`](modules/README.md) serves **three equal audiences**:

1. **Programmers new to the module domain (Primary Baseline):** Must explain *what* the business domain is, *why* each accounting concept, statutory rule, and internal control exists, and *how* real-world events map to data and journals — assuming zero prior bookkeeping, finance, or ERP experience.
2. **Backend & Data Engineers:** Must document the authoritative database schema (every table, column, type, constraint, FK, trigger), business logic, state machines, precision/rounding rules, REST API contracts, outbox/inter-module flows, and error/idempotency semantics.
3. **Frontend & UX Designers / Implementers:** Must act as a **direct blueprint for UI/UX implementation** — specifying v2.0 "Daintree" screens, tabs, headline metrics, wireframes, field-by-field form contracts, permission-to-UI slot mappings, SoD-driven UI states, and Personal vs. Business / Regular vs. Accountant View adaptations.

---

## 2. Specification Philosophy: Complete, Fully Featured Target Contract

This standard implements the repository-wide [Specification Authority and Conformance Standard](specification-authority-standard.md). A module specification is a normative engineering requirements contract for the complete target module. It MUST define required behaviour independently of current implementation status. Current implementation status belongs in linked conformance and implementation records.

Every module specification in `docs/specs/modules/` **MUST** describe the **complete, fully featured, production-grade module** — everything required for the module to be fully functional end-to-end across domain logic, accounting, database schema, APIs, permissions, SoD, jurisdictions, and v2.0 "Daintree" UI/UX:

- **Specify the full target behaviour cleanly:** Include every workflow, table, endpoint, posting rule, wireframe, and form contract required for a fully featured module, **including capabilities not yet implemented in code**.
- **Do not clutter normative sections with implementation-status disclaimers:** Specifications are **normative target blueprints**, not release notes. A separate implementation/diff process compares the spec against the codebase to identify and build unimplemented functionality.
- **Keep live implementation audits in the central register:** Current source-verified producer and posting-path status is audited separately in [accounting-posting-rules-register.md](accounting-posting-rules-register.md) and [`CANONICAL_MODULE_REGISTRY`](../../src/models/shared/module-registry.js). Module specs cross-reference that register rather than duplicating per-feature `implemented` / `not implemented` flags throughout the spec body.

---

## 3. Mandatory Document Header (Metadata Table)

Every `docs/specs/modules/entry-<module>.md` file **MUST** start with this standardized Markdown metadata table immediately below the H1 title:

```markdown
# Module Specification: `Entry.<Name>` (`entry.<key>`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Canonical Module Specification |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `<canonical_id>` (aliases: `<aliases>`) |
| **Layer / Category** | `<Core \| Layer 2 \| Layer 3 \| Layer 4>` |
| **Codebase Paths** | Backend `<path>` · v2 UI `<path>` · Legacy UI `<path>` |
| **Database File** | `<data/systems/<slug>.db \| data/apps/<mod>/<slug>.db>` |
| **Governing ADRs** | [ADR-XXXX](../../adr/...) |
| **Provenance Sources** | GitHub Issues/PRs `#...` · Related Docs `<paths>` |
| **Last Source Audit** | `<YYYY-MM-DD>` against `<git commit or branch>` |
```

---

## 4. Mandatory 16-Section Structure

Every module specification **MUST** contain the following **16 sections in exact order**. If a section genuinely does not apply to a module (e.g., `Entry.Books` is the consumer rather than a satellite outbox producer), keep the heading and state *"Not applicable — `<reason>`"* so the structure remains machine-verifiable across all 12 specs.

### Section 1 — Domain Primer, Module Overview, Scope & Where It Fits in Entry.ERP *(For Domain-New Developers)*
- **Module Overview & Role in the Overall App:** Clear plain-English explanation of what the module is, who uses it (Personal vs. Business personas), which architectural layer it sits in (`Core` / `Layer 2` / `Layer 3` / `Layer 4`), how it fits into the overall Entry.ERP suite alongside `Entry.Books` and sibling modules, and when a tenant enables or relies on it.
- **Module Scope (In-Scope vs. Out-of-Scope):** Explicit statement of the functional perimeter of the module — what workflows, entities, calculations, and responsibilities are **In Scope** for a fully featured implementation versus explicitly **Out of Scope** (owned by sibling modules or external systems).
- **What problem this module solves** in real-world bookkeeping/business terms (zero unexplained jargon).
- **Key domain concepts & glossary** (e.g., *double-entry*, *accrual vs. cash*, *control account*, *3-way match*, *contra account*) explained with short concrete examples.
- **Domain Ownership & Boundaries:**
  - **Owns:** Exact operational/financial records and calculations.
  - **Does Not Own:** Explicit handoff boundaries to other Entry modules (aligned with [ADR-0008](../adr/0008-cross-module-domain-ownership-matrix.md)).
- **System-of-Record Diagram:** Mermaid `flowchart LR` showing inputs, internal processing, outputs, and upstream/downstream module connections.

### Section 2 — Historical Decisions, Account Decisions & Module Domain Decisions
- **Historical & Architectural Decisions:** Chronological summary of *why* this module is structured the way it is (linking to governing ADRs, retired legacy tables/paths, and migration history).
- **Chart of Accounts & Control Account Decisions:** Which GL control accounts, clearing accounts, contra accounts, and `accounts.access_tier` confidentiality tiers (`general`, `payroll`, `banking`, `executive`) this module uses or enforces.
- **Module-Specific Domain Decisions:** Concrete design choices and trade-offs unique to this module (e.g., immutable void-via-reversal instead of hard delete, effective-dated tax code versioning, integer-cent storage, 8-decimal investment quantities).

### Section 3 — Jurisdictional & Legal Compliance Rules
- **How the Module Fits Into Legal / Statutory Frameworks:** Accounting standards (e.g., AASB / IFRS, statutory record retention, audit trail immutability, tax reporting obligations).
- **Per-Jurisdiction Behaviour Matrix:**
  - **Australia (`AU` — Primary Baseline):** Financial Year (`1 Jul – 30 Jun`), GST (`10%`, `GST_FREE`, `INPUT_TAXED`, `BAS_EXCL`), BAS reporting, STP/FBT/Superannuation where applicable, ATO record-keeping rules.
  - **Other Jurisdictions (`NZ`, `UK`, `US`, `EU`, Generic):** How tax rates, fiscal year start months, statutory labels, currency formatting, and rounding rules parameterize or extend. Define the complete normative behaviour without implementation-status badges; record current support separately.

### Section 4 — Inputs, Outputs, Business Logic & State Machines
- **Inputs & Outputs Table:** Every external/internal input (user forms, CSV/PDF/OCR imports, inbound events, scheduled jobs) and every output (journals, outbox events, reports, exports, audit records).
- **Lifecycle State Machines:** Mermaid `stateDiagram-v2` for every core aggregate (e.g., `DRAFT → PENDING_APPROVAL → POSTED → REVERSED`), explicitly documenting:
  - Allowed transitions and triggering roles/actions.
  - Forbidden transitions (e.g., editing a posted journal, deleting a settled payment).
  - Reversibility & correction model (compensating reversal vs. edit).
- **Numeric Precision, Currency & Rounding Rules:** Exact storage units (`*_cents`, `quantity_milli`, `rate_bps`, 8dp units), rounding mode, multi-currency / FX translation behaviour, and zero-drift invariants (`SUM(debit_cents) === SUM(credit_cents)`).
- **Period Locking, Concurrency & Cutover / Onboarding Calibration:** How fiscal period locks, opening-balance cutover (`/onboarding`), and SQLite transaction isolation protect data integrity.

### Section 5 — Accounting Processes & Posting Rules
- **Normative Posting Rules Table:** Define the required Dr/Cr journal derivation for every in-scope accounting event/command, including:
  - Event/Command Name (without implementation-status badges)
  - Triggering Business Process
  - Debit Account Role(s) & Formula
  - Credit Account Role(s) & Formula
  - Tax / GST Variant (`gstRegistered = true` vs. `false`, inclusive vs. exclusive split, rounding remainder handling)
  - Reversal / Void Behaviour
- **Worked Numerical Examples:** At least 1–2 concrete worked examples with real dollar/cent amounts showing exact Dr/Cr lines (including GST).
- **Control Account Tie-Out & Reconciliation Formula:** Exact formula proving subledger balance equals Entry.Books control account balance, plus cross-reference to [accounting-posting-rules-register.md](accounting-posting-rules-register.md).

### Section 6 — Database Schema & Persistence Architecture
- **Database Topology:** File path pattern, SQLite pragmas (`WAL`, `foreign_keys = ON`), schema `user_version`, forward-only migration & pre-migration backup rules.
- **Entity-Relationship Diagram:** Mermaid `erDiagram` covering the module's core tables and foreign-key relationships.
- **Column-Level Schema Tables:** For every table owned by the module:
  - Table purpose & lifecycle (mutable vs. append-only/immutable)
  - Full column table: `Column | SQL Type | Nullable / Default | Constraints / FK | Meaning`
  - Indexes, `UNIQUE` constraints, and immutability/integrity triggers.
- **Legacy / Retired Tables (if any):** Explicitly flagged so developers do not write new code against retired structures.

### Section 7 — Outbox, Inter-Module Flows & Event Contracts
- **Outbox Architecture (Satellites) or Event Inbox (Entry.Books):** Table schema, producer identity (`source_system`), HMAC/trusted-producer verification, atomic claiming, retry/backoff, dead-letter handling, and correction/replay flow ([ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md)).
- **Inter-Module Sequence Diagrams:** Mermaid `sequenceDiagram` showing end-to-end cross-module flows (e.g., `Payables → Outbox → Books Inbox → Journal`, `Treasury ↔ Books`, `Receivables → Books`).
- **Event Payload Contracts:** Exact JSON schema / required fields, idempotency key construction, and rejection/replay behaviour.

### Section 8 — Permissions, Permission Sets & Capability Graph
- **Module Capability Registry:** Table of every `<module>:<resource>:<action>` key in `CAPABILITY_REGISTRY` (`src/models/auth/permission-graph.js`), showing:
  - `Capability Key | Kind (lookup/read/write/approve/admin) | Control Role (observer/maker/checker/releaser/custodian) | Implicit Prerequisites (G_dep) | Data Scope | UI Slots`
- **Permission Sets & Transitive Closure (`G_dep`):** Explanation and Mermaid diagram showing how higher-order write/approve capabilities automatically pull in required `:read` and foreign-key `:lookup` dependencies without granting unintended write access.
- **Module Operational Tiers & Specialist Domain Roles:** How standard tiers (`none`, `viewer`, `operator`, `approver`, `owner`) and specialist domain roles (e.g., `ap_clerk`, `ap_approver`, `journal_approver`) expand into concrete capability sets.

### Section 9 — Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX
- **Three-Tier Duty Isolation (`ADR-0005`):** How Platform Catalog Admin, Tenant Admin Duty, and Tenant Operational Duty separate access to this module (including Admin Duty having zero operational workbench visibility in `/v2/`).
- **Governance Modes Behaviour Matrix:** How this module behaves under all three governance modes:
  - `SINGLE_OWNER` (Solo — direct posting, advisory SoD notices)
  - `TWO_PARTY_FOUR_EYES` (Co-Owner / Four-Eyes — both partners can initiate & approve, never self-approve; explicit note on 3-way chain limits)
  - `DUAL_DUTY_MAKER_CHECKER` (Strict Business — static Maker / Checker / Releaser separation enforced)
- **Intra-Module & Cross-Module SoD Rules (`G_sod`):** Table of every applicable rule (`SOD-CRIT-*`, `SOD-HIGH-*`, `SOD-MED-*`, and pairwise capability conflicts) with plain-English risk explanation.
- **How SoD Drives the UI/UX:** Exact UI behaviour for every control state — hidden tabs, disabled/omitted CTAs, "Submit for Approval" vs. "Post Directly" handoff mode, masked contra lines for restricted `access_tier` accounts, and self-approval error banners.

### Section 10 — REST API Surface & Functional Mapping
- **Normative Endpoint Contract Inventory:** Every required endpoint in the module's target contract, whether or not it is currently mounted:
  - `Method & Path | Functional Purpose | Auth & Required Permission/Duty | Idempotency | Request Shape | Response Shape (HTTP Status) | Error Codes`
  - Do not add implementation-status badges to normative endpoint contracts. Record actual mounted routes and conformance in a separate implementation audit.
- **Shared Platform Middleware & Headers:** `X-Requested-With: fetch` CSRF guard, `Idempotency-Key` semantics, `X-Request-Id` / trace correlation (`ADR-0014`), `Cache-Control: no-store` on sensitive endpoints, and rate-limiting rules.

### Section 11 — Common Platform Functionality & Shared Infrastructure
- How this module integrates with shared Entry infrastructure (so developers reuse instead of reimplementing):
  - Shared CSV parser (`ADR-0017`), integer-cent money utilities, date/timezone helpers, regional formatting.
  - Audit trail (`audit_logs`) & correlated request tracing (`ADR-0014`).
  - Attachments / OCR evidence pipeline (if applicable).
  - Shared design tokens (`tokens.css`), colour schemes (`palettes.js`), Light/Dark/OS-Auto theming (`theme.js`), and shared drawers/components (`components.css`).
  - Extensibility hooks (`ext.*` namespaces, Service Principals, webhooks).

### Section 12 — UI/UX Architecture, Wireframes & Role-to-UI Mapping *(Direct UI Implementation Blueprint)*
- **Canonical Route & Shell Placement:** Exact `/v2/#<module>` route, sidebar group, icon (Personal vs. Business), and legacy route disposition.
- **Screen Layout & Wireframes:** Clean **SVG wireframes** stored under `docs/specs/modules/wireframes/<module-slug>/` (embedded via standard Markdown `![...](wireframes/<module-slug>/workbench.svg)`) alongside optional ASCII layout summaries for:
  - Primary workbench screen (`1200×720` viewBox, explicit `#FFFFFF`/`#F8FAFC` canvas for GitHub Light & Dark readability, Header + CTAs, **2–3 high-signal headline metrics** on a single row, single-row classic underline tabs, filter toolbar, data table/split-pane, and numbered callout pins `① ② ③` mapped to §12 tables).
  - Full-page inline creation/editing views (preferred over cramped modals for multi-field workflows like invoices, bills, customers, POs) vs. lightweight slide-over drawers (for quick entries & read-only inspection).
  - Strict GitHub SVG safety: pure SVG + inline attributes/styles only — zero `<script>`, zero `<foreignObject>`, zero external font URLs, and mandatory `<title>` + `<desc>` accessibility elements.
- **Role-to-UI Mapping Matrix:** Table mapping each module tier / specialist role (`Viewer`, `Operator`, `Approver`, `Owner`, `Admin Duty`) to visible tabs, enabled CTAs, landing tab, and empty/zero-permission states.
- **Personal vs. Business & Regular vs. Accountant View Differences:** Exact label swaps, hidden business-only controls, and presentation simplifications.
- **Field-by-Field Form Contracts:** For every form/workflow in the module:
  - `Field Label | Input Type | Required & Validation | Default | API Field Mapping | Precision / Formatting`
- **Empty, Loading, Error & Accessibility States:**
  - Empty state copy & primary action (never stuck on `Loading…`).
  - Inline error banners (never raw stack traces or C-style `!=` / internal keys).
  - WCAG 2.2 AA + Entry AAA invariants (`>= 7:1` Light & Dark across all colour palettes, `>= 44×44px` hit targets, `font-variant-numeric: tabular-nums`, keyboard navigation, zero inline `onclick=`, strict CSP).
  - **Minimal-Pill Discipline:** Use rounded pills **absolutely sparingly** (only for high-signal lifecycle statuses or compact environment markers — never for tabs, filter bars, or dense matrix cells).
  - **Functional Summary Cards:** Limit each workbench to 2–3 high-signal KPI cards that are **carefully enriched** to be functional and useful — pairing the metric with a crisp inline icon, concise grounding context, and a direct drill-down link to the relevant tab or ledger (never bare decorative numbers and never cluttered mini-dashboards).

### Section 13 — Failure Modes, Error Catalogue & Operational Diagnostics
- **Error Code Catalogue:** Table of machine error codes, HTTP statuses, root cause, and user-facing plain-English recovery guidance.
- **Diagnostics & Troubleshooting:** Health endpoint (`/health`), Tenant Diagnostics module status, request trace lookup, and outbox recovery/replay runbook.

### Section 14 — Test & Verification Matrix
- **Authoritative Test Suites:** Table listing every unit, integration, architecture, and Playwright E2E test file that verifies this module's invariants, plus exact `node --test` command to run them.
- **Acceptance Checklist for Changes:** What tests/docs MUST be updated whenever a developer modifies schema, posting rules, permissions, APIs, or UI.

### Section 15 — Non-Goals, Boundaries & Future Extension Points
- Explicit **Non-Goals** (capabilities deliberately excluded or owned by another module so implementers do not duplicate them).
- **Extension Points** (`ext.*` namespaces, webhooks, custom dimensions, jurisdiction packs) designed for future expansion without breaking core invariants.

### Section 16 — Document History
Every module specification **MUST** end with a chronological `## 16. Document History` Markdown table tracking material revisions to the specification:

```markdown
## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `YYYY-MM-DD` | Initial canonical Level 4 module specification. | `<commit / PR / ADR>` |
| `1.0` | `YYYY-MM-DD` | Upgraded to the Entry.ERP Module Specification Standard (16-section target contract, 6-diagram UML suite, metadata table). | `<commit / PR>` |
```

---

## 5. Mandatory Research & Provenance Protocol *(Before Writing or Updating Any Spec)*

Every module specification **MUST** be grounded in a complete evidence sweep — never written from memory or a single source file:

1. **GitHub Issues & Pull Requests Sweep:**
   - Review open and closed GitHub Issues and merged PRs touching the module (e.g., via `gh issue list --state all --search "<module>"`, `gh pr list --state all --search "<module>"`, and `git log --grep` / `git log -- <module_paths>`).
   - Capture the *why* behind non-obvious invariants, security fixes, retired legacy paths, and regression boundaries in **Section 2 (Historical Decisions)** and link the proving regression tests in **Section 14 (Test & Verification Matrix)**.
2. **All-Levels Documentation Cross-Check:**
   - Audit existing repository documentation across **every level** before drafting:
     - **Level 1 (Root, Governance & Devdocs Plans):** `README.md`, `AGENTS.md`, `devdocs/plans/` (active roadmaps), `devdocs/plans/completed/` (completed implementation & remediation plans), and `devdocs/architecture/`.
     - **Level 2 (ADRs):** `docs/adr/0001-*.md` through latest.
     - **Level 3 (Cross-Cutting Specs & APIs):** `docs/specs/*.md`, `docs/api/*.md`, `docs/architecture/*.md`, `docs/security/*.md`.
     - **Level 4 (Guides, Ops & Manuals):** `docs/guides/*.md`, `docs/operations/*.md`, `docs/manual/*.md`, and existing `docs/specs/modules/*.md`.
   - Reconcile conflicts across older docs and ADRs so the module spec establishes one coherent, unambiguous target contract.
3. **Codebase Grounding & Completeness:**
   - Ground existing tables, endpoints, permissions, and UI against live source code (`db.js`, Express routers, `permission-graph.js`, `sod-conflict-matrix.js`, `apps/shell/public/v2/`), and **extend** the specification cleanly with every missing workflow, endpoint, table, or UI screen needed for the module to be fully featured and functional.

---

## 6. Conventions for UML-Informed Diagrams & Wireframes

1. **Mandatory 6-Diagram UML-Informed Suite (Native Mermaid):** Every module specification **MUST** model both structure and behaviour using the following 6 UML-aligned Mermaid diagrams (quoting any node labels containing parentheses or brackets, e.g., `id["Label (Extra)"]`):
   - **Component / Context Diagram** (`flowchart LR`, §1) — Where the module sits in Entry.ERP, what it owns, and upstream/downstream flows.
   - **Activity / Process Workflow Diagram** (`flowchart TD`, §4/§5) — Step-by-step business process with decision diamonds, validation gates, SoD handoffs, and exception branches.
   - **State Machine Diagram** (`stateDiagram-v2`, §4) — Exact lifecycle states and legal/forbidden transitions for each core aggregate.
   - **Entity-Relationship / Domain Class Diagram** (`erDiagram` or `classDiagram`, §6) — Data entities, cardinalities, and foreign keys.
   - **Sequence Diagram** (`sequenceDiagram`, §7) — Time-ordered API, Outbox, `Entry.Books` Inbox, and idempotency/rejection message flows.
   - **Use-Case / Actor Diagram** (`flowchart LR`, §8/§9) — Human and system actors mapped to the workflows they can trigger and the SoD boundaries that block them.
2. **Standardised SVG Wireframes (`docs/specs/modules/wireframes/<module-slug>/*.svg`):** Every module specification **MUST** embed at least one clean, GitHub-safe SVG wireframe (`1200×720` viewBox, explicit light canvas, `<title>` + `<desc>`, zero `<script>`/`<foreignObject>`, numbered callout pins `① ② ③`) depicting its Daintree v2 workbench (2–3 headline KPIs, underline tabs, SoD badges, and primary layout). ASCII wireframes may be kept alongside as a lightweight text summary.
3. **Plain-English & Zero-Assumed-Domain-Knowledge Rule:** Every technical/accounting term or acronym must be defined in plain English with a concrete example for programmers unfamiliar with the domain. All user-facing UI strings documented in specs must be plain English — never raw API paths, DB filenames, internal enum identifiers, or C-style `!=` operators.

---

## 7. CI Governance Contract

[`test/architecture/module-registry/module-spec-standard-contract.test.js`](../../test/architecture/module-registry/module-spec-standard-contract.test.js) automatically enforces this standard across all 12 canonical module specifications:
- Presence of the standardized Markdown metadata table (`Document Level`, `Spec Standard`, `Canonical Module Key`, `Last Source Audit`).
- Presence of all 16 mandatory top-level section headings (`## 1.` through `## 16.`) in exact ascending order.
- Presence of the 6-diagram UML-informed Mermaid suite (`flowchart LR`, `flowchart TD`, `stateDiagram-v2`, `erDiagram`, `sequenceDiagram`).
- Presence of the `## 16. Document History` Markdown table (`| Version | Date | Summary of Changes | Reference |`).
- Presence of at least one embedded SVG wireframe under `docs/specs/modules/wireframes/` with valid `<title>` + `<desc>` tags and zero forbidden `<script>` or `<foreignObject>` elements.
- Every relative file link inside `docs/specs/modules/*.md` resolves cleanly.

---

## 8. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `1.0` | `2026-12-22` | Created canonical Module Specification Standard (15-section blueprint). | `96569273` |
| `1.1` | `2026-12-22` | Added GitHub issue/PR sweep, all-levels documentation audit, target-state contract philosophy, zero-assumed-domain-knowledge rule, explicit Module Scope, and 6-diagram UML-informed Mermaid suite. | `191d3109`, `d9eaa223`, `d77d4262`, `ea3467d4`, `b35d4ef9` |
| `1.2` | `2026-12-22` | Standardized document metadata as a Markdown table and added mandatory Section 16 (`Document History`). | `318babf7`, `5b784864` |
| `1.3` | `2026-12-22` | Added the Entry SVG Wireframe Standard (§6, §7, §12) and added `devdocs/plans/` & `devdocs/plans/completed/` to the Provenance Protocol (§5). | `main` |
| `1.4` | `2027-01-03` | Aligned with the repository-wide Specification Authority and Conformance Standard. Removed implementation-status badges from normative posting and endpoint contracts; implementation status belongs in separate conformance records. | PR #1430; `f13dd260` |
