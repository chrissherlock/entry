# Payroll Obligation Settlement, Adjustment, and Reversal Lifecycle Contract

- **Status:** Version 1 design contract (ready for `#615` receiving-parent acceptance).
- **Owner:** `#619` — define Payroll obligation settlement, adjustment, and reversal evidence lifecycle.
- **Parent:** `#615` — build durable Payroll obligation register and settlement evidence.
- **Prerequisites:** `#617` verified identity tuple ([contract](./payroll-authoritative-identity-tuple-contract.md)), `#618` immutable obligation provenance ([contract](./payroll-obligation-journal-line-provenance-contract.md)), and `#622` currency enforcement ([contract](./payroll-functional-currency-contract.md)).
- **Downstream consumers:** `#617` (`AC-04.2`, `AC-05.2`), `#615` (`AC-03`), and `#613` (control-account reconciliation availability).

## 1. Purpose and notification boundary (`AC-01`)

Settlement is an evidenced reduction of a committed Payroll liability obligation. It is never an intention, approval, or operational notification.

- **Operational notifications are not settlement:** `PAYROLL_DEDUCTION_ACKNOWLEDGED` sets `createsBooksJournal: false` and records a Leasing operational fact only. The signed Treasury `PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED` producer/outbox and Leasing receiver are implemented as operational evidence, not as a Books posting. Treasury's event requires separate Books event/journal identifiers for its cash posting; however, the current supported Treasury `PAYMENT` transaction path does not yet produce those identifiers. The downstream remittance hand-off is implemented, but the complete payment-to-Books-to-Leasing chain remains PARTIAL. `EXTERNAL_SETTLEMENT_FACT_RECORDED` is self-recorded with `createsBooksJournal: false`.
- **Workflow progress is not clearance:** Payment initiation, dual approval, file creation, dispatch, and pay date never reduce a liability balance.
- **AR settlement is separate:** `TREASURY_AR_RECEIPT_SETTLED` applies only to Accounts Receivable receipts under ADR-0016 and must not be reused for Payroll liabilities.

This is a design and lifecycle specification. External bank, ATO, superannuation, and provider connectors belong to separately approved implementation issues.

## 2. Role-specific settlement authority and evidence (`AC-02.1`)

### 2.1 Role-to-authority and evidence-sufficiency matrix

Where `#612`/`#608` has not yet approved a canonical role, the family stays provisional and unavailable for balance reduction.

| Obligation family | Authoritative evidence required | Prohibited or insufficient evidence | Minimum acceptance checks |
|---|---|---|---|
| Employee net pay | Authenticated bank-origin statement or feed showing final cleared payment and explicit batch/payee allocation. | Pay-run status, pay date, payment file, approval, dispatch, or unauthenticated CSV upload. | Unique bank transaction ref, exact amount and currency, cleared value date, final status, matching ledger and entity scope. |
| PAYG withholding and HELP | Revenue authority receipt, account transaction, or authenticated API confirmation tied to the liability period. | Withholding calculation, lodged return alone, payment instruction, or unallocated bank debit. | Correct authority and account ref, separate PAYG/HELP allocations, period, exact amount, currency, accepted status, verifier provenance. |
| Employer superannuation | Authenticated fund or clearing-house remittance confirmation showing accepted contribution allocation and finality. | Super calculation, contribution file creation, submission receipt, or deduction notice. | Fund or clearing-house identity, batch/member allocation, period, exact amount, currency, finality status, return check. |
| State payroll tax | State or territory revenue authority statement or official receipt tied to the registration and period. | Payroll-tax calculation, return draft, payment approval, or unallocated bank debit. | Jurisdiction and registration ref, period, unique authority transaction ref, exact amount, currency, accepted status. |
| Pre-tax and post-tax deductions | Provider-origin remittance confirmation or authenticated statement tied to contract and obligation allocation. | `PAYROLL_DEDUCTION_ACKNOWLEDGED`, outbound delivery, calculation batch, or generic bank debit alone. | Provider identity, contract ref, exact obligation ref, amount, currency, cleared date, receipt status, short-payment check. |
| Non-cash adjustment or reclassification | Approved accounting adjustment decision plus exact committed Books adjustment or reversal journal lines. | Operational acknowledgement, mutable balance edit, journal memo, or approval without committed Books lines. | Explicit adjustment reason, authorized actor, original obligation and line refs, exact amount, side, currency, committed Books lines. |

