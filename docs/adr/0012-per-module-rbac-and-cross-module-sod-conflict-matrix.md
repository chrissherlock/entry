# ADR-0012: Per-Module RBAC & Cross-Module Segregation of Duties (SoD) Conflict Matrix

- **Status:** Accepted & Implementing
- **Date:** 2026-12-14
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md), [ADR-0009](0009-entity-book-type-vs-ui-profile.md)
- **Implementation & Developer Guide:** `src/models/erp/sod-conflict-matrix.js`, `src/models/auth/permission-graph.js` ($G_{dep}$ / $G_{sod}$ capability resolver), and [Permission Graph & Capabilities Guide](../guides/permission-graph-and-capabilities.md)

## Context

`Entry.ERP` evolved from a standalone bookkeeping application (`Entry.Books`) into a 12-module ERP suite (`books`, `leases`, `loans`, `stock`, `payroll`, `treasury`, `payables`, `receivables`, `tax`, `assets`, `projects`, `investments`). Previously, role administration exhibited a **split-brain RBAC** pattern:

1. **`books.db` (`users` & `roles`)** exposed a single monolithic **Operational Role** dropdown (`Business Owner`, `Controller`, `Bookkeeper`, `Payroll Clerk`, etc.) bundling permissions across multiple modules (`payroll.manage`, `ap.approve`, `bank.reconcile`, `novated_leases.manage`, `books:control_account_override`).
2. **`erp.db` (`user_module_grants`, `ADR-0005`)** stored coarse per-module grants (`none | viewer | operator | approver | owner` + `is_module_admin`) for each module, but lacked named intra-module specialist roles (such as separating Treasury `cash_handler` from `bank_reconciler`) and had **no cross-module Segregation of Duties (SoD) conflict detection**.
3. Without a cross-module SoD conflict engine, an ERP Administrator could inadvertently assign toxic role combinations across module boundaries—such as **Payables Creator + Treasury Payment Releaser/Reconciler** (fictitious-vendor disbursement fraud), **Payroll Processor + Treasury Cash Disburser** (ghost-employee fraud), or **Subledger Operator + Entry.Books Control Account Override** (silent subledger-to-GL manipulation).

## Decision

### 1. Authoritative Per-Module Grants in `erp.db` (Hybrid Role Model)
- **`erp.db` (`user_module_grants`)** is the single authoritative source of truth for per-module operational access across all 12 ERP modules, administered exclusively under **Admin Duty** in **Entry.ERP Administration (`/erp/settings`)**.
- Each module uses a **hybrid role model**:
  - A standardized 5-tier operational ladder (`none`, `viewer`, `operator`, `approver`, `owner`) plus `is_module_admin` (`0 | 1`).
  - Optional named **domain roles** (`domain_role`) where internal SoD splits exist within a single module:
    - **`books`:** `journal_preparer`, `journal_approver`, `control_overrider`
    - **`treasury`:** `cash_handler`, `bank_reconciler`
    - **`payables`:** `ap_clerk`, `ap_approver`
    - **`receivables`:** `ar_billing_clerk`, `ar_cash_applier`, `credit_analyst`, `collections_specialist`, `ar_approver`

Specialist roles refine, but never independently create, operational authority. The operational tier establishes the general authority ceiling; module-specific domain-role policy may further split or restrict particular duties (for example, an AP Clerk cannot approve payment batches even when the general tier is `approver`). The minimum tier is enforced at the persistence boundary:

| Module | Specialist domain role | Minimum operational tier |
| :--- | :--- | :--- |
| `books` | `journal_preparer` | `operator` |
| `books` | `journal_approver` | `approver` |
| `books` | `control_overrider` | `approver` |
| `treasury` | `cash_handler` | `operator` |
| `treasury` | `bank_reconciler` | `operator` |
| `payables` | `ap_clerk` | `operator` |
| `payables` | `ap_approver` | `approver` |
| `receivables` | `ar_billing_clerk` | `operator` |
| `receivables` | `ar_cash_applier` | `operator` |
| `receivables` | `credit_analyst` | `operator` |
| `receivables` | `collections_specialist` | `operator` |
| `receivables` | `ar_approver` | `approver` |

