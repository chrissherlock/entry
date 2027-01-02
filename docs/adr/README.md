# Architecture Decision Records (ADRs)

## What Is an ADR?

**ADR** stands for **Architecture Decision Record**.

An ADR is a short, focused document that records a single significant architectural decision made in **Entry.ERP**—including *why* the decision was needed, *what* was decided, and *what trade-offs or consequences* follow from it.

Code shows *what* the system does today, but it rarely explains *why* a particular design was chosen over alternatives. ADRs preserve that reasoning permanently in version control so future contributors (and AI coding agents) don't accidentally undo critical invariants or re-debate settled design choices.

---

## Anatomy of an ADR

Every ADR in this directory follows a lightweight, consistent structure:

1. **Metadata Header:** Status (`Proposed`, `Accepted — architecture only (not implemented)`, `Accepted & Implementing`, `Accepted & Implemented`, `Superseded by ADR-XXXX`), Date, related ADRs, and tracked GitHub issues.
2. **Context:** The problem, constraints, forces, and risks that prompted the decision.
3. **Decision:** The concrete architectural rule, boundary, schema, or pattern chosen.
4. **Consequences:** The positive outcomes, trade-offs, operational requirements, and follow-on work resulting from the decision.

### Lifecycle Rules
- **Numbered sequentially:** `0001-<slug>.md`, `0002-<slug>.md`, etc. ADR-0013 records the accepted line-level Receivables tax contract; ADR-0014 records correlated request tracing; ADR-0015 records effective-dated tax-code provenance and is proposed in [PR #190](https://github.com/chrissherlock/entry/pull/190).
- **Immutable history:** Once accepted, an ADR is never silently rewritten to contradict its original decision. If the architecture evolves, write a new ADR that explicitly marks the older one as `Superseded by ADR-XXXX`.
- **Status is meaningful:** Use `Proposed` for a decision awaiting acceptance; `Accepted — architecture only (not implemented)` when the decision is binding but implementation has not been authorised or delivered; `Accepted & Implementing` or `Accepted & Implemented` when delivery status supports those claims; and `Superseded by ADR-XXXX` when replaced. Accepted ADRs are binding architectural records; acceptance never implies implementation authority.

---

## Index of Entry.ERP ADRs

| ADR | Title | Status |
| :--- | :--- | :--- |
| [ADR-0001](0001-financial-system-of-record-architecture.md) | Financial System of Record & API-First ERP Architecture | Accepted & Implemented |
| [ADR-0002](0002-accounting-entity-and-ledger-boundaries.md) | Accounting Entity, Ledger & Multi-Entity Boundaries | Accepted & Implemented |
| [ADR-0003](0003-hybrid-module-and-external-app-architecture.md) | Hybrid Module & External Application Architecture | Accepted & Implemented |
| [ADR-0004](0004-entry-erp-shell-and-app-extraction.md) | Entry.ERP Single-Origin Express Shell & App Extraction | Accepted & Implemented |
| [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md) | ERP GUID, Per-ERP Identity DB & 3-Tier Separation of Duties | Accepted & Implemented |
| [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md) | Control Account Enforcement & Subledger Tie-Out | Accepted & Implemented |
| [ADR-0007](0007-canonical-module-registry-and-identity.md) | Canonical Module Registry & Stable Module Identity Scheme | Accepted & Implemented |
| [ADR-0008](0008-cross-module-domain-ownership-matrix.md) | Cross-Module Domain Ownership Matrix | Accepted & Implemented |
| [ADR-0009](0009-entity-book-type-vs-ui-profile.md) | Separate Entity/Book Accounting Context from UI Profile & Display Preferences | Accepted & Implemented |
| [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md) | Transactional Outbox & Financial Event Delivery Lifecycle | Accepted & Implemented |
| [ADR-0011](0011-canonical-lease-module-consolidation.md) | Canonical Lease Module Consolidation | Accepted & Implemented |
| [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) | Per-Module RBAC & Cross-Module Segregation of Duties (SoD) Conflict Matrix | Accepted & Implementing |
| [ADR-0013](0013-line-level-tax-classification-for-receivables.md) | Line-Level Tax Classification for Receivables Posting | Accepted & Implemented |
| [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md) | Correlated Request Tracing & Execution Diagnostics | Accepted & Implemented |
| [ADR-0015](0015-effective-dated-tax-code-provenance.md) | Effective-Dated Tax-Code Provenance | Accepted & Implemented |
| [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md) | Receivables Cash Settlement Across Treasury and Books | Accepted & Implementing |
| [ADR-0017](0017-shared-csv-parsing.md) | Shared CSV Parsing | Accepted & Implementing |
| [ADR-0018](0018-shared-outbox-delivery-infrastructure.md) | Shared Outbox Delivery Infrastructure | Accepted & Implementing |
| [ADR-0019](0019-receivables-source-invoice-adjustments.md) | Receivables Debit Memos and Late Fees Are Source-Invoice Adjustments | Accepted & Implementing |
| [ADR-0020](0020-browser-acceptance-testing-and-accounting-verification.md) | Browser Acceptance Testing & Accounting Verification | Accepted & Implemented |
| [ADR-0021](0021-catalog-database-inventory-and-read-api.md) | Catalog Database Inventory & Read-Only API Credentials | Accepted & Implemented |
| [ADR-0022](0022-durable-catalog-security-audit-events.md) | Durable Catalog Security Audit Events | Accepted & Implementing |
| [ADR-0023](0023-erp-tenant-identity-verification-and-exceptional-repair.md) | ERP Tenant Identity Verification & Exceptional Repair | Accepted & Implementing |
| [ADR-0024](0024-catalog-erp-identity-repair-operator-interfaces.md) | Catalog ERP Identity Repair Operator Interfaces | Accepted — architecture only (not implemented) |
| [ADR-0025](0025-tenant-scoped-party-identity-anchors-and-book-local-profiles.md) | Tenant-Scoped Party Identity Anchors and Book-Local Profiles | Accepted — architecture only; not implemented |
| [ADR-0026](0026-sqlite-persistence-profile-and-boundary.md) | Supported SQLite Persistence Profile, Limits and Import Boundary | Accepted & Implemented |
| [ADR-0027](0027-supplier-payment-settlement-across-payables-treasury-and-books.md) | Supplier Payment Settlement Across Payables, Treasury and Books | Accepted & Implemented |
| [ADR-0028 (Domain Strategy)](0028-build-integrate-or-defer-manufacturing-crm-hr.md) | Build, Integrate, or Defer Strategy for Manufacturing, CRM, and HR Domains | Accepted |
| [ADR-0028 (Security)](0028-cross-module-service-authentication-and-credential-lifecycle.md) | Cross-Module Service Authentication & Credential Lifecycle | Proposed |
| [ADR-0029 (Security)](0029-cross-module-delegation-and-producer-grants.md) | Cross-Module Delegation & Producer-to-Capability Grants | Proposed |
| [ADR-0029 (Stock)](0029-stock-perpetual-inventory-posting-through-books-api.md) | Stock Perpetual Inventory Posting Through the Books API | Proposed — implementation and acceptance pending #1110 |
| [ADR-0030](0030-cross-module-policy-governance-and-receiver-enforcement.md) | Cross-Module Policy Governance & Receiver Enforcement | Proposed |
| [ADR-0031](0031-cross-module-security-envelope-and-transport-convergence.md) | Cross-Module Security Envelope & Transport Convergence | Proposed |
| [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md) | Consolidate Cross-Module Security Mechanisms | Proposed |
| [ADR-0033](0033-custom-role-dag-prerequisite-enforcement.md) | Explicit DAG Prerequisite Enforcement for Custom Roles | Accepted & Implemented |
| [ADR-0034](0034-server-side-workbench-projection-and-access-tier-contract.md) | Server-Side Workbench Projection & Configurable `access_tier` Data-Scoping Contract | Accepted & Implementing |
| [ADR-0035](0035-subrole-first-permission-architecture.md) | Subrole-First Permission Architecture & Zero Free-Standing Capabilities | Accepted & Implementing |
| [ADR-0036](0036-module-scoped-permission-isolation-and-inter-module-trust.md) | Module-Scoped Permission Isolation & Inter-Module Trust Boundary | Accepted & Implemented |
| [ADR-0037](0037-independent-business-event-and-security-envelope-versioning.md) | Independent Business-Event & Security-Envelope Versioning | Accepted & Implemented |
| [ADR-0038](0038-books-ledger-event-schema-registration-and-custom-event-policy.md) | Books Ledger-Event Schema Registration & Custom-Event Policy | Accepted & Implemented |
| [ADR-0039 (Treasury)](0039-provider-payment-posting-across-treasury-and-books.md) | Provider Payment Posting Across Treasury and Books | Accepted & Implemented |
| [ADR-0039 (Platform)](0039-platform-admin-authentication-endpoint-separation.md) | Platform Catalog Administrator Authentication Endpoint Separation | Accepted & Implemented |
| [ADR-0040](0040-broker-independent-messaging-architecture.md) | Broker-Independent Cross-Module Messaging Architecture | Accepted — architecture only (not implemented) |
| [ADR-0041](0041-business-action-lineage-registry-and-report.md) | Durable Business Action Lineage Registry and Read-Only Report Engine | Accepted — implemented |
| [ADR-0042](0042-configuration-and-secret-management-architecture.md) | Configuration and Secret Management Architecture | Accepted & Implemented |
| [ADR-0043](0043-canonical-ledger-event-naming-and-deprecation-migration.md) | Canonical Cross-Module Ledger-Event Naming Standard and Bounded Dual-Acceptance Migration | Accepted & Implemented |

---

## Template for New ADRs

```markdown
# ADR-XXXX: <Short Decision Title>

- **Status:** Proposed | Accepted — architecture only (not implemented) | Accepted & Implementing | Accepted & Implemented | Superseded by ADR-YYYY
- **Date:** YYYY-MM-DD
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md)
- **Tracks:** Issue `#NN`

## Context

What problem, constraint, or architectural tension are we resolving?

## Decision

What specific design, boundary, or contract are we adopting?

## Consequences

What gets easier, what gets harder, and what follow-on constraints apply?
```
