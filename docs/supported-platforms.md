# Supported Platforms and Component Compatibility

> **Status: provisional inventory — 23 December 2026.** This document records what the repository currently declares and what its automation actually exercises. It is not yet a claim that every listed operating system, architecture, runtime line or browser is supported. Where the project has not made or verified a compatibility commitment, that gap is stated explicitly.

This is the central compatibility reference for Entry. Installation instructions, development setup, CI and deployment definitions should link here rather than independently inventing version requirements.

## How to read the compatibility status

- **Minimum required**: the oldest version known to provide the APIs and behaviour Entry needs. A candidate minimum is not a supported-version promise until the relevant test matrix passes.
- **Supported**: a combination Entry is prepared to accept for production use and maintain against.
- **Tested**: a combination exercised by an identified automated or release-validation suite. A test of one component does not prove the whole platform combination.
- **Recommended/default**: the version or environment selected by the repository for normal development and CI.
- **Unverified / not declared**: no compatibility commitment should be inferred.

A version listed in an upstream project's support schedule is not automatically supported by Entry.

## Runtime and application components

| Component | Minimum required | Supported by Entry | Tested in repository | Recommended/default | Evidence and notes |
|---|---|---|---|---|---|
| Node.js runtime | **Provisional floor: 22.16.0**. The Catalog migration uses `backup()` from `node:sqlite`, introduced in Node 22.16.0. The complete production API/dependency audit is still pending. | Not yet formally declared. Do not treat every upstream LTS line as Entry-supported. | **26.13.1** is the only exact Node version selected by the main CI jobs and development container. The profiling workflow also reads `.nvmrc`. | **26.13.1**, from `.nvmrc`. | Current docs and installer still say 22.5, which is too low for the migration's `backup()` call. `package.json` currently has no `engines.node`. See [Node SQLite API history](https://nodejs.org/download/release/v22.16.0/docs/api/sqlite.html), [Node release schedule](https://github.com/nodejs/Release#release-schedule), and [Node release policy](https://nodejs.org/en/about/previous-releases). |
| npm | No independent minimum established. The project uses npm's `ci`/install workflows and a v3 lockfile. | Not separately declared. | CI runs the npm bundled with the selected Node distribution for `npm ci` and `npm audit`; the exact npm version is not recorded as a matrix dimension. | Use the npm version bundled with the selected supported Node distribution; do not independently upgrade npm without validating lockfile/install behaviour. | `package-lock.json` has `lockfileVersion: 3`; no `packageManager` field or standalone npm pin is present. |
| Express | Express 5.3.0 is the locked application dependency. Its upstream engine requirement is lower than Entry's provisional Node floor. | Included as the application's required server framework; no separate Express support matrix is published. | Installed from the lockfile during CI. | Lockfile-selected Express 5.3.0. | `package.json` declares `express: ^5.3.0`; `package-lock.json` currently resolves 5.3.0. |
| SQLite engine | Provided by Node's built-in `node:sqlite`; no separately installed SQLite library is required to run the application. | Supported only through a supported Entry Node runtime. No independent SQLite version range is declared. | The test suite exercises the SQLite engine bundled with Node 26.13.1. | Use the SQLite library bundled with the selected Node runtime. | The effective SQLite version is coupled to Node. The standalone `sqlite3` CLI installed in the development container is a developer utility, not the application's database runtime. |
| Playwright | The locked Playwright package and its own browser-revision requirements apply to browser tests; no separate minimum is declared. | Test tooling only; it is not a production browser-support promise. | `@playwright/test` 1.57.0 and its pinned Chromium headless-shell revision 1200 are used by the browser acceptance workflow. | Lockfile-selected Playwright 1.57.0 and its matching browser revision. | `playwright.config.js` selects Chromium. The CI workflow verifies the expected browser revision. |
| Browser engines | No formal minimum browser version has been established. | **Not yet formally declared.** | Chromium only in Playwright browser acceptance tests. Firefox and WebKit are not in the current browser test matrix. | Current stable Chromium for automated acceptance testing. | Entry uses browser-native HTML, CSS and ES modules. Do not interpret Chromium-only E2E coverage as proof of Firefox, WebKit, Safari or Edge support. |

