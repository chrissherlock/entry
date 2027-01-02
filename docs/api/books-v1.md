# `erp.books` (Entry.Books) — REST API Reference (`/api/v1/*`, `books-api 1.2`)

> **Machine-Readable Contract:** The full OpenAPI 3.1 specification is checked in at `docs/openapi/v1.json` and served live at `GET /api/v1/openapi.json`.
> **Alpha Compatibility:** Until Entry is declared stable and has production consumers, event payload contracts may change incompatibly within v1; legacy payload fallbacks are not maintained. The stable-release versioning and deprecation policy applies thereafter.
> **Schema & Contract Version:** `books.db` v9 (`books-api 1.2`, `ledger-events 1.2`, `ADR-0006`, `ADR-0015`, `ADR-0027`).

---

## 1. Conventions, Authentication & Headers

### Authentication
- **Session Cookie (`entry_session`):** Issued by `POST /api/v1/auth/login` with Dual-Duty Separation of Duties (`duty: "operator"` vs. `duty: "admin"`, or `mode: "catalog"` for Catalog Admins).
- **Scoped Service Token (`Authorization: Bearer <token>`):** Minted under Admin Duty (`POST /api/v1/tokens`) with explicit permission scopes, optional expiry, and instant revocation.

### Standard Headers
| Header | Direction | Purpose |
| :--- | :--- | :--- |
| `X-Request-Id` | Request / Response | Correlation ID propagated across logs and error payloads. Auto-generated if omitted. |
| `X-ERP-Id` | Response / Cross-Module | Immutable UUIDv4 `erp_guid` identifying the active ERP System (`ADR-0005`). |
| `X-Module-Guid` | Request (Cross-Module) | Optional immutable UUIDv4 `module_guid` identifying the calling subledger module instance for control account ownership verification (`ADR-0006`). |
| `Idempotency-Key` | Request (Mutating `POST`) | Required on `/api/v1/ledger-events` and supported on `/api/v1/*` writes (1–255 printable ASCII chars; 24h TTL; replays matching payloads with `Idempotent-Replayed: true`, rejects payload mismatch with `422`). |
| `X-Ledger-Id` | Request | Optional target ledger ID inside the active system (defaults to `1`). |
| `X-Requested-With` | Request | CSRF protection header (`fetch`) for cookie-authenticated browser mutations. |
| `X-Entry-Include` | Request | Set `state` on UI mutations to include refreshed ledger summary state in the response. |

### Error Envelope
All non-`2xx` API responses return structured JSON with correlation metadata (and never leak host `file:///` paths):
```json
{
  "error": "Human-readable message",
  "code": "MACHINE_ERROR_CODE",
  "requestId": "req_..."
}
```
Common authorization & control-account codes: `ADMIN_DUTY_REQUIRED`, `ERP_ADMIN_REQUIRED`, `MODULE_DISABLED`, `APP_ACCESS_DENIED`, `UNSUPPORTED_EVENT_VERSION`, `CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN`, `CONTROL_ACCOUNT_OWNER_MISMATCH`, `CONTROL_OVERRIDE_FORBIDDEN`, `CONTROL_OVERRIDE_REASON_REQUIRED`, `CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`, `CONTROL_ACCOUNT_CONFIRMATION_REQUIRED`.

---

## 2. Health, Readiness & OpenAPI

- `GET /livez` — Process liveness probe (`200 OK`).
- `GET /readyz` — Platform & multi-DB readiness probe (`?system=<slug>` to target a specific ERP).
- `GET /api/v1/openapi.json` — Live OpenAPI 3.1 specification.

---

## 3. Authentication, First-Run Setup & Identity Context

- `GET /api/v1/auth/setup-status` — Check whether first-run setup is required (`{ setupRequired, setupTokenRequired, mode }`). `setupTokenRequired` is `true` in production/test and `false` strictly when `NODE_ENV=development`.
- `POST /api/v1/auth/setup` — Complete initial named administrator setup using the one-time setup token from `<dataDir>/.first-run-setup-token` (default `src/data/.first-run-setup-token`, `0600` permissions; only the SHA-256 hash is stored in SQLite, and the file is deleted upon completion; token check is bypassed strictly when `NODE_ENV=development`).
- `GET /api/v1/auth/systems` — List active ERP systems for sign-in (with environment tier & default indicator).
- `GET /api/v1/auth/systems/:slug/logo` — Retrieve a system's organisation logo.
- `POST /api/v1/auth/login` — Sign in (`{ username, password, duty: "operator"|"admin", systemSlug }` or `{ mode: "catalog", username, password }`).
- `POST /api/v1/auth/logout` — Revoke current session cookie.
- `GET /api/v1/auth/me` — Current session user, active duty, permissions, and active ERP system.
- `PATCH /api/v1/auth/me/profile` — Update own display profile & theme (`light` | `dark` | `auto`).
- `PATCH /api/v1/auth/me/regional` — Update own country, timezone, locale, date/time format, and currency overrides.
- `POST /api/v1/auth/me/password` — Rotate own password (revoking other sessions).
- `GET /api/v1/identity/context`, `POST /api/v1/identity/context` — Issue the HMAC-SHA256 signed `erp2` cross-module context token with the server-resolved `{ tenantErpGuid, principalType, principalId }` envelope and descriptive context claims (`activeEntityId`, `activeLedgerId`, `duty`, `isErpAdmin`, `moduleGrants`). Only authenticated human and managed-integration principals may receive a token; generic service tokens without a durable typed principal receive HTTP 403 `TYPED_PRINCIPAL_REQUIRED`. Retired token versions are rejected, not translated.
- `GET /api/v1/me/capabilities` — Resolve server-side capability closure (`module:resource:action`), `controlRole` tags, `accessTiers`, `fieldScopes`, `governanceMode`, `uiProfile`, SoD notices, and self-collapsing `ui` workbench composition (`Cache-Control: no-store`; see [Permission Graph & Capabilities Guide](../guides/permission-graph-and-capabilities.md)).
- `GET /api/v1/workbench/summary` — Return permission-filtered `headlineMetrics` (max 4), `needsAttention` queue items, and permitted `workspaces` for the Home Workbench (`Cache-Control: no-store`).

---

## 4. Core Ledger: Accounts, Departments, Opening Balances & Journal Entries

