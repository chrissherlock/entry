# Managing Roles and Permissions (Administrator Guide)

This guide explains how ERP Administrators inspect built-in roles, review Separation of Duties (SoD) conflicts, and create custom roles in the v2 **Administration** workspace.

## 1. Opening Roles & Permissions

1. Sign in to your Entry ERP workspace.
2. Click the **Duty badge** in the top header bar and switch to **Admin Duty** (requires an account with Admin Duty enabled).
3. In the left navigation under **Administration**, select **People & Access**.
4. Select the **Roles & Permissions** tab.

You will see three sections:

- **Custom Roles:** Tenant-specific roles created by your administrators from individual permissions.
- **Built-in Role Templates:** Ready-made multi-module job profiles (such as *Financial Controller*, *Bookkeeper*, *Accounts Payable Clerk*, *Payroll Officer*, and *External Auditor*).
- **Specialized Module Domain Roles:** Focused single-module operational roles (such as *AP Clerk*, *AP Approver*, *Cash Handler*, *Bank Reconciler*, and *Credit Analyst*).

Click **Inspect** on any role to expand a full-width, module-by-module permission table (`Module` | `Resource` | `Permissions`) and review any Separation of Duties conflicts.

---

## 2. Creating or Editing a Custom Role

Click **+ New Custom Role** (or **Edit** on an existing custom role) to open the Custom Role builder.

### Choosing Named Subroles per Resource

Instead of toggling raw checkboxes, each module groups its permissions into **resource rows** ordered top-to-bottom by dependency (for example, in **Entry.Receivables**: `Customers` → `Customer Invoices` → `Credit Limits` → `Customer Receipts`). Each row provides a single **Subrole** selector drawn from the [Resource Subroles Catalogue](../specs/resource-subroles-catalog.md):

- **Live permission summary:** Selecting a subrole (such as *Journal Preparer*, *Supplier Bill Approver*, or *Payment Batch Releaser*) immediately displays its exact granted permissions beside the selector (for example, `Permissions: Look up · View · Create`).
- **Zero broken states:** Every subrole is pre-validated against the Permission Dependency Graph ([ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md)), so you can never accidentally grant a higher action without its required `Look up` and `View` prerequisites.
- **Locked subroles & one-click prerequisite inclusion:** If a subrole depends on a subrole in another row or another module (for example, *Journal Preparer* requires *Account Lookup* + *Tax Code Lookup*, or *Lease Contract Preparer* requires *Entry.Books: Tax Code Lookup*), it appears as a disabled option in the dropdown and an inline **Unavailable** hint below the row names the exact prerequisite subrole(s). Click any prerequisite link to automatically select that prerequisite subrole and unlock the option.
- **Safe cascade on downgrade:** If you later lower a prerequisite row (for example, setting *Tax Codes* back to *No Access*), any dependent subrole automatically steps down to its highest still-valid subrole so the role remains DAG-valid.
- **Server-side enforcement:** If an API client calls `POST /api/v1/erp/roles` or `PATCH /api/v1/erp/roles/:id` without including every required prerequisite, the server rejects the request with `400 MISSING_CAPABILITY_PREREQUISITES` and lists the missing permissions.

### Filtering Subroles with SoD Conflicts (By Organisation Type)

At the top of the Custom Role builder, the **Show subroles with SoD conflicts** toggle adapts to your organisation's governance mode:

- **Structured Teams (`DUAL_DUTY_MAKER_CHECKER`):** Defaults to **OFF**, hiding the 23 combined subroles that mix incompatible duties within a single resource (such as *Journal Self-Approver (SoD)* or *Credit Limit Full Operator (SoD)* — reducing *Credit Limits* from 17 choices to 7 clean choices). Administrators can still enable the toggle when creating a documented-waiver role.
- **Sole Operators / Single-Owner Organisations (`SINGLE_OWNER`):** Defaults to **ON** with an explicit residual-risk notice so sole traders can select combined operational subroles while still recording the underlying SoD conflicts for audit and compensating-control review.
- **SoD Disabled (`SOD_DISABLED` — Not Recommended, Deliberate Override):** Available in **Administration → Organisation** behind an explicit danger warning and confirmation checkbox. **Why this option exists:** If an organisation chooses to disable Separation of Duties, Entry provides an explicit `SOD_DISABLED` mode so that the permanent audit trail (`erp.governance.sod_disabled`), SoD Diagnostic & Fixer, and Organisation banner clearly flag that an administrator **deliberately turned off SoD**—distinguishing a deliberate control override from a genuine sole operator using `SINGLE_OWNER` mode (and discouraging multi-user teams from misrepresenting themselves as `SINGLE_OWNER` or sharing accounts). Admin Duty isolation (`ADR-0005`) is never disabled.

