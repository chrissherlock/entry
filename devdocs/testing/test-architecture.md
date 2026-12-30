# Entry test-suite architecture

**Status: APPROVED — hybrid layout implementation complete; final evidence limits recorded below**  
**Approved:** 20 December 2026  
**Tracking:** [#243 — Review and consolidate the Entry test-suite architecture](https://github.com/chrissherlock/entry/issues/243)

## 1. Classification model

Every test suite is classified on two independent axes.

### Test layer

| Layer | Responsibility |
|---|---|
| Unit | Deterministic calculations, parsing, validation and policy without external resources. |
| Service/component | A domain service or component in isolation, with only its required collaborators. |
| Database integration | Persistence, constraints, transactions, migrations and recovery against the real database engine. |
| HTTP/API integration | Authentication, context, authorization, request validation, status/error contracts and serialization. |
| Cross-module integration | Producer → outbox → Books acceptance, rejection/replay, reconciliation and recovery. |
| Contract | OpenAPI, event schemas, manifests and compatibility guarantees. |
| Browser/end-to-end | Rendered user workflows and real browser interaction. |
| Architecture/governance | Module boundaries, ownership, registration and repository governance. |
| Migration/legacy | Upgrade, backup/restore, migration-origin, compatibility and legacy-behaviour evidence, including retirement only where the current retirement decision still authorises that mechanism. Historical tests for superseded retirement designs must be marked as such and must not be presented as current safety proof. |

### Domain ownership

Each suite also records its authoritative owner: Books Core, a named satellite module, shared platform, cross-module workflow, legacy compatibility or browser acceptance.

Security, accounting correctness, SoD, idempotency, audit, tenant isolation, regression and recovery are invariant/risk tags. They are not test layers: the same invariant may require proof at multiple boundaries.

## 2. Approved repository layout

```text
test/
  unit/
    books/
    modules/
    shared/
  integration/
    books/
    modules/
    core/          # shared platform / Entry.Core persistence and services
    catalog/       # shared platform / tenant and module registry lifecycle
    runtime/       # shared platform / application and shutdown lifecycle
    cross-module/
  contracts/
    api/
    events/
    manifests/
  architecture/
    module-registry/
    domain-ownership/
    security-boundaries/
    accessibility/  # source-level accessibility contracts
    docs-governance/
  migrations/
    books/
    catalog/
    modules/
    backup-restore/
  legacy/
    books/
    operational-retirement/
    module-compatibility/
  helpers/

tests/
  browser/
    fixtures/
    *.spec.js
```

This is a hybrid layout: the top-level directories communicate test responsibility; nested directories make domain ownership discoverable. Core and Catalog are shared-platform domains, so their database/service suites live in dedicated integration subdirectories rather than being misclassified as Books or satellite-module tests. Browser acceptance remains in Playwright's existing `tests/browser/` tree.

## 3. Non-negotiable consolidation rules

1. Preserve all existing test assertions unless a separately reviewed change demonstrates equivalent or stronger failure sensitivity.
2. Do not infer duplication from shared terminology, issue numbers, or similar filenames.
3. Keep module-local invariants separate from cross-module acceptance.
4. Keep policy tests separate from HTTP/router enforcement tests where they prove different boundaries.
5. Keep migration-origin tests when they exercise distinct legacy data sources.
6. Preserve negative, failure, retry, rejection, replay, concurrency, tenant-isolation, audit-immutability and exact-cent assertions.
7. Extract shared setup only when its semantics and cleanup ownership are genuinely equivalent.
8. Do not let helpers silently close databases, Catalogs, workers or application resources owned by a test.
9. Keep the complete Node suite and Playwright acceptance in PR CI. Do not introduce test tiers or reduce PR coverage without measured evidence and an explicit decision.
10. Introduce coverage thresholds only after module/layer baselines and critical invariant mappings are understood.
11. Treat every flaky or suspected-flaky test as an immediate defect: stop the current workstream, investigate and repair its root cause; if it blocks momentum, temporarily quarantine the smallest affected scope with a linked, owned repair issue and explicit restoration condition, then restore it to required CI after repeatable verification. Never normalize, silently skip or permanently quarantine known flakiness. See the mandatory protocol in [test methodology](test-methodology.md#mandatory-response-to-flaky-or-suspected-flaky-tests).

## 4. Naming and inventory

- Prefer behavior-oriented filenames that identify the domain and invariant.
- Keep issue provenance in comments or test descriptions, not as the only explanation.
- Record each suite's path, test layer, domain owner, invariant tags, production enforcement point and review status in `test-suite-inventory.md`.
- Use `test-invariant-matrix.md` to map critical invariants to their enforcement boundary and surviving tests.
- A suite can contain multiple related cases. Split it when it crosses owners/layers or becomes hard to diagnose, not simply because it is long.

## 5. CI and diagnostics

The current required pull-request CI topology is eight independent jobs:

- Four Node.js test-suite shards, using the exact `scripts.test` command from `package.json` with Node's native `--test-shard=1/4`, `2/4`, `3/4` and `4/4` partitioning. The command uses `--test-concurrency=8`, runs without Playwright devDependencies installed, and excludes the named `PDF text-layer extraction` and `Tesseract OCR` system-tool cases.
- One PDF receipt text-extraction integration job (`pdf-text`), which runs the `PDF text-layer extraction` test with cached official Ubuntu Poppler packages (`libpoppler134`, `poppler-utils`) keyed by runner image version.
- One Tesseract receipt OCR integration job (`receipt-ocr-tesseract`), which runs the real raster PNG and scanned-PDF (`pdftoppm` -> `tesseract`) `Tesseract OCR` tests with cached official Ubuntu Tesseract and Poppler packages (`poppler-utils`, `tesseract-ocr`, `tesseract-ocr-eng`) keyed by runner image version.
- One Playwright browser acceptance job (`workers: 2`, `fullyParallel: false`), running pinned `chromium-headless-shell` (r1200) and `ffmpeg` (r1011) in CI with `Upload Playwright diagnostics` retained under `if: always()`.
- One live dependency security-audit job (`dependency-audit`), running `npm audit --package-lock-only` against the live npm security advisory API so warm `node_modules` caches never bypass vulnerability checks.

These jobs execute independently; the required CI critical path is the slowest required job, not the sum of their durations. The full-suite/V8 profiling workflow is a separate diagnostic workflow, not an additional required job in the eight-job CI set.

`scripts/ci-diagnose-test-files.sh` discovers `*.test.js` recursively beneath `test/`, sorts null-delimited paths, preserves nested relative paths and runs isolated per-file diagnostics only after a Node shard fails. It excludes both the PDF text-layer and local OCR-engine tests, which require separately provisioned tools. It is not run across every file on the passing path. The full profiling script separately runs the Node suite (excluding the PDF test already owned by its dedicated CI job) at configurable concurrency, captures V8 CPU profiles, and writes per-file timing, CPU-hotspot and schema-migration summaries.

Keep the complete Node suite and Playwright acceptance in PR CI. Fix test isolation rather than reducing assertions or silently lowering concurrency when resource collisions appear. Review runtime across each independent job and distinguish job duration from queue delay when measuring the critical path.

## 6. First implementation batch

[PR #249](https://github.com/chrissherlock/entry/pull/249) moves six deterministic suites into the approved unit layer. Only relative import paths change; assertions and test bodies are preserved. The diagnostic runner is made recursive before further test files are moved.

## 7. Staged implementation

1. Establish the unit layer and recursive diagnostics.
2. Classify and relocate remaining pure Books, module and shared-platform unit suites.
3. Move database/service integration suites by owner.
4. Move HTTP/API and cross-module integration suites without merging distinct boundaries.
5. Organize contract, architecture/governance, migration and legacy suites.
6. Extract proven shared fixtures in separate, independently reviewable changes.
7. Re-run full Node and browser suites after each relocation batch and update the inventory/matrix.


## 8. Testing methodology

The classification model and repository layout in this document are complemented by the normative [Entry testing methodology](test-methodology.md). The methodology defines invariant-first test planning, boundary selection, independent expected results, accounting precision, fixture/resource ownership, API/security and cross-module evidence, regression practice and PR verification. Keep the documents complementary: this file governs architecture and placement; the methodology governs test design and execution.
