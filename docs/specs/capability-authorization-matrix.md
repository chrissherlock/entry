# Capability Vocabulary and Authorization Conformance Specification

**Architecture status:** The shared `src/models/auth/capability-guard.js` implementation delivered by #133 is historical and transitional, not the target enforcement architecture. The accepted #1104 / ADR-0030 decision requires each module to own its final server-side authorization decision and enforcement boundary. This document retains the canonical capability vocabulary and security semantics; implementation references to the shared guard must not be read as a requirement to centralize decisions.

This specification defines Entry's deny-by-default capability vocabulary and conformance requirements across all 12 registered ERP modules and Platform/IAM governance. It builds on ADR-0012 (`src/models/erp/sod-conflict-matrix.js`), the permission graph (`src/models/auth/permission-graph.js`), and the legacy permission bridge (`src/models/auth/permission-bridge.js`, `#145`).

## 1. Canonical Capability Vocabulary

Every registered capability uses canonical 3-part naming (`<module>:<resource>:<action>`) and declares one kind from `CAPABILITY_KINDS`:

- `lookup` — read-only foreign-key reference lists for dropdowns and selectors.
- `read` — inspect records, balances, and audit summaries.
- `write` — create, amend, submit, or prepare operational records.
- `approve` — independent 4-eyes approval, payment release, posting, reversal, or reconciliation.
- `admin` — IAM, role, settings, and system lifecycle administration (requires Admin Duty).

Module access alone (`viewer` or `operator`) never grants `approve` or `admin` capabilities.

## 2. Module-Owned Server-Side Enforcement Boundary (Transitional Shared Guard vs. Target PEPs)

Each module MUST own the final authorization decision for its API operations and enforce it before protected side effects. Module-owned boundaries MUST apply the canonical `CAPABILITY_REGISTRY` vocabulary and Permission DAG semantics, including effective `G_dep` prerequisites, identity-aware `G_sod` conflicts, and applicable object/resource scope. They MUST independently validate trusted caller and initiating-principal context, producer/delegation grants where relevant, tenant/book/entity/ledger scope, and module-specific domain rules.

The following remain shared, non-authoritative contracts or primitives:

- `generateCapabilityMatrix()` and `CAPABILITY_REGISTRY` — canonical vocabulary and metadata for conformance; not a central grant decision.
- `resolveActorCapabilities()` and Permission DAG semantics — reusable graph definitions/semantics may be consumed by module-owned implementations, but a shared `authorizeCapability()`/`requireCapability()` result MUST NOT be the final authority for another module.
- Object-scope requirements (`assertObjectScope()`) — each module validates active server context against its own target record ownership; a common schema or neutral comparison primitive may be reused.
- Trusted producer identity derivation (`deriveTrustedProducerIdentity()`) — common authentication/identity validation may be shared, while the receiving module independently validates the operation-specific grant and local authority.

`src/models/auth/capability-guard.js` is a transitional legacy guard contained under `#1138` (source audit confirms zero production routes import it directly; `apps/receivables/app.js` uses a module-owned guard). Do not add new module routes to it as the permanent authorization boundary. Migrate remaining callers to module-owned enforcement under `#1137` before deleting the legacy guard.

### Transitional SoD Decision Truth Table (`#1138`)

| Governance mode | Evaluator conflict severity | `isSodValid` | Guard outcome |
| :--- | :--- | :--- | :--- |
| `DUAL_DUTY_MAKER_CHECKER` | None | `true` | Allow |
| `DUAL_DUTY_MAKER_CHECKER` | `BLOCKING` | `false` | Deny (`403 SOD_CONFLICT_BLOCKED`, no `next()`) |
| `SINGLE_OWNER` | `INFORMATIONAL` | `true` | Allow (conflicts stay visible; not independent separation) |
| `TWO_PARTY_FOUR_EYES` | `INFORMATIONAL` | `true` | Allow static overlap (runtime four-eyes blocks self-approval) |
| Unknown or malformed mode / conflict state | Any | Any | Deny fail-closed (`403 GOVERNANCE_MODE_INVALID` or `403 SOD_CONFLICT_BLOCKED`) |

## 3. Object-Level Scoping Across Satellite Modules

All satellite reads and mutations must bind records to the active server-verified tenant, book, and ledger context:

- **Already enforced:** Receivables (`ledger_id` predicates), Payroll (active ledger resolution), Core Stock inventory (active ledger + account ownership), and Leasing enterprise profile lookups.
- **Scoped enforcement contract (`assertObjectScope`):** Assets, Investments, Projects, Treasury, Stock consumables, Loans, Tax, and Leasing base routes must pass active server scope. Routes must never trust caller-supplied query or body scope overrides.

## 4. Emergency Access, Delegation, Revocation, and Audit

