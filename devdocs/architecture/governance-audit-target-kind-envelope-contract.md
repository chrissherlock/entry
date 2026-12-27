# Governance Audit Target-Kind Envelope Contract

- **Status:** Version 2 contract (`AC-02.1` verified for `ACCOUNT_CONTROL_CONFIGURATION`). `AC-02.2` literal assignment fields await `#610` and receiver implementation awaits `#604`/`#607`.
- **Owner:** `#609` — reconcile governance audit envelope for account configuration and role assignments.
- **Parent:** `#603` — implement transactional Books-to-ERP governance audit delivery.
- **Accepted prerequisites:** `#602` (atomic audit-intent protocol), `#621` ([signed context contract](./signed-module-identity-context-contract.md), `ece3164a`), and `#608` ([canonical role catalogue](./canonical-control-account-role-catalogue.md)).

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

## 3. `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` target (`AC-02.2`, awaits `#610`)

Represents a governed `#611` mutation of a canonical `#608` role assignment persisted in `#610`.

- **Books producer and `#610` registry responsibility:** Resolve `roleId` against the `#608` catalogue and check canonical owner, account class, contra flag, scope keys, effective dates, and cardinality. Construct complete before/after assignment snapshots.
- **ERP receiver responsibility (`#604`/`#607`):** Validate `schemaVersion: 2`, `targetKind: "CONTROL_ACCOUNT_ROLE_ASSIGNMENT"`, non-empty `roleId`, `#621` `scope`, actor/duty/reason/occurredAt, canonical `payloadHash`, and structural consistency without claiming to re-query Books tables.
- **Pending completion gates:** Final assignment-ID/version property names await `#610` schema implementation (`AC-02.2`), and receiver implementation/tests await `#604`/`#607` and draft PR `#606` reconciliation (`AC-03` and `AC-04`).
