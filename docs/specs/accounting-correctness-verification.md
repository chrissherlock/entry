# Accounting-Correctness Verification Framework & Release Gate

> **Status:** Active Release Gate (Issue `#59`)
> **Test Suite:** [`test/accounting-correctness-suite.test.js`](../../test/accounting-correctness-suite.test.js) (`npm run test:accounting`)

---

## 1. Purpose

Balanced double-entry journals (`sum(debits) === sum(credits)`) are necessary but **not sufficient** for accounting correctness: a journal can balance while misclassifying a contra-liability, miscalculating GST, or misstating effective-interest amortization.

This framework establishes an independently reviewed golden-fixture and property-invariant test suite that gates releases touching posting rules, tax engines, or operational subledgers.

---

## 2. Mandatory Fixture Metadata

Every accounting-correctness fixture in `FIXTURE_REGISTRY` must declare:
- `id` — unique stable fixture identifier (e.g., `AASB16-LESSEE-SCHEDULE-003`)
- `standard` — authoritative accounting or tax standard (e.g., `AASB 16 / IFRS 16 Leases`, `ATO GST Act 1999`, `AASB 15`)
- `jurisdiction` — ISO country code (`AU`, `US`, etc.)
- `policyVersion` — versioned policy snapshot (`2026.1`)
- `reviewer` — accountable reviewer or review board sign-off

---

## 3. Verified Accounting Domains

1. **Tax Classification & Measurement:** AU 10% GST-inclusive (`1/11th`) and GST-exclusive (`10%`) splits; contra-liability `2210 GST Paid (Clearing)` vs. liability `2200 GST Collected` side classification.
2. **Lease Measurement & Recognition Timing (`AASB 16 / IFRS 16`):** Present value of lease payments, initial ROU asset (`PV + initial direct costs`), effective-interest split (`interest + principal === payment`), and exact amortization of both Lease Liability and ROU Asset to `$0.00` at maturity.
3. **Lifecycle & Controls:** Immutable reversals/voids, partial settlements, and locked-period backdating rejection.
4. **Property Invariants:** Integer-cent conservation (`sumDr === sumCr === grossCents`) with zero floating-point drift across awkward cent amounts.

---

## 4. Release Gate Execution

Run before merging any posting-rule, tax, or subledger change:
```bash
npm run test:accounting
```