1. **Emergency break-glass access:** Break-glass `admin` accounts are reserved for bootstrap and recovery. Routine operations must use separate IT Admin and Operational accounts.
2. **Delegation and SoD waivers:** In `DUAL_DUTY_MAKER_CHECKER` mode, CRITICAL SoD conflicts are hard-blocked with no waiver. HIGH conflicts require an explicit time-bound waiver (`sod_conflict_waivers`, max 365 days) with mitigating control text. Every waiver logs to `erp_audit_logs`.
3. **Grant revocation:** Revoking or downgrading a module grant in `erp.db:user_module_grants` takes effect on the next request without positive route caching. Downgrading to `none` or `viewer` clears specialist `domain_role` assignments.
4. **Audit trail:** Every grant mutation, SoD waiver change, and denied privileged access check emits a structured audit record. Each record stores server-derived actor identity, request ID, and trace ID.

## 5. Natural-Person Independence and External Reviewer Boundaries (`#1069`)

### 5.1 Natural-person attribution

Independence and dual-approval checks evaluate the **natural person** controlling or performing an activity, never a login name, account ID, session, API token or service principal. A natural-person binding maps each identity (`user`, `login`, `account`, `session`, `api_token`, `service_principal`) to one stable `natural_person_id`. Multiple identities bound to the same natural person collapse to one person for human-separation and joint-authority tests.

Shared credentials are **never** evidence of independence: attempting to register a binding as a shared credential is rejected (`NATURAL_PERSON_BINDING_INVALID` / `SHARED_CREDENTIAL_REJECTED`), and recorded shared-credential references cause independence checks to fail closed. Unbound identities fail closed (`MISSING_NATURAL_PERSON_BINDING`), and a single identity reference cannot map to two natural persons (`IDENTITY_BINDING_CONFLICT`). The operating-arrangement joint-authority evaluator resolves approver/initiator identities through these bindings before applying partner thresholds, value limits, expiry and related-party disqualification.

### 5.2 External reviewer/provider contract

External accountants, bookkeepers, payroll providers, banks and other service providers are recorded with explicit contract fields: accountable organisation, named responsible contact, engagement scope, minimum access boundary, conflict disclosures, review frequency/trigger, evidence returned, escalation route, processed activities and independent review scope.

- External reviewers receive only the minimum scoped permissions in their recorded contract; out-of-scope requests fail (`ACCESS_OUTSIDE_MINIMUM_BOUNDARY`).
- External reviewers **never** receive automatic business approval, payment-release, director/partner, delegated-authority or bank-signatory authority (`EXTERNAL_REVIEWER_AUTHORITY_FORBIDDEN`).
- Outsourced processing is never independent review of that same processing (`OUTSOURCED_PROCESSING_SELF_REVIEW`).
- Engagement alone never counts as completed review; completion requires verified reviewer contact, completion timestamp, reviewed scope within the engagement scope and an evidence reference (`REVIEW_NOT_COMPLETED` / `REVIEW_EVIDENCE_INCOMPLETE` / `REVIEW_OUTSIDE_ENGAGEMENT_SCOPE`).

The **ERP administration API** (`/api/v1/erp/natural-person-bindings`, `/api/v1/erp/natural-person-independence/evaluate`, `/api/v1/erp/external-party-contracts/:id/{independence,authorize,review-completion}`) enforces these checks at the HTTP boundary for ERP Administrators in Admin Duty. The canonical domain implementation is `src/models/erp/natural-person-independence.js`; operating-arrangement authority integration is in `src/models/erp/operating-arrangements.js`.

## 6. Identity-Aware SoD Conflict Dispositions, Non-Waivable Catalogue & Risk Acknowledgement (`#1070`)

Canonical domain implementation: `src/models/erp/sod-conflict-disposition.js`.

### 6.1 Conflict Detection vs. Four-State Disposition

Conflict detection runs unconditionally per **natural person** (after collapsing multiple accounts, logins, sessions, API tokens, and service principals via `src/models/erp/natural-person-independence.js`) across **all** governance modes (`SINGLE_OWNER`, `TWO_PARTY_FOUR_EYES`, `DUAL_DUTY_MAKER_CHECKER`, `SOD_DISABLED`) with **zero `SINGLE_OWNER` conflict-detection bypass**. Organisation-wide grant aggregates where genuinely distinct natural persons hold each endpoint of a `G_sod` edge evaluate as `PREVENTED`.

Every evaluated conflict resolves to exactly one disposition (`CONFLICT_DISPOSITIONS`):

- `PREVENTED` — incompatible capabilities are held by genuinely distinct natural persons; enforcement blocks conflicting assignment/action.
- `MITIGATED` — the combination remains possible for one person, but active, independent, in-scope, evidenced, and non-overdue compensating control(s) cover the exposure. The underlying conflict remains visible and is never reported as segregated.
- `ACCEPTED` — an authorised decision-maker explicitly records a bounded risk acceptance (or, for a sole operator with no independent principal, an **accountable-owner acknowledgement**). Acceptance is never mitigation, never independent review, and never SoD compliance.
- `UNCONTROLLED` — fail-closed default when no active evidenced control or valid bounded acceptance applies, or when an acceptance expires, is revoked, or is superseded.

