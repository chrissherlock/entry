# Developer Guide: Permission Graph (`G_dep` / `G_sod`) & UI Capabilities

- **Source Module:** [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js)
- **HTTP Endpoints:** `GET /api/v1/me/capabilities`, `GET /api/v1/workbench/summary`, `GET /api/v1/erp/permission-tree`, `POST /api/v1/erp/permission-tree/preview`, `GET /api/v1/erp/system-blueprint` (mounted in [`src/app.js`](../../src/app.js))
- **Normative Specs & ADRs:** [ADR-0012](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0035](../adr/0035-subrole-first-permission-architecture.md), [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md), [Entry UX Architecture Spec](../specs/entry-ux-architecture-spec.md)

> **Module-Scoped Permission Isolation (ADR-0036):** Capability prerequisites in `G_dep` are strictly **intra-module**. No module capability or subrole may depend on a foreign module permission; cross-module writes flow through signed inter-module events/commands, and foreign reference dropdowns flow through trusted module-owned pickers (`GET /api/v1/modules/:module/pickers/:pickerKey`). Cross-module SoD (`G_sod`) remains fully active at the human-principal level.
- **Automated Verification:** `test/unit/auth/permission-graph.test.js`, `test/architecture/ux/ui-capability-fuzz.test.js`, `test/integration/api/workbench-capabilities.test.js`

---

## 1. Mental Model: Two Overlaid Graphs

Rather than scattering ad-hoc `if (user.role === 'ap_clerk')` checks across frontend code, Entry models authorization as **two overlaid graphs** over canonical `module:resource:action` capability keys:

1. **Prerequisite DAG (`G_dep`):** Directed edges `u -> v` meaning *"granting `u` requires `v`."*
   - **Grammar-inferred intra-resource edges (`ACTION_IMPLIES`):** `read` implies `lookup`; `create`, `draft`, `approve`, `release`, `void`, `manage` imply `read`; `edit` implies `create`.
   - **Foreign-key `:lookup` inheritance (`RESOURCES`):** Any mutating action (`create`, `edit`, `draft`, `release`) on a resource automatically inherits `:lookup` on every referenced resource (e.g., `payables:bill:create` automatically inherits `payables:supplier:lookup`, `books:tax_code:lookup`, and `projects:project:lookup`) without granting management `:read`.
   - **Explicit escape hatch (`requires`):** Reserved strictly for non-obvious business prerequisites.
2. **Undirected SoD Conflict Graph (`G_sod`):** Undirected edges `{u, v}` meaning *"`u` and `v` cannot coexist in the same role"* under `governanceMode = 'DUAL_DUTY_MAKER_CHECKER'`.
   - **Algebraic intra-module rules:** Derived automatically from `controlRole` (`maker != checker`, `maker != releaser`, `checker != releaser`) unless a node declares `sodConflicts: 'none'`.
   - **Explicit cross-module or custodian pairs:** Declared via `sodConflicts: [...]` (e.g., `payables:supplier:manage != payables:batch:release`, `treasury:statement:manage != payables:bill:create`).

A role's effective capability set is always evaluated on its **downward-closed transitive closure** in `G_dep` (`computeTransitiveClosure()`), ensuring indirect SoD conflicts are caught automatically.

---

## 2. Governance Modes (`DUAL_DUTY_MAKER_CHECKER`, `TWO_PARTY_FOUR_EYES`, `SINGLE_OWNER`, and `SOD_DISABLED`)

- **`DUAL_DUTY_MAKER_CHECKER` (Default for 3+ person teams):** Static Maker/Checker/Releaser overlaps are strictly flagged and blocked.
- **`TWO_PARTY_FOUR_EYES` (2-person co-owner / partnership teams):** Both principals can initiate and approve, while Four-Eyes rules prevent self-approval.
- **`SINGLE_OWNER` (Genuine sole operator):** Permits direct posting while keeping overlapping duties visible as residual-risk advisories for accountable-owner acknowledgement and compensating controls.
- **`SOD_DISABLED` (Ill-Advised — Deliberate SoD Override):** Explicitly turns off operational SoD blocking behind a mandatory danger confirmation explaining fraud, error, and audit-qualification risks. **Forensic audit rationale:** Entry provides this explicit mode so that an administrator who **deliberately disables SoD** is permanently flagged in `erp_audit_logs` (`erp.governance.sod_disabled`) and in **SoD Diagnostic & Fixer** (`SOD_DELIBERATELY_DISABLED`), clearly distinguishing deliberate control override from genuine `SINGLE_OWNER` operation. Admin Duty isolation (`ADR-0005`) remains strictly enforced even when `SOD_DISABLED` is active.

