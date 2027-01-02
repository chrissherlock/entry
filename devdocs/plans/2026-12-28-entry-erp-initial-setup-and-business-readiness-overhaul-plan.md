# Entry.ERP Initial Setup & Business Readiness — Whole-of-ERP Overhaul Plan

<!-- lifecycle-metadata -->
> **Status:** `Proposed`
> **Owner:** `entry.core` (cross-module contributors and domain owners)
> **Updated:** `2026-12-28`
> **Roadmap Stage:** Wave 1 foundation, with staged module onboarding contributions across Waves 2–5 ([Unified Entry.ERP Roadmap](2026-12-10-entry_erp_unified_roadmap.md))
> **Linked Issues:** `#69` (documentation lifecycle), `#68` (module ownership), `#58` (cutover controls), `#55` (canonical module registry), `#66` (canonical Leasing consolidation), `#71` (module access and SoD)

---

## 1. Executive Summary

Completely overhaul **Initial Setup & Business Readiness** as the guided ERP setup, discovery, configuration, master-data, evidence, responsibility and operational-readiness experience for Entry.ERP.

The outcome is not a longer questionnaire or an opening-balances-only wizard. It is a coherent, permission-aware setup programme that helps a person or organisation gather, verify, assign, review and safely establish everything needed to configure, govern and safely begin operating the enabled parts of Entry.ERP. It must cover the shared ERP foundation and every canonical domain: Books, Treasury, Loans, Leasing, Pay, Payables, Receivables, Stock, Assets, Tax, Projects and Investments.

The scope includes business and household discovery; legal and organisational setup; Chart of Accounts design and governance; master/reference data; module policies, defaults and workflows; cross-module mappings and integrations; users, permissions and responsibilities; operational controls and administration; migration and evidence; and finally opening balances and cutover. Opening balances are one workstream in that sequence, not its centre of gravity.

The repository's existing **Financial Check-In & Opening Balances** name describes the current feature surface, not the full target scope. Phase 0 must decide the user-facing name, navigation and information architecture for the expanded experience. Do not casually rename or repurpose a canonical module identifier, permission namespace or API contract as part of a UX naming change; those identities remain governed by the module registry and architecture decision process.

The experience will have two first-class editions:

- **Personal Edition** — a plain-English household and personal-finance setup, with optional participation by a partner, household member or external professional under tightly scoped access.
- **Business Edition** — a legal-entity and operational-business setup, including jurisdiction and registrations, people and responsibilities, accounting controls, operational modules, compliance, opening subledgers and multi-user governance where applicable.

Both editions use a shared discovery, task, evidence, validation and cutover engine. They must not become two unrelated products or two hard-coded sets of forms. Each edition composes common setup requirements with profile-appropriate module contributions.

A central requirement is **assignability**. Each required information-gathering or verification task must be assignable to an appropriate person, with an explicit permission to view, prepare, assign, verify or approve that work. Assignment is a workflow responsibility; it must never silently grant the assignee access to a module, confidential data, a ledger, an entity or an accounting action. Existing module grants and data-scoping rules remain authoritative.

At minimum this initiative produces and maintains a comprehensive normative specification. That specification becomes a living contract: whenever Entry.ERP adds a module, feature, jurisdiction, integration, permission or material setup requirement, the relevant onboarding contribution and the whole-of-ERP specification must be updated with it.

**This document is the execution plan, not the new normative specification.** The specification is a first major deliverable of the plan and will live in `docs/specs/`, at the Level 4 documentation authority described by `devdocs/README.md`.

## 2. Why a Whole-of-ERP Overhaul Is Required

The existing foundation is useful and should be evolved rather than discarded:

- The completed [Discovery & Baseline Calibration Wizard V2.1 plan](completed/2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md) established a shared Personal/Business lifecycle, confidence states, readiness concepts, starter cutover and post-cutover refinement.
- [Discovery & Onboarding Wizard UI specification](../../docs/specs/discovery-onboarding-wizard-ui.md) establishes the `/onboarding` surface, module-aware filtering and the initial permission boundary.
- The runtime is implemented in `src/models/core/onboarding.js`, `src/models/core/db.js`, `src/controllers/core.js`, `public/onboarding.html`, and `public/onboarding.js`.
- The [module ownership matrix](../../docs/specs/erp-module-ownership-matrix.md), the 12 canonical module specifications and the canonical module registry provide the domain owners whose setup requirements must be composed into onboarding.
- [ADR-0012](../../docs/adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), the [permission graph guide](../../docs/guides/permission-graph-and-capabilities.md), and the UX architecture define the security and permission model that assignment must follow.
- The cutover policy in `src/models/accounting/cutover-controls.js` separates advisory readiness heuristics from hard accounting controls. That separation is mandatory and must remain.

The current scope is materially narrower than the requested product:

1. The Personal and Business question packs each contain only a small number of broad prompts. They are a starting point, not a complete setup inventory for all Entry.ERP domains.
2. The discovery item schema has no first-class assignee, assigner, reviewer, due date, task status, hand-off or assignment history. Existing module grants filter who can work on a module, but they do not assign a piece of work to a particular person.
3. The current UI is a short stepper and a paste-in transaction staging surface. The existing UI specification describes a 90-day CSV staging step, while the current page presents a simple pasted CSV format. Import and evidence workflows need a source-verified design rather than an assumption that the full described workflow exists.
4. The existing onboarding discovery records and the opening-balance hard-control contract are not yet a single complete, per-balance responsibility/evidence workflow. The hard-control evaluator requires a responsible user, evidence source and matching as-of date; the generic discovery-item schema does not currently capture that complete contract.
5. Readiness language and implementation thresholds require reconciliation. The V2.1 plan describes a 60-day observation recommendation; the current service has a 14-day observation check in its sufficiency calculation, while the separate accounting heuristic uses 60 days. The specification must distinguish advisory observation guidance from non-waivable accounting controls and make each threshold explicit.
6. Current discovery prompts are not generated from a complete, governed catalogue of all enabled module setup requirements. New module features therefore risk being omitted from initial setup and later calibration.
7. Existing documentation is fragmented across a completed plan, a short UI specification, a Core foundation specification, the roadmap, feature guide, module specifications, permission standards, cutover controls and tests. There is no single comprehensive product/technical contract for the whole setup lifecycle.

The first implementation phase must verify these observations against the exact source revision and record any changes since this plan was prepared. It must also audit current CoA setup, satellite-module configuration and operational activation coverage, not infer that opening-balance prompts represent complete module setup.

## 3. Product Outcomes and Non-Negotiable Principles

The overhauled experience must:

1. Guide a new user from an empty ERP system to a safe, usable first operating state without requiring accounting expertise.
2. Ask for information only when it is relevant to the selected edition, jurisdiction, entity, enabled modules and chosen capabilities.
3. Explain why each item is requested, where to find it, who should provide it, what evidence is acceptable and what happens if it is unknown.
4. Support `VERIFIED`, `ESTIMATED` / `PROVISIONAL`, `NEEDS_RESEARCH`, `NOT_APPLICABLE`, `NOT_YET_AVAILABLE` and other explicitly governed states without treating missing information as zero.
5. Assign work to named people and/or governed responsibility queues, with due dates, reminders, delegation, reassignment, review and escalation.
6. Enforce least privilege, module-level access, data confidentiality, legal-entity/book boundaries and Segregation of Duties (SoD) on the server.
7. Capture evidence provenance and verification decisions, not just a typed amount or a checkbox.
8. Distinguish setup completeness from accounting authority. A high completion percentage or readiness score never authorises a journal.
9. Establish opening balances only from eligible, reviewed, date-aligned evidence and the appropriate domain's authoritative records.
10. Support a controlled starter cutover with explicitly recorded known gaps, then maintain a durable post-cutover refinement queue.
11. Support module enablement after initial cutover without repeating or duplicating whole-book opening balances.
12. Be extensible: a new module feature must declare its setup contribution, permission needs, evidence requirements, readiness impact and verification tests.
13. Keep Personal and Business experiences genuinely appropriate, rather than presenting the same business form with a different label.
14. Keep all financial amounts in the established exact integer minor-unit model and respect currency, ledger, entity and ownership contracts.
15. Never create an implied legal, tax, accounting, payment, payroll or compliance conclusion from incomplete discovery data.

### 3.1 Explicit architectural boundaries

- **Entry.Core owns the shared orchestration**: onboarding sessions, task lifecycle, assignments, evidence references/provenance metadata, readiness aggregation, audit and cross-module coordination.
- **Each domain module owns its operational facts and specialist validation**. Core must not become a shadow database for bank accounts, loan contracts, employee records, invoices, inventory lots, assets, tax workpapers or other subledger records.
- **Entry.Books remains the sole authoritative General Ledger**, Chart of Accounts and journal/posting authority. Core must not construct an independent ledger or assert balances.
- The current canonical module registry and ownership matrix remain authoritative. Do not introduce a second module identity catalogue.
- Do not create a new multi-ledger capability, imply that future parallel-ledger work is current scope, or weaken the verified ledger/entity ownership model. This plan operates within the existing supported accounting context.
- Personal/Business edition, book profile, UI profile, legal entity type and governance mode are distinct concepts. Do not collapse them into one boolean or infer one from another.
- Assignment is not authorisation. An assignment cannot grant module access, reveal otherwise inaccessible records, bypass data tiers or enable cutover.
- A user-entered value, imported row, OCR result, AI suggestion or matching heuristic is not verified evidence until the required human/domain review is completed.
- No passwords, PINs, MFA secrets, banking credentials or raw credential-manager secrets may be collected. Store only permitted access hints or external vault references under Core's existing security boundary.
- Do not mutate posted history to correct setup mistakes. Use linked, dated adjustment/reversal workflows owned by Books and the relevant module.
- Do not force users to finish every optional item before starting. Conversely, do not let a convenience override bypass mandatory evidence or financial controls.

## 4. Editions and Setup Context

### 4.1 Personal Edition — Life & Household Setup

Personal Edition should guide an individual or household through the financial information needed to establish a useful personal finance system. It must use plain language and avoid exposing business-only concepts unless a user explicitly enables a relevant feature.

Core discovery areas include:

- Household identity and preferred terminology; household members and optional trusted helpers.
- Country, jurisdiction, currency, date conventions, time zone and financial-year context where relevant.
- Income sources, pay cycles, payslip information, government benefits or other recurring income where applicable.
- Everyday bank, savings, offset, cash, credit-card and payment accounts.
- Home ownership or rental context, mortgage facilities, offset/redraw arrangements and other personal debt.
- Vehicles, vehicle finance, novated arrangements where applicable, registration and insurance renewals.
- Household recurring commitments: utilities, telecommunications, rates, strata, rent, insurance, education, subscriptions and other regular expenses.
- Personal assets and valuables where the user wants them tracked.
- Investments, brokerage/custody accounts, holdings, cost bases and income where enabled.
- Personal tax and document references where supported and appropriate.
- Household budgets, sinking funds, savings goals and cash-flow preferences.
- Existing records to import, the intended starting date and the source evidence available.
- Explicit confirmation of items that do not apply, rather than silently omitting them.

The edition must support optional, carefully scoped participation by a partner, household member, accountant, financial adviser or other helper. A helper must receive only the access explicitly granted to them. A personal household participant must not automatically become a tenant administrator or gain access to sensitive financial records.

### 4.2 Business Edition — Business Readiness & ERP Setup

Business Edition must collect the information needed to configure the legal, financial, operational, people, compliance and governance foundations of the business. It must adapt to the actual legal form, jurisdiction, industry, size, enabled modules and operating model.

Core discovery areas include:

- Legal entity identity, legal form, registered and trading names, jurisdiction, registered/business addresses, ownership and authorised representatives.
- Applicable business identifiers and registrations (for example, Australian ABN/ACN, GST, PAYG withholding, FBT, industry or professional registrations where relevant).
- Business activity, industry, reporting basis, financial year, functional currency, tax settings and accounting policies.
- Directors, owners, authorised signatories, finance contacts, employees, external accountants/bookkeepers and other relevant people.
- Governance mode, role assignments, approval thresholds, delegated authorities, maker/checker/releaser separation and documented risk acceptance where permitted.
- Bank, merchant, card, cash, finance and payment-service relationships.
- Opening trial balance, chart of accounts, control-account roles, accounting periods and tracking dimensions.
- Supplier/customer masters, open supplier bills, open customer invoices, credit notes, deposits and other working-capital items.
- Payroll, employee, pay-cycle, tax, superannuation and statutory reporting setup when the module is enabled.
- Tax registrations, prior lodgements, reporting cadence, tax control balances and filing responsibilities.
- Premises, commercial leases, debt facilities, equipment finance, fleet and other contractual commitments.
- Stock, locations, units of measure, inventory valuation and opening quantities/costs.
- Fixed assets, accumulated depreciation, useful lives, depreciation policy and opening carrying values.
- Projects, work breakdown structures, contracts, budgets, work in progress and capitalisation controls.
- Investments, custodians, holdings, tax lots, cost bases and opening portfolio balances.
- Existing systems and migration sources, import scope, cutover dates, historical-data requirements and reconciliation evidence.
- Operational policies, insurance, supplier/customer terms, payment controls, data retention and external integrations relevant to enabled modules.

Business Edition must distinguish sole trader/single-owner operation from multi-user business governance. A small business must not be forced into a fictional maker/checker chain it cannot staff; a multi-user business must not bypass its configured SoD controls for convenience.

### 4.3 Context selection and change control

The initial setup must explicitly establish the intended edition and the separate underlying book/entity/governance context. The user must be able to review the consequences before changing an existing live context.

A change from Personal to Business, or a change of legal-entity/tax/governance context, must use the existing pre-flight and conversion contracts. It must not silently relabel a book, discard data, rewrite history, broaden permissions or rerun opening cutover.

### 4.4 Jurisdiction packs

The shared engine must support versioned jurisdiction packs. The first complete pack should align with the repository's current Australian setup assumptions. The data catalogue must identify which requirements are:

- universally applicable;
- jurisdiction-specific;
- entity/legal-form-specific;
- industry-specific;
- module-specific;
- conditional on a registration or election; or
- optional user preference.

A future country pack must be added as a governed contribution with its own statutory source references, review date, terminology, validation rules and tests. Do not present Australian requirements as universal requirements.

## 5. Whole-of-ERP Setup, Configuration and Activation Coverage

The new specification must include a comprehensive catalogue and a module-by-module contribution matrix. The following is the minimum coverage to be expanded and validated with each module owner.

### 5.1 Shared Entry.Core and system foundation

- Edition, book profile, legal/accounting context, entity identity, ownership and authorised representatives.
- System name, environment, book purpose, jurisdiction, locale, currency, financial year, date/time conventions and reporting basis.
- Enabled modules, dependencies, intended use, implementation availability and required setup sequence.
- User invitations, memberships, per-module grants, specialist domain roles, access tiers and governance mode.
- Delegations, approval limits, SoD conflicts, compensating controls and audit requirements.
- Evidence sources, evidence retention, storage references, data classification, consent/legal basis where applicable and external vault hints.
- Existing-system migration scope, backup/import readiness, data mapping and reconciliation plan.
- Opening/cutover date, source-of-truth hierarchy, evidence completeness and accountable sign-off.

### 5.2 Canonical module contribution matrix

The catalogue must cover more than opening figures. For each module it must identify the decisions and configuration required to make the module operational, its master/reference data, workflow and control setup, integrations, permissions, reporting, opening-state data, and ongoing administration.

| Domain | Personal Edition — setup and operation | Business Edition — setup and operation | Opening state and evidence |
|---|---|---|---|
| **Entry.Books** | Choose account categories and reporting views appropriate to personal finances; configure currency, periods and cash/debt/income/expense treatment. | Design and approve the Chart of Accounts; define account types, numbering, posting eligibility, tax mappings, control accounts, dimensions, periods, reporting structures and accounting policies. | Approved account design and mappings; source balances; trial balance; opening journal review and balance verification. |
| **Entry.Treasury** | Configure bank, savings, offset, cash and card accounts; statement/import preferences; cash-flow categories; reconciliation cadence and account ownership. | Configure bank/merchant/payment accounts, account purpose, feed/import methods, statement formats, reconciliation rules, cash forecasts, payment approval boundaries and responsible operators. | Account ownership and authority evidence; statements; opening balances; feed/import provenance; reconciliations. |
| **Entry.Loan** | Set up lender/facility records, loan purpose, rates, repayment frequency, offsets/redraws, linked accounts and reminders. | Configure facilities, tranches, limits, covenants, security, interest methods, repayment schedules, lender reporting and links to Books/Treasury. | Executed agreements, current lender statements, facility terms, accrued amounts, opening principal and reconciled schedules. |
| **Entry.Lease** | Record relevant personal vehicle, novated and other lease arrangements, parties, dates, payment schedules and reminders. | Configure lease portfolio, lessors, premises/equipment/fleet, classification policy, options, rent schedules, indexation, approvals and payment/accounting integration. | Executed contract/deed, schedules, commencement data, options, opening asset/liability where applicable and supporting calculations. |
| **Entry.Pay** | Configure income sources and pay-cycle tracking; optionally capture payslip and salary-packaging context where supported. | Configure employer identity, pay calendars, employees, employment/pay conditions, earnings/deductions, leave, PAYG, super, STP, payroll clearing, approvals and statutory workflows. | Employer registrations, employee/payroll source records, opening leave/payroll liabilities and reconciled payroll reports. |
| **Entry.Payables** | Where enabled, configure payees, recurring household bills, categories, due-date reminders and payment-account links. | Configure supplier master data, supplier groups, terms, tax defaults, purchasing/approval workflows, invoice capture, payment batches, holds, remittance and supplier controls. | Supplier statements, open invoice/credit-note detail, terms, tax treatment, duplicate review and AP-to-Books reconciliation. |
| **Entry.Receivables** | Where enabled, configure people/organisations owing money, recurring amounts and collection reminders. | Configure customer master data, groups, credit terms/limits, pricing/tax defaults, invoice templates, recurring billing, receipts, credits, disputes and collections. | Open invoice/deposit/credit detail, customer statements, receipt allocations, ageing and AR-to-Books reconciliation. |
| **Entry.Stock** | Only where the Personal product supports it: configure tracked item groups, units, locations and replenishment preferences. | Configure product/SKU catalogue, categories, units of measure, warehouses/locations, costing and valuation policy, lots/batches/serials, replenishment, stock movements and approval controls. | Count sheets, ownership/cut-off, quantities, valuation evidence, costing basis and stock-to-Books reconciliation. |
| **Entry.Assets** | Configure personal asset categories, ownership, locations, insurance/renewal reminders and optional depreciation/value tracking. | Configure asset classes, capitalisation thresholds, register fields, acquisition/disposal workflows, depreciation methods, useful lives, residual values, impairment, insurance and maintenance. | Asset register, source invoices, ownership, cost, accumulated depreciation, useful life, residual value and opening carrying values. |
| **Entry.Tax** | Configure applicable personal tax context and optional tax-document/reminder tracking. | Configure tax registrations, entity/tax profile, tax codes, reporting periods, GST/BAS/IAS, PAYG, FBT and other applicable taxes; map tax treatment to Books and transaction workflows. | Registration notices, tax settings, filed returns, tax-account statements, opening control balances and filing obligations. |
| **Entry.Projects** | Where enabled, configure personal goals/projects, categories, budgets and progress tracking. | Configure project/customer contracts, WBS, cost codes, budgets, resources, time/cost capture, billing milestones, WIP, cost allocation and capitalisation controls. | Approved project structure, contract/budget baseline, opening commitments/WIP and substantiation for capitalisation. |
| **Entry.Investments** | Configure brokerage/custody accounts, investment types, portfolio groupings, holdings, income and tax-lot tracking. | Configure custodians, mandates, portfolios, asset classes, instruments, pricing sources, valuation frequency, tax lots, corporate actions, approvals and reporting. | Custodian statements, holdings/units, prices, cash, acquisition dates, cost bases and corporate-action history. |

Every row must be decomposed into explicit setup requirements with applicability conditions and ownership. A module is not "set up" merely because its opening balance has been entered. Conversely, a module that is configured for operational use but is not being brought live at the initial cutover must have a clear activation status and a safe boundary.

### 5.3 Chart of Accounts design and governance

The Chart of Accounts (CoA) is a foundational design workstream and must be treated as a guided design and validation process, not a prompt to import or invent a flat list of account names.

The Business Edition specification must guide an authorised person through:

- Business model, legal/entity structure, industry, reporting obligations, management reporting needs and the transactions the business expects to process.
- Existing accounting system and CoA, including what should be retained, consolidated, split, renamed, retired or mapped.
- Account numbering strategy, code ranges, hierarchy, naming conventions, descriptions, active/inactive status and control over future account creation.
- Account classes and types, normal balance, posting eligibility, reconciliation requirements and financial-statement presentation.
- Required accounts for cash, receivables, payables, inventory, fixed assets, loans, leases, payroll, tax, equity, revenue, direct costs, operating expenses and other applicable activity.
- Control-account definitions and ownership by the authoritative module; rules preventing manual or inappropriate posting to system-controlled accounts.
- Tax-code defaults and tax reporting mappings, including jurisdiction-specific treatment and exceptions.
- Tracking dimensions (for example departments, locations, projects, cost centres or business units) and the decision whether each belongs in the CoA or a separate dimension.
- Required reports and statements, financial-statement grouping, management reporting, budgets and comparative periods.
- Opening-balance and migration mapping from the prior system, including one-to-many/many-to-one mappings and unresolved exceptions.
- Links from satellite-module transaction types and workflows to the correct Books accounts and control accounts.
- Governance for creating, editing, deactivating, merging and replacing accounts, including impact analysis and approval.
- Validation of duplicate or overlapping accounts, gaps in account coverage, inappropriate account types, orphaned mappings and accounts with no clear purpose.
- A reviewed, versioned CoA design pack, approval record, migration mapping and post-implementation change process.

The Personal Edition should not force a formal business CoA onto an individual. It should provide a simple, comprehensible category/account structure appropriate to the supported Personal product, with an explicit mapping to the underlying Books model where that is how the product is implemented.

The guided CoA process must not silently prescribe accounting policy or tax treatment. It should explain choices, identify required professional decisions, record the source/approver and route uncertain matters to an appropriate accountant or qualified professional. The resulting configuration must be validated by Books and the relevant satellite modules before transactions can post.

### 5.4 Satellite-module operational setup

For every satellite module, the specification must identify the complete set-up work needed before the module can be activated for real work. At minimum this includes:

- **Master and reference data:** parties, products, employees, assets, facilities, instruments, categories, units, locations, tax codes and other authoritative records.
- **Policies and defaults:** accounting treatment, valuation, costing, terms, calendars, rates, thresholds, approval rules, tax defaults and exception handling.
- **Workflow configuration:** lifecycle states, required fields, document templates, review queues, approval paths, notifications and escalation.
- **Integration configuration:** Books account mappings, Treasury accounts, identity/permission dependencies, supported external systems, import methods and reconciliation boundaries.
- **Roles and responsibilities:** accountable module owner, preparer, reviewer, approver, reconciler and external professional roles; each mapped to existing permissions and SoD controls.
- **Operational opening data:** current contracts, open items, outstanding obligations, balances, quantities, holdings, schedules, work in progress and other state required to operate from the selected start date.
- **Reports and controls:** operational dashboards, exception reports, reconciliations, close routines, statutory outputs and review cadence.
- **Ongoing administration:** who maintains reference data, reviews stale settings, renews registrations/contracts, monitors exceptions and approves configuration changes.

Each module owner must declare which elements are mandatory for activation, which can be deferred, which are conditional, and which require a separate professional judgement. A module-specific checklist must be generated from the contribution catalogue; the Core orchestrator must not take ownership of specialist records or validation rules.

The matrix must be maintained against the canonical module registry. It must include modules that are currently staged or not enabled, but must not claim that a planned capability is implemented. Disabled or unavailable modules should be identified as such and excluded from the active task list unless the user elects to prepare for them.

## 6. Assigning Work to the Appropriate People

### 6.1 First-class task and responsibility model

Every actionable setup requirement must be representable as a task with, at minimum:

- stable task and session identifiers;
- edition, book/entity scope, jurisdiction, target module and setup phase;
- requirement key and versioned source definition;
- plain-English title, description, why it matters and instructions for finding the information;
- impact/severity tier and whether it is a hard cutover blocker;
- named accountable owner and optional named assignee or responsibility queue;
- assigner, assignment timestamp, due date, priority and escalation policy;
- task status, confidence/verification state and completion notes;
- evidence references and source/as-of dates;
- reviewer/verifier and approval decision where required;
- dependencies, hand-off history, reassignment reason and audit references.

Task status and evidence confidence are separate dimensions. For example, a task can be completed by the preparer but awaiting independent verification; an estimate can be submitted but still require research; an item can be not applicable only after an attributable decision where the requirement is mandatory.

Support assignment to a named person and, where useful, a role or work queue. A role assignment must resolve to eligible active people and must not create authority for an unassigned or unqualified user.

### 6.2 Assignment eligibility

- The assigner must hold the explicit task-assignment capability for the relevant scope, or the narrowly defined module-owner/admin authority.
- The assignee must be an active member of the exact book/tenant and must already hold the required module grant and data access for the task.
- The task must not reveal protected fields or evidence to an assignee who cannot otherwise access them.
- Payroll, banking, tax identifiers, personal identity documents and other sensitive evidence must use narrower visibility than general setup task metadata.
- External accountants, bookkeepers, tax agents, auditors and advisers must be invited through governed membership/delegation and scoped access. A contact record or email address alone is not an authenticated principal.
- Assignment, reassignment, delegation, unassignment, acceptance, completion, rejection and escalation must be attributable and auditable.
- Reassignment must not silently erase the original responsibility history.

### 6.3 Permissions and SoD

The specification must define a permission matrix for at least:

1. View overall setup progress.
2. View a task and its non-sensitive metadata.
3. View task evidence and sensitive fields.
4. Create or edit discovery information.
5. Assign, reassign or delegate tasks.
6. Submit work as complete.
7. Verify evidence or reject work.
8. Approve module readiness.
9. Review and approve the opening-balance pack.
10. Commit starter cutover.
11. Approve a permitted cutover override.
12. Resolve post-cutover refinements and post the linked adjustment.

These must be expressed through the canonical permission graph and module grants, not hard-coded role-name checks. The final capability names, prerequisites, UI slots and SoD edges must be reviewed against `src/models/auth/permission-graph.js`, ADR-0012 and the permission graph guide before implementation.

**Assignment is not a permission grant.** Assigning a Payroll task to a user does not give them Payroll access. Assigning a bank statement task does not reveal bank data. Assigning a cutover review does not permit journal posting.

For multi-user Business governance, maker/checker/releaser separation must be applied to the actual consequential actions. A person who prepares an opening-balance pack must not approve it where the configured SoD policy prohibits that combination. Critical conflicts remain blocked; any permitted waiver must follow the existing auditable, time-limited risk-acceptance policy.

For Personal and single-owner contexts, support practical self-assignment and self-attestation without creating an impossible self-review loop. Self-attestation must remain explicit and audited; it does not convert unverified evidence into verified evidence or bypass mandatory accounting controls.

### 6.4 Responsibility templates

Provide suggested assignment templates, not fixed role assumptions:

- Personal: account holder, partner/household contributor, trusted bookkeeper/accountant, financial adviser (read-only or scoped contributor).
- Business: business owner/director, finance lead/controller, bookkeeper/accountant, payroll officer, HR/payroll contributor, treasury/bank reconciler, AP/AR operators, tax agent, inventory/asset custodian, project manager and external auditor.

Templates must be editable and must be validated against the actual membership, module grants, domain roles, data tiers and SoD graph. The template itself must never confer permission.

## 7. Evidence, Verification and Import

### 7.1 Evidence model

