# Cross-Cutting Specification: Entry.ERP UX Architecture, Permission-Composed Workbenches & Wave 4 Quality Standards

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 — Cross-Cutting UI & Interaction Specification ([`devdocs/README.md`](../../devdocs/README.md)) |
| **Spec Standard** | [Module Specification Standard](module-specification-standard.md) |
| **Canonical Scope** | 16 Canonical Screens (1 Unauthenticated Auth Shell · 14 Tenant Authenticated Screens · 1 Platform Catalog Administration Console) + Shared-Token Utility Surfaces |
| **Layer / Category** | Cross-Cutting Presentation & Capability Composition Layer (`v2.0 Daintree`) |
| **Codebase Paths** | Shared UI [`packages/shared-ui/`](../../packages/shared-ui/) · v2 Shell [`apps/shell/public/v2/`](../../apps/shell/public/v2/) · Auth & Graph [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js) · Legacy Surfaces [`public/`](../../public/) |
| **Database File** | No dedicated ledger DB — projects IAM/preferences from `erp.db` (Tenant plane) and `catalog.db` (Platform plane), plus non-sensitive `localStorage` shell ergonomics |
| **Governing ADRs** | [ADR-0004](../adr/0004-entry-erp-shell-and-app-extraction.md), [ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0009](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0014](../adr/0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0021](../adr/0021-catalog-database-inventory-and-read-api.md), [ADR-0022](../adr/0022-durable-catalog-security-audit-events.md), [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md), [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md) |
| **Companion Specs** | [accessibility-audit.md](accessibility-audit.md), [csp-policy.md](csp-policy.md), [discovery-onboarding-wizard-ui.md](discovery-onboarding-wizard-ui.md), [operations-ux-ia.md](operations-ux-ia.md) (legacy interim until retired), [resource-subroles-catalog.md](resource-subroles-catalog.md), [system-ui-and-entity-conversion.md](system-ui-and-entity-conversion.md), [permission-graph-and-capabilities.md](../guides/permission-graph-and-capabilities.md) |
| **Provenance Sources** | [Entry UX Consolidation & Usability Plan](../../devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md) · [Dual UI Business & Personal ERP Plan](../../devdocs/plans/completed/2026-12-10-dual_ui_business_and_personal_erp_plan.md) · `git log` commits `33b3fa7b` through `5729ed33` |
| **Last Source Audit** | `2026-12-27` against `main` (`5729ed33`) |

---

## 1. Domain Primer, Architecture Overview, Scope & Where It Fits in Entry.ERP

> **Plain-English Primer for Developers New to ERP UX & Internal Controls:**
> An Enterprise Resource Planning (ERP) application is not a single-user consumer app — it is a financial system of record where mistakes can misstate tax returns, duplicate supplier payments, or leak payroll salaries. In Entry.ERP, the user interface is **permission-composed**: instead of showing every user the same buttons and letting the backend throw `403 Forbidden` errors when they click something unauthorized, the server computes the user's exact capabilities once on sign-in and the UI shell assembles only the screens, tabs, summary cards, and action buttons that user is legitimately permitted to use.

### 1.1 Overview & Role in the Overall App
This specification defines the normative UI architecture, permission-composition contracts, visual/interaction standards, and release gates for **Entry.ERP's 16 Canonical Screens**:
1. **1 Unauthenticated Auth Shell** — Tenant Sign In, Session Expired, and Tenant First-Time Setup / Password Reset. Catalog Administrator authentication is served only by the dedicated platform-administration endpoint (ADR-0039).
2. **14 Tenant Authenticated Screens** — Home Workbench, **12 Module Workbenches** (`Entry.Books` plus all 11 operational modules: `Entry.Treasury`, `Entry.Payables`, `Entry.Receivables`, `Entry.Stock`, `Entry.Pay`, `Entry.Assets`, `Entry.Lease`, `Entry.Loan`, `Entry.Tax`, `Entry.Projects`, `Entry.Investments`), and Tenant Settings / IAM & Tenant Diagnostics.
3. **1 Platform Catalog Administration Console** (`/platform-admin` and `systems.html`, strictly isolated on the infrastructure plane and dedicated host/origin per ADR-0005 / ADR-0021 / ADR-0022 / ADR-0039).
4. **Shared-Token Platform Utility & Learning Surfaces** — Discovery & Onboarding Wizard (`onboarding.html`, `life-check.html`) and Interactive Tutorials & User Manual (`tutorials.html`, `tutorial-shell.html`, `/manual/`).

### 1.2 "Even Over" Tie-Breaker Principles
When design or engineering trade-offs collide, resolve them in this strict priority order:
1. **Financial safety** even over click count.
2. **Clarity** even over aesthetics or minimalism.
3. **Explicitness** even over cleverness or hidden gestures.
4. **Daily operator speed** even over one-time onboarding decoration.

### 1.3 Architectural Guardrails
- **One financial authority:** `Entry.Books` remains the authoritative general ledger; UX consolidation never weakens double-entry precision, control-account ownership, or server-side authorization.
- **Permission-composed, not persona-hardcoded:** Navigation, action bars, tabs, and queue strips derive solely from server-resolved capabilities (`GET /api/v1/me/capabilities`), never hardcoded role names in frontend code.
- **No unwired chrome:** Never render tabs, uploaders, or actions whose backend contract is unimplemented.
- **Progressive disclosure over permanent simplification:** `Personal View` (`SIMPLIFIED_PERSONAL`) and `Business View` (`FULL_ACCOUNTING`) change terminology and default depth only, never permissions or posted accounting truth (ADR-0009).
- **Strict CSP & XSS hygiene:** All shell, workbench, auth, and utility views must comply with [csp-policy.md](csp-policy.md) — external ES modules only (`type="module"`), zero inline event handlers (`onclick`, `onchange`), zero unsafe `innerHTML` with unescaped user/ledger data, and explicit HTML escaping.
- **No accessibility regression:** Every new or migrated screen must meet WCAG 2.2 Level AA baseline conformance **while preserving** Entry's existing Level AAA design targets (`>= 7:1` Light and Dark theme contrast, `>= 44×44 px` primary interactive hit targets, skip links, and `prefers-reduced-motion` support) documented in [accessibility-audit.md](accessibility-audit.md).

