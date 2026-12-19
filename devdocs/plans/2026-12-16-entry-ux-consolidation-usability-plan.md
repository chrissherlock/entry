# Entry UX Consolidation & Usability Plan

<!-- lifecycle-metadata -->
> **Status:** `Proposed`
> **Owner:** entry.erp
> **Updated:** 2026-12-18
> **Roadmap Stage:** Cross-cutting UX Architecture & Usability Consolidation


**Document State:** Living implementation plan; the lifecycle block above is authoritative.
**Repository:** `chrissherlock/entry`
**Related Specifications:** [Operations UX information architecture](../../../docs/specs/operations-ux-ia.md); [ERP module ownership matrix](../../../docs/specs/erp-module-ownership-matrix.md)

---

## Executive Summary

This plan defines a unified UX and permission architecture for **Entry** that keeps the interface calm, action-first, and role-driven while making custom-role edge cases mathematically testable—and integrates cross-cutting security, accounting, outbox, and UX remediation tracked in the repository issue backlog.

1. **Permission Model as Graph Theory:** Rather than scattering ad-hoc `if (user.can(...))` checks across the frontend, Entry's permissions are modeled as two overlaid graphs on the same set of permission nodes: a **Prerequisite DAG ($G_{\text{dep}}$)** for dependencies and an **Undirected SoD Conflict Graph ($G_{\text{sod}}$)** for Segregation of Duties. A role is valid if and only if it is downward-closed in $G_{\text{dep}}$ (an order ideal) and an independent set in $G_{\text{sod}}$ (checked after transitive closure so indirect conflicts are caught automatically). True submodules inherit user-permission ceilings from their parent module, whereas standalone operational modules (like Payables or Stock) sit as sibling roots with only a *system-level* posting link to `Entry.Books`.
2. **Combinatorics & Automated Testing:** Inside a single module, dependencies and SoD conflicts collapse a $2^k$ power set down to roughly **8–30 valid states** (currently **137 saveable per-module states** across the 11 modules in `sod-conflict-matrix.js`, tightening to **\~90–100** once `domainRole` prerequisites are enforced). Because the UI is compositional, automated testing verifies the **sum** of valid states per module ($\sum V_i$) rather than the global Cartesian product ($\prod V_i$), backed by minimal invalid witnesses, a pairwise cross-module covering array, and Home/Sidebar presence checks.
3. **Account-Level Data Scoping (Payroll Confidentiality):** Account visibility stays out of feature RBAC (`permissions.js`) so it does not explode the permission space. Accounts instead carry a small, orthogonal `access_tier` attribute (`general`, `payroll`, `banking`, `executive`). Payroll posts aggregated summary journals via a `Payroll Clearing` account, cross-tier journals render **masked contra lines** so debits and credits stay balanced visually, and statutory whole-entity reports either require full CoA visibility or roll restricted tiers into an anonymized summary line.
4. **Structural Inference & CI Governance:** Most permission rules are derived automatically from `module:resource:action` grammar entailment, resource foreign-key `references` (auto-inheriting `:lookup`), and `controlRole` tags (`maker`, `checker`, `releaser`, etc.) for algebraic SoD rules. Automated CI guardrails enforce a self-describing permission schema, cycle detection, no-orphan cross-checks between backend routes and UI manifests, least-privilege runtime smoke tests, and a repo-root rule file (`AGENTS.md` / `CONTRIBUTING.md`).
5. **The Workbench Pattern, Controls-Driven UX & Screen Scope:** Combinatorial counts do **not** multiply the screens you build. Entry separates **Canonical Screens (13 total: Home Workbench, 11 Module Workbenches, and Settings / IAM)**, **Visual Modes (\~3–5 per module)**, and **Valid Combinatorial Test States (\~10–30 per module)**. Each Module Workbench is assembled from four predictable slots—**Top Action Bar**, **Status & Queue Strip**, **Domain Tabs** (landing dynamically on the first permitted tab), and an **In-Place Detail Drawer**—using internal controls and `controlRole` metadata to drive clean handoffs, inline verification evidence, and graceful record-level SoD messaging.
6. **Extensibility, Custom Modules & Sole-Trader SoD:** Specialized third-party utilities and custom vertical modules integrate cleanly without polluting Entry's core schema or UI by combining **Service Principals**, **namespaced DAG extensions (`ext.<module>:*`)**, **`external_id`/idempotency keys**, **namespaced `JSONB` metadata**, **outbox-backed webhooks**, **declarative Workbench drawer cards**, and an **entity-level SoD mode** (`strict` vs. `SINGLE_OWNER` / `advisory`) for solo operators.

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

