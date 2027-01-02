# Route Authorisation Matrix (#1137)

Status: verified inventory for all 11 satellite module apps plus Books core controllers.

Canonical decision: every `/api/v1` route has one explicit disposition. Satellite module decisions are enforced by module-owned `apps/<module>/route-authority.js` policy tables through the module router boundary. The policy references canonical Permission DAG capability nodes or explicit exemptions.

Books core routes use their existing action-level `requirePermission` guards and canonical permission-bridge mappings; inbound `POST /api/v1/ledger-events` is a signed producer boundary, `DELETE /journal-entries/:id` is a side-effect-free 405, and platform/IAM/auth/catalog routes are outside the Books business-route matrix.


## PAYABLES

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/suppliers` | `payables:supplier:read` |
| GET | `/api/v1/invoices` | `payables:bill:read` |
| GET | `/api/v1/payment-batches` | `payables:batch:read` |
| GET | `/api/v1/payment-batches/:id/items` | `payables:batch:read` |
| GET | `/api/v1/purchase-orders` | `payables:bill:read` |
| GET | `/api/v1/receipts` | `payables:bill:read` |
| GET | `/api/v1/reconciliation/control-balances` | `payables:bill:read` |
| POST | `/api/v1/suppliers` | `payables:supplier:manage` |
| POST | `/api/v1/purchase-orders` | `payables:bill:create` |
| POST | `/api/v1/receipts` | `payables:bill:create` |
| POST | `/api/v1/invoices` | `payables:bill:create` |
| POST | `/api/v1/payment-batches` | `payables:batch:draft` |
| POST | `/api/v1/payment-batches/:id/items` | `payables:batch:draft` |
| POST | `/api/v1/payment-batches/:id/submit` | `payables:batch:release` |
| POST | `/api/v1/payment-batches/:id/void` | `payables:batch:release` |
| POST | `/api/v1/payment-batches/:id/approve` | `payables:batch:release` |
| GET | `/api/v1/outbox` | `payables:outbox:read` |
| POST | `/api/v1/outbox/dispatch` | `payables:outbox:release` |
| POST | `/api/v1/invoices/:id/capital-purchase-requests` | `payables:bill:create` |
| POST | `/api/v1/invoices/:id/capital-purchase-requests/reverse` | `payables:bill:edit` |
| GET | `/api/v1/capital-purchase-outbox` | `payables:bill:read` |
| POST | `/api/v1/capital-purchase-outbox/dispatch` | `payables:bill:create` |
| POST | `/api/v1/payment-batches/:id/treasury-handoffs` | `payables:batch:release` |
| GET | `/api/v1/treasury-handoffs` | `payables:bill:read` |
| POST | `/api/v1/treasury-handoffs/dispatch` | `payables:bill:create` |
| POST | `/api/v1/internal/stock-receipt-confirmations` | exemption: `machine-signed` |

## TREASURY

| Method | Route | Disposition |
|---|---|---|
| POST | `/api/v1/payables-handoffs` | `treasury:transfer:create` |
| GET | `/api/v1/accounts` | `treasury:account:read` |
| POST | `/api/v1/accounts` | `treasury:statement:manage` |
| POST | `/api/v1/transactions` | `treasury:transfer:create` |
| POST | `/api/v1/statements/import-csv` | `treasury:statement:manage` |
| GET | `/api/v1/statements/imports` | `treasury:statement:read` |
| GET | `/api/v1/statements/imports/:id/lines` | `treasury:statement:read` |
| POST | `/api/v1/statements/lines/:id/match` | `treasury:statement:manage` |
| POST | `/api/v1/statements/lines/:id/create-transaction` | `treasury:statement:manage` |
| GET | `/api/v1/reconciliations` | `treasury:statement:read` |
| GET | `/api/v1/reconciliations/:id` | `treasury:statement:read` |
| POST | `/api/v1/statements/lines/:id/unmatch` | `treasury:statement:manage` |
| POST | `/api/v1/statements/lines/:id/exclude` | `treasury:statement:manage` |
| POST | `/api/v1/reconciliations/:id/complete` | `treasury:statement:manage` |
| POST | `/api/v1/statements/lines/:id/settle-ar-receipt` | `treasury:statement:manage` |
| GET | `/api/v1/accounts/:id/daily-balances` | `treasury:account:read` |
| POST | `/api/v1/buckets` | `treasury:transfer:create` |
| POST | `/api/v1/payments` | `treasury:transfer:create` |
| POST | `/api/v1/payments/:id/approve` | `treasury:transfer:release` |
| POST | `/api/v1/payments/:id/allocations` | `treasury:transfer:create` |
| POST | `/api/v1/payments/:id/release` | `treasury:transfer:release` |
| POST | `/api/v1/payments/:id/settle-bank-evidence` | `treasury:transfer:release` |
| POST | `/api/v1/remittance-allocations/:allocationId/reverse` | `treasury:transfer:create` |
| POST | `/api/v1/forecast` | `treasury:transfer:create` |
| GET | `/api/v1/outbox` | `treasury:outbox:read` |
| POST | `/api/v1/outbox/dispatch` | `treasury:outbox:release` |
| GET | `/api/v1/remittance-outbox` | `treasury:statement:read` |
| POST | `/api/v1/remittance-outbox/dispatch` | `treasury:transfer:create` |
| POST | `/api/v1/remittance-outbox/:id/replay` | `treasury:transfer:create` |
| GET | `/api/v1/reconciliation/control-balances` | `treasury:statement:read` |

## LEASING

| Method | Route | Disposition |
|---|---|---|
| POST | `/api/v1/employee-vehicle/payroll-deduction-events` | exemption: `machine-signed` |
| POST | `/api/v1/employee-vehicle/provider-remittance-events` | exemption: `machine-signed` |
| GET | `/api/v1/contracts` | `leases:contract:read` |
| POST | `/api/v1/contracts` | `leases:contract:create` |
| GET | `/api/v1/contracts/:id` | `leases:contract:read` |
| PATCH | `/api/v1/contracts/:id` | `leases:contract:create` |
| GET | `/api/v1/contracts/:id/events` | `leases:contract:read` |
| POST | `/api/v1/contracts/:id/assets` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/schedules` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/loss-schedules` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/events` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/events/:outboxId/reverse` | `leases:contract:create` |
| GET | `/api/v1/outbox` | exemption: `delegated-outbox` |
| GET | `/api/v1/outbox/recovery` | exemption: `delegated-outbox` |
| POST | `/api/v1/outbox/:id/replay` | exemption: `delegated-outbox` |
| POST | `/api/v1/outbox/:id/correct` | exemption: `delegated-outbox` |
| POST | `/api/v1/outbox/dispatch` | exemption: `delegated-outbox` |
| POST | `/api/v1/roles` | `leases:contract:create` |
| GET | `/api/v1/approvals` | `leases:contract:read` |
| PATCH | `/api/v1/contracts/:id/metadata` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/credit-reviews` | `leases:contract:approve` |
| POST | `/api/v1/credit-reviews/:id/approve` | `leases:contract:approve` |
| POST | `/api/v1/contracts/:id/audit-review` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/classify` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/cpi-reset` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/compliance-docs` | `leases:contract:create` |
| GET | `/api/v1/compliance/expiring` | `leases:contract:read` |
| POST | `/api/v1/contracts/:id/payment-lines` | `leases:contract:create` |
| GET | `/api/v1/collections/aging` | `leases:contract:read` |
| POST | `/api/v1/securitization/pools` | `leases:contract:create` |
| GET | `/api/v1/ato-residual-estimate` | `leases:contract:read` |
| GET | `/api/v1/novated-packaging-profiles` | `leases:contract:read` |
| POST | `/api/v1/novated-packaging-profiles` | `leases:contract:create` |
| GET | `/api/v1/novated-packaging-profiles/:id` | `leases:contract:read` |
| PATCH | `/api/v1/novated-packaging-profiles/:id` | `leases:contract:create` |
| GET | `/api/v1/novated-packaging-profiles/:id/opening-balance` | `leases:contract:read` |
| POST | `/api/v1/novated-packaging-profiles/:id/opening-balance` | `leases:contract:create` |
| POST | `/api/v1/novated-packaging-profiles/:id/opening-balance/reverse` | `leases:contract:create` |
| GET | `/api/v1/novated-packaging-profiles/:id/schedules` | `leases:contract:read` |
| POST | `/api/v1/novated-packaging-profiles/:id/schedules` | `leases:contract:create` |
| PATCH | `/api/v1/novated-packaging-profiles/:id/schedules/:scheduleId` | `leases:contract:create` |
| DELETE | `/api/v1/novated-packaging-profiles/:id/schedules/:scheduleId` | `leases:contract:create` |
| GET | `/api/v1/novated-packaging-profiles/:id/pool` | `leases:contract:read` |
| POST | `/api/v1/novated-packaging-profiles/:id/pool` | `leases:contract:create` |
| POST | `/api/v1/novated-packaging-profiles/:id/pool/:transactionId/reverse` | `leases:contract:create` |
| GET | `/api/v1/novated-packaging-profiles/:id/tax-report` | `leases:contract:read` |
| GET | `/api/v1/novated-packaging-profiles/:id/reconcile` | `leases:contract:read` |
| POST | `/api/v1/contracts/:id/novated-deed` | `leases:contract:create` |
| POST | `/api/v1/novated-packaging-profiles/:id/deeds` | `leases:contract:create` |
| GET | `/api/v1/novated-deeds/:id/employee-vehicle-agreement` | `leases:contract:read` |
| GET | `/api/v1/employee-vehicle-agreements/:agreementId/payroll-deduction-events` | exemption: `machine-signed` |
| GET | `/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-events` | exemption: `machine-signed` |
| GET | `/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-reversal-events` | `leases:contract:read` |
| POST | `/api/v1/employee-vehicle-agreements/:agreementId/accounting-assessments` | `leases:contract:create` |
| POST | `/api/v1/employee-vehicle-agreements/:agreementId/successions` | `leases:contract:create` |
| POST | `/api/v1/employee-vehicle-agreement-successions/:id/decision` | `leases:contract:approve` |
| POST | `/api/v1/employee-vehicle-accounting-assessments/:id/decision` | `leases:contract:approve` |
| PATCH | `/api/v1/novated-deeds/:id` | `leases:contract:create` |
| POST | `/api/v1/novated-deeds/:id/schedules` | `leases:contract:create` |
| POST | `/api/v1/novated-deeds/:id/pool` | `leases:contract:create` |
| POST | `/api/v1/novated-deeds/:id/reconcile-lifecycle` | `leases:contract:create` |
| POST | `/api/v1/novated-deeds/:id/revert` | `leases:contract:approve` |
| POST | `/api/v1/novated-deeds/:id/settle` | `leases:contract:approve` |
| POST | `/api/v1/analytics/lease-vs-buy` | `leases:contract:create` |
| POST | `/api/v1/analytics/lessor-yield` | `leases:contract:create` |
| POST | `/api/v1/analytics/true-lease-check` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/initial-conditions` | `leases:contract:create` |
| GET | `/api/v1/contracts/:id/initial-conditions` | `leases:contract:read` |
| POST | `/api/v1/reclassifications/run` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/modifications` | `leases:contract:create` |
| POST | `/api/v1/modifications/batch-cpi` | `leases:contract:create` |
| GET | `/api/v1/disclosures/aasb16` | `leases:contract:read` |
| GET | `/api/v1/assets-sync/events` | `leases:contract:read` |
| POST | `/api/v1/subleases` | `leases:contract:create` |
| PATCH | `/api/v1/contracts/:id/currency` | `leases:contract:create` |
| POST | `/api/v1/contracts/:id/fx-remeasure` | `leases:contract:create` |
| POST | `/api/v1/ibr-curves` | `leases:contract:create` |
| GET | `/api/v1/ibr-curves/lookup` | `leases:contract:read` |
| POST | `/api/v1/simulator/what-if` | `leases:contract:create` |
| GET | `/api/v1/alerts/critical-dates` | `leases:contract:read` |
| GET | `/api/v1/reconciliations/gl-and-tax` | `leases:contract:read` |
| POST | `/api/v1/period-end/run-batch` | `leases:contract:create` |
| POST | `/api/v1/tools/exemption-check` | `leases:contract:create` |
| POST | `/api/v1/tools/verify-invoice` | `leases:contract:create` |
| POST | `/api/v1/tools/bulk-import` | `leases:contract:create` |
| GET | `/api/v1/contracts/:id/documents` | `leases:contract:read` |
| POST | `/api/v1/contracts/:id/documents` | `leases:contract:create` |
| GET | `/api/v1/reconciliation/control-balances` | `leases:contract:read` |

## TAX

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/periods` | `tax:return:read` |
| POST | `/api/v1/periods` | `tax:return:create` |
| PATCH | `/api/v1/periods/:id/status` | `tax:return:create` |
| POST | `/api/v1/loan-interest-summaries/ingest` | `tax:return:create` |
| POST | `/api/v1/employee-vehicle/gst-component-assessments` | `tax:return:create` |
| GET | `/api/v1/employee-vehicle/gst-component-assessments/:id` | `tax:return:read` |
| POST | `/api/v1/employee-vehicle/gst-component-assessments/:id/decision` | `tax:return:approve` |
| POST | `/api/v1/employee-vehicle/fbt-assessments` | `tax:return:create` |
| GET | `/api/v1/employee-vehicle/fbt-assessments/:id` | `tax:return:read` |
| POST | `/api/v1/employee-vehicle/fbt-assessments/:id/decision` | `tax:return:approve` |
| GET | `/api/v1/periods/:id/workpaper` | `tax:return:read` |
| POST | `/api/v1/periods/:id/review-pack` | `tax:return:approve` |

