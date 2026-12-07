# `erp.leasing` — Operations, Servicing & Compliance Runbook

## 1. Compliance & 30-Day Insurance Suspense Alerts
- Record UCC-1, Australian PPSR, Physical Damage Insurance, Public Liability Insurance, Landlord Waivers, Acceptance Certificates, and Deeds of Novation via `POST /leasing/api/v1/contracts/:id/compliance-docs`.
- Query `GET /leasing/api/v1/compliance/expiring?withinDays=30` to surface upcoming expirations for renewal follow-up.

## 2. Delinquency Aging & Non-Accrual
- Track billed payment lines via `POST /leasing/api/v1/contracts/:id/payment-lines`.
- Run `GET /leasing/api/v1/collections/aging` to classify unpaid lines into `0-30`, `31-60`, `61-90`, `90+` (flagged for non-accrual), and `180+` (write-down review).

## 3. Securitization Pools
- Register Term, Conduit, or Forward-Funded SPC pools via `POST /leasing/api/v1/securitization/pools` with cutoff dates and subordination percentages.

## 4. Tutorial Walkthroughs
- **Mazo (Business/Enterprise):** Covers (1) AASB 16 vs ASC 842 setup & RBAC/SoD self-approval block, (2) Lease-vs.-Buy NPV + Master Lease + Acceptance + GL postings, (3) CPI reset comparison & End-of-Term purchase/termination, (4) Employer `NOVATING_EMPLOYER` Deed of Novation & Reversion, and (5) `LEASING_AUDITOR` approval log & 30-day insurance suspense review.
- **Personal Finances (Individual Novated Car Lease):** Covers (1) `BOOK_OWNER` novated car setup with editable `residual_value_inc_gst`, (2) Deed of Novation + pre-tax/post-tax ECM schedule, (3) Packaging pool inflows & running-cost disbursements, and (4) Job-change Deed Reversion & end-of-term buyout/write-off.