### 2.2 Authority, acquisition, and verifier separation

Three distinct actors must be recorded as separate fields on every settlement event:

1. **Source authority:** The external bank, revenue authority, super fund, or provider entitled to attest to final settlement.
2. **Acquisition actor:** The connector or operator who retrieved or imported the evidence, plus the acquisition channel classification.
3. **Verifier:** The person or deterministic rule that checked authenticity, scope, currency, and exact obligation linkage.

An internal reviewer cannot upgrade an unauthenticated upload into bank-origin proof. Privileged manual overrides require a separate approved dual-control policy and an immutable audit record.

## 3. Signed, idempotent settlement and allocation contract (`AC-02.2`)

### 3.1 Logical event and allocation dictionary

| Field | Scope | Required rule |
|---|---|---|
| `settlementEventRef`, `schemaVersion` | Event envelope | Opaque immutable event ID and explicit contract version. |
| `tenantErpGuid`, `principalType`, `principalId` | Event envelope | Server-verified tenant and actor context from `#617`. |
| `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion` | Event envelope | Server-verified `#617`/`#620` identity tuple matching the target obligation. |
| `currency`, `currencyVerified` | Event envelope | Uppercase ISO code matching the obligation and `#1014`/`#622` immutable ledger currency (`currencyVerified = 1`). |
| `sourceAuthorityType`, `sourceTransactionRef` | Event envelope | Authoritative source class and stable unique external transaction ID. |
| `acquisitionEventRef`, `acquisitionMethod`, `verifierRef` | Event envelope | Separate provenance for evidence retrieval and verification decision. |
| `valueDate`, `observedAt`, `sourceStatus`, `evidenceDocRef` | Event envelope | Distinct cleared value date, observation timestamp, finality status, and immutable evidence pointer. |
| `predecessorEventRef`, `contentHash` | Event envelope | Explicit causal link for corrections/returns and SHA-256 integrity digest. |
| `settlementAllocationRef`, `idempotencyKey` | Allocation row | Opaque allocation ID and single-use key scoped to authority, transaction, allocation, and obligation version. |
| `obligationRef`, `obligationVersion`, `payrollPostingLineRef` | Allocation row | Exact `#618` immutable obligation identity and source correlation ref. |
| `booksLiabilityLineRef`, `booksSettlementLineRef` | Allocation row | Exact committed Books liability line reduced and committed Books settlement line created. |
| `amountMinor`, `feeMinor` | Allocation row | Positive integer minor units. Fee is stored separately and never silently netted. |

Sensitive employee, member, or bank account details stay in restricted stores. They are never copied into the generic event envelope.

### 3.2 Replay, deduplication, and ordering rules

- **Exact replay:** Replaying the same `idempotencyKey` with an identical SHA-256 payload hash returns the original result with zero duplicate allocations or Books journals.
- **Conflicting replay:** Replaying the same `idempotencyKey` with a changed payload fails closed and flags the event for review.
- **Source-transaction reuse:** The same `(sourceAuthorityType, sourceTransactionRef, settlementAllocationRef)` cannot be consumed twice across retries, uploads, or ledgers.
- **Reordered arrival:** Transitions evaluate explicit `predecessorEventRef` and `obligationVersion` links, never network arrival order.

### 3.3 Synthetic signed settlement envelope example