### 6.2 Versioned Non-Waivable Critical Conflict Catalogue (`v1.0.0`)

Non-waivability is determined exclusively by matching the explicit, versioned `NON_WAIVABLE_CONFLICT_CATALOGUE` (`NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION = '1.0.0'`); it is **never** inferred from UI labels or display strings. Non-waivable conflicts remain hard-blocked (`NON_WAIVABLE_CONFLICT_BLOCKED`) regardless of governance mode, organisation size, partnership agreement, compensating controls, or risk acceptance:

| Catalogue ID | Rule Code | Title | Scope / Match Rule | Waivable / Owner-Acknowledgeable |
| :--- | :--- | :--- | :--- | :--- |
| `NW-001` | `SOD-CRIT-01` | Privileged Administrator Self-Escalation | Admin self-granting ERP Admin, Module Admin, or Approver/Owner privileges | No / No |
| `NW-002` | `SOD-CRIT-02` | Same-Module Administrator & Operational Approver/Owner | Combining `isModuleAdmin` with `approver`/`owner` on the same module, or `privileged_administration` + `business_authorisation` | No / No |
| `NW-003` | `SOD-CRIT-03` | Shared Credential or Unattributed Identity Bypass | Shared credentials or unbound actor identities destroying natural-person attribution | No / No |
| `NW-004` | `SOD-CRIT-04` | IAM Privilege Administration + Operational Approval/Release or Security Oversight | `settings:iam:manage` combined with `books:journal:approve`, `payables:batch:release`, `payroll:run:approve`, or `treasury:transfer:release`; or `privileged_administration` + `security_oversight` | No / No |

### 6.3 Documented 4-Level Residual-Risk Scale (`v1.0.0`)

All risk acceptance and accountable-owner acknowledgement records MUST use the documented 4-level `RESIDUAL_RISK_SCALE` (`RESIDUAL_RISK_SCALE_VERSION = '1.0.0'`). Numeric-only risk scores without defined likelihood and impact criteria are rejected (`NUMERIC_ONLY_RISK_SCORE_REJECTED`):

| Level | Likelihood Criteria | Impact Criteria | Escalation Threshold & Max Review Window |
| :--- | :--- | :--- | :--- |
| `low` | Rare or unlikely under routine operations; low-value exposure | Immaterial impact; readily detected and reversible within routine close | Accountable owner or authorised principal; max 365 days |
| `moderate` | Possible during normal operations where duties overlap across bounded workflows | Noticeable error or policy breach recoverable via detective controls | Unconflicted principal approval or sole-operator acknowledgement with detective review; max 180 days |
| `high` | Likely or readily exploitable without independent oversight (cash, supplier bank, payroll, GL control overlap) | Material financial loss, fraud exposure, or statutory reporting error | Unconflicted principal approval (or sole-operator acknowledgement where no independent principal exists) plus compensating control / external review; max 90 days |
| `critical` | Direct bypass of core identity, privilege, audit-integrity, or non-waivable security boundaries | Severe systemic compromise, self-escalation, or unattributed control bypass | Hard-blocked (`CRITICAL_RESIDUAL_RISK_FORBIDDEN`); cannot be accepted or owner-acknowledged |

### 6.4 Bounded Risk Acceptance vs. Sole-Operator Accountable-Owner Acknowledgement

Every acceptance record must specify: `conflictId`, `affectedNaturalPersonIds`, `activities`/`capabilities`, `scope` (`entityId` and limits), `rationale` (>= 15 chars), `alternativesConsidered`, 4-level `residualRisk`, `accountableRiskOwnerId`, `acceptanceBasis`, `evidence`, bounded `startDate`/`endDate`/`reviewDate`, and `revocationConditions`.

- **Multi-principal entities (`TWO_PERSON`, `PARTNERSHIP`, `STRUCTURED_TEAM`):** Conflicted beneficiaries (affected persons and related parties) are blocked from approving their own exception (`CONFLICTED_BENEFICIARY_SELF_APPROVAL_FORBIDDEN`). When all principals are conflicted or a principal deadlock is active, Entry exposes `UNRESOLVED_GOVERNANCE_ESCALATION` (`ALL_PRINCIPALS_CONFLICTED` or `PRINCIPAL_DEADLOCK`) with disposition `UNCONTROLLED` rather than inventing an approver.
- **Sole-operator accountable-owner acknowledgement (`SINGLE_OPERATOR`):** Distinctly labelled `ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT` with `noIndependentApproverAvailable: true`, `isIndependentApproval: false`, `isIndependentReview: false`, and `claimsSodCompliance: false`. Attempting to represent it as independent approval, independent review, or SoD compliance is rejected (`OWNER_ACKNOWLEDGEMENT_CANNOT_CLAIM_INDEPENDENCE`).
- **Fail-closed expiry reversion:** Passing `endDate`, recording `revokedAt`, or setting `supersededBy` automatically reverts the conflict disposition to `UNCONTROLLED`.