- **`DUAL_DUTY_MAKER_CHECKER` (multi-user entities):** `evaluateCapabilitySod()` marks conflicts `BLOCKING` (`isValid: false`). Workbenches render Maker handoffs (`Submit for Approval`) and Checker/Releaser approval controls cleanly separated.
- **`SINGLE_OWNER` (Personal Finances, Sole Traders & Micro-Businesses):** `evaluateCapabilitySod()` marks overlaps `INFORMATIONAL` (`isValid: true`) and `composeWorkbenchUiState()` sets `handoffMode: 'direct_post'` so a solo operator is never trapped in self-review loops while self-approved actions remain durably audited.

---

## 3. UI-Shaped Read Endpoints

Both endpoints require authentication (`requireAuth`) and emit `Cache-Control: no-store`:

- **`GET /api/v1/me/capabilities`:** Resolves the caller's `erp.db` per-module grants (or single-DB legacy fallback via `mapLegacyGlobalRoleToModuleGrants()`), computes the transitive capability closure, evaluates SoD, and returns `{ user, system, governanceMode, uiProfile, activeDuty, isErpAdmin, accessTiers, controlRoles, capabilities, sodConflicts, modules, ui }`.
  - `ui` is produced by the pure `composeWorkbenchUiState()` projector (`zeroPermissionFallback`, `sidebarGroups`, `workbenches[moduleKey] = { visible, defaultLandingTab, tabs, showTopActionBar, actions, handoffMode }`).
- **`GET /api/v1/workbench/summary`:** Uses the same capability resolution to return permission-filtered `headlineMetrics` (max 4), `needsAttention`, and `workspaces` for the Home Workbench.
- **`GET /api/v1/erp/permission-tree?userId=<id>` (Admin Duty):** Calls `buildPermissionTree()` to project a selected user's **Module → Resource → Capability** tree (distinguishing `direct` vs. `inherited` `G_dep` prerequisites, `sharedByCount`, `uiSlots`, and inline `G_sod` conflict targets), plus `canViewFullDag` for the signed-in caller.
- **`POST /api/v1/erp/permission-tree/preview` (Admin Duty):** Dry-run `buildPermissionTree()` preview for unsaved `{ moduleGrants, isErpAdmin }` edits inside the **Roles & Grants** editor so admins see auto-included lookups and SoD warnings before saving.
- **`GET /api/v1/erp/system-blueprint` (Admin Duty + `settings:dag:read`):** Returns the complete, unfiltered 12-workspace + Tenant Settings & IAM blueprint powering **Settings → Tenant Diagnostics → System Overview & Blueprint** (Role Access Matrix, Permission → Screen World Map, clickable Tab/Form Inspector, and 12-Module Architecture Map).
- **Full-DAG Least-Privilege Gate (`settings:dag:read` / `hasFullDagPermission()`):** Automatically enabled for **Business Owners** (`operationalRole === 'owner'`) and **Super Admins / ERP Admins** (`isErpAdmin`), and withheld from regular `viewer` / `operator` / `approver` accounts so low-privilege staff cannot inspect hidden workspaces or system-wide control topology.

---

## 4. How to Add a New Permission or Workbench Slot

For the complete end-to-end 8-step developer workflow (Permission DAG → Resource Subroles → `access_tier` & Sensitive Field Groups → Server Enforcement → 4-Slot v2 Workbench → Tests & CI), see **[Process Guide: Adding New Module Functionality, Permissions & UI/UX](adding-module-functionality-and-permissions.md)**.

Quick summary:

1. **Add the node in `src/models/auth/permission-graph.js` (`CAPABILITY_REGISTRY`):**
   - Use canonical 3-part `module:resource:action` naming.
   - Provide `kind` (`'lookup' | 'read' | 'write' | 'approve' | 'admin'`), `controlRole` (`'maker' | 'checker' | 'releaser' | 'custodian' | 'observer' | 'reconciler' | 'admin'`), and either `uiSlots: ['<module>.tab.<name>']` / `['<module>.action.<name>']` or `backendOnly: true`.
   - If the capability mutates a resource with foreign-key dropdowns, declare those references in `RESOURCES` so `:lookup` inheritance is automatic.
   - If a write/admin capability intentionally has no SoD conflicts, declare `sodConflicts: 'none'` explicitly so reviewers see the decision in the diff.
2. **Map any specialist `domainRole` in `mapModuleGrantToCapabilities()`** (if applicable).
3. **Consume `ui.workbenches[moduleKey]` in the frontend** — never branch on hardcoded role strings.
4. **Run the mandatory graph & combinatorial fuzz checks:**
   ```bash
   node --test test/unit/auth/permission-graph.test.js test/architecture/ux/ui-capability-fuzz.test.js test/integration/api/workbench-capabilities.test.js
   ```
   `validatePermissionGraph()` runs Kahn's algorithm cycle detection and schema checks; `ui-capability-fuzz.test.js` exhaustively tests every valid per-module state across all 12 modules, all `JOB_ROLE_TEMPLATES`, and 250 seeded random bundles against the 5 UI invariants (no dead doors, no broken forms, no empty chrome, zero-permission fallback, and SoD integrity).

---

## 5. Legacy Flat-Permission Bridge & Platform/IAM Governance (`#145`)

- **Authoritative split:** Operational access across all 12 financial modules is governed by `erp.db:user_module_grants` (`MODULE_ROLE_CATALOG`), while IT/IAM administration (`users.manage`, `roles.manage`, `settings.system`, `tokens.manage`, `systems.*`, `audit.view`, `legal_entity.*`, `identity.*`) is governed by `PLATFORM_GOVERNANCE_CATALOG` in `src/models/erp/sod-conflict-matrix.js`.
- **Canonical bridge:** `src/models/auth/permission-bridge.js` (`PERMISSION_TO_ADR0012_MAP`, `resolvePermissionTarget()`, `resolveLegacyRoleAuthority()`) maps 100% of legacy flat permissions and `PREDEFINED_ROLES` to ADR-0012 grants and Platform/IAM domains without dual-authority drift.
- **Key standardization:** `books.control_account_override` is the canonical dot-separated key; `canonicalizePermissionKey()` and `actorHasPermission()` accept both `books.control_account_override` and legacy `books:control_account_override`.
- **Parity check:** Run `node --test test/unit/auth/permission-consolidation-parity.test.js` whenever adding or modifying permissions or predefined roles.
- **Server-side capability enforcement (`#133`):** Use `src/models/auth/capability-guard.js` (`generateCapabilityMatrix()`, `authorizeCapability()`, `requireCapability()`, `assertObjectScope()`, `deriveTrustedProducerIdentity()`) per [docs/specs/capability-authorization-matrix.md](../specs/capability-authorization-matrix.md).

---

## 6. Organisation Operating Arrangements & 13-Activity Responsibility Catalogue (`#1068`)

`src/models/erp/operating-arrangements.js` decouples descriptive organisation size/structure from `governanceMode` and headcount per `docs/specs/entry-ux-dag-projection-dsl-spec.md` §§5.3.1–5.3.2 & §5.3.6:

- **Six descriptive operating arrangements:** `SINGLE_OPERATOR`, `TWO_PERSON`, `PARTNERSHIP`, `OWNER_MANAGED_RESTRICTED_STAFF`, `EXTERNAL_REVIEW_SUPPORTED`, and `STRUCTURED_TEAM`. Arrangement labels never grant implicit permissions or act as role templates, and no universal minimum employee count is enforced.
- **Assessment metadata:** Every profile records `responsibleNaturalPersons`, `unavailableInternalSeparations`, `assessmentDate`, `assessorId`, and `reviewTrigger` in `erp_operating_arrangements`.
- **13 canonical responsibilities:** `initiation`, `business_authorisation`, `master_data_maintenance`, `verification`, `transaction_processing`, `posting_commitment`, `payment_preparation`, `payment_release_custody`, `reconciliation`, `register_maintenance`, `privileged_administration`, `security_oversight`, and `independent_review`.
- **Delegated & joint authority rules (`erp_responsibility_assignments`):** Each assignment records `partyKind` (`natural_person` or `external_party`), `accountablePartyId`, `entityId`, `moduleKey`, `accountScope`, `authorityType` (`individual`, `joint`, `reserved`, `delegated`), `maxValueCents`, `jointThresholdCents`, `effectiveFrom`/`effectiveTo`, `delegatorId`, and `delegationBasis`. Restricted employees are objectively blocked from financial/privileged responsibilities, related-party conflicts disqualify approvers, deadlocks suspend release, and expired delegations or absent partners never auto-fall back to self-approval.

---

## 7. Custom Capability-Composed Roles & Administration UI (`#1209`, `ADR-0033`)

Organisations can compose custom roles from any valid DAG-closed subset of operational Permission DAG capabilities without being restricted to coarse `(tier, domainRole)` presets. See [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md) and the administrator user guide [Managing Roles and Permissions](managing-roles-and-permissions.md).

- **Persistence & server-side prerequisite enforcement (`src/models/erp/erp-db.js`):** `erp_custom_roles` stores tenant-scoped custom roles (`slug`, `name`, `description`, `capabilities_json`) and `user_custom_roles` binds custom roles to users. Unknown or `settings:*` admin capabilities fail closed (`400 INVALID_CAPABILITY`), capability sets missing any required DAG prerequisite fail closed (`400 MISSING_CAPABILITY_PREREQUISITES`, no silent privilege auto-expansion), duplicate names/slugs fail closed (`409 DUPLICATE_ROLE`), and all mutations write to `erp_audit_logs`.
- **Live capability projection:** `resolveActorCapabilities()` unions assigned `customCapabilities` on operational sessions (never on Admin Duty sessions per ADR-0005), applies `computeTransitiveClosure()`, and evaluates live SoD conflicts.
- **Admin-Duty REST API (`src/app.js`):** `GET /api/v1/erp/roles` (built-in role templates, specialized module domain roles, custom roles, grouped capability catalog with prerequisites, and SoD edges), `POST /api/v1/erp/roles`, `PATCH /api/v1/erp/roles/:id`, `DELETE /api/v1/erp/roles/:id`, and `GET`/`PUT /api/v1/erp/users/:id/custom-roles`.
- **v2 Administration UI (`packages/shared-ui/v2-roles-manager.js`):** Mounted as **Administration → People & Access → Roles & Permissions** (`#settings:people`) with row-based built-in/domain role inspection, topologically ordered **Resource Subrole** selectors ([Resource Subroles Catalogue](../specs/resource-subroles-catalog.md) — 30 resource groups, 157 named DAG-closed subroles), governance-mode-aware SoD conflict filtering (`Show subroles with SoD conflicts`), locked-subrole prerequisite hints with one-click inclusion, safe downgrade cascading, and inline per-row + grouped 3-column SoD conflict explanations.



## Stock correction vs. Books journal authority

Register `stock:movement:void` and guard the Stock reversal route with `requireSubrole('stock:movement:reverser')`. Do not use the legacy Books `journal.create` permission as a proxy. The Stock role authorises a Stock business correction; it does not authorise arbitrary Books journal operations. The user cannot choose journal lines or accounts. Books independently validates the signed typed compensation event, verifies original event/journal ownership and scope, and creates the inverse journal from Books-owned evidence.

Register outbox inspection on the separate Stock Outbox resource as `stock:outbox:read` / `stock:outbox:viewer`; guard outbox listing and replay-history reads with `requireSubrole('stock:outbox:viewer')`. Register delivery recovery as `stock:outbox:release` / `stock:outbox:releaser`; guard dispatch/replay with `requireSubrole('stock:outbox:releaser')`. A reader cannot dispatch or replay. Recovery must reuse the original immutable event payload and idempotency key; it cannot alter a posted event or initiate a business correction. Keep these permissions separate in role templates, custom roles, API capability projection and UI controls.
