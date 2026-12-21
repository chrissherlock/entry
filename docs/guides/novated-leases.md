# Novated Leases (`NOVATED_PACKAGING`) User & Migration Guide

## 1. Personal / Household Book (`LESSEE`, `BOOK_OWNER` Mode)
1. Create a vehicle lease contract with `arrangementType: "NOVATED"`.
2. Attach a **Deed of Novation** (`POST /leasing/api/v1/contracts/:id/novated-deed`) linking the employer (`NOVATING_EMPLOYER`), packaging provider (`PACKAGING_PROVIDER`), and editable `residualValueIncGstCents` (may start at `0` at draft time).
3. Add effective-dated **Pay-Cycle Deduction Schedules** (`POST /leasing/api/v1/novated-deeds/:id/schedules`) with weekly/fortnightly/monthly **pre-tax** and **post-tax (ECM)** amounts and FBT method (`ECM_STATUTORY`, `EV_FBT_EXEMPT`, `OPERATING_COST`).
4. Record **Packaging Pool Transactions** (`POST /leasing/api/v1/novated-deeds/:id/pool`) for `DEDUCTION_INFLOW` and running-cost disbursements (`FINANCE_PAYMENT`, `FUEL`, `REGO`, `INSURANCE`, `SERVICING`, `TYRES`, `ADMIN_FEE`). The producer currently names `LEASE_NOVATED_DEDUCTION_POSTED` / `LEASE_PACKAGING_POOL_DISBURSED`, but those names and Books allowlisting do not establish a fixed Books posting handler or a completed accounting contract; that producer/consumer contract remains with #512.
5. On job change, execute **Deed Reversion** (`POST /leasing/api/v1/novated-deeds/:id/revert`). The deed transitions to `REVERTED`, deed-attributed deduction schedules are ended or cancelled by effective date, and account-level schedules remain intact. Reversion does not assign a successor lessee or accounting classification. Books posting is deferred until a separate event contract defines any employer clearing, GST and successor-accounting consequences.
6. On early termination or write-off, execute **Deed Settlement** (`POST /leasing/api/v1/novated-deeds/:id/settle`) with a stable idempotency key. The service records insurer proceeds, financier contract payout and the reported pool-refund figure as separate settlement facts, closes deed-attributed schedules, and calculates a reconciliation difference. That difference is not a profile-pool movement and does not create a Books outbox event. Record any actual pool cash movement separately, from its own dated source evidence and under the applicable pool/Books event contract.

## 2. Employer Book (`NOVATING_EMPLOYER`)
Assign HR/Payroll staff the `NOVATED_PACKAGING_ADMIN` role to manage employee Deeds of Novation, coordinate fortnightly deductions with `Entry.Pay`, and execute clean reversions when employees depart without granting access to non-novated commercial equipment leases.


## 3. Canonical multi-vehicle packaging profile ownership

A packaging profile represents one employee/provider packaging account and may own multiple vehicle deeds. Deduction schedules and packaging-pool transactions are profile-level unless a transaction or schedule is explicitly attributed to a deed.

The mid-term **opening packaging-pool balance is profile-level** and must be recorded once for the profile, not repeated on each vehicle deed. Residual savings remains deed-specific because it belongs to an individual vehicle. The profile stores the opening pool amount, its as-of date, and the selected Books pool-liability and Opening Balance Equity account IDs.

When upgrading databases that contain historical deed-level opening pool values, the migration copies only an unambiguous single source value. If multiple deeds contain opening pool values or conflicting account selections, the source rows are preserved and the profile is marked `REVIEW_REQUIRED`; the values are not summed or automatically posted. Resolve these records before any opening-balance journal workflow is run.
