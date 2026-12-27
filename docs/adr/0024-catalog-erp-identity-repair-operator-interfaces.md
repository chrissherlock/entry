# ADR-0024: Catalog ERP Identity Repair Operator Interfaces

- **Status:** Accepted — architecture only (not implemented). Accepted by #642 on 2026-12-27; external HTTP/CLI implementation is separately tracked in [#903](https://github.com/chrissherlock/entry/issues/903) under #772.
- **Date:** 2026-12-26
- **Tracks:** [Issue #646](https://github.com/chrissherlock/entry/issues/646)
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0021](0021-catalog-database-inventory-and-read-api.md), [ADR-0022](0022-durable-catalog-security-audit-events.md), [ADR-0023](0023-erp-tenant-identity-verification-and-exceptional-repair.md)
- **Related:** [ERP Tenant Identity Repair Operator Runbook](../operations/erp-tenant-identity-repair-runbook.md)

## Context

The Catalog-owned ERP identity repair service is implemented internally, but operators and external automation cannot invoke it through a supported interface. A service function alone is not an operational interface. Operators need a controlled way to inspect a mismatch, submit an explicitly authorised repair request, and verify the durable result without opening SQLite files or calling internal modules.

The project already distinguishes Catalog Administrator sessions from narrow read-only inventory credentials. A credential that can enumerate Catalog systems must not become a general Catalog mutation credential. Repair is especially sensitive because it can change the identity field of a tenant database and must satisfy ADR-0023's independent evidence, mutation-fencing, receipt and audit requirements.

## Decision

### 1. One canonical Catalog Admin HTTP command

The future externally invokable mutation interface is the versioned Catalog API command:

`POST /api/v1/catalog/systems/:id/erp-identity/repair`

- `:id` identifies the Catalog system record. The server resolves the immutable tenant identity and current generation; caller-supplied path, slug, name or ERP GUID cannot select or prove the target.
- The endpoint is a dedicated explicit command. It is never called implicitly by open, startup, health checks, provisioning, clone, restore or ordinary identity verification.
- It requires an authenticated and authorised Catalog Administrator session and the server-derived `req.catalogUser` principal.
- Tenant sessions, tenant service tokens, ordinary ERP integration credentials and the inventory-only `catalog.systems.read` bearer credential are insufficient.
- The request must carry the explicit repair intent, mandatory reason and references to an immutable evidence package. Level B also requires explicit weaker-assurance acknowledgement and distinct-principal approval.
- The server validates evidence and current database content before opening the ERP database writable, obtains the distinct `erp_identity_repair` mutation fence, rechecks target/content assumptions, and delegates to the single Catalog-owned repair service.
- Responses use stable non-disclosing status/error categories and a server-generated operation identifier. They do not expose raw conflicting GUIDs, filesystem paths, evidence contents, secrets or another tenant's data.
- A pending or indeterminate cross-database outcome is represented honestly. The API must not return success before the linked Catalog completion audit event is durable.
- Idempotency/reconciliation must use the immutable operation/receipt identity. A client retry must not create a second identity update.

The route path is an accepted design contract, not an implemented endpoint. It must not be described in API documentation or OpenAPI as available until implementation and acceptance tests exist.

### 2. A supported CLI is a client of the HTTP contract

A future CLI should provide an operator-friendly wrapper over the same versioned Catalog API, rather than a second repair implementation.

Proposed command shape:

`entry catalog erp-identity repair --system-id <catalog-system-id> --evidence-ref <immutable-evidence-ref> --reason "<reason>"`

This is a design example, not a currently available command. The final CLI syntax, package entry point and evidence-package transport are implementation details to settle in the follow-on issue/PR.

The CLI must:

- authenticate as a Catalog Administrator through the supported Catalog session flow;
- never accept the inventory-only read credential, tenant token or arbitrary bearer token as repair authority;
- avoid passwords, session secrets and evidence contents in command-line arguments, environment dumps, shell history, process listings and logs;
- require explicit confirmation of target and operation, and show the assurance level and limitations before submission;
- require the distinct approver's approval workflow for Level B;
- display operation ID, state, safe error code and audit reference without exposing sensitive tenant identity details;
- distinguish completed, rejected, pending, indeterminate and unavailable outcomes; never translate a timeout into success;
- reconcile an existing operation by its operation/receipt ID rather than blindly resubmitting a new repair;
- call the HTTP API only. It must not open or modify Catalog/ERP SQLite files, import the internal repair service, bypass the Catalog session boundary or implement its own SQL update.