### 3.1 Application Shell (Shared Across Every Screen)

* **Slim Top Context Bar (Max 4 Regions):**
  1. `Entry` brand mark (returns to Home).
  2. **Active System Context:** Entity/book name, currency, and a prominent Environment badge (with a full-width amber warning strip in `Testing` / `Development`).
  3. **Workspace View Indicator:** `Personal View` or `Business View` with a clear explanation that it affects presentation only.
  4. **User Menu Popover:** Houses secondary controls (`My Preferences`, `Theme`, `Timezone`, `User Manual`, `Settings`, `Sign Out`).
* **Persistent Left Sidebar:** Replaces the card-grid launcher everywhere. Grouped by user work area (`Money / Planning / Accounting` in Personal view; `Finance / Operations / People / Accounting` in Business view), with `Settings` and `Administration` anchored at the bottom.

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
| **Canonical Screens** | **13** *(Home Workbench + 11 Module Workbenches + Settings / IAM)* | The actual UI views designed and built. | Your build list—every job has one door. |
| **Visual Modes per Screen** | **\~3–5 per module** (e.g., *Maker*, *Checker*, *Releaser*, *Read-Only*, *Config*) | Distinct visual shapes the same screen takes when inspected by eye. | What you design for and spot-check in the browser. |
| **Valid Combinatorial States** | **137 currently saveable** *(\~90–100 after `domainRole` prerequisites)* | Every legal subset of permissions inside each module. | What the automated Node/Playwright test suite runs through to verify zero dead tabs, empty bars, or `403`s. |

### 3.5 Worked Example: Payables Workbench Across Four Visual Modes

This walkthrough demonstrates how **one canonical Payables Workbench** (`apps/payables/`) adapts dynamically across four distinct visual modes—**Maker**, **Checker**, **Releaser**, and **Read-Only Auditor**—using the exact same four-slot layout driven by `GET /api/v1/me/capabilities`.

#### Mode 1: Maker (AP Clerk)

* **Effective Capabilities:** `payables:bill:create`, `payables:bill:edit`, `payables:batch:draft` *(plus inferred `payables:bill:read`, `payables:batch:read`, `payables:supplier:lookup`, `books:tax_code:lookup`)*.
* **SoD Boundary:** Cannot approve bills or release payment batches.