### Admin Duty Boundary

Operational custom roles cannot include **Admin Duty** permissions (`Users & Access` or `Permission Graph` administration). Administrative duties remain strictly separated from operational accounting permissions ([ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)).

---

## 3. Reviewing Separation of Duties (SoD) Conflicts

As you select subroles, Entry automatically checks for both intra-resource and cross-row/cross-module Separation of Duties conflicts (such as holding both *Supplier Bill Preparer* and *Payment Batch Releaser*, or *Bank Statement Reconciler* and *Bank Transfer Preparer*):

- If no conflicts exist, the builder displays **SoD Clean**.
- If conflicts exist, each affected resource row highlights its selector and displays an **inline SoD conflict explanation** directly underneath (naming the conflict type and conflicting permission pair), and the **Separation of Duties conflicts** table at the top of the editor opens automatically, grouped by **Scope**, **Conflict**, and **Conflicting Permissions**.
- For small organisations (such as sole operators or two-person teams), non-critical combinations are **warned rather than blocked** so you can configure practical roles while documenting compensating controls or accountable-owner acknowledgement.

---

## 4. Related Technical References

- [Resource Subroles Catalogue Specification](../specs/resource-subroles-catalog.md)
- [ADR-0033: Explicit DAG Prerequisite Enforcement for Custom Roles](../adr/0033-custom-role-dag-prerequisite-enforcement.md)
- [ADR-0035: Subrole-First Permission Architecture](../adr/0035-subrole-first-permission-architecture.md)
- [ADR-0036: Module-Scoped Permission Isolation & Inter-Module Trust Boundary](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md) *(Every module's subroles are 100% self-contained — granting a Payables, Payroll, Receivables, or Stock subrole never requires granting permissions in another module.)*
- [Permission Graph & Capability Guide](permission-graph-and-capabilities.md)
- [Entry UX/UI Architecture & DAG-First Projection DSL Specification](../specs/entry-ux-dag-projection-dsl-spec.md)


## Stock reversal and outbox recovery permissions

These are three distinct authorities on two different Stock resources. They are not aliases for Books journal permissions, and they must remain separate in role assignment, effective capability projection, API middleware and UI controls.

| Resource Subrole | What it authorises | What it does not authorise |
|---|---|---|
| **Stock Movement Reverser** (`stock:movement:reverser`) | Initiating a full Stock-owned compensation for an eligible, latest, fully acknowledged posted movement. It requires Stock Item Viewer (`stock:item:viewer`) as a cross-resource prerequisite and includes movement lookup/read prerequisites. | Creating, editing, approving or voiding arbitrary Books journals; choosing journal lines, accounts, debit/credit directions or posting amounts; replaying outbox events; reversing a movement with later activity or without complete Books acknowledgement. |
| **Stock Outbox Viewer** (`stock:outbox:viewer`) | Inspecting Stock outbox events and append-only replay history. | Dispatching/replaying events, creating Stock movements or initiating a posted-movement correction. |
| **Stock Outbox Releaser** (`stock:outbox:releaser`) | Dispatching or replaying only eligible immutable Stock outbox events with their original payload and idempotency identity. | Editing event content, manufacturing a new business fact, reversing a posted movement, or exercising Books journal authority. |

**Why Books journal permission is not required:** the Stock operator submits a signed, typed business correction that references the original Stock movement and Books event/journal. Stock does not accept caller-supplied journal lines. The Books receiver independently verifies the signed producer, original posting, entity/ledger/module scope, one-reversal invariant, period lock and completed-reconciliation restrictions. Books then constructs the reversing journal from its own persisted original journal lines or rejects the request. A rejected or unacknowledged compensation remains unresolved in Stock; it is not reported as posted.

The Stock workbench obtains effective capabilities from `GET /api/v1/me/capabilities` and shows **Reverse** only to a Stock Movement Reverser for an eligible latest posted movement. The API independently enforces `stock:movement:reverser`; hiding the button is not the security control. Outbox inspection and recovery remain API-only in this release and use their separate Viewer and Releaser subroles. Never grant `journal.create` to solve a Stock **reversal or outbox recovery** permission failure. Item creation and purchase/sale/count posting still use the legacy `journal.create` route guard; consumables, warehouse, adjustment, landed-cost and reconciliation routes are currently authenticated-only rather than resource-subrole-gated. Those endpoints are outside #1211 and are not made Stock-only by the Reverser or Outbox roles.
