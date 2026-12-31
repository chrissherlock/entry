# Technical Guide: Implementing Cross-Module Functionality & Inter-Module Trust

> **Audience:** Developers and AI coding agents building new interactions, hand-offs, or reference lookups between two Entry.ERP modules.  
> **Companion Guide:** [Adding New Module Functionality, Permissions & UI/UX](adding-module-functionality-and-permissions.md) (for single-module features)  
> **Normative References:** [ADR-0008 (Domain Ownership)](../adr/0008-cross-module-domain-ownership-matrix.md) · [ADR-0010 (Transactional Outbox)](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) · [ADR-0031 / ADR-0032 (Cross-Module Security)](../adr/0032-consolidate-cross-module-security-mechanisms.md) · [ADR-0035 (Subrole-First RBAC)](../adr/0035-subrole-first-permission-architecture.md) · [ADR-0036 (Module-Scoped Isolation & Inter-Module Trust)](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md) · [Cross-Module Audit & Provenance Contract](../specs/cross-module-audit-provenance-contract.md)

---

## 1. Architectural Foundation: The Two-Plane Trust Model

Every cross-module interaction in Entry.ERP MUST respect **four non-negotiable invariants**:

1. **Isolated persistence per module:** Each satellite module owns its own SQLite database (`apps/<module>/db.js`). Module A MUST NEVER open, query, or mutate Module B's SQLite tables directly.
2. **Zero cross-module user permission prerequisites (`ADR-0036`):** Every capability in `CAPABILITY_REGISTRY` and every subrole in `SUBROLE_REGISTRY` MUST only depend on prerequisites inside its **own module**. `validatePermissionGraph()` and `validateSubroleRegistry()` fail CI if any cross-module `requires` edge is introduced.
3. **Strict separation of trust planes:**
   - **Human → Module plane:** The initiating module authenticates the human actor strictly against its **own** Resource Subrole (`requireSubrole('<module>:<resource>:<subrole>')`). A user in Module A NEVER needs write or read permissions in Module B to trigger a legitimate Module A workflow.
   - **Module → Module plane:** Module A communicates with Module B over an authenticated, signed inter-module boundary (`X-Entry-Module-Auth` HMAC + `X-Entry-Module-Key` + `X-Module-Guid` + `X-Idempotency-Key`), carrying immutable `#1102` initiating-principal provenance. Module B independently validates the producer signature, contract schema, and its own domain invariants.
4. **Cross-module Separation of Duties (`G_sod`) remains intact:** Decoupling permission prerequisites does not weaken SoD. `G_sod` continues to evaluate conflicting duties held by the same natural person across modules.

```mermaid
flowchart LR
  User["Human Operator<br/>(Module A Subrole Only)"] -->|"1. Human -> Module RBAC<br/>requireSubrole()"| ModA["Module A<br/>(Producer Service + Isolated DB)"]
  ModA -->|"2. Atomic Local Commit<br/>(Domain Row + Outbox + module_audit_events)"| OutA[("Module A Outbox")]
  OutA -->|"3. Signed Inter-Module Transport<br/>X-Entry-Module-Auth + Provenance"| ModB["Module B<br/>(Authenticated Receiver + Isolated DB)"]
  ModB -->|"4. Independent Domain Validation<br/>& Receiver-Owned State"| DBB[("Module B DB<br/>(Receiver Records + Source Links)")]
  ModB -.->|"5. Optional Separate Outbox<br/>(e.g. ASSET_CAPITALIZED)"| Books["Entry.Books<br/>(Financial Authority)"]
```

---

## 2. Choose the Right Integration Pattern

Before writing code, classify the interaction into one of Entry's **three sanctioned patterns**:

| Pattern | When to Use | Transport & Auth | Canonical Implementation Reference |
| :--- | :--- | :--- | :--- |
| **A. Trusted Reference Picker (Read)** | Module A's form/UI needs minimal dropdown options from Module B (tax codes, settlement bank accounts, project codes, stock item codes). | `GET /api/v1/modules/:module/pickers/:pickerKey` authorized solely by Module A's capability against `INTER_MODULE_REFERENCE_PICKERS`. Returns minimal non-sensitive fields only. | [`src/models/auth/reference-pickers.js`](../../src/models/auth/reference-pickers.js) (`#1213`) |
| **B. Operational Module-to-Module Hand-Off (Command/Request)** | A business fact in Module A triggers a receiver-owned workflow in Module B (e.g., Payables approved capital purchase → Assets acquisition request). | Producer transactional outbox + HMAC-signed `POST /<moduleB>/api/v1/<resource>` (`signModuleDispatchHeader` / `verifyModuleDispatchHeader`). Receiver owns accept, reject, capitalize, and reversal state. | [`apps/payables/service.js`](../../apps/payables/service.js) → [`apps/assets/service.js`](../../apps/assets/service.js) (`#1183`) |
| **C. Subledger-to-Books Financial Posting** | A module's committed business event has general-ledger accounting consequences. | `packages/shared-outbox` (`dispatchSharedOutbox` + `attachOutboxProvenance`) → Books `POST /api/v1/ledger-events`. Books owns journal lines, control accounts, and period locks. | [`packages/shared-outbox/index.js`](../../packages/shared-outbox/index.js) → [`src/controllers/ledger-events.js`](../../src/controllers/ledger-events.js) |

> **Never bypass these patterns:** Do not expose an unsigned internal endpoint, do not grant foreign-module user permissions as a workaround, and do not share a SQLite transaction across two module databases.

---

## 3. Step-by-Step Implementation Process

### Step 1 — Define Domain Ownership & Classification

Confirm which module owns which facts ([ADR-0008](../adr/0008-cross-module-domain-ownership-matrix.md)):

- **Producer (Module A):** Owns source business facts, approval status, intent classification (for example, explicit `capitalClassification: 'CAPITAL'`), and its outbound outbox state. It MUST NOT prescribe Module B's internal IDs or Books journal lines.
- **Receiver (Module B):** Owns target entity identity, independent policy validation, acceptance/rejection decisions, reversal/credit handling, and durable source-linkage records.
- **Books (if applicable):** Owns double-entry GL interpretation via Module B's separate Books outbox event — never conflate a Module A → Module B hand-off with a Books posting event.

---

### Step 2 — Register a Versioned Contract & Fail-Closed Validator

**File:** [`src/models/shared/cross-module-contracts.js`](../../src/models/shared/cross-module-contracts.js)

Every Pattern B interaction MUST declare an explicit contract version, supported event types, and a fail-closed validator:

```js
export const MY_PAIR_CONTRACT_VERSION = '1.0';
export const MY_PAIR_EVENT_TYPES = Object.freeze([
  'MODA_SOMETHING_REQUESTED',
  'MODA_SOMETHING_REVERSED',
]);

export function validateMyPairPayload(payload) {
  const errors = [];
  // 1. Validate contractVersion, eventType, sourceSystem, idempotencyKey (>= 6 chars)
  // 2. Validate tenant/accounting scope: entityId, positive integer ledgerId, YYYY-MM-DD effectiveDate
  // 3. Reject caller-supplied trust spoofing fields:
  for (const forbidden of ['trustedProducer', 'verifiedSignature', 'bypassAuth']) {
    if (forbidden in payload) {
      errors.push(`Caller-supplied trust attribute "${forbidden}" is forbidden.`);
    }
  }
  // 4. Validate domain invariants (explicit classification, integer-cent amounts, split sums, etc.)
  // 5. Require initiatingPrincipal.id (#1102 provenance)
  return { valid: errors.length === 0, errors };
}
```

**Money rule:** All monetary amounts MUST use integer cents (`netAmountCents`, `taxCents`) or fixed-point nanounits per [`docs/specs/monetary-precision-model.md`](../specs/monetary-precision-model.md) — never floating-point dollars.

---

### Step 3 — Keep Permissions Strictly Intra-Module (`ADR-0035` & `ADR-0036`)

**Files:** [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js), [`src/models/auth/subrole-registry.js`](../../src/models/auth/subrole-registry.js), [`src/models/auth/reference-pickers.js`](../../src/models/auth/reference-pickers.js)