## ASSETS

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/assets` | `assets:asset:read` |
| GET | `/api/v1/reconciliation/control-balances` | `assets:asset:read` |
| POST | `/api/v1/assets` | `assets:asset:create` |
| POST | `/api/v1/assets/:id/depreciate` | `assets:asset:create` |
| POST | `/api/v1/assets/:id/impair` | `assets:asset:create` |
| POST | `/api/v1/assets/events/:outboxEventId/reverse` | `assets:asset:approve` |
| POST | `/api/v1/assets/:id/dispose` | `assets:asset:create` |
| GET | `/api/v1/outbox` | `assets:outbox:read` |
| POST | `/api/v1/outbox/dispatch` | `assets:outbox:release` |
| POST | `/api/v1/capital-purchase-requests` | `assets:asset:create` |
| GET | `/api/v1/capital-purchase-requests` | `assets:asset:read` |
| POST | `/api/v1/capital-purchase-requests/:id/capitalize` | `assets:asset:approve` |
| POST | `/api/v1/capital-purchase-requests/:id/reject` | `assets:asset:approve` |

## PROJECTS

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/projects` | `projects:project:read` |
| GET | `/api/v1/reconciliation/control-balances` | `projects:project:read` |
| POST | `/api/v1/projects` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/wbs` | `projects:entry:create` |
| POST | `/api/v1/wbs/:id/approve-capex-gate` | `projects:entry:approve` |
| POST | `/api/v1/projects/:id/costs` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/wip/accumulate` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/wip/release` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/poc/revalue` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/evm-poc` | `projects:entry:create` |
| GET | `/api/v1/outbox` | `projects:outbox:read` |
| POST | `/api/v1/outbox/dispatch` | `projects:outbox:release` |
| POST | `/api/v1/projects/:id/quote` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/time-entries` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/billable-expenses` | `projects:entry:create` |
| POST | `/api/v1/projects/:id/bill-wip` | `projects:entry:create` |
| GET | `/api/v1/projects/:id/profitability` | `projects:project:read` |

## INVESTMENTS

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/securities` | `investments:security:read` |
| POST | `/api/v1/securities` | `investments:trade:create` |
| POST | `/api/v1/trades/buy` | `investments:trade:create` |
| POST | `/api/v1/trades/sell` | `investments:trade:create` |
| GET | `/api/v1/reconciliation/control-balances` | `investments:security:read` |
| POST | `/api/v1/outbox/dispatch` | `investments:outbox:release` |

