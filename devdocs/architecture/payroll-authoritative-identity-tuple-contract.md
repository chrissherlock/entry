# Payroll Authoritative Identity Tuple Contract

- **Status:** Active integration contract (`AC-01`, `AC-02`, `AC-03`, `AC-04`, and `AC-05.1`–`AC-05.2` verified). Ready for `#615` final acceptance (`AC-05.3`).
- **Owner:** `#617` — define authoritative Payroll ledger, legal-entity, and currency identity.
- **Parent:** `#615` — build durable Payroll obligation register and settlement evidence.
- **Accepted child deliverables:** `#620` (legal-entity registry and Books-ledger ownership), `#621` (signed `erp2` module identity context), `#622` (Books-to-Payroll functional-currency enforcement), and `#1014` (Books/Core functional-currency inheritance).
- **Related architecture:** [ADR-0002](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md), [Legal-Entity Administration](./legal-entity-administration.md), [Signed Context](./signed-module-identity-context-contract.md), [Functional Currency](./payroll-functional-currency-contract.md), [Obligation Provenance](./payroll-obligation-journal-line-provenance-contract.md), and [Settlement Lifecycle](./payroll-obligation-settlement-lifecycle-contract.md).

## 1. Purpose

Define the authoritative, immutable posting identity tuple for Payroll calculations, postings, obligations, acknowledgements, reconciliation, reversals, and settlement evidence. Every field in the tuple comes from trusted server authority. Caller headers, body fields, system slugs, ERP GUIDs, `default`, and migration defaults are never authority.

## 2. Canonical Payroll identity tuple

Every new Payroll posting and downstream obligation or settlement record binds to one immutable tuple:

| Field | Authority | Contract source | Validation rule |
|---|---|---|---|
| `tenantErpGuid` | Catalog `systems.erp_guid` (or bootstrapped single-DB `erp_metadata.erp_guid`) | `#642` / `#643` | Immutable UUIDv4 from verified server authentication context. |
| `principalType`, `principalId` | Verified server authentication context | `#638` / `#643` | Typed principal (`human`, `integration`, or governed service principal). Never a caller header. |
| `ledgerRef` | Server-authorized active Books ledger (`ledger.resolveLedger`) | `#620` / `#622` | Non-empty active Books ledger reference owned by the current Bookkeeping System. |
| `entityRef` | `#620` `resolveAuthoritativeLedgerOwner(...)` | `#620` / `#621` | Canonical `ae_<32 hex>` accounting-entity reference assigned to the Bookkeeping System. |
| `ownershipAssignmentRef` | `#620` `ownerEventRef` | `#620` / `#621` | Opaque reference to the active system-level ownership event. |
| `ownershipVersion` | `#620` `ownerVersion` | `#620` / `#621` | Positive integer matching the current active ownership version. |
| `currency` | Books `ledgers.currency` (locked to `books.base_currency` at first ledger) | `#1014` / `#622` | Uppercase three-letter ISO functional currency with `currency_verified = 1`. No separate currency version is needed because `#1014` locks ledger currency at creation. |

## 3. Authority and fail-closed boundaries

### 3.1 Legal-entity and ledger ownership (`AC-02`)

- **Resolver boundary (`#620`):** `resolveAuthoritativeLedgerOwner({ ledgerId, bookkeepingSystemRef })` resolves the single active accounting-entity owner for the Bookkeeping System. All Books ledgers in one Bookkeeping System share that owner under ADR-0002.
- **Payroll entity resolution (`#621`):** Payroll posting routes consume the verified `accountingScope.entityRef` and reject conflicting caller headers or body `entityId` values (`403 PAYROLL_ENTITY_SCOPE_MISMATCH`).
- **Fail-closed matrix:** Missing owners, conflicting owners, and inactive or archived entities fail closed. Expired ownership, future-dated ownership, cross-system ledger access, and stale versions also fail closed before posting.

### 3.2 Signed module identity context (`AC-03`)