### State & Chart of Accounts
- `GET /api/v1/state` — Consolidated ledger state snapshot (`ledger.view`).
- `GET /api/v1/accounts` — List Chart of Accounts with hierarchy, taxonomy, control-account metadata (`isControlAccount`, `ownerModuleKey`, `ownerModuleLabel`, `ownerModuleGuid`, `allowManualOverride`), and live balances (`ledger.view`).
- `GET /api/v1/accounts/:id/ledger` — Chronological Account Ledger Register with running balance & counterparties (`ledger.view`).
- `POST /api/v1/accounts` — Create account (`accounts.manage`; setting control-account fields requires **Admin Duty**).
- `PATCH /api/v1/accounts/:id` — Update or archive account (`accounts.manage`; toggling `isControlAccount`, `ownerModuleKey`, `ownerModuleGuid`, or `allowManualOverride` requires **Admin Duty** and logs `books.control_account.configured` to `erp.db`. Enabling `isControlAccount` on a non-zero balance returns `409 CONTROL_ACCOUNT_CONFIRMATION_REQUIRED` unless `confirmNonZeroBalance: true`).
- `DELETE /api/v1/accounts/:id` — Delete unused account (`accounts.manage`).

### Departments & Opening Balances
- `GET /api/v1/departments`, `POST /api/v1/departments`, `PATCH /api/v1/departments/:id`, `DELETE /api/v1/departments/:id` — Manage Cost Centers / Departments.
- `GET /api/v1/opening-balances`, `PUT /api/v1/opening-balances` — Read or save opening balances (`opening_balances.manage`).

### Journal Entries, Receipts & Optional Line Metadata
- `GET /api/v1/entries` / `GET /api/v1/journal-entries` — List journal entries (supports date range, search, account, and department filters; returns provenance & override attribution `sourceChannel`, `sourceModuleKey`, `sourceModuleGuid`, `overrideCategory`, `overrideReason`, `overrideAuthorizedBy`, `overrideAuthorizedAt`; `ledger.view`).
- `POST /api/v1/entries` / `POST /api/v1/journal-entries` — Create a balanced double-entry journal entry (`journal.create`). Manual postings to control accounts are rejected with `403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` unless `controlOverride: { enabled: true, category, reason }` is supplied by an actor holding `books:control_account_override` on accounts with `allowManualOverride: true` (valid categories: `OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`; `reason` ≥ 10 chars). Each line also supports optional metadata:
  - Business/Merchant metadata: `merchantName`, `merchantCategory`, `receiptRef` (trimmed; blank normalizes to `null`).
  - Tax-Deductible Giving metadata: `isTaxDeductible` (defaults `true` on `5720` DGR), `giftReceiptRef`, `giftNotes`.
  - Dimensions: `departmentId`, `projectId`, `locationId`.
- `POST /api/v1/entries/itemized` — Create an itemized expense entry with receipt line items (`journal.create`).
- `POST /api/v1/entries/:id/void` / `POST /api/v1/journal-entries/:id/void` — Post an immutable reversing entry (`journal.void`). Voiding a `SUBLEDGER_API` entry touching a control account is rejected with `403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN` unless an authorized `controlOverride` is supplied.
- `POST /api/v1/entries/:id/attachments`, `GET /api/v1/attachments/:id`, `DELETE /api/v1/attachments/:id` — Magic-byte validated PNG/JPEG/WebP/GIF/PDF receipt attachments.
- `POST /api/v1/ocr/receipt` — Offline local OCR extraction for receipts (`journal.create`).

---

## 5. Authoritative Financial Boundaries (Commands & Ledger Events)

Satellite modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`, `erp.leasing`) and external integrations post financial consequences exclusively through these versioned boundaries:

### Canonical Accounting Commands
- `GET /api/v1/accounting/commands/contracts` — Discover supported command contracts and enforced machine-readable `payloadSchema` definitions.
- `GET /api/v1/accounting/commands` — Inspect submitted accounting commands.
- `POST /api/v1/accounting/commands` — Execute an idempotent business command (`invoice.issue`, `receipt.record`, `bill.record`, `bill.pay`, `journal.post_external`, `journal.reverse`). Accepts explicit integer `commandVersion` (supported `[1]`, omitted defaults to `1`); unsupported values fail before mutation with `400 UNSUPPORTED_COMMAND_VERSION`. Requests are validated fail-closed against the canonical command schema before mutation (`400 COMMAND_SCHEMA_VALIDATION_FAILED`). Responses include `commandVersion`, and equal retries with omitted or explicit version `1` replay the original result.

### Authoritative Ledger Events Inbox (`POST /api/v1/ledger-events`) & Posting Rules Engine (`books-api 1.2`)

For the complete HMAC producer-proof lifecycle, initiating-actor separation, internal `trustedModuleProducer` capability and module-by-module dispatcher inventory, see [Trusted First-Party Module-Posting Authority](../specs/trusted-module-posting-authority.md).
- `GET /api/v1/ledger-events/types` — List legacy built-in event types (in addition to any custom event types configured in Posting Rules).
- `STOCK_INVENTORY_MOVEMENT_REVERSED` — Fixed Books-owned compensation event. Requires the signed `entry.stock` producer and payload references to the original Stock movement, Books event and journal, compensating movement, original Stock event type, reason and reversal date. Books verifies original and correcting initiating-principal provenance, exact entity/ledger/module-instance ownership, rejects an already-reversed or mismatched original, and creates an immutable reversing journal by reversing the original persisted journal lines. It does not accept caller-supplied journal lines; Books period-lock and completed-bank-reconciliation checks remain in force; reversal date cannot precede the original event's effective date.
- `GET /api/v1/ledger-events` — List processed inbox events (`?sourceSystem=&requestId=&limit=`; `ledger.view`).
- `POST /api/v1/ledger-events` — Authenticates the initiating principal and resolves its entity/ledger scope. First-party namespaced events additionally require the server-generated HMAC `X-Entry-Module-Auth` proof for the canonical producer key, optional module GUID and idempotency key; this narrow producer authority is independent of the actor's `journal.create` permission. Direct/manual event submissions still require `journal.create`. Books validates the event namespace, canonical live envelope and payload schema (`400 EVENT_SCHEMA_VALIDATION_FAILED`, `details.nonRetryable: true`, recorded in `ledger_events_rejections`), posting rules (`(moduleKey, eventType, roleScope, taxTreatment)`), `eventVersion` (currently `[1]`), period locks, control-account ownership (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`), and idempotency before atomically posting a balanced journal. The initiating actor remains recorded on the journal/audit trail. Returns `403 UNTRUSTED_EVENT_PRODUCER` for unsigned or cross-namespace module events and `422 UNMAPPED_EVENT_TYPE` (`details.nonRetryable: true`) for unmapped custom events or when `strictPostingRules: true`.

