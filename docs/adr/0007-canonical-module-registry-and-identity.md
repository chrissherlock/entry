# ADR-0007: Canonical Module Registry & Stable Module Identity Scheme

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0003](0003-hybrid-module-and-external-app-architecture.md), [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md)
- **Tracks:** Issue `#55`

## Context

Across Entry.ERP architecture plans, UI labels, API paths, and legacy integrations, the same modules were referred to by inconsistent identifiers (`Entry.Stock` vs. `Entry.Inventory` vs. `erp.stock`, `Entry.Pay` vs. `Entry.Payroll` vs. `erp.payroll`, `Entry.Books` vs. `erp.books`, `Entry.Payables` vs. `entry.payables`, `Entry.Lease` vs. `erp.leasing`). Because module identity governs control-account ownership (`ADR-0006`), posting-rule matching, audit attribution, permissions, and event routing, identifier drift can either reject valid postings or weaken ownership checks.

## Decision

1. **Single Authoritative Registry (`src/models/shared/module-registry.js`):**
   - Separate **canonical immutable module IDs** (`entry.<domain>`) from display names (`Entry.<Name>`), package paths, API namespaces, and event namespaces.
   - Maintain an explicit, collision-checked alias table mapping historical names to their canonical ID:

The registry contains canonical identity, compatibility aliases, deployment shape and the runtime/capability governance metadata. Its exported `CANONICAL_MODULE_REGISTRY` is the single machine-readable source for first-party module identity and lifecycle metadata; the table is not duplicated here because a manually maintained ADR snapshot drifted from the registry.

Each first-party entry separates three independent dimensions:

- **Availability** (`availabilityStatus`): `platform` for foundational services, `mounted` when the runtime mounts the module, `registered` when known to the platform but not mounted, and `deprecated` when only a compatibility surface remains. Availability is not a statement of feature completeness.
- **Capability completeness** (`capabilityCompleteness.status`): `implemented`, `partial`, or `planned`. This is a conservative module-level summary. Workflow-level implementation claims and producer-versus-handler distinctions are maintained in the [accounting posting rules register](../specs/accounting-posting-rules-register.md).
- **Verification** (`verification.status`): `verified` is permitted only with non-empty, source-controlled evidence references for the relevant end-to-end acceptance scope. A mounted route, a module specification, a closed issue or an isolated unit test is not sufficient. Until the complete module acceptance scope is evidenced, the value remains `unverified`.

Every canonical module with a Level 4 specification declares its exact `moduleSpecPath`, package path and runtime mount. `entry.core` is an explicit platform exception and is not counted as one of the 12 operational/module specifications. The Payables identity `entry.books.ap` is hybrid: its operational application lives in `apps/payables`, while its Books AP accounting API remains under the Books authority.

2. **Strict Resolution & Rejection of Unknown/Ambiguous Identifiers:**
   - `resolveCanonicalModuleId(raw, { allowWildcard, allowExternal, strict })` resolves legacy aliases to canonical IDs.
   - Ambiguous tokens (`all`, `any`, `default`, `system`, `erp`, `module`, `unknown`, `none`) and unregistered identifiers are rejected with `400 AMBIGUOUS_MODULE_IDENTIFIER` or `400 UNKNOWN_MODULE_IDENTIFIER` — never silently coerced into `*` wildcards.
   - Control-account ownership (`src/models/ledger/control-accounts.js`) and posting-rule resolution (`src/models/accounting/posting-rules.js`) both resolve through the canonical registry.

3. **Third-Party Integration Identities:**
   - External systems obtain a managed integration identity via **Entry.ERP Administration → Integrations** (`int:<slug>` or `ext:<slug>`, matching `/^(?:int|ext):[a-z][a-z0-9_-]{1,47}$/`), scoped to explicit API permissions and optionally pinned to a Version 4 `module_guid`.
   - Third-party identities cannot impersonate first-party `entry.*` canonical IDs and cannot post to a first-party module's control accounts unless explicitly authorized as owner.

## Consequences

- Legacy identifiers (`erp.leasing`, `Entry.Inventory`, `erp.payroll`, `entry.payables`) continue to migrate and resolve cleanly without breaking existing databases or API clients.
- Unknown or typoed module identifiers fail fast instead of silently widening permissions or falling back to wildcard rules.