1. If the new workflow adds actions inside Module A or Module B, register them as intra-module capabilities/subroles following [Adding New Module Functionality, Permissions & UI/UX](adding-module-functionality-and-permissions.md).
2. **Never** add a foreign module's `:lookup`, `:read`, or `:create` capability to `RESOURCES` or `requires`.
3. If Module A's UI needs a new foreign reference dropdown (Pattern A):
   - Add the picker key to `INTER_MODULE_REFERENCE_PICKERS` in `src/models/auth/permission-graph.js`.
   - Register the picker in `TRUSTED_PICKER_KEYS`, `projectMinimalPickerRows()`, and `loadTrustedReferencePicker()` in `src/models/auth/reference-pickers.js`.
   - **Minimal payload rule:** Whitelist only `{ id, code, label, active }` (plus non-sensitive unit/currency/rate metadata). NEVER expose balances, BSB/account numbers, unit costs, margins, TFN/ABN, or any `SENSITIVE_FIELD_GROUPS` field.
   - **Optional-module resilience:** Return `{ items: [], optionalModuleAvailable: false }` if the target module is unconfigured.

---

### Step 4 — Design Durable Outbox & Receiver Persistence

**Files:** `apps/<producer>/db.js`, `apps/<receiver>/db.js`

Because Module A and Module B live in separate SQLite databases, reliability comes from **local atomicity + idempotent delivery**:

1. **Producer outbox table (`apps/<producer>/db.js`):**
   - Include `idempotency_key TEXT NOT NULL UNIQUE`, `event_type`, source record keys, `entity_id`, `ledger_id`, `payload_json`, `status CHECK (status IN ('pending', 'acknowledged', 'rejected', 'failed', 'reversed'))`, `attempts`, `last_error`, receiver acknowledgement ID(s), and `acknowledged_at`.
2. **Receiver intake & source-link tables (`apps/<receiver>/db.js`):**
   - Create a receiver-owned request/inbox table with `idempotency_key TEXT NOT NULL UNIQUE`, `source_system`, source record/line IDs, `payload_json`, `initiating_provenance_json`, receiver-owned `status` (e.g. `PENDING_REVIEW`, `ACCEPTED`/`CAPITALIZED`, `REJECTED`, `REVERSED`), and `rejection_reason`.
   - When 1 source line can map to $N$ target records OR $N$ source lines can map to 1 target record (e.g., `SPLIT_ASSETS` and `APPEND_TO_ASSET` in `#1183`), add a dedicated **source-link join table** (`<receiver>_source_links`) rather than overloading a single foreign-key column.

---

### Step 5 — Implement Producer Enqueue, Provenance & Signed Dispatch

**File:** `apps/<producer>/service.js`

1. **Enqueue atomically inside `withTransaction(db, () => { ... })`:**
   - Verify source preconditions (e.g., source document is `APPROVED`, partial amount `> 0` and `<= sourceTotal`).
   - Derive authenticated actor provenance via `deriveAuthenticatedActorContext({ user: actor }, { moduleKey: 'entry.<producer>', allowSystem: true })` (`src/models/shared/module-audit-adapter.js`). Never trust caller-supplied `req.body.actorId` or `x-actor-id`.
   - Validate payload with your Step 2 validator before writing.
   - Check `idempotency_key` first — if already enqueued, return `{ deduplicated: true, ... }`.
   - Insert outbox row AND call `recordModuleAuditEvent(db, ...)` inside the **same transaction** so a rollback reverts both cleanly.
