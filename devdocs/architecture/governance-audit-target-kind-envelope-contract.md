# Governance Audit Target-Kind Envelope Contract

- **Status:** Version 2 authoritative contract (`AC-01` through `AC-04` verified). Implemented in `src/models/erp/governance-audit-receiver.js`.
- **Owner:** `#609` — reconcile governance audit envelope for account configuration and role assignments.
- **Parent:** `#603` — implement transactional Books-to-ERP governance audit delivery.
- **Accepted prerequisites:** `#602` (atomic audit-intent protocol), `#621` ([signed context contract](./signed-module-identity-context-contract.md), `ece3164a`), `#608` ([canonical role catalogue](./canonical-control-account-role-catalogue.md), `e62235a2`), and `#610` (`control-account-role-registry.js`, `b8142b35`).

## 1. Target-kind discrimination rule

Every Books-to-ERP governance audit envelope under `schemaVersion: 2` carries a mandatory `targetKind` discriminator.

- `roleId` is **prohibited** on `ACCOUNT_CONTROL_CONFIGURATION` events.
- `roleId` is **mandatory** on `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` events.
- Receivers must validate strictly against `targetKind` and reject missing or unknown target kinds.
- Legacy untyped `schemaVersion: 1` rows remain readable as untyped history with zero role inference.

## 2. `ACCOUNT_CONTROL_CONFIGURATION` target (`AC-02.1`)

Represents a governed Admin-Duty change to ADR-0006 account-control metadata (`isControlAccount`, `ownerModuleKey`, `ownerModuleGuid`, `allowManualOverride`).

| Field | Requirement |
|---|---|
| `schemaVersion` | Integer `2`. |
| `targetKind` | Exact string `ACCOUNT_CONTROL_CONFIGURATION`. |
| `eventType` | Preserves `books.control_account.configured` for ADR-0006 compatibility. |
| `sourceEventId`, `requestId`, `correlationId` | Server-generated immutable identifiers. |
| `scope` | Server-verified `#621` `accountingScope` (`ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion`). |
| `target` | `{ "type": "account", "id": "<booksAccountId>" }` inside the resolved ledger. |
| `actor`, `activeDuty`, `reason`, `occurredAt` | Trusted server actor, verified active duty, explicit non-empty reason, and UTC occurrence timestamp. |
| `before`, `after` | Complete 4-field normalized snapshots (`isControlAccount`, `ownerModuleKey`, `ownerModuleGuid`, `allowManualOverride`). When `after.isControlAccount` is `true`, `after.ownerModuleKey` is required and `after.ownerModuleGuid` stays nullable per ADR-0006. |
| `roleId` and assignment fields | Must be absent. Presence fails closed as a target-kind violation. |
| `payloadHash` | 64-character lowercase SHA-256 over the canonical JSON envelope excluding `payloadHash`. |

### Synthetic `ACCOUNT_CONTROL_CONFIGURATION` example

```json
{
  "schemaVersion": 2,
  "targetKind": "ACCOUNT_CONTROL_CONFIGURATION",
  "eventType": "books.control_account.configured",
  "sourceEventId": "gov_evt_01JXYZ0001",
  "scope": {
    "ledgerRef": "ldg_au_main",
    "entityRef": "ae_0123456789abcdef0123456789abcdef",
    "ownershipAssignmentRef": "own_evt_9",
    "ownershipVersion": 2
  },
  "target": { "type": "account", "id": "2120" },
  "actor": { "id": 1, "username": "admin" },
  "activeDuty": "admin",
  "reason": "Assign entry.pay as operational control owner for PAYG payable account.",
  "occurredAt": "2026-12-28T00:00:00.000Z",
  "requestId": "req_01JXYZ0001",
  "correlationId": "corr_01JXYZ0001",
  "before": {
    "isControlAccount": false,
    "ownerModuleKey": null,
    "ownerModuleGuid": null,
    "allowManualOverride": true
  },
  "after": {
    "isControlAccount": true,
    "ownerModuleKey": "entry.pay",
    "ownerModuleGuid": null,
    "allowManualOverride": false
  },
  "payloadHash": "0000000000000000000000000000000000000000000000000000000000000000"
}
```

## 3. `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` target (`AC-02.2`)

Represents a governed `#611` mutation of a canonical `#608` role assignment persisted in `#610` (`control_account_role_assignments`).

