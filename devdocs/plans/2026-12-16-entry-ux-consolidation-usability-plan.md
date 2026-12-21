# Entry UX Consolidation & Usability Plan

<!-- lifecycle-metadata -->
> **Status:** `In Progress`
> **Owner:** entry.erp
> **Updated:** 2026-12-22
> **Roadmap Stage:** Cross-cutting UX Architecture & Usability Consolidation

**Repository:** `chrissherlock/entry`  
**Related Spec:** [entry-ux-architecture-spec.md](../../docs/specs/entry-ux-architecture-spec.md)  
**Related Audit:** `devdocs/audits/entry_full_audit_report.md` (Commit `2a963c5`)

---

## Executive Summary

This plan defines a unified UX and permission architecture for **Entry** that keeps the interface calm, action-first, and role-driven while making custom-role edge cases mathematically testable—and integrates the **4-Wave Security, Accounting, Outbox, and UX Remediation** milestones from the full codebase audit.

1. **Permission Model as Graph Theory:** Rather than scattering ad-hoc `if (user.can(...))` checks across the frontend, Entry's permissions are modeled as two overlaid graphs on the same set of permission nodes: a **Prerequisite DAG ($G_{dep}$)** for dependencies and an **Undirected SoD Conflict Graph ($G_{sod}$)** for Segregation of Duties. A role is valid if and only if it is downward-closed in $G_{dep}$ (an order ideal) and an independent set in $G_{sod}$ (checked after transitive closure so indirect conflicts are caught automatically). True submodules inherit user-permission ceilings from their parent module, whereas standalone operational modules (like Payables or Stock) sit as sibling roots with only a *system-level* posting link to `Entry.Books`.
2. **Combinatorics & Automated Testing:** Inside a single module, dependencies and SoD conflicts collapse a $2^k$ power set down to roughly **8–30 valid states** (currently **137 saveable per-module states** across the 11 modules in `sod-conflict-matrix.js`, tightening to **~90–100** once `domainRole` prerequisites are enforced). Because the UI is compositional, automated testing verifies the **sum** of valid states per module ($\sum V_i$) rather than the global Cartesian product ($\prod V_i$), backed by minimal invalid witnesses, a pairwise cross-module covering array, and Home/Sidebar presence checks.
3. **Account-Level Data Scoping (Payroll Confidentiality):** Account visibility stays out of feature RBAC (`permissions.js`) so it does not explode the permission space. Accounts instead carry a small, orthogonal `access_tier` attribute (`general`, `payroll`, `banking`, `executive`). Payroll posts aggregated summary journals via a `Payroll Clearing` account, cross-tier journals render **masked contra lines** so debits and credits stay balanced visually, and statutory whole-entity reports either require full CoA visibility or roll restricted tiers into an anonymized summary line.
4. **Structural Inference & CI Governance:** Most permission rules are derived automatically from `module:resource:action` grammar entailment, resource foreign-key `references` (auto-inheriting `:lookup`), and `controlRole` tags (`maker`, `checker`, `releaser`, etc.) for algebraic SoD rules. Automated CI guardrails enforce a self-describing permission schema, cycle detection, no-orphan cross-checks between backend routes and UI manifests, least-privilege runtime smoke tests, and a repo-root rule file (`AGENTS.md` / `CONTRIBUTING.md`).
5. **The Workbench Pattern, Controls-Driven UX & Screen Scope:** Combinatorial counts do **not** multiply the screens you build. Entry separates **Canonical Screens (16 total: 1 Unauthenticated Auth Shell + 14 Tenant Authenticated Screens [Home Workbench, 12 Module Workbenches, Tenant Settings / IAM] + 1 Platform Catalog Administration Console)**, **Visual Modes (~3–5 per module)**, and **Valid Combinatorial Test States (~10–30 per module)**. Each Module Workbench is assembled from four predictable slots—**Top Action Bar**, **Status & Queue Strip**, **Domain Tabs** (landing dynamically on the first permitted tab), and an **In-Place Detail Drawer**—using internal controls and `controlRole` metadata to drive clean handoffs, inline verification evidence, and graceful record-level SoD messaging.
6. **Extensibility, Custom Modules & Sole-Trader SoD:** Specialized third-party utilities and custom vertical modules integrate cleanly without polluting Entry's core schema or UI by combining **Service Principals**, **namespaced DAG extensions (`ext.*`)**, **`external_id`/idempotency keys**, **namespaced `JSONB` metadata**, **outbox-backed webhooks**, **declarative Workbench drawer cards**, and an **entity-level SoD mode** (`strict` vs. `SINGLE_OWNER` / `advisory`) for solo operators.

---

## 1. The Core Problem (Why Entry Feels Clunky Right Now)

Entry started as a focused, intuitive double-entry bookkeeping app and expanded into a full ERP suite. The underlying accounting engine is strong, but the user interface has grown to mirror the **internal system architecture** rather than the **people using it**—creating the classic "SAP problem" where powerful software feels overwhelming and stitched together.

Specifically, the friction comes from six concrete issues:

1. **Duplicate doors for the same job:** Overlapping UIs exist between the legacy monolith (`public/`) and newer satellite apps (`apps/`), such as three lease surfaces (`novated-lease.js`, `apps/leases/`, `apps/leasing/`) and split Payables, Assets, Loans, and Tax screens.
2. **Flat card-grid launcher:** The opening screen gives daily banking and once-a-year specialist modules equal visual weight and forces a navigation decision before showing the user any numbers or pending work.
3. **Database & plumbing leaking into the UI:** Everyday operators see manual outbox sync buttons (`Sync Outbox to Entry.Books`), inline GL account pickers on operational forms (Stock, Payroll), and technical onboarding jargon (*Financial Discovery Anchors*, *Starter Cutover*).
4. **Inconsistent maturity across modules:** Clicking from a dense 192 KB `Entry.Books` screen into 3–4 KB satellite pages with broken topbar shells (`UX-01`) or stub layouts (`UX-06`) feels like leaving the product and landing on a prototype.
5. **Overcrowded core screens & weak safety nets:** The top header holds too many competing controls, `Entry.Books → Operations` has become a catch-all tab, and consequential actions rely on `window.confirm()` (or lack inputs, such as Asset disposal hardcoding `proceedsCents: 0`).
6. **Incomplete Personal/Business presentation:** The launcher renders canonical `app.name` instead of `app.displayName`, breaking the Personal view on the very first screen.

---

## 2. Guiding UX Principles ("The Anti-SAP Filter")

* **One Entry experience, multiple work areas, one financial authority:** `Entry.Books` remains the strict general-ledger authority, but users should move across modules for hours without feeling like they are switching apps or databases.
* **Separate the engine from the steering wheel:** Never water down double-entry accounting rigor, but hide architectural seams and one-time accounting wiring during everyday data entry.
* **Usability before more features:** Pause net-new feature sprawl until the shared UX frame, P0 security/accounting fixes, and core daily workflows are intuitive enough for someone with zero accounting background.
* **Permission-composed, not persona-hardcoded:** Drive navigation, actions, and queues from the user's actual permissions so custom roles and Segregation of Duties (SoD) work automatically with zero dead buttons.
* **Progressive disclosure over permanent simplification:** `Personal View` vs. `Business View` changes terminology and default depth—never the underlying accounting truth—allowing users to reveal full Dr/Cr details whenever they want.

---

## 3. Target UX Architecture

### 3.1 Application Shells (Tenant Authenticated, Unauthenticated & Platform Catalog)

#### Tenant Authenticated Shell (Shared Across All 14 Tenant Authenticated Screens)

* **Slim Top Context Bar (Max 4 Regions):**
  1. `Entry` brand mark (returns to Home).
  2. **Active System Context:** Entity/book name, currency, and a prominent Environment badge (with a full-width amber warning strip in `Testing` / `Development`).
  3. **Workspace View Indicator:** `Personal View` or `Business View` with a clear explanation that it affects presentation only.
  4. **User Menu Popover:** Houses secondary controls (`My Preferences`, `Theme` [Light / Dark], `Timezone`, `Interactive Tutorials`, `User Manual`, `Settings`, `Sign Out`).
* **Persistent Left Sidebar:** Replaces the card-grid launcher everywhere. Grouped by user work area (`Money / Planning / Accounting` in Personal view; `Finance / Operations / People / Accounting` in Business view), with tenant `Settings` and tenant `Diagnostics` (Outbox Dead-Letter & tenant-scoped request traces) anchored at the bottom. Never mounts Platform Catalog Administration inside a tenant sidebar (ADR-0005 / ADR-0021).

#### Unauthenticated / Auth Shell (Tenant Sign In, Catalog Admin Sign In / Mandatory Reset, Session Expired, First-Time Setup)

So the logon flow never slips through the cracks as an orphan page, pre-authentication screens use a dedicated **Auth Shell** built on the exact same `packages/shared-ui/` visual tokens, form rules (Section 11.6), and WCAG 2.2 AA / Entry AAA standards (Section 11.9):

* **Centered `max-width` Card (`400–440 px`) on the Shared Canvas:** Avoid fluid 12-column grids; center a fixed `max-width` card on the soft cool HSL neutral canvas and only let it shrink when the viewport is narrower than the card.
* **Stripped Navigation:** Omit the persistent left sidebar and authenticated top-bar chrome completely so the screen has zero distractions—leaving only the `Entry` brand mark, the focused form, and clear recovery actions.
* **Pre-Auth Environment Awareness:** Render the full-width `Testing` / `Development` amber warning strip on the logon screen itself so nobody accidentally types production credentials into a test instance (or vice versa).
* **Form, Password-Manager & Error Hygiene:** Use persistent top labels (`<label for>`), `autocomplete="username"` / `autocomplete="current-password"` (or `new-password` on setup/reset), an accessible password visibility toggle, full keyboard/`Enter` submission, preserved username on failed login, and a calm inline error banner (`role="alert"`) instead of raw `401` responses.

#### Platform Catalog Administration Shell (`systems.html` — ADR-0005, ADR-0021, ADR-0022)

Catalog Administration operates on a **separate infrastructure security plane** (`catalog.db`) from tenant ERP sessions (`erp.db`):

* **Distinct Platform Context Bar:** Shares the exact `packages/shared-ui/` tokens and Light/Dark `>= 7:1` contrast standards, but displays an explicit **`Platform Catalog Admin`** badge with **no** tenant entity/currency or Personal-vs-Business switcher so operators never confuse cross-system infrastructure actions with a tenant workspace.
* **7-Tab Infrastructure Workbench:** Covers ERP Systems & Backup/Restore, Immutable Hash-Chained Catalog Security Audit (`ADR-0022`), Cross-System Database Inventory & One-Time `catinv_...` Read-Only API Credentials (`ADR-0021`), `DEV → TEST → PROD` Pipelines & Signed Releases, Catalog Administrators, Global Defaults, and Platform Diagnostics (`request-traces.html` + Version & Compatibility Matrix).

### 3.2 What Is a Workbench? (Action-First Workspace Pattern)

A **Workbench** is an action-first workspace organized around the tasks a person needs to finish today, rather than a passive screen of charts or a raw menu of database tables.

| Pattern | What It Shows | The Everyday UX Problem |
| :--- | :--- | :--- |
| **Card-Grid / Admin Panel** | A launcher of module tiles and CRUD tables mirroring your database schema. | Forces the user to click through 3–4 menus just to find out what is waiting on them. |
| **Classic Dashboard** | KPI cards, pie charts, and high-level summaries. | Tells you *that* something is overdue, but forces you to navigate somewhere else to actually deal with it. |
| **Workbench** | Live work queues, role-filtered actions, and in-place detail drawers. | Surfaces *what needs action right now* and lets you resolve it on the spot. |

In Entry, the Workbench pattern operates at two levels:

#### A. The Home Workbench (9 AM Landing Screen)

Replaces the card-grid directory with a calm, flat, ledger-inspired overview composed from the user's permissions:

1. **Headline Metrics Strip:** 3–4 border-separated KPI cells filtered by the user's permissions.
2. **Needs Attention Queue:** A single rolled-up list of actionable items pulled from permitted modules (e.g., draft bills and rejected items for an AP Clerk; pending approvals and unreconciled bank feeds for a Finance Manager)—or a 3-step plain-English setup checklist for brand-new/empty books.
3. **Your Workspaces:** Flat directory rows with plain-English descriptions and live status summaries.

