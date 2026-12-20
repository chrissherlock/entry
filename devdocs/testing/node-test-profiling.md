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
