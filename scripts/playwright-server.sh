#!/usr/bin/env bash
set -euo pipefail

: "${DATA_DIR:?Playwright must provide DATA_DIR}"
: "${ENTRY_E2E_ARTIFACT_DIR:?Playwright must provide ENTRY_E2E_ARTIFACT_DIR}"

# Catalog bootstrap deliberately refuses to recursively create unverified
# ancestors. Prepare only the disposable Playwright parent directory here;
# Entry remains responsible for creating and auditing the DATA_DIR leaf.
data_parent="$(dirname "$DATA_DIR")"
mkdir -m 700 -p "$data_parent"
mkdir -p "$ENTRY_E2E_ARTIFACT_DIR"

# The #648 identity migration is explicit for existing Catalogs. Prepare only
# this fresh, runner-owned Catalog fixture before starting the app, then apply
# the migration through its backup-verified CLI. Never target a developer or
# operator Catalog from this Playwright bootstrap.
identity_backup="$data_parent/$(basename "$DATA_DIR").catalog-identity-backup.db"
profile_started_ns="$(date +%s%N)"
# Create the disposable Catalog and apply its verified identity migration in
# one Node process. Both operations import the Catalog model; sharing that
# process avoids loading the full model graph twice without skipping either
# lifecycle boundary or the migration's verified backup.
node scripts/prepare-playwright-catalog.mjs "$DATA_DIR" "$identity_backup"
profile_after_catalog_ns="$(date +%s%N)"
rm -f "$identity_backup" "$identity_backup-wal" "$identity_backup-shm" "$identity_backup-journal"
profile_after_cleanup_ns="$(date +%s%N)"
if [[ "${ENTRY_E2E_PROFILE:-0}" == "1" ]]; then
  printf '[e2e-profile] server harness %s\n' "$(node -e 'const [start,afterCatalog,afterCleanup]=process.argv.slice(1).map(Number); console.log(JSON.stringify({catalogPreparationMs:Math.round((afterCatalog-start)/1e6),backupCleanupMs:Math.round((afterCleanup-afterCatalog)/1e6)}))' "$profile_started_ns" "$profile_after_catalog_ns" "$profile_after_cleanup_ns")"
fi

log_file="$ENTRY_E2E_ARTIFACT_DIR/entry-server.log"
if [[ "${ENTRY_E2E_PROFILE:-0}" == "1" ]]; then
  profile_dir="$ENTRY_E2E_ARTIFACT_DIR/cpu-profile"
  mkdir -p "$profile_dir"
  # Replace the shell with Node so Playwright's shutdown signal reaches the
  # server process directly. This lets the normal graceful-shutdown path flush
  # request/event-loop metrics and Node's V8 CPU profile before process exit.
  exec node --cpu-prof --cpu-prof-dir="$profile_dir" --cpu-prof-name=entry-server.cpuprofile src/index.js >>"$log_file" 2>&1
else
  exec node src/index.js >>"$log_file" 2>&1
fi
