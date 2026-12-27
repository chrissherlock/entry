# Specification: Entry UX Architecture, Permission-Composed Workbenches & Wave 4 Quality Standards

- **Status:** Draft (Normative Target Architecture)
- **Date:** 2026-12-22
- **Related Plan:** [Entry UX Consolidation & Usability Plan](../../devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md)
- **Extends:** [ADR-0004: Single-Origin Entry.ERP Shell](../adr/0004-entry-erp-shell-and-app-extraction.md), [ADR-0005: Per-ERP Identity DB & Three-Tier SoD](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0009: Separate Entity/Book Context from UI Profile](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012: Per-Module RBAC & Cross-Module SoD](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0014: Correlated Request Tracing](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0021: Catalog Database Inventory & Read API](../adr/0021-catalog-database-inventory-and-read-api.md), [ADR-0022: Durable Catalog Security Audit Events](../adr/0022-durable-catalog-security-audit-events.md)
- **Companion Specs:** [accessibility-audit.md](accessibility-audit.md), [csp-policy.md](csp-policy.md), [discovery-onboarding-wizard-ui.md](discovery-onboarding-wizard-ui.md), [operations-ux-ia.md](operations-ux-ia.md) (legacy interim Operations tab until retired), [system-ui-and-entity-conversion.md](system-ui-and-entity-conversion.md)
- **Hierarchy Level:** Level 4 — Cross-Cutting UI & Interaction Specification ([devdocs/README.md](../../devdocs/README.md))

---

## 1. Purpose & Core Principles

This specification defines the normative UI architecture, permission-composition contracts, visual/interaction standards, and release gates for Entry's **16 Canonical Screens**: **1 Unauthenticated Auth Shell** (Tenant Sign In, Catalog Admin Sign In / Mandatory Password Reset, Session Expired, First-Time Setup / Password Reset), **14 Tenant Authenticated Screens** (Home Workbench, **12 Module Workbenches** — `Entry.Books` plus all 11 operational modules — and Tenant Settings / IAM), and **1 Platform Catalog Administration Console** (`systems.html`, strictly isolated on the infrastructure plane per ADR-0005 / ADR-0021), together with Entry's shared-token platform utility surfaces.

### 1.1 "Even Over" Tie-Breaker Principles
When design trade-offs collide, resolve them in this strict order:
1. **Financial safety** even over click count.
2. **Clarity** even over aesthetics or minimalism.
3. **Explicitness** even over cleverness or hidden gestures.
4. **Daily operator speed** even over one-time onboarding decoration.

### 1.2 Architectural Guardrails
- **One financial authority:** `Entry.Books` remains the authoritative general ledger; UX consolidation never weakens double-entry precision, control-account ownership, or server-side authorization.
- **Permission-composed, not persona-hardcoded:** Navigation, action bars, tabs, and queue strips derive solely from server-resolved capabilities (`GET /api/v1/me/capabilities`), never hardcoded role names in frontend code.
- **No unwired chrome:** Never render tabs, uploaders, or actions whose backend contract is unimplemented.
- **Progressive disclosure over permanent simplification:** `Personal View` (`SIMPLIFIED_PERSONAL`) and `Business View` (`FULL_ACCOUNTING`) change terminology and default depth only, never permissions or posted accounting truth (ADR-0009).
- **Strict CSP & XSS hygiene:** All shell, workbench, auth, and utility views must comply with [csp-policy.md](csp-policy.md) — external ES modules only (`type="module"`), zero inline event handlers (`onclick`, `onchange`), zero unsafe `innerHTML` with unescaped user/ledger data, and explicit HTML escaping.
- **No accessibility regression:** Every new or migrated screen must meet WCAG 2.2 Level AA baseline conformance **while preserving** Entry's existing Level AAA design targets (`>= 7:1` Light and Dark theme contrast, `>= 44×44 px` primary interactive hit targets, skip links, and `prefers-reduced-motion` support) documented in [accessibility-audit.md](accessibility-audit.md).

---

## 2. Canonical 16-Screen Architecture, Application Shells & Platform Surfaces