## Why the Node.js minimum is 22.16.0

The proposed minimum is based on a concrete feature Entry uses, not on a preference for a newer Node release.

Entry's Catalog migration needs to create a safe, consistent copy of an existing legacy Books database before it performs schema changes or splits tenant data into the new Catalog layout. That copy must include committed transactions that may still be present in SQLite's write-ahead log (WAL). The migration uses the `backup()` function from Node's built-in `node:sqlite` API to make that SQLite-aware snapshot.

This matters for operators upgrading an existing installation: copying only the main database file while committed changes remain in the WAL can produce an incomplete backup. The SQLite backup API provides the supported database-level backup mechanism used by this migration, so Entry can preserve the original legacy database while it works on a separate copy. This is a data-safety requirement, not an optional optimisation.

The version boundary follows directly from Node's API history:

- Node.js **22.5.0** introduced the built-in `node:sqlite` module. Being able to import that module is therefore not enough to establish compatibility.
- Node.js **22.16.0** introduced `sqlite.backup()`, which the Catalog migration calls.
- Consequently, a runtime such as Node 22.5–22.15 may expose `node:sqlite` and `DatabaseSync`, but it does not provide the backup function Entry currently requires. Such a runtime can pass a simplistic module-import check and still fail when the migration code is loaded or executed.

For that reason, **22.16.0 is the candidate minimum API floor**. It is not the version we recommend new installations select by default, nor does this API fact alone prove that every Node 22 patch release is fully supported. The repository currently pins and tests Node 26.13.1 as its default environment. Entry's final minimum and supported LTS lines remain provisional until the complete production API/dependency audit and required CI matrix have passed.

If you are planning a new production deployment, use the current Entry-recommended/default Node version shown in the table above until the supported-version matrix is formally validated. If you are maintaining an existing deployment, do not downgrade below the documented minimum: doing so can break Catalog migration and put the safety of an upgrade at risk.

