# Node.js Unit-Test Profiling

> Status: Diagnostic timing capture available; CPU profiling is a follow-up.
> Related: [Issue #312](https://github.com/chrissherlock/entry/issues/312)

## Purpose

Find slow individual Node.js tests and test files before changing concurrency, sharding or implementation. The first pass records test-runner timing events without enabling CPU profiling or modifying the normal test command.

The latest baseline inspected for issue #312 completed 473 tests in approximately 39.54 seconds of test-runner time with eight workers.

## Run locally

Run:

    npm run test:profile

Optional settings:

    ENTRY_TEST_PROFILE_CONCURRENCY=4 npm run test:profile
    ENTRY_TEST_PROFILE_DIR=.artifacts/my-test-profile npm run test:profile

The default run mirrors the normal test command's skip pattern and eight-worker concurrency. It does not change npm test.

## Outputs

The command writes to .artifacts/unit-test-profile/:

- events.jsonl — structured Node test-runner completion and per-file summary events.
- summary.md — slowest test files and slowest individual leaf tests.
- summary.json — machine-readable report, Node version, concurrency, test counts and elapsed wall time.

The custom reporter records test name, source file and line, nesting, pass state and duration. It deliberately does not record test stdout/stderr or exception payloads.

The slowest-test ranking excludes parent tests that contain nested subtests so parent and child durations are not double-counted. File durations are process wall time and include file-level setup/teardown and waiting.

## CI profiling run

The dedicated Node.js test profiling workflow runs automatically for the perf/unit-test-profiling pull-request branch, or can be started manually with the GitHub Actions Run workflow control after the workflow is available on the default branch.

It uploads the raw event log and generated summaries as a 14-day artifact. The profiling workflow is separate from required CI and does not change its runtime.

## Targeted CPU profiles

After the timing report identifies repeatable slow files, run:

    npm run test:profile:cpu

The current focused capture profiles the five slowest candidates identified in the initial timing pass. Each file runs alone with test concurrency 1, and Node's built-in V8 CPU profiler writes raw .cpuprofile files under .artifacts/unit-test-profile/cpu/. The test runner and its isolated test process may each emit a profile; metadata.json records the file, Node version, elapsed time and profile count.

Open a raw profile in Chrome DevTools (Performance panel, Load profile) or another compatible viewer. CPU profiles show sampled JavaScript/native CPU activity; they do not explain sleeps, network waits or other off-CPU time. Keep the timing report alongside them when interpreting results.

The dedicated profiling workflow uploads these CPU profiles with the timing report. This extra capture runs only in the opt-in profiling workflow, never in normal required CI.

## How to use the first report

1. Compare the slowest file durations with the slowest individual leaf-test durations.
2. Repeat the timing run to check whether the same files/tests remain expensive.
3. Inspect source and setup/teardown for repeatable outliers.
4. Select only a few CPU-heavy candidates for V8 .cpuprofile capture and flamegraph rendering.
5. If duration is mostly waiting (child-process startup, filesystem work, timers or HTTP), use targeted spans or request timing rather than treating it as CPU cost.

Do not optimise solely from a single timing sample. Keep existing assertions, isolation and coverage intact.


## Initial findings — 2026-12-20

The first complete run using the default Node test discovery completed 473/473 tests successfully with eight workers in 39.60 seconds. A repeat run completed in 39.33 seconds. The second run's slowest file timings were:

| File | Duration in full suite | Tests |
|---|---:|---:|
| `test/integration/catalog/catalog-lifecycle-deployment.test.js` | 22.54 s | 7 |
| `test/request-tracing-auth.test.js` | 11.55 s | 8 |
| `test/entry-erp-satellite-apps.test.js` | 6.97 s | 3 |
| `test/receivables-tenant-lifecycle.test.js` | 6.24 s | 1 |
| `test/integration/catalog/database-inventory.test.js` | 6.10 s | 10 |

The five focused CPU-profile targets were then run separately. These isolated timings are not directly comparable to the full-suite file durations because they avoid contention from the other seven test workers:

| Focused file | Isolated elapsed | V8 profiles |
|---|---:|---:|
| Catalog lifecycle/deployment | 6.29 s | 9 |
| Request tracing/auth | 5.84 s | 9 |
| Receivables tenant lifecycle | 2.36 s | 2 |
| Receivables Books reconciliation | 2.54 s | 2 |
| Receivables HTTP | 5.51 s | 1 |

### CPU findings

- **Repeated authentication setup is a real CPU cost.** The request-tracing/auth profile accumulated about 1.89 seconds in `scryptSync`, reached through `hashPassword` and `verifyPassword`. Its fixture recreates a catalog, creates two tenant users and logs users in for each of the eight tests. The catalog lifecycle profiles also show about 0.93 seconds in `scryptSync`.
- **Database schema and migration work is another hotspot.** Catalog lifecycle profiles show substantial sampled time in `ensureLeasingSchema`, `createDatabase`, `ensurePhase10EnterpriseModulesSchema`, `applyControlAccountMigrationV2` and related schema/seed functions. This is evidence to investigate repeated provisioning and migrations, not a reason to skip migration coverage.
- **Receivables HTTP is a wait, not a CPU hotspot.** Its profile contains approximately 5.11 seconds of idle samples in a 5.43-second profile. The source has a deliberate 5,100 ms sleep at `test/receivables-http.test.js:173` to test idempotency expiry. [Issue #315](https://github.com/chrissherlock/entry/issues/315) tracks replacing the real sleep with an injected clock while retaining the real middleware and tombstone assertions.
- **The tenant lifecycle and Books reconciliation tests have mixed costs.** Their profiles show authentication hashing, schema setup and request/trace-store work; inspect those paths before proposing changes.

Raw timing events, JSON/Markdown summaries and 23 V8 CPU profiles are available in [profiling run #6](https://github.com/chrissherlock/entry/actions/runs/50593903946) as [artifact node-unit-test-profile-6](https://github.com/chrissherlock/entry/actions/runs/50593903946/artifacts/17352733497).

### Interpretation cautions

The full-suite per-file durations include contention under eight-way test execution; the focused CPU runs execute one test file at a time and therefore show a different wall-clock profile. CPU samples from multiple V8 isolates may overlap, so summed profile sample durations can exceed the focused run's wall time. The `(idle)` samples are useful evidence of waiting and should not be interpreted as JavaScript CPU work.

The next investigation should focus on repeated catalog/auth fixture setup and schema provisioning. Keep the existing functional, security and accounting assertions intact.


## Full-suite CPU profiling and visual reports

Run the complete suite with timing events and V8 CPU sampling enabled for the test runner and its child test processes:

    npm run test:profile:full

This remains opt-in. It uses the same test discovery, local-OCR skip pattern and eight-worker concurrency as the normal test command. It does not alter npm test or required CI.

The full capture writes events.jsonl, summary.json and summary.md; raw cpu/*.cpuprofile files; graphs/file-duration-chart.svg; graphs/slow-test-duration-chart.svg; graphs/aggregate-flamegraph.svg; graphs/cpu-timeline.svg; and graphs/profile-index.json.

The aggregate flamegraph measures sampled CPU work accumulated across processes. It is not elapsed wall time; parallel workers overlap. The CPU timeline preserves each process profile as a separate row and distinguishes active JavaScript/native samples from idle/event-loop waiting. File and test charts show wall-clock durations. Read these views together: a long test with little CPU activity is waiting or blocked, not necessarily doing excessive computation.

The workflow uploads the complete report directory as a 14-day artifact. The artifact contains timing metadata and CPU profiles only; it does not capture test stdout/stderr, exception payloads, credentials, cookies or business request bodies.


## CPU effort mapped back to test files

The full profiler records PID/parent-PID metadata for each Node process. CPU profiles are attributed to the test file that owns the process; spawned helpers (such as syntax-check subprocesses) inherit the nearest parent test-file attribution. The artifact adds cpu-hotspots-by-test.md, cpu-hotspots-index.json and graphs/file-cpu-effort-chart.svg so aggregate CPU functions can be tied back to the tests that trigger them. Profiles without a matching test process remain grouped as unattributed runner work.


The process map records both PID and worker-thread ID. This is important because V8 can emit multiple profiles for one PID; attribution resolves the profile thread first and falls back to the owning process before walking parent processes.