### 2.0 Canonical Screen & Platform Surface Inventory
| Category | Canonical Screens / Surfaces | Security Plane & Primary Route / Mount |
| :--- | :--- | :--- |
| **Unauthenticated (1)** | **Auth Shell** (Tenant Sign In, Catalog Admin Sign In / Mandatory Catalog Password Reset, Session Expired, First-Time Setup / Password Reset) | Pre-auth · `/` (pre-auth), `/login`, `/systems.html` (Catalog auth gate) |
| **Tenant Authenticated Core (2)** | **Home Workbench**; **Tenant Settings / IAM & Tenant Diagnostics** (`My Preferences`, `Organisation`, `People & Access`, `Accounting Configuration`, Tenant Outbox Dead-Letter & Tenant Request Traces) | Tenant plane (`erp.db`) · `/erp`, `/settings.html`, `/request-traces.html` (tenant-scoped) |
| **Tenant Module Workbenches (12)** | **1.** `Entry.Books` (Core GL, Everyday Transactions, Banking, Reports, Period Close) · **2.** `Entry.Treasury` · **3.** `Entry.Payables` · **4.** `Entry.Receivables` · **5.** `Entry.Stock` · **6.** `Entry.Pay` (Payroll) · **7.** `Entry.Assets` · **8.** `Entry.Lease` (Commercial `/leasing/` & Personal Novated `/leases/`) · **9.** `Entry.Loan` · **10.** `Entry.Tax` · **11.** `Entry.Projects` · **12.** `Entry.Investments` | Tenant plane (`books.db` + module DBs) · `/`, `/treasury/`, `/payables/`, `/receivables/`, `/stock/`, `/payroll/`, `/assets/`, `/leasing/` & `/leases/`, `/loans/`, `/tax/`, `/projects/`, `/investments/` |
| **Platform Infrastructure Plane (1)** | **Catalog Administration Console** (7 tabs: ERP Systems & Backup/Restore, Catalog Security Audit, Database Inventory & Read-Only API Credentials, Pipelines & Signed Releases, Catalog Administrators, Global Defaults, Platform Diagnostics) | Catalog plane (`catalog.db`, ADR-0005 / ADR-0021 / ADR-0022) · `/systems.html`, `/new-system.html`, `/request-traces.html` (platform scope) |
| **Platform Utility & Learning Surfaces** | **Discovery & Onboarding Wizard** (`onboarding.html`, `life-check.html` — see [discovery-onboarding-wizard-ui.md](discovery-onboarding-wizard-ui.md)); **Interactive Tutorials & User Manual** (`tutorials.html`, `tutorial-shell.html`, `/manual/`) | Mounted on the exact same `packages/shared-ui/` CSS tokens, Light/Dark contrast contract, and accessibility standards so no utility view drifts into an orphan style. |

### 2.1 Tenant Authenticated Application Shell
Every tenant authenticated canonical screen (Home Workbench, 12 Module Workbenches, and Tenant Settings / IAM) mounts the same shared shell from `packages/shared-ui/`:

1. **Slim Top Context Bar (max 4 regions):**
   - `Entry` brand mark (navigates to Home Workbench).
   - **Active System Context:** Entity/book name, functional currency, and Environment badge (with a full-width amber warning strip outside Production).
   - **Workspace View Indicator:** `Personal View` or `Business View` (clarifying presentation-only scope).
   - **User Menu Popover:** Secondary controls (`My Preferences`, `Theme` [Light / Dark], `Timezone`, `Interactive Tutorials`, `User Manual`, `Settings`, `Sign Out`).
2. **Persistent Left Sidebar (fixed pixel width):**
   - Replaces the flat card-grid launcher everywhere.
   - Grouped by work area (`Money / Planning / Accounting` in Personal view; `Finance / Operations / People / Accounting` in Business view), with tenant `Settings` and tenant `Diagnostics` (Outbox Dead-Letter & tenant-scoped request traces) anchored at the bottom. Never mounts Catalog Administration links inside a tenant sidebar (ADR-0005 / ADR-0021).
   - Sidebar order is fixed for spatial memory — never dynamically reordered by usage frequency.

