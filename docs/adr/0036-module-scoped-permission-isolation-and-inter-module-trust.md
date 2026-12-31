# ADR-0036: Module-Scoped Permission Isolation & Inter-Module Trust Boundary

- **Status:** Accepted — architecture only (not implemented)
- **Date:** 2026-12-31
- **Extends:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0031](0031-cross-module-security-envelope-and-transport-convergence.md), [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md), [ADR-0033](0033-custom-role-dag-prerequisite-enforcement.md), [ADR-0034](0034-server-side-workbench-projection-and-access-tier-contract.md), [ADR-0035](0035-subrole-first-permission-architecture.md)
- **Tracks:** Issue `#1213`

## Context

Entry.ERP operates 13 first-party ERP modules around a central general ledger (`Entry.Books`) and shared ERP identity/RBAC core. Historically, two distinct security concerns became entangled:

1. **Cross-module write authority:** Some subledger operations (such as reversing a posted Stock movement in `#1211`) previously required the operator to hold a foreign module's write permission (e.g., Books `journal.create`), conflating operational authority in one module with arbitrary ledger-posting authority in another.
2. **Cross-module reference lookup coupling:** Even after financial posting moved toward signed transactional outboxes (ADR-0010, ADR-0018, ADR-0031, ADR-0032), `src/models/auth/permission-graph.js` retained **15 cross-module `requires` edges** across 9 modules (`payables`, `receivables`, `payroll`, `assets`, `leases`, `loans`, `tax`, `projects`, `investments`) pointing to foreign `lookup` capabilities (`books:tax_code:lookup`, `treasury:account:lookup`, `projects:project:lookup`, `stock:item:lookup`).

Those 15 lookup edges existed only because browser UIs called foreign module APIs directly using the end user's session to populate dropdowns. This coupling causes three structural problems:

- **Forced privilege escalation:** An administrator creating a single-module role (e.g., *Payables Bill Preparer*) is forced to grant foreign-module subroles in `Entry.Books`, `Entry.Projects`, and `Entry.Treasury`.
- **Hard coupling to optional modules:** A tenant that does not use `Entry.Projects` still hits `projects:project:lookup` as a hard DAG prerequisite for `payables:bill:create`.
- **Blurred trust boundaries:** Human RBAC is overloaded to solve service-to-service communication.

## Decision

Entry.ERP enforces a strict **two-plane trust architecture** across all 13 modules:

### 1. Human-to-Module Plane — Strict Intra-Module Permission Isolation

1. **Zero Cross-Module Prerequisite Edges:**
   - Every capability in `CAPABILITY_REGISTRY` (`src/models/auth/permission-graph.js`) and every Resource Subrole in `SUBROLE_REGISTRY` (`src/models/auth/subrole-registry.js`) **MUST** only declare `requires` / `requiresSubroles` dependencies within its **own module**.
   - `validatePermissionGraph()` and `validateSubroleRegistry()` **MUST** fail closed in unit tests and CI if any cross-module prerequisite edge is introduced.
2. **Self-Contained Module Subroles:**
   - Assigning a subrole in module $A$ (for example `payables:bill:preparer`, `stock:movement:reverser`, or `payroll:run:preparer`) never requires granting any capability or subrole in module $B$.
   - No module API route may require a foreign module's user capability or subrole to authorise an operation owned by the local module.
3. **Cross-Module Separation of Duties (SoD) Remains Intact:**
   - Decoupling permission prerequisites does **not** weaken SoD. `G_sod` continues to evaluate cross-module conflicts (for example, Payroll vs. Treasury payment release, or Payables supplier master maintenance vs. payment release), because SoD governs **conflicting duties held by the same natural person**, not module-to-module transport.

### 2. Module-to-Module Plane — Signed Inter-Module Trust

All cross-module operations flow over the authenticated inter-module trust boundary (ADR-0010, ADR-0031, ADR-0032):

1. **Cross-Module Commands & Financial Events (Writes):**
   - The initiating module authenticates the human actor against its **own** subrole (via `requireSubrole()`), records initiating-principal provenance, and dispatches a signed typed command/event (`X-Entry-Module-Auth`, `X-Module-Guid`, idempotency identity, tenant/entity/ledger context) to the target module.
   - The target module (e.g. `Entry.Books` or `Entry.Treasury`) validates the trusted first-party producer and enforces its own domain invariants (control-account ownership, period locks, reconciliation state, idempotency) independently.
   - The user never receives arbitrary foreign-module write authority (such as `books:journal:create` or `books:journal:void`).
2. **Cross-Module Reference Pickers (Reads):**
   - When module $A$'s UI needs foreign reference options to complete a local workflow (e.g., tax codes for a Payables bill, settlement bank accounts for a Payment Batch, project codes, or stock item codes), module $A$'s backend (or ADR-0034 server-side workbench projection) fetches those options from module $B$ over the trusted inter-module channel and exposes them through a **module-$A$-owned picker endpoint** guarded solely by module $A$'s subrole.
   - **Minimal Picker Payload Rule:** Trusted cross-module reference pickers **MUST** return only minimal, non-sensitive picker metadata (e.g., `{ id, code, label, active }` or masked settlement labels). They **MUST NEVER** expose account balances, transaction histories, ledger lines, or fields belonging to ADR-0034 Sensitive Field Groups (`SENSITIVE_FIELD_GROUPS`).
   - **Optional-Module Resilience:** If a referenced module (such as `Entry.Projects` or `Entry.Stock`) is disabled or unconfigured for a tenant, the picker degrades gracefully (returning an empty optional list) rather than blocking role creation or local workflows.

## Consequences

- **Positive:** Every module's Resource Subroles become 100% self-contained, eliminating cross-module lockouts in **Administration → People & Access → Roles & Permissions**.
- **Positive:** Stronger least-privilege isolation: a Payables, Payroll, Receivables, or Stock operator cannot call foreign module APIs directly, even for reads, while still completing all legitimate local workflows seamlessly.
- **Positive:** Optional modules remain genuinely optional — disabling `Entry.Projects` never blocks `Entry.Payables`.
- **Trade-off:** Modules that previously relied on browser calls to foreign `/api/v1/*` lookup endpoints must expose lightweight local picker endpoints (or include picker options in their ADR-0034 workbench projection) backed by the inter-module trust layer.
- **Follow-on Work:** Tracked in Issue `#1213` (remove the 15 cross-module `requires` edges, add validator enforcement, back pickers with inter-module trust, audit module routes, and update the Resource Subroles Catalogue and UI-DSL snapshot).