A specialist role is valid at its minimum tier or any higher active tier, but does not thereby inherit the other specialist role's duties. For example, `approver + ap_clerk` remains an AP Clerk, not an AP Approver. The `owner` tier is deliberately unrestricted and retains the module-owner SoD semantics. A non-empty specialist role is always invalid with `none` or `viewer`. When a grant update downgrades a module to `none` or `viewer` without explicitly supplying `domainRole`, the existing specialist role is cleared; explicitly submitting a non-empty specialist role with an inactive tier is rejected.

- **Entry.Books Settings → Users** displays a read-only summary of the user's Entry.Books baseline role and links directly to **Entry.ERP Administration (`/erp/settings`)** for per-module role and SoD conflict management.

### 2. Job Role Templates & Legacy Global Role Migration
- To preserve onboarding convenience, `src/models/erp/sod-conflict-matrix.js` defines reusable **Job Role Templates** (`business_owner`, `controller`, `accountant`, `bookkeeper`, `ap_clerk`, `ar_clerk`, `payroll_officer`, `treasury_reconciler`, `lease_manager`, `investment_analyst`, `external_auditor`) that pre-populate multiple modules at once while running live SoD evaluation.
- Existing global roles from `books.db` automatically map to their corresponding starter per-module grant presets on migration (`mapLegacyGlobalRoleToModuleGrants`).

### 3. Cross-Module & Intra-Module SoD Conflict Matrix (`evaluateSodConflicts`)
Every grant preview (`POST /api/v1/erp/users/:id/grants/preview-sod`) and save (`PATCH /api/v1/erp/users/:id/grants`) evaluates a deterministic conflict matrix across 3 severity tiers:

| Rule Code | Severity | Toxic Combination | Control Risk |
| :--- | :---: | :--- | :--- |
| `SOD-CRIT-01` | **CRITICAL** | Admin self-escalation (`actorUserId === targetUserId` granting `approver`/`owner` or `isErpAdmin`/`isModuleAdmin`) | Unilateral self-approval & privilege escalation |
| `SOD-CRIT-02` | **CRITICAL** | Same-module `isModuleAdmin` + operational `approver`/`owner` | Configure posting rules/controls AND approve postings in the same module |
| `SOD-HIGH-01` | **HIGH** | `payables` creator (`operator`/`ap_clerk`/`owner`) + `treasury` cash/reconciliation (`operator`/`cash_handler`/`bank_reconciler`/`approver`/`owner`) | Fictitious vendor creation & unauthorized cash disbursement |
| `SOD-HIGH-02` | **HIGH** | `payroll` processor (`operator`/`owner`) + `treasury` cash/reconciliation | Ghost-employee payroll & unverified disbursement |
| `SOD-HIGH-03` | **HIGH** | Any subledger `operator` (`leases`, `loans`, `stock`, `payroll`, `payables`, `receivables`, `assets`, `investments`, `projects`) + `books` Control Override (`approver`/`owner`/`control_overrider`) | Silent GL control-account manipulation bypassing subledger tie-out |
| `SOD-HIGH-04` | **HIGH** | `treasury` Cash Handler (`cash_handler`/`operator`/`owner`) + Bank Reconciler (`bank_reconciler`/`approver`/`owner`) | Lapping & concealment of cash discrepancies |
| `SOD-HIGH-05` | **HIGH** | `payables` Creator (`ap_clerk`/`operator`) + Payables Approver (`ap_approver`/`approver`/`owner`) | Self-approved vendor bills & payment runs |
| `SOD-HIGH-06` | **HIGH** | `tax` Filer (`operator`/`approver`/`owner`) + `books` Control Override (`owner`/`control_overrider`) | Unreviewed statutory BAS/IAS manipulation |
| `SOD-HIGH-07` | **HIGH** | `receivables` Cash Applier (`ar_cash_applier`) + AR Approver (`ar_approver`/`approver`/`owner`) | Misapplied customer cash concealed by credit memo or write-off approval |
| `SOD-MED-01` | **MEDIUM** | `stock` Custodian (`operator`/`owner`) + `payables` Creator (`operator`/`ap_clerk`/`owner`) | Inventory receipt & vendor invoice collusion |
| `SOD-MED-02` | **MEDIUM** | `isErpAdmin = true` + operational `approver`/`owner` on any module | Dual-duty concentration (requires distinct Admin Duty password) |
| `SOD-MED-03` | **MEDIUM** | `projects` Manager (`operator`/`owner`) + `payables` Approver (`approver`/`ap_approver`/`owner`) | Unchecked project expenditure approval |

