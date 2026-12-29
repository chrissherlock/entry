# Browser acceptance testing with Playwright

- **Status:** Active infrastructure; smoke, deterministic identity and Catalog Admin inventory authorization coverage
- **Tracked by:** [Issue #208](https://github.com/chrissherlock/entry/issues/208), [Issue #211](https://github.com/chrissherlock/entry/issues/211)
- **Implementation:** [PR #209](https://github.com/chrissherlock/entry/pull/209), [PR #210](https://github.com/chrissherlock/entry/pull/210)
- **Architecture decision:** [ADR-0020 — Browser Acceptance Testing and Accounting Verification](../adr/0020-browser-acceptance-testing-and-accounting-verification.md) (Proposed)
- **Audience:** Entry contributors, reviewers, CI maintainers and anyone preparing browser-level acceptance evidence

## 1. Purpose

Entry uses Playwright for browser-driven acceptance tests against a running Entry
application. These tests exercise the application through its HTTP server and a
real browser. They are intended to prove that a user-visible workflow works
across the browser, frontend, HTTP routes, authentication and domain services.

The browser suite is one layer in the testing strategy. It does not replace:

- **Unit tests:** small functions and isolated business rules.
- **Service tests:** domain behaviour, transactional invariants and state changes.
- **API/contract tests:** request validation, response contracts, authentication
  and integration boundaries.
- **Integration tests:** collaboration between services, databases, outbox
  delivery and downstream systems.
- **Accounting reconciliation tests:** journal correctness, subledger-to-Books
  tie-outs, control-account balances and period/reporting outcomes.

A passing browser test proves only the assertions it actually makes. In
particular, the initial smoke test does not prove that a Receivables adjustment
has posted to Books, that a journal is correct, or that a subledger reconciles.
A browser journey that uses a stubbed Books acknowledgement is not evidence of
end-to-end accounting correctness.

## 2. Testing architecture diagrams

### Test layers and evidence boundaries

The layers are complementary. Higher-level tests exercise more of the running
system, but they do not make lower-level assertions redundant. Accounting
acceptance adds a further requirement: inspect the actual Books journal and
reconcile the relevant balances.

```mermaid
flowchart TB
    UNIT["Unit tests<br/>Pure rules and calculations"]
    SERVICE["Service tests<br/>Domain invariants and transactions"]
    API["API and contract tests<br/>HTTP validation and authorization"]
    BROWSER["Browser acceptance<br/>Real browser and running Entry"]
    INTEGRATION["Service integration<br/>Database, outbox and service boundaries"]
    ACCOUNTING["Accounting acceptance<br/>Actual Books journals and reconciliation"]
    UNIT --> SERVICE --> API --> BROWSER
    API --> INTEGRATION --> ACCOUNTING
    BROWSER --> ACCOUNTING
```

A passing test at one layer is evidence only for the behaviour and assertions
that layer actually exercises. For example, a service test with a Books stub
does not establish that Books created a journal.

### Isolated browser-run lifecycle

Each runner owns its Entry process, data directory and diagnostics. The runner
waits for an observable readiness response and tears down only resources it
created.

```mermaid
flowchart TD
    START["Start Playwright runner"] --> ALLOC["Allocate unique .tmp data directory and artifact directory"]
    ALLOC --> SERVER["Start Entry on loopback with NODE_ENV=test and isolated DATA_DIR"]
    SERVER --> READY{"Ready endpoint returns success before timeout?"}
    READY -- No --> FAIL["Fail with server log and startup diagnostics"]
    READY -- Yes --> BROWSER["Launch Chromium and execute browser tests"]
    BROWSER --> RESULT["Record assertions, trace, screenshot and video on failure"]
    RESULT --> STOP["Stop and wait for Entry process"]
    FAIL --> STOP
    STOP --> CLEAN{"Configured data path is inside runner .tmp directory?"}
    CLEAN -- Yes --> REMOVE["Remove only this runner's data directory"]
    CLEAN -- No --> REFUSE["Refuse cleanup and report unsafe path"]
    REMOVE --> END["Finish and publish CI artifacts"]
    REFUSE --> END
```

### Target Receivables browser-to-Books acceptance path

This vertical slice is now exercised across the Playwright browser journey
and the tenant-isolated Books integration test. The browser journey uses
distinct server-recognised principals and the actual Books service for invoice,
debit-memo and late-fee posting. The integration test inspects persisted Books
journals and reconciles the source-invoice AR balance against the actual GL
control account; it does not infer accounting success from a browser message
or outbox delivery status alone.

```mermaid
sequenceDiagram
    autonumber
    actor Maker as Preparer
    participant UI as Chromium and Entry UI
    participant AR as Receivables API and service
    participant DB as Receivables tenant database
    actor Checker as Independent approver
    participant OB as Shared outbox dispatcher
    participant BK as Actual Entry.Books
    participant QA as Reconciliation assertions

    Maker->>UI: Create debit memo or assess late fee
    UI->>AR: Submit with authenticated session and idempotency key
    AR->>DB: Validate source invoice, policy, tax and persist pending adjustment
    DB-->>UI: Pending approval with adjustment identity
    Maker->>UI: Attempt self-approval
    UI->>AR: Submit approval request as original maker
    AR-->>UI: Deny by server-side separation-of-duties rule
    Checker->>UI: Review and approve
    UI->>AR: Approve as distinct authorised principal
    AR->>DB: Record approval and enqueue trusted Books event
    OB->>BK: Deliver event through actual Books API
    BK->>BK: Validate event and create journal
    BK-->>OB: Valid journal acknowledgement
    OB->>DB: Acknowledge event and update source invoice once
    QA->>BK: Read journal and AR control balance
    QA->>DB: Read source balance, aging and exposure
    QA->>QA: Reconcile exact integer-cent movements
```

If posting fails or the event is dead-lettered, the source invoice balance
must remain unchanged. A retry or duplicate delivery must not create a second
journal or apply the same source-invoice movement twice. The completed scenario
also includes partial credit memos, cash applications and write-offs in the
same controlled ledger history.

## 3. Current implementation and coverage

The initial harness currently provides:

| Capability | Current implementation |
| --- | --- |
| Browser | Chromium through Playwright Test |
| Application under test | A real `node src/index.js` process |
| Network boundary | Loopback HTTP at `127.0.0.1` |
| Data | Disposable catalog and system databases under a runner-specific `.tmp/` directory |
| Startup condition | HTTP `/readyz`, bounded to 120 seconds |
| Liveness assertion | `/livez` |
| Browser assertion | Root application page, document title, accessible skip link, isolated ERP provisioning, role-specific principals, Catalog Admin inventory authorization, and Receivables debit-memo/late-fee browser workflows with actual Books acknowledgement |
| Server log | `.artifacts/playwright/<runner-id>/entry-server.log` |
| Browser diagnostics | Failure trace, screenshot and video; HTML report |
| CI | Separate `browser-e2e` job with uploaded diagnostics |

The suite includes an infrastructure smoke test, deterministic ERP identity
provisioning, a Catalog Admin inventory authorization journey, and a Receivables
debit-memo/late-fee workbench journey.

The Catalog Admin journey drives the actual `/systems` screen, verifies
Catalog Admin session and scoped bearer access, rejects anonymous and
tenant-session access, proves the bearer cannot access token-management or
system-mutation routes, and exercises token creation and revocation through
the UI.

The Receivables journey creates and posts a source invoice through the running
Books service, composes and submits a debit memo in the browser, verifies
self-approval denial and independent approval, and waits for the Books
acknowledgement before asserting the source-invoice balance change. It also
creates a versioned late-fee policy, assesses a server-calculated fee, prevents
duplicate assessment, approves and dispatches the fee through Books, and
exercises rejection-with-reason and read-only UI/API denial.

The `test/receivables-books-reconciliation-tenant.test.js` integration test drives the complete multi-document scenario through the actual Books API: invoice, multiple debit memos and late fees, partial/full credit memos, receipt recognition, partial/full cash applications, bad-debt provision, partial/final write-offs and a separate fully cash-settled invoice. It inspects persisted Books journals and verifies the final Receivables source-invoice projection equals the Books AR control-account balance to the cent for each isolated tenant. The service regression suite additionally covers historical as-of reconstruction, pending reservations, failure/retry, duplicate delivery and concurrent dispatch. The Books posting-rule contract tests exercise each AR event type against the authoritative ledger-event endpoint.

## 3. Prerequisites and installation

Use the Node.js version declared by the repository's `.nvmrc` and npm.

Install the exact dependency versions in the lockfile, then install Chromium:

```bash
npm ci
npx playwright install --with-deps chromium
```

On a development machine where browser operating-system dependencies are
already installed, `npx playwright install chromium` may be sufficient.

Do not install Playwright globally. The repository-pinned version is part of
the test contract and is installed through `package-lock.json`.

## 4. Running the suite

Run all browser tests:

```bash
npm run test:e2e
```

Open Playwright's interactive runner:

```bash
npm run test:e2e:ui
```

The suite starts its own application process. It deliberately sets
`reuseExistingServer: false`; it must not silently attach to a developer's
already-running Entry process.

The default address is `http://127.0.0.1:4173`. If that port is occupied, set
a different valid port:

```bash
ENTRY_E2E_PORT=4174 npm run test:e2e
```

The port must be an integer from 1 through 65535. The configured server URL is
always constructed as loopback HTTP; this harness is not a mechanism for
pointing browser tests at staging or production.

### Timeouts

The current configuration deliberately bounds the major wait points:

| Operation | Bound |
| --- | ---: |
| Application readiness | 120 seconds |
| Individual test | 30 seconds |
| Locator expectation | 5 seconds |
| Browser action | 10 seconds |
| Navigation | 15 seconds |

A timeout should fail with a useful diagnostic, not wait indefinitely. If a
workflow needs a longer bound, document why and keep it finite. Do not solve
flakiness by adding arbitrary sleeps; wait for an observable application state
or a specific network/response condition.

## 5. Process and data isolation

The test runner creates a unique data directory under `.tmp/` and supplies it
to the server using `DATA_DIR`. A run identifier is established once by the
Playwright configuration and reused if configuration is evaluated again in a
worker process. The exact absolute data-directory path is also passed through
the project's `use` configuration to the worker fixture; the fixture must not
reconstruct it from its own `process.pid` or independently derive a path.
Entry's normal catalog startup and migration path is used against that
directory. The test does not point at the developer's default data directory.

The server is started with:

- `NODE_ENV=test`;
- `HOST=127.0.0.1`;
- the runner-selected `PORT`;
- the runner-specific `DATA_DIR`;
- a runner-specific `ENTRY_E2E_ARTIFACT_DIR`.

The wrapper script starts the Node process, captures its output in the
dedicated server log, forwards termination, and waits for the process to exit.
The Playwright web-server lifecycle owns startup and shutdown. The configured
`globalTeardown` module must export one default async function, as required by
Playwright Test; cleanup logic belongs inside that function rather than at
module top level. Global teardown removes only the data directory explicitly
assigned to that runner, after checking that it is inside the repository's
`.tmp/` directory and has the expected name prefix.

The test directory, Playwright output, HTML report and diagnostic directories
are ignored by Git. They are disposable test outputs, not application data or
fixtures to commit.

### Implemented deterministic identity fixture

The browser suite now provisions a real multi-database Entry environment through
the normal HTTP setup and administration APIs. The worker-scoped
`entryEnvironment` fixture:

1. Confirms that the fresh catalog reports first-run setup is required.
2. Reads the one-time token generated by Entry itself from
   `.first-run-setup-token` inside the runner-owned data directory. Entry stores
   only the token hash in the catalog and writes the raw token with owner-only
   permissions. The fixture verifies those permissions and never logs or uploads
   the token as an artifact.
3. Completes Catalog Administrator setup through
   `POST /api/v1/auth/setup`.
4. Creates a disposable ERP with the Receivables module enabled through the
   authenticated Catalog API, supplying a per-run system administrator.
5. Signs in to that ERP using Admin Duty and creates three separate human
   principals through `POST /api/v1/users` and the ordinary ERP grant model:
   - **Preparer:** Receivables operator with `ar_billing_clerk`.
   - **Approver:** Receivables approver with `ar_approver`.
   - **Read-only:** Receivables viewer with no domain role.
6. Verifies that the system administrator can see all three users. The test
   then signs in as each principal through the normal login endpoint, checks
   the authenticated session identity and confirms that none can access user
   administration.
7. Creates a catalog-owned `catalog.systems.read` bearer credential through
   the Catalog Admin API. The raw token and Catalog/system session cookies remain
   in the worker fixture's memory only and are not logged or uploaded.

Passwords are generated from cryptographically random bytes for each runner.
They are held only in the worker fixture's memory and are not printed,
persisted in test artifacts or committed. The setup token is consumed by the
normal first-run setup flow and deleted by Entry. The fixture does not seed
identity tables directly, mint synthetic sessions, add test-only authentication
routes, disable authorization, or use a service-token shortcut.

The fixture is worker-scoped and receives the runner's exact
`entryDataDir` project option; it does not derive a directory from the worker
process ID. The Entry server and data directory are runner-scoped, so a worker
replacement would otherwise see the same Catalog state.

Before the first mutating setup request, the fixture atomically creates a
mode-0600, non-secret `.entry-e2e-provisioning-state.json` marker in that
directory. It records the current provisioning stage and remains
`in_progress` if the worker is interrupted. The marker becomes `complete`
only after all principals, grants and credentials have been provisioned and
verified. An exception records `failed`. Any later worker attempt—whether the
first attempt failed, was interrupted, or completed but lost its in-memory
credentials—fails closed before making another HTTP request. It does not infer
freshness from `setupRequired`, retry against partial state, or attempt to
delete live SQLite files. The stateful browser spec runs serially so a failed
journey does not continue in a replacement worker with lost credentials.

The marker contains no passwords, session cookies, bearer tokens or setup
tokens. The runner's existing global teardown remains responsible for removing
the disposable runner-owned directory at the end of the run. A failed
provisioning attempt therefore fails the browser run rather than attempting an
unsafe in-process rollback; the next run receives a new runner data directory.

#### Identity provisioning sequence

```mermaid
sequenceDiagram
    autonumber
    participant PW as Playwright worker
    participant FS as Runner-owned DATA_DIR
    participant HTTP as Entry HTTP API
    participant CAT as Catalog and ERP databases
    PW->>HTTP: GET setup status
    PW->>FS: Read one-time setup token
    PW->>HTTP: POST first-run Catalog setup
    HTTP->>CAT: Create Catalog Administrator and session
    PW->>HTTP: POST create ERP with system administrator
    HTTP->>CAT: Create isolated ERP and enable Receivables
    PW->>HTTP: POST system login as Admin Duty
    HTTP->>CAT: Authenticate system administrator
    loop Preparer, approver and read-only
        PW->>HTTP: POST create user with Receivables grants
        HTTP->>CAT: Persist user and module grants
        PW->>HTTP: POST normal operator login
        HTTP-->>PW: Server-issued session cookie
        PW->>HTTP: GET authenticated identity and forbidden admin route
        HTTP-->>PW: Identity and authorization result
    end
    PW->>PW: Assert distinct identities and access boundaries
```

This is fixture and authentication coverage, not yet the debit-memo or late-fee
browser journey. The generated principals are ready for the next vertical
slice; the fixture does not create customers, source invoices or financial
documents.

### Catalog inventory authorization acceptance

The Catalog Admin inventory test uses the same isolated catalog and the real
Catalog Admin UI. It verifies both the browser-visible inventory and the
server-side authorization boundary:

- Catalog Administrator session: inventory screen and API are allowed.
- Catalog-scoped `catalog.systems.read` bearer: inventory GET is allowed.
- Anonymous request, ordinary ERP System Administrator session and a valid tenant-scoped integration bearer: denied.
- Catalog bearer on token-management or system-mutation routes: denied.
- UI token creation displays the raw secret once; the list endpoint does not
  return it. Revocation is immediate and the revoked token can no longer read
  inventory.
- Inventory response is checked for physical storage identifiers and paths.
- Trace, screenshot and video capture are disabled for this credential-handling
  test because the one-time secret and authenticated cookies must not enter CI
  artifacts. Assertions and server-side audit evidence remain available.

The test does not treat a hidden tab as authorization evidence. It submits the
requests directly through the HTTP interface as well as driving the UI.

```mermaid
flowchart TD
    A["Catalog inventory request"] --> B{"Server-resolved identity"}
    B -->|"Catalog Admin session"| C["Allow inventory GET"]
    B -->|"catalog.systems.read bearer"| D{"Exact scope, active and unexpired?"}
    D -->|"Yes"| C
    D -->|"No"| E["Deny"]
    B -->|"ERP session or tenant token"| E
    C --> F["Sanitised inventory response"]
    F --> G["No paths, filenames or credential material"]
    H["Read token used on another catalog route"] --> E
```

### Isolation rules for future fixtures

As the suite grows, fixture setup must preserve these rules:

1. Each runner receives its own catalog and all tenant/system databases created
   by that run.
2. Tests must not connect to a developer's default database, a shared staging
   database, or production.
3. Test setup must be deterministic and repeatable from a clean data directory.
4. Test identities, ledgers, customers, invoices, policies and documents must
   be created by explicit fixture/provisioning code, not assumed to exist.
5. Cleanup must be scoped to resources owned by that runner. Never use broad
   deletion or wildcard cleanup against a shared database or directory.
6. Parallel execution must not share mutable tenant fixtures unless the
   fixture has an explicit concurrency-safe isolation design.
7. A failed test must leave enough diagnostic evidence to identify the
   failing state without preserving sensitive credentials or real customer data.

## 6. Security and authentication boundaries

Browser tests must exercise the same server-side authentication and
authorization decisions as the application. The harness must not add a
production route that bypasses authentication, accept a caller-supplied actor
identity, disable role checks, or treat hidden/disabled UI controls as the
security boundary.

The current fixture provisions test principals only inside the disposable
Playwright data directory. It completes Entry's normal first-run Catalog setup,
creates an ERP through the authenticated Catalog API, and creates users through
the ordinary system user API with normal ERP module grants. It does not add a
test-only authentication route, disable permission checks, write identity rows
directly, or mint synthetic sessions. Each run uses cryptographically random
passwords generated per run. Entry creates the first-run setup token during
catalog initialization, stores only its hash in the catalog, and writes the raw
token to the runner-owned `.first-run-setup-token` file with owner-only
permissions. The fixture reads and verifies that file, then consumes the token
through the normal setup endpoint without logging or uploading it. This fixture is
invoked only by the Playwright worker against its runner-owned loopback server.

For maker/checker acceptance, the suite must prove both sides of the rule:

- the preparer cannot approve their own adjustment, including by submitting a
  direct HTTP request rather than relying on a disabled button;
- a distinct authorised approver can approve it, and an unauthorised or
  read-only principal cannot.

Never commit passwords, tokens, session cookies, setup tokens, production
identifiers or real financial data. Use generated test credentials and
ephemeral secrets. Do not include credentials in Playwright traces, screenshots,
video, console output or uploaded artifacts.

## 7. Browser test authoring standards

### Prefer user-facing selectors

Use accessible semantics first:

- `getByRole()` with an accessible name;
- `getByLabel()` for labelled inputs;
- `getByPlaceholder()` only where placeholder text is itself part of the UI
  contract;
- `getByText()` for stable user-visible content.

Use `data-testid` only when a stable accessible locator is not available or
would be ambiguous. Test IDs should identify meaningful controls or regions,
not encode implementation details.

Avoid selectors based on CSS classes, styling, DOM depth, positional indexes or
framework-generated attributes. Such selectors couple tests to the current
markup rather than to the user experience.

### Assert outcomes, not implementation

A useful test checks what the user can observe and what the system persisted.
For financial workflows, this includes the resulting document state and the
authoritative downstream accounting state where that is within the scenario.

Do not use arbitrary sleeps. Wait for a visible status, a specific response,
a durable state transition, or a known readiness condition.

Each test should:

- have a descriptive name that states the behaviour under test;
- establish its own prerequisites or use a documented isolated fixture;
- assert both successful outcomes and relevant negative outcomes;
- avoid depending on execution order or state left by another test;
- use bounded waits and produce diagnostics when a wait fails;
- clean up only the data it owns.

Keep tests at the narrowest layer that proves the requirement. Do not use a
browser for every validation permutation that is already exhaustively covered
by service tests; reserve browser coverage for critical user journeys,
authorization boundaries and cross-layer integration.

## 8. Diagnostics and failure investigation

The harness retains:

- **Entry server log:** `.artifacts/playwright/<runner-id>/entry-server.log`;
- **Playwright test output:** `test-results/`;
- **HTML report:** `playwright-report/`;
- **Trace:** a Playwright trace for failed tests;
- **Screenshot and video:** retained when a test fails.

Open the HTML report locally with:

```bash
npx playwright show-report playwright-report
```

Open a retained trace with:

```bash
npx playwright show-trace <path-to-trace.zip>
```

When investigating a failure, inspect evidence in this order:

1. The failed assertion and its timeout message.
2. The trace timeline, including actions, navigation and network requests.
3. The screenshot/video to understand the visible state.
4. The Entry server log for startup, route, database and shutdown errors.
5. Relevant CI step output and the exact commit tested.

Distinguish a server startup/readiness failure from a browser assertion failure,
an authentication failure, a domain validation failure and a downstream
integration failure. Treat unexplained intermittent outcomes, timeouts, order
sensitivity or resource races as suspected flakiness immediately: preserve the
first failure and stop the current workstream while investigating. Do not wait
for repeated reproduction before taking action. Follow the repository's
[mandatory flaky-test response](../../devdocs/testing/test-methodology.md#mandatory-response-to-flaky-or-suspected-flaky-tests).
A passing retry alone does not establish reliability.

CI uploads the test output, HTML report and server logs when the browser job
fails or is cancelled. Successful runs retain their normal Actions logs without
uploading redundant diagnostic artifacts. Failure/cancellation artifacts are
retained for 14 days. They may contain application state and diagnostic
information; treat them as test evidence, not public fixtures, and keep secrets
and real personal/financial data out of them.

## 9. Continuous integration

The `browser-e2e` job is separate from the Node.js test shards and pins its
hosted runner to `ubuntu-24.04`. In CI (`CI=true`), `playwright.config.js` runs
Playwright 1.57.0's pinned `chromium-headless-shell` build (revision `1200`)
and `ffmpeg` (revision `1011`), while local runs default to Google Chrome
(`channel: 'chrome'`, overridable via `ENTRY_E2E_CHANNEL` or `'none'` for
bundled Chromium).

Rather than pulling a multi-gigabyte container image or cold-faulting the
runner's 296 MB desktop Chrome binary from cold EBS storage on every run, the
job caches `~/.cache/ms-playwright` (pinned `chromium-headless-shell` r1200 and
`ffmpeg` r1011) alongside exact pure-JS `node_modules` using `actions/cache@v6`,
keyed strictly on OS, architecture, pinned browser/ffmpeg revisions, `.nvmrc`
and `package-lock.json` (with no `restore-keys` fallback). A runtime check
against `node_modules/playwright-core/browsers.json` fails fast if a Playwright
upgrade changes the expected revisions without updating the cache key.

The job:

1. checks out the exact commit;
2. restores the version-pinned Playwright headless runtime and `node_modules`
   cache (falling back to `npm ci` and parallel verified ZIP downloads from the
   Playwright CDN on cache miss);
3. selects the preinstalled `.nvmrc` Node.js binary directly from
   `$RUNNER_TOOL_CACHE` and verifies `chrome-headless-shell`, the FFmpeg
   executable/installation marker, `node_modules/.bin/playwright` and the
   pinned `browsers.json` revisions; the FFmpeg binary is executed for a
   version check after a fresh install, but is not needlessly paged in on each
   verified cache hit;
4. executes `package.json`'s `scripts["test:e2e"]` directly with `CI=true` and
   a four-minute step bound (with `use.contextOptions.reducedMotion = 'reduce'`
   and application-level `prefers-reduced-motion` scroll support);
5. uploads `test-results/`, `playwright-report/` and `.artifacts/playwright/`
   when the job fails or is cancelled (14-day retention); successful runs avoid
   the artifact-upload step.

Live npm dependency vulnerability auditing runs in parallel in the required
`dependency-audit` job (`npm audit --package-lock-only`), so warm dependency
caches never skip security auditing. The overall browser job remains bounded to
15 minutes.

### Opt-in performance profiling

For a diagnostic run that must not be used as an under-20-second benchmark,
open **Actions → CI → Run workflow**, select the branch under investigation,
and leave **Capture a Node.js CPU profile of the Entry server** enabled. A
manual dispatch runs only the browser job; the normal pull-request path remains
unprofiled and retains its ordinary timing characteristics.

The opt-in run records:

- Catalog creation/close and identity-migration durations, plus backup cleanup;
- Entry server startup phases (runtime contract, configuration, storage trust,
  Catalog open/migrations, application composition and HTTP listen);
- aggregate API route latency and status counts, including total and maximum
  duration per route;
- Node.js event-loop delay percentiles and maximum delay;
- a V8 CPU profile of the Entry server, retained as the
  playwright-cpu-profile workflow artifact for three days;
- the existing Playwright UI-stage, fixture-provisioning, request/response and
  DOM-refresh timings.

The CPU profile is diagnostic instrumentation and adds overhead. Never count
that run towards the complete-job performance target. Use the profile to find
hot server functions, then validate any proposed optimization with ordinary,
unprofiled CI runs. The profile contains function/source locations rather than
request bodies or credentials; existing browser trace, screenshot and video
retention rules remain unchanged.

The Node.js test shards remain independently responsible for the complete Node
unit, integration, migration, architecture and contract test suite. A green
browser job does not replace or imply a green accounting integration test.
Review all required jobs and the tested commit SHA before treating CI as
acceptance evidence.

`playwright.config.js` sets `workers: 2` with `fullyParallel: false`: tests
within `tests/browser/entry-fixtures.spec.js` remain strictly sequential inside
one worker (sharing their isolated worker-scoped ERP fixture), while the
read-only `tests/browser/entry-smoke.spec.js` suite runs concurrently in the
second worker with its own isolated browser context and full failure trace,
screenshot and video capture. Retries remain disabled (`retries: 0`) so that an
intermittent failure is visible rather than silently converted into a green
result.

## 10. Planned Receivables acceptance coverage

The next browser slice is the debit-memo and late-fee workflow. The following
matrix defines the intended evidence; it is not claimed as implemented by the
initial smoke test.

| Journey | Actor | Required browser and server assertions |
| --- | --- | --- |
| Create debit memo | Preparer | Select eligible posted source invoice; validate line/amount/tax constraints; create adjustment; show pending state |
| Invalid debit memo | Preparer | Reject invalid source, amount, customer/ledger mismatch and over-credit without creating a financial side effect |
| Self-approval | Original preparer | UI must not offer approval; direct approval request must be denied by server-side SoD |
| Independent approval | Separate approver | Authorised approver can approve; decision and actor are durably recorded |
| Rejection | Separate approver | Rejection requires a reason; rejected adjustment does not alter posted source balance |
| Late-fee policy | Authorised operator | Create/version policy with effective terms; enforce validation and permissions |
| Late-fee assessment | Preparer | Server calculates amount from source balance, overdue days, policy version, cap and effective tax version; caller cannot choose the amount |
| Duplicate submission | Same principal | Reuse idempotency key safely; same request replays; changed payload conflicts |
| Failed posting | System/outbox | Failure/dead-letter leaves source invoice balance unchanged and exposes a clear operational state |
| Posted adjustment | Books-authorised workflow | Books acknowledgement is authoritative; source invoice balance increases once, adjustment balance remains zero |
| Read-only access | Read-only principal | Can inspect only permitted data; cannot create, approve or reject |

Tests must include meaningful validation and error-handling paths, not only the
happy path. The browser should verify visible messages and the persisted state
after each important transition.

## 11. Actual Books integration and accounting reconciliation

The browser suite must not use a fake Books acknowledgement for accounting
acceptance. The full vertical slice must drive the real Receivables outbox through
the actual Books API/service and inspect authoritative Books results.

The integration fixture must be isolated and deterministic. It must establish
its own ledger, accounts, tax configuration, customer and source invoice using
supported application/service setup. It must not silently depend on a developer's
chart of accounts or a pre-existing database.

The acceptance scenario must verify at least:

1. The source invoice is posted and its opening balance and Books control-account balance are known.
2. Debit memo and late-fee documents retain their source invoice identity and their own approval/posting lifecycle.
3. Pending, rejected and failed adjustments do not change the posted source-invoice balance or Books control balance.
4. A successful Books acknowledgement produces the expected journal and increases the source invoice balance exactly once.
5. The adjustment document itself retains zero receivable balance; it is not counted as a second receivable.
6. Duplicate delivery and retry do not create a second journal or apply the source balance movement twice.
7. Partial credit memos reverse the original source-line tax cumulatively and exactly.
8. Cash applications and write-offs reduce the correct source invoice balance and post to the expected Books accounts.
9. Aging attributes adjustment movements to the source invoice and uses the source invoice due-date bucket.
10. Customer/group exposure does not double-count the source invoice or omit pending adjustment commitments.
11. Reconstructed subledger totals agree with the relevant Books AR control-account balance for the same ledger and as-of date.

The scenario must include multiple documents, partial credits, cash applications and
write-offs in a single coherent ledger history. Assertions must compare exact
integer-cent amounts, document/source references, journal IDs and accounting
period/date semantics. A test that merely receives HTTP 2xx or observes an
outbox row marked delivered is insufficient.

Record the fixture's opening state, each expected movement and final
reconciliation. On failure, diagnostics should identify the document, event,
journal and balance component that diverged without exposing credentials.

## 12. Scope, completion and review

Issue #208 remains open until the agreed browser infrastructure, role-based
workflow acceptance, real Books integration, multi-document reconciliation,
CI artifacts and documentation are implemented and reviewed.

A PR or test report must state precisely:

- which browser journeys ran;
- which principals and permissions were exercised;
- whether Books was real or stubbed;
- which journals and source documents were inspected;
- which balances and reports were reconciled;
- which CI run and commit SHA provide the evidence;
- what remains untested.

Do not describe a smoke test as end-to-end accounting verification. Do not close
the acceptance issue solely because the UI renders or a mocked service test
passes.
