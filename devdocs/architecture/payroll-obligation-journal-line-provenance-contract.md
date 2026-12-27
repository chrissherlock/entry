# Payroll Obligation and Books Journal-Line Provenance Contract

- **Status:** Version 1 design contract (ready for `#615` receiving-parent acceptance).
- **Owner:** `#618` — define immutable role-level Payroll obligations and Books journal-line provenance.
- **Parent:** `#615` — build durable Payroll obligation register and settlement evidence.
- **Identity prerequisite:** `#617` verified identity gates (`#620`, `#621`, `#1014`, `#622`), consolidated in [Payroll Authoritative Identity Tuple Contract](./payroll-authoritative-identity-tuple-contract.md).
- **Downstream consumers:** `#617` (`AC-02.3`), `#619` ([settlement lifecycle contract](./payroll-obligation-settlement-lifecycle-contract.md)), and `#615`/`#613` (control-account reconciliation).

## 1. Purpose and authority boundaries

This contract defines the immutable accounting record that links each reconcilable Payroll obligation to the actual committed Books journal line. It separates five distinct facts that must never be conflated:

1. **Payroll calculation batch:** Draft intent that computes worker earnings, tax, super, and deductions.
2. **Posting operation:** Idempotent orchestration intent waiting for Books commit (`PENDING` work, not a booked liability).
3. **Books journal entry:** Committed header container identified by `booksJournalEntryRef` (insufficient by itself for role-level provenance).
4. **Committed Books journal line:** Actual posted line identified by `booksJournalLineRef` with exact account, side, and integer minor-unit amount.
5. **Outbound event acknowledgement:** Operational delivery notice (for example `PAYROLL_DEDUCTION_ACKNOWLEDGED`), never proof of journal-line linkage or settlement.

This is a design and data-contract specification. Schema, migration, and runtime posting changes belong to separately approved implementation issues.

## 2. Canonical obligation grain and correlation (`AC-02.1`)

### 2.1 Logical field dictionary

Every reconcilable Payroll obligation binds one committed Books journal-line allocation to the `#617` immutable identity tuple:

| Logical field | Required meaning | Constraint or exclusion |
|---|---|---|
| `obligationRef` | Opaque stable identity for one immutable obligation fact. | Unique within the governed tenant namespace. Never derived from employee identity. |
| `payrollPostingLineRef` | Opaque immutable reference created for each Payroll posting line before dispatch. | Stored in immutable posting intent and echoed by Books. Never array index, sort order, memo, or account code. |
| `obligationRoleRef` | Canonical liability or control role accepted by `#612`/`#608`. | Nullable until role is accepted. Never populated from a Payroll mapping key or account label. |
| `eligibilityState` | Explicit classification state (`ELIGIBLE_LIABILITY`, `PROVENANCE_ONLY`, `UNCLASSIFIED_INELIGIBLE`). | Only `ELIGIBLE_LIABILITY` with `LINKED` status may enter reconciliation totals. |
| `mappingSnapshotRef`, `mappingVersion` | Module mapping key and effective version used to resolve the Books account. | Stored separately from `obligationRoleRef`. Later mapping edits never rewrite historical records. |
| `tenantErpGuid`, `principalType`, `principalId` | Server-verified tenant and typed principal from `#617`. | Never taken from caller headers or body fields. |
| `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion` | Server-verified Books ledger, `#620` legal-entity owner, and exact ownership version from `#617`/`#621`. | Fail closed if missing, defaulted, or stale. |
| `currency`, `currencyVerified` | Uppercase three-letter ISO functional currency from `#1014`/`#622` with `currencyVerified = 1`. | Ledger currency is immutable at first-ledger creation under `#1014`. No separate currency version is required. |
| `booksJournalEntryRef`, `booksJournalLineRef` | Actual committed Books journal-entry ID and journal-line ID. | Line ID is mandatory for `LINKED` state. Entry ID alone is never sufficient. |
| `accountRef`, `postingSide`, `amountMinor` | Committed Books account ID, `DEBIT` or `CREDIT`, and positive integer minor units. | Zero or negative amounts are rejected. No floating-point arithmetic or inferred sign. |
| `sourceRunRef`, `calculationBatchRef`, `postingOperationRef` | Minimal stable Payroll run, calculation batch, and idempotent operation references. | No employee names, payslips, bank details, or raw calculation payloads. |
| `committedAt`, `sourceEffectiveDate` | Books commit timestamp and distinct payroll accounting date. | Never conflate processing time, pay date, and settlement value date. |

### 2.2 Entity-relationship model