2. **Dispatch over signed inter-module transport:**
   - Sign every outgoing request using `signModuleDispatchHeader()` from `packages/shared-config/index.js`:
     ```js
     const sig = signModuleDispatchHeader({
       moduleKey: 'entry.books.ap',
       moduleGuid: String(moduleGuid || ''),
       idempotencyKey: row.idempotency_key,
     });
     const signedHeaders = {
       ...authHeaders,
       'Content-Type': 'application/json',
       'X-Entry-Module-Key': 'entry.books.ap',
       'X-Module-Guid': String(moduleGuid || ''),
       'X-Idempotency-Key': row.idempotency_key,
       'X-Entry-Module-Auth': sig,
     };
     ```
   - Classify responses cleanly:
     - `2xx` → mark `acknowledged` (or `reversed`), store receiver IDs, and call `recordIntegrationLifecycleEvent(db, { lifecycleStage: 'acknowledged', ... })`.
     - `4xx` → mark `rejected` (permanent business/validation rejection — do not blindly retry) and store `last_error`.
     - `5xx` / network error → mark `failed` and increment `attempts` so subsequent dispatch/recovery retries safely using the **same `idempotency_key`**.
   - Accept an optional `sendTo<Receiver>` adapter parameter alongside `fetchImpl` so unit/integration tests can exercise full HMAC signing and failure injection without requiring external network access.

---

### Step 6 — Implement the Fail-Closed Authenticated Receiver

**Files:** `apps/<receiver>/app.js`, `apps/<receiver>/service.js`

1. **Verify producer HMAC at the HTTP boundary (`apps/<receiver>/app.js`):**
   ```js
   const verified = verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
     moduleKey: String(req.headers['x-entry-module-key'] || payload.sourceSystem || ''),
     moduleGuid: String(req.headers['x-module-guid'] || ''),
     idempotencyKey: String(req.headers['x-idempotency-key'] || payload.idempotencyKey || ''),
   });
   const result = getContext(req).service.receiveRequest(payload, {
     trustedProducer: verified,
     actor: req.user,
   });
   res.status(result.idempotentReplay ? 200 : 201).json(result);
   ```
2. **Fail closed inside the service (`apps/<receiver>/service.js`):**
   - Default `{ trustedProducer = false }` and immediately throw `403 UNTRUSTED_<DOMAIN>_PRODUCER` if `trustedProducer !== true`.
   - Re-run the Step 2 contract validator on the receiver side (never assume the producer validated).
   - **Idempotent replay:** If `idempotency_key` already exists, return `{ idempotentReplay: true, request }` without creating duplicate rows or side effects.
   - **Receiver-owned lifecycle:** Keep acceptance/capitalisation, rejection (with mandatory `reason`), and reversal/credit handling as explicit receiver-owned transitions, each recording a `recordModuleAuditEvent(db, ...)` inside `withTransaction`.
   - **Downstream Books linkage:** When the receiver emits its own Books outbox event (e.g., `ASSET_CAPITALIZED`), embed the upstream `sourceSystem`, `sourceInvoiceId`, `sourceInvoiceLineId`, and `acquisitionRequestId` in `payload_json` and call `attachOutboxProvenance()` so auditors can trace from Books journal → Receiver → Producer.

---

### Step 7 — Wire Audit Trail & Cross-Store Lineage (`#1103` & `#1128`)

**Files:** [`src/models/shared/module-audit-adapter.js`](../../src/models/shared/module-audit-adapter.js), [`src/models/shared/cross-module-audit-contract.js`](../../src/models/shared/cross-module-audit-contract.js)

1. Both modules MUST mount `createModuleMutationAuditMiddleware` on `/api/v1` (enforced by `validateModuleAuditConformance()`).
2. Always preserve distinct identity fields:
   - `initiatingPrincipal`: the human or system that started the original business action.
   - `technicalProducer`: the producing module key (e.g. `entry.books.ap`).
   - `dispatcherActorId`: the background worker or operator who dispatched/replayed/recovered the event.
   - `postingAuthority`: the receiving authority (e.g. `entry.assets.capital_purchase_receiver`).
3. Ensure `idempotency_key` and `source_event_ref` match across producer outbox, receiver intake, and `module_audit_events` so `createCrossStoreAuditTraverser()` can reconstruct the full SHA-256 hash-chained lineage without relying on diagnostic trace IDs.

---

### Step 8 — Respect Module & Package Boundaries

