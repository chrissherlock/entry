# Node.js Unit-Test Profiling

> Status: Full-suite timing and V8 CPU profiling available.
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

The custom reporter records test name, source file and line, nesting, pass state and duration. For failed tests it also records a bounded exception name, message, code and stack so CI failures can be diagnosed from the artifact. It does not record test stdout/stderr or arbitrary test payloads.

The slowest-test ranking excludes parent tests that contain nested subtests so parent and child durations are not double-counted. File durations are process wall time and include file-level setup/teardown and waiting.

## CI profiling run

The dedicated Node.js test profiling workflow runs automatically for pull requests targeting `main` when they change tests (`test/**`), test/profiling tooling (`scripts/**`), GitHub Actions workflows, package manifests, Node/npm runtime configuration or Playwright configuration. It is no longer gated by branch-name prefixes. It can also be started manually with the GitHub Actions Run workflow control.

It uploads the raw event log and generated summaries as a 14-day artifact. The profiling workflow is separate from required CI and does not change its runtime.

## Targeted CPU profiles

After the timing report identifies repeatable slow files, run:

    npm run test:profile:cpu

The current focused capture profiles the five slowest candidates identified in the initial timing pass. Each file runs alone with test concurrency 1, and Node's built-in V8 CPU profiler writes raw .cpuprofile files under .artifacts/unit-test-profile/cpu/. The test runner and its isolated test process may each emit a profile; metadata.json records the file, Node version, elapsed time and profile count.

Open a raw profile in Chrome DevTools (Performance panel, Load profile) or another compatible viewer. CPU profiles show sampled JavaScript/native CPU activity; they do not explain sleeps, network waits or other off-CPU time. Keep the timing report alongside them when interpreting results.

The dedicated profiling workflow uploads these CPU profiles with the timing report. The capture runs in its separate workflow for every matching test/infrastructure PR; it does not add profiling overhead to the normal required CI jobs.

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

This runs automatically for matching test/infrastructure pull requests and remains manually dispatchable. It uses the same test discovery, local-OCR skip pattern and eight-worker concurrency as the normal test command. It does not alter `npm test` or add profiling overhead to the required functional CI jobs.

