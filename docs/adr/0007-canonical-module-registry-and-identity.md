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

| Canonical ID | Display Name | API Namespace | Event Namespace | Control Owner Key | Status | Legacy Aliases |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `entry.books` | Entry.Books | `/api/v1` | `books` | `entry.books` | `core` | `erp.books`, `books`, `entry`, `Entry.Books` |
| `entry.receivables` | Entry.Receivables | `/receivables/api/v1` | `receivables` | `entry.receivables` | `active` | `entry.books.ar`, `Entry.Books (AR)`, `ar`, `receivables` |
| `entry.books.ap` | Entry.Books (AP) | `/api/v1/ap` | `ap` | `entry.books.ap` | `active` | `entry.payables`, `Entry.Payables`, `ap`, `payables` |
| `entry.lease` | Entry.Lease | `/leasing/api/v1` | `lease` | `entry.lease` | `active` | `entry.leasing`, `erp.lease`, `erp.leasing`, `leases`, `leasing`, `lease` |
| `entry.loan` | Entry.Loan | `/loans/api/v1` | `loan` | `entry.loan` | `active` | `entry.loans`, `erp.loan`, `erp.loans`, `loans`, `loan` |
| `entry.stock` | Entry.Stock | `/stock/api/v1` | `stock` | `entry.stock` | `active` | `entry.inventory`, `erp.stock`, `erp.inventory`, `Entry.Inventory`, `stock`, `inventory` |
| `entry.pay` | Entry.Pay | `/payroll/api/v1` | `payroll` | `entry.pay` | `active` | `entry.payroll`, `erp.pay`, `erp.payroll`, `Entry.Payroll`, `payroll`, `pay` |
| `entry.treasury` | Entry.Treasury | `/treasury/api/v1` | `treasury` | `entry.treasury` | `planned` | `erp.treasury`, `Entry.Treasury`, `treasury`, `banking` |
| `entry.assets` | Entry.Assets | `/assets/api/v1` | `asset` | `entry.assets` | `planned` | `erp.assets`, `Entry.Assets`, `assets`, `fixed_assets` |
| `entry.tax` | Entry.Tax | `/tax/api/v1` | `tax` | `entry.tax` | `planned` | `erp.tax`, `Entry.Tax`, `tax` |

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