References: [Node.js v22.16.0 SQLite API documentation](https://nodejs.org/download/release/v22.16.0/docs/api/sqlite.html) (including the `backup()` API history), [Node.js SQLite API documentation for v22.19.0](https://nodejs.org/download/docs/v22.19.0/api/sqlite.html).

## Operating systems and architectures

| Platform | Minimum required | Supported by Entry | Tested in repository | Recommended/default | Evidence and notes |
|---|---|---|---|---|---|
| Linux server | A distribution capable of running the selected Node runtime and the required shell/service tooling; no distro-wide minimum is established. | Installer and service scripts explicitly target Linux with systemd. A formal distribution/version support list is not yet declared. | Ubuntu 24.04 on GitHub-hosted x64 runners. | Ubuntu 24.04 for CI reproduction. | Installer supports user and system systemd services. CI's Linux result does not prove every Linux distribution. |
| macOS server/local host | No minimum macOS version established. | Installer and service scripts explicitly target macOS with launchd. A formal macOS version support list is not yet declared. | No macOS CI job is currently defined. | Not specified. | The installer can use Homebrew for Node and optional OCR tools. |
| Windows | Not established. | **Not declared; installer explicitly supports only Darwin and Linux.** | No Windows CI job. | Not applicable. | Do not advertise native Windows deployment as supported. A Linux VM/WSL arrangement would need its own documented and tested policy. |
| CPU architecture | No general minimum architecture declared. | Not formally declared beyond the environments actually exercised. | Main CI explicitly selects the x64 Node tool-cache path on Ubuntu 24.04. | x64 for reproducing current CI. | ARM64 and other architectures are not covered by the current CI matrix. |
| Development container | Container runtime/version is not declared as an Entry production prerequisite. | Development convenience only. | The checked-in devcontainer uses `mcr.microsoft.com/devcontainers/base:bookworm` and the Node feature pinned to 26.13.1. | The checked-in devcontainer definition. | The post-create command installs Poppler, Tesseract, the SQLite CLI and npm dependencies. There is no production Dockerfile or published production container image in the inspected repository. |

## Optional operating-system tools and integrations

| Component | Required? | Version policy | Tested in repository | Notes |
|---|---|---|---|---|
| Git | Required by the one-command installer and update workflow; not needed to execute an already-installed checkout. | Minimum version not declared. | Used by repository workflows; no version matrix. | Installer checks presence, not version. |
| Tesseract OCR | Optional. | No minimum or maximum version declared. | Dedicated OCR integration job on Ubuntu 24.04 installs the distribution package. | Scanned-image OCR only; Entry remains usable without it. |
| Poppler utilities (`pdftotext`, `pdftoppm`) | Optional for receipt PDF text extraction and OCR workflows. | No minimum or maximum version declared. | PDF text extraction and OCR integration jobs on Ubuntu 24.04 install distribution packages. | Entry remains usable without local OCR tooling. |
| External database server | Not required by the current application architecture. | Not applicable. | Not applicable. | Entry uses per-system SQLite databases and a Catalog database. |
| Docker / production container runtime | Not currently a documented production deployment path. | Not declared. | No production container build or runtime matrix identified. | The development container is not a production container support commitment. |

## Current Node.js upstream lifecycle (reference only)

As at 23 December 2026, the Node.js release schedule lists:

| Node line | Upstream status | Upstream end of life | Entry status |
|---|---|---|---|
| 22.x | Maintenance LTS | 30 April 2027 | Not yet declared supported by Entry; 22.16.0 is only the provisional API floor pending full audit and CI. |
| 24.x | Maintenance LTS | 30 April 2028 | Not yet declared supported by Entry; not currently exercised by the repository CI matrix. |
| 26.x | Active LTS | 30 April 2029 | Exact version 26.13.1 is the repository's current tested/default Node version. |

Upstream dates can change. Consult the [official Node.js release schedule](https://github.com/nodejs/Release#release-schedule) and [Node.js release information](https://nodejs.org/en/about/previous-releases) before making lifecycle decisions. Production deployments should use an upstream Active LTS or Maintenance LTS release; Entry must additionally verify and declare its own compatibility.

## Support-policy rules to formalise

The following is the proposed policy for the project to adopt as part of the runtime compatibility work:

1. Entry production support is limited to upstream Active LTS and Maintenance LTS Node lines that pass Entry's required CI suite.
2. Entry must declare a specific minimum Node version based on the highest minimum imposed by production APIs and dependencies—not merely the earliest version that can import `node:sqlite`.
3. A Node line is not Entry-supported until its minimum patch floor and relevant CI matrix pass. Adding a version to a workflow without running the full required suite does not establish support.
4. Remove a Node line from supported status no later than its upstream end-of-life date. Publish a migration window before removing a line where practical.
5. Keep the exact development/CI pin separate from the minimum supported version.
6. Browser and operating-system support must be stated only for combinations covered by an explicit test/release-validation plan. Untested combinations remain unverified.
7. Optional OCR utilities must not be described as core runtime requirements.
8. Re-review this document when Node releases change lifecycle phase, a dependency changes its engine requirement, a production API is introduced, or CI/deployment targets change.

## Machine-readable sources of truth

The following repository artifacts currently carry compatibility information:

- `.nvmrc`: exact Node development/CI pin.
- `.devcontainer/devcontainer.json`: development-container base image and Node feature version.
- `package.json` and `package-lock.json`: application dependencies, lockfile format and npm scripts.
- `.github/workflows/ci.yml`: Linux CI runner, Node selection, and browser/optional OCR jobs.
- `.github/workflows/profile-node-tests.yml`: Node profiling workflow and its runtime selection.
- `playwright.config.js`: browser engine and Playwright test configuration.
- `scripts/install-entry.sh` and `scripts/start-entry.sh`: current runtime preflight and installation claims.
- `INSTALL.md` and `README.md`: user-facing installation/runtime documentation.

The current compatibility drift test at `test/contracts/manifests/compatibility-matrix-drift.test.js` validates Entry module/API/schema compatibility. It does **not** yet validate platform/runtime compatibility. Extend or complement it with checks for this document and the machine-readable runtime declarations.

## Review history

- 2026-12-23: Initial repository inventory prepared from the current `fix/672-catalog-path-containment` branch. Node minimum, supported LTS matrix, npm policy, macOS/Windows/ARM64 coverage and browser support remain provisional or undeclared pending #689 implementation and validation.
