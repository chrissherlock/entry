# Cross-Cutting Specification: Entry.ERP UX/UI Architecture & Design-Time DAG-First Projection DSL (`dsl: 2.0.0`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Cross-Cutting UI, SoD & Design-Time Projection DSL Specification ([`devdocs/README.md`](../../devdocs/README.md)) |
| **Spec Standard** | [Module Specification Standard](module-specification-standard.md) |
| **Status** | Normative Architecture Specification (`v2.1.0` — **Server-Side Workbench Projection & Configurable `access_tier` Adopted via [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)**; design-time-only rendering superseded; implementation staged) |
| **Canonical Scope** | 16 Canonical Screens (3 Security Planes), Permission DAG (`G_dep` + `G_sod` + Resource Subroles + Configurable `access_tier`), Organisation-Size-Aware SoD & Compensating Controls, Server-Side Workbench Projection Engine + Shared CI Proof (`ADR-0034`), Five Mandatory Release Gates, and Companion Node.js Production Guardrails |
| **Layer / Category** | Cross-Cutting Presentation, Capability Composition & SoD Governance Layer (`v2.0 Daintree`) |
| **Codebase Paths** | Shared UI [`packages/shared-ui/`](../../packages/shared-ui/) · v2 Shell [`apps/shell/public/v2/`](../../apps/shell/public/v2/) · Policy Graphs [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js), [`src/models/erp/sod-conflict-matrix.js`](../../src/models/erp/sod-conflict-matrix.js), [`src/models/ledger/account-scoping.js`](../../src/models/ledger/account-scoping.js) · Module Workflow Specs & Backend Projector *(normative target per ADR-0034)* |
| **Governing ADRs** | [ADR-0004](../adr/0004-entry-erp-shell-and-app-extraction.md), [ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0009](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0014](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0021](../adr/0021-catalog-database-inventory-and-read-api.md), [ADR-0022](../adr/0022-durable-catalog-security-audit-events.md), [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md), [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md), [ADR-0035](../adr/0035-subrole-first-permission-architecture.md), [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md) |
| **Companion Specs** | [entry-ux-architecture-spec.md](entry-ux-architecture-spec.md), [resource-subroles-catalog.md](resource-subroles-catalog.md), [adding-module-functionality-and-permissions.md](../guides/adding-module-functionality-and-permissions.md), [accessibility-audit.md](accessibility-audit.md), [csp-policy.md](csp-policy.md), [capability-authorization-matrix.md](capability-authorization-matrix.md), [permission-graph-and-capabilities.md](../guides/permission-graph-and-capabilities.md), [entry-ux-dag-projection-dsl-guide.html](entry-ux-dag-projection-dsl-guide.html), [entry-ux-dag-projection-dsl-guide.pdf](entry-ux-dag-projection-dsl-guide.pdf) |
| **Provenance Sources** | [Entry UX Consolidation & Usability Plan](../../devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md) · EPIC [#1046](https://github.com/chrissherlock/entry/issues/1046) · [#1050](https://github.com/chrissherlock/entry/issues/1050) · PR [#1065](https://github.com/chrissherlock/entry/pull/1065) |
| **Last Updated** | `2026-12-31` (`ADR-0034` Server-Side Workbench Projection & Configurable `access_tier`) |

> **Normative vs. Implemented Status:** This document is a **normative architecture and authoring specification**, not a release note. Runtime Permission DAG foundations (`permission-graph.js`, `sod-conflict-matrix.js`, `account-scoping.js`, and `GET /api/v1/me/capabilities`) exist in `main`, whereas the design-time DSL toolchain (`devdocs/ui-dsl/`, `tools/{export-dag,project-role-ui,check-ui-dsl}.js`) and the expanded organisation-size-aware SoD operating-arrangement, natural-person independence, compensating-control, and external-reviewer contracts (§§5.3.1–5.3.8, §7.3, §8.4) are normative target contracts tracked for separately authorised implementation.

---

## 1. Executive Summary & Architectural Vision

> **Plain-English Primer for Developers New to ERP UX & Internal Controls:**
> An Enterprise Resource Planning (ERP) platform is a financial system of record where mistakes or weak controls can misstate tax returns, duplicate supplier payments, or leak confidential payroll data. In Entry.ERP, the user interface is **security-role-driven**: every screen, tab, queue, action button, form picker, and drawer is a deterministic projection of the caller's permissions, natural-person identity, segregation-of-duties (SoD) policy, and account confidentiality tier (`access_tier`). The Projection DSL runs strictly at design time and in CI so every screen is mathematically verified before plain HTML, CSS, and ES modules ship to browsers.

Entry.ERP is an API-first, multi-module double-entry bookkeeping and ERP platform whose general-ledger authority is `Entry.Books`. As the platform grew across 12 operational and financial modules, hand-authored and AI-generated screens risked drifting into classic "SAP clutter" (duplicate doors, leaking database/outbox plumbing, broken sparse permission states, and inconsistent visual craft).

This specification unifies five foundational pillars into a single, enforceable engineering standard:

1. **Evidence-Based UX/UI & Accessibility Craft:** Synthesizes five curated UI/UX books, Jakob Nielsen's 10 Usability Heuristics, W3C WCAG 2.2 POUR (Level AA conformance plus Entry's Level AAA contrast and hit-target design targets), and cognitive psychology laws into concrete, auditable UI rules.
2. **Canonical 16-Screen, Three-Plane Architecture:** Defines every user-facing surface across three strictly isolated security planes — 1 Unauthenticated Auth Shell (`pre-auth`), 14 Tenant Authenticated Screens (Home Workbench, 12 Module Workbenches, Tenant Settings / IAM), and 1 Platform Catalog Administration Console (`catalog.db`) — resolving all cross-document gaps including global `Cmd+K` search, operational UI states, bulk/print ergonomics, and contrast/pill/sidebar rules.
3. **Security-Role-Driven UX (DAG-First):** Inverts traditional UI design. Entry's permission model — a Prerequisite DAG (`G_dep`) overlaid with an identity-aware Undirected Segregation of Duties Conflict Graph (`G_sod`), `controlRole` tags, entity `governanceMode`, organisation operating arrangements, compensating controls, and orthogonal `access_tier` data scoping — sits at the root. Every screen, tab, queue, action bar, form picker, and drawer is a deterministic projection of the caller's security role and control context.
4. **Design-Time Projection DSL (Zero Browser Footprint):** Introduces a strictly separated Policy DAG layer (exported from `permission-graph.js` and `sod-conflict-matrix.js` into a terse `entry.dag` view), a UI Craft Catalog (`screens/*.ui.dsl`), and a deterministic projector (`projectRoleUi(dag, role, catalog) -> <role>.ui`) that materializes closed-world role blueprints containing everything a user needs and nothing they lack access to. Zero DSL runtime ships to browsers; AI coding assistants author and validate versioned DSL specs first, then convert approved specs into plain, CSP-safe HTML, CSS, and ES modules with SHA-256 provenance headers.
5. **Mechanical CI & Node.js Production Guardrails:** Backs both the UI DSL and the underlying Node.js/SQLite server with automated graph proofs, static ban scanners, combinatorial fuzz testing, and ESLint/runtime hygiene rules so AI-assisted development cannot drift away from production standards.

---

## 2. Foundational UX/UI Principles & Curated Reference Stack

### 2.1 Core Psychological Laws Governing Entry's Design

Good UX governs structure, mental models, and workflow friction; good UI governs visual signaling — hierarchy, spacing, typography, color, and controls. Both rest on seven cognitive laws:

| Principle / Law | Cognitive Mechanism | Normative Entry Application |
| :--- | :--- | :--- |
| **Mental Models, Affordances & Signifiers** (Don Norman) | "Intuitive" means familiar. Signifiers show interactivity; feedback confirms receipt. | Use standard web/accounting controls, clear button styling, and immediate state feedback; avoid novel hidden gestures. |
| **Satisficing** (Herbert Simon / Steve Krug) | Users scan rapidly and click the first plausible option rather than reading every label. | Make primary paths obvious, labels brief, and recovery cheap via Cancel, Back, and Escape Hatches. |
| **Hick's Law** | Decision time grows logarithmically with choice count and complexity. | Cap Top Action Bars to 1–3 high-frequency verbs; group navigation cleanly; tuck rare tasks into More or Settings. |
| **Fitts's Law** | Target acquisition depends on size and distance. | Size primary interactive targets to `>= 44x44 px` (`>= 24x24 px` floor), place frequent actions near the work queue, and separate destructive triggers from primary buttons. |
| **Jakob's Law** | Users spend most of their time in other apps and bring fixed spatial conventions. | Brand mark top-left (Home link), utility/user popover top-right, global search predictable in the top bar. |
| **Miller's Law (Chunking)** | Working memory holds roughly 5–7 chunks simultaneously. | Break long forms, tables, and onboarding flows into small titled groups or staged steps rather than flat walls. |
| **Spatial Memory & Habituation** (Jenifer Tidwell) | Daily staff locate controls by position and act reflexively on routine dialogs. | Never dynamically reorder sidebar items, action bars, or drawer footers; never spam confirmation modals on routine reversible saves. |

### 2.2 "Even Over" Tie-Breaker Principles

Whenever design or engineering trade-offs collide, resolve them in strict rank order:

1. **Financial safety** even over click count.
2. **Clarity** even over aesthetics or minimalism.
3. **Explicitness** even over cleverness or hidden gestures.
4. **Daily operator speed** even over one-time onboarding decoration.

### 2.3 Curated Reference Stack

| Reference | Author(s) / Standards Body | Normative Role in Entry |
| :--- | :--- | :--- |
| *Refactoring UI* | Adam Wathan & Steve Schoger | Core visual craft: fixed-default sidebar + fluid workbench, two-column Settings, 16 px non-linear spacing scale, `px`/`rem` type scale (no `em`), weight/contrast hierarchy, grayscale-first design, upfront HSL 100–900 scales, no `#000000`, hue-rotated warning yellows, flipped status badge contrast, two-part elevation shadows, softened solid icons, left accent borders, stacked non-sortable columns, dropping `Label: Value` dumps, purposeful empty states, selectable cards, and "Be a pessimist" (no unwired chrome). |
| *Practical UI Patterns for Design Systems* | Diana MacDonald | Core system & pattern governance: "Even Over" principles, Interface Inventory before locking tokens, Living Style Guide, anti-pattern ("design smell") governance, Progressive/Staged Disclosure, Progressive Reduction, Good Defaults with financial risk guardrails, and Pagination + filters (never infinite scroll on ledgers). |
| *Don't Make Me Think, Revisited* | Steve Krug | Usability & copy gate: 7-point Trunk Test, Clarity trumps consistency, Omit needless words (eliminate "happy talk" and instruction walls), Reservoir of Goodwill, no hover-only meaning or unlabeled mystery icons, and 3-user "bite your tongue" DIY usability tests. |
| *Designing User Interfaces* (selected chapters) | Michal & Diana Malewicz | Dense component spec: Tables & Graphs (grayscale-first, left-align text, right-align tabular numbers, generous padding, horizontal separators only, narrow-screen row stacking) and Forms (single-column 320–500 px max width, persistent top labels, 5 field states, optional marking, radio vs. dropdown thresholds). |
| *Designing Interfaces*, 2nd Ed. (2011; 3rd ed. 2020) | Jenifer Tidwell | Daily-use interaction ergonomics: Keyboard-Only operation, Streamlined Repetition, Spatial Memory & Habituation guardrails, Safe Exploration / Reentrance / Prospective Memory, Keep Distances Short (80/20 rule, Two-Panel Selectors, List Inlays), Deep-Linked URL State, Forgiving Input Formats, Settings Editor vs. Wizard (Responsive Disclosure/Enabling), Multi-Level Help, and Alternative Views (print views). |
| *10 Usability Heuristics for User Interface Design* | Jakob Nielsen (Nielsen Norman Group) | Standard cognitive/workflow inspection checklist applied across all 16 Canonical Screens. |
| *WCAG 2.2 — POUR Principles* (AA Conformance + Entry AAA Targets) | W3C Web Accessibility Initiative | Standard technical accessibility checklist covering Perceivable, Operable, Understandable, and Robust criteria. |
| *Node.js Best Practices* (`goldbergyoni/nodebestpractices`) | Yoni Goldberg & Community | Companion backend audit checklist governing Entry.ERP runtime, architecture, security, and SQLite discipline. |

---

## 3. Canonical 16-Screen Architecture & Three Security Planes

Entry partitions all user interfaces across three strictly separated security planes. Zero navigation links, permission edges, or session tokens may cross plane boundaries.

