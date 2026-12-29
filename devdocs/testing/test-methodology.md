# Entry testing methodology

**Status: Normative engineering guidance**  
**Scope:** All production code, APIs, database changes, integrations, migrations and user-facing workflows in Entry.  
**Architecture companion:** [Test-suite architecture](test-architecture.md).  
**Tracking:** [#250 — Hybrid test-suite reorganisation](https://github.com/chrissherlock/entry/issues/250).

This document defines how Entry tests are selected, designed, implemented, reviewed and used as evidence. The architecture document defines where tests live and how they are classified. This document defines how we decide what to test and what constitutes convincing evidence.

## 1. Start with behaviour and invariants, not files

For each change:

1. State the intended externally observable behaviour.
2. Identify the business, security, data-integrity and lifecycle invariants that must remain true.
3. Identify the authoritative owner of the behaviour and the production enforcement point(s).
4. Identify the boundaries through which the behaviour can be exercised.
5. Choose the smallest set of tests that proves the behaviour at each relevant boundary.
6. Record the test layer, domain owner and invariant tags in the suite inventory and invariant matrix when coverage or classification changes.

A test is valuable when it would fail for a meaningful regression. Test count, line coverage and assertion count are not substitutes for that evidence.

For changes to existing behaviour, first find the existing tests and their enforcement boundaries. Extend or relocate them deliberately; do not create a second test merely because a new file or issue has been introduced.

## 2. Select the test boundary deliberately

Use the approved classifications in [test-architecture.md](test-architecture.md). Prefer the narrowest boundary that can prove the invariant, and add higher-boundary tests where composition introduces additional risk.

| Test layer | Use it to prove |
|---|---|
| Unit | Deterministic calculations, parsing, validation and policy, with no external resource dependency. |
| Service/component | Service orchestration and collaborator behaviour without bringing up the full application. |
| Database integration | Real SQLite constraints, transactions, rollback, concurrency, migrations, persistence and recovery. |
| HTTP/API integration | Routing, middleware, authentication, duty/role authorization, request validation, idempotency, serialization and persisted effects. |
| Cross-module integration | Producer-to-consumer hand-offs, outbox delivery, trusted producer authority, Books posting, rejection, retry, replay and reconciliation. |
| Contract | Compatibility of OpenAPI, events, manifests and other versioned interfaces. |
| Browser/end-to-end | Rendered workflows, navigation, interaction, accessibility and user-visible outcomes. |
| Architecture/governance | Ownership, registration, dependency rules, security boundaries and documentation governance. |
| Migration/legacy | Upgrade paths, old data shapes, backup/restore, compatibility, retirement gates and rollback safety. |

Do not substitute one layer for another. A pure policy test does not prove that HTTP middleware invokes the policy. An HTTP success response does not prove a durable outbox hand-off. A balanced journal test does not prove a module's producer authorization. Keep distinct evidence when the enforcement points are distinct.

## 3. Design tests around explicit claims

Each test or cohesive test group should make clear:

- **Given:** the relevant initial state, actor, permissions, configuration and data.
- **When:** the operation or transition under test.
- **Then:** the observable result and the invariant that must hold.

Prefer behaviour-oriented test names. Assert meaningful outcomes, not private implementation details, incidental call counts or exact internal sequencing unless those are part of the contract.

For each important operation, consider the applicable cases:

- expected successful behaviour;
- invalid input and boundary values;
- unauthorised or wrong-owner actors;
- conflicting or stale state;
- duplicate/replayed requests;
- failure before commit and failure after an external hand-off;
- rollback, retry, recovery and reconciliation;
- audit attribution and redaction;
- concurrent or repeated execution.

Do not mechanically add every category to every test. Select cases based on the operation's actual risks and document why a category is not applicable where that decision is non-obvious.

### Independent expected results

Expected values must be derived independently of the production implementation under test. Avoid calling the same helper to calculate both the actual and expected result. For complex calculations, use reviewed worked examples, hand-calculated vectors, independently derived fixtures or authoritative published examples, and explain assumptions and rounding.

A test that merely repeats the implementation's formula can preserve the same defect on both sides.

## 4. Accounting and monetary correctness

Financial tests require stronger numeric discipline than ordinary application tests.

- Use the canonical money/decimal APIs and the currency's defined minor-unit rules; do not introduce ad hoc floating-point comparisons.
- Assert exact outcomes in the authoritative unit at each boundary. The current Books journal columns store integer cents; currency-aware transaction amounts use their currency's defined minor units. Do not conflate these representations or use broad epsilon tolerances to conceal a one-cent or one-minor-unit discrepancy.
- Test intermediate precision separately from final posting precision where calculations legitimately retain sub-minor-unit precision.
- Make the rounding mode, rounding point, currency, tax treatment and sign convention explicit in fixtures.
- Include positive and negative values, zero, half-way rounding cases, very small values, large supported values and values near safe numeric limits where relevant.
- Verify conservation properties: debit equals credit; allocations sum to the source amount; schedule principal/interest/closing balances reconcile; tax components reconcile to gross/net; reversals are exact inverses where that is the contract.
- Test foreign-exchange rate direction, precision, conversion timing and rounding separately from same-currency arithmetic.
- Test quantities and unit prices at their own precision; do not assume every financial quantity is a two-decimal currency amount.

Never weaken an exact accounting assertion simply to make a test pass. Investigate the representation, conversion boundary, rounding policy and authoritative business rule.

## 5. Database, transaction and fixture discipline

- Use the real SQLite engine for database semantics, constraints, migrations, locking and transaction behaviour. An in-memory or temporary database is appropriate when it provides the same relevant engine behaviour and isolation.
- Give each test or test worker an isolated database/data directory unless shared state is the explicit subject of the test.
- Make transaction ownership explicit. Verify commit and rollback outcomes, including nested/savepoint behaviour where used.
- Exercise database constraints directly where they are part of the invariant; do not rely only on service-layer validation.
- Use deterministic fixtures with explicit dates, timezones, IDs and state. Avoid dependence on wall-clock time, random values, machine locale or test execution order.
- Register cleanup immediately after acquiring a resource. Close only resources owned by the test; helpers must not silently close a database, server, worker, Catalog or application owned by their caller.
- Ensure cleanup runs on both success and failure. Check for open handles, timers, listeners, servers, workers and temporary files.
- Test concurrency with controlled coordination and assertions about final durable state, not arbitrary sleeps.

### Fixture acquisition and cleanup

For Node.js integration fixtures, make ownership failure-safe from the moment the lowest-level resource is acquired:

1. Acquire a database, temporary directory, server or worker, then register its cleanup immediately—before schema setup, seed data, service construction or other work that can throw.
2. If a helper creates a database and then seeds it or constructs services, pass the Node test context into the helper and register `t.after()` inside the helper immediately after opening the database. Registering cleanup only after the helper returns is too late if setup fails part-way through.
3. If both `t.after()` and an explicit `finally` call the same cleanup, make the cleanup idempotent.
4. When a test owns dependent resources, close them in reverse dependency order. Make cleanup independent: a server-close or app-close error must not prevent database closure or temporary-directory removal. Use nested `finally` blocks or a cleanup runner that attempts every close and reports failures.
5. For HTTP fixtures, wait for the server's `listening` event before reading its address, use an ephemeral port or the shared readiness-aware helper, and await server shutdown. Do not read `server.address()` immediately after `listen()` or leave `server.close()` unawaited.
6. Remove temporary directories in a `finally` that still runs if closing the database or another resource fails.

A fixture/helper is appropriate when it removes incidental setup while leaving the behaviour and ownership visible. Do not hide the invariant, authorization context or lifecycle under test behind a large opaque fixture.

## 6. API, security and cross-module evidence

At API boundaries, distinguish and test the relevant stages: authentication, actor/duty context, authorization, request validation, idempotency, business execution, persistence and response serialization. Assert the intended status/error contract and verify whether state changed.

For cross-module workflows, test the durable lifecycle, not only the happy-path function call:

1. producer authorization and ownership;
2. event/command validation and idempotency;
3. atomic persistence of business state and outbox record;
4. dispatch and consumer acceptance;
5. duplicate delivery and replay safety;
6. rejection, retry/backoff and terminal failure handling;
7. reconciliation, audit correlation and recovery.

Where a failure can occur between stores or services, test the observable state on both sides and prove that recovery does not duplicate financial effects. A dispatcher test with an injected or simulated consumer acknowledgement proves the dispatcher's state machine only; pair it with Books-side inbox persistence and a real cross-module workflow when those hand-off boundaries are part of the change.

Security tests should exercise both the policy and the actual enforcement boundary. Include negative tests for wrong tenant, wrong module, wrong role/duty, revoked/disabled identity, privilege escalation and attempts to bypass the intended path when applicable. Do not treat a UI-hidden control as authorization.

## 7. Contracts, browser workflows and accessibility

- Contract tests should validate the published contract and the implementation's conformance separately where possible. A static schema parse alone does not prove a live endpoint matches it.
- Browser tests should exercise user-visible outcomes and realistic navigation, not duplicate every unit or API assertion.
- Keep browser fixtures isolated and deterministic; capture useful Playwright traces, screenshots and reports on failure where configured.
- Accessibility checks should combine automated checks with explicit keyboard, focus, semantics and interaction assertions for critical workflows. A source-level contract test is not a substitute for rendered browser evidence when rendering is the risk.
- Migration and compatibility tests should retain distinct origin schemas and historical data shapes when they represent different upgrade paths.

## 8. Regression, consolidation and refactoring

When a test fails:

1. Identify the first meaningful failure and reproduce it at the narrowest useful scope.
2. Determine whether it is a product defect, test defect, fixture leak, environment/setup failure or nondeterministic interaction.
3. Trace the failure to the authoritative source and enforcement boundary.
4. Fix the underlying cause rather than weakening the assertion or adding timing/order dependence.
5. Add a regression test that would fail before the fix and pass after it.
6. Run the focused test, relevant neighbouring tests and the complete required suites.
7. Verify the latest commit SHA in CI before merge.

### Mandatory response to flaky or suspected-flaky tests

A flaky test is a defect in the engineering feedback system, not harmless CI noise. Stop the current workstream as soon as a test exhibits unexplained pass/fail variation, a race, order dependence, intermittent timeout, shared-resource collision or other nondeterministic result. Treat it as suspected flakiness while investigating; do not require repeated reproduction before taking it seriously.

1. Preserve the first failure and its exact commit, command, environment, shard, logs and artifacts. Do not rerun first and allow the original evidence to disappear.
2. Reproduce at the narrowest useful scope, then compare isolated and full-suite execution, concurrency, order, cold/warm state and platform where relevant.
3. Identify and repair the root cause in production code, test logic, fixture lifecycle, synchronization, resource isolation or environment provisioning. Do not weaken the invariant or accept transient database/resource errors as valid outcomes.
4. A passing rerun is diagnostic evidence only; it does not prove the test is reliable. Verify the repaired test repeatedly under the conditions that exposed the failure and in the relevant full suite/CI path.
5. If repair cannot be completed promptly and the test blocks other work, temporarily disable/quarantine the smallest affected test scope to restore momentum. Record the exact test, reason, first-failure evidence, risk, owner, restoration condition and a linked repair issue with explicit acceptance gates. Keep all unaffected tests and required checks enabled. The quarantine must be visible in the test and CI reports.
6. Return to the repair as tracked work, restore the test to the normal required suite, and verify repeatable success before closing the repair issue. A temporary skip is never a completed disposition.

Never use blind retries, arbitrary sleeps, unexplained timeout increases, suppressed errors or weakened assertions to manufacture a green result. If an intermittent failure is later shown to be an external infrastructure incident rather than test flakiness, retain the evidence and explain that conclusion before resuming the original workstream.

When moving or consolidating tests:

- preserve original test titles and every meaningful assertion unless a separately reviewed change proves equivalent or stronger failure sensitivity;
- compare test bodies and assertion intent, not just names or line counts;
- retain defence-in-depth across different enforcement boundaries;
- keep module-local tests distinct from cross-module acceptance;
- preserve negative, failure, retry, replay, concurrency, audit, tenant-isolation and recovery cases;
- update the suite inventory and invariant matrix in the same change;
- extract shared helpers only after proving their semantics and cleanup ownership are equivalent.

A test may be removed only when its unique invariant is demonstrably covered elsewhere, the surviving test has equivalent or stronger failure sensitivity, and the reason is recorded in review.

## 9. Development and verification cadence

Follow the incremental cadence in [AGENTS.md](../../AGENTS.md):

- small deterministic logic/policy changes: add and run focused unit tests with the change;
- service, persistence and HTTP composition: add integration tests at the affected boundary;
- module workflows: add cross-module and contract evidence for the hand-offs and invariants involved;
- complete changes: run the repository's required full verification.

Common repository commands (run from the repository root):

```bash
npm ci
node --test test/<relevant-test-file>.test.js
npm test
npm run test:accounting
npm run check:compatibility
npm run test:e2e
```

Use the focused command for diagnosis and fast feedback, not as a replacement for the full suite. Run only the commands relevant to the change during iteration, then complete the required verification before merge. The PR CI gates remain authoritative for the latest commit.

## 10. Test execution time and performance budget

Test runtime is part of the test suite's engineering budget. A change is not performance-neutral merely because its tests pass. Required verification must remain within the repository's agreed feedback-time objectives, and material regressions must be visible before they accumulate.

### Routine evidence — every PR

- Use the elapsed durations already reported by required CI jobs and test commands as the routine performance evidence. A separate full-suite timing/V8 profiling workflow now runs automatically for PRs that change tests, test/profiling tooling, GitHub Actions workflows, package manifests or runtime/test configuration; its artifacts are diagnostic evidence, not a replacement for required CI timing review or a new functional gate. Do not run isolated per-file diagnostics on every successful PR.
- For every PR that changes production code, tests, fixtures, test helpers, test discovery, worker/shard configuration or CI orchestration, inspect and record the latest run's required-job durations and end-to-end workflow duration.
- Compare like with like: same workflow/job boundary, comparable runner and cache conditions, and the same test scope. Record test counts or shard membership when those change.
- Treat a skipped timing/profiling job as **not measured**, never as evidence that runtime was preserved.
- Keep the full required Node, receipt/PDF integration and Playwright acceptance checks required. Runtime objectives do not authorize skipped coverage, weakened assertions, non-blocking checks or hidden retries.

### Budgets and regression triggers

The current end-to-end objective is **under 26 seconds for the complete required CI workflow**, as tracked in [#290](https://github.com/chrissherlock/entry/issues/290) and defined in [Aggregation of marginal gains](aggregation-of-marginal-gains.md). This is a workflow-level budget, not a per-test or Node-only allowance. The target remains an objective until sustained evidence establishes it; a run at or above 26 seconds must be reported as over budget, not presented as compliant.

For routine regression detection:

1. Compare each required job and test-execution step against the recent baseline for that same boundary. Use the median of at least three comparable successful runs where available; retain the range and note cold/warm cache and runner differences.
2. Investigate a repeatable increase of **both at least 10% and at least 3 seconds** in a required job or test-execution step. Also investigate any single change that clearly adds a new serial step or moves work onto the critical path, even if the percentage threshold is not met.
3. If fewer than three comparable runs exist, record the result as provisional. Do not claim a sustained regression or improvement from one noisy run.
4. Distinguish workflow scheduling/queue delay from job execution and test-process time. A workflow exceeding 26 seconds does not, by itself, prove that the code or tests regressed; identify the job and step responsible.
5. If a baseline is already over budget, do not normalize further growth as acceptable. Record the over-budget state and avoid worsening it without an explicit, measured trade-off.

These thresholds are investigation triggers, not permission to ignore smaller cumulative costs. Repeated small increases should be considered together, consistent with the aggregation-of-marginal-gains principle.

### When profiling is required

Use profiling proportionately:

- **Routine PR:** required CI timing evidence remains the performance gate. Matching test/infrastructure PRs also receive an automatic full-suite timing and V8 CPU-profile artifact; inspect it when the change plausibly affects runtime, but do not treat the profile workflow as a substitute for required CI or as proof of a speedup.
- **Observed or suspected runtime regression:** profile the slow job/test boundary to identify where time is spent before attempting an optimization.
- **Test infrastructure changes:** measure before/after when changing test discovery, fixtures, database setup, concurrency, sharding, caching, CI dependencies or browser provisioning.
- **Performance optimization:** retain comparable before/after measurements and the relevant diagnostic artifacts.
- **Unexplained variability or resource contention:** use isolated per-file diagnostics, repeated runs or worker comparisons as appropriate. The repeated 4/8/12-worker concurrency benchmark remains opt-in/manual because it performs nine full-suite passes.

A profiling workflow being optional or skipped does not waive the routine timing review. If the required CI run does not expose enough timing detail to assess a relevant change, record that evidence gap and add the smallest appropriate measurement rather than assuming no regression.

### PR reporting

For relevant PRs, record a compact performance result alongside functional CI evidence:

```text
Performance evidence:
  Required workflow duration:
  Required job/test durations:
  Comparison baseline (run links; median/range where available):
  Budget status: within target / over target / provisional / not comparable
  Regression investigation or profiling: not needed / performed / follow-up issue
```

A PR may be functionally green while its performance status is over budget or unmeasured. Report those dimensions separately. Do not mark a performance-related acceptance criterion complete without the corresponding measurement.

## 11. Pull-request evidence checklist

A testing-related or behaviour-changing PR should make it possible for a reviewer to answer:

- [ ] What behaviour and invariant are changing or being protected?
- [ ] Which module/domain owns the behaviour?
- [ ] Which production enforcement boundary is exercised?
- [ ] Why is each test at the chosen layer?
- [ ] Are expected results independent of the implementation?
- [ ] Are relevant negative, boundary, failure and recovery cases covered?
- [ ] Are money, dates, timezones, IDs and other precision-sensitive values deterministic?
- [ ] Are database, server, worker and temporary resources isolated and cleaned up?
- [ ] Were existing assertions and distinct enforcement-boundary tests preserved?
- [ ] Were the suite inventory and invariant matrix updated when needed?
- [ ] Did focused tests and the complete required Node/browser CI pass on the latest commit?
- [ ] Were required CI workflow/job durations reviewed against the current budget and comparable baseline, with over-budget or unmeasured status recorded honestly?

A reviewer should be able to trace each important invariant from requirement → production enforcement → test evidence. If that trace is missing, the test plan is incomplete.

## 12. Relationship to the other testing documents

- [test-architecture.md](test-architecture.md): classification, ownership, target layout and consolidation rules.
- [test-suite-inventory.md](test-suite-inventory.md): what suites exist, where they live and how they are classified.
- [test-invariant-matrix.md](test-invariant-matrix.md): which invariants are enforced and which tests provide evidence.
- [developer-quality-and-diagnostics.md](../developer-quality-and-diagnostics.md): tools used to detect, diagnose and prevent defects, including profiling and CI timing evidence.
- [aggregation-of-marginal-gains.md](aggregation-of-marginal-gains.md): performance objectives, comparable measurements and optimization experiments.
- [TROUBLESHOOTING.md](../../TROUBLESHOOTING.md): operational instructions for running and diagnosing tests and CI.

Keep these documents complementary: methodology explains how to test; architecture explains where tests belong; inventory and matrix record actual evidence; diagnostics documents tools and workflows.

For performance and quality improvements across the complete feedback system, apply the [aggregation of marginal gains principle](aggregation-of-marginal-gains.md): measure small changes, preserve evidence, and retain only demonstrated improvements.