### 2.2 Unauthenticated / Auth Shell (Sign In, Session Expired, First-Time Setup / Password Reset)
The logon and pre-authentication flows are a first-class Canonical Screen built on the same `packages/shared-ui/` CSS tokens and form primitives so the "one Entry experience" promise holds from the first second:

1. **Centered `max-width` Card on the Shared Canvas:**
   - Render a single-column card with a fixed `max-width` of **`400–440 px`** centered on the shared cool HSL neutral canvas (no fluid 12-column grid stretching). The card only shrinks when the viewport is narrower than its max-width.
2. **Stripped Navigation (Zero Distraction Chrome):**
   - Omit the persistent left sidebar and authenticated top-bar chrome completely, leaving only the `Entry` brand mark, the focused auth form, and clear recovery actions.
3. **Pre-Auth Environment Awareness:**
   - Render the full-width `Testing` / `Development` amber warning strip across the top of the unauthenticated viewport whenever the instance is non-production, preventing users from accidentally typing production credentials into a test instance (or vice versa).
4. **Form, Password-Manager & Error Hygiene:**
   - Use persistent left-aligned top labels (`<label for>`) above every input — never placeholder-only labels.
   - Set standard browser/password-manager attributes (`autocomplete="username"`, `autocomplete="current-password"` on Sign In, and `autocomplete="new-password"` on First-Time Setup / Password Reset).
   - Provide an accessible password visibility toggle (`<button type="button">` with clear `aria-label` / `aria-pressed` state).
   - Support full keyboard navigation and `Enter`-key form submission.
   - Preserve the entered username after a failed login attempt and present a calm, plain-English inline error banner (`role="alert"` / `aria-live="assertive"`) rather than raw `401` / HTTP error responses.
5. **Covered States:**
   - **Sign In** (including explicit Operational vs. Admin Duty selection where enabled, in plain language),
   - **Session Expired** (calm re-authentication notice preserving the safe return-to path),
   - **First-Time Setup / Password Reset** (same centered card, password rules shown upfront, clear recovery path).

### 2.3 Platform Catalog Administration Console (`ADR-0005`, `ADR-0021`, `ADR-0022`)
Catalog Administration (`public/systems.html`, backed by `catalog.db`) is a dedicated **Platform Infrastructure Canonical Screen** strictly separated from tenant ERP sessions, tenant Admin Duty, and tenant `Settings / IAM`:

1. **Distinct Platform Context Bar (Visual Plane Separation):**
   - Uses the shared `packages/shared-ui/` visual tokens, Light/Dark `>= 7:1` contrast contract, and accessibility standards, **without** a tenant entity/currency selector or Personal-vs-Business toggle — displaying an explicit **`Platform Catalog Admin`** badge so operators never mistake cross-system infrastructure actions for a single tenant's books.
   - Never grants or displays tenant ledger contents, journals, or operational records.
2. **Authoritative 7-Tab Workspace:**
   - **ERP Systems:** Linked module database groups (Active/Archived filter, create/clone/archive/delete, module DB provisioning, tutorial reset, `.zip` backup & restore).
   - **Catalog Security Audit (`ADR-0022`):** Searchable, cursor-paginated immutable hash-chained event stream with **Verify Integrity** and **Export NDJSON**.
   - **Database Inventory & Read-Only API Credentials (`ADR-0021`):** Cross-system Books/Governance/Module DB status (enabled vs. provisioned, size; zero filesystem path leakage) plus `catinv_<id>_<secret>` (`catalog.systems.read`) credential create/copy/revoke controls.
   - **Pipelines & Signed Releases:** Linked `DEV → TEST → PROD` pipelines, signed release packaging, promotion history, and pre-promotion backups.
   - **Catalog Administrators:** Create/manage Catalog Admin accounts, mandatory first-login password reset (using the Auth Shell card pattern), and self-service password rotation.
   - **Global Defaults:** Platform-wide defaults for newly provisioned bookkeeping systems.
   - **Platform Diagnostics:** Module health, diagnostics bundle export, debug settings, Version & Compatibility Matrix, and cross-system request tracing (`request-traces.html`).