### 1.4 Scope (In-Scope vs. Out-of-Scope)
- **In Scope:** Shared application shell (`Entry.ERP` top bar, collapsible/resizable sidebar), 4-slot module workbench layout contract, Auth Shell, Platform Catalog Admin visual plane isolation, permission-to-UI composition (`G_dep`, `G_sod`, `access_tier`), Effective Access Tree / Dependency Charts / System Blueprint World Maps / Role Access Matrix, Review-Before-Commit drawers, native v2 Tenant Diagnostics, design tokens, Minimal-Pill Discipline, Functional Summary Cards, Strangler Fig migration map, and Wave 4 release gates.
- **Out of Scope:** Module-specific accounting formulas and SQLite schemas (owned by each module's spec under [`docs/specs/modules/`](modules/README.md)), server-side RBAC enforcement logic (owned by `src/middleware/` and `src/models/auth/`), and physical SQLite outbox delivery mechanics (owned by ADR-0010 / ADR-0018).

### 1.5 Key Domain Concepts & Glossary
| Term | Plain-English Meaning & Example |
| :--- | :--- |
| **Permission-Composed UI** | The frontend asks the server what the current user can do (`GET /api/v1/me/capabilities`) and dynamically builds only those tabs, cards, and buttons — eliminating dead buttons and speculative `403` errors. |
| **Three-Tier Duty Isolation** | Hard separation between (1) **Platform Catalog Admin** (provisions databases, never sees tenant books), (2) **Tenant Admin Duty** (manages tenant users/roles, never posts transactions), and (3) **Tenant Operational Duty** (does daily bookkeeping). |
| **Maker / Checker / Releaser** | Three independent control roles preventing fraud: the **Maker** enters a supplier bill, the **Checker** approves it, and the **Releaser** authorizes the bank payment batch. |
| **Prerequisite DAG ($G_{dep}$)** | A directed acyclic graph of permissions: granting "Create Supplier Bill" automatically pulls in read-only dropdown lookups (`Tax Code`, `Supplier`) so forms work without granting full management tabs. |
| **SoD Conflict Graph ($G_{sod}$)** | An undirected graph of mutually exclusive permission pairs (e.g., entering bills and releasing payments to the same supplier) that cannot be held by one person under strict business governance. |
| **Review-Before-Commit Drawer** | A slide-over confirmation panel shown before consequential accounting actions that displays affected records, control evidence, reversibility, and the exact balanced `Entry.Books` Debit/Credit journal preview. |
| **Account `access_tier`** | An orthogonal confidentiality tag on ledger accounts (`general`, `payroll`, `banking`, `executive`) so restricted viewers see masked contra lines instead of sensitive salaries or executive balances. |
| **Strangler Fig Migration** | Incrementally replacing legacy `public/` screens behind `/v2/` routes while calling the same `/api/v1/*` APIs, then retiring each legacy screen only after passing all 5 Wave 4 release gates. |
| **Krug's 7-Point Trunk Test** | A quick usability inspection verifying a user dropped on any screen can immediately identify Site ID, Active Context, Page Name, Primary Sections, Local Navigation, "You Are Here", and Search. |
| **Minimal-Pill Discipline** | Using rounded pill badges **absolutely sparingly** — only for high-signal lifecycle statuses or compact environment markers (`PROD`), never for navigation tabs, filter bars, or dense matrix cells. |

### 1.6 System Context & Composition Diagram
```mermaid
flowchart LR
  User["Authenticated User / Admin"] --> Shell["Entry.ERP v2.0 Daintree Shell<br/>(apps/shell/public/v2)"]
  Shell -->|"1. Fetch Capabilities"| CapAPI["GET /api/v1/me/capabilities"]
  Shell -->|"2. Fetch Home KPIs"| SumAPI["GET /api/v1/workbench/summary"]
  CapAPI --> Graph["Permission Graph Engine<br/>(G_dep & G_sod)"]
  Shell --> SharedUI["packages/shared-ui/<br/>(tokens, shell, drawer, DAG, blueprint)"]
  Shell --> BooksWB["Entry.Books Workbench<br/>(Authoritative GL)"]
  Shell --> SatWB["11 Operational Workbenches<br/>(Payables, Receivables, Treasury, ...)"]
  Shell --> SettingsWB["Tenant Settings / IAM &<br/>Native v2 Diagnostics"]
  CatAdmin["Platform Catalog Admin"] -->|"Isolated Plane"| CatConsole["Catalog Admin Console<br/>(systems.html / catalog.db)"]
```

---

## 2. Historical Decisions, Account Decisions & UX Architecture Decisions

### 2.1 Chronological Architectural Decisions
1. **Single-Origin Shell & Extraction (`ADR-0004`, `33b3fa7b`):** Replaced fragmented standalone HTML pages and the flat card-grid launcher (`apps/shell/public/portal.html`) with a unified v2.0 Daintree shell (`apps/shell/public/v2/`) backed by `packages/shared-ui/`.
2. **Unauthenticated Auth Shell First-Class Status (`9528618b`):** Elevated pre-authentication sign-in, session expiry, and first-time password reset into Canonical Screen #1 (`packages/shared-ui/auth-shell.js`) using the exact same tokens and non-prod amber warning banner.
3. **Strict Platform Catalog Plane Separation (`ADR-0005`, `ADR-0021`, `ADR-0022`, `e208470e`):** Separated `public/systems.html` as Canonical Screen #16 on the infrastructure plane (`catalog.db`) so Platform Catalog Admins never share navigation or sessions with tenant books.
4. **Plain-English IAM Visualization & World Maps (`2b682dcf`):** Added `settings:dag:read`, the ARIA Effective Access Tree, Cross-Workspace Dependency Charts, Clickable Permission → Screen World Map, Heat-Map Role Access Matrix, live pre-save What-If preview, and static HTML/PDF Access Reports directly inside Tenant Settings & Tenant Diagnostics.
5. **Native v2 Diagnostics (`2b682dcf`):** Migrated Request Traces (`ADR-0014`) and Audit Trail into native v2 panels inside `Settings → Tenant Diagnostics` (`packages/shared-ui/v2-diagnostics-views.js`), eliminating jarring jumps to legacy pages.
6. **Minimal-Pill Discipline (`f1259897`) & Functional Summary Cards (`5729ed33`):** Prohibited decorative pill sprawl (replacing matrix pills with full-bleed clickable heat-map tiles and nav pills with classic underline tabs) and mandated that every workbench's 2–3 KPI summary cards include an inline icon, grounding context, and direct drill-down link.

### 2.2 Account Confidentiality Decisions (`access_tier` — `ADR-0034`)
Account visibility stays outside feature RBAC (`permission-graph.js`) to prevent combinatorial role explosion, and is governed by the configurable server-side `access_tier` contract in [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md):
- Accounts and workflow fields carry an orthogonal `access_tier` (`general`, `payroll`, `banking`, `executive`).
- Roles (including custom roles in `erp_custom_roles`) declare explicit `access_tiers` (default `['general']`), intersected with user caps and operating-arrangement restrictions (e.g., `OWNER_MANAGED_RESTRICTED_STAFF` hard-caps restricted employees to `['general']`; Admin Duty sessions hold `[]`).
- Under server-side workbench projection ([ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)), unauthorized columns, form fields, and KPI totals are stripped on the server before serialization.
- Payroll posts aggregated summary journals via a `Payroll Clearing` account.
- Cross-tier journals render **balanced masked contra lines** for restricted viewers so displayed debits always equal credits (`SUM(Dr) === SUM(Cr)`) without leaking restricted account names or balances.
- Statutory whole-entity reports either require full Chart of Accounts visibility or roll restricted tiers into an anonymized summary line (`Restricted accounts (N)`).

### 2.3 UX-Specific Domain Decisions
- **Full-Page Inline Forms vs. Slide-Over Drawers:** Multi-field operational workflows (invoices, supplier bills, customer/supplier profiles, purchase orders) open as clean full-page inline views rather than cramped centered modals; quick entries, read-only detail inspection, and Review-Before-Commit confirmations use right-hand slide-over drawers (`packages/shared-ui/drawer.js`).
- **Fixed Spatial Sidebar Ordering:** Sidebar navigation items are grouped by work area and remain in a fixed order for spatial memory — never dynamically reordered by usage frequency.
- **Zero Raw Browser Dialogs:** Native `window.alert()`, `window.confirm()`, and `window.prompt()` are forbidden across all 16 Canonical Screens.

---

## 3. Jurisdictional & Legal Compliance Rules

### 3.1 Accessibility, Security & Auditability Compliance
- **WCAG 2.2 Level AA Baseline + Entry Level AAA Targets:** All 16 Canonical Screens and utility surfaces must satisfy WCAG 2.2 Level AA with zero critical/serious automated violations while preserving Entry's AAA/AA contrast split (`>= 7:1` AAA primary copy/numerals/controls and `>= 4.5:1` AA tertiary metadata/amber tints in Light and Dark themes, `>= 44×44 px` primary interactive hit targets, skip links, and `prefers-reduced-motion`). The persistent left sidebar defaults to fixed `240 px` (bounded resize `200–320 px`, collapsible), and Queue Strips render as segmented metric tabs (never pills).
- **Content Security Policy (CSP) & XSS Compliance ([csp-policy.md](csp-policy.md)):** External ES modules only (`type="module"`), zero inline event handlers, zero `eval`/`new Function`, and strict escaping of all user and ledger strings.
- **Statutory Auditability of Solo Actions (`SINGLE_OWNER`):** `SINGLE_OWNER` identifies a single-operator arrangement and never suppresses SoD conflict detection or waives critical/non-waivable conflicts (per [entry-ux-dag-projection-dsl-spec.md](entry-ux-dag-projection-dsl-spec.md) §5.3.4). Self-review is never represented as independent review; consequential actions still display the Review-Before-Commit journal preview and write immutable records to `audit_logs` for external accountants and tax authorities.

### 3.2 Regional & Jurisdictional UI Localization Matrix
| Region | Date & Currency Formatting | Tax & Statutory UI Labels | Fiscal Year Context Display |
| :--- | :--- | :--- | :--- |
| **Australia (`AU` — Primary Baseline)** | `DD/MM/YYYY` · `AUD ($1,234.56)` · right-aligned tabular numerals | `GST (10%)`, `BAS`, `ABN`, `TFN`, `Superannuation`, `FBT` | `FY 1 Jul – 30 Jun` in top context & period pickers |
| **New Zealand (`NZ`)** | `DD/MM/YYYY` · `NZD` | `GST (15%)`, `IRD`, `NZBN` | `FY 1 Apr – 31 Mar` |
| **United Kingdom (`UK`)** | `DD/MM/YYYY` · `GBP (£)` | `VAT`, `MTD`, `HMRC`, `UTR` | `FY 6 Apr – 5 Apr` / Company year-end |
| **United States (`US`)** | `MM/DD/YYYY` · `USD ($)` | `Sales Tax`, `EIN`, `1099`, `W-2` | `FY 1 Jan – 31 Dec` (or custom) |
| **EU / Generic** | ISO-8601 / locale-formatted · entity functional currency | Parameterized via entity tax regime & CoA template | Configurable entity fiscal year start month |

---

## 4. Inputs, Outputs, Business Logic & State Machines

### 4.1 Inputs & Outputs Table
| Direction | Channel / Source | Payload / Data | Consumer / Destination |
| :--- | :--- | :--- | :--- |
| **Input** | `GET /api/v1/me/capabilities` | Module grants, effective `module:resource:action` set, `controlRole` tags, `access_tier` flags, `governanceMode`, UI profile | `apps/shell/public/v2/v2-shell.js` (`composeWorkbenchUiState()`) |
| **Input** | `GET /api/v1/workbench/summary` | Permission-filtered headline KPIs, *Needs Attention* queues, workspace statuses | Home Workbench & Module KPI strips |
| **Input** | `POST /api/v1/<module>/.../preview` | Affected records, totals, reversibility, balanced `Entry.Books` `Dr / Cr` preview lines | Review-Before-Commit Drawer (`packages/shared-ui/drawer.js`) |
| **Input** | URL hash/query & `localStorage` | Active module, tab, filters, sort order, open drawer ID, `entry.v2.sidebarCollapsed`, `entry.v2.sidebarWidth`, theme/palette | Shell router & layout state |
| **Output** | Mutating `/api/v1/*` requests | Validated form payloads with `X-Requested-With: fetch` & `Idempotency-Key` | Module REST APIs |
| **Output** | Static HTML / Print-to-PDF Reports | Self-contained Access & SoD Reports (with embedded vector SVGs) and Role Matrix cell reports | Browser download / print dialog |

### 4.2 Process Workflow Activity Diagram (Capability Composition & Review-Before-Commit)
```mermaid
flowchart TD
  Start["User Opens /v2/ Route"] --> AuthCheck{"Valid Session?"}
  AuthCheck -->|"No"| AuthShell["Render Auth Shell Card<br/>(400-440px, Zero Sidebar)"]
  AuthCheck -->|"Yes"| FetchCap["GET /api/v1/me/capabilities"]
  FetchCap --> DutyCheck{"Tenant Duty Type?"}
  DutyCheck -->|"Admin Duty"| AdminUI["Show Tenant Settings / IAM &<br/>Tenant Diagnostics Only"]
  DutyCheck -->|"Operational Duty"| Compose["Compose Sidebar, KPI Cards,<br/>Tabs & Primary CTAs from Capabilities"]
  Compose --> Action["User Triggers Consequential Action"]
  Action --> Preview["POST /api/v1/module/.../preview"]
  Preview --> Balanced{"Balanced Dr = Cr<br/>& Valid SoD?"}
  Balanced -->|"No / Soft SoD"| InlineWarn["Show Calm Inline Explanation<br/>or Request Review Handoff"]
  Balanced -->|"Yes"| Drawer["Open Review-Before-Commit Drawer<br/>(Control Evidence + Dr/Cr Table)"]
  Drawer --> Confirm{"User Confirms?"}
  Confirm -->|"Cancel"| Compose
  Confirm -->|"Confirm"| Commit["POST Mutating API with Idempotency-Key"]
  Commit --> Status["Render 5-Category Status Badge<br/>(Never Raw Outbox Plumbing)"]
```

### 4.3 Lifecycle State Machines

#### Unified 5-Category Business Posting Status (Operator View)
Operational workbenches map all internal outbox and approval states into five clear, plain-English statuses:
```mermaid
stateDiagram-v2
  [*] --> SavedDraft : User saves incomplete record
  SavedDraft --> AwaitingApproval : Maker submits for approval
  SavedDraft --> ApprovedPostingDelayed : Solo owner posts directly
  AwaitingApproval --> SavedDraft : Checker returns for revision
  AwaitingApproval --> ApprovedPostingDelayed : Independent checker approves
  ApprovedPostingDelayed --> ApprovedPostedToBooks : Entry.Books consumes outbox event
  ApprovedPostingDelayed --> Failed : Outbox delivery or validation fails
  Failed --> ApprovedPostingDelayed : Admin retries in Tenant Diagnostics
  ApprovedPostedToBooks --> [*]
```

#### Strangler Fig Legacy Screen Retirement Lifecycle
```mermaid
stateDiagram-v2
  [*] --> LegacyActive : Existing public/ screen serves traffic
  LegacyActive --> ParallelV2 : New v2 workbench shipped behind /v2/ toggle
  ParallelV2 --> GateVerification : All 5 Wave 4 release gates executed
  GateVerification --> ParallelV2 : Gate failure or P1/P2 finding fixed
  GateVerification --> PromotedCanonical : All 5 gates pass
  PromotedCanonical --> LegacyRetired : Legacy route redirected and deleted
  LegacyRetired --> [*]
```

### 4.4 Numeric Precision, Formatting & Deep-Link State Rules
- All currency and numeric table columns use `font-variant-numeric: tabular-nums` and are right-aligned so decimal points stack vertically.
- Frontend forms accept forgiving input (e.g., `$1,250.50` or `1250.5`) and convert cleanly to integer cents / canonical API formats without floating-point display drift.
- Active entity, module, tab, filters, sort order, and open drawer ID are encoded in the URL so every workspace state is bookmarkable and reload-safe.

### 4.5 Strangler Fig Migration, Legacy Retirement Map & Wave 4 Release Gates
Legacy screens in `public/` (including the interim `Entry.Books → Operations` tab redesign documented in [operations-ux-ia.md](operations-ux-ia.md)) are replaced incrementally behind `/v2/` with a **"Try New Workspace"** toggle talking to the same `/api/v1/*` APIs, and retired only after passing all five Wave 4 release gates.

#### Legacy-to-Canonical 16-Screen Retirement Map
| Legacy Surface (`public/` / interim) | Canonical Replacement Screen | Retirement Action (After Passing All 5 Gates) |
| :--- | :--- | :--- |
| Pre-auth sign-in / setup panel in `public/index.html` & Catalog reset in `public/systems.html` | **#1 Unauthenticated Auth Shell** (`packages/shared-ui/auth-shell.js`) | Replace inline auth markup with shared Auth Shell component |
| Flat card-grid launcher in `apps/shell/public/portal.html` (`/erp`) | **#2 Home Workbench** (`/v2/` → `/erp`) | Promote Home Workbench to `/erp` and remove card-grid launcher |
| `public/index.html` Core GL, Everyday Transactions, Banking, Reports, Period Close | **#3 `Entry.Books` Workbench** (`/v2/books/` → `/`) | Promote `/v2/books/` to `/` and remove legacy monolithic tab markup |
| `Entry.Books → Operations` legacy tabs (`#open-assets-btn`, `#open-enterprise-btn`, `#open-tax-btn`, `#open-loan-audit-btn`, `#open-novated-leases-btn`, legacy AP/AR tabs) | **#4–#14 Operational Module Workbenches** (`apps/treasury/`, `apps/payables/`, `apps/receivables/`, `apps/stock/`, `apps/payroll/`, `apps/assets/`, `apps/leasing/` & `apps/leases/`, `apps/loans/`, `apps/tax/`, `apps/projects/`, `apps/investments/`) | Freeze new features in `Entry.Books → Operations`; redirect and delete legacy tabs; mark `operations-ux-ia.md` Superseded |
| `public/settings.html` monolithic settings screen & `/request-traces.html` | **#15 Tenant Settings / IAM & Tenant Diagnostics** (`My Preferences`, `Organisation`, `People & Access`, `Accounting Configuration`, `Tenant Diagnostics`) | Split into 5 structured panels: People & Access embeds the plain-English ARIA Permission & SoD Tree, Dependency Chart (Overview, Action-Level Drill-Down & Full System DAG), Screen Map, HTML/PDF Access Reports, and live Roles & Grants What-If Preview; Tenant Diagnostics embeds native v2 **Module Health**, **System Overview & Blueprint** (Role Access Matrix + clickable Permission → Screen World Map), **Request Traces**, and **Audit Trail** |
| `public/systems.html` (Catalog Admin Console) | **#16 Platform Catalog Administration Console** (`systems.html`, `catalog.db`) | Align onto shared `packages/shared-ui/` tokens & Review-Before-Commit confirmations while preserving strict ADR-0005/0021/0022 plane isolation |

#### Five Mandatory Wave 4 Release Gates
1. **Krug's 7-Point Trunk Test:** Every tenant authenticated Canonical Screen passes Site ID, Active Context, Page Name, Primary Sections, Local Navigation, "You Are Here", and Search checks across Maker, Checker, Releaser, and Read-Only modes; the Unauthenticated Auth Shell passes the stripped-navigation subset (Site ID, Environment Context, Page Name); and the Platform Catalog Administration Console passes with an explicit `Platform Catalog Admin` context badge and 7-tab local navigation.
2. **Nielsen's 10 Usability Heuristics:** Zero unresolved severity-3 (major) or severity-4 (catastrophe) findings across all 16 Canonical Screens.
3. **WCAG 2.2 AA Conformance + Entry AAA Targets (POUR):** Zero critical/serious automated accessibility violations (e.g., axe-core in Playwright) across desktop and narrow viewports on all 16 Canonical Screens and utility surfaces, preserving `>= 7:1` Light & Dark theme contrast, `>= 44×44 px` primary targets, and `prefers-reduced-motion` ([accessibility-audit.md](accessibility-audit.md)), plus a manual keyboard-only walkthrough.
4. **3-User DIY Usability Test:** Task-based 15–30 minute walkthroughs across representative roles (Personal/Household, Operational Clerk, Approver/Controller) with top friction resolved before retirement.
5. **Visual, Token, CSP & Combinatorial Invariant Gate:** Zero off-scale spacing/hex tokens, zero `em` font sizing, zero `#000000` text, zero unwired chrome, strict CSP compliance (external ES modules, zero inline handlers), and full pass of the combinatorial UI capability fuzz suite (`test/architecture/ux/ui-capability-fuzz.test.js`) across all valid per-module permission states.

---

## 5. Accounting Processes & Posting Rules

> **Not applicable as a journal producer** — Entry.ERP's UX shell does not originate, calculate, or persist accounting journals directly. All posting rules, tax splits, and double-entry ledger writes remain owned by `Entry.Books` and the 11 operational modules (see [Cross-Module Accounting Posting Rules Register](accounting-posting-rules-register.md)).

### 5.1 UX Accounting Preview & Tie-Out Display Contract
Although the UX layer does not compute journals, it enforces three mandatory financial-safety presentation rules on every consequential action:
1. **Exact Balanced Journal Preview:** Every Review-Before-Commit drawer displays the exact Debit/Credit lines returned by `POST /api/v1/<module>/.../preview`, including a bold `BALANCED TOTAL` footer proving `SUM(Debit) = SUM(Credit)` in functional currency before the user clicks confirm.
2. **Confidential Contra Masking:** When a journal touches a restricted `access_tier` account (`payroll`, `banking`, `executive`) that the viewer cannot read, the UI renders an explicitly labeled masked contra line (`Restricted Payroll Account`) with the balancing amount so the visual ledger still balances without disclosing confidential balances.
3. **Zero Raw Outbox Plumbing:** Everyday operators see only the 5-category business status taxonomy (`Saved (Draft)`, `Awaiting Approval`, `Approved · Posting Delayed`, `Approved · Posted to Books`, `Failed`). Technical retry and dead-letter replay live exclusively under `Tenant Settings → Tenant Diagnostics`.

---

## 6. Database Schema & Persistence Architecture

The UX architecture owns **no SQLite financial tables**. It projects server-side IAM and preference state from `erp.db` (Tenant plane) and `catalog.db` (Platform plane), and stores strictly non-sensitive layout ergonomics in browser `localStorage`.

### 6.1 UI Capability & Preference Projection Model
```mermaid
erDiagram
  USER ||--o{ ROLE_GRANT : holds
  USER ||--o| USER_PREFERENCE : configures
  ROLE_GRANT }o--|| CAPABILITY : expands_to
  CAPABILITY ||--o{ CAPABILITY_DEPENDENCY : requires_G_dep
  CAPABILITY ||--o{ SOD_CONFLICT : conflicts_G_sod
  CAPABILITY }o--o{ UI_SURFACE : unlocks
  UI_SURFACE {
    string workspace_key
    string slot_type
    string tab_or_cta_id
    string required_capability
  }
  USER_PREFERENCE {
    string ui_profile
    string theme_mode
    string palette_id
    string timezone
  }
```

### 6.2 Client-Side Ergonomics Persistence (`localStorage`)
Only non-sensitive visual ergonomics are stored in `localStorage` (never tokens, credentials, or ledger data):
| Key | Storage | Type | Default | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `entry.v2.sidebarCollapsed` | `localStorage` | `'true' \| 'false'` | `'false'` | Persists collapsible left sidebar state toggled via top-bar button or `⌘\` / `Ctrl+\`. |
| `entry.v2.sidebarWidth` | `localStorage` | Pixel string (`180`–`360`) | `'224'` | Persists user-dragged left sidebar width across reloads. |
| `entry.theme` | `localStorage` | `'light' \| 'dark' \| 'auto'` | `'auto'` | Persists Light, Dark, or OS-Auto theme preference (`matchMedia('(prefers-color-scheme: dark)')`). |
| `entry.palette` | `localStorage` | Palette key (`daintree`, etc.) | `'daintree'` | Persists selected AAA-verified colour palette from `packages/shared-ui/palettes.js`. |

---

## 7. Outbox, Inter-Module Flows & Event Contracts

The UX shell does not produce or consume SQLite outbox rows directly, but it mediates **how operators observe outbox progress** and **how admins diagnose outbox failures** (`ADR-0010`, `ADR-0014`, `ADR-0018`).

### 7.1 Boot, Capability Composition & Preview-to-Commit Sequence
```mermaid
sequenceDiagram
  autonumber
  participant Browser as Entry.ERP v2 Shell
  participant CapAPI as /api/v1/me/capabilities
  participant ModAPI as /api/v1/<module>
  participant Outbox as Module Outbox -> Entry.Books

  Browser->>CapAPI: GET /api/v1/me/capabilities (session cookie)
  CapAPI-->>Browser: { grants, capabilities, controlRoles, accessTiers, governanceMode, uiProfile }
  Browser->>Browser: composeWorkbenchUiState() (hide unpermitted tabs/CTAs)
  Browser->>ModAPI: POST /api/v1/<module>/.../preview (dry-run)
  ModAPI-->>Browser: { affectedRecords, reversibility, journalLines: [Dr/Cr] }
  Browser->>Browser: Open Review-Before-Commit Drawer
  Browser->>ModAPI: POST /api/v1/<module>/... (Idempotency-Key + X-Requested-With: fetch)
  ModAPI->>Outbox: Enqueue atomic accounting event
  ModAPI-->>Browser: 201 Created { status: "APPROVED_POSTING_DELAYED" }
  Browser->>Browser: Display "Approved · Posting Delayed" badge
  Outbox-->>Browser: Next refresh shows "Approved · Posted to Books"
```

### 7.2 Outbox Visibility & Diagnostics Separation
- **Operational Workbenches:** Never show raw outbox table IDs, JSON envelopes, or `Sync Outbox to Entry.Books` buttons. Show only the 5-category status taxonomy.
- **Tenant Diagnostics (`Settings → Tenant Diagnostics`):** Exposes Module Health, Outbox Dead-Letter counts and retry controls, native v2 **Request Traces** (correlated via `X-Request-Id`), and native v2 **Audit Trail** for Tenant Admin Duty and authorised operators.

---

## 8. Permissions, Permission Sets & Capability Graph

### 8.1 Overlaid Graph Model ($G_{dep}$ and $G_{sod}$)
Permissions are modeled as two overlaid graphs over canonical `module:resource:action` nodes in [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js):
- **Prerequisite DAG ($G_{dep}$):** Directed dependency edges (structural entailment and cross-workspace foreign-key `:lookup` dependencies).
- **Undirected SoD Conflict Graph ($G_{sod}$):** Mutual-exclusion constraints derived from `controlRole` tags (`maker`, `checker`, `releaser`, `custodian`, `observer`) and explicit toxic-pair rules.
- **Validity Invariant:** A role or grant set is valid if and only if it is **downward-closed in $G_{dep}$** and an **independent set in $G_{sod}$** after transitive closure (under `governanceMode = 'DUAL_DUTY_MAKER_CHECKER'`).
- **Lookup vs. Management Read:** `*:lookup` grants dropdown/reference resolution (`GET /api/v1/.../lookup`) without exposing full management tabs or sensitive fields (e.g., supplier bank details).
- **Full System Blueprint Access (`settings:dag:read`):** `hasFullDagPermission()` unlocks the unfiltered 12-workspace System Overview & Blueprint, Full System DAG, and Role Access Matrix — automatically enabled for Business Owners and Super Admins / Tenant Admin Duty.

### 8.2 Plain-English IAM Visualization Suite (Settings & Diagnostics)
To make $G_{dep}$ and $G_{sod}$ understandable to non-technical administrators without exposing raw graph jargon:
1. **Effective Access Tree (`packages/shared-ui/permission-dag-explorer.js`):** Accessible ARIA tree showing each user's Module → Resource → Capability grants, clearly distinguishing direct grants vs. auto-included dropdown lookups, exact UI tabs/buttons unlocked, inline SoD conflicts, and tailored conflict resolution advice.
2. **Dependency Chart:** Interactive SVG view supporting **Cross-Workspace Overview**, **Action-Level Drill-Down**, and **Full System DAG** (when `settings:dag:read` is held).
3. **Screen Map & Static HTML/PDF Reports:** One-click export of self-contained HTML and print-to-PDF reports with embedded vector SVGs, SoD conflict tables, and resolution steps.
4. **Live What-If Preview (`packages/shared-ui/v2-users-manager.js`):** Pre-save preview inside the Roles & Grants editor showing newly unlocked UI surfaces and SoD warnings before saving.
5. **System Overview & Blueprint (`packages/shared-ui/system-blueprint-overview.js`):** Unfiltered world map featuring a **clickable heat-map Role Access Matrix** (full-bleed grid tiles, zero pills, per-cell HTML/PDF report export), **Inspect Any Permission**, **Clickable Permission → Screen World Map** with interactive Tab/Form Inspector, and the **12-Module Architecture Map**.

### 8.3 Actor & Use-Case Diagram
```mermaid
flowchart LR
  Solo["Personal / Solo Owner<br/>(SINGLE_OWNER)"] --> HomeWB["Home Workbench &<br/>Direct Single-Step Posting"]
  Maker["Business Maker<br/>(Operational Duty)"] --> CreateFlow["Create Drafts &<br/>Submit for Approval"]
  Checker["Business Checker / Releaser<br/>(Operational Duty)"] --> ApproveFlow["Inspect Control Evidence &<br/>Approve / Release via Drawer"]
  Viewer["Viewer / External Auditor"] --> ReadFlow["Read-Only Workbenches &<br/>Masked Contra Journals"]
  AdminDuty["Tenant Admin Duty<br/>(Zero Operational Access)"] --> IAMFlow["People & Access, Effective Access Tree,<br/>World Map & Tenant Diagnostics"]
  CatAdmin["Platform Catalog Admin<br/>(Isolated catalog.db Plane)"] --> CatFlow["Catalog Admin Console<br/>(7 Infrastructure Tabs)"]
  Maker -. "Blocked by G_sod" .-> ApproveFlow
  AdminDuty -. "Blocked by ADR-0005" .-> CreateFlow
  CatAdmin -. "Blocked by ADR-0005" .-> HomeWB
```

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

### 9.1 Three-Tier Duty Isolation (`ADR-0005`)
- **Platform Catalog Admin:** Operates exclusively in `systems.html` (`catalog.db`); never sees tenant ledger data or tenant operational sidebars.
- **Tenant Admin Duty:** Operates exclusively in Tenant Settings / IAM & Tenant Diagnostics; has zero operational workbench visibility in `/v2/`.
- **Tenant Operational Duty:** Accesses permitted Home & Module Workbenches; cannot modify user grants or system security policies.

### 9.2 Governance Modes Behaviour Matrix
| Governance Mode | Target Persona | SoD Enforcement in UI | Primary Action Behaviour |
| :--- | :--- | :--- | :--- |
| **`SINGLE_OWNER`** | Personal Finances, Sole Traders & Micro-Businesses | Overlapping Maker/Checker/Releaser capabilities allowed; SoD notices render as calm `INFORMATIONAL` notices in Settings/IAM only. | Direct single-step save/post actions (still protected by Review-Before-Commit preview drawer and durable audit logs). |
| **`TWO_PARTY_FOUR_EYES`** | Co-Owners / Small Partnerships | Both partners may initiate and approve, but **never self-approve** on the same record (record-level soft SoD). | Self-authored records replace `Approve` with a calm inline explanation and one-click `Request Review`. |
| **`DUAL_DUTY_MAKER_CHECKER`** | Multi-User Business Entities | Strict static $G_{sod}$ separation enforced across Maker, Checker, Releaser, and Custodian duties (and always enforced on Service Principals). | Makers see handoff verbs (`Submit for Approval`) rather than disabled `Approve` buttons; Checkers/Releasers see pinned control evidence with left accent borders. |

### 9.3 How SoD Drives Concrete UI States
- **Omit rather than dead-disable:** Never show a row of greyed-out `Approve` buttons to a Maker; render the Maker's actual next verb (`Submit for Approval`).
- **Inline Control Evidence:** Pin 3-way match status, delegated approval limits, and recent supplier bank-detail change alerts at the top of the Checker/Releaser Detail Drawer using a crisp left accent border.
- **Record-Level Soft SoD:** On self-authored records, replace the `Approve` button with a calm plain-English banner explaining why independent review is required and a one-click `Request Review` button.

---

## 10. REST API Surface & Functional Mapping

### 10.1 UI-Shaped Read & Preview Endpoints
| Method & Path | Functional Purpose | Auth & Required Permission/Duty | Response / Contract Summary |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/me/capabilities` | Drives deterministic shell & workbench composition with zero speculative `403`s | Authenticated (Tenant session) | Resolved module grants, effective `module:resource:action` set, `controlRole` tags, `access_tier` visibility flags, `governanceMode`, and active UI profile. |
| `GET /api/v1/workbench/summary` | Populates Home Workbench KPIs and rolled-up *Needs Attention* queues | Authenticated (Tenant session) | Permission-filtered headline KPIs (3–4 cells), queue items across permitted modules, and workspace status summaries. |
| `GET /api/v1/erp/permission-tree` | Powers Effective Access Tree, Dependency Chart, Screen Map & HTML/PDF Reports | Tenant Admin Duty | Selected user's Module → Resource → Capability tree (`direct` vs. auto-included prerequisites, UI surfaces unlocked, inline SoD conflicts) + caller `canViewFullDag`. |
| `POST /api/v1/erp/permission-tree/preview` | Powers live pre-save What-If preview in Roles & Grants editor | Tenant Admin Duty | Computed direct permissions, auto-included `:lookup` prerequisites, unlocked UI surfaces, and SoD warnings before commit. |
| `GET /api/v1/erp/system-blueprint` | Powers System Overview & Blueprint (Role Access Matrix, World Map, Architecture Map) | Tenant Admin Duty + `settings:dag:read` | Unfiltered 12-workspace + IAM blueprint mapping roles, permissions, tabs, forms, and cross-workspace lookups. |
| `POST /api/v1/<module>/.../preview` | Powers Review-Before-Commit drawer before consequential posting | Module write/approve permission | Dry-run preview returning affected records, totals, reversibility, and exact balanced `Entry.Books` `Dr / Cr` journal lines. |
| `GET /api/v1/diagnostics/traces` & `audit` | Powers native v2 Request Traces & Audit Trail inside Tenant Diagnostics | Tenant Admin Duty / authorized observer | Correlated request traces (`X-Request-Id`, `ADR-0014`) and paginated immutable tenant audit events. |

### 10.2 Shared Middleware & Security Headers
- Every mutating request includes `X-Requested-With: fetch` (CSRF guard) and `Idempotency-Key` where retry-safe semantics apply.
- Responses carry `X-Request-Id` for trace correlation (`ADR-0014`) and `Cache-Control: no-store` on all authenticated/sensitive payloads.

---

## 11. Common Platform Functionality & Shared Infrastructure

All 16 Canonical Screens and utility views reuse [`packages/shared-ui/`](../../packages/shared-ui/) so no screen drifts into an orphan visual style:
- **Design Tokens & Components:** `tokens.css` (HSL Light/Dark scales `100–900`, non-linear spacing, fixed `px`/`rem` type scale), `components.css` (underline tabs, functional KPI cards, drawers, banners, tables), `palettes.js` (AAA-verified colour palettes), and `entry-logo.svg`.
- **Shell & Profile Primitives:** `erp-shell.js` (top bar, collapsible/resizable sidebar, `?` Help link), `auth-shell.js` (centered `400–440 px` auth card), `drawer.js` (Review-Before-Commit & inspection drawer), `dual-ui-profile.js` (`Personal View` vs. `Business View` labels), and `module-manifest.js`.
- **IAM & Diagnostics Components:** `permission-dag-explorer.js` (ARIA Tree, Dependency Charts, Screen Map, HTML/PDF reports), `sod-fixer-wizard.js`, `system-blueprint-overview.js` (Role Access Matrix, World Map, Tab/Form Inspector, Architecture Map), `v2-users-manager.js` (live What-If preview), and `v2-diagnostics-views.js` (native v2 Request Traces & Audit Trail).

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping

### 12.1 Canonical 16-Screen & Platform Surface Inventory
| Category | Canonical Screens / Surfaces | Security Plane & Primary Route / Mount |
| :--- | :--- | :--- |
| **Unauthenticated (1)** | **Auth Shell** (Tenant Sign In, Session Expired, Tenant First-Time Setup / Password Reset) | Pre-auth · `/`, `/login` (tenant entrypoint only; Catalog Administrator authentication is on the dedicated platform endpoint per ADR-0039) |
| **Tenant Authenticated Core (2)** | **Home Workbench**; **Tenant Settings / IAM & Tenant Diagnostics** (`My Preferences`, `Organisation`, `People & Access`, `Accounting Configuration`, `Tenant Diagnostics`) | Tenant plane (`erp.db`) · `/v2/`, `/erp`, `/settings.html` |
| **Tenant Module Workbenches (12)** | **1.** `Entry.Books` · **2.** `Entry.Treasury` · **3.** `Entry.Payables` · **4.** `Entry.Receivables` · **5.** `Entry.Stock` · **6.** `Entry.Pay` · **7.** `Entry.Assets` · **8.** `Entry.Lease` · **9.** `Entry.Loan` · **10.** `Entry.Tax` · **11.** `Entry.Projects` · **12.** `Entry.Investments` | Tenant plane (`books.db` + module DBs) · `/v2/#<module>` and module mounts |
| **Platform Infrastructure Plane (1)** | **Catalog Administration Console** (7 tabs: ERP Systems & Backup/Restore, Catalog Security Audit, Database Inventory & Read-Only API Credentials, Pipelines & Signed Releases, Catalog Administrators, Global Defaults, Platform Diagnostics) | Catalog plane (`catalog.db`, ADR-0005 / ADR-0021 / ADR-0022 / ADR-0039) · `/platform-admin`, `/systems.html`, `/new-system.html` on the dedicated platform-admin host/origin |
| **Platform Utility & Learning Surfaces** | **Discovery & Onboarding Wizard** (`onboarding.html`, `life-check.html`); **Interactive Tutorials & User Manual** (`tutorials.html`, `tutorial-shell.html`, `/manual/`) | Mounted on the exact same `packages/shared-ui/` tokens, Light/Dark contrast contract, and accessibility standards |

### 12.2 Canonical v2.0 Daintree Application Shell & 4-Slot Workbench Wireframe
![Entry.ERP v2.0 Daintree Application Shell & 4-Slot Workbench Wireframe](wireframes/entry-ux-architecture/v2-shell-layout.svg)

**Wireframe Callout Mapping:**
- **① Slim Top Context Bar (max 4 regions):** Collapsible sidebar toggle (`⌘\` / `Ctrl+\`), `Entry.ERP` brand mark, Active System Context (entity name, functional currency, quiet enterprise environment tag with full-width amber strip outside Production), Duty & Workspace View switchers (`Admin Duty ⇄` / `Operator`, `Regular View ⇄` / `Accountant View ⇄`), `?` Help button linking directly to `/manual/index.html`, Theme toggle, and `Account Menu ▾` popover. See the dedicated **[Top Context Bar Specification](v2-topbar-spec.md)** (`SPEC-UX-TOPBAR-001`) for full component contracts, responsive breakpoint SVG wireframes, and WCAG 2.2 AA/AAA conformance.
- **② Persistent Collapsible & Resizable Left Sidebar:** Fixed pixel width with drag-resize handle (`entry.v2.sidebarWidth`) and collapse persistence (`entry.v2.sidebarCollapsed`). Grouped by work area (`Money / Planning / Accounting` in Personal View; `Finance / Operations / People & Finance` in Business View), fixed spatial order, with `Tenant Settings & IAM` and `Tenant Diagnostics` anchored at the bottom. Never mounts Catalog Admin links.
- **③ Functional Summary / KPI Cards (2–3 on One Row):** Carefully enriched for orientation and immediate action (see §12.5).
- **④ In-Place Detail & Review-Before-Commit Drawer:** Slide-over panel showing pinned control evidence (left accent border), exact balanced `Resulting Entry.Books Journal (Dr / Cr)`, reversibility note, and safe `Cancel` default alongside the primary confirm action.

### 12.3 The 4-Slot Module Workbench Contract
| Slot | Purpose | Self-Collapsing Rule |
| :--- | :--- | :--- |
| **1. Top Action Bar** | 1–3 high-frequency primary verbs (`+ New Bill`, `Draft Payment Batch`). Infrequent actions move to `More` or `Settings`. | Collapses completely when the caller holds zero create/mutate capabilities in the module. |
| **2. Functional KPI & Queue Strip** | 2–3 high-signal summary cards with icons, grounding context, and drill-down links, plus clickable operational queue filters. | Renders only metrics and queues backed by capabilities the caller holds. |
| **3. Domain Tabs** | Single-row classic underline tabs (`Supplier Bills`, `POs & Receipts`, `Payment Batches`, `Suppliers`). | Shell lands dynamically on the first permitted tab; tabs lacking `:read` are omitted (`*:lookup` alone never exposes management tabs). |
| **4. In-Place Detail / Review-Before-Commit Drawer** | Slide-over panel for record inspection, inline control evidence, and consequential accounting previews. | Replaces `window.confirm()` on consequential actions with affected records, totals, reversibility, and balanced `Dr / Cr` preview. |

### 12.4 Unauthenticated Auth Shell & Platform Catalog Administration Console
- **Unauthenticated Auth Shell (`packages/shared-ui/auth-shell.js`):** Centered single-column card (`max-width: 400–440 px`) on the shared neutral canvas, zero sidebar/top-bar chrome, full-width non-prod amber warning strip, persistent left-aligned `<label for>`, password-manager attributes (`autocomplete="username"`, `current-password`, `new-password`), accessible visibility toggle (`aria-label`/`aria-pressed`), `Enter` submission, preserved username on failed login, and calm inline error banner (`role="alert"`). Covers Tenant Sign In (with plain-language Operational vs. Admin Duty selection), Session Expired (preserving safe return path), and Tenant First-Time Setup / Password Reset. Catalog Administrator sign-in/setup is not part of this public Auth Shell; it is served only on the dedicated platform-admin host/origin at `/platform-admin` (ADR-0039).
- **Platform Catalog Administration Console (`public/systems.html` and `public/platform-admin.html`):** Served only on the configured platform-admin host/origin with dedicated `/api/v1/platform-admin/auth/*` login/setup and a host-only `SameSite=Strict` platform session cookie; tenant routes and assets are rejected on that endpoint and platform routes are rejected on the tenant endpoint (ADR-0039). Shares `packages/shared-ui/` tokens and `>= 7:1` contrast without any tenant entity/currency selector or Personal/Business toggle; displays an explicit `Platform Catalog Admin` badge; mounts the authoritative 7-tab workspace (ERP Systems, Catalog Security Audit with hash-chain Verify Integrity & NDJSON export, Database Inventory & Read-Only `catinv_...` API Credentials with one-time secret reveal, Pipelines & Signed Releases, Catalog Administrators, Global Defaults, Platform Diagnostics); and uses Review-Before-Commit confirmation dialogs for all destructive or cross-system promotions.

### 12.5 Visual Tokens, Minimal-Pill Discipline & Functional Summary Cards
- **Spacing Scale (non-linear, 16 px base):** `4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640, 768 px`.
- **Type Scale:** Fixed `px`/`rem` scale (never `em` for font size); two core weights (`400`/`500` normal, `600`/`700` bold/semibold); prose constrained to `45–75` characters per line; tabular numerals right-aligned on currency/numeric columns.
- **Color Scales & Theme Parity (Light & Dark):** Upfront HSL neutral and semantic scales (`100–900`) for both Light and Dark themes; zero pure `#000000` text; flipped status badge contrast preserving Entry's `>= 7:1` AAA contrast target (never below `4.5:1`); color never used as the sole indicator of meaning.
- **Minimal-Pill Discipline (Use Pills Absolutely Sparingly):** Rounded pills/badges MUST be used **absolutely sparingly** — reserved only for high-signal lifecycle statuses (e.g., `Posted`, `Overdue`, `Blocking`) or compact environment markers (`PROD`). **Never** use pills for navigation tabs (use sleek underline tabs), filter switchers (use compact dropdowns or clean segmented bars), or dense matrix/table cells (use structured full-bleed grid tiles or plain tabular text instead).
- **Functional Summary / KPI Cards (Purpose & Careful Enrichment):** Summary cards exist for **orientation and immediate action** — helping the operator answer *"what is my current position and where do I need to go next?"* in under 3 seconds. A bare label + single number adds little value and MUST NOT be shipped as decorative chrome. Keep every workbench to **2–3 high-signal cards on one row** and **carefully enrich** each card with:
  1. A subtle, domain-relevant **inline SVG icon** (with warning tint only when an exception or overdue state actually exists).
  2. One concise line of **grounding context** (e.g., account/bill/supplier counts, variance status, or GL tie-out note).
  3. One **functional drill-down link** (e.g., `Chart of Accounts →`, `POs & Receipts →`, `View Ledger →`) that jumps straight to the relevant tab or ledger.
  *Careful enrichment constraint:* never overload cards with multi-row tables, sparkline clutter, redundant metrics (`Total Records`), or pills — every extra element must directly serve orientation or navigation.
- **Equal-Weight Zero-Orphan Card Grids & Subgrid Alignment (`.v2-metrics-strip` & `.v2-balanced-card-grid`):** Card strips MUST maintain equal visual weight across peer cards without trailing `2 + 1` orphan holes or optical misalignment:
  - **3-card strips:** Transition directly from `3-across` (`> 760px`) to `1-across` stacked (`<= 760px`) so all 3 equal-peer cards always keep identical width and visual weight (never stretching a 3rd peer card to `2×` hero width).
  - **2-card & 4-card strips:** `2-across` / `2×2` down to `560px`, then `1-across` stacked.
  - **CSS Subgrid Track Locking & 1-Line Labels:** Enriched KPI cards use `grid-template-rows: subgrid` (`grid-row: span 3`) so headers, headline values, footer hairlines (`border-top: 1px solid var(--ux-border)`), and bottom-pinned `.v2-metric-link` drill-downs share exact horizontal tracks across sibling cards. Keep card labels concise enough to stay on 1 line so headers and dividing hairlines feel crisp and balanced.
- **Reusable Milestone Workflow Tracker (`packages/shared-ui/workflow-tracker.js`):** Multi-step accounting, approval, lodgement, and outbox workflows reuse `renderWorkflowProgressTracker()` and `renderExpandableWorkflowRow()` (native `<details>`, connected horizontal-to-vertical `<ol>` stepper with `completed`/`current`/`pending`/`warning`/`failed` states, `aria-current="step"`, quiet `6px` status tags, and structured `<dl>` details).
- **Auditor-Grade Enriched Audit Trail (`packages/shared-ui/audit-humanizer.js` & `v2-diagnostics-views.js`, `#1219`):** Audit trails NEVER dump raw JSON or internal machine keys into narrow table columns. Each row renders as an expandable `<details>` card showing plain-English action title, 1-line summary, actor + duty, and quiet `6px` Governance/SoD tag; expanding reveals a structured **Before → After** diff table, forensic `<dl>` fact sheet (including SHA-256 chain seal and paired SoD violation details), and a collapsed-by-default Raw JSON disclosure, paired with Category and Governance/SoD posture filters.

### 12.6 Role-to-UI Mapping Matrix
| Persona / Duty | Visible Shell & Sidebar | Top Action Bar & Domain Tabs | Consequential Action UX |
| :--- | :--- | :--- | :--- |
| **Personal / Solo Owner** | Simplified Personal groups (`Money / Planning / Accounting`), `Personal View` | Direct create/post CTAs; simplified plain-English labels | Direct single-step post via Review-Before-Commit preview drawer |
| **Business Maker** | Permitted Business operational workbenches | Create/Edit CTAs; `Submit for Approval` handoff verb | Preview drawer submits to Checker queue (no dead `Approve` button) |
| **Business Checker / Releaser** | Permitted approval & release workbenches | Approval/Release CTAs; queue strip filtered to pending items | Drawer pins inline control evidence (left accent border) + Dr/Cr preview |
| **Viewer / Auditor** | Permitted read-only workbenches | Slot 1 (Top Action Bar) collapses completely; read-only tabs | Inspection drawer only; restricted `access_tier` lines masked |
| **Tenant Admin Duty** | `Tenant Settings & IAM` + `Tenant Diagnostics` only (zero operational modules) | People & Access, Effective Access Tree, World Map, Traces & Audit | Live pre-save What-If preview & SoD Fixer Wizard |
| **Platform Catalog Admin** | Isolated `systems.html` 7-tab console (`Platform Catalog Admin` badge) | Infrastructure lifecycle, audit chain, DB inventory, pipelines | Structured Review-Before-Commit confirmation; one-time `catinv_...` reveal |

### 12.7 Interaction Ergonomics, Form Safety & Accessibility States
- **Keyboard & Motion:** Full `Tab`/`Shift-Tab`, arrow, `Escape`, and focus-restoration support across every table, tab strip, modal, and drawer; primary interactive hit targets `>= 44×44 px` (never below `24×24 px`); honor `prefers-reduced-motion` across all CSS transitions and programmatic scrolling.
- **Form Safety:** Persistent left-aligned labels above inputs; five explicit field states (Default, Focus, Filled/Read-Only/Disabled, Error, Validated); preserve user input on error; **never pre-fill financially risky defaults** (e.g., fixed-asset disposal proceeds, tax overrides, payment-release bank accounts).
- **Destructive-Action Hierarchy:** In-page destructive triggers use secondary/tertiary styling; bold solid red styling is reserved strictly for the final confirmation button inside the Review-Before-Commit drawer/dialog, with `Cancel` as the safe default.
- **Empty & Loading States:** Empty tables/lists must render clear, plain-English empty-state copy and a primary creation CTA (when permitted) — never stuck on `Loading...`.

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

### 13.1 UX Error Catalogue
| Condition / Error | HTTP / State | User-Facing Plain-English Behaviour | Recovery Path |
| :--- | :--- | :--- | :--- |
| **Session Expired** | `401` | Redirects calmly to Auth Shell with *"Your session has expired. Sign in again to continue."* | Preserves safe return-to hash/path after re-authentication |
| **Zero-Speculative-`403` Guard** | `403` | Capability composition prevents unauthorized buttons from rendering; if an API still returns `403`, show calm inline banner without raw error codes | Refresh capabilities or contact Tenant Admin |
| **Record-Level Soft SoD Block** | `409` / UI pre-check | Replaces `Approve` with calm explanation that the creator cannot approve their own record | One-click `Request Review` handoff |
| **Posting Preview Failure** | `400` / `422` | Highlights exact invalid form fields in-place while preserving all typed values | Fix highlighted field and re-open preview |
| **Outbox Delivery Delayed / Failed** | `Approved · Posting Delayed` / `Failed` | Displays clean semantic status pill on the record row (no raw stack traces or outbox SQL) | Tenant Admin inspects `Settings → Tenant Diagnostics` |

### 13.2 Native v2 Tenant Diagnostics
`Settings → Tenant Diagnostics` (`packages/shared-ui/v2-diagnostics-views.js`) provides four integrated diagnostic tabs without leaving the v2 shell:
1. **Module Health:** Live health and provisioning status of all 12 modules and outbox queues.
2. **System Overview & Blueprint:** Clickable Role Access Matrix, Inspect Any Permission, Permission → Screen World Map, and 12-Module Architecture Map (`settings:dag:read`).
3. **Request Traces:** Searchable, correlated request execution traces (`X-Request-Id`, `ADR-0014`).
4. **Audit Trail:** Filterable immutable tenant audit log with actor, action, resource, and timestamp details.

---

## 14. Test & Verification Matrix

### 14.1 Authoritative Test Suites
| Suite | Scope Verified | Command |
| :--- | :--- | :--- |
| [`test/architecture/ux/ui-capability-fuzz.test.js`](../../test/architecture/ux/ui-capability-fuzz.test.js) | Combinatorial UI capability fuzzing across valid per-module permission states (zero leaked tabs/CTAs, zero speculative `403`s) | `node --test test/architecture/ux/ui-capability-fuzz.test.js` |
| [`test/unit/auth/permission-graph.test.js`](../../test/unit/auth/permission-graph.test.js) | $G_{dep}$ transitive closure, $G_{sod}$ conflict detection, `buildPermissionTree()`, `hasFullDagPermission()` (`settings:dag:read`), and System Blueprint projections | `node --test test/unit/auth/permission-graph.test.js` |
| [`test/unit/auth/access-diagnostics.test.js`](../../test/unit/auth/access-diagnostics.test.js) | Effective access diagnostics, conflict explanations, and resolution advice | `node --test test/unit/auth/access-diagnostics.test.js` |
| [`test/architecture/module-registry/module-spec-standard-contract.test.js`](../../test/architecture/module-registry/module-spec-standard-contract.test.js) | Spec standard compliance, SVG safety/accessibility, `stateDiagram-v2` syntax, and link integrity | `node --test test/architecture/module-registry/module-spec-standard-contract.test.js` |

### 14.2 Acceptance Checklist for UX Changes
Whenever a developer adds or modifies a v2 screen, tab, CTA, KPI card, or permission mapping:
1. Verify all 5 Wave 4 Release Gates (§4.5) — including Krug's Trunk Test, WCAG 2.2 AA + AAA contrast (`>= 7:1`), Minimal-Pill Discipline, and Functional Summary Cards enrichment.
2. Update `src/models/auth/permission-graph.js` UI surface mappings so the Effective Access Tree, World Map, and Role Access Matrix stay 100% accurate.
3. Run `node --test test/architecture/ux/ui-capability-fuzz.test.js test/unit/auth/permission-graph.test.js` and ensure zero failures.
4. Confirm zero inline `onclick=` / `onchange=` handlers and zero raw `window.confirm()` calls.

---

## 15. Non-Goals, Boundaries & Future Extension Points

### 15.1 Explicit Non-Goals
- **No frontend-only security:** Hiding a tab or button in `/v2/` is a usability and safety measure, never a substitute for server-side authorization.
- **No persona-hardcoded UI branches:** Frontend components must never branch on hardcoded role names (e.g., `if (role === 'ap_clerk')`); always branch on resolved capabilities.
- **No raw outbox controls on operational workbenches:** Outbox plumbing belongs strictly in `Tenant Diagnostics`.
- **No Catalog Admin bleed into tenant sessions:** Never mount `systems.html` links inside the tenant sidebar.
- **No decorative pill sprawl or bare KPI cards:** Never use pills for tabs/filters/matrices and never ship bare label + number summary cards.

### 15.2 Verified Shell Primitives & Future Extension Points
- **Keyboard Command Palette (`⌘K` / `Ctrl+K`, implemented in `packages/shared-ui/v2-shell-primitives.js` & `apps/shell/public/v2/v2-shell.js`, #1051):** Capability- and `access_tier`-filtered quick jump across permitted workbenches and actions; never leaks unauthorised modules or restricted tiers.
- **High-Volume Bulk-Action Bar & 8-State Ergonomics (`packages/shared-ui/v2-shell-primitives.js`, `packages/shared-ui/drawer.js`, #1051):** Soft-SoD bulk selection evaluator with explicit skip counts (`N eligible · M skipped (self-authored)`), dirty-form navigation guard, `>250ms` CLS=0 loading / submit-lock / stale-409 conflict banner controller, RFC 4180 CSV export, `@media print` rules, and fail-closed `openLiveReviewBeforeCommitDrawer` balanced `Dr / Cr` preview verification.
- **Saved Filter Views:** Per-user URL-backed filter presets stored in `user_preferences`.
- **Pluggable `ext.*` Workbench Slots:** Extension-registered detail tabs and actions gated through the same `G_dep` / `G_sod` capability contract.
- **Jurisdiction UI Packs:** Pluggable regional label, date, and tax-field adapters extending the §3.2 matrix without duplicating workbench templates.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-22` | Initial UX architecture specification establishing "Even Over" principles, permission-composed workbenches, and Wave 4 quality standards. | `33b3fa7b` |
| `0.2` | `2026-12-22` | Added Unauthenticated / Auth Shell as a first-class Canonical Screen with `400–440 px` card and password-manager hygiene rules. | `9528618b` |
| `0.3` | `2026-12-22` | Reconciled spec with full codebase, WCAG 2.2 AA + Entry AAA contrast/target invariants, and 15-screen inventory. | `dfaf6dd0` |
| `0.4` | `2026-12-22` | Separated Platform Catalog Administration Console (`systems.html`) as dedicated 16th Canonical Screen per ADR-0005 / ADR-0021 / ADR-0022. | `e208470e` |
| `0.5` | `2026-12-22` | Added Legacy-to-Canonical 16-Screen Retirement Map and completed Stage 1 stop-the-bleeding reconciliation. | `d0b783b1` |
| `0.6` | `2026-12-22` | Documented `Entry.ERP` branding, collapsible sidebar, `?` Help button, Effective Access Tree, Dependency Charts, `settings:dag:read`, System Overview & Blueprint World Maps, and native v2 Diagnostics. | `2b682dcf` |
| `0.7` | `2026-12-23` | Codified Minimal-Pill Discipline (use pills absolutely sparingly). | `f1259897` |
| `0.8` | `2026-12-27` | Codified Functional Summary / KPI Cards purpose and careful enrichment standard. | `5729ed33` |
| `1.0` | `2026-12-27` | Upgraded specification to full conformance with the Entry.ERP Module Specification Standard (`\| Metadata \| Details \|` table, 16-section structure, 6-diagram UML Mermaid suite, embedded 1200×720 SVG wireframe, and Document History). | `main` |
