# ADR-0034: Server-Side Workbench Projection & Configurable `access_tier` Data-Scoping Contract

- **Status:** Accepted & Implementing
- **Date:** 2026-12-31
- **Extends:** [ADR-0004](0004-entry-erp-shell-and-app-extraction.md), [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0033](0033-custom-role-dag-prerequisite-enforcement.md)
- **Tracks:** EPIC `#1046`, `#1050`

## Context

Entry.ERP's Permission DAG (`src/models/auth/permission-graph.js`) and [Resource Subroles Catalogue](../specs/resource-subroles-catalog.md) reduce the 92 operational capabilities across 13 modules and 28 resource groups into **149 finite, DAG-closed Resource Subroles**. Administrators can now compose arbitrary custom roles dynamically at runtime (`erp_custom_roles`, [ADR-0033](0033-custom-role-dag-prerequisite-enforcement.md)).

Previously, `docs/specs/entry-ux-dag-projection-dsl-spec.md` (`dsl: 2.0.0`) assumed a **design-time-only** projection pipeline that generated static screens before deployment. That assumption creates two tensions:

1. **Dynamic Custom Roles & Live SoD State:** When an administrator composes a new custom role, changes a user's `access_tier`, or records a compensating control / risk acceptance at runtime, static build-time screens still require runtime slot-gating and server-side redaction to avoid leaking unauthorized actions or financial figures.
2. **Configurable `access_tier` Enforcement Gap:** `ACCOUNT_ACCESS_TIERS` (`general`, `payroll`, `banking`, `executive`) exists in `permission-graph.js` and `account-scoping.js`, but `access_tier` is not yet configurable on custom roles, user assignments, or module workflow specs, nor is its server-side field/column/preview projection contract formally bound to workbench generation.

Two projection options were evaluated:
- **Option 1 — Pure Design-Time Generation:** Emit static CSP-safe HTML/JS per module from workflow specs at build time. Clean diffs, but still requires runtime filtering for custom roles, `access_tier`, and live SoD dispositions.
- **Option 2 — Server-Side / Backend-Driven Workbench Projection (with CI Proof & Bespoke Escape-Hatch Slots):** Run a single deterministic projection engine on the backend per request — and run the exact same engine in CI across the finite `Subroles × access_tier × SoD` state space.

## Decision

Entry.ERP adopts **Option 2: Server-Side / Backend-Driven Workbench Projection** with explicit, configurable **`access_tier`** data scoping and **named escape-hatch slots** for bespoke accounting workflows.

### 1. Declarative Canonical Module Workflow Specs (Author Once per Module)

Each of the 12 operational ERP modules defines one declarative **Module Workflow Spec** (authored once per module, not once per role) declaring:

- **Resources & Lifecycle States:** e.g., `Supplier Bill: Draft → Pending Approval → Approved → Batched → Released → Paid`.
- **Transitions & Subrole Guards:** which canonical capability / Resource Subrole unlocks each state transition, primary CTA, row action, and lookup picker.
- **Field & Column `access_tier` Tags:** every field, table column, KPI tile, and summary total declares its minimum confidentiality tier (`general`, `payroll`, `banking`, or `executive`).
- **Review-Before-Commit Contracts:** accounting impact previews and mandatory confirmation steps before posting or releasing funds.
- **Named Bespoke Widget Slots (Escape Hatches):** genuinely specialized accounting interfaces — such as a balanced multi-line **Journal Entry grid**, **Bank Statement Reconciliation matcher**, or **Pay Run / STP worksheet** — are NOT forced into generic CRUD forms. They are declared as named custom slots inside the workflow spec and mounted by purpose-built, CSP-safe v2 components that receive the server-projected permissions and `access_tier` scope.

### 2. Server-Side Projection Engine (Least Privilege by Construction)

For every authenticated workbench request, the backend projection engine evaluates:

$$\text{ProjectedWorkbench} = \text{project}(\text{ModuleWorkflowSpec},\; \text{EffectiveSubroles},\; \text{EffectiveAccessTiers},\; \text{LiveSodContext})$$

