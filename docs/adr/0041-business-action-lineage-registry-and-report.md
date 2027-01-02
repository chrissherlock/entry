# ADR-0041: Durable Business Action Lineage Registry and Read-Only Report Engine

- **Status:** Accepted — implemented architecture
- **Date:** 2027-01-02
- **Tracks:** #1127
- **Related:** #1102, #1103, #1104, #1109, #1129, closed #1041

## Decision

1. Every root user-initiated business command receives a durable `ba_<uuid>` Business Action ID. It is distinct from request, trace, event, outbox, inbox and journal IDs. Child actions keep a root pointer.
2. The ERP tenant database stores only a lightweight `business_actions` registry and `business_action_evidence` pointers. Module databases, Books journals and external systems remain authoritative.
3. Modules publish evidence metadata through `registerBusinessActionEvidence()`. The shared Books outbox adapter propagates `X-Business-Action-Id`; module audit middleware and request middleware publish pointers for audit, outbox, receiver and Books journal evidence.
4. The report engine resolves any linked audit record to the root action, reads only registry pointers, applies report-level permission plus per-evidence module capability and `access_tier` filtering, and never mutates module state.
5. Reports are versioned and reproducible from retained evidence. Restricted evidence produces an explicit incomplete/restricted completeness state.

## Registry and evidence contract

- `business_actions`: business action ID, parent/root, action key, title, initiating module and principal, tenant/entity/ledger, initiated time, current outcome.
- `business_action_evidence`: root action ID, module key, evidence type/category, action/outcome, occurred time, actor, summary, source record/audit/event refs, idempotency key, Books event/journal IDs, required capability, access tier and bounded metadata.
- `business_action_report_audits`: report generation audit with viewer, version, visible/restricted counts and completeness.

## Security and ownership

- Report API requires action-report permission (`audit.action_report.view` or mapped `audit.view`) and independently filters each evidence item by its module read capability and access tier. Admin duty is not an implicit bypass for restricted module data.
- Evidence remains owned by its module. Pointer publication does not copy full source payloads or supersede authoritative records.
