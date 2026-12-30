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

### How Permission Unlocking Works (Prerequisites)

Entry enforces a strict **Permission Dependency Graph** in both the user interface and the server API ([ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md)):

- **Higher permissions stay locked until their prerequisites are ticked.**
  - For example, in **Entry.Books**, you must tick **Look up Accounts** before **View Accounts** unlocks, and you must tick **View Accounts** before **Manage Accounts** unlocks.
  - Some actions also depend on lookups in related resources — for example, **Create Journals** requires **View Journals**, **Look up Accounts**, and **Look up Tax Codes** so that account and tax dropdowns work cleanly.
- **Hover any greyed-out permission** to see the exact prerequisites it requires (for example: `Requires: View Accounts`).
- **Unticking a prerequisite clears dependent permissions automatically.** If you untick **View Accounts** while **Manage Accounts** is checked, **Manage Accounts** is automatically cleared so the role can never enter a broken state.
- **Server-side enforcement:** If an API client calls `POST /api/v1/erp/roles` or `PATCH /api/v1/erp/roles/:id` without including every required prerequisite, the server rejects the request with `400 MISSING_CAPABILITY_PREREQUISITES` and lists the missing permissions.

### Admin Duty Boundary

Operational custom roles cannot include **Admin Duty** permissions (`Users & Access` or `Permission Graph` administration). Administrative duties remain strictly separated from operational accounting permissions ([ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)).

---

## 3. Reviewing Separation of Duties (SoD) Conflicts

As you select permissions, Entry automatically checks for Separation of Duties conflicts (such as holding both **Create Supplier Bills** and **Approve Supplier Bills**, or **Manage Bank Statements** and **Create Bank Transfers**):

- If no conflicts exist, the builder displays **SoD Clean**.
- If conflicts exist, an expandable **Separation of Duties conflicts** panel groups them cleanly by **Scope** (module name or **Cross-Module**), **Conflict** (`Maker + Checker`, `Maker + Releaser`, `Checker + Releaser`, or specific cross-module rule), and **Conflicting Permissions**.
- For small organisations (such as sole operators or two-person teams), non-critical combinations are **warned rather than blocked** so you can still configure practical roles while documenting compensating controls or accountable-owner acknowledgement.

---

## 4. Related Technical References

- [ADR-0033: Explicit DAG Prerequisite Enforcement for Custom Roles](../adr/0033-custom-role-dag-prerequisite-enforcement.md)
- [Permission Graph & Capability Guide](permission-graph-and-capabilities.md)
- [Entry UX/UI Architecture & DAG-First Projection DSL Specification](../specs/entry-ux-dag-projection-dsl-spec.md)