```mermaid
erDiagram
    POSTING_OPERATION ||--|{ POSTING_INTENT_LINE : contains
    POSTING_INTENT_LINE ||--|{ LINE_CORRELATION : maps_to
    BOOKS_JOURNAL_LINE ||--|{ LINE_CORRELATION : proves
    LINE_CORRELATION ||--o| PAYROLL_OBLIGATION : creates
    PAYROLL_OBLIGATION ||--o{ SETTLEMENT_ALLOCATION : settled_by
```

### 2.3 Correlation cardinality and exact tie-out rules

1. **Standard 1:1 link:** One `payrollPostingLineRef` maps to one `booksJournalLineRef` with identical `accountRef`, `postingSide`, `currency`, and `amountMinor`.
2. **Explicit 1:N fan-out:** One `payrollPostingLineRef` may expand into multiple Books journal lines only when Books returns every resulting `booksJournalLineRef` tagged with that `payrollPostingLineRef`. The integer sum of `amountMinor` across all correlated lines must equal the exact intended amount.
3. **Explicit N:1 aggregation:** Multiple `payrollPostingLineRef` values may share one Books journal line only when Books returns an explicit durable allocation map per source reference. For every Books line, the integer sum of correlated source allocations must equal the committed line amount.
4. **Prohibited matching heuristics:** Implementations must never match Payroll roles to Books lines by response-array position, account sort order, amount-only equality, or memo text.
5. **Zero and negative lines:** Zero-amount lines create no obligation. Negative adjustments are represented as explicit opposite-side committed lines linked to a new reversal or adjustment reference.

## 3. Mapping snapshots, role eligibility, and privacy (`AC-02.2`)

### 3.1 Mapping snapshot and canonical role separation

Payroll mapping keys (such as `PRETAX_PACKAGING_CLEARING` or `PAYG_WITHHOLDING_CONTROL`) are module-owned account resolution keys. They are not canonical Books control-account roles.

- Store `mappingSnapshotRef`, `mappingVersion`, and resolved `accountRef` on every posted provenance row.
- Populate `obligationRoleRef` and set `eligibilityState = ELIGIBLE_LIABILITY` only when `#612`/`#608` explicitly accepts the role. The Books account type must also match a liability control account.
- Expense lines on the income statement stay `PROVENANCE_ONLY`. Asset-class clearing accounts are never promoted to liabilities.
- Any posting line whose role is not yet accepted by `#612`/`#608` stays `UNCLASSIFIED_INELIGIBLE` and is excluded from liability reconciliation. No `PAYROLL_CLEARING` alias is inferred.

### 3.2 Privacy allow-list and deny-list

| Category | Allowed fields | Prohibited fields |
|---|---|---|
| Accounting identity | `tenantErpGuid`, `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion`, `currency`. | Caller `entityId`, `default`, system slug. |
| Obligation and line provenance | `obligationRef`, `payrollPostingLineRef`, `booksJournalEntryRef`, `booksJournalLineRef`, `accountRef`, `postingSide`, `amountMinor`. | Raw journal memo parsing, positional line index. |
| Source refs | `sourceRunRef`, `calculationBatchRef`, `postingOperationRef`, `deductionGroupRef`. | Employee names, addresses, tax numbers, bank accounts. |
| Mapping refs | `mappingSnapshotRef`, `mappingVersion`. | Raw payslips, unrestricted calculation JSON. |

Finer employee-level or payee-level liability allocation is never inferred from an aggregate journal line. Any future employee-level allocation requires its own privacy-reviewed source contract.

### 3.3 Synthetic obligation and correlation example

```json
{
  "obligationRef": "obl_01JXYZ9A2B3C4D5E6F7G8H9J0K",
  "payrollPostingLineRef": "ppl_run42_payg_001",
  "obligationRoleRef": "PAYG_WITHHOLDING_LIABILITY",
  "eligibilityState": "ELIGIBLE_LIABILITY",
  "mappingSnapshotRef": "PAYG_WITHHOLDING_CONTROL",
  "mappingVersion": 3,
  "identityTuple": {
    "tenantErpGuid": "11111111-2222-4333-8444-555555555555",
    "principalType": "human",
    "principalId": "usr_42",
    "ledgerRef": "ldg_au_main",
    "entityRef": "ae_0123456789abcdef0123456789abcdef",
    "ownershipAssignmentRef": "own_evt_9",
    "ownershipVersion": 2,
    "currency": "AUD",
    "currencyVerified": 1
  },
  "booksJournalEntryRef": "je_9001",
  "booksJournalLineRef": "jl_9001_04",
  "accountRef": "acc_2100",
  "postingSide": "CREDIT",
  "amountMinor": 145000,
  "sourceRunRef": "pr_42",
  "calculationBatchRef": "pcb_42",
  "postingOperationRef": "ppo_42",
  "committedAt": "2026-12-28T00:05:12Z",
  "sourceEffectiveDate": "2026-12-28"
}
```

