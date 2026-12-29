# Aggregation of marginal gains for Entry testing

**Status:** Normative engineering principle  
**Owner:** Engineering  
**Updated:** 2026-12-21  
**Scope:** Test design, local feedback, test execution, CI orchestration, diagnostics and test infrastructure  
**Tracking:** [#250 — Hybrid test-suite reorganisation](https://github.com/chrissherlock/entry/issues/250); [#290 — CI performance: full workflow under 26 seconds](https://github.com/chrissherlock/entry/issues/290)

## 1. Principle

Entry adopts an **aggregation of marginal gains** approach to test quality and test-system performance.

The idea is simple: do not wait for one large optimisation. Find many small, evidence-backed improvements across the whole testing system, retain the ones that improve it, and compound their effects over time.

The objective is not merely to make CI faster. It is to make trustworthy feedback:

- faster to obtain;
- more relevant to the change being made;
- more deterministic and reproducible;
- easier to diagnose when it fails;
- cheaper to maintain;
- at least as strong in its protection of accounting, security, data integrity and user-visible behaviour.

**Optimise the cost of trustworthy evidence, never the appearance of success.**

## 2. Non-negotiable guardrails

A performance change must not:

1. Remove meaningful assertions, test cases, invariant coverage or required test layers merely to improve timing.
2. Turn integration or browser tests into source-text checks when runtime behaviour is what matters.
3. Weaken isolation, transaction rollback, fixture cleanup, deterministic setup or failure diagnostics.
4. Hide failures through retries, broad skips, swallowed errors, non-blocking failures or non-required jobs.
5. Trade correctness for speed in financial calculations, rounding, currency handling, posting rules or persistence.
6. Declare success based on one unusually fast run or a local-only measurement.

Test selection may be risk-based, but the complete required suite remains the merge gate. A focused local test command is a feedback aid, not a replacement for CI.

## 3. Where to look for marginal gains

Review the complete feedback system, not only the test runner.

| Area | Examples of worthwhile improvements |
|---|---|
| Test design | Remove duplicate scenarios; make each test prove a named invariant; replace broad setup with the smallest valid fixture. |
| Test implementation | Avoid repeated parsing, unnecessary filesystem work, redundant object construction and expensive polling. |
| Fixtures and lifecycle | Reuse safe immutable setup; isolate mutable state; close handles; make cleanup reliable; avoid hidden global state. |
| Database work | Use appropriate in-memory or temporary databases; avoid repeated migrations where the boundary does not require them; measure transaction and fixture costs. |
| Parallel execution | Balance shards by measured duration; isolate tests that cannot safely run concurrently; reduce contention rather than blindly increasing workers. |
| CI orchestration | Remove redundant commands; overlap independent required jobs; cache version-pinned dependencies; avoid installing tools in jobs that do not use them. |
| Browser tests | Reuse a correctly versioned browser installation; keep browser scope focused; retain traces, screenshots and video on failure. |
| OCR and external tools | Provision only in the job that needs them; cache safely; keep a real representative integration test. |
| Diagnostics | Make failure output actionable; preserve logs and artifacts; make it easy to identify the slow or failing test. |
| Developer workflow | Provide fast focused commands while keeping full-suite verification explicit and discoverable. |

These are investigation prompts, not blanket instructions. Measure before changing architecture or adding tooling.

## 4. Measure before and after

Every non-trivial optimisation should record:

- the exact command, workflow, job or test boundary measured;
- baseline and post-change duration;
- test count and relevant invariant coverage;
- environment, runtime and dependency versions;
- cold-cache versus warm-cache state;
- whether the measurement is wall-clock time, test-process time or a single step;
- reliability observations, including failures, flakes and reruns;
- diagnostic evidence retained.

For CI, distinguish:

1. **End-to-end workflow duration** — workflow start until all required jobs finish. This is the primary developer feedback metric.
2. **Critical-path duration** — the longest dependency path through required jobs.
3. **Job duration** — each required job's elapsed time.
4. **Step duration** — setup, dependency installation, test execution, browser provisioning and artifact handling.
5. **Test-process duration** — time spent executing tests, separate from runner setup and orchestration.

Do not add parallel job durations and call the sum workflow time. Do not infer workflow duration from the slowest test process alone.

Use comparable runs. For a claimed sustained improvement, collect at least three successful runs under comparable conditions and report the range and median, not just the best result. Note cache state and runner variation. An improvement that exists only on a warm cache must say so.

## 5. One change, one hypothesis, retained evidence

Prefer small experiments that answer a specific question.

For each proposed gain:

1. Identify an observed cost or source of friction.
2. State a falsifiable hypothesis about why it occurs.
3. Choose the smallest change that can test that hypothesis.
4. Preserve the same required coverage and diagnostics.
5. Run the relevant focused tests, then the complete required CI workflow.
6. Compare before and after using the same measurement boundary.
7. Record the result, including failed experiments and regressions.
8. Keep, revise or revert the change based on evidence.

Where practical, change one major variable at a time. If multiple changes must be combined, record them separately so their effects can be understood.

A failed experiment is useful if it leaves behind a clear explanation of what was learned. Do not quietly erase failed attempts from the performance history.

## 6. Balance speed, signal and reliability

A fast flaky suite is not a fast feedback system. Track:

- failure rate and rerun rate;
- tests whose outcomes depend on execution order;
- shared-resource contention;
- shard balance and long-tail tests;
- setup and teardown failures;
- diagnostic completeness.

Known or suspected flakiness is a stop-work priority, not an optimisation item to defer. Preserve the first failure and investigate its root cause before continuing the current workstream. If it blocks momentum and cannot be fixed immediately, temporarily quarantine only the smallest affected scope, document the evidence and restoration condition, and track the repair in an owned issue. Restore the test to required CI after repeatable verification. A rerun that happens to pass does not count as a reliability improvement.

Do not use automatic retries to turn unstable tests green without recording the original failure. Retries may be used as a diagnostic or containment mechanism only when their behaviour is visible and they do not conceal a required failure.

A test should be removed or merged with another only when its evidence is genuinely redundant. Preserve distinct boundaries: unit tests prove local policy and calculations; integration tests prove persistence and cross-component workflows; contract tests prove compatibility; browser tests prove rendered user behaviour.

## 7. The 26-second CI target

The current performance objective tracked by [#290](https://github.com/chrissherlock/entry/issues/290) is:

> **Complete the full required CI workflow in under 26 seconds, without reducing coverage, weakening required checks or removing failure diagnostics.**

The target is measured from workflow start until all required jobs finish. It is not the duration of the Node test command alone. Always report both the end-to-end workflow duration (`workflow.created_at` to final job completion) and the repository-controlled critical path alongside runner queue delay (`job.created_at` to `job.started_at`).

The target is not considered sustainably achieved until at least three comparable successful full-workflow runs complete under 26 seconds. Record the individual job timings and cold/warm cache conditions.

The 26-second objective is a performance target, not permission to bypass meaningful verification. If external hosted-runner infrastructure constraints prevent every run from staying under 26 seconds without weakening evidence, retain the stronger suite and report the constraint honestly with raw timestamp evidence.

## 8. Maintain a marginal-gains register

Record each material experiment in the CI performance issue or linked pull request using this compact format:

| Field | Record |
|---|---|
| Observation | What cost, delay, duplication or instability was measured? |
| Hypothesis | Why should the proposed change help? |
| Change | What exactly changed? |
| Safety | Which tests, assertions, jobs and diagnostics were preserved? |
| Measurement | Before/after, measurement boundary, cache state and run links. |
| Result | Retain, revise or revert; explain why. |
| Follow-up | Next smallest useful experiment. |

Keep failed experiments as learning records. Avoid claiming an improvement without a reproducible measurement.

## 9. Responsibilities in the existing test documentation

This principle complements, rather than replaces, the established test documents:

- [Test methodology](test-methodology.md) defines how to choose and design tests.
- [Test architecture](test-architecture.md) defines classification, ownership and placement.
- [Test-suite inventory](test-suite-inventory.md) records the suites that actually exist and their evidence limits.
- [Test invariant matrix](test-invariant-matrix.md) maps important invariants to their enforcement and test evidence.
- [Developer Quality & Diagnostics Handbook](../developer-quality-and-diagnostics.md) records tools, their purpose, use and limitations.
- [#290](https://github.com/chrissherlock/entry/issues/290) records the active CI performance experiments and measurements.

Update the inventory and invariant matrix when test evidence changes. Update the diagnostics handbook when tooling or CI behaviour changes. Keep performance observations and experiment outcomes in the linked issue/PR so the rationale remains auditable.

## 10. The operating habit

At each test or CI change, ask:

- Can we get the same trustworthy evidence with less work?
- Is any setup, assertion, fixture or test execution being repeated?
- Is the slow part actually on the critical path?
- Can independent work run safely in parallel?
- Is the test proving behaviour at the correct boundary?
- If it fails, will the developer know why?
- Have we measured the effect and preserved the evidence?

Small gains compound. Make them deliberate, measurable and safe.
