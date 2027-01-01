# `entry.lease` — REST API & Ledger Events Reference (`/leasing/api/v1/*`, `leases-api 1.1` / `control-reconciliation 1.1`)

This is an API reference, not the domain or accounting specification. The canonical module and domain contracts are in [Entry.Lease Module Specification](../specs/modules/entry-lease.md) and [Leasing Domain Model](../specs/leasing-domain-model.md). The route inventory must be kept aligned with `apps/leasing/app.js` and the published OpenAPI contract.

**Important event boundary:** event names listed below identify known Books event contracts/handlers. They do not prove that a Leasing producer currently emits each event or that the accounting treatment is complete. Producer/handler status and known gaps are maintained in the [Accounting Posting Rules Register](../specs/accounting-posting-rules-register.md). Do not treat a generic Books handler as a complete lifecycle journal specification.

## Core Contract, Outbox & Reconciliation Endpoints
- `GET /leasing/health` — Readiness & service metadata
- `GET /leasing/api/v1/contracts`, `POST /leasing/api/v1/contracts`, `GET /leasing/api/v1/contracts/:id`
- The compatibility migration preserves any legacy lifecycle value on `novated_deeds.legacy_lifecycle_status`. Non-`active` legacy values are marked `lifecycle_reconciliation_status: "REVIEW_REQUIRED"`; they are not silently converted into canonical deed settlement or reversion.
- `POST /leasing/api/v1/novated-deeds/:id/reconcile-lifecycle` accepts `{ "resolution": "confirm_active", "reason": "..." }` for reviewed legacy `quoted` or `terminating` deeds only. It promotes the linked contract to `active`, records reconciliation time/reason, and writes an approval-log entry. Legacy `closed` and `written_off` values remain quarantined; this endpoint does not reconstruct settlement evidence or synthesize settlement postings.
- Deed edit, settlement, and reversion endpoints return `409` while `lifecycle_reconciliation_status` is `REVIEW_REQUIRED`. Migration reports expose `lifecycleReviewRequired`; `complete` remains false until any imported compatibility rows are explicitly dispositioned.
- **Alpha scope:** Entry has no historical production dataset. This compatibility guard is not a historical settlement-recovery project. Do not build a general historical reconstruction workflow or manufacture evidence; if a legacy terminal row is encountered, keep it blocked until there is an actual source document and an approved disposition.
- `PATCH /leasing/api/v1/contracts/:id/metadata` — Update `arrangementType`, `structureType`, `accountingStandard`
- `POST /leasing/api/v1/contracts/:id/assets`, `POST /leasing/api/v1/contracts/:id/schedules`, `POST /leasing/api/v1/contracts/:id/loss-schedules`
- `POST /leasing/api/v1/contracts/:id/events` — Transition lifecycle & enqueue outbox event
- `GET /leasing/api/v1/outbox`, `POST /leasing/api/v1/outbox/dispatch` — Dispatches pending events with `sourceSystem: "entry.lease"` and optional `X-Module-Guid`; non-retryable `403 CONTROL_ACCOUNT_OWNER_MISMATCH` responses immediately transition the outbox row to `status: "dead_letter"` (`next_retry_at = NULL`).
- `GET /leasing/api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` — Standardized `control-reconciliation 1.1` endpoint returning live subledger balances for `LEASE_LIABILITY`, `ROU_ASSET`, and `NOVATED_PACKAGING_POOL` alongside pending outbox event counts and amounts for `Entry.Books` Control Account Tie-Out (`ADR-0006`).

## RBAC, Credit & Audit Endpoints
- `POST /leasing/api/v1/roles` — Assign leasing role (`LEASING_ORIGINATOR`, `CREDIT_COMMITTEE_APPROVER`, `LEASE_ACCOUNTANT`, `NOVATED_PACKAGING_ADMIN`, `LEASING_AUDITOR`, `BOOK_OWNER`, etc.) with optional `approvalLimitCents`
- `GET /leasing/api/v1/approvals` — Immutable approval & audit log
- `POST /leasing/api/v1/contracts/:id/credit-reviews` & `POST /leasing/api/v1/credit-reviews/:id/approve`
- `POST /leasing/api/v1/contracts/:id/audit-review` — Independent `LEASING_AUDITOR` review