## LOANS

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/status` | `loans:facility:read` |
| GET | `/api/v1/facilities` | `loans:facility:read` |
| POST | `/api/v1/facilities` | `loans:facility:create` |
| POST | `/api/v1/facilities/:id/rates` | `loans:facility:create` |
| POST | `/api/v1/facilities/:id/offsets` | `loans:facility:create` |
| POST | `/api/v1/facilities/:id/recompute` | `loans:facility:create` |
| POST | `/api/v1/facilities/:id/statements` | `loans:facility:create` |
| POST | `/api/v1/audits/interest-cycle` | `loans:facility:create` |
| POST | `/api/v1/audits/transfer-impact` | `loans:facility:create` |
| POST | `/api/v1/payoff-compare` | `loans:facility:create` |
| POST | `/api/v1/outbox/enqueue` | exemption: `delegated-outbox` |
| GET | `/api/v1/outbox` | exemption: `delegated-outbox` |
| POST | `/api/v1/outbox/dispatch` | exemption: `delegated-outbox` |
| POST | `/api/v1/master-facilities` | `loans:facility:create` |
| GET | `/api/v1/master-facilities/:id` | `loans:facility:read` |
| PATCH | `/api/v1/master-facilities/:id/covenant-status` | `loans:facility:create` |
| POST | `/api/v1/master-facilities/:id/tranches` | `loans:facility:create` |
| POST | `/api/v1/master-facilities/:id/commitment-fee` | `loans:facility:create` |
| POST | `/api/v1/tranches/:id/repay` | `loans:facility:create` |
| POST | `/api/v1/tranches/:id/modifications` | `loans:facility:create` |
| POST | `/api/v1/reclassifications/run` | `loans:facility:create` |
| GET | `/api/v1/disclosures/statutory` | `loans:facility:read` |
| GET | `/api/v1/reconciliation/control-balances` | `loans:facility:read` |
| POST | `/api/v1/master-facilities/:id/covenants` | `loans:facility:create` |
| POST | `/api/v1/master-facilities/:id/covenants/evaluate` | `loans:facility:create` |
| POST | `/api/v1/tranches/:id/hedges` | `loans:facility:create` |
| GET | `/api/v1/analytics/rate-exposure` | `loans:facility:read` |
| POST | `/api/v1/master-facilities/:id/collateral` | `loans:facility:create` |
| GET | `/api/v1/master-facilities/:id/collateral` | `loans:facility:read` |
| POST | `/api/v1/tranches/:id/fx-remeasure` | `loans:facility:create` |
| GET | `/api/v1/reconciliations/tax-borrowing-costs` | `loans:facility:read` |
| POST | `/api/v1/reconciliations/intercompany-elimination` | `loans:facility:create` |
| POST | `/api/v1/simulator/refinance` | `loans:facility:create` |
| POST | `/api/v1/benchmark-rates` | `loans:facility:create` |
| GET | `/api/v1/benchmark-rates/lookup` | `loans:facility:read` |
| POST | `/api/v1/batch/rate-reset` | `loans:facility:create` |
| POST | `/api/v1/period-end/run-batch` | `loans:facility:create` |
| GET | `/api/v1/alerts/critical-dates` | `loans:facility:read` |
| POST | `/api/v1/master-facilities/:id/documents` | `loans:facility:create` |
| GET | `/api/v1/master-facilities/:id/documents` | `loans:facility:read` |

## PAYROLL

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/accounting-mappings` | `payroll:run:read` |
| PUT | `/api/v1/accounting-mappings` | `payroll:run:create` |
| GET | `/api/v1/status` | `payroll:run:read` |
| GET | `/api/v1/runs` | `payroll:run:read` |
| POST | `/api/v1/runs` | `payroll:run:create` |
| POST | `/api/v1/parse-csv` | `payroll:run:create` |
| POST | `/api/v1/calculations` | `payroll:run:create` |
| POST | `/api/v1/calculations/:id/post` | `payroll:run:create` |
| POST | `/api/v1/acknowledgement-outbox/dispatch` | `payroll:run:create` |
| GET | `/api/v1/calculations/:id` | `payroll:run:read` |
| POST | `/api/v1/gross-to-net/calculate` | `payroll:run:create` |
| POST | `/api/v1/pay-runs/validate-transition` | `payroll:run:create` |
| GET | `/api/v1/reconciliation/control-balances` | `payroll:run:read` |

