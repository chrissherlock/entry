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
# Create the disposable Catalog and apply its verified identity migration in
# one Node process. Both operations import the Catalog model; sharing that
# process avoids loading the full model graph twice without skipping either
# lifecycle boundary or the migration's verified backup.
node scripts/prepare-playwright-catalog.mjs "$DATA_DIR" "$identity_backup"
rm -f "$identity_backup" "$identity_backup-wal" "$identity_backup-shm" "$identity_backup-journal"

log_file="$ENTRY_E2E_ARTIFACT_DIR/entry-server.log"
node src/index.js >>"$log_file" 2>&1 &
server_pid=$!

stop_server() {
  if kill -0 "$server_pid" 2>/dev/null; then
    kill -TERM "$server_pid" 2>/dev/null || true
    wait "$server_pid" || true
  fi
}
trap stop_server EXIT INT TERM

wait "$server_pid"