## Accounting, Analytics & Tax Guardrail Endpoints
- `POST /leasing/api/v1/contracts/:id/classify` — Compute & persist AASB 16 / IFRS 16 or ASC 842 classification & schedule
- `POST /leasing/api/v1/contracts/:id/cpi-reset` — Apply CPI rent reset (remeasures under AASB 16; variable expense under ASC 842)
- `POST /leasing/api/v1/analytics/lease-vs-buy` — Adjusted Discount Rate (ADR) & NPV Lease-vs.-Borrow-to-Buy calculator
- `POST /leasing/api/v1/analytics/lessor-yield` — Pre-tax/After-tax IRR & SLV/TV percentage table generator
- `POST /leasing/api/v1/analytics/true-lease-check` — US Rev. Proc. 75-21 & IRC §467 uneven rent check

## Servicing, Compliance, Securitization & Novated Endpoints
- `POST /leasing/api/v1/contracts/:id/compliance-docs`, `GET /leasing/api/v1/compliance/expiring?withinDays=30`
- `POST /leasing/api/v1/contracts/:id/payment-lines`, `GET /leasing/api/v1/collections/aging`
- `POST /leasing/api/v1/securitization/pools`
- `POST /leasing/api/v1/contracts/:id/novated-deed` and `POST /leasing/api/v1/novated-packaging-profiles/:id/deeds` — Create/link a vehicle deed to the contract or packaging profile.
- `PATCH /leasing/api/v1/novated-deeds/:id` — Update an eligible deed.
- `GET /leasing/api/v1/novated-deeds/:id/employee-vehicle-agreement` — Read the legal/commercial employee-vehicle agreement and immutable assessment history.
- `POST /leasing/api/v1/employee-vehicle/payroll-deduction-events` — Signed Entry.Pay machine-to-machine inbox for actual withheld payroll components.
- `POST /leasing/api/v1/employee-vehicle/provider-remittance-events` — Signed Entry.Treasury machine-to-machine inbox for bank-evidenced provider remittances. Requires the exact Treasury payment/allocation, agreement/profile/deed, component, provider/invoice/source references, bank evidence digest, and distinct Books event/journal identities; it records an immutable operational acknowledgement only.
- `GET /leasing/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-events` — Agreement-scoped immutable provider remittance history.
- `GET /leasing/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-reversal-events` — Agreement-scoped immutable, reasoned partial/full provider remittance reversals.
- `POST /leasing/api/v1/employee-vehicle-agreements/:agreementId/accounting-assessments` — Record a versioned evidence-backed assessment; it is not active until independently approved.
- `POST /leasing/api/v1/employee-vehicle-accounting-assessments/:id/decision` — Record the independent immutable approval/rejection decision. The assessor cannot approve their own assessment.
- `POST /leasing/api/v1/employee-vehicle-agreements/:agreementId/successions` — Propose an effective-dated successor agreement transition with evidence and an explicit accounting consequence.
- `POST /leasing/api/v1/employee-vehicle-agreement-successions/:id/decision` — Independently approve/reject the successor transition. Approval requires the successor agreement to have its own current approved accounting assessment.

Employee-vehicle agreements begin unassessed. A Novated deed or technical `LESSEE` contract role does not imply employer-lessee accounting. Imported legacy Novated records are migrated without an accounting assessment; the contract framework field is not an assessment conclusion. Successor transitions preserve both agreements and assessment histories, and do not themselves post journals or mutate predecessor contract records. Generic Lease ROU classification, CPI remeasurement and modification endpoints require an independently approved employee-vehicle assessment for Novated contracts. CONDUIT_PAYROLL_ONLY is rejected for employer ROU/lease-liability accounting; HEAD_LEASE_AND_SUBLEASE remains blocked in the single-contract path pending linked-contract and #230 support.
- `POST /leasing/api/v1/novated-deeds/:id/reconcile-lifecycle` — Resolve supported legacy lifecycle review cases; this does not synthesize settlement evidence.
- `POST /leasing/api/v1/novated-deeds/:id/revert` and `POST /leasing/api/v1/novated-deeds/:id/settle` — Record deed reversion or settlement through the current alpha workflow.
- `POST /leasing/api/v1/novated-deeds/:id/schedules` and `POST /leasing/api/v1/novated-deeds/:id/pool` — Deed-attributed compatibility operations; prefer profile-level schedule and pool routes for profile-owned transactions.
- `GET/POST /leasing/api/v1/novated-packaging-profiles`, `GET/PATCH /leasing/api/v1/novated-packaging-profiles/:id` — Manage an employee packaging profile. The profile owns the single profile-wide opening packaging-pool amount; vehicle residual-savings opening balances remain deed-specific.
- `GET/POST /leasing/api/v1/novated-packaging-profiles/:id/schedules`, `PATCH/DELETE /leasing/api/v1/novated-packaging-profiles/:id/schedules/:scheduleId` — Manage profile-level deduction instructions with optional deed attribution.
- `GET/POST /leasing/api/v1/novated-packaging-profiles/:id/pool`, `POST /leasing/api/v1/novated-packaging-profiles/:id/pool/:transactionId/reverse` — Read and record profile-level pool transactions and reasoned reversals.
- `GET /leasing/api/v1/novated-packaging-profiles/:id/tax-report` and `GET /leasing/api/v1/novated-packaging-profiles/:id/reconcile` — Read current profile tax-report and reconciliation projections; these are not a substitute for employer-wide FBT/RFBA assessment.
- `GET/POST /leasing/api/v1/novated-packaging-profiles/:id/opening-balance` — Inspect and enqueue the single profile-scoped Books opening journal.
- `POST /leasing/api/v1/novated-packaging-profiles/:id/opening-balance/reverse` — Enqueue a reasoned reversal linked to the original Books event acknowledgement; both a five-character reason and an explicit `reversalDate` are required.
- `GET /leasing/api/v1/ato-residual-estimate?fbtBaseCost=...&termYears=...` — Computes the configured ATO residual estimate in exact integer cents (ex-GST and inc-GST).