## RECEIVABLES

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/workbench/capabilities` | `receivables:customer:read` |
| GET | `/api/v1/credit-limit-policies` | `receivables:credit_limit:read_policy` |
| POST | `/api/v1/credit-limit-policies` | `receivables:credit_limit:manage_policy` |
| POST | `/api/v1/credit-limit-policies/:id/close` | `receivables:credit_limit:manage_policy` |
| POST | `/api/v1/credit-limit-exception-requests` | `receivables:credit_limit:manage_policy` |
| GET | `/api/v1/credit-limit-exception-requests` | `receivables:credit_limit:read_policy` |
| GET | `/api/v1/credit-limit-exception-requests/:id` | `receivables:credit_limit:read_policy` |
| POST | `/api/v1/credit-limit-exception-requests/:id/approve` | `receivables:credit_limit:approve_override` |
| POST | `/api/v1/credit-limit-exception-requests/:id/reject` | `receivables:credit_limit:manage_policy` |
| POST | `/api/v1/credit-limit-exception-requests/:id/execute` | `receivables:credit_limit:prepare_exception` |
| GET | `/api/v1/customers` | `receivables:customer:read` |
| POST | `/api/v1/customers` | `receivables:customer:manage` |
| GET | `/api/v1/customers/:id/credit-exposure` | `receivables:customer:read` |
| POST | `/api/v1/customers/:id/credit-hold` | `receivables:customer:manage` |
| GET | `/api/v1/audit` | `receivables:customer:read` |
| GET | `/api/v1/invoices` | `receivables:invoice:read` |
| POST | `/api/v1/invoices` | `receivables:invoice:create` |
| GET | `/api/v1/invoices/:id/credit-memo-source` | `receivables:invoice:read` |
| POST | `/api/v1/invoices/:id/credit-memos` | `receivables:invoice:create` |
| GET | `/api/v1/invoices/:id/adjustment-source` | `receivables:invoice:read` |
| POST | `/api/v1/invoices/:id/debit-memos` | `receivables:invoice:create` |
| GET | `/api/v1/adjustments` | `receivables:customer:read` |
| GET | `/api/v1/adjustments/:id` | `receivables:customer:read` |
| GET | `/api/v1/late-fee-policies` | `receivables:invoice:approve` |
| POST | `/api/v1/late-fee-policies` | `receivables:invoice:approve` |
| POST | `/api/v1/invoices/:id/late-fees/assess` | `receivables:invoice:create` |
| POST | `/api/v1/adjustments/:id/approve` | `receivables:invoice:approve` |
| POST | `/api/v1/adjustments/:id/reject` | `receivables:invoice:approve` |
| GET | `/api/v1/approvals/pending` | `receivables:customer:read` |
| POST | `/api/v1/credit-memos/:id/approve` | `receivables:invoice:approve` |
| POST | `/api/v1/credit-memos/:id/reject` | `receivables:invoice:approve` |
| GET | `/api/v1/aging` | `receivables:customer:read` |
| GET | `/api/v1/receipts` | `receivables:receipt:read` |
| GET | `/api/v1/receipts/unapplied` | `receivables:receipt:read` |
| POST | `/api/v1/receipts` | `receivables:receipt:create` |
| POST | `/api/v1/receipts/:id/applications` | `receivables:receipt:create` |
| GET | `/api/v1/collections/queue` | `receivables:customer:read` |
| GET | `/api/v1/disputes` | `receivables:customer:read` |
| POST | `/api/v1/disputes` | `receivables:invoice:create` |
| POST | `/api/v1/disputes/:id/resolve` | `receivables:invoice:create` |
| POST | `/api/v1/collections/activities` | `receivables:invoice:create` |
| POST | `/api/v1/payment-plans` | `receivables:invoice:create` |
| POST | `/api/v1/payment-plans/:id/approve` | `receivables:invoice:approve` |
| POST | `/api/v1/invoices/:id/write-offs` | `receivables:invoice:create` |
| POST | `/api/v1/write-offs/:id/approve` | `receivables:invoice:approve` |
| POST | `/api/v1/write-offs/:id/reject` | `receivables:invoice:approve` |
| POST | `/api/v1/bad-debt-provisions` | `receivables:invoice:approve` |
| GET | `/api/v1/reconciliation/control-balances` | `receivables:customer:read` |
| POST | `/api/v1/outbox/dispatch` | `receivables:outbox:release` |
| GET | `/api/v1/outbox` | `receivables:outbox:read` |

## STOCK

| Method | Route | Disposition |
|---|---|---|
| GET | `/api/v1/status` | `stock:item:read` |
| GET | `/api/v1/items` | `stock:item:read` |
| POST | `/api/v1/items` | `stock:movement:create` |
| POST | `/api/v1/items/:id/purchase` | `stock:movement:create` |
| POST | `/api/v1/items/:id/sale` | `stock:movement:create` |
| POST | `/api/v1/items/:id/count` | `stock:movement:create` |
| POST | `/api/v1/inventory-movements/:id/reverse` | `stock:movement:create` |
| GET | `/api/v1/items/:id/movements` | `stock:item:read` |
| POST | `/api/v1/stocktakes` | `stock:movement:create` |
| GET | `/api/v1/stocktakes` | `stock:item:read` |
| GET | `/api/v1/stocktakes/:id` | `stock:item:read` |
| POST | `/api/v1/stocktakes/:id/count` | `stock:movement:create` |
| POST | `/api/v1/stocktakes/:id/reject` | `stock:movement:create` |
| POST | `/api/v1/stocktakes/:id/cancel` | `stock:movement:create` |
| POST | `/api/v1/stocktakes/:id/approve` | `stock:movement:create` |
| POST | `/api/v1/consumables` | `stock:movement:create` |
| POST | `/api/v1/consumables/:id/purchase` | `stock:movement:create` |
| POST | `/api/v1/consumables/:id/consume` | `stock:movement:create` |
| GET | `/api/v1/consumables/alerts` | `stock:item:read` |
| POST | `/api/v1/locations` | `stock:movement:create` |
| POST | `/api/v1/uoms` | `stock:movement:create` |
| POST | `/api/v1/locations/receive` | `stock:movement:create` |
| POST | `/api/v1/transfers` | `stock:movement:create` |
| POST | `/api/v1/transfers/:id/receive` | `stock:movement:create` |
| POST | `/api/v1/adjustments` | `stock:movement:create` |
| POST | `/api/v1/landed-costs` | `stock:movement:create` |
| GET | `/api/v1/reorder-alerts` | `stock:item:read` |
| GET | `/api/v1/warehouse-movements` | `stock:item:read` |
| GET | `/api/v1/outbox` | `stock:outbox:read` |
| GET | `/api/v1/inventory-outbox/:id/replays` | `stock:item:read` |
| POST | `/api/v1/inventory-outbox/:id/replay` | `stock:movement:create` |
| POST | `/api/v1/inventory-outbox/dispatch` | `stock:movement:create` |
| POST | `/api/v1/outbox/dispatch` | `stock:outbox:release` |
| POST | `/api/v1/payables-receipts/confirm` | `stock:movement:create` |
| POST | `/api/v1/payables-receipts/dispatch` | `stock:movement:create` |
| GET | `/api/v1/reconciliation/control-balances` | `stock:item:read` |

## Books core controller route families

| Route family | Canonical capability / disposition |
|---|---|
| `/api/v1/ledgers`, `/state`, `/accounts` reads, `/departments` reads, `/opening-balances` reads, `/journal-entries` reads, `/attachments/:id` | `books:account:read`, `books:journal:read` via mapped `ledger.view` and account access-tier guards |
| `/api/v1/accounts`, `/accounts/:id`, `/accounts/:id/access-tier`, `/departments`, `/budgets`, `/dimensions` writes | `books:account:manage` / mapped `accounts.manage` and access-tier guard |
| `/api/v1/opening-balances`, `/periods`, `/fiscal-periods` management | mapped `opening_balances.manage` and `period.lock` / `period.close_year` |
| `/api/v1/journal-entries`, `/expenses/itemized`, `/journal-entries/:id/void`, `/journal-entries/:id/attachments` | `books:journal:create`, `books:journal:void` |
| `/api/v1/ledger-events` reads and provenance | `books:journal:read` via mapped `ledger.view` |
| `POST /api/v1/ledger-events` | `machine-signed`: authenticated module producer with verified signature, security envelope, registered producer GUID and exact tenant/scope checks; no human action permission substitutes for producer trust verification |
| `/api/v1/ledger-events/types` | authenticated ordinary read with no additional action permission; documented public-to-authenticated vocabulary decision |
| `/api/v1/accounting/commands/contracts` | authenticated ordinary read of available accounting command contracts; no financial mutation |
| `DELETE /api/v1/journal-entries/:id` | side-effect-free immutable denial (HTTP 405); no mutation |
| `/api/v1/approvals`, `/approvals/:id/approve`, `/approvals/:id/reject` | maker-checker domain authority enforced by the approval service; route requires authenticated actor and service rejects self-approval or wrong role |
| `/api/v1/enterprise/controls` | authenticated governance control; update requires admin-duty/control authority in the approval service |
| Auth, catalog, platform settings, tokens, legal-entity and integration management routes | Platform/IAM governance routes outside this Books business-route assurance scope; existing `settings.iam`, `tokens.manage`, `catalog` guards apply |

## Decision references

- Canonical Permission DAG: `src/models/auth/permission-graph.js` (`CAPABILITY_REGISTRY`).
- Legacy-to-canonical bridge: `src/models/auth/permission-bridge.js`.
- Module-owned policies: `apps/<module>/route-authority.js`.
- Shared matcher only: `src/middleware/module-route-authority.js`; it does not define cross-module decisions or grant authority.
- Module capability guard: `requireCapabilityNode` created per request from `resolveRequestCapabilities()` in `src/app.js`.
- Drift detection: `test/contracts/security/module-route-authority-coverage.test.js`.
- Negative/positive integration evidence: 241 satellite module tests plus route-authority guard tests.


## Verification evidence (2027-01-02)

- Satellite route inventory: **331 explicit routes** across payables, treasury, leasing, tax, assets, projects, investments, loans, payroll, receivables and stock, plus shared `GET/PUT /api/v1/config` dispositions and Books route families.
- Guard semantics: module middleware evaluates the module-owned rule and calls `requireCapabilityNode`, which requires an authenticated actor with the declared canonical capability node. Missing module access returns `APP_ACCESS_DENIED`; action denial returns `MISSING_SUBROLE` for reads, `MODULE_WRITE_FORBIDDEN` for viewers and `DOMAIN_ROLE_FORBIDDEN` when the actor has another write role but not the required action.
- Drift test: `test/contracts/security/module-route-authority-coverage.test.js` scans every route declaration in each module app and fails on undeclared/changed routes, missing policies or unknown capability nodes. It also proves the guard allows a granted capability and denies missing/undeclared authority.
- Module suites: `node --test test/integration/modules/<module>/*.test.js` plus route-authority contract test — **243 / 243 passed** across all 11 satellite modules and drift/guard tests.
- Full-app suites: `node --test test/integration/cross-module/*.test.js test/integration/books/*.test.js` — **221 / 221 passed**, including positive/negative role, app-access, module-disabled, SoD and cross-module authority boundaries.
- Lint: `npm run lint` passed.

## Explicit exception register

| Route | Exception | Rationale |
|---|---|---|
| `POST /api/v1/ledger-events` | Machine-signed producer boundary | HMAC verifies module producer signature and exact security envelope/PEP; trace and scalar headers are not trusted identity or action permission |
| `POST /payables/api/v1/internal/stock-receipt-confirmations` | Machine-signed producer boundary | First-party Stock-to-Payables signed confirmation; no human session authority applies |
| `POST /leasing/api/v1/employee-vehicle/payroll-deduction-events` and provider-remittance events | Machine-signed producer boundary | First-party HMAC event receiver; does not create user-authorised financial mutation |
| `/api/v1/health`, `/api/v1/status` health/diagnostic routes | Public diagnostic | Non-sensitive liveness/status only; no business data or mutation |
| Leasing and Loan outbox dispatch/read/replay routes | Delegated outbox boundary | Cross-referenced to #1106–#1108 ownership and explicit outbox authority; not duplicated by this issue |
| Platform auth/catalog/settings/IAM routes | Out of Books business-route matrix | Separate platform governance guards (`settings.iam`, `tokens.manage`, catalog guards) |