## 4. Commit ordering and failure recovery (`AC-03.1`)

### 4.1 Commit and verification sequence

```mermaid
sequenceDiagram
    participant Payroll as Payroll Service
    participant Store as Payroll Store
    participant Books as Books Command API
    Payroll->>Payroll: Verify #617 identity tuple and currency
    Payroll->>Store: Persist immutable intent + payrollPostingLineRef (INTENT_RECORDED)
    Payroll->>Books: Dispatch command with idempotencyKey + line refs (DISPATCHED)
    alt Books commits
        Books-->>Payroll: Committed journalEntry + journalLines with correlation map
        Payroll->>Payroll: Verify account, side, exact amountMinor, currency, correlation
        Payroll->>Store: Persist immutable correlation + obligation (LINKED)
    else Books rejects
        Books-->>Payroll: Validation or ledger error
        Payroll->>Store: Mark operation BOOKS_REJECTED (zero obligations created)
    else Timeout or crash after commit
        Payroll->>Store: Mark operation BOOKS_OUTCOME_UNKNOWN
        Payroll->>Books: Query by same idempotencyKey + correlation refs
        Books-->>Payroll: Original committed journalEntry + lines
        Payroll->>Store: Attach original line IDs idempotently (LINKED)
    end
```

### 4.2 Recovery states and failure-state matrix

Workflow states (`INTENT_RECORDED`, `DISPATCHED`, `BOOKS_OUTCOME_UNKNOWN`, `BOOKS_REJECTED`, `BOOKS_COMMITTED_UNLINKED`, `LINKED`, `RECONCILIATION_INELIGIBLE`) track orchestration recovery only. They are never liability balance states.

| Scenario | Books state | Payroll state | Obligation outcome |
|---|---|---|---|
| Clean commit with exact line correlation | Committed once | `LINKED` | Eligible liability lines become reconcilable obligations. |
| Books validation or auth rejection | No journal created | `BOOKS_REJECTED` | Zero obligations created. |
| Network timeout before Books response | Unknown | `BOOKS_OUTCOME_UNKNOWN` | Zero obligations created until recovery queries Books by `idempotencyKey`. |
| Crash after Books commit, before Payroll save | Committed once | `BOOKS_COMMITTED_UNLINKED` | Recovery fetches original `booksJournalLineRef` values and transitions to `LINKED` without reposting. |
| Correlation missing, duplicated, or amount mismatch | Committed or partial | `RECONCILIATION_INELIGIBLE` | Fail closed. Excluded from reconciled balances and flagged for operator review. |

## 5. Immutability, uniqueness, and orphan prevention (`AC-03.2`)

### 5.1 Persistence constraints

1. **Intent idempotency key:** Unique `(tenantErpGuid, ledgerRef, idempotencyKey)` bound to the SHA-256 hash of the immutable posting payload. Replays with an identical hash return the original result. Replays with a mutated payload fail closed.
2. **Posting-line uniqueness:** Unique `(postingOperationRef, payrollPostingLineRef)` inside the immutable posting intent.
3. **Correlation uniqueness:** Unique `(payrollPostingLineRef, booksJournalLineRef)` on the correlation table. Duplicate association attempts are rejected.
4. **No double-claiming of a Books line:** The sum of `amountMinor` across all correlation rows for one `booksJournalLineRef` must never exceed the committed Books line amount. That sum must equal the committed line amount when `LINKED`.
5. **Append-only immutability:** SQL triggers or equivalent storage guards reject `UPDATE` and `DELETE` on committed obligation and correlation rows. Reversals, reclassifications, and corrections append new linked records with their own committed Books lines.
6. **Orphan prevention:** An obligation row cannot exist without a durable `postingOperationRef`, a verified `#617` identity tuple, a `mappingSnapshotRef`, and a verified `booksJournalLineRef`. Unlinked posting intents remain operational recovery rows only.

### 5.2 Synthetic duplicate and orphan scenarios

| Scenario | Trigger | Required behavior |
|---|---|---|
| Duplicate retry with identical payload | Same `idempotencyKey` and SHA-256 payload hash | Return existing `LINKED` obligations. Zero duplicate rows created. |
| Duplicate retry with mutated payload | Same `idempotencyKey` and different payload hash | Reject with conflict error. Original intent and obligations stay unchanged. |
| Duplicate Books line link | Two obligations attempt to claim the same `booksJournalLineRef` in full | Reject via unique correlation and allocation-sum guard. |
| Orphaned intent after crash | Intent exists with `BOOKS_COMMITTED_UNLINKED` and no obligation row | Excluded from liability balances until recovery verifies Books lines and writes `LINKED` rows. |
| Post-commit mapping change | Admin changes account mapping for a payroll role after posting | Historical obligation keeps original `mappingSnapshotRef`, `mappingVersion`, and `accountRef`. |

