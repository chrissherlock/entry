# CPA Curriculum Capability Crosswalk — Entry Issue Ownership

**Prepared:** 2 January 2027  
**Input:** `Entry_ERP_CPA_Curriculum_Capability_Map.docx` (Library copy; assessment commit `fb9cbeed311504fea31a1f05ca989a2e2e4b26be`)  
**Reconciliation baseline:** Entry `main` at `a6e8f4e40ce25bf3d95947e21772089ae403e3e3`  
**Coordination owner:** [#1330 — Reconcile every CPA capability-map gap against Entry module work](https://github.com/chrissherlock/entry/issues/1330)

## 1. Purpose and status

This is a **first-pass course/topic-to-issue crosswalk**, not completion of #1330. It preserves the distinction between:
- product capabilities that Entry should own;
- partial workflows that have candidate module owners;
- absent capabilities that may be appropriate for integration, partnership, deferral or exclusion;
- CPA education, professional experience and academic subject matter that are not automatically ERP product requirements.

The supplied CPA map is pinned to `fb9cbeed`, while the current Entry baseline used here is eight commits newer. Its classifications therefore require revalidation against current source and tests before any row is promoted. In particular, the map's module table treats Loans as partial/unverified, whereas current main's canonical registry marks both Loans and Stock implemented/verified within their declared module scopes.

**Coverage rule:** a module-level issue or a broad AC heading is a *candidate owner*, not proof that a specific topic is covered. The final #1330 register must cite the exact AC and its verification evidence. Where this crosswalk says “candidate”, AC-02 review is still required.

**Source row inventory:** the detailed topic/variant/experience/capstone tables in the supplied map contain **149 rows**: 25 marked implemented, 86 partially implemented and 38 not implemented. Thus **124 rows are not fully implemented**. This is not a count of 124 ERP product gaps: the rows include academic, CPA experience and capstone requirements that need an explicit product-scope disposition. This first-pass crosswalk groups rows by course and candidate owner; stable per-row identifiers and exact AC-by-AC verification are still outstanding, so #1330 AC-01/AC-02 are not complete.

## 2. Existing module owners and granular AC vocabulary

| Domain | Existing owner | Relevant ACs |
|---|---|---|
| Books | [#1029](https://github.com/chrissherlock/entry/issues/1029) | AC-02 posting lifecycle; AC-03 accounting rules/controls; AC-04 periods/ledger controls; AC-05 statements/reporting; AC-06 subledger reconciliation; AC-07 tax/currency; AC-08 UI/E2E |
| Payables | [#1030](https://github.com/chrissherlock/entry/issues/1030) | AC-02 supplier; AC-03 POs/receipts; AC-04 invoice/matching; AC-05 approvals/batches; AC-06 Treasury settlement; AC-07 reporting/reconciliation; AC-08 UX/E2E |
| Receivables | [#1031](https://github.com/chrissherlock/entry/issues/1031) | AC-02 customer/credit/invoicing; AC-03 receipts/applications; AC-04 collections; AC-05 statements/plans; AC-06 credit/bad debt; AC-07 reporting/workbench; AC-08 reconciliation |
| Treasury | [#1032](https://github.com/chrissherlock/entry/issues/1032) | AC-02 statements; AC-03 matching/reconciliation; AC-04 payment execution; AC-05 balances; AC-06 forecasts/deposits; AC-07 settlement integrations; AC-08 workbench/controls |
| Loans | [#1033](https://github.com/chrissherlock/entry/issues/1033) — closed | AC-02 facility; AC-03 interest/offset; AC-04 lender reconciliation; AC-05 accounting; AC-06 AASB 9 modification; AC-07 disclosures; AC-08 E2E |
| Leases | [#1034](https://github.com/chrissherlock/entry/issues/1034) | AC-02 commercial lifecycle; AC-03 AASB 16; AC-04 novated deeds; AC-05 vehicle tax; AC-06 Payroll integration; AC-07 Books posting; AC-08 E2E |
| Payroll | [#1035](https://github.com/chrissherlock/entry/issues/1035) | AC-02 employee records; AC-03 statutory calculations; AC-04 payroll run; AC-05 payslips; AC-06 STP; AC-07 Books/clearing; AC-08 payment/Lease integration |
| Stock | [#1036](https://github.com/chrissherlock/entry/issues/1036) — closed | AC-02 inventory transactions; AC-03 valuation/costing; AC-04 warehouse/UoM; AC-05 landed cost/stocktakes; AC-06 shrinkage/expiry; AC-07 Books; AC-08 workbench/reporting |
| Tax | [#1037](https://github.com/chrissherlock/entry/issues/1037) | AC-02 periods/amendments; AC-03 BAS/GST; AC-04 FBT/RFBA; AC-05 CGT; AC-06 integrations; AC-07 review packs/settlement; AC-08 UX/E2E |
| Assets | [#1038](https://github.com/chrissherlock/entry/issues/1038) | AC-02 acquisition; AC-03 CIP; AC-04 depreciation; AC-05 disposal; AC-06 impairment/revaluation; AC-07 Books/reporting; AC-08 E2E |
| Projects | [#1039](https://github.com/chrissherlock/entry/issues/1039) | AC-02 project/contract/WBS; AC-03 budgets/cost capture; AC-04 CapEx/OpEx; AC-05 WIP/revenue; AC-06 EVM/profitability; AC-07 abandonment/corrections; AC-08 Books/Assets |
| Investments | [#1040](https://github.com/chrissherlock/entry/issues/1040) | AC-02 corporate actions; AC-03 distributions; AC-04 CGT/tax lots; AC-05 fixed income; AC-06 multicurrency; AC-07 Books/Tax; AC-08 workbench/E2E |
| Entry.Core | [#1329](https://github.com/chrissherlock/entry/issues/1329) | AC-02 identity/authorisation/approvals; AC-03 audit/diagnostics; AC-04 integration/workflow infrastructure; AC-05 ownership/disposition; AC-06 docs/registry/remediation |

### Defect-level owners that must be cross-referenced

| Issue | Relevant topic clusters |
|---|---|
| [#1391](https://github.com/chrissherlock/entry/issues/1391) | Shared financial precision, ISO-4217 minor units, fixed-point calculations and date cut-offs |
| [#1392](https://github.com/chrissherlock/entry/issues/1392) | Books CoA, account taxonomy, entity and book setup |
| [#1393](https://github.com/chrissherlock/entry/issues/1393) | Books statements, dimensional reports, trial balance, period close and voiding |
| [#1394](https://github.com/chrissherlock/entry/issues/1394) | Bank reconciliation, recurring journals, bank rules and budgets |
| [#1395](https://github.com/chrissherlock/entry/issues/1395) | Legacy Books route containment, commercial IDOR and monetary helper |
| [#1396](https://github.com/chrissherlock/entry/issues/1396) | Assets impairment/disposal, depreciation, reversal locks and SoD |
| [#1397](https://github.com/chrissherlock/entry/issues/1397) | Payroll obligations, leave accounting, PAYG/SG statutory engine and SoD |
| [#1398](https://github.com/chrissherlock/entry/issues/1398) | Loan EIR/modification, floating resets, day-count, audit rounding and covenants |
| [#1399](https://github.com/chrissherlock/entry/issues/1399) | Lease exemptions, CPI/sublease/advance, period-end and novated tax |
| [#1400](https://github.com/chrissherlock/entry/issues/1400) | Projects PoC/WIP, Stock write-off, AP/AR GST and BAS |
| [#1401](https://github.com/chrissherlock/entry/issues/1401) | FX revaluation, JPY precision, Treasury currency netting, Investments and consolidation |
| [#1402](https://github.com/chrissherlock/entry/issues/1402) | Books UI/report exports, contra-asset KPIs, Tax dropdowns and currency display |
| [#1404](https://github.com/chrissherlock/entry/issues/1404) | Bidirectional route-authority inventory test assertion |

These defect issues are all open with unchecked acceptance gates at the time of review. They are not proof that the underlying defects have been fixed.

## 3. Course/topic crosswalk

The rows below include the CPA map's partial and not-implemented topics. “Candidate owner” means the exact AC coverage still needs to be inspected and confirmed under #1330 AC-02.

| CPA course | Partial product topics and candidate owners | Not implemented / product-scope disposition |
|---|---|---|
| **4. Foundations of Accounting** | Source documents/evidence — Books #1029 AC-08; accruals/prepayments/depreciation — Books #1029 AC-03/04, Assets #1038 AC-04, #1396; internal controls — Core #1329 AC-02/03 and Books #1029 AC-03 | CPA theory, judgement and full course delivery are educational scope, not default ERP product requirements. |
| **5. Financial Accounting and Reporting (Foundation)** | Asset/liability accounting — Books #1029 AC-03/06 plus Assets #1038 AC-02–07, Leases #1034 AC-03/07, Loans #1033 AC-05/06, Investments #1040 AC-04–07; revenue recognition — Books #1029 AC-02/03/05, Receivables #1031 AC-02/03, Projects #1039 AC-05; fixed assets — #1038 AC-02/04/05/06/07 and #1396; lease accounting — #1034 AC-03/07 and #1399; financial instruments — Loans #1033 AC-05/06 and #1398, Investments #1040 AC-05/06 and #1401; accounting theory/complex reporting — Books #1029 AC-03/05/07 | Group consolidation/intercompany — Books #929, #1029 AC-05/06 and standards issues #1345/#1346; complex disclosure gaps — #1337 programme and relevant standards children. Do not mark complete from a consolidation model or report helper alone. |
| **6. Management Accounting (Foundation)** | Cash forecasting — Treasury #1032 AC-06 and Books #1029 AC-05; job/project costing — Projects #1039 AC-03/05/06 and #1400 AC-01; customer/product profitability — Receivables #1031 AC-07, Books #1029 AC-05 and #1393 AC-01; dashboards — Books #1029 AC-05/08 and #1402 | Cost-volume-profit/contribution analysis and standard costing/variance analysis have no exact existing owner proven by this review. These require an explicit native/integrate/defer/exclude decision under #1330 AC-04 before issue creation. |
| **7. Business Finance (Foundation)** | Debt/interest — Loans #1033 AC-02/03/06 and #1398; investments/securities — Investments #1040 AC-02–07 and #1401 AC-03; FX — Books #1029 AC-07, #1391 AC-02/03 and #1401 AC-01; working capital/cash — Treasury #1032 AC-05/06; NPV/lease-vs-borrow — Leases #1034 AC-03 and Projects #1039 AC-06 | WACC/capital-structure, portfolio/market risk and broad financial-market models have no exact product owner established. Treat as product-scope decisions, not automatic feature issues. |
| **8. Economics and Business Statistics** | Operational forecasting and sensitivity — Treasury #1032 AC-06, Books #1029 AC-05 and #1394 AC-04 | Economic indicators, supply/demand modelling, statistics/probability and econometrics are primarily academic/analytics subject matter. #1330 AC-04 must explicitly disposition them; no economic education product is implied. |
| **9. Business and Company Law** | Entity setup/governance — Core #1329 AC-02/05 and Books #1029 AC-01/03; commercial contract and transaction workflows — Payables #1030 AC-03/04, Receivables #1031 AC-02 and Leases #1034 AC-02/04; payroll obligations — Payroll #1035 AC-03/06 and #1397 | Insolvency/consumer-law case management and legal research/advice are not established ERP modules. Default to explicit out-of-scope or partner decision unless product strategy says otherwise. |
| **10. Ethics and Governance** | Identity/access, SoD and approvals — Core #1329 AC-02; route authority #1137 (closed); audit/provenance #1329 AC-03 and existing #1102/#1103/#1128; regulatory reporting — Tax #1037 AC-02/03/07, Books #1029 AC-07 and IFRS/AASB programme | Ethical decision training, whistleblowing and board committee operating systems are not established. Disposition as governance product, integration or out of scope under #1330 AC-04. |
| **11. Strategic Management Accounting** | Budgets/forecasts — Books #1029 AC-05 and #1394 AC-04; project costing — Projects #1039 AC-03/06 and #1400 AC-01; inventory costing — Stock #1036 AC-03/05/06 and #1400 AC-02; decision analysis/variance/responsibility accounting — Books #1029 AC-05, Projects #1039 AC-03/06 and Treasury #1032 AC-06; executive reporting — Books #1029 AC-05 and #1393/#1402 | Balanced scorecard, strategy maps and board-level narrative have no exact owner established. Product disposition required; do not assume that operational dashboards are a full strategic performance-management suite. |
| **12. Financial Reporting** | Period close — Books #1029 AC-04 and #1393 AC-03; asset/lease/inventory/debt accounting — #1038, #1034, #1036, #1033 plus #1396/#1398/#1399/#1400; FX — #1029 AC-07 and #1391/#1401; consolidation — #929, #1345/#1346 and #1401 AC-04; financial analysis — Books #1029 AC-05 and #1393 AC-01 | Complex statutory disclosures and sustainability reporting are not established. Standards programme #1337 and its children owns accounting-standard remediation; #1365 and #1382 carry sustainability/scope decisions. |
| **13. Global Strategy and Leadership** | Strategy execution, organisational change and global analysis are only adjacent to current release governance, reporting, multi-currency and jurisdiction settings; no complete strategy module is established | Strategic/competitive analysis, leadership development, executive board communication and CPA capstone learning are not ERP capabilities by default. Explicitly disposition under #1330 AC-04. |
| **14. Australia Taxation** | BAS/GST, workpapers, FBT/RFBA, PAYG, CGT and deductions — Tax #1037 AC-02–07; Payroll #1035 AC-03/06 and #1397 AC-02; Leases #1034 AC-05 and #1399 AC-03; Investments #1040 AC-04/07 and #1401 AC-03; Books #1029 AC-07; defects #1400 AC-03/04 | Individual/company tax returns and ATO lodgement are not established. These are material Australian product questions; #1037 is the lifecycle owner but exact AC coverage is not yet proven. Do not create duplicates before #1330 AC-02 and standards issues #1337/#1380 are reconciled. |
| **15. Australia Taxation — Advanced** | Tax governance/uncertain tax positions — Tax #1037 AC-02/07 and Core #1329 AC-03 | Tax consolidation, TOFA, restructures/rollovers, transfer pricing, treaties, trust taxation, anti-avoidance and advanced tax research have no exact end-to-end product owner established. Reconcile standards/tax scope with #1381/#1382 and #1330 AC-04 before deciding native versus specialist integration. |
| **16. Advanced Audit and Assurance** | Audit trail/evidence, tamper-evident chain, SoD and selected control-account reconciliation — Core #1329 AC-02/03, Books #1029 AC-03/06, and existing audit/provenance issues #1102/#1103/#1128 | External audit engagement planning, materiality, sampling, substantive testing, workpapers and opinions are not current Entry ERP capabilities. Treat as a distinct audit-practice product decision, not an automatic extension of the ERP audit trail. |
| **17. Financial Risk Management** | Liquidity/cash forecast — Treasury #1032 AC-05/06; interest/debt/covenants — Loans #1033 AC-02/03 and #1398 AC-02/04; FX — #1391/#1401; credit — Receivables #1031 AC-02/06 and Loans #1033 AC-07; collateral/hedge records — Loans #1033 AC-02/07 and Investments #1040 AC-05/06 | Derivative valuation/hedge effectiveness, VaR and full quantitative market-risk models have no exact owner established. Existing hedge/collateral records do not prove valuation or hedge-accounting capability. Product-scope decision required. |
| **18. Digital Finance** | Automation/workflow — Core #1329 AC-04, module owners and #1394; analytics — Books #1029 AC-05 and #1393/#1402; OCR/evidence — Books #1029 AC-08; cybersecurity/access — Core #1329 AC-02/03, #1137 and #1404; cloud/vendor integration — Core #1329 AC-04 and #1109; digital payments/open banking — Treasury #1032 AC-04/07 and Payables #1030 AC-06 | Blockchain/tokenisation and AI/ML finance products are not established. Decide explicit exclusion, integration or future product investment; offline OCR is not AI/ML. |
| **19. Contemporary Business Issues** | Digital disruption, governance and business-model workflows — Core #1329 AC-02–04, module lifecycle issues and #1109 catalogue | ESG/climate/emissions, geopolitical-risk intelligence, stakeholder-impact reporting, people/culture analytics and advisory-case management are not established ERP capabilities. Sustainability standards/scope #1365/#1382 and #1330 AC-04 require explicit disposition. |
| **20. Local taxation variants** | Australian GST/BAS and selected FBT — Tax #1037 AC-03/04; selected NZ/UK/US indirect-tax presets — Books #1029 AC-07 and Tax #1037 AC-03 | Full NZ/UK/US income-tax, payroll, filing and tax-agent suites, and Singapore/Malaysia/Hong Kong statutory engines are not established. Do not equate a selectable tax code/preset with jurisdictional compliance. |
| **21. CPA professional experience requirement** | Existing operational activity can produce evidence, but no CPA skill mapping, diary, supervisor sign-off or competency claim workflow is established | CPA-specific experience portfolio and mentor verification are not default ERP scope. #1330 AC-04 should record explicit defer/exclude/partner disposition. |
| **22. Applied capstone projects** | Business setup, year-end close, management reporting, tax file, simulated audit, acquisition analysis, governance controls and digital transformation are composite scenarios drawing on #1029–#1040, #1329 and defect issues #1391–#1402 | Board-level strategic case and formal CPA examiner marking/assessment are not established. Do not create one issue per capstone: map each real product feature to its owning module and treat teaching/assessment separately. |

## 4. Findings requiring special reconciliation

1. **Stale source baseline:** the CPA map is pinned to `fb9cbeed`, while current main is `2300ccb`. Refresh all row statuses before issue creation.
2. **Loans status correction:** current main registry marks Loans implemented/verified within its stated specialist scope. The CPA map's registry summary says only Stock is verified. Correct the map/crosswalk; do not reopen #1033 without contradictory evidence. Defect-level #1398 remains open and is separate from module-level scope.
3. **Financial reporting contradictions:** the CPA map describes group reporting as partial, while the accounting reporting specification excludes full intercompany consolidation. #929, #1345/#1346 and #1401 AC-04 must be checked against actual production behaviour.
4. **Standards defects versus module lifecycle:** #1337 and children own statutory recognition/measurement/presentation/disclosure defects; #1029–#1040 own module lifecycle. Both should be cross-linked where relevant, not collapsed into one owner.
5. **Product scope versus CPA learning:** economics, law, strategy, leadership, external audit engagement execution, CPA experience tracking and teaching/examination are not automatically ERP feature commitments.
6. **Defect issues are not completed features:** #1391–#1402 are open remediation work with unchecked gates. They must be reflected as current known defects, not as completed coverage.

## 5. Current coverage verdict

- **Existing candidate ownership is broad:** every operational module has a lifecycle issue, and many recently discovered defects have narrower remediation issues.
- **Exact feature-to-AC coverage is not yet proven:** this document identifies candidate owners and AC families, but #1330 AC-02 must inspect each relevant AC's scope, dependencies, verification and required evidence.
- **Some product-relevant gaps may be unowned:** cost-volume-profit, standard costing, advanced financial-risk models, full income-tax returns/lodgement, advanced tax regimes, external audit engagement execution and enterprise strategy/reporting need product decisions and, if approved, separate issues.
- **Many curriculum topics should not become Entry ERP issues:** formal CPA teaching, examinations, professional experience, economics education, legal research, leadership development and board-strategy coursework require explicit disposition.
- **No claim of completion:** #1330 remains the authoritative reconciliation and must not be marked complete until every original CPA map row has a unique disposition and exact owner/evidence link.

## 6. Required next execution

1. Refresh the source/status evidence for every topic against current main.
2. Inspect the candidate issue AC bodies and record exact coverage or uncovered row IDs.
3. Reconcile the standards programme (#1337 and children) against module issues, avoiding duplicate ownership.
4. Apply #1330 AC-04 to every curriculum-only or unapproved optional capability.
5. Only after the above, create separate full-standard issues for confirmed, actionable, unowned Entry product gaps.
6. Publish final row counts by status, domain, issue owner and disposition, then verify #1330 AC-05.



## 7. Business Action Lineage update

Current main `a6e8f4e40ce25bf3d95947e21772089ae403e3e3` includes PR #1406 and the durable Business Action ID/report architecture tracked by #1127. AC-01 through AC-04 are verified; AC-05.1 remains **NOT VERIFIED** because the current report test uses manually registered synthetic in-memory evidence rather than a mounted module HTTP → persisted outbox → Books receiver workflow.

The crosswalk's governance/audit candidates should therefore include:
- #1102, #1103 and #1128 — closed provenance and module audit coverage prerequisites.
- #1127 — open business-action lineage/report implementation, 4/5 gates verified; real mounted end-to-end proof remains outstanding.
- #1137 — closed action-level route-authority work.
- #1404 — open reverse-direction route-policy test defect.

Do not describe #1127 as complete or claim all module-to-Books action reports have been proven end-to-end until its final gate is verified.
