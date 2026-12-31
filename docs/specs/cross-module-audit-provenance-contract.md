# Cross-Module Audit Trail & Provenance Contract

**Status:** Canonical specification for [#1103](https://github.com/chrissherlock/entry/issues/1103) and [#1102](https://github.com/chrissherlock/entry/issues/1102) (aligned with `ADR-0028`–`ADR-0032` and `docs/specs/cross-module-security-architecture.md`).

## 1. Purpose and Non-Goals

Entry.ERP maintains **one logical, queryable cross-module audit trail** across **separate module-owned authoritative stores**.

- **Goal:** Define one common audit event envelope, canonical event taxonomy, durable cross-store join keys, lossless read-only adapters for every module's authoritative store, integrity verification, retention rules, and tenant-scoped cross-store traversal.
- **Non-goal:** Replacing module-specific operational audit tables with a single physical central database or write path. Module-owned stores remain authoritative for their own domain decisions.
- **Diagnostic traces are not audit joins:** `X-Trace-Id` / `trace-store.js` is optional, bounded, and best-effort observability. Cross-store traversal MUST succeed using durable business identifiers even when tracing is disabled or pruned.

## 2. Canonical Event Taxonomy & Retention

| Category | Description | Minimum Retention |
|---|---|---|
| `financial.posting` | Journal creation, subledger-to-Books event posting, reversal, period close | 7 years (statutory financial record) |
| `operational.mutation` | Module business record creation, amendment, approval, cancellation | 7 years |
| `security.authz` | Authentication, role/permission/SoD changes, capability denials | 7 years |
| `platform.migration` | Catalog Admin change-package promotion, schema/config apply, de-identification | 7 years |
| `governance.audit` | Books→ERP governance audit bridge, policy attestations, compliance exports | 7 years |
| `integration.delivery` | Outbox enqueue, lease claim, delivery acknowledgement, rejection, replay, correction | 7 years |

## 3. Common Audit & Provenance Envelope (`entry.audit.v1`)

Every adapted or newly emitted cross-module audit record projects to the following immutable canonical shape:

- `contractVersion`: `1`
- `auditRecordId`: globally unique typed ref (`<store>:<localId>`)
- `moduleKey`: canonical module ID (`entry.books`, `entry.books.ar`, `entry.books.ap`, `entry.lease`, `entry.loan`, `entry.treasury`, `entry.assets`, `entry.projects`, `entry.investments`, `entry.stock`, `entry.pay`, `entry.tax`, `entry.catalog`)
- `category`: one of the 6 canonical taxonomy categories above
- `action`: dot-delimited verb (`receivables.receipt.create`, `ledger_event.posted`, `migration.promote`, etc.)
- `outcome`: `'success' | 'rejected' | 'failed' | 'pending'`
- `occurredAt`: ISO-8601 UTC timestamp of the originating action
- `tenantScope`: `{ entityId, ledgerId }`
- `identities`:
  - `initiatingPrincipal`: `{ id, type, label, initiatedAt }` (`human`, `catalog_admin`, `integration`, `service_account`, `platform_service`, `system`)
  - `technicalProducer`: canonical module key or `null`
  - `dispatcherActorId`: immediate request/worker actor or `null`
  - `postingAuthority`: internal authority mechanism or `null`
- `links` (durable cross-store join keys):
  - `sourceActionRef`, `sourceRecordRef`, `sourceAuditRef`, `sourceEventRef`, `parentEventRef`, `idempotencyKey`, `booksEventId`, `booksJournalEntryId`, `promotionCorrelationId`
- `integrity`: `{ algorithm: 'sha256', digest, previousDigest }`

## 4. Authoritative Module Audit Store Inventory (All 12 Modules + Catalog)

| Module | Authoritative Local Store(s) | Durable Join Key(s) | Bridge Strategy |
|---|---|---|---|
| `entry.books` | `audit_logs`, `audit_log_entries`, `ledger_events_inbox`, `ledger_events_rejections`, `books_governance_audit_events` | `journal_entry_id`, `idempotency_key`, `source_event_ref`, `source_audit_ref`, `promotionCorrelationId` | Read-only lossless adapter |
| `entry.catalog` | `catalog_audit_events`, `promotion_history` | `promotionCorrelationId`, `package_id`, `request_id` | Read-only lossless adapter |
| `entry.books.ar` | `ar_operational_audit`, `ar_events_outbox` | `outbox_id`, `idempotency_key`, `ledger_event_id`, `journal_entry_id` | Read-only lossless adapter |
| `entry.books.ap` | `payables_payment_batch_events`, `payables_events_outbox` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.lease` | `outbox_events`, leasing approval/decision tables | `idempotency_key`, `corrects_event_id`, `ledger_event_id`, `journal_entry_id` | Read-only lossless adapter |
| `entry.loan` | `loan_statement_audits`, `loan_events_outbox` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.treasury` | `treasury_events_outbox`, `treasury_remittance_outbox`, match/replay tables | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.assets` | `asset_events_outbox` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.projects` | `project_events_outbox` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.investments` | `investment_events_outbox` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.stock` | `stock_outbox`, core `audit_logs` | `idempotency_key`, `ledger_event_id`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.pay` | `payroll_runs`, `payroll_posting_operations`, `payroll_acknowledgement_outbox` | `idempotency_key`, `journal_entry_id`, `initiating_provenance_json` | Read-only lossless adapter |
| `entry.tax` | `tax_period_status_audit`, GST/FBT assessment records | `period_id`, `ledger_id` | Read-only lossless adapter |

## 5. Cross-Store Traversal & Integrity Rules

1. Traversal begins from any durable anchor (`journalEntryId`, `booksEventId`, `idempotencyKey`, `sourceEventRef`, `sourceAuditRef`, or `promotionCorrelationId`) and gathers all matching records across registered authoritative stores.
2. Every adapted record is deterministically digested (`sha256`) and validated via `verifyAuditChainIntegrity()`. Tampering with any identity, link, or payload field invalidates the digest.
3. Access control: cross-store traversal requires tenant/ledger scoping (`ledgerId` / `entityId`) and must never expose records belonging to another tenant or ledger.
4. Implementation reference: `src/models/shared/cross-module-audit-contract.js`, `src/models/shared/module-audit-adapter.js`, `test/contracts/audit/cross-module-audit-contract.test.js`, and `test/contracts/audit/module-audit-conformance.test.js`.

## 6. 12-Module Adoption, Atomicity & CI Conformance Gate (`#1128`)

All 12 business modules (`entry.books`, `entry.books.ar`, `entry.books.ap`, `entry.treasury`, `entry.stock`, `entry.pay`, `entry.assets`, `entry.lease`, `entry.loan`, `entry.tax`, `entry.projects`, `entry.investments`) are registered in `MODULE_AUDIT_COVERAGE_MANIFEST` (`src/models/shared/module-audit-adapter.js`):

- **Durable module-local audit store:** Every satellite module mounts `createModuleMutationAuditMiddleware` on `/api/v1` and persists hash-chained `module_audit_events` rows inside its own SQLite database (bridging to tenant `resolveAudit` where available).
- **Authenticated actor attribution:** `deriveAuthenticatedActorContext()` derives `initiatingPrincipal` strictly from server-authenticated `req.user`, rejects missing actor provenance (`401 MISSING_ACTOR_PROVENANCE`) and spoofed header/body claims (`403 FORGED_ACTOR_PROVENANCE`), and records autonomous system/scheduled runs as `system:<moduleKey>` without inventing human initiators.
- **Transactional atomicity & async lifecycle:** `recordModuleAuditEvent()` commits inside the module's local SQLite transaction (rollback reverts both business state and audit evidence) and deduplicates replays via `idempotency_key`; `recordIntegrationLifecycleEvent()` captures outbox attempts, rejections, retries, replays, and operator recovery (preserving original `initiatingPrincipal` alongside `dispatcherActorId`).
- **Enforceable CI gate:** `validateModuleAuditConformance()` (`test/contracts/audit/module-audit-conformance.test.js`) fails CI if any of the 12 business modules is missing from the manifest or lacks mounted audit wiring.

## Governance & SoD Mode Attribution (`#1217`)

Every audit entry across `audit_logs`, `module_audit_events` (all 12 ERP modules), and Core `audit_log_entries` MUST durably record the active organisation governance mode (`governance_mode`) and derived Separation of Duties posture (`sod_mode`) at the exact moment the entry was written, using `resolveGovernanceAndSodState()` in `src/models/shared/cross-module-audit-contract.js`:

| `governance_mode` | `sod_mode` | Meaning |
|---|---|---|
| `SINGLE_OWNER` | `SOLO_ADVISORY` | Solo operator; direct posting permitted with residual-risk advisories. |
| `TWO_PARTY_FOUR_EYES` | `FOUR_EYES` | 2-person organisation; self-approval blocked via Four-Eyes rules. |
| `DUAL_DUTY_MAKER_CHECKER` | `STRICT_MAKER_CHECKER` | Strict static Maker / Checker / Releaser separation across distinct users. |
| `SOD_DISABLED` | `DISABLED_OVERRIDE` | Deliberate administrator override turning off SoD enforcement (highlighted in Tenant Diagnostics). |
| `UNKNOWN` | `UNKNOWN` | Legacy pre-migration row or unattached standalone test context. |

- **Tamper-Evident Hash Binding:** `governance_mode` and `sod_mode` are cryptographically included in the SHA-256 hash chain for `audit_logs` (`computeAuditRowHash`), `module_audit_events` (`computeAuditRecordIntegrityHash`), and `audit_log_entries` (`createCoreAuditService`), so out-of-band attempts to disguise an `SOD_DISABLED` entry as `DUAL_DUTY_MAKER_CHECKER` fail chain verification immediately.
- **Verification:** `test/contracts/audit/audit-governance-mode-attribution.test.js` verifies canonical mapping, automatic resolution across all 3 stores, and out-of-band tamper detection.

## Paired SoD Violation Audit Records (`#1218`)

Whenever an action violates a static or dynamic Separation of Duties (SoD) rule, Entry MUST atomically emit a **paired SoD violation audit record** (`sod.violation.allowed` or `sod.violation.blocked`) linked durably via `pairedAuditRef` / `paired_audit_id` to the primary action's audit record inside the same SQLite transaction.

### Canonical Allowance-Reason Taxonomy (`SOD_VIOLATION_ALLOWANCE_REASONS`)

| `allowanceReason` | Legitimate? | Meaning |
|---|---|---|
| `LEGITIMATE_SINGLE_OWNER` | Yes | Genuine sole operator running in `SINGLE_OWNER` (Solo) mode (residual-risk advisory). |
| `LEGITIMATE_COMPENSATING_CONTROL` | Yes | Permitted under `TWO_PARTY_FOUR_EYES` or documented compensating control (`compensatingControlRef`). |
| `LEGITIMATE_APPROVED_WAIVER` | Yes | Permitted under an approved director/governance waiver (`waiverRef`). |
| `LEGITIMATE_BREAK_GLASS_OVERRIDE` | Yes | Audited break-glass override with recorded justification (`breakGlassRef`). |
| `DELIBERATE_SOD_DISABLED` | **No** | Allowed only because an administrator deliberately turned off SoD enforcement (`SOD_DISABLED`). |
| `DENIED_FAIL_CLOSED` | No (Blocked) | Blocked fail-closed by strict Maker / Checker or non-waivable SoD enforcement. |

- **Atomicity & Hash-Chain Binding:** `recordWithPairedSodViolation()` (`audit_logs`) and `recordModuleActionWithSodViolation()` (`module_audit_events`) wrap both writes in a single SQLite `SAVEPOINT` and cryptographically bind `conflictRuleId`, `conflictingDuties`, `pairedAuditRef`, `allowanceReason`, and `explanation` into the SHA-256 hash chain.
- **Verification:** `test/contracts/audit/paired-sod-violation-audit.test.js` verifies fail-closed schema validation, atomic rollback, SHA-256 tamper detection, and Auditor Export `sodViolations` reporting.