### 4. Governance-Mode-Aware Enforcement & Audited Risk Acceptance Waivers
Enforcement adapts to the ERP system's `governanceMode` (`ADR-0009`):

- **`SINGLE_OWNER` (Personal Finances / Sole Individual):** Conflicts are evaluated and surfaced as **informational badges** only; saving grants is never blocked.
- **`DUAL_DUTY_MAKER_CHECKER` (Business / Multi-User ERP):**
  - **CRITICAL conflicts** are **hard-blocked** (`409 SOD_CRITICAL_CONFLICT_FORBIDDEN`) — no waiver is permitted.
  - **HIGH conflicts** are blocked by default (`409 SOD_WAIVER_REQUIRED`) unless accompanied by an active or newly submitted **Risk Acceptance Waiver** (`sod_conflict_waivers` in `erp.db`) specifying:
    1. `mitigatingControl` (mandatory free-text explanation, minimum 15 characters, e.g., *"Director reviews signed monthly bank statements and AP payment batch totals"*), and
    2. `expiresAt` (future ISO-8601 date/timestamp, max 365 days, forcing periodic re-review).
  - Accepted waivers are stored immutably in `sod_conflict_waivers` and logged to `erp_audit_logs` (`erp.sod_waiver.granted` / `erp.sod_waiver.revoked`).
  - **MEDIUM conflicts** display advisory warning badges without blocking save.

## Consequences

- **Positive:** Eliminates split-brain role administration, gives small businesses pragmatic audited waivers instead of unworkable rigid blocks, and protects mid-size ERPs from cross-module fraud triangles across all 12 modules.
- **Trade-offs:** Adds `domain_role` to `user_module_grants` and a `sod_conflict_waivers` table in `erp.db` (backward-compatible additive migrations on startup).
- **Follow-on:** Future satellite modules automatically inherit SoD matrix coverage by declaring their roles in `MODULE_ROLE_CATALOG` and adding cross-module rules to `SOD_CONFLICT_RULES`.
- **Addendum (2026-12-22 — `settings:dag:read` Whole-System DAG Gate):** Full-system permission and screen topology views (the panoramic **Full System DAG** in Effective Access and **Tenant Diagnostics → System Overview & Blueprint** via `GET /api/v1/erp/system-blueprint`) are gated by `settings:dag:read` (`hasFullDagPermission()`), which is automatically enabled for **Business Owners** (`operationalRole === 'owner'`) and **Super Admins / ERP Admins** (`isErpAdmin`) and withheld from regular `viewer` / `operator` / `approver` accounts to prevent least-privilege information disclosure.
- **Addendum (2026-12-28 — Legacy Flat Permission Consolidation & Platform/IAM Scope, `#145`):**
  - **Authoritative sources during migration:** `erp.db:user_module_grants` is authoritative for all 12 operational financial modules; `PLATFORM_GOVERNANCE_CATALOG` (`src/models/erp/sod-conflict-matrix.js`) is the first-class scope for IT/IAM administrative duty (`users.manage`, `roles.manage`, `settings.system`, `tokens.manage`, `systems.create`, `systems.delete`, `audit.view`, `legal_entity.*`, `identity.*`), keeping administrative duty strictly segregated from financial posting authority.
  - **Canonical bridge (`src/models/auth/permission-bridge.js`):** Maps 100% of flat permission keys (`PERMISSION_TO_ADR0012_MAP`) and predefined roles (`resolveLegacyRoleAuthority()`) to ADR-0012 grants and Platform/IAM domains, reconciling `controller`, `accountant`, and `ap_specialist` (`payables:ap_clerk`, not `books:journal_preparer`) with zero CRITICAL/HIGH SoD conflicts.
  - **Permission-key standardization:** `books.control_account_override` is the canonical dot-separated key; `canonicalizePermissionKey()` and `actorHasPermission()` maintain full backward compatibility for persisted `books:control_account_override` grants until legacy flat permission arrays are retired after `#133` completes endpoint migration.
  - **Parity enforcement:** `test/unit/auth/permission-consolidation-parity.test.js` fails on any unmapped permission, unmapped predefined role, IT/financial duty leakage, or key-alias drift.