- **Event action:** Uses `books.control_account.role_assigned` so generic `books.control_account.configured` consumers never confuse role assignments with account metadata edits.
- **Required fields:** `roleId` (admitted in `#608`/`#610`), `assignmentRef`, `scopeKey` (mandatory for entity/deed-scoped roles), `before` (`null` or complete `#610` assignment snapshot), and `after` (complete snapshot with `assignmentRef`, `roleId`, `accountId`, `scopeKey`, `ownerModuleKey`, `ownerModuleGuid`, `effectiveFrom`, `effectiveTo`, `status`).
- **Books producer and `#610` registry responsibility:** Resolve `roleId` against `#608` and check canonical owner, account class, contra flag, scope keys, effective dates, and cardinality.
- **ERP receiver responsibility (`src/models/erp/governance-audit-receiver.js`):** Check `schemaVersion: 2`, `targetKind`, `eventType`, admitted `roleId`, `#621` `scope`, actor/duty/reason/occurredAt, canonical `payloadHash`, and receipt idempotency (`erp_governance_audit_receipts`).

## 4. ERP receiver receipts, quarantine, and legacy compatibility (`#604`, `#609`)

- **Trusted store API (`createErpStore()`):** `receiveBooksGovernanceAuditIntent(envelope)` (also exported as `receiveGovernanceAuditEnvelope(envelope)`), `listGovernanceAuditReceipts(limit)`, and `listGovernanceAuditQuarantine(limit)`. Legacy `recordErpAudit()` and `listErpAuditLogs()` remain intact.
- **Atomic persistence and retry after rollback:** `erp_audit_logs` and `erp_governance_audit_receipts` commit inside one `BEGIN IMMEDIATE` transaction. A failure on either insert rolls back both tables completely, allowing a clean retry with the same `sourceEventId`.
- **Idempotent receipts:** Identical `(sourceEventId, payloadHash)` replays return the existing `{ receiptRef, auditLogId }` without duplicating `erp_audit_logs` or changing `occurredAt`.
- **Durable collision quarantine:** Reusing `sourceEventId` with a different `payloadHash` writes an immutable record to `erp_governance_audit_quarantine`, leaves the original receipt and audit row unchanged, and fails closed with `409 GOVERNANCE_AUDIT_HASH_CONFLICT` including `quarantineRef`.
- **Legacy v1 preservation:** Existing untyped `erp_audit_logs` rows stay readable via `listErpAuditLogs()` with zero inferred `targetKind` or `roleId`.

## 5. ERP receiver identity validation and fault matrix (`#607`)

All envelope validation in `src/models/erp/governance-audit-receiver.js` runs before `BEGIN IMMEDIATE`, so rejected envelopes write zero rows to `erp_audit_logs` or `erp_governance_audit_receipts`.

| Invariant | Target kind | Enforcement and error code |
|---|---|---|
| Calendar-valid UTC `occurredAt` | Both | Must match `YYYY-MM-DDTHH:MM:SS(.sss)?Z` and round-trip without calendar overflow (`422 GOVERNANCE_AUDIT_INVALID_TIMESTAMP`). |
| Trusted `#621` `scope` | Both | Requires non-empty `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, and positive integer `ownershipVersion` (`422 GOVERNANCE_AUDIT_INVALID_SCOPE`). |
| Canonical `payloadHash` | Both | Must match SHA-256 over canonical sorted JSON covering `targetKind`, `scope`, identity fields, and snapshots (`422 GOVERNANCE_AUDIT_HASH_MISMATCH`). |
| Generic ADR-0006 owner rules | `ACCOUNT_CONTROL_CONFIGURATION` | Requires canonical `ownerModuleKey` when `isControlAccount` is `true`, permits `ownerModuleGuid: null` or valid UUID, rejects non-null owner fields when `isControlAccount` is `false` (`422 GOVERNANCE_AUDIT_INVALID_SNAPSHOT` / `GOVERNANCE_AUDIT_INVALID_OWNER` / `GOVERNANCE_AUDIT_INVALID_GUID`), and prohibits `roleId` (`422 GOVERNANCE_AUDIT_UNEXPECTED_ROLE_FIELDS`). |
| Role and snapshot consistency | `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` | Requires admitted `#608`/`#610` `roleId` (`GOVERNANCE_AUDIT_UNKNOWN_ROLE`), canonical `ownerModuleKey` (`GOVERNANCE_AUDIT_INVALID_OWNER`), required `scopeKey` (`GOVERNANCE_AUDIT_SCOPE_KEY_REQUIRED`), and exact snapshot alignment with `target.id` (`GOVERNANCE_AUDIT_TARGET_MISMATCH`), `assignmentRef` (`GOVERNANCE_AUDIT_ASSIGNMENT_MISMATCH`), and `scopeKey` (`GOVERNANCE_AUDIT_SCOPE_KEY_MISMATCH`). |
| Cross-target-kind collision and atomic rollback | Both | Reusing `sourceEventId` across target kinds or mutated payloads fails closed with `409 GOVERNANCE_AUDIT_HASH_CONFLICT`. Any persistence fault rolls back both `erp_audit_logs` and `erp_governance_audit_receipts` atomically. |