### 3.1 Canonical Screen & Platform Surface Inventory

| Security Plane | Count | Canonical Screens & Surfaces | Storage / Route Boundary |
| :--- | :--- | :--- | :--- |
| **Pre-Auth Plane** | 1 | **#1 Unauthenticated Auth Shell:** Tenant Sign In (incl. Operational vs. Admin Duty selection), Session Expired (preserving safe return path), First-Time Setup / Password Reset for the tenant entrypoint. Catalog Administrator sign-in, setup and mandatory first-login reset are served only by the separate platform-administration endpoint (ADR-0039). | Pre-auth · `/`, `/login` (tenant entrypoint only) |
| **Tenant Plane (Authenticated Core)** | 2 | **#2 Home Workbench** (9 AM overview: 3–4 permission-filtered KPI cells, rolled-up Needs Attention queue or 3-step empty-book checklist, flat Workspace directory); **#15 Tenant Settings / IAM & Tenant Diagnostics** (5 panels: My Preferences, Organisation incl. `governanceMode` & operating arrangement, People & Access with Interactive DAG Explorer, Accounting Configuration, Tenant Diagnostics `[Outbox Dead-Letter, Module Health, Blueprint, Request Traces, Audit Trail]`). | Tenant plane (`erp.db`) · `/v2/`, `/erp`, `/settings.html`, `/request-traces.html` (tenant-scoped) |
| **Tenant Plane (Module Workbenches)** | 12 | **#3 Entry.Books** (Everyday Transactions vs. Accounting Operations split, split-pane CoA, Banking, Reports, Period Close) · **#4 Entry.Treasury** (physical vs. virtual offset allocations) · **#5 Entry.Payables** · **#6 Entry.Receivables** · **#7 Entry.Stock** · **#8 Entry.Pay** (Payroll) · **#9 Entry.Assets** · **#10 Entry.Lease** (Commercial `/leasing/` & Personal Novated `/leases/`) · **#11 Entry.Loan** · **#12 Entry.Tax** · **#13 Entry.Projects** · **#14 Entry.Investments**. | Tenant plane (`books.db` + module DBs) · `/v2/<module>/`, `/<module>/` |
| **Platform Infrastructure Plane** | 1 | **#16 Platform Catalog Administration Console** (7 tabs: ERP Systems & `.zip` Backup/Restore, Immutable Hash-Chained Catalog Security Audit `[ADR-0022]`, Cross-System Database Inventory & One-Time `catinv_...` Read-Only API Credentials `[ADR-0021]`, DEV → TEST → PROD Pipelines & Signed Releases, Catalog Administrators, Global Defaults, Platform Diagnostics & Compatibility Matrix). | Catalog plane (`catalog.db`, ADR-0005 / 0021 / 0022 / 0039) · `/platform-admin`, `/systems.html`, `/new-system.html`, `/request-traces.html` on the dedicated platform-admin host/origin (platform scope) |
| **Shared-Token Utility Surfaces** | — | Discovery & Onboarding Wizard (`onboarding.html`, `life-check.html`), Interactive Tutorials (`tutorials.html`, `tutorial-shell.html`), User Manual (`/manual/`). | Mounted on identical `packages/shared-ui/` CSS tokens, Light/Dark contrast contract, and accessibility standards. |

### 3.2 Application Shell Specifications

#### A. Unauthenticated / Auth Shell (#1)

- **Platform-Administration Boundary:** Catalog Administrator sign-in, first-run setup and mandatory first-login reset are **not** rendered by this tenant Auth Shell. They are available only through the separately addressable platform-administration endpoint (`/platform-admin`) on the configured platform-admin host/origin with its own host-gated API, host-only `SameSite=Strict` session cookie and surface allowlist (ADR-0039).
- **Centered Fixed `max-width` Card:** Single-column card with `max-width: 400–440 px` centered on the shared cool HSL neutral canvas (never stretched on a 12-column fluid grid); shrinks only when the viewport is narrower than `440 px`.
- **Stripped Navigation:** Omit left sidebar and authenticated top-bar chrome completely; show only Entry brand mark, focused auth form, and recovery links.
- **Pre-Auth Environment Awareness:** Render the full-width Testing / Development amber warning strip across the top of the viewport outside Production so users never type production credentials into a test instance.
- **Form, Password-Manager & Error Hygiene:** Persistent top labels (`<label for>`), standard autocomplete attributes (`autocomplete="username"`, `autocomplete="current-password"`, `autocomplete="new-password"`), accessible password visibility toggle (`<button type="button">` with `aria-label` and `aria-pressed`), full Enter submission, preserved username on failed login, and calm inline error banner (`role="alert"`) instead of raw HTTP 401 errors.

#### B. Tenant Authenticated Shell (#2–#15)