```json
{
  "settlementEventRef": "sev_01JXYZ55AABBCCDD",
  "schemaVersion": "1.0",
  "identityTuple": {
    "tenantErpGuid": "11111111-2222-4333-8444-555555555555",
    "principalType": "service",
    "principalId": "svc_settlement_verifier",
    "ledgerRef": "ldg_au_main",
    "entityRef": "ae_0123456789abcdef0123456789abcdef",
    "ownershipAssignmentRef": "own_evt_9",
    "ownershipVersion": 2,
    "currency": "AUD",
    "currencyVerified": 1
  },
  "sourceAuthorityType": "ATO_PAYMENT_RECEIPT",
  "sourceTransactionRef": "ato_rcpt_20261228_9912",
  "acquisitionEventRef": "acq_8841",
  "acquisitionMethod": "AUTHENTICATED_API",
  "verifierRef": "rule_ato_exact_match_v1",
  "valueDate": "2026-12-28",
  "observedAt": "2026-12-28T01:15:00Z",
  "sourceStatus": "FINAL_ACCEPTED",
  "evidenceDocRef": "evd_ato_9912",
  "predecessorEventRef": null,
  "allocations": [
    {
      "settlementAllocationRef": "sal_01JXYZ55EEFF0011",
      "idempotencyKey": "ATO_PAYMENT_RECEIPT:ato_rcpt_20261228_9912:sal_1:obl_01JXYZ9A2B3C4D5E6F7G8H9J0K:v1",
      "obligationRef": "obl_01JXYZ9A2B3C4D5E6F7G8H9J0K",
      "obligationVersion": 1,
      "payrollPostingLineRef": "ppl_run42_payg_001",
      "booksLiabilityLineRef": "jl_9001_04",
      "booksSettlementLineRef": "jl_9055_01",
      "amountMinor": 145000,
      "feeMinor": 0,
      "currency": "AUD"
    }
  ]
}
```

## 4. Append-only lifecycle state machine (`AC-03.1`)

### 4.1 Lifecycle state diagram

```mermaid
stateDiagram-v2
    [*] --> PENDING_EVIDENCE: Evidence acquired
    PENDING_EVIDENCE --> VERIFIED: Authority and tie-out verified
    PENDING_EVIDENCE --> DISPUTED: Evidence invalid or conflicting
    PENDING_EVIDENCE --> CANCELLED: Pre-settlement instruction cancelled
    VERIFIED --> POSTED: Books settlement line committed and linked
    VERIFIED --> DISPUTED: Evidence revoked or Books rejected
    POSTED --> RETURNED: Post-settlement return with compensating Books lines
    POSTED --> REVERSED: Authorised reversal with compensating Books lines
```

`VERIFIED` means external evidence passed role-specific verification, not that Books has posted. `POSTED` means exact Books settlement journal lines are committed and correlated.

### 4.2 Transition and reconciliation-effect matrix

| Event or condition | Required append-only action | Liability balance effect |
|---|---|---|
| Instruction, approval, or dispatch | Record workflow event only. | Zero reduction. Obligation stays outstanding. |
| Evidence acquired, unverified | Persist evidence pointer in `PENDING_EVIDENCE`. | Zero reduction. |
| Evidence verified and matched | Append verifier decision and proposed allocation (`VERIFIED`). | Zero reduction until Books commits. |
| Books settlement posting in flight | Preserve command `idempotencyKey` and recovery state. | Status `PENDING`. Original liability stays outstanding. |
| Books settlement line committed | Correlate `booksSettlementLineRef` and mark `POSTED`. | Reduce by exact `amountMinor` in original currency and scope. |
| Partial settlement | Append uniquely keyed allocation for partial `amountMinor`. | Reduce by partial amount only. Remainder stays outstanding. |
| Duplicate replay | Return original `POSTED` result on matching hash, reject on mismatch. | Zero second reduction. |
| Pre-commit dispute or revocation | Append `DISPUTED` event and quarantine proposed allocation. | Zero reduction. Affected scope becomes `UNAVAILABLE`. |
| Post-settlement return or chargeback | Append `RETURNED` event linked to original allocation and post compensating Books lines. | Restore liability only after compensating Books commit. Never edit history. |
| Pre-settlement cancellation | Append `CANCELLED` event with source reference. | Zero reduction. Distinct from reversing a `POSTED` settlement. |
| Non-cash adjustment | Append authorised adjustment and committed Books lines. | Apply adjustment after Books commit. Never label as cash settlement. |
| Superseding evidence | Append new evidence linked via `predecessorEventRef`. | Reassess allocation. If already `POSTED`, post compensating Books lines. |

