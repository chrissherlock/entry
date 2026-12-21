# Novated Leases (`NOVATED_PACKAGING`) User & Migration Guide

## 1. Personal / Household Book (`LESSEE`, `BOOK_OWNER` Mode)
1. Create a vehicle lease contract with `arrangementType: "NOVATED"`.
2. Attach a **Deed of Novation** (`POST /leasing/api/v1/contracts/:id/novated-deed`) linking the employer (`NOVATING_EMPLOYER`), packaging provider (`PACKAGING_PROVIDER`), and editable `residualValueIncGstCents` (may start at `0` at draft time).
3. Add effective-dated **Pay-Cycle Deduction Schedules** (`POST /leasing/api/v1/novated-deeds/:id/schedules`) with weekly/fortnightly/monthly **pre-tax** and **post-tax (ECM)** amounts and FBT method (`ECM_STATUTORY`, `EV_FBT_EXEMPT`, `OPERATING_COST`).
4. Post **Packaging Pool Transactions** (`POST /leasing/api/v1/novated-deeds/:id/pool`) for `DEDUCTION_INFLOW` and running-cost disbursements (`FINANCE_PAYMENT`, `FUEL`, `REGO`, `INSURANCE`, `SERVICING`, `TYRES`, `ADMIN_FEE`), emitting `LEASE_NOVATED_DEDUCTION_POSTED` / `LEASE_PACKAGING_POOL_DISBURSED` to `erp.books`.
5. On job change, execute **Deed Reversion** (`POST /leasing/api/v1/novated-deeds/:id/revert`) — the deed transitions to `REVERTED`, `LEASE_NOVATION_REVERTED` is emitted, and the underlying vehicle lease continues uninterrupted as a direct `LESSEE` finance lease.

## 2. Employer Book (`NOVATING_EMPLOYER`)
Assign HR/Payroll staff the `NOVATED_PACKAGING_ADMIN` role to manage employee Deeds of Novation, coordinate fortnightly deductions with `Entry.Pay`, and execute clean reversions when employees depart without granting access to non-novated commercial equipment leases.


## 3. Canonical multi-vehicle packaging profile ownership

A packaging profile represents one employee/provider packaging account and may own multiple vehicle deeds. Deduction schedules and packaging-pool transactions are profile-level unless a transaction or schedule is explicitly attributed to a deed.

The mid-term **opening packaging-pool balance is profile-level** and must be recorded once for the profile, not repeated on each vehicle deed. Residual savings remains deed-specific because it belongs to an individual vehicle. The profile stores the opening pool amount, its as-of date, and the selected Books pool-liability and Opening Balance Equity account IDs.

When upgrading databases that contain historical deed-level opening pool values, the migration copies only an unambiguous single source value. If multiple deeds contain opening pool values or conflicting account selections, the source rows are preserved and the profile is marked `REVIEW_REQUIRED`; the values are not summed or automatically posted. Resolve these records before any opening-balance journal workflow is run.

Select an active Entry.Lease residual-savings asset account for each deed with a non-zero residual opening balance, and select the profile's Entry.Lease Novated Packaging Pool **liability** account plus Opening Balance Equity account. The canonical workbench's **Post opening balances** action enqueues one profile-scoped Books event. Books validates the account roles and posts the balanced journal. After posting, source amounts and account selections are locked until the **Reverse posted opening** action has successfully reversed the exact original journal; changes can then be recorded and posted as a new opening version.