## Tier 1 & Tier 2 AASB 16 Remediation Endpoints (Surfaced in 6-Tab `/leasing/` UI)
- **AASB 16.24 Initial RoU Conditions:** `GET/POST /leasing/api/v1/contracts/:id/initial-conditions` (`INITIAL_DIRECT_COST`, `PREPAID_RENT`, `LEASE_INCENTIVE`, `RESTORATION_PROVISION`).
- **Current vs. Non-Current Liability Reclassification:** `POST /leasing/api/v1/reclassifications/run` (splits next-12m principal with zero net impact and next-day auto-reverse date).
- **Bi-Temporal Lease Modifications & Batch CPI:** `POST /leasing/api/v1/contracts/:id/modifications` (`PARTIAL_SCOPE_REDUCTION`, `TERM_EXTENSION_REASSESSMENT`, `CPI_INDEX_ESCALATION`, `EARLY_TERMINATION`) and `POST /leasing/api/v1/modifications/batch-cpi` (retains original IBR per AASB 16.42(b)).
- **AASB 16 Statutory Disclosure Pack:** `GET /leasing/api/v1/disclosures/aasb16?fromDate=...&toDate=...` (reconciled maturity ladder, liability & RoU roll-forward, weighted-average term/IBR, short-term lease expense).
- **Entry.Assets RoU Sync, Subleases, FX, IBR Curve, What-If & Critical Dates:**
  - `GET /leasing/api/v1/assets-sync/events`
  - `POST /leasing/api/v1/subleases` (AASB 16.B58 Finance vs. Operating sublease classification)
  - `PATCH /leasing/api/v1/contracts/:id/currency` & `POST /leasing/api/v1/contracts/:id/fx-remeasure` (AASB 121 asymmetric FX remeasurement)
  - `POST /leasing/api/v1/ibr-curves` & `GET /leasing/api/v1/ibr-curves/lookup`
  - `POST /leasing/api/v1/simulator/what-if` (stateless Day-1 capitalization & Year-1 EBITDA uplift simulator)
  - `GET /leasing/api/v1/alerts/critical-dates?asOfDate=...&horizonMonths=12`
- **Phase 6 Operational Tooling & Book-to-Tax Workpapers:**
  - `GET /leasing/api/v1/reconciliations/gl-and-tax?fromDate=...&toDate=...&taxRate=0.30` (AASB 16 vs. ITAA 1997 DTA/DTL workpaper + GL control balances)
  - `POST /leasing/api/v1/period-end/run-batch` (dry-run or commit monthly interest/depreciation + Current/Non-Current reclassification)
  - `POST /leasing/api/v1/tools/exemption-check` (AASB 16.5–8 short-term & low-value exemption wizard)
  - `POST /leasing/api/v1/tools/verify-invoice` (lessor invoice vs. scheduled base rent variance check)
  - `POST /leasing/api/v1/tools/bulk-import` (bulk legacy lease portfolio onboarding)
  - `GET/POST /leasing/api/v1/contracts/:id/documents` (immutable SHA-256 contract document vault)

## Known Lease Event Names (`POST /api/v1/ledger-events`)