Verify zero boundary violations:
- `packages/*` MUST NEVER import from `src/*` or `apps/*`.
- `apps/<moduleA>/*` MUST NEVER import `apps/<moduleB>/db.js` or `apps/<moduleB>/service.js` in production code.
- Use `packages/shared-runtime` (`withTransaction`, `utcNowIso`, money helpers) and `packages/shared-config` (`signModuleDispatchHeader`, `verifyModuleDispatchHeader`, `resolveTrustedErpBooksBaseUrl`).
- Run `node --test test/unit/shared/satellite-module-boundaries.test.js` to verify.

---

### Step 9 — Write Required Conformance & Integration Tests

Place cross-module tests under `test/integration/cross-module/<pair>-<feature>.test.js` (already mapped in `scripts/ci-test-groups.mjs` under `Cross-Cutting: Integration & Contracts`). Every cross-module test suite MUST prove:

1. **Contract validation:** Valid payloads pass; non-qualifying classifications, malformed amounts, mismatched split sums, and trust-spoofing attributes fail closed (`400`).
2. **Producer auth denial:** Unsigned, tampered, or `trustedProducer: false` calls to the receiver fail closed (`403`).
3. **End-to-end happy path:** Producer workflow → signed dispatch → receiver acknowledgement → receiver completion → downstream Books outbox linkage (if applicable).
4. **Idempotent replay:** Delivering the same `idempotencyKey` twice returns `idempotentReplay: true` with zero duplicate records or duplicate outbox events.
5. **Failure & recovery:** Simulated transient `503`/network failure marks outbox `failed` and increments `attempts`; subsequent dispatch succeeds cleanly.
6. **Rejection & reversal:** Receiver rejection (`4xx` or explicit reject transition) and producer credit/reversal events transition state without deleting historical records.
7. **CI classification:** Run `node --test test/unit/scripts/ci-test-groups.test.js` to verify the new test file is partitioned into a CI shard.

---

### Step 10 — Reconcile Canonical Documentation & Run Verification Gates

Update all affected canonical records before pushing:
1. Both module specifications (`docs/specs/modules/entry-<producer>.md` and `docs/specs/modules/entry-<receiver>.md`).
2. [`docs/specs/cross-module-contract-conformance.md`](../specs/cross-module-contract-conformance.md) (contract version, ownership, and test path).
3. [`docs/specs/cross-module-interaction-catalogue.md`](../specs/cross-module-interaction-catalogue.md) (upgrade the module-pair classification only after tests and CI pass).
4. Run all local gates:
   ```bash
   npm run lint
   npm run lint:ai-directives
   npm run lint:ui-dsl
   node --test test/unit/auth/permission-graph.test.js \
     test/unit/auth/subrole-registry.test.js \
     test/contracts/audit/module-audit-conformance.test.js \
     test/unit/shared/satellite-module-boundaries.test.js \
     test/unit/scripts/ci-test-groups.test.js \
     test/integration/cross-module/<your-test>.test.js
   ```

---

## 4. Working Reference Implementations

- **Pattern A (Trusted Reference Pickers — `#1213`):** [`src/models/auth/reference-pickers.js`](../../src/models/auth/reference-pickers.js) + `GET /api/v1/modules/:module/pickers/:pickerKey` in [`src/app.js`](../../src/app.js) + [`test/unit/auth/inter-module-trust-pickers.test.js`](../../test/unit/auth/inter-module-trust-pickers.test.js).
- **Pattern B (Payables → Assets Capital Purchase Hand-Off — `#1183`):** [`src/models/shared/cross-module-contracts.js`](../../src/models/shared/cross-module-contracts.js) + [`apps/payables/service.js`](../../apps/payables/service.js) + [`apps/assets/service.js`](../../apps/assets/service.js) + [`test/integration/cross-module/payables-assets-capital-purchase.test.js`](../../test/integration/cross-module/payables-assets-capital-purchase.test.js).
- **Pattern C (Subledger → Books Ledger Events — `#1102` / `#1103`):** [`packages/shared-outbox/index.js`](../../packages/shared-outbox/index.js) + [`src/controllers/ledger-events.js`](../../src/controllers/ledger-events.js) + [`test/contracts/audit/cross-module-audit-contract.test.js`](../../test/contracts/audit/cross-module-audit-contract.test.js).
