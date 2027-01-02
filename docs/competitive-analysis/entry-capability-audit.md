# Entry Source-Backed Capability Audit

**Audit date:** 2 January 2027  
**Entry baseline:** `main` at [`aef5bf39460584fbeadbb848538e4691efc0c142`](https://github.com/chrissherlock/entry/commit/aef5bf39460584fbeadbb848538e4691efc0c142) — current-main source and registry refresh after the 2 January lifecycle/security/integration merges.  
**Audit type:** Repository evidence review; not a production certification  
**Competitor assessments supported:** [SAP Business Suite](sap.md), [Oracle NetSuite](oracle-netsuite.md)

## 1. Executive result

The current canonical registry contains **13 first-party identity/governance entries**: Entry.Core, Entry.Books and eleven operational domains. The canonical module-specification directory contains **12 domain specifications**: Books plus the eleven operational domains. Core is the shared platform domain and is documented separately. This distinction matters when comparing the product with competitors: do not count Core as a business module, and do not omit Receivables.

The registry's current module-level completeness and verification summary is:

| Canonical domain | Registry completeness | Registry verification | Owning lifecycle issue | Audit interpretation |
|---|---|---|---|---|
| Entry.Core | Partial | Unverified | [#1329](https://github.com/chrissherlock/entry/issues/1329) | Platform foundations exist; end-to-end capability and assurance reconciliation remains open |
| Books | Partial | Unverified | [#1029](https://github.com/chrissherlock/entry/issues/1029) | Substantial ledger, posting, reporting, tax and FX capabilities; broader Books lifecycle remains open |
| Receivables | Partial | Unverified | [#1031](https://github.com/chrissherlock/entry/issues/1031) | Customer, invoice, adjustment, cash application and collections foundations; remaining workflows require reconciliation |
| Payables | Implemented | Verified | [#1030](https://github.com/chrissherlock/entry/issues/1030) — closed | Supplier and bank-detail controls, PO/receipt lifecycle, invoice matching/exceptions, payment-batch approval, Treasury handoff, settlement/return state, scoped reconciliation, reporting and route authority; deferred #1115, #1042 and #1054 boundaries remain explicit |
| Treasury | Partial | Unverified | [#1032](https://github.com/chrissherlock/entry/issues/1032) | Bank statements, feeds, cash, payments and reconciliation exist; some settlement paths remain incomplete |
| Stock | Implemented | Verified | [#1036](https://github.com/chrissherlock/entry/issues/1036) — closed | Perpetual inventory, FIFO/WAC, warehouse/UoM, landed cost, stocktake and Books integration are verified within the registry's stated scope |
| Assets | Implemented | Verified | [#1038](https://github.com/chrissherlock/entry/issues/1038) — closed | Fixed-asset lifecycle, depreciation/impairment/disposal authority and book/entity-scoped control reconciliation; mounted Projects CIP and Leasing ROU integration paths are also present |
| Projects | Implemented | Verified | [#1039](https://github.com/chrissherlock/entry/issues/1039) — closed | Project/WBS lifecycle, persisted status history, guarded closure/cancellation, book-scoped WIP reconciliation and approved CIP commissioning into Assets |
| Payroll (Entry.Pay) | Partial | Unverified | [#1035](https://github.com/chrissherlock/entry/issues/1035) | Gross-to-net and Books journal workflows exist; full statutory payroll and HCM breadth are not claimed |
| Loans | Implemented | Verified | [#1033](https://github.com/chrissherlock/entry/issues/1033) — closed | Facilities, interest, repayments, lender reconciliation, AASB 9 modification, disclosures and Books contracts verified within the stated scope |
| Leases (Entry.Lease) | Implemented | Verified | [#1034](https://github.com/chrissherlock/entry/issues/1034) — closed | Commercial/novated lease lifecycle and accounting scope, worker lifecycle reliability and production Leasing-to-Assets ROU synchronisation (#1113) |
| Investments | Partial | Unverified | [#1040](https://github.com/chrissherlock/entry/issues/1040) | Stage 1 trades, FIFO tax lots and settlement foundations; distributions/corporate actions and later stages remain incomplete |
| Tax | Partial | Unverified | [#1037](https://github.com/chrissherlock/entry/issues/1037) | Workpapers, GST/BAS-related calculations and FBT/CGT support exist across Books and Tax; Tax is not a GL posting authority |

**Count:** 6 of 13 registry entries are marked implemented/verified (Payables, Leases, Loans, Stock, Assets and Projects); 7 of 13 remain partial/unverified (Core, Books, Receivables, Payroll, Treasury, Tax and Investments). This is a module-level registry count, not a count of individual features. Many workflows inside partial modules already have meaningful source and test coverage.

The registry itself explicitly says module-level completeness is conservative and that the workflow-level implementation status belongs in the accounting posting rules register. Therefore neither “11 modules are incomplete” nor “only Stock and Loans work” would be a fair reading.

## 2. Audit method and limits

### Evidence reviewed

- `src/models/shared/module-registry.js` — canonical identity, package, deployment, module completeness and verification metadata.
- `docs/specs/modules/README.md` and all 12 canonical module specifications.
- `docs/specs/erp-module-ownership-matrix.md`.
- `docs/specs/accounting-posting-rules-register.md` — source-audited module-to-Books event and journal behaviour, including documented gaps.
- `docs/specs/cross-module-contract-conformance.md` — transport, producer, receiver and event-schema conformance.
- `devdocs/testing/test-invariant-matrix.md` — test-to-invariant mapping and known coverage limits.
- `devdocs/security/cross-module-financial-integrity-matrix.md` — module and shared-platform component inventory.
- Representative current implementation files across all operational domains, including each domain's service and database/application entrypoint where present.
- Existing module lifecycle issues #1029–#1040, platform issue #1329 and cross-module capability reconciliation issue #1330.

### Status interpretation

This audit keeps two dimensions separate:

1. **Implementation:** whether a source-backed workflow or capability exists.
2. **Verification:** whether the canonical registry and test evidence establish that the complete stated scope is verified.

A test path listed in a test inventory is evidence that a test exists, not that this audit executed it. I did not run the test suites during this documentation review. Where the registry says verified, this document reports that existing registry classification and links its evidence; it does not claim a fresh local execution.

Use these terms in the competitor matrices:

- **Implemented — verified (registry):** the registry currently records the defined module scope as implemented and verified.
- **Implemented workflow / module partial:** one or more concrete workflows are source-backed, but the module remains partial or unverified.
- **Designed / declared only:** a contract, handler or specification exists, but no current production producer or complete workflow was verified.
- **Absent from current product map:** no equivalent capability appears in the canonical module registry, module specifications, app inventory or reviewed feature catalogue. This is a bounded repository finding, not proof that no experimental code exists anywhere.
- **Unverified:** evidence is insufficient to make a positive or negative claim.

## 3. Source-backed domain findings

### 3.1 Books — substantial accounting foundation, module remains partial

**Primary ownership:** `src/models/ledger/`, `src/models/accounting/`, Books controllers and database schema.  
**Registry:** partial / unverified.  
**Existing owner:** #1029; consolidation model #929 is separately tracked.

Source and test inventory support:
- Double-entry journal commands and server-side posting validation.
- Integer-cent money handling, currency-aware money primitives and FX calculations.
- Chart of accounts, control-account ownership, period controls and immutable posted journals.
- Reversals, opening balances, posting rules, tax calculation and financial statements.
- Ledger-event inbox, trusted module event handling, idempotency and cross-module posting.
- FX revaluation and transaction-currency provenance foundations.

Representative tests:
- `test/integration/books/accounting-commands-service.test.js`
- `test/integration/books/accounting-commands-http.test.js`
- `test/integration/books/ledger-integrity.test.js`
- `test/integration/books/ledger-core-lifecycle.test.js`
- `test/integration/books/ledger-immutability-triggers.test.js`
- `test/integration/books/period-lock-reversal-commands.test.js`
- `test/integration/books/accounting-correctness-suite.test.js`
- `test/integration/books/fx-revaluation-and-consolidation.test.js`

Competitive gaps / boundaries:
- Enterprise multi-entity consolidation and intercompany elimination are not to be claimed as delivered merely because a model or test helper exists; #929 owns the consolidation model work and #1029 explicitly excludes future parallel ledgers.
- NetSuite OneWorld / SAP group reporting capabilities require a separate subsidiary, intercompany, elimination, translation and close comparison.
- Advanced enterprise planning, close orchestration and multi-book statutory accounting are not established by the reviewed evidence as complete end-to-end Books workflows.

### 3.2 Receivables — substantial O2C subledger foundation, remaining lifecycle partial

**Primary source:** `apps/receivables/service.js`, `apps/receivables/db.js`, app routes and AR outbox.  
**Registry:** partial / unverified.  
**Existing owner:** #1031.

Source-backed event family includes `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_BAD_DEBT_PROVISION` and `AR_WRITE_OFF`. Books validates tax provenance and dedicated AR cash-clearing/unapplied-cash account roles; Treasury separately owns bank settlement.

Representative tests:
- `test/integration/modules/receivables/receivables-module.test.js`
- `test/integration/modules/receivables/receivables-http.test.js`
- `test/integration/modules/receivables/receivables-ui.test.js`
- `test/integration/modules/receivables/receivables-adjustments-workbench.test.js`
- `test/migrations/modules/receivables/receivables-legacy-migration.test.js`

Competitive gaps / boundaries:
- Customer credit, invoices, receipts, allocations, adjustments and collections are not equivalent to a complete CRM suite with opportunity pipeline, marketing automation, customer service and omnichannel commerce.
- Remaining collections and complete operational lifecycle verification are expressly within #1031.
- The customer-facing order lifecycle and the accounting subledger are related but distinct capability layers.

### 3.3 Payables — P2P matching and invoice posting; payment settlement is not complete

**Primary source:** `apps/payables/service.js`, `apps/payables/db.js`, Payables outbox and Treasury handoff.  
**Registry:** partial / unverified.  
**Existing owner:** #1030; supplier settlement work also relates to #229.

Source-backed capabilities:
- Supplier and invoice identity normalisation.
- Purchase-order / receipt / invoice matching and exception holds.
- Independent payment approval and payment batches.
- Matched supplier invoice posting through `PAYABLES_INVOICE_POSTED`.
- Approved payment-batch handoff to Treasury.
- Return handling only after Books/Treasury acknowledgement.

Important gap:
- Approval and handoff are not bank execution or settlement. The Books payment handler `PAYABLES_PAYMENT_DISPATCHED` has no current producer in the inspected Payables service. The Payables-to-Treasury settlement/return path remains incomplete or only partially reachable; do not present Payables as end-to-end payment execution.

Representative tests:
- `test/integration/modules/payables/p2p-matching.test.js`
- `test/unit/modules/payables/supplier-normalization.test.js`
- `test/integration/modules/payables/payables-control-balance-scope.test.js`
- `test/integration/cross-module/payables-treasury-production-handoff.test.js`

### 3.4 Treasury — banking and reconciliation foundations with material settlement seams

**Primary source:** `apps/treasury/service.js`, `apps/treasury/db.js`, Treasury outbox/dispatcher.  
**Registry:** partial / unverified.  
**Existing owner:** #1032; related work #1042, #1111 and #1133.

Source-backed capabilities include bank accounts, statement import, immutable statement evidence, match/unmatch/exclusion decisions, reconciliation completion gates, cash balances, virtual allocations, forecasts and selected payment/settlement events.

Current posting-register evidence distinguishes:
- Six source-backed Treasury outbox event families, including bank fees, interest, transfers, AR receipt settlement and provider payments.
- AP settlement/return methods that call an injected Books poster directly rather than the Treasury outbox, with mounted-route reachability still incomplete.
- Deposit placed/matured handlers that are receiver-only, not proof of active producer workflows.

Representative tests:
- `test/integration/modules/treasury/statement-import-reconciliation.test.js`
- `test/integration/modules/treasury/treasury-balances.test.js`
- `test/integration/modules/treasury/treasury-outbox-forecast.test.js`
- `test/unit/modules/treasury/statement-csv.test.js`

Competitive gaps / boundaries:
- Basic cash and bank reconciliation is not equivalent to enterprise liquidity management, cash positioning, financial risk, hedging, bank connectivity breadth or automated global payment factories.
- The Payables settlement seam means the procure-to-pay lifecycle cannot yet be described as complete.

### 3.5 Stock — strongest operational module alongside Loans

**Primary source:** `apps/stock/inventory-service.js`, `apps/stock/warehouse-engine.js`, Stock app and outbox.  
**Registry:** implemented / verified.  
**Existing owner:** #1036 closed; historical cost correction remains associated with #1205 and its delivery controls.

Verified registry scope includes perpetual inventory, FIFO and weighted-average valuation, warehouse and unit-of-measure operations, landed cost, stocktake approval, shrinkage, expiry, consumables, Books outbox/tie-out and action-level route authority.

Representative tests:
- `test/integration/modules/stock/stock-1036-completion.test.js`
- `test/integration/modules/stock/perpetual-inventory-outbox.test.js`
- `test/integration/modules/stock/perpetual-inventory-reversal-http.test.js`
- `test/integration/modules/stock/warehouse-landed-cost.test.js`
- `test/integration/modules/stock/stock-valuation-vectors.test.js`
- `test/integration/modules/stock/stock-consumables-engine.test.js`

Important qualification:
- `STOCK_INVENTORY_COST_REVALUED` is staged and excluded from the default production dispatcher; delivery requires explicit opt-in. A supported Books handler is not the same as default production delivery.
- The current warehouse engine and inventory costing capabilities should not be conflated with advanced manufacturing execution, MRP, quality management or global supply-chain planning.

### 3.6 Assets — verified fixed-asset lifecycle, not enterprise asset management

**Primary source:** `apps/assets/service.js`, Assets database and outbox.  
**Registry:** implemented / verified within the declared fixed-asset scope.  
**Existing owner:** #1038 (closed).

Source-backed capabilities include asset records, acquisition/capitalisation, straight-line and diminishing-value depreciation, impairment, disposal and scoped control-balance reconciliation. Route authority now requires the appropriate approval capability for depreciation, impairment, disposal and reversal. Projects CIP commissioning creates sourced fixed assets through the mounted #1114 workflow; Leasing ROU synchronisation is wired through the mounted #1113 workflow.

Representative prior test inventory remains relevant, with the merged #1038/#1113/#1114 work adding lifecycle, two-book reconciliation, mounted CIP and ROU synchronisation coverage. The exact merged PR verification records should be consulted for the latest test commands.

Qualification:
- Fixed-asset accounting and capitalisation are not SAP EAM / enterprise maintenance management: work orders, preventive maintenance, condition monitoring, reliability and spare-parts maintenance are not established as Entry capabilities.

### 3.7 Projects — verified project/WBS lifecycle and scoped WIP, not full PSA

**Primary source:** `apps/projects/service.js`, `apps/projects/job-costing.js`, Projects database/outbox.  
**Registry:** implemented / verified within the declared project/WBS scope.  
**Existing owner:** #1039 (closed); CIP commissioning is integrated through #1114.

Source-backed capabilities:
- WBS/job costing, time and expense capture, project profitability and project/WBS amendment history.
- Persisted status history and bounded lifecycle transitions, with closure/cancellation mutation guards.
- Book/entity/ledger/as-of scoped WIP reconciliation through the Books bridge.
- Approved CIP commissioning with maker-checker approval, source-cost snapshot/version validation, idempotent recovery, sourced Assets creation and validated Books transfer.

Qualification:
- Project costing and controlled capital commissioning are not equivalent to a full professional-services automation suite with resource staffing, utilisation, skills, capacity, portfolio optimisation and complete contract billing.

### 3.8 Payroll — gross-to-net and posting foundation, statutory completeness unclaimed

**Primary source:** `apps/payroll/payroll-service.js`, `apps/payroll/gross-to-net.js`, Payroll database and acknowledgement dispatcher.  
**Registry:** partial / unverified.  
**Existing owner:** #1035.

Source-backed capabilities include per-worker gross-to-net calculations, PAYG/HELP, superannuation, payroll tax and leave accrual where present, immutable calculation batches, effective-dated account-role mapping, recoverable Books journal posting, and signed Leasing acknowledgements for applied novated deductions.

Representative tests:
- `test/unit/modules/payroll/payroll-gross-to-net.test.js`
- `test/integration/payroll/payroll-accounting-mappings.test.js`
- `test/integration/payroll/payroll-acknowledgement-dispatch.test.js`
- `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`

Important qualification:
- The legacy `PAYROLL_RUN_POSTED` event is retired; the active Books path uses a persisted posting intent and `journal.post_external`, not that event.
- Payroll is not a complete HCM platform. Core HR, recruitment, onboarding, talent, learning, workforce planning and broad time/attendance are not established by the reviewed product map.
- The test inventory explicitly says statutory tax-table calculation, remittance persistence and Books posting are not all proven by the gross-to-net vectors alone.

### 3.9 Loans — verified specialist loan accounting and servicing scope

**Primary source:** `apps/loans/corporate-debt-service.js`, Loan interest/audit engines, Loan app and outbox.  
**Registry:** implemented / verified.  
**Existing owner:** #1033 closed; additional bounded contracts may be tracked separately.

Verified scope includes loan facilities, balances, interest, repayments, lender reconciliation, offset audit, AASB 9 modification, disclosures, scoped control balances and Books posting contracts.

Representative tests:
- `test/integration/modules/loans/loan-audit-service.test.js`
- `test/integration/modules/loans/loan-remediation-tier1.test.js`
- `test/integration/modules/loans/loan-remediation-tier2-kestrel.test.js`
- `test/integration/cross-module/loan-books-posting-contract.test.js`
- `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`
- `test/integration/modules/loans/loan-outbox-reconciliation.test.js`

Qualification:
- This is a meaningful verified specialist domain. It does not establish parity with a universal lending origination, underwriting, consumer loan servicing, collections and securitisation platform.

### 3.10 Leases — verified commercial and novated lifecycle, with production ROU asset synchronisation

**Primary source:** `apps/leasing/service.js`, `apps/leasing/accounting-engine.js`, Leasing database and outbox.  
**Registry:** implemented / verified within the declared lease lifecycle scope.  
**Existing owner:** #1034 (closed); production ROU-to-Assets integration is #1113 (merged).

Source-backed lifecycle includes lease acceptance/commencement, schedules, modifications, rate adjustments, casualty/early termination/expiry/disposal paths and specific novated-lease opening/reversal events. The production ROU synchronisation path calls the tenant Assets service through a mounted dispatch route, persists source identity, scope, version, attempts and outcome, and handles equal-version replay, stale-version rejection, modification and termination updates.

Qualification:
- This is a verified specialist lease lifecycle and ROU register integration, not a complete global lease-administration, contract sourcing or portfolio-risk suite.
- Payroll deductions and packaging-pool movements retain distinct operational and accounting meanings; do not infer an employer GL posting from operational profile records.

### 3.11 Investments — Stage 1 trading and tax-lot foundation

**Primary source:** `apps/investments/service.js`, Investments database, trade outbox and precision helpers.  
**Registry:** partial / unverified.  
**Existing owner:** #1040.

Source-backed Stage 1 capabilities:
- Buy/sell trade events and Books posting.
- FIFO multi-lot partial disposal, fractional units and foreign-currency settlement.
- Cost-basis/proceeds allocation and realised gain/loss paths.

Representative tests:
- `test/unit/modules/investments/investment-precision-boundary.test.js`
- `test/integration/modules/investments/investments-stage1-mvp.test.js`
- `test/integration/cross-module/tieout-and-investments-accounting.test.js`
- `test/integration/modules/investments/investments-control-balance-scope.test.js`

Important qualification:
- Dividend/distribution, corporate-action and unrealised valuation producer workflows are not implemented by the reviewed Stage 1 service; Books handler names alone do not establish an active producer.
- The Stage 1 service is not a full wealth-management, custody, portfolio-risk or institutional investment-management suite.

### 3.12 Tax — workpapers and statutory support, not a standalone tax ledger

**Primary source:** `apps/tax/service.js`, Tax database, Books tax engine and BAS helpers.  
**Registry:** partial / unverified.  
**Existing owner:** #1037.

Source-backed capabilities include tax periods, workpapers, review packs, loan redraw deductibility and employee-vehicle GST/FBT assessments. Books owns GST/BAS ledger postings and historical journals. The satellite Tax module reads Books balances and tax summaries; no Tax outbox producer or Tax-to-Treasury settlement producer was found in the posting register.

Representative tests:
- `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`
- `test/unit/modules/tax/loan-redraw-deductibility.test.js`
- `test/integration/modules/tax/tax-redraw-workpaper.test.js`
- `test/integration/modules/tax/employee-vehicle-tax-assessments.test.js`
- `test/integration/books/bas-snapshots-and-cash-gst.test.js`
- `test/integration/books/tax-engine-jurisdictions.test.js`

Qualification:
- Australian GST/BAS and selected UK VAT / US sales-tax calculation presets in Books are not evidence of a complete global indirect-tax determination, filing and regulatory-update service.
- A `tax.bas_settlement` specification entry is a recommendation, not a verified production event.

## 4. Shared platform and cross-module integration

**Primary sources:** `src/models/shared/module-registry.js`, `packages/shared-identity/`, `packages/shared-outbox/`, `src/models/integrations/`, `docs/specs/cross-module-security-architecture.md`, `docs/specs/cross-module-contract-conformance.md`.

Entry has material foundations for:
- Canonical module identity and registry parity.
- Tenant/system and module GUID context.
- Module-scoped access and permission/SoD controls.
- Signed producer dispatch and receiver-side validation.
- Versioned API/event contracts and Books-owned posting authority.
- Durable outbox, retry, replay, dead-letter and reconciliation paths.
- Operational diagnostics and trace context.

However, the conformance specification explicitly warns that generic `validateEventEnvelope()` is currently only called by a contract test, not by production routes/dispatchers/receivers. The live Books wire envelope is a distinct contract and must not be confused with that helper. It also distinguishes technical producer authentication from initiating-human provenance. Do not claim that a shared helper, registry entry or unit test alone makes a module conformant.

Relevant existing work:
- #129 cross-module contract conformance.
- #1102 initiating-principal provenance.
- #1103 cross-module audit/provenance contract.
- #1104 cross-module security architecture.
- #1128 module-wide audit and actor-attribution coverage.
- #1127 end-to-end business-action lineage and reports.
- #1329 Entry.Core platform capability reconciliation.
- #1330 cross-module capability-map reconciliation.

These are existing ownership points, not a request to create duplicate security, audit or integration work from this competitor audit.

## 5. Competitor capability crosswalk — Entry evidence baseline

| Competitor capability family | Entry capability / domain | Evidence-based Entry status | What is not established / material gap |
|---|---|---|---|
| Financial accounting / GL | Books | Implemented workflows; module partial/unverified | Full enterprise close, consolidation and intercompany breadth |
| AP / P2P | Payables + Treasury + Books | Implemented matching/invoice/handoff workflows; module partial | End-to-end payment execution and bank-evidenced settlement lifecycle |
| AR / O2C | Receivables + Books + Treasury | Implemented invoice, adjustment, receipt and application workflows; module partial | Full CRM, marketing, service and omnichannel commerce |
| Cash / bank reconciliation | Treasury + Books | Implemented statement/reconciliation workflows; module partial | Complete global bank connectivity, liquidity, risk and payment factory capabilities |
| Inventory / costing | Stock + Books | Implemented — verified (registry) | Advanced manufacturing, planning and broader supply-chain execution |
| Warehouse execution | Stock | Implemented within Stock's stated warehouse scope; registry verified | Do not infer SAP EWM / NetSuite WMS breadth without process-level comparison |
| Fixed assets | Assets + Books | Implemented workflows; module partial/unverified | Enterprise maintenance/EAM, condition monitoring and reliability |
| Project costing / WIP | Projects + Books | Implemented workflows; module partial/unverified | Full PSA resource management, staffing, utilisation and contract lifecycle |
| Payroll | Payroll + Books + Leasing | Implemented gross-to-net and posting workflows; module partial | Complete HCM, statutory coverage and global workforce administration |
| Loans | Loans + Treasury + Books | Implemented — verified (registry) | Universal lending origination, underwriting and servicing platform |
| Lease accounting / administration | Leases + Payroll + Books | Implemented workflows; module partial/unverified | Full global lease portfolio, contract abstraction and enterprise lease administration parity |
| Investments | Investments + Books + Tax | Stage 1 workflows implemented; module partial | Distributions, corporate actions, unrealised valuation and institutional portfolio management |
| Tax | Tax + Books + Payroll | Implemented selected tax workpapers/calculations; module partial | Global tax determination, filing, e-invoicing and regulatory update breadth |
| Manufacturing | No canonical domain | Absent from current product map | BOM, routings, MRP, production orders, capacity, shop-floor execution and quality |
| Strategic sourcing / supplier lifecycle | Payables | Partial adjacent capability | Sourcing events, supplier risk, contract lifecycle and broad supplier network |
| Travel and expense | No canonical domain | Absent from current product map | Travel booking, expense capture, policy and reimbursement |
| Full CRM / marketing / customer service | Receivables and commercial lifecycle | Partial adjacent capability | Opportunity pipeline, campaign automation, cases, service management and omnichannel engagement |
| Ecommerce / commerce | No canonical domain | Absent from current product map | Storefront, catalog, cart, order orchestration and POS |
| Core HR / talent | Payroll | Partial adjacent capability | Employee lifecycle, recruiting, onboarding, learning, performance and skills |
| Enterprise data warehouse / planning | Books reports and budgets | Partial adjacent capability | Enterprise data fabric, broad planning and analytics platform |
| Enterprise AI/agents | No canonical domain identified | Absent / unverified | No equivalent enterprise AI/agent platform established |
| Sustainability management | Separate scope/design work | Designed / not established as operational capability | Carbon ledger, product footprint, ESG data and regulatory reporting require explicit product decision |
| Industry suites | Selected Australian workflows | Narrow / not comparable in breadth | No broad industry solution catalogue |

## 6. Existing issue ownership and duplication control

The following module lifecycle issues already exist and are the first place to reconcile detailed findings:

| Domain | Existing owner | State |
|---|---|---|
| Books | #1029 | Open |
| Payables | #1030 | Open |
| Receivables | #1031 | Open |
| Treasury | #1032 | Open |
| Loans | #1033 | Closed |
| Leases | #1034 | Open |
| Payroll | #1035 | Open |
| Stock | #1036 | Closed |
| Tax | #1037 | Open |
| Assets | #1038 | Open |
| Projects | #1039 | Open |
| Investments | #1040 | Open |
| Entry.Core | #1329 | Open |
| Cross-module capability reconciliation | #1330 | Open |

The module-level umbrella issues are not automatically proof that every competitor gap has a specific acceptance criterion. A future issue-reconciliation pass must map each material product gap to the exact existing issue and AC, then identify genuinely uncovered requirements. Closed #1033 and #1036 should not be reopened without concrete contradictory evidence.

No new implementation issue is created by this audit. It identifies where the current repository evidence points and which existing issue family should own the next reconciliation.

## 7. Corrections and cautions for competitive positioning

1. **Do not count the registry entries as 13 business modules.** There are 12 domain specifications (Books + 11 operational domains) and Entry.Core as the platform domain.
2. **The top-level `FEATURES.md` list currently omits Receivables**, despite the canonical registry and module-specification directory including it. Treat the registry and 12-spec directory as authoritative for the current inventory; reconcile the feature guide through the existing documentation/capability work rather than silently carrying the old count into competitor claims.
3. **Do not call Entry's commercial lifecycle a full CRM.** Quotes, orders, deliveries and invoices establish commercial/O2C foundations, not marketing, customer service or omnichannel commerce.
4. **Do not call Payables payment-batch approval a completed payment.** Treasury bank execution and settlement evidence are separate.
5. **Do not equate a Books receiver handler with a live producer workflow.** The posting register identifies multiple receiver-only and declared-only events.
6. **Do not equate fixed-asset accounting with EAM**, project costing with PSA, payroll with HCM, or inventory with manufacturing/supply-chain planning.
7. **Do not treat module registry status as feature-level status.** Loan and Stock are verified within their stated scopes; the other module entries remain partial/unverified even though individual workflows and tests exist.
8. **Do not claim test execution from test inventory.** This audit inspected existing evidence references but did not execute the full suites.

## 8. Recommended next audit work

1. Complete the exact feature-to-AC reconciliation in #1330, using this competitor crosswalk as an input rather than a parallel issue hierarchy.
2. Coordinate Entry.Core findings with #1329 and existing security/audit owners.
3. For each open module umbrella issue, map the competitor-relevant gaps to its granular ACs. Identify only unowned, product-approved requirements for separate issues.
4. Decide the intended product boundary for manufacturing, CRM, commerce, HCM, travel/expense, advanced warehouse/logistics, enterprise analytics/AI and sustainability before treating them as roadmap gaps.
5. Re-run the relevant focused test suites at the then-current exact main/PR head before promoting any module or feature to freshly verified status.

## 9. Sources within the repository

- [Canonical module registry](../../src/models/shared/module-registry.js)
- [Canonical module specifications](../specs/modules/README.md)
- [ERP module ownership matrix](../specs/erp-module-ownership-matrix.md)
- [Accounting posting rules register](../specs/accounting-posting-rules-register.md)
- [Cross-module contract conformance](../specs/cross-module-contract-conformance.md)
- [Cross-module financial integrity and assurance matrix](../../devdocs/security/cross-module-financial-integrity-matrix.md)
- [Test invariant matrix](../../devdocs/testing/test-invariant-matrix.md)
- [IFRS & AASB conformance specification](../specs/ifrs-and-aasb-conformance.md)
- [#1330 — capability-map reconciliation](https://github.com/chrissherlock/entry/issues/1330)
- [#1329 — Entry.Core reconciliation](https://github.com/chrissherlock/entry/issues/1329)

## 10. Change log

| Date | Change |
|---|---|
| 2027-01-02 | Initial source-backed audit against main commit `a6e8f4e40ce25bf3d95947e21772089ae403e3e3`; mapped registry status, domain source paths, posting contracts, representative test inventory, IFRS/AASB conformance baseline and existing issue ownership. No test suites were executed in this audit. |


## 11. IFRS and AASB statutory conformance — critical competitive qualification

The repository now contains an explicit [IFRS & AASB Conformance Specification](../specs/ifrs-and-aasb-conformance.md), linked to umbrella issue [#1337](https://github.com/chrissherlock/entry/issues/1337). That document's declared conformance baseline is `631c85a4` (2 January 2027) and its verdict is unambiguous:

**Entry.ERP is not currently conformant with IFRS or Australian Accounting Standards (AASB).** It must not be represented as producing compliant IFRS General Purpose Financial Statements, AASB Tier 1 GPFS or AASB 1060 Tier 2 Simplified Disclosure GPFS at that baseline.

The conformance specification records:

| Classification | Count | Meaning |
|---|---:|---|
| Conformant / complete | 0 | No standard is certified complete under the specification's hard promotion gate |
| Partial | 17 | Useful foundations exist, but mandatory recognition, measurement, presentation or disclosure elements remain |
| Non-conformant / incomplete | 23 | Material requirements are not implemented |
| Scope decision / out of scope | 14+ | Applicability or product boundary requires explicit disposition |

The Australian SME-specific issue is especially important: the conformance specification classifies AASB 1053/1057 reporting tiers and AASB 1060 Tier 2 Simplified Disclosures as non-conformant. It describes the missing Tier 2 disclosure generator as the single biggest gap for Entry's Australian SME market. AASB 1054 additional disclosures and AASB Interpretation 1031 GST presentation also have material gaps.

The specification also identifies material standard-specific issues across:
- IFRS 18 / AASB 18 financial-statement presentation.
- IAS 12 / AASB 112 current and deferred tax.
- IAS 21 / AASB 121 foreign-currency remeasurement and translation.
- IFRS 15 / AASB 15 contract-based revenue recognition.
- IAS 2 / AASB 102 net realisable value and inventory costing.
- IAS 16 / AASB 116 asset componentisation, impairment and depreciation.
- IFRS 16 / AASB 16 lessor, sublease and disclosure requirements.
- IFRS 9 / AASB 9 financial-instrument classification, EIR, expected credit loss and hedge accounting.
- IAS 7 / AASB 107 cash-flow presentation and reconciliation.

The specification links concrete remediation ownership to issues #1338–#1365 and #1378–#1382, including specific P0/P1 defects at its stated baseline. Those are existing work items; this competitive audit does not duplicate them.

**Competitive implication:** Entry has credible accounting-engineering foundations and useful domain workflows, but statutory-reporting breadth is materially behind the mature ERP suites being compared. For Australian SMEs, AASB 1060 Tier 2 GPFS is a particularly important capability gap. Until the relevant issues are implemented and verified, Entry must not claim IFRS/AASB compliance or present its financial reports as compliant GPFS.

**Evidence caution:** the conformance specification itself pins its detailed defect inventory to `631c85a4`. Its status and remediation list must be refreshed against current main and current issue states before any later claim that a specific defect remains live or has been fixed. This audit adopts its overall non-conformance warning, not an independent accounting opinion or certification.


## 12. Live issue-to-capability reconciliation — 2 January 2027

This section records a follow-up issue-state review after the source baseline above. It does not change the pinned source baseline or claim that tests were re-executed.

### 12.1 Canonical reconciliation owner

[#1330 — Reconcile every CPA capability-map gap against Entry module work](https://github.com/chrissherlock/entry/issues/1330) is the authoritative feature-by-feature reconciliation workstream. Its acceptance criteria require every partially implemented or unimplemented CPA-map row to map to an exact issue and granular AC, or to a documented out-of-scope/deferred decision. A module-level issue link alone is explicitly insufficient.

The competitive crosswalk in this document is an input to #1330, not a replacement for its CPA row-level crosswalk. Exact CPA map row identifiers and granular AC links remain to be reconciled before any row can be declared fully covered.

### 12.2 Current module lifecycle issue state

The live issue-state check confirms:
- **Closed:** #1033 Loans and #1036 Stock. Their closure evidence is recorded in the respective issues; do not reopen either merely because the competitor comparison identifies broader vendor functionality.
- **Open:** #1029 Books, #1030 Payables, #1031 Receivables, #1032 Treasury, #1034 Leases, #1035 Payroll, #1037 Tax, #1038 Assets, #1039 Projects, #1040 Investments and #1329 Entry.Core.
- **Open coordination:** #1330 remains open; its feature-to-AC coverage matrix has not been completed by the present review.

The module issues provide relevant broad workstreams, but the exact AC-to-capability mapping has not yet been proven. In particular, an AC named “specification traceability” or “end-to-end acceptance” cannot be treated as a specific implementation owner for every capability in that module.

### 12.3 Newly visible defect-level remediation owners

A live issue review found a later set of defect issues that were not represented in the original audit's issue inventory. They must be included in the reconciliation rather than creating duplicates:

| Issue | Capability / defect family | Scope indicated by issue | Reconciliation treatment |
|---|---|---|---|
| [#1391](https://github.com/chrissherlock/entry/issues/1391) | Shared fixed-point finance, currency minor units and timezone cut-offs | Shared runtime / cross-cutting | Existing defect owner; map to shared financial-math and period-control rows |
| [#1392](https://github.com/chrissherlock/entry/issues/1392) | Default CoA collisions, account taxonomy and entity setup guards | Books | Existing defect owner; map to Books CoA, posting-role and entity-governance rows |
| [#1393](https://github.com/chrissherlock/entry/issues/1393) | Financial statements, dimensional reporting, trial balance, period close and voiding | Books | Existing defect owner; map to Books reporting and close rows |
| [#1394](https://github.com/chrissherlock/entry/issues/1394) | Bank reconciliation, recurring journals, bank rules and budgets | Books | Existing defect owner; map to Books and Treasury-adjacent cash-control rows |
| [#1395](https://github.com/chrissherlock/entry/issues/1395) | Legacy operational-route quarantine, commercial IDOR and cents conversion | Cross-cutting / Books / commercial | Existing defect owner; map to Core security and commercial accounting rows |
| [#1396](https://github.com/chrissherlock/entry/issues/1396) | Impaired asset disposal, depreciation, reversal locks and SoD | Assets / Books | Existing defect owner; map to fixed-asset lifecycle and accounting-control rows |
| [#1397](https://github.com/chrissherlock/entry/issues/1397) | Payroll obligation reconciliation, leave, statutory calculation and SoD | Payroll | Existing defect owner; map to payroll calculation, posting and control rows |
| [#1398](https://github.com/chrissherlock/entry/issues/1398) | Loan EIR/modification, rate reset, day-count, audit and covenant defects | Loans | Existing defect owner; map to loan servicing and financial-instrument rows |
| [#1399](https://github.com/chrissherlock/entry/issues/1399) | Lease exemptions, CPI/sublease/advance, period-end and novated tax | Leases | Existing defect owner; map to lease accounting and Australian tax rows |
| [#1400](https://github.com/chrissherlock/entry/issues/1400) | Projects PoC/WIP, Stock write-off, AP/AR GST and BAS defects | Cross-module | Existing defect owner; map each bounded defect to its source module capability row |
| [#1401](https://github.com/chrissherlock/entry/issues/1401) | FX revaluation, JPY minor units, Treasury netting, Investments and consolidation | Cross-module | Existing defect owner; map each bounded defect to the relevant domain and Books rows |
| [#1402](https://github.com/chrissherlock/entry/issues/1402) | Workbench contra-asset KPIs, false tie-out, Tax dropdowns and exports | UI / reporting | Existing defect owner; map to UX, Books reporting and Tax workflow rows |

These issues are open and their evidence tables still show verification as pending. They are remediation owners, not proof that the defects have been fixed. They also do not replace the broader module lifecycle issues or the standard-specific issues #1338–#1365 and #1378–#1382.

### 12.4 Structural issue-compliance finding

There is a parentage/ownership reconciliation item to resolve before the crosswalk can be called fully compliant. The current bodies of #1391–#1402 identify #1337 as Parent, while #1330's mandatory rule says module-specific implementation issues must be child issues of their owning module issue (#1029–#1040), and Core/shared-platform issues must be children of #1329. Several defect issues also name module-specific Projects while retaining #1337 as Parent.

This may reflect the separate IFRS remediation hierarchy, but it is not yet reconciled with the explicit parenting rule in #1330. Do not silently assume the two hierarchies are equivalent. The owning issues and actual GitHub parent relationships need to be reconciled, preserving #1337's standards traceability and each module's authoritative ownership. The project URL in an issue body is not evidence of actual Project membership.

A further full-standard check found that #1391 does not currently expose a distinct completion/wrap-up section, despite otherwise having granular ACs and progress information. Its compliance should be corrected or explicitly reconciled before it is treated as a fully compliant remediation owner. This review did not modify issue bodies, parent links or Project membership.

### 12.5 Remaining work before declaring the competitor gap register complete

1. Import every CPA map row and stable row identifier into the #1330 crosswalk.
2. Map each material SAP/NetSuite capability comparison to the relevant CPA row(s), Entry domain and exact granular issue AC.
3. Inspect each proposed AC's bounded scope, dependency, verification and required-evidence clauses; do not infer coverage from its title.
4. Reconcile the #1391–#1402 defect issues and #1338–#1365 / #1378–#1382 standards issues without duplication, including parentage and actual Project membership.
5. Assign a reasoned native/integrate/partner/defer/exclude disposition to manufacturing, full CRM, commerce, HCM, travel/expense, advanced logistics, enterprise planning/analytics, AI and sustainability capabilities.
6. Keep all unverified rows visible with a named evidence action; do not promote them based on issue closure or test inventory alone.

**Current reconciliation conclusion:** the major capability areas have existing issue families, and many concrete defects now have dedicated remediation issues. However, the exact CPA/SAP/NetSuite feature-to-AC crosswalk remains incomplete. It would be inaccurate to say every partially implemented or absent capability is already covered by a full-standard issue and exact AC.


## 13. Current-main refresh — route authority and standards baseline

**Refresh date:** 2 January 2027  
**Source baseline:** `a6e8f4e40ce25bf3d95947e21772089ae403e3e3` (current `main` at time of refresh).

### 13.1 Registry and domain inventory

The current registry and module-specification index still establish 13 first-party registry entries: Entry.Core plus 12 business domains, with 12 canonical module specifications. The registry still records two module scopes as implemented/verified (Stock and Loans) and eleven as partial/unverified. The registry remains a conservative module-level indicator, not a feature count.

### 13.2 Route-level action-authority implementation has materially advanced

The current main branch includes:
- Closed issue [#1137 — explicit action-level authorisation across all module API routes](https://github.com/chrissherlock/entry/issues/1137).
- Module-owned `route-authority.js` policy files for all eleven extracted satellite modules: Payables, Treasury, Leasing, Tax, Assets, Projects, Investments, Loans, Payroll, Receivables and Stock.
- `src/middleware/module-route-authority.js`, wired into the satellite app factories through `requireCapabilityNode` supplied by `src/app.js`.
- [`docs/security/route-authorisation-matrix.md`](../security/route-authorisation-matrix.md), which records route-level dispositions and explicit machine-signed/delegated-outbox/public-diagnostic exceptions.
- [`test/contracts/security/module-route-authority-coverage.test.js`](../../test/contracts/security/module-route-authority-coverage.test.js), which checks that discovered satellite API routes have a declared route-authority disposition and exercises allow/deny/undeclared middleware behaviour.

This is a significant platform/security capability improvement relative to the earlier source baseline. It must be reflected in competitive assessments of governance, least privilege and API controls. It does **not** establish that every business process is complete, nor does the existence of policy files alone prove every runtime request path has been independently tested end-to-end. #1137's closure and route-policy coverage are assurance evidence; they do not promote the module registry's overall completeness status by themselves.

**Test-harness limitation found during review:** the final loop in `module-route-authority-coverage.test.js` checks extra policy declarations using `routes.some((route) => route.method === rule.method && rule.path === rule.path)`. The second condition is tautological, so the test does not actually reject an extra/stale route-policy entry whose path is absent from the application route inventory. The first direction (every discovered route has exactly one rule) remains checked. Treat this as a narrow test-quality defect and do not describe the test as proving bidirectional route/policy parity until corrected.

### 13.3 IFRS/AASB baseline has advanced

The current main version of [the IFRS & AASB conformance specification](../specs/ifrs-and-aasb-conformance.md) pins its detailed audit to `631c85a4` and reports:
- 0 standards conformant/complete.
- 17 standards partial.
- 23 standards non-conformant/incomplete.
- 14+ standards/scope items requiring explicit disposition.

The earlier audit's 21 non-conformant count is stale. The overall non-conformance warning remains explicit. The current specification also says 60+ live P0 defects, 45+ P1 violations/control failures, 40+ P2 gaps and 25+ P3 gaps at its forensic baseline, and links the expanded remediation set including #1391–#1402. These are specification-reported audit counts, not independently re-counted by this competitive review.

### 13.4 Issue reconciliation state

- [#1330](https://github.com/chrissherlock/entry/issues/1330) remains open at 0/5 verified gates; its canonical CPA feature-row crosswalk has not yet been completed.
- [#1137](https://github.com/chrissherlock/entry/issues/1137) is now closed, with route-level policy files and a route-authority coverage test present on main.
- [#1109](https://github.com/chrissherlock/entry/issues/1109) is closed and its canonical interaction catalogue is now available. This should be used as an additional source for cross-module process boundaries; it does not replace the CPA row-level crosswalk in #1330.
- Existing #1391–#1402 remain defect-level remediation owners, subject to their individual AC and current CI evidence. Do not infer fixed status from their existence.
- [#1404 — Correct bidirectional route-authority inventory assertion](https://github.com/chrissherlock/entry/issues/1404) now owns the narrow test-harness defect identified above; its ACs are open and no fix or test execution is claimed.

### 13.5 Audit limitation

This refresh inspected current-main source, route-policy architecture, the conformance specification and issue states. It did not execute application test suites or re-run the route-authority contract test. The identified tautological assertion therefore remains a source-review finding, not a reproduced failing test.


## 14. CPA curriculum issue crosswalk

The course/topic-to-issue mapping is now published in [CPA Curriculum Capability Crosswalk](cpa-capability-crosswalk.md). It uses the supplied CPA map, records candidate module AC owners and defect-level issues #1391–#1404, and distinguishes ERP product gaps from academic/CPA education requirements.

This is a preliminary crosswalk: the source CPA map is pinned to `fb9cbeed`, whereas this audit is pinned to current main `2300ccb`. Exact AC coverage has not yet been verified row by row. [#1330](https://github.com/chrissherlock/entry/issues/1330) remains open at 0/5 gates; no issue in the coordination workstream is marked complete by publishing the preliminary crosswalk.


## 15. Business Action Lineage and end-to-end report implementation — current-main refresh

**Current main:** `aef5bf39460584fbeadbb848538e4691efc0c142` (2 January 2027).  
**Implementation PRs:** [#1406 — Deliver business action lineage and end-to-end reports](https://github.com/chrissherlock/entry/pull/1406) and [#1408 — Prove mounted business action lineage end to end](https://github.com/chrissherlock/entry/pull/1408), both merged.  
**Owning issue:** [#1127](https://github.com/chrissherlock/entry/issues/1127), closed at 5/5 verified.

The current main branch materially advances the cross-module audit and provenance architecture:

- A durable `ba_<uuid>` Business Action ID is created for root user-initiated business commands, distinct from request, trace, event, outbox, inbox and journal identifiers.
- The ERP tenant database stores root action metadata and append-only `business_action_evidence` pointers. Module databases, Books journals and external systems remain authoritative for their records.
- Module audit/request middleware publishes evidence pointers; the shared Books outbox adapter propagates `X-Business-Action-Id`.
- A read-only report engine resolves linked audit records, builds a causally ordered report, and records report-generation audit.
- Report access requires `audit.action_report.view` (or mapped legacy `audit.view`) and each evidence item is filtered independently by module read capability and `access_tier`. Restricted evidence is disclosed as incomplete rather than leaked.
- The audit-trail UI now exposes **View action report**.

The canonical specification is [Business Action Lineage and Reporting](../specs/business-action-lineage-and-reporting.md); the accepted architecture decision is [ADR-0041](../adr/0041-business-action-lineage-registry-and-report.md). The implementation is a meaningful improvement to Entry's auditability, explainability and initiating-principal lineage. It should replace the older blanket statement that initiating-human provenance is not durably linked to cross-module reporting.

**Acceptance qualification:** PR #1408 closes the former synthetic-evidence limitation by testing mounted Payables and Stock requests through real outbox delivery, Books inbox/journal reconciliation and action-report navigation. The 7 targeted lineage tests passed; the broader audit/outbox/Payables regression run passed 68 tests; compatibility passed 19/19; lint and AI-directive lint passed; exact-head CI passed 22/22. The issue is closed at 5/5 verified. This evidence covers the tested representative workflows, not every module, adapter or external integration.

Additional known limitations in the normative specification:
- Background workers without an active business-action context create independent system actions unless the causal ID is explicitly supplied.
- External confirmation evidence appears only when an adapter publishes it.
- Legacy audit rows without linked business-action evidence return `404 NO_BUSINESS_ACTION_LINKED`; lineage is not fabricated.

**Verification evidence:** #1406 records 27 audit/outbox/Books/lineage tests, `npm run lint`, `npm run lint:ai-directives` and exact-head CI run [53280598779](https://github.com/chrissherlock/entry/actions/runs/53280598779) passing 22/22. This verifies the implemented report and registry layers; it does not replace the open mounted end-to-end gate.

### Competitive interpretation

Entry now has a durable business-action identity and read-only report architecture, not merely separate module audit stores and trace IDs. This strengthens the platform comparison with SAP and NetSuite for traceability and access-aware audit evidence. Do not claim universal end-to-end lineage for every real workflow until #1127 AC-05 is verified against mounted module/Books operations.
