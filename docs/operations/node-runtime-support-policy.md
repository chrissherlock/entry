# Entry.ERP Node.js Runtime Support Policy

This policy defines the supported Node.js runtime floor, release-line policy, package-manager expectations, and installer preflight rules (`#689`, `#690`, `#691`).

## 1. Evidence-Backed Minimum Runtime (`>=22.16.0`)

Production code in Entry.ERP requires the following built-in Node.js APIs:

| Production API | Source Usage | Minimum Node.js Version |
|---|---|---|
| `node:sqlite` (`DatabaseSync`) | `src/models/`, `apps/*/db.js`, `packages/shared-identity/` | `22.5.0` (unflagged in `22.13.0`) |
| `node:sqlite` (`backup()`) | `src/models/catalog/migrate-to-catalog.js` (`#682`) | `22.16.0` |
| Native ESM (`"type": "module"`) & `import.meta.dirname` | Repository-wide | `20.11.0` |
| `node:worker_threads` & `crypto.timingSafeEqual` | Trace worker and auth middleware | `18.0.0` |

Because `node:sqlite` `backup()` entered Node.js in **`v22.16.0`**, Entry.ERP declares **`"engines": { "node": ">=22.16.0" }`** in `package.json`.

## 2. Supported Release Lines and `.nvmrc` Pin

- **Minimum supported floor:** Node.js `22.16.0` (LTS line).
- **Recommended / CI default (`.nvmrc`):** Node.js `v26.13.1` (zero `ExperimentalWarning` on `node:sqlite`, verified on `v26.15.1` in [ADR-0026](../adr/0026-sqlite-persistence-profile-and-boundary.md)).
- **Bundled `npm` policy:** Use the `npm` version bundled with the active Node.js release line and install dependencies cleanly with `npm ci --omit=dev` in production.

## 3. Production vs. Development Tooling

- **Production server:** Requires only Node.js `>=22.16.0` and `express` (zero native addons, zero frontend build step).
- **Development and test tooling:** Playwright (`@playwright/test`) is a devDependency used for browser acceptance tests. Receipt OCR (`tesseract`, `pdftotext`) is optional.

## 4. Startup and Installer Enforcement (`#690`)

- `src/index.js` runs `assertSupportedNodeRuntime()` on startup and exits fail-closed if the runtime is below `22.16.0` or lacks `node:sqlite` `DatabaseSync` and `backup()`.
- `scripts/check-node-runtime.mjs` exposes the same preflight check for installers and service wrappers:

```sh
node scripts/check-node-runtime.mjs --json
node --test test/unit/shared/node-runtime-contract.test.js
```