- **Issuer (`#621`):** `GET/POST /api/v1/identity/context` resolves `#620` ownership on the server and signs an `erp2` HMAC-SHA256 token. The token contains a unique `jti`, exact `audience`, and `accountingScope` (`version: 1`, `entityRef`, `ledgerRef`, `ownershipAssignmentRef`, `ownershipVersion`). Context switches mint a fresh `jti`.
- **Receiver (`#621`):** Receivers call `verifyAccountingScopeToken(...)` with the expected tenant, exact audience, expected ledger, and live `#620` resolver. Forged signatures, wrong tenant or principal, wrong audience, wildcard audience, missing `accountingScope`, expired tokens, missing live resolver, and stale ownership versions fail closed.

### 3.3 Functional-currency equality and immutable provenance (`AC-04`)

- **Calculation and posting (`#622`):** Calculation batches inherit or validate against `ledger.resolveLedger(ledgerId).currency` and record `currency` with `currency_verified = 1`. Posting and retry re-resolve the active ledger and reject missing, invalid, stale, or mismatched currency before creating a posting intent or sending a Books command.
- **Immutability and no FX (`#622`):** `payroll_runs.currency` and `currency_verified` are immutable after insert (enforced by SQLite triggers). No implicit FX conversion, netting, or currency relabelling is permitted.
- **Downstream settlement and reversal guard:** Acknowledgements, reversals, and `#619` settlement consumers call `assertPayrollSettlementCurrencyMatch(...)` to require exact verified currency equality.

## 4. Legacy disposition and no-auto-backfill policy (`AC-05.1`)

- **Legacy entity scope (`#626` / `#620`):** Historical runs, postings, outbound event rows, and signed events with `default`, tenant GUIDs, system slugs, or missing entity scope remain unreconciled. No automatic backfill or historical rewrite is permitted.
- **Legacy currency (`#622`):** Pre-existing `payroll_calculation_batches` with unverified `AUD` retain `currency_verified = 0` and `payroll_runs.currency` stays `NULL` (`UNKNOWN`). Legacy unverified batches cannot be posted or promoted. Source-to-satellite migration preserves currency only when verified provenance columns exist.
- **Reconciliation treatment:** Runs with unknown or mismatched currency are excluded from same-currency totals and force `REVIEW_REQUIRED` with explicit counts.

## 5. Producer, receiver, reconciliation, and recovery matrix (`AC-05.2`)

| Boundary | Required tuple checks | Owning consumer |
|---|---|---|
| Calculation batch creation | Resolve active Books ledger and functional currency; reject mismatch or missing currency; snapshot `ledger_id`, `currency`, `currency_verified = 1`. | Payroll (`#622`) |
| Identity context issuance | Resolve active ledger and `#620` owner; sign `erp2` token with `jti`, exact `audience`, and `accountingScope`; reject caller entity mismatch. | ERP Host (`#621`) |
| Payroll posting & retry | Verify `accountingScope` and live `#620` ownership; re-resolve Books ledger currency; reject stale/mismatched entity, ledger, or currency before Books command. | Payroll (`#621`, `#622`) |
| Role-level obligation persistence | Persist immutable `ledgerRef`, `entityRef`, `ownershipAssignmentRef`, `ownershipVersion`, and verified `currency` alongside committed Books journal-line IDs. | Payroll Obligations (`#618`) |
| Acknowledgements & settlement / reversal | Require exact verified currency and immutable tuple equality via `assertPayrollSettlementCurrencyMatch(...)`; reject cross-ledger, cross-entity, or cross-currency operations. | Payroll / Settlement (`#619`) |
| Control-account reconciliation | Scope strictly to verified active ledger and matching verified currency; exclude unknown or mismatched rows and report `UNAVAILABLE` or `REVIEW_REQUIRED`. | Reconciliation (`#613`, `#615`) |

## 6. Exclusions and deferred boundaries

- Role-level obligation schema and Books journal-line correlation remain owned by `#618`.
- Authoritative payment/remittance evidence and balance-reducing settlement lifecycle remain owned by `#619`.
- Multi-currency FX conversion, production-data inspection, legacy backfill, and historical event rewrites are excluded.