Every material setup datum must be able to reference evidence with:

- source/provider/issuer and document type;
- document date, statement period, effective date and as-of date as distinct fields;
- storage reference, integrity hash and access classification where applicable;
- the exact fact or balance supported;
- who supplied it, who reviewed it and when;
- verification method and assurance level;
- expiry/freshness or revalidation rule where relevant;
- redaction/minimisation requirements and retention policy.

A user must be able to record a valid external or physical evidence pointer where upload is not available. A missing attachment must not be disguised as verified.

### 7.2 Data import and migration

Define a controlled staging pipeline for supported files and external systems:

1. Identify source system, export date, covered period and intended import scope.
2. Upload/import to a quarantined staging area.
3. Parse and validate structure, currency, date, identifiers and duplicate candidates.
4. Preview mappings and unresolved records before applying them.
5. Allow authorised people to resolve mapping, classification and ownership questions.
6. Preserve source row/document references and import batch provenance.
7. Commit only to the authoritative target module through its approved API/command path.
8. Reconcile source totals to imported totals and record exceptions.
9. Keep import replay/idempotency and failure recovery explicit.

The plan must not assume that every integration or importer already exists. The specification should define the target contract and clearly distinguish available connectors from future contributions.

### 7.3 Assisted extraction

OCR, document parsing, bank-description classification and AI assistance may propose values, dates, categories or likely matches. They must always show source provenance, uncertainty and a human review step. They must never independently approve an opening balance, legal identity, tax registration, canonical control-account role, payroll liability or settlement fact.

## 8. Whole-of-ERP Configuration and Activation Readiness

Opening balances are only one part of initial setup. Before a module is activated for operational use, its foundational configuration, master data, policies, permissions, integrations, workflows and control routines must be established to the level required by its intended use.

The specification must define an explicit **module activation profile** for each canonical module and capability. Each activation profile must distinguish:

- **Configured:** required settings, reference data and ownership are present and validated.
- **Operationally ready:** required workflows, permissions, integrations, reports and control routines are usable.
- **Opening state ready:** the required starting balances, open transactions, contracts, quantities or other state is loaded and reconciled.
- **Activated:** an authorised person has approved activation for the defined scope and effective date.
- **Deferred / not enabled:** the module or capability is deliberately not being activated; dependencies and future prerequisites are visible.
- **Restricted / suspended:** a material control, permission, evidence or configuration issue prevents some or all operations.

A module must not be marked fully ready simply because its opening balances are complete. Nor should a module be blocked from all use because an optional feature or later-phase data set is incomplete. Readiness is evaluated against the selected module activation profile and its mandatory controls.

### 8.1 Cross-module dependency and mapping readiness

For each enabled module, establish and validate the configuration links it requires to other domains. Examples include:

- Payables and Receivables transaction types to Books control accounts, tax codes and revenue/expense treatment.
- Treasury bank and payment accounts to Books cash accounts, reconciliation rules and payment authority.
- Stock valuation and movement types to Books inventory, cost-of-sales and adjustment accounts.
- Assets acquisition, depreciation and disposal events to the correct Books accounts and reporting dimensions.
- Loans and Leasing schedules to principal, interest, fee, asset/liability and clearing accounts under the approved accounting treatment.
- Pay earnings, deductions, leave, PAYG and super liabilities to the correct Books accounts and payroll clearing arrangements.
- Tax calculation and reporting outputs to tax control accounts, reporting periods and statutory workpapers.
- Projects to cost codes, revenue/cost recognition policies, WIP and capitalisation controls.
- Investments to cash, income, fair-value/valuation and realised/unrealised movement accounts where applicable.

These are configuration and validation requirements, not permission for Core to duplicate module logic. The module that owns the event or subledger defines the mapping contract; Books validates account eligibility and posting authority.

### 8.2 Initial operational administration

The setup programme must establish who will administer each enabled module after go-live. This includes routine reconciliation, review and close tasks; master-data maintenance; exception ownership; contract and registration renewal; payroll/tax calendar responsibilities; stock counts; asset reviews; project budget monitoring; and other domain-specific controls.

A setup plan that collects data but does not identify who will maintain it is incomplete. Each ongoing control must have a responsible role/person, a frequency or trigger, an evidence/output expectation and an escalation route.

### 8.3 Activation decision and change impact

Activation approval must identify the exact module, capabilities, entity/book scope, effective date, responsible owner, validated dependencies, known limitations and outstanding deferred work. Enabling a module after initial cutover must invoke a scoped setup/calibration workflow and must not repeat whole-book cutover or duplicate opening journals.

Configuration changes after activation must use module-owned change controls. Changes to CoA mappings, tax defaults, approval thresholds, integrations or other consequential settings must identify the affected historical/current workflows and require appropriate review before taking effect.

## 9. Opening Balances and Starter Cutover

Opening balances are one distinct controlled financial workstream within a much broader initial-setup programme, not the definition of the programme.

The specification must define:

- one explicit cutover date and the as-of date for each opening item;
- the authoritative source and evidence for every material opening balance;
- the exact account/entity/ledger/currency scope;
- source-specific opening data for each enabled subledger;
- verification state and accountable preparer for every opening item;
- independent review and approval where governance requires it;
- balanced journal construction and control-account validation by Entry.Books;
- reconciliation of opening trial balance and subledger totals;
- explicit zero balances and not-applicable decisions;
- provisional items and their allowed downstream treatment;
- blockers, warnings, override authority and mandatory reason capture;
- atomic/idempotent cutover, recovery after partial failure and immutable audit;
- post-cutover refinement and linked dated true-ups.

The readiness model must have separate views:

1. **Setup progress** — work remaining, assignments and task completion.
2. **Evidence sufficiency** — evidence quality, freshness, coverage and unresolved contradictions.
3. **Operational readiness** — whether enabled modules have enough setup to be used safely.
4. **Accounting cutover readiness** — whether every hard financial control is satisfied.
5. **Post-cutover refinement** — known non-blocking work and its accountable owner.

A readiness score is advisory. It cannot override a missing bank/cash statement, a mandatory tax-control verification, an unbalanced trial balance, a ledger/entity/currency mismatch, an unapproved control-account role, an unresolved ownership assignment or any other hard accounting control.

Provisional balances must be explicitly allowed by category and policy. They must carry source, responsible person, as-of date, warning, owner and a linked resolution path. A provisional balance must never be silently treated as verified. A correction must create a linked, dated adjustment rather than mutate the original opening journal.

The current separation in `src/models/accounting/cutover-controls.js` is the governing design principle: advisory observation/coverage heuristics do not grant cutover authority; hard per-account evidence, responsible-user and date-alignment controls remain authoritative. The new spec must reconcile the current onboarding service's observation calculation with the separate 60-day heuristic and V2.1 wording rather than copying inconsistent thresholds.

## 10. Lifecycle and User Experience

The specification must define the full lifecycle and allowed actions, including:

- System not yet configured / initial profile selection.
- Discovery not started.
- Discovery in progress.
- Assigned / awaiting contributor.
- Evidence submitted / awaiting review.
- Research required / blocked.
- Ready for module review.
- Ready for cutover review.
- Cutover approved / cutover in progress.
- Live with refinement items.
- Module added after cutover / module calibration.
- Suspended or reopened task due to stale evidence, changed configuration or rejected review.
- Closed/archived setup with a durable history.