### 4.3 Synthetic event chains

1. **Partial-then-final settlement:** Obligation `100000` minor units -> `sal_1` (`40000`, `POSTED`, remaining `60000`) -> `sal_2` (`60000`, `POSTED`, remaining `0`).
2. **Post-settlement return:** `sal_1` (`100000`, `POSTED` on `jl_9055_01`) -> bank return `ret_1` (`predecessorEventRef: sev_1`, compensating Books line `jl_9088_02`, `RETURNED`, remaining restored to `100000`).
3. **Pre-execution cancellation:** Payment instruction cancelled before bank clearance -> `CANCELLED` workflow event -> zero Books settlement lines and zero balance change.

## 5. Fees, FX, uncertainty, and closed-period guardrails (`AC-03.2`)

| Condition | Fail-closed rule | Deferred policy owner |
|---|---|---|
| Bank or provider fee deducted | Record gross amount and `feeMinor` separately. Never net fees against a liability without an explicit approved role rule and Books fee line. | Accounting policy and Books posting owner. |
| Currency mismatch or unverified currency | Enforce `assertPayrollSettlementCurrencyMatch(...)` from `#622`. Reject cross-currency settlement, implicit FX, or relabelling. Status stays `UNAVAILABLE`. | Multi-currency FX architecture (out of scope). |
| Ambiguous value date or finality | Keep `valueDate`, `observedAt`, and Books posting date separate. Unclear finality stays `PENDING_EVIDENCE` or `DISPUTED`. | Role-specific external source owner. |
| Disputed or revoked evidence | Quarantine only the affected allocation and reconciliation scope. Unrelated obligations stay independently assessable. | Domain verifier and audit owner. |
| Closed or locked accounting period | Preserve actual `valueDate` and route the linked adjustment to the approved open-period treatment. Never backdate or silently reopen a locked period. | Books period-control and accounting policy owner. |

## 6. Reconciliation predicate and failure recovery (`AC-04.1`)

### 6.1 Balance-reduction predicate

Reconciliation may reduce an obligation's outstanding balance only when all seven conditions hold:

1. The target obligation is `LINKED` and `ELIGIBLE_LIABILITY` under `#618` with an accepted `#612`/`#608` role.
2. The `#617` identity tuple (`tenantErpGuid`, `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion`, verified `currency`) matches the obligation exactly.
3. The settlement event originates from an approved role-specific authority with final status.
4. The allocation key is unique and unused across all prior events.
5. Total `POSTED` allocations against the obligation never exceed its original `amountMinor`.
6. The corresponding Books settlement journal line (`booksSettlementLineRef`) is durably committed and exact-matched.
7. No unresolved dispute, revocation, or unposted return affects that allocation.

The reconciled outstanding balance is `obligationAmountMinor - sum(postedSettlementMinor) + sum(postedReturnReversalMinor) + sum(postedAdjustmentMinor)`.

### 6.2 Two-phase commit and lost-response recovery sequence

```mermaid
sequenceDiagram
    participant Verifier as Settlement Verifier
    participant Store as Settlement Store
    participant Books as Books Command API
    Verifier->>Store: Persist verified event + proposed allocation (VERIFIED)
    Verifier->>Books: Dispatch settlement posting with idempotencyKey
    alt Books commits and responds
        Books-->>Verifier: Committed booksSettlementLineRef
        Verifier->>Store: Correlate line and append POSTED allocation
    else Books rejects
        Books-->>Verifier: Rejection error
        Verifier->>Store: Keep liability outstanding and mark DISPUTED
    else Response lost after Books commit
        Verifier->>Books: Query by original idempotencyKey
        Books-->>Verifier: Original committed booksSettlementLineRef
        Verifier->>Store: Attach original line idempotently (POSTED)
    end
```