#### Ledger-event version fields and compatibility

The REST route version and the event/security contract versions are independent:

- `/api/v1/ledger-events` is the Books REST API path.
- The request body's `eventVersion` identifies the business-event payload version for its `eventType`. The contract identity is the pair `(eventType, eventVersion)`; only integer version `1` is currently supported.
- The protected cross-module security envelope has its own logical `contractVersion`. The current internal signed representation encodes version 2 as both the `v2.` wire prefix and signed payload member `v: 2`. It does not use the business event's `eventVersion`.
- For compatibility, an omitted `eventVersion` on the current Books v1 route defaults to exactly `1`; it does not mean “latest”. Future event versions must be sent explicitly and will not be enabled until Books has deployed receiver support for the exact event-type/version pair.
- Unsupported event versions return `400 UNSUPPORTED_EVENT_VERSION`. A payload that fails the selected event contract is rejected as `400 EVENT_SCHEMA_VALIDATION_FAILED` before posting. No automatic downgrade or reinterpretation is permitted.

**Receiver enforcement:** a supplied `eventVersion` must be a positive safe JSON integer; strings (including `"1"`), booleans, fractions, null, zero, negative and unsupported integers are rejected with `400 UNSUPPORTED_EVENT_VERSION`. Omission defaults exactly to version `1`. The receiver selects only the ACTIVE immutable schema registration for the exact, unmodified `(eventType, eventVersion)` pair. It performs no generic schema synthesis, case folding, whitespace trimming, aliasing or version fallback. An unregistered pair is rejected with non-retryable `400 EVENT_SCHEMA_VALIDATION_FAILED` and recorded in `ledger_events_rejections` before inbox or journal mutation. Posting Rule configuration does not register or enable an event schema. The signed security envelope is verified independently under its current v2 wire contract.

See [ADR-0037](../adr/0037-independent-business-event-and-security-envelope-versioning.md) for the canonical independent versioning, rollout, schema immutability and retirement rules.