### 3. Separate read-only diagnostics and post-operation verification tools

Operator tooling may include separate read-only commands/scripts for:

1. inspecting a Catalog system's safe identity status and repair eligibility;
2. validating that an evidence package is structurally available without treating local validation as proof of ownership;
3. retrieving the operation status and permitted audit summary; and
4. verifying receipt/audit linkage and the Catalog audit chain.

These tools must use supported read-only Catalog interfaces and the same access-control/redaction rules. They must not expose database paths or conflicting tenant GUIDs to callers without the appropriate privileged audit permission. A local evidence-preparation helper may package references and digests, but cannot mint trusted attestations, upgrade Level C material, or claim that a package proves ownership.

### 4. Scripts are wrappers, never alternate mutation paths

Any shell or Node.js scripts supplied for operators must invoke the supported CLI/API contract. They must not directly edit SQLite, run ad hoc UPDATE statements, disable triggers, manipulate mutation claims, create receipts, reactivate path generations or write audit rows.

Scripts must be safe to run repeatedly, validate required arguments before network activity, avoid secrets in logs, return non-zero on rejected/pending/indeterminate outcomes as appropriate, and preserve operation IDs for reconciliation. Destructive or production execution remains separately gated.

### 5. Delivery sequencing and production gate

- AC-05.5 has been accepted. The HTTP endpoint, CLI and helper scripts are now the separately scoped follow-up in [#903](https://github.com/chrissherlock/entry/issues/903), under #772. Until that work is implemented and accepted, the internal service remains internal-only and no operator-facing invocation is supported.
- The interface implementation must include OpenAPI request/response/error schemas, Catalog Admin authorization tests, tenant/inventory credential denial tests, redaction/non-disclosure tests, idempotency and timeout/reconciliation tests, and end-to-end tests through the public API.
- The CLI/scripts must have usage documentation, safe examples, exit-code behaviour, secret-handling rules and tests.
- Even after API/CLI implementation, real-database repair remains disabled until the post-release qualification of real-world Level A/Level B evidence sources required by ADR-0023 is complete.

## Consequences

### Positive

- External operators and automation receive one supported, versioned entry point.
- Browser, CLI and automation clients share the same server-side authority and repair implementation.
- Read-only inventory credentials cannot be escalated into mutation credentials.
- Scripts cannot bypass the Catalog fence, evidence verifier, receipt or audit protocol.

### Trade-offs and limitations

- API and CLI implementation is deliberately sequenced after AC-05.5 acceptance; there is no supported external invocation today, and #903 owns that follow-up work.
- CLI authentication and secure evidence-package transport require careful implementation; credentials must not be embedded in shell scripts or passed as visible process arguments.
- A successful HTTP response may be delayed by durable audit completion; pending/indeterminate outcomes require explicit reconciliation.

## Current implementation status

| Capability | Status |
|---|---|
| Catalog-owned internal repair service | Implemented in PR #899 |
| Synthetic-fixture mechanism tests | Implemented and accepted under #646 AC-05.5; 14 repair-specific tests and exact-head/post-merge CI passed |
| Catalog Admin HTTP repair endpoint | Designed; not implemented |
| CLI repair command | Designed; not implemented |
| Read-only diagnostic/verification scripts | Proposed; not implemented |
| Real-world evidence source qualification | Deferred until after release |
| Real-database repair | Disabled; must fail closed |

## References

- [Issue #646](https://github.com/chrissherlock/entry/issues/646)
- [ADR-0023 — ERP Tenant Identity Verification and Exceptional Repair](0023-erp-tenant-identity-verification-and-exceptional-repair.md)
- [ERP Tenant Identity Repair Evidence Policy](../../devdocs/security/erp-tenant-identity-repair-evidence.md)
- [ERP Tenant Identity Repair Operator Runbook](../operations/erp-tenant-identity-repair-runbook.md)