3. **Catalog Security & Safety UX Contracts:**
   - **One-Time Secret Reveal:** Newly minted `catinv_...` credentials are displayed once with an explicit Copy action and clear warning that the raw token cannot be retrieved again; list views show metadata/expiry/last-used only.
   - **Destructive & Cross-System Confirmation:** System archive/delete, `.zip` restore, tutorial reset, token revocation, and `DEV → TEST → PROD` release promotions use structured Review-Before-Commit confirmation dialogs (never raw `window.confirm()`, never solid-red in-page triggers).
   - **Strict Auth Boundary:** Server enforces Catalog Admin session (or `catalog.systems.read` bearer strictly on `GET /api/v1/catalog/database-inventory`); tenant sessions and `ent_...` tokens are denied and audited.

### 2.4 The 4-Slot Module Workbench Contract
Every Module Workbench is assembled from four predictable, self-collapsing slots:

| Slot | Purpose | Self-Collapsing Rule |
| :--- | :--- | :--- |
| **1. Top Action Bar** | 1–3 high-frequency primary verbs (`+ New Bill`, `Draft Payment Batch`). Infrequent actions move to `More` or `Settings`. | Collapses completely when the caller holds zero create/mutate capabilities in the module. |
| **2. Status & Queue Strip** | Clickable operational queue counters (*Drafts*, *Awaiting Approval*, *Overdue*) acting as instant list filters. | Renders only queues backed by capabilities the caller holds. |
| **3. Domain Tabs** | Core operational surfaces of the module (`Bills`, `Payment Batches`, `Suppliers`). | Shell lands dynamically on the first permitted tab; tabs lacking `:read` are omitted (`*:lookup` alone does not expose management tabs). |
| **4. In-Place Detail / Review-Before-Commit Drawer** | Slide-over panel for record inspection, editing, inline control evidence, and consequential previews. | Replaces `window.confirm()` on consequential actions with affected records, totals, reversibility, and the exact **Resulting Entry.Books Journal (Dr / Cr)**. |