The full capture writes events.jsonl, summary.json and summary.md; raw cpu/*.cpuprofile files; graphs/file-duration-chart.svg; graphs/slow-test-duration-chart.svg; graphs/aggregate-flamegraph.svg; graphs/cpu-timeline.svg; and graphs/profile-index.json.

The aggregate flamegraph measures sampled CPU work accumulated across processes. It is not elapsed wall time; parallel workers overlap. The CPU timeline preserves each process profile as a separate row and distinguishes active JavaScript/native samples from idle/event-loop waiting. File and test charts show wall-clock durations. Read these views together: a long test with little CPU activity is waiting or blocked, not necessarily doing excessive computation.

The workflow uploads the complete report directory as a 14-day artifact. The artifact contains timing metadata and CPU profiles only; it does not capture test stdout/stderr, exception payloads, credentials, cookies or business request bodies.


## CPU effort mapped back to test files

The full profiler records PID/parent-PID metadata for each Node process. CPU profiles are attributed to the test file that owns the process; spawned helpers (such as syntax-check subprocesses) inherit the nearest parent test-file attribution. The artifact adds cpu-hotspots-by-test.md, cpu-hotspots-index.json and graphs/file-cpu-effort-chart.svg so aggregate CPU functions can be tied back to the tests that trigger them. Profiles without a matching test process remain grouped as unattributed runner work.


The process map records both PID and worker-thread ID. This is important because V8 can emit multiple profiles for one PID; attribution resolves the profile thread first and falls back to the owning process before walking parent processes.


## Controlled worker-concurrency benchmark — 2026-12-20

The opt-in workflow `.github/workflows/benchmark-test-concurrency.yml` runs nine complete timing passes on one GitHub-hosted runner, with the order rotated between rounds to reduce warm-cache/order bias. Each pass uses the same test discovery and local-OCR skip pattern as `npm test`, changes only Node's `--test-concurrency`, and writes an independent report directory. No CPU profiler is enabled in this benchmark.

All 18 measured passes across the two benchmark runs passed **481/481 tests**, with zero failures or skips.

### Initial grouped run

| Workers | Repetition durations (s) | Median |
|---:|---:|---:|
| 4 | 37.304, 36.566, 31.507 | 36.566 s |
| 8 | 29.088, 27.637, 31.236 | 29.088 s |
| 12 | 29.794, 29.693, 30.770 | 29.794 s |

This first pass ran all three repetitions for each worker count together, so it is useful as an initial signal but can be affected by run order and changing runner conditions.

### Interleaved confirmation run

The follow-up rotated worker counts across three rounds (4/8/12, 8/12/4, 12/4/8):

| Workers | Repetition durations (s) | Median |
|---:|---:|---:|
| 4 | 36.854, 36.185, 36.575 | 36.575 s |
| 8 | 35.348, 35.179, 35.128 | 35.179 s |
| 12 | 34.609, 35.314, 35.030 | 35.030 s |

The absolute timings shifted substantially between the two benchmark invocations, which demonstrates hosted-runner/environment variance. The interleaved run is the better comparison: 12 workers were only **0.149 s** faster at the median than 8 workers, while 4 workers were about **1.4 s** slower. The 8-versus-12 difference is too small to justify changing the default, and the initial grouped run actually favoured 8 workers.

**Decision: retain the existing 8-worker default.** There is no robust evidence that increasing to 12 workers materially improves runtime. Do not increase concurrency simply to chase a single sub-30-second sample. All measurements are timing-harness wall time, not a guarantee of the standard GitHub CI duration.

Reports: [initial grouped benchmark](https://github.com/chrissherlock/entry/actions/runs/50606722783) and [interleaved confirmation benchmark](https://github.com/chrissherlock/entry/actions/runs/50607430218).


## Catalog lifecycle scenario extraction — 2026-12-20

[PR #321](https://github.com/chrissherlock/entry/pull/321) extracts the seven independent top-level tests formerly in `test/integration/catalog/catalog-lifecycle-deployment.test.js` into separate files. Node schedules test files across workers, but top-level tests within one file were serial. Each original scenario already owned its own temporary directory and catalog/database. The extracted test bodies were verified byte-for-byte against the original; only imports were narrowed.

Before extraction, the single file took 20.99 seconds in full-suite profile run #21. After extraction, two full-suite captures showed these per-file durations:

| Scenario | Capture 1 | Capture 2 |
|---|---:|---:|
| Pipeline provisioning | 2.69 s | 2.76 s |
| Legacy isolation/migration | 2.12 s | 2.56 s |
| Environment cloning | 1.40 s | 1.43 s |
| Master admin duties | 1.31 s | 1.22 s |
| Change package promotion | 1.26 s | 1.58 s |
| Backup/restore | 0.96 s | 1.33 s |
| Tutorial reset | 0.95 s | 1.06 s |

Both full-suite captures passed 481/481 with no failures or skips; profiling harness elapsed time was 28.41 s and 29.80 s. Required CI passed Node.js (481/481), Playwright and Receipt OCR; repeated Node.js CI also passed 481/481. Standard Node.js runner times were 32.24 s and 37.69 s, so absolute wall time remains subject to runner variation.

The next measured hotspots are Receivables Books reconciliation, Receivables tenant lifecycle, ERP satellite apps, posting-rules engine and catalog database inventory. Keep test assertions and isolation intact when investigating them.


## CI bootstrap overhead: Node.js setup — 2026-12-20

The Node.js CI job has a separate runner-bootstrap cost before test execution. In [CI run #50609025688](https://github.com/chrissherlock/entry/actions/runs/50609025688), the `Set up Node.js` step took approximately **4.74 seconds** (09:44:17.174–09:44:21.913 UTC). The runner did not already have the exact `.nvmrc` version, Node **26.13.1**, in its tool cache, so `actions/setup-node@v7` downloaded and extracted that release, added it to the tool cache, and restored the npm cache. The following `npm ci` took about **0.71 seconds**.

This setup time is outside the `npm test` duration and outside the test-profiler's measured suite wall time. Keep it visible as CI overhead when comparing end-to-end workflow duration with the 30-second test-suite target. Do not remove version pinning or silently use a different Node version to save these seconds. A custom cache of the Node toolchain would need a measured A/B result before adopting it; the current setup is already a small part of the overall workflow.

### Latest post-extraction profile

On PR #321 head `430f7e79e26782bdf188ce30780fa75ef0f20d9e`, the full suite passed 481/481 with eight workers. The profiling harness took 37.288 seconds and captured 271 CPU profiles. The largest file wall times were Receivables Books reconciliation (9.48 s), Receivables tenant lifecycle (9.05 s), satellite roles/core RBAC (6.11 s), security issue #71 module access/SoD (5.79 s), API hardening (5.01 s), and SoD/RBAC hardening (4.95 s).

The new catalog inventory scenarios and satellite scenarios are independently scheduled files. The former catalog inventory file has been decomposed into ten isolated scenario files; the former satellite-app file into three. Each extracted test body was checked byte-for-byte against its source. The next investigation should target the two large Receivables integration tests, using the profile's function-level breakdown before changing any setup or fixture semantics.


## Combined post-merge validation — 2026-12-20

The following measured changes are now on `main`:

- [PR #321](https://github.com/chrissherlock/entry/pull/321), commit `fd85b28ffd662bdd582160cf1cf2070817b7d7f0`: split the independent catalog lifecycle, catalog inventory and ERP satellite scenarios into separate test files. Test bodies were preserved byte-for-byte.
- [PR #322](https://github.com/chrissherlock/entry/pull/322), commit `19ac5b390732d609ae69763bd73fc0ec9719f6c6`: batch the default ISO-4217 currency seed into one multi-row statement.
- [PR #323](https://github.com/chrissherlock/entry/pull/323), commit `06f3c11c871ca77fb55e2e25055e957b250479e3`: trim and recount trace events once per affected trace per worker batch.

The combined post-merge required CI run [#50611182330](https://github.com/chrissherlock/entry/actions/runs/50611182330) passed **483/483 Node.js tests**, Playwright browser acceptance and Receipt OCR. Standard Node test-runner duration was 36.835 seconds.

A fresh full-suite profile of this combined main-branch state is being captured separately so the effects of all three merged changes can be assessed together. Do not infer the combined speedup by adding individual profile deltas; hosted-runner variance and interactions between parallel test files make that invalid.


### Combined post-merge profile result

The combined main state was profiled on PR #324's documentation-only branch (same application/test code as main):
- 483/483 tests passed; zero failures/skips.
- 273 V8 CPU profiles captured.
- Profiling harness wall time: **43.639 s**.
- Standard Node CI on the same code: **24.954 s**; the immediately preceding main push CI measured 36.835 s. This spread is further evidence that hosted-runner conditions materially affect wall time.

The former catalog lifecycle/inventory/satellite serial files are no longer dominant. The largest remaining files are now:
1. Receivables Books reconciliation: 7.94 s wall time, 9.19 s sampled active CPU.
2. Receivables tenant lifecycle: 6.78 s wall time, 7.55 s sampled active CPU.
3. Posting Rules Engine: 6.26 s wall time, 8.04 s sampled active CPU.
4. API hardening: 5.50 s wall time.
5. Books legacy user settings/time context: 5.43 s wall time.

The Books AR reconciliation profile's leading self-CPU functions are `scryptSync` (1.39 s), `runInTransaction` (0.55 s), trace-store worker (0.40 s), `ensureReceivablesSchema` (0.30 s), and `createDatabase` (0.28 s). The Receivables tenant lifecycle profile is led by `scryptSync` (1.00 s), `ensureReceivablesSchema` (0.50 s), `ensurePhase10EnterpriseModulesSchema` (0.45 s), and `createDatabase` (0.41 s). Password hashing strength remains non-negotiable.

The trace-store worker's sampled CPU in the Books AR test is now around 0.40 s in the combined profile, consistent with the separate worker-batching comparisons. The next candidate to inspect is the Posting Rules Engine test and its fixture/migration/trace activity; avoid splitting dependent accounting assertions or reducing coverage.


A second capture on the same combined code state [profile run #39](https://github.com/chrissherlock/entry/actions/runs/50611542031) also passed 483/483 and captured 273 CPU profiles. Its harness wall time was **38.111 s**; the paired standard CI run [#50611542013](https://github.com/chrissherlock/entry/actions/runs/50611542013) passed all required jobs and measured **37.177 s** for the Node suite. The first capture on the same state measured 43.639 s in the profile harness and 24.954 s in standard CI, so the spread remains substantial.

The second profile's slowest files were Receivables Books reconciliation (9.69 s), Receivables tenant lifecycle (8.15 s), request-tracing auth (5.32 s), API hardening (4.96 s), satellite roles/core RBAC (4.92 s), Posting Rules Engine (4.62 s), and request trace store (3.94 s). In the Books reconciliation test, sampled self CPU was led by `ensurePhase10EnterpriseModulesSchema` (2.11 s), `scryptSync` (1.14 s), `createDatabase` (0.54 s), `runInTransaction` (0.45 s), and trace-store worker (0.38 s). In Receivables tenant lifecycle, the leading costs were `createDatabase` (1.41 s), `scryptSync` (0.70 s), `ensureLoanAuditSchema` (0.69 s), `ensurePhase10EnterpriseModulesSchema` (0.55 s), `ensureReceivablesSchema` (0.43 s), and `ensureNovatedLeaseSchema` (0.38 s).

Next investigation: trace the call counts and repeated schema work inside `createDatabase`/catalog setup for these two Receivables tests, starting with `ensurePhase10EnterpriseModulesSchema`. Preserve migration execution, tenant isolation and security hashing; do not add a global schema cache unless it is keyed to the exact live database connection and invalidation semantics are clear.


## Phase 10 schema transaction result — 2026-12-20

[PR #325](https://github.com/chrissherlock/entry/pull/325) is merged as `9474bf20ba6d94ae55526b4d473a9ac70967e9cd`. The Phase 10 enterprise-module DDL and ALTER sequence now runs inside the existing transaction helper, avoiding separate autocommit writes and preserving nested savepoint behaviour.

Four regression tests cover successful commit, partial-DDL rollback, success inside a caller transaction, and failure inside a caller transaction without losing the caller's prior work.

Two full-suite profile runs on the PR head passed 487/487 with 273 V8 profiles each. Harness durations were **30.690 s** and **33.945 s**. The Phase 10 initializer no longer appeared among the top self-CPU functions in either capture. In Receivables tenant lifecycle, `createDatabase` self CPU was 275 ms and 347 ms, compared with 1.41 s in the immediately preceding profile. In Books reconciliation it was 162 ms and 215 ms. These are profile comparisons across different hosted-runner captures, not a controlled end-to-end benchmark.

Post-merge [main CI run #50612743974](https://github.com/chrissherlock/entry/actions/runs/50612743974) passed **487/487 Node tests**, Playwright and Receipt OCR. Standard Node test-runner duration was **32.545 s**.

The next schema-related functions to inspect are `ensureAuthTables`, `ensurePhase8ContactsAndAPSchema`, and `ensurePhase7FixedAssetsAndSchedulesSchema`, which appear in the latest Receivables test profiles. Before applying the same transaction approach, inspect their callers, existing transaction state and migration boundaries. Preserve authentication and all schema migration semantics.


## Grouped Phase 7–10 schema transaction result — 2026-12-20

[PR #326](https://github.com/chrissherlock/entry/pull/326) merged as `46299041727bb0aac904b5dd7a8103a9c56ecdfa`. Phase 7, 8, 9 and 10 schema initialisation now runs inside one transaction, with Phase 10 retaining its nested savepoint. Four tests cover successful setup, rollback across earlier phases when Phase 8 fails, caller transaction preservation, and nested failure preserving caller work.

Two full-suite profile captures on the PR head passed 491/491 with 273 V8 profiles each. Harness wall times were **35.636 s** and **45.592 s**. The individual Phase 7–10 schema initialiser functions no longer appeared among the top self-CPU functions in either Receivables test. This supports reduced DDL/autocommit overhead, but the wall-time range remains runner-dependent.

Post-merge [main CI run #50613606151](https://github.com/chrissherlock/entry/actions/runs/50613606151) passed **491/491 Node tests**, Playwright and Receipt OCR. Standard Node test-runner duration was **37.047 s**.

The next schema-related hotspots in the Receivables tests are `ensureReceivablesSchema`, `ensureLoanAuditSchema`, and `applyLeasingSchema`. Inspect their DDL, callers, and existing transaction boundaries before deciding whether they can safely share the same transactional pattern. Keep authentication hashing cost unchanged.


## Receivables and loan audit schema transaction result — 2026-12-20

[PR #327](https://github.com/chrissherlock/entry/pull/327) merged as `d9d97342cdee7f0e7cd21415306ba7e587d06130`. Receivables and loan audit schema setup now use transaction/savepoint boundaries. The Receivables foreign-key PRAGMA remains outside the transaction, because SQLite ignores changes to `foreign_keys` while a transaction is active.

Eight tests cover commit, rollback after a mid-batch DDL error, nested caller transaction success/failure, and Receivables foreign-key enablement.

Three full-suite profile captures on the PR head passed 499/499 (273 V8 profiles each; harness durations 40.612 s, 40.925 s and 42.644 s). In all three captures, `ensureReceivablesSchema` and `ensureLoanAuditSchema` no longer appeared among the top self-CPU functions for the Receivables tests. Remaining work is now dominated by password hashing, catalog/database setup, migrations, transaction handling and trace-store activity.

Post-merge [main CI run #50614508258](https://github.com/chrissherlock/entry/actions/runs/50614508258) passed **499/499 Node tests**, Playwright and Receipt OCR. Standard Node test-runner duration was **39.224 s**. This is a reminder that the runner's timing variance remains larger than some individual optimisation deltas; do not infer a regression from one slow run.


## Optional durable trace store in non-tracing fixtures — 2026-12-20

[PR #328](https://github.com/chrissherlock/entry/pull/328) merged as `7a01a0e348c23da50026349818cf3862142ebb2d`. Added opt-in `disableTraceStore: true` to `createCatalog` and used it in five integration fixtures that do not assert trace persistence. Default behaviour is unchanged; dedicated trace-store and request-tracing tests continue to use the durable store.

The three main Receivables/Posting Rules tests no longer show durable trace-store creation or worker processing among their top self-CPU functions in the two latest captures. Remaining costs are password hashing, transaction handling, migrations and database creation.

Three CI repeats on the PR head passed 500/500 with Playwright and Receipt OCR; Node durations were 50.283 s, 23.586 s and 36.445 s. Three profile harness durations were 37.890 s, 25.862 s and 29.215 s. The post-merge [main CI run #50615827794](https://github.com/chrissherlock/entry/actions/runs/50615827794) passed 500/500 and both browser/OCR jobs; Node duration was 32.300 s. These measurements show a possible improvement in trace-heavy tests, but runner variance still prevents a consistent sub-30-second claim.


## Rechecking worker concurrency after the test-suite restructuring

The original 4/8/12-worker benchmark predates several subsequent test-suite and fixture changes. The interleaved post-restructuring run below was the final controlled comparison used to choose the eight-worker default. The dedicated benchmark workflow has since been retired: its manual/special-branch-only trigger was not part of normal CI, and no recurring comparison is warranted while the test-runner configuration and workload remain materially unchanged. The measured results below are retained as historical evidence. If a future change materially alters test discovery, worker scheduling, runner resources or suite composition, recreate a controlled benchmark as part of that specific performance investigation rather than maintaining a permanently dormant workflow.


### Post-restructuring concurrency results — 2026-12-20

The interleaved benchmark [run #50616043845](https://github.com/chrissherlock/entry/actions/runs/50616043845) ran nine complete suite passes on one GitHub Actions runner. Every pass completed **500/500 tests**, zero failures/skips.

| Workers | Three durations | Median |
|---:|---|---:|
| 4 | 27.880, 24.842, 23.537 s | **24.842 s** |
| 8 | 25.722, 23.211, 22.861 s | **23.211 s** |
| 12 | 23.524, 23.889, 22.755 s | **23.524 s** |

Eight workers were fastest by 0.313 s versus 12 workers (about 1.3%). Four workers were about 1.6 s slower. The measured differences are small, but there is no robust benefit to increasing to 12, so **retain the existing eight-worker default**. These are timing-harness wall times on one runner; standard CI still shows environment variation.


## CI setup overhead observation — 2026-12-21

The post-merge main CI run [#50616710898](https://github.com/chrissherlock/entry/actions/runs/50616710898) passed all 500 Node tests, Playwright browser acceptance and Receipt OCR.

The Node job log shows:
- `actions/setup-node@v7` step: approximately **6.31 seconds** (from 11:02:49.952 to 11:02:56.267 UTC).
- `npm test` test-runner duration: **37.130 seconds**.
- The 6.31-second setup is CI orchestration overhead, not part of the Node test-runner duration. It is worth tracking separately, but it should not be mixed into the 4/8/12 worker benchmark, which deliberately measures the suite after setup and dependency installation.

The workflow pins Node through `.nvmrc` (`v26.13.1`) and uses `actions/setup-node` to enforce that version and configure npm caching. Do not remove this pin or assume the runner's preinstalled Node is compatible. Before changing setup, compare the action's detailed timing and verify the exact Node version, npm cache behaviour and all three CI jobs. Since jobs run in parallel, the 6.31 seconds is not an additional 6.31 seconds multiplied by three in overall workflow wall time.


The detailed step log identifies the source of most of that setup time: the hosted runner did not have Node 26.13.1 in its toolcache, so `setup-node` downloaded and extracted the pinned Node archive, then added it to the toolcache. The npm cache itself was a hit (about 3.6 MB restored). The log does not support treating all 6.31 seconds as npm-cache overhead. The sensible default is to retain the exact Node pin and cache; replacing this with an unpinned runner Node would trade away reproducibility for a small setup saving.

## Books migration-path phase timings

The full-suite profiling command enables opt-in schema migration timings and writes:

- `.artifacts/unit-test-profile/schema-migration-timings.jsonl` — structured timing events.
- `.artifacts/unit-test-profile/schema-migration-summary.md` — median, p95 and mean totals and phase timings for each event group.

Set `ENTRY_SCHEMA_MIGRATION_TIMINGS=1` to enable instrumentation outside the full profiling command. Optionally set `ENTRY_SCHEMA_MIGRATION_TIMING_FILE` to write JSONL to a file; otherwise records are emitted to the console. Instrumentation is disabled in normal application and test runs.

The Books migration runner records checksum calculation, transaction/savepoint setup, migration execution, migration-record insertion, commit/savepoint release, and the `PRAGMA user_version` update for each pending migration version. The v2 control-account migration records account and journal column inspection, column DDL, trigger DDL, index DDL, and the backfill SELECT. The v3 posting-rules migration separates table and index DDL.

Authentication schema setup records its total duration, while role seeding is broken down into roles-table DDL, statement preparation, and predefined-role upserts. The legacy role-schema compatibility migration is also timed separately within authentication setup. No password material or account/user data is written to timing records.

The instrumentation is diagnostic only: it does not intentionally alter migration ordering, SQL statements, transaction boundaries, password-hashing parameters, or migration coverage. Compare multiple full-suite captures; do not draw conclusions from a single run.


## CI diagnostic-boundary follow-up — 2026-12-21

[PR #446](https://github.com/chrissherlock/entry/pull/446) was superseded after the overlapping final architecture/inventory summary was published in [PR #447](https://github.com/chrissherlock/entry/pull/447). The diagnostic script correction and current handbook updates were reapplied on latest `main` in the follow-up branch. The script now excludes both the separately provisioned `PDF text-layer extraction` and `local OCR engine` cases during failure-only per-file diagnostics, matching the normal Node/PDF job boundary.

The follow-up branch's required CI [run #50770204811](https://github.com/chrissherlock/entry/actions/runs/50770204811) passed all six jobs. Its full-suite/V8 profile [run #50770204688](https://github.com/chrissherlock/entry/actions/runs/50770204688) passed **544/544 tests**, zero failures/skips, across **227 files**, at concurrency **8**, with **27.445 seconds** profiling harness wall time. Artifact: [node-unit-test-profile-248](https://github.com/chrissherlock/entry/actions/runs/50770204688/artifacts/17424388173). The 27.445-second measurement is not an end-to-end six-job CI critical-path measurement. The worker-comparison benchmark was skipped by its existing condition.


## Books/Catalog schema DDL batching and sub-26s CI pipeline — 2026-12-21

Under [#290](https://github.com/chrissherlock/entry/issues/290), six incremental PRs addressed both application/fixture schema overhead and hosted CI setup bottlenecks without deleting tests, weakening assertions or disabling security auditing:

- [PR #406](https://github.com/chrissherlock/entry/pull/406) (`1d8c7d53`): regenerated `package-lock.json` via pinned `npm@11.20.0`, excluded Playwright from Node shards (`npm ci --omit=dev`), selected preinstalled pinned Node directly from `$RUNNER_TOOL_CACHE`, and removed `npm ci` from `pdf-text`.
- [PR #407](https://github.com/chrissherlock/entry/pull/407) (`1d8e72a7`): implemented real `prefers-reduced-motion` guards in `public/systems.js` and `public/a11y.js` (with contract test coverage in `test/architecture/accessibility/wcag-aaa-contract.test.js`) and configured `reducedMotion: 'reduce'` in `playwright.config.js`, reducing `catalog.read-token-revoke.scroll-into-view` from ~915 ms to 22–42 ms.
- [PR #408](https://github.com/chrissherlock/entry/pull/408) (`ad36bb45`): cached the two official Ubuntu `main` Poppler `.deb` archives (`libpoppler134`, `poppler-utils`, ~1.33 MB) keyed on exact runner image version, cutting `pdf-text` from 25.5 s median (39 s on AWS) to 7–12 s exec.
- [PR #409](https://github.com/chrissherlock/entry/pull/409) (`466c74fa`): included current-schema columns in initial `CREATE TABLE IF NOT EXISTS` statements across Books and Catalog (preserving all additive `ALTER TABLE` guards), wrapped `ensureRolesTable`, `ensureAuthTables`, `ensureBooksCoreSchema`, `createCatalog` schema init and `ensureSystemErpRegistration` in `runInTransaction` (nested `SAVEPOINT`, post-commit `.first-run-setup-token` write), fixed a legacy `users_rbac` table-rebuild column-loss bug in `ensureUsersRoleSchema`, prepared Catalog audit SQL statements once per instance, passed `disableTraceStore: true` in 22 verified non-tracing integration fixtures, and added 8 regression tests in `test/integration/core/database-schema-transactions.test.js` (32 tests total).
  - Hosted V8 full-suite profile comparison ([baseline run #50735877285](https://github.com/chrissherlock/entry/actions/runs/50735877285) vs [PR #409 run #50746208735](https://github.com/chrissherlock/entry/actions/runs/50746208735)): `ensureRolesTable` median **10.81 ms → 0.74 ms** (14.7x faster), `roleUpsertsMs` median **9.94 ms → 0.16 ms** (63.7x faster), `ensureAuthTables` median **55.52 ms → 11.23 ms** (4.9x faster), `audit-events.js record` self-CPU **817.6 ms → 189.0 ms** (4.3x faster), `createCatalog` (928 ms) and `createDatabase` (1,094 ms) eliminated from Top 10 self-CPU hotspots, and V8 profile count reduced from **312 → 290** (`-48%` idle time).
- [PR #410](https://github.com/chrissherlock/entry/pull/410) (`f06bc0b7`): switched CI `browser-e2e` to cached pinned `chromium-headless-shell` r1200 + `ffmpeg` r1011, cached exact lockfile-keyed pure-JS `node_modules` (eliminating cold AWS EBS `npm` CLI boot across test jobs), added the parallel required `dependency-audit` job (`npm audit --package-lock-only`), and enabled 2 Playwright workers (`fullyParallel: false`).
- [PR #483](https://github.com/chrissherlock/entry/pull/483) (`f0c8d9ff`): removed the now-serial warm-cache `about:blank` Playwright browser launch, added `--no-triggers` to cached Poppler `dpkg -i`, gated empty `Upload isolated test diagnostics` uploads to `always() && steps.full-test.outcome == 'failure'` (while retaining `Upload Playwright diagnostics` under `if: always()`), and expanded Node's native test-runner matrix from 3 to 4 shards (`--test-shard=1/4..4/4`) after 8 post-PR #410 `main` runs proved 3 balanced shards still reached 26–28 s E2E on 50% of runs.