#### B. The Module Workbench (One Canonical Screen per Domain)

Every permitted module opens as an **active workbench** (not a read-only detour) assembled from four predictable, permission-composed slots:

1. **Top Action Bar:** The 1–3 high-frequency verbs the user can *do* here (e.g., `+ New Bill`, `Draft Payment Batch`). Infrequent tasks live in `More` or `Settings`. If the user is read-only, this bar collapses away cleanly.
2. **Status & Queue Strip:** Clickable operational counters (e.g., *4 Drafts*, *7 Awaiting Approval*, *2 Overdue*) that act as instant filters on the list below—useful work queues rather than decorative charts.
3. **Domain Tabs:** The core surfaces of that module (e.g., *Bills*, *Payment Batches*, *Suppliers*). The shell automatically lands the user on the first tab their permissions allow.
4. **In-Place Detail Drawer:** Clicking a row opens the record, approval controls, or edit form in a slide-over panel so the user can work through ten items in a row without losing their place in the queue.

### 3.3 Key Interaction Patterns

* **Everyday Entry vs. Accounting Operations (`Entry.Books`):** Split Transactions into *Everyday Transactions* (Expense, Income, Transfer) and *Accounting Operations* (Manual Journals, Adjusting Entries, Accruals, Reversals). Give Chart of Accounts a split-pane hierarchy + persistent detail view.
* **GL-Free Operational Forms:** Move Inventory, Payroll, Payables, and Assets GL account mappings into `Settings → Accounting Configuration` (configured once, overridable by authorized users).
* **Review-Before-Commit Drawer:** Replace `window.confirm()` on consequential actions (approvals, payment batches, payroll runs, asset disposals, period closes) with a structured slide-over preview showing affected records, totals, reversibility, and the exact **Resulting Entry.Books Journal (Dr / Cr)**.
* **Plain Business Statuses (No Outbox Plumbing):** Use consistent semantic pills (`Saved (Draft)`, `Awaiting Approval`, `Approved · Posting Delayed`, `Approved · Posted to Books`, `Failed`). Move technical outbox retry controls strictly to `Administration`.
* **Treasury Physical vs. Virtual Allocations:** Model and display virtual savings buckets as allocations nested inside one physical bank/offset account—never as separate bank accounts with duplicated balances.

### 3.4 Canonical Screens vs. Visual Modes vs. Combinatorial Test States

Because each Module Workbench is composed dynamically from `GET /api/v1/me/capabilities`, combinatorial permission counts do **not** multiply the number of screens you have to design or code:

| Layer | Exact Scale in Entry | What It Actually Is | How You Use It |
| :--- | :--- | :--- | :--- |
| **Canonical Screens** | **16** *(1 Unauthenticated Auth Shell + 14 Tenant Authenticated Screens [Home Workbench, 12 Module Workbenches, Tenant Settings / IAM] + 1 Platform Catalog Administration Console)* | The actual UI views designed and built (plus shared-token utility surfaces: Onboarding Wizard, Tutorials, User Manual). | Your build list—every job (from sign-in to daily ledger work to platform catalog operations) has one door. |
| **Visual Modes per Screen** | **~3–5 per module** (e.g., *Maker*, *Checker*, *Releaser*, *Read-Only*, *Config*) | Distinct visual shapes the same screen takes when inspected by eye. | What you design for and spot-check in the browser. |
| **Valid Combinatorial States** | **137 currently saveable** *(~90–100 after `domainRole` prerequisites)* | Every legal subset of permissions inside each module. | What the automated Node/Playwright test suite runs through to verify zero dead tabs, empty bars, or `403`s. |

### 3.5 Worked Example: Payables Workbench Across Four Visual Modes

This walkthrough demonstrates how **one canonical Payables Workbench** (`apps/payables/`) adapts dynamically across four distinct visual modes—**Maker**, **Checker**, **Releaser**, and **Read-Only Auditor**—using the exact same four-slot layout driven by `GET /api/v1/me/capabilities`.

#### Mode 1: Maker (AP Clerk)

* **Effective Capabilities:** `payables:bill:create`, `payables:bill:edit`, `payables:batch:draft` *(plus inferred `payables:bill:read`, `payables:batch:read`, `payables:supplier:lookup`, `books:tax_code:lookup`)*.
* **SoD Boundary:** Cannot approve bills or release payment batches.

```text
PAYABLES                                           [ + New Bill ]  [ Draft Payment Batch ]
──────────────────────────────────────────────────────────────────────────────────────────
[ 4 Drafts ]   [ 2 Rejected ]   [ 9 Awaiting Approval ]   [ 3 Due This Week ]

[ Bills ]   Payment Batches
──────────────────────────────────────────────────────────────────────────────────────────
Supplier           Ref         Due Date    Amount       Status
Acme Office Co.    INV-4091    18 Dec      $1,240.00    Saved (Draft)
Bright Logistics   BL-882      19 Dec      $4,850.00    Rejected · Fix Needed
...
```

* **Default Landing Tab:** `Bills` (default filter: *Drafts & Rejected* so unfinished work is front and center).
* **What's Hidden (Anti-SAP & SoD):** `Suppliers` tab is hidden if the clerk only holds `payables:supplier:lookup` (they can pick existing suppliers in the New Bill dropdown without `403`s or bank-edit controls); no `Approve` or `Release` buttons appear anywhere; no GL expense-account picker on the bill form.
* **In-Place Drawer:** Clicking `BL-882` opens the bill editor with the Checker's rejection note pinned at the top and a `Resubmit for Approval` button.

#### Mode 2: Checker (Approver / Finance Manager)

* **Effective Capabilities:** `payables:bill:approve` *(plus inferred `payables:bill:read`, `payables:supplier:lookup`)*.
* **SoD Boundary:** Cannot create/edit bills or release payment batches.

```text
PAYABLES
──────────────────────────────────────────────────────────────────────────────────────────
[ 9 Awaiting Your Approval ]   [ 3 Overdue ]   [ 14 Approved This Week ]

[ Bills ]
──────────────────────────────────────────────────────────────────────────────────────────
Supplier           Ref         Due Date    Amount       Status
CloudHost Pty Ltd  CH-9921     20 Dec      $3,200.00    Awaiting Approval
Northside Legal    NL-104      22 Dec      $8,500.00    Awaiting Approval
...
```

* **Default Landing Tab:** `Bills` (automatically filtered to *Awaiting Approval*).
* **Top Action Bar:** Collapses away cleanly because a Checker isn't creating records—keeping the approval queue at the very top of the viewport.
* **In-Place Drawer (Review-Before-Commit):** Clicking `CH-9921` opens the slide-over preview showing the invoice attachment, PO match status, **Resulting Entry.Books Journal** (`Dr Cloud Infrastructure Expense $2,909.09 / Dr GST Paid $290.91 / Cr Accounts Payable $3,200.00`), and footer actions `[ Approve Bill ]` / `[ Request Changes ]`.

#### Mode 3: Releaser (Treasury / Payment Authorizer)

* **Effective Capabilities:** `payables:batch:release` *(plus inferred `payables:batch:read`, `treasury:account:lookup`)*.
* **SoD Boundary:** Cannot create bills, edit supplier bank details, or approve individual bills *(a sparse edge-case role with no `payables:bill:read`)*.

```text
PAYABLES
──────────────────────────────────────────────────────────────────────────────────────────
[ 2 Batches Ready to Release ]   [ 1 Released Today ]

[ Payment Batches ]
──────────────────────────────────────────────────────────────────────────────────────────
Batch ID        Source Account    Bills    Total Amount   Status
PAY-2026-12A    Operating Bank    12       $24,680.00     Approved · Ready
PAY-2026-12B    Operating Bank    4        $6,120.00      Approved · Ready
...
```

* **Dynamic Default Landing Tab:** Because the Releaser lacks `payables:bill:read`, the shell **skips `Bills` completely** and lands straight on `Payment Batches`—zero `403` errors, zero dead tabs.
* **Top Action Bar:** Collapses away cleanly.
* **In-Place Drawer (Review-Before-Commit):** Clicking `PAY-2026-12A` shows the batch summary, source bank account (`Operating Bank`), payment count, reversibility warning, and **Resulting Entry.Books Journal** (`Dr Accounts Payable $24,680.00 / Cr Operating Bank $24,680.00`), with `[ Release Batch & Generate Payment File ]`.

#### Mode 4: Read-Only Auditor

* **Effective Capabilities:** `payables:bill:read`, `payables:batch:read`, `payables:supplier:read`.
* **SoD Boundary:** Zero write, approve, or release permissions.

```text
PAYABLES
──────────────────────────────────────────────────────────────────────────────────────────
[ 4 Drafts ]   [ 9 Awaiting Approval ]   [ 142 Posted to Books ]

[ Bills ]   Payment Batches   Suppliers
──────────────────────────────────────────────────────────────────────────────────────────
Supplier           Ref         Due Date    Amount       Status
CloudHost Pty Ltd  CH-9921     20 Dec      $3,200.00    Approved · Posted to Books
...
```

* **Top Action Bar:** Omitted completely—no empty bar, no row of greyed-out buttons.
* **Domain Tabs:** All three operational tabs (`Bills`, `Payment Batches`, `Suppliers`) are visible for full inspection.
* **In-Place Drawer:** Clicking any record opens a read-only inspection view with the full approval audit trail (who created, approved, and released, with timestamps) and a clickable link to the posted `Entry.Books` journal.

#### Summary: One Screen, Four Shapes

| Workbench Slot | Maker (AP Clerk) | Checker (Approver) | Releaser (Treasury) | Read-Only Auditor |
| :--- | :--- | :--- | :--- | :--- |
| **Top Action Bar** | `+ New Bill`, `Draft Batch` | *Collapsed* | *Collapsed* | *Collapsed* |
| **Default Landing Tab** | `Bills` (Drafts / Rejected) | `Bills` (Awaiting Approval) | `Payment Batches` (Ready) | `Bills` (All) |
| **Visible Tabs** | `Bills`, `Payment Batches` | `Bills` | `Payment Batches` | `Bills`, `Payment Batches`, `Suppliers` |
| **Drawer Primary Action** | `Save` / `Submit` | `Approve` / `Request Changes` | `Release Batch` | *None (Audit & GL Drill-Down)* |

### 3.6 Controls-Driven UX (Using SoD & Internal Controls to Shape the UI)

Most ERPs treat Segregation of Duties and internal controls purely as **negative walls** (disabled buttons, cryptic `403` errors, and hidden rules discovered only after clicking). Because Entry models `controlRole` (`maker`, `checker`, `releaser`, `custodian`, `observer`) directly in the permission graph, internal controls should **actively shape the workspace** around what the user is responsible for:

1. **Turn SoD Walls Into Clean Handoffs:** A Maker never stares at a greyed-out `Approve` button. Knowing their `controlRole`, the UI replaces dead actions with the exact handoff verb (`Submit for Approval`) and a lightweight status indicator (*"Waiting on Checker"*). On the receiving side, the Checker's workbench queue automatically filters out items they cannot sign off on, so their inbox only shows work they can genuinely act on.
2. **Surface Control Evidence Inline in the Detail Drawer:** Internal controls are about *what* needs verifying, not just *who* clicks a button. Pin relevant control checks directly at the top of the Checker's or Releaser's Detail Drawer—for example, `3-Way Match Verified (PO + Receipt + Bill)`, `Within Delegated Limit`, or an amber alert `Supplier bank details changed 2 days ago — verify before release`—so approvers never have to hunt across three other screens to approve safely.
3. **Make Record-Level ("Soft") SoD Self-Explanatory:** In smaller businesses, a user may legitimately hold both `create` and `approve` permissions, with a record-level rule preventing them from approving *their own* entry. Instead of letting them click `Approve` and throwing an error, the drawer replaces the button with a calm inline explanation (*"You created this bill, so a second approver is needed"*) paired with a one-click `[ Request Review ]` action.
4. **Capture Audit Trails as a Natural Byproduct:** Because the UI knows which control gate a user is standing at, it only prompts for the specific evidence that gate requires (e.g., a brief rejection note when a Checker sends a bill back, or a batch verification summary for a Releaser), keeping forms clean for everyone else while producing an auditor-ready trail automatically.

