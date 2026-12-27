# Signed Module Identity Context Contract

**Status:** Active `#621` implementation contract.
**Owner:** `#621` — bind signed module identity context to server-verified legal entity and Books ledger.
**Updated:** 2026-12-27.

## 1. Purpose and separation of concerns

An `erp2` HMAC-SHA256 token signs two distinct layers:

1. **Typed tenant and principal identity (`#643`):** `{ tenantErpGuid, principalType, principalId }`.
2. **Canonical accounting scope (`#621`):** `{ version: 1, entityRef, ledgerRef, ownershipAssignmentRef, ownershipVersion }`.

Tenant authentication alone does not prove legal-entity ownership of a Books ledger. Descriptive session hints (`activeEntityId`, `activeLedgerId`, `activeSystemSlug`) exist for UI convenience only. Receivers must never treat descriptive hints, caller headers, body fields, system slugs, ERP GUIDs, or `default` as legal-entity authority.

## 2. Canonical signed scope claims

Every issued `erp2` token carries a unique `jti` (UUIDv4), `iat`, and `exp`. Tokens issued for authoritative accounting operations also carry `audience` (exact target module, never `*`) and `accountingScope`:

| Claim | Source | Validation rule |
|---|---|---|
| `version` | Issuer | Must equal `1`. Unsupported versions fail closed. |
| `entityRef` | `#620` `resolveAuthoritativeLedgerOwner(...)` | Canonical `ae_<32 hex>` accounting-entity reference. Never caller-supplied. |
| `ledgerRef` | Server-authorized active Books ledger | Non-empty canonical Books ledger reference. |
| `ownershipAssignmentRef` | `#620` `ownerEventRef` | Opaque reference to the active system-level ownership event. |
| `ownershipVersion` | `#620` `ownerVersion` | Positive integer matching the current ownership history version. |
| `audience` | Issuer | Exact receiving module identifier. Wildcards are rejected. |
| `jti` | Issuer | Unique UUIDv4 minted per token and rotated on every context switch. |

## 3. Issuer and context-switch rules

- Resolve and authorize the active Books ledger first.
- Call `erpStore.resolveAuthoritativeLedgerOwner({ ledgerId, bookkeepingSystemRef })` from `#620`.
- Reject any caller-supplied `accountingEntityRef` that does not match the server-resolved owner (`403 ACCOUNTING_SCOPE_ENTITY_MISMATCH`).
- Fail closed on missing, conflicting, inactive, expired, future-dated, or cross-system ledger ownership whenever `requireAccountingScope` is set.
- Every context switch or refresh mints a fresh `jti` from a fresh server-side ownership lookup.

## 4. Receiver and Payroll enforcement

Receivers call `sharedIdentity.verifyAccountingScopeToken(token, { expectedTenantErpGuid, expectedAudience, expectedLedgerRef, resolveAuthoritativeLedgerOwner, now })`:

- Check HMAC signature, `tokenVersion === 2`, typed tenant/principal envelope, `jti`, `iat`, `exp`, tenant match, and exact audience match.
- Reject descriptive-only tokens that omit `accountingScope` (`ACCOUNTING_SCOPE_MISSING`).
- Reject missing live ownership resolver (`ACCOUNTING_SCOPE_RESOLVER_UNAVAILABLE`).
- Re-check live `#620` ownership against `entityRef`, `ownershipAssignmentRef`, and `ownershipVersion`. Stale, superseded, revoked, or unassigned state fails closed.
- Payroll posting (`POST /api/v1/calculations/:id/post`) consumes `accountingScope.entityRef` when present and rejects conflicting caller headers or body `entityId` values (`403 PAYROLL_ENTITY_SCOPE_MISMATCH`).

## 5. Exclusions

Currency equality remains owned by `#622` and Books functional currency under ADR-0002. No production ledger assignment, historical backfill, or bulk session revocation is performed by `#621`.