## 6. Legacy and manual run reconcilability (`AC-04.1`)

Historical or manual runs without complete committed line provenance must never be promoted to role-level obligations or backfilled from aggregate totals.

| Run class | Available evidence | Reconcilable? | Required disposition |
|---|---|---|---|
| Future correlated calculated run | Verified `#617` tuple, `payrollPostingLineRef`, committed `booksJournalLineRef`, exact tie-out, accepted `#612`/`#608` role | Yes | `LINKED` and `ELIGIBLE_LIABILITY`. Included in control-account reconciliation. |
| Current calculated run (pre-correlation) | `journal_entry_id` and response JSON without durable `payrollPostingLineRef` correlation table | No | `RECONCILIATION_INELIGIBLE`. Must not guess role-to-line linkage from array order or memo. |
| Manual or legacy CSV run (`createPayrollRun` fallback) | Direct `journal_entry_id` and worker lines only | No | `RECONCILIATION_INELIGIBLE`. Smaller journal shape cannot be promoted from aggregate totals. |
| Legacy unverified currency (`#622`) | `currency_verified = 0` or `payroll_runs.currency IS NULL` (`UNKNOWN`) | No | `RECONCILIATION_INELIGIBLE`. Forces `REVIEW_REQUIRED` per `#622`. |
| Unapproved `#612`/`#608` role | Committed line provenance exists, but canonical role is not yet accepted | No | `UNCLASSIFIED_INELIGIBLE`. Preserved as provenance only until role approval. |

**No-fabrication rule:** Aggregate run totals, calculation synthesis snapshots, outbound acknowledgements, and `journal_entry_id` alone are never promoted into synthetic role-level obligations.

## 7. Synthetic verification matrix and handoff (`AC-04.2`)

### 7.1 Required synthetic verification scenarios

Implementation descendants must prove all nine scenarios before enabling live obligation reconciliation:

| Case ID | Scenario | Verification assertion | Expected outcome |
|---|---|---|---|
| `SYN-01` | Split roles across multiple liability accounts | Distinct `payrollPostingLineRef` per role line ties to exact committed `booksJournalLineRef` | One immutable obligation per eligible liability line. |
| `SYN-02` | Duplicate and replayed retries | Replay with identical hash vs replay with mutated payload | Identical replay returns original `obligationRef` set. Mutated replay fails closed. |
| `SYN-03` | Missing or mismatched Books line | Books returns wrong account, side, amount, or currency | Operation moves to `RECONCILIATION_INELIGIBLE`. Zero obligations created. |
| `SYN-04` | Reordered Books response lines | Books returns lines sorted by debit/account/id in reverse of Payroll request order | Correlation succeeds strictly via `payrollPostingLineRef`, not array index. |
| `SYN-05` | Same-account and same-amount lines | Two distinct Payroll posting lines post equal amounts to the same account | Distinct `payrollPostingLineRef` values bind each line uniquely without ambiguity. |
| `SYN-06` | Explicit 1:N line expansion | One `payrollPostingLineRef` expands into two committed Books lines | Both `booksJournalLineRef` rows link under one correlation set and sum exactly to `amountMinor`. |
| `SYN-07` | Missing or duplicate correlation ref | Books omits `payrollPostingLineRef` or echoes the same ref on conflicting lines | Fail closed. Operation moves to `RECONCILIATION_INELIGIBLE`. |
| `SYN-08` | Books commit failure, timeout, and recovery | Reject path vs timeout after remote commit followed by idempotent recovery | Rejected path creates zero obligations. Recovery attaches original line IDs once (`LINKED`). |
| `SYN-09` | Legacy/manual and unapproved-role gaps | Manual CSV run, unverified `UNKNOWN` currency, or unapproved `#612`/`#608` role | Excluded from reconciled liability balances with explicit unavailable or ineligible status. |

### 7.2 Cross-issue handoff

| Receiving issue | Handoff obligation | Boundary |
|---|---|---|
| `#615` (Parent) | Reviews and accepts this version 1 contract for `AC-02.2`. | Implementation descendants are scoped separately after `#615` acceptance. |
| `#617` (`AC-02.3`) | Consumes Section 2 and Section 5 immutable identity-tuple persistence on obligations. | Unblocks `#617` `AC-02.3` upon `#618` closure. |
| `#619` (Settlement) | Consumes `obligationRef`, `booksJournalLineRef`, `accountRef`, `amountMinor`, and `#617` tuple as immutable settlement inputs. | Settlement evidence, partial allocation, and balance reduction remain `#619`-owned. |