The existing `DISCOVERY → CALIBRATING → READY_FOR_CUTOVER → LIVE` book lifecycle may remain the high-level financial state machine, but task, evidence and module readiness need their own explicit states. Do not overload the book state with every task state.

UX requirements:

- A clear overview of what must be done, what can wait, who owns each task and what blocks the next milestone.
- Separate Personal and Business language, question order and examples.
- Progressive disclosure: only show applicable tasks; allow users to see why something is hidden or not applicable where appropriate.
- Module work queues and personal assignment inboxes with due dates, priority, blockers and hand-offs.
- Plain-English instructions, evidence examples and source hints.
- Save-and-resume, autosave or explicit save feedback, offline/retry behaviour where supported, and clear conflict handling.
- Review-before-commit for consequential setup and cutover actions.
- Accessible keyboard, screen-reader, responsive and low-cognitive-load design under the Entry UX standard.
- A visible distinction between a task being complete and the underlying evidence being verified.
- No pressure to finish optional research before a safe starter cutover.
- No premature redirects or duplicate opening-balance postings when a live system adds a module.

## 11. Living Specification and Change Governance

### 11.1 Canonical specification deliverable

Create one authoritative Level 4 specification, proposed path:

`docs/specs/entry-erp-initial-setup-and-business-readiness.md`

Working title: **Entry.ERP Initial Setup & Business Readiness — Product and Technical Specification**.

It must be a normative target specification, not a status report. It should describe complete intended behaviour, including future functionality, while implementation status remains in the appropriate issue/evidence register.

The existing [Discovery & Onboarding Wizard UI specification](../../docs/specs/discovery-onboarding-wizard-ui.md) must be reviewed and reconciled. It should become a concise UI companion or point to the new canonical specification; it must not remain a competing source of truth. The completed V2.1 plan remains a historical implementation/design record and must be linked as provenance, not silently rewritten as the new specification.

### 11.2 Required specification contents

At minimum, the living specification must contain:

1. Purpose, audience, terminology and product boundaries.
2. Personal and Business editions, profile selection and context transitions.
3. Jurisdiction and industry pack architecture.
4. Whole-of-ERP setup catalogue and module contribution matrix.
5. Data dictionary and ownership boundaries.
6. Task, responsibility, assignment, review and escalation lifecycle.
7. Permission, data-scoping, SoD and governance matrix.
8. Evidence, verification, provenance, privacy and retention.
9. Import, migration, assisted extraction and reconciliation.
10. Chart of Accounts design and governance; module configuration/master-data models; opening-state data model and source-specific rules.
11. Readiness model and hard cutover controls.
12. Starter cutover, recovery, audit and post-cutover refinement.
13. Module enablement and later calibration.
14. UI information architecture, workflows, screen inventory and interaction contracts.
15. API, events, persistence, idempotency and error contracts.
16. Accessibility, security, privacy and threat-model requirements.
17. Test strategy, invariant matrix and release gates.
18. Implementation status references, unresolved decisions and version history.

### 11.3 How the specification grows

Every new Entry.ERP module, feature, jurisdiction or integration that changes setup must add or update a versioned **Onboarding Contribution**. Each contribution must declare:

- canonical module/feature identity and owning team;
- edition/jurisdiction/entity applicability;
- prerequisite setup data and conditional questions;
- required evidence and verification rules;
- task assignment eligibility and permission requirements;
- data sensitivity and access tier;
- opening balance or initial subledger data requirements;
- readiness impact and hard-blocker classification;
- cutover and post-cutover behaviour;
- API/schema/event references;
- acceptance tests and documentation links.

The module specification standard should be amended so each canonical module specification contains a mandatory **Setup, Initial Data & Onboarding Contribution** section (or an explicitly justified not-applicable section). The contribution must be registered in the central onboarding catalogue and covered by tests. The module registry may expose stable metadata or a contribution reference, but the registry must not become a second store for detailed question content.

A change to a module's accounting behaviour, registration requirements, data fields, permission graph or lifecycle must trigger a review of its onboarding contribution. CI should detect missing or invalid contribution references and ensure all canonical modules have an explicit onboarding disposition.

### 11.4 Documentation consistency

The plan phase must reconcile and update the relevant authoritative documents, including:

- `docs/specs/entry-erp-initial-setup-and-business-readiness.md` — new canonical living specification.
- `docs/specs/discovery-onboarding-wizard-ui.md` — UI companion reconciled to the master spec.
- `docs/specs/module-specification-standard.md` — mandatory module onboarding contribution requirement.
- `docs/specs/modules/README.md` and the 12 canonical module specifications — contribution references and module-specific setup requirements.
- `docs/specs/erp-module-ownership-matrix.md` and `src/models/shared/module-registry.js` — only where ownership or contribution metadata requires it.
- `docs/guides/permission-graph-and-capabilities.md`, ADR-0012 and the UX architecture — permission and assignment integration.
- `devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md` — link to the living specification and its staged delivery, without creating a competing master roadmap.
- `FEATURES.md`, `ARCHITECTURE.md`, relevant manuals and help content — user-visible scope and navigation after implementation.
- `devdocs/testing/test-invariant-matrix.md`, test architecture and suite inventory — new assignment, evidence, privacy, readiness and cutover invariants.

Do not update every document mechanically. Update each canonical source only for the information it owns and link the others to it.

## 12. Phased Delivery Plan

Work is sequenced so the normative contract and authority model are agreed before broad UI or schema implementation. Each phase should be decomposed into evidence-backed GitHub issues under the repository's canonical issue standard before implementation begins.

### Phase 0 — Whole-of-Repository Documentation and Source Audit

- Review the complete existing onboarding/initial setup and business readiness documentation and all linked Core, Books, module, permission, UX, evidence, cutover and test references.
- Audit the current source, API, persistence schema, UI, permission middleware and tests at a recorded main commit.
- Build a traceability inventory: documented behaviour, implemented behaviour, test coverage, owner and gap.
- Reconcile conflicting readiness thresholds and the difference between discovery completion, operational readiness and accounting cutover.
- Confirm the exact Personal/Business profile, entity type, UI profile and governance-mode relationships.
- Identify duplicated or stale documentation and decide which document owns each contract.

**Exit:** reviewed source inventory, gap register and agreed documentation ownership map.

### Phase 1 — Comprehensive Living Product and Technical Specification

- Produce the canonical Level 4 specification at the proposed path.
- Define the complete Personal and Business setup journeys.
- Define the common setup foundation, all 12 module contributions and jurisdiction-pack model.
- Define the guided CoA design/approval workflow and module-to-Books mapping contracts.
- Define module configuration, master-data, workflow, integration, administration and activation profiles, independently of opening-balance readiness.
- Define task, assignment, evidence, review, readiness, cutover and refinement contracts.
- Define domain ownership, API boundaries, persistence responsibilities and extension mechanism.
- Record unresolved policy decisions explicitly rather than inventing defaults.