- **Zero unauthorized surface leaves the server:** Tabs, buttons, workflow transitions, columns, and restricted financial fields the caller lacks authority for are **stripped before serialization** (either as server-rendered HTML or as a signed JSON UI-Blueprint consumed by 5 thin, CSP-safe v2 primitives: *Register Table*, *Workflow Form*, *Detail Drawer*, *Review-Before-Commit Panel*, and *SoD Disposition Banner*).
- **Instant Custom Role adaptation:** Any custom role composed in **Administration → People & Access → Roles & Permissions** immediately renders an exact, valid workbench with zero rebuild or redeploy.
- **Same engine in CI (Zero Drift):** CI runs the exact same projection engine across the finite `Resource Subroles × access_tier × SoD` matrix to prove zero dead doors, zero missing lookup pickers, zero `access_tier` leaks, and to emit golden Playwright expectations.

### 3. Normative Two-Layer Data-Scoping Contract (`access_tier` + `field_scopes`)

Account and sensitive-field confidentiality remains **strictly orthogonal** to feature RBAC (Resource Subroles), structured into two clean, finite layers:

#### Layer 1 — Account Confidentiality Tiers (`access_tiers`: GL accounts, journals, financial statements)

| Tier | Default | Covers |
| :--- | :--- | :--- |
| `general` | Always included for operational roles | Standard operational accounts, customers, suppliers, bills, invoices, stock, projects, non-confidential ledger lines. |
| `payroll` | Explicit grant required | Payroll-tagged GL accounts, wages/super expense accounts, payroll clearing detail. |
| `banking` | Explicit grant required | Bank/cash GL accounts, treasury cash-position totals, bank-feed ledger accounts. |
| `executive` | Explicit grant required | Director loan accounts, equity/dividends, executive adjustments, consolidated totals touching restricted tiers. |

#### Layer 2 — Sensitive Field Groups (`field_scopes`: non-GL sensitive fields & fieldsets across modules)

Rather than hundreds of per-column toggles, sensitive non-GL fields across all modules map to **7 named Sensitive Field Groups**:

| Field Scope Key | Label | Sensitive Fields Covered |
| :--- | :--- | :--- |
| `employee.personal_pii` | Employee Personal PII | TFN, date of birth, residential address, personal phone/email, emergency contacts. |
| `employee.remuneration` | Employee Pay & Super | Base salary, hourly rate, allowances, superannuation, payslip gross/net breakdowns. |
| `banking.account_details` | Organisation Bank Details | Live bank balances, BSB/account numbers, bank-feed credentials, ABA headers. |
| `counterparty.bank_details` | Supplier & Customer Bank Details | Supplier/customer BSB, account numbers, payment remittance bank details. |
| `commercial.cost_and_margin` | Commercial Cost & Margin | Inventory unit cost, COGS, gross margin, supplier cost pricing, investment cost base. |
| `tax.identifiers_and_filings` | Tax Identifiers & Statutory Filings | TFN/ABN filing credentials, BAS/IAS working papers, ATO/STP lodgement payloads. |
| `executive.equity_and_loans` | Executive Equity & Director Loans | Director loan terms, dividend schedules, confidential management adjustments. |

1. **Role-Level Configuration (`erp_custom_roles` & Built-in Templates):** Every custom role persists explicit `access_tiers_json` (default `["general"]`) and `field_scopes_json` (default `[]`), configurable in **Administration → People & Access → Roles & Permissions** alongside Resource Subroles.
2. **Account-Level Configuration (`accounts.access_tier`):** Administrators and Chart of Accounts managers (`books:account:manage`) configure each GL account's confidentiality tier (`PATCH /api/v1/accounts/:id/access-tier`) directly in **Entry.Books → Chart of Accounts**.
3. **User-Level Effective Resolution & Operating-Arrangement Caps:**
   - Effective `access_tiers` and `field_scopes` = union of the user's assigned role grants **intersected** with any explicit user cap or operating-arrangement restriction.
   - Under `OWNER_MANAGED_RESTRICTED_STAFF`, restricted employees are **hard-capped to `access_tiers: ['general']` and `field_scopes: []`** regardless of operational subroles granted.
   - Admin Duty sessions (`ADR-0005`) hold **zero** operational `access_tiers` (`[]`) and **zero** operational `field_scopes` (`[]`).