The list below is a catalogue of event names referenced by the Lease/Books integration. See the posting register for whether each has a verified Leasing producer, a Books handler only, or an incomplete/generic posting path.
`LEASE_COMMENCED`, `LEASE_RENT_BILLED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_CASUALTY_OR_TERMINATED`, `LEASE_RESIDUAL_DISPOSED`, `LEASE_CREDIT_ADJUSTMENT`, `LEASE_NOVATED_OPENING_RECORDED`, `LEASE_NOVATED_OPENING_REVERSED`.


### Payroll deduction acknowledgement inbox

- `POST /api/v1/employee-vehicle/payroll-deduction-events` accepts only a schema-v1 `PAYROLL_DEDUCTION_ACKNOWLEDGED` envelope signed by the first-party `entry.pay` producer. Required headers: `Idempotency-Key` (must match the envelope), `X-Entry-Module-Auth`, `X-Entity-Id` and `X-Ledger-Id`. The HMAC signature binds the canonical complete event envelope, entity ID and ledger ID as well as the idempotency key. The event must include the exact deed ID associated with its agreement.
- `GET /api/v1/employee-vehicle-agreements/:agreementId/payroll-deduction-events` lists persisted acknowledgements in effective/pay-date order.
- The receiver verifies agreement/profile/deed/employee identity and entity/ledger ownership, checks the effective date against the agreement term, and persists an immutable idempotent event inbox row. Conflicting retries and mismatched identity/scope are rejected.
- The acknowledgement records what Payroll actually withheld and references its posted payroll journal. It does not create a pool cash movement, Books event or second journal. Entry.Pay persists applied Novated deduction envelopes to a durable transactional producer outbox in the same Payroll transaction as the posted run. A signed, leased dispatcher sends those envelopes here, retries transient failures, recovers expired leases, and marks delivery complete only after this inbox returns the matching event ID. The hand-off records an operational deduction fact only; it does not create a Books journal or move the packaging pool.

### Employee-vehicle event boundary (schema v1)

The versioned contract registry is in `apps/leasing/employee-vehicle-event-contracts.js`. It distinguishes payroll deduction acknowledgement, Treasury provider-remittance acknowledgement, operational packaging-pool movement and external settlement facts. Each event carries a stable event/idempotency identity, agreement/profile identity, effective date, source reference and structured evidence. Payroll and Treasury retain ownership of their own financial postings; a Leasing acknowledgement does not create a second Books journal. A profile-pool transaction is an operational subledger fact and does not prove employer GL ownership. External insurer proceeds, financier payout and reported pool refund remain separate facts; in `CONDUIT_PAYROLL_ONLY` they do not create employer vehicle asset/liability journals.

The legacy `LEASE_NOVATED_DEDUCTION_POSTED` and `LEASE_PACKAGING_POOL_DISBURSED` event names are no longer accepted by Books and are no longer emitted by the profile-pool service. Their former payload was not a versioned accounting contract and did not identify a complete posting basis. Pool transactions and audited corrections remain in the Lease operational subledger; Books dispatch is deferred until the relevant producer, accounting substance, tax evidence, account roles and correction contract are implemented. This does not affect the separately implemented fixed Books opening-balance and reversal contracts.

### Novated opening-balance ownership

The opening packaging-pool balance belongs to the packaging profile and is stored once, regardless of how many vehicle deeds are linked to it. Do not submit it through `PATCH /novated-deeds/:id`. Residual-savings opening balances remain deed-specific. Legacy deed-level pool values that are ambiguous across multiple deeds are preserved and flagged for review rather than summed. The canonical pool account is an asset control account (`poolAssetAccountId`), consistent with the existing `novated.deduction` posting rule (debit the pool asset, credit payroll clearing). The older `pool_liability_account_id` field is retained only as migration evidence; existing selections are flagged for explicit review and are not silently promoted to the asset field. Ambiguous legacy opening pool amounts/dates remain blocked until an operator explicitly confirms reconciliation with `confirmOpeningPoolMigrationReview`.


### Canonical Novated deed settlement

`POST /leasing/api/v1/novated-deeds/:id/settle` records a one-time deed termination. The request requires `status` (`closed` or `written_off`), `terminationDate`, a stable `idempotencyKey`, and non-negative integer-cent `insurerPayoutCents`, `contractPayoutCents`, and `poolRefundCents`. `notes` is optional.