**Exit:** specification reviewed by Core and relevant module owners; every required setup area has an owner and a defined target contract.

### Phase 2 — Permission, Assignment and Governance Architecture

- Design the task assignment and responsibility model.
- Map each action to canonical permission graph nodes and module grants.
- Define assignee eligibility, data scoping, sensitive evidence visibility, external professional access and membership lifecycle.
- Define SoD separation for preparation, verification, approval and cutover.
- Define Personal/single-owner self-attestation and household collaboration without weakening controls.
- Define audit events and notification/escalation rules.

**Exit:** accepted permission matrix, assignment state machine, SoD matrix, data visibility rules and adversarial test plan. No assignment feature is implemented before this boundary is accepted.

### Phase 3 — Comprehensive Setup Catalogue, CoA Design and Module Contributions

- Build the versioned shared setup catalogue and Personal/Business composition rules.
- Add the CoA design and validation journey, including account structure, dimensions, control accounts, reporting and migration mappings.
- Add a contribution for each canonical domain module, covering configuration, master/reference data, workflow, integration, operational administration and opening-state requirements.
- Cover common identity, entity, tax, accounting, access, evidence and migration prerequisites.
- Include conditional requirements, not-applicable/zero confirmation and optional follow-up work.
- Add jurisdiction and industry contribution points, starting with the current Australian baseline.
- Define how module owners add future features without editing a monolithic questionnaire.

**Exit:** coverage matrix has an explicit disposition for every canonical module, enabled capability and required setup data category; no unexplained module is omitted.

### Phase 4 — Evidence, Import and Data Quality Foundation

- Define evidence records, source references, freshness, verification and privacy classifications.
- Specify secure file/import staging, validation, mapping review, duplicate handling and reconciliation.
- Add supported importers only where separately scoped and accepted; do not imply unsupported connectors exist.
- Define assisted extraction as suggestion-only until authorised human verification.
- Define evidence access and retention for external advisers and delegated contributors.

**Exit:** end-to-end evidence and import contract with source provenance, review and failure/retry tests.

### Phase 5 — Module Activation, Opening Balances, Readiness and Cutover Contract

- Define operational activation profiles and cross-module dependency/mapping validation.
- Define per-account and per-subledger opening data requirements.
- Reconcile onboarding records with Books opening journal, module-owned subledgers and cutover controls.
- Define readiness views and hard blockers independently of progress scores.
- Define provisional categories, override authority, reasons, audit and compensating adjustment paths.
- Define atomic cutover, idempotency, partial failure recovery and post-cutover refinements.

**Exit:** every enabled module has a safe operational activation contract and, where applicable, a safe opening-state contract; Books remains sole journal authority; hard accounting controls are independently testable.

### Phase 6 — User Experience and Workflow Design

- Redesign the setup overview, Personal and Business journeys, task inboxes, assignment panels, evidence review, module work queues and cutover review.
- Produce screen inventory and wireframes for desktop/mobile/responsive states.
- Define clear empty, loading, blocked, delegated, awaiting-review, rejected, stale-evidence and completed states.
- Define accessible forms, progress indicators, keyboard interaction and plain-language guidance.
- Validate with representative Personal, sole-trader, small-business, multi-user and external-accountant workflows.

**Exit:** UX blueprint maps every task/action to its permission, state, source and responsible owner.

### Phase 7 — Implementation and Incremental Migration

Implementation is to be split into separately reviewable increments, not a big-bang rewrite:

1. Shared task/assignment persistence and server-side permission enforcement.
2. Assignment inbox, task lifecycle, audit and notifications.
3. Versioned Personal/Business catalogue and module contribution loading.
4. Evidence references, source verification and secure staging.
5. Guided CoA design, approval, migration mapping and Books validation.
6. Module-specific master data, policies, defaults, workflow, integration, reporting and administration setup.
7. Opening-balance pack, review and Books cutover integration.
8. Post-cutover module activation/calibration and refinement, followed by future jurisdiction packs and module feature contributions.

Preserve the current safe cutover boundary during migration. Do not grant permissions by importing task assignments. Do not silently discard in-progress discovery work. Any schema migration must be additive or explicitly justified, tested and recoverable. Because Entry is alpha, compatibility scope should be proportionate to actual supported setup data; do not invent a broad legacy compatibility programme.

**Exit:** implementation increments merged with specification, tests, migration/recovery evidence and user documentation updated together.

### Phase 8 — Whole-of-ERP Verification and Release

- Verify all Personal and Business setup paths.
- Verify every canonical module contribution and module-grant filter.
- Verify assignment eligibility, revocation, reassignment, SoD and sensitive-data boundaries.
- Verify evidence provenance, import failures, duplicate detection and recovery.
- Verify readiness cannot substitute for hard accounting controls.
- Verify balanced, idempotent opening journals and module subledger tie-outs.
- Verify no duplicate cutover, no silent history mutation and safe post-cutover calibration.
- Run accessibility, security, privacy, performance and documentation lifecycle checks.
- Reconcile specification, code, APIs, tests, manuals, feature guide and roadmap.

**Exit:** all required acceptance criteria pass; no critical security, permission, privacy or accounting-control gaps remain; implementation status is recorded accurately.

## 13. Verification and Acceptance Framework

The detailed acceptance criteria will be written in the implementation issues and specification. The minimum programme-level acceptance criteria are:

1. One authoritative living specification covers the complete setup lifecycle and both editions, including CoA design and operational setup for every satellite module.
2. Every canonical module has a reviewed setup contribution covering configuration, master data, workflows, integrations, administration and opening state, or an explicit, justified not-applicable disposition.
3. The CoA design, account governance, dimensions, reporting structure, control accounts and module mappings are reviewable and validated by Books and relevant module owners.
4. Every enabled module's mandatory configuration, master data, policies, workflows, integrations, ongoing administration and opening-state requirements are discoverable and traceable to its domain owner.
5. Personal Edition does not expose irrelevant Business-only setup requirements; Business Edition does not omit legal, people, tax, governance or operational prerequisites applicable to the selected context.
6. A task can be assigned, accepted, completed, reviewed, rejected, reassigned and audited with clear responsibility.
7. An assignment never creates or widens a module grant, entity/ledger access, data tier or accounting authority.
8. Sensitive task details and evidence are inaccessible to users without the corresponding data permission.
9. Multi-user maker/checker/releaser controls are enforced server-side; Personal/single-owner flows remain usable and audited.
10. Evidence includes source, as-of/effective date, responsible person and verification provenance where required.
11. Unknown, missing, zero and not-applicable values are distinct and cannot be silently conflated.
12. Readiness scores remain advisory and cannot bypass hard cutover controls.
13. Opening balances are balanced, date-aligned, evidence-backed, idempotent and committed only through Entry.Books.
14. Provisional values remain visibly provisional and are corrected only through linked dated adjustments.
15. New module features can add onboarding contributions through a documented, tested extension process.
16. Later module enablement triggers scoped calibration without re-running initial cutover.
17. All documentation, source, APIs and tests agree on current behaviour and target contract.

### 13.1 Required test classes

