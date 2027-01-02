# Business Action Lineage and End-to-End Reporting

- **Status:** Implemented (#1127)
- **Decision:** [ADR-0041](../adr/0041-business-action-lineage-registry-and-report.md)
- **Scope:** All 12 canonical business modules, shared platform services and external integrations
- **Report definition version:** `2027-01-02.1`

## Report experience

The report is launched from any participating audit record by **View action report**. It is a readable business document, not a raw event dump. The default structure is:

1. Report heading: action title, Business Action ID, originating module and overall outcome.
2. At-a-glance summary: plain-language explanation and outcome label (`COMPLETED`, `PARTIALLY_COMPLETED`, `PENDING`, `REJECTED`, `FAILED` or `UNKNOWN`).
3. Who initiated it: initiating principal, initiation time and tenant/entity/ledger context; later actors/services are distinct.
4. What happened: causally ordered timeline grouped by module/system with business-language explanation and outcome.
5. Module-by-module impact: changed records and authoritative source pointers; unaffected modules are not listed.
6. Books and financial impact: journal entry IDs, Books event IDs, amounts where available and source references.
7. External outcomes: provider/bank/other external steps only when evidence exists.
8. Exceptions and outstanding work: pending, rejected, failed or incomplete steps and known owner.
9. Evidence and audit detail: expandable source record/audit/event pointers, actor, timestamps, idempotency and Books identifiers.
10. Completeness and visibility: explicit complete, restricted, partial or unavailable status with hidden evidence count.

Representative scenarios covered by the design and tests: successful cross-module posting to Books, asynchronous continuation, rejected operation, partial outcome, correction/reversal and report opened from a non-root audit record.

## Business Action identity and causal lineage

A root business command receives `ba_<uuid>` at the authenticated command boundary. The ID is not a request ID, trace ID, event ID, outbox/inbox ID or journal ID. Header `X-Business-Action-Id` propagates the existing action to downstream module/Books requests. Child actions record `parentBusinessActionId` and the same `rootBusinessActionId`. System and external work retain the causal action where present without fabricating a human initiator.

Evidence links use durable identifiers: source record ref, source audit record ref, source event/outbox ref, idempotency key, Books event ID and journal entry ID. Timestamps and request IDs are not sole causal joins.

## Lifecycle and outcome semantics

- `business_actions` stores root metadata and current outcome. `business_action_evidence` stores append-only pointers and bounded summary metadata, not full sensitive source payloads.
- Evidence outcomes distinguish success, pending, rejected and failed. Retries/replay deduplicate on durable evidence key. Corrections/reversals append new evidence linked to the same root action.
- Report outcome is derived from visible evidence: all success -> `COMPLETED`; mixed success and pending/rejected/failed -> `PARTIALLY_COMPLETED`; pending only -> `PENDING`; failed/rejected dominate without success -> `FAILED`/`REJECTED`; no evidence -> `UNKNOWN`.
- Missing, delayed, pruned or restricted evidence produces explicit `PARTIAL`, `RESTRICTED` or `UNAVAILABLE` completeness. A timeout-after-commit remains pending/unknown until receiver evidence arrives.

## Registry, adapters and traversal

- `src/models/shared/business-action-lineage.js` owns registry schema, evidence publication, audit-record resolution and report composition.
- Module mutation audit middleware publishes `module_audit_events` pointers. Request middleware publishes HTTP outcome pointers and extracts Books event/journal IDs. The shared Books outbox adapter sends `X-Business-Action-Id` to the receiver.
- The report engine does not query module-private databases. It traverses the ERP registry pointers only and returns authoritative source references for drill-down.
- Any mapped audit record resolves to root via `business_action_evidence.source_audit_ref/source_record_ref/source_event_ref`.
- Retention: registry pointers follow tenant audit retention. Missing source evidence is reported as a gap; the registry never becomes a replacement audit store.

## Security and access filtering

- Report access requires action-report permission (`audit.action_report.view` or mapped legacy `audit.view`). Admin privilege is not an automatic data bypass.
- Each evidence item requires its module read capability (for example `loans:facility:read`, `payables:bill:read`, `books:journal:read`) and matching `access_tier` (`general`, `payroll`, `banking`, `executive`).
- Restricted items are omitted from timeline/details. The report exposes restricted count and a visible notice that the report is incomplete.
- Every report generation is recorded in `business_action_report_audits` with viewer, report version, definition version, visible/restricted counts and completeness. The engine is read-only for business state.

## End-to-end proof and limitations

- API entry points: `GET /api/v1/business-actions/:businessActionId/report` and `GET /api/v1/audit-records/action-report?auditRecordId=...`.
- UI entry point: **View action report** button on audit-trail rows.
- Tests: `test/integration/core/business-action-lineage-report.test.js` verifies identity, root/child lineage, evidence deduplication, outcome aggregation, audit-record resolution, access filtering, report audit and Books impact; outbox adapter propagation is verified through shared delivery headers.
- Mounted end-to-end proof: `test/integration/cross-module/business-action-lineage-mounted-e2e.test.js` executes authenticated Payables supplier, purchase order, receipt, invoice and outbox dispatch requests through the real Books receiver. It reconciles the Payables invoice and outbox rows with the Books `ledger_events_inbox` row and journal lines. It opens the same report from module audit and Books inbox records. It also proves rejected-request partial reporting, timeout-after-commit replay without duplicate events or journals, and mounted Stock purchase plus reversal journals under one Business Action ID.
- Known limitations: background workers without an active business-action context create independent system actions unless the causal ID is supplied. External confirmation evidence is included only when an adapter publishes it. Legacy audit rows without linked action evidence return `404 NO_BUSINESS_ACTION_LINKED` rather than inventing lineage. The report engine reads registry pointers only, so journal amounts appear only when publisher evidence includes `amountCents`.