4. **Four-Channel Server-Side Enforcement (Fail-Closed):**
   - **Projected UI & API Payloads:** Columns, form fields, and KPI cards whose `access_tier` is absent from the caller's effective tiers are omitted on the server before response serialization.
   - **Balanced Contra Masking (Journals & Review-Before-Commit):** Any journal or posting preview touching an account outside the caller's `access_tiers` replaces restricted lines on the server with an explicitly labelled balanced contra line (e.g., `[Restricted — Payroll] · Dr $63,200`) so visible `Dr == Cr` holds without disclosing restricted account names, employee names, or individual balances.
   - **Anonymized Summary Rollups (Reports & Home KPIs):** Statutory/management reports and dashboard totals either require full tier coverage or roll restricted accounts into a single anonymized summary line (`Restricted accounts (N)`) accompanied by a calm header notice (`Scoped view — some accounts restricted`).
   - **Zero Side-Channel Leakage:** `Cmd+K` global search, Home Needs-Attention counts, CSV/PDF exports, audit/SoD conflict explanations, and lookup pickers enforce the identical server-side `access_tier` filter so restricted figures never leak via search snippets, counts, or error messages.

### 4. Non-Negotiable UI/UX Craft, Accessibility & QA Contract

Server-side projection MUST NEVER degrade visual craft or accessibility into generic "auto-generated CRUD":

1. **Craft & Accessibility Built Into the 5 Shared Primitives:** The 5 v2 renderer primitives (*Register Table*, *Workflow Form*, *Detail Drawer*, *Review-Before-Commit Panel*, *SoD Disposition Banner*) MUST enforce `tokens.css` typography/spacing, Minimal-Pill Discipline, strict CSP (zero inline handlers), zero raw browser dialogs, semantic headings/`<th scope="col">`, `aria-live` announcements, keyboard navigation with `Escape` focus restoration, `prefers-reduced-motion`, WCAG 2.2 AA conformance, and Entry's AAA design targets (`7:1` primary text contrast, `4.5:1` amber/tertiary text, `44×44px` primary hit targets).
2. **Mandatory Release Gates Apply Equally to Projected Screens:** Every server-projected module workbench MUST pass:
   - Automated `npm run lint:ui-dsl` (including `scanBannedPatterns` and `verifyModuleWireframes`) and `ui-capability-fuzz.test.js`.
   - Automated Playwright + axe-core WCAG 2.2 AA and multi-viewport responsive checks (Android, iPhone, iPad, `800×600`, `1024×768`, desktop; `#1204`).
   - Side-by-side visual QA against the module's `1200×720` SVG wireframe, Krug's 7-point Trunk Test, and Nielsen's 10 Usability Heuristics (zero unresolved severity 3–4 issues).
3. **Human-Readable Copy Only:** Projected screens MUST NEVER leak internal `snake_case` keys, capability strings, or `UPPER_SNAKE_CASE` enum tokens into user-facing labels.

## Consequences

- **Positive:** Security by construction — unauthorized controls and confidential `payroll`/`banking`/`executive` data never reach the browser.
- **Positive:** Massive delivery leverage — ~80% of ERP screens share 5 reusable v2 primitives driven by declarative Module Workflow Specs, while bespoke accounting tools (Journal Editor, Bank Reconciliation, Pay Run Calculator) keep hand-crafted UX inside declared escape-hatch slots.
- **Positive:** Custom Roles and `access_tier` changes take effect immediately without rebuilding static assets, while CI proves every projected state using the exact same engine.
- **Trade-off:** Requires authoring and versioning one canonical Module Workflow Spec per module before generating its workbench, and adding `access_tiers` persistence/UI to `erp_custom_roles` and user assignments as a prerequisite delivery slice.


## Effective custom-role data scopes (ADR-0034 extension)

The live request resolver treats custom-role data scopes as effective grants, not editor-only metadata. On Operational Duty, `GET /api/v1/me/capabilities` returns the deduplicated union of valid user-level and assigned custom-role `accessTiers` and `fieldScopes`. Removing a custom role removes any tier or field scope no longer granted by another assigned role or user-level grant. Unknown scope keys are filtered from effective projection and rejected at role-write validation. Admin Duty receives only the `general` access tier and no operational sensitive-field scopes; operational custom-role scopes never cross the Admin Duty boundary.

The v2 Effective Access UI consumes these resolved values and displays both Data Access tiers and Sensitive Field Groups. This keeps the role editor, effective-access inspector and request-time data-scope projection aligned.