---

## 4. Role-First Workflow Map (Full Domain & Governance Coverage)

To ensure all 12 Module Workbenches, Home, and Settings / IAM are designed around real daily jobs rather than database tables, workflows are separated by **rhythm** (Daily vs. Periodic) and filtered by **what to hide**.

### 4.1 Core Operational & Governance Archetypes

| Formal Role | Daily Workflows *(Action Bar + Work Queue)* | Periodic Workflows *(Secondary Tabs / Scheduled)* | What to Hide *(Anti-SAP Filter)* |
| :--- | :--- | :--- | :--- |
| **Personal / Household User** | Record expense, income, or transfer; attach receipt (with PDF/OCR extraction); check everyday & offset balances; pay upcoming bills. | Match bank transactions; review home loan interest audit, novated lease savings/deed settlements, and investment holdings; check budget & net worth. | Debits/credits, GL account numbers, control accounts, journal batches, outbox status. |
| **Sole Trader / Small Business Owner (`SINGLE_OWNER`)** | Enter bills, customer invoices, and receipts directly; match bank feeds; pay suppliers; check cash position & BAS estimate (advisory SoD, single-step save/post). | Reconcile bank/card accounts; prepare BAS/GST; review P&L, Balance Sheet, loans, leases, and fixed assets; export pack for accountant. | Blocking Maker/Checker self-review walls, raw outbox retry plumbing, multi-user enterprise IAM clutter. |
| **AP Clerk (`Entry.Payables`)** | Enter supplier bills from email/PDF; match bills to POs/receipts; maintain suppliers; assemble draft payment batches. | Review supplier aging; reconcile supplier statements; chase stuck approvals. | Payment release (SoD), GL expense-account pickers (default by supplier/category), outbox sync. |
| **AR Clerk (`Entry.Receivables`)** | Create & send customer invoices; issue credit notes / source invoice adjustments; record & match cash settlements; follow up overdue invoices. | Send monthly customer statements; review AR aging; flag doubtful debts. | Control-account wiring, revenue-recognition rules, period locking, outbox sync. |
| **Payroll Officer (`Entry.Pay`)** | Maintain employee records; prepare pay run; review gross-to-net & exceptions; issue payslips. | Superannuation & tax filings; payroll summaries; year-end statements. | Picking 5+ GL wage/liability/clearing accounts on every pay run. |
| **Stock / Operations Clerk (`Entry.Stock`)** | Receive stock; issue/consume items; transfer between locations; record inventory adjustments with reason codes. | Stocktakes & cycle counts; record shrinkage/discrepancies; check low-stock alerts. | Inventory asset, COGS, and shrinkage GL mappings on the new-SKU form; company-wide P&L. |
| **Bookkeeper / GL Accountant (`Entry.Books`)** | Categorize & match bank feeds; post/fix routine journals; clear reconciliation exceptions. | Bank/card reconciliations; BAS/GST & tax workpapers; accruals/prepayments; depreciation runs. | DevOps/deployment pipelines, environment promotion, raw outbox retry & request-trace controls. |
| **Controller / Approver / Owner (`DUAL_DUTY`)** | Review & approve pending bills, payment batches, payroll runs, and journal drafts with inline control evidence; check cash position & alerts. | Close fiscal periods; review P&L, Balance Sheet, Cash Flow; oversee loans, leases, investments, budgets, and control-account tie-outs. | High-volume data-entry forms (keep approvals, variances, and exceptions front & center). |
| **Tenant ERP Administrator (`Admin Duty`, `erp.db`)** | Manage tenant users, per-module roles, Service Principals, and SoD conflicts; inspect tenant failed accounting deliveries and tenant-scoped request traces; configure module & posting defaults. | Review tenant audit trails; manage entity UI profile (`Personal` vs. `Business`), governance mode (`SINGLE_OWNER` vs. `DUAL_DUTY`), and cutover controls. | Keep tenant admin separated from day-to-day operational workbenches; never expose Catalog-plane systems, global defaults, or cross-system inventory (ADR-0005 / ADR-0021). |
| **Catalog Administrator (`Platform / Infrastructure Plane`, `catalog.db`)** | Provision/clone/archive ERP systems & module DBs; inspect cross-system Database Inventory (`ADR-0021`); manage `catinv_...` read-only inventory tokens; inspect Platform Diagnostics & module health. | Execute `DEV → TEST → PROD` signed release promotions & `.zip` backups/restores; search, verify hash-chain integrity, and export NDJSON from Catalog Security Audit (`ADR-0022`); manage Catalog Admins & Global Defaults. | Never expose tenant ledger/financial data inside Catalog Admin; never leak physical DB file paths or raw bearer secrets after one-time reveal. |

### 4.2 Specialist Module & External Roles

| Specialist / External Role | Daily / Engagement Workflows *(Action Bar + Work Queue)* | Periodic Workflows *(Secondary Tabs / Scheduled)* | What to Hide *(Anti-SAP Filter)* |
| :--- | :--- | :--- | :--- |
| **Treasury / Cash & Debt Manager (`Entry.Treasury`, `Entry.Loan`)** | Ingest & match bank feeds; manage physical vs. virtual offset allocations; execute inter-account transfers; **release** approved payment batches (Releaser SoD role); monitor cash forecast. | FX revaluation; home/commercial loan daily interest & offset audit; redraw/refinance reviews; treasury control tie-outs. | AP bill creation, supplier bank-detail edits (SoD), manual GL journal plumbing, outbox sync. |
| **Asset & Lease Administrator (`Entry.Assets`, `Entry.Lease`)** | Capitalise fixed assets; onboard commercial (AASB 16) or novated leases; record lease payments, CPI/modifications, asset disposals (explicit proceeds input), and deed settlements. | Run depreciation & amortisation schedules; IBR curve & CPI resets; AASB 16 disclosure schedules & current/non-current reclassifications; novated FBT year-end reconciliation. | Hardcoded `$0` disposal defaults, raw GL RoU/depreciation mappings on daily forms, outbox sync. |
| **Project / Job Costing Manager (`Entry.Projects`)** | Manage active projects; log & approve time and materials; track WIP and budget burn; trigger milestone billing handoffs. | Project profitability & variance reviews; WIP-to-revenue/COGS closeout; budget re-forecasting. | Company-wide P&L, bank balances, `access_tier: payroll` salaries, GL clearing accounts. |
| **Investment / Portfolio Manager (`Entry.Investments`)** | Record buy/sell trades (`investment.trade_buy` / `trade_sell`), dividends/distributions, corporate actions, and portfolio cash transfers; monitor live valuation. | Inspect individual tax lots & parcel selection; review CGT realised gain/loss statements; year-end distribution/AMMA statements & rebalancing. | Operational AP/AR/Payroll, raw GL clearing pickers on trade entry, outbox sync. |
| **External Tax / BAS Agent (`Entry.Tax` + Read-Only `Entry.Books`)** | Review GST/BAS coding exceptions; inspect effective-dated tax-code provenance; drill down from tax lines into posted journals and source receipts/invoices. | Prepare & lock BAS/IAS snapshots; review cash-basis GST adjustments, FBT, and year-end tax workpapers; export statutory schedules. | Operational create/edit/approve buttons (AP/AR/Stock/Payroll), IAM admin, outbox retry controls. |
| **Internal / External Auditor (Read-Only Observer)** | Inspect posted journals, Maker/Checker/Releaser approval provenance, immutable audit trails, control-account tie-outs, and attached source evidence. | Period-end Trial Balance & financial statement tie-out; SoD compliance & waiver review; export audit evidence packs. | All Top Action Bars, create/edit/approve/release buttons, and disabled greyed-out controls. |

---

## 5. QA Persona Deck & UX Stress-Test Role Matrix

Because the UI is permission-composed, testing only against neat textbook roles misses real-world boundary conditions. Every new or upgraded screen should be verified against this expanded **QA Persona Deck** (seeded as dev/staging test accounts and prototype presets), covering both **specialist module roles** and **structural stress-test shapes**.

### 5.1 Specialist Module Roles

| Test Role | Representative Permission Bundle | Daily Focus & Workflows | What to Verify in the UI |
| :--- | :--- | :--- | :--- |
| **Treasury / Cash Manager** | `treasury.*`, `loans.view`, `fx.manage`, `reports.cashflow` | Bank feeds, physical vs. virtual offset allocations, inter-account transfers, cash forecasting, FX revaluation. | Virtual allocations never duplicate physical balances; unmatched feed count surfaces on Home. |
| **Project Manager** | `projects.*`, `stock.usage`, `reports.project_profitability` | Project budgets, WIP, milestones, logging time & materials. | Can manage project costs without seeing company-wide P&L, bank balances, or payroll. |
| **Asset & Lease Administrator** | `assets.*`, `leasing.*`, `loans.view` | Capitalizing fixed assets, depreciation schedules, asset disposals, commercial & novated leases. | Disposal prompts for actual proceeds; depreciation shows a review-before-commit preview; single canonical lease UI. |
| **Investment / Portfolio Manager** | `investments.*`, `treasury.view`, `reports.capital_gains` | Managing holdings, recording buy/sell trades, inspecting individual tax lots & realised gains. | Trade form previews calculated value & fees; tax lots render individually rather than just securities. |
| **External Tax / BAS Agent** | `tax.*`, `reports.*`, `books.read`, `coa.read` | Reviewing tax periods, BAS snapshots, workpapers, and drilling down into ledger lines. | Full read/drill-down into Books and Reports without exposing operational write buttons (AP/Stock/Payroll). |

### 5.2 Structural UX Stress-Test Roles