The reconciliation difference is `insurerPayoutCents + poolRefundCents - contractPayoutCents`. It is a calculated settlement comparison only: it is not evidence of a profile-pool cash movement, and it does not create a `REFUND`, `ADMIN_FEE`, pool transaction, or Books outbox event. The three input amounts are retained separately on the deed. Any actual profile-pool movement must be recorded independently with its own effective date, direction, amount and source reference; it must not be inferred from the reconciliation difference. The producer/Books contract for ordinary pool movements remains subject to the separate event-contract work and must not be represented as posted merely because a source outbox event is allowlisted. The service closes open-ended deed-attributed deduction schedules on the termination date and records an approval-log entry. It also transitions the linked canonical lease contract and vehicle assets in the same transaction: `closed` produces contract `expired` and asset `disposed`; `written_off` produces contract `casualty_settled` and asset `casualty`. The response includes the updated `contract` and `assets`, `transaction: null`, `outboxEvent: null`, and the reconciliation difference. The profile detail projection exposes null settlement outbox/Books acknowledgement identifiers for this reconciliation-only settlement. Repeating the same request with the same key and payload returns the original settlement facts and current pool projection without a duplicate movement; a conflicting replay or second settlement is rejected. A terminated deed cannot be edited, reverted, or used for new deed-attributed pool transactions.

### Books-owned Novated opening event contract

`LEASE_NOVATED_OPENING_RECORDED` is a fixed Books-owned posting contract, not a configurable Posting Rule. Its structured payload contains `profileId`, positive `openingVersion`, `openingPoolCents`, `poolAssetAccountId`, `openingBalanceEquityAccountId`, and `deeds[]` entries containing `deedId`, `residualSavingsCents` and `residualAssetAccountId`. Books validates the account types and Entry.Lease control-account roles, creates one balanced journal, and enforces profile/version idempotency.

`LEASE_NOVATED_OPENING_REVERSED` requires `profileId`, `openingVersion`, `originalEventId` and a reason. Books reverses the exact original journal lines and permits only one reversal for the original profile/version. Both event types require the signed Entry.Lease producer identity. The Books handlers and canonical Leasing outbox producer are implemented. Leasing snapshots all active deed residual balances and the profile-wide pool amount into one idempotent opening event. One Books journal uses one effective date, so the profile pool date and every non-zero deed residual opening date must agree. The producer requires explicit account IDs, waits for a valid Books event/journal acknowledgement before allowing reversal, and locks opening amounts/account selections while the event is unresolved or posted. A reversal references the persisted Books `eventId`, never the Leasing outbox row ID or journal ID.


## Books v1 event payload schema inventory (#1274)

Entry.Lease publishes one immutable, source-controlled schema artifact for each of the twenty Leasing-owned Books v1 event names. The registrations, stable contract/schema IDs, SHA-256 digests, producer disposition and source evidence are maintained in [`leasing.js`](../../src/models/shared/books-ledger-event-schemas/leasing.js) and verified by [`leasing-ledger-event-schema-artifacts.test.js`](../../test/contracts/events/leasing-ledger-event-schema-artifacts.test.js). The live Books validator now selects these artifacts only through an ACTIVE exact `(eventType, eventVersion)` registration. Unregistered pairs fail closed before inbox/journal mutation; producer-side validation remains a separate module-owned concern.

The nine legacy `lease.*` events continue to share `POST /api/v1/contracts/:id/events`. The producer requires positive `amountCents`, optionally carries debit/credit account IDs and contract tax treatment, and currently permits arbitrary extra properties from the request's `payload`. The immutable schemas deliberately preserve that extension behaviour while rejecting raw journal/posting and trust-spoof fields; they do not invent a closed field list.

`LEASE_MODIFIED_OR_REMEASURED` records three distinct source shapes (modification, CPI remeasurement and FX remeasurement). `LEASE_LIABILITY_RECLASSIFIED` records the producer's two `journalLinesSpec[]` role/side/amount descriptors without treating them as Books journal authority. The CPI producer shape currently omits `amountCents`/`amount`, while the generic Books Posting Rule path requires one of them; this existing integration gap remains tracked under #1178 and is not fixed by schema publication. The six receiver-only Leasing event names remain `DECLARED_ONLY` with no claimed producer. Novated opening and reversal schemas match their dedicated Books handlers. A zero opening pool may have a null/omitted `poolAssetAccountId`; a deed with zero residual savings may have a null/omitted `residualAssetAccountId`. The Books handler remains responsible for requiring the corresponding account when its balance is positive.