- Unit tests for catalogue composition, conditional requirements, task states, assignment eligibility, evidence policy and readiness calculations.
- Permission-graph tests for assignment capabilities, prerequisite closure, SoD conflicts and UI-slot registration.
- Service/database integration tests for task lifecycle, assignment audit, revocation, concurrent edits, evidence references and idempotency.
- HTTP integration tests proving server-side denial for unauthorized assignment, view, edit, verification, approval and cutover.
- Cross-module tests proving each module contribution is filtered and its opening data is validated by the correct owner.
- Books integration tests proving balanced opening journals, date alignment, control-account ownership, period rules, no duplicate cutover and linked adjustments.
- Adversarial privacy tests for Payroll, bank data, identity documents, external advisers, cross-book access and revoked memberships.
- Browser/accessibility tests for both editions, task queues, review workflows and cutover.
- Documentation lifecycle tests ensuring canonical modules declare their onboarding contribution and the living spec remains linked.

## 14. Risks and Decisions to Resolve

The following are explicit design decisions for the specification phases; do not silently choose answers during implementation:

| Decision area | Required resolution |
|---|---|
| Assignment granularity | Whether assignments attach to an individual discovery item, a grouped task, an opening-balance line or a module work package; support traceable parent/child tasks without duplicating source data. |
| Product identity and naming | Decide the user-facing name and navigation for the expanded whole-of-ERP setup experience while preserving canonical module IDs, permission namespaces and API identities unless a separately reviewed architecture change is approved. |
| Responsibility queues | Whether assignment to a role/queue is a first-class persistent assignment or a routing hint that must resolve to a named responsible person. |
| Personal collaboration | How household members and external professionals are represented without treating a Personal book as a multi-user business or granting broad account visibility. |
| External professional access | Invitation, expiry, scope, evidence access, revocation, audit and any read-only/prepare/review boundaries. |
| Business authority | How assignment and verification roles interact with entity legal authority, director/signatory powers and the existing module permission/SoD model. |
| Verification levels | Which data can be self-attested, which requires independent review, and which requires third-party/source-document verification. |
| Jurisdiction coverage | Initial Australian coverage, source maintenance, update cadence and the criteria for adding other countries. |
| Evidence retention | Retention by document class, privacy classification, external pointers, legal holds and deletion requirements. |
| Import scope | Supported source systems, file formats, duplicate policy, historical depth and the difference between opening-only migration and transaction-history migration. |
| Opening balance policy | Mandatory evidence categories, permitted provisional categories, override scope and non-waivable blockers. |
| Readiness thresholds | Reconcile 14-day service logic, 60-day advisory heuristic and prior 60/90-day documentation; decide which are recommendations versus gates. |
| Module maturity | How planned or partially implemented modules are represented without promising unavailable functionality. |
| Notifications | In-app/email reminders, frequency, escalation, quiet periods and privacy-safe notification content. |
| Existing setup data | Proportionate alpha migration/reset policy for in-progress onboarding data; no blanket legacy compatibility commitment. |

## 15. Scope Exclusions

This plan does not authorise or include:

- Implementing the whole redesign in this documentation change.
- Creating or changing a new accounting module identity; Core remains the shared onboarding orchestrator unless an ADR approves otherwise.
- Building a new general-ledger, journal engine, control-account authority or parallel-ledger capability.
- Bypassing Books or module ownership to write directly into another module's database.
- Automatically granting permissions because a task is assigned.
- Automatic approval of evidence or opening balances by OCR, AI, matching or readiness score.
- Payment execution, bank credential collection, tax lodgement, payroll submission, supplier/customer communication or other external actions merely because setup data was collected.
- Broad production-data migration, destructive reset or historical relabelling.
- Assuming every planned Entry.ERP feature or integration is currently implemented.
- Treating this plan as approval to relax current financial, privacy, security or SoD controls.

## 16. Documentation and Source Inventory Reviewed

This plan was prepared against `main` at commit `e480feed01f6d8734eca5c91dbbb6f6d9b7a69cf` (2026-12-28). The following core sources were directly reviewed; Phase 0 must revalidate them before implementation.

### Existing onboarding and Core sources

- [Completed Discovery & Baseline Calibration Wizard V2.1 plan](completed/2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md).
- [Discovery & Onboarding Wizard UI specification](../../docs/specs/discovery-onboarding-wizard-ui.md).
- [Core foundation technical specification](../2026-11-20-technical_specification_entry_core_foundation.md) and its completed/superseding Core specification.
- `src/models/core/onboarding.js`, `src/models/core/db.js`, `src/controllers/core.js`.
- `public/onboarding.html`, `public/onboarding.js`, `packages/shared-ui/erp-shell.js`.
- `src/models/accounting/cutover-controls.js` and the existing Core discovery, sufficiency, cutover and cross-module integration tests.

### Governance, identity and architecture sources

- [ADR-0009 — Entity/book type versus UI profile](../../docs/adr/0009-entity-book-type-vs-ui-profile.md).
- [ADR-0012 — Per-module RBAC and cross-module SoD](../../docs/adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md).
- [Permission Graph & Capabilities Guide](../../docs/guides/permission-graph-and-capabilities.md).
- [System UI Profile Switching & Entity/Governance Conversion](../../docs/specs/system-ui-and-entity-conversion.md).
- [Entry UX Consolidation & Usability Plan](2026-12-16-entry-ux-consolidation-usability-plan.md).
- [ERP Module Operational & Accounting Ownership Matrix](../../docs/specs/erp-module-ownership-matrix.md).
- `src/models/shared/module-registry.js`.

### Module and programme references

- [Module Specification Standard](../../docs/specs/module-specification-standard.md).
- All 12 canonical module specifications under `docs/specs/modules/`: Books, Payables, Receivables, Treasury, Loans, Leasing, Pay, Tax, Stock, Assets, Projects and Investments.
- [Unified Entry.ERP Roadmap](2026-12-10-entry_erp_unified_roadmap.md).
- [FEATURES.md](../../FEATURES.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [devdocs documentation governance](../README.md).
- [Test invariant matrix](../testing/test-invariant-matrix.md), [test suite inventory](../testing/test-suite-inventory.md), and the onboarding RBAC/cutover test suites.

This is a focused whole-of-ERP source inventory, not a claim that every line of every module specification has already been rewritten or re-audited. Phase 0 explicitly requires full domain-owner review of the 12 specifications and their linked API, accounting, permission, evidence and user documentation before the normative spec is approved.

## 17. Progress and Change Log

This is a proposed plan. No application code, database schema, permission grants, onboarding data, opening balances or production records are changed by creating this document.

| Date | Update |
|---|---|
| 2026-12-28 | Initial whole-of-ERP initial-setup and business-readiness overhaul plan, expanded to include CoA design and complete satellite-module configuration and activation. Reviewed existing onboarding specification, V2.1 design record, runtime service/schema/UI, cutover controls, module ownership/registry, module specification standard, permission graph, ADR-0012, UX plan and test references. Defined Personal and Business editions, assignable tasks with permission boundaries, all 12 module contributions, evidence, opening-balance governance, living-specification lifecycle and phased delivery. |