### 6.3 Required 11-scenario failure and recovery matrix

| Case ID | Scenario | Required outcome |
|---|---|---|
| `SET-01` | Evidence persisted, Books posting failed | Zero balance reduction. Event stays `VERIFIED` or `DISPUTED`. Retry only after cause is resolved. |
| `SET-02` | Books committed, response lost | Report `PENDING` while recovering via original `idempotencyKey`. Attach original `booksSettlementLineRef` once. |
| `SET-03` | Duplicate source transaction or evidence replay | Identical hash returns original `POSTED` allocation. Mutated hash fails closed. |
| `SET-04` | Two allocations attempt to consume same source amount | Reject via unique `(sourceAuthorityType, sourceTransactionRef)` sum guard. |
| `SET-05` | Over-allocation beyond outstanding obligation | Reject before Books dispatch. Total accepted allocations cannot exceed `obligationAmountMinor`. |
| `SET-06` | Split payment across multiple obligations | Allowed only via explicit uniquely keyed allocations summing exactly to verified source amount. |
| `SET-07` | Partial settlement | Reduce only accepted partial `amountMinor`. Remainder stays outstanding. |
| `SET-08` | Returned or charged-back payment | Append `RETURNED` event and compensating Books posting. Restore balance only after Books commit. |
| `SET-09` | Corrected or revoked source evidence | Append linked event via `predecessorEventRef`. Quarantine unposted allocation or post compensating Books lines if already `POSTED`. |
| `SET-10` | Currency or ledger mismatch | Fail closed via `#622` currency check and `#617` scope guard. Zero reduction and status `UNAVAILABLE`. |
| `SET-11` | Recovery after lost Books response | Query Books by original `idempotencyKey`, verify exact line amount/account/currency, and transition to `POSTED` without reposting. |

## 7. External workflow ownership map and handoff (`AC-04.2`)

### 7.1 Live open-issue duplicate-search record (`2026-12-28`)

Scanned all 154 open issues in `chrissherlock/entry` for `treasury|bank|ato|super|remit|settle|payroll|provider|payment|reconcil` (34 matches reviewed). No duplicate issues were created.

### 7.2 Workflow ownership map

| External settlement source | Existing open owner | Coverage status and deferred gap |
|---|---|---|
| Bank feeds, payment execution, statement matching | `#132`, `#197` | Covers Treasury bank feeds and CSV provenance. Still requires a separately scoped Payroll net-pay batch clearance bridge after `#615` acceptance. |
| Novated provider remittance and Payables settlement | `#585`, `#587`–`#594`, `#597`, `#524`, `#526` | Covers Payables–Treasury–Books supplier/provider remittance and return lifecycle. |
| Payroll statutory calculation and posting | `#131` | Covers statutory calculation and posting, not external authority settlement receipts. |
| ATO PAYG/HELP remittance confirmation | None (deferred) | No open connector issue exists. Keep PAYG/HELP settlement `UNAVAILABLE` until separately approved. |
| Superannuation clearing-house / SuperStream confirmation | None (deferred) | No open connector issue exists. Keep superannuation settlement `UNAVAILABLE` until separately approved. |
| State/Territory revenue authority payroll-tax receipt | None (deferred) | No open connector issue exists. Keep payroll-tax settlement `UNAVAILABLE` until separately approved. |

### 7.3 Cross-issue handoff

| Receiving issue | Handoff obligation | Boundary |
|---|---|---|
| `#615` (Parent) | Reviews and accepts version 1 contract for `AC-03`. | Separately scopes implementation descendants and missing external connectors. |
| `#617` (`AC-04.2`, `AC-05.2`) | Consumes Section 3, Section 5, and Section 6 currency immutability and settlement tuple validation. | Unblocks `#617` `AC-04.2` and `AC-05.2` upon `#619` closure. |
| `#613` (Reconciliation) | Consumes Section 6 balance-reduction predicate and `UNAVAILABLE`/`PENDING` rules. | Remains unavailable for any role lacking committed `#618` obligations and `#619` settlement evidence. |
