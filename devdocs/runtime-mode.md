# Entry runtime mode

Entry has two distinct concepts:

1. **Runtime mode** says whether this local checkout is running as a development instance or a non-development instance.
2. **Release channel** says which release maturity the code belongs to (for example, alpha). A local alpha checkout can run in development mode; the alpha label alone never grants permission to erase databases.

The runtime mode is stored in the ignored, machine-local file `.entry-runtime-mode` at the repository root. If the file is absent, Entry defaults to **production (non-development) mode**.

## Switch into development mode

From the repository root:

```bash
npm run mode:dev
```

This stops the managed Entry service, records `development` in `.entry-runtime-mode`, and configures the effective managed macOS LaunchAgent environment when applicable. If the service manager does not explicitly set `NODE_ENV`, the shared launcher applies the mode file after loading `.env`. Starting Entry through `npm run app:start` then runs with:

- `NODE_ENV=development`
- `ENTRY_RELEASE_CHANNEL=alpha`
- `ENTRY_ALLOW_DESTRUCTIVE_RESET=1`

The last setting only enables the reset guard. It does not perform a reset. The reset command still requires `--include-prod` and interactive confirmation (or explicit `--yes`).

## Switch out of development mode

Run:

```bash
npm run mode:production
```

This stops the managed service and records `production`. Subsequent managed starts use:

- `NODE_ENV=production`
- `ENTRY_ALLOW_DESTRUCTIVE_RESET=0`

The release channel remains independent; this switch does not claim alpha source code has become a stable release.

## Check the current mode

```bash
npm run mode:status
npm run app:status
```

The first reports the selected local runtime mode and environment flags. The second reports the managed service state and runtime mode.

## Starting Entry

Use `npm run app:start` for the managed service. It uses the same shared environment loader as `scripts/start-entry.sh`. `npm start` and `scripts/run-entry.sh` delegate to that launcher, so they now load the selected `ENTRY_ENV_FILE` (or repository `.env`) and apply the same mode rules.

For interactive watch-mode development, `npm run dev` explicitly starts Node with development/alpha flags. Stop it with Ctrl+C. Mode-switch commands manage the background service; they do not control an independently started foreground `npm run dev` process.

## Precedence with service-manager settings

For ordinary settings, explicitly inherited/service-manager values take precedence over the runtime environment file; the file takes precedence over launcher defaults. The runtime-mode file is a deliberate exception for `NODE_ENV` and the local reset/release flags: it overrides `NODE_ENV` from `.env` when the service manager has not explicitly supplied `NODE_ENV`. An explicit service-manager `NODE_ENV` wins. Production always forces `ENTRY_ALLOW_DESTRUCTIVE_RESET=0`.

The generated user LaunchAgent and systemd templates omit default `HOST`, `PORT` and `NODE_ENV` values so they do not mask the local configuration file or runtime-mode switch. If an operator adds explicit values to the service definition, those inherited values take precedence. System-wide systemd deployments do not use this local mode file; `/etc/entry/entry.json` owns their deployment settings and destructive reset remains disabled.

## Safety and deployment rules

- A missing or invalid mode file never enables destructive reset.
- `npm run mode:production` disables the reset opt-in.
- Do not set `ENTRY_ALLOW_DESTRUCTIVE_RESET=1` on a real production deployment.
- Do not copy the local `.entry-runtime-mode` file into deployment artifacts.
- The mode switch is a local developer convenience, not a security boundary against someone with filesystem or shell access. The reset script has its own environment, path, and confirmation checks.
- A real deployment must set its runtime environment explicitly and must not rely on a developer's local mode file.

The `.entry-runtime-mode` file is ignored by Git and is not committed or shared with other machines.
