# Entry GitHub Issue Triage and Dependency-Ordered Remediation Roadmap

<!-- lifecycle-metadata -->
> **Status:** `Proposed`
> **Owner:** entry.erp
> **Updated:** 2026-12-20
> **Roadmap Stage:** Cross-cutting issue triage and delivery sequencing
> **Baseline:** `main` at `2f94890e1e1d9cd82f9a2d562f3251d13017760a` (historical inventory)
> **Status Revalidated:** 2026-12-20 against the subsequent merged work in PRs #237 and #238.

This is the delivery companion to the [Unified Module Architecture & Implementation Roadmap](2026-12-10-entry_erp_unified_roadmap.md). The master roadmap describes the intended product architecture; this document orders the currently open GitHub work needed to make that architecture dependable.

The sequence is dependency-led, not a promise that every issue in a wave must finish before any work in the next wave starts. Parallel work is permitted where contracts and ownership are stable. Issue closure is not evidence of capability completion: each item must meet its own acceptance criteria and the cross-module evidence gates below.

**Live GitHub execution tracker:** [#240 — Entry ERP dependency-ordered engineering remediation tracker](https://github.com/chrissherlock/entry/issues/240). The meta-issue is the operational checklist of all 44 issues open when it was created; this document remains the detailed source for sequencing rationale, scope boundaries and evidence requirements.

## 1. Triage rules

1. **Books remains the sole financial system of record.** Operational modules own operational facts and schedules; Books owns accounts, posting rules, journal construction, periods, authoritative balances and financial reporting.
2. **Fix containment and security defects before broadening capability.** A specialist feature must not be built on an invalid permission combination, an unclear posting boundary or an unsafe recovery model.
3. **Set shared contracts before implementing every module independently.** Monetary representation, trusted posting, outbox delivery, idempotency, event versioning, retry/reversal and reconciliation must be coherent.
4. **Distinguish implemented, partially implemented and verified.** A route, handler, spec, closed issue or passing unit test alone does not prove a complete operational-to-Books workflow.
5. **Keep scope evidence-based.** A Books handler is not proof of a producer; a UI control is not proof of a valid accounting operation; a dispatched event is not proof of bank settlement.
6. **Use characterization tests before structural refactors.** No large-file or directory refactor should be allowed to obscure accounting or authorization changes.
7. **Preserve explicit constraints and unsupported scope.** In particular, do not claim statutory payroll, complete banking connectivity, broad investment corporate actions or enterprise inventory valuation until those capabilities are independently evidenced.

## 2. Immediate issue hygiene

| Issue | Triage disposition | Reason / action |
|---|---|---|
| [#136](https://github.com/chrissherlock/entry/issues/136) | Close as duplicate of completed [#139](https://github.com/chrissherlock/entry/issues/139) | The repository now has a GitHub Actions workflow for PRs and main, clean `npm ci`, Node tests, isolated outbox/Receivables tests and Playwright browser acceptance. #136 repeats the original CI-infrastructure request. Remaining gaps belong in specific test/release-gate issues, not a second CI issue. |
| [#208](https://github.com/chrissherlock/entry/issues/208) | Close as implemented | `playwright.config.js`, `tests/browser/`, `docs/testing/playwright-browser-tests.md`, the pinned Playwright CI container and `npm run test:e2e` are present on the baseline. New browser coverage belongs in workflow-specific issues such as #140 and #154. |
| [#135](https://github.com/chrissherlock/entry/issues/135) | Keep open; revalidate and narrow | It overlaps completed #138, but must be checked against the current integration suite. Retain only concrete business transitions still invoked without persisted-state, outbox/Books or rejection assertions. Do not close it solely because #138 is closed. |
| [#243](https://github.com/chrissherlock/entry/issues/243) | Open — parallel test-suite architecture review | Inventory and consolidate tests without duplicating #135 transition-strengthening, #140 module acceptance scenarios, #129 contract conformance or #154 accessibility coverage. |
| [#157](https://github.com/chrissherlock/entry/issues/157) | Closed as completed by PR #238 | The UX-plan references and lifecycle governance drift were corrected; the master roadmap was reconciled with ADR-0008 ownership and the currency-aware fixed-point model. The lifecycle governance tests were repaired and expanded. |
| [#161](https://github.com/chrissherlock/entry/issues/161) and [#162](https://github.com/chrissherlock/entry/issues/162) | Consolidate into one tracked refactor | Same `createApp` extraction objective and overlapping implementation plan. Compare both descriptions, retain the more complete acceptance checklist, and close the other as duplicate with a cross-link. |
| [#165](https://github.com/chrissherlock/entry/issues/165) | Keep as historical parent; re-scope to remaining capability evidence | The Receivables satellite and major AR adjustments/reconciliation work have landed, including #187. The original broad Order-to-Cash scope must not be treated as wholly outstanding. Track remaining reversals/reapplication, communications, remittance matching, payment plans and collections reporting under #169 and focused child issues. |
| [#143](https://github.com/chrissherlock/entry/issues/143) | Closed as completed by PR #237 | Specialist-role tier compatibility and inactive-tier SoD validation now fail closed, with regression coverage. |
| [#134](https://github.com/chrissherlock/entry/issues/134) | Closed; retain as completed baseline | Stable cross-module idempotency work is closed. Verify its guarantees in the #129 conformance suite; do not reopen a duplicate implementation task without new evidence. |
| [#187](https://github.com/chrissherlock/entry/issues/187) | Closed; completed | Debit memos, late fees, Books reconciliation, documentation and keyboard/focus acceptance were merged. Do not include it in the remaining AR backlog. |

The CI and Playwright dispositions are confirmed by the repository tree and workflow configuration. #143 was completed in PR #237 and #157 in PR #238; both issues are closed. The remaining dispositions above are triage decisions; issue descriptions should be updated only after their specific residual acceptance criteria have been checked.

## 3. Dependency-ordered delivery waves

### Wave 0 — Containment, source-of-truth and backlog hygiene

**Objective:** Remove known authorization defects and stale planning assumptions before expanding the system.

- **#143 — RBAC inactive-tier/domain-role validation (completed in PR #237).** Invalid tier/domain-role combinations now fail closed; Payables SoD helpers reject `none` and `viewer` tiers, with specialist-role regression coverage.
- **#157 — Documentation/lifecycle drift (completed in PR #238).** Stale UX-plan references and roadmap ownership/precision contradictions were corrected; lifecycle governance tests now cover the reconciled planning documents.
- **#136 / #208 / #161–#162 / #135 / #165.** Apply the issue hygiene dispositions above; do not leave duplicate or misleading broad scopes in the active backlog.

**Exit:** The duplicate CI and createApp refactor scopes are identified; the RBAC containment work (#143) and planning-document corrections (#157) are complete; the master roadmap reflects current ownership and currency-aware precision policy.

### Wave 1 — Architectural authority and capability model

**Parallel quality workstream:** [#243 — Test-suite architecture review and consolidation](https://github.com/chrissherlock/entry/issues/243) may proceed alongside Wave 1. It establishes inventory, overlap/gap analysis and target test conventions; it must preserve the distinct delivery scopes of #129, #135, #140 and #154.

**Objective:** Agree who owns each fact, capability, identity and store before cross-module implementation.

Recommended order:

1. **#127 — Books-native versus satellite ownership.** Establish operational owner, accounting-policy owner, posting mechanism, control account, reconciliation owner and correction path for every capability. This is the foundation for all later module contracts.
2. **#125 — Evidence-based module lifecycle registry.** Separate module availability, capability completeness and verification status. Tie status to registered routes, migrations, contracts, tests and recovery evidence.
3. **#128 — Deployment/database/identity topology.** Document store ownership, transaction boundaries, backup/restore, migrations, tenant scoping and supported deployment profiles.
4. **#124 — Reconcile ADRs, specifications and roadmap.** Do this after the ownership, lifecycle and topology decisions are agreed; otherwise it will simply rewrite contradictions that reappear.
5. **#156 — Investment staged-delivery plan.** Align the detailed investment plan with the approved staged scope and explicitly keep deferred derivatives, hedge accounting, GIPS and external OLAP out of scope unless separately approved.
6. **#211 — Catalog database inventory.** Implement only after #128 defines the catalog boundary and #133 establishes the relevant capability-level authorization. Catalog administration must not be inferred from ordinary ERP owner/admin duties.

**Exit:** One evidence-backed module/ownership/lifecycle model, one supported topology description and one consistent normative document set.

### Wave 2 — Security, authorization and auditability

**Objective:** Ensure every sensitive action is authorized and attributable before completing high-risk workflows.

Recommended order:

1. **#143** was completed in PR #237; its inactive-tier and specialist-role validation is a prerequisite now satisfied.
2. **#285 — Fail-closed ERP role provisioning (P0).** Remove the caller-side inferred operational-role fallback so missing module mappings remain `none`; preserve ERP/IAM administration separately from module authority. This was discovered by testing the effective Catalog → Books → ERP provisioning boundary after the pure mapper fix in #142.
3. **#145 — Reconcile legacy flat permissions with ADR-0012 module grants.** Define one authoritative effective-permission calculation and explicit compatibility/migration behaviour, consuming the effective-grant seeding correction in #285.
4. **#133 — Capability-level authorization matrix.** Build on the unified permission model; cover read/create/amend/submit/approve/execute/post/reverse/reconcile/export/admin and sensitive-data visibility across all modules.
5. **#158 — TOTP MFA and privileged-action step-up.** Depends on stable identity/session and privileged-action boundaries from #128/#133. Include recovery, replay protection, rate limiting and auditable enrolment/reset.
6. **#178 — External-support trace redaction.** Build on the existing correlated trace/export facility; default to fail-closed allowlisted fields and test against credentials, identifiers, financial data and infrastructure details.
7. **#185 — Receivables actor attribution.** Add durable actor and before/after audit records for receipts, applications and credit-hold changes. This is a financial audit requirement, not a substitute for request tracing.

**Exit:** Effective permissions are unambiguous; SoD and privileged actions are enforced server-side; sensitive operations have durable human/system attribution; external diagnostics have a separately tested privacy boundary.

### Wave 3 — Shared accounting arithmetic and integration contracts

**Objective:** Establish the invariants every financial module must obey.

1. **#126 — Currency-aware fixed-point monetary model.** This is a foundational accounting dependency. Inventory all representations and conversion boundaries first; specify currency exponents, entered/intermediate precision, rates, tax, allocations, FX, rounding points, persistence and JSON serialization. Migrate Books boundaries before subledgers. Do not encode the old master-roadmap “integer cents everywhere” statement as the target model.
2. **#155 — Exact Lease/Loan PV and EIR calculations.** Migrate float-based present-value, annuity, NPV and effective-interest calculations onto the approved #126 model. Test against independently calculated reference cases, including long terms, small rates and irregular periods.
3. **#129 — Cross-module command/event/outbox conformance.** Define and enforce trusted producer identity, versioned envelopes, event schemas, durable idempotency, transactional outbox, lease/claim/ordering, acknowledgement validation, retries, rejection, replay, reversal and reconciliation. Use #134 as an existing baseline and add conformance tests for every producer/consumer.
4. **#135 — Transition-level integration assertions.** After #129's contract is fixed, close remaining gaps in persisted-state, event-delivery, Books journal and negative-path assertions. Explicitly reconcile with #138 and the recently merged Receivables tests.
5. **#140 — First-party module acceptance catalogue.** Define repeatable business scenarios and evidence requirements for each supported module. The catalogue should state partial/unsupported scope instead of treating route existence as completion.

#126 and the contract design in #129 can be investigated in parallel, but module migration and conformance sign-off must use the approved monetary and event contracts.

**Exit:** One monetary policy and one tested module integration contract; each business transition has persisted-state and downstream accounting evidence.

### Wave 4 — Complete operational-to-Books lifecycles

**Objective:** Complete financial workflows in dependency order, with shared foundations from Waves 1–3.

#### 4A. Cash evidence and settlement

- **#132 — Treasury bank-feed, payment-execution and settlement lifecycle** is the parent workstream.
- **#197 — CSV statement import and matching** is a child deliverable and should precede any workflow that claims bank-cleared status. Imported statement lines need durable provenance, duplicate detection, deterministic matching and review.
- **#229 — Payables supplier payment and settlement** depends on #126, #129, #132/#197 and #133/#145. Payables owns payable/payment-batch workflow; Treasury owns external execution and bank evidence; Books owns AP/cash journals.
- Treasury's existing virtual savings buckets and cash-management functionality remain valid; they do not substitute for bank statement provenance or settlement.

#### 4B. Assets, Stock and Projects

- **#228 — Complete fixed-asset disposal accounting.** Depends on #126 and #129. Books must derecognise gross cost and accumulated depreciation and recognise proceeds and gain/loss; asset status changes only after Books acknowledgement.
- **#141 — Stock valuation/accounting scope.** Establish supported costing, FIFO layers, returns, adjustments, negative-stock policy, landed costs, goods-in-transit and period cut-off before claiming perpetual inventory accounting.
- **#232 — Projects WIP and asset capitalisation.** Depends on #126, #129 and #228's agreed Assets hand-off. Prevent duplicated WIP/asset recognition and reconcile project cost, WIP, asset additions and Books.

#### 4C. Lease, Loan, Investments and Payroll

- **#230 — Lease lifecycle posting contracts.** Depends on #126, #129 and #155. Verify emitted producer events separately from Books-only handlers; cover commencement, scheduled payments, remeasurement/modification and termination.
- **#231 — Loan lifecycle posting contracts.** Depends on #126, #129 and #155. Explicitly reconcile principal/interest allocation to the amortisation schedule; include supported drawdown, accrual, repayment, reclassification and extinguishment.
- **#233 — Investment disposal/dividend/corporate-action contracts.** Depends on #126 and #129. Define supported instruments, tax lots, fees, withholding tax, partial disposals, return of capital and reconciliation. Do not infer producer workflows from Books handlers.
- **#131 — Payroll statutory and Books lifecycle.** Define supported jurisdiction and tax-year/effective-date model before implementing statutory tables, super, leave, payslips and filings. Complete the durable posting lifecycle and reconcile liabilities; supplied withholding rates are not proof of statutory compliance.

#### 4D. Receivables remaining work

- **#165** remains the historical parent for the satellite; do not repeat completed foundation work.
- **#184 — Concurrency-safe customer credit limits.** Define exposure components and enforce atomically at invoice commitment/approval.
- **#185 — Actor attribution** is sequenced in Wave 2 because it is an audit foundation.
- **#169 — Remaining Order-to-Cash workflows.** Deliver reversal/reapplication, statements, dunning delivery, richer remittance matching, payment plans and collections reporting as individually testable capabilities.
- **#187 is complete** and is not a remaining dependency.

These domain workstreams may run in parallel once #126/#129 contracts are stable. #229 has a stronger dependency on Treasury bank evidence than the other module streams. #232 must coordinate with Assets; #230/#231 must share the same fixed-point engine and reference-test conventions.

**Exit:** Each supported operational lifecycle has a versioned producer contract, validated Books posting, idempotent recovery, auditable state transitions and as-of reconciliation.

### Wave 5 — Workbench UX and accessibility

**Objective:** Present stable business capabilities as coherent, role-aware workflows.

- **#146 — Profile-aware launcher names.** Small, low-risk shell correction; can proceed once the UX architecture remains stable.
- **#149 — Shared theme tokens, feedback and skip navigation.** Shared accessibility baseline for satellite workbenches.
- **#152 — Shared ERP header.** Implement the four-slot Workbench shell consistently; clearly distinguish entity, environment, workspace and presentation profile.
- **#150 — Replace manual outbox sync controls with business posting status.** Depends on #129's durable dispatch/acknowledgement/recovery semantics. Operators should see queued, processing, posted, rejected or needs-attention states—not manually dispatch implementation plumbing.
- **#151 — Accounting Configuration for Stock/Payroll defaults.** Depends on #127 ownership and the completed capability-gated settings model; remove routine GL account selection from operational forms.
- **#153 — Settings and onboarding information architecture.** Depends on #133 capability authorization; separate personal preferences, organisation, access and accounting configuration.
- **#147 — Reviewed Assets disposal/depreciation workflows.** Depends on #228's correct backend disposal contract and #133; no one-click accounting-impacting actions.
- **#148 — Investments tax-lot visibility and trade review.** Depends on #233's supported lot/cost-basis model.
- **#154 — Browser-level WCAG 2.2 AA coverage.** Run against canonical Workbench flows after the shared shell and workflow changes; include keyboard, focus restoration, contrast, live regions, forced colours and zoom/reflow.

UX work can proceed in parallel on independent shell primitives, but workflows must not expose actions before their backend permissions and accounting contracts exist.

**Exit:** Users see business state and permitted actions, all critical flows are keyboard-usable, and browser accessibility evidence is maintained in CI.

### Wave 6 — Catalog operations, legacy retirement and structural refactoring

**Objective:** Reduce operational and maintenance complexity only after replacements are proven.

- **#211 — Catalog database inventory** may be delivered after #128/#133, subject to its narrowly scoped catalog principal and read API.
- **#159 — Remove legacy operational surfaces.** First prove parity and profile routing for every affected workflow. Do not remove the live Personal-profile lease surface or Books workflows until replacement and migration evidence exists.
- **#160 — Split oversized modules.** Characterization tests first; extract one domain boundary at a time, preserving behaviour.
- **#161/#162 — Consolidate `createApp` refactor issue and implement incrementally.** Preserve middleware ordering, route registration and error semantics with HTTP regression tests.
- **#163 — Controller directory organisation.** Do after or alongside #160/#162 only where it reduces churn; this is a mechanical refactor, not an architectural prerequisite.

**Exit:** Legacy surfaces are removed only when replaced; refactors preserve externally observable behaviour and do not delay accounting/security work.

### Wave 7 — Production-readiness evidence gate

- **#130 — Production-readiness verification gate** is the final cross-cutting release decision, but its evidence matrix and test harness can be designed earlier.
- It consumes results from #126, #129, #133, #135, #140 and all relevant module workflows.
- The gate must test supported deployment profiles, clean install/upgrade, backup/restore, tenant isolation, security/SoD, accounting invariants, precision, failure recovery, observability, accessibility and reconciliation.
- A module or release is not production-ready merely because all associated issues are closed.

**Exit:** A repeatable, auditable release decision with explicit supported scope, test evidence, unresolved risks and operational runbooks.

## 4. Parallel work and critical path

The critical path is:

`#127 → #125/#128 → #124 → (#145, #133) → #126 → (#155, #129) → domain lifecycles → #135/#140 → #130`

This is a governance sequence, not a strict serial schedule. The following can proceed in parallel after their prerequisites:

- #178 trace-export redaction and #158 MFA after identity/security boundaries are agreed.
- #132/#197 Treasury bank evidence alongside #228 Assets and #141 Stock design after #126/#129 contracts are stable.
- #230/#231 Lease and Loan calculations can share #155 reference models.
- #233 Investments and #232 Projects can proceed with their own domain design, but must use common money/event contracts.
- Shared UX primitives #146/#149/#152 can be implemented while backend module workflows progress; accounting-impacting screens #147/#148 must wait for backend contracts.

## 5. Issue inventory by disposition

All 48 issues returned as open by GitHub search at the historical baseline commit are accounted for below. Dispositions for #143 and #157 have since been updated to reflect their completion in PRs #237 and #238; the table is not a claim that the historical open-issue count remains current.

| Issue | Workstream | Disposition |
|---|---|---|
| #124 | Architecture/documentation | Wave 1; reconcile after ownership, lifecycle and topology decisions |
| #125 | Module lifecycle registry | Wave 1; distinguish availability, completeness and verification |
| #126 | Monetary precision | Wave 3 foundational critical path |
| #127 | Books/satellite ownership | Wave 1 foundational decision |
| #128 | Deployment/database/identity | Wave 1 foundational decision |
| #129 | Cross-module contracts | Wave 3 foundational critical path |
| #130 | Production-readiness gate | Wave 7 evidence gate; design early |
| #131 | Payroll lifecycle | Wave 4C |
| #132 | Treasury lifecycle | Wave 4A parent |
| #133 | Capability authorization | Wave 2 |
| #135 | Integration assertions | Wave 3; narrow against #138 and current tests |
| #136 | CI pipeline | Close as duplicate of completed #139 |
| #140 | Module acceptance scenarios | Wave 3 catalogue; evidence consumed by Wave 7 |
| #141 | Stock valuation | Wave 4B |
| #143 | Inactive-tier RBAC defect | Completed in PR #237 |
| #145 | Permission model consolidation | Wave 2 |
| #146 | Launcher terminology | Wave 5 |
| #147 | Assets reviewed workflow | Wave 5, after #228 |
| #148 | Investments tax-lot/trade review | Wave 5, after #233 |
| #149 | Satellite themes and skip navigation | Wave 5 |
| #150 | Business posting status | Wave 5, after #129 |
| #151 | Accounting configuration | Wave 5, after #127/#133 |
| #152 | ERP header/workspace context | Wave 5 |
| #153 | Settings/onboarding | Wave 5, after #133 |
| #154 | WCAG browser coverage | Wave 5 |
| #155 | Exact Lease/Loan PV and EIR | Wave 3, after #126 |
| #156 | Investment staged-plan reconciliation | Wave 1 |
| #157 | Planning-doc drift | Completed in PR #238 |
| #158 | MFA/step-up | Wave 2 |
| #159 | Legacy operational retirement | Wave 6, after parity |
| #160 | Large-module decomposition | Wave 6, after characterization |
| #161 | createApp refactor | Consolidate with #162; Wave 6 |
| #162 | createApp refactor | Consolidate with #161; Wave 6 |
| #163 | Controller directories | Wave 6 |
| #165 | Receivables satellite parent | Re-scope; completed foundation plus residual #169/#184/#185 |
| #169 | Remaining Order-to-Cash | Wave 4D |
| #178 | External-support redaction | Wave 2 |
| #184 | Credit-limit enforcement | Wave 4D |
| #185 | Receivables actor attribution | Wave 2 |
| #197 | Treasury statement import | Wave 4A child of #132 |
| #208 | Playwright infrastructure | Close as implemented |
| #211 | Catalog database inventory | Wave 1/6 after #128/#133 |
| #228 | Assets disposal accounting | Wave 4B |
| #229 | Payables payment/settlement | Wave 4A |
| #230 | Lease posting lifecycle | Wave 4C |
| #231 | Loan posting lifecycle | Wave 4C |
| #232 | Projects WIP/capitalisation | Wave 4B |
| #233 | Investments lifecycle accounting | Wave 4C |

## 6. Cross-cutting acceptance evidence

Every financial module completion must demonstrate:

- Correct authorization and maker/checker/SoD enforcement for the actual command.
- Durable operational state and append-only actor/audit attribution where the action is financially material.
- A versioned event/command contract and trusted producer identity.
- Stable idempotency across concurrent duplicates, lost acknowledgements, process restarts and replay.
- Validated Books journal lines, account roles, currency, period, tax and source provenance.
- Explicit failure/rejection semantics; no operational state may claim success before the required Books/bank acknowledgement.
- Reconciliation of the operational subledger to Books at an explicit as-of date, with timing differences identified.
- Independent expected-result tests for rounding, calculations, journals and reversals.
- Browser acceptance for critical user workflows, including keyboard/focus and accessibility where applicable.

## 7. Maintenance

- Update this plan when issues are closed, split, superseded or newly discovered; include the baseline commit and date.
- Keep issue bodies focused on implementation acceptance criteria. Use this document for ordering and shared dependencies, not as a substitute for issue-level specifications.
- When a PR completes an issue, record the implementation PR and evidence in the issue before closing it.
- Re-run the open-issue inventory periodically. New issues must be assigned to a wave and linked to prerequisites before implementation begins.
- Do not automatically close issues solely because their parent or a related issue is closed.