### 2.5 Unified 5-Category Business Status Taxonomy
Operational workbenches must not expose raw outbox plumbing (`Sync Outbox to Entry.Books`) to everyday operators. All operational posting states map to five consistent semantic pills (rendered with flipped contrast — dark saturated text on light tinted backgrounds in Light theme and crisp high-contrast tint pairs in Dark theme — meeting Entry's `>= 7:1` AAA contrast target and never below `4.5:1`, always paired with an icon/label):
1. `Saved (Draft)`
2. `Awaiting Approval`
3. `Approved · Posting Delayed`
4. `Approved · Posted to Books`
5. `Failed` (technical retry, dead-letter inspection, and correlated request tracing [`request-traces.html`] live strictly under `Administration → Diagnostics`).

---

## 3. Permission Graph & UI Aggregation Contracts

### 3.1 Graph Model ($G_{dep}$ and $G_{sod}$)
- Permissions are modeled as two overlaid graphs over canonical `module:resource:action` nodes:
  - **Prerequisite DAG ($G_{dep}$):** Directed dependency edges (including structural entailment and resource foreign-key `:lookup` dependencies).
  - **Undirected SoD Conflict Graph ($G_{sod}$):** Mutual-exclusion constraints derived from `controlRole` tags (`maker`, `checker`, `releaser`, `custodian`, `observer`) and explicit toxic-pair rules.
- A role is valid if and only if its permission set is **downward-closed in $G_{dep}$** and an **independent set in $G_{sod}$** after transitive closure (under `governanceMode = 'DUAL_DUTY_MAKER_CHECKER'`).
- **Lookup vs. Management Read:** `*:lookup` grants dropdown/reference resolution (`GET /api/v1/.../lookup`) without exposing full management tabs or sensitive fields (e.g., supplier bank details).
- **Controls-Driven UX & Governance Mode Contract:**
  - **Under `governanceMode = 'DUAL_DUTY_MAKER_CHECKER'` (multi-user business entities):**
    - Makers see handoff verbs (`Submit for Approval`) rather than disabled `Approve` buttons.
    - Checkers/Releasers see inline control evidence pinned at the top of the Detail Drawer (3-way match, delegated limit, recent bank-detail changes) with left accent borders.
    - Record-level ("soft") SoD replaces `Approve` on self-authored records with a calm inline explanation and a one-click `Request Review` action.
  - **Under `governanceMode = 'SINGLE_OWNER'` (Personal Finances, Sole Traders & Micro-Businesses):**
    - Overlapping Maker/Checker/Releaser capabilities are permitted without hard UI blocks; SoD notices render as calm, non-blocking `INFORMATIONAL` badges in Settings/IAM rather than blocking daily workbenches.
    - The solo owner sees direct single-step save/post actions (still protected by the Review-Before-Commit preview drawer on consequential accounting actions) without forced self-review loops, while self-approved actions remain durably logged in the audit trail for external accountants or tax agents.
    - Service Principals in multi-user entities remain strictly bound by $G_{sod}$ regardless of UI profile.

### 3.2 UI-Shaped Read Endpoints
| Endpoint | Auth | Contract |
| :--- | :--- | :--- |
| `GET /api/v1/me/capabilities` | Authenticated | Returns resolved module grants, effective `module:resource:action` set, `controlRole` tags, `access_tier` visibility flags, entity `governanceMode`, and active UI profile so the shell and workbenches compose deterministically with zero speculative `403`s. |
| `GET /api/v1/workbench/summary` | Authenticated | Returns permission-filtered headline KPI metrics (3–4 cells), rolled-up *Needs Attention* queue items across permitted modules, and workspace status summaries for the Home Workbench. |
| `GET /api/v1/erp/permission-tree` | Admin Duty | Projects a selected user's Module → Resource → Capability tree (`direct` vs. auto-included prerequisites, UI surfaces unlocked, and inline SoD conflicts) plus caller `canViewFullDag` (`settings:dag:read`). |
| `POST /api/v1/erp/permission-tree/preview` | Admin Duty | Live pre-save "What-If" preview of direct permissions, auto-included dropdown lookups, and SoD warnings inside the Roles & Grants editor. |
| `GET /api/v1/erp/system-blueprint` | Admin Duty + `settings:dag:read` | Unfiltered 12-workspace + IAM blueprint powering the Role Access Matrix, clickable Permission → Screen World Map, Screen/Form Inspector, and 12-Module Architecture Map. |
| `POST /api/v1/<module>/.../preview` | Module permission | Dry-run preview returning affected records, totals, reversibility, and the exact resulting `Entry.Books` journal lines (`Dr / Cr`) for the Review-Before-Commit drawer. |

### 3.3 Orthogonal Account Data Scoping (`access_tier`)
Account visibility stays outside feature RBAC (`permissions.js`) to avoid combinatorial explosion:
- Accounts carry an orthogonal `access_tier` (`general`, `payroll`, `banking`, `executive`).
- Payroll posts aggregated summary journals via a `Payroll Clearing` account.
- Cross-tier journals render **masked contra lines** for restricted viewers so displayed debits always equal credits without leaking restricted account names/balances.
- Statutory whole-entity reports either require full CoA visibility or roll restricted tiers into an anonymized summary line.

---

## 4. Visual, Interaction & Accessibility Standards (Wave 4)

### 4.1 Layout, Spacing, Type & Color Tokens
- **Layout & Shell Ergonomics:** `Entry.ERP` branded slim top bar with a **collapsible left sidebar toggle** (`⌘\` / `Ctrl+\`, persisted in `entry.v2.sidebarCollapsed`), resizable sidebar handle (`entry.v2.sidebarWidth`), top-bar **`?` Help** button linking directly to `/manual/index.html`, and fluid Workbench main pane; `max-width`-constrained forms (`320–500 px`), drawers, and dialogs; two-column Settings layout (left label/description + constrained right controls).
- **Spacing scale (non-linear, 16 px base):** `4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640, 768 px`.
- **Type scale:** Fixed `px`/`rem` scale (never `em` for font size); two core weights (`400`/`500` normal, `600`/`700` bold/semibold); prose constrained to `45–75` characters per line; tabular numerals right-aligned on currency/numeric columns.
- **Color scales & theme parity (Light & Dark):** Upfront HSL neutral and semantic scales (`100–900`) defined for **both Light and Dark themes**; no pure `#000000` text; flipped status badge contrast preserving Entry's `>= 7:1` AAA contrast target ([accessibility-audit.md](accessibility-audit.md)) across Light and Dark modes; color never used as the sole indicator of meaning.
- **Minimal-Pill Discipline (Use Pills Absolutely Sparingly):** Rounded pills/badges MUST be used **absolutely sparingly** — reserved only for high-signal lifecycle statuses (e.g., `Posted`, `Overdue`, `Blocking`) or compact environment markers (`PROD`). **Never** use pills for navigation tabs (use sleek underline tabs), filter switchers (use compact dropdowns or clean segmented bars), or dense matrix/table cells (use structured full-bleed grid tiles or plain tabular text instead).
- **Functional Summary / KPI Cards (Purpose & Careful Enrichment):** Summary cards exist for **orientation and immediate action** — helping the operator answer *"what is my current position and where do I need to go next?"* in under 3 seconds. A bare label + single number adds little value and MUST NOT be shipped as decorative chrome. Keep every workbench to **2–3 high-signal cards on one row** and **carefully enrich** each card with:
  1. A subtle, domain-relevant **inline SVG icon** (with warning tint only when an exception or overdue state actually exists).
  2. One concise line of **grounding context** (e.g., account/bill/supplier counts, variance status, or GL tie-out note).
  3. One **functional drill-down link** (e.g., `Chart of Accounts →`, `POs & Receipts →`, `View Ledger →`) that jumps straight to the relevant tab or ledger.
  *Careful enrichment constraint:* never overload cards with multi-row tables, sparkline clutter, redundant metrics (`Total Records`), or pills — every extra element must directly serve orientation or navigation.

### 4.2 Interaction Ergonomics, Motion & Forms
- **Keyboard-only, motion & deep-linked state:** Full `Tab`/`Shift-Tab`, arrow, `Escape`, and focus-restoration support across every table, tab strip, modal, and drawer; primary interactive hit targets `>= 44×44 px` (AAA design target; never below `24×24 px`); honor `prefers-reduced-motion` across all CSS transitions and programmatic smooth-scrolling; active entity, tab, filters, sort order, and open drawer ID encoded in the URL.
- **Form safety:** Persistent left-aligned labels above inputs; five explicit field states (Default, Focus, Filled/Read-Only/Disabled, Error, Validated); forgiving input normalization; preserve user input on error; **never pre-fill financially risky defaults** (e.g., fixed-asset disposal proceeds, tax overrides, payment-release bank accounts).
- **Destructive-action hierarchy:** In-page destructive triggers use secondary/tertiary styling; bold solid red styling is reserved strictly for the final confirmation button inside the Review-Before-Commit drawer/dialog, with `Cancel` as the safe default.

---

## 5. Strangler Fig Migration, Legacy Retirement Map & Wave 4 Release Gates

Legacy screens in `public/` (including the interim `Entry.Books → Operations` tab redesign documented in [operations-ux-ia.md](operations-ux-ia.md)) are replaced incrementally behind a parallel `/v2/` route with a **"Try New Workspace"** toggle talking to the same `/api/v1` APIs, and retired (redirected and deleted) once their replacement Workbench passes all **five release gates**:

### 5.1 Legacy-to-Canonical 16-Screen Retirement Map
| Legacy Surface (`public/` / interim) | Canonical Replacement Screen | Retirement Action (After Passing All 5 Gates) |
| :--- | :--- | :--- |
| Pre-auth sign-in / setup panel in `public/index.html` & Catalog reset in `public/systems.html` | **#1 Unauthenticated Auth Shell** (`packages/shared-ui/auth-shell.js`) | Replace inline auth markup with shared Auth Shell component |
| Flat card-grid launcher in `apps/shell/public/portal.html` (`/erp`) | **#2 Home Workbench** (`/v2/` → `/erp`) | Promote Home Workbench to `/erp` and remove card-grid launcher |
| `public/index.html` Core GL, Everyday Transactions, Banking, Reports, Period Close | **#3 `Entry.Books` Workbench** (`/v2/books/` → `/`) | Promote `/v2/books/` to `/` and remove legacy monolithic tab markup |
| `Entry.Books → Operations` legacy tabs (`#open-assets-btn`, `#open-enterprise-btn`, `#open-tax-btn`, `#open-loan-audit-btn`, `#open-novated-leases-btn`, legacy AP/AR tabs) | **#4–#14 Operational Module Workbenches** (`apps/treasury/`, `apps/payables/`, `apps/receivables/`, `apps/stock/`, `apps/payroll/`, `apps/assets/`, `apps/leasing/` & `apps/leases/`, `apps/loans/`, `apps/tax/`, `apps/projects/`, `apps/investments/`) | Freeze new features in `Entry.Books → Operations`; redirect and delete legacy tabs; mark `operations-ux-ia.md` Superseded |
| `public/settings.html` monolithic settings screen & `/request-traces.html` | **#15 Tenant Settings / IAM & Tenant Diagnostics** (`My Preferences`, `Organisation`, `People & Access`, `Accounting Configuration`, `Tenant Diagnostics`) | Split into 5 structured panels: People & Access embeds the plain-English ARIA Permission & SoD Tree, Dependency Chart (Overview, Action-Level Drill-Down & Full System DAG), Screen Map, HTML/PDF Access Reports, and live Roles & Grants What-If Preview; Tenant Diagnostics embeds native v2 **Module Health**, **System Overview & Blueprint** (Role Access Matrix + clickable Permission → Screen World Map), **Request Traces**, and **Audit Trail** |
| `public/systems.html` (Catalog Admin Console) | **#16 Platform Catalog Administration Console** (`systems.html`, `catalog.db`) | Align onto shared `packages/shared-ui/` tokens & Review-Before-Commit confirmations while preserving strict ADR-0005/0021/0022 plane isolation |

### 5.2 Five Mandatory Wave 4 Release Gates

1. **Krug's 7-Point Trunk Test:** Every tenant authenticated Canonical Screen passes Site ID, Active Context, Page Name, Primary Sections, Local Navigation, "You Are Here", and Search checks across Maker, Checker, Releaser, and Read-Only modes; the Unauthenticated Auth Shell passes the stripped-navigation subset (Site ID, Environment Context, Page Name); and the Platform Catalog Administration Console passes with an explicit `Platform Catalog Admin` context badge and 7-tab local navigation.
2. **Nielsen's 10 Usability Heuristics:** Zero unresolved severity-3 (major) or severity-4 (catastrophe) findings across all 16 Canonical Screens (Auth Shell + 14 Tenant Authenticated Screens + Platform Catalog Administration Console).
3. **WCAG 2.2 AA Conformance + Entry AAA Targets (POUR):** Zero critical/serious automated accessibility violations (e.g., axe-core in Playwright) across desktop and narrow viewports on all 16 Canonical Screens and utility surfaces, preserving `>= 7:1` Light & Dark theme contrast, `>= 44×44 px` primary targets, and `prefers-reduced-motion` ([accessibility-audit.md](accessibility-audit.md)), plus a manual keyboard-only walkthrough (tab order, password toggle, focus trap/restoration, `Escape`, visible focus rings, `aria-live` status updates).
4. **3-User DIY Usability Test:** Task-based 15–30 minute walkthroughs across representative roles (Personal/Household, Operational Clerk, Approver/Controller) with top friction resolved before retirement.
5. **Visual, Token, CSP & Combinatorial Invariant Gate:** Zero off-scale spacing/hex tokens, zero `em` font sizing, zero `#000000` text, zero unwired chrome, strict CSP compliance (external ES modules, zero inline handlers), and full pass of the combinatorial UI capability fuzz suite (`test/ui-capability-fuzz.test.js`) across all valid per-module permission states.