```text
PAYABLES                                      [ + New Bill ]  [ Draft Payment Batch ]
─────────────────────────────────────────────────────────────────────────────────────
[ 4 Drafts ]   [ 2 Rejected ]   [ 9 Awaiting Approval ]   [ 3 Due This Week ]

[ Bills ]   Payment Batches
─────────────────────────────────────────────────────────────────────────────────────
Supplier            Ref          Due Date     Amount      Status
Acme Office Co.     INV-4091     18 Dec       $1,240.00   Saved (Draft)
Bright Logistics    BL-882       19 Dec       $4,850.00   Rejected · Fix Needed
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
─────────────────────────────────────────────────────────────────────────────────────
[ 9 Awaiting Your Approval ]   [ 3 Overdue ]   [ 14 Approved This Week ]

[ Bills ]
─────────────────────────────────────────────────────────────────────────────────────
Supplier            Ref          Due Date     Amount      Status
CloudHost Pty Ltd   CH-9921      20 Dec       $3,200.00   Awaiting Approval
Northside Legal     NL-104       22 Dec       $8,500.00   Awaiting Approval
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
─────────────────────────────────────────────────────────────────────────────────────
[ 2 Batches Ready to Release ]   [ 1 Released Today ]

[ Payment Batches ]
─────────────────────────────────────────────────────────────────────────────────────
Batch ID        Source Account        Bills   Total Amount   Status
PAY-2026-12A    Operating Bank        12      $24,680.00     Approved · Ready
PAY-2026-12B    Operating Bank        4       $6,120.00      Approved · Ready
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
─────────────────────────────────────────────────────────────────────────────────────
[ 4 Drafts ]   [ 9 Awaiting Approval ]   [ 142 Posted to Books ]

[ Bills ]   Payment Batches   Suppliers
─────────────────────────────────────────────────────────────────────────────────────
Supplier            Ref          Due Date     Amount      Status
CloudHost Pty Ltd   CH-9921      20 Dec       $3,200.00   Approved · Posted to Books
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

## 4. Role-First Workflow Map (Baseline Archetypes)

To ensure screens are designed around real daily jobs rather than database tables, workflows are separated by **rhythm** (Daily vs. Periodic) and filtered by **what to hide**.

| Formal Role | Daily Workflows *(Action Bar + Work Queue)* | Periodic Workflows *(Secondary Tabs / Scheduled)* | What to Hide *(Anti-SAP Filter)* |
| :--- | :--- | :--- | :--- |
| **Personal / Household User** | Record expense, income, or transfer; attach receipt; check everyday & offset balances; pay upcoming bills. | Match bank transactions; review home loan interest audit or novated lease savings; check budget & net worth. | Debits/credits, GL account numbers, control accounts, journal batches, outbox status. |
| **AP Clerk** | Enter supplier bills from email/PDF; match bills to POs/receipts; maintain suppliers; assemble draft payment batches. | Review supplier aging; reconcile supplier statements; chase stuck approvals. | Payment release (SoD), GL expense-account pickers (default by supplier/category), outbox sync. |
| **AR Clerk** | Create & send customer invoices; record incoming payments; follow up overdue invoices. | Send monthly customer statements; review AR aging; flag doubtful debts. | Control-account wiring, revenue-recognition rules, period locking. |
| **Payroll Officer** | Maintain employee records; prepare pay run; review gross-to-net & exceptions; issue payslips. | Superannuation & tax filings; payroll summaries; year-end statements. | Picking 5+ GL wage/liability/clearing accounts on every pay run. |
| **Stock / Operations Clerk** | Receive stock; issue/consume items; transfer between locations; log project time & materials. | Stocktakes & cycle counts; record shrinkage/discrepancies; check low-stock alerts. | Inventory asset, COGS, and shrinkage GL mappings on the new-SKU form. |
| **Bookkeeper / GL Accountant** | Categorize & match bank feeds; post/fix routine journals; clear reconciliation exceptions. | Bank/card reconciliations; BAS/GST & tax workpapers; accruals/prepayments; depreciation runs. | DevOps/deployment pipelines, environment promotion, raw outbox retry controls. |
| **Controller / Approver / Owner** | Review & approve pending bills, payment batches, payroll runs, and journal drafts; check cash position & alerts. | Close fiscal periods; review P&L, Balance Sheet, Cash Flow; oversee loans, leases, investments, budgets. | High-volume data-entry forms (keep approvals, variances, and exceptions front & center). |
| **System Administrator** | Manage users, roles, and SoD conflicts; inspect failed accounting deliveries; configure module defaults. | Review audit trails; manage environments/systems, cutover controls, and backups. | Keep admin completely separated from day-to-day operational workbenches. |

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

1. **Prerequisite DAG** $G_{\text{dep}} = (V, E_{\text{dep}})$: Directed edges $(u \to v)$ meaning *"granting $u$ requires $v$."* Because a single permission can require multiple parents (e.g., both a module read and a cross-module `*:lookup`), this is a true **Directed Acyclic Graph (DAG)** rather than a strict tree.
2. **SoD Conflict Graph** $G_{\text{sod}} = (V, E_{\text{sod}})$: Undirected edges $\{u, v\}$ meaning *"$u$ and $v$ cannot coexist in the same role."*

A role $R \subseteq V$ is **valid** if and only if it is:

* **Downward-closed in $G_{\text{dep}}$** (an *order ideal*): for every $u \in R$, all reachable prerequisites of $u$ are also in $R$.
* **Independent in $G_{\text{sod}}$** (an *independent set*): no edge in $E_{\text{sod}}$ has both endpoints in $R$.

Model prerequisites directly in `src/models/auth/permissions.js`:

```js
'payables:bill:create':   { requires: ['payables:bill:read', 'payables:supplier:lookup'] },
'payables:bill:approve':  { requires: ['payables:bill:read'] },
'payables:batch:release': { requires: ['payables:batch:read', 'treasury:account:lookup'] }
```

**Why Graph Theory Resolves the Custom-Role UI Problem:** Most ERPs scatter hundreds of ad-hoc `if (user.can(...))` checks across the frontend and hope administrators never combine the wrong checkboxes. Replacing ad-hoc checks with two formal adjacency lists gives Entry four architectural guarantees:

* **Structural correctness via order ideals:** Enforcing downward-closed subsets prevents half-built forms and broken dropdowns before a user can ever hit a `403`.
* **Automatic indirect SoD enforcement:** Checking the transitive closure of $R$ against $E_{\text{sod}}$ catches indirect Segregation-of-Duties violations (if $A$ requires $B$, and $B$ conflicts with $C$, then $A$ implicitly conflicts with $C$) automatically, even across modules.
* **Tractable verification:** Graph decomposition (combined with orthogonal `access_tier` data scoping) turns an intractable $2^N$ UI state space into a few hundred fast, deterministic tests.
* **Single source of truth across the stack:** The exact same graph definition drives the Admin Role Editor, the interactive DAG explorer, the `GET /api/v1/me/capabilities` resolver, and CI acyclicity (Kahn's algorithm / DFS) and invariant checks—so docs, UI, and backend cannot drift apart.
* **Pairing math with human clarity:** Graph theory guarantees the interface never breaks or contradicts itself; pairing it with the Role-First Workflow Map (Section 4) and Anti-SAP principles (Section 2) ensures the screens that *do* appear feel effortless to use at 9 AM.

### 6.2 Parent-to-Submodule Dependencies

Keep **system/entity dependencies** strictly separate from **user-permission dependencies**:

* **System / Entity Dependency:** An operational module (e.g., *Payables*) requires `Entry.Books` to be enabled for the organization so transactions can post to the ledger.
* **User-Permission Dependency:** Operational clerks (e.g., AP Clerk, Stock Clerk) must **not** require direct `Entry.Books` read/write permissions just to use their operational module, preserving least privilege and SoD.
* **True Submodule Coupling:** Where a submodule lives directly inside a parent domain (e.g., *Bank Reconciliation* under `Entry.Books`, or *Novated Leases* under `Leasing`), apply tiered parent-to-child permission gating. This prunes the valid state space sharply:

  $$
  V_{\text{tree}} = \sum_{p \in V_P} \prod_{j=1}^{k} V_{S_j}(p)
  $$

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

1. **Exhaustive Valid Per-Module Tests ($\sum_{i=1}^{M} V_i$):** Generate and test *every* valid permission subset (order ideals in $G_{\text{dep}}$ that are independent sets in $G_{\text{sod}}$) inside each module independently (**137 saveable states today; \~90–100 after tightening `domainRole` prerequisites**).
2. **Minimal Invalid Witnesses ($O(E_{\text{dep}} + E_{\text{sod}})$):** Deterministically test 1 minimal failing case per dependency edge (`B` without `A`), 1 per intra- or cross-module SoD conflict rule (**11 rules in `SOD_CONFLICT_RULES`**), and indirect SoD conflicts via transitive closure.
3. **Cross-Module Pairwise (2-Way) Covering Array:** Guarantee every valid `(Module A state, Module B state)` pair appears together at least once on the Home Workbench and Sidebar.
4. **Randomized Fuzz Suite (200–500 custom roles):** Assert five hard UI invariants on every generated bundle:
   * **No dead doors:** Every rendered sidebar link resolves to an authorized landing tab (zero `403`s on navigation).
   * **No broken forms:** Every rendered Action Bar button has all backend write *and* `*:lookup` prerequisites satisfied.
   * **No empty chrome:** Zero empty sidebar groups, zero empty action bars, and zero empty tab bars render.
   * **Zero-permission safety:** Empty capability sets render the clean fallback state.
   * **SoD integrity:** No custom role passing `sod-conflict-matrix.js` ever renders conflicting action pairs on the same workbench.

### 6.6 Visual Permission DAG & Interactive Explorer

Entry's permission model is structured as a **Prerequisite DAG ($G_{\text{dep}}$) with overlaid SoD Conflict edges ($G_{\text{sod}}$)**, paired with an orthogonal account data-scoping filter.

#### Single-Module DAG (Illustrative: Payables)

```text
[payables:bill:read]  (Root — unlocks Payables workbench)
 │
 ├── [payables:bill:create] ──────────┐
 │    ├── [payables:bill:edit]        │ (multiple parents: requires BOTH
 │    └── [payables:batch:draft]      │  bill:read AND supplier:lookup)
 │         ║                          ▼
 │         ║  != SoD Conflict    [payables:supplier:lookup]  (id + name only)
 │         ║
 ├── [payables:bill:approve]
 │         ║
 │         ║  != SoD Conflict
 │         ║
 ├── [payables:batch:release] ── ─ ─ ─► [treasury:account:lookup]  (cross-module lookup)
 │
 ├── [payables:supplier:read]
 │    └── [payables:supplier:manage]  (!= SoD with batch:release)
 │
 └── [payables:config:manage]         (GL defaults — independent of SoD branches)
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
├── Payables    (Sibling Root) ── ─ ─ ─► [System-level posting to Books]
├── Payroll     (Sibling Root) ── ─ ─ ─► [System-level summary posting to Books]
├── Treasury    (Sibling Root) ── ─ ─ ─► [System-level posting to Books]
├── Stock       (Sibling Root) ── ─ ─ ─► [System-level posting to Books]
├── Assets      (Sibling Root) ── ─ ─ ─► [System-level posting to Books]
├── Projects    (Sibling Root)
├── Tax / BAS   (Sibling Root)
└── Investments (Sibling Root)