**Published Stock v1 schema artifacts (#1277):** All eight `STOCK_*` event names have immutable source-controlled schema registrations with exact schema IDs and pinned digests in `src/models/shared/books-ledger-event-schemas/stock.js`. The integrated 68-pair registry is now the production selection boundary; only ACTIVE exact-pair registrations are accepted. Publishing the `STOCK_INVENTORY_COST_REVALUED` schema does not by itself enable its production dispatcher.


### Stock posted-movement correction events

- `STOCK_INVENTORY_MOVEMENT_REVERSED` — **supported by the Books receiver in the #1202 first-release correction workflow**. Books loads the original trusted inbox event and journal, verifies Stock ownership, original event identity, entity/ledger/module-instance scope, quantity, amount, currency, account-role mapping, unreversed state and period controls, then constructs the reversing journal from the original persisted journal lines. Stock supplies business facts and original references, never journal lines. The event is a full reversal of the latest eligible posted movement only; it is not a general historical-cost replay operation.
- `STOCK_INVENTORY_COST_REVALUED` — **v1 receiver compensation is implemented under #1205 AC-03.4–AC-03.8**. Each event represents exactly one affected, already-posted issue movement whose replayed cost differs from its immutable posted cost. Stock's production dispatcher keeps this event type excluded by default; delivery requires the explicit `enableCostRevaluationDelivery: true` opt-in. The Books receiver independently validates the original source and issue event/journal pairs, scope, issue's recorded cost, signed delta and period/control-account rules before posting the balanced compensating journal. Its v1 payload requires `correctionId`, UUID `replayId`, `itemId`, `correctedMovementId`, `affectedIssueMovementId`, `correctedMovementBooksEventId`, `correctedMovementJournalEntryId`, `affectedIssueBooksEventId`, `affectedIssueJournalEntryId`, `correctedMovementEventType` (`STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD` or `STOCK_INVENTORY_COUNT_ADJUSTED`), and `affectedIssueEventType` (`STOCK_INVENTORY_SOLD` or `STOCK_INVENTORY_COUNT_ADJUSTED`), `costingMethod` (`fifo` or `weighted_average`), `recordedCostCents`, `recalculatedCostCents`, and signed `costDeltaCents`. All cost amounts are integer cents in the authenticated Books ledger's functional currency; Books derives that currency from the resolved ledger, and the event payload must not supply or override it. The signed delta is exactly `recalculatedCostCents - recordedCostCents`; positive values increase the affected issue's cost and negative values decrease it; zero-delta events are forbidden. The envelope idempotency key is exactly `stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>`, binding one immutable fact to one affected issue. Event envelope `eventVersion: 1`, `sourceSystem: entry.stock` and `ledgerId` remain authoritative. Entity and module-instance identity are derived from authenticated Books context and signed producer proof, not caller-supplied payload claims. Raw journal lines, account identifiers and trust-spoofing fields are forbidden. The corrected-movement Books identifiers refer to the original posting of the movement being corrected; the affected-issue identifiers refer to the original posting whose cost is being revalued. Books must independently verify both event/journal pairs and the exact delta before constructing compensation.

The first-release correction contract retains immutable original movements, events and journals, uses deterministic integer-cent rounding, and fails closed when a movement is not latest, its acknowledgement is incomplete, costing snapshots are missing or current valuation no longer matches the immutable after-state. Historical FIFO layer replay and moving-average downstream revaluation are not included in #1202; they remain #1205.

### Ledger-event posting acknowledgement

A successful journal-producing `POST /api/v1/ledger-events` returns both authoritative Books identifiers:

```json
{
  "eventId": 741,
  "journalEntryId": 912,
  "eventType": "EXAMPLE_EVENT",
  "status": "posted",
  "idempotentReplay": false
}
```

- `eventId` is the primary key of the committed `ledger_events_inbox` record.
- `journalEntryId` is the primary key of the journal entry created by that inbox event.
- `idempotentReplay` is `true` when the same idempotency key and matching payload return the previously committed result; a new posting returns `false`.
- Both identifiers are positive safe integers. A replay returns the original pair, not newly allocated identifiers.

A 2xx response without either identifier is not a valid financial acknowledgement for a module dispatcher. The producer must leave its outbox event retryable, persist neither Books ID, and retry with the original idempotency key and immutable payload. The source's own outbox row ID is a separate identifier and must never be substituted for `eventId` or `journalEntryId`.

See [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md) and [Trusted First-Party Module-Posting Authority](../specs/trusted-module-posting-authority.md) for the end-to-end persistence, recovery and producer contract.

> **Receivables posting rules:** The event-by-event debit/credit rationale, control-account distinctions, receipt/application lifecycle, bad-debt provision versus write-off, worked journals and reconciliation invariants are documented in the [Receivables–Books Posting Rules specification](../specs/receivables-books-posting-rules.md). The [Receivables module specification](../specs/modules/entry-receivables.md) defines the operational event and account-role contract.

### Receivables tax posting contract (ADR-0013)

`AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED` and `AR_LATE_FEE_POSTED` events from `entry.books.ar` require `invoiceId` and a non-empty `lines` array. Each line must include a unique positive `sourceLineId`, a unique positive `lineNumber`, a non-negative safe-integer `amountCents`, and a non-empty `taxCode`. Credit memos must also include `originalInvoiceId`; their `sourceLineId` values must identify lines on that original invoice. The sum of line amounts must equal `subtotalCents`; the event's `subtotalCents` is a reconciliation total, not a taxable-base declaration.

Debit-memo and late-fee lines additionally carry positive `quantityMilli` and integer-cent `unitPriceCents` document metadata. Receivables persists these fields in the source document and includes them in the trusted event; it computes `amountCents` using integer half-up rounding. Books validates the extended amount and tax classification. Debit-memo and late-fee events also require a positive `relatedInvoiceId` identifying the posted source invoice in the Receivables subledger. `invoiceId` identifies the adjustment document itself; it is not the source receivable identity. The event must carry `invoiceType` matching its event (`DEBIT_MEMO` or `LATE_FEE`). The adjustment's tax lines are validated as new sales-side amounts using their effective-dated Books tax-code versions, and the configured posting rule must debit the AR control asset and credit a valid revenue account. Books does not accept caller-supplied journal lines.



Books treats these events as additions to the AR control account, but the Receivables producer must project the acknowledged amount onto the source invoice aggregate. The adjustment document must never be exposed as a second collectible balance. This subledger ownership rule is specified in [ADR-0019](../adr/0019-receivables-source-invoice-adjustments.md).

Books resolves each tax code against the target ledger's effective-dated tax-code history. Invoice lines carry the Books-issued tax-code version ID and policy snapshot captured for the invoice date; Books verifies the version belongs to the ledger/code and was effective on that date. A version must be active and have `applies_to` equal to `sales` or `both`. Books derives the taxable subtotal from the validated versioned rates, validates the configured posting-rule rate against positive-rate invoice line codes, and calculates/validates tax using integer cents. Caller-supplied taxable subtotals are not trusted. For an invoice, Books allocates the validated tax deterministically to each source line (largest remainder, stable line-number tie-break), persists the source line, tax-code ID/version, effective rate, applicability, recoverability, reporting category, net and tax cents, and returns those allocations as `lineTaxAllocations`. The allocation result is persisted with the inbox event and returned unchanged on idempotent replay. Missing or invalid line breakdowns are rejected; no invoice-wide compatibility fallback exists.

The original code identity, version ID, rate, applicability, recoverability and reporting category are retained for reporting. Zero-rate codes such as `GST_FREE`, `INPUT_TAXED` and `BAS_EXCL` remain distinct classifications. For each credit memo line, Books loads the original source-line allocation and computes the tax reversal as the change in rounded cumulative tax on the source line. It does not consult the current tax-code version, so later rate or active-state changes cannot reprice the original invoice. It updates cumulative credited net/tax in the same transaction as the credit journal. Thus multiple partial credits sum exactly to the original source-line tax, regardless of how the credit amounts are split. A missing original allocation, over-credit, or mismatched tax classification is rejected. See [ADR-0015](../adr/0015-effective-dated-tax-code-provenance.md) for versioning and legacy migration semantics.

Example mixed invoice event payload (illustrative; IDs and other envelope fields omitted):

```json
{
  "eventType": "AR_INVOICE_POSTED",
  "payload": {
    "invoiceId": 123,
    "subtotalCents": 15000,
    "taxCents": 1000,
    "amountCents": 16000,
    "taxTreatment": "TAX_EXCLUSIVE",
    "lines": [
      { "sourceLineId": 1001, "lineNumber": 1, "amountCents": 10000, "taxCode": "GST" },
      { "sourceLineId": 1002, "lineNumber": 2, "amountCents": 5000, "taxCode": "GST_FREE" }
    ]
  }
}
```

For this example, Books derives a taxable subtotal of 10,000 cents and validates 1,000 cents of GST at 10%. It posts Dr Accounts Receivable 16,000; Cr Revenue 10,000 tagged GST; Cr Revenue 5,000 tagged GST_FREE; and Cr GST Payable 1,000 tagged GST. Journal-line tax metadata feeds the BAS/tax-return report. See [ADR-0013](../adr/0013-line-level-tax-classification-for-receivables.md) and the [Receivables module specification](../specs/modules/entry-receivables.md#41-invoice-and-credit-memo-tax-contract).

A credit-memo event uses the same line breakdown, but each line's tax code is inherited from the original persisted invoice line by Receivables. For example, a partial credit of 5,000 cents against the taxable line and 2,500 cents against the GST-free line carries 500 cents of GST:

```json
{
  "eventType": "AR_CREDIT_MEMO_POSTED",
  "payload": {
    "invoiceId": 456,
    "originalInvoiceId": 123,
    "subtotalCents": 7500,
    "taxCents": 500,
    "amountCents": 8000,
    "taxTreatment": "TAX_EXCLUSIVE",
    "lines": [
      { "sourceLineId": 1001, "lineNumber": 1, "amountCents": 5000, "taxCode": "GST" },
      { "sourceLineId": 1002, "lineNumber": 2, "amountCents": 2500, "taxCode": "GST_FREE" }
    ]
  }
}
```

Books derives a 5,000-cent taxable subtotal and validates 500 cents of GST. The reversing journal is Dr Revenue 7,500; Dr GST Payable 500; Cr Accounts Receivable 8,000. Receivables must source the line codes from the original invoice; caller-supplied replacement tax codes are not used. Only the persisted source-line classifications are emitted.
- `GET /api/v1/posting-rules` — List configured posting rules (`?moduleKey=&eventType=&includeInactive=`).
- `GET /api/v1/posting-rules/accounts` — List active non-system GL accounts for rule mapping dropdowns.
- `POST /api/v1/posting-rules` — Create or upsert a posting rule (`accounts.manage` or **Admin Duty**); enforces control-account ownership at configuration time.
- `PATCH /api/v1/posting-rules/:id` — Update or toggle `isActive` on a posting rule.
- `DELETE /api/v1/posting-rules/:id` — Delete a posting rule.
- `POST /api/v1/posting-rules/preview` — Dry-run resolve and preview balanced debit/credit/tax journal lines for a sample event without posting.

---

## 6. Financial Statements, Merchant Spend & Giving Reports

All report endpoints require `ledger.view`:
- `GET /api/v1/reports/trial-balance` (`?asOf=&mode=`)
- `GET /api/v1/reports/balance-sheet` (`?asOf=&compareAsOf=`)
- `GET /api/v1/reports/income-statement` (`?startDate=&endDate=&format=&compareStartDate=&compareEndDate=&departmentId=`)
- `GET /api/v1/reports/cash-flow` (`?startDate=&endDate=`)
- `GET /api/v1/reports/equity` (`?startDate=&endDate=`)
- `GET /api/v1/merchants` (`?q=&limit=`) — Autocomplete merchant suggestions ordered by usage count & recency.
- `GET /api/v1/reports/expenses-by-business` (`?startDate=&endDate=&accountId=&merchantCategory=`) — Expense totals grouped by business/merchant.
- `GET /api/v1/reports/giving` (`?fy=2026-27&startDate=&endDate=`) — Australian Financial Year (`1 Jul – 30 Jun`) Tax-Deductible Giving report separating DGR donations from non-deductible giving and flagging missing receipts.
- `GET /api/v1/reports/control-account-tie-out` (`?asOf=YYYY-MM-DD`) — Subledger Control Account Tie-Out reconciliation comparing GL balances against owning modules' `GET /api/v1/reconciliation/control-balances`, classifying each control account as `IN_BALANCE`, `PENDING_OUTBOX`, `OUT_OF_BALANCE`, or `MODULE_UNREACHABLE`, and exposing manual override drill-downs (`ADR-0006`).

---

## 7. Tax / GST / BAS & Multi-Currency FX

### Indirect Tax Engine
- `GET /api/v1/tax/config` — Active jurisdiction, tax settings, and tax codes, showing the version effective today (`ledger.view`). Optional `effectiveDate=YYYY-MM-DD` resolves the policy effective on a specified transaction date; invoice composers should use this date for tax previews.
- `GET /api/v1/tax/codes/:id/versions` — Immutable, ledger-scoped tax-code version history, including effective dates and provenance (`ledger.view`).
- `POST /api/v1/tax/preset` — Apply jurisdiction preset (`AU`, `NZ`, `UK`, `EU`, `CA`, `US`; `accounts.manage`).
- `PATCH /api/v1/tax/settings` — Update tax registration, reporting basis, and control accounts (`accounts.manage`).
- `POST /api/v1/tax/codes`, `PATCH /api/v1/tax/codes/:id` — Create tax codes or append an effective-dated policy version (`accounts.manage`). A patch may include `effectiveFrom: YYYY-MM-DD`; when omitted, the date defaults to today, or to the next calendar day if a version is already effective today. The effective date must be later than the latest version for that code. Versions cannot be backdated or edited in place.
- `POST /api/v1/tax/transactions` — Post tax-inclusive or tax-exclusive transaction (`journal.create`).
- `GET /api/v1/reports/tax-return` — Generate GST/BAS (`G1`/`G10`/`G11`/`1A`/`1B`/`W1`/`W2`/`NET`) or VAT return (`ledger.view`).
- `POST /api/v1/tax/settle` — Post Tax / BAS settlement journal entry (`journal.create`).

### Multi-Currency & FX
- `GET /api/v1/currencies`, `PUT /api/v1/currencies/:code` — Manage ISO-4217 currencies (`ledger.view` / `fx.rates.manage`).
- `GET /api/v1/fx/rates`, `POST /api/v1/fx/rates`, `POST /api/v1/fx/rates/import`, `DELETE /api/v1/fx/rates/:id` — Manage nanounit exchange rates (`fx.rates.manage`).
- `GET /api/v1/fx/rates/lookup`, `POST /api/v1/fx/convert` — Lookup prior-date/inverse rates and perform `BigInt` banker's rounding conversion (`ledger.view`).

---

## 8. Payables (AP), Receivables (AR) & Bank Reconciliation

### Contacts & Accounts Payable (AP)
- `GET /api/v1/contacts`, `POST /api/v1/contacts`, `PATCH /api/v1/contacts/:id`, `DELETE /api/v1/contacts/:id`
- `GET /api/v1/purchase-orders`, `POST /api/v1/purchase-orders`, `POST /api/v1/purchase-orders/:id/approve`, `POST /api/v1/purchase-orders/:id/convert-to-bill`
- `GET /api/v1/bills`, `POST /api/v1/bills`, `POST /api/v1/bills/:id/void`
- `GET /api/v1/bill-payments`, `POST /api/v1/bill-payments`
- `GET /api/v1/reports/ap-aging`

### Accounts Receivable (AR)
- `GET /api/v1/invoices`, `POST /api/v1/invoices`, `POST /api/v1/invoices/:id/void`
- `GET /api/v1/invoice-payments`, `POST /api/v1/invoice-payments`
- `GET /api/v1/credit-memos`, `POST /api/v1/credit-memos`
- `GET /api/v1/reports/ar-aging`, `GET /api/v1/contacts/:id/statement`

### Bank & Credit Card Reconciliation
- `GET /api/v1/reconciliations`, `POST /api/v1/reconciliations`, `GET /api/v1/reconciliations/:id`
- `PATCH /api/v1/reconciliations/:id/items`, `POST /api/v1/reconciliations/:id/import-statement`, `POST /api/v1/reconciliations/:id/finalize`, `POST /api/v1/reconciliations/:id/reopen`, `DELETE /api/v1/reconciliations/:id`

---

## 9. Fiscal Periods, Recurring, Fixed Assets, Budgets & 4-Eyes Approvals

- **Fiscal Periods & Close:** `GET /api/v1/fiscal-periods`, `GET /api/v1/fiscal-periods/:id`, `PATCH /api/v1/fiscal-periods/:id/status`, `POST /api/v1/fiscal-periods/:id/tasks`, `PATCH /api/v1/closing-tasks/:id`, `DELETE /api/v1/closing-tasks/:id`, `PUT /api/v1/period/lock`, `GET /api/v1/fiscal-close/preview`, `POST /api/v1/fiscal-close`.
- **Recurring & Auto-Reversals:** `GET /api/v1/recurring-templates`, `POST /api/v1/recurring-templates`, `PATCH /api/v1/recurring-templates/:id`, `DELETE /api/v1/recurring-templates/:id`, `POST /api/v1/recurring-templates/:id/run`, `GET /api/v1/reversals/pending`, `POST /api/v1/reversals/run`.
- **Fixed Assets & Amortization:** `GET /api/v1/fixed-assets`, `POST /api/v1/fixed-assets`, `DELETE /api/v1/fixed-assets/:id`, `POST /api/v1/fixed-assets/:id/depreciate`, `POST /api/v1/fixed-assets/:id/dispose`, `GET /api/v1/amortization-schedules`, `POST /api/v1/amortization-schedules`, `DELETE /api/v1/amortization-schedules/:id`, `POST /api/v1/amortization-schedules/:id/post`.
- **Budgets:** `GET /api/v1/budgets`, `POST /api/v1/budgets`, `GET /api/v1/budgets/:id`, `PUT /api/v1/budgets/:id`, `DELETE /api/v1/budgets/:id`.
- **4-Eyes Approvals & Controls:** `GET /api/v1/enterprise/controls`, `PUT /api/v1/enterprise/controls`, `GET /api/v1/approvals`, `POST /api/v1/approvals`, `POST /api/v1/approvals/:id/approve`, `POST /api/v1/approvals/:id/reject`.

---

## 10. Dimensions, Service Tokens, Integrations, Webhooks & Outbox

- **Shared Business Dimensions:** `GET/POST/PATCH /api/v1/dimensions/projects`, `GET/POST/PATCH /api/v1/dimensions/locations`, `GET/POST /api/v1/dimensions/external-references`, `GET /api/v1/dimensions/summary`.
- **Service Tokens & Integration Identities:** `GET/POST /api/v1/tokens`, `DELETE /api/v1/tokens/:id`, `GET/POST /api/v1/integrations`, `POST /api/v1/integrations/:id/rotate`, `POST /api/v1/integrations/:id/revoke`, and `POST /api/v1/integrations/:id/reactivate` (`tokens.manage`). Credential and integration lifecycle mutations require a 10–500 character `reason`; reactivation additionally requires `confirmExternalReactivation: true` to attest that the external connection has been re-provisioned and verified.
- **Observability, Webhooks & Outbox:** `GET /api/v1/integrations/trace`, `POST /api/v1/integrations/reconcile`, `GET /api/v1/integrations/metrics`, `GET/POST /api/v1/webhooks/subscriptions`, `POST /api/v1/webhooks/subscriptions/:id/rotate-secret`, `GET /api/v1/outbox/events`, `GET /api/v1/outbox/deliveries`, `POST /api/v1/outbox/events/:id/replay`, `POST /api/v1/outbox/dispatch`.
- **Module Registry:** `GET /api/v1/modules`, `POST /api/v1/modules`, `PATCH /api/v1/modules/:moduleKey/status`.

---

## 11. Entry.ERP Administration & Catalog Admin Control Planes

### Entry.ERP Administration (`erp.db`, Admin Duty + `is_erp_admin`)
- `GET /api/v1/erp/apps` — Enabled & entitled applications for the active ERP.
- `GET /api/v1/erp/settings`, `PATCH /api/v1/erp/settings` — Global ERP Settings (`entityName`, currency, regional defaults, fiscal year).
- `GET /api/v1/erp/users/:id/grants`, `PATCH /api/v1/erp/users/:id/grants` — Manage `isErpAdmin` and per-module `{ operationalRole, isModuleAdmin }` matrix.
- `GET /api/v1/erp/audit-logs` — ERP governance audit trail.
- `GET /api/v1/users`, `POST /api/v1/users`, `PATCH /api/v1/users/:id` — User directory & Dual-Duty accounts (`users.manage`).
- `GET /api/v1/roles`, `POST /api/v1/roles`, `PATCH /api/v1/roles/:key`, `DELETE /api/v1/roles/:key` — RBAC roles & permissions (`roles.manage`).
- `GET /api/v1/system-settings`, `PATCH /api/v1/system-settings`, `POST/DELETE /api/v1/system-settings/logo` — System regional settings & branding (`settings.system`).
- `GET /api/v1/audit-logs`, `GET /api/v1/diagnostics` — Ledger audit trail & diagnostics (`audit.view`).

### Catalog Administration (`catalog.db`, Catalog Admin Session Only)
- `GET /api/v1/catalog/systems`, `POST /api/v1/catalog/systems`, `DELETE /api/v1/catalog/systems/:id`
- `GET /api/v1/catalog/systems/:id/modules`, `PATCH /api/v1/catalog/systems/:id/modules`, `POST /api/v1/catalog/systems/:id/modules/provision`
- `GET /api/v1/catalog/systems/:id/backup`, `POST /api/v1/catalog/systems/restore`, `POST /api/v1/catalog/systems/:id/clone`
- `GET /api/v1/catalog/restore-operations?limit=1..100` — Catalog-admin-only, read-only status projection with `Cache-Control: no-store`. It returns operation ID, mode, generation/ERP identity, allowlisted phase/status, terminal/interrupted flags, safe disposition and timestamps; it excludes raw plan JSON, filesystem paths, archive digests and recovery-manifest digests.
- `GET /api/v1/catalog/audit-events` and `GET /api/v1/catalog/audit-events/integrity` — inspect the append-only audit chain and verify its integrity. Rejected restore preflight attempts are represented as `denied` audit events; they do not create a publication journal record.

**Restore-operation status contract:**
- The endpoint requires a Catalog Administrator session. Anonymous and tenant-authenticated callers are denied; Catalog read tokens do not grant access to this endpoint.
- `limit` defaults to 50 and accepts integers from 1 through 100; the newest operation records are returned first.
- The status projection is read-only and sends `Cache-Control: no-store`. It never resumes, adopts or repairs a restore.
- The durable journal has eleven allowlisted phases (eight non-terminal progress phases and three alternative terminal outcomes); these are distinct from the eight conceptual lifecycle states in the engineering protocol. The journal begins at `prepared` after staging/preflight and recovery-evidence checks, not at planning or reservation.
- Persisted phase reference: `prepared` (both modes, staged and ready to publish); `publishing` (both, publication begins); `books_published` (Books target written); `attachments_published` (attachment tree written); `databases_published` (ERP/module databases written); `registered` (restore-as-new Catalog row registered, not yet active); `activated` (restore-as-new generation activated); `verified` (result and identity verified, before terminal acknowledgement); `succeeded` (terminal success); `rolled_back` (terminal verified rollback/cleanup); `manual_repair` (terminal fail-closed quarantine). The `registered` and `activated` phases do not occur in same-tenant overwrite.
- The public phase-to-status mapping is: `prepared → staged`; `publishing`, `books_published`, `attachments_published`, `databases_published`, `registered` and `activated → publishing`; `verified → verified`; `succeeded → published`; `rolled_back → rolled_back`; `manual_repair → manual_repair_required`.
- Normal restore-as-new order: `prepared → publishing → books_published → attachments_published → databases_published → registered → activated → verified → succeeded`. Same-tenant overwrite omits `registered` and `activated`. `rolled_back` and `manual_repair` are alternative terminal outcomes, not later sequential phases. Startup converts incomplete operations to manual repair unless the documented, proof-backed restore-as-new cleanup window is verified as rolled back.
- Only allowlisted dispositions are returned. Raw plans, recovery roots, archive/recovery digests and payload data are excluded. An interrupted operation is reported as manual-repair-required after startup reconciliation fences its generation; this status is not a repair instruction.
- A rejected preflight attempt that never creates a durable restore journal row is represented by a denied `catalog.restore_credential_disposition` audit event with `credentialDispositionStatus: not_started` and no target generation. Once a journal row exists, failure audit events include its safe generation/ERP identity, phase and allowlisted disposition, distinguishing verified rollback from manual-repair-required outcomes. Successful restore attempts use the same action with operation correlation and target identity. Clone credential disposition is recorded separately as `catalog.clone_credential_disposition`.
- `PATCH /api/v1/catalog/systems/:id/archive`, `/environment`, `/pipeline`, `/tutorial`, `PATCH /api/v1/catalog/default-system`
- `GET/POST/DELETE /api/v1/catalog/pipelines`, `POST /api/v1/catalog/pipelines/provision`
- `GET/POST /api/v1/catalog/packages`, `GET /api/v1/catalog/packages/:id/export`, `POST /api/v1/catalog/packages/import`, `POST /api/v1/catalog/packages/:id/diff`, `POST /api/v1/catalog/packages/:id/verify-test`, `POST /api/v1/catalog/packages/:id/apply`
- `GET/POST /api/v1/catalog/admins`, `PATCH /api/v1/catalog/admins/:id`, `POST /api/v1/catalog/me/password`
- `GET /api/v1/catalog/defaults`, `PATCH /api/v1/catalog/settings`, `GET /api/v1/catalog/diagnostics`

**Clone and restore-as-new credential requirements:** A clone request body must include a named `devAdminUsername` and `devPassword`; `POST /api/v1/catalog/pipelines/provision` in both `from_existing` and `from_scratch` modes uses `bootstrapAdmins` keyed by target environment (`dev`, `test`, `prod`), with a distinct named `username` and fresh `password` for every stage created (DEV and TEST are always created; PROD is required when `createProd` is true). Restore-as-new accepts the operator-entered bootstrap credentials in the `X-Bootstrap-Username` and `X-Bootstrap-Password` request headers (not query parameters). These operations disable copied user accounts and clear `password_hash` and `admin_password_hash` before activation, then create a separate bootstrap administrator. Bootstrap passwords are never included in URLs, request fingerprints, or audit details. Same-tenant overwrite retains its separately defined restore policy.

---

## 12. `entry.core` Platform Foundation (`core-api 1.0`, `/api/v1/core/*`)

Cross-cutting Wave 1 platform primitives (`core.db` v1, `src/controllers/core.js`):
- **Book Tenancy & SoD Governance:** `POST /api/v1/core/books`, `POST /api/v1/core/context/authorize` (`MULTI_USER_SOD` `409 SOD_MAKER_CHECKER_VIOLATION`, `SOLE_TRADER` `selfAttested: true`, `PERSONAL_BOOK`).
- **Universal Party Master:** `POST /api/v1/core/parties` *(requires `Idempotency-Key`)*, `GET /api/v1/core/parties?book_id=...&role_type=...`.
- **Evidence Vault:** `POST /api/v1/core/evidence` *(requires `Idempotency-Key`, validates 64-char SHA-256 hex digest)*, `GET /api/v1/core/evidence?book_id=...&doc_category=...`.
- **Scaled-Integer FX Rates:** `POST /api/v1/core/fx/rates`, `POST /api/v1/core/fx/convert` (exact `BigInt` half-up integer conversion).
- **Baseline Calibration Confidence:** `POST /api/v1/core/baselines`, `GET /api/v1/core/baselines/open?book_id=...`, `POST /api/v1/core/baselines/:id/verify`.
- **Tamper-Evident Audit Trail:** `POST /api/v1/core/audit-log`, `GET /api/v1/core/audit-log?book_id=...`, `GET /api/v1/core/audit-log/verify?book_id=...` (verifies SHA-256 `prev_hash` → `row_hash` chain).

---

## 15. Banking Rules, Cash-Basis BAS, Reporting Extensions, FX Phase 2 & Audit Governance (`books-api 1.2+`)

### Bank Categorization Rules & Auto-Transfer Pairing
- `GET /api/v1/reconciliations/rules` — List priority-ordered bank narration categorization rules.
- `POST /api/v1/reconciliations/rules` — Create a rule (`name`, `pattern`, `matchType: contains|starts_with|regex`, `direction: any|debit|credit`, `minAmountCents`, `maxAmountCents`, `targetAccountId`, `merchantName`, `taxCodeId`, `departmentId`, `projectId`, `locationId`, `priority`).
- `PATCH /api/v1/reconciliations/rules/:ruleId` & `DELETE /api/v1/reconciliations/rules/:ruleId` — Update or delete a rule.
- `POST /api/v1/reconciliations/rules/categorize` — Annotates imported statement lines (`{ accountId, lines, windowDays }`) with automatic inter-account transfer pairing (taking precedence over expense rules) and highest-priority rule matches.
- Statement parser (`POST /api/v1/reconciliations/:id/import`) auto-detects **CSV**, **OFX**, **QIF**, and **SWIFT MT940** with deterministic SHA-256 overlap fingerprinting.

### Cash-Basis GST Worksheet & Immutable Lodged BAS Snapshots
- `GET /api/v1/tax/bas-worksheet?basis=CASH|ACCRUAL&startDate=...&endDate=...` — Computes ATO Div 29 Cash or Accrual BAS boxes (`G1`, `1A`, `1B`, `NET`).
- `GET /api/v1/tax/bas-snapshots` — Lists frozen lodged BAS snapshots with live SHA-256 integrity verification (`hashValid`).
- `POST /api/v1/tax/bas-snapshots` — Freezes an immutable SHA-256 lodged BAS snapshot (protected by SQLite `BEFORE UPDATE` / `BEFORE DELETE` triggers).
- `GET /api/v1/tax/bas-snapshots/:id/adjustments` & `POST /api/v1/tax/bas-snapshots/:id/adjustments` — Lists or records explicit post-lodgement prior-period adjustments (reason ≥ 10 chars) without mutating the lodged snapshot.

### Dimensional Statements, Direct Cash Flow, Multi-Scenario Budgets & Consolidation
- `GET /api/v1/reports/dimensional-statement?statementType=income_statement|balance_sheet&departmentId=...&projectId=...&locationId=...` — Dimensional P&L and Balance Sheet filtering.
- `GET /api/v1/reports/cash-flow-direct?fromDate=...&toDate=...` — Direct-Method Statement of Cash Flows (Operating / Investing / Financing + Opening/Closing Cash reconciliation).
- `GET /api/v1/reports/budget-scenarios`, `POST /api/v1/reports/budget-scenarios`, `GET /api/v1/reports/budget-scenarios/compare?fiscalYear=...&baselineScenario=Original&comparisonScenario=Reforecast` — Named multi-scenario budgets.
- `POST /api/v1/reports/consolidated` — Multi-entity Balance Sheet & Income Statement consolidation with balanced intercompany elimination validation.

### Multi-Currency FX Phase 2, Audit Hash Chain & Auditor Export
- `POST /api/v1/fx/realized` — Exact integer-cent realized FX gain/loss on receivable/payable settlement.
- `POST /api/v1/fx/revalue` (`fx.revalue`) — Period-end unrealized FX revaluation across open `books.db` v4 foreign-currency monetary lines (`tx_currency != baseCurrency`) with optional balanced journal posting (`post: true`).
- `GET /api/v1/reports/audit-chain/verify` (`audit.view`) — Seals and mathematically verifies the SHA-256 `prev_hash` → `row_hash` chain on `audit_logs`.
- `GET /api/v1/reports/auditor-export` (`audit.view`) — Returns a SHA-256 signed Auditor Export Package (Chart of Accounts, Trial Balance, Balance Sheet, Income Statement, GL entries, and verified Audit Log chain).

### Treasury and Loans v1 event payload schemas (#1275)

Immutable source-controlled v1 schema artifacts are published for all fifteen Treasury and Loans Books event names in `src/models/shared/books-ledger-event-schemas/treasury-and-loans.js`. The artifact includes stable contract/schema IDs, SHA-256 digests, producer evidence and explicit `DECLARED_ONLY` dispositions for Treasury deposit placement/maturity and Loan interest adjustment, where no producer is currently verified. AP settlement and return contracts retain nested bank-evidence lineage. The live validator now selects these schemas through the ACTIVE exact `(eventType, eventVersion)` registration; unregistered pairs fail closed before inbox/journal mutation.


### Payables and Receivables v1 event payload schemas (#1276)

Immutable source-controlled v1 schema artifacts are published for all ten Payables and Receivables Books event names in `src/models/shared/books-ledger-event-schemas/payables-and-receivables.js`, with pinned schema digests and producer/receiver evidence. Receivables invoice and adjustment contracts preserve line-level tax snapshots, nullable customer scope for receipts/provisions, and the distinct `originalInvoiceId` (credit memo) versus `relatedInvoiceId` (debit memo/late fee) references. The actual Payables invoice payload uses `amountCents` as its gross amount field.

`PAYABLES_PAYMENT_DISPATCHED` is explicitly `DECLARED_ONLY`: its legacy Books handler reads only `debitAccountId`, `creditAccountId` and `amountCents`, but no current producer is verified. Current Payables payment-batch handoff is a separate Treasury interaction and is not a Books ledger event. The live validator now selects the registered schema for the exact `(eventType, eventVersion)` pair; unregistered custom names are rejected before inbox/journal mutation.

### Payroll, Projects, Investments, Assets and operational v1 event payload schemas (#1278)

Immutable source-controlled schema registrations for all fifteen domain event names are published in `src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js`, with stable contract/schema IDs, pinned SHA-256 digests, producer evidence and explicit `DECLARED_ONLY` status where no producer is verified.

The producer-backed registrations preserve the current Projects cost-allocation payload (v1 compatibility plus v2 source-linked attribution, including Payables supplier-invoice split allocations and corrections under #1115 and Stock material consumption/return reclassification from Stock COGS under #1116), Investments buy/sell payloads (including signed sell settlement and gain/loss facts), both Assets capitalisation variants (direct and Payables acquisition-request capitalisation), Assets depreciation, and the full fixed-asset disposal facts. `PAYROLL_RUN_POSTED` is retired under #1179 and rejected with `PAYROLL_EVENT_TYPE_RETIRED`; Projects WIP/asset-capitalisation vocabulary, Investments trade-settled/dividend/realised-gain vocabulary and the three generic operational event names remain receiver-only declarations; no producer fields are invented. The live validator now selects these artifacts through the ACTIVE exact `(eventType, eventVersion)` registration; producerless declarations remain receiver vocabulary only.