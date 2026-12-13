# Discovery Readiness Scoring vs. Accounting Cutover Controls

> **Status:** Authoritative Control Specification (Issue `#58`)
> **Implementation:** [`src/models/accounting/cutover-controls.js`](../../src/models/accounting/cutover-controls.js)

---

## 1. Strict Separation of Concerns

1. **Onboarding Readiness Heuristics (`computeOnboardingReadinessHeuristic`):**
   - Recurring obligation capture (`>= 85%`), observation window (`>= 60 days`), and uncategorised transaction ratio (`< 10%`) are **advisory onboarding heuristics only** (`isAdvisoryHeuristicOnly: true`, `grantsCutoverAuthority: false`).
   - A 100% readiness score never validates an opening balance and never overrides cutover controls.

2. **Accounting Cutover Controls (`evaluateCutoverReadiness`):**
   - Every material opening balance must declare `accountCode`, `category`, `amountCents`, `source`, `asOfDate` (matching `cutoverDate`), `verificationStatus` (`VERIFIED` | `PROVISIONAL` | `UNVERIFIED`), and `responsibleUserId`.
   - **Mandatory `VERIFIED` before cutover:** `BANK_CASH`, `TAX_CLEARING`.
   - **Permitted `PROVISIONAL` at cutover:** `LOAN_PRINCIPAL`, `LEASE_LIABILITY`, `FIXED_ASSET_ESTIMATE`, `INVENTORY_COUNT`, `OTHER_BALANCE_SHEET`.
   - Any `UNVERIFIED` balance or `PROVISIONAL` bank/tax balance blocks cutover (`CUTOVER_VERIFICATION_BLOCKED`), even if onboarding readiness is `100%`.

3. **Provisional Lifecycle & Dated Linked Adjustments:**
   - Provisional items remain visibly `PROVISIONAL` in the live book with explicit `downstreamWarnings`.
   - Refining a provisional balance uses `buildProvisionalReconciliationAdjustment()` to generate a **dated, linked adjustment journal** (`mutatesPostedHistory: false`) rather than silently altering historical opening entries.

4. **Audited Override Governance:**
   - Bypassing a cutover blocker requires explicit `books:cutover_override` permission, `actorId`, and a justification reason (`>= 10` characters), emitting `books.cutover.override_approved` audit metadata and downstream warnings.
