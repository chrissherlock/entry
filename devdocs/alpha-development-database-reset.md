# Alpha development database reset

This procedure is for a **local alpha development installation only**. It destroys the complete configured Entry data directory, including the Catalog database, every system database regardless of its DEV/TEST/PROD stage, ERP and satellite-module databases, attachments, and durable request-trace data.

It does not remove source code, tutorials, environment files, secrets, or dependencies.

## Why PROD-stage databases can be reset here

Entry's DEV/TEST/PROD labels describe the stage of an individual system in the application's promotion pipeline. They do not identify whether the running Entry installation is a real production deployment.

During alpha development, a local system may be labelled PROD simply because it is being used to exercise the production stage. The reset is therefore guarded by the installation's runtime mode as well as an explicit destructive-operation opt-in:

- `ENTRY_RELEASE_CHANNEL=alpha`
- `NODE_ENV=development`
- `ENTRY_ALLOW_DESTRUCTIVE_RESET=1`

All three are required. The reset command also requires `--include-prod`, and interactive use requires typing the exact confirmation phrase. This is intentionally not inferred from the application version, a system's environment label, or the presence of a local database.

**Never set these flags on a real production installation.** A production deployment must use `NODE_ENV=production` and must not enable `ENTRY_ALLOW_DESTRUCTIVE_RESET`.

## Select development mode first

Before resetting, select local development mode:

```bash
npm run mode:dev
```

This writes the local-only `.entry-runtime-mode` flag and enables the required alpha development environment. The reset wrapper reads that flag automatically. If the mode is absent or set to production, reset is refused. See [Runtime Mode](runtime-mode.md) for switching back to non-development mode and checking the current setting.

## Reset everything

Stop Entry and run:

```bash
ENTRY_RELEASE_CHANNEL=alpha \
NODE_ENV=development \
ENTRY_ALLOW_DESTRUCTIVE_RESET=1 \
npm run dev:reset -- --include-prod
```

The command stops the managed Entry process, checks the configured data directory, inspects the Catalog for PROD-stage systems, and asks for confirmation before deleting anything.

For an automated local development workflow, add `--yes`:

```bash
ENTRY_RELEASE_CHANNEL=alpha \
NODE_ENV=development \
ENTRY_ALLOW_DESTRUCTIVE_RESET=1 \
npm run dev:reset -- --include-prod --yes
```

## Data directory safety

By default, the command only permits the repository's standard `data/` directory. If a developer intentionally uses a different local data directory, set `ENTRY_DEV_RESET_DATA_DIR` to the exact same absolute path as `DATA_DIR`. Symbolic-link data directories and filesystem roots are rejected.

The reset recreates an empty Catalog and one blank default bookkeeping system named **Development**, marked as **DEV**. The Catalog administrator and system administrator setup flows must be completed after restart.

## What this does not do

- It does not run when Entry starts.
- It does not migrate or preserve old alpha databases.
- It does not delete files outside the configured data directory.
- It does not reset databases on another machine or a remote service.
- It does not change the application's release channel or deployment environment automatically.

## Troubleshooting

If the command refuses to run, check all three required environment variables and confirm that `DATA_DIR` points to the intended local data directory. Do not weaken the checks to make a reset succeed. For a custom path, use the exact-path allow-list described above.