- **Slim Top Context Bar (5 bounded elements, visually calm):**
  1. Entry brand mark (links to Home Workbench) + collapsible sidebar toggle (`Cmd+\` / `Ctrl+\`, persisted in `entry.v2.sidebarCollapsed`).
  2. Active System Context: entity/book name, currency, and Environment badge (plus full-width amber warning strip outside Production).
  3. **Global Search / Command Lookup Trigger (`Cmd+K` / `Ctrl+K`):** Resolves the Trunk Test Gate 1 requirement across all 14 tenant authenticated screens; indexes records, accounts, suppliers, customers, and navigation jumps strictly filtered by `GET /api/v1/me/capabilities` and `access_tier` so restricted modules or accounts never leak. Supports arrow navigation, Enter to open, Escape with focus restoration, and `aria-live` result counts.
  4. Workspace View Indicator: Personal View (`SIMPLIFIED_PERSONAL`) or Business View (`FULL_ACCOUNTING`), clarifying presentation-only scope (ADR-0009), paired with a compact `?` Help link (`/manual/index.html`).
  5. User Menu Popover: My Preferences, Theme (Light / Dark), Timezone, Interactive Tutorials, User Manual, Settings, Sign Out.
- **Persistent Left Sidebar (Fixed-Default, Bounded Resize, Collapsible):** Default fixed pixel width (`240 px` — never percentage-grid fluid), user-resizable within bounded min/max limits (`200–320 px`, persisted in `entry.v2.sidebarWidth`), and collapsible via `Cmd+\` / `Ctrl+\`. Grouped by work area (`Money / Planning / Accounting` in Personal view; `Finance / Operations / People / Accounting` in Business view), with tenant Settings and tenant Diagnostics anchored at the bottom. Order is strictly fixed for spatial memory. Never mounts Platform Catalog Administration links.

#### C. Platform Catalog Administration Shell (#16)

- Served by the dedicated platform-administration endpoint (`/platform-admin` and `/api/v1/platform-admin/*`) on a separately addressable host/origin; tenant routes/assets and the public Auth Shell are not served on that endpoint, and platform-admin surfaces fail closed on the tenant endpoint (ADR-0039).
- Shares `packages/shared-ui/` visual tokens, Light/Dark contrast rules, and Review-Before-Commit confirmations (never raw `window.confirm()`).
- Displays an explicit **Platform Catalog Admin** badge with zero tenant entity/currency selectors or Personal/Business toggles, and zero visibility into tenant ledger records.
- Newly minted `catinv_<id>_<secret>` read-only inventory tokens use a one-time reveal dialog with explicit Copy and warning; list views show metadata, expiry, and last-used timestamps only.

### 3.3 The 4-Slot Module Workbench Contract & 5-Category Status Taxonomy

Every Module Workbench composes dynamically from four predictable, self-collapsing slots:

1. **Top Action Bar:** 1–3 high-frequency verbs (`+ New Bill`, `Draft Payment Batch`); collapses completely when caller holds zero create/mutate grants.
2. **Status & Queue Strip (Segmented Metric Tabs — Never Pills):** Clickable operational counters (`Drafts`, `Rejected`, `Awaiting Approval`, `Ready to Release`) filtering the active table; renders only queues backed by caller capabilities. Replaced/overlaid by a contextual Bulk-Action Bar when `>= 1` rows are selected.
3. **Domain Tabs (Underline Tabs — Never Pills):** Core module surfaces (`Bills`, `Payment Batches`, `Suppliers`); lands dynamically on the first permitted tab; tabs requiring `:read` are omitted for lookup-only users.
4. **In-Place Detail / Review-Before-Commit Drawer:** Slide-over panel (`max-w: 640 px` for review, `440 px` for single-column forms) with focus trap, Escape close (honoring dirty-form guard), focus restoration, pinned control evidence (colored left accent borders), declarative read-only `ext.*` metadata cards, and a structured Review-Before-Commit Dr/Cr preview replacing `window.confirm()`.

**Unified 5-Category Business Status Taxonomy:** Raw outbox plumbing (`Sync Outbox to Entry.Books`) is hidden from operational workbenches and restricted to Tenant Diagnostics. Operational posting states always map to five semantic badges (flipped contrast, always paired with icon + text):

1. `Saved (Draft)`
2. `Awaiting Approval`
3. `Approved · Posting Delayed`
4. `Approved · Posted to Books`
5. `Failed`

---

## 4. Visual Craft, Operational States, Ergonomics & Accessibility Standards

### 4.1 Design Tokens, Layout & Reconciled Rules

- **Spacing Scale (Non-Linear, 16 px Base):** `4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640, 768 px` (adjacent steps `>= ~25%` apart). Always place more space between distinct groups than within a group. Start with generous whitespace and tighten deliberately for dense ledgers.
- **Typography Scale:** Hand-crafted rounded scale in `px` or `rem` — never `em` for `font-size`. Two core weights (`400/500` normal, `600/700` bold/semibold; avoid `< 400` at UI sizes). Separate semantic HTML headings (`H1`/`H2`) from visual size so data and queues hold visual focus. Constrain prose to 45–75 characters per line; scale line-height inversely with font size; baseline-align mixed sizes on the same row; right-align tabular numerals in tables.
- **Color Scales & Reconciled AAA / AA Contrast Split:** Define upfront HSL 100–900 scales for both Light and Dark themes (8–10 cool blue-tinted greys, never pure `#000000` text; 5–10 shades per primary/semantic hue; rotate warning yellows `~20–30` degrees toward orange as they darken). Contrast policy:
  - **Level AAA (`>= 7:1`):** Primary body copy, financial numerals, table data, and primary interactive controls across Light and Dark themes.
  - **Level AA (`>= 4.5:1` floor, `>= 3:1` UI borders/icons):** Tertiary muted metadata and light-tinted semantic/amber warning badges (flipped contrast: dark saturated text on light tint in Light mode; high-contrast tint pairs in Dark mode).
  - Never rely on color alone; always pair semantic colors with icons and explicit text.
- **Minimal-Pill Discipline:** Reserve rounded pills strictly for high-signal lifecycle statuses (5-category taxonomy) and compact environment markers (`PROD` / `TEST`). Ban pills on Domain Tabs (use underline tabs), Queue Strip switchers (use segmented metric tabs), and dense matrix/table cells.
- **Depth & Calm Chrome:** Prefer background-tint shifts, generous whitespace, and a two-part elevation shadow scale (soft direct shadow + tight ambient shadow fading at higher elevations) over heavy 1 px wireframe borders. Soften solid icons relative to adjacent text. Use colored left accent borders for inline control alerts.

### 4.2 Tables, Forms & Destructive-Action Guardrails

- **Financial Authority Tables:** Design grayscale-first; left-align text, right-align tabular currency/numbers; generous cell padding and horizontal row separators only (no vertical gridlines); stack related non-sortable columns (e.g., bold ticker above muted security name, dollar gain above percentage); neutral secondary/tertiary row actions; explicit Pagination + filters with match counts (never infinite scroll on ledgers); stack narrow-screen rows (`< 768 px`) into labeled key-value pairs (contained local scroll permitted only on dense 2D financial matrices); drop redundant `Label: Value` prefixes in drawers/KPI cards.
- **Forms & Safe Accounting Defaults:** Single-column `320–500 px` max width; persistent left-aligned top labels (`<label for>`); proportional field widths; 5 explicit field states (Default, Focus, Filled/Read-Only/Disabled, Error, Validated); mark optional fields with `(optional)` rather than red asterisks; radio buttons for `<= 4–5` simple options, **selectable cards** for high-stakes structural choices (Entity Type, `SINGLE_OWNER` vs. `DUAL_DUTY_MAKER_CHECKER`), searchable comboboxes for long lists; forgiving format parsing (dates, phones, currency, ABN/ACN); preserve 100% of user input on error; **never pre-fill financially risky defaults** (e.g., fixed-asset disposal proceeds, tax overrides, payment-release bank accounts).
- **Destructive-Action Hierarchy:** In-page destructive triggers (`Delete`, `Void`, `Reverse`, `Close Period`) render as secondary or tertiary controls — never big solid red buttons. Reserve bold solid red strictly for the final confirmation action inside the Review-Before-Commit drawer/dialog, with **Cancel** set as the safe default Enter action.

### 4.3 Core Operational UI States (Closing Transition Gaps)

Every Canonical Screen and Drawer must implement eight explicit runtime states:

1. **Loading & Latency:** Show skeleton loaders or inline button spinners only when latency exceeds `250–300 ms`; reserve container heights to maintain `CLS = 0`; lock submit buttons while requests are in flight (paired with backend `Idempotency-Key` headers to prevent duplicate posts).
2. **Empty State:** For newly provisioned/empty modules, hide dead filter bars, tabs, and pagination controls and render one plain-English explanation plus one clear primary CTA.
3. **Partial / Scoped State:** Display a calm header notice (`"Scoped view — some accounts restricted"`) when `access_tier` filters rows.
4. **Feedback Taxonomy (Toast vs. Inline Banner):** Use transient non-blocking toasts (auto-dismiss `~4 s`, pause on hover/focus, `aria-live="polite"`) only for routine confirmations (`"Draft saved"`, `"Link copied"`). Use persistent inline banners for validation summaries, `Approved · Posting Delayed`, `Failed` postings, and environment warnings.
5. **Dirty-Form / Unsaved-Changes Guard:** Pressing Escape, clicking a drawer backdrop, or switching sidebar modules while a form has unsaved edits either auto-persists a local draft or presents a calm `"Discard unsaved changes?"` confirmation (defaulting to Keep Editing).
6. **Optimistic Concurrency / Stale Records (HTTP 409):** In multi-user `DUAL_DUTY` workflows, if another user modifies or voids an open record, display a calm inline banner (`"This record was updated by [actor] — Reload to review latest version"`) rather than silently overwriting or surfacing raw HTTP 409 errors.
7. **Inline Error Recovery:** Replace raw HTTP/403/stack traces with plain-English diagnostics stating what failed and how to fix it, preserving all entered inputs.
8. **Deep-Linked URL State:** Encode active tab, filters, search query, sort order, page, and open drawer ID in the URL for deterministic bookmarking, reload, and audit sharing.

### 4.4 High-Volume ERP Ergonomics (Bulk Actions, Print/Export & Shortcuts)

- **Multi-Select & Contextual Bulk-Action Bar:** Tables supporting batch workflows (e.g., adding bills to payment batches, categorizing bank feeds, bulk approval) place a `44x44 px` checkbox column first and overlay/replace the Queue Strip with a contextual Bulk-Action Bar when `>= 1` rows are selected. Bulk approval/release operations must respect row-level soft SoD by skipping self-authored records gracefully and displaying an explicit skipped count/reason rather than failing the whole batch with a 403.
- **Alternative Print & Export Views:** Financial statements (Trial Balance, P&L, Balance Sheet, BAS snapshots, invoices) ship dedicated `@media print` stylesheets stripping sidebars, action bars, bulk bars, and drawers while preserving entity, period, and tabular alignment. CSV/PDF exports sit consistently in the secondary `More` menu.
- **Unified Keyboard Shortcut Map:**
  - `Cmd+K` / `Ctrl+K`: Open global permission-scoped Search / Command Lookup.
  - `Cmd+\` / `Ctrl+\`: Toggle collapsible left sidebar.
  - `j` / `k` or `ArrowDown` / `ArrowUp`: Step to next / previous queue item inside an open Detail Drawer (when focus is not inside an input).
  - `n`: Open primary Create drawer for the active Workbench (when permitted and focus is not in an input).
  - `Escape`: Close top overlay (invoking dirty-form guard if modified) and restore focus to trigger.
  - `?`: Open keyboard shortcut cheat sheet.

### 4.5 Standard Evaluation Checklists (Nielsen 10 & WCAG 2.2 POUR)

#### Checklist A: Jakob Nielsen's 10 Usability Heuristics (Entry Audit Gate)

| # | Heuristic | Concrete Entry Requirement |
| :--- | :--- | :--- |
| 1 | Visibility of system status | Active entity/book, non-prod amber strip, `> 250 ms` loading/lock states, live queue counts, 5-category plain posting statuses. |
| 2 | Match between system and the real world | Business View / Personal View terminology; zero database/outbox/anchor/cutover jargon during daily entry. |
| 3 | User control and freedom | Cancel, Back, Escape Hatches, dirty-form guards, draft retention, immutable reversals, Request Changes handoffs. |
| 4 | Consistency and standards | Shared 4-slot Workbench, Top Context Bar, fixed sidebar order, unified status taxonomy, shared Auth & Catalog tokens. |
| 5 | Error prevention | Review-Before-Commit Dr/Cr drawers (no `window.confirm()`), safe Good Defaults (no risky pre-fills), inline 3-way match/bank-change alerts, structural DAG/SoD enforcement. |
| 6 | Recognition rather than recall | Persistent context bar, pinned drawer evidence & rejection notes, persistent top labels, searchable pickers, deep-linked filters. |
| 7 | Flexibility and efficiency of use | Full keyboard map, segmented Queue Strip filters, `j`/`k` drawer triage, contextual bulk-action bars, streamlined repetition. |
| 8 | Aesthetic and minimalist design | Anti-SAP filter: collapse empty action bars, hide dead empty-state chrome, minimal-pill discipline, stacked columns, omit needless words. |
| 9 | Help users recognize, diagnose, and recover from errors | Calm plain-English inline errors, soft-SoD explanations with one-click Request Review, stale-409 reload banners, zero wiped form inputs. |
| 10 | Help and documentation | Multi-Level Help: concise hints, collapsible accounting details, dismissible starter intros (Progressive Reduction), `?` Manual link. |

#### Checklist B: WCAG 2.2 POUR Principles (AA Conformance + Entry AAA Targets)

| Principle | Core Criteria | Entry Implementation & QA Verification |
| :--- | :--- | :--- |
| **P — Perceivable** | 1.1.1 Alt text; 1.3.1 Semantics; 1.4.1 Non-color cues; 1.4.3/1.4.6/1.4.11 Contrast; 1.4.4/1.4.10 Reflow/Zoom. | `alt`/`aria-label` on icon controls; semantic `th[scope]`; icon+text on all status/variance indicators; `>= 7:1` AAA primary / `>= 4.5:1` AA tertiary & amber tints across Light & Dark; pinch-to-zoom never disabled; 200% zoom with zero page-level horizontal scroll. |
| **O — Operable** | 2.1.1/2.1.2 Keyboard & no traps; 2.4.1 Skip links; 2.4.3/2.4.7/2.4.11 Focus order & unobscured focus; 2.5.5/2.5.8 Target size; reduced motion. | 100% keyboard operation across all 16 screens; focus trap + Escape + trigger restoration on modals/drawers; high-contrast unobscured focus rings; `>= 44x44 px` primary targets (`>= 24x24 px` floor); `prefers-reduced-motion` honored; zero hover-only actions. |
| **U — Understandable** | 3.1.1 `lang`; 3.2.1–3.2.4 Predictable nav; 3.3.1–3.3.4 Error ID, labels, suggestions, financial error prevention. | Accurate HTML `lang`; fixed sidebar/tab order; no surprise navigation on focus/select; explicit `<label for>`; plain-English error text + recovery steps; Review-Before-Commit on all consequential financial posts. |
| **R — Robust** | 4.1.2 Name/Role/Value; 4.1.3 Status messages; strict CSP hygiene. | Native `button`/`a`/`nav`/`main`/`aside`/`table` first; ARIA roles on custom tabs/drawers/accordions/password toggles; `aria-live="polite"` & `role="alert"` updates without stealing focus; external ES modules only, zero inline handlers, escaped DOM only. |

---

## 5. Security-Role-Driven UX: The Permission DAG Foundation

In Entry, **the design follows the security role**. Rather than designing a screen for a full-access Owner and bolting ad-hoc `if`-checks onto buttons afterward, every UI surface is a mathematical projection of Entry's security model.

### 5.1 Formal Overlaid Graph Model (`G_dep` and `G_sod`)

Permissions are modeled as two overlaid graphs on the same vertex set `V` (canonical `module:resource:action` nodes):

- **Prerequisite DAG:** `G_dep = (V, E_dep)`, where directed edge `(u -> v)` means granting `u` requires `v`. Because a single permission can require multiple parents (e.g., module `:read` plus cross-module `:lookup`), `G_dep` is a true DAG.
- **SoD Conflict Graph:** `G_sod = (V, E_sod)`, where undirected edge `{u, v}` identifies incompatible activities when their effective authority is controlled by the same responsible natural person. The conflict is detected independently of governance mode, operating arrangement and user-interface projection. It is not erased merely because duties are split between different people or a compensating control is assigned.
- **Identity-aware Role Validity Criterion:** For each natural person `p`, the effective permission set `R_p` MUST be **downward-closed in `G_dep`** and an **independent set in `G_sod`** for strict, unexcepted role validity. An organisation-wide aggregate of grants may contain both endpoints of a conflict only when the responsible-person assignments establish genuinely distinct people for the respective activities. Where the same person holds conflicting capabilities, the role remains conflict-bearing; a valid `MITIGATED` or `ACCEPTED` disposition may govern permitted operation but MUST NOT make the role appear as an independent set or fully segregated. Same-person multiple accounts/service principals are one identity for this test. Prerequisite closure remains per effective person and plane.

### 5.2 Structural Inference, Control Roles & Lookup Boundaries

- **Grammar Entailment (`ACTION_IMPLIES`):** Canonical `module:resource:action` keys entail same-resource prerequisites automatically (`lookup: []`, `read: [lookup]`, `create: [read]`, `edit: [create]`, `approve: [read]`, `release: [read]`, `void: [read]`).
- **Foreign-Key Lookup Inheritance:** Declaring cross-resource references once on a resource definition (e.g., `payables:bill` references `payables:supplier`, `books:tax_code`, `projects:project`) causes every mutating action on that resource to inherit `:lookup` on each referenced resource automatically.
- **Control-Role Algebraic SoD:** Every permission carries a mandatory `controlRole` (`maker`, `checker`, `releaser`, `custodian`, `observer`). Standard boundaries (`maker != checker`, `maker != releaser`, `checker != releaser`, plus explicit cross-module rules like `payables:maker != treasury:reconciler`) derive algebraically.
- **Strict `lookup` vs. `read` Split:** `*:lookup` resolves minimal `{ id, name, status }` payloads strictly for form pickers without exposing management tabs, bank details, or record history.
- **System vs. User Dependencies:** Operational modules (Payables, Stock, Payroll) have a *system-level* outbox posting dependency on `Entry.Books`, NOT a *user-permission* dependency — clerks never need `Entry.Books` access to do their daily work. True submodules (e.g., Bank Reconciliation under Books, Novated Leases under Leasing) apply tiered parent-to-child gating.

### 5.3 Governance Modes, Data Scoping & Extensibility

- **Governance policy is distinct from organisation operating capacity:** `governanceMode` selects the applicable policy posture; it MUST NOT be used as a proxy for headcount, trust, legal form or availability of independent reviewers. Operating arrangement, responsible-person assignments, delegated authority, conflict policy and control evidence are separate inputs (normative details in §§5.3.1–5.3.8).
  - Under `DUAL_DUTY_MAKER_CHECKER`, incompatible assignments are blocked or handed off; checker/releaser evidence is pinned inline and self-authored approval actions are replaced with a clear explanation and `"Request Review"`.
  - `SINGLE_OWNER` identifies a single-operator arrangement, not an exemption from detecting or reporting conflicts. Overlapping duties may be operationally permitted only through the documented disposition and compensating-control framework in §5.3.4. Conflicts remain visible; self-review is never represented as independent review. Review-Before-Commit, audit attribution and external-review evidence remain mandatory where applicable.
  - No governance mode may silently waive a critical/non-waivable conflict. Service principals and automation identities remain subject to effective-control and attribution rules; they cannot stand in for an independent natural person.
- **Operating capacity, control assignment and external oversight:** Organisations may operate with one person, two principals, a partnership, owner-managed restricted employees, external accountants/bookkeepers or larger teams. These arrangements change who can perform and review activities; they do not change the underlying conflict definition or make an incompatible combination intrinsically safe.
- **Orthogonal `access_tier` Data Scoping:** Account sensitivity stays outside feature RBAC via a fixed enum (`general`, `payroll`, `banking`, `executive`). Payroll posts aggregated summary journals via a Payroll Clearing account. Cross-tier journals render balanced masked contra lines (`[Restricted — Payroll] · Dr $63,200`) so displayed `Dr == Cr` without leaking names/balances; statutory reports either require full CoA visibility or roll restricted tiers into an anonymized summary line.
- **Third-Party & Custom Module Extensibility:** Core entities accept `external_source`, `external_id`, `Idempotency-Key`, and namespaced metadata JSONB (`ext.<namespace>`). Custom modules register one-way DAG extension nodes (`ext.<namespace>:<resource>:<action>` may depend on core Entry nodes, never the reverse) and project into core drawers as read-only declarative cards or gated sidebar entries.

#### 5.3.1 Operating Arrangement Is Not a Governance Mode or Headcount Rule

Entry MUST model operating capacity independently from the entity's SoD policy. The organisation profile is descriptive control context, not a role template or automatic permission grant. At minimum it records the operating arrangement; distinct responsible natural persons and stable identity references; principals/partners and their individual, joint, reserved and delegated authority; employee/contractor responsibilities and restricted financial or administrative authority; external service providers/reviewers, their scope and independence; activities for which internal human separation is unavailable; and assessment date, assessor and review trigger.

Supported descriptive arrangements include `SINGLE_OPERATOR`, `TWO_PERSON`, `PARTNERSHIP`, `OWNER_MANAGED_RESTRICTED_STAFF`, `EXTERNAL_REVIEW_SUPPORTED` and `STRUCTURED_TEAM`. These are not rigid employee-count thresholds. A larger business may retain centralised owner authority; a two-person partnership may separate some workflows; a sole operator cannot achieve independent internal human review. Evaluate actual assignments and controls, not the profile label.

#### 5.3.2 Canonical Responsibility and Activity Catalogue

SoD policy is expressed against activities and accountable responsibilities, not job titles or screen names. The catalogue MUST support initiation; business authorisation; supplier/payee/employee/customer master-data maintenance; verification; transaction processing; posting/commitment; payment preparation; payment release and physical custody; reconciliation; register maintenance; privileged administration; security oversight; and independent review.

A responsibility assignment MUST identify the natural person or accountable external party, activities/resources, entity/module/account scope, value/quantity thresholds, effective dates, delegator and delegation basis. Maker/checker/releaser labels are projection conveniences, not substitutes for accountable identity assignments.

#### 5.3.3 Natural-Person Independence and External Parties

Independence is evaluated against the natural person who controls or performs the activity, not the login, account, session, service principal, company or supplier name. Multiple accounts, sessions, API tokens or service principals controlled by one person count as one person for human-separation tests. Shared credentials MUST NOT be accepted as evidence of independence.

An external accountant, bookkeeper, payroll provider, bank or other service provider may perform a specifically assigned control, but external status alone does not establish independence or completion. Record the actual reviewer/accountable organisation, named responsible contact where available, engagement and scope, access boundary, conflict disclosures, review frequency/trigger, evidence returned and escalation route. Outsourced processing is not automatically independent review of that same processing.

External reviewers receive only minimum scoped access. They do not automatically become business approvers, directors, partners, bank signatories or holders of delegated authority. Their review cannot substitute for legally or contractually required authorisation by the entity's authorised principals.

#### 5.3.4 Conflict Detection and Disposition

Conflict detection and conflict disposition are separate decisions. The canonical SoD conflict graph MUST identify incompatible activity/permission pairs or sets regardless of entity size, operating arrangement or intended exception. A profile MUST NOT erase, relabel or suppress a conflict.

Every evaluated conflict has exactly one current disposition:

- `PREVENTED`: incompatible capabilities are not simultaneously exercisable by the same responsible person; enforcement blocks the conflicting assignment or action.
- `MITIGATED`: the combination remains possible, but approved compensating controls are active, appropriately independent, in scope and evidenced. The underlying conflict remains visible and is not reported as segregated.
- `ACCEPTED`: an authorised decision-maker explicitly accepts specified residual risk for a bounded scope and period after considering available controls. Acceptance is not mitigation, does not prove independence and does not convert the conflict into compliant separation.
- `UNCONTROLLED`: the conflict exists without sufficient active mitigation or valid acceptance, or a required control failed, expired or lacks evidence.

Default enforcement is fail closed for prohibited actions and missing/invalid control evidence. Policy may permit continued low-risk operations under a documented arrangement, but must not imply a high-risk action is safe merely because the entity has few people. Critical/non-waivable conflicts remain blocked regardless of size, partnership agreement or risk acceptance. The exact non-waivable catalogue must be explicit, versioned and testable; it MUST NOT be inferred from a UI label.

Risk acceptance MUST identify conflict, affected persons, activities, entity/value scope, rationale, alternatives considered, residual-risk rating, accountable risk owner, acceptance basis, approval/acknowledgement evidence, start/end dates, review date and revocation conditions. Use a documented residual-risk scale (at least `low`, `moderate`, `high` and `critical`) with defined criteria and escalation thresholds; a numeric score without defined likelihood/impact criteria is insufficient. The person whose conflict is being accepted MUST NOT be represented as an independent approver of their own exception. However, a sole operator or sole authorised principal may make an explicit **accountable-owner acknowledgement** of an inherent residual risk within their legal/delegated authority where policy permits. This is a recorded business risk acknowledgement, not independent approval, not independent review and not SoD compliance. Entry MUST label it distinctly, record that no independent approver was available, disclose the residual risk and require external governance/review where policy or law demands it. Where multiple principals exist, approval follows the entity's documented authority and conflicted beneficiaries cannot approve their own related-party exception. Critical/non-waivable conflicts cannot be accepted or owner-acknowledged. If all principals are conflicted or no authorised decision-maker exists, Entry exposes the unresolved governance decision rather than inventing an approver. Expired, revoked or superseded acceptance returns the conflict to `UNCONTROLLED` unless another valid disposition applies.

#### 5.3.5 Compensating-Control Contract

A compensating control is a separately identifiable obligation, not a free-text note or checkbox that an accountant exists. Each control definition/instance MUST carry: stable ID/version/purpose; preventive, detective or corrective type; risk/conflict IDs addressed; accountable performer and reviewer with natural-person identity and independence relationship; entity/module/activity/account/payee/employee/asset/transaction/value scope; trigger or frequency; required source records and evidence reference; completion timestamp, performer, result, reviewer, review timestamp and findings; exception/escalation owner and remediation deadline; effective date, expiry/revalidation date and status.

A control is effective only when its scope covers the exposure, its performer/reviewer meets independence requirements, evidence is present/current and failures or missed instances have been handled. Failure, overdue review, missing evidence or changed scope MUST trigger reassessment and normally move the disposition to `UNCONTROLLED` until resolved.

Examples include independent bank-statement reconciliation, independent verification of supplier bank changes using previously established contact details, dual bank authorisation, transaction limits and alerts, external payroll-change review, periodic privileged-access review, independent asset counts, immutable audit evidence and anomaly monitoring. Detective controls do not retroactively prevent the underlying action and must be represented accordingly.

#### 5.3.6 Small-Organisation Operating Patterns

The following are normative scenarios, not automatic guarantees of adequacy:

| Operating pattern | Typical assignment | Required treatment |
| :--- | :--- | :--- |
| **Single operator** (`SINGLE_OPERATOR`) | One person initiates, maintains master data, processes, approves/releases and records | Detect every incompatible combination; never claim human separation. Preserve usable workflows where policy permits; require proportionate evidence, transaction limits/alerts, immutable attribution and independent external review where available. Disclose residual risk and unavailable controls. |
| **Two-person business** (`TWO_PERSON`) | Two principals divide selected duties | Evaluate actual assignments and shared control. Do not assume two accounts/titles mean independent people. Identify duties both principals combine and assign external review or explicit residual-risk treatment. |
| **Partnership** (`PARTNERSHIP`) | Partners hold individual, joint or reserved powers | Model authority and joint-approval thresholds; support handoffs, related-party declarations, deadlock/absence escalation and independent review where all principals are conflicted. |
| **Owner-managed with restricted employees** (`OWNER_MANAGED_RESTRICTED_STAFF`) | Employees perform bounded operational work; owners retain financial authority | Apply least privilege; allow invoice/payroll preparation or receipt processing without supplier-bank maintenance, approval, payment release or reconciliation unless expressly delegated. Enforce objective capability boundaries and audit trails. |
| **External-review-supported small business** (`EXTERNAL_REVIEW_SUPPORTED`) | Accountant/bookkeeper/payroll provider performs defined review or processing | Model the actual outsourced task and reviewer separately; require scope, independence, cadence, evidence, exceptions and access controls. Engagement alone is not proof of review. |
| **Structured team** (`STRUCTURED_TEAM`) | Separate maker, checker, releaser, custodian, reconciler and administrator | Enforce risk-appropriate separation, including cross-module conflicts and privileged-access oversight. |

Entry MUST NOT impose a universal minimum number of employees/responsible people, nor promise that a one- or two-person arrangement is equivalent to full segregation. Where no independent person exists, record that fact, apply available controls and report residual risk honestly.

#### 5.3.7 Workflow-Specific and Cross-Module Conflict Baselines

The policy catalogue and worked test matrix MUST cover at least:

| Workflow | Conflicts to evaluate | Possible compensating controls where separation is unavailable |
| :--- | :--- | :--- |
| **Payables / suppliers / payments** | Supplier creation or bank-detail change vs invoice processing, payment approval/preparation/release and bank reconciliation | Independent callback to previously verified contact; dual bank release; payment limits/alerts; independent statement reconciliation |
| **Payroll** | Employee creation/termination and pay/bank changes vs timesheet approval, payroll calculation/approval/release and reconciliation | Independent employee/pay-change verification; principal approval; provider/accountant review; bank reconciliation and exception reports |
| **Treasury** | Transfer initiation/preparation vs approval/release, credential custody and bank reconciliation | Bank-side dual authorisation; separate read-only statement feed; independent reconciliation and transfer alerts |
| **Receivables / cash** | Customer master-data/credit changes, invoice/credit-note creation, receipt custody/application, write-offs/refunds and reconciliation | Independent refund/write-off approval; bank-originated receipt reconciliation; customer master-data review |
| **Books / close** | Journal preparation vs approval/posting, control-account adjustment, period close/reopen and reconciliation | Independent journal/close review; locked periods; immutable adjustment evidence; external period review |
| **Procurement / inventory** | Purchase approval, supplier maintenance, goods receipt, stock adjustment, invoice matching and payment | Independent receipt evidence; cycle counts; exception-based three-way-match review |
| **Assets** | Acquisition approval, receipt/custody, register maintenance, depreciation/impairment, stocktake and disposal/proceeds reconciliation | Independent physical verification; disposal approval; proceeds reconciliation and register-change review |
| **Privileged administration** | Access request, approval, provisioning, policy change, audit-log administration and operational/financial approval | Separate approval channel; time-bound just-in-time access; immutable external log export; independent access review; break-glass alert/review |
| **Tax / statutory reporting** | Return preparation, adjustment, approval, lodgement and payment | Independent return review; source-to-ledger reconciliation; documented principal authorisation |
| **Cross-module flows** | Upstream master-data/transaction control combined with downstream approval/release/reconciliation in another module | Evaluate the end-to-end chain, not module-local roles; external review, dual authorisation or explicit residual-risk disposition |

This is a minimum analysis set, not an exhaustive static list. A role safe within one module may create an end-to-end conflict when combined with another module's capabilities.

#### 5.3.8 UX, Evidence and Reporting Semantics

Every SoD-sensitive action and Settings/IAM projection MUST distinguish:

- **Separated:** independent responsible persons perform incompatible activities; show the handoff and accountable identities where authorised.
- **Mitigated:** duties are combined but active compensating controls apply; show conflict, control owner, next due date and evidence status.
- **Accepted:** residual risk has current authorised acceptance; show approver, rationale, scope, expiry/review date and explicit accepted-risk language.
- **Uncontrolled:** no sufficient control/acceptance exists or a control failed/expired; show reason, affected activity, risk and remediation path; block actions where policy requires.

Do not use a green `"SoD compliant"` status for `MITIGATED` or `ACCEPTED`. Do not describe self-review as independent review. Do not shame or dead-end a sole operator: explain the limitation, show available controls and support permitted work while disclosing remaining risk. Provide a route to request external review or record a valid control arrangement.

**Deliberate SoD Override (`SOD_DISABLED` — Ill-Advised):** Entry intentionally provides an explicit `SOD_DISABLED` governance mode behind a high-contrast danger warning and mandatory acknowledgement checkbox (explaining fraud, erroneous-payment, and audit-qualification risk). This option exists for **forensic audit clarity**: if an administrator chooses to disable Separation of Duties, the permanent audit trail (`erp.governance.sod_disabled`), SoD Diagnostic & Fixer (`SOD_DELIBERATELY_DISABLED`), and Organisation banner unambiguously record that SoD was **deliberately turned off**, rather than allowing multi-user teams to misrepresent themselves as `SINGLE_OWNER` or share credentials. `SOD_DISABLED` is never displayed as SoD-compliant, and Admin Duty isolation (`ADR-0005`) remains strictly enforced.

The Interactive DAG Explorer and audit views MUST show conflict edges independently of role grants, person assignments, control bindings and disposition. Users must inspect why a conflict exists, who performs each activity, what control applies, evidence due/received, approval authority, expiry and residual risk. Search, queues, drawers, exports and notifications preserve permission/`access_tier` boundaries; sensitive payroll/banking details must not leak through conflict explanations.

### 5.4 Canonical Screens vs. Visual Modes vs. Combinatorial Test States

Combinatorial role counts do NOT multiply screens to code:

- **16 Canonical Screens** built and maintained.
- **~3–5 Visual Modes per Module** (Maker, Checker, Releaser, Custodian, Observer, Solo-Owner) visually inspected.
- **Compositional Testing (Sum, Not Cartesian Product):** Automated suites test every valid per-person module order ideal, organisation-wide multi-person assignment fixtures, minimal invalid witnesses per `G_dep` / `G_sod` edge, a cross-module 2-way covering array, and randomized roles/organisations asserting no dead doors, broken forms/pickers, empty chrome, zero-permission fallback defects, hidden conflicts, false independence, stale controls or invalid risk acceptances.

### 5.5 Resource Subroles: Composable DAG-Closed Role Building Blocks

Although the Permission DAG contains **111 capabilities** across **13 modules** and **35 resource groups**, strict prerequisite closure (`G_dep`) collapses raw checkbox combinations by **90–98%** into a small, finite set of **177 named Resource Subroles** (**142 active subroles** plus 35 `No Access` states: **114 SoD-clean** active subroles and **28 SoD-flagged** combined subroles). The complete normative catalogue lives in [`docs/specs/resource-subroles-catalog.md`](resource-subroles-catalog.md).

In the Administration UI (`packages/shared-ui/v2-roles-manager.js`, [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md)):

- **One named Subrole selector per resource row:** Resource rows are ordered topologically by intra-module prerequisite dependency (for example, `Customers → Customer Invoices → Credit Limits → Customer Receipts`). Selecting a subrole immediately displays its exact granted permissions inline and guarantees intra-resource DAG closure.
- **Governance-mode-aware SoD filtering:** A **"Show subroles with SoD conflicts"** filter hides the 23 intra-resource SoD-flagged subroles by default for structured multi-user organisations (`DUAL_DUTY_MAKER_CHECKER`) and enables them with explicit residual-risk notices for sole-operator (`SINGLE_OWNER`) organisations or documented waivers.
- **Visible locked subroles & one-click prerequisite unlock:** Subroles whose cross-row or cross-module prerequisites are not yet selected remain visibly disabled in the selector with the required prerequisite subrole(s) named inline (e.g., `Journal Preparer requires Account Lookup + Tax Code Lookup`, or `Lease Contract Preparer requires Entry.Books: Tax Code Lookup`) and one-click prerequisite inclusion. Downgrading a prerequisite automatically cascades dependent rows down to their highest still-valid subrole.
- **Inline SoD conflict disclosure:** Whenever a selected subrole participates in an intra-resource, cross-row, or cross-module SoD conflict, the exact conflict type and conflicting permission pair appear directly on that resource row as well as in the expanded SoD summary table.

### 5.6 Configurable `access_tier` Data-Scoping Contract (`ADR-0034`)

Account and financial-data confidentiality (`access_tier`) is **strictly orthogonal** to feature RBAC (Resource Subroles). Having permission to perform an operational workflow (e.g., *Journal Viewer* or *Customer Invoice Preparer*) does not automatically grant visibility into confidential payroll, banking, or executive figures.

| Tier | Default | Scope |
| :--- | :--- | :--- |
| `general` | Always included for operational roles | Operational accounts, customers, suppliers, bills, invoices, stock, projects, non-confidential ledger lines. |
| `payroll` | Explicit grant required | Employee remuneration, superannuation, pay-run gross/net breakdowns, payroll clearing detail, payroll-tagged GL accounts. |
| `banking` | Explicit grant required | Live bank account balances, bank statements, bank-feed lines, BSB/account numbers, treasury cash-position KPIs. |
| `executive` | Explicit grant required | Director loan accounts, equity/dividends, executive remuneration, confidential management adjustments, full consolidated totals touching restricted tiers. |

Normative configuration and enforcement rules ([ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)):

1. **Role-level configuration:** Every custom role (`erp_custom_roles`) and built-in role template MUST declare an explicit `access_tiers` set (default `['general']`), configurable in **Administration → People & Access → Roles & Permissions** alongside Resource Subroles.
2. **User-level effective resolution & operating-arrangement caps:**
   - Effective `access_tiers` = union of the user's assigned role tiers **intersected** with any user-level cap or operating-arrangement restriction.
   - Under `OWNER_MANAGED_RESTRICTED_STAFF`, restricted employees MUST be hard-capped to `['general']` regardless of operational subroles granted.
   - Admin Duty sessions (`ADR-0005`) hold zero operational `access_tiers` (`[]`).
3. **Fail-closed four-channel server-side enforcement:**
   - **Projected UI & API payloads:** Columns, form fields, and KPI cards tagged with an `access_tier` absent from the caller's effective tiers are omitted on the server before response serialization.
   - **Balanced contra masking (journals & Review-Before-Commit):** Cross-tier journals replace restricted lines on the server with explicitly labelled balanced masked contra lines (`[Restricted — Payroll] · Dr $63,200`) so `SUM(Dr) === SUM(Cr)` holds without leaking account names, employee names, or individual balances.
   - **Anonymized summary rollups (reports & Home KPIs):** Whole-entity reports and KPI totals either require full tier coverage or roll restricted accounts into a single anonymized summary row (`Restricted accounts (N)`) with a calm scoped-view banner (`Scoped view — some accounts restricted`).
   - **Zero side-channel leakage:** `Cmd+K` global search, Home Needs-Attention counts, CSV/PDF exports, SoD conflict explanations, and lookup pickers enforce the identical server-side `access_tier` filter.

---

## 6. Workbench Projection Architecture (`ADR-0034`: Server-Side Projection + Shared CI Proof)

### 6.1 Architectural Decision: Server-Side Workbench Projection Adopted (Option 2)

Entry.ERP evaluated two projection strategies over canonical **Module Workflow Specs**:

- **Option 1 — Pure Design-Time Generation *(Superseded for rendering)*:** Emit static HTML/JS per module at build time. Clean diffs, but dynamic custom roles (`erp_custom_roles`), configurable `access_tier`, and live SoD/compensating-control dispositions still require runtime filtering and server-side redaction.
- **Option 2 — Server-Side / Backend-Driven Workbench Projection with Shared CI Proof *(Adopted per [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md))*:**
  1. **Declarative Module Workflow Specs (Author Once per Module):** Each of the 12 operational ERP modules defines one canonical workflow spec declaring its resources, lifecycle states, transitions guarded by capabilities / Resource Subroles, fields/columns tagged with `access_tier`, Review-Before-Commit contracts, and named bespoke widget slots.
  2. **Backend Projection Engine (Security by Construction):** Per request, the backend evaluates `project(ModuleWorkflowSpec, EffectiveSubroles, EffectiveAccessTiers, LiveSodContext)` and serves a least-privilege projected workbench (server-rendered HTML or signed JSON blueprint rendered by 5 thin, CSP-safe v2 primitives: *Register Table*, *Workflow Form*, *Detail Drawer*, *Review-Before-Commit Panel*, and *SoD Disposition Banner*). Unauthorized buttons, transitions, and restricted `access_tier` fields **never leave the server**, and newly created custom roles work immediately without rebuild or redeploy.
  3. **Named Escape-Hatch Slots for Bespoke Accounting UX:** Specialized accounting interactions — such as the **balanced multi-line Journal Entry grid**, **Bank Statement Reconciliation matcher**, and **Pay Run / STP calculator** — are NOT forced into generic CRUD forms; they mount into declared custom slots inside the server-projected workbench.
  4. **Same Engine in CI (Zero Drift) & Separate Policy Layer:** `src/models/auth/permission-graph.js` and `src/models/erp/sod-conflict-matrix.js` remain the single canonical source of truth. CI runs the **exact same backend projection engine** across the finite `Resource Subroles × access_tier × SoD` matrix to prove zero dead doors, zero missing lookup pickers, zero `access_tier` leaks, and to emit golden Playwright expectations.

### 6.2 The Deterministic Projection Pipeline: `(DAG, Role, UI Catalog) -> <role>.ui`

Generating a role-specific `.ui` blueprint containing everything a user needs and nothing they lack access to is modeled as a pure, deterministic projection function:

```text
projectRoleUi(dag, roleInput, uiCatalog) -> <role>.ui
```

Execution steps:

1. **Validate Plane Partition:** Confirm `roleInput.plane` matches target screens; exclude all screens on other planes (e.g., `catalog != tenant`).
2. **Compute Transitive Downward Closure:** Expand `roleInput.grants` across `G_dep` to obtain explicit + inferred nodes (`↓R`). Auto-infer safe structural prerequisites (such as `:read` on same resource or FK `:lookup` pickers) without ever auto-escalating management rights.
3. **Evaluate `G_sod` (Fail Closed):** Detect every direct/transitive conflict and emit the exact witness path regardless of operating arrangement. Apply policy disposition only after resolving natural-person assignments, control bindings, independence, evidence freshness and approval validity. Non-waivable conflicts remain blocked; accepted/mitigated conflicts remain visible and MUST NOT be represented as separated.
4. **Enforce Closure Completeness & `lookup` Boundary:** Fail closed with a build error if any UI template field or picker requires a node outside `↓R`, or if any management tab / sensitive column binds solely to `kind: lookup`.
5. **Apply `access_tier` Masking Across All Four Channels:** Scope navigation links, `Cmd+K` global search indexes, Home Needs Attention counts, and Review-Before-Commit Dr/Cr preview lines uniformly so zero side-channel leakage occurs.
6. **Monotonic Slot Collapse & Materialization:** Collapse empty action bars, queues, tabs, and sidebar groups cleanly; resolve the first permitted landing tab; emit the closed-world `<role>.ui` blueprint plus a design-time `@omitted-proof` audit block.

### 6.3 Role of Materialized `<role>.ui` Files (Avoid Per-Role Static HTML)

Because Entry supports 137+ saveable per-module states and trillions of cross-module combinations, materialized `<role>.ui` files MUST be treated as:

- **Design-time blueprints & PR diff artifacts** for key roles and boundary stress tests (Maker, Checker, Releaser-sparse, Custodian, Observer, Solo-Owner, Micro-Role, Multi-Hat, Read-Only Auditor).
- **AI authoring contracts** proving what every visual mode must render and omit.
- **Golden test oracles** for Playwright and `test/architecture/ux/ui-capability-fuzz.test.js`.

Production continues to ship the **16 permission-composed Canonical Screens** driven dynamically by `GET /api/v1/me/capabilities` implementing the exact same projection laws — NEVER static per-role HTML copies.

### 6.4 Six Formal Mathematical Laws Enforced Over Every Spec

1. **Downward-Closure Completeness:** Every picker, preview endpoint, and supporting readout inside a form/drawer bound to `u` must bind to a node `v ∈ ↓u` in `G_dep`.
2. **Monotonicity & Safe Collapse:** Every non-empty valid ideal resolves to `>= 1` authorized landing surface; removing a node collapses its slot cleanly with zero orphan chrome; adding a node enriches monotonically without breaking spatial memory.
3. **SoD Disjointness, Identity and Disposition:** Strictly valid per-person grant sets contain no conflicting `{u, v} ∈ E_sod` actions. Conflicts are detected for every governance mode; distinct-person assignments, compensating controls and risk acceptance are evaluated separately. Non-waivable conflicts remain blocked; mitigated/accepted conflicts remain visible and never count as independent segregation. Handoffs and Request Review expose the responsible parties and required evidence.
4. **Strict `lookup` vs. `read` Boundary:** `kind: lookup` unlocks picker tuples only — never management tabs or sensitive fields.
5. **Hard Plane Partition + Orthogonal `access_tier` Masking:** Zero cross-plane links or keys; every ledger/report slot declares Full, Partially Scoped (balanced masked contra lines / anonymized summary), and Empty data states.
6. **Governance, Operating Arrangement & Extension Isolation:** Every operational screen declares projections for relevant governance policies and operating arrangements (single operator, partnership, restricted employees, external review, structured team); all conflict dispositions remain explicit; `ext.<namespace>:*` edges are strictly one-way into core Entry nodes.

---

## 7. Complete DSL Grammar Reference (`dsl: 2.0.0`) & Worked Examples

### 7.1 Four Artifact Formats

1. **Read-Only Policy View (`entry.dag`):** Exported from `permission-graph.js` + `sod-conflict-matrix.js`. Declares planes, resource FK refs, nodes (`kind`, `role`, `implies`), SoD algebra + explicit conflicts, and lookup-field projections.
2. **Role / Organisation Input (`*.role` plus organisation/control bindings):** Declares role id, plane, `governanceMode`, `access_tier` list and explicit grant set. Resolved projection context additionally binds operating arrangement, responsible natural-person identity references, delegated authority, external reviewer assignments, conflict dispositions and compensating-control instances; these are separate from role grants. The examples in §7.3 are illustrative contract notation pending a separately versioned concrete grammar/schema; they MUST NOT be parsed as existing runtime syntax.
3. **Screen / UI Catalog Spec (`screens/*.ui.dsl`):** One versioned spec per Canonical Screen (16 total) structured top-down from security bindings to visual/interactive craft:
   - `@meta`: `id`, `dsl` (`2.0.0`), `version` (SemVer), `status`, `owner`, `updated`, `supersedes`, `sources`, `output`, `history`.
   - `@graph-binding`: `plane`, `module`, `sys-dep`, `roots`, `nodes` + `closure-uses`, `sod-edges`, `lookup-boundary`, `data-scope`.
   - `@role-projections`: Explicit UX intent, landing filters, handoffs, pinned evidence, soft-SoD, conflict disposition/control status and bans across governance policies, operating arrangements (single operator, two-person/partnership, restricted employees, external review, structured team) and micro-role edge cases.
   - `@slot-bindings`: Monotone-collapsing shell, search, `landing-order`, `empty-role-fallback`, `action-bar`, `queue-strip` (segmented metric tabs), `tabs` (underline tabs), `tables` (columns, pagination, bulk-bar), `drawers` (review & form fields with `binds-lookup=` and `NO-DEFAULT` guards), and deferred-to-settings mappings.
   - `@craft-per-projection`: Tokens, AAA/AA contrast split, typography, table/form ergonomics, unified keyboard map, motion (`prefers-reduced-motion`), all 8 runtime states, microcopy/voice/personal aliases, WCAG 2.2 AA + Entry AAA a11y, `@media print`/export, and `@bans`.
   - `@custom-region` (Escape Hatch): Non-Turing-complete contract wrapper for the ~20% bespoke interactive widgets (Interactive Permission DAG Explorer, dual-pane Bank Reconciliation Matcher, financial charts, Discovery Wizard) so bespoke ES modules still obey theme, keyboard, state, and a11y invariants without bloating the DSL.
   - `@verify`: Required graph proofs, role projection matrix, runtime fuzz/smoke tests, Nielsen/axe/DIY checks, and provenance hash check.
4. **Materialized Role Projection (`out/<role>.ui`):** Closed-world output of `projectRoleUi` containing `@resolved-closure`, `@nav`, `@screen`, `@craft`, and design-time `@omitted-proof`.

### 7.2 Worked Example: Policy View → Role Input → Screen Spec → Materialized `.ui`

#### A. Read-Only Policy DAG Snippet (`devdocs/ui-dsl/policy/entry.dag`)

```text
@dag entry v1
  planes: [pre-auth, tenant, catalog]
  resource payables:bill   refs=[payables:supplier, books:tax_code, projects:project]
  resource payables:batch  refs=[treasury:account]
  node payables:bill:read       { kind: read,    role: observer }
  node payables:bill:create     { kind: write,   role: maker,     implies: [bill:read, supplier:lookup, tax_code:lookup, project:lookup] }
  node payables:bill:approve    { kind: approve, role: checker,   implies: [bill:read, supplier:lookup] }
  node payables:bill:void       { kind: approve, role: checker,   implies: [bill:read] }
  node payables:batch:read      { kind: read,    role: observer }
  node payables:batch:draft     { kind: write,   role: maker,     implies: [bill:read, batch:read, supplier:lookup] }
  node payables:batch:release   { kind: release, role: releaser,  implies: [batch:read, treasury:account:lookup] }
  node payables:supplier:read   { kind: read,    role: observer }
  node payables:supplier:manage { kind: write,   role: custodian, implies: [supplier:read] }
  node payables:config:manage   { kind: admin,   role: admin,     implies: [] }
  sod (identity-aware):
    within(module): maker != checker, maker != releaser, checker != releaser
    explicit:       payables:supplier:manage != payables:batch:release
  lookup-fields:
    payables:supplier:lookup: { id, name, status }
    books:tax_code:lookup:    { id, code, rate }
    projects:project:lookup:  { id, name, status }
    treasury:account:lookup:  { id, name, currency }
```

#### B. Sparse Role Input (`devdocs/ui-dsl/roles/payables-releaser-sparse.role`)

```text
@role payables-releaser-sparse
  plane:      tenant
  governance: DUAL_DUTY_MAKER_CHECKER
  tiers:      [general]
  grants:     [payables:batch:release]
```

#### C. DAG-First Screen Spec Excerpt (`devdocs/ui-dsl/screens/05-payables.ui.dsl`)

```text
@meta
  id:         payables.workbench
  dsl:        2.0.0
  version:    2.0.0
  status:     approved
  owner:      entry.erp
  updated:    2026-12-29
  sources:    [src/models/auth/permission-graph.js, src/models/erp/sod-conflict-matrix.js]
  output:     [apps/payables/public/index.html, apps/payables/public/payables.js, apps/payables/public/payables.css]
@graph-binding
  plane:      tenant [db: erp.db + payables.db]
  module:     payables
  sys-dep:    books [outbox posting only; user does NOT require books:read/write]
  roots:      [payables:bill:read, payables:batch:read, payables:supplier:read, payables:config:manage]
  data-scope: access_tier [general, payroll, banking, executive] -> mask restricted contra lines so visible Dr == Cr
@role-projections
  DUAL_DUTY_MAKER_CHECKER:
    maker:     landing=bills(DRAFT|REJECTED), handoff="Submit for Approval", ban=[Approve, Release, Void]
    checker:   landing=bills(PENDING_APPROVAL), pin-evidence=[3-way-match, limit, bank-change(amber-left)], soft-sod="Request Review"
    releaser:  landing=batches(APPROVED_READY), supports-sparse-without-bill-read, ban=[Bills-tab-if-no-read, Suppliers-tab]
    custodian: landing=suppliers, bank-edit-triggers-downstream-amber-alert
    observer:  landing=first-permitted(bills -> batches -> suppliers), action-bar=COLLAPSED
  SINGLE_OWNER:
    solo-owner: detect-all-conflicts, show-disposition(MITIGATED|ACCEPTED|UNCONTROLLED), direct-post-with-Review-Before-Commit, log-accountable-owner-acknowledgement, self-review=NOT_INDEPENDENT
@slot-bindings workbench-4slot [monotone-collapse]
  shell:         tenant-auth [sidebar: default-fixed(240px), resizable(200..320px), collapsible(Cmd+\)]
  search:        topbar.command-palette(Cmd+K) [scoped: capabilities + access_tier]
  landing-order: [bills(payables:bill:read), batches(payables:batch:read), suppliers(payables:supplier:read)]
  slot.action-bar [collapse-if: 0 write caps | fixed-order]:
    - "+ New Bill"      binds=payables:bill:create  variant=primary   -> drawer.bill-create
    - "Draft Pay Batch" binds=payables:batch:draft  variant=secondary -> drawer.batch-create
  slot.queue-strip [kind: segmented-metric-tabs | BAN: pills]:
    - "Drafts"            binds=payables:bill:read     filter=bills:DRAFT
    - "Rejected"          binds=payables:bill:create   filter=bills:REJECTED
    - "Awaiting Approval" binds=payables:bill:approve  filter=bills:PENDING_APPROVAL
    - "Ready to Release"  binds=payables:batch:release filter=batches:APPROVED_READY
  slot.tabs [kind: underline-tabs | BAN: pills | land: first-permitted]:
    - Bills           binds=payables:bill:read     -> table.bills [page(25), bulk-bar(soft-sod-skip-count)]
    - Payment Batches binds=payables:batch:read    -> table.batches [page(25)]
    - Suppliers       binds=payables:supplier:read -> table.suppliers [never-from-lookup]
  slot.drawers:
    drawer.bill-create [binds=payables:bill:create | single-col max-w=440px]:
      fields: Supplier(binds-lookup=payables:supplier:lookup, req), TaxCode(binds-lookup=books:tax_code:lookup, opt),
              Project(binds-lookup=projects:project:lookup, opt), Reference(short, req), DueDate(forgiving-parse, req),
              Amount(currency, NO-DEFAULT, req), Notes(textarea, opt)
    drawer.bill-detail [binds=payables:bill:read | slide-over max-w=640px]:
      evidence(left-accent), ext-cards(read-only), preview(Review-Before-Commit Dr/Cr),
      actions(fixed-order): Submit(maker), RequestChanges(checker, req-note), Approve(checker, preview, soft-sod), Void(tertiary -> confirm=solid-red, default=Cancel)
@craft-per-projection
  tokens:     packages/shared-ui/tokens.css [light+dark, primary>=7:1 AAA, meta/amber>=4.5:1 AA, no #000000, px/rem-only]
  states:     loading(>250ms skeleton/CLS=0/lock-submit), empty(hide-dead-chrome+1-CTA), partial(scoped-banner), toast(4s), banner(persistent), dirty-guard, stale-409(reload-latest), url-state
  keyboard:   Cmd+K, Cmd+\, j/k, n, Escape, ?
  a11y:       WCAG-2.2-AA + >=44x44px primary targets + prefers-reduced-motion + aria-live + icon+text
  print:      @media print strips chrome/drawers/bulk-bar; CSV/PDF in More
  bans:       no-pills-on-tabs-or-queues, no-window-confirm, no-inline-handlers, no-outbox-sync, no-gl-picker-on-bill-form, no-unwired-chrome
@verify
  checks:     [downward-closure, landing-coverage-all-ideals, sod-disjoint-all-ideals, person-independence, conflict-disposition, compensating-controls, risk-acceptance, external-reviewer, operating-arrangements, workflow-conflict-coverage, lookup-read-boundary, plane-isolation, data-scope-3-states, provenance-hash, fuzz-5-invariants, trunk-7/7, nielsen-10, axe-aa+aaa-contrast, diy-3-user]
```

#### D. Materialized Closed-World Role Projection (`devdocs/ui-dsl/out/payables-releaser-sparse.ui`)

```text
@ui payables-releaser-sparse
  source-dag:  entry.dag@sha256:<dag-digest>
  source-ui:   payables.workbench@2.0.0
  plane:       tenant
  governance:  DUAL_DUTY_MAKER_CHECKER
  access-tier: [general]
  @resolved-closure
    explicit:  [payables:batch:release]
    inferred:  [payables:batch:read, treasury:account:lookup]
    sod-check: PASS (0 conflicts)
  @nav
    search:    topbar.command-palette(Cmd+K) [scope: batches + lookup only]
    sidebar:   [Finance -> Payables]  # empty groups collapsed
    landing:   /payables/#tab=batches&status=APPROVED_READY
  @screen payables.workbench
    action-bar:  COLLAPSED
    queue-strip: [segmented-metric-tabs] -> ["Ready to Release" (batches:APPROVED_READY)]
    tabs:        [underline-tabs] -> ["Payment Batches" (table.batches: page(25), right-aligned tabular currency)]
    drawer.batch-detail [slide-over, focus-trap, Esc-close, restore-focus]:
      read:    batchCode, billCount, totalCents, sourceAccount(via treasury:account:lookup: {id,name,currency})
      preview: Review-Before-Commit Dr/Cr (access_tier masked contra lines if non-general)
      actions: ["Release Batch" (primary, preview=required, Idempotency-Key)]
  @omitted-proof  # design-time audit only; never rendered in production UI
    - action-bar:          0 create/draft grants
    - tab.bills:           missing payables:bill:read
    - tab.suppliers:       missing payables:supplier:read
    - supplier.bankDetail: excluded (lookup grants {id,name,status} only)
    - approve / void:      missing payables:bill:approve / :void
    - treasury.balances:   excluded (treasury:account:lookup grants picker fields only)
    - catalog-admin:       excluded (plane mismatch: catalog != tenant)
```

#### E. Bespoke Widget Escape Hatch (`@custom-region`)

```text
@custom-region bank-recon-matcher
  binds:       books:reconciliation:write
  impl:        apps/books/public/recon-matcher.js
  kind:        dual-pane-matching-canvas
  invariants:  [keyboard-navigable, aria-live-match-total, focus-restore, light+dark-tokens, prefers-reduced-motion, csp-strict]
  controls:    [match-selected, split-line, unmatch(reversible, no-confirm-spam)]
  states:      [loading, empty-reconciled, unbalanced-warning, stale-409]
```

### 7.3 Small-Organisation SoD Projection Examples

These normative test fixtures exercise §§5.3.1–5.3.8. They describe intended policy outcomes, not a claim that corresponding runtime capabilities already exist.

#### A. Single operator with independent external bank reconciliation

```yaml
@organisation single-operator-example
  operating-arrangement: SINGLE_OPERATOR
  responsible-persons: [person:owner-01]
  external-reviewers:
    - party: external-firm:accountant-01
      named-reviewer: person:reviewer-01
      scope: [treasury:bank-reconciliation, books:period-review]
      frequency: monthly
      independence: independent-of-owner-transaction-processing
@assignments
  person:owner-01: [supplier:maintain, invoice:process, payment:prepare, payment:approve, payment:release, books:record]
  person:reviewer-01: [bank:reconcile, period:review]
@conflicts
  - conflict: supplier-maintenance-vs-payment-release
    disposition: MITIGATED
    controls: [control:verified-bank-change, control:payment-alerts, control:monthly-independent-bank-reconciliation]
  - conflict: payment-release-vs-bank-reconciliation
    disposition: PREVENTED
    evidence: reviewer-is-distinct-from-owner
@control-instance control:monthly-independent-bank-reconciliation
  performer: person:reviewer-01
  frequency: monthly
  evidence-required: [bank-originated-statement, reconciliation-report, reviewer-findings]
  expiry: monthly-revalidation
@projection
  self-review: NOT_INDEPENDENT
  residual-risk: disclose-owner-controls-entire-transaction-chain
  permitted-workflow: retain-review-before-commit-and-immutable-attribution
```

The owner remains the only person exercising the transaction chain. The external reviewer reconciles using bank-originated evidence. Entry MUST NOT claim full internal SoD or infer that the reviewer approved underlying payments. If reconciliation is missed or evidence is absent, the affected conflict becomes `UNCONTROLLED` pending resolution.

#### B. Two-person partnership with employees restricted to operational work

```yaml
@organisation partnership-restricted-staff
  operating-arrangement: OWNER_MANAGED_RESTRICTED_STAFF
  principals: [person:partner-a, person:partner-b]
  employees: [person:employee-01, person:employee-02]
@assignments
  person:employee-01: [invoice:enter, supporting-document:attach]
  person:employee-02: [goods-receipt:record, inventory-count:perform]
  person:partner-a: [supplier:maintain, invoice:verify, payment:prepare]
  person:partner-b: [purchase:approve, payment:approve, payment:release]
  external:accountant: [bank:reconcile, month-end:review]
@conflicts
  - conflict: supplier-maintenance-vs-payment-release
    disposition: PREVENTED
    reason: assigned-to-distinct-principals
  - conflict: payment-release-vs-bank-reconciliation
    disposition: PREVENTED
    reason: external-reviewer-is-distinct-and-independent
@delegation
  employee-financial-authority: none
  principal-payment-thresholds: entity-policy-defined
```

Employees complete bounded tasks without supplier-bank maintenance, approval, release or reconciliation capabilities. The restrictions are enforced, not merely stated in an employment policy. The accountant's reconciliation is a specific evidenced control.

#### C. Partnership requiring both partners for significant payments

```yaml
@organisation dual-principal-partnership
  operating-arrangement: PARTNERSHIP
  principals: [person:partner-a, person:partner-b]
@authority
  payment-approval:
    below-threshold: partner-a-or-partner-b
    at-or-above-threshold: [partner-a AND partner-b]
  related-party-payment:
    approval: non-beneficiary-partner
    if-all-principals-conflicted: external-governance-escalation
@conflicts
  - conflict: payment-preparer-vs-payment-approver
    disposition: PREVENTED
  - conflict: partner-self-approval
    disposition: PREVENTED
@escalation
  deadlock: suspend-release-and-record-unresolved-authority
  absence: no-automatic-self-approval-or-expired-delegation
```

Dual approval is an authorisation control, not proof both approvers independently verified every underlying fact. Entry records each partner's own approval and authority; it must not permit one partner to impersonate the other or satisfy both approvals through multiple accounts.

#### D. Owner-managed business using an external accountant for payroll and financial review

```yaml
@organisation external-accountant-supported
  operating-arrangement: EXTERNAL_REVIEW_SUPPORTED
  principals: [person:owner-01]
  employees: [person:payroll-clerk-01]
  external-reviewers: [person:external-accountant-01]
@assignments
  person:payroll-clerk-01: [payroll:prepare, employee-timesheet:enter]
  person:owner-01: [employee-master:approve, payroll:approve, payroll-payment:release]
  person:external-accountant-01: [payroll-change:review, payroll-clearing:reconcile, month-end:review]
@controls
  - control:external-payroll-change-review
    performer: person:external-accountant-01
    trigger: employee-bank-or-remuneration-change
    evidence: [change-request, independent-verification, reviewer-outcome]
  - control:monthly-payroll-clearing-reconciliation
    performer: person:external-accountant-01
    frequency: monthly
    evidence: [payroll-register, bank-debit, clearing-account-reconciliation]
```

The external accountant's access is limited to review/reconciliation. They do not automatically gain authority to approve payroll or release wages. The owner remains accountable for business authorisation.

#### E. Larger organisation with conventional separation

```yaml
@organisation structured-finance-team
  operating-arrangement: STRUCTURED_TEAM
@assignments
  person:buyer-01: [purchase:initiate]
  person:ap-clerk-01: [supplier:maintain, invoice:process]
  person:receiver-01: [goods:receive]
  person:controller-01: [invoice:verify, payment:approve]
  person:treasury-01: [payment:prepare, payment:release]
  person:reconciler-01: [bank:reconcile]
  person:iam-admin-01: [identity:provision]
  person:security-reviewer-01: [privileged-access:review]
@conflicts
  required-workflow-separations: PREVENTED
  privileged-administration-vs-operational-approval: PREVENTED
```

The structured model demonstrates distinct operational processing, approval, release, reconciliation and privileged-access review. The graph still evaluates actual identities and cross-module combinations; job titles alone do not establish independence.

---

## 8. Storage, Recording, Versioning, Provenance & AI Workflow

### 8.1 Repository Layout (Zero Production Footprint)

```text
devdocs/ui-dsl/                          # Strictly excluded from Express static mounts
├── SPEC.md                              # Complete DSL v2.0.0 grammar & AI teaching guide
├── RULES.md                             # Named invariants (R-UI-*, R-UX-*, R-DAG-*, R-A11Y-*, R-SEC-*)
├── CHANGELOG.md                         # Grammar breaking changes & migration notes
├── policy/
│   └── entry.dag                        # Generated read-only DAG view (from permission-graph.js + sod-conflict-matrix.js)
├── schema/
│   ├── ui-dsl-v2.schema.json            # Compiled IR schema validator
│   └── registry.schema.json             # Validator for registry.json
├── templates/
│   ├── workbench.ui.dsl                 # Starter template for 4-slot Module Workbenches
│   ├── auth-shell.ui.dsl                # Starter template for pre-auth card screens
│   └── custom-region.ui.dsl             # Starter template for bespoke interactive canvases
├── examples/
│   └── payables-golden.ui.dsl           # Annotated reference spec
├── screens/                             # 16 versioned Canonical Screen specs (01-auth-shell .. 16-catalog-admin)
├── roles/                               # Key QA Persona & stress-test .role inputs
├── out/                                 # Generated golden <role>.ui projections (checked into Git for PR diffs & tests)
├── history/                             # Frozen snapshots of audited, verified screen specs
└── registry.json                        # Machine-readable index: version, status, sha256, outputFiles, snapshotFile
tools/
├── export-dag.js                        # Exports permission-graph.js + sod-conflict-matrix.js -> policy/entry.dag
├── project-role-ui.js                   # Runs projectRoleUi(dag, role, catalog) -> out/<role>.ui
└── check-ui-dsl.js                      # Dev-only graph proof, provenance & static ban verifier
```

### 8.2 Dual Semantic Versioning, Lifecycle & Provenance

- **Dual Versioning:** Track the language version (`dsl: X.Y.Z` on `SPEC.md` / schema) independently from each screen spec's version (`version: X.Y.Z` inside `@meta`).
- **Explicit Lifecycle:** `draft -> review -> approved -> implemented -> verified -> superseded / retired`. When a screen achieves `verified` status (all 5 Wave 4 release gates passed), freeze an immutable snapshot in `devdocs/ui-dsl/history/<YYYY-MM-DD>_<screen>_v<version>.ui.dsl` (or Git tag `ui-dsl/<screen>/v<version>`).
- **Provenance Headers:** Every UI file generated or updated from a spec carries a machine-checked top header:
  - JS/CSS: `/* @ui-dsl-source devdocs/ui-dsl/screens/05-payables.ui.dsl@2.0.0 sha256:<digest> */`
  - HTML: `<!-- @ui-dsl-source devdocs/ui-dsl/screens/05-payables.ui.dsl@2.0.0 sha256:<digest> -->`
- **Registry Index (`registry.json`):** Records `specFile`, `version`, `status`, `specSha256`, `snapshotFile`, `outputFiles`, and `lastVerifiedAt` for all 16 Canonical Screens.

### 8.3 Two-Phase AI Authoring Protocol (Drop-In `AGENTS.md` Policy)

Every AI coding session follows a strict two-phase workflow before touching UI files in `apps/*/public/`, `public/`, or `packages/shared-ui/`:

1. **Phase A — Graph-First DSL Authoring:**
   - Read `devdocs/ui-dsl/SPEC.md`, `RULES.md`, `policy/entry.dag` (re-exporting via `node tools/export-dag.js` if permissions changed), and the target `screens/*.ui.dsl` file.
   - Edit the `.ui.dsl` file FIRST (top-down: `@graph-binding` → `@role-projections` → `@slot-bindings` → `@craft-per-projection`), bump `version`, append `@meta` history, and set `status: review`.
   - Run `node tools/check-ui-dsl.js --spec <file>` and `node tools/project-role-ui.js --screen <id>` to inspect the materialized `.ui` diffs across Maker, Checker, Releaser-sparse, Observer, and Solo-Owner roles.
   - Pause for human approval of the compact DSL + `.ui` projection diff.
2. **Phase B — DSL-to-UI Implementation & Verification:**
   - Convert the approved spec into plain, CSP-safe HTML, CSS (using `tokens.css` / `components.css`), and ES modules implementing every projection, state, shortcut, and a11y directive.
   - Stamp the exact `@ui-dsl-source` version and SHA-256 digest in each touched output file and update `registry.json` (`status: implemented`).
   - Run `node tools/check-ui-dsl.js --verify-impl`, `npm test` (including `test/architecture/ux/ui-capability-fuzz.test.js` and least-privilege smoke tests), and Playwright keyboard/zoom/a11y checks across all named role projections.

### 8.4 Automated Verification Engine (`tools/check-ui-dsl.js`)

| Verification Function | Formal Condition Checked | Drift / Defect Prevented |
| :--- | :--- | :--- |
| `loadPermissionGraph` | Reads canonical `permission-graph.js` + `sod-conflict-matrix.js` | Hallucinated or misspelled permission keys |
| `enumerateValidIdeals` | Enumerates per-person downward-closed order ideals that are independent in `G_sod`; separately exercises organisation-wide multi-person assignments and explicit conflict dispositions (no `SINGLE_OWNER` bypass) | Untested sparse/hybrid roles and single-owner conflict suppression |
| `verifyDownwardClosure` | Confirms every `binds-lookup=` and preview call inside an action bound to `u` lies in `↓u` | Forms triggering 403 when populating pickers |
| `verifyLandingCoverage` | Confirms every non-empty valid ideal has `>= 1` permitted entry in `landing-order` | Sparse roles (e.g., Releaser without `bill:read`) hitting a dead screen |
| `verifySodDisjointness` | Confirms strict per-person role sets contain no conflict pair; evaluates any permitted exception through its explicit disposition without suppressing the conflict | Conflicting Maker/Checker/Releaser actions rendered together or hidden by governance mode |
| `verifyPersonIndependence` | Evaluates independence by stable natural-person identity, not accounts, sessions or service principals | Same-person multi-account false separation |
| `verifyConflictDisposition` | Confirms each detected conflict has one valid disposition and critical conflicts cannot be waived | Silent conflict suppression or unsafe waiver |
| `verifyCompensatingControls` | Confirms scope, performer/reviewer independence, cadence, evidence, failure handling and expiry | Stale, missing or ineffective control |
| `verifyRiskAcceptance` | Confirms authorised non-self approval, bounded scope, rationale, residual risk, expiry and review | Self-approved or indefinite risk acceptance |
| `verifyExternalReviewer` | Confirms external-party scope, access minimisation, actual evidence and review completion | Treating an accountant's existence as completed independent review |
| `verifyOperatingArrangements` | Exercises single operator, two-person business, partnership, restricted employees, external-review-supported and structured-team fixtures | Large-enterprise-only assumptions and unusable small-business projections |
| `verifyWorkflowConflictCoverage` | Checks payables, payroll, treasury, receivables, books/close, procurement/stock, assets, privileged administration, tax and cross-module flows | Module-local checks missing end-to-end conflicts |
| `verifyLookupBoundary` | Confirms zero management tabs or sensitive fields bind solely to `kind: lookup` | Leaking supplier bank details to picker-only clerks |
| `verifyPlaneIsolation` | Confirms zero cross-plane links or keys across `pre-auth`, `tenant`, and `catalog` | Catalog Admin bleeding into tenant UI or vice versa |
| `verifyDataScopeMasking` | Confirms ledger/report slots declare Full, Scoped (masked contra / summary), and Empty states | Out-of-balance journals under restricted `access_tier` |
| `verifyProvenance` | Recomputes SHA-256 digest and matches `registry.json` + `@ui-dsl-source` headers | Quiet UI-vs-DSL divergence |
| `scanBannedPatterns` | Scans output files for `#000000`, `em` font sizes, `window.confirm`/`alert`, inline `onclick=`/`onchange=`, missing `<label for>`, missing auth `autocomplete`, missing `prefers-reduced-motion` | Visual, CSP, and WCAG regressions |

---

## 9. Five Mandatory Release Gates (Pre-Retirement Sign-Off)

Before retiring any legacy `public/` screen under the Strangler Fig migration (`/v2/` → canonical route), each Canonical Screen must pass all five gates:

1. **Krug's 7-Point Trunk Test:** Passes Site ID, Active Context, Page Name, Primary Sections, Local Navigation, "You Are Here", and Global Search across Maker, Checker, Releaser, and Read-Only modes (stripped-nav subset on Auth Shell; Platform Catalog Admin badge + 7-tab subset on Catalog Console).
2. **Nielsen's 10 Usability Heuristics:** Zero unresolved severity-3 (major) or severity-4 (catastrophe) findings across all 16 Canonical Screens.
3. **WCAG 2.2 AA Conformance + Entry AAA Design Targets:** Zero critical/serious `axe-core` violations across desktop and narrow viewports on all 16 screens and utility surfaces, verified Light & Dark contrast (`>= 7:1` AAA primary, `>= 4.5:1` AA tertiary/amber), `>= 44x44 px` primary targets, `prefers-reduced-motion`, plus manual keyboard-only and 200% zoom walkthrough.
4. **3-User "Bite Your Tongue" DIY Usability Test:** 15–30 minute unguided task sessions across core golden paths (Personal/Household, Operational Clerk, Approver/Controller) with top friction fixed immediately. Include a single-operator owner, two-person/partnership principals, restricted operational employee and external reviewer; usability testing MUST NOT assume all entities can staff separate maker/checker/releaser roles.
5. **DSL Proof, Provenance, CSP & Combinatorial Fuzz Gate:** Clean pass of `tools/check-ui-dsl.js --verify-impl`, golden `<role>.ui` oracle checks, strict CSP hygiene, and `test/architecture/ux/ui-capability-fuzz.test.js` across all 5 combinatorial invariants.

---

## 10. Companion Engineering Baseline: Node.js Production Best Practices (AI-Generated Code Guardrails)

Because Entry.ERP's backend and satellite modules are AI-assisted, the UI DSL must sit atop disciplined Node.js production practices (benchmarked against `goldbergyoni/nodebestpractices`) enforced mechanically in CI:

1. **Runtime, Event Loop & Lifecycle Hygiene:**
   - Single centralized Express error middleware capturing all async rejections; zero swallowed `catch` blocks; never expose raw `err.stack` or internal `err.message` to clients.
   - Graceful shutdown (`SIGTERM` / `SIGINT`): stop accepting connections (`server.close()`), clear outbox `setInterval` timers, drain in-flight requests, and explicitly close every SQLite handle so WAL checkpoints flush cleanly.
   - Zero blocking `*Sync` I/O/crypto/zip calls inside HTTP request paths; bound all in-memory caches, rate-limit maps, and per-tenant DB registries with teardown on delete/reset.
2. **Architecture & Module Discipline:**
   - Strict 3-layer separation: thin Routes/Controllers (HTTP only) → pure Services/Domain (accounting invariants, SoD, zero `req`/`res`) → SQL Repositories.
   - Single fail-fast startup config loader exporting a frozen config object (no scattered `process.env.* || 'default'` fallbacks).
   - Structured JSON logging (e.g., `pino`) with request correlation IDs and automatic redaction of authorization, cookie, password, and API tokens; zero raw `console.log` in `src/`.
   - Pin Node.js LTS version in `package.json` (`engines`) and `.nvmrc`, with consistent ESM/CJS conventions across `src/` and `packages/`.
3. **Security & SQLite Integrity:**
   - Schema-validate and strip unknown fields on `req.body`, `req.params`, and `req.query` at every route boundary (eliminates mass-assignment bugs like client-writable `enforceSod` or base URL overrides).
   - HTTP baseline: `helmet` with strict CSP, explicit `express.json({ limit })`, strict CORS allowlists, auth/write rate limiting, and `httpOnly` / `SameSite` / `Secure` session cookies.
   - Path-traversal verification on resolved paths for `.zip` backup/restore and uploads; ban `child_process.exec` in favor of `execFile` with argument arrays.
   - Single shared SQLite opener enforcing `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000`; parameterized queries (allowlisted dynamic `ORDER BY`), integer minor units (cents) for all money, and `withTransaction` around every multi-statement write + outbox insert.
4. **Automated CI Enforcement:**
   - ESLint flat config with `eslint-plugin-n` and `eslint-plugin-security` banning `no-sync` in route paths, `no-process-exit` outside entrypoint, `no-console` in `src/`, and floating promises.
   - Concise Node.js + UI-DSL ruleset anchored in `AGENTS.md` and enforced by pre-commit hooks and CI (`npm run lint && npm run lint:ui-dsl && npm test`).

---

## 11. Implementation Roadmap & Tracked Action Items

1. **Close UX Spec & Plan Gaps (Tracked GitHub Issues):**
   - Implement global permission- and `access_tier`-scoped Search / Command Lookup (`Cmd+K` / `Ctrl+K`) in the v2 shell.
   - Implement the SoD operating-arrangement, natural-person independence, compensating-control, residual-risk and external-review contracts in §§5.3.1–5.3.8; reconcile runtime policy and test gaps through separately authorised implementation work.
   - Standardize operational UI states (loading `> 250 ms`/`CLS = 0`/lock-submit, toast vs. banner taxonomy, dirty-form guards, stale-409 banners).
   - Implement high-volume ergonomics (multi-select contextual Bulk-Action Bar with soft-SoD skip counts, `@media print` stylesheets + CSV/PDF export slot, unified keyboard shortcut map).
   - Sync `docs/specs/entry-ux-architecture-spec.md` and `devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md` on AAA/AA contrast split, segmented Queue Strip terminology, bounded resizable sidebar wording, and 16-screen / 12-module counts.
   - Run 3-user DIY usability sessions on the first 3 golden paths and complete the 16-screen Playwright keyboard/zoom/a11y matrix before retiring legacy `public/` routes.
2. **Stand Up the Design-Time DAG-First Projection DSL:**
   - Create `devdocs/ui-dsl/` (`SPEC.md`, `RULES.md`, `schema/`, `templates/`, `registry.json`) and `tools/export-dag.js`, `tools/project-role-ui.js`, `tools/check-ui-dsl.js`.
   - Author the first two canonical specs (`01-auth-shell.ui.dsl` and `05-payables.ui.dsl`), generate golden `<role>.ui` projections across all QA Persona Deck boundary shapes, and wire `npm run lint:ui-dsl` into CI and `AGENTS.md`.
   - Roll specs across the remaining 14 Canonical Screens and bind golden `<role>.ui` projections as assertions in Playwright and `ui-capability-fuzz.test.js`.
3. **Harden Node.js Production Baseline:**
   - Execute the Node.js best-practices audit issue across `src/`, `packages/`, and `apps/*` (centralized error handling, graceful shutdown, boundary schema validation, shared SQLite opener, `pino` structured logging, ESLint Node/security plugins).

---

## 12. Change History

| Date | Revision | Summary |
| :--- | :--- | :--- |
| `2026-12-28` | `2.0.0` | Initial normative import of Entry UX/UI Architecture & Design-Time DAG-First Projection DSL Specification (`dsl: 2.0.0`) and visual PDF guide. |
| `2026-12-29` | `2.0.1` | **SoD operating-arrangement and compensating-control expansion:** Clarified that governance policy is distinct from organisation size and operating capacity; added natural-person independence, responsibility catalogue, external reviewer contract, conflict dispositions (`PREVENTED`, `MITIGATED`, `ACCEPTED`, `UNCONTROLLED`), compensating-control requirements, small-organisation operating patterns, workflow-specific conflict baselines, UX/reporting semantics, five worked examples (§7.3), and 17-function verification requirements (§8.4). Normative specification change only; runtime enforcement and database changes are not included. Related tracking: [#1050](https://github.com/chrissherlock/entry/issues/1050) and parent programme [#1046](https://github.com/chrissherlock/entry/issues/1046). |
| `2026-12-29` | `2.0.2` | Reformatted specification to the canonical `docs/specs/` metadata table and Markdown standard; cleaned up Google Docs export escapes, literal `\n` artifact, and aligned §7.2 C `SINGLE_OWNER` snippet with §5.3.4 / §5.3.8. |
| `2026-12-31` | `2.0.4` | Reconciled the live Permission DAG and Resource Subroles counts (96 capabilities, 30 resource groups, 157 subroles) and documented Stock-only reversal and outbox recovery authority in the canonical catalogue. |
| `2026-12-31` | `2.1.0` | **Adopted Option 2 — Server-Side Workbench Projection & Configurable `access_tier` Contract ([ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)):** Updated specification status; added §5.6 specifying configurable role/user `access_tier` (`general`, `payroll`, `banking`, `executive`), operating-arrangement hard-caps, and 4-channel fail-closed server enforcement; updated §6.1 to adopt backend-driven workbench projection from canonical Module Workflow Specs with named escape-hatch slots for bespoke accounting tools and shared CI verification. Architecture decision accepted; implementation staged. |
| `2026-12-31` | `2.1.1` | Added explicit ill-advised `SOD_DISABLED` governance mode with forensic audit rationale (`erp.governance.sod_disabled`): exists specifically so an administrator who deliberately turns off SoD is permanently flagged in audit logs and diagnostics, distinct from a genuine sole operator under `SINGLE_OWNER` mode. Admin Duty isolation (`ADR-0005`) remains strictly enforced. |
| `2027-01-01` | `2.1.2` | Reconciled Permission DAG and Resource Subroles counts after #1108 (111 capabilities, 35 resource groups, 177 subroles) and documented dedicated Books outbox release subroles for Assets, Investments, Projects, Payables and Receivables. |


## Stock movement permission dependencies and UI projection

- `stock:movement:void` requires `stock:movement:read` and `stock:item:read`; the corresponding movement and item lookup prerequisites are included in the resolved closure. It projects `stock.action.reverse_movement` and is represented by `stock:movement:reverser`.
- `stock:outbox:read` requires `stock:outbox:lookup` and is represented by `stock:outbox:viewer` for API-only outbox inspection.
- `stock:outbox:release` requires `stock:outbox:read` and is represented by `stock:outbox:releaser` for API-only delivery recovery; no workbench recovery control is currently exposed.

Neither dependency path crosses into Books. The Stock UI reads the effective `/api/v1/me/capabilities` response to project controls; the Stock API independently enforces the matching subrole. A hidden button is never the security boundary. Books remains the receiver-side authority for verifying and posting the compensating journal.