Legend:   ├──  User permission requires parent permission (G_dep)
          ─ ─► System/outbox dependency only (user does NOT need Books access)
```

#### Orthogonal Account Data-Scoping Filter

```text
  Permission DAG + SoD Graph              Data-Scoping Filter (Row-Level)
  ──────────────────────────────          ───────────────────────────────
  "Can I open Chart of Accounts     +     [✓] General    (visible)
   or view Journal Ledger?"               [ ] Payroll    (hidden / masked contra line)
                                          [ ] Executive  (hidden / masked contra line)
```

#### Deliverable: Interactive Permission DAG Explorer

An **interactive version** of this permission graph must be built (both as a standalone developer/documentation visualizer and embedded into `Settings → People & Access` for administrators). Driven directly by `src/models/auth/permissions.js` ($G_{\text{dep}}$) and `src/models/erp/sod-conflict-matrix.js` ($G_{\text{sod}}$), the interactive explorer must support:

* **Click-to-toggle nodes:** Selecting a permission computes its transitive closure in $G_{\text{dep}}$, automatically highlighting and enabling all parent prerequisites and implied `*:lookup` nodes.
* **Live direct & indirect SoD conflict highlighting:** Selecting a node visually locks and highlights both direct and indirect conflicting nodes in $G_{\text{sod}}$ with a plain-English explanation of the SoD rule.
* **Live UI capability preview:** Displays the resulting Sidebar items, default landing tabs, and Action Bar buttons that would render for the selected custom role.
* **Role preset loader & combinatorial readout:** Lets admins/developers load any predefined role or QA Persona Deck preset and inspect valid vs. pruned permission counts per module.

### 6.7 Ongoing Governance, Schema Enforcement & CI Guardrails

As new features and permissions are added over time, compliance must be enforced mechanically rather than relying on human or AI memory.

1. **Self-Describing Permission Schema (`src/models/auth/permissions.js`):** Every permission entry must be a structured object with required metadata—never a bare string. A startup/test validator rejects any entry missing required fields:

   ```js
   'payables:bill:approve': {
     module: 'payables',
     kind: 'approve',                     // 'read' | 'lookup' | 'write' | 'approve' | 'admin'
     controlRole: 'checker',              // 'maker' | 'checker' | 'releaser' | 'custodian' | 'observer'
     requires: [],                        // Escape hatch for non-obvious business prerequisites only
     dataScope: null,                     // Or 'account_tier' if row-level scoped
     uiSlots: ['payables.action.approve'] // Or explicit backendOnly: true
   }
   ```
2. **Automated CI Guardrails (Run on Every Commit):**
   * **Graph Integrity Check:** Runs Kahn's algorithm / DFS cycle detection on $G_{\text{dep}}$ and verifies every referenced prerequisite and SoD conflict key exists.
   * **No-Orphan Cross-Check:** Cross-checks `permissions.js`, API route middleware, and the Module UI Manifest. Any backend permission lacking a UI slot (unless marked `backendOnly: true`) or any UI button referencing an unregistered permission fails CI.
   * **Auto-Scaling Combinatorial & Fuzz Suite:** Because the valid-state enumerator and UI invariant fuzzer read directly from the registry, adding a new permission automatically puts it under exhaustive per-module and randomized UI testing.
   * **Explicit SoD Acknowledgment:** Any new `write`, `approve`, or `release` permission must either carry a `controlRole` (inheriting algebraic SoD rules) or explicitly declare `sodConflicts: 'none'` so SoD review is always visible in the diff.
3. **Repo-Level Developer & AI Guardrails (`AGENTS.md` / `CONTRIBUTING.md`):** Maintain a concise *"Adding a New Permission"* rule at the repository root pointing to `devdocs/plans/entry-ux-consolidation-plan.md` and the CI validation command, ensuring both human contributors and AI coding assistants follow the schema and get immediate, actionable test feedback if anything is missed.

### 6.8 Structural Permission Inference (Baking Dependencies Into the Model)

To avoid relying on developers manually typing every prerequisite into `requires: [...]`, derive the majority of $G_{\text{dep}}$ and $G_{\text{sod}}$ **structurally** from the permission grammar, resource foreign keys, and control-loop roles—leaving `requires` as a small escape hatch for non-obvious business rules.

1. **Grammar-Inferred Intra-Resource Prerequisites:** Enforce a strict three-part key grammar: `module:resource:action` (e.g., `payables:bill:approve`). A fixed `ACTION_IMPLIES` map automatically entails same-resource prerequisites:

   ```js
   const ACTION_IMPLIES = {
     lookup:  [],
     read:    ['lookup'],
     create:  ['read'],
     edit:    ['create'],
     approve: ['read'],
     release: ['read'],
     void:    ['read']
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

   * Within a module: `maker` $\neq$ `checker`, `maker` $\neq$ `releaser`, `checker` $\neq$ `releaser`.
   * Across modules: e.g., `payables:maker` $\neq$ `treasury:reconciler`. New permissions tagged with a `controlRole` automatically inherit all applicable SoD boundaries; `sod-conflict-matrix.js` only needs explicit pairwise entries for genuine exceptions.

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

Third-party integrations and custom vertical modules plug directly into the **same Prerequisite DAG ($G_{\text{dep}}$) and SoD Conflict Graph ($G_{\text{sod}}$)** without creating a second security model:

* **Service Principals obey $G_{\text{dep}}$ and $G_{\text{sod}}$:** Granting a Service Principal `stock:adjustment:create` automatically computes its transitive closure (including `stock:item:lookup` and `stock:location:lookup`) so API calls do not fail with surprise `403`s, while still blocking toxic combinations (such as granting a stock sync bot `treasury:batch:release`).
* **One-Way Namespaced Extension Nodes:** Custom modules register permissions under an isolated prefix (`ext.<module>:<resource>:<action>`, e.g., `ext.aquarium:mortality:sync`). Extension nodes may declare prerequisite edges pointing *into* core Entry permissions (e.g., `ext.aquarium:mortality:sync` $\to$ `stock:adjustment:create`), never the reverse—ensuring uninstalling an extension cleanly prunes its subgraph without leaving orphans.

### 8.4 Entity-Level SoD Mode (Sole-Trader / Micro-Business Support)

Strict multi-person Segregation of Duties cannot be enforced on a one-person business where the owner is simultaneously Maker, Checker, and Releaser. Entry supports an **Entity-Level SoD Mode** configured in `Settings → Organisation` (already backed by `governanceMode` in `sod-conflict-matrix.js`):

* **`DUAL_DUTY_MAKER_CHECKER` (Default for Multi-User Companies):** Enforces $G_{\text{sod}}$ hard blocks in the Role Editor, API, and Workbench UI.
* **`SINGLE_OWNER` (Sole Traders & Micro-Businesses):** Allows the solo owner to hold overlapping control roles without being blocked from daily operations, while logging self-approved actions in the audit trail for their external accountant or tax agent. Service Principals in multi-user entities remain bound by strict SoD boundaries.

### 8.5 Surfacing External Data in Entry's Workbench UI

* **Declarative Detail Drawer Cards:** Integrations can register a lightweight display schema instructing a core Module Workbench's **In-Place Detail Drawer** how to render their namespaced `metadata` as a clean, read-only card styled natively by Entry (e.g., an *"Aquarium Details"* card inside `entry.stock`).
* **Capability-Gated Custom Module Links:** Full third-party or vertical custom modules (with their own decoupled frontends) register a sidebar entry gated by `ext.<module>:read` and talk to the same Entry API.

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

The UX consolidation sequence is coordinated with the repository's dependency-ordered remediation backlog: security and accounting invariants precede cross-module outbox and multi-database reliability work, which in turn precede broad Workbench rollout.

### Wave 1 / Phase 0: Immediate P0 Security, SoD Hardening & Stop-the-Bleeding *(Immediate)*

* **Audit Wave 1 — SSRF, Auth & SoD Hardening:**
  * \[ \] **`SEC-01` & `SEC-02`:** Remove client-supplied `leasingBaseUrl` and `erpBooksBaseUrl` across `src/app.js`, `reports.js`, and all 7 satellite dispatchers; route in-process or pin to server-configured allowlisted origins without forwarding `Cookie`/`Authorization`/`apiToken`.
  * \[ \] **`SEC-03`:** Strip `enforceSod` from client-writable `req.body.erpGrants` on `POST/PATCH /api/v1/users`; enforce `requireErpAdminDuty` + SoD and pass `req.user` as audit actor.
  * \[ \] **`SEC-04`:** Fix `Entry.Lease` RBAC/SoD bypasses (derive `userId` from `req.user.username`, `bookId` from `req.system?.slug`, gate `POST /leasing/api/v1/roles`, fail closed when `governanceMode !== 'SINGLE_OWNER'`).
  * \[ \] **`SEC-05`:** Authenticate `SUBLEDGER_API` producers on `POST /api/v1/ledger-events` (HMAC internal token or bound `int:<module>` service principal) and block client-supplied control-account overrides.
  * \[ \] **`SEC-09`–`SEC-12`:** Lock down `PUT /api/v1/config`, `POST /api/v1/erp/provision`, `resolveAuthorizedLedgerId` on `/ledger-events` & `/identity/context`, and Service Token `allowedLedgerIds` scope escalation.
  * \[ \] **RBAC Policy Bugs (`sod-conflict-matrix.js`):** Fix fail-open fallback in `mapLegacyGlobalRoleToModuleGrants`, reject `domainRole` on `none`/`viewer` tiers + add tier guards to Payables SoD helpers, and close `owner` + `domainRole` SoD bypasses in Treasury and Books.
* **UX Stop-the-Bleeding:**
  * \[ \] Fix `erp-shell.js` to render `app.displayName` instead of `app.name`.
  * \[ \] Add a disposal proceeds input to `apps/assets/` (remove hardcoded `proceedsCents: 0`).
  * \[ \] Hide raw outbox sync buttons behind `Administration` diagnostics and freeze adding new features to `Entry.Books → Operations`.
  * \[ \] Publish the **13-Screen Canonical UI Map** declaring which `apps/*` modules replace legacy `public/` tabs (especially consolidating the 3 lease UIs).

### Wave 2 / Phase 1A: Runtime RBAC, Accounting Invariants & Permission Graph Foundation *(1–2 Weeks)*

* **Audit Wave 2 — Runtime RBAC & Accounting Integrity:**
  * \[ \] **`SEC-06`–`SEC-08`:** Add `requirePermission` to all 10 Commercial Lifecycle endpoints and `/api/v1/core/*`; enforce `requireModuleRole(appKey, { minRole, allowedDomainRoles })` across all satellite APIs so `viewer` cannot mutate and `ap_clerk` cannot approve.
  * \[ \] **`ACC-02`–`ACC-04`:** Wire `validateControlAccountLines` into `createItemizedExpense` and `saveOpeningBalances` (replacing hard `DELETE` with immutable reversals); fix tie-out variance sign inversion (`+` instead of `-`) and wire all satellite balance providers; emit `investment.trade_buy` / `investment.trade_sell` to fix backwards `SELL` postings.
  * \[ \] **`ACC-05`–`ACC-08`:** Normalize period lock / year-end close comparisons to `YYYY-MM-DD`, harden `assertReversalOrigin`, fix Commercial Lifecycle invoicing/GST/transaction bugs, and fix `journal.reverse` command options/return shape.
* **Permission Graph & CI Guardrails:**
  * \[ \] Reconcile legacy `permissions.js` with `ADR-0012` (`sod-conflict-matrix.js`), formalize the **Prerequisite DAG ($G_{\text{dep}}$) + SoD Conflict Graph ($G_{\text{sod}}$)**, structural inference layer (`module:resource:action`, resource foreign-key `references`, `controlRole`), and `*:lookup` split in `GET /api/v1/me/capabilities`.
  * \[ \] Add CI schema, cycle detection, no-orphan cross-check, and **least-privilege execution smoke tests**, plus the repo-root `AGENTS.md` *"Adding a New Permission"* guardrail.
  * \[ \] Add the **Combinatorial & Custom-Role Fuzz-Testing Suite** (`test/ui-capability-fuzz.test.js`) covering all valid per-module states (\~90–100), minimal invalid witnesses, pairwise cross-module pairs, and the 5 UI invariants.

### Wave 3 / Phase 1B: Shared Outbox, Multi-DB Lifecycle & Thin UX Frame *(1–2 Weeks)*

* **Audit Wave 3 — Outbox, Multi-DB & API Contracts:**
  * \[ \] **`OUT-01` & `OUT-03`:** Build one shared `packages/shared-outbox/` dispatcher (exponential backoff, max-attempt dead-lettering, lease locking, `X-Module-Guid`) and wire `Entry.Stock` plus all 6 incomplete satellite dispatchers.
  * \[ \] **`OUT-04`–`OUT-07`:** Wrap multi-step satellite writes + outbox inserts in `withTransaction`; extend `.zip` backup/restore (`OUT-02`) and `deleteSystem`/`resetTutorialSystems` (`OUT-05`) to cover `erp.db` and all 10 satellite DBs atomically; register all DB handles for graceful shutdown (`OUT-06`); sync `MODULE_MANIFESTS` and `docs/openapi/v1.json` (`OUT-07`); mount CSRF & rate limiting on satellite apps.
* **Thin UX Frame & Shared Shell (Audit Wave 4 Foundations):**
  * \[ \] **`UX-01` & `UX-02`:** Repair the broken ERP topbar shell across all 6 Layer 2–4 satellite apps (`APP_BRANDS`, `type="module"`, `#erp-nav-root`) and eliminate stored DOM XSS / inline `<script>` CSP conflicts in `investments` and `treasury`.
  * \[ \] **`UX-03`–`UX-05`:** Fix Settings bugs (Job Role Template `.reset()` order, dead Organisation Logo card, and `multiDb` hiding Entry.ERP App Access controls).
  * \[ \] Define the **Module UI Manifest** contract (self-collapsing chrome + declarative extension drawer cards) in `packages/shared-ui/`, build the **Slim Top Context Bar + Persistent Sidebar**, **Home Workbench**, shared CSS tokens, and reusable **Slide-Over Detail / Review-Before-Commit** drawers.
  * \[ \] Build the **Interactive Permission DAG Explorer** (dev visualizer + embedded in `Settings → People & Access`).
  * \[ \] Apply the Workbench frame end-to-end to **Entry.Books** (Everyday vs. Accounting split + split-pane CoA) and **Treasury** (Physical vs. Virtual offset allocations).

### Wave 4 / Phase 2: Role-Driven Module Workbenches, Data Scoping & Extensibility *(Iterative)*

* **Audit Wave 4 — Replace Stub Satellite Pages (`UX-06`) With Canonical Workbenches:**
  * \[ \] Build **Payables**, **Tax**, **Assets**, and **Projects** directly on the 4-slot, controls-driven **Module Workbench** pattern (clean SoD handoffs, inline control evidence, role-specific audit capture), moving all GL mappings into `Settings → Accounting Configuration`.
  * \[ \] Upgrade **Stock**, **Payroll**, **Leasing**, **Loans**, **Investments**, and **Commercial Lifecycle** using the proven Workbench components.
  * \[ \] Seed the **QA Persona Deck** (Section 5) as dev/staging test accounts for rapid UX verification.
* **Data Scoping & Third-Party Extensibility:**
  * \[ \] Implement **Account `access_tier` Data Scoping**, Payroll summary posting via clearing account, and masked contra lines on cross-tier journals.
  * \[ \] Add **Third-Party Extensibility Primitives**: `external_source`/`external_id`, `Idempotency-Key` support, namespaced `JSONB` metadata, scoped **Service Principals**, namespaced DAG extension support (`ext.<module>:*`), and outbox-backed signed webhooks.

### Phase 3: Onboarding, Settings & Verification

* \[ \] Unify `onboarding.html`, `new-system.html`, and `life-check.html` into one plain-English guided first-run flow.
* \[ \] Split `settings.html` into `My Preferences`, `Organisation` (including Entity-Level SoD Mode), `People & Access` (embedding the Interactive Permission DAG Explorer and Service Principal management), and `Accounting Configuration`.
* \[ \] Run real-user "bite your tongue" usability sessions on the 3–4 core golden paths.
* \[ \] Resolve remaining WCAG 2.2 AA/AAA gaps (ARIA tab panels, unlabeled controls, Posting Rules badge contrast, `aria-live` banners) and add browser-level keyboard/zoom accessibility tests.

---

## 11. Open Decisions to Refine Next

* \[ \] **Canonical UI Map:** Confirm which legacy `public/` tabs are retired in favor of `apps/*`.
* \[ \] **First 3 Golden Paths:** Pick the exact 3 daily workflows to refine and test first once Wave 1–2 security and accounting fixes land.