## 6. Books transactional delivery queue and shared dispatch (`#605`)

- **Books migration v9 (`books_governance_audit_outbox`):** Adds immutable trigger-protected `books_governance_audit_events` and mutable `books_governance_audit_outbox` (with immutable core envelope columns and no-delete protection) in `src/models/ledger/db.js`.
- **Atomic Books intent (`updateAccount()`):** When control-account metadata changes, `src/models/ledger/ledger.js` builds a validated v2 `ACCOUNT_CONTROL_CONFIGURATION` envelope and calls `recordGovernanceAuditIntentInTransaction()` inside the same `runInTransaction` block as `UPDATE accounts`. Any intent persistence failure or misconfigured adapter aborts and rolls back the account mutation.
- **Shared delivery queue (`src/models/ledger/governance-audit-outbox.js`):** `dispatchGovernanceAuditOutbox()` uses `dispatchSharedOutbox()` and `createSqliteOutboxPersistenceAdapter` with `createErpGovernanceAuditDeliveryAdapter()` targeting `erpStore.receiveBooksGovernanceAuditIntent()`.
- **Fenced acknowledgement and recovery:** `erp_receipt_ref` and `erp_audit_log_id` are persisted only inside the lease-fenced `onPosted` callback after valid ERP receipt verification. Transient ERP outages schedule retries with bounded attempts. Both `409 GOVERNANCE_AUDIT_HASH_CONFLICT` and `422` rejections dead-letter immediately. Pending, failed, and dead-letter intents remain inspectable via `listGovernanceAuditOutbox()` and `getGovernanceAuditOutboxSummary()`, and dead-lettered rows can be re-queued via `replayDeadLetterGovernanceAuditIntent()` without mutating immutable payloads.

**Implementation placement caveat (tracked by #1131):** The current Books producer side imports from `src/models/erp/governance-audit-receiver.js` at three call sites: `governance-audit-outbox.js` imports the target-kind constant, error type, hash and validator; `control-account-role-mutations.js` and `ledger.js` import the target-kind constant. This keeps producer and receiver semantics aligned today, but it places the shared v2 contract implementation inside one consumer and makes Books depend on the ERP receiver implementation. The canonical contract registry/shared contract layer must become the owner of the versioned schema, hash rules and reusable validation; Books and ERP must consume it independently. This is an implementation-boundary correction, not a change to the accepted v2 wire format or to the existing receipt/quarantine lifecycle. Until #1131 is implemented, the current source dependency must remain visible and must not be described as an already-centralised registry.

## 7. Governed control-account role assignment mutations (`#611`)

- **Single governed write boundary (`src/models/ledger/control-account-role-mutations.js`):** Exposes `assignRole`, `replaceRoleAssignment`, `deactivateRoleAssignment`, and `inspectRoleAssignments` on `createLedger()`. All writes to `control_account_role_assignments` route through this service with no direct bypass path.
- **Authority and separation of duties:** Every mutation requires an authenticated Admin-Duty actor (`activeDuty: "admin"`), a meaningful reason (at least 8 characters), and `#610` candidate validation. When an affected account has a non-zero posted balance, the caller must supply `confirmNonZeroBalance: true` and an independent `reconciliationAttestation` where `attestedBy` differs from `actor.username` (`403 SOD_SELF_APPROVAL_FORBIDDEN` on self-approval).
- **Immutable effective-dated history and atomic audit:** Replacements mark the prior active row `SUPERSEDED` and deactivations mark it `DEACTIVATED` with `effective_to`, never deleting history. Stale assignment references fail closed with `409 STALE_ASSIGNMENT_VERSION`. Each successful mutation commits a `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` intent atomically via `recordGovernanceAuditIntentInTransaction()`. Any intent insert failure rolls back the role assignment. Rejected attempts stay outside `books_governance_audit_events` and never become successful if security-audit logging fails.