| Stress-Test Role | Representative Permission Bundle | Boundary Condition Tested | Failure Modes to Catch |
| :--- | :--- | :--- | :--- |
| **Read-Only Auditor** | `books.read`, `reports.read`, `coa.read`, `audit.read`, `payables.read` | **Zero write/approval rights** across multiple modules. | Empty action bars leaving awkward whitespace; disabled/greyed-out buttons instead of cleanly omitted actions; broken drill-downs. |
| **Single-Task / Micro-Permission User** | `stock.receive` *(or `projects.log_time` only)* | **Ultra-sparse state** (only 1 module and 1–2 verbs). | Sidebar looking broken or barren; user forced through an empty Home screen instead of getting straight to their single daily job. |
| **Multi-Hat Office Manager** | `payables.*`, `receivables.*`, `payroll.prepare`, `books.everyday_entry`, `treasury.match` | **High daily volume across 4+ modules** (typical SMB reality) without admin/close rights. | *Needs Attention* queue becoming noisy or unprioritized; sidebar clutter; unclear visual hierarchy on Home. |
| **SoD-Split Hybrid (Custom Role)** | `stock.receive`, `payables.enter_bill` *(no `payables.add_supplier`, no `payables.approve_bill`)* | **Cross-module custom role** with strict Segregation of Duties boundaries. | Dead-end forms (e.g., letting a user start a bill for a new supplier they aren't allowed to create); confusing `403` errors instead of clean UI omission. |
| **Full-Access Owner / Super-Admin** | `*` (All modules, approvals, accounting, and admin) | **Maximum density** (the ultimate anti-SAP stress test). | Sidebar turning into a wall of 15+ links; Home screen overflowing with low-priority alerts; Admin/DevOps tools bleeding into daily finance views. |

---

## 6. Custom Role Resilience & Combinatorial Testing Strategy

Because administrators can combine fine-grained permissions into arbitrary custom roles, the UI must be **structurally incapable of breaking** on unusual permission sets rather than relying on manual QA for every permutation.

### 6.1 Formal Graph Model: Prerequisite DAG + SoD Conflict Graph

Entry's permission model consists of **two overlaid graphs on the same vertex set** $V$ (permissions):

1. **Prerequisite DAG** $G_{dep} = (V, E_{dep})$: Directed edges $(u \rightarrow v)$ meaning *"granting $u$ requires $v$."* Because a single permission can require multiple parents (e.g., both a module read and a cross-module `*:lookup`), this is a true **Directed Acyclic Graph (DAG)** rather than a strict tree.
2. **SoD Conflict Graph** $G_{sod} = (V, E_{sod})$: Undirected edges $\{u, v\}$ meaning *"$u$ and $v$ cannot coexist in the same role."*

A role $R \subseteq V$ is **valid** if and only if it is:

* **Downward-closed in $G_{dep}$** (an *order ideal*): for every $u \in R$, all reachable prerequisites of $u$ are also in $R$.
* **Independent in $G_{sod}$** (an *independent set*): no edge in $E_{sod}$ has both endpoints in $R$.

Model prerequisites directly in `src/models/auth/permissions.js`:

```js
'payables:bill:create': { requires: ['payables:bill:read', 'payables:supplier:lookup'] },
'payables:bill:approve': { requires: ['payables:bill:read'] },
'payables:batch:release': { requires: ['payables:batch:read', 'treasury:account:lookup'] }
```

**Why Graph Theory Resolves the Custom-Role UI Problem:** Most ERPs scatter hundreds of ad-hoc `if (user.can(...))` checks across the frontend and hope administrators never combine the wrong checkboxes. Replacing ad-hoc checks with two formal adjacency lists gives Entry four architectural guarantees:

* **Structural correctness via order ideals:** Enforcing downward-closed subsets prevents half-built forms and broken dropdowns before a user can ever hit a `403`.
* **Automatic indirect SoD enforcement:** Checking the transitive closure of $R$ against $E_{sod}$ catches indirect Segregation-of-Duties violations (if $A$ requires $B$, and $B$ conflicts with $C$, then $A$ implicitly conflicts with $C$) automatically, even across modules.
* **Tractable verification:** Graph decomposition (combined with orthogonal `access_tier` data scoping) turns an intractable $2^N$ UI state space into a few hundred fast, deterministic tests.
* **Single source of truth across the stack:** The exact same graph definition drives the Admin Role Editor, the interactive DAG explorer, the `GET /api/v1/me/capabilities` resolver, and CI acyclicity (Kahn's algorithm / DFS) and invariant checks—so docs, UI, and backend cannot drift apart.
* **Pairing math with human clarity:** Graph theory guarantees the interface never breaks or contradicts itself; pairing it with the Role-First Workflow Map (Section 4) and Anti-SAP principles (Section 2) ensures the screens that *do* appear feel effortless to use at 9 AM.

### 6.2 Parent-to-Submodule Dependencies

Keep **system/entity dependencies** strictly separate from **user-permission dependencies**:

* **System / Entity Dependency:** An operational module (e.g., *Payables*) requires `Entry.Books` to be enabled for the organization so transactions can post to the ledger.
* **User-Permission Dependency:** Operational clerks (e.g., AP Clerk, Stock Clerk) must **not** require direct `Entry.Books` read/write permissions just to use their operational module, preserving least privilege and SoD.
* **True Submodule Coupling:** Where a submodule lives directly inside a parent domain (e.g., *Bank Reconciliation* under `Entry.Books`, or *Novated Leases* under `Leasing`), apply tiered parent-to-child permission gating. This prunes the valid state space sharply:

$$V_{tree} = \sum_{p \in V_P} \prod_{j=1}^{k} V_{S_j}(p)$$

### 6.3 Lookup vs. Management Read Split

Prevent broken form dropdowns (`403 Forbidden` when populating pickers) by separating reference lookups from full record management:

* **Full Read (`*:read`):** Grants access to management tables, sensitive fields (bank details, payment terms), and full record history.
* **Reference Lookup (`*:lookup`):** Returns minimal `{ id, name, status }` payloads strictly for form pickers, automatically implied by any write/approval permission that references that entity.

### 6.4 Self-Collapsing UI Chrome Rules

Every UI slot in the Module Manifest declares its visibility rule (`anyOf` / `allOf`) and collapses cleanly to zero when empty:

* **Sidebar Groups:** Hidden completely if 0 child modules are visible.
* **Module Links:** Visible if the user holds *any* read, action, or approval capability in that module.
* **Dynamic Default Landing Tab:** Opening a module automatically lands on the **first tab the user is authorized to view**—never a hardcoded Tab 1 that triggers a `403`.
* **Top Action Bar:** Omitted entirely when the user has 0 write/action capabilities (no empty bar, no row of disabled buttons).
* **Zero-Permission Fallback:** An authenticated user with 0 module permissions receives a calm *"No workspace access assigned yet—contact your administrator"* state instead of a blank screen.

### 6.5 Combinatorial Permission Testing & Fuzz Invariants

With $N$ fine-grained permissions across $M$ modules, the raw power set ($2^N$) and even the valid global Cartesian product ($\prod V_i$, currently $7.2 \times 10^{12}$ across `MODULE_ROLE_CATALOG`) cannot be brute-forced. Because the UI is **compositional**, we decompose testing from a product into a **sum** across four fast automated suites (`test/ui-capability-fuzz.test.js`):

1. **Exhaustive Valid Per-Module Tests ($\sum_{i=1}^{M} V_i$):** Generate and test *every* valid permission subset (order ideals in $G_{dep}$ that are independent sets in $G_{sod}$) inside each module independently (**137 saveable states today; ~90–100 after tightening `domainRole` prerequisites**).
2. **Minimal Invalid Witnesses ($O(E_{dep} + E_{sod})$):** Deterministically test 1 minimal failing case per dependency edge (`B` without `A`), 1 per intra- or cross-module SoD conflict rule (**11 rules in `SOD_CONFLICT_RULES`**), and indirect SoD conflicts via transitive closure.
3. **Cross-Module Pairwise (2-Way) Covering Array:** Guarantee every valid `(Module A state, Module B state)` pair appears together at least once on the Home Workbench and Sidebar.
4. **Randomized Fuzz Suite (200–500 custom roles):** Assert five hard UI invariants on every generated bundle:
   * **No dead doors:** Every rendered sidebar link resolves to an authorized landing tab (zero `403`s on navigation).
   * **No broken forms:** Every rendered Action Bar button has all backend write *and* `*:lookup` prerequisites satisfied.
   * **No empty chrome:** Zero empty sidebar groups, zero empty action bars, and zero empty tab bars render.
   * **Zero-permission safety:** Empty capability sets render the clean fallback state.
   * **SoD integrity:** No custom role passing `sod-conflict-matrix.js` ever renders conflicting action pairs on the same workbench.

### 6.6 Visual Permission DAG & Interactive Explorer

Entry's permission model is structured as a **Prerequisite DAG ($G_{dep}$) with overlaid SoD Conflict edges ($G_{sod}$)**, paired with an orthogonal account data-scoping filter.

#### Single-Module DAG (Illustrative: Payables)

```text
[payables:bill:read] (Root — unlocks Payables workbench)
 │
 ├── [payables:bill:create] ──────────┐
 │    ├── [payables:bill:edit]        │ (multiple parents: requires BOTH
 │    └── [payables:batch:draft]      │  bill:read AND supplier:lookup)
 │         ║                          ▼
 │         ║ != SoD Conflict   [payables:supplier:lookup] (id + name only)
 │         ║
 ├── [payables:bill:approve]
 │         ║
 │         ║ != SoD Conflict
 │         ║
 ├── [payables:batch:release] ── ─ ─ ─► [treasury:account:lookup] (cross-module lookup)
 │
 ├── [payables:supplier:read]
 │    └── [payables:supplier:manage] (!= SoD with batch:release)
 │
 └── [payables:config:manage] (GL defaults — independent of SoD branches)
```

#### Cross-Module Structure (Parent → Submodule vs. Independent Workbenches)

```text
ENTRY USER-PERMISSION GRAPH
 │
 ├── Entry.Books (Parent)
 │    ├── Everyday Transactions (expense / income / transfer)
 │    ├── Manual & Adjusting Journals
 │    ├── Bank Reconciliation
 │    ├── Period Close & Locking
 │    └── Financial Statements
 │
 ├── Leasing (Parent)
 │    ├── Commercial Leases
 │    └── Novated Leases
 │
 ├── Payables (Sibling Root)     ── ─ ─ ─► [System-level posting to Books]
 ├── Receivables (Sibling Root)  ── ─ ─ ─► [System-level posting to Books]
 ├── Payroll (Sibling Root)      ── ─ ─ ─► [System-level summary posting to Books]
 ├── Treasury (Sibling Root)     ── ─ ─ ─► [System-level posting to Books]
 ├── Loans (Sibling Root)        ── ─ ─ ─► [System-level posting to Books]
 ├── Stock (Sibling Root)        ── ─ ─ ─► [System-level posting to Books]
 ├── Assets (Sibling Root)       ── ─ ─ ─► [System-level posting to Books]
 ├── Projects (Sibling Root)     ── ─ ─ ─► [System-level posting to Books]
 ├── Tax / BAS (Sibling Root)    ── ─ ─ ─► [System-level posting to Books]
 └── Investments (Sibling Root)  ── ─ ─ ─► [System-level posting to Books]

Legend:
 ├──  User permission requires parent permission (G_dep)
 ─ ─► System/outbox dependency only (user does NOT need Books access)
```

#### Orthogonal Account Data-Scoping Filter

```text
Permission DAG + SoD Graph            Data-Scoping Filter (Row-Level)
──────────────────────────────        ───────────────────────────────
"Can I open Chart of Accounts      +  [✓] General (visible)
 or view Journal Ledger?"             [ ] Payroll (hidden / masked contra line)
                                      [ ] Executive (hidden / masked contra line)
```

#### Deliverable: Interactive Permission DAG Explorer

An **interactive version** of this permission graph must be built (both as a standalone developer/documentation visualizer and embedded into `Settings → People & Access` for administrators). Driven directly by `src/models/auth/permissions.js` ($G_{dep}$) and `src/models/erp/sod-conflict-matrix.js` ($G_{sod}$), the interactive explorer must support:

* **Click-to-toggle nodes:** Selecting a permission computes its transitive closure in $G_{dep}$, automatically highlighting and enabling all parent prerequisites and implied `*:lookup` nodes.
* **Live direct & indirect SoD conflict highlighting:** Selecting a node visually locks and highlights both direct and indirect conflicting nodes in $G_{sod}$ with a plain-English explanation of the SoD rule.
* **Live UI capability preview:** Displays the resulting Sidebar items, default landing tabs, and Action Bar buttons that would render for the selected custom role.
* **Role preset loader & combinatorial readout:** Lets admins/developers load any predefined role or QA Persona Deck preset and inspect valid vs. pruned permission counts per module.

### 6.7 Ongoing Governance, Schema Enforcement & CI Guardrails

As new features and permissions are added over time, compliance must be enforced mechanically rather than relying on human or AI memory.

1. **Self-Describing Permission Schema (`src/models/auth/permissions.js`):** Every permission entry must be a structured object with required metadata—never a bare string. A startup/test validator rejects any entry missing required fields:

```js
'payables:bill:approve': {
  module: 'payables',
  kind: 'approve',          // 'read' | 'lookup' | 'write' | 'approve' | 'admin'
  controlRole: 'checker',   // 'maker' | 'checker' | 'releaser' | 'custodian' | 'observer'
  requires: [],             // Escape hatch for non-obvious business prerequisites only
  dataScope: null,          // Or 'account_tier' if row-level scoped
  uiSlots: ['payables.action.approve'] // Or explicit backendOnly: true
}
```

2. **Automated CI Guardrails (Run on Every Commit):**
   * **Graph Integrity Check:** Runs Kahn's algorithm / DFS cycle detection on $G_{dep}$ and verifies every referenced prerequisite and SoD conflict key exists.
   * **No-Orphan Cross-Check:** Cross-checks `permissions.js`, API route middleware, and the Module UI Manifest. Any backend permission lacking a UI slot (unless marked `backendOnly: true`) or any UI button referencing an unregistered permission fails CI.
   * **Auto-Scaling Combinatorial & Fuzz Suite:** Because the valid-state enumerator and UI invariant fuzzer read directly from the registry, adding a new permission automatically puts it under exhaustive per-module and randomized UI testing.
   * **Explicit SoD Acknowledgment:** Any new `write`, `approve`, or `release` permission must either carry a `controlRole` (inheriting algebraic SoD rules) or explicitly declare `sodConflicts: 'none'` so SoD review is always visible in the diff.
3. **Repo-Level Developer & AI Guardrails (`AGENTS.md` / `CONTRIBUTING.md`):** Maintain a concise *"Adding a New Permission"* rule at the repository root pointing to `devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md` and the CI validation command, ensuring both human contributors and AI coding assistants follow the schema and get immediate, actionable test feedback if anything is missed.

### 6.8 Structural Permission Inference (Baking Dependencies Into the Model)

To avoid relying on developers manually typing every prerequisite into `requires: [...]`, derive the majority of $G_{dep}$ and $G_{sod}$ **structurally** from the permission grammar, resource foreign keys, and control-loop roles—leaving `requires` as a small escape hatch for non-obvious business rules.

1. **Grammar-Inferred Intra-Resource Prerequisites:** Enforce a strict three-part key grammar: `module:resource:action` (e.g., `payables:bill:approve`). A fixed `ACTION_IMPLIES` map automatically entails same-resource prerequisites:

```js
const ACTION_IMPLIES = {
  lookup: [],
  read: ['lookup'],
  create: ['read'],
  edit: ['create'],
  approve: ['read'],
  release: ['read'],
  void: ['read']
};
```

Defining `payables:bill:approve` automatically implies `payables:bill:read` and `payables:bill:lookup` without manual repetition.

2. **Foreign-Key Lookup Inheritance (Resource Schema):** Declare cross-resource references once on the resource definition (or extract from OpenAPI / DB schema):

```js
const RESOURCES = {
  'payables:bill': {
    references: ['payables:supplier', 'books:tax_code', 'projects:project']
  }
};
```

**Universal Rule:** Any mutating action (`create`, `edit`, `draft`) on a resource automatically inherits `:lookup` on every resource in its `references` list. Adding a new foreign key (e.g., `cost_center_id`) to a resource updates every mutating permission's lookup closure automatically.

3. **Control-Role Algebraic SoD Rules:** Tag each permission with a mandatory `controlRole` (`maker`, `checker`, `releaser`, `custodian`, `observer`) so SoD conflicts are derived algebraically:
   * Within a module: `maker` ≠ `checker`, `maker` ≠ `releaser`, `checker` ≠ `releaser`.
   * Across modules: e.g., `payables:maker` ≠ `treasury:reconciler`.
   New permissions tagged with a `controlRole` automatically inherit all applicable SoD boundaries; `sod-conflict-matrix.js` only needs explicit pairwise entries for genuine exceptions.
4. **Least-Privilege Execution Smoke Tests (Runtime Proof):** For each action permission $p$, run an automated API/Playwright test using a synthetic user holding **only** the inferred closure of $p$. If a form or controller calls an undeclared endpoint, the server returns `403` and CI fails with the exact missing resource reference—closing the gap between declared permissions and runtime reality.

---

## 7. Account-Level Data Scoping & Payroll Confidentiality

Certain roles (such as a junior bookkeeper reconciling the operating bank account) need access to the Chart of Accounts without viewing sensitive accounts like executive salaries, payroll bank accounts, or director loans.

### 7.1 Keep Account Visibility Out of Feature RBAC

* **Never add per-account checkboxes to `permissions.js`:** An entity with $A$ accounts would add $2^A$ combinations and make roles non-portable across entities.
* **Use a Fixed `access_tier` Data Scope:** Tag accounts with a small, fixed sensitivity enum—`general`, `payroll`, `banking`, `executive`—and grant roles a small set of data-scope flags (e.g., `scope:accounts:payroll`). Because the UI layout does not change shape when rows are filtered, UI testing only needs to cover three data states (*Full CoA*, *Partially Scoped CoA*, and *Empty CoA*).

### 7.2 Payroll Summary Posting via Clearing Account

Keep individual employee salaries inside the Payroll subledger (`apps/payroll/`). A pay run posts **one aggregated summary journal** to `Entry.Books` (e.g., `Dr Wages & Salaries Expense`, `Cr PAYG Withholding`, `Cr Superannuation Payable`, `Cr Payroll Clearing`). When the bank pays employees as a single batch transfer (`Cr Operating Bank / Dr Payroll Clearing`), a junior bookkeeper reconciling the bank statement sees only the lump-sum disbursement clearing to zero, with drill-down into individual payslips gated by payroll permissions.

### 7.3 Double-Entry Safeguards for Restricted Accounts

When a user lacks the `access_tier` scope for an account:

* **Chart of Accounts & Search:** Restricted accounts are omitted, and a subtle header banner (*"Scoped view — some accounts restricted"*) indicates that the view is a subset.
* **Masked Contra Lines on Cross-Tier Journals:** If a scoped user opens a visible bank transaction whose contra leg hits a restricted account, the UI keeps the journal visually balanced by rendering a masked line (e.g., `[Restricted — Payroll] · Dr $63,200`) with drill-down disabled—preventing out-of-balance screens without leaking sensitive account names or memos.
* **Statutory Financial Statements:** Whole-entity reports (Trial Balance, Balance Sheet, full P&L) either require full CoA visibility or roll restricted tiers into a single anonymized summary line (e.g., `Payroll & Restricted Accounts`) so $\text{Assets} = \text{Liabilities} + \text{Equity}$ always holds.

---

## 8. Third-Party Integrations, Custom Modules & Sole-Trader SoD

Entry's API-first design and decoupled frontends allow specialized vertical software (for example, a live-fish aquarium shop tracking tank occupancy, quarantine periods, and stock mortality) to integrate deeply with core modules like `entry.stock` without dragging industry-specific columns or clutter into Entry's core schema.

### 8.1 Core vs. Extension Boundary

Keep core Entry strictly focused on universal financial and operational primitives—**Items**, **Lots / Batches** (tracking arrival age), **Locations / Sub-locations** (e.g., `Shop Floor → Tank 04`), and **Inventory Adjustments with configurable Reason Codes** (e.g., `MORTALITY` posting `Dr Stock Loss / Cr Inventory Asset`). Domain-specific operational data (water chemistry, feeding logs, biological timers) lives in the external utility or custom module.

### 8.2 Four API Extensibility Primitives

1. **External References & Idempotency Keys:** Core entities (`item`, `lot`, `location`, `stock_movement`, `bill`, etc.) accept optional `external_source` and `external_id` fields (e.g., `dave_aqua:tank_04`), and all mutating endpoints support an `Idempotency-Key` header so network retries never duplicate stock adjustments or ledger postings.
2. **Namespaced Custom Metadata (`JSONB`):** Core records include a `metadata` JSONB column keyed by integration namespace so external tools can attach structured context without core schema migrations:

```json
"metadata": {
  "ext.dave_aqua": {
    "water_type": "marine",
    "quarantine_ends": "2026-12-22",
    "supplier_batch_temp_c": 25.5
  }
}
```

3. **Outbound Webhooks (Outbox-Backed):** Leverage Entry's shared outbox (`packages/shared-outbox/`) to emit signed webhooks (e.g., `stock.lot.received`, `payables.bill.posted`) so third-party utilities can react in real time without polling.
4. **Scoped Service Principals (Machine Tokens):** External utilities authenticate as revocable **Service Principals** rather than personal user accounts, holding narrow permission bundles (e.g., `stock:adjustment:create` and `stock:lot:read`, with zero access to Banking or Payroll).

### 8.3 Namespaced DAG Extensions & Custom Modules

Third-party integrations and custom vertical modules plug directly into the **same Prerequisite DAG ($G_{dep}$) and SoD Conflict Graph ($G_{sod}$)** without creating a second security model:

* **Service Principals obey $G_{dep}$ and $G_{sod}$:** Granting a Service Principal `stock:adjustment:create` automatically computes its transitive closure (including `stock:item:lookup` and `stock:location:lookup`) so API calls do not fail with surprise `403`s, while still blocking toxic combinations (such as granting a stock sync bot `treasury:batch:release`).
* **One-Way Namespaced Extension Nodes:** Custom modules register permissions under an isolated prefix (`ext.<namespace>:<resource>:<action>`, e.g., `ext.aquarium:mortality:sync`). Extension nodes may declare prerequisite edges pointing *into* core Entry permissions (e.g., `ext.aquarium:mortality:sync` → `stock:adjustment:create`), never the reverse—ensuring uninstalling an extension cleanly prunes its subgraph without leaving orphans.

### 8.4 Entity-Level SoD Mode (Sole-Trader / Micro-Business Support)

Strict multi-person Segregation of Duties cannot be enforced on a one-person business where the owner is simultaneously Maker, Checker, and Releaser. Entry supports an **Entity-Level SoD Mode** configured in `Settings → Organisation` (already backed by `governanceMode` in `sod-conflict-matrix.js`):

* **`DUAL_DUTY_MAKER_CHECKER` (Default for Multi-User Companies):** Enforces $G_{sod}$ hard blocks in the Role Editor, API, and Workbench UI.
* **`SINGLE_OWNER` (Sole Traders & Micro-Businesses):** Allows the solo owner to hold overlapping control roles without being blocked from daily operations, while logging self-approved actions in the audit trail for their external accountant or tax agent. Service Principals in multi-user entities remain bound by strict SoD boundaries.

### 8.5 Surfacing External Data in Entry's Workbench UI

* **Declarative Detail Drawer Cards:** Integrations can register a lightweight display schema instructing a core Module Workbench's **In-Place Detail Drawer** how to render their namespaced `metadata` as a clean, read-only card styled natively by Entry (e.g., an *"Aquarium Details"* card inside `entry.stock`).
* **Capability-Gated Custom Module Links:** Full third-party or vertical custom modules (with their own decoupled frontends) register a sidebar entry gated by `ext.<namespace>:read` and talk to the same Entry API.

---

## 9. API-First Migration Strategy (Strangler Fig Pattern)

Because Entry is API-first with static HTML/JS frontends, the view layer can be upgraded incrementally without a risky big-bang rewrite:

1. **Run Side-by-Side:** Mount the new shell and workbenches on a parallel route (e.g., `/v2/` or behind a *"Try New Workspace"* toggle) talking to the exact same v1 API and ledgers. Un-migrated sidebar links can open legacy screens until replaced.
2. **Add Lightweight UI-Shaped Read Endpoints:** Keep core CRUD APIs clean while adding a small set of aggregation endpoints so the Home Workbench and drawers stay fast:
   * `GET /api/v1/me/capabilities` (powers the permission-composed sidebar, action bars, and data-scope flags).
   * `GET /api/v1/workbench/summary` (powers Home metrics and the rolled-up *Needs Attention* queue).
   * Dry-run / preview endpoints (powers the *Review-Before-Commit* Dr/Cr drawer).
3. **Pull Trapped Logic Server-Side:** As legacy screens (`public/app.js`, `public/settings.js`) are replaced, move any browser-only validation or workflow rules into the API so old and new views cannot drift.
4. **Enforce Screen Retirement:** Once a new workbench covers the real daily workflow, redirect the legacy URL and delete the old HTML/JS so two frontends are never maintained permanently.

---

## 10. Phased Execution Roadmap (Integrated With Audit Waves 1–4)

The roadmap weaves the **4-Wave Remediation Plan** from `devdocs/audits/entry_full_audit_report.md` directly into the UX consolidation phases so P0 security, accounting integrity, and multi-DB reliability are locked down before building out the new Module Workbenches.

### Wave 1 / Phase 0: Immediate P0 Security, SoD Hardening & Stop-the-Bleeding *(Immediate)*

* **Audit Wave 1 — SSRF, Auth & SoD Hardening:**
  * [x] **`SEC-01` & `SEC-02`:** Remove client-supplied `leasingBaseUrl` and `erpBooksBaseUrl` across `src/app.js`, `reports.js`, and all 7 satellite dispatchers; route in-process or pin to server-configured allowlisted origins without forwarding `Cookie`/`Authorization`/`apiToken` (`e8b12196`, #72/#73).
  * [x] **`SEC-03`:** Strip `enforceSod` from client-writable `req.body.erpGrants` on `POST/PATCH /api/v1/users`; enforce `requireErpAdminDuty` + SoD and pass `req.user` as audit actor (`d290d033`, `53834244`, #74/#105).
  * [x] **`SEC-04`:** Fix `Entry.Lease` RBAC/SoD bypasses (derive `userId` from `req.user.username`, `bookId` from `req.system?.slug`, gate `POST /leasing/api/v1/roles`, fail closed when `governanceMode !== 'SINGLE_OWNER'`) (`3edc8dbf`, #75).
  * [x] **`SEC-05`:** Authenticate `SUBLEDGER_API` producers on `POST /api/v1/ledger-events` (HMAC internal token or bound `int:` service principal) and block client-supplied control-account overrides (`d55b5c44`, #76; `0096c1f1`, #220).
  * [x] **`SEC-09`–`SEC-12`:** Lock down `PUT /api/v1/config`, `POST /api/v1/erp/provision`, `resolveAuthorizedLedgerId` on `/ledger-events` & `/identity/context`, and Service Token `allowedLedgerIds` scope escalation (`e7993f55`, #86–#89).
  * [ ] **RBAC Policy Bugs (`sod-conflict-matrix.js`):** Fix fail-open fallback in `mapLegacyGlobalRoleToModuleGrants`, reject `domainRole` on `none`/`viewer` tiers + add tier guards to Payables SoD helpers, and close `owner` + `domainRole` SoD bypasses in Treasury and Books.
* **UX Stop-the-Bleeding:**
  * [x] Fix `erp-shell.js` to render `app.displayName || app.name` instead of bare `app.name`.
  * [x] Add a disposal proceeds input dialog to `apps/assets/` (removed hardcoded `proceedsCents: 0` in `apps/assets/public/assets-app.js`; never pre-fills `$0`).
  * [x] Hide raw outbox sync buttons behind `Admin Duty` (`data-admin-diagnostics-only`) across satellite apps (`assets`, `payables`, `projects`, `investments`) and freeze adding new features to `Entry.Books → Operations`.
  * [x] Publish the **16-Screen Legacy-to-Canonical Retirement Map** in [entry-ux-architecture-spec.md](../../docs/specs/entry-ux-architecture-spec.md#51-legacy-to-canonical-16-screen-retirement-map) declaring which `apps/*` modules replace legacy `public/` tabs (building on the canonical Novated/Commercial Leasing consolidation in `apps/leasing/` & `apps/leases/`).

### Wave 2 / Phase 1A: Runtime RBAC, Accounting Invariants & Permission Graph Foundation *(1–2 Weeks)*

* **Audit Wave 2 — Runtime RBAC & Accounting Integrity:**
  * [x] **`SEC-06`–`SEC-08`:** Add `requirePermission` to all 10 Commercial Lifecycle endpoints and `/api/v1/core/*`; enforce `requireModuleRole(appKey, { minRole, allowedDomainRoles })` across all satellite APIs so `viewer` cannot mutate and `ap_clerk` cannot approve (`2a963c50`, #71; `545ad920`, #83; `16a6ea6d`, #84/#85).
  * [x] **`ACC-02`–`ACC-04`:** Wire `validateControlAccountLines` into `createItemizedExpense` and `saveOpeningBalances` (replacing hard `DELETE` with immutable reversals); fix tie-out variance sign inversion (`+` instead of `-`) and wire all satellite balance providers; emit `investment.trade_buy` / `investment.trade_sell` to fix backwards `SELL` postings (`1ba67da7`, #77; `808ed11e`, #78/#79).
  * [x] **`ACC-05`–`ACC-08`:** Normalize period lock / year-end close comparisons to `YYYY-MM-DD`, harden `assertReversalOrigin`, fix Commercial Lifecycle invoicing/GST/transaction bugs, and fix `journal.reverse` command options/return shape (`2ad948ca`, #90/#91/#93; `545ad920`, #92; `a77c1489`).
* **Permission Graph & CI Guardrails:**
  * [x] Reconcile legacy `permissions.js` with `ADR-0012` (`sod-conflict-matrix.js`), formalize the **Prerequisite DAG ($G_{dep}$) + SoD Conflict Graph ($G_{sod}$)**, structural inference layer (`module:resource:action`, resource foreign-key `references`, `controlRole`), and `*:lookup` split in `src/models/auth/permission-graph.js` + `GET /api/v1/me/capabilities` & `GET /api/v1/workbench/summary`.
  * [x] Add CI schema, cycle detection, and graph-integrity tests (`test/unit/auth/permission-graph.test.js`), plus the repo-root `AGENTS.md` *"Adding a New Permission"* guardrail.
  * [x] Add the **Combinatorial & Custom-Role Fuzz-Testing Suite** (`test/architecture/ux/ui-capability-fuzz.test.js`) covering all valid per-module states across all 12 modules, predefined job-role templates, 250 randomized custom bundles, and the 5 UI invariants.

### Wave 3 / Phase 1B: Shared Outbox, Multi-DB Lifecycle & Thin UX Frame *(1–2 Weeks)*

* **Audit Wave 3 — Outbox, Multi-DB & API Contracts:**
  * [x] **`OUT-01` & `OUT-03`:** Build one shared `packages/shared-outbox/` dispatcher (exponential backoff, max-attempt dead-lettering, lease locking, `X-Module-Guid`) and wire `Entry.Stock` plus all 6 incomplete satellite dispatchers (`e4a32574`, #80/#94/#113; hardened in `d8fdd6e2` #205, `547d2779` #195, and `2c340083` #496).
  * [x] **`OUT-04`–`OUT-07`:** Wrap multi-step satellite writes + outbox inserts in `withTransaction`; extend `.zip` backup/restore (`OUT-02`) and `deleteSystem`/`resetTutorialSystems` (`OUT-05`) to cover `erp.db` and all 10 satellite DBs atomically; register all DB handles for graceful shutdown (`OUT-06`); sync `MODULE_MANIFESTS` and `docs/openapi/v1.json` (`OUT-07`); mount CSRF & rate limiting on satellite apps (`3c9291d1`, `222eb502`, `b7af4b2b`).
* **Thin UX Frame & Shared Shell (Audit Wave 4 Foundations):**
  * [x] **`UX-01` & `UX-02`:** Repair the broken ERP topbar shell across all 6 Layer 2–4 satellite apps (`APP_BRANDS`, `type="module"`, `#erp-nav-root`) and eliminate stored DOM XSS / inline handlers (`01dddd19`).
  * [x] **`UX-03`–`UX-05`:** Fix Settings bugs (Job Role Template `.reset()` order, dead Organisation Logo card, and `multiDb` hiding Entry.ERP App Access controls) (`01dddd19`).
  * [x] Define the **Module UI Manifest** contract (`packages/shared-ui/module-manifest.js`), build the **Slim Top Context Bar + Persistent Sidebar** on the parallel `/v2/` route (with *"Try New Workspace"* toggle), **Unauthenticated / Auth Shell** (`packages/shared-ui/auth-shell.js`), **Home Workbench** (`apps/shell/public/v2/`), shared Light/Dark AAA CSS tokens (`packages/shared-ui/tokens.css`, `components.css`), and reusable **Slide-Over Detail / Review-Before-Commit** drawers (`packages/shared-ui/drawer.js`).
  * [x] Build the **Interactive Permission DAG Explorer** (`packages/shared-ui/permission-dag-explorer.js`, accessible at `/v2/#dag`).
  * [ ] Apply the Workbench frame end-to-end to **Entry.Books** (Everyday vs. Accounting split + split-pane CoA) and **Treasury** (Physical vs. Virtual offset allocations).

### Wave 4 / Phase 2: Role-Driven Module Workbenches, Data Scoping & Extensibility *(Iterative)*

* **Audit Wave 4 — Replace Stub Satellite Pages (`UX-06`) With Canonical Workbenches:**
  * [ ] Upgrade **Payables**, **Tax**, **Assets**, and **Projects** (initial workbenches added in `3ae02bbb`) onto the canonical 4-slot, controls-driven **Module Workbench** pattern (clean SoD handoffs, inline control evidence, role-specific audit capture, Section 11 visual/accessibility gates), moving all GL mappings into `Settings → Accounting Configuration`.
  * [ ] Upgrade **Stock**, **Payroll**, **Leasing**, **Loans**, **Investments**, and **Commercial Lifecycle** using the proven Workbench components.
  * [ ] Seed the **QA Persona Deck** (Section 5) as dev/staging test accounts for rapid UX verification.
* **Data Scoping & Third-Party Extensibility:**
  * [ ] Implement **Account `access_tier` Data Scoping**, Payroll summary posting via clearing account, and masked contra lines on cross-tier journals.
  * [ ] Add **Third-Party Extensibility Primitives**: `external_source`/`external_id`, `Idempotency-Key` support, namespaced `JSONB` metadata, scoped **Service Principals**, namespaced DAG extension support (`ext.<module>:*`), and outbox-backed signed webhooks.

### Phase 3: Onboarding, Settings & Verification

* [ ] Unify `onboarding.html`, `new-system.html`, and `life-check.html` into one plain-English guided first-run flow aligned with [discovery-onboarding-wizard-ui.md](../../docs/specs/discovery-onboarding-wizard-ui.md) and shared `packages/shared-ui/` tokens.
* [ ] Split tenant `settings.html` into `My Preferences`, `Organisation` (including Entity-Level SoD Mode), `People & Access` (embedding the Interactive Permission DAG Explorer and Service Principal management), `Accounting Configuration`, and `Tenant Diagnostics` (Outbox Dead-Letter & tenant-scoped request traces).
* [ ] Align the separate **Platform Catalog Administration Console** (`systems.html`, `ADR-0005` / `ADR-0021` / `ADR-0022`) onto the shared `packages/shared-ui/` CSS tokens, distinct `Platform Catalog Admin` header, Review-Before-Commit confirmations for destructive/promotion actions, and WCAG 2.2 AA / Entry AAA checks while keeping it strictly isolated from tenant sessions.
* [ ] Run real-user "bite your tongue" usability sessions on the 3–4 core golden paths.
* [ ] Resolve remaining WCAG 2.2 AA / Entry AAA contrast & target-size gaps (ARIA tab panels, unlabeled controls, Posting Rules badge contrast, `aria-live` banners, Light/Dark `>= 7:1` parity) and add browser-level keyboard/zoom accessibility tests (tracked in #154).

---

### Open Decisions to Refine Next

* [ ] **Canonical UI Map:** Confirm which legacy `public/` tabs are retired in favor of `apps/*`.
* [ ] **First 3 Golden Paths:** Pick the exact 3 daily workflows to refine and test first during Wave 4 Workbench rollout.

---

## 11. Wave 4 Design, Interaction & Quality Standards

This section establishes enforceable visual, interaction, usability, and accessibility standards for building Entry's 16 Canonical Screens (Unauthenticated Auth Shell, 14 Tenant Authenticated Screens [Home Workbench, 12 Module Workbenches, Tenant Settings / IAM], and the Platform Catalog Administration Console) and shared-token utility surfaces in Wave 4. It pairs five curated UI/UX reference books with two industry-standard evaluation checklists—Jakob Nielsen's 10 Usability Heuristics and the W3C WCAG 2.2 POUR framework (preserving Entry's existing Level AAA contrast and hit-target design targets in [accessibility-audit.md](../../docs/specs/accessibility-audit.md))—so both human contributors and AI coding assistants share one concrete engineering bar.

### 11.1 Reference Stack & Excluded Titles

#### Core Reference Stack (Adopted)

| Reference | Author(s) / Body | Role in Entry Wave 4 |
| :--- | :--- | :--- |
| *Refactoring UI* | Adam Wathan & Steve Schoger | Core visual spec: layout mechanics, non-linear spacing, `px`/`rem` type scale, upfront HSL color scales, hierarchy by weight/contrast, status badge contrast, and empty states. |
| *Practical UI Patterns for Design Systems* | Diana MacDonald | Core system & pattern spec: "Even Over" tie-breaker principles, Interface Inventory, Living Style Guide, anti-pattern governance, Progressive/Staged Disclosure, Progressive Reduction, Good Defaults, and Pagination vs. Infinite Scroll. |
| *Don't Make Me Think, Revisited* | Steve Krug | Usability & copy gate: Trunk Test navigation audit, *Clarity trumps consistency*, *Omit needless words*, Reservoir of Goodwill, and 3-user DIY usability testing. |
| *Designing User Interfaces* (selected chapters) | Michał & Diana Malewicz | Component spec for dense data Tables & Graphs (grayscale-first, alignment, padding, narrow-screen stacking) and Forms (5 field states, widths, radio vs. dropdown thresholds). |
| *Designing Interfaces*, 2nd Edition (2011; 3rd ed. published 2020) | Jenifer Tidwell | Core interaction & behavior spec for daily-use tools: keyboard-only operation, streamlined repetition, spatial memory, habituation guardrails, safe exploration, reentrance, 80/20 distance reduction, deep-linked URL state, and forgiving input formats. |
| 10 Usability Heuristics for User Interface Design | Jakob Nielsen (Nielsen Norman Group) | Standard usability inspection checklist for Wave 4 heuristic walkthroughs across all 16 Canonical Screens (Auth Shell, 14 Tenant Authenticated Screens, and Platform Catalog Admin Console). |
| WCAG 2.2 — POUR Principles (Level AA Conformance + Entry AAA Design Targets) | W3C Web Accessibility Initiative | Standard accessibility conformance checklist covering Perceivable, Operable, Understandable, and Robust criteria while preserving Entry's `>= 7:1` Light/Dark contrast and `>= 44×44 px` target-size contracts ([accessibility-audit.md](../../docs/specs/accessibility-audit.md)). |

#### Excluded Titles (Evaluated & Out of Scope)

The following evaluated books are intentionally excluded from Entry's standards to avoid adding noise, dated platform guidance, or beginner filler: *UI Design Principles* (Michael Filipiuk), *The Ultimate UI Design Roadmap* (Michael Filipiuk), *Effective UI* (Anderson, McRee & Wilson, 2010), *Fixing Bad UX Designs* (Lisandra Maioli — standard Nielsen/WCAG checklists adopted directly instead), *UX Fundamentals for Non-UX Professionals* (Edward Stull), *The Basics of User Experience Design* (IxDF), and *Principles of Mobile Site Design* (Google & AnswerLab, 2014 — notably excludes its outdated advice to disable pinch-to-zoom).

---

### 11.2 Design-System Governance & "Even Over" Principles

*(Source: Practical UI Patterns for Design Systems; Refactoring UI)*

* **Explicit "Even Over" Tie-Breaker Principles:** When design goals collide during Wave 4 implementation, resolve trade-offs using ranked pairs:
  * **Financial safety** even over click count.
  * **Clarity** even over aesthetics or minimalism.
  * **Explicitness** even over cleverness or hidden gestures.
  * **Daily operator speed** even over one-time onboarding decoration.
* **Interface Inventory Before Tokens:** Before locking shared CSS tokens, inventory existing components across all 11 modules (buttons, pills, tables, forms, modals, alerts, nav chrome) to collapse duplicate patterns into one canonical component per job.
* **Living Style Guide & Anti-Pattern Governance:** Maintain a lightweight Living Style Guide / component showcase documenting approved states and explicitly naming banned "design smells" (e.g., nested modals, border-heavy wireframe tables, pure black text, hover-only actions, unwired placeholder chrome).
* **Be a Pessimist (No Unwired Chrome):** Never render UI controls, upload cards, or tabs for functionality that is not yet implemented on the backend (prevents dead surfaces such as unwired logo uploaders). *(Source: Refactoring UI)*
* **Feature-First, Grayscale-First Cycles:** Build and review each Workbench screen feature in grayscale first using short design-code cycles so spacing, weight, and contrast carry the hierarchy before introducing color accents. *(Source: Refactoring UI; Designing User Interfaces)*

---

### 11.3 Layout, Spacing, Typography & Color Tokens

*(Source: Refactoring UI; Practical UI Patterns for Design Systems)*

#### Layout & Grid Mechanics

* **Fixed Sidebar + Fluid Workbench (Skip 12-Column Shell Grids):** Size the persistent left navigation sidebar to a fixed pixel width that fits its labels cleanly without wrapping or bloating on ultrawide monitors. Let the main Workbench flex into the remaining viewport width. Constrain forms, dialogs, and drawers with `max-width` values rather than fluid percentage columns so controls only shrink when the viewport genuinely forces them to.
* **Two-Column Settings Layout:** Structure Settings pages (Settings / IAM) as a narrow left column (section title + plain-English explanation) paired with a constrained right column of form controls, preventing stretched desktop inputs and awkward empty voids.
* **Start with Generous Whitespace & Unambiguous Grouping:** Start with generous whitespace and tighten deliberately where dense scanning is required (e.g., ledger registers). Always put more space between distinct groups (form field pairs, list items, horizontal toolbar clusters) than within a group.

#### Spacing & Type Scale

* **Non-Linear Spacing Scale (16px Base):** Restrict layout and component spacing to a predefined non-linear scale where adjacent values differ by at least ~25%: `4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640, and 768 px`. Avoid linear "any multiple of 4px" tweaking at large sizes and avoid proportional scaling of button padding purely via `em` units.
* **Hand-Crafted `px`/`rem` Type Scale (Never `em` for Font Size):** Define a fixed, rounded type scale in `px` or `rem`—never `em`, which compounds unpredictably inside nested components.
* **Weight, Contrast & Hierarchy Over Giant Sizes:** Keep UI text to two core font weights—normal (`400` or `500`) and bold/semibold (`600` or `700`), avoiding weights under `400` at small sizes—and three neutral text levels (dark primary, grey secondary, lighter grey tertiary). Separate visual hierarchy from document hierarchy: preserve semantic `<h1>`/`<h2>` elements for accessibility, but style supporting section headings modestly (around `16px`) so balances, work queues, and primary actions hold the visual focus.
* **Readability Rules:** Constrain prose paragraphs to 45–75 characters per line. Scale line-height inversely with font size (tighter on large headings, taller on small/wide body text). Align mixed font sizes on the same row by their text baseline rather than vertical center. Slightly tighten letter-spacing on large headings and slightly widen tracking on small uppercase micro-labels.

#### Color, Depth & Status Badges

* **Upfront HSL Shade Scales (100–900) — Light & Dark Themes, No Pure Black:** Define 8–10 cool blue-tinted neutral greys (replacing `#000000` with a dark tinted neutral) and 5–10 shades per primary and semantic color upfront in HSL for **both Light and Dark themes** rather than generating ad-hoc shades via `lighten()`/`darken()`. Increase saturation near lightness extremes so tints and shades stay crisp. Rotate warning yellow hues ~20–30° toward orange as they darken so warning states remain warm and legible instead of muddy brown.
* **Flip Contrast on Status Badges & Banners (Preserve `>= 7:1` AAA Target):** For Entry's 5-category status taxonomy (`Saved (Draft)`, `Awaiting Approval`, `Approved · Posting Delayed`, `Approved · Posted to Books`, `Failed`), use dark saturated text on a light tinted background in Light theme (and crisp high-contrast tint pairs in Dark theme)—preserving Entry's `>= 7:1` Level AAA contrast design target (and never below `4.5:1`) without visually overpowering dense tables. On dark/colored panels, never place grey or low-opacity white secondary text; hand-pick a lighter shade sharing the panel's hue.
* **Depth & De-Emphasized Chrome:** Reduce heavy borders by separating regions with subtle background-tint shifts, generous spacing, or a two-part elevation shadow scale (soft direct shadow + tight ambient shadow, fading the ambient shadow at higher elevations). Soften solid icons (whose greater pixel density competes with adjacent text) using lower contrast so icons sit calmly beside labels.
* **Inline Control Evidence Accent Borders:** Render Detail Drawer internal-control alerts (3-way match status, delegated limit checks, bank-detail-change warnings, soft-SoD notices) with crisp colored left accent borders rather than full warning boxes.
* **Don't Rely on Color Alone:** Always pair semantic colors (positive/negative figures, status pills, validation alerts) with icons and explicit text labels for color-vision accessibility.

---

### 11.4 Interaction Ergonomics for Daily-Use Workbenches

*(Source: Designing Interfaces, 2nd Ed.; Practical UI Patterns for Design Systems)*

* **Keyboard-Only & Streamlined Repetition:** Every Workbench table, form, journal line grid, and Detail Drawer must be fully operable via `Tab`/`Shift-Tab`, arrow keys, `Escape`, and standard shortcuts without forcing frequent operators to bounce between keyboard and mouse. Design high-volume repetitive tasks (approvals, bank coding, reconciliation, line matching) to minimize clicks per repetition.
* **Spatial Memory & Habituation Guardrails:** Keep sidebar navigation items, Top Action Bar buttons, and drawer/dialog footer actions in consistent, fixed positions—never dynamically reorder them based on usage frequency, because daily staff locate controls by position. Avoid confirmation modals on routine, reversible actions so users do not develop a reflex to dismiss real warnings without reading them.
* **Safe Exploration, Reentrance & Prospective Memory:** Guarantee predictable Back navigation, Cancel buttons, and clear Escape Hatches out of Wizards and Modal Panels. Preserve in-progress draft inputs when a user switches tasks or closes a drawer mid-entry so interrupted work can be resumed safely.
* **Keep Distances Short (80/20 Rule):** Structure the 14 Authenticated Screens (Home, 12 Module Workbenches, Settings / IAM) so roughly 80% of daily actions finish in zero or one navigation jump using Two-Panel Selectors (list + In-Place Detail Drawer) or List Inlays rather than multi-page hops or nested modals.
* **Deep-Linked State:** Encode active filters, sort order, entity/book context, active tab, and open record/drawer ID in the URL so bookkeepers, controllers, and external auditors can bookmark, reload, or share exact ledger views.
* **Progressive Disclosure, Staged Disclosure & Progressive Reduction:**
  * Use **Progressive Disclosure** for Personal vs. Business/Full Accounting views (revealing GL/Dr-Cr/control metadata on demand).
  * Use **Staged Disclosure** inside multi-step Onboarding and Cutover flows (via Responsive Disclosure / Responsive Enabling).
  * Use **Progressive Reduction** so coachmarks, inline onboarding tips, and "getting started" banners permanently disappear once dismissed or mastered by returning users.
* **Settings Editor vs. Wizard:** Keep Settings as a random-access Settings Editor displaying current configuration values at a glance. Reserve linear Wizards strictly for infrequent, branched sequential setup tasks (initial Onboarding, Cutover, bulk import).
* **Multi-Level Help:** Layer brief captions/input hints, supplementary tooltips, collapsible help sections, dismissible introductory cards, and links to the User Manual—never walls of permanent instructions.

---

### 11.5 Data Tables, Cards & Empty States (Financial Authority Standard)

*(Source: Designing User Interfaces; Practical UI Patterns for Design Systems; Refactoring UI)*

* **Grayscale-First Table Layout:** Build and verify register/ledger tables in grayscale first; introduce color sparingly for status badges, left accent alerts, and exception flags.
* **Alignment & Numerals:** Left-align text columns; right-align numeric and currency columns using tabular numerals so decimal points align cleanly for rapid vertical comparison.
* **Whitespace Over Gridlines:** Use generous cell padding and subtle horizontal row separators—avoid heavy borders and vertical gridlines.
* **Combine Non-Sortable Columns:** In dense Workbenches (`Entry.Investments`, `Entry.Payables`, `Entry.Stock`), stack closely related non-sortable values inside one cell (e.g., bold ticker above muted security name; dollar gain above percentage) to prevent cramped horizontal scrolling.
* **Neutral Row Actions:** Keep row-level action buttons visually subdued (neutral secondary/tertiary style) instead of loud saturated solid buttons so dense tables stay calm.
* **Pagination + Filters (Never Infinite Scroll on Ledgers):** Use explicit Pagination paired with live or batch filters (showing expected match counts where useful to prevent dead-end zero-result filters) on all ledgers, registers, and audit trails so users can compare positions, bookmark pages, and audit deterministically.
* **Narrow-Screen Reflow:** Below desktop breakpoints, stack table rows cleanly into labeled key-value cells or allow contained horizontal scrolling on 2D financial matrices without forcing page-level zoom or overflow.
* **Drop "Label: Value" Dumps:** In Detail Drawers and KPI cards, omit redundant `Label: Value` prefixes when format or context is self-evident (dates, emails, currency amounts), combine label and value into natural units (e.g., `"12 left in stock"`), or de-emphasize small uppercase micro-labels above bold KPI figures.
* **Purposeful Empty States:** For newly provisioned or empty modules, hide non-functional filter bars, tabs, and pagination controls and show one plain-English explanation with a single clear primary call-to-action.

---

### 11.6 Forms, Validation, Destructive Actions & Accounting Guardrails

*(Source: Designing User Interfaces; Practical UI Patterns for Design Systems; Refactoring UI; Designing Interfaces, 2nd Ed.)*

* **Single-Column Width & Persistent Labels:** Lay out forms in a single column (`320–500 px` max width) with persistent left-aligned labels placed directly above each field—never rely on disappearing placeholder text as a label. Size input widths proportionally to expected content (e.g., shorter inputs for dates, tax codes, postcodes, or reference numbers).
* **Five Explicit Field States:** Define and test Default, Focus, Filled/Read-Only/Disabled, Error, and Validated/Success states across every form control.
* **Optional Marking & Control Selection:** Prefer marking optional fields explicitly (e.g., `(optional)`) rather than scattering red asterisks across every required field. Use radio buttons for 4–5 or fewer simple choices, **selectable cards** for high-stakes structural choices (such as Entity Type or `SINGLE_OWNER` vs. `DUAL_DUTY_MAKER_CHECKER` governance mode), and searchable dropdowns/comboboxes for long lists (suppliers, accounts, tax codes).
* **Forgiving Input Formatting:** Accept flexible formats for dates, phone numbers, currency strings, and ABN/ACN identifiers, normalizing valid inputs on blur/submit rather than rejecting harmless formatting differences.
* **Error Recovery Without Data Loss:** Validate fields clearly in context, preserve all user-entered input after any validation or server error, and explain *what* failed plus *how* to fix it in plain language.
* **Good Defaults With Accounting Guardrails:** Pre-fill sensible low-risk defaults (e.g., today's date, active entity currency, supplier's mapped expense category) to cut friction—but **never pre-fill a default when an overlooked wrong value carries financial risk** (for example, fixed-asset disposal proceeds, tax treatment overrides, or payment-release bank accounts).
* **Destructive-Action Hierarchy:** Never render an in-page destructive trigger (`Delete`, `Void`, `Reverse`, `Close Period`) as a large solid red button. Style in-page triggers as secondary or tertiary controls, and reserve bold solid red styling strictly for the final confirmation action inside the Review-Before-Commit drawer/dialog—with **Cancel** set as the default `Enter`/safe action.

---

### 11.7 Microcopy, Wayfinding & Krug's Trunk Test

*(Source: Don't Make Me Think, Revisited)*

* **Krug's Trunk Test (Required on All 14 Tenant Authenticated Screens; Stripped-Nav Subset on Auth Shell; Platform Badge + 7-Tab Subset on Catalog Admin Console):** A user dropped blind onto any authenticated screen must instantly identify:
  1. **Site ID:** Entry brand mark (links back to Home).
  2. **Active Context:** Entity/book name, currency, and Environment badge (plus amber strip outside Production).
  3. **Page Name:** Heading matching the exact sidebar item the user clicked.
  4. **Primary Sections:** Persistent grouped left sidebar navigation.
  5. **Local Navigation:** Workbench Domain Tabs (and active tab state).
  6. **"You Are Here" Indicator:** Clear active highlight in both sidebar and tab strip.
  7. **Search:** Consistent, easy-to-find lookup/search control.
* **Clarity Trumps Consistency:** Follow shared conventions everywhere, except where strict adherence would genuinely confuse a user—in that case, choose clarity explicitly and document the exception.
* **Omit Needless Words:** Eliminate "happy talk" (welcome filler, promotional fluff, robotic phrasing) and instruction walls. Replace technical/database jargon (`anchors`, `outbox`, `cutover plumbing`) with plain operational language.
* **Protect the Reservoir of Goodwill:** Treat dead-end states, lost form entries, confusing `403` errors, unexpected modal interruptions, and buried actions as bugs that actively erode user trust.
* **No Hover-Only Meaning or Mystery Icons:** Never rely on hover-only tooltips for essential facts and never ship unlabeled non-standard icons.

---

### 11.8 Standard Checklist A: Jakob Nielsen's 10 Usability Heuristics (Entry Audit Gate)

Nielsen's 10 Usability Heuristics (published 1994, maintained by Nielsen Norman Group) are the classic broad-spectrum usability inspection checklist for catching interaction defects during walkthroughs before writing user-test scripts. Wave 4 reviews evaluate every Canonical Screen against all 10:

| # | Heuristic | Concrete Entry Requirement & What to Check |
| :--- | :--- | :--- |
| 1 | Visibility of system status | Always show active entity/book, environment (Testing/Development amber strip), loading/saving progress, live queue counts, and plain posting status (`Saved (Draft)`, `Awaiting Approval`, `Approved · Posting Delayed`, `Approved · Posted to Books`, `Failed`). |
| 2 | Match between system and the real world | Speak everyday financial language (Business View / Personal View), not database or architecture terms. Hide outbox sync buttons, raw GL wiring, and jargon during normal operational entry. |
| 3 | User control and freedom | Provide Cancel, Back, and Escape Hatches on every Wizard, Modal, and Detail Drawer; preserve unsaved form drafts; use immutable accounting reversals and Request Changes handoffs cleanly. |
| 4 | Consistency and standards | Enforce the exact four-slot Workbench layout, shared Slim Top Context Bar, fixed sidebar order, unified 5-category status taxonomy, and consistent button/icon vocabulary across all 14 tenant authenticated screens—and shared tokens, form hygiene, and plane-appropriate headers on the Auth Shell and Platform Catalog Admin Console. |
| 5 | Error prevention | Replace `window.confirm()` with the Review-Before-Commit Dr/Cr preview drawer; apply Good Defaults only where safe (never risking financial fields like disposal proceeds); surface 3-way match and bank-change warnings inline before approval; enforce DAG/SoD constraints structurally so invalid actions never render. |
| 6 | Recognition rather than recall | Keep entity/period context visible, pin control evidence and rejection notes inside the Detail Drawer, use persistent field labels (not disappearing placeholders), show searchable pickers (instead of memorizing account codes), and preserve deep-linked filters. |
| 7 | Flexibility and efficiency of use | Support full keyboard navigation (`Tab`/arrows/`Escape`/shortcuts), quick Queue Strip filter pills, In-Place Detail Drawer triage (next/previous items without losing queue position), and streamlined repetitive actions for frequent bookkeepers and approvers. |
| 8 | Aesthetic and minimalist design | Apply the Anti-SAP filter: collapse empty Top Action Bars, remove unused tabs/filters on empty states, omit needless words and "happy talk", drop `Label: Value` noise, combine non-sortable columns, and limit borders and saturated colors. |
| 9 | Help users recognize, diagnose, and recover from errors | Replace raw HTTP/stack-trace/`403` walls with calm plain-English diagnostics (including soft-SoD explanations with one-click Request Review), identify the exact failing field or precondition, suggest the next step, and keep all entered data intact. |
| 10 | Help and documentation | Provide Multi-Level Help: concise inline captions/hints, collapsible accounting detail panels, dismissible starter intros (Progressive Reduction), and searchable contextual links to the User Manual in the User Menu. |

---

### 11.9 Standard Checklist B: WCAG 2.2 POUR Principles (Level AA Conformance + Entry AAA Design Targets)

WCAG 2.2 (W3C Web Content Accessibility Guidelines) organizes accessibility testing around four foundational principles—**Perceivable, Operable, Understandable, and Robust (POUR)**. Entry targets Level AA conformance across all 16 Canonical Screens while **preserving** its existing Level AAA design targets (`>= 7:1` Light & Dark theme contrast, `>= 44×44 px` primary interactive targets, and `prefers-reduced-motion` support per [accessibility-audit.md](../../docs/specs/accessibility-audit.md)):

| Principle | Core WCAG 2.2 AA / Entry AAA Focus Areas | Concrete Entry Implementation & CI/QA Checks |
| :--- | :--- | :--- |
| P — Perceivable | Text alternatives (1.1.1); semantic structure & reading order (1.3.1); color not sole cue (1.4.1); contrast `>= 7:1` Light & Dark AAA design target (`>= 4.5:1` AA floor, `>= 3:1` UI components/borders — 1.4.3, 1.4.6, 1.4.11); resize/reflow without horizontal page overflow (1.4.4, 1.4.10). | Provide `alt`/`aria-label` text on icon-only controls and charts; use proper semantic table headers (`<th scope>`); pair status badge colors and P&L variance colors with icons + text; verify flipped badge contrast in **both Light and Dark themes**; never disable pinch-to-zoom; stack narrow-screen rows gracefully (allowing local scroll only inside dense 2D financial grids). |
| O — Operable | Full keyboard access & zero keyboard traps (2.1.1, 2.1.2); skip-to-content / landmark navigation (2.4.1); descriptive page titles (2.4.2); logical focus order & visible unobscured focus indicator (2.4.3, 2.4.7, 2.4.11); primary interactive target sizes `>= 44×44 px` AAA target (`>= 24×24 px` AA floor — 2.5.5, 2.5.8); reduced motion (`prefers-reduced-motion`). | Drive every sidebar link, Domain Tab, Queue Strip filter, table row, Review-Before-Commit drawer, auth password toggle, and confirmation modal by keyboard alone; trap focus inside open modal dialogs, close on `Escape`, and restore focus to the triggering row/button on close; keep focus rings high-contrast and never hidden behind sticky bars; honor `prefers-reduced-motion` for transitions and smooth scrolling; ensure no essential actions rely exclusively on hover. |
| U — Understandable | Page language attribute (3.1.1); predictable navigation & no surprise context shifts on input (3.2.1–3.2.4); clear error identification in text (3.3.1); persistent visible labels (3.3.2); actionable error suggestions (3.3.3); financial/data error prevention via review, reversal, or confirmation (3.3.4). | Set HTML `lang` attribute accurately; keep sidebar/tab order consistent across all 14 authenticated screens; never auto-submit or navigate solely on focus/dropdown change without clear affordance; associate every input via explicit `<label for="id">`; list validation errors clearly in text alongside exact recovery guidance; require Review-Before-Commit previews before posting journals, releasing payment batches, running payroll, disposing assets, or closing periods. |
| R — Robust | Valid semantic HTML and accurate Name, Role, Value exposure (4.1.2); programmatically determinable status messages (4.1.3). | Use native `<button>`/`<a>`/`<nav>`/`<main>`/`<aside>`/`<table>` elements before custom ARIA; expose dynamic state on custom components (`role="tablist"`/`aria-selected` on Domain Tabs, `role="dialog"`/`aria-modal` on Detail Drawers, `aria-expanded` on collapsible sections, `aria-pressed` on password visibility toggles); announce live updates (saved confirmation, posting delayed/posted transitions, auth & validation error summaries, updated queue counts) via `aria-live` regions so screen readers speak changes without stealing focus. |

---

### 11.10 Wave 4 Design, Usability & Accessibility Release Gates

Before retiring a legacy screen under Section 9's Strangler Fig migration, each upgraded Module Workbench (and the Home Workbench and Settings / IAM screens) must pass five release gates:

1. **Trunk Test Pass (Krug):** Every Canonical Screen passes all 7 Trunk Test orientation checks across Maker, Checker, Releaser, and Read-Only visual modes.
2. **Nielsen 10-Heuristic Inspection:** Zero unresolved severity-3 (major) or severity-4 (usability catastrophe) violations against the table in 11.8.
3. **WCAG 2.2 AA Verification:** Automated accessibility scan (e.g., axe-core in Playwright) returns zero critical/serious violations across desktop and narrow viewports, paired with a manual keyboard-only walkthrough (tab order, focus restoration, `Escape` handling, visible focus indicators, zero traps).
4. **3-User DIY Usability Test (Krug):** Run lightweight 15–30 minute task-based sessions with 3 representative users per core Workbench cluster (e.g., Personal/Household, AP/AR/Payroll clerk, Approver/Controller) watching for hesitations, jargon confusion, or missed control evidence—fixing the highest-severity friction immediately rather than logging long backlogs.
5. **Visual & Token Consistency Check:** Confirm zero hardcoded off-scale spacing/hex colors, zero `em`-based nested font sizes, zero pure `#000000` text, zero unwired placeholder chrome, and zero regression against the 5 Combinatorial UI Invariants in `test/ui-capability-fuzz.test.js`.

