# Capability-Level Authorization Matrix Specification

This specification defines Entry's deny-by-default capability authorization matrix across all 12 registered ERP modules and Platform/IAM governance (`#133`). It builds on ADR-0012 (`src/models/erp/sod-conflict-matrix.js`), the permission graph (`src/models/auth/permission-graph.js`), and the legacy permission bridge (`src/models/auth/permission-bridge.js`, `#145`).

## 1. Canonical Capability Vocabulary

Every registered capability uses canonical 3-part naming (`<module>:<resource>:<action>`) and declares one kind from `CAPABILITY_KINDS`:

- `lookup` — read-only foreign-key reference lists for dropdowns and selectors.
- `read` — inspect records, balances, and audit summaries.
- `write` — create, amend, submit, or prepare operational records.
- `approve` — independent 4-eyes approval, payment release, posting, reversal, or reconciliation.
- `admin` — IAM, role, settings, and system lifecycle administration (requires Admin Duty).

Module access alone (`viewer` or `operator`) never grants `approve` or `admin` capabilities.

## 2. Server-Side Enforcement Boundary (Transitional Shared Guard vs. Module-Owned PEPs)

Under `#1104`, each module owns its target receiver-side authorization boundary (PEP). `src/models/auth/capability-guard.js` is a transitional shared guard retained for containment and matrix generation until route-level adoption (`#1137`) completes. Current source audit (`#1138`) confirms zero production routes import `src/models/auth/capability-guard.js` directly (`apps/receivables/app.js` uses a module-owned guard).

- `generateCapabilityMatrix()` — generates the complete matrix across all 12 modules in `MODULE_ROLE_CATALOG` and `PLATFORM_GOVERNANCE_CATALOG`.
- `authorizeCapability()` / `requireCapability()` — verifies authenticated actor identity, checks `CAPABILITY_REGISTRY` registration, validates `governanceMode` fail-closed (`403 GOVERNANCE_MODE_INVALID`), enforces Three-Tier SoD duty separation (`admin` vs. `operational`), evaluates effective capabilities via `resolveActorCapabilities()`, and enforces the Permission DAG SoD decision table below before `next()` executes.
- `assertObjectScope()` — fails closed (`403 SCOPE_MISMATCH`) when active server context (`tenantId`, `bookId`, `ledgerId`, `entityId`) does not match target record ownership.
- `deriveTrustedProducerIdentity()` — derives actor attribution strictly from the authenticated server session, ignoring caller-supplied `actorId`, `createdBy`, or `approvedBy` body fields.

### Transitional SoD Decision Truth Table (`#1138`)

| Governance mode | Evaluator conflict severity | `isSodValid` | Guard outcome |
| :--- | :--- | :--- | :--- |
| `DUAL_DUTY_MAKER_CHECKER` | None | `true` | Allow |
| `DUAL_DUTY_MAKER_CHECKER` | `BLOCKING` | `false` | Deny (`403 SOD_CONFLICT_BLOCKED`, no `next()`) |
| `SINGLE_OWNER` | `INFORMATIONAL` | `true` | Allow (conflicts stay visible; not independent separation) |
| `TWO_PARTY_FOUR_EYES` | `INFORMATIONAL` | `true` | Allow static overlap (runtime four-eyes blocks self-approval) |
| Unknown or malformed mode / conflict state | Any | Any | Deny fail-closed (`403 GOVERNANCE_MODE_INVALID` or `403 SOD_CONFLICT_BLOCKED`) |

## 3. Object-Level Scoping Across Satellite Modules

All satellite reads and mutations must bind records to the active server-verified tenant, book, and ledger context:

- **Already enforced:** Receivables (`ledger_id` predicates), Payroll (active ledger resolution), Core Stock inventory (active ledger + account ownership), and Leasing enterprise profile lookups.
- **Scoped enforcement contract (`assertObjectScope`):** Assets, Investments, Projects, Treasury, Stock consumables, Loans, Tax, and Leasing base routes must pass active server scope. Routes must never trust caller-supplied query or body scope overrides.

## 4. Emergency Access, Delegation, Revocation, and Audit

1. **Emergency break-glass access:** Break-glass `admin` accounts are reserved for bootstrap and recovery. Routine operations must use separate IT Admin and Operational accounts.
2. **Delegation and SoD waivers:** In `DUAL_DUTY_MAKER_CHECKER` mode, CRITICAL SoD conflicts are hard-blocked with no waiver. HIGH conflicts require an explicit time-bound waiver (`sod_conflict_waivers`, max 365 days) with mitigating control text. Every waiver logs to `erp_audit_logs`.
3. **Grant revocation:** Revoking or downgrading a module grant in `erp.db:user_module_grants` takes effect on the next request without positive route caching. Downgrading to `none` or `viewer` clears specialist `domain_role` assignments.
4. **Audit trail:** Every grant mutation, SoD waiver change, and denied privileged access check emits a structured audit record. Each record stores server-derived actor identity, request ID, and trace ID.